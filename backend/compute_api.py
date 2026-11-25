"""Remote COMSOL compute relay API endpoints for FlowChip Studio.

Allows a local Windows workstation running COMSOL (behind NAT/firewall) to
connect outbound over HTTPS to a cloud-deployed FlowChip server, claim queued
simulation tasks, execute them via the local COMSOL MCP server, and upload
validated results back to the server.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import secrets
from typing import Annotated, Any, Literal

from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, field_validator

from backend.storage import db, encode, now, root
from engineering.comsol_client import _filter_online_nodes, write_artifacts_b64
from engineering.comsol_solver import REQUIRED_RESULT_FILES, validate_solver_result

LOG = logging.getLogger("flowchip.compute_api")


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


def _compute_auth(
    auth: Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))],
) -> str:
    expected = os.getenv("FLOWCHIP_COMPUTE_TOKEN", "").strip()
    if not expected:
        LOG.error("Compute relay request rejected: FLOWCHIP_COMPUTE_TOKEN is not configured")
        raise HTTPException(404, "COMPUTE_RELAY_NOT_ENABLED")
    if not auth or not auth.credentials:
        LOG.error("Compute relay auth failed: missing Bearer token")
        raise HTTPException(401, "Invalid compute token", headers={"WWW-Authenticate": "Bearer"})
    expected_digest = hashlib.sha256(expected.encode()).digest()
    provided_digest = hashlib.sha256(auth.credentials.encode()).digest()
    if not secrets.compare_digest(expected_digest, provided_digest):
        LOG.error("Compute relay auth failed: invalid Bearer token")
        raise HTTPException(401, "Invalid compute token", headers={"WWW-Authenticate": "Bearer"})
    return "compute-node"


def register_compute_routes(app: FastAPI) -> None:
    @app.post("/api/compute/nodes/heartbeat")
    def compute_heartbeat(body: HeartbeatInput, _: Annotated[str, Depends(_compute_auth)]):
        ts = now()
        with db(write=True) as conn:
            conn.execute(
                """INSERT INTO compute_nodes(id, hostname, version, cpu_count, last_seen)
                   VALUES(?, ?, ?, ?, ?)
                   ON CONFLICT(id) DO UPDATE SET
                     hostname=excluded.hostname,
                     version=excluded.version,
                     cpu_count=excluded.cpu_count,
                     last_seen=excluded.last_seen""",
                (body.node_id, body.hostname, body.version, body.cpu_count, ts),
            )
        return {"ok": True, "last_seen": ts}

    @app.get("/api/compute/nodes")
    def compute_nodes(_: Annotated[str, Depends(_compute_auth)]):
        with db() as conn:
            rows = conn.execute(
                "SELECT id, hostname, version, cpu_count, last_seen FROM compute_nodes ORDER BY last_seen DESC"
            ).fetchall()
        return {"nodes": _filter_online_nodes(rows)}

    @app.post("/api/compute/tasks/claim")
    def claim_compute_task(body: ClaimInput, _: Annotated[str, Depends(_compute_auth)]):
        ts = now()
        with db(write=True) as conn:
            row = conn.execute(
                """SELECT ct.* FROM compute_tasks ct
                   LEFT JOIN jobs j ON j.id = ct.job_id
                   LEFT JOIN runs r ON r.id = j.run_id
                   WHERE ct.status='queued'
                     AND (j.state IS NULL OR j.state NOT IN ('cancelled', 'failed', 'succeeded'))
                     AND (r.status IS NULL OR r.status NOT IN ('cancelled', 'failed', 'rejected'))
                   ORDER BY ct.created_at LIMIT 1""",
            ).fetchone()
            if row is None:
                return Response(status_code=204)
            conn.execute(
                "UPDATE compute_tasks SET status='running', worker_node=?, claimed_at=? WHERE id=?",
                (body.node_id, ts, row["id"]),
            )
        LOG.info(
            "Compute task claimed: task_id=%s job_id=%s node=%s template=%s",
            row["id"], row["job_id"], body.node_id, row["template_version"],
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
        _: Annotated[str, Depends(_compute_auth)],
    ):
        with db() as conn:
            row = conn.execute("SELECT * FROM compute_tasks WHERE id=?", (task_id,)).fetchone()
        if row is None:
            LOG.error("Complete rejected: task_id=%s not found (node=%s)", task_id, body.node_id)
            raise HTTPException(404, "Compute task not found")
        if row["status"] != "running":
            LOG.error(
                "Complete rejected: task_id=%s job_id=%s status=%s (expected running, node=%s)",
                task_id, row["job_id"], row["status"], body.node_id,
            )
            raise HTTPException(409, f"Compute task is not running (status={row['status']})")
        if row["worker_node"] != body.node_id:
            LOG.error(
                "Complete rejected: task_id=%s owned by %s, got %s",
                task_id, row["worker_node"], body.node_id,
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
                    task_id, row["job_id"], body.node_id,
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
                task_id, row["job_id"], body.node_id, len(body.artifacts_b64),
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
            task_id, row["job_id"], body.node_id, "solver.log" in body.artifacts_b64, err_msg,
        )
        with db(write=True) as conn:
            conn.execute(
                "UPDATE compute_tasks SET status='failed', error=?, finished_at=? WHERE id=?",
                (err_msg, now(), task_id),
            )
        return {"ok": True, "status": "failed"}