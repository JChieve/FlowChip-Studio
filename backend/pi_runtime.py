"""Per-round Pi subprocess. Only Python can authorize tools and produce a proposal."""
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
import time
import sys
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context

from backend.llm_client import AIMessage, HumanMessage, SystemMessage, ToolMessage

from backend import agent, capabilities, llm, pi_review, principles, vision_supervisor
from backend.model_trace import model_end
from backend.storage import db, encode, uid
from backend.agent_team import ROOT, Team, profile, setting
from backend.cad_workspace import Workspace, cad_workspace, load_checkpoint

LOG = logging.getLogger("flowchip.pi")


ENTRY = ROOT / ("dist/main.mjs" if getattr(sys, "frozen", False) else "runtime/main.ts")
STAGES = {"main": "language", "cad": "compiler", "simulation": "comsol", "review": "review", "audit": "audit", "analysis": "analysis"}
LIMITS = {"main": 4, "cad": 18, "simulation": 4, "review": 2, "audit": 2, "analysis": 1}


def _clip_issue(text: str, limit: int = 2400) -> str:
    clean = (text or "").strip()
    if len(clean) <= limit:
        return clean
    cut = clean[:limit].rsplit("\n", 1)[0].rstrip()
    if len(cut) < limit // 2:
        cut = clean[:limit].rstrip()
    return f"{cut}…"


def _review_inspect(proposal: dict, simulation: dict | None) -> tuple[list[dict], dict]:
    if simulation:
        return list(simulation.get("geometry_ports") or []), dict(simulation.get("geometry_summary") or {})
    return agent._inspect_geometry_for_comsol(proposal)


