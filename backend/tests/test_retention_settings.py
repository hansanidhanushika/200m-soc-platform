from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app import db as dbmod
from app.models import Alert, AuditEvent, Case
from app.workers import runner
from tests.helpers import mk_alert


def test_alert_auto_delete_is_opt_in_and_respects_case_links_and_legal_hold(admin, superadmin, monkeypatch):
    now = datetime(2026, 11, 29, 12, tzinfo=UTC)
    monkeypatch.setattr(runner, "utcnow", lambda: now)
    expired = mk_alert(title="Expired resolved", severity="high")
    linked = mk_alert(title="Linked resolved", severity="high")
    open_alert = mk_alert(title="Open alert", severity="high")
    recent = mk_alert(title="Recent resolved", severity="high")
    with dbmod.session_scope() as db:
        case = Case(number=1, title="Investigation")
        db.add(case)
        db.flush()
        for aid in (expired, linked, open_alert, recent):
            alert = db.get(Alert, aid)
            assert alert is not None
            alert.time = now - timedelta(days=7 if aid == recent else 31)
            alert.status = "new" if aid == open_alert else "resolved"
            if aid == linked:
                alert.case_id = case.id

    assert admin.put("/api/admin/settings", {"values": {"alert_retention_enabled": 2}}).status_code == 400
    ret = {"dataset": "alerts", "days": 30, "legal_hold": False}
    assert superadmin.put("/api/admin/retention", ret).json()["days"] == 30
    assert runner.apply_alert_retention() == 0
    assert superadmin.put("/api/admin/retention", {**ret, "legal_hold": True}).json()["legal_hold"]
    assert admin.put("/api/admin/settings", {"values": {"alert_retention_enabled": 1}}).status_code == 200
    assert runner.apply_alert_retention() == 0
    assert not superadmin.put("/api/admin/retention", ret).json()["legal_hold"]
    assert runner.apply_alert_retention() == 1
    with dbmod.session_scope() as db:
        assert set(db.scalars(select(Alert.id))) == {linked, open_alert, recent}
        deleted = db.scalar(select(AuditEvent).where(AuditEvent.action == "alert.delete", AuditEvent.resource_id == expired))
        assert deleted is not None and deleted.actor == "automation@system.invalid"


def test_low_alert_resolution_uses_configured_interval_and_minimum_age(admin, monkeypatch):
    now = datetime(2026, 11, 29, 12, tzinfo=UTC)
    monkeypatch.setattr(runner, "utcnow", lambda: now)
    older = mk_alert(title="Old low alert", severity="low")
    newer = mk_alert(title="Recent informational alert", severity="info")
    with dbmod.session_scope() as db:
        for aid, age in [(older, 5), (newer, 1)]:
            alert = db.get(Alert, aid)
            assert alert is not None
            alert.time = now - timedelta(hours=age)

    r = admin.put("/api/admin/settings", {"values": {
        "low_alert_resolve_interval_hours": 2, "low_alert_minimum_age_hours": 4,
    }})
    assert r.status_code == 200
    assert runner.clear_low_alerts() == 1
    assert runner.clear_low_alerts() == 0
    now += timedelta(hours=4)
    assert runner.clear_low_alerts() == 1
    assert admin.put("/api/admin/settings", {"values": {"low_alert_resolve_interval_hours": 0}}).status_code == 200
    assert runner.clear_low_alerts() == 0
