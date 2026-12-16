"""In-process background scheduler (threads). Also runnable standalone: python -m app.workers.runner"""
from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from datetime import timedelta
from typing import Any, cast

from fastapi import FastAPI
from sqlalchemy import delete, select
from sqlalchemy.engine import CursorResult

from ..config import get_settings
from ..db import session_factory, session_scope
from ..deps import Principal
from ..models import Alert, AlertReceipt, EnrichmentJob, OidcState, Outbox, ReportJob, RetentionPolicy, SessionRecord, WebhookReplay, utcnow
from ..services import ddos_traffic, events, keycloak_sync, notifications, playbooks_engine, polling, reports, response, uptime
from ..services.settings_svc import get_setting, set_setting, system_user
from ..sla import check_breaches

log = logging.getLogger("soc.workers")


def clear_low_alerts() -> int:
    """Resolve low and informational alerts during each configured UTC interval."""
    with session_scope() as db:
        hours = int(get_setting(db, "low_alert_resolve_interval_hours"))
        if hours == 0:
            return 0
        now = utcnow()
        slot = f"{hours}:{int(now.timestamp()) // (hours * 3600)}"
        if slot == get_setting(db, "last_low_alert_resolve_slot"):
            return 0
        minimum_age = timedelta(hours=int(get_setting(db, "low_alert_minimum_age_hours")))
        stale = db.execute(
            select(Alert).where(
                Alert.severity.in_(["low", "info"]),
                Alert.status.notin_(["resolved", "false_positive"]),
                Alert.time <= now - minimum_age,
            )
        ).scalars().all()
        for a in stale:
            a.status = "resolved"
            a.resolved_at = now
            if a.acknowledged_at is None:
                a.acknowledged_at = now
            a.version += 1
        count = len(stale)
        set_setting(db, "last_low_alert_resolve_slot", slot)
    if count:
        log.info("daily cleanup: resolved %d low/info alerts", count)
    return count


def tick_maintenance() -> None:
    with session_scope() as db:
        for a in check_breaches(db):
            events.publish(db, "sla.breached", id=a.id, severity=a.severity, client_id=a.client_id)
        notifications.escalate_pending(db)
        response.revert_due(db)
        response.reconcile_stale(db)
        reports.run_due_schedules(db)
        playbooks_engine.run_due_scheduled(db)
        playbooks_engine.resume_delayed_runs(db)
        now = utcnow()
        db.execute(delete(OidcState).where(OidcState.expires_at < now))
        db.execute(delete(WebhookReplay).where(WebhookReplay.seen_at < now - timedelta(hours=1)))
        db.execute(delete(SessionRecord).where(SessionRecord.expires_at < now - timedelta(days=7)))
    prune_bookkeeping()
    clear_low_alerts()
    uptime.purge_old_checks()
    apply_alert_retention()


PRUNE_CHUNK = 20_000  # rows per table per maintenance tick (30 s): a large backlog drains in hours without long locks


def prune_bookkeeping() -> dict[str, int]:
    """Drop old ingest receipts and finished outbox rows. Both grew without bound (5.7 million receipts and 117,000
    outbox rows on the live site), slowing alert deletes and bloating the database. A receipt only has to outlive the
    window in which the same source event could be replayed (poll overlap, webhook retries), so days, not months."""
    out: dict[str, int] = {}
    with session_scope() as db:
        now = utcnow()
        receipt_days = int(get_setting(db, "receipt_retention_days", 14))
        outbox_days = int(get_setting(db, "outbox_retention_days", 3))
        old_receipts = select(AlertReceipt.id).where(AlertReceipt.received_at < now - timedelta(days=receipt_days)).limit(PRUNE_CHUNK)
        out["receipts"] = cast(CursorResult[Any], db.execute(delete(AlertReceipt).where(AlertReceipt.id.in_(old_receipts.scalar_subquery())))).rowcount or 0
        old_outbox = select(Outbox.id).where(Outbox.status.in_(["done", "dead"]), Outbox.created_at < now - timedelta(days=outbox_days)).limit(PRUNE_CHUNK)
        out["outbox"] = cast(CursorResult[Any], db.execute(delete(Outbox).where(Outbox.id.in_(old_outbox.scalar_subquery())))).rowcount or 0
    return out


