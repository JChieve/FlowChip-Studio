"""Durable supervisor for Agent rounds and approved engineering jobs."""
import argparse
import asyncio
from contextlib import ExitStack
import hashlib
import json
import logging
import math
import os
import subprocess
import sys
import time
from pathlib import Path

from filelock import FileLock
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from backend import agent, pi_runtime, principles, vision_supervisor
from backend import llm
from backend.agent_team import Team
from backend.logging_setup import job_log_context, setup_logging, tail_text
from backend.schema import Design
from backend.storage import db, encode, event, init, now, root, set_run, uid
from engineering.cad import freecad_artifacts, preview
from engineering.comsol.client import active_solver_mode, effective_template_version, solve_with_comsol

LOG = logging.getLogger("flowchip.worker")
MODES = ("all", "runs", "jobs")
CAD = {"geometry.dxf": "application/dxf", "parameters.json": "application/json",
       "ports.json": "application/json", "preview.json": "application/json"}
RESULTS = {"result.json": "application/json", "solver.log": "text/plain",
           "metrics.csv": "text/csv", "velocity.png": "image/png", "pressure.png": "image/png",
           "streamlines.png": "image/png"}
OPTIONAL_RESULTS = {"sim_field_3d.json": "application/json", "solution.mph": "application/octet-stream"}

_ENV_ERROR_KEYWORDS = (
    "solver_not_configured",
    "compute relay",
    "compute task",
    "disappeared",
    "comsol mcp",
    "empty response from comsol",
    "local executable",
    "comsolcompile",
    "comsolbatch",
    "license",
    "template_version",
    "missing or empty",
    "artifact validation",
    "invalid solver manifest",
    "connection refused",
    "connection reset",
    "timed out",
    "timeout",
    "cad_timeout",
    "mcp_cad_error",
    "brokenresourceerror",
    "exceptiongroup",
    "taskgroup",
    "freecad",
    "no module named",
    "filenotfounderror",
    "permissionerror",
    "unsafe artifact path",
)
_DESIGN_ERROR_KEYWORDS = (
    "converge",
    "convergence",
    "failed to find a solution",
    "maximum number of newton iterations",
    "singular matrix",
    "zero pivot",
    "inverted mesh",
    "mesh",
    "mass_balance_error_fraction",
    "mesh_refinement_delta_fraction",
    "ports.json",
    "inlet",
    "outlet",
    "boundary",
    "converttosolid",
    "difference",
    "boolean",
    "self-intersect",
    "dxf",
    "geometry",
)


class _TaskCancelled(Exception):
    """Internal control-flow signal when user cancels an active run or job."""


def _format_exception_chain(exc: BaseException) -> str:
    """递归展开 ExceptionGroup，避免只保留顶层 TaskGroup 通用提示。"""
    if isinstance(exc, BaseExceptionGroup):
        parts = [_format_exception_chain(sub) for sub in exc.exceptions]
        return "; ".join(p for p in parts if p) or f"{type(exc).__name__}: {exc}"
    return f"{type(exc).__name__}: {exc}".strip(": ")


def _is_cancelled_conn(conn, run_id: str, job_id: str | None = None) -> bool:
    r = conn.execute("SELECT status FROM runs WHERE id=?", (run_id,)).fetchone()
    if r is None or r["status"] == "cancelled":
        return True
    if job_id is not None:
        j = conn.execute("SELECT state FROM jobs WHERE id=?", (job_id,)).fetchone()
        if j is None or j["state"] == "cancelled":
            return True
    return False


def _is_cancelled(run_id: str, job_id: str | None = None) -> bool:
    with db() as conn:
        return _is_cancelled_conn(conn, run_id, job_id)


def _explain_outer_round_error(run_id: str, message: str, code: str) -> str | None:
    """Best-effort explanation via Agent so outer crashes don't only return a raw code."""
    try:
        with llm.use_config(run_model_config(run_id), run_id, run_id=run_id):
            res = agent.error_feedback({
                "message": message,
                "spec": None,
                "error_info": {
                    "kind": "llm_error",
                    "stage": "任务执行",
                    "code": code,
                },
            })
        text = (res or {}).get("answer", "") if isinstance(res, dict) else ""
        return text.strip()[:6000] or None
    except Exception as fb_exc:
        LOG.warning("Outer error explanation for %s skipped (%s)", run_id, type(fb_exc).__name__)
        return None


