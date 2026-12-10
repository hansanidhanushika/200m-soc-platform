from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import audit
from ..db import get_db
from ..deps import Principal, require, scoped_get
from ..models import Case, InvestigationChecklist, InvestigationTemplate
from ..ratelimit import limiter
from ..services import investigations as svc
from ..services.copilot import CopilotError
from .cases import case_out
from .common import iso, page_out, paginate

router = APIRouter(prefix="/api/investigations", tags=["investigations"])

PHASES = svc.PHASES
PHASE_LABELS = svc.PHASE_LABELS


def investigation_out(c: Case) -> dict[str, Any]:
    d = case_out(c)
    d.update({
        "is_investigation": c.is_investigation,
        "investigation_phase": c.investigation_phase,
        "investigation_template_id": c.investigation_template_id,
        "investigation_started_at": iso(c.investigation_started_at),
        "investigation_summary": c.investigation_summary,
        "progress": svc.compute_progress(c),
    })
    return d


# --- Templates ---

def template_out(t: InvestigationTemplate) -> dict[str, Any]:
    return {
        "id": t.id, "name": t.name, "description": t.description,
        "category": t.category, "severity_default": t.severity_default,
        "mitre_techniques": t.mitre_techniques, "phases": t.phases,
        "auto_enrich": t.auto_enrich, "auto_correlate": t.auto_correlate,
        "created_by": t.created_by, "created_at": iso(t.created_at),
    }


