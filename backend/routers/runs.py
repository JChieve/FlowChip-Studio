"""Agent runs, Pi agent board, design runs, decisions, cancellation, and SSE stream."""
from __future__ import annotations

import asyncio
import json
import logging
import re
import shutil

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse

from backend import llm
from backend.auth import TERMINAL, Key, Owner, one, project, remember, replay, scoped, snapshot
from backend.schema import ID, Decision, Design, RunInput
from backend.storage import db, encode, event, now, root, set_run, uid
from engineering.cad import freecad_artifacts, preview

LOG = logging.getLogger("flowchip.api.runs")

_CAD_FILES = {
    "geometry.dxf": "application/dxf",
    "parameters.json": "application/json",
    "ports.json": "application/json",
    "preview.json": "application/json",
}


def _prepare_reusable_cad(conn, project_id: str, parent_id: str | None, new_job_id: str, parameters: dict) -> bool:
    target_signature = encode({
        "chip_type": parameters.get("chip_type"),
        "geometry": parameters.get("geometry") or {},
    })
    expected_files = _CAD_FILES | freecad_artifacts()
    jobs_root = root() / "jobs"
    target_dir = jobs_root / new_job_id

    candidates = conn.execute(
        """SELECT j.id AS job_id, v.parameters AS v_params
           FROM jobs j
           JOIN versions v ON j.version_id = v.id
           WHERE j.project_id = ? AND j.state = 'succeeded'
           ORDER BY (CASE WHEN j.version_id = ? THEN 0 ELSE 1 END), j.created_at DESC""",
        (project_id, parent_id or ""),
    ).fetchall()

    for cand in candidates:
        try:
            cand_params = json.loads(cand["v_params"])
            cand_sig = encode({
                "chip_type": cand_params.get("chip_type"),
                "geometry": cand_params.get("geometry") or {},
            })
            if cand_sig != target_signature:
                continue
            src_dir = jobs_root / cand["job_id"]
            if not src_dir.is_dir():
                continue
            if any(
                (src_dir / fn).is_symlink() or not (src_dir / fn).is_file() or (src_dir / fn).stat().st_size <= 0
                for fn in expected_files
            ):
                continue
            target_dir.mkdir(parents=True, exist_ok=True)
            for fname in expected_files:
                shutil.copy2(src_dir / fname, target_dir / fname)
            (target_dir / "parameters.json").write_text(encode(parameters), encoding="utf-8")
            return True
        except Exception:
            LOG.warning("Failed to reuse CAD from job %s for %s", cand["job_id"], new_job_id, exc_info=True)
    return False