def _classify_job_error(stage: str, code: str, exc: Exception, solver_tail: str = "") -> tuple[str, str]:
    """Lightweight rule-based pre-classification before asking the LLM to advise the user."""
    if code == "SOLVER_NOT_CONFIGURED":
        return "environment", "系统/算力环境未配置"
    if code == "SOLVER_TIMEOUT":
        return "timeout", "求解超时（可能是算力节点未响应/排队过久，或模型网格过密）"

    exc_text = _format_exception_chain(exc)
    haystack = f"{exc_text}\n{solver_tail}".lower()
    if stage == "build_cad" and (isinstance(exc, TimeoutError) or "cad_timeout" in haystack):
        return "timeout", "CAD 导出超时（通常是 3D FreeCAD 处理复杂/高密度倒角轮廓耗时超过上限）"

    env_hit = any(kw in haystack for kw in _ENV_ERROR_KEYWORDS)
    design_hit = any(kw in haystack for kw in _DESIGN_ERROR_KEYWORDS)

    if env_hit and not design_hit:
        return "environment", "系统/算力环境或后台 CAD/MCP 进程故障（非芯片参数问题）"
    if design_hit:
        return "design", "芯片几何或仿真物理参数问题"
    if stage == "build_cad":
        return "unknown", "CAD 导出失败（需结合后台导出日志判断）"
    return "unknown", "求解执行失败（需结合报错摘要判断）"


def _explain_job_error(
    run_id: str,
    parameters: dict | None,
    stage: str,
    code: str,
    exc: Exception,
    solver_tail: str = "",
) -> tuple[str, str | None]:
    """Classify the failure and generate user-facing Chinese diagnosis & actionable advice."""
    category, category_label = _classify_job_error(stage, code, exc, solver_tail)
    detail = _format_exception_chain(exc)[:800]
    if solver_tail:
        log_label = "cad_mcp.log 末尾摘要" if stage == "build_cad" else "solver.log 末尾摘要"
        detail = f"{detail}\n\n[{log_label}]\n{solver_tail[:1500]}"
    stage_label = "CAD 导出执行" if stage == "build_cad" else "COMSOL 仿真求解"

    guidance = (
        f"任务在【{stage_label}】阶段失败（错误码：{code}，初步分类：{category_label}）。"
        "请用简洁、易懂的中文向用户解释原因并给出下一步建议：\n"
        "1. 不要直接输出服务器文件路径、内部环境变量名或 Python 堆栈。\n"
        "2. 如果初步分类属于系统/算力环境或接口故障，请明确告知用户这不是其芯片参数设计的问题，建议稍后重试或联系管理员检查 COMSOL 算力节点。\n"
        "3. 如果属于芯片几何、端口或仿真物理参数问题，请结合当前参数指出最可能的原因，并给出 1~2 条具体可操作的参数修改建议。\n"
        "4. 如果信息不足以确定根因，请坦诚说明，不要编造原因。"
    )
    try:
        with llm.use_config(run_model_config(run_id), run_id, run_id=run_id):
            res = agent.error_feedback({
                "message": guidance,
                "spec": {
                    "geometry": (parameters or {}).get("geometry"),
                    "simulation_spec": (parameters or {}).get("simulation"),
                },
                "error_info": {
                    "kind": "validation" if category == "design" else "llm_error",
                    "stage": stage_label,
                    "code": code,
                    "category": category_label,
                    "detail": f"[{code}] {detail}",
                },
            })
        text = (res or {}).get("answer", "") if isinstance(res, dict) else ""
        return category, (text.strip()[:6000] or None)
    except Exception as fb_exc:
        LOG.warning("Job error explanation for %s skipped (%s)", run_id, type(fb_exc).__name__)
        return category, None