def apply_alert_retention() -> int:
    """Remove one batch of expired alerts through the normal audited deletion path."""
    from ..api.alerts import _delete_alerts

    with session_scope() as db:
        if not get_setting(db, "alert_retention_enabled"):
            return 0
        policy = db.scalar(select(RetentionPolicy).where(RetentionPolicy.dataset == "alerts").with_for_update())
        if policy is None or policy.legal_hold:
            return 0
        ids = list(db.scalars(
            select(Alert.id).where(
                Alert.time < utcnow() - timedelta(days=policy.days),
                Alert.case_id.is_(None),
                Alert.status.in_(["resolved", "false_positive"]),
            ).order_by(Alert.time, Alert.id).limit(200).with_for_update(skip_locked=True)
        ))
        if not ids:
            return 0
        principal = Principal(user=system_user(db), session=None, token=None, client_ids=None, ip="", correlation_id="")
        return _delete_alerts(db, principal, ids, strict=False)


def apply_retention() -> dict[str, int]:
    """Delete data past retention (never when legal hold is set; audit is never deleted before its policy)."""
    out = {"alerts": apply_alert_retention()}
    with session_scope() as db:
        now = utcnow()
        for pol in db.execute(select(RetentionPolicy)).scalars():
            if pol.legal_hold:
                continue
            cutoff = now - timedelta(days=pol.days)
            if pol.dataset == "reports":
                r = db.execute(delete(ReportJob).where(ReportJob.created_at < cutoff))
            elif pol.dataset == "raw_events":
                r = db.execute(delete(EnrichmentJob).where(EnrichmentJob.created_at < cutoff))
            elif pol.dataset == "audit":
                continue  # audit is chained; pruning requires an explicit, approved archive-and-truncate procedure
            else:
                continue
            out[pol.dataset] = cast(CursorResult[Any], r).rowcount or 0
    return out


class Worker(threading.Thread):
    def __init__(self, name: str, interval: float, fn: Callable[[], object], stop: threading.Event) -> None:
        super().__init__(name=name, daemon=True)
        self.interval, self.fn, self.stop_ev = interval, fn, stop
        self.last_success: float | None = None

    def is_healthy(self) -> bool:
        last_success = self.last_success
        return self.is_alive() and last_success is not None and time.monotonic() - last_success < max(90, 3 * self.interval)

    def run(self) -> None:
        while not self.stop_ev.is_set():
            try:
                self.fn()
                self.last_success = time.monotonic()
            except Exception:
                log.exception("worker %s failed", self.name)
            self.stop_ev.wait(self.interval)


def start_workers(app: FastAPI) -> None:
    s = get_settings()
    if not s.workers_enabled:
        return
    stop = threading.Event()
    sf = session_factory()
    ws = [
        Worker("outbox", s.outbox_tick_seconds, lambda: events.dispatch_once(sf), stop),
        Worker("poll", s.poll_tick_seconds, lambda: polling.poll_due(sf), stop),
        Worker("maintenance", 30, tick_maintenance, stop),
        Worker("ddos-traffic", 300, ddos_traffic.poll_enabled, stop),
        Worker("uptime", 60, lambda: uptime.run_checks(sf), stop),
    ]
    if s.keycloak_sync_minutes > 0:
        ws.append(Worker("keycloak-sync", s.keycloak_sync_minutes * 60, lambda: keycloak_sync.run_scheduled(sf), stop))
    for w in ws:
        w.start()
    app.state.worker_stop, app.state.workers = stop, ws


def stop_workers(app: FastAPI) -> None:
    stop = getattr(app.state, "worker_stop", None)
    if stop is not None:
        stop.set()
        for w in getattr(app.state, "workers", []):
            w.join(timeout=5)


if __name__ == "__main__":  # pragma: no cover
    logging.basicConfig(level=logging.INFO)
    stop_ev = threading.Event()
    sf = session_factory()
    for w in (Worker("ddos-traffic", 300, ddos_traffic.poll_enabled, stop_ev), Worker("outbox", 2, lambda: events.dispatch_once(sf), stop_ev), Worker("poll", 5, lambda: polling.poll_due(sf), stop_ev), Worker("maintenance", 30, tick_maintenance, stop_ev)):
        w.start()
    while True:
        time.sleep(3600)
