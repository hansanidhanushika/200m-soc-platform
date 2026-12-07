"""Investigation workflow: NIST IR-aligned phases, checklists, and progress tracking."""
from __future__ import annotations

from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import (
    Alert,
    Case,
    CaseObservable,
    InvestigationChecklist,
    InvestigationTemplate,
    utcnow,
)
from . import cases as cases_svc
from . import events

PHASES = ["detection", "containment", "eradication", "recovery", "lessons_learned"]

PHASE_LABELS = {
    "detection": "Detection & Analysis",
    "containment": "Containment",
    "eradication": "Eradication",
    "recovery": "Recovery",
    "lessons_learned": "Lessons Learned",
}

CATEGORY_KEYWORDS: dict[str, list[str]] = {
    "malware": ["malware", "ransomware", "trojan", "worm", "virus", "backdoor"],
    "phishing": ["phishing", "spear", "credential harvest", "social engineering"],
    "brute_force": ["brute force", "password spray", "credential stuffing", "login attempt"],
    "data_exfil": ["exfiltration", "data leak", "data loss", "unauthorized transfer"],
    "insider_threat": ["insider", "privilege abuse", "unauthorized access"],
    "vulnerability": ["vulnerability", "exploit", "cve-", "zero-day", "rce"],
    "generic": [],
}


def guess_category(alerts: list[Alert]) -> str:
    text = " ".join(a.title.lower() + " " + (a.rule_id or "").lower() + " " + (a.description or "").lower() for a in alerts)
    for cat, keywords in CATEGORY_KEYWORDS.items():
        if cat == "generic":
            continue
        if any(kw in text for kw in keywords):
            return cat
    return "generic"


def get_template(db: Session, category: str) -> InvestigationTemplate | None:
    t = db.execute(
        select(InvestigationTemplate).where(InvestigationTemplate.category == category)
    ).scalar_one_or_none()
    if t is None and category != "generic":
        t = db.execute(
            select(InvestigationTemplate).where(InvestigationTemplate.category == "generic")
        ).scalar_one_or_none()
    return t


def apply_investigation_template(db: Session, case: Case, template: InvestigationTemplate) -> None:
    case.investigation_template_id = template.id
    pos = 0
    for phase in PHASES:
        phase_data = template.phases.get(phase, {})
        items = phase_data.get("checklist", [])
        for item in items:
            case.checklist.append(
                InvestigationChecklist(
                    phase=phase,
                    title=str(item.get("title", ""))[:300],
                    description=str(item.get("description", "")),
                    required=bool(item.get("required", True)),
                    position=pos,
                )
            )
            pos += 1


def start_investigation(
    db: Session,
    alert_ids: list[str],
    *,
    actor: str,
    template_id: str | None = None,
    title: str | None = None,
    owner_id: str | None = None,
) -> Case:
    alerts = db.execute(select(Alert).where(Alert.id.in_(alert_ids))).scalars().all()
    if not alerts:
        raise ValueError("no alerts found")

    case = cases_svc.create_case_from_alerts(
        db, list(alerts), actor=actor, title=title, owner_id=owner_id
    )

    case.is_investigation = True
    case.investigation_phase = "detection"
    case.investigation_started_at = utcnow()

    if template_id:
        tmpl = db.get(InvestigationTemplate, template_id)
    else:
        category = guess_category(list(alerts))
        tmpl = get_template(db, category)

    if tmpl:
        apply_investigation_template(db, case, tmpl)

    cases_svc.add_event(db, case, actor, "investigation", "Investigation started")
    db.flush()
    events.publish(db, "investigation.started", id=case.id, severity=case.severity, client_id=case.client_id)
    return case


def promote_to_investigation(
    db: Session,
    case: Case,
    *,
    actor: str,
    template_id: str | None = None,
) -> Case:
    if case.is_investigation:
        raise ValueError("already an investigation")

    case.is_investigation = True
    case.investigation_phase = "detection"
    case.investigation_started_at = utcnow()

    if template_id:
        tmpl = db.get(InvestigationTemplate, template_id)
    else:
        alerts = db.execute(select(Alert).where(Alert.case_id == case.id)).scalars().all()
        category = guess_category(list(alerts)) if alerts else "generic"
        tmpl = get_template(db, category)

    if tmpl:
        apply_investigation_template(db, case, tmpl)

    cases_svc.add_event(db, case, actor, "investigation", "Promoted to investigation")
    db.flush()
    events.publish(db, "investigation.started", id=case.id, severity=case.severity, client_id=case.client_id)
    return case


def compute_progress(case: Case) -> dict[str, Any]:
    items = case.checklist
    if not items:
        return {"overall": 0, "phases": {p: {"total": 0, "done": 0, "pct": 0} for p in PHASES}}

    total = len(items)
    done = sum(1 for i in items if i.status in ("done", "skipped", "not_applicable"))
    phases: dict[str, Any] = {}
    for p in PHASES:
        p_items = [i for i in items if i.phase == p]
        p_done = sum(1 for i in p_items if i.status in ("done", "skipped", "not_applicable"))
        phases[p] = {
            "total": len(p_items),
            "done": p_done,
            "pct": round(p_done / len(p_items) * 100) if p_items else 0,
        }
    return {"overall": round(done / total * 100) if total else 0, "phases": phases}