def process_round(row):
    run_id = row["id"]
    LOG.info("Agent round %s started (project=%s)", run_id, row["project_id"])
    try:
        with db() as conn:
            if _is_cancelled_conn(conn, run_id):
                LOG.info("Agent round %s cancelled before start", run_id)
                return
            proj = conn.execute("SELECT name, owner FROM projects WHERE id=?", (row["project_id"],)).fetchone()
            parent = conn.execute("SELECT parameters FROM versions WHERE id=? AND project_id=?",
                                  (row["parent_id"], row["project_id"])).fetchone()
            history = [
                dict(r)
                for r in conn.execute(
                    """SELECT message, answer, status FROM runs
                   WHERE project_id=? AND id<>? AND created_at<=?
                   ORDER BY created_at DESC LIMIT 12""",
                    (row["project_id"], run_id, row["created_at"]),
                )
            ][::-1]
        proj_name = (proj["name"] or "").strip() if proj else ""
        norm_name = proj_name.rstrip(".… ").strip()
        raw_msgs = [str(h.get("message") or "").strip() for h in history] + [str(row["message"] or "").strip()]
        is_raw_msg_prefix = bool(
            norm_name
            and any(m and m.startswith(norm_name) for m in raw_msgs)
        )
        need_title = bool(
            proj
            and (
                proj_name == "微流控芯片"
                or proj_name.startswith(("新建芯片", "新建设计", "未命名"))
                or is_raw_msg_prefix
            )
        )
        new_title = ""
        with llm.use_config(
            run_model_config(run_id),
            row["thread_id"],
            owner=proj["owner"] if proj else None,
            project_id=row["project_id"],
            run_id=run_id,
        ):
            inputs = {
                "message": row["message"], "history": history, "parent": json.loads(parent["parameters"]) if parent else None,
            }
            output = pi_runtime.invoke(inputs, run_id, lambda: _is_cancelled(run_id))
            if _is_cancelled(run_id):
                LOG.info("Agent round %s cancelled after Pi; skipping post-processing", run_id)
                return
            if need_title:
                try:
                    new_title = agent.summarize_title(row["message"], output.get("answer", ""))
                except Exception as title_exc:
                    LOG.warning("Auto-title for %s skipped (%s)", row["project_id"], type(title_exc).__name__)
        pending = None
        answer_text = output["answer"]
        if output.get("proposal"):
            try:
                design = Design.model_validate(output["proposal"])
                pending = {"decision_id": uid(), "parameters": output["proposal"], "preview": preview(design)}
            except Exception as val_exc:
                LOG.warning("Agent round %s geometry/schema rejected (%s: %s)",
                            run_id, type(val_exc).__name__, str(val_exc)[:500])
                answer_text = agent._constraint_reply(agent._format_constraint_hint(val_exc))
        with db(write=True) as conn:
            if _is_cancelled_conn(conn, run_id):
                LOG.info("Agent round %s cancelled before commit; discarding output", run_id)
                return
            if new_title:
                conn.execute("UPDATE projects SET name=? WHERE id=?", (new_title, row["project_id"]))
            event(conn, run_id, "assistant.message", text=answer_text)
            if pending:
                event(conn, run_id, "decision.required", **pending)
            set_run(conn, run_id, "awaiting_confirmation" if pending else "needs_input",
                    answer=answer_text, pending=encode(pending) if pending else None)
        LOG.info("Agent round %s finished (pending=%s)", run_id, bool(pending))
    except Exception as exc:
        LOG.exception("Agent round %s crashed before error_code mapping", run_id)
        code = str(exc) if isinstance(exc, RuntimeError) and str(exc) in {
            "MODEL_NOT_CONFIGURED", "INVALID_MODEL_OUTPUT", "PI_RUNTIME_UNAVAILABLE", "MODEL_MAX_TOKENS", "AGENT_BUDGET"
        } else llm.error_code(exc)
        LOG.error("Agent round %s failed: %s (%s: %s)", run_id, code, type(exc).__name__, str(exc)[:500])
        if code == "AGENT_BUDGET":
            explanation = "本轮智能体已用完调用次数或输出额度，已停止请求。"
        elif code == "MODEL_MAX_TOKENS":
            explanation = agent.LLM_ERROR_MESSAGES[code]
        else:
            explanation = _explain_outer_round_error(run_id, row["message"], code)
        with db(write=True) as conn:
            if _is_cancelled_conn(conn, run_id):
                LOG.info("Agent round %s cancelled; suppressing error %s", run_id, code)
                return
            if conn.execute("SELECT checkpoint_state FROM runs WHERE id=?", (run_id,)).fetchone()[0]:
                explanation = (explanation or "") + "\n已保存 CAD 进度。在当前对话发送「继续草稿」可从检查点恢复。"
            if explanation:
                event(conn, run_id, "assistant.message", text=explanation)
            set_run(conn, run_id, "failed", answer=explanation, error=code)
            event(conn, run_id, "run.error", code=code)


async def mcp_build(job_id: str, directory: Path | None = None):
    mcp_args = ["--internal-cad-mcp"] if getattr(sys, "frozen", False) else ["-m", "engineering.cad.mcp_server"]
    server = StdioServerParameters(
        command=sys.executable,
        args=mcp_args,
        env={**os.environ, "FLOWCHIP_DATA": str(root())},
    )
    cad_timeout = max(30, int(os.getenv("FLOWCHIP_CAD_TIMEOUT", "660")))
    err_log_path = (directory / "cad_mcp.log") if directory else None
    timed_out = False
    with ExitStack() as stack:
        if err_log_path:
            err_log_path.parent.mkdir(parents=True, exist_ok=True)
            err_stream = stack.enter_context(err_log_path.open("w", encoding="utf-8"))
        else:
            err_stream = sys.stderr
        try:
            async with stdio_client(server, errlog=err_stream) as (read, write), ClientSession(read, write) as session:
                try:
                    async with asyncio.timeout(cad_timeout):
                        await session.initialize()
                        result = await session.call_tool("build_cad", {"job_id": job_id})
                except TimeoutError:
                    timed_out = True
                    raise
        except BaseException as exc:
            if timed_out:
                raise TimeoutError(f"CAD_TIMEOUT: build_cad exceeded {cad_timeout}s") from exc
            if isinstance(exc, BaseExceptionGroup):
                raise RuntimeError(f"MCP_CAD_ERROR: {_format_exception_chain(exc)}") from exc
            raise

    if result.isError or not result.structuredContent or result.structuredContent.get("geometry_id") != job_id:
        err_text = " ".join(
            getattr(item, "text", "") for item in (result.content or []) if getattr(item, "text", "")
        ).strip()
        raise RuntimeError(f"CAD_FAILED: {err_text}" if err_text else "CAD_FAILED")