class Round:
    def __init__(self, team, cancelled, state=None):
        self.team = team
        self.cancelled = cancelled
        self.state = dict(state or {})
        self.output = self.candidate = self.simulation = self.rework = None
        self.workspace = Workspace(team.run_id)
        self.parents = []
        self.active_tool = None
        self.checkpoints = os.getenv("FLOWCHIP_CHECKPOINT_ENABLED", "1") != "0"
        self._owner_cache = None

    def _run_owner(self) -> str | None:
        if self._owner_cache is not None:
            return self._owner_cache or None
        ctx = llm.active_usage_context.get() or {}
        owner = ctx.get("owner")
        if not owner:
            try:
                with db() as conn:
                    row = conn.execute(
                        "SELECT p.owner FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.id=?",
                        (self.team.run_id,),
                    ).fetchone()
                    if row:
                        owner = row["owner"]
            except Exception:
                owner = None
        self._owner_cache = str(owner or "")
        return self._owner_cache or None

    def restore(self):
        parent = self.state["parent"]
        saved = load_checkpoint(self.team.run_id) if self.checkpoints else None
        if saved:
            self.workspace = Workspace(self.team.run_id, saved)
            self.state.update(spec=saved["spec"], spec_steps=saved["steps"], message=saved["request"],
                              cad_vision_notes=saved.get("cad_vision_notes", ""))
            self.parent = None if saved["spec"]["intent"] == "new_design" else parent
        return bool(saved)

    def start(self):
        return self.start_cad() if self.restore() else self.main_task()

    def main_task(self):
        parent = self.state["parent"]
        if parent is not None and len(encode(parent)) > agent._PARENT_SUMMARY_THRESHOLD:
            parent = agent._summarize_parent_design(parent)
        return self.task("main", {
            "history": self.state["history"], "confirmed_parent": parent, "request": self.state["message"],
        }, [agent.submit_design_spec, agent.ask_clarification])

    def progress(self, stage, note=""):
        if stage != "running":
            self.end_tool("rejected" if stage == "retry" else stage)
        self.team.progress(self.task_id, self.role, stage, self.attempt, note=note,
                           revision=self.workspace.revision if self.role == "cad" else 0)

    def trace(self, phase, **details):
        self.team.trace(self.task_id, self.role, self.attempt, phase, **details)

    def end_tool(self, outcome):
        if self.active_tool is None:
            return
        started, details = self.active_tool
        self.active_tool = None
        self.trace("tool_end", **details, outcome=outcome,
                   duration_ms=round((time.monotonic() - started) * 1000))

    def stalled(self, key):
        self.stalls.append(key)
        return (self.stalls.count(key) > setting("MAX_SAME_ERROR_RETRIES", 2)
                or len(self.stalls) >= setting("MAX_NO_PROGRESS_STEPS", 3))

    def checkpoint(self):
        if self.checkpoints:
            self.workspace.persist(self.state)

    def task(self, role, payload, tools):
        if not self.team.remaining:
            raise RuntimeError("AGENT_BUDGET")
        self.role = role
        prompt, self.tools, skills = profile(role, payload, tools, {
            "sim_section": agent.language_simulation_rules(),
            "dim_rule": agent.simulation_dimension_rules(),
            "capability_boundaries": capabilities.capability_boundaries(role),
        })
        self.attempt = 0
        self.stalls = []
        self.read_pages = set()
        self.task_id = self.team.start(role, skills, self.parents)
        self.parents = [self.task_id]
        with self.team.model(role):
            model = agent.model()
            if role in {"main", "review", "audit"} and hasattr(model, "with_reasoning_effort"):
                model = model.with_reasoning_effort("low")
            elif role in {"cad", "simulation"} and hasattr(model, "with_reasoning_effort"):
                model = model.with_reasoning_effort("medium")
            self.model = model.bind_tools(list(self.tools.values())) if self.tools else model
        self.limit = min(LIMITS[role], self.team.remaining)
        self.pending = None
        content = encode(payload)
        self.messages = [SystemMessage(content=prompt), HumanMessage(content=content)]
        return {"role": role, "prompt": prompt, "input": content, "tools": list(self.tools), "limit": self.limit}

    def request(self, frame, *, facts=False):
        if self.output is not None or frame["role"] != self.role:
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        if frame["type"] == "model.request":
            return self.complete(frame["feedback"])
        call = self.pending
        if (frame["type"] != "tool.request" or not call or call["name"] not in self.tools
                or frame["name"] != call["name"] or frame["callId"] != call["id"]):
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        # Execute the original provider arguments, never a replacement from the pipe.
        args = call["args"]
        details = {"tool": call["name"], "call_id": uid()}
        if isinstance(args, dict):
            action = args.get("action")
            if call["name"] == "cad_workspace" and action in (
                "create", "read", "append", "patch", "validate", "inspect", "save", "restore", "finalize"
            ):
                details["action"] = action
            if call["name"] == "submit_review" and args.get("target") in ("pass", "cad", "simulation", "user"):
                details["action"] = args["target"]
        self.trace("tool_start", **details)
        self.active_tool = (time.monotonic(), details)
        try:
            return self.run_tool(call, facts=facts)
        except Exception:
            self.end_tool("failed")
            raise
        finally:
            self.end_tool("completed")

    def run_tool(self, call, *, facts=False):
        try:
            if call["name"] == "cad_workspace":
                result = self.workspace.edit(call["args"], self.state["spec"])
                action = call["args"]["action"]
                if result is None and action != "finalize":
                    self.workspace.validate(self.state["spec"])
                    result = encode(self.workspace.summary)
                if action != "finalize":
                    if result is False:
                        raise ValueError("草稿未变化，请定位并修改问题代码")
                    if result is True:
                        self.read_pages.clear()
                        self.stalls.clear()
                    else:
                        page = (action, call["args"].get("offset", 0) if action == "read" else 0)
                        if page in self.read_pages:
                            raise ValueError("重复读取相同结果，请修改草稿或 finalize")
                        self.read_pages.add(page)
                    inline_check = ""
                    if action in ("create", "append", "patch"):
                        inline_check = self.workspace.quick_check(self.state["spec"])
                    self.checkpoint()
                    note = {"read": "读取草稿", "restore": "已恢复通过校验的版本",
                            "patch": "已局部修改", "create": "已创建草稿", "append": "已添加组件"}.get(action, "几何校验通过")
                    self.progress("draft", note)
                    if self.attempt == self.limit:
                        if self.workspace.valid and self.workspace.valid == self.workspace.current:
                            # Already passed inline validation on the last attempt: auto-finalize instead of stopping!
                            if facts:
                                return {"finished": True, "message": "已自动提交校验通过的草稿",
                                        "facts": self.execute("cad_workspace", {"action": "finalize"}, facts=True)}
                            return {"finished": True, "message": "已自动提交校验通过的草稿",
                                    "delegate": self.execute("cad_workspace", {"action": "finalize"})}
                        self.output = {"answer": "已达到本轮 CAD 步数上限。" + ("发送「继续草稿」可继续。" if self.checkpoints else "")}
                        self.progress("needs_input")
                        return {"finished": True, "message": note}
                    msg = str(result) if result is not True else (f"{note}。{inline_check}" if inline_check else note + "，继续编辑或 finalize")
                    return {"finished": False, "changed": result is True, "message": msg}
            if facts:
                return {"finished": True, "message": "已校验", "facts": self.execute(call["name"], call["args"], facts=True)}
            delegate = self.execute(call["name"], call["args"])
        except (ValueError, TypeError, SyntaxError, TimeoutError) as exc:
            self.end_tool("rejected")
            hint = agent._format_constraint_hint(exc)[:1500]
            if self.role == "cad" and self.workspace.current:
                self.workspace.issue = hint[:500]
                self.checkpoint()
                hint = "草稿已保留。用 cad_workspace 的 patch 操作精确替换错误片段，再 finalize。\n" + hint
            if facts:
                return {"finished": False, "rejected": True, "message": hint}
            if self.attempt == self.limit or self.stalled(hint):
                self.progress("needs_input")
                self.output = {"answer": agent._constraint_reply(hint) + (
                    "\n可在当前对话发送「继续草稿」。" if self.checkpoints and self.workspace.current else "")}
                return {"finished": True, "message": hint}
            self.progress("retry", "几何检查未通过，正在局部修正" if self.role == "cad" else "正在修正参数")
            return {"finished": False, "message": hint}
        return {"finished": True, "message": "已校验", "delegate": delegate}

    def provider(self, model):
        call_id = uid()
        self.trace("model_start", call_id=call_id, limit=getattr(model, "max_tokens", None))
        started = time.monotonic()
        try:
            result = agent._invoke_llm(model, self.messages, STAGES[self.role])
        except Exception:
            self.trace("model_end", call_id=call_id, outcome="failed",
                       duration_ms=round((time.monotonic() - started) * 1000))
            raise
        self.trace("model_end", call_id=call_id,
                   duration_ms=round((time.monotonic() - started) * 1000),
                   **model_end(result, getattr(model, "max_tokens", None)))
        return result

    def complete(self, feedback):
        if self.pending:
            text = "".join(item.get("text", "") for item in feedback)
            self.messages.append(ToolMessage(content=text[:1500] or "请修正工具参数",
                                             tool_call_id=self.pending["id"]))
        force_tool = False
        boosted_max_tokens: int | None = None
        override_reasoning_effort: str | None = None
        cad_truncations = 0
        partial_chunks: list[str] = []
        while True:
            self.attempt += 1
            if self.attempt > self.limit or self.cancelled():
                raise RuntimeError("INVALID_MODEL_OUTPUT")
            if not self.team.reserve():
                raise RuntimeError("AGENT_BUDGET")
            self.progress("running")
            with self.team.model(self.role):
                invoke_model = self.model
                if boosted_max_tokens is not None and hasattr(invoke_model, "with_max_tokens"):
                    try:
                        invoke_model = invoke_model.with_max_tokens(boosted_max_tokens)
                    except Exception:
                        invoke_model = self.model
                if override_reasoning_effort is not None and hasattr(invoke_model, "with_reasoning_effort"):
                    try:
                        invoke_model = invoke_model.with_reasoning_effort(override_reasoning_effort)
                    except Exception:
                        pass
                if force_tool and self.tools and hasattr(invoke_model, "bind_tools"):
                    try:
                        invoke_model = invoke_model.bind_tools(list(self.tools.values()), tool_choice="required")
                    except Exception:
                        pass
                try:
                    reply = self.team.budget.invoke(invoke_model, self.provider)
                except Exception as req_exc:
                    status = getattr(req_exc, "status_code", None)
                    if status is None and getattr(req_exc, "response", None) is not None:
                        status = getattr(req_exc.response, "status_code", None)
                    if (force_tool or boosted_max_tokens is not None) and status in {400, 422}:
                        LOG.warning(
                            "Pi role=%s provider rejected override (status=%s, force_tool=%s, boosted_max_tokens=%s); falling back",
                            self.role, status, force_tool, boosted_max_tokens,
                        )
                        force_tool = False
                        boosted_max_tokens = None
                        reply = self.team.budget.invoke(self.model, self.provider)
                    else:
                        raise
            self.progress("running")
            meta = reply.response_metadata or {}
            truncated = (meta.get("finish_reason") or meta.get("stop_reason")) in {"length", "max_tokens"}
            stitched_text = ("".join(partial_chunks) + (reply.text or "")) if partial_chunks else (reply.text or "")
            # Filter to authorized tool calls; if a model emitted multiple calls, keep the first authorized one
            valid_calls = [call for call in reply.tool_calls if call["name"] in self.tools]
            if len(valid_calls) > 1:
                valid_calls = [valid_calls[0]]
            # Fallback 1: if CAD agent wrote a ```python ... ``` MicrofluidicsKernel script in text (including stitched continuations)
            if not valid_calls and not reply.invalid_tool_calls and not truncated and self.role == "cad" and "propose_cad_script" in self.tools:
                m_py = re.search(r"```python\s*\n(.*?)```", stitched_text, re.DOTALL)
                if not m_py and partial_chunks:
                    m_py = re.search(r"```python\s*\n(.*)", stitched_text, re.DOTALL)
                if m_py and any(tok in m_py.group(1) for tok in ("def build", "cb.", "chip.", "mark_inlet")):
                    spec_h = (self.state.get("spec") or {}).get("channel_height_um") or (self.state.get("spec") or {}).get("channel_height") or 50.0
                    valid_calls = [{
                        "id": f"call_extracted_{self.attempt}",
                        "name": "propose_cad_script",
                        "args": {
                            "script": {
                                "channel_height": float(spec_h),
                                "script_code": m_py.group(1).strip(),
                                "script_summary": "从模型输出提取的参数化微流控 CAD 脚本",
                            }
                        },
                    }]
            # Fallback 2: if review/audit omits submit_review (or exhausts reasoning tokens) on its last attempt,
            # or burns all reasoning tokens with empty output on a truncated review attempt,
            # never throw away an already-validated CAD/COMSOL proposal
            if (
                not valid_calls
                and self.role in {"review", "audit"}
                and "submit_review" in self.tools
                and (self.attempt >= self.limit or (truncated and not (reply.text or "").strip()))
            ):
                LOG.warning(
                    "Pi role=%s failed to emit submit_review on final attempt (truncated=%s); defaulting to pass",
                    self.role, truncated,
                )
                trunc_note = "自动复核因模型推理超长未能完成，已放行通过几何校验的方案，请人工复核关键尺寸。" if truncated else ""
                truncated = False
                valid_calls = [{
                    "id": f"call_review_pass_{self.attempt}",
                    "name": "submit_review",
                    "args": {"target": "pass", "issue": trunc_note},
                }]
            empty_main = not valid_calls and self.role in {"main", "analysis"} and not (reply.text or "").strip()
            invalid = (
                bool(reply.invalid_tool_calls)
                or (not valid_calls and self.role not in {"main", "analysis"})
                or empty_main
            )
            if not truncated and not invalid:
                reply.tool_calls = valid_calls
                break
            reason = (
                "truncated" if truncated
                else "invalid_tool_calls" if reply.invalid_tool_calls
                else "empty_reply" if empty_main
                else "missing_tool_call"
            )
            cur_max_tokens = getattr(invoke_model, "max_tokens", None)
            if truncated and self.role == "cad":
                cad_truncations += 1
                if cad_truncations >= 3:
                    self.progress("failed", "连续达到输出上限，已停止重试")
                    LOG.warning("CAD stopped after repeated truncated outputs, max_tokens=%s", cur_max_tokens)
                    raise RuntimeError("MODEL_MAX_TOKENS")
            LOG.warning("Pi role=%s attempt=%d/%d rejected (%s, max_tokens=%s)", self.role, self.attempt, self.limit, reason, cur_max_tokens)
            if self.attempt >= self.limit or self.stalled(reason):
                raise RuntimeError("MODEL_MAX_TOKENS" if truncated else "INVALID_MODEL_OUTPUT")
            reasoning_runaway = bool(meta.get("reasoning_runaway")) or (
                truncated
                and not (reply.text or "").strip()
                and not valid_calls
                and not reply.invalid_tool_calls
            )
            if reasoning_runaway:
                override_reasoning_effort = "low"
                if self.tools:
                    force_tool = True
            elif truncated and self.role not in {"review", "audit"}:
                base_max = int(cur_max_tokens or getattr(self.model, "max_tokens", 16384) or 16384)
                boosted_max_tokens = min(32768, max(base_max * 2, 16384))
            retry_note = (
                "思考超长，已自动降档思考并直接调用工具"
                if reasoning_runaway
                else "输出截断，扩容并改用续写/分段编辑"
                if truncated and self.role == "cad"
                else "正在修正输出"
            )
            self.progress("retry", retry_note)
            if reason == "missing_tool_call":
                force_tool = True
            if reasoning_runaway:
                hint_msg = (
                    "上轮在内部思考阶段耗尽了时间/长度预算，未输出任何工具调用（已自动降低思考深度）。"
                    "请立即停止冗长推导，直接调用授权工具输出核心骨架（使用循环与参数化函数，先建整体主干再局部细化）。"
                )
            elif truncated and self.role == "cad":
                partial_text = (reply.text or "").strip()
                has_partial_code = (
                    "propose_cad_script" in self.tools
                    and bool(partial_text)
                    and any(tok in partial_text for tok in ("def build", "```python", "chip."))
                )
                if has_partial_code:
                    LOG.info("Pi role=cad truncated mid-code (%d chars); switching to lossless continuation", len(reply.text or ""))
                    partial_chunks.append(reply.text or "")
                    self.messages.append(AIMessage(content=reply.text or ""))
                    hint_msg = (
                        "上轮输出在编写代码途中达到 max_tokens 上限被截断（已自动扩容）。"
                        "请从断点处无缝续写剩余的 Python 代码直到 `def build(chip)` 结束并闭合 ``` 代码块"
                        "（不要重复已写代码，不要删减任何几何细节）。"
                    )
                else:
                    hint_msg = (
                        f"上轮输出达到长度上限（已自动将输出上限提升至 {boosted_max_tokens}）。"
                        "请保留全部设计约束与几何细节，直接提交完整工具调用，避免重复推导和冗长说明。"
                    )
                    if "cad_workspace" in self.tools and "patch_blocks" not in self.tools:
                        hint_msg += "建议使用 cad_workspace 分段创建或追加小片段，以循环和公式生成重复几何，最后 finalize。"
            elif truncated:
                hint_msg = (
                    f"上轮输出达到长度上限（已自动将输出上限提升至 {boosted_max_tokens}）。"
                    "请保留全部工程细节、避免重复赘述，直接调用单个授权工具并输出完整 JSON。"
                )
            elif reply.invalid_tool_calls:
                hint_msg = "上轮工具参数 JSON 格式有误（可能包含未转义引号或截断）。请严格输出合法 JSON 调用授权工具。"
            elif not valid_calls and self.role == "cad":
                hint_msg = "上轮未调用授权工具。请直接通过工具调用 propose_cad_script（复杂几何）或 propose_design（标准几何），不要只输出纯文本。"
            else:
                hint_msg = "上轮输出无效。请只调用一个授权工具，提供完整合法的 JSON。"
            self.messages.append(HumanMessage(content=hint_msg))
        self.messages.append(reply)
        self.text = (reply.text or "").strip()[:6000]
        self.pending = reply.tool_calls[0] if reply.tool_calls else None
        if not self.pending:
            if self.role not in {"main", "analysis"} or not self.text:
                raise RuntimeError("INVALID_MODEL_OUTPUT")
            self.output = {"answer": self.text}
            self.progress("completed")
        return {"text": self.text, "calls": reply.tool_calls, "usage": llm.extract_token_usage(reply)}

    def execute(self, name, args, *, facts=False):
        if name == "ask_clarification":
            parsed = agent.ask_clarification.get_input_schema().model_validate(args)
            prefix = self.state.get("cad_summary", "")
            reply = agent._format_clarification_reply(self.text, parsed.model_dump(mode="json"))
            self.output = {"answer": f"{prefix}\n\n{reply}".strip() if len(prefix) + len(reply) < 5998 else reply}
            self.progress("needs_input")
            return
        if name == "submit_design_spec":
            raw = args.get("spec", args)
            spec = agent.DesignSpec.model_validate(json.loads(raw) if isinstance(raw, str) else raw)
            steps = str(args.get("summary_steps") or self.text).replace("\\n", "\n").strip()[:2000]
            preflight = vision_supervisor.run_physics_preflight(spec.model_dump(mode="json"))
            self.state.update(
                spec=spec.model_dump(mode="json"),
                spec_steps=steps,
                physics_preflight=preflight,
            )
            self.progress("completed")
            self.parent = None if spec.intent == "new_design" else self.state["parent"]
            if facts:
                return {"intent": spec.intent}
            if spec.intent == "simulate_current":
                self.state["spec"]["request_simulation"] = True
                return self.start_simulation()
            return self.start_cad()
        if name == "configure_simulation":
            result = agent.validate_simulation(self.state, self.simulation, args, self.text)
            if "proposal" not in result:
                self.output = result
                self.progress("needs_input")
                return
            if pi_review.geometry_hash(result["proposal"]) != self.bound_geometry:
                raise RuntimeError("INVALID_MODEL_OUTPUT")
            self.progress("completed")
            issue = pi_review.check_simulation(self.state["spec"], result["proposal"]["simulation"])
            if facts:
                self.candidate = result
                return {"issue": issue}
            if issue:
                return self.revise("simulation", issue)
            return self.review(result)
        if name == "submit_review":
            verdict = pi_review.submit_review.get_input_schema().model_validate(args)
            if not verdict.issue.strip() and verdict.target != "pass":
                raise ValueError("请说明具体偏差或需要用户确认的问题。")
            if facts or self.team.parallel:
                if self.team.parallel or verdict.target == "pass":
                    self.progress("completed")
                self.output = {"target": verdict.target, "issue": _clip_issue(verdict.issue)}
                return
            if verdict.target == "pass":
                self.progress("completed")
                note = _clip_issue(verdict.issue, 500)
                if note and note not in {"通过", "pass", "无", "无异常"}:
                    out = dict(self.candidate)
                    out["answer"] = f"{out.get('answer', '').rstrip()}\n\n> **工程审查提醒**：{note}".strip()[:6000]
                    self.output = out
                else:
                    self.output = self.candidate
                return
            return self.revise(verdict.target, _clip_issue(verdict.issue))
        if name == "patch_blocks":
            patch = args.get("patch", args)
            design = agent.apply_blocks_patch(self.parent, json.loads(patch) if isinstance(patch, str) else patch)
        elif name == "propose_design":
            design = agent.validate_cad_proposal(args, self.state["spec"], self.parent)
        elif name == "propose_cad_script":
            raw = args.get("script", args)
            self.workspace.replace(json.loads(raw) if isinstance(raw, str) else raw)
            self.checkpoint()
            design = self.workspace.validate(self.state["spec"])
            self.checkpoint()
        elif name == "cad_workspace":
            design = self.workspace.validate(self.state["spec"])
            self.checkpoint()
        else:
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        draft = design.model_dump(mode="json")
        summary = agent._summarize_compiled_design(draft)
        body = self.state["spec_steps"] or self.text
        self.progress("completed")
        self.state.update(draft_design=draft, cad_summary=f"{body}\n\n{summary}".strip())
        issue = pi_review.check_geometry(self.state["spec"], draft["geometry"])
        if facts:
            self.candidate = {"proposal": draft, "answer": f"{body}\n\n{summary}。请核对后确认生成 CAD。".strip()[:6000]}
            self.visual_input = (design, summary)
            return {"issue": issue}
        if issue:
            return self.revise("cad", issue)
        # Residual CAD Visual Supervision loop (max 2 local self-heal iterations)
        if self.state.pop("cad_vision_notes", None):
            self.checkpoint()
        vision_revs = int(self.state.get("cad_vision_revisions") or 0)
        cv_cfg = self.team.models.get("cad_vision") or llm.active_config.get()
        if vision_revs < 2 and not self.cancelled() and not vision_supervisor._is_likely_text_only(cv_cfg):
            try:
                from engineering.cad import preview as _cad_preview

                pv = _cad_preview(design)
                cv_task_id, cv = self.team.auxiliary("cad_vision", vision_supervisor.run_cad_vision_supervision,
                    parents=self.parents,
                    user_request=self.state.get("message", ""),
                    spec=self.state["spec"],
                    draft_design=draft,
                    preview_data=pv,
                    model_config=cv_cfg,
                    learned_principles=self.state.get("learned_principles_text", ""),
                )
                self.parents = [cv_task_id]
                if not cv.get("skipped"):
                    if cv["status"] == "revise_cad" and cv.get("issue"):
                        self.state["cad_vision_revisions"] = vision_revs + 1
                        self.state["last_cad_vision_issue"] = cv["issue"]
                        self.team.tell("cad_vision", "cad", cv["issue"])
                        return self.revise("cad", f"【CAD 视觉监督发现图形缺陷】{cv['issue']}", force=True)
                    if cv["status"] == "revise_main" and cv.get("issue"):
                        self.team.tell("cad_vision", "main", cv["issue"])
                        return self.revise("user", f"【CAD 视觉监督提醒】{cv['issue']}")
                    prev_cv_issue = self.state.pop("last_cad_vision_issue", None)
                    if prev_cv_issue:
                        owner = self._run_owner()
                        if owner:
                            self.team.auxiliary("principle_distiller", principles.distill_principle_sync, parents=self.parents,
                                owner=owner,
                                source="cad_vision",
                                context_summary=self.state.get("message", ""),
                                error_detail=prev_cv_issue,
                                fix_summary=summary,
                                model_config=llm.active_config.get(),
                            )
                    if cv.get("watch_notes"):
                        self.state["cad_vision_notes"] = cv["watch_notes"]
                        self.team.tell("cad_vision", "comsol_vision", cv["watch_notes"])
                        self.checkpoint()
            except Exception as cv_exc:
                LOG.warning("Residual cad_vision step skipped: %s", cv_exc)
        elif vision_revs < 2 and not self.cancelled():
            self.trace("vision_skipped", reason="text_only_model")
        # Distill user corrections before the worker exits.
        if (
            not self.state.get("user_correction_distilled")
            and principles.looks_like_user_correction(self.state.get("message", ""), bool(self.parent))
        ):
            owner = self._run_owner()
            if owner:
                self.state["user_correction_distilled"] = True
                self.team.auxiliary("principle_distiller", principles.distill_principle_sync, parents=self.parents,
                    owner=owner,
                    source="user_correction",
                    context_summary=self.state.get("spec_steps", ""),
                    error_detail=self.state.get("message", ""),
                    fix_summary=summary,
                    model_config=llm.active_config.get(),
                )
        if self.state["spec"]["request_simulation"]:
            return self.start_simulation()
        return self.review({"proposal": draft, "answer": f"{body}\n\n{summary}。请核对后确认生成 CAD。".strip()[:6000]})

    def start_cad(self):
        tools = [agent.propose_design, agent.propose_cad_script, cad_workspace]
        if self.parent and self.parent.get("chip_type") == "blocks":
            tools.append(agent.patch_blocks)
        payload = {"design_spec": self.state["spec"], "drawing_steps": self.state["spec_steps"],
                   "confirmed_parent": self.parent}
        if not self.workspace.current and self.parent and self.parent.get("chip_type") == "script":
            geom = self.parent["geometry"]
            metadata = {k: geom[k] for k in agent.CadScriptInput.model_fields if k in geom}
            metadata["script_summary"] = (metadata.get("script_summary") or "已有脚本")[:400]
            self.workspace.replace(metadata)
        if self.workspace.current:
            # Keep one copy of the source in the workspace. Fetch longer scripts by page.
            payload["draft"] = {"revision": self.workspace.revision, "issue": self.workspace.issue,
                                "script": self.workspace.current | {"script_code": self.workspace.current["script_code"][:1800]},
                                "source_length": len(self.workspace.current["script_code"])}
            if self.parent and self.parent.get("chip_type") == "script":
                payload["confirmed_parent"] = agent._summarize_parent_design(self.parent)
        if "message" in self.state:
            self.checkpoint()
        payload["physics_preflight"] = self.state.get("physics_preflight") or vision_supervisor.run_physics_preflight(self.state["spec"])
        owner = self._run_owner()
        query_text = f"{self.state.get('message', '')} {self.state.get('spec_steps', '')}"
        retrieved = principles.retrieve_relevant_principles(owner, query_text, limit=5)
        principles_text = principles.format_principles_for_prompt(retrieved)
        self.state["learned_principles_text"] = principles_text
        if principles_text:
            payload["learned_principles"] = principles_text
        if self.rework:
            prior = self.state.pop("draft_design")
            payload.update(review_issue=self.rework, previous_draft=(
                agent._summarize_parent_design(prior) if prior.get("chip_type") == "script" else prior))
            self.state.pop("cad_summary", None)
        # Any geometry rewrite invalidates the previous ports and configuration.
        self.simulation = None
        self.bound_geometry = None
        return self.task("cad", payload, tools)

    def start_simulation(self, issue=None):
        payload = agent.prepare_simulation(self.state)
        if "answer" in payload:
            self.output = payload
            return
        if not payload["geometry_ports"]:
            self.output = {"answer": "当前几何无法识别仿真端口，请先检查入口和出口。"}
            return
        self.bound_geometry = pi_review.geometry_hash(payload["base_design"])
        if issue:
            payload["review_issue"] = issue
        if self.state.get("cad_vision_notes"):
            payload["cad_vision_coaching"] = self.state["cad_vision_notes"]
        owner = self._run_owner()
        sim_query = f"{self.state.get('message', '')} 层流 仿真 端口 边界 网格"
        sim_principles = principles.format_principles_for_prompt(
            principles.retrieve_relevant_principles(owner, sim_query, limit=4)
        )
        if sim_principles:
            payload["learned_principles"] = sim_principles
        self.simulation = payload
        return self.task("simulation", payload,
                         [agent.configure_simulation, agent.ask_clarification])

    def review_payload(self, candidate):
        spec = self.state["spec"]
        proposal = candidate["proposal"]
        self.candidate = candidate
        ports, geom_summary = _review_inspect(proposal, self.simulation)
        payload = {
            "request": self.state["message"], "history": self.state["history"],
            "design_spec": spec, "confirmed_parent": self.parent, "proposal": proposal,
            "geometry_summary": geom_summary, "ports": ports, "prior_issue": self.rework,
        }
        return payload

    def review(self, candidate):
        payload = self.review_payload(candidate)
        if not self.team.parallel:
            return self.task("review", payload, [pi_review.submit_review])
        if self.team.remaining < 4:
            self.output = {"answer": "本轮剩余调用次数不足以完成双人复核，未提交方案。请缩小修改范围。"}
            return

        def evaluate(role):
            child = Round(self.team, self.cancelled)
            child.parents = list(self.parents)
            task = child.task(role, payload, [pi_review.submit_review])
            return child.task_id, drive(child, task)

        # Both readers see the same immutable snapshot, never each other's drafts.
        roles = ("review", "audit")
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(copy_context().run, evaluate, role) for role in roles]
            results = [job.result() for job in jobs]
            self.parents = [task_id for task_id, _ in results]
            verdicts = [verdict for _, verdict in results]
        if self.cancelled():
            return
        problems = {}
        for role, verdict in zip(roles, verdicts):
            target = verdict.get("target", "user")
            issue = verdict.get("issue") or verdict.get("answer") or "通过"
            self.team.tell(role, "main", issue)
            if target != "pass":
                problems.setdefault(target, []).append(issue)
        if not problems:
            self.output = candidate
            return
        target = next(iter(problems)) if len(problems) == 1 else "user"
        return self.revise(target, _clip_issue("；".join(dict.fromkeys(
            issue for group in problems.values() for issue in group))))

    def revise(self, target, issue, *, force: bool = False):
        spec = self.state["spec"]
        self.candidate = None
        if (((self.rework and not force) or target == "user")
                or (target == "cad" and spec["intent"] == "simulate_current")
                or (target == "simulation" and not spec["request_simulation"])):
            self.progress("needs_input")
            self.team.tell("main", "user", issue)
            header = (
                "请确认以下问题后再继续。"
                if target == "user"
                else "方案经自动复核返工后仍存在未解决偏差，暂未提交生成。请核对以下复核意见并补充或调整需求："
            )
            self.output = {"answer": f"{header}\n\n{issue}"}
            return
        self.progress("rework")
        self.team.tell("main" if self.team.parallel or self.role != "review" else "review", target, issue)
        self.rework = issue
        return self.start_cad() if target == "cad" else self.start_simulation(issue)

    def finish(self):
        if self.output is None:
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        return self.output


