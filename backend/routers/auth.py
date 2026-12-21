"""Health, authentication, and capabilities routes."""
from __future__ import annotations

import hashlib
import logging
import secrets
import time
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from backend.auth import (
    LOGIN_MAX_FAILURES,
    Owner,
    _login_failures,
    capabilities_payload,
    client_key,
    is_local_mode,
    login_codes,
    prune_failures,
)
from backend.schema import LoginCodeInput
from backend.storage import db, now, root

LOG = logging.getLogger("flowchip.api.auth")


def register_auth_routes(app: FastAPI) -> None:
    @app.get("/healthz")
    def health():
        with db() as conn:
            conn.execute("SELECT 1 FROM projects LIMIT 1").fetchone()
        if is_local_mode():
            return {"status": "ok", "local_mode": True, "data_dir": str(root())}
        return {"status": "ok"}

    @app.get("/api/auth/mode")
    def auth_mode():
        if is_local_mode():
            return {"login_code_enabled": False, "local_mode": True}
        return {"login_code_enabled": bool(login_codes())}

    @app.post("/api/auth/login")
    def login_with_code(body: LoginCodeInput, request: Request):
        codes = login_codes()
        if not codes:
            raise HTTPException(404, "LOGIN_CODE_NOT_ENABLED")
        ckey = client_key(request)
        current = time.monotonic()
        recent = prune_failures(ckey, current)
        if len(recent) >= LOGIN_MAX_FAILURES:
            LOG.warning("Login rate-limited for client=%s", ckey)
            raise HTTPException(429, "TOO_MANY_LOGIN_ATTEMPTS")
        provided_digest = hashlib.sha256(body.code.encode()).digest()
        matched_identity = None
        matched_code_hash = None
        for identity, expected_code in codes.items():
            expected_digest = hashlib.sha256(expected_code.encode()).digest()
            if secrets.compare_digest(expected_digest, provided_digest):
                matched_identity = identity
                matched_code_hash = expected_digest.hex()
                break
        if matched_identity is None:
            recent.append(current)
            _login_failures[ckey] = recent
            LOG.warning("Invalid login code attempt from client=%s", ckey)
            raise HTTPException(401, "INVALID_LOGIN_CODE")
        _login_failures.pop(ckey, None)
        token = secrets.token_urlsafe(36)
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        with db(write=True) as conn:
            conn.execute(
                "INSERT INTO auth_sessions VALUES(?,?,?,?)",
                (token_hash, matched_identity, matched_code_hash, now()),
            )
            caps = capabilities_payload(conn, matched_identity)
        return {"token": token, "identity": matched_identity, "capabilities": caps}

    @app.post("/api/auth/logout")
    def logout(auth: Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))]):
        if auth and auth.credentials:
            token_hash = hashlib.sha256(auth.credentials.encode()).hexdigest()
            with db(write=True) as conn:
                conn.execute("DELETE FROM auth_sessions WHERE token_hash=?", (token_hash,))
        return {"logged_out": True}

    @app.get("/api/capabilities")
    def capabilities(identity: Owner):
        with db() as conn:
            return capabilities_payload(conn, identity)
