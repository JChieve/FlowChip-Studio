"""Run-scoped capabilities for the Pi v2 protocol. No provider credentials cross the pipe."""
import copy
import json
import logging
import os
import queue
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context

from backend import agent, dim_pool, llm, pi_review, principles, vision_supervisor
from backend.llm_client import (
    AIMessage,
    HumanMessage,
    StreamPreemptedError,
    SystemMessage,
    ToolMessage,
    active_abort_check,
)
from backend.pi_runtime import Round, command, setting, _clip_issue
from backend.storage import db, encode

LOG = logging.getLogger("flowchip.pi.bridge")


def plan(session):
    return run(session, None)


def postprocess(team, cancelled, output, message, parameters, metrics, images, notes, config):
    s = Round(team, cancelled, {"message": message})
    s.post = dict(user_request=message, design=parameters or {}, metrics=metrics,
                  image_paths=images, cad_vision_notes=notes, model_config=config)
    result = run(s, None, job=True)
    if result.get("vision"):
        output["vision_diagnosis"] = result["vision"]
    return result.get("answer", "")


def _poll_user_signals(s) -> list[str]:
    """OS-style SIGSTOP/SIGCONT pause check + hot-steer user signal injection before each LLM turn."""
    run_id = getattr(getattr(s, "team", None), "run_id", None)
    if not run_id:
        return []
    announced_pause = False
    while True:
        if s.cancelled():
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        with db() as conn:
            sig_row = conn.execute(
                "SELECT payload FROM events WHERE run_id=? AND type='agent.signal' ORDER BY id DESC LIMIT 1",
                (run_id,),
            ).fetchone()
        latest_kind = ""
        if sig_row:
            try:
                latest_kind = str(json.loads(sig_row[0]).get("kind") or "")
            except Exception:
                latest_kind = ""
        if latest_kind == "pause":
            if not announced_pause:
                announced_pause = True
                try:
                    s.progress("running", "进程已暂停（等待继续）")
                except Exception:
                    pass
            time.sleep(0.4)
            continue
        if announced_pause:
            try:
                s.progress("running", "已恢复执行")
            except Exception:
                pass
        break

    if getattr(s, "_speculative", False):
        return []
    with s.team.budget.lock:
        last_id = int(getattr(s.team, "_last_signal_msg_id", 0) or 0)
        with db() as conn:
            rows = conn.execute(
                "SELECT id, body FROM agent_messages WHERE run_id=? AND sender='user' AND id>? ORDER BY id",
                (run_id, last_id),
            ).fetchall()
        if not rows:
            return []
        s.team._last_signal_msg_id = int(rows[-1][0])
    return [str(r[1]) for r in rows if r[1]]