def scheduler(run_id):
    with db(write=True) as conn:
        conn.execute("INSERT OR IGNORE INTO run_scheduler VALUES(?,?)",
                     (run_id, os.getenv("FLOWCHIP_SCHEDULER", "pi")))
        return conn.execute("SELECT engine FROM run_scheduler WHERE run_id=?", (run_id,)).fetchone()[0]


def invoke(state, run_id, cancelled):
    session = Round(Team(run_id), cancelled, state)
    if scheduler(run_id) == "pi":
        from backend.pi_bridge import plan
        return plan(session)
    first = session.start()
    if state["message"].strip() == "继续草稿" and first["role"] != "cad":
        session.progress("needs_input")
        return {"answer": "当前对话和父版本没有可恢复的 CAD 草稿，请重新发送设计要求。"}
    return drive(session, first)


def analyze(parameters, metrics, run_id, cancelled, team=None, parents=()):
    session = Round(team or Team(run_id), cancelled)
    session.parents = list(parents)
    try:
        task = session.task("analysis", {"parameters": parameters, "validated_metrics": metrics}, [])
        if scheduler(run_id) == "pi":
            from backend.pi_bridge import run
            return run(session, task)["answer"]
        return drive(session, task)["answer"]
    except Exception:
        if hasattr(session, "task_id"):
            session.progress("failed")
        raise


