from datetime import timedelta

import httpx
import pytest
from sqlalchemy import func, select

from app import security
from app.config import get_settings
from app.connectors.base import set_http_factory
from app.db import session_scope
from app.models import DdosProvider, DdosTrafficSample, utcnow
from app.services import ddos_traffic


@pytest.mark.parametrize("dataset", ["cdn", "magic_transit"])
def test_collection_checks_auth_updates_samples_and_keeps_history_on_failure(dataset, monkeypatch):
    monkeypatch.setattr(security, "_default_resolve", lambda host: ["104.16.132.229"])
    stamp = (utcnow() - timedelta(minutes=5)).replace(second=0, microsecond=0)
    tunnel = {"dimensions": {"datetimeFiveMinutes": stamp.isoformat()}, "avg": {"bitRateFiveMinutes": 120}}
    scope = {"accounts": [{"ingress": [tunnel], "egress": [tunnel]}]} if dataset == "magic_transit" else {
        "zones": [{"traffic": [{"dimensions": {"datetimeMinute": stamp.isoformat()}, "sum": {"edgeResponseBytes": 900}}]}]
    }
    result = {"data": {"viewer": scope}}

    def respond(request):
        assert str(request.url) == ddos_traffic.API + "/graphql"
        assert request.headers["Authorization"] == "Bearer test-token"
        return httpx.Response(200, json=result)

    set_http_factory(lambda verify: httpx.Client(transport=httpx.MockTransport(respond)))
    with session_scope() as db:
        provider = DdosProvider(name="Edge", provider_type="cloudflare", secret_ref="test-token",
                                config={"dataset": dataset, "account_id": "a" * 32, "zone_id": "b" * 32})
        db.add(provider)
        db.flush()
        ddos_traffic.collect(db, provider)
        assert provider.status == "connected"
        assert provider.secret_ref == ddos_traffic.token_ref(provider)
        db.flush()
        ddos_traffic.collect(db, provider)
        db.flush()
        sample = db.scalars(select(DdosTrafficSample)).one()
        assert sample.bps_out == 120
        assert sample.sampled_at == stamp
        result["errors"] = [{"message": "access denied"}]
        ddos_traffic.collect(db, provider)
        assert provider.status == "error"
        assert provider.last_error
        assert db.scalar(select(func.count()).select_from(DdosTrafficSample)) == 1


@pytest.mark.parametrize("addresses", [[], ["127.0.0.1"], ["104.16.132.229", "10.0.0.2"], ["ff02::1"]])
def test_analytics_rejects_nonpublic_dns(addresses, monkeypatch):
    monkeypatch.setattr(security, "_default_resolve", lambda host: addresses)
    with pytest.raises(security.SecurityError):
        security.validate_cloudflare_analytics_url(security.CLOUDFLARE_ANALYTICS_URL)


def test_analytics_permission_is_scoped_and_can_be_disabled(monkeypatch):
    monkeypatch.setattr(security, "_default_resolve", lambda host: ["104.16.132.229"])
    url = security.CLOUDFLARE_ANALYTICS_URL
    assert security.validate_cloudflare_analytics_url(url) == url
    with pytest.raises(security.SecurityError):
        security.validate_egress_url(url)
    with pytest.raises(security.SecurityError):
        security.validate_cloudflare_analytics_url(url + "/other")
    monkeypatch.setattr(get_settings(), "cloudflare_analytics_egress", False)
    with pytest.raises(security.SecurityError, match="disabled"):
        security.validate_cloudflare_analytics_url(url)
