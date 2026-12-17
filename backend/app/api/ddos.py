from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import audit
from ..db import get_db
from ..deps import Principal, require, scoped_get
from ..models import DdosEvent, DdosProvider, DdosTrafficSample, utcnow
from ..services import ddos_traffic
from ..vault import get_secret_store
from .common import iso, page_out, paginate

router = APIRouter(prefix="/api/ddos", tags=["ddos"])

PROVIDER_TYPES = ("cloudflare", "aws_shield", "akamai", "custom")


def provider_out(p: DdosProvider) -> dict[str, Any]:
    return {
        "id": p.id, "name": p.name, "provider_type": p.provider_type,
        "api_url": p.api_url, "config": p.config, "enabled": p.enabled,
        "status": p.status, "last_check_at": iso(p.last_check_at),
        "last_error": p.last_error, "client_id": p.client_id,
        "created_by": p.created_by,
        "created_at": iso(p.created_at), "updated_at": iso(p.updated_at),
    }


def event_out(e: DdosEvent) -> dict[str, Any]:
    return {
        "id": e.id, "provider_id": e.provider_id,
        "event_type": e.event_type, "severity": e.severity,
        "attack_type": e.attack_type, "source_ips": e.source_ips,
        "target": e.target, "peak_rps": e.peak_rps, "peak_bps": e.peak_bps,
        "duration_seconds": e.duration_seconds, "mitigated": e.mitigated,
        "details": e.details, "started_at": iso(e.started_at),
        "ended_at": iso(e.ended_at), "created_at": iso(e.created_at),
    }