def model(s, f):
    if f["model"] != s.role or f["tools"] != list(s.tools) or s.output is not None:
        raise RuntimeError("INVALID_MODEL_OUTPUT")
    s.messages = []
    for item in f["messages"]:
        role = item["role"]
        cls = dict(system=SystemMessage, user=HumanMessage, assistant=AIMessage, tool=ToolMessage)[role]
        s.messages.append(cls(**{k: v for k, v in item.items() if k != "role"}))
    all_steers: list[str] = []
    target_state = getattr(s, "_root_state", None)
    if not isinstance(target_state, dict):
        target_state = getattr(s, "state", None)
    steers = _poll_user_signals(s)
    if steers:
        all_steers.extend(steers)
        for st in steers:
            if isinstance(target_state, dict):
                dim_pool.record_user_steer(target_state, st)
        s.messages.append(
            HumanMessage(
                content="【用户运行中热插话指令，请立即在当前步骤采纳并按此调整】\n" + "\n".join(steers)
            )
        )
    if not f.get("fallback"):
        s.attempt += 1
        if s.attempt > s.limit or s.cancelled():
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        if not s.team.reserve():
            raise RuntimeError("AGENT_BUDGET")
        s.progress("running")
    with s.team.model(s.role):
        bound = s.model
        requested_max_tokens = f.get("max_tokens")
        if requested_max_tokens is not None and hasattr(bound, "with_max_tokens"):
            try:
                bound = bound.with_max_tokens(int(requested_max_tokens))
            except Exception:
                pass
        requested_effort = f.get("reasoning_effort")
        if requested_effort and hasattr(bound, "with_reasoning_effort"):
            try:
                bound = bound.with_reasoning_effort(str(requested_effort))
            except Exception:
                pass
        if f.get("disable_thinking") and hasattr(bound, "with_disable_thinking"):
            try:
                bound = bound.with_disable_thinking(True)
            except Exception:
                pass
        if f["force"] and s.tools and hasattr(bound, "bind_tools"):
            try:
                bound = bound.bind_tools(list(s.tools.values()), tool_choice="required")
            except Exception:
                pass
        def _latest_signal_id() -> int:
            rid = getattr(getattr(s, "team", None), "run_id", None)
            if not rid:
                return 0
            with db() as conn:
                row = conn.execute(
                    "SELECT id FROM events WHERE run_id=? AND type='agent.signal' ORDER BY id DESC LIMIT 1",
                    (rid,),
                ).fetchone()
            return int(row[0]) if row else 0

        reply = None
        for _preempt_round in range(6):
            base_sig_id = _latest_signal_id()
            last_probe = [0.0]

            def _should_abort_stream() -> bool:
                if s.cancelled():
                    return True
                now_m = time.monotonic()
                if now_m - last_probe[0] < 0.6:
                    return False
                last_probe[0] = now_m
                rid = getattr(getattr(s, "team", None), "run_id", None)
                if not rid:
                    return False
                with db() as conn:
                    row = conn.execute(
                        "SELECT id, payload FROM events WHERE run_id=? AND type='agent.signal' AND id>? ORDER BY id DESC LIMIT 1",
                        (rid, base_sig_id),
                    ).fetchone()
                if not row:
                    return False
                try:
                    k = str(json.loads(row[1]).get("kind") or "")
                except Exception:
                    k = ""
                return k == "pause" or (k == "steer" and not getattr(s, "_speculative", False))

            tok = active_abort_check.set(_should_abort_stream)
            try:
                reply = s.team.budget.invoke(bound, s.provider, role=s.role)
                break
            except StreamPreemptedError:
                if s.cancelled():
                    raise RuntimeError("INVALID_MODEL_OUTPUT")
                s.progress("running", "收到抢占信号，正在中断当前生成并响应")
                new_steers = _poll_user_signals(s)
                if new_steers:
                    all_steers.extend(new_steers)
                    for st in new_steers:
                        if isinstance(target_state, dict):
                            dim_pool.record_user_steer(target_state, st)
                    s.messages.append(
                        HumanMessage(
                            content="【用户运行中热插话指令，请立即在当前步骤采纳并按此调整】\n" + "\n".join(new_steers)
                        )
                    )
                continue
            except Exception as exc:
                status = getattr(exc, "status_code", None) or getattr(getattr(exc, "response", None), "status_code", None)
                if (f["force"] or requested_max_tokens is not None or requested_effort or f.get("disable_thinking")) and status in (400, 422):
                    return {"unsupported": True}
                raise
            finally:
                active_abort_check.reset(tok)
        if reply is None:
            raise RuntimeError("INVALID_MODEL_OUTPUT")
    s.progress("running")
    meta = reply.response_metadata or {}
    s.text = (reply.text or "").strip()[:6000]
    calls = [c for c in reply.tool_calls if c["name"] in s.tools][:1]
    s.pending = calls[0] if calls else None
    return dict(text=reply.text or "", calls=calls, invalid=bool(reply.invalid_tool_calls),
                truncated=(meta.get("finish_reason") or meta.get("stop_reason")) in ("length", "max_tokens"),
                reasoning_runaway=bool(meta.get("reasoning_runaway")),
                reasoning_effort_unsupported=bool(meta.get("reasoning_effort_unsupported")),
                max_tokens=getattr(bound, "max_tokens", None),
                usage=llm.extract_token_usage(reply),
                steers=all_steers)


