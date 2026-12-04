"""Tests for the complete MISP connector: enrich, poll (IOC sync), and push_ioc."""
from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from app import db as dbmod
from app.connectors.base import ConnectorError, get_connector_cls
from app.models import ThreatIndicator, Tool
from app.services import polling
from tests.helpers import jresp, mk_tool, mock_http


def _misp(cfg=None, secrets=None):
    return get_connector_cls("misp")({"url": "https://misp.corp.local", **(cfg or {})}, secrets or {"auth_key": "mk"})


# ---------------------------------------------------------------- manifest
def test_misp_manifest_declares_all_capabilities():
    m = get_connector_cls("misp").manifest
    assert "enrich" in m.capabilities
    assert "poll_findings" in m.capabilities
    assert "action" in m.capabilities
    assert "pull" in m.direction
    assert "action" in m.direction


# ---------------------------------------------------------------- enrich (existing)
def test_misp_enrich_returns_malicious_when_attributes_found():
    mock_http(lambda r: jresp({"response": {"Attribute": [{"event_id": "7"}, {"event_id": "9"}]}}))
    r = _misp().enrich("1.2.3.4", "ip")
    assert r["verdict"] == "malicious"
    assert r["matches"] == 2
    assert r["events"] == ["7", "9"]


def test_misp_enrich_returns_unknown_when_no_matches():
    mock_http(lambda r: jresp({"response": {"Attribute": []}}))
    r = _misp().enrich("10.0.0.1", "ip")
    assert r["verdict"] == "unknown" and r["matches"] == 0


# ---------------------------------------------------------------- poll
MISP_ATTRS = [
    {"id": "1", "event_id": "10", "type": "ip-src", "value": "203.0.113.5", "category": "Network activity",
     "to_ids": True, "timestamp": "1700000100", "uuid": "a1", "comment": "C2 server",
     "distribution": "3", "Event": {"info": "APT campaign", "distribution": "3"}},
    {"id": "2", "event_id": "10", "type": "domain", "value": "evil.example.com", "category": "Network activity",
     "to_ids": True, "timestamp": "1700000200", "uuid": "a2", "comment": "",
     "distribution": "2", "Event": {"info": "APT campaign", "distribution": "2"}},
    {"id": "3", "event_id": "11", "type": "sha256", "value": "a" * 64, "category": "Payload delivery",
     "to_ids": False, "timestamp": "1700000050", "uuid": "a3", "comment": "dropper",
     "distribution": "3", "Event": {"info": "Malware analysis"}},
    {"id": "4", "event_id": "11", "type": "comment", "value": "this is just a note", "category": "Other",
     "to_ids": False, "timestamp": "1700000300", "uuid": "a4", "comment": "",
     "distribution": "3", "Event": {"info": "Malware analysis"}},
    {"id": "5", "event_id": "12", "type": "ip-src|port", "value": "198.51.100.1|443", "category": "Network activity",
     "to_ids": True, "timestamp": "1700000400", "uuid": "a5", "comment": "",
     "distribution": "1", "Event": {"info": "Scan results"}},
]


def test_misp_poll_returns_typed_findings():
    mock_http(lambda r: jresp({"response": {"Attribute": MISP_ATTRS}}))
    res = _misp().poll({})
    # "comment" type is not in the type map, so it should be skipped
    assert len(res.findings) == 4
    types = [f["type"] for f in res.findings]
    assert types == ["ip", "domain", "hash", "ip"]


def test_misp_poll_extracts_composite_values():
    mock_http(lambda r: jresp({"response": {"Attribute": MISP_ATTRS}}))
    res = _misp().poll({})
    ip_port = [f for f in res.findings if f["uuid"] == "a5"][0]
    assert ip_port["value"] == "198.51.100.1"  # port stripped


def test_misp_poll_checkpoint_uses_newest_timestamp():
    mock_http(lambda r: jresp({"response": {"Attribute": MISP_ATTRS}}))
    res = _misp().poll({})
    assert res.checkpoint == {"ts": "1700000400"}


def test_misp_poll_passes_checkpoint_as_timestamp_filter():
    seen: list[dict] = []

    def handler(r: httpx.Request):
        body = json.loads(r.content)
        seen.append(body)
        return jresp({"response": {"Attribute": []}})

    mock_http(handler)
    _misp().poll({"ts": "1700000100"})
    assert seen[0]["timestamp"] == "1700000100"


def test_misp_poll_first_run_no_timestamp():
    seen: list[dict] = []

    def handler(r: httpx.Request):
        body = json.loads(r.content)
        seen.append(body)
        return jresp({"response": {"Attribute": []}})

    mock_http(handler)
    _misp().poll({})
    assert "timestamp" not in seen[0]


