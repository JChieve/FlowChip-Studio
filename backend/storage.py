import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4


def uid():
    return uuid4().hex


def now():
    return datetime.now(timezone.utc).isoformat()


def _json_default(value):
    if isinstance(value, BaseException):
        return f"{type(value).__name__}: {value}"
    if isinstance(value, Path):
        return str(value)
    if isinstance(value, (set, frozenset)):
        return list(value)
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def encode(value):
    return json.dumps(
        value,
        ensure_ascii=False,
        allow_nan=False,
        separators=(",", ":"),
        sort_keys=True,
        default=_json_default,
    )


def root():
    raw = (os.getenv("FLOWCHIP_DATA") or "").strip() or ".flowchip"
    return Path(raw).resolve()


@contextmanager
def db(write=False):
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


def init():
    root().mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(root() / "flowchip.sqlite3", timeout=15)
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS projects (
          id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS versions (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
          parent_id TEXT REFERENCES versions(id), parameters TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS runs (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
          thread_id TEXT NOT NULL, parent_id TEXT REFERENCES versions(id),
          message TEXT NOT NULL, status TEXT NOT NULL, pending TEXT, answer TEXT,
          version_id TEXT REFERENCES versions(id), error TEXT, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS events (
          id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id),
          type TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS events_run ON events(run_id, id);
        CREATE INDEX IF NOT EXISTS project_runs ON runs(project_id, created_at);
        CREATE TABLE IF NOT EXISTS requests (
          owner TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL,
          resource_id TEXT NOT NULL, PRIMARY KEY(owner, scope, key)
        );
        CREATE TABLE IF NOT EXISTS jobs (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
          run_id TEXT NOT NULL UNIQUE REFERENCES runs(id), version_id TEXT REFERENCES versions(id),
          state TEXT NOT NULL, stage TEXT, output TEXT, error TEXT, template_version TEXT,
          created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS jobs_queue ON jobs(state, created_at);
        CREATE TABLE IF NOT EXISTS artifacts (
          id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
          job_id TEXT NOT NULL REFERENCES jobs(id), storage_key TEXT NOT NULL,
          name TEXT NOT NULL, media_type TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS model_configs (
          id TEXT PRIMARY KEY, owner TEXT NOT NULL, config TEXT NOT NULL,
          is_default INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS owner_default_model ON model_configs(owner) WHERE is_default=1;
        CREATE TABLE IF NOT EXISTS run_model_configs (
          run_id TEXT PRIMARY KEY REFERENCES runs(id), config TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_settings (
          run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
          mode TEXT NOT NULL, models TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS agent_tasks (
          id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
          role TEXT NOT NULL, state TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0,
          skills TEXT NOT NULL, created_at TEXT NOT NULL, finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS agent_tasks_run ON agent_tasks(run_id);
        CREATE TABLE IF NOT EXISTS agent_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
          sender TEXT NOT NULL, recipient TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS agent_messages_run ON agent_messages(run_id);
        CREATE TABLE IF NOT EXISTS auth_sessions (
          token_hash TEXT PRIMARY KEY, identity TEXT NOT NULL,
          code_hash TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS compute_tokens (
          owner TEXT PRIMARY KEY,
          token_hash TEXT UNIQUE NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS compute_nodes (
          id TEXT PRIMARY KEY, hostname TEXT NOT NULL, version TEXT,
          cpu_count INTEGER NOT NULL DEFAULT 1, last_seen TEXT NOT NULL,
          owner TEXT
        );
        CREATE TABLE IF NOT EXISTS compute_tasks (
          id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL,
          template_version TEXT NOT NULL, payload TEXT NOT NULL, result TEXT,
          error TEXT, worker_node TEXT, created_at TEXT NOT NULL,
          claimed_at TEXT, finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS compute_tasks_queue ON compute_tasks(status, created_at);
        CREATE TABLE IF NOT EXISTS llm_usage (
          id TEXT PRIMARY KEY,
          owner TEXT NOT NULL,
          project_id TEXT,
          run_id TEXT,
          stage TEXT NOT NULL,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          cached_tokens INTEGER NOT NULL DEFAULT 0,
          total_tokens INTEGER NOT NULL DEFAULT 0,
          latency_ms INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS llm_usage_owner_time ON llm_usage(owner, created_at);
        CREATE INDEX IF NOT EXISTS llm_usage_project_time ON llm_usage(project_id, created_at);
        """)
        cols = {row[1] for row in conn.execute("PRAGMA table_info(compute_nodes)").fetchall()}
        if "owner" not in cols:
            conn.execute("ALTER TABLE compute_nodes ADD COLUMN owner TEXT")
        conn.execute(
            "CREATE INDEX IF NOT EXISTS compute_nodes_owner ON compute_nodes(owner, last_seen)"
        )
        conn.commit()
    finally:
        conn.close()


def event(conn, run_id, kind, **payload):
    conn.execute("INSERT INTO events(run_id,type,payload,created_at) VALUES(?,?,?,?)",
                 (run_id, kind, encode(payload), now()))


def set_run(conn, run_id, status, **fields):
    if status in {"cancelled", "failed", "needs_input", "completed", "awaiting_confirmation"}:
        conn.execute("""UPDATE agent_tasks SET state=?,finished_at=?
                        WHERE run_id=? AND state='running'""",
                     (status if status in {"failed", "cancelled", "needs_input"} else "completed", now(), run_id))
    allowed = {"pending", "answer", "version_id", "error"}
    if fields.keys() - allowed:
        raise ValueError("Invalid run fields")
    conn.execute(
        "UPDATE runs SET status=?" + "".join(f",{k}=?" for k in fields) + " WHERE id=?",
        (status, *fields.values(), run_id),
    )
    event(conn, run_id, "run.status", status=status)
