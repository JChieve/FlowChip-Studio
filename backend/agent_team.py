"""Trusted local role definitions, per-run model snapshots and task ownership."""
from contextlib import contextmanager
from copy import copy
import os
import time
import json
from pathlib import Path
from threading import Lock

import yaml

from backend import llm
from backend.model_trace import model_end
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
    parent = payload.get("confirmed_parent") if isinstance(payload, dict) else None
    parent_type = parent.get("chip_type") if isinstance(parent, dict) else None
    is_legacy_parent = parent_type in {"blocks", "modular", "classic"}
    if role == "cad" and "propose_cad_script" in selected and not is_legacy_parent:
        # First-principles Code-as-CAD is the primary engine for all new and script-based chips.
        # Drop legacy `propose_design`/`patch_blocks` so 400+ lines of unused JSON schema are not sent to the LLM.
        selected = {k: v for k, v in selected.items() if k in {"propose_cad_script", "cad_workspace"}}
        is_complex_multi = "cad_workspace" in selected and (
            any(k in text for k in (
                "murray", "默里定律", "穆雷定律", "分叉", "分形", "bifurcat", "fractal",
                "阵列", "并联", "微柱", "柱阵", "障碍", "楔形", "多层", "双层", "多孔膜", "过孔",
                "multilayer", "membrane", "pillar_array", "dld", "gradient", "梯度", "标注", "annotate",
                "挤压", "碰撞", "对准", "alignment",
            ))
            or len(text) > 1200
        )
        if is_complex_multi:
            # Force incremental workspace protocol so reasoning models build in 2-3 fast feedback-driven
            # steps instead of mentally simulating the entire chip in one 3-minute CoT shot.
            selected = {"cad_workspace": selected["cad_workspace"]}
            prompt += (
                "\n[Incremental CAD Protocol] This is a multi-structure design. Use `cad_workspace` in 2–3 fast steps: "
                "(1) `create` a clean <=45-line parametric skeleton (main trunk/tree + ports) first to receive instant Shapely feedback; "
                "(2) `append` sub-structures/arrays/obstacles/annotations using loops and helper functions; "
                "(3) `finalize` once quick_check passes. Do NOT mentally simulate every coordinate before calling `cad_workspace(create)`."
            )
    for path in sorted((ROOT / "skills").glob("*/SKILL.md")):
        info, body = markdown(path)
        script_only = (
            "propose_design" not in selected
            and ("propose_cad_script" in selected or "cad_workspace" in selected)
            and path.parent.name == "script"
        )
        if role in info["roles"] and (script_only or any(k.casefold() in text for k in info["keywords"])):
            skills.append(path.parent.name)
            prompt += "\n\n" + body
    return prompt, selected, skills


def setting(name, default):
    value = os.getenv("FLOWCHIP_" + name, "")
    return int(value) if value.isdecimal() and 0 < int(value) <= 10_000_000 else default


class Budget:
    def __init__(self):
        self.limit = setting("MAX_TASK_OUTPUT_TOKENS", 0)  # zero means metering only
        self.steps = setting("MAX_AGENT_STEPS", 30)
        self.used = self.input_used = self.held = self.calls = 0
        self.lock = Lock()

    def invoke(self, model, call):
        with self.lock:
            cap = getattr(model, "max_tokens", None)
            requested = cap if isinstance(cap, int) else 8192
            available = self.limit - self.used - self.held if self.limit else requested
            if available <= 0 or self.calls >= self.steps:
                raise RuntimeError("AGENT_BUDGET")
            amount = min(requested, available)
            self.held += amount
            self.calls += 1
        charged = 0
        in_charged = 0
        try:
            if hasattr(model, "with_max_tokens"):
                bounded = model.with_max_tokens(amount)
            else:
                bounded = copy(model)
                bounded.max_tokens = amount
            result = call(bounded)
            counts = llm.extract_token_usage(result)
            # A provider that omits accounting must not allow unbounded retries.
            charged = counts["output_tokens"] or amount
            in_charged = counts["input_tokens"] or 0
            return result
        finally:
            with self.lock:
                self.held -= amount
                self.used += charged
                self.input_used += in_charged