class Capabilities:
    def __init__(self, session):
        self.root = session
        self.tasks = {}
        self.vision = {}
        self.used = set()
        self._state_lock = threading.Lock()

    def register(self, s, task, parents):
        if not task:
            return None
        self.tasks[s.task_id] = s
        return dict(task, task_id=s.task_id, parents=parents, height=(s.state.get("spec") or {}).get("channel_height_um") or 50)

    def dispatch(self, f):
        root = self.root
        team = root.team
        op = f["type"]
        if op == "open":
            parents = list(root.parents)
            role = f["role"]
            s = root
            if role == "main":
                task = s.main_task()
                if s.state["message"].strip() == "继续草稿" and task["role"] != "cad":
                    s.progress("needs_input")
                    s.output = {"answer": "当前对话和父版本没有可恢复的未完成几何方案，请重新发送设计需求。"}
                    return None
            elif role == "cad":
                task = s.start_cad()
            elif role == "simulation":
                if f.get("speculative"):
                    with self._state_lock:
                        spec_state = copy.deepcopy(root.state)
                    spec_state["spec"]["request_simulation"] = True
                    s = Round(team, root.cancelled, spec_state)
                    s._speculative = True
                    s.parents = parents
                    s.parent = root.parent
                    task = s.start_simulation(f.get("issue"))
                    if not task:
                        synth_id = f"spec_sim_{len(self.tasks)}"
                        self.tasks[synth_id] = s
                        return {"speculative_early_done": True, "task_id": synth_id}
                else:
                    s.state["spec"]["request_simulation"] = True
                    task = s.start_simulation(f.get("issue"))
            elif role == "analysis":
                task = s.task(role, {"parameters": s.post["design"], "validated_metrics": s.post["metrics"]}, [])
            elif role == "review":
                s = Round(team, root.cancelled)
                s._root_state = root.state
                s.parents = parents
                task = s.task(role, root.review_payload(root.candidate), [pi_review.submit_review])
            else:
                raise ValueError(role)
            return self.register(s, task, parents)
        if op == "commit_sim":
            child = self.tasks.get(f.get("task_id"))
            if child and child is not root:
                with self._state_lock:
                    root.state["spec"]["request_simulation"] = True
                    child_steers = ((child.state.get("dim_pool") or {}).get("user_steers") or [])
                    for st in child_steers:
                        if st.get("note"):
                            dim_pool.record_user_steer(root.state, st["note"])
                if getattr(child, "simulation", None) is not None:
                    root.simulation = child.simulation
                if getattr(child, "bound_geometry", None) is not None:
                    root.bound_geometry = child.bound_geometry
                if getattr(child, "candidate", None) is not None:
                    root.candidate = child.candidate
                if getattr(child, "output", None) is not None:
                    root.output = child.output
                child_tid = getattr(child, "task_id", None)
                if child_tid and child_tid not in root.parents:
                    root.parents = [*root.parents, child_tid]
            return {"committed": True}
        if op == "rollback_sim":
            tid = f.get("task_id")
            child = self.tasks.pop(tid, None)
            if child and child is not root:
                if getattr(child, "task_id", None):
                    try:
                        team.cancel_task(child.task_id, child.role, "图纸复核触发返工，已自动回滚推测仿真")
                    except Exception:
                        pass
                team.tell("main", "simulation", "图纸复核触发 CAD 返工，已自动回滚推测仿真配置")
            return {"rolled_back": True}
        if op == "join":
            root.parents = f["tasks"]
            return
        if op == "accept":
            root.output = dict(root.candidate)
            note = _clip_issue(f.get("note", ""), 500)
            if note and note not in {"通过", "pass", "无", "无异常"}:
                root.output["answer"] = f"{root.output.get('answer', '').rstrip()}\n\n> **工程审查提醒**：{note}".strip()[:6000]
            return
        if op == "answer":
            root.output = {"answer": f["text"]}
            return
        if op == "revision":
            issue = _clip_issue(f["issue"])
            target = f["target"]
            active = self.tasks[root.parents[0]] if f["sender"] == "review" else root
            root.candidate = None
            if f["stop"]:
                active.progress("needs_input")
                team.tell("main", "user", issue)
                header = ("请确认以下问题后再继续。" if target == "user" else
                          "方案经自动复核返工后仍存在未解决偏差，暂未提交生成。请核对以下复核意见并补充或调整需求：")
                root.output = {"answer": f"{header}\n\n{issue}"}
            else:
                active.progress("rework")
                team.tell(f["sender"], target, issue)
                root.rework = issue
            return issue
        if op == "comsol_vision":
            key, self.vision = team.auxiliary(op, vision_supervisor.run_comsol_vision_supervision, **root.post)
            root.parents = [key]
            self.sv_id = key
            return self.vision
        if op == "diagnosis":
            v = self.vision
            for key, role in (("cross_notes", "cad_vision"), ("cad_fix_prompt", "cad"), ("sim_coaching", "simulation")):
                if v.get(key):
                    team.tell("comsol_vision", role, v[key])
            block = f"\n\n### 仿真云图诊断\n{v['summary']}"
            if v.get("cad_fix_prompt"):
                block += f"\n\n> **几何优化建议**：{v['cad_fix_prompt']}"
            if v.get("sim_coaching"):
                block += f"\n\n> **仿真参数建议**：{v['sim_coaching']}"
            root.output.update(vision=v, answer=root.output["answer"].rstrip() + block)
            return
        if op == "cad_vision":
            from engineering.cad import preview
            try:
                design, _ = root.visual_input
                preview_data = getattr(root, "visual_preview", None) or preview(design)
                with self._state_lock:
                    draft = root.state["draft_design"]
                    cur_pool = root.state.get("dim_pool") or {}
                    cur_code = str((draft.get("geometry") or {}).get("script_code") or "")
                    cached_code = str((cur_pool.get("script_ref") or {}).get("script_code") or "")
                    if not cur_pool.get("actual_dims") or (cur_code and cur_code != cached_code):
                        dim_pool.record_actual_geometry(root.state, draft, preview_data)
                    pool_summary = dim_pool.format_pool_for_prompt(root.state, include_script=True)
                with self._state_lock:
                    cur_parents = list(root.parents)
                key, v = team.auxiliary(op, vision_supervisor.run_cad_vision_supervision,
                    parents=cur_parents, user_request=root.state["message"], spec=root.state["spec"],
                    draft_design=draft, preview_data=preview_data,
                    model_config=team.models.get(op) or llm.active_config.get(),
                    learned_principles=root.state.get("learned_principles_text", ""),
                    dim_pool_summary=pool_summary)
                with self._state_lock:
                    root.parents = [key]
                v_dict = dict(v)
                if not v_dict.get("skipped") and v_dict.get("status") in ("revise_cad", "revise_main") and v_dict.get("issue"):
                    raw_vision_issue = str(v_dict["issue"]).strip()
                    with self._state_lock:
                        dim_pool.record_governance(root.state, actor="cad_vision", decision=v_dict["status"], note=raw_vision_issue)
                        arb_parents = list(root.parents)
                    # Vision reports its raw finding to Chief Engineer (`main`), never directly duplicating to CAD
                    team.tell("cad_vision", "main", raw_vision_issue)
                    # Chief Engineer (`main`) Arbitration Gate: validate whether vision's rework request is reasonable
                    arb_key, arb = team.auxiliary(
                        "main",
                        vision_supervisor.arbitrate_cad_vision,
                        parents=arb_parents,
                        user_request=root.state["message"],
                        dim_pool_summary=pool_summary,
                        vision_status=v_dict["status"],
                        vision_issue=raw_vision_issue,
                        model_config=team.models.get("main") or llm.active_config.get(),
                    )
                    with self._state_lock:
                        root.parents = [arb_key]
                    if not (arb or {}).get("skipped") and (arb or {}).get("decision") in ("approve_rework", "overrule_pass", "ask_user"):
                        decision = str(arb["decision"])
                        directive = str(arb.get("directive") or raw_vision_issue).strip()
                        reason = str(arb.get("reason") or "").strip()
                        with self._state_lock:
                            dim_pool.record_governance(root.state, actor="main", decision=decision, note=reason or directive)
                        v_dict["arbitrated"] = True
                        if decision == "overrule_pass":
                            v_dict["status"] = "pass"
                            v_dict["issue"] = ""
                            note = f"总控驳回视觉过度修改（{reason}）" if reason else "总控审核放行"
                            team.tell("main", "cad_vision", note)
                            v_dict["watch_notes"] = f"{v_dict.get('watch_notes') or ''}；{note}".strip("；")
                        elif decision == "ask_user":
                            v_dict["status"] = "revise_main"
                            v_dict["issue"] = directive
                        else:
                            v_dict["status"] = "revise_cad"
                            v_dict["issue"] = directive
                elif not v_dict.get("skipped"):
                    with self._state_lock:
                        dim_pool.record_governance(root.state, actor="cad_vision", decision="pass", note=v_dict.get("watch_notes", ""))
                return dict(v_dict, remaining=team.remaining)
            except Exception as exc:
                LOG.warning("cad_vision bridge failed: %s", exc, exc_info=True)
                reason = "budget" if "AGENT_BUDGET" in str(exc) else type(exc).__name__
                return {"skipped": True, "reason": reason, "remaining": team.remaining}
        if op == "vision_skipped":
            root.trace(op, reason="text_only_model")
            return
        if op == "watch":
            root.state["cad_vision_notes"] = f["notes"]
            team.tell("cad_vision", "comsol_vision", f["notes"])
            root.checkpoint()
            return
        if op == "distill":
            source = f["source"]
            owner = root._run_owner()
            if owner:
                try:
                    vis_summary = (getattr(root, "visual_input", None) or ("", ""))[1]
                    team.auxiliary("principle_distiller", principles.distill_principle_sync,
                        parents=[self.sv_id] if source == "comsol_vision" else root.parents,
                        owner=owner, source=source, context_summary=root.state[
                            "spec_steps" if source == "user_correction" else "message"],
                        error_detail=f["error"], fix_summary=f.get("fix") or vis_summary,
                        model_config=team.models.get("principle_distiller") or team.models.get("main") or llm.active_config.get())
                except Exception as exc:
                    LOG.info("Principle distillation skipped (%s): %s", source, type(exc).__name__)
            return
        s = self.tasks[f["task_id"]]
        if s.task_id != f["task_id"] or s.role != f["role"]:
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        if op == "model.request":
            return model(s, f)
        if op == "progress":
            s.progress(f["stage"], f.get("note", ""))
            return
        if op == "constraint":
            s.progress("needs_input")
            s.output = {"answer": agent._constraint_reply(f["hint"])}
            return s.output
        if op == "text":
            if s.role not in ("main", "analysis") or not s.text:
                raise RuntimeError("INVALID_MODEL_OUTPUT")
            s.output = {"answer": s.text}
            s.progress("completed")
            return
        if op == "tool.request":
            token = (s.task_id, f["call_id"])
            if token in self.used:
                raise RuntimeError("INVALID_MODEL_OUTPUT")
            self.used.add(token)
            if not s.pending and f.get("extracted") and (
                (s.role == "cad" and f["name"] == "propose_cad_script")
                or (s.role == "review" and f["name"] == "submit_review")
            ):
                s.pending = dict(name=f["name"], args=f["args"], id=f["callId"])
            if not s.pending or f["args"] != s.pending["args"]:
                raise RuntimeError("INVALID_MODEL_OUTPUT")
            result = s.request(f, facts=True)
            s.pending = None
            spec = s.state.get("spec") or {}
            result.update(done=s.output is not None, verdict=s.output if s.role == "review" else None,
                          remaining=team.remaining, intent=spec.get("intent"), simulation=spec.get("request_simulation"))
            if s.role == "cad" and result.get("facts"):
                if not result["facts"]["issue"]:
                    if s.state.pop("cad_vision_notes", None):
                        s.checkpoint()
                    result.update(textOnly=vision_supervisor._is_likely_text_only(team.models.get("cad_vision") or llm.active_config.get()),
                                  correction=principles.looks_like_user_correction(s.state["message"], bool(s.parent)),
                                  messageText=s.state["message"])
            return result
        raise RuntimeError("INVALID_MODEL_OUTPUT")


