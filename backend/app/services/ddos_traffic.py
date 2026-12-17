from __future__ import annotations

import asyncio
import json
import math
import re
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..connectors.base import Connector, ConnectorError
from ..db import session_scope
from ..models import DdosProvider, DdosTrafficSample, utcnow
from ..security import validate_cloudflare_analytics_url
from ..vault import get_secret_store

# In-memory broadcast for SSE subscribers
_subscribers: dict[str, list[asyncio.Queue]] = {}


def subscribe(provider_id: str) -> asyncio.Queue:
    q: asyncio.Queue = asyncio.Queue(maxsize=64)
    _subscribers.setdefault(provider_id, []).append(q)
    return q


def unsubscribe(provider_id: str, q: asyncio.Queue) -> None:
    subs = _subscribers.get(provider_id, [])
    if q in subs:
        subs.remove(q)


def _broadcast(provider_id: str, samples: dict[datetime, tuple[float, float]]) -> None:
    subs = _subscribers.get(provider_id, [])
    if not subs:
        return
    for ts, (bps_in, bps_out) in samples.items():
        msg = json.dumps({"time": ts.isoformat(), "bps_in": bps_in, "bps_out": bps_out})
        for q in list(subs):
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                pass

API = "https://api.cloudflare.com/client/v4"
WINDOW = timedelta(minutes=30)


class CloudflareAnalytics(Connector):
    def validate_destination(self, url: str) -> str:
        return validate_cloudflare_analytics_url(url)


def token_ref(provider: DdosProvider) -> str:
    return f"ddos/{provider.id}/token"


def store_token(db: Session, provider: DdosProvider, token: str) -> None:
    ref = token_ref(provider)
    get_secret_store().put(db, ref, token)
    provider.secret_ref = ref


def series_key(provider: DdosProvider, host: str = "") -> str:
    if provider.config.get("dataset") == "magic_transit":
        return f"magic_transit:{provider.config.get('account_id', '')}"
    if provider.config.get("dataset") == "cdn_by_host" and host:
        return f"cdn_host:{provider.config.get('zone_id', '')}:{host}"
    return f"cdn:{provider.config.get('zone_id', '')}"


def rate(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (float, int)) or not math.isfinite(value) or value < 0:
        raise ValueError("invalid rate")
    return float(value)


def fetch_samples(provider: DdosProvider, token: str) -> dict[datetime, tuple[float, float]]:
    if provider.api_url.rstrip("/") not in ("", API, API + "/graphql"):
        raise ConnectorError("Use the Cloudflare API endpoint https://api.cloudflare.com/client/v4.")
    dataset = provider.config.get("dataset", "cdn")
    transit = dataset == "magic_transit"
    by_host = dataset == "cdn_by_host"
    identifier = "account_id" if transit else "zone_id"
    zone = provider.config.get(identifier, "")
    if not isinstance(zone, str) or not re.fullmatch("[0-9a-fA-F]{32}", zone):
        raise ConnectorError(f"Enter the 32-character Cloudflare {identifier} and save the provider.")
    end = utcnow().replace(second=0, microsecond=0)
    start = end - WINDOW
    if by_host:
        query = """
            query ZoneTrafficByHost($zone: string!, $start: Time!, $end: Time!) {
              viewer { zones(filter: {zoneTag: $zone}) {
                traffic: httpRequestsAdaptiveGroups(limit: 1000,
                  filter: {datetime_geq: $start, datetime_lt: $end, requestSource: "eyeball"}) {
                  dimensions { datetimeMinute clientRequestHTTPHost }
                  sum { edgeResponseBytes }
                }
              } }
            }
        """
    else:
        query = """
            query ZoneTraffic($zone: string!, $start: Time!, $end: Time!) {
              viewer { zones(filter: {zoneTag: $zone}) {
                traffic: httpRequestsAdaptiveGroups(limit: 60,
                  filter: {datetime_geq: $start, datetime_lt: $end, requestSource: "eyeball"}) {
                  dimensions { datetimeMinute }
                  sum { edgeResponseBytes }
                }
              } }
            }
        """
    variables = {"zone": zone, "start": start.isoformat(), "end": end.isoformat()}
    if transit:
        fields = """
            FIELD: magicTransitTunnelTrafficAdaptiveGroups(limit: 10000,
                filter: {datetime_geq: $start, datetime_lt: $end, direction: "DIRECTION"}) {
                dimensions { tunnelName datetimeFiveMinutes }
                avg { bitRateFiveMinutes }
            }
        """
        groups = " ".join(fields.replace("FIELD", direction).replace("DIRECTION", direction) for direction in ("ingress", "egress"))
        query = "query TunnelTraffic($zone: string!, $start: Time!, $end: Time!) { viewer { accounts(filter: {accountTag: $zone}) {" + groups + "} } }"
    connector = CloudflareAnalytics({"url": API}, {})
    try:
        response = connector.request("POST", "/graphql", follow_redirects=False, headers={"Authorization": f"Bearer {token}"},
                                     json={"query": query, "variables": variables})
    finally:
        connector.close()
    if not response.is_success:
        raise ConnectorError(f"Cloudflare returned HTTP {response.status_code}. Check the token, permissions and rate limits.")
    payload = response.json()
    if payload.get("errors"):
        raise ConnectorError("Cloudflare rejected the analytics query. Check the resource ID, Analytics Read permission and dataset access.")
    zones = payload["data"]["viewer"]["accounts" if transit else "zones"]
    if not zones:
        raise ConnectorError("Cloudflare returned no accessible resource. Check the configured ID and token scope.")
    samples: dict[datetime, tuple[float, float]] = {}
    if transit:
        for direction in ("ingress", "egress"):
            rows = zones[0][direction]
            if len(rows) >= 10000:
                raise ConnectorError("Cloudflare tunnel results exceeded the collection limit.")
            for row in rows:
                timestamp = datetime.fromisoformat(row["dimensions"]["datetimeFiveMinutes"])
                if timestamp.tzinfo is None:
                    raise ValueError("invalid tunnel bucket")
                incoming, outgoing = samples.get(timestamp, (0.0, 0.0))
                value = rate(row["avg"]["bitRateFiveMinutes"])
                samples[timestamp] = (incoming + value, outgoing) if direction == "ingress" else (incoming, outgoing + value)
        return samples
    if by_host:
        host_samples: dict[str, dict[datetime, tuple[float, float]]] = {}
        for row in zones[0]["traffic"]:
            timestamp = datetime.fromisoformat(row["dimensions"]["datetimeMinute"])
            if timestamp.tzinfo is None or not start <= timestamp < end:
                raise ValueError("invalid bucket")
            host = row["dimensions"].get("clientRequestHTTPHost", "unknown")
            host_samples.setdefault(host, {})[timestamp.astimezone(UTC)] = (0.0, rate(row["sum"]["edgeResponseBytes"]) * 8 / 60)
        return host_samples
    for row in zones[0]["traffic"]:
        timestamp = datetime.fromisoformat(row["dimensions"]["datetimeMinute"])
        if timestamp.tzinfo is None or not start <= timestamp < end:
            raise ValueError("invalid bucket")
        samples[timestamp.astimezone(UTC)] = (0.0, rate(row["sum"]["edgeResponseBytes"]) * 8 / 60)
    return samples


