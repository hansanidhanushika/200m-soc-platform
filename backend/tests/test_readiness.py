import threading
import time
from datetime import timedelta

from fastapi.testclient import TestClient
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import func, select
from sqlalchemy.exc import OperationalError

from app import main
from app.config import get_settings
from app.db import session_scope
from app.models import DdosProvider, DdosTrafficSample, utcnow
from app.services import geoip
from app.workers.runner import Worker


def test_startup_preserves_ddos_telemetry(app, monkeypatch):
    initialized = threading.Event()
    monkeypatch.setattr(geoip, "init", initialized.set)
    with session_scope() as db:
        stale = DdosProvider(name="Existing provider", provider_type="cloudflare")
        empty = DdosProvider(name="New provider", provider_type="cloudflare")
        db.add_all([stale, empty])
        db.flush()
        db.add(DdosTrafficSample(provider_id=stale.id, sampled_at=utcnow() - timedelta(days=1), bps_in=123, bps_out=45))

    with TestClient(app):
        assert initialized.wait(5)
        with session_scope() as db:
            assert db.scalar(select(func.count()).select_from(DdosTrafficSample)) == 1
            assert db.scalar(select(DdosTrafficSample.bps_in)) == 123



def test_dependency_failure_does_not_change_liveness(app, monkeypatch):
    def offline():
        raise OperationalError("SELECT 1", {}, Exception("offline"))

    with TestClient(app) as client:
        assert client.get("/readyz").status_code == 200
        monkeypatch.setattr(main, "get_engine", offline)
        assert client.get("/readyz").json()["check"] == "database"
        assert client.get("/readyz").status_code == 503
        assert client.get("/healthz").status_code == 200


def test_configured_redis_is_required(app, monkeypatch):
    def offline(*args, **kwargs):
        raise RedisConnectionError("offline")

    monkeypatch.setattr(get_settings(), "redis_url", "redis://localhost")
    monkeypatch.setattr(main.Redis, "from_url", offline)
    client = TestClient(app)
    response = client.get("/readyz")
    assert response.status_code == 503
    assert response.json()["check"] == "redis"


def test_readiness_requires_worker_progress(app, monkeypatch):
    monkeypatch.setattr(get_settings(), "workers_enabled", True)
    worker = Worker("test", 5, lambda: None, threading.Event())
    monkeypatch.setattr(worker, "is_alive", lambda: True)
    app.state.workers = [worker]
    client = TestClient(app)

    assert client.get("/readyz").status_code == 503
    worker.last_success = time.monotonic()
    assert client.get("/readyz").status_code == 200
    worker.last_success = time.monotonic() - 100
    assert client.get("/readyz").status_code == 503