def run(session, task, job=False):
    bridge = Capabilities(session)
    rid = session.team.run_id
    env = {k: v for k, v in os.environ.items() if k.upper() in {"SYSTEMROOT", "TEMP", "TMP", "PATH", "HOME"}}
    pool = ThreadPoolExecutor(3)
    with subprocess.Popen(command(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, encoding="utf8",
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) as proc:
        inbox = queue.Queue()
        pending = {}
        def reader():
            try:
                for line in iter(lambda: proc.stdout.readline(4_000_000), ""):
                    inbox.put(json.loads(line))
            finally:
                inbox.put(None)

        def send(kind, **data):
            proc.stdin.write(encode(dict(type=kind, protocol_version=2, run_id=rid, **data)) + "\n")
            proc.stdin.flush()

        threading.Thread(target=reader, daemon=True).start()
        try:
            resume = not task and not job and session.restore()
            send("run.start", resume=resume, task=bridge.register(session, task, []) if task else None, job=job,
                 reasoning_effort=session.team.reasoning_effort,
                 review_level=session.team.review_level,
                 same=setting("MAX_SAME_ERROR_RETRIES", 2),
                 stalls=setting("MAX_NO_PROGRESS_STEPS", 3))
            last = 0
            while True:
                if session.cancelled():
                    send("cancel")
                    return {}
                try:
                    frame = inbox.get(timeout=0.5 if pending else 45)
                except queue.Empty:
                    if pending:
                        continue
                    raise RuntimeError("PI_RUNTIME_UNAVAILABLE")
                if isinstance(frame, int):
                    fut, is_spec = pending.pop(frame)
                    try:
                        res = fut.result()
                    except Exception as exc:
                        if is_spec:
                            res = {"speculative_error": str(exc)}
                        else:
                            raise
                    send("response", id=frame, result=res)
                    continue
                if not frame or frame.get("protocol_version") != 2 or frame.get("run_id") != rid:
                    raise RuntimeError("PI_RUNTIME_UNAVAILABLE")
                if frame["type"] == "run.result" and not pending:
                    return session.finish()
                if frame["type"] == "run.error":
                    raise RuntimeError(frame["error"])
                key = frame["id"]
                if key <= last:
                    raise RuntimeError("INVALID_MODEL_OUTPUT")
                last = key
                if frame["type"] in ("model.request", "cad_vision", "comsol_vision", "distill"):
                    task_obj = bridge.tasks.get(frame.get("task_id"))
                    is_spec = bool(getattr(task_obj, "_speculative", False))
                    fut = pool.submit(copy_context().run, bridge.dispatch, frame)
                    pending[key] = (fut, is_spec)
                    fut.add_done_callback(lambda _, k=key: inbox.put(k))
                else:
                    task_obj = bridge.tasks.get(frame.get("task_id"))
                    is_spec = bool(frame.get("speculative") or getattr(task_obj, "_speculative", False))
                    try:
                        res = bridge.dispatch(frame)
                    except Exception as exc:
                        if is_spec:
                            res = {"speculative_error": str(exc)}
                        else:
                            raise
                    send("response", id=key, result=res)
        finally:
            if proc.poll() is None:
                proc.kill()
            pool.shutdown(wait=False, cancel_futures=True)
