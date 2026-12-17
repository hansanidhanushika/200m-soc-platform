from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import audit
from ..db import get_db
from ..deps import Principal, require, scoped_get
from ..models import UptimeCheck, UptimeDay, UptimeMonitor, User, utcnow
from ..ratelimit import limiter
from ..services import uptime
from ..services.settings_svc import get_setting
from .common import iso, page_out, paginate

router = APIRouter(prefix="/api/uptime", tags=["uptime"])


def _resolve_creators(db: Session, created_by_values: set[str]) -> dict[str, str]:
    if not created_by_values:
        return {}
    users = db.execute(
        select(User.id, User.email, User.name).where(User.id.in_(created_by_values) | User.email.in_(created_by_values))
    ).all()
    result: dict[str, str] = {}
    for uid, email, name in users:
        display = name or email
        result[uid] = display
        result[email] = display
    return result


def monitor_out(m: UptimeMonitor, creator_names: dict[str, str] | None = None) -> dict[str, Any]:
    d = {
        "id": m.id, "name": m.name, "url": m.url, "method": m.method, "category": m.category,
        "interval_seconds": m.interval_seconds, "timeout_seconds": m.timeout_seconds,
        "expected_status": m.expected_status, "headers": m.headers,
        "tags": m.tags, "notify_channels": m.notify_channels,
        "enabled": m.enabled, "status": m.status,
        "last_checked_at": iso(m.last_checked_at), "last_status_change": iso(m.last_status_change),
        "consecutive_failures": m.consecutive_failures, "fail_threshold": m.fail_threshold,
        "client_id": m.client_id, "created_by": m.created_by,
        "created_at": iso(m.created_at), "updated_at": iso(m.updated_at),
    }
    if creator_names and m.created_by:
        d["created_by_name"] = creator_names.get(m.created_by)
    return d


def check_out(c: UptimeCheck) -> dict[str, Any]:
    return {
        "id": c.id, "monitor_id": c.monitor_id, "status": c.status,
        "status_code": c.status_code, "response_time_ms": c.response_time_ms,
        "error": c.error, "checked_at": iso(c.checked_at),
    }


@router.get("/categories")
def get_categories(p: Principal = Depends(require("uptime.read")), db: Session = Depends(get_db)) -> list[str]:
    return get_setting(db, "uptime_categories")