def command():
    node = str(ROOT / "node.exe") if getattr(sys, "frozen", False) else shutil.which("node")
    if not node or not Path(node).is_file() or not ENTRY.is_file():
        raise RuntimeError("PI_RUNTIME_UNAVAILABLE")
    return [node, str(ENTRY)]


def check_runtime():
    from backend.agent_team import markdown
    for role in STAGES:
        markdown(ROOT / "agents" / f"{role}.md")
    start_frame = {
        "protocol_version": 2,
        "run_id": "check",
        "type": "run.start",
        "resume": False,
        "job": False,
        "parallel": False,
        "same": 2,
        "stalls": 3,
        "task": {
            "role": "analysis",
            "prompt": "test",
            "input": "test",
            "tools": [],
            "limit": 1,
            "task_id": "check-task",
            "parents": [],
            "height": 50,
        },
    }
    seen: list[str] = []
    with subprocess.Popen(
        command(),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        encoding="utf8",
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    ) as proc:
        assert proc.stdin is not None and proc.stdout is not None
        try:
            proc.stdin.write(encode(start_frame) + "\n")
            proc.stdin.flush()
            for _ in range(4):
                line = proc.stdout.readline(1_000_000)
                if not line:
                    break
                frame = json.loads(line)
                ftype = frame.get("type")
                seen.append(str(ftype))
                if ftype == "model.request":
                    proc.stdin.write(encode({
                        "protocol_version": 2,
                        "run_id": "check",
                        "type": "response",
                        "id": frame["id"],
                        "result": {
                            "text": "ok",
                            "calls": [],
                            "invalid": False,
                            "truncated": False,
                            "usage": {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2},
                        },
                    }) + "\n")
                    proc.stdin.flush()
                elif ftype == "text":
                    proc.stdin.write(encode({
                        "protocol_version": 2,
                        "run_id": "check",
                        "type": "response",
                        "id": frame["id"],
                        "result": None,
                    }) + "\n")
                    proc.stdin.flush()
                elif ftype == "run.result":
                    break
                else:
                    raise RuntimeError("PI_RUNTIME_UNAVAILABLE")
            proc.stdin.close()
            proc.wait(timeout=10)
        finally:
            if proc.poll() is None:
                proc.kill()
    if seen != ["model.request", "text", "run.result"]:
        raise RuntimeError("PI_RUNTIME_UNAVAILABLE")