def register_run_routes(app: FastAPI) -> None:
    @app.post("/api/projects/{project_id}/agent-runs", status_code=202)
    def create_run(project_id: ID, body: RunInput, identity: Owner, key: Key):
        with db(write=True) as conn:
            project(conn, project_id, identity)
            scope = f"run:{project_id}"
            old, fingerprint = replay(conn, identity, scope, key, body)
            if old:
                return snapshot(conn, scoped(conn, "runs", old, identity))
            try:
                model_config = llm.selected_config(conn, identity, body.model_config_id)
                agent_models = {}
                for role, raw_sel in body.agent_models.items():
                    if "::" in raw_sel:
                        cid, model_override = raw_sel.split("::", 1)
                        cfg = llm.selected_config(conn, identity, cid.strip())
                        if cfg is None:
                            raise LookupError("MODEL_CONFIG_NOT_FOUND")
                        if model_override.strip():
                            cfg = cfg | {"model": model_override.strip()[:200]}
                        agent_models[role] = cfg
                    else:
                        agent_models[role] = llm.selected_config(conn, identity, raw_sel)
            except LookupError:
                raise HTTPException(404, "MODEL_CONFIG_NOT_FOUND") from None
            if model_config is None:
                raise HTTPException(503, "MODEL_NOT_CONFIGURED")
            if body.model:
                model_config = model_config | {"model": body.model}
            if body.thread_id:
                thread = one(
                    conn,
                    "SELECT * FROM runs WHERE project_id=? AND thread_id=? ORDER BY created_at DESC LIMIT 1",
                    project_id,
                    body.thread_id,
                )
                if thread["status"] not in TERMINAL:
                    raise HTTPException(409, "Previous round is still active")
            else:
                thread = None
            parent = body.parent_version_id or (thread["version_id"] or thread["parent_id"] if thread else None)
            if parent:
                one(conn, "SELECT id FROM versions WHERE id=? AND project_id=?", parent, project_id)
            elif not (thread and body.message.strip() == "继续草稿"):
                latest = conn.execute(
                    "SELECT id FROM versions WHERE project_id=? ORDER BY created_at DESC LIMIT 1",
                    (project_id,),
                ).fetchone()
                parent = latest["id"] if latest else None
            active = conn.execute(
                """SELECT COUNT(*) FROM runs r JOIN projects p ON p.id=r.project_id
                   WHERE p.owner=? AND r.status IN ('queued','parsing','engineering')""",
                (identity,),
            ).fetchone()[0]
            if active >= 8:
                raise HTTPException(429, "Too many active runs")
            run_id = uid()
            conn.execute(
                """INSERT INTO runs(id,project_id,thread_id,parent_id,message,status,created_at)
                   VALUES(?,?,?,?,?,'queued',?)""",
                (run_id, project_id, body.thread_id or run_id, parent, body.message, now()),
            )
            conn.execute("INSERT INTO run_model_configs VALUES(?,?)", (run_id, llm.encrypt(model_config)))
            stored_agent_models = dict(agent_models)
            if body.reasoning_effort and body.reasoning_effort != "auto":
                stored_agent_models["_reasoning_effort"] = body.reasoning_effort
            conn.execute(
                "INSERT INTO agent_settings VALUES(?,?,?)",
                (run_id, body.review_level, llm.encrypt(stored_agent_models)),
            )
            remember(conn, identity, scope, key, fingerprint, run_id)
            event(conn, run_id, "run.status", status="queued")
            return snapshot(conn, scoped(conn, "runs", run_id, identity))

    @app.get("/api/runs/{run_id}")
    def get_run(run_id: ID, identity: Owner):
        with db() as conn:
            return snapshot(conn, scoped(conn, "runs", run_id, identity))

    @app.get("/api/runs/{run_id}/agents")
    def agent_board(run_id: ID, identity: Owner):
        with db() as conn:
            scoped(conn, "runs", run_id, identity)
            row = conn.execute("SELECT mode FROM agent_settings WHERE run_id=?", (run_id,)).fetchone()
            tasks = [
                dict(t) | {"skills": json.loads(t["skills"])}
                for t in conn.execute("SELECT * FROM agent_tasks WHERE run_id=? ORDER BY rowid", (run_id,))
            ]
            by_id = {t["id"]: t for t in tasks}
            last_stage: dict[str, str] = {}
            for item in conn.execute("SELECT payload FROM events WHERE run_id=? AND type='agent.progress' ORDER BY id", (run_id,)):
                payload = json.loads(item[0])
                tid = payload.get("task_id")
                task = by_id.get(tid)
                if not task:
                    continue
                stage = str(payload.get("stage") or "")
                prev_stage = last_stage.get(tid, "")
                if stage:
                    last_stage[tid] = stage
                    if task.get("state") == "running":
                        task["stage"] = stage
                if "budget" in payload:
                    task["metrics"] = {
                        key: payload.get(key, 0)
                        for key in ("steps", "max_steps", "used", "budget", "revision", "input_used", "total_used")
                    }
                note = payload.get("note")
                if note:
                    task["note"] = note
                elif stage in ("completed", "cancelled") and prev_stage == "retry":
                    task.pop("note", None)
                elif stage in ("completed", "cancelled") and isinstance(task.get("note"), str):
                    if any(tok in task["note"] for tok in ("正在", "重试", "继续生成", "耗时过长", "长度上限")):
                        task.pop("note", None)
            messages = [
                dict(m)
                for m in conn.execute("SELECT * FROM agent_messages WHERE run_id=? ORDER BY id", (run_id,))
            ]
            review_level = row["mode"] if row and row["mode"] in {"fast", "standard", "strict"} else "standard"
            return {"mode": "subagents", "review_level": review_level, "tasks": tasks, "messages": messages}

    @app.post("/api/runs/{run_id}/cancel")
    def cancel_run(run_id: ID, identity: Owner):
        with db(write=True) as conn:
            row = scoped(conn, "runs", run_id, identity)
            if row["status"] in TERMINAL:
                return snapshot(conn, row)
            job_row = conn.execute(
                "SELECT * FROM jobs WHERE run_id=? AND state IN ('queued','running')",
                (run_id,),
            ).fetchone()
            if job_row is not None:
                conn.execute(
                    "UPDATE jobs SET state='cancelled',error='USER_CANCELLED',finished_at=? WHERE id=?",
                    (now(), job_row["id"]),
                )
                conn.execute(
                    "UPDATE compute_tasks SET status='cancelled',error='USER_CANCELLED',finished_at=? "
                    "WHERE job_id=? AND status IN ('queued','running')",
                    (now(), job_row["id"]),
                )
                event(
                    conn,
                    run_id,
                    "tool.progress",
                    tool=job_row["stage"] or "build_cad",
                    state="cancelled",
                    job_id=job_row["id"],
                    error="USER_CANCELLED",
                )
            set_run(conn, run_id, "cancelled", pending=None, error="USER_CANCELLED")
            return snapshot(conn, scoped(conn, "runs", run_id, identity))

    @app.post("/api/runs/{run_id}/signal")
    def signal_run(run_id: ID, body: dict, identity: Owner):
        kind = str((body or {}).get("kind") or "steer").strip().lower()
        if kind not in {"steer", "pause", "resume"}:
            raise HTTPException(400, "INVALID_SIGNAL_KIND")
        msg = str((body or {}).get("message") or "").strip()[:1200]
        if kind == "steer" and not msg:
            raise HTTPException(400, "EMPTY_SIGNAL_MESSAGE")
        with db(write=True) as conn:
            row = scoped(conn, "runs", run_id, identity)
            if row["status"] not in ("queued", "parsing", "engineering"):
                raise HTTPException(409, "RUN_NOT_ACTIVE")
            if kind == "steer":
                cur = conn.execute(
                    "INSERT INTO agent_messages(run_id,sender,recipient,body,created_at) VALUES(?,?,?,?,?)",
                    (run_id, "user", "main", f"【运行中热插话】{msg}", now()),
                )
                event(conn, run_id, "agent.message", sender="user", recipient="main", message_id=cur.lastrowid)
                event(conn, run_id, "agent.signal", kind="steer", message=msg)
            else:
                event(conn, run_id, "agent.signal", kind=kind, message=msg)
            return {"ok": True, "run_id": run_id, "kind": kind}

    @app.get("/api/runs/{run_id}/revisions")
    def run_revisions(run_id: ID, identity: Owner):
        with db() as conn:
            row = scoped(conn, "runs", run_id, identity)
        raw = row["checkpoint_state"]
        if not raw:
            return {"run_id": run_id, "revisions": []}
        try:
            cp = json.loads(raw)
        except Exception:
            return {"run_id": run_id, "revisions": []}
        history = cp.get("history") if isinstance(cp, dict) else []
        items = []
        for entry in (history or []):
            if not isinstance(entry, dict) or not isinstance(entry.get("script"), dict):
                continue
            sc = entry["script"]
            items.append({
                "revision": int(entry.get("revision") or 0),
                "channel_height": sc.get("channel_height"),
                "fillet_radius_um": sc.get("fillet_radius_um"),
                "summary": sc.get("script_summary") or "",
                "lines": len(str(sc.get("script_code") or "").splitlines()),
            })
        return {"run_id": run_id, "revisions": items}

    @app.post("/api/runs/{run_id}/revisions/{rev}/preview")
    def preview_run_revision(run_id: ID, rev: int, identity: Owner):
        with db() as conn:
            row = scoped(conn, "runs", run_id, identity)
        raw = row["checkpoint_state"]
        if not raw:
            raise HTTPException(404, "NO_CHECKPOINT_REVISIONS")
        try:
            cp = json.loads(raw)
        except Exception:
            raise HTTPException(422, "INVALID_CHECKPOINT_STATE")
        if not isinstance(cp, dict):
            raise HTTPException(422, "INVALID_CHECKPOINT_STATE")
        target = next(
            (e["script"] for e in (cp.get("history") or []) if isinstance(e, dict) and int(e.get("revision") or 0) == rev),
            None,
        )
        if not isinstance(target, dict) or not target.get("script_code"):
            raise HTTPException(404, "REVISION_NOT_FOUND")
        from engineering.cad import preview as cad_preview
        try:
            design = Design.model_validate({
                "chip_type": "script",
                "geometry": {
                    "unit": "um",
                    "channel_height": target.get("channel_height") or 50,
                    "fillet_radius_um": target.get("fillet_radius_um"),
                    "script_code": target["script_code"],
                    "script_summary": target.get("script_summary") or f"修订 #{rev}",
                    "key_params": target.get("key_params"),
                },
                "simulation": None,
            })
            preview_data = cad_preview(design)
        except Exception as exc:
            raise HTTPException(422, f"REVISION_PREVIEW_FAILED: {exc}") from exc
        return {"revision": rev, "design": design.model_dump(mode="json"), "preview": preview_data}

    @app.post("/api/projects/{project_id}/design-runs", status_code=202)
    def design_run(
        project_id: ID,
        body: Design,
        identity: Owner,
        key: Key,
        parent_version_id: ID | None = Query(default=None),
    ):
        with db(write=True) as conn:
            project(conn, project_id, identity)
            scope = f"design:{project_id}"
            old, fingerprint = replay(conn, identity, scope, key, body)
            if old:
                return snapshot(conn, scoped(conn, "runs", old, identity))
            parent_id = parent_version_id
            if parent_id:
                one(conn, "SELECT id FROM versions WHERE id=? AND project_id=?", parent_id, project_id)
            else:
                latest_ver = conn.execute(
                    "SELECT id FROM versions WHERE project_id=? ORDER BY created_at DESC LIMIT 1",
                    (project_id,),
                ).fetchone()
                if latest_ver:
                    parent_id = latest_ver["id"]
            try:
                preview_data = preview(body)
            except ValueError as exc:
                raise HTTPException(422, str(exc) or "Invalid geometry layout") from None
            pending = {"decision_id": uid(), "parameters": body.model_dump(mode="json"), "preview": preview_data}
            run_id = uid()
            conn.execute(
                """INSERT INTO runs(id,project_id,thread_id,parent_id,message,status,pending,created_at)
                   VALUES(?,?,?,?,?,'awaiting_confirmation',?,?)""",
                (run_id, project_id, run_id, parent_id, "手动提交设计参数", encode(pending), now()),
            )
            model_config = llm.selected_config(conn, identity)
            if model_config:
                conn.execute("INSERT INTO run_model_configs VALUES(?,?)", (run_id, llm.encrypt(model_config)))
            remember(conn, identity, scope, key, fingerprint, run_id)
            event(conn, run_id, "run.status", status="awaiting_confirmation")
            event(conn, run_id, "decision.required", **pending)
            return snapshot(conn, scoped(conn, "runs", run_id, identity))

    @app.post("/api/runs/{run_id}/decisions")
    def decide(run_id: ID, body: Decision, identity: Owner, key: Key):
        with db(write=True) as conn:
            row = scoped(conn, "runs", run_id, identity)
            scope = f"decision:{run_id}"
            old, fingerprint = replay(conn, identity, scope, key, body)
            if old:
                return snapshot(conn, row)
            pending = json.loads(row["pending"]) if row["pending"] else {}
            if row["status"] != "awaiting_confirmation" or body.decision_id != pending.get("decision_id"):
                raise HTTPException(409, "Decision is no longer pending")
            remember(conn, identity, scope, key, fingerprint, run_id)
            if body.decision == "reject":
                set_run(conn, run_id, "rejected", pending=None)
            else:
                if conn.execute(
                    """SELECT COUNT(*) FROM jobs j JOIN projects p ON j.project_id=p.id
                       WHERE p.owner=? AND j.state IN ('queued','running')""",
                    (identity,),
                ).fetchone()[0] >= 8:
                    raise HTTPException(429, "Too many engineering jobs")
                parameters = body.parameters.model_dump(mode="json") if body.parameters else pending["parameters"]
                simulation = parameters.get("simulation") or {}
                names = (simulation.get("inlet_port_names") or []) + (simulation.get("outlet_port_names") or [])
                if names:
                    try:
                        ports = {p["name"] for p in preview(Design.model_validate(parameters))["ports"]}
                    except ValueError as exc:
                        raise HTTPException(422, str(exc)) from None
                    if any(not any(name + suffix in ports for suffix in ("", "_c0_r0", "_r0", "_c0")) for name in names):
                        raise HTTPException(422, "仿真端口与当前几何不匹配，请重新选择端口")
                version_id, job_id = uid(), uid()
                conn.execute(
                    "INSERT INTO versions VALUES(?,?,?,?,?)",
                    (version_id, row["project_id"], row["parent_id"], encode(parameters), now()),
                )
                reused = bool(parameters.get("simulation")) and _prepare_reusable_cad(
                    conn, row["project_id"], row["parent_id"], job_id, parameters
                )
                stage = "submit_simulation" if reused else "build_cad"
                conn.execute(
                    """INSERT INTO jobs(id,project_id,run_id,version_id,state,stage,created_at)
                       VALUES(?,?,?,?,'queued',?,?)""",
                    (job_id, row["project_id"], run_id, version_id, stage, now()),
                )
                event(conn, run_id, "tool.progress", tool=stage, state="queued", job_id=job_id, version_id=version_id)
                set_run(conn, run_id, "engineering", pending=None, version_id=version_id)
            return snapshot(conn, scoped(conn, "runs", run_id, identity))

    @app.get("/api/runs/{run_id}/events")
    async def events(
        run_id: ID,
        request: Request,
        identity: Owner,
        after: int = Query(0, ge=0, le=2**63 - 1),
        trace_only: bool = False,
        last_event_id: str | None = Header(None),
    ):
        cursor = after
        if last_event_id is not None:
            if not re.fullmatch(r"[0-9]{1,19}", last_event_id) or int(last_event_id) > 2**63 - 1:
                raise HTTPException(400, "Invalid Last-Event-ID")
            cursor = max(after, int(last_event_id))
        with db() as conn:
            row = scoped(conn, "runs", run_id, identity)
            if cursor > snapshot(conn, row)["last_event_id"]:
                raise HTTPException(409, "Refresh the run snapshot")

        async def stream():
            nonlocal cursor
            idle = 0
            try:
                while not await request.is_disconnected():
                    with db() as conn:
                        state_row = conn.execute("SELECT status FROM runs WHERE id=?", (run_id,)).fetchone()
                        if state_row is None:
                            return
                        state = state_row[0]
                        trace_filter = (" AND type IN ('agent.trace','agent.progress','agent.signal','tool.progress','run.status','run.error')"
                                        if trace_only else "")
                        batch = conn.execute(
                            "SELECT * FROM events WHERE run_id=? AND id>?" + trace_filter + " ORDER BY id LIMIT 100",
                            (run_id, cursor),
                        ).fetchall()
                    for item in batch:
                        cursor = item["id"]
                        payload = item["payload"]
                        if trace_only:
                            data = json.loads(payload)
                            if item["type"] == "run.error":
                                data = {"code": data.get("code")}
                            payload = encode(dict(data, timestamp=item["created_at"]))
                        yield f"id: {cursor}\nevent: {item['type']}\ndata: {payload}\n\n"
                    if len(batch) == 100:
                        continue
                    if state in TERMINAL:
                        return
                    idle = 0 if batch else idle + 1
                    if idle == 25:
                        idle = 0
                        yield ": heartbeat\n\n"
                    await asyncio.sleep(0.25)
            except Exception:
                LOG.exception("SSE event stream crashed for run_id=%s", run_id)
                raise

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
        )
