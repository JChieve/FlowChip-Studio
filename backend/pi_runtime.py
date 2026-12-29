"""Per-round Pi subprocess. Only Python can authorize tools and produce a proposal."""
import json
import logging
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

from backend.llm_client import HumanMessage, SystemMessage

from backend import agent, capabilities, dim_pool, llm, pi_review, principles, vision_supervisor
from backend.model_trace import model_end
from backend.storage import db, encode, uid
from backend.agent_team import ROOT, Team, profile, setting
from backend.cad_workspace import Workspace, cad_workspace, load_checkpoint

LOG = logging.getLogger("flowchip.pi")


ENTRY = ROOT / ("dist/main.mjs" if getattr(sys, "frozen", False) else "runtime/main.ts")
STAGES = {"main": "language", "cad": "compiler", "simulation": "comsol", "review": "review", "analysis": "analysis"}
LIMITS = {"main": 4, "cad": 18, "simulation": 4, "review": 2, "analysis": 1}


def _clip_issue(text: str, limit: int = 2400) -> str:
    clean = (text or "").strip()
    if len(clean) <= limit:
        return clean
    cut = clean[:limit].rsplit("\n", 1)[0].rstrip()
    if len(cut) < limit // 2:
        cut = clean[:limit].rstrip()
    return f"{cut}…"


