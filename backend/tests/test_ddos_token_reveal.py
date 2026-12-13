def test_saved_provider_token_requires_interactive_owner_and_fresh_mfa(superadmin, admin):
    created = superadmin.post("/api/ddos/providers", json={"name": "Edge", "provider_type": "cloudflare", "api_token": "example-token"})
    assert created.status_code == 201
    path = "/api/ddos/providers/" + created.json()["id"]
    assert "example-token" not in superadmin.get(path).text
    assert admin.post(path + "/token/reveal").status_code == 403
    assert superadmin.step_up().status_code == 200
    result = superadmin.post(path + "/token/reveal")
    assert result.status_code == 200
    assert result.json() == {"token": "example-token"}
    assert "no-store" in result.headers["cache-control"]
