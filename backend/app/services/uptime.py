"""Uptime monitoring: async HTTP checks for 2000+ sites, 2-day retention."""
from __future__ import annotations

import ipaddress
import logging
import socket
import time
from collections.abc import Callable
from datetime import timedelta
from typing import Any, cast

import httpx
from sqlalchemy import case, delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import Session

from ..db import session_scope
from ..models import UptimeCheck, UptimeDay, UptimeMonitor, utcnow
from ..security import validate_external_egress_url
from . import events
from .settings_svc import get_setting

log = logging.getLogger("soc.uptime")

BATCH_SIZE = 200


def _check_one(client: httpx.Client, m: UptimeMonitor) -> tuple[str, int | None, int | None, str | None]:
    try:
        t0 = time.monotonic()
        r = client.request(m.method, m.url, headers=m.headers or {}, timeout=m.timeout_seconds, follow_redirects=True)
        elapsed_ms = int((time.monotonic() - t0) * 1000)
        return _result(r.status_code, elapsed_ms, m.expected_status)
    except httpx.TimeoutException:
        return "down", None, None, "timeout"
    except httpx.ConnectError as e:
        return "down", None, None, f"connect error: {type(e).__name__}"
    except httpx.HTTPError as e:
        return "down", None, None, str(e)[:500]


def _result(code: int, elapsed_ms: int, expected: int) -> tuple[str, int, int, None]:
    matches = code == expected or (expected == 200 and 200 <= code < 400)
    return ("down" if not matches else "degraded" if elapsed_ms > 5000 else "up", code, elapsed_ms, None)


def check_one_now(m: UptimeMonitor) -> tuple[str, int | None, int | None, str | None]:
    """On-demand single-monitor check triggered by a user, not the scheduler."""
    with httpx.Client(limits=httpx.Limits(max_connections=5)) as client:
        return _check_one(client, m)


def preview_check(url: str, method: str, timeout: int, expected: int) -> dict[str, Any]:
    """Probe one public web endpoint and connect only to an address validated below."""
    try:
        target = httpx.URL(url)
        if target.scheme not in {"http", "https"} or not target.host or target.userinfo:
            raise ValueError("Enter a public HTTP or HTTPS URL without credentials.")
        port = 443 if target.scheme == "https" else 80
        if target.port not in (None, port):
            raise ValueError("Use the standard port for the selected protocol.")

        addresses: list[str] = []

        def resolve(host: str) -> list[str]:
            addresses.extend(sorted({str(row[4][0]) for row in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)}))
            return addresses

        # Monitoring can explicitly check public HTTP sites, independent of connector TLS policy.
        validate_external_egress_url(str(target.copy_with(scheme="https")), resolver=resolve)
        if not addresses:
            addresses.append(target.host)
        if any(not ipaddress.ip_address(address).is_global for address in addresses):
            raise ValueError("Only public website addresses can be tested.")
        pinned = target.copy_with(host=addresses[0])
    except (ValueError, httpx.InvalidURL, OSError):
        return {"status": "down", "status_code": None, "response_time_ms": None,
                "error": "Use a reachable public HTTP or HTTPS URL on its standard port, without credentials."}

    try:
        with httpx.Client(trust_env=False, follow_redirects=False) as client:
            start = time.monotonic()
            with client.stream(method, pinned, headers={"Host": target.netloc.decode("ascii")},
                               extensions={"sni_hostname": target.raw_host.decode("ascii")}, timeout=timeout) as response:
                status, code, ms, error = _result(response.status_code, int((time.monotonic() - start) * 1000), expected)
                if 300 <= code < 400 and code != expected:
                    status = "down"
                    error = "Redirect received. Enter the destination URL to test it directly."
    except httpx.TimeoutException:
        status, code, ms, error = "down", None, None, "Connection timed out."
    except httpx.HTTPError:
        status, code, ms, error = "down", None, None, "Could not connect or verify the site's TLS certificate."
    return {"status": status, "status_code": code, "response_time_ms": ms, "error": error}


