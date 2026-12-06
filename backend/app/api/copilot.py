from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict
from sqlalchemy.orm import Session

from .. import audit
from ..config import get_settings
from ..db import get_db
from ..deps import Principal, require, scoped_get
from ..models import Alert, Case
from ..ratelimit import limiter
from ..services import copilot as svc
from ..services.copilot import CopilotError

router = APIRouter(prefix="/api/copilot", tags=["copilot"])


@router.get("/status")
def status(p: Principal = Depends(require("copilot.read"))) -> dict[str, Any]:
    cfg = get_settings()
    return {"enabled": cfg.llm_provider != "none" and bool(cfg.llm_api_key), "provider": cfg.llm_provider, "model": cfg.llm_model}


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: str
    content: str


class ChatIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    messages: list[ChatMessage]


@router.post("/chat")
def chat(body: ChatIn, p: Principal = Depends(require("copilot.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if not limiter.allow(f"copilot-chat:{p.user.id}", 30):
        raise HTTPException(429, "copilot rate limit")
    if not body.messages or len(body.messages) > 50:
        raise HTTPException(400, "messages must contain 1-50 items")
    for msg in body.messages:
        if msg.role not in ("user", "assistant"):
            raise HTTPException(400, f"invalid role: {msg.role}")
        if len(msg.content) > 10000:
            raise HTTPException(400, "message content too long (max 10000 chars)")
    try:
        result = svc.chat(db, [m.model_dump() for m in body.messages], p.scope)
    except svc.CopilotError as e:
        raise HTTPException(503, str(e)) from e
    audit.record(db, "copilot.chat", actor=p.label, actor_id=p.user.id, ip=p.ip)
    return result


@router.get("/overview")
def overview(p: Principal = Depends(require("copilot.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if not limiter.allow(f"copilot-overview:{p.user.id}", 5):
        raise HTTPException(429, "copilot rate limit")
    try:
        result = svc.get_soc_overview(db, p.scope)
    except svc.CopilotError as e:
        raise HTTPException(503, str(e)) from e
    audit.record(db, "copilot.overview", actor=p.label, actor_id=p.user.id, ip=p.ip)
    return result


class AnalyzeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    alert_id: str


@router.post("/analyze")
def analyze(body: AnalyzeIn, p: Principal = Depends(require("copilot.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if not limiter.allow(f"copilot:{p.user.id}", 20):
        raise HTTPException(429, "copilot rate limit")
    a = scoped_get(db, Alert, body.alert_id, p)
    try:
        result = svc.analyze_alert(db, a.id)
    except CopilotError as e:
        raise HTTPException(503, str(e)) from e
    audit.record(db, "copilot.analyze", actor=p.label, actor_id=p.user.id, resource_type="alert", resource_id=a.id, client_id=a.client_id, ip=p.ip)
    return result


@router.post("/triage")
def triage(body: AnalyzeIn, p: Principal = Depends(require("copilot.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if not limiter.allow(f"copilot:{p.user.id}", 20):
        raise HTTPException(429, "copilot rate limit")
    a = scoped_get(db, Alert, body.alert_id, p)
    try:
        result = svc.triage_alert(db, a.id)
    except CopilotError as e:
        raise HTTPException(503, str(e)) from e
    audit.record(db, "copilot.triage", actor=p.label, actor_id=p.user.id, resource_type="alert", resource_id=a.id, client_id=a.client_id, ip=p.ip)
    return result


class SummarizeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    case_id: str


@router.post("/summarize")
def summarize(body: SummarizeIn, p: Principal = Depends(require("copilot.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if not limiter.allow(f"copilot:{p.user.id}", 10):
        raise HTTPException(429, "copilot rate limit")
    c = scoped_get(db, Case, body.case_id, p)
    try:
        result = svc.summarize_case(db, c.id)
    except CopilotError as e:
        raise HTTPException(503, str(e)) from e
    audit.record(db, "copilot.summarize", actor=p.label, actor_id=p.user.id, resource_type="case", resource_id=c.id, client_id=c.client_id, ip=p.ip)
    return result


@router.post("/suggest-response")
def suggest_response(body: AnalyzeIn, p: Principal = Depends(require("copilot.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if not limiter.allow(f"copilot:{p.user.id}", 20):
        raise HTTPException(429, "copilot rate limit")
    a = scoped_get(db, Alert, body.alert_id, p)
    try:
        result = svc.suggest_response(db, a.id)
    except CopilotError as e:
        raise HTTPException(503, str(e)) from e
    audit.record(db, "copilot.suggest", actor=p.label, actor_id=p.user.id, resource_type="alert", resource_id=a.id, client_id=a.client_id, ip=p.ip)
    return result


@router.post("/explain")
def explain(body: AnalyzeIn, p: Principal = Depends(require("copilot.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if not limiter.allow(f"copilot:{p.user.id}", 20):
        raise HTTPException(429, "copilot rate limit")
    a = scoped_get(db, Alert, body.alert_id, p)
    try:
        result = svc.explain_alert(db, a.id)
    except CopilotError as e:
        raise HTTPException(503, str(e)) from e
    return result


@router.get("/settings")
def get_copilot_settings(p: Principal = Depends(require("copilot.write"))) -> dict[str, Any]:
    cfg = get_settings()
    return {
        "provider": cfg.llm_provider,
        "model": cfg.llm_model,
        "max_tokens": cfg.llm_max_tokens,
        "temperature": cfg.llm_temperature,
        "has_api_key": bool(cfg.llm_api_key),
    }


class CopilotSettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: str | None = None
    api_key: str | None = None
    model: str | None = None
    max_tokens: int | None = None
    temperature: float | None = None


@router.put("/settings")
def update_copilot_settings(body: CopilotSettingsIn, p: Principal = Depends(require("copilot.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    import os
    updates = body.model_dump(exclude_unset=True)
    env_map = {"provider": "SOC_LLM_PROVIDER", "api_key": "SOC_LLM_API_KEY", "model": "SOC_LLM_MODEL", "max_tokens": "SOC_LLM_MAX_TOKENS", "temperature": "SOC_LLM_TEMPERATURE"}
    for field, env_var in env_map.items():
        if field in updates and updates[field] is not None:
            os.environ[env_var] = str(updates[field])
    get_settings.cache_clear()
    audit.record(db, "copilot.settings_update", actor=p.label, actor_id=p.user.id, ip=p.ip, detail={k: ("***" if k == "api_key" else v) for k, v in updates.items()})
    cfg = get_settings()
    return {
        "provider": cfg.llm_provider,
        "model": cfg.llm_model,
        "max_tokens": cfg.llm_max_tokens,
        "temperature": cfg.llm_temperature,
        "has_api_key": bool(cfg.llm_api_key),
    }
