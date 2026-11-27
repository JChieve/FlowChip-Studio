"""Remote COMSOL compute relay API endpoints for FlowChip Studio.

Supports both:
  1. Per-user personal compute tokens (stored hashed in `compute_tokens`),
     so each user's local COMSOL relay only claims tasks owned by that user.
  2. Optional global shared token (`FLOWCHIP_COMPUTE_TOKEN`) for internal testing.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import secrets
import threading
from dataclasses import dataclass
from typing import Annotated, Any, Callable, Literal

from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, field_validator

from backend.storage import db, encode, now, root
from engineering.comsol_client import _filter_online_nodes, write_artifacts_b64
from engineering.comsol_solver import REQUIRED_RESULT_FILES, validate_solver_result

LOG = logging.getLogger("flowchip.compute_api")
_SCHEMA_LOCK = threading.Lock()
_SCHEMA_READY = False


@dataclass(frozen=True)
class ComputeIdentity:
    owner: str | None  # None means global shared node (FLOWCHIP_COMPUTE_TOKEN)
    is_global: bool


class HeartbeatInput(BaseModel):
    node_id: str = Field(min_length=2, max_length=128)
    hostname: str = Field(min_length=1, max_length=128)
    version: str | None = Field(default=None, max_length=256)
    cpu_count: int = Field(default=1, ge=1, le=512)


class ClaimInput(BaseModel):
    node_id: str = Field(min_length=2, max_length=128)


class CompleteTaskInput(BaseModel):
    node_id: str = Field(min_length=2, max_length=128)
    status: Literal["succeeded", "failed"]
    result: dict[str, Any] | None = None
    artifacts_b64: dict[str, str] = Field(default_factory=dict)
    error: str | None = Field(default=None, max_length=8000)

    @field_validator("error", mode="before")
    @classmethod
    def _truncate_error(cls, value: Any) -> str | None:
        if value is None:
            return None
        text = str(value).strip()
        return text[:8000] if text else None


def _ensure_compute_schema() -> None:
    """Idempotently ensure multi-user compute token table and node owner column exist."""
    global _SCHEMA_READY
    if _SCHEMA_READY:
        return
    with _SCHEMA_LOCK:
        if _SCHEMA_READY:
            return
        with db(write=True) as conn:
            conn.execute(
                """CREATE TABLE IF NOT EXISTS compute_tokens (
                       owner TEXT PRIMARY KEY,
                       token_hash TEXT UNIQUE NOT NULL,
                       created_at TEXT NOT NULL
                   )"""
            )
            cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(compute_nodes)").fetchall()
            }
            if "owner" not in cols:
                conn.execute("ALTER TABLE compute_nodes ADD COLUMN owner TEXT")
        _SCHEMA_READY = True


def _scoped_node_id(identity: ComputeIdentity, raw_node_id: str) -> str:
    if identity.is_global or not identity.owner:
        return raw_node_id
    return f"{identity.owner}:{raw_node_id}"


def _relay_enabled() -> bool:
    return (
        os.getenv("FLOWCHIP_COMSOL_MODE", "").strip().lower() == "relay"
        or bool(os.getenv("FLOWCHIP_COMPUTE_TOKEN", "").strip())
    )


def _compute_auth(
    auth: Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))],
) -> ComputeIdentity:
    if not _relay_enabled():
        LOG.error("Compute relay request rejected: relay mode is not enabled")
        raise HTTPException(404, "COMPUTE_RELAY_NOT_ENABLED")
    if not auth or not auth.credentials:
        LOG.error("Compute relay auth failed: missing Bearer token")
        raise HTTPException(401, "Invalid compute token", headers={"WWW-Authenticate": "Bearer"})

    _ensure_compute_schema()
    provided_digest = hashlib.sha256(auth.credentials.encode()).digest()

    # 1. 优先校验个人 Compute Token（多用户隔离）
    token_hash = provided_digest.hex()
    with db() as conn:
        row = conn.execute(
            "SELECT owner FROM compute_tokens WHERE token_hash=?",
            (token_hash,),
        ).fetchone()
    if row is not None:
        return ComputeIdentity(owner=row["owner"], is_global=False)

    # 2. 兼容全局 FLOWCHIP_COMPUTE_TOKEN（仅内部测试使用，公布时删除该环境变量即可关闭）
    expected = os.getenv("FLOWCHIP_COMPUTE_TOKEN", "").strip()
    if expected:
        expected_digest = hashlib.sha256(expected.encode()).digest()
        if secrets.compare_digest(expected_digest, provided_digest):
            return ComputeIdentity(owner=None, is_global=True)

    LOG.error("Compute relay auth failed: invalid Bearer token")
    raise HTTPException(401, "Invalid compute token", headers={"WWW-Authenticate": "Bearer"})


def register_compute_routes(app: FastAPI, owner_dep: Callable[..., str] | None = None) -> None:
    # --- 面向已登录用户的个人算力配置接口 ---
    if owner_dep is not None:
        @app.post("/api/compute/token")
        def rotate_personal_compute_token(identity: Annotated[str, Depends(owner_dep)]):
            """为当前登录用户生成或重置个人 COMSOL Relay Token（仅本次明文返回）。"""
            _ensure_compute_schema()
            token = f"fc_{secrets.token_urlsafe(32)}"
            token_hash = hashlib.sha256(token.encode()).hexdigest()
            ts = now()
            with db(write=True) as conn:
                conn.execute(
                    """INSERT INTO compute_tokens(owner, token_hash, created_at)
                       VALUES(?, ?, ?)
                       ON CONFLICT(owner) DO UPDATE SET
                         token_hash=excluded.token_hash,
                         created_at=excluded.created_at""",
                    (identity, token_hash, ts),
                )
            LOG.info("Rotated personal compute token for owner=%s", identity)
            return {"token": token, "created_at": ts}

        @app.delete("/api/compute/token")
        def revoke_personal_compute_token(identity: Annotated[str, Depends(owner_dep)]):
            """吊销当前登录用户的个人 COMSOL Relay Token。"""
            _ensure_compute_schema()
            with db(write=True) as conn:
                conn.execute("DELETE FROM compute_tokens WHERE owner=?", (identity,))
            LOG.info("Revoked personal compute token for owner=%s", identity)
            return {"revoked": True}

        @app.get("/api/compute/my-nodes")
        def my_compute_nodes(identity: Annotated[str, Depends(owner_dep)]):
            """查询当前登录用户可用的在线 COMSOL 节点（含个人节点与可选全局节点）。"""
            _ensure_compute_schema()
            with db() as conn:
                rows = conn.execute(
                    """SELECT id, hostname, version, cpu_count, last_seen, owner
                       FROM compute_nodes
                       WHERE owner=? OR owner IS NULL
                       ORDER BY last_seen DESC""",
                    (identity,),
                ).fetchall()
                has_token = (
                    conn.execute(
                        "SELECT 1 FROM compute_tokens WHERE owner=?",
                        (identity,),
                    ).fetchone()
                    is not None
                )
            return {"has_personal_token": has_token, "nodes": _filter_online_nodes(rows)}

    # --- 面向本地 comsol_relay.py 的出站接口 ---
    @app.post("/api/compute/nodes/heartbeat")
    def compute_heartbeat(
        body: HeartbeatInput,
        compute_id: Annotated[ComputeIdentity, Depends(_compute_auth)],
    ):
        _ensure_compute_schema()
        ts = now()
        scoped_id = _scoped_node_id(compute_id, body.node_id)
        with db(write=True) as conn:
            conn.execute(
                """INSERT INTO compute_nodes(id, hostname, version, cpu_count, last_seen, owner)
                   VALUES(?, ?, ?, ?, ?, ?)
                   ON CONFLICT(id) DO UPDATE SET
                     hostname=excluded.hostname,
                     version=excluded.version,
                     cpu_count=excluded.cpu_count,
                     last_seen=excluded.last_seen,
                     owner=excluded.owner""",
                (scoped_id, body.hostname, body.version, body.cpu_count, ts, compute_id.owner),
            )
        return {"ok": True, "last_seen": ts}

    @app.get("/api/compute/nodes")
    def compute_nodes(compute_id: Annotated[ComputeIdentity, Depends(_compute_auth)]):
        _ensure_compute_schema()
        with db() as conn:
            if compute_id.is_global:
                rows = conn.execute(
                    "SELECT id, hostname, version, cpu_count, last_seen, owner FROM compute_nodes ORDER BY last_seen DESC"
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT id, hostname, version, cpu_count, last_seen, owner FROM compute_nodes WHERE owner=? ORDER BY last_seen DESC",
                    (compute_id.owner,),
                ).fetchall()
        return {"nodes": _filter_online_nodes(rows)}

    @app.post("/api/compute/tasks/claim")
    def claim_compute_task(
        body: ClaimInput,
        compute_id: Annotated[ComputeIdentity, Depends(_compute_auth)],
    ):
        _ensure_compute_schema()
        ts = now()
        scoped_id = _scoped_node_id(compute_id, body.node_id)
        with db(write=True) as conn:
            if compute_id.is_global:
                row = conn.execute(
                    """SELECT ct.* FROM compute_tasks ct
                       LEFT JOIN jobs j ON j.id = ct.job_id
                       LEFT JOIN runs r ON r.id = j.run_id
                       WHERE ct.status='queued'
                         AND (j.state IS NULL OR j.state NOT IN ('cancelled', 'failed', 'succeeded'))
                         AND (r.status IS NULL OR r.status NOT IN ('cancelled', 'failed', 'rejected'))
                       ORDER BY ct.created_at LIMIT 1""",
                ).fetchone()
            else:
                row = conn.execute(
                    """SELECT ct.* FROM compute_tasks ct
                       JOIN jobs j ON j.id = ct.job_id
                       JOIN projects p ON p.id = j.project_id
                       LEFT JOIN runs r ON r.id = j.run_id
                       WHERE ct.status='queued'
                         AND p.owner = ?
                         AND j.state NOT IN ('cancelled', 'failed', 'succeeded')
                         AND (r.status IS NULL OR r.status NOT IN ('cancelled', 'failed', 'rejected'))
                       ORDER BY ct.created_at LIMIT 1""",
                    (compute_id.owner,),
                ).fetchone()
            if row is None:
                return Response(status_code=204)
            conn.execute(
                "UPDATE compute_tasks SET status='running', worker_node=?, claimed_at=? WHERE id=?",
                (scoped_id, ts, row["id"]),
            )
        LOG.info(
            "Compute task claimed: task_id=%s job_id=%s node=%s owner=%s template=%s",
            row["id"], row["job_id"], scoped_id, compute_id.owner or "global", row["template_version"],
        )
        return {
            "task_id": row["id"],
            "job_id": row["job_id"],
            "template_version": row["template_version"],
            "payload": json.loads(row["payload"]),
        }

    @app.post("/api/compute/tasks/{task_id}/complete")
    def complete_compute_task(
        task_id: str,
        body: CompleteTaskInput,
        compute_id: Annotated[ComputeIdentity, Depends(_compute_auth)],
    ):
        _ensure_compute_schema()
        scoped_id = _scoped_node_id(compute_id, body.node_id)
        with db() as conn:
            row = conn.execute("SELECT * FROM compute_tasks WHERE id=?", (task_id,)).fetchone()
        if row is None:
            LOG.error("Complete rejected: task_id=%s not found (node=%s)", task_id, scoped_id)
            raise HTTPException(404, "Compute task not found")
        if row["status"] != "running":
            LOG.error(
                "Complete rejected: task_id=%s job_id=%s status=%s (expected running, node=%s)",
                task_id, row["job_id"], row["status"], scoped_id,
            )
            raise HTTPException(409, f"Compute task is not running (status={row['status']})")
        if row["worker_node"] != scoped_id:
            LOG.error(
                "Complete rejected: task_id=%s owned by %s, got %s",
                task_id, row["worker_node"], scoped_id,
            )
            raise HTTPException(403, "Task is owned by a different compute node")

        jobs_root = (root() / "jobs").resolve()
        job_dir = (jobs_root / row["job_id"]).resolve()
        if not job_dir.is_relative_to(jobs_root):
            LOG.error("Complete rejected: invalid job_dir for job_id=%s", row["job_id"])
            raise HTTPException(400, "Invalid job directory")

        if body.status == "succeeded":
            if not body.result:
                LOG.error("Complete rejected: task_id=%s job_id=%s missing result payload", task_id, row["job_id"])
                raise HTTPException(422, "Missing result payload for succeeded task")
            try:
                validated = validate_solver_result(body.result, row["template_version"])
                write_artifacts_b64(job_dir, body.artifacts_b64)
                missing = [
                    name for name in REQUIRED_RESULT_FILES
                    if not (job_dir / name).is_file() or (job_dir / name).stat().st_size <= 0
                ]
                if missing:
                    raise ValueError(f"Missing or empty result files: {', '.join(missing)}")
            except Exception as exc:
                LOG.exception(
                    "Compute task artifact/result validation failed: task_id=%s job_id=%s node=%s",
                    task_id, row["job_id"], scoped_id,
                )
                with db(write=True) as conn:
                    conn.execute(
                        "UPDATE compute_tasks SET status='failed', error=?, finished_at=? WHERE id=?",
                        (f"Artifact validation failed: {exc}", now(), task_id),
                    )
                raise HTTPException(422, f"Invalid simulation artifacts: {exc}") from None
            with db(write=True) as conn:
                conn.execute(
                    "UPDATE compute_tasks SET status='succeeded', result=?, finished_at=? WHERE id=?",
                    (encode(validated), now(), task_id),
                )
            LOG.info(
                "Compute task succeeded: task_id=%s job_id=%s node=%s artifacts=%d",
                task_id, row["job_id"], scoped_id, len(body.artifacts_b64),
            )
            return {"ok": True, "status": "succeeded"}

        if "solver.log" in body.artifacts_b64:
            try:
                write_artifacts_b64(job_dir, {"solver.log": body.artifacts_b64["solver.log"]})
            except Exception:
                LOG.exception(
                    "Failed to persist solver.log for failed task_id=%s job_id=%s",
                    task_id, row["job_id"],
                )
        err_msg = body.error or "Remote COMSOL solver failed"
        LOG.error(
            "Compute task reported failed: task_id=%s job_id=%s node=%s has_solver_log=%s error=%s",
            task_id, row["job_id"], scoped_id, "solver.log" in body.artifacts_b64, err_msg,
        )
        with db(write=True) as conn:
            conn.execute(
                "UPDATE compute_tasks SET status='failed', error=?, finished_at=? WHERE id=?",
                (err_msg, now(), task_id),
            )
        return {"ok": True, "status": "failed"}