def _update_daily_history(db: Session, rows: list[dict[str, Any]]) -> None:
    if not rows:
        return
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else pg_insert
    stmt = insert(UptimeDay).values(rows)
    db.execute(stmt.on_conflict_do_update(
        index_elements=[UptimeDay.monitor_id, UptimeDay.day],
        set_={
            "checks": UptimeDay.checks + stmt.excluded.checks,
            "down": UptimeDay.down + stmt.excluded.down,
            "degraded": UptimeDay.degraded + stmt.excluded.degraded,
            "response_total_ms": UptimeDay.response_total_ms + stmt.excluded.response_total_ms,
            "response_samples": UptimeDay.response_samples + stmt.excluded.response_samples,
            "first_failure_at": case(
                (UptimeDay.first_failure_at.is_(None) | (stmt.excluded.first_failure_at < UptimeDay.first_failure_at),
                 stmt.excluded.first_failure_at), else_=UptimeDay.first_failure_at,
            ),
            "last_failure_at": case(
                (UptimeDay.last_failure_at.is_(None) | (stmt.excluded.last_failure_at > UptimeDay.last_failure_at),
                 stmt.excluded.last_failure_at), else_=UptimeDay.last_failure_at,
            ),
        },
    ))


def run_checks(sf: Callable[[], Session]) -> None:
    with session_scope() as db:
        monitors = list(db.execute(select(UptimeMonitor).where(UptimeMonitor.enabled.is_(True))).scalars())

    if not monitors:
        return

    with httpx.Client(verify=False, limits=httpx.Limits(max_connections=BATCH_SIZE, max_keepalive_connections=50)) as client:
        for i in range(0, len(monitors), BATCH_SIZE):
            batch = monitors[i:i + BATCH_SIZE]
            results: list[tuple[UptimeMonitor, str, int | None, int | None, str | None]] = []
            for m in batch:
                status, code, rt, err = _check_one(client, m)
                results.append((m, status, code, rt, err))

            with session_scope() as db:
                now = utcnow()
                daily_rows = []
                for m, status, code, rt, err in results:
                    mon = db.get(UptimeMonitor, m.id)
                    if mon is None:
                        continue
                    db.add(UptimeCheck(monitor_id=mon.id, status=status, status_code=code, response_time_ms=rt, error=err, checked_at=now))
                    daily_rows.append({
                        "monitor_id": mon.id, "day": now.date(), "checks": 1,
                        "down": int(status == "down"), "degraded": int(status == "degraded"),
                        "response_total_ms": rt or 0, "response_samples": int(rt is not None),
                        "first_failure_at": now if status == "down" else None,
                        "last_failure_at": now if status == "down" else None,
                    })

                    was_down = mon.status == "down"

                    if status == "down":
                        mon.consecutive_failures += 1
                        if mon.consecutive_failures >= mon.fail_threshold and not was_down:
                            mon.status = "down"
                            mon.last_status_change = now
                            events.publish(db, "uptime.down", id=mon.id, name=mon.name, url=mon.url, client_id=mon.client_id, error=err)
                            log.warning("site down: %s (%s)", mon.name, mon.url)
                    else:
                        if was_down:
                            events.publish(db, "uptime.recovered", id=mon.id, name=mon.name, url=mon.url, client_id=mon.client_id)
                            log.info("site recovered: %s (%s)", mon.name, mon.url)
                            mon.last_status_change = now
                        mon.consecutive_failures = 0
                        mon.status = status

                    mon.last_checked_at = now
                _update_daily_history(db, daily_rows)

    log.debug("checked %d monitors", len(monitors))


def purge_old_checks() -> int:
    with session_scope() as db:
        now = utcnow()
        retention_days = int(get_setting(db, "uptime_check_retention_days"))
        summary_days = int(get_setting(db, "uptime_summary_retention_days"))
        cutoff = now - timedelta(days=retention_days)
        db.execute(delete(UptimeDay).where(UptimeDay.day < now.date() - timedelta(days=summary_days)))
        count = cast(CursorResult[Any], db.execute(delete(UptimeCheck).where(UptimeCheck.checked_at < cutoff))).rowcount or 0
    if count:
        log.info("purged %d old uptime checks (>%d days)", count, retention_days)
    return count
