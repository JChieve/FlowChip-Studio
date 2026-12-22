"""Trusted local role definitions, per-run model snapshots and task ownership."""
from contextlib import contextmanager
from copy import copy
import os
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
    if (role == "cad" and not payload.get("confirmed_parent")
            and "propose_cad_script" in selected
            and (any(k in text for k in ("murray", "默里定律", "穆雷定律"))
                 or (any(k in text for k in ("分叉", "分形", "bifurcat", "fractal"))
                     and any(k in text for k in ("环形", "集流", "annular", "radial"))))):
        # Expanding every leaf and collector link into blocks can exhaust the output budget.
        selected = {k: v for k, v in selected.items() if k in {"propose_cad_script", "cad_workspace"}}
        prompt += (
            "\nFor this branching network use propose_cad_script or cad_workspace. Ignore block layout rules. "
            "Generate branches by level in loops, rotating a shared sector for radial symmetry. "
            "Compute widths from the requested law, connect leaves to the requested collector, "
            "and keep all dimensions and ports. Never enumerate leaf coordinates or repeat a parameter table."
        )
    for path in sorted((ROOT / "skills").glob("*/SKILL.md")):
        info, body = markdown(path)
        script_only = "propose_design" not in selected and "propose_cad_script" in selected and path.parent.name == "script"
        if role in info["roles"] and (script_only or any(k.casefold() in text for k in info["keywords"])):
            skills.append(path.parent.name)
            prompt += "\n\n" + body
    return prompt, selected, skills


def setting(name, default):
    value = os.getenv("FLOWCHIP_" + name, "")
    return int(value) if value.isdecimal() and 0 < int(value) <= 10_000_000 else default


class Budget:
    def __init__(self):
        self.limit = setting("MAX_TASK_OUTPUT_TOKENS", 65536)
        self.steps = setting("MAX_AGENT_STEPS", 20)
        self.used = self.held = self.calls = 0
        self.lock = Lock()

    def invoke(self, model, call):
        with self.lock:
            cap = getattr(model, "max_tokens", None)
            available = self.limit - self.used - self.held
            if available <= 0 or self.calls >= self.steps:
                raise RuntimeError("AGENT_BUDGET")
            amount = min(cap if isinstance(cap, int) else 8192, available)
            self.held += amount
            self.calls += 1
        charged = 0
        try:
            bounded = copy(model)
            bounded.max_tokens = amount
            result = call(bounded)
            # A provider that omits accounting must not allow unbounded retries.
            charged = llm.extract_token_usage(result)["output_tokens"] or amount
            return result
        finally:
            with self.lock:
                self.held -= amount
                self.used += charged


class Team:
    def __init__(self, run_id):
        self.run_id = run_id
        with db() as conn:
            row = conn.execute("SELECT mode,models FROM agent_settings WHERE run_id=?", (run_id,)).fetchone()
        self.parallel = bool(row and row["mode"] == "team")
        self.models = llm.decrypt(row["models"]) if row else {}
        self.budget = Budget()
        self.remaining = self.budget.steps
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

    def start(self, role, skills, parents=()):
        task_id = uid()
        with db(write=True) as conn:
            cursor = conn.execute("""
                INSERT INTO agent_tasks(id,run_id,role,state,skills,created_at)
                SELECT ?,id,?,'running',?,? FROM runs WHERE id=? AND status IN ('parsing','engineering')
            """, (task_id, role, encode(skills), now(), self.run_id))
            if not cursor.rowcount:
                raise RuntimeError("Agent run inactive")
            event(conn, self.run_id, "agent.trace", task_id=task_id, agent=role,
                  phase="start", parents=list(parents), skills=skills)
        return task_id

    def trace(self, task_id, role, attempt, phase, **details):
        with db(write=True) as conn:
            if conn.execute("SELECT 1 FROM runs WHERE id=? AND status IN ('parsing','engineering')",
                            (self.run_id,)).fetchone():
                event(conn, self.run_id, "agent.trace", task_id=task_id, agent=role,
                      attempt=attempt, phase=phase, **details)

    def progress(self, task_id, role, stage, attempt, **details):
        state = stage if stage in {"completed", "needs_input", "failed", "rework"} else "running"
        with db(write=True) as conn:
            changed = conn.execute("""
                UPDATE agent_tasks SET state=?, attempt=?,finished_at=?
                WHERE id=? AND run_id=? AND role=? AND state='running'
            """, (state, attempt, None if state == "running" else now(), task_id, self.run_id, role))
            if changed.rowcount:
                event(conn, self.run_id, "agent.progress", task_id=task_id, agent=role, stage=stage, attempt=attempt,
                      used=self.budget.used, budget=self.budget.limit, steps=self.budget.calls,
                      max_steps=self.budget.steps, **details)

    def tell(self, sender, recipient, body):
        with db(write=True) as conn:
            cursor = conn.execute("""
                INSERT INTO agent_messages(run_id,sender,recipient,body,created_at)
                SELECT id,?,?,?,? FROM runs WHERE id=? AND status IN ('parsing','engineering')
            """, (sender, recipient, body[:1200], now(), self.run_id))
            if cursor.rowcount:
                event(conn, self.run_id, "agent.message", sender=sender, recipient=recipient,
                      message_id=cursor.lastrowid)
