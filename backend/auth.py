"""Authentication, local-mode detection, scoping, idempotency, and snapshot helpers."""
from __future__ import annotations

import hashlib
import json
import os
import secrets
from typing import Annotated, get_args

from fastapi import Depends, Header, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from backend import llm
from backend.schema import AgentRole
from backend.storage import db, encode
from engineering.cad import freecad_artifacts
from engineering.comsol.client import solver_capabilities

TERMINAL = {"completed", "failed", "rejected", "needs_input", "cancelled"}
LOGIN_WINDOW_SECONDS = 300
LOGIN_MAX_FAILURES = 10
_login_failures: dict[str, list[float]] = {}


def is_local_mode() -> bool:
    return os.getenv("FLOWCHIP_LOCAL_MODE", "").strip().lower() in {"1", "true", "yes", "on"}


def local_identity() -> str:
    return os.getenv("FLOWCHIP_LOCAL_IDENTITY", "local").strip() or "local"


def is_loopback_request(request: Request) -> bool:
    host = (request.client.host if request.client else "").strip().lower()
    return host in {"127.0.0.1", "::1", "localhost", "testclient"}


def login_codes() -> dict[str, str]:
    raw = os.getenv("FLOWCHIP_LOGIN_CODE", "").strip()
    if not raw:
        return {}
    if raw.startswith("{"):
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            return {}
        if not isinstance(data, dict):
            return {}
        return {
            str(k).strip(): str(v).strip()
            for k, v in data.items()
            if isinstance(k, str) and isinstance(v, str) and k.strip() and len(v.strip()) >= 4
        }
    if len(raw) < 4:
        return {}
    identity = os.getenv("FLOWCHIP_LOGIN_IDENTITY", "operator").strip() or "operator"
    return {identity: raw}


def client_key(request: Request) -> str:
    if os.getenv("FLOWCHIP_TRUST_PROXY", "").strip().lower() in {"1", "true", "yes"}:
        forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        if forwarded:
            return forwarded
    return request.client.host if request.client else "unknown"


def prune_failures(ckey: str, current: float) -> list[float]:
    if len(_login_failures) > 1000:
        for k in list(_login_failures):
            kept = [ts for ts in _login_failures[k] if current - ts < LOGIN_WINDOW_SECONDS]
            if kept:
                _login_failures[k] = kept
            else:
                _login_failures.pop(k, None)
    recent = [ts for ts in _login_failures.get(ckey, []) if current - ts < LOGIN_WINDOW_SECONDS]
    if recent:
        _login_failures[ckey] = recent
    else:
        _login_failures.pop(ckey, None)
    return recent


def capabilities_payload(conn, identity: str) -> dict:
    active = llm.selected_config_summary(conn, identity)
    solver = solver_capabilities(conn, identity)
    return {
        "model_configured": active is not None,
        "active_model": active,
        "agent_runtime": "pi",
        "agent_modes": ["subagents", "team"],
        "agent_roles": list(get_args(AgentRole)),
        "templates": ["straight", "T_junction", "Y_junction", "modular", "blocks", "script"],
        "cad_formats": ["dxf", *(["step", "fcstd"] if freecad_artifacts() else [])],
        "solver_configured": solver["solver_configured"],
        "solver_mode": solver["solver_mode"],
        "compute_nodes_online": solver["compute_nodes_online"],
    }


def owner(
    request: Request,
    auth: Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))],
):
    if not auth or not auth.credentials:
        if is_local_mode() and is_loopback_request(request):
            return local_identity()
        raise HTTPException(401, "Invalid credentials", headers={"WWW-Authenticate": "Bearer"})
    raw_tokens = os.getenv("FLOWCHIP_TOKENS", "").strip()
    try:
        tokens = json.loads(raw_tokens) if raw_tokens else {}
    except json.JSONDecodeError:
        tokens = {}
    if not isinstance(tokens, dict):
        tokens = {}
    provided_bytes = hashlib.sha256(auth.credentials.encode()).digest()
    for identity, token in tokens.items():
        if isinstance(token, str) and len(token) >= 24 and secrets.compare_digest(
            hashlib.sha256(token.encode()).digest(), provided_bytes
        ):
            return identity
    codes = login_codes()
    if codes:
        token_hash = provided_bytes.hex()
        with db() as conn:
            row = conn.execute(
                "SELECT identity, code_hash FROM auth_sessions WHERE token_hash=?",
                (token_hash,),
            ).fetchone()
        if row is not None:
            expected_code = codes.get(row["identity"])
            if expected_code:
                expected_hash = hashlib.sha256(expected_code.encode()).hexdigest()
                if secrets.compare_digest(expected_hash, row["code_hash"]):
                    return row["identity"]
    raise HTTPException(401, "Invalid credentials", headers={"WWW-Authenticate": "Bearer"})


Owner = Annotated[str, Depends(owner)]
Key = Annotated[str, Header(alias="Idempotency-Key", min_length=8, max_length=128)]


def one(conn, sql: str, *args):
    row = conn.execute(sql, args).fetchone()
    if row is None:
        raise HTTPException(404, "Resource not found")
    return row


def project(conn, project_id: str, identity: str):
    return one(conn, "SELECT * FROM projects WHERE id=? AND owner=?", project_id, identity)


def scoped(conn, table: str, resource_id: str, identity: str):
    assert table in {"runs", "jobs", "artifacts"}
    return one(
        conn,
        f"SELECT t.* FROM {table} t JOIN projects p ON t.project_id=p.id WHERE t.id=? AND p.owner=?",
        resource_id,
        identity,
    )


def replay(conn, identity: str, scope: str, key: str, body):
    fingerprint = hashlib.sha256(encode(body.model_dump(mode="json")).encode()).hexdigest()
    row = conn.execute(
        "SELECT * FROM requests WHERE owner=? AND scope=? AND key=?",
        (identity, scope, key),
    ).fetchone()
    if row and row["fingerprint"] != fingerprint:
        raise HTTPException(409, "Idempotency key already used with a different body")
    return (row["resource_id"] if row else None), fingerprint


def remember(conn, identity: str, scope: str, key: str, fingerprint: str, resource_id: str):
    conn.execute("INSERT INTO requests VALUES(?,?,?,?,?)", (identity, scope, key, fingerprint, resource_id))


def snapshot(conn, row) -> dict:
    job = conn.execute("SELECT id FROM jobs WHERE run_id=?", (row["id"],)).fetchone()
    last = conn.execute("SELECT COALESCE(MAX(id),0) FROM events WHERE run_id=?", (row["id"],)).fetchone()[0]
    return {
        "id": row["id"],
        "project_id": row["project_id"],
        "thread_id": row["thread_id"],
        "can_resume_cad": bool(row["checkpoint_state"] and not job
                               and row["status"] in {"failed", "needs_input", "cancelled"}
                               and os.getenv("FLOWCHIP_CHECKPOINT_ENABLED", "1") != "0"),
        "status": row["status"],
        "answer": row["answer"],
        "error": row["error"],
        "version_id": row["version_id"],
        "parent_version_id": row["parent_id"],
        "pending": json.loads(row["pending"]) if row["pending"] else None,
        "job_id": job["id"] if job else None,
        "last_event_id": last,
        "created_at": row["created_at"],
    }