# ------------------------------------------------------------------ summary
@router.get("/summary")
def summary(p: Principal = Depends(require("ddos.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    base = select(DdosProvider).where(p.scope(DdosProvider.client_id))
    total = db.execute(select(func.count()).select_from(base.subquery())).scalar_one()
    connected = db.execute(select(func.count()).select_from(base.where(DdosProvider.status == "connected").subquery())).scalar_one()
    error = db.execute(select(func.count()).select_from(base.where(DdosProvider.status == "error").subquery())).scalar_one()

    since = utcnow() - timedelta(hours=24)
    provider_ids = select(DdosProvider.id).where(p.scope(DdosProvider.client_id))
    recent_events = db.execute(
        select(func.count()).where(DdosEvent.provider_id.in_(provider_ids), DdosEvent.started_at >= since)
    ).scalar_one()
    active_attacks = db.execute(
        select(func.count()).where(
            DdosEvent.provider_id.in_(provider_ids),
            DdosEvent.event_type == "attack_started",
            DdosEvent.ended_at.is_(None),
        )
    ).scalar_one()
    mitigated_24h = db.execute(
        select(func.count()).where(
            DdosEvent.provider_id.in_(provider_ids),
            DdosEvent.mitigated.is_(True),
            DdosEvent.started_at >= since,
        )
    ).scalar_one()

    return {
        "providers": total, "connected": connected, "error": error,
        "draft": total - connected - error,
        "events_24h": recent_events, "active_attacks": active_attacks,
        "mitigated_24h": mitigated_24h,
    }


# ------------------------------------------------------------------ providers CRUD
class ProviderIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=200)
    provider_type: str = Field(min_length=1, max_length=40)
    api_url: str = Field(default="", max_length=2000)
    api_token: str = Field(default="", max_length=2000)
    config: dict[str, Any] = Field(default_factory=dict)
    enabled: bool = True
    client_id: str | None = None


class ProviderPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=200)
    provider_type: str | None = Field(default=None, min_length=1, max_length=40)
    api_url: str | None = Field(default=None, max_length=2000)
    api_token: str | None = Field(default=None, max_length=2000)
    config: dict[str, Any] | None = None
    enabled: bool | None = None


@router.get("/providers")
def list_providers(
    p: Principal = Depends(require("ddos.read")), db: Session = Depends(get_db),
    status: str | None = None, provider_type: str | None = None,
    q: str | None = Query(default=None, max_length=200), page: int = 1, limit: int = 50,
) -> dict[str, Any]:
    qy = select(DdosProvider).where(p.scope(DdosProvider.client_id))
    if status:
        qy = qy.where(DdosProvider.status == status)
    if provider_type:
        qy = qy.where(DdosProvider.provider_type == provider_type)
    if q:
        qy = qy.where(DdosProvider.name.icontains(q, autoescape=True))
    rows, total = paginate(db, qy.order_by(DdosProvider.name, DdosProvider.id), page, limit)
    return page_out([provider_out(pr) for pr in rows], total, page, limit)


@router.post("/providers", status_code=201)
def create_provider(body: ProviderIn, p: Principal = Depends(require("ddos.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if body.provider_type not in PROVIDER_TYPES:
        raise HTTPException(400, f"provider_type must be one of {PROVIDER_TYPES}")
    if p.client_ids is not None and not p.can_see_client(body.client_id):
        raise HTTPException(403, "client not permitted")
    pr = DdosProvider(
        name=body.name, provider_type=body.provider_type,
        api_url=body.api_url, config=body.config, enabled=body.enabled,
        client_id=body.client_id, created_by=p.label,
    )
    db.add(pr)
    db.flush()
    if body.api_token:
        ddos_traffic.store_token(db, pr, body.api_token)
    audit.record(db, "ddos.create", actor=p.label, actor_id=p.user.id, resource_type="ddos_provider", resource_id=pr.id, client_id=pr.client_id, ip=p.ip)
    return provider_out(pr)


@router.get("/providers/{pid}")
def get_provider(pid: str, p: Principal = Depends(require("ddos.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    pr = scoped_get(db, DdosProvider, pid, p)
    d = provider_out(pr)
    d["has_token"] = bool(pr.secret_ref)
    d["can_reveal_token"] = p.is_superadmin and p.can("ddos.write")
    return d


@router.post("/providers/{pid}/token/reveal")
def reveal_token(pid: str, p: Principal = Depends(require("ddos.write")), db: Session = Depends(get_db)) -> dict[str, str]:
    pr = scoped_get(db, DdosProvider, pid, p)
    if not p.is_superadmin or p.session is None:
        raise HTTPException(403, "An interactive super-admin session is required")
    if p.session.step_up_until is None or p.session.step_up_until <= utcnow():
        raise HTTPException(403, {"code": "step_up_required", "detail": "Verify your identity to view the token"})
    token = pr.secret_ref
    if token == ddos_traffic.token_ref(pr):
        token = get_secret_store().get(db, token)
    if not token:
        raise HTTPException(404, "No saved token available")
    audit.record(db, "ddos.token_reveal", actor=p.label, actor_id=p.user.id, resource_type="ddos_provider",
                 resource_id=pr.id, client_id=pr.client_id, ip=p.ip)
    return {"token": token}


@router.patch("/providers/{pid}")
def update_provider(pid: str, body: ProviderPatch, p: Principal = Depends(require("ddos.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    pr = scoped_get(db, DdosProvider, pid, p)
    updates = body.model_dump(exclude_unset=True)
    token = updates.pop("api_token", None)
    if "provider_type" in updates and updates["provider_type"] not in PROVIDER_TYPES:
        raise HTTPException(400, "Unknown DDoS provider type")
    if any(updates.get(k, getattr(pr, k)) != getattr(pr, k) for k in ("config", "api_url", "provider_type")) or token:
        pr.status, pr.last_error, pr.last_check_at = "draft", "", None
    for k, v in updates.items():
        setattr(pr, k, v)
    if token:
        ddos_traffic.store_token(db, pr, token)
    pr.updated_at = utcnow()
    audit.record(db, "ddos.update", actor=p.label, actor_id=p.user.id, resource_type="ddos_provider", resource_id=pr.id, client_id=pr.client_id, ip=p.ip)
    return provider_out(pr)


@router.delete("/providers/{pid}", status_code=204)
def delete_provider(pid: str, p: Principal = Depends(require("ddos.write")), db: Session = Depends(get_db)) -> None:
    pr = scoped_get(db, DdosProvider, pid, p)
    audit.record(db, "ddos.delete", actor=p.label, actor_id=p.user.id, resource_type="ddos_provider", resource_id=pr.id, client_id=pr.client_id, ip=p.ip)
    if pr.secret_ref == ddos_traffic.token_ref(pr):
        get_secret_store().delete(db, pr.secret_ref)
    db.delete(pr)


# ------------------------------------------------------------------ test connection
@router.post("/providers/{pid}/test")
def test_provider(pid: str, p: Principal = Depends(require("ddos.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    pr = scoped_get(db, DdosProvider, pid, p)
    db.refresh(pr, with_for_update=True)
    ddos_traffic.collect(db, pr)
    return {"status": pr.status, "message": pr.last_error or "Analytics connection verified"}


# ------------------------------------------------------------------ provider traffic
@router.get("/providers/{pid}/traffic")
def provider_traffic(
    pid: str, p: Principal = Depends(require("ddos.read")), db: Session = Depends(get_db),
    hours: int = Query(default=6, ge=1, le=72),
) -> list[dict[str, Any]] | dict[str, Any]:
    pr = scoped_get(db, DdosProvider, pid, p)
    since = utcnow() - timedelta(hours=hours)
    by_host = pr.config.get("dataset") == "cdn_by_host"
    if by_host:
        prefix = f"cdn_host:{pr.config.get('zone_id', '')}:"
        rows = db.execute(
            select(DdosTrafficSample)
            .where(DdosTrafficSample.provider_id == pr.id, DdosTrafficSample.series.startswith(prefix), DdosTrafficSample.sampled_at >= since)
            .order_by(DdosTrafficSample.sampled_at)
        ).scalars().all()
        hosts: dict[str, list[dict[str, Any]]] = {}
        for s in rows:
            host = s.series.removeprefix(prefix)
            hosts.setdefault(host, []).append({"time": iso(s.sampled_at), "bps_in": s.bps_in, "bps_out": s.bps_out})
        return {"by_host": True, "hosts": hosts}
    rows = db.execute(
        select(DdosTrafficSample)
        .where(DdosTrafficSample.provider_id == pr.id, DdosTrafficSample.series == ddos_traffic.series_key(pr), DdosTrafficSample.sampled_at >= since)
        .order_by(DdosTrafficSample.sampled_at)
    ).scalars().all()
    return [
        {
            "time": iso(s.sampled_at),
            "bps_in": s.bps_in,
            "bps_out": s.bps_out,
        }
        for s in rows
    ]


# ------------------------------------------------------------------ SSE traffic stream
@router.get("/providers/{pid}/traffic/stream")
async def traffic_stream(pid: str, request: Request, p: Principal = Depends(require("ddos.read")), db: Session = Depends(get_db)):
    pr = scoped_get(db, DdosProvider, pid, p)
    provider_id = str(pr.id)

    async def event_generator():
        q = ddos_traffic.subscribe(provider_id)
        try:
            yield "data: {\"connected\": true}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=30)
                    yield f"data: {msg}\n\n"
                except TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            ddos_traffic.unsubscribe(provider_id, q)

    return StreamingResponse(event_generator(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ------------------------------------------------------------------ events
@router.get("/events")
def list_events(
    p: Principal = Depends(require("ddos.read")), db: Session = Depends(get_db),
    provider_id: str | None = None, event_type: str | None = None,
    severity: str | None = None, mitigated: bool | None = None,
    page: int = 1, limit: int = 50,
) -> dict[str, Any]:
    provider_ids = select(DdosProvider.id).where(p.scope(DdosProvider.client_id))
    qy = select(DdosEvent).where(DdosEvent.provider_id.in_(provider_ids))
    if provider_id:
        qy = qy.where(DdosEvent.provider_id == provider_id)
    if event_type:
        qy = qy.where(DdosEvent.event_type == event_type)
    if severity:
        qy = qy.where(DdosEvent.severity == severity)
    if mitigated is not None:
        qy = qy.where(DdosEvent.mitigated.is_(mitigated))
    rows, total = paginate(db, qy.order_by(DdosEvent.started_at.desc(), DdosEvent.id), page, limit)
    return page_out([event_out(e) for e in rows], total, page, limit)