@router.get("/templates")
def list_templates(p: Principal = Depends(require("cases.read")), db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    rows = db.execute(select(InvestigationTemplate).order_by(InvestigationTemplate.name)).scalars().all()
    return [template_out(t) for t in rows]


@router.get("/templates/{tid}")
def get_template(tid: str, p: Principal = Depends(require("cases.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    t = db.get(InvestigationTemplate, tid)
    if t is None:
        raise HTTPException(404, "template not found")
    return template_out(t)


class TemplateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=2, max_length=120)
    description: str = Field(default="", max_length=5000)
    category: str = Field(max_length=40)
    severity_default: str = Field(default="medium", max_length=10)
    mitre_techniques: list[str] = Field(default_factory=list)
    phases: dict[str, Any] = Field(default_factory=dict)
    auto_enrich: bool = True
    auto_correlate: bool = True


@router.post("/templates", status_code=201)
def create_template(body: TemplateIn, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    t = InvestigationTemplate(**body.model_dump(), created_by=p.label)
    db.add(t)
    db.flush()
    audit.record(db, "investigation.template_create", actor=p.label, actor_id=p.user.id, resource_type="investigation_template", resource_id=t.id, ip=p.ip)
    return template_out(t)


@router.patch("/templates/{tid}")
def update_template(tid: str, body: TemplateIn, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    t = db.get(InvestigationTemplate, tid)
    if t is None:
        raise HTTPException(404, "template not found")
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(t, k, v)
    db.flush()
    return template_out(t)


@router.delete("/templates/{tid}", status_code=204)
def delete_template(tid: str, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> None:
    t = db.get(InvestigationTemplate, tid)
    if t is None:
        raise HTTPException(404, "template not found")
    db.delete(t)
    audit.record(db, "investigation.template_delete", actor=p.label, actor_id=p.user.id, resource_type="investigation_template", resource_id=t.id, ip=p.ip)


# --- Investigations ---

class StartIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    alert_ids: list[str] = Field(min_length=1, max_length=50)
    template_id: str | None = None
    title: str | None = Field(default=None, max_length=300)
    owner_id: str | None = None


@router.post("/start", status_code=201)
def start_investigation(body: StartIn, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    try:
        case = svc.start_investigation(db, body.alert_ids, actor=p.label, template_id=body.template_id, title=body.title, owner_id=body.owner_id or p.user.id)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    audit.record(db, "investigation.start", actor=p.label, actor_id=p.user.id, resource_type="case", resource_id=case.id, client_id=case.client_id, ip=p.ip)
    return investigation_out(case)


class PromoteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    template_id: str | None = None


@router.post("/{cid}/promote", status_code=200)
def promote_case(cid: str, body: PromoteIn, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    case = scoped_get(db, Case, cid, p)
    try:
        svc.promote_to_investigation(db, case, actor=p.label, template_id=body.template_id)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    audit.record(db, "investigation.promote", actor=p.label, actor_id=p.user.id, resource_type="case", resource_id=case.id, client_id=case.client_id, ip=p.ip)
    return investigation_out(case)


@router.get("")
def list_investigations(
    p: Principal = Depends(require("cases.read")),
    db: Session = Depends(get_db),
    phase: str | None = None,
    status: str | None = None,
    page: int = 1,
    limit: int = 50,
) -> dict[str, Any]:
    from sqlalchemy import select as sel
    q = sel(Case).where(Case.is_investigation.is_(True), p.scope(Case.client_id))
    if phase:
        q = q.where(Case.investigation_phase == phase)
    if status:
        q = q.where(Case.status == status)
    q = q.order_by(Case.created_at.desc())
    rows, total = paginate(db, q, page, limit)
    return page_out([investigation_out(c) for c in rows], total, page, limit)


@router.get("/{cid}")
def get_investigation(cid: str, p: Principal = Depends(require("cases.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    case = scoped_get(db, Case, cid, p)
    if not case.is_investigation:
        raise HTTPException(400, "not an investigation")
    d = investigation_out(case)
    d.update(svc.get_investigation_detail(db, case))
    d["investigation_summary"] = case.investigation_summary
    d["description"] = case.description
    return d


class PhaseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    force: bool = False


@router.patch("/{cid}/phase")
def advance_phase(cid: str, body: PhaseIn, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    case = scoped_get(db, Case, cid, p)
    try:
        new_phase = svc.advance_phase(db, case, p.label, force=body.force)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    audit.record(db, "investigation.phase_advance", actor=p.label, actor_id=p.user.id, resource_type="case", resource_id=case.id, ip=p.ip, meta={"phase": new_phase})
    return investigation_out(case)


class RevertPhaseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    phase: str


@router.patch("/{cid}/phase/revert")
def revert_phase(cid: str, body: RevertPhaseIn, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    case = scoped_get(db, Case, cid, p)
    try:
        svc.revert_phase(db, case, body.phase, p.label)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return investigation_out(case)


class ChecklistUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: str | None = None
    notes: str | None = Field(default=None, max_length=5000)
    assignee_id: str | None = None


@router.patch("/{cid}/checklist/{item_id}")
def update_checklist(cid: str, item_id: str, body: ChecklistUpdateIn, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    case = scoped_get(db, Case, cid, p)
    item = db.get(InvestigationChecklist, item_id)
    if item is None or item.case_id != case.id:
        raise HTTPException(404, "checklist item not found")
    try:
        svc.update_checklist_item(db, item, actor=p.label, **body.model_dump(exclude_unset=True))
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return {"id": item.id, "status": item.status, "notes": item.notes, "assignee_id": item.assignee_id,
            "completed_at": iso(item.completed_at), "completed_by": item.completed_by}


class ChecklistAddIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    phase: str
    title: str = Field(min_length=2, max_length=300)
    description: str = Field(default="", max_length=5000)
    required: bool = False


@router.post("/{cid}/checklist", status_code=201)
def add_checklist(cid: str, body: ChecklistAddIn, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    case = scoped_get(db, Case, cid, p)
    try:
        item = svc.add_checklist_item(db, case, body.phase, body.title, description=body.description, required=body.required)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    return {"id": item.id, "phase": item.phase, "title": item.title, "status": item.status, "position": item.position}


class SummaryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    summary: str = Field(max_length=20000)


@router.patch("/{cid}/summary")
def update_summary(cid: str, body: SummaryIn, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    case = scoped_get(db, Case, cid, p)
    case.investigation_summary = body.summary
    return {"investigation_summary": case.investigation_summary}


class AssignIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner_id: str


@router.patch("/{cid}/assign")
def assign_investigation(cid: str, body: AssignIn, p: Principal = Depends(require("cases.write")), db: Session = Depends(get_db)) -> dict[str, Any]:
    case = scoped_get(db, Case, cid, p)
    case.owner_id = body.owner_id
    case.version += 1
    audit.record(db, "investigation.assign", actor=p.label, actor_id=p.user.id, resource_type="case", resource_id=case.id, client_id=case.client_id, ip=p.ip, meta={"owner_id": body.owner_id})
    return investigation_out(case)


@router.post("/{cid}/ai-recommend")
def ai_recommend(cid: str, p: Principal = Depends(require("copilot.read")), db: Session = Depends(get_db)) -> dict[str, Any]:
    if not limiter.allow(f"investigation-ai:{p.user.id}", 10):
        raise HTTPException(429, "rate limit")
    case = scoped_get(db, Case, cid, p)
    if not case.is_investigation:
        raise HTTPException(400, "not an investigation")

    from ..services import copilot as copilot_svc

    phase = case.investigation_phase
    phase_label = PHASE_LABELS.get(phase, phase)
    checklist_status = []
    for item in case.checklist:
        if item.phase == phase:
            checklist_status.append(f"- [{item.status}] {item.title}")

    observables = [f"{o.type}: {o.value} (verdict: {o.verdict})" for o in case.observables]

    prompt = f"""You are advising a SOC analyst on an active investigation.

Investigation: {case.title}
Severity: {case.severity}
Current Phase: {phase_label}

Checklist items for this phase:
{chr(10).join(checklist_status) or '(none)'}

Observables:
{chr(10).join(observables) or '(none)'}

Provide 3-5 specific, actionable recommendations for the {phase_label} phase.
For each recommendation, include:
1. A clear title
2. Why it matters
3. Specific steps or commands to execute

Format as markdown."""

    try:
        response = copilot_svc._call_llm(
            "You are a senior SOC analyst providing investigation guidance.",
            prompt,
        )
    except CopilotError as e:
        raise HTTPException(503, str(e)) from e

    audit.record(db, "investigation.ai_recommend", actor=p.label, actor_id=p.user.id, resource_type="case", resource_id=case.id, ip=p.ip)
    return {"phase": phase, "recommendations": response}


@router.get("/phases")
def get_phases() -> list[dict[str, str]]:
    return [{"id": p, "label": PHASE_LABELS[p]} for p in PHASES]
