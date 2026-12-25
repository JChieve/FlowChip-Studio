"""SQLite WAL connection, transaction context, checkpoint helpers, and disk cleanup."""
from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4


def uid() -> str:
    return uuid4().hex


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _json_default(value: Any) -> Any:
    if isinstance(value, BaseException):
        return f"{type(value).__name__}: {value}"
    if isinstance(value, Path):
        return str(value)
    if isinstance(value, (set, frozenset)):
        return list(value)
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def encode(value: Any) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        allow_nan=False,
        separators=(",", ":"),
        sort_keys=True,
        default=_json_default,
    )


def root() -> Path:
    raw = (os.getenv("FLOWCHIP_DATA") or "").strip() or ".flowchip"
    return Path(raw).resolve()


@contextmanager
def db(write: bool = False):
    root().mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(root() / "flowchip.sqlite3", timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA busy_timeout=15000")
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield conn
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


def event(conn, run_id: str, kind: str, **payload: Any) -> None:
    conn.execute(
        "INSERT INTO events(run_id,type,payload,created_at) VALUES(?,?,?,?)",
        (run_id, kind, encode(payload), now()),
    )


def set_run(conn, run_id: str, status: str, **fields: Any) -> None:
    if status in {"cancelled", "failed", "needs_input", "completed", "awaiting_confirmation"}:
        conn.execute(
            """UPDATE agent_tasks SET state=?,finished_at=?
               WHERE run_id=? AND state='running'""",
            (status if status in {"failed", "cancelled", "needs_input"} else "completed", now(), run_id),
        )
    allowed = {"pending", "answer", "version_id", "error", "checkpoint_state"}
    if fields.keys() - allowed:
        raise ValueError(f"Invalid run fields: {fields.keys() - allowed}")
    conn.execute(
        "UPDATE runs SET status=?" + "".join(f",{k}=?" for k in fields) + " WHERE id=?",
        (status, *fields.values(), run_id),
    )
    event(conn, run_id, "run.status", status=status)


def load_thread_checkpoint(conn, project_id: str, thread_id: str) -> dict[str, Any] | None:
    """Return the latest active checkpoint_state for a thread (e.g. awaiting COMSOL clarification)."""
    row = conn.execute(
        """SELECT checkpoint_state FROM runs
           WHERE project_id=? AND thread_id=? AND status='needs_input' AND checkpoint_state IS NOT NULL
           ORDER BY created_at DESC LIMIT 1""",
        (project_id, thread_id),
    ).fetchone()
    if row is None or not row["checkpoint_state"]:
        return None
    try:
        data = json.loads(row["checkpoint_state"])
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def load_last_simulation_summary(conn, project_id: str) -> dict[str, Any] | None:
    """Fetch the latest succeeded simulation metrics for closed-loop optimization."""
    row = conn.execute(
        """SELECT j.id AS job_id, j.output, j.finished_at, v.parameters
           FROM jobs j
           LEFT JOIN versions v ON v.id = j.version_id
           WHERE j.project_id=? AND j.state='succeeded' AND j.output IS NOT NULL
           ORDER BY j.finished_at DESC LIMIT 1""",
        (project_id,),
    ).fetchone()
    if row is None:
        return None
    try:
        out = json.loads(row["output"])
    except Exception:
        return None
    if not isinstance(out, dict) or out.get("simulation_status") != "succeeded":
        return None
    sim_params = None
    if row["parameters"]:
        try:
            sim_params = json.loads(row["parameters"]).get("simulation")
        except Exception:
            sim_params = None
    result_dict = out.get("result") if isinstance(out.get("result"), dict) else {}
    return {
        "job_id": row["job_id"],
        "finished_at": row["finished_at"],
        "metrics": result_dict.get("metrics") or out.get("metrics") or {},
        "simulation_params": sim_params,
    }


_HEAVY_ARTIFACT_NAMES = {"solution.mph", "sim_field_3d.json"}


def storage_stats() -> dict[str, Any]:
    """Compute local data directory usage for desktop storage management."""
    base = root()
    jobs_dir = base / "jobs"
    total_bytes = 0
    heavy_bytes = 0
    heavy_files = 0
    job_count = 0
    if jobs_dir.is_dir():
        for entry in jobs_dir.iterdir():
            if entry.is_dir():
                job_count += 1
                for f in entry.rglob("*"):
                    if f.is_file():
                        sz = f.stat().st_size
                        total_bytes += sz
                        if f.name in _HEAVY_ARTIFACT_NAMES:
                            heavy_bytes += sz
                            heavy_files += 1
    db_file = base / "flowchip.sqlite3"
    db_bytes = db_file.stat().st_size if db_file.is_file() else 0
    return {
        "data_dir": str(base),
        "db_size_mb": round(db_bytes / (1024 * 1024), 2),
        "jobs_size_mb": round(total_bytes / (1024 * 1024), 2),
        "heavy_cache_mb": round(heavy_bytes / (1024 * 1024), 2),
        "heavy_file_count": heavy_files,
        "job_count": job_count,
    }


def cleanup_heavy_artifacts(keep_latest_jobs: int = 3) -> dict[str, Any]:
    """Remove bulky .mph and sim_field_3d.json from older jobs while preserving CAD & metrics."""
    base = root()
    jobs_dir = base / "jobs"
    removed_files = 0
    freed_bytes = 0
    if not jobs_dir.is_dir():
        return {"removed_files": 0, "freed_mb": 0.0}

    dirs = sorted(
        [d for d in jobs_dir.iterdir() if d.is_dir()],
        key=lambda d: d.stat().st_mtime,
        reverse=True,
    )
    removed_pairs: list[tuple[str, str]] = []
    for old_dir in dirs[max(0, int(keep_latest_jobs)):]:
        for name in _HEAVY_ARTIFACT_NAMES:
            target = old_dir / name
            if target.is_file():
                try:
                    sz = target.stat().st_size
                    target.unlink()
                    removed_files += 1
                    freed_bytes += sz
                    removed_pairs.append((old_dir.name, name))
                except OSError:
                    pass
    if removed_pairs:
        try:
            with db(write=True) as conn:
                conn.executemany(
                    "DELETE FROM artifacts WHERE job_id=? AND filename=?",
                    removed_pairs,
                )
        except Exception:
            pass
    return {
        "removed_files": removed_files,
        "freed_mb": round(freed_bytes / (1024 * 1024), 2),
    }