def advance_phase(db: Session, case: Case, actor: str, force: bool = False) -> str:
    if not case.is_investigation:
        raise ValueError("not an investigation")
    current = case.investigation_phase
    if current not in PHASES:
        raise ValueError(f"invalid phase: {current}")

    idx = PHASES.index(current)
    if idx >= len(PHASES) - 1:
        raise ValueError("already at final phase")

    if not force:
        required_items = [
            i for i in case.checklist
            if i.phase == current and i.required and i.status not in ("done", "skipped", "not_applicable")
        ]
        if required_items:
            raise ValueError(f"{len(required_items)} required item(s) not completed in {current}")

    new_phase = PHASES[idx + 1]
    old_phase = case.investigation_phase
    case.investigation_phase = new_phase
    cases_svc.add_event(db, case, actor, "phase_change", f"{PHASE_LABELS.get(old_phase, old_phase)} → {PHASE_LABELS.get(new_phase, new_phase)}")
    db.flush()
    events.publish(db, "investigation.phase_changed", id=case.id, phase=new_phase, client_id=case.client_id)
    return new_phase


def revert_phase(db: Session, case: Case, target_phase: str, actor: str) -> str:
    if target_phase not in PHASES:
        raise ValueError(f"invalid phase: {target_phase}")
    target_idx = PHASES.index(target_phase)
    current_idx = PHASES.index(case.investigation_phase)
    if target_idx >= current_idx:
        raise ValueError("can only revert to an earlier phase")
    old_phase = case.investigation_phase
    case.investigation_phase = target_phase
    cases_svc.add_event(db, case, actor, "phase_change", f"Reverted: {PHASE_LABELS.get(old_phase, old_phase)} → {PHASE_LABELS.get(target_phase, target_phase)}")
    db.flush()
    return target_phase


def update_checklist_item(
    db: Session,
    item: InvestigationChecklist,
    *,
    actor: str,
    status: str | None = None,
    notes: str | None = None,
    assignee_id: str | None = None,
) -> None:
    if status is not None:
        valid = ("pending", "in_progress", "done", "skipped", "not_applicable")
        if status not in valid:
            raise ValueError(f"invalid status: {status}")
        item.status = status
        if status == "done":
            item.completed_at = utcnow()
            item.completed_by = actor
        elif status == "pending":
            item.completed_at = None
            item.completed_by = ""
    if notes is not None:
        item.notes = notes
    if assignee_id is not None:
        item.assignee_id = assignee_id


def add_checklist_item(
    db: Session,
    case: Case,
    phase: str,
    title: str,
    *,
    description: str = "",
    required: bool = False,
) -> InvestigationChecklist:
    if phase not in PHASES:
        raise ValueError(f"invalid phase: {phase}")
    max_pos = max((i.position for i in case.checklist if i.phase == phase), default=-1)
    item = InvestigationChecklist(
        case_id=case.id,
        phase=phase,
        title=title[:300],
        description=description,
        required=required,
        position=max_pos + 1,
    )
    db.add(item)
    db.flush()
    return item


def list_investigations(db: Session, scope, *, phase: str | None = None, status: str | None = None) -> list[Case]:
    q = select(Case).where(Case.is_investigation.is_(True))
    if hasattr(scope, "client_ids") and scope.client_ids is not None:
        q = q.where(Case.client_id.in_(scope.client_ids))
    if phase:
        q = q.where(Case.investigation_phase == phase)
    if status:
        q = q.where(Case.status == status)
    q = q.order_by(Case.created_at.desc())
    return list(db.execute(q).scalars().all())


def get_investigation_detail(db: Session, case: Case) -> dict[str, Any]:
    progress = compute_progress(case)
    checklist_by_phase: dict[str, list[dict[str, Any]]] = {p: [] for p in PHASES}
    for item in case.checklist:
        checklist_by_phase.setdefault(item.phase, []).append({
            "id": item.id,
            "title": item.title,
            "description": item.description,
            "required": item.required,
            "status": item.status,
            "assignee_id": item.assignee_id,
            "position": item.position,
            "completed_at": item.completed_at.isoformat() if item.completed_at else None,
            "completed_by": item.completed_by,
            "notes": item.notes,
        })
    alerts = db.execute(select(Alert).where(Alert.case_id == case.id)).scalars().all()
    return {
        "progress": progress,
        "checklist": checklist_by_phase,
        "alerts": [{"id": a.id, "title": a.title, "severity": a.severity, "status": a.status, "created_at": a.time.isoformat()} for a in alerts],
        "observables": [{"id": o.id, "type": o.type, "value": o.value, "verdict": o.verdict} for o in case.observables],
        "timeline": [{"id": e.id, "at": e.at.isoformat(), "actor": e.actor, "kind": e.kind, "message": e.message} for e in case.timeline],
    }
