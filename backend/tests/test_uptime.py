from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import httpx
from sqlalchemy import func, select

from app import db as dbmod
from app.models import UptimeCheck, UptimeDay, UptimeMonitor, utcnow
from app.services import uptime


def test_monitor_preview_does_not_save_and_rejects_private_targets(admin, make_session, monkeypatch):
    viewer = make_session("uptime-preview-viewer@t.local", "viewer")
    data = {"url": "https://example.com", "method": "HEAD", "timeout_seconds": 5, "expected_status": 204}
    assert viewer.post("/api/uptime/test", data).status_code == 403

    private = admin.post("/api/uptime/test", {**data, "url": "http://127.0.0.1"}).json()
    assert private["status"] == "down" and private["status_code"] is None

    monkeypatch.setattr(uptime.socket, "getaddrinfo", lambda *args, **kwargs: [(2, 1, 6, "", ("93.184.216.34", 443))])

    def respond(request):
        assert request.url.host == "93.184.216.34"
        assert request.headers["Host"] == "example.com"
        assert request.extensions["sni_hostname"] == "example.com"
        return httpx.Response(204)

    client = httpx.Client(transport=httpx.MockTransport(respond))
    with patch.object(uptime.httpx, "Client", return_value=client) as factory:
        result = admin.post("/api/uptime/test", data)
        factory.assert_called_once_with(trust_env=False, follow_redirects=False)
    assert result.status_code == 200
    assert result.json()["status"] == "up" and result.json()["status_code"] == 204
    with dbmod.session_scope() as db:
        assert db.scalar(select(func.count()).select_from(UptimeMonitor)) == 0


def test_uptime_history_survives_check_purge_and_respects_client_scope(admin, make_session, clients, monkeypatch):
    client, other_client = clients
    started = utcnow().replace(hour=12) - timedelta(days=3)
    end = started + timedelta(minutes=1)
    with dbmod.session_scope() as db:
        monitor = UptimeMonitor(name="SOC website", url="https://example.com", client_id=client)
        db.add(monitor)
        db.flush()
        mid = monitor.id

    monkeypatch.setattr(uptime, "utcnow", lambda: started)
    monkeypatch.setattr(uptime, "_check_one", lambda *_: ("down", 503, 120, None))
    uptime.run_checks(dbmod.session_factory())
    monkeypatch.setattr(uptime, "utcnow", lambda: end)
    monkeypatch.setattr(uptime, "_check_one", lambda *_: ("up", 200, 80, None))
    uptime.run_checks(dbmod.session_factory())

    start_day = started.astimezone(UTC).date()
    base = f"/api/uptime/monitors/{mid}"
    checks = admin.get(f"{base}/checks", params={"day": start_day.isoformat(), "failures_only": True}).json()
    assert checks["total"] == 1 and checks["items"][0]["status_code"] == 503
    monkeypatch.setattr(uptime, "utcnow", utcnow)
    assert uptime.purge_old_checks() == 2
    with dbmod.session_scope() as db:
        assert db.scalar(select(func.count()).select_from(UptimeCheck)) == 0

    month = {"month": start_day.replace(day=1).isoformat()}
    result = admin.get(f"{base}/history", params=month)
    assert result.status_code == 200
    [day] = result.json()
    assert (day["checks"], day["down"], day["avg_response_time_ms"]) == (2, 1, 100)
    assert datetime.fromisoformat(day["first_failure_at"]) == started
    assert day["last_failure_at"] == day["first_failure_at"]
    outsider = make_session("uptime-scoped@t.local", "l2", all_clients=False, client_ids=[other_client])
    assert outsider.get(f"{base}/history", params=month).status_code == 404


def test_uptime_retention_settings_can_keep_checks_and_expire_summaries_independently(admin, monkeypatch):
    started = utcnow() - timedelta(days=4)
    with dbmod.session_scope() as db:
        db.add(UptimeMonitor(name="Site", url="https://example.com"))
    monkeypatch.setattr(uptime, "utcnow", lambda: started)
    monkeypatch.setattr(uptime, "_check_one", lambda *_: ("up", 200, 80, None))
    uptime.run_checks(dbmod.session_factory())

    monkeypatch.setattr(uptime, "utcnow", utcnow)
    result = admin.put("/api/admin/settings", {"values": {
        "uptime_check_retention_days": 7, "uptime_summary_retention_days": 2,
    }})
    assert result.status_code == 200
    assert uptime.purge_old_checks() == 0
    with dbmod.session_scope() as db:
        assert db.scalar(select(func.count()).select_from(UptimeDay)) == 0
        assert db.scalar(select(func.count()).select_from(UptimeCheck)) == 1