def inspect_artifacts(directory, files):
    items = []
    for name, mime in files.items():
        path = directory / name
        if path.is_symlink() or not path.is_file() or not path.stat().st_size:
            raise ValueError(f"Missing or empty file: {name}")
        with path.open("rb") as f:
            digest = hashlib.file_digest(f, "sha256").hexdigest()
        items.append((uid(), str(path.relative_to(root()).as_posix()), name, mime, path.stat().st_size, digest))
    return items


def register(conn, job, items):
    for artifact_id, key, name, mime, size, digest in items:
        existing = conn.execute(
            "SELECT id FROM artifacts WHERE job_id=? AND name=?",
            (job["id"], name),
        ).fetchone()
        if existing:
            conn.execute(
                "UPDATE artifacts SET id=?, project_id=?, storage_key=?, media_type=?, size=?, sha256=? WHERE id=?",
                (artifact_id, job["project_id"], key, mime, size, digest, existing["id"]),
            )
        else:
            conn.execute(
                "INSERT INTO artifacts VALUES(?,?,?,?,?,?,?,?)",
                (artifact_id, job["project_id"], job["id"], key, name, mime, size, digest),
            )
        event(conn, job["run_id"], "artifact.ready", id=artifact_id, name=name, media_type=mime, job_id=job["id"])


def _has_complete_cad_files(directory: Path, expected_cad: dict[str, str]) -> bool:
    for name in expected_cad:
        p = directory / name
        if p.is_symlink() or not p.is_file() or p.stat().st_size <= 0:
            return False
    return True


def solve(directory, version):
    executable = Path(os.environ["FLOWCHIP_SOLVER_EXECUTABLE"])
    if not executable.is_absolute() or not executable.is_file():
        raise ValueError("Solver runner must be a local executable with an absolute path")
    env = {k: v for k, v in os.environ.items() if not k.startswith("FLOWCHIP_") and
           k not in {"DASHSCOPE_API_KEY", "OPENAI_API_KEY"}}
    with (directory / "solver.log").open("wb") as log:
        subprocess.run([str(executable), str(directory), version], cwd=directory, env=env,
                       stdout=log, stderr=subprocess.STDOUT, check=True,
                       timeout=int(os.getenv("FLOWCHIP_SOLVER_TIMEOUT", "1800")))
    result_path = directory / "result.json"
    if result_path.is_symlink() or not result_path.is_file() or result_path.stat().st_size > 64000:
        raise ValueError("Invalid solver manifest")
    result = json.loads(result_path.read_text("utf-8"))
    metrics = result["metrics"]
    if (result.get("converged") is not True or result.get("template_version") != version
            or not isinstance(result.get("solver_version"), str) or not result["solver_version"]
            or not isinstance(metrics, dict) or any(
                type(metrics.get(key)) not in (int, float) or not math.isfinite(metrics[key])
                for key in ("pressure_drop_pa", "max_velocity_m_s", "mass_balance_error_fraction",
                            "mesh_refinement_delta_fraction"))
            or not 0 <= metrics["mass_balance_error_fraction"] <= .01
            or not 0 <= metrics["mesh_refinement_delta_fraction"] <= .05
            or metrics["max_velocity_m_s"] <= 0):
        raise ValueError("Solver validation failed")
    return result


