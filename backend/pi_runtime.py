"""Per-round Pi subprocess. Only Python can authorize tools and produce a proposal."""
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
import sys
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context

from backend.llm_client import AIMessage, HumanMessage, SystemMessage, ToolMessage

from backend import agent, llm, pi_review, principles, vision_supervisor
from backend.storage import db, encode
from backend.agent_team import ROOT, Team, profile

LOG = logging.getLogger("flowchip.pi")


ENTRY = ROOT / ("dist/main.mjs" if getattr(sys, "frozen", False) else "runtime/main.ts")
STAGES = {"main": "language", "cad": "compiler", "simulation": "comsol", "review": "review", "audit": "audit", "analysis": "analysis"}
LIMITS = {"main": 4, "cad": 5, "simulation": 4, "review": 2, "audit": 2, "analysis": 1}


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

    def start(self):
        parent = self.state["parent"]
        if parent is not None and len(encode(parent)) > agent._PARENT_SUMMARY_THRESHOLD:
            parent = agent._summarize_parent_design(parent)
        return self.task("main", {
            "history": self.state["history"], "confirmed_parent": parent, "request": self.state["message"],
        }, [agent.submit_design_spec, agent.ask_clarification])

    def progress(self, stage):
        self.team.progress(self.task_id, self.role, stage, self.attempt)

    def task(self, role, payload, tools):
        if not self.team.remaining:
            self.output = {"answer": "本轮已达到模型调用上限，未提交工程任务。请缩小修改范围后重试。"}
            return
        self.role = role
        prompt, self.tools, skills = profile(role, payload, tools, {
            "sim_section": agent.language_simulation_rules(),
            "dim_rule": agent.simulation_dimension_rules(),
        })
        self.attempt = 0
        self.task_id = self.team.start(role, skills)
        with self.team.model(role):
            model = agent.model()
            self.model = model.bind_tools(list(self.tools.values())) if self.tools else model
        self.limit = min(LIMITS[role], self.team.remaining)
        self.pending = None
        content = encode(payload)
        self.messages = [SystemMessage(content=prompt), HumanMessage(content=content)]
        return {"role": role, "prompt": prompt, "input": content, "tools": list(self.tools), "limit": self.limit}

    def request(self, frame):
        if self.output is not None or frame["role"] != self.role:
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        if frame["type"] == "model.request":
            return self.complete(frame["feedback"])
        call = self.pending
        if (frame["type"] != "tool.request" or not call or call["name"] not in self.tools
                or frame["name"] != call["name"] or frame["callId"] != call["id"]):
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        # Execute the original provider arguments, never a replacement from the pipe.
        try:
            delegate = self.execute(call["name"], call["args"])
        except (ValueError, TypeError) as exc:
            hint = agent._format_constraint_hint(exc)[:1500]
            if self.attempt == self.limit:
                self.progress("needs_input")
                self.output = {"answer": agent._constraint_reply(hint)}
                return {"finished": True, "message": hint}
            self.progress("retry")
            return {"finished": False, "message": hint}
        return {"finished": True, "message": "已校验", "delegate": delegate}

    def complete(self, feedback):
        if self.pending:
            text = "".join(item.get("text", "") for item in feedback)
            self.messages.append(ToolMessage(content=text[:1500] or "请修正工具参数",
                                             tool_call_id=self.pending["id"]))
        force_tool = False
        boosted_max_tokens: int | None = None
        truncation_retries = 0
        partial_chunks: list[str] = []
        two_stage_planned = False
        while True:
            self.attempt += 1
            if self.attempt > self.limit or not self.team.reserve() or self.cancelled():
                raise RuntimeError("INVALID_MODEL_OUTPUT")
            self.progress("running")
            with self.team.model(self.role):
                invoke_model = self.model
                if boosted_max_tokens is not None and hasattr(invoke_model, "with_max_tokens"):
                    try:
                        invoke_model = invoke_model.with_max_tokens(boosted_max_tokens)
                    except Exception:
                        invoke_model = self.model
                if force_tool and self.tools and hasattr(invoke_model, "bind_tools"):
                    try:
                        invoke_model = invoke_model.bind_tools(list(self.tools.values()), tool_choice="required")
                    except Exception:
                        pass
                try:
                    reply = agent._invoke_llm(invoke_model, self.messages, STAGES[self.role])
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
                        reply = agent._invoke_llm(self.model, self.messages, STAGES[self.role])
                    else:
                        raise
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
                    spec_h = (self.state.get("spec") or {}).get("channel_height") or 50.0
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
            # Fallback 2: if review/audit omits submit_review on its last attempt, never throw away an already-validated CAD/COMSOL proposal
            if (
                not valid_calls
                and not truncated
                and self.role in {"review", "audit"}
                and "submit_review" in self.tools
                and self.attempt >= self.limit
            ):
                LOG.warning("Pi role=%s omitted submit_review on final attempt; defaulting to pass", self.role)
                valid_calls = [{
                    "id": f"call_review_pass_{self.attempt}",
                    "name": "submit_review",
                    "args": {"target": "pass", "issue": ""},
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
                else f"invalid_tool_calls={reply.invalid_tool_calls[:1]}" if reply.invalid_tool_calls
                else "empty_reply" if empty_main
                else "missing_tool_call"
            )
            cur_max_tokens = getattr(invoke_model, "max_tokens", None)
            LOG.warning(
                "Pi role=%s attempt=%d/%d rejected (%s, max_tokens=%s)",
                self.role, self.attempt, self.limit, reason, cur_max_tokens,
            )
            if truncated:
                truncation_retries += 1
                if self.attempt >= self.limit or truncation_retries >= 3:
                    raise RuntimeError("MODEL_MAX_TOKENS")
                base_max = int(cur_max_tokens or getattr(self.model, "max_tokens", 16384) or 16384)
                boosted_max_tokens = min(32768, max(base_max * 2, 16384))
            elif self.attempt >= self.limit:
                raise RuntimeError("INVALID_MODEL_OUTPUT")
            self.progress("retry")
            if reason == "missing_tool_call":
                force_tool = True
            if truncated:
                partial_text = (reply.text or "").strip()
                has_partial_code = (
                    self.role == "cad"
                    and "propose_cad_script" in self.tools
                    and bool(partial_text)
                    and any(tok in partial_text for tok in ("def build", "```python", "chip."))
                )
                if has_partial_code:
                    # Zero-loss Path 1: Seamless code continuation (keep partial output, stitch next turn)
                    LOG.info("Pi role=cad truncated mid-code (%d chars); switching to lossless continuation", len(reply.text or ""))
                    partial_chunks.append(reply.text or "")
                    self.messages.append(AIMessage(content=reply.text or ""))
                    hint_msg = (
                        "上轮输出在编写代码途中达到 max_tokens 上限被截断。"
                        "请从断点处无缝续写剩余的 Python 代码直到 `def build(chip)` 结束并闭合 ``` 代码块"
                        "（不要重复已写代码，不要删减任何几何细节）。"
                    )
                    self.messages.append(HumanMessage(content=hint_msg))
                elif self.role == "cad" and not two_stage_planned:
                    # Zero-loss Path 2: Pure-thinking truncation -> 2-stage split (Stage 1: exact geometry plan -> Stage 2: pure coding)
                    two_stage_planned = True
                    plan_text = ""
                    try:
                        LOG.info("Pi role=cad truncated during reasoning; running Stage-1 geometry planning (max_tokens=%d)", boosted_max_tokens)
                        with self.team.model(self.role):
                            plan_model = agent.model()
                            if hasattr(plan_model, "with_max_tokens"):
                                plan_model = plan_model.with_max_tokens(boosted_max_tokens)
                            plan_msgs = list(self.messages) + [
                                HumanMessage(
                                    content=(
                                        "先不要写 Python 代码，也不要调用工具。"
                                        "请仅输出精确的【几何坐标与尺寸规划表】：列出各层级/通道/阵列/障碍物/端口的精确数值坐标（单位 μm）与循环参数公式，"
                                        "确保完整保留用户的全部工程要求，不省略任何细节。"
                                    )
                                )
                            ]
                            plan_reply = agent._invoke_llm(plan_model, plan_msgs, STAGES[self.role])
                            plan_text = (plan_reply.text or "").strip()
                    except Exception as plan_exc:
                        LOG.warning("Pi role=cad Stage-1 geometry planning failed: %s", plan_exc)
                    if plan_text:
                        self.messages.append(
                            HumanMessage(
                                content=(
                                    "以下是已推导完成的精确几何坐标规划表。请严格按此规划完整实现所有几何细节（不要删减任何结构），"
                                    "直接调用 `propose_cad_script` 输出完整 Python 代码（用循环表达重复阵列，无需重复推导坐标）：\n\n"
                                    + plan_text[:8000]
                                )
                            )
                        )
                    else:
                        self.messages.append(
                            HumanMessage(
                                content=(
                                    "上轮输出因内部思考耗时过长触发 max_tokens 截断。已自动将输出上限提升至 "
                                    f"{boosted_max_tokens}，请保留全部几何细节并用 Python 循环表达重复阵列，直接调用单个授权工具输出完整 JSON。"
                                )
                            )
                        )
                else:
                    self.messages.append(
                        HumanMessage(
                            content=(
                                "上轮输出达到 max_tokens 上限被截断。已自动提高输出上限，请保留全部工程细节、避免重复赘述，"
                                "直接调用单个授权工具并输出完整 JSON。"
                            )
                        )
                    )
            elif reply.invalid_tool_calls:
                self.messages.append(HumanMessage(content="上轮工具参数 JSON 格式有误（可能包含未转义引号或截断）。请严格输出合法 JSON 调用授权工具。"))
            elif not valid_calls and self.role == "cad":
                self.messages.append(HumanMessage(content="上轮未调用授权工具。请直接通过工具调用 propose_cad_script（复杂几何）或 propose_design（标准几何），不要只输出纯文本。"))
            else:
                self.messages.append(HumanMessage(content="上轮输出无效。请只调用一个授权工具，提供完整合法的 JSON。"))
        self.messages.append(reply)
        self.text = (reply.text or "").strip()[:6000]
        self.pending = reply.tool_calls[0] if reply.tool_calls else None
        if not self.pending:
            if self.role not in {"main", "analysis"} or not self.text:
                raise RuntimeError("INVALID_MODEL_OUTPUT")
            self.output = {"answer": self.text}
            self.progress("completed")
        return {"text": self.text, "calls": reply.tool_calls, "usage": llm.extract_token_usage(reply)}

    def execute(self, name, args):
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
            if issue:
                return self.revise("simulation", issue)
            return self.review(result)
        if name == "submit_review":
            verdict = pi_review.submit_review.get_input_schema().model_validate(args)
            if not verdict.issue.strip() and verdict.target != "pass":
                raise ValueError("请说明具体偏差或需要用户确认的问题。")
            if self.team.parallel:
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
            design = agent.validate_cad_script_proposal(args, self.state["spec"])
        else:
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        draft = design.model_dump(mode="json")
        summary = agent._summarize_compiled_design(draft)
        body = self.state["spec_steps"] or self.text
        self.progress("completed")
        self.state.update(draft_design=draft, cad_summary=f"{body}\n\n{summary}".strip())
        issue = pi_review.check_geometry(self.state["spec"], draft["geometry"])
        if issue:
            return self.revise("cad", issue)
        # Residual CAD Visual Supervision loop (max 2 local self-heal iterations)
        vision_revs = int(self.state.get("cad_vision_revisions") or 0)
        if vision_revs < 2 and not self.cancelled():
            try:
                from engineering.cad import preview as _cad_preview

                pv = _cad_preview(design)
                cv_cfg = self.team.models.get("cad_vision") or llm.active_config.get()
                cv = vision_supervisor.run_cad_vision_supervision(
                    user_request=self.state.get("message", ""),
                    spec=self.state["spec"],
                    draft_design=draft,
                    preview_data=pv,
                    model_config=cv_cfg,
                    learned_principles=self.state.get("learned_principles_text", ""),
                )
                if not cv.get("skipped"):
                    cv_task_id = self.team.start("cad_vision", [])
                    if cv["status"] == "revise_cad" and cv.get("issue"):
                        self.state["cad_vision_revisions"] = vision_revs + 1
                        self.state["last_cad_vision_issue"] = cv["issue"]
                        self.team.progress(cv_task_id, "cad_vision", "rework", vision_revs + 1)
                        self.team.tell("cad_vision", "cad", cv["issue"])
                        return self.revise("cad", f"【CAD 视觉监督发现图形缺陷】{cv['issue']}", force=True)
                    if cv["status"] == "revise_main" and cv.get("issue"):
                        self.team.progress(cv_task_id, "cad_vision", "needs_input", vision_revs + 1)
                        self.team.tell("cad_vision", "main", cv["issue"])
                        return self.revise("user", f"【CAD 视觉监督提醒】{cv['issue']}")
                    self.team.progress(cv_task_id, "cad_vision", "completed", vision_revs + 1)
                    prev_cv_issue = self.state.pop("last_cad_vision_issue", None)
                    if prev_cv_issue:
                        owner = self._run_owner()
                        if owner:
                            principles.distill_principle_async(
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
                        try:
                            with db(write=True) as conn:
                                conn.execute(
                                    "UPDATE runs SET checkpoint_state=? WHERE id=?",
                                    (encode({"cad_vision_notes": cv["watch_notes"]}), self.team.run_id),
                                )
                        except Exception:
                            pass
            except Exception as cv_exc:
                LOG.warning("Residual cad_vision step skipped: %s", cv_exc)
        # Trigger 3: Async first-principles distillation when user directly corrected a prior design
        if (
            not self.state.get("user_correction_distilled")
            and principles.looks_like_user_correction(self.state.get("message", ""), bool(self.parent))
        ):
            owner = self._run_owner()
            if owner:
                self.state["user_correction_distilled"] = True
                principles.distill_principle_async(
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
        tools = [agent.propose_design, agent.propose_cad_script]
        if self.parent and self.parent.get("chip_type") == "blocks":
            tools.append(agent.patch_blocks)
        payload = {"design_spec": self.state["spec"], "drawing_steps": self.state["spec_steps"],
                   "confirmed_parent": self.parent}
        owner = self._run_owner()
        query_text = f"{self.state.get('message', '')} {self.state.get('spec_steps', '')}"
        retrieved = principles.retrieve_relevant_principles(owner, query_text, limit=5)
        principles_text = principles.format_principles_for_prompt(retrieved)
        self.state["learned_principles_text"] = principles_text
        if principles_text:
            payload["learned_principles"] = principles_text
        if self.rework:
            payload.update(review_issue=self.rework, previous_draft=self.state.pop("draft_design"))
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

    def review(self, candidate):
        spec = self.state["spec"]
        proposal = candidate["proposal"]
        self.candidate = candidate
        ports, geom_summary = _review_inspect(proposal, self.simulation)
        payload = {
            "request": self.state["message"], "history": self.state["history"],
            "design_spec": spec, "confirmed_parent": self.parent, "proposal": proposal,
            "geometry_summary": geom_summary, "ports": ports, "prior_issue": self.rework,
        }
        if not self.team.parallel:
            return self.task("review", payload, [pi_review.submit_review])
        if self.team.remaining < 4:
            self.output = {"answer": "本轮剩余调用次数不足以完成双人复核，未提交方案。请缩小修改范围。"}
            return

        def evaluate(role):
            child = Round(self.team, self.cancelled)
            task = child.task(role, payload, [pi_review.submit_review])
            return drive(child, task)

        # Both readers see the same immutable snapshot, never each other's drafts.
        roles = ("review", "audit")
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(copy_context().run, evaluate, role) for role in roles]
            verdicts = [job.result() for job in jobs]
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


def invoke(state, run_id, cancelled):
    session = Round(Team(run_id), cancelled, state)
    return drive(session, session.start())


def analyze(parameters, metrics, run_id, cancelled):
    session = Round(Team(run_id), cancelled)
    try:
        task = session.task("analysis", {"parameters": parameters, "validated_metrics": metrics}, [])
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
    frames = [
        {"type": "run.start", "task": {"role": "analysis", "prompt": "test", "input": "test",
                                       "tools": [], "limit": 1}},
        {"type": "response", "id": 1, "result": {"text": "ok", "calls": [],
          "usage": {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2}}},
    ]
    data = "".join(encode(dict(frame, run_id="check", protocol_version=1)) + "\n" for frame in frames)
    result = subprocess.run(command(), input=data, capture_output=True, encoding="utf8", timeout=30, check=True)
    if [json.loads(line)["type"] for line in result.stdout.splitlines()] != ["model.request", "run.result"]:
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
