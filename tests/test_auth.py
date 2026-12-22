import json

import pytest
from fastapi.testclient import TestClient

from backend import auth as backend_api
from backend.api import app


@pytest.fixture
def anon_client(tmp_path, monkeypatch):
    monkeypatch.setenv("FLOWCHIP_DATA", str(tmp_path))
    monkeypatch.delenv("FLOWCHIP_TOKENS", raising=False)
    monkeypatch.delenv("FLOWCHIP_LOGIN_CODE", raising=False)
    monkeypatch.delenv("FLOWCHIP_LOGIN_IDENTITY", raising=False)
    monkeypatch.delenv("FLOWCHIP_LLM_KEY", raising=False)
    monkeypatch.delenv("DASHSCOPE_API_KEY", raising=False)
    monkeypatch.delenv("FLOWCHIP_LLM_PROVIDER", raising=False)
    monkeypatch.delenv("FLOWCHIP_LLM_MODEL", raising=False)
    backend_api._login_failures.clear()
    with TestClient(app) as client:
        yield client
    backend_api._login_failures.clear()


def test_login_code_disabled_by_default(anon_client):
    assert anon_client.get("/api/auth/mode").json() == {"login_code_enabled": False}
    res = anon_client.post("/api/auth/login", json={"code": "anything"})
    assert res.status_code == 404
    assert res.json()["detail"] == "LOGIN_CODE_NOT_ENABLED"


def test_single_login_code_connects_backend_and_llm(anon_client, monkeypatch):
    monkeypatch.setenv("FLOWCHIP_LOGIN_CODE", "chip2026")
    monkeypatch.setenv("FLOWCHIP_LLM_KEY", "test-llm-secret")
    monkeypatch.setenv("FLOWCHIP_LLM_PROVIDER", "deepseek")
    monkeypatch.setenv("FLOWCHIP_LLM_MODEL", "deepseek-chat")

    assert anon_client.get("/api/auth/mode").json() == {"login_code_enabled": True}

    bad = anon_client.post("/api/auth/login", json={"code": "wrong-code"})
    assert bad.status_code == 401
    assert bad.json()["detail"] == "INVALID_LOGIN_CODE"

    ok = anon_client.post("/api/auth/login", json={"code": "chip2026"})
    assert ok.status_code == 200, ok.text
    payload = ok.json()
    assert payload["identity"] == "operator"
    assert len(payload["token"]) >= 32
    assert payload["capabilities"]["model_configured"] is True
    assert payload["capabilities"]["active_model"] == {
        "name": "Environment",
        "provider": "deepseek",
        "model": "deepseek-chat",
        "source": "env",
    }

    headers = {"Authorization": f"Bearer {payload['token']}"}
    caps = anon_client.get("/api/capabilities", headers=headers)
    assert caps.status_code == 200
    assert caps.json()["model_configured"] is True

    created = anon_client.post(
        "/api/projects",
        json={"name": "LoginCodeProject"},
        headers=headers | {"Idempotency-Key": "login-code-proj-1"},
    )
    assert created.status_code == 201
    assert created.json()["name"] == "LoginCodeProject"

    # Rotating the login code immediately invalidates previous sessions.
    monkeypatch.setenv("FLOWCHIP_LOGIN_CODE", "newcode99")
    assert anon_client.get("/api/capabilities", headers=headers).status_code == 401

    # Restore and test explicit logout.
    monkeypatch.setenv("FLOWCHIP_LOGIN_CODE", "chip2026")
    assert anon_client.get("/api/capabilities", headers=headers).status_code == 200
    out = anon_client.post("/api/auth/logout", headers=headers)
    assert out.status_code == 200
    assert anon_client.get("/api/capabilities", headers=headers).status_code == 401


def test_multi_user_login_codes_isolate_owners(anon_client, monkeypatch):
    monkeypatch.setenv("FLOWCHIP_LOGIN_CODE", json.dumps({"alice": "alice2026", "bob": "bob2026"}))

    alice_token = anon_client.post("/api/auth/login", json={"code": "alice2026"}).json()["token"]
    bob_token = anon_client.post("/api/auth/login", json={"code": "bob2026"}).json()["token"]

    alice_headers = {"Authorization": f"Bearer {alice_token}"}
    bob_headers = {"Authorization": f"Bearer {bob_token}"}

    res = anon_client.post(
        "/api/projects",
        json={"name": "AliceChip"},
        headers=alice_headers | {"Idempotency-Key": "alice-proj-1"},
    )
    assert res.status_code == 201
    assert len(anon_client.get("/api/projects", headers=alice_headers).json()) == 1
    assert anon_client.get("/api/projects", headers=bob_headers).json() == []


def test_login_code_rate_limit(anon_client, monkeypatch):
    monkeypatch.setenv("FLOWCHIP_LOGIN_CODE", "secret2026")
    for _ in range(backend_api.LOGIN_MAX_FAILURES):
        res = anon_client.post("/api/auth/login", json={"code": "wrong"})
        assert res.status_code == 401
    blocked = anon_client.post("/api/auth/login", json={"code": "secret2026"})
    assert blocked.status_code == 429
    assert blocked.json()["detail"] == "TOO_MANY_LOGIN_ATTEMPTS"