def collect(db: Session, provider: DdosProvider) -> None:
    provider.last_check_at = utcnow()
    try:
        if provider.provider_type != "cloudflare":
            raise ConnectorError("Live traffic collection is currently available for Cloudflare only.")
        ref = token_ref(provider)
        if provider.secret_ref and provider.secret_ref != ref:
            store_token(db, provider, provider.secret_ref)
        token = get_secret_store().get(db, ref) if provider.secret_ref else None
        if not token:
            raise ConnectorError("Configure an API token for this provider.")
        samples = fetch_samples(provider, token)
    except ConnectorError as exc:
        provider.last_error = str(exc)[:1000]
    except httpx.HTTPError:
        provider.last_error = "Could not access the provider credential store."
    except (AttributeError, IndexError, KeyError, TypeError, ValueError, OverflowError):
        provider.last_error = "Cloudflare returned an invalid analytics response."
    else:
        by_host = provider.config.get("dataset") == "cdn_by_host"
        if by_host and isinstance(samples, dict) and samples and isinstance(next(iter(samples.values()), None), dict):
            all_flat: dict[datetime, tuple[float, float]] = {}
            for host, host_data in samples.items():
                sk = series_key(provider, host)
                existing = {row.sampled_at: row for row in db.scalars(select(DdosTrafficSample).where(
                    DdosTrafficSample.provider_id == provider.id, DdosTrafficSample.series == sk, DdosTrafficSample.sampled_at.in_(list(host_data))
                ))}
                for timestamp, (incoming, outgoing) in host_data.items():
                    row = existing.get(timestamp)
                    if row is None:
                        row = DdosTrafficSample(provider_id=provider.id, series=sk, sampled_at=timestamp)
                        db.add(row)
                    row.bps_in, row.bps_out = incoming, outgoing
                    prev_in, prev_out = all_flat.get(timestamp, (0.0, 0.0))
                    all_flat[timestamp] = (prev_in + incoming, prev_out + outgoing)
            _broadcast(str(provider.id), all_flat)
        elif samples:
            existing = {row.sampled_at: row for row in db.scalars(select(DdosTrafficSample).where(
                DdosTrafficSample.provider_id == provider.id, DdosTrafficSample.series == series_key(provider), DdosTrafficSample.sampled_at.in_(list(samples))
            ))}
            for timestamp, (incoming, outgoing) in samples.items():
                row = existing.get(timestamp)
                if row is None:
                    row = DdosTrafficSample(provider_id=provider.id, series=series_key(provider), sampled_at=timestamp)
                    db.add(row)
                row.bps_in, row.bps_out = incoming, outgoing
            _broadcast(str(provider.id), samples)
        provider.last_error = ""
    provider.status = "error" if provider.last_error else "connected"


def poll_enabled() -> None:
    with session_scope() as db:
        ids = list(db.scalars(select(DdosProvider.id).where(DdosProvider.enabled.is_(True))))
    for provider_id in ids:
        with session_scope() as db:
            provider = db.scalar(select(DdosProvider).where(
                DdosProvider.id == provider_id, DdosProvider.enabled.is_(True)
            ).with_for_update(skip_locked=True))
            if provider and (not provider.last_check_at or provider.last_check_at < utcnow() - timedelta(seconds=50)):
                collect(db, provider)