def _bake_script_params(code: str, overrides: dict[str, float] | None) -> str:
    """AST-safe baking of user-tuned script_params into chip.param(...) default literals."""
    if not code or not overrides:
        return code
    import ast
    import math
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return code
    clean_ov: dict[str, str] = {}
    for key, val in overrides.items():
        if not isinstance(key, str) or not key:
            continue
        try:
            fval = float(val)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(fval):
            continue
        clean_ov[key] = str(int(fval)) if fval.is_integer() else f"{fval:g}"
    if not clean_ov:
        return code

    raw = code.encode("utf-8")
    lines = raw.splitlines(keepends=True)
    line_offsets = [0]
    for ln in lines:
        line_offsets.append(line_offsets[-1] + len(ln))

    def _span(node: ast.AST) -> tuple[int, int] | None:
        if not hasattr(node, "lineno") or not hasattr(node, "end_lineno"):
            return None
        s_off = line_offsets[node.lineno - 1] + node.col_offset
        e_off = line_offsets[node.end_lineno - 1] + node.end_col_offset
        return s_off, e_off

    replacements: list[tuple[int, int, str]] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        if not (isinstance(node.func, ast.Attribute) and node.func.attr == "param"):
            continue
        # Extract key (1st positional or `key=` keyword)
        key_node = node.args[0] if len(node.args) >= 1 else next((kw.value for kw in node.keywords if kw.arg == "key"), None)
        if not (isinstance(key_node, ast.Constant) and isinstance(key_node.value, str)):
            continue
        lit = clean_ov.get(key_node.value)
        if lit is None:
            continue
        # Extract default value node (2nd positional or `default=` keyword)
        val_node = node.args[1] if len(node.args) >= 2 else next((kw.value for kw in node.keywords if kw.arg == "default"), None)
        if val_node is None:
            continue
        # Only replace pure numeric literals (int/float or unary +/- on numeric literal), never expressions like `200 * 2`
        is_num = isinstance(val_node, ast.Constant) and isinstance(val_node.value, (int, float)) and not isinstance(val_node.value, bool)
        is_unary_num = (
            isinstance(val_node, ast.UnaryOp)
            and isinstance(val_node.op, (ast.UAdd, ast.USub))
            and isinstance(val_node.operand, ast.Constant)
            and isinstance(val_node.operand.value, (int, float))
        )
        if not (is_num or is_unary_num):
            continue
        sp = _span(val_node)
        if sp is not None:
            replacements.append((sp[0], sp[1], lit))

    if not replacements:
        return code
    out = raw
    for s_off, e_off, lit in sorted(replacements, key=lambda x: x[0], reverse=True):
        out = out[:s_off] + lit.encode("utf-8") + out[e_off:]
    return out.decode("utf-8")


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
        self.task_id = None
        self.bound_geometry = None
        self.parent = None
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
            if isinstance(saved.get("dim_pool"), dict):
                self.state["dim_pool"] = saved["dim_pool"]
            if not (self.state.get("dim_pool") or {}).get("spec_dims"):
                dim_pool.init_or_update_spec(self.state, saved["spec"], saved["request"])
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
        role_rem = self.team.budget.role_remaining(role)
        if not self.team.remaining or role_rem <= 0:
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
            effort_mode = getattr(self.team, "reasoning_effort", "auto") or "auto"
            if effort_mode == "off" and hasattr(model, "with_disable_thinking"):
                model = model.with_disable_thinking(True)
            elif effort_mode in {"low", "medium", "high"} and hasattr(model, "with_reasoning_effort"):
                if effort_mode == "high" and role in {"main", "review"}:
                    model = model.with_reasoning_effort("medium")
                else:
                    model = model.with_reasoning_effort(effort_mode)
            else:
                if role in {"main", "review", "analysis"} and hasattr(model, "with_reasoning_effort"):
                    model = model.with_reasoning_effort("low")
                elif role in {"cad", "simulation"} and hasattr(model, "with_reasoning_effort"):
                    model = model.with_reasoning_effort("medium")
            self.model = model.bind_tools(list(self.tools.values())) if self.tools else model
        self.limit = min(LIMITS[role], role_rem)
        self.pending = None
        content = encode(payload)
        self.messages = [SystemMessage(content=prompt), HumanMessage(content=content)]
        return {"role": role, "prompt": prompt, "input": content, "tools": list(self.tools), "limit": self.limit}

    def request(self, frame, *, facts=True):
        if self.output is not None or frame["role"] != self.role:
            raise RuntimeError("INVALID_MODEL_OUTPUT")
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
            return self.run_tool(call)
        except Exception:
            self.end_tool("failed")
            raise
        finally:
            self.end_tool("completed")

    def run_tool(self, call):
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
                            return {"finished": True, "message": "已自动提交校验通过的草稿",
                                    "facts": self.execute("cad_workspace", {"action": "finalize"})}
                        self.output = {"answer": "已达到本轮 CAD 步数上限。" + ("发送「继续草稿」可继续。" if self.checkpoints else "")}
                        self.progress("needs_input")
                        return {"finished": True, "message": note}
                    msg = str(result) if result is not True else (f"{note}。{inline_check}" if inline_check else note + "，继续编辑或 finalize")
                    return {"finished": False, "changed": result is True, "message": msg}
            return {"finished": True, "message": "已校验", "facts": self.execute(call["name"], call["args"])}
        except (ValueError, TypeError, SyntaxError, TimeoutError) as exc:
            self.end_tool("rejected")
            hint = agent._format_constraint_hint(exc)[:1500]
            if self.role == "cad" and self.workspace.current:
                self.workspace.issue = hint[:500]
                self.checkpoint()
                hint = "草稿已保留。用 cad_workspace 的 patch 操作精确替换错误片段，再 finalize。\n" + hint
            return {"finished": False, "rejected": True, "message": hint}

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
            spec_dict = spec.model_dump(mode="json")
            user_msg = self.state.get("message", "")
            preflight = vision_supervisor.run_physics_preflight(
                spec_dict,
                user_request=f"{user_msg}\n{steps}",
                parent_design=None if spec.intent == "new_design" else self.state.get("parent"),
            )
            raw_ack = args.get("acknowledge_physics_risks")
            acknowledged = raw_ack is True or (isinstance(raw_ack, str) and raw_ack.strip().lower() == "true")
            user_forced = any(
                tok in user_msg
                for tok in ("按原尺寸", "按我原参数", "忽略风险", "强制按", "直接按此", "确认出图", "按推荐")
            )
            if (
                preflight.get("blocking_risks")
                and spec.intent != "simulate_current"
                and not acknowledged
                and not user_forced
            ):
                risk_txt = "；".join(preflight["blocking_risks"])
                raise ValueError(
                    f"确定性物理预审检测到高风险，暂缓直接派发 CAD：{risk_txt}。"
                    "若用户尚未确认这些风险，请先调用 ask_clarification 向用户说明具体物理/工艺风险与推荐修正方案，"
                    "并提供「按推荐方案开始画 / 严格按原尺寸直接画」选项；若用户已在历史对话中确认按原尺寸执行，"
                    "请带 acknowledge_physics_risks=true 重新调用 submit_design_spec。"
                )
            self.state.update(
                spec=spec_dict,
                spec_steps=steps,
                physics_preflight=preflight,
            )
            dim_pool.init_or_update_spec(self.state, spec_dict, user_msg)
            self.progress("completed")
            self.parent = None if spec.intent == "new_design" else self.state["parent"]
            return {"intent": spec.intent}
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
            self.candidate = result
            return {"issue": issue}
        if name == "submit_review":
            verdict = pi_review.submit_review.get_input_schema().model_validate(args)
            if not verdict.issue.strip() and verdict.target != "pass":
                raise ValueError("请说明具体偏差或需要用户确认的问题。")
            if verdict.target == "pass":
                self.progress("completed")
            self.output = {"target": verdict.target, "issue": _clip_issue(verdict.issue)}
            return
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
        from engineering.cad import preview as cad_preview
        draft = design.model_dump(mode="json")
        summary = agent._summarize_compiled_design(draft)
        body = self.state["spec_steps"] or self.text
        self.progress("completed")
        self.state.update(draft_design=draft, cad_summary=f"{body}\n\n{summary}".strip())
        preview_data = None
        try:
            preview_data = cad_preview(design)
            dim_pool.record_actual_geometry(self.state, draft, preview_data)
        except Exception:
            LOG.debug("dim_pool geometry snapshot skipped", exc_info=True)
        issue = pi_review.check_geometry(
            self.state["spec"],
            draft["geometry"],
            preview_data=preview_data,
            user_request=self.state.get("message", ""),
        )
        self.candidate = {"proposal": draft, "answer": f"{body}\n\n{summary}。请核对后确认生成 CAD。".strip()[:6000]}
        self.visual_input = (design, summary)
        self.visual_preview = preview_data
        return {"issue": issue}

    def start_cad(self):
        tools = [agent.propose_design, agent.propose_cad_script, cad_workspace]
        if self.parent and self.parent.get("chip_type") == "blocks":
            tools.append(agent.patch_blocks)
        payload = {"design_spec": self.state["spec"], "drawing_steps": self.state["spec_steps"],
                   "confirmed_parent": self.parent}
        if not self.workspace.current and self.parent and self.parent.get("chip_type") == "script":
            geom = self.parent["geometry"]
            metadata = {k: geom[k] for k in agent.CadScriptInput.model_fields if k in geom}
            tuned = geom.get("script_params") if isinstance(geom.get("script_params"), dict) else None
            if tuned and isinstance(metadata.get("script_code"), str):
                metadata["script_code"] = _bake_script_params(metadata["script_code"], tuned)
                payload["user_tuned_params"] = dict(tuned)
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
        steers = [st.get("note") for st in ((self.state.get("dim_pool") or {}).get("user_steers") or []) if st.get("note")]
        if steers:
            payload["user_hot_steers"] = steers[-4:]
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

    def finish(self):
        if self.output is None:
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        return self.output

def scheduler(run_id):
    with db(write=True) as conn:
        conn.execute("INSERT OR IGNORE INTO run_scheduler VALUES(?,?)", (run_id, "pi"))
    return "pi"


def invoke(state, run_id, cancelled):
    session = Round(Team(run_id), cancelled, state)
    scheduler(run_id)
    from backend.pi_bridge import plan
    return plan(session)


def analyze(parameters, metrics, run_id, cancelled, team=None, parents=()):
    session = Round(team or Team(run_id), cancelled)
    session.parents = list(parents)
    scheduler(run_id)
    try:
        task = session.task("analysis", {"parameters": parameters, "validated_metrics": metrics}, [])
        from backend.pi_bridge import run
        return run(session, task)["answer"]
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