def process_job(job):
    run_id, job_id = job["run_id"], job["id"]
    directory = root() / "jobs" / job_id
    expected_cad = CAD | freecad_artifacts()
    stage = "submit_simulation" if job["stage"] == "submit_simulation" else "build_cad"
    output: dict = {"geometry_id": None, "simulation_status": "not_requested"}
    parameters: dict | None = None

    with job_log_context(directory) as job_log_path:
        try:
            output["job_log"] = str(job_log_path.relative_to(root()).as_posix())
        except ValueError:
            output["job_log"] = str(job_log_path)

        LOG.info("Job %s started (run=%s, initial_stage=%s)", job_id, run_id, stage)
        try:
            with db() as conn:
                if _is_cancelled_conn(conn, run_id, job_id):
                    raise _TaskCancelled()
                parameters = json.loads(conn.execute("SELECT parameters FROM versions WHERE id=?",
                                                     (job["version_id"],)).fetchone()[0])
            sim_spec = (parameters or {}).get("simulation")
            reused_cad = (
                bool(sim_spec)
                and job["stage"] == "submit_simulation"
                and _has_complete_cad_files(directory, expected_cad)
            )
            stage = "submit_simulation" if reused_cad else "build_cad"
            if reused_cad:
                LOG.info("Job %s reusing existing CAD artifacts", job_id)
                (directory / "parameters.json").write_text(encode(parameters), encoding="utf-8")
                items = inspect_artifacts(directory, expected_cad)
                output["geometry_id"] = job_id
                with db(write=True) as conn:
                    if _is_cancelled_conn(conn, run_id, job_id):
                        raise _TaskCancelled()
                    register(conn, job, items)
                    conn.execute("UPDATE jobs SET output=? WHERE id=?", (encode(output), job_id))
            else:
                stage = "build_cad"
                if job["stage"] != "build_cad":
                    with db(write=True) as conn:
                        if _is_cancelled_conn(conn, run_id, job_id):
                            raise _TaskCancelled()
                        conn.execute("UPDATE jobs SET stage='build_cad' WHERE id=?", (job_id,))
                LOG.info("Job %s running build_cad via MCP", job_id)
                asyncio.run(mcp_build(job_id, directory))
                items = inspect_artifacts(directory, expected_cad)
                output["geometry_id"] = job_id
                with db(write=True) as conn:
                    if _is_cancelled_conn(conn, run_id, job_id):
                        raise _TaskCancelled()
                    register(conn, job, items)
                    event(conn, run_id, "tool.progress", tool=stage, state="completed", job_id=job_id)
                    conn.execute("UPDATE jobs SET output=? WHERE id=?", (encode(output), job_id))
                LOG.info("Job %s build_cad succeeded (%d artifacts)", job_id, len(items))
            if sim_spec:
                stage = "submit_simulation"
                solver_mode = active_solver_mode()
                if not solver_mode:
                    raise RuntimeError("SOLVER_NOT_CONFIGURED")
                template = effective_template_version()
                LOG.info(
                    "Job %s dispatching simulation (mode=%s, template=%s, dim=%s)",
                    job_id, solver_mode, template, sim_spec.get("dimension", "2D"),
                )
                with db(write=True) as conn:
                    if _is_cancelled_conn(conn, run_id, job_id):
                        raise _TaskCancelled()
                    conn.execute("UPDATE jobs SET stage=?,template_version=? WHERE id=?", (stage, template, job_id))
                    event(conn, run_id, "tool.progress", tool=stage, state="running", job_id=job_id)
                if solver_mode == "executable":
                    result = solve(directory, template)
                else:
                    result = solve_with_comsol(job_id, directory, template)
                if _is_cancelled(run_id, job_id):
                    raise _TaskCancelled()
                items = inspect_artifacts(directory, RESULTS)
                for opt_name, opt_mime in OPTIONAL_RESULTS.items():
                    if (directory / opt_name).is_file() and (directory / opt_name).stat().st_size > 0:
                        items += inspect_artifacts(directory, {opt_name: opt_mime})
                output.update(simulation_status="succeeded", result=result)
                try:
                    base_cfg = run_model_config(run_id)
                    with llm.use_config(
                        base_cfg,
                        run_id,
                        project_id=job["project_id"],
                        run_id=run_id,
                    ):
                        # Read cad_vision handoff notes from the shared blackboard (runs.checkpoint_state)
                        cad_vision_notes = ""
                        user_msg = ""
                        with db() as conn:
                            r_row = conn.execute(
                                "SELECT message, checkpoint_state FROM runs WHERE id=?",
                                (run_id,),
                            ).fetchone()
                            if r_row:
                                user_msg = r_row["message"] or ""
                                if r_row["checkpoint_state"]:
                                    try:
                                        ck = json.loads(r_row["checkpoint_state"])
                                        cad_vision_notes = str(ck.get("cad_vision_notes") or "")
                                    except Exception:
                                        pass
                        team = Team(run_id)
                        sim_v_cfg = team.models.get("comsol_vision") or base_cfg
                        sim_imgs = [
                            directory / name
                            for name in ("velocity.png", "streamlines.png", "pressure.png")
                            if (directory / name).is_file()
                        ]
                        if pi_runtime.scheduler(run_id) == "pi":
                            from backend.pi_bridge import postprocess
                            notes = postprocess(team, lambda: _is_cancelled(run_id, job_id), output,
                                                user_msg, parameters, result["metrics"], sim_imgs,
                                                cad_vision_notes, sim_v_cfg)
                        else:
                            sv_tid, sv = team.auxiliary("comsol_vision", vision_supervisor.run_comsol_vision_supervision,
                                user_request=user_msg,
                                design=parameters or {},
                                metrics=result.get("metrics") or {},
                                image_paths=sim_imgs,
                                cad_vision_notes=cad_vision_notes,
                                model_config=sim_v_cfg,
                            )
                            notes = pi_runtime.analyze(parameters, result["metrics"], run_id,
                                                       lambda: _is_cancelled(run_id, job_id), team=team, parents=[sv_tid])
                            if not sv.get("skipped") and sv.get("summary"):
                                try:
                                    if sv.get("cross_notes"):
                                        team.tell("comsol_vision", "cad_vision", sv["cross_notes"])
                                    if sv.get("cad_fix_prompt"):
                                        team.tell("comsol_vision", "cad", sv["cad_fix_prompt"])
                                    if sv.get("sim_coaching"):
                                        team.tell("comsol_vision", "simulation", sv["sim_coaching"])
                                except Exception:
                                    pass
                                vision_block = f"\n\n### 流场视觉诊断\n{sv['summary']}"
                                if sv.get("cad_fix_prompt"):
                                    vision_block += f"\n\n> **建议改图指导**：{sv['cad_fix_prompt']}"
                                if sv.get("sim_coaching"):
                                    vision_block += f"\n\n> **建议仿真指导**：{sv['sim_coaching']}"
                                notes = f"{notes.rstrip()}{vision_block}"
                                output["vision_diagnosis"] = sv
                                # Trigger 2: Budgeted first-principles distillation from COMSOL visual diagnosis
                                coaching_combined = "；".join(
                                    x for x in (sv.get("cad_fix_prompt"), sv.get("sim_coaching"), sv.get("cross_notes")) if x
                                )
                                if sv.get("status") in {"revise_cad", "revise_sim", "warn"} and coaching_combined:
                                    try:
                                        with db() as conn:
                                            p_row = conn.execute(
                                                "SELECT owner FROM projects WHERE id=?",
                                                (job["project_id"],),
                                            ).fetchone()
                                        if p_row and p_row["owner"]:
                                            team.auxiliary("principle_distiller", principles.distill_principle_sync, parents=[sv_tid],
                                                owner=p_row["owner"],
                                                source="comsol_vision",
                                                context_summary=user_msg,
                                                error_detail=sv["summary"],
                                                fix_summary=coaching_combined,
                                                model_config=base_cfg,
                                            )
                                    except Exception:
                                        pass
                    (directory / "report.md").write_text(
                        "# 仿真报告\n\n" + encode(result) + "\n\n## AI 建议（未复算）\n\n" + notes, encoding="utf-8")
                    items += inspect_artifacts(directory, {"report.md": "text/markdown"})
                    output["analysis"] = notes
                except Exception as exc:
                    LOG.warning("Analysis for %s unavailable (%s)", job_id, type(exc).__name__)
                with db(write=True) as conn:
                    if _is_cancelled_conn(conn, run_id, job_id):
                        raise _TaskCancelled()
                    register(conn, job, items)
                    conn.execute("UPDATE jobs SET state='succeeded',finished_at=?,output=? WHERE id=?",
                                 (now(), encode(output), job_id))
                    event(conn, run_id, "tool.progress", tool=stage, state="completed", job_id=job_id)
                    set_run(conn, run_id, "completed")
                LOG.info("Job %s simulation succeeded", job_id)
            else:
                with db(write=True) as conn:
                    if _is_cancelled_conn(conn, run_id, job_id):
                        raise _TaskCancelled()
                    conn.execute("UPDATE jobs SET state='succeeded',finished_at=?,output=? WHERE id=?",
                                 (now(), encode(output), job_id))
                    set_run(conn, run_id, "completed")
                LOG.info("Job %s completed (CAD only)", job_id)
        except _TaskCancelled:
            LOG.info("Job %s (run %s) cancelled; stopping execution", job_id, run_id)
        except Exception as exc:
            code = ("CAD_FAILED" if stage == "build_cad" else
                    "SOLVER_NOT_CONFIGURED" if str(exc) == "SOLVER_NOT_CONFIGURED" else
                    "SOLVER_TIMEOUT" if isinstance(exc, subprocess.TimeoutExpired) else "SOLVER_FAILED")
            LOG.exception("Job %s failed at stage=%s code=%s", job_id, stage, code)
            log_file = (directory / "cad_mcp.log") if stage == "build_cad" else (directory / "solver.log")
            solver_tail = tail_text(log_file)
            if solver_tail:
                LOG.error("Job %s %s tail:\n%s", job_id, log_file.name, solver_tail)
            error_detail = _format_exception_chain(exc)
            if solver_tail:
                error_detail = f"{error_detail}\n\n--- {log_file.name} tail ---\n{solver_tail}"
            output["error_detail"] = error_detail[:4000]
            if stage != "build_cad":
                output["simulation_status"] = "unavailable" if code == "SOLVER_NOT_CONFIGURED" else "failed"

            category, explanation = _explain_job_error(
                run_id, parameters, stage, code, exc, solver_tail=solver_tail
            )
            output["error_category"] = category
            if explanation:
                output["analysis"] = explanation

            with db(write=True) as conn:
                if _is_cancelled_conn(conn, run_id, job_id):
                    LOG.info("Job %s cancelled; suppressing failure %s", job_id, code)
                    return
                conn.execute(
                    "UPDATE compute_tasks SET status='failed',error=?,finished_at=? WHERE job_id=? AND status IN ('queued','running')",
                    (code, now(), job_id),
                )
                conn.execute("UPDATE jobs SET state='failed',stage=?,error=?,output=?,finished_at=? WHERE id=?",
                             (stage, code, encode(output), now(), job_id))
                event(conn, run_id, "tool.progress", tool=stage, state="failed", job_id=job_id, error=code)
                if explanation:
                    event(conn, run_id, "assistant.message", text=explanation)
                # 保留 runs.answer（原始芯片设计提案），避免刷新后覆盖掉确认前的对话内容
                set_run(conn, run_id, "failed", error=code)
                event(conn, run_id, "run.error", code=code, category=category, analysis=explanation)