class Team:
    def __init__(self, run_id):
        self.run_id = run_id
        with db() as conn:
            row = conn.execute("SELECT mode,models FROM agent_settings WHERE run_id=?", (run_id,)).fetchone()
        self.parallel = bool(row and row["mode"] == "team")
        self.models = llm.decrypt(row["models"]) if row else {}
        raw_effort = self.models.pop("_reasoning_effort", "auto")
        self.reasoning_effort = raw_effort if raw_effort in {"auto", "off", "low", "medium", "high"} else "auto"
        # An explicit vision assignment can point to a gateway alias. Its
        # provider and model name do not establish the endpoint's capabilities.
        for role in ("cad_vision", "comsol_vision"):
            if self.models.get(role):
                self.models[role] = dict(self.models[role], _explicit_vision=True)
        self.budget = Budget()
        # A later engineering worker continues the planning worker's allowance.
        with db() as conn:
            prior = conn.execute("SELECT payload FROM events WHERE run_id=? AND type='agent.progress' ORDER BY id DESC LIMIT 1",
                                 (run_id,)).fetchone()
        if prior:
            counters = json.loads(prior[0])
            self.budget.calls = counters.get("steps", 0)
            self.budget.used = counters.get("used", 0)
            self.budget.input_used = counters.get("input_used", 0)

    @property
    def remaining(self):
        with self.budget.lock:
            return max(0, self.budget.steps - self.budget.calls)

    def auxiliary(self, role, operation, *, parents=(), **kwargs):
        """Run optional specialist work under the same quota, with traceable outcomes."""
        task = self.start(role, [], parents)
        if not self.remaining or (self.budget.limit and self.budget.used >= self.budget.limit):
            self.progress(task, role, "completed", 0, note="调用预算不足，已跳过")
            return task, {"status": "skipped", "skipped": True, "reason": "budget"}
        self.progress(task, role, "running", 1)
        def invoke(model, messages):
            if not self.reserve():
                raise RuntimeError("AGENT_BUDGET")
            if self.reasoning_effort == "off" and hasattr(model, "with_disable_thinking"):
                model = model.with_disable_thinking(True)
            def call(bounded):
                ident = uid()
                self.trace(task, role, 1, "model_start", call_id=ident, limit=bounded.max_tokens)
                start = time.monotonic()
                result = None
                try:
                    result = bounded.invoke(messages)
                    return result
                finally:
                    self.trace(task, role, 1, "model_end", call_id=ident,
                               duration_ms=round((time.monotonic()-start)*1000),
                               **model_end(result, bounded.max_tokens))
            reply = self.budget.invoke(model, call)
            meta = reply.response_metadata or {}
            if (meta.get("finish_reason") or meta.get("stop_reason")) in ("length", "max_tokens"):
                raise RuntimeError("MODEL_MAX_TOKENS")
            return reply

        try:
            result = operation(invoke=invoke, **kwargs)
        except Exception:
            self.progress(task, role, "failed", 1, note="辅助任务异常")
            raise
        status = (result or {}).get("status")
        if role == "principle_distiller":
            if isinstance(result, dict) and result.get("enabled"):
                stage, note = "completed", "已自动审定并启用新经验"
            elif result:
                stage, note = "completed", "新经验待审核"
            else:
                stage, note = "completed", "未新增经验"
        elif role == "main":
            decision = str((result or {}).get("decision") or "")
            if (result or {}).get("skipped"):
                stage, note = "completed", "总控裁决已跳过"
            elif decision == "overrule_pass":
                stage, note = "completed", "总控驳回过度修改并放行"
            elif decision == "ask_user":
                stage, note = "needs_input", "总控建议请用户确认"
            else:
                stage, note = "rework", "总控采纳并下发修改指令"
        elif result.get("skipped"):
            _skip_labels = {
                "text_only_model": "当前为纯文本模型",
                "budget": "调用预算不足",
                "render_failed": "预览图渲染失败",
                "non_json": "复核结果格式异常",
                "invalid_verdict": "复核结论无效",
                "no_images": "未生成仿真云图",
            }
            raw_reason = str(result.get("reason") or "skipped")
            role_label = "仿真云图诊断" if role == "comsol_vision" else "图纸复核"
            stage, note = "completed", f"{role_label}已跳过 · " + _skip_labels.get(raw_reason, "模型响应超时或异常")
        elif status == "revise_main":
            stage, note = "needs_input", "待用户确认"
        elif status in ("revise_cad", "revise_sim", "warn"):
            role_label = "仿真云图诊断" if role == "comsol_vision" else "图纸复核"
            stage, note = "rework", f"{role_label}提出修改建议"
        else:
            role_label = "仿真云图诊断" if role == "comsol_vision" else "图纸复核"
            stage, note = "completed", f"{role_label}通过"
        self.progress(task, role, stage, 1, note=note)
        return task, result

    def reserve(self):
        # Advisory only. Budget.invoke atomically reserves both steps and tokens.
        return self.remaining > 0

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
                with self.budget.lock:
                    used = self.budget.used
                    input_used = self.budget.input_used
                    steps = self.budget.calls
                    limit = self.budget.limit
                    max_steps = self.budget.steps
                event(conn, self.run_id, "agent.progress", task_id=task_id, agent=role, stage=stage, attempt=attempt,
                      used=used, input_used=input_used,
                      total_used=input_used + used,
                      budget=limit, steps=steps,
                      max_steps=max_steps, **details)

    def tell(self, sender, recipient, body):
        with db(write=True) as conn:
            cursor = conn.execute("""
                INSERT INTO agent_messages(run_id,sender,recipient,body,created_at)
                SELECT id,?,?,?,? FROM runs WHERE id=? AND status IN ('parsing','engineering')
            """, (sender, recipient, body[:1200], now(), self.run_id))
            if cursor.rowcount:
                event(conn, self.run_id, "agent.message", sender=sender, recipient=recipient,
                      message_id=cursor.lastrowid)
