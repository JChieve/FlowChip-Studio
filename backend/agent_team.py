"""Trusted local role definitions, per-run model snapshots and task ownership."""
from contextlib import contextmanager
from pathlib import Path
from threading import Lock

import yaml

from backend import llm
from backend.storage import db, encode, event, now, uid


ROOT = Path(__file__).resolve().parents[1] / "agent"


def markdown(path):
    header, body = path.read_text(encoding="utf8").removeprefix("---\n").split("\n---\n", 1)
    return yaml.safe_load(header), body.strip()


def _context(value):
    if isinstance(value, dict):
        return {k: _context(v) for k, v in value.items() if v is not None and k != "history"}
    if isinstance(value, list):
        return [_context(item) for item in value]
    return value


def profile(role, payload, tools, rules):
    metadata, prompt = markdown(ROOT / "agents" / f"{role}.md")
    allowed = set(metadata["tools"])
    # Markdown may narrow the backend's capability set, never extend it.
    selected = {tool.name: tool for tool in tools if tool.name in allowed}
    if tools and not selected:
        raise ValueError(f"No permitted tools for {role}")
    for key, value in rules.items():
        prompt = prompt.replace("{" + key + "}", value)
    skills = []
    text = encode(_context(payload)).casefold()
    for path in sorted((ROOT / "skills").glob("*/SKILL.md")):
        info, body = markdown(path)
        if role in info["roles"] and any(k.casefold() in text for k in info["keywords"]):
            skills.append(path.parent.name)
            prompt += "\n\n" + body
    return prompt, selected, skills


class Team:
    def __init__(self, run_id):
        self.run_id = run_id
        with db() as conn:
            row = conn.execute("SELECT mode,models FROM agent_settings WHERE run_id=?", (run_id,)).fetchone()
        self.parallel = bool(row and row["mode"] == "team")
        self.models = llm.decrypt(row["models"]) if row else {}
        self.remaining = 16
        self.lock = Lock()

    def reserve(self):
        with self.lock:
            if not self.remaining:
                return False
            self.remaining -= 1
            return True

    @contextmanager
    def model(self, role):
        token = llm.active_config.set(self.models.get(role, llm.active_config.get()))
        try:
            yield
        finally:
            llm.active_config.reset(token)

    def start(self, role, skills):
        task_id = uid()
        with db(write=True) as conn:
            cursor = conn.execute("""
                INSERT INTO agent_tasks(id,run_id,role,state,skills,created_at)
                SELECT ?,id,?,'running',?,? FROM runs WHERE id=? AND status IN ('parsing','engineering')
            """, (task_id, role, encode(skills), now(), self.run_id))
            if not cursor.rowcount:
                raise RuntimeError("Agent run inactive")
        return task_id

    def progress(self, task_id, role, stage, attempt):
        state = stage if stage in {"completed", "needs_input", "failed", "rework"} else "running"
        with db(write=True) as conn:
            changed = conn.execute("""
                UPDATE agent_tasks SET state=?, attempt=?,finished_at=?
                WHERE id=? AND run_id=? AND role=? AND state='running'
            """, (state, attempt, None if state == "running" else now(), task_id, self.run_id, role))
            if changed.rowcount:
                event(conn, self.run_id, "agent.progress", task_id=task_id, agent=role, stage=stage, attempt=attempt)

    def tell(self, sender, recipient, body):
        with db(write=True) as conn:
            cursor = conn.execute("""
                INSERT INTO agent_messages(run_id,sender,recipient,body,created_at)
                SELECT id,?,?,?,? FROM runs WHERE id=? AND status IN ('parsing','engineering')
            """, (sender, recipient, body[:1200], now(), self.run_id))
            if cursor.rowcount:
                event(conn, self.run_id, "agent.message", sender=sender, recipient=recipient,
                      message_id=cursor.lastrowid)