def run_model_config(run_id):
    with db() as conn:
        row = conn.execute("SELECT config FROM run_model_configs WHERE run_id=?", (run_id,)).fetchone()
        if row:
            return llm.decrypt(row["config"])
        owner = conn.execute("SELECT p.owner FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.id=?",
                             (run_id,)).fetchone()
        return llm.selected_config(conn, owner["owner"]) if owner else None


def _run_cancellable_subprocess(flag: str, resource_id: str, run_id: str, job_id: str | None = None):
    cmd = (
        [sys.executable, "--internal-worker", flag, resource_id]
        if getattr(sys, "frozen", False)
        else [sys.executable, "-m", "backend.worker", flag, resource_id]
    )
    proc = subprocess.Popen(cmd)
    try:
        while proc.poll() is None:
            if _is_cancelled(run_id, job_id):
                LOG.info("Terminating cancelled task %s=%s (pid=%s)", flag, resource_id, proc.pid)
                from engineering.comsol.solver import _terminate_process_tree
                _terminate_process_tree(proc)
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=3)
                return
            time.sleep(0.3)
    except BaseException:
        if proc.poll() is None:
            proc.terminate()
        raise

    if proc.returncode != 0:
        LOG.error("Subprocess %s=%s exited abnormally (code=%s)", flag, resource_id, proc.returncode)
        with db(write=True) as conn:
            if _is_cancelled_conn(conn, run_id, job_id):
                return
            if job_id is not None:
                cur = conn.execute("SELECT state FROM jobs WHERE id=?", (job_id,)).fetchone()
                if cur and cur["state"] == "running":
                    conn.execute(
                        "UPDATE jobs SET state='failed',error='WORKER_INTERRUPTED',finished_at=? WHERE id=?",
                        (now(), job_id),
                    )
                    conn.execute(
                        "UPDATE compute_tasks SET status='failed',error='WORKER_INTERRUPTED',finished_at=? WHERE job_id=? AND status IN ('queued','running')",
                        (now(), job_id),
                    )
                    set_run(conn, run_id, "failed", error="WORKER_INTERRUPTED")
                    event(conn, run_id, "run.error", code="WORKER_INTERRUPTED")
            else:
                cur = conn.execute("SELECT status FROM runs WHERE id=?", (run_id,)).fetchone()
                if cur and cur["status"] == "parsing":
                    set_run(conn, run_id, "failed", error="WORKER_INTERRUPTED")
                    event(conn, run_id, "run.error", code="WORKER_INTERRUPTED")


