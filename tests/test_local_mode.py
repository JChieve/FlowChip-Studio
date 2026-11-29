"""Tests for FLOWCHIP_LOCAL_MODE=1 (Local Agent mode)."""
from __future__ import annotations

import importlib
import os
from pathlib import Path

from fastapi.testclient import TestClient


def test_local_mode_auth_cors_pna_and_project_flow(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("FLOWCHIP_LOCAL_MODE", "1")
    monkeypatch.setenv("FLOWCHIP_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("FLOWCHIP_LOG_DIR", str(tmp_path / "logs"))
    monkeypatch.delenv("FLOWCHIP_TOKENS", raising=False)
    monkeypatch.delenv("FLOWCHIP_LOGIN_CODE", raising=False)

    import backend.api as api_mod
    importlib.reload(api_mod)

    try:
        with TestClient(api_mod.app) as client:
            # 1. Healthz reports local_mode=True
            r_health = client.get("/healthz")
            assert r_health.status_code == 200
            body_h = r_health.json()
            assert body_h["status"] == "ok"
            assert body_h["local_mode"] is True

            # 2. Auth mode reports local_mode=True and login_code_enabled=False
            r_mode = client.get("/api/auth/mode")
            assert r_mode.status_code == 200
            assert r_mode.json() == {"login_code_enabled": False, "local_mode": True}

            # 3. CORS + Private Network Access preflight for *.qoder.zone
            r_opt = client.options(
                "/api/projects",
                headers={
                    "Origin": "https://flowchip-studio-demo.qoder.zone",
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Private-Network": "true",
                },
            )
            assert r_opt.status_code == 200
            assert r_opt.headers.get("access-control-allow-origin") == "https://flowchip-studio-demo.qoder.zone"
            assert r_opt.headers.get("access-control-allow-private-network") == "true"

            # 4. Unauthenticated loopback requests work seamlessly in local mode
            r_caps = client.get("/api/capabilities")
            assert r_caps.status_code == 200
            assert r_caps.json()["model_configured"] is False

            r_create = client.post(
                "/api/projects",
                json={"name": "Local Agent Chip"},
                headers={"Idempotency-Key": "local-mode-test-001"},
            )
            assert r_create.status_code == 201
            proj = r_create.json()
            assert proj["name"] == "Local Agent Chip"

            r_list = client.get("/api/projects")
            assert r_list.status_code == 200
            assert len(r_list.json()) == 1
    finally:
        monkeypatch.delenv("FLOWCHIP_LOCAL_MODE", raising=False)
        importlib.reload(api_mod)
