"""Versioned SQLite schema migrations using PRAGMA user_version.

Ensures seamless, zero-data-loss upgrades when desktop users install newer
versions of FlowChipStudio.exe over existing FlowChipData directories.
"""
from __future__ import annotations

import logging
import sqlite3

from backend.storage.db import root

LOG = logging.getLogger("flowchip.migrations")
LATEST_SCHEMA_VERSION = 6


def _has_column(conn: sqlite3.Connection, table: str, column: str) -> bool:
    return any(row[1] == column for row in conn.execute(f"PRAGMA table_info({table})").fetchall())


def _migrate_v1(conn: sqlite3.Connection) -> None:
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


def _migrate_v2(conn: sqlite3.Connection) -> None:
    if not _has_column(conn, "compute_nodes", "owner"):
        conn.execute("ALTER TABLE compute_nodes ADD COLUMN owner TEXT")
    conn.execute("CREATE INDEX IF NOT EXISTS compute_nodes_owner ON compute_nodes(owner, last_seen)")
    if not _has_column(conn, "runs", "checkpoint_state"):
        conn.execute("ALTER TABLE runs ADD COLUMN checkpoint_state TEXT")
    if not _has_column(conn, "model_configs", "tier"):
        conn.execute("ALTER TABLE model_configs ADD COLUMN tier TEXT NOT NULL DEFAULT 'main'")


def _migrate_v3(conn: sqlite3.Connection) -> None:
    conn.executescript("""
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
    """)


def _migrate_v4(conn: sqlite3.Connection) -> None:
    conn.executescript("""
    CREATE TABLE IF NOT EXISTS engineering_principles (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      category TEXT NOT NULL,
      tags TEXT NOT NULL,
      principle TEXT NOT NULL,
      source TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      hit_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS engineering_principles_owner ON engineering_principles(owner, enabled, created_at);
    CREATE TABLE IF NOT EXISTS engineering_principle_seeds (
      owner TEXT PRIMARY KEY,
      seeded_at TEXT NOT NULL
    );
    """)


def _migrate_v5(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS run_scheduler (
        run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        engine TEXT NOT NULL CHECK(engine IN ('legacy','pi')))""")


def _migrate_v6(conn: sqlite3.Connection) -> None:
    """v3.0.0: Persist per-model health/timeout status & per-model parameter overrides in SQLite."""
    conn.execute("""
        CREATE TABLE IF NOT EXISTS model_health (
            owner TEXT NOT NULL,
            selection_key TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('ok', 'timeout', 'error')),
            latency_ms INTEGER,
            error TEXT,
            detail TEXT,
            vision INTEGER NOT NULL DEFAULT 0,
            checked_at REAL NOT NULL,
            PRIMARY KEY (owner, selection_key)
        )
    """)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS model_overrides (
            owner TEXT NOT NULL,
            selection_key TEXT NOT NULL,
            max_tokens INTEGER,
            timeout REAL,
            temperature REAL,
            enabled INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (owner, selection_key)
        )
    """)


MIGRATIONS = [
    (1, _migrate_v1),
    (2, _migrate_v2),
    (3, _migrate_v3),
    (4, _migrate_v4),
    (5, _migrate_v5),
    (6, _migrate_v6),
]


def init() -> None:
    """Initialize SQLite WAL database and run all pending schema migrations idempotently."""
    from filelock import FileLock

    root().mkdir(parents=True, exist_ok=True)
    with FileLock(str(root() / "db-migrate.lock"), timeout=30):
        conn = sqlite3.connect(root() / "flowchip.sqlite3", timeout=15)
        try:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            current = int(conn.execute("PRAGMA user_version").fetchone()[0])
            for version, fn in MIGRATIONS:
                if current < version:
                    LOG.info("Applying SQLite schema migration v%d -> v%d", current, version)
                    fn(conn)
                    conn.execute(f"PRAGMA user_version = {version}")
                    conn.commit()
                    current = version
        finally:
            conn.close()