def test_misp_poll_confidence_reflects_to_ids():
    mock_http(lambda r: jresp({"response": {"Attribute": MISP_ATTRS}}))
    res = _misp().poll({})
    by_uuid = {f["uuid"]: f for f in res.findings}
    assert by_uuid["a1"]["confidence"] == 70  # to_ids=True
    assert by_uuid["a3"]["confidence"] == 40  # to_ids=False


def test_misp_poll_tlp_mapping():
    mock_http(lambda r: jresp({"response": {"Attribute": MISP_ATTRS}}))
    res = _misp().poll({})
    by_uuid = {f["uuid"]: f for f in res.findings}
    assert by_uuid["a1"]["tlp"] == "AMBER"  # distribution 3
    assert by_uuid["a2"]["tlp"] == "GREEN"  # distribution 2
    assert by_uuid["a5"]["tlp"] == "WHITE"  # distribution 1


# ---------------------------------------------------------------- execute (push_ioc)
def test_misp_push_ioc_to_event():
    seen: list[dict] = []

    def handler(r: httpx.Request):
        body = json.loads(r.content)
        seen.append({"path": str(r.url.path), "body": body})
        return jresp({"Attribute": {"id": "99", "uuid": "new-uuid"}})

    mock_http(handler)
    r = _misp(cfg={"default_event": "42"}).execute("push_ioc", ["8.8.8.8"], {"type": "ip"})
    assert r["event_id"] == "42"
    assert r["pushed"][0]["attribute_id"] == "99"
    assert seen[0]["path"] == "/attributes/add/42"
    assert seen[0]["body"]["type"] == "ip-src"
    assert seen[0]["body"]["value"] == "8.8.8.8"


def test_misp_push_ioc_uses_param_event_over_default():
    mock_http(lambda r: jresp({"Attribute": {"id": "1", "uuid": "u"}}))
    r = _misp(cfg={"default_event": "42"}).execute("push_ioc", ["evil.com"], {"type": "domain", "event_id": "99"})
    assert r["event_id"] == "99"


def test_misp_push_ioc_requires_event_id():
    with pytest.raises(ConnectorError, match="event_id is required"):
        _misp().execute("push_ioc", ["8.8.8.8"], {"type": "ip"})


def test_misp_push_multiple_iocs():
    mock_http(lambda r: jresp({"Attribute": {"id": "1", "uuid": "u"}}))
    r = _misp(cfg={"default_event": "1"}).execute("push_ioc", ["1.2.3.4", "5.6.7.8"], {"type": "ip"})
    assert len(r["pushed"]) == 2


def test_misp_unsupported_action():
    with pytest.raises(ConnectorError, match="unsupported"):
        _misp().execute("delete_event", [], {})


def test_misp_push_hash_uses_sha256_type():
    seen: list[dict] = []

    def handler(r: httpx.Request):
        seen.append(json.loads(r.content))
        return jresp({"Attribute": {"id": "1", "uuid": "u"}})

    mock_http(handler)
    _misp(cfg={"default_event": "1"}).execute("push_ioc", ["a" * 64], {"type": "hash"})
    assert seen[0]["type"] == "sha256"


# ---------------------------------------------------------------- poll + ingest integration
def test_misp_poll_ingests_into_threat_indicator_store():
    mock_http(lambda r: jresp({"response": {"Attribute": MISP_ATTRS}}))
    tool_id = mk_tool("misp", "MISP poll", cfg={"url": "https://misp.corp.local"}, secrets={"auth_key": "mk"})
    with dbmod.session_scope() as db:
        out = polling.poll_tool(db, db.get(Tool, tool_id))
    assert out["ok"]
    assert out["indicators"] == 4
    with dbmod.session_scope() as db:
        indicators = db.query(ThreatIndicator).all()
        values = {i.value for i in indicators}
        assert "203.0.113.5" in values
        assert "evil.example.com" in values
        assert "a" * 64 in values
        assert "198.51.100.1" in values
        assert len(indicators) == 4


def test_misp_poll_upserts_existing_indicators():
    mock_http(lambda r: jresp({"response": {"Attribute": MISP_ATTRS[:1]}}))
    tool_id = mk_tool("misp", "MISP upsert", cfg={"url": "https://misp.corp.local"}, secrets={"auth_key": "mk"})
    with dbmod.session_scope() as db:
        polling.poll_tool(db, db.get(Tool, tool_id))
    with dbmod.session_scope() as db:
        polling.poll_tool(db, db.get(Tool, tool_id))
    with dbmod.session_scope() as db:
        indicators = db.query(ThreatIndicator).filter(ThreatIndicator.value == "203.0.113.5").all()
        assert len(indicators) == 1
        assert indicators[0].sightings == 2