@router.get("/summary")
def summary(p: Principal = Depends(require("uptime.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    base = select(UptimeMonitor).where(p.scope(UptimeMonitor.client_id))
    total = db.execute(select(func.count()).select_from(base.subquery())).scalar_one()
    up = db.execute(select(func.count()).select_from(base.where(UptimeMonitor.status == "up").subquery())).scalar_one()
    down = db.execute(select(func.count()).select_from(base.where(UptimeMonitor.status == "down").subquery())).scalar_one()
    degraded = db.execute(select(func.count()).select_from(base.where(UptimeMonitor.status == "degraded").subquery())).scalar_one()
    since = utcnow() - timedelta(hours=1)
    avg_rt = db.execute(
        select(func.avg(UptimeCheck.response_time_ms)).where(
            UptimeCheck.checked_at >= since,
            UptimeCheck.response_time_ms.isnot(None),
            UptimeCheck.monitor_id.in_(select(UptimeMonitor.id).where(p.scope(UptimeMonitor.client_id))),
        )
    ).scalar_one()
    return {"total": total, "up": up, "down": down, "degraded": degraded, "unknown": total - up - down - degraded, "avg_response_time_ms": round(avg_rt) if avg_rt else None}


@router.get("/monitors")
def list_monitors(
    p: Principal = Depends(require("uptime.read")), db: Session = Depends(get_db),
    status: str | None = None, tag: str | None = None, category: str | None = None, client_id: str | None = None,
    q: str | None = Query(default=None, max_length=200), page: int = 1, limit: int = 50,
) -> dict[str, Any]:
    qy = select(UptimeMonitor).where(p.scope(UptimeMonitor.client_id))
    if status:
        qy = qy.where(UptimeMonitor.status == status)
    if tag:
        qy = qy.where(UptimeMonitor.tags.contains([tag]))
    if category:
        qy = qy.where(UptimeMonitor.category == category)
    if client_id:
        qy = qy.where(UptimeMonitor.client_id == client_id)
    if q:
        qy = qy.where(UptimeMonitor.name.icontains(q, autoescape=True) | UptimeMonitor.url.icontains(q, autoescape=True))
    rows, total = paginate(db, qy.order_by(UptimeMonitor.name, UptimeMonitor.id), page, limit)
    names = _resolve_creators(db, {m.created_by for m in rows if m.created_by})
    return page_out([monitor_out(m, names) for m in rows], total, page, limit)


class MonitorIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=200)
    url: str = Field(min_length=8, max_length=2000)
    method: Literal["HEAD", "GET"] = "HEAD"
    category: str = Field(default="Uncategorized", max_length=50)
    timeout_seconds: int = Field(default=10, ge=1, le=30)
    expected_status: int = Field(default=200, ge=100, le=599)
    headers: dict[str, str] = Field(default_factory=dict)
    tags: list[str] = Field(default_factory=list, max_length=20)
    notify_channels: list[str] = Field(default_factory=list, max_length=10)
    enabled: bool = True
    fail_threshold: int = Field(default=2, ge=1, le=10)
    client_id: str | None = None


class MonitorPreview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(min_length=8, max_length=2000)
    method: Literal["HEAD", "GET"] = "HEAD"
    timeout_seconds: int = Field(default=10, ge=1, le=30)
    expected_status: int = Field(default=200, ge=100, le=599)


@router.post("/test")
def test_monitor(body: MonitorPreview, p: Principal = Depends(require("uptime.write"))) -> dict[str, Any]:
    if not limiter.allow(f"uptime-preview:{p.user.id}", 6):
        raise HTTPException(429, "Too many test requests. Try again in a minute.")
    return uptime.preview_check(body.url, body.method, body.timeout_seconds, body.expected_status)


@router.post("/monitors", status_code=201)
def create_monitor(body: MonitorIn, p: Principal = Depends(require("uptime.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if p.client_ids is not None and not p.can_see_client(body.client_id):
        raise HTTPException(403, "client not permitted")
    m = UptimeMonitor(
        name=body.name, url=body.url, method=body.method, category=body.category,
        timeout_seconds=body.timeout_seconds,
        expected_status=body.expected_status, headers=body.headers, tags=body.tags,
        notify_channels=body.notify_channels, enabled=body.enabled, fail_threshold=body.fail_threshold,
        client_id=body.client_id, created_by=p.label,
    )
    db.add(m)
    db.flush()
    audit.record(db, "uptime.create", actor=p.label, actor_id=p.user.id, resource_type="uptime_monitor", resource_id=m.id, client_id=m.client_id, ip=p.ip)
    return monitor_out(m)


@router.get("/monitors/{mid}")
def get_monitor(mid: str, p: Principal = Depends(require("uptime.read")), db: Session = Depends(get_db), include_checks: bool = True) -> dict[str, Any]:
    m = scoped_get(db, UptimeMonitor, mid, p)
    names = _resolve_creators(db, {m.created_by} if m.created_by else set())
    d = monitor_out(m, names)
    d["check_retention_days"] = get_setting(db, "uptime_check_retention_days")
    d["summary_retention_days"] = get_setting(db, "uptime_summary_retention_days")
    if not include_checks:
        return d
    since = utcnow() - timedelta(hours=24)
    checks = db.execute(
        select(UptimeCheck).where(UptimeCheck.monitor_id == m.id, UptimeCheck.checked_at >= since).order_by(UptimeCheck.checked_at.desc())
    ).scalars().all()
    d["checks"] = [check_out(c) for c in checks]
    return d


@router.post("/monitors/{mid}/check")
def check_now(mid: str, p: Principal = Depends(require("uptime.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    """Run an on-demand connectivity check against an existing monitor."""
    if not limiter.allow(f"uptime-check-now:{p.user.id}", 6):
        raise HTTPException(429, "Too many test requests. Try again in a minute.")
    m = scoped_get(db, UptimeMonitor, mid, p)
    status, status_code, response_time_ms, error = uptime.check_one_now(m)
    c = UptimeCheck(monitor_id=m.id, status=status, status_code=status_code,
                    response_time_ms=response_time_ms, error=error)
    db.add(c)
    m.last_checked_at = utcnow()
    if status != m.status:
        m.status = status
        m.last_status_change = utcnow()
    if status == "up":
        m.consecutive_failures = 0
    else:
        m.consecutive_failures += 1
    audit.record(db, "uptime.check_now", actor=p.label, actor_id=p.user.id,
                 resource_type="uptime_monitor", resource_id=m.id, client_id=m.client_id, ip=p.ip)
    return {**check_out(c), "monitor_status": status}


class MonitorPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=200)
    url: str | None = Field(default=None, min_length=8, max_length=2000)
    method: Literal["HEAD", "GET"] | None = None
    category: str | None = Field(default=None, max_length=50)
    timeout_seconds: int | None = Field(default=None, ge=1, le=30)
    expected_status: int | None = Field(default=None, ge=100, le=599)
    headers: dict[str, str] | None = None
    tags: list[str] | None = Field(default=None, max_length=20)
    notify_channels: list[str] | None = Field(default=None, max_length=10)
    enabled: bool | None = None
    fail_threshold: int | None = Field(default=None, ge=1, le=10)


@router.patch("/monitors/{mid}")
def update_monitor(mid: str, body: MonitorPatch, p: Principal = Depends(require("uptime.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    m = scoped_get(db, UptimeMonitor, mid, p)
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(m, k, v)
    m.updated_at = utcnow()
    audit.record(db, "uptime.update", actor=p.label, actor_id=p.user.id, resource_type="uptime_monitor", resource_id=m.id, client_id=m.client_id, ip=p.ip)
    return monitor_out(m)


@router.delete("/monitors/{mid}", status_code=204)
def delete_monitor(mid: str, p: Principal = Depends(require("uptime.write")), db: Session = Depends(get_db)) -> None:
    m = scoped_get(db, UptimeMonitor, mid, p)
    audit.record(db, "uptime.delete", actor=p.label, actor_id=p.user.id, resource_type="uptime_monitor", resource_id=m.id, client_id=m.client_id, ip=p.ip)
    db.delete(m)


@router.get("/monitors/{mid}/history")
def monitor_history(
    mid: str, p: Principal = Depends(require("uptime.read")), db: Session = Depends(get_db), month: date | None = None,
) -> list[dict[str, Any]]:
    monitor = scoped_get(db, UptimeMonitor, mid, p)
    start = (month or utcnow().date()).replace(day=1)
    if start > utcnow().date() or start.year < 2000:
        return []
    end = (start + timedelta(days=31)).replace(day=1)
    history = db.scalars(select(UptimeDay).where(
        UptimeDay.monitor_id == monitor.id, UptimeDay.day >= start, UptimeDay.day < end,
    ).order_by(UptimeDay.day))
    return [{
        "day": row.day.isoformat(), "checks": row.checks, "down": row.down, "degraded": row.degraded,
        "avg_response_time_ms": round(row.response_total_ms / row.response_samples) if row.response_samples else None,
        "first_failure_at": iso(row.first_failure_at), "last_failure_at": iso(row.last_failure_at),
    } for row in history]


@router.get("/monitors/{mid}/checks")
def list_checks(
    mid: str, p: Principal = Depends(require("uptime.read")), db: Session = Depends(get_db), page: int = 1, limit: int = 50,
    day: date | None = None, failures_only: bool = False,
) -> dict[str, Any]:
    m = scoped_get(db, UptimeMonitor, mid, p)
    qy = select(UptimeCheck).where(UptimeCheck.monitor_id == m.id)
    if day and (day > utcnow().date() or day.year < 2000):
        return page_out([], 0, page, limit)
    if day:
        start = datetime(day.year, day.month, day.day, tzinfo=UTC)
        qy = qy.where(UptimeCheck.checked_at >= start, UptimeCheck.checked_at < start + timedelta(days=1))
    if failures_only:
        qy = qy.where(UptimeCheck.status == "down")
    rows, total = paginate(db, qy.order_by(UptimeCheck.checked_at.desc(), UptimeCheck.id), page, limit)
    return page_out([check_out(c) for c in rows], total, page, limit)