def tick(mode="all", *, use_subprocess: bool = False):
    if mode not in MODES:
        raise ValueError(f"Unsupported worker mode: {mode}")
    with db(write=True) as conn:
        job = (conn.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY created_at LIMIT 1").fetchone()
               if mode in ("all", "jobs") else None)
        row = (conn.execute("SELECT * FROM runs WHERE status='queued' ORDER BY created_at LIMIT 1").fetchone()
               if mode in ("all", "runs") else None)
        if job and (not row or job["created_at"] <= row["created_at"]):
            start_tool = job["stage"] if job["stage"] == "submit_simulation" else "build_cad"
            conn.execute("UPDATE jobs SET state='running',started_at=? WHERE id=?", (now(), job["id"]))
            event(conn, job["run_id"], "tool.progress", tool=start_tool, state="running", job_id=job["id"])
            row = None
        elif row:
            set_run(conn, row["id"], "parsing")
            job = None
        else:
            return False
    if job:
        if use_subprocess:
            _run_cancellable_subprocess("--exec-job", job["id"], job["run_id"], job["id"])
        else:
            process_job(job)
    else:
        if use_subprocess:
            _run_cancellable_subprocess("--exec-run", row["id"], row["id"])
        else:
            process_round(row)
    return True


def recover(mode="all"):
    if mode not in MODES:
        raise ValueError(f"Unsupported worker mode: {mode}")
    with db(write=True) as conn:
        if mode in ("all", "runs"):
            for (run_id,) in conn.execute("SELECT id FROM runs WHERE status='parsing'").fetchall():
                set_run(conn, run_id, "failed", error="WORKER_INTERRUPTED")
                event(conn, run_id, "run.error", code="WORKER_INTERRUPTED")
        if mode in ("all", "jobs"):
            for job in conn.execute("SELECT * FROM jobs WHERE state='running'").fetchall():
                conn.execute("UPDATE jobs SET state='failed',error='WORKER_INTERRUPTED',finished_at=? WHERE id=?",
                             (now(), job["id"]))
                conn.execute(
                    "UPDATE compute_tasks SET status='failed',error='WORKER_INTERRUPTED',finished_at=? WHERE job_id=? AND status IN ('queued','running')",
                    (now(), job["id"]),
                )
                set_run(conn, job["run_id"], "failed", error="WORKER_INTERRUPTED")
                event(conn, job["run_id"], "run.error", code="WORKER_INTERRUPTED")