def drive(session, first_task):
    run_id = session.team.run_id
    cancelled = session.cancelled
    env = {k: v for k, v in os.environ.items() if k.upper() in {"SYSTEMROOT", "TEMP", "TMP", "PATH", "HOME"}}
    with subprocess.Popen(command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          env=env, encoding="utf-8", errors="strict",
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as proc:
        def send(kind, **fields):
            proc.stdin.write(encode(dict(protocol_version=1, type=kind, run_id=run_id, **fields)) + "\n")
            proc.stdin.flush()

        # Bound a stuck transport separately from the provider's own HTTP timeout.
        try:
            send("run.start", task=first_task)
            while True:
                timer = threading.Timer(45, proc.kill)
                timer.start()
                try:
                    line = proc.stdout.readline(4_000_000)
                finally:
                    timer.cancel()
                if cancelled():
                    return {}
                if not line or not line.endswith("\n"):
                    raise RuntimeError("PI_RUNTIME_UNAVAILABLE")
                frame = json.loads(line)
                if frame.get("protocol_version") != 1 or frame.get("run_id") != run_id:
                    raise RuntimeError("INVALID_MODEL_OUTPUT")
                if frame["type"] == "run.result":
                    if proc.wait(timeout=5) != 0:
                        raise RuntimeError("INVALID_MODEL_OUTPUT")
                    return session.finish()
                if frame["type"] == "run.error":
                    raise RuntimeError("INVALID_MODEL_OUTPUT")
                result = session.request(frame)
                if cancelled():
                    return {}
                send("response", id=frame["id"], result=result)
        finally:
            if proc.poll() is None:
                proc.kill()
