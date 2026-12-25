"""Backend-owned compute relay queue helpers (decoupled from engineering.comsol.client)."""
from __future__ import annotations

import json
import logging
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backend.storage import db, encode, now, uid
from engineering.comsol.solver import validate_solver_result

LOG = logging.getLogger("flowchip.compute_relay")
RELAY_HEARTBEAT_TTL_SECONDS = 90


def filter_online_nodes(rows) -> list[dict[str, Any]]:
    cutoff = datetime.now(timezone.utc).timestamp() - RELAY_HEARTBEAT_TTL_SECONDS
    online: list[dict[str, Any]] = []
    for row in rows:
        try:
            ts = datetime.fromisoformat(row["last_seen"]).timestamp()
            if ts >= cutoff:
                online.append(dict(row))
        except Exception:
            continue
    return online


def solve_via_relay(
    job_id: str,
    directory: Path,
    template_version: str,
    timeout: int,
    *,
    inputs: dict[str, Any],
    write_artifacts_fn,
) -> dict[str, Any]:
    task_id = uid()
    with db(write=True) as conn:
        job_row = conn.execute("SELECT state FROM jobs WHERE id=?", (job_id,)).fetchone()
        if job_row is not None and job_row["state"] == "cancelled":
            raise RuntimeError("USER_CANCELLED")
        conn.execute(
            """INSERT INTO compute_tasks(id, job_id, status, template_version, payload, created_at)
               VALUES(?, ?, 'queued', ?, ?, ?)""",
            (task_id, job_id, template_version, encode(inputs), now()),
        )
    LOG.info("Queued relay compute task: task_id=%s job_id=%s template=%s", task_id, job_id, template_version)

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with db() as conn:
            row = conn.execute(
                "SELECT status, result, error FROM compute_tasks WHERE id=?",
                (task_id,),
            ).fetchone()
            job_row = conn.execute("SELECT state FROM jobs WHERE id=?", (job_id,)).fetchone()
        if row is None:
            LOG.error("Relay compute task disappeared: task_id=%s job_id=%s", task_id, job_id)
            raise RuntimeError("Compute relay task disappeared")
        if row["status"] == "cancelled" or (job_row is not None and job_row["state"] == "cancelled"):
            with db(write=True) as conn:
                conn.execute(
                    "UPDATE compute_tasks SET status='cancelled', error='USER_CANCELLED', finished_at=? "
                    "WHERE id=? AND status IN ('queued','running')",
                    (now(), task_id),
                )
            LOG.info("Relay compute task cancelled: task_id=%s job_id=%s", task_id, job_id)
            raise RuntimeError("USER_CANCELLED")
        if row["status"] == "succeeded":
            raw_result = json.loads(row["result"])
            if isinstance(raw_result, dict) and isinstance(raw_result.get("result"), dict):
                artifacts_b64 = raw_result.get("artifacts_b64") or {}
                if isinstance(artifacts_b64, dict) and artifacts_b64:
                    write_artifacts_fn(directory, artifacts_b64)
                result = raw_result["result"]
            else:
                result = raw_result
            LOG.info("Relay compute task succeeded: task_id=%s job_id=%s", task_id, job_id)
            return validate_solver_result(result, template_version)
        if row["status"] == "failed":
            err_msg = row["error"] or "Remote COMSOL compute failed"
            LOG.error("Relay compute task failed: task_id=%s job_id=%s error=%s", task_id, job_id, err_msg)
            raise RuntimeError(err_msg)
        time.sleep(1.0)

    with db(write=True) as conn:
        conn.execute(
            "UPDATE compute_tasks SET status='failed', error='SOLVER_TIMEOUT', finished_at=? WHERE id=? AND status IN ('queued','running')",
            (now(), task_id),
        )
    LOG.error("Relay compute task timed out after %ss: task_id=%s job_id=%s", timeout, task_id, job_id)
    raise subprocess.TimeoutExpired(cmd="comsol_relay", timeout=timeout)