def _claim_next_run():
    with db(write=True) as conn:
        row = conn.execute(
            """SELECT r.* FROM runs r
               WHERE r.status='queued'
                 AND NOT EXISTS (
                     SELECT 1 FROM runs active
                     WHERE active.project_id = r.project_id
                       AND active.status = 'parsing'
                 )
               ORDER BY r.created_at LIMIT 1"""
        ).fetchone()
        if row is None:
            return None
        set_run(conn, row["id"], "parsing")
        return dict(row)


def run_worker(mode="all"):
    if mode not in MODES:
        raise ValueError(f"Unsupported worker mode: {mode}")
    lock_names = ("worker-jobs.lock", "worker-runs.lock") if mode == "all" else (f"worker-{mode}.lock",)
    with ExitStack() as stack:
        for name in lock_names:
            stack.enter_context(FileLock(str(root() / name), timeout=0))
        recover(mode)
        if mode == "runs":
            from concurrent.futures import ThreadPoolExecutor

            max_workers = max(1, min(6, int(os.getenv("FLOWCHIP_MAX_CONCURRENT_RUNS", "3") or "3")))
            LOG.info("Worker started in mode=runs (max_concurrent_runs=%d)", max_workers)
            active_futures = {}
            with ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="fc-run") as pool:
                while True:
                    for fut in list(active_futures):
                        if not fut.done():
                            continue
                        run_id = active_futures.pop(fut)
                        try:
                            exc = fut.exception()
                        except Exception as check_exc:
                            exc = check_exc
                        if exc is not None:
                            LOG.exception("Run supervisor future crashed for run %s", run_id, exc_info=exc)
                            try:
                                with db(write=True) as conn:
                                    cur = conn.execute("SELECT status FROM runs WHERE id=?", (run_id,)).fetchone()
                                    if cur and cur["status"] == "parsing":
                                        set_run(conn, run_id, "failed", error_code="INTERNAL_ERROR")
                                        event(conn, run_id, "failed", f"运行调度异常: {type(exc).__name__}", error_code="INTERNAL_ERROR")
                            except Exception:
                                LOG.exception("Failed to mark crashed run %s as failed", run_id)
                    dispatched = False
                    while len(active_futures) < max_workers:
                        row = _claim_next_run()
                        if row is None:
                            break
                        dispatched = True
                        fut = pool.submit(_run_cancellable_subprocess, "--exec-run", row["id"], row["id"])
                        active_futures[fut] = row["id"]
                    if not dispatched:
                        time.sleep(.4)
        else:
            LOG.info("Worker started in mode=%s", mode)
            while True:
                if not tick(mode, use_subprocess=True):
                    time.sleep(.5)


def main(argv: list[str] | None = None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=MODES, default="all")
    parser.add_argument("--exec-run", dest="exec_run", default=None)
    parser.add_argument("--exec-job", dest="exec_job", default=None)
    args = parser.parse_args(argv)
    if args.exec_run or args.exec_job:
        setup_logging("worker-exec")
    else:
        setup_logging(f"worker-{args.mode}" if args.mode != "all" else "worker")

    if args.exec_run:
        with db() as conn:
            row = conn.execute("SELECT * FROM runs WHERE id=?", (args.exec_run,)).fetchone()
        if row:
            process_round(row)
    elif args.exec_job:
        with db() as conn:
            job = conn.execute("SELECT * FROM jobs WHERE id=?", (args.exec_job,)).fetchone()
        if job:
            process_job(job)
    else:
        init()
        run_worker(args.mode)


if __name__ == "__main__":
    main()
