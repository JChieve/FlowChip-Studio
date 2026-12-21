import asyncio
import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated, Literal, get_args

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from backend import llm
from backend.compute_api import register_compute_routes
from backend.logging_setup import install_fastapi_error_logging, setup_logging
from backend.model_api import register_routes
from backend.schema import AgentRole, Decision, Design, ID, LoginCodeInput, ProjectInput, RunInput
from backend.storage import db, encode, event, init, now, root, set_run, uid
from engineering.cad import freecad_artifacts, generate as generate_cad, preview
from engineering.comsol_client import solver_capabilities

LOG = logging.getLogger("flowchip.api")
TERMINAL = {"completed", "failed", "rejected", "needs_input", "cancelled"}
LOGIN_WINDOW_SECONDS = 300
LOGIN_MAX_FAILURES = 10
_login_failures: dict[str, list[float]] = {}
_CAD_FILES = {
    "geometry.dxf": "application/dxf",
    "parameters.json": "application/json",
    "ports.json": "application/json",
    "preview.json": "application/json",
}
_OPENABLE_ARTIFACT_EXTS = {
    ".dxf", ".dwg", ".step", ".stp", ".fcstd",
    ".mph", ".png", ".csv", ".md", ".json",
}


def is_local_mode() -> bool:
    return os.getenv("FLOWCHIP_LOCAL_MODE", "").strip().lower() in {"1", "true", "yes", "on"}


def local_identity() -> str:
    return os.getenv("FLOWCHIP_LOCAL_IDENTITY", "local").strip() or "local"


def _is_loopback_request(request: Request) -> bool:
    host = (request.client.host if request.client else "").strip().lower()
    return host in {"127.0.0.1", "::1", "localhost", "testclient"}


def login_codes() -> dict[str, str]:
    raw = os.getenv("FLOWCHIP_LOGIN_CODE", "").strip()
    if not raw:
        return {}
    if raw.startswith("{"):
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            return {}
        if not isinstance(data, dict):
            return {}
        return {
            str(k).strip(): str(v).strip()
            for k, v in data.items()
            if isinstance(k, str) and isinstance(v, str) and k.strip() and len(v.strip()) >= 4
        }
    if len(raw) < 4:
        return {}
    identity = os.getenv("FLOWCHIP_LOGIN_IDENTITY", "operator").strip() or "operator"
    return {identity: raw}


def _client_key(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    if forwarded:
        return forwarded
    return request.client.host if request.client else "unknown"


def _prune_failures(client_key: str, current: float) -> list[float]:
    recent = [ts for ts in _login_failures.get(client_key, []) if current - ts < LOGIN_WINDOW_SECONDS]
    if recent:
        _login_failures[client_key] = recent
    else:
        _login_failures.pop(client_key, None)
    return recent


def capabilities_payload(conn, identity: str):
    active = llm.selected_config_summary(conn, identity)
    solver = solver_capabilities(conn, identity)
    return {
        "model_configured": active is not None,
        "active_model": active,
        "agent_runtime": "pi",
        "agent_modes": ["subagents", "team"],
        "agent_roles": list(get_args(AgentRole)),
        "templates": ["straight", "T_junction", "Y_junction"],
        "cad_formats": ["dxf", *(["step", "fcstd"] if freecad_artifacts() else [])],
        "solver_configured": solver["solver_configured"],
        "solver_mode": solver["solver_mode"],
        "compute_nodes_online": solver["compute_nodes_online"],
    }


@asynccontextmanager
async def lifespan(app):
    log_path = setup_logging("api")
    init()
    LOG.info("FlowChip API started (log_file=%s)", log_path)
    yield
    LOG.info("FlowChip API shutting down")


app = FastAPI(title="FlowChip Studio", version="0.1.0", lifespan=lifespan)
install_fastapi_error_logging(app)
origins = [v.strip() for v in os.getenv("FLOWCHIP_CORS_ORIGINS", "").split(",") if v.strip() and v.strip() != "*"]
if is_local_mode():
    import inspect

    cors_kwargs = {
        "allow_origins": origins,
        "allow_origin_regex": r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$|^https://[a-zA-Z0-9.-]+\.qoder\.zone$",
        "allow_methods": ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        "allow_headers": ["Authorization", "Content-Type", "Idempotency-Key", "Last-Event-ID"],
    }
    if "allow_private_network" in inspect.signature(CORSMiddleware.__init__).parameters:
        cors_kwargs["allow_private_network"] = True
    app.add_middleware(CORSMiddleware, **cors_kwargs)

    @app.middleware("http")
    async def _private_network_access_header(request: Request, call_next):
        response = await call_next(request)
        if request.headers.get("access-control-request-private-network", "").lower() == "true":
            response.headers["Access-Control-Allow-Private-Network"] = "true"
        return response
elif origins:
    app.add_middleware(CORSMiddleware, allow_origins=origins,
                       allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["Authorization", "Content-Type",
                       "Idempotency-Key", "Last-Event-ID"])


def owner(
    request: Request,
    auth: Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))],
):
    if not auth or not auth.credentials:
        if is_local_mode() and _is_loopback_request(request):
            return local_identity()
        raise HTTPException(401, "Invalid credentials", headers={"WWW-Authenticate": "Bearer"})
    raw_tokens = os.getenv("FLOWCHIP_TOKENS", "").strip()
    try:
        tokens = json.loads(raw_tokens) if raw_tokens else {}
    except json.JSONDecodeError:
        tokens = {}
    if not isinstance(tokens, dict):
        tokens = {}
    provided_bytes = hashlib.sha256(auth.credentials.encode()).digest()
    for identity, token in tokens.items():
        if isinstance(token, str) and len(token) >= 24 and secrets.compare_digest(
            hashlib.sha256(token.encode()).digest(), provided_bytes
        ):
            return identity
    codes = login_codes()
    if codes:
        token_hash = provided_bytes.hex()
        with db() as conn:
            row = conn.execute("SELECT identity, code_hash FROM auth_sessions WHERE token_hash=?",
                               (token_hash,)).fetchone()
        if row is not None:
            expected_code = codes.get(row["identity"])
            if expected_code:
                expected_hash = hashlib.sha256(expected_code.encode()).hexdigest()
                if secrets.compare_digest(expected_hash, row["code_hash"]):
                    return row["identity"]
    raise HTTPException(401, "Invalid credentials", headers={"WWW-Authenticate": "Bearer"})


Owner = Annotated[str, Depends(owner)]
Key = Annotated[str, Header(alias="Idempotency-Key", min_length=8, max_length=128)]

register_routes(app, owner)
register_compute_routes(app, owner)


def one(conn, sql, *args):
    row = conn.execute(sql, args).fetchone()
    if row is None:
        raise HTTPException(404, "Resource not found")
    return row


def project(conn, project_id, identity):
    return one(conn, "SELECT * FROM projects WHERE id=? AND owner=?", project_id, identity)


def scoped(conn, table, resource_id, identity):
    assert table in {"runs", "jobs", "artifacts"}
    return one(conn, f"SELECT t.* FROM {table} t JOIN projects p ON t.project_id=p.id WHERE t.id=? AND p.owner=?",
               resource_id, identity)


def replay(conn, identity, scope, key, body):
    data = body.model_dump(mode="json")
    # Existing default-mode submissions must retain their pre-migration replay keys.
    if isinstance(body, RunInput) and body.agent_mode == "subagents" and not body.agent_models:
        data.pop("agent_mode")
        data.pop("agent_models")
    fingerprint = hashlib.sha256(encode(data).encode()).hexdigest()
    row = conn.execute("SELECT * FROM requests WHERE owner=? AND scope=? AND key=?",
                       (identity, scope, key)).fetchone()
    if row and row["fingerprint"] != fingerprint:
        raise HTTPException(409, "Idempotency key already used with a different body")
    return (row["resource_id"] if row else None), fingerprint


def remember(conn, identity, scope, key, fingerprint, resource_id):
    conn.execute("INSERT INTO requests VALUES(?,?,?,?,?)", (identity, scope, key, fingerprint, resource_id))


def snapshot(conn, row):
    job = conn.execute("SELECT id FROM jobs WHERE run_id=?", (row["id"],)).fetchone()
    last = conn.execute("SELECT COALESCE(MAX(id),0) FROM events WHERE run_id=?", (row["id"],)).fetchone()[0]
    return {
        "id": row["id"], "project_id": row["project_id"], "thread_id": row["thread_id"],
        "status": row["status"], "answer": row["answer"], "error": row["error"],
        "version_id": row["version_id"], "parent_version_id": row["parent_id"],
        "pending": json.loads(row["pending"]) if row["pending"] else None,
        "job_id": job["id"] if job else None, "last_event_id": last, "created_at": row["created_at"],
    }


def _prepare_reusable_cad(conn, project_id: str, parent_id: str | None, new_job_id: str, parameters: dict) -> bool:
    """If an earlier succeeded job in the same project has identical chip_type & geometry and valid CAD files,
    copy those CAD files into the new job directory so worker can skip redundant build_cad."""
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
            valid = True
            for fname in expected_files:
                fpath = src_dir / fname
                if fpath.is_symlink() or not fpath.is_file() or fpath.stat().st_size <= 0:
                    valid = False
                    break
            if not valid:
                continue
            target_dir.mkdir(parents=True, exist_ok=True)
            for fname in expected_files:
                shutil.copy2(src_dir / fname, target_dir / fname)
            (target_dir / "parameters.json").write_text(encode(parameters), encoding="utf-8")
            return True
        except Exception:
            LOG.warning("Failed to reuse CAD from job %s for %s", cand["job_id"], new_job_id, exc_info=True)
            continue
    return False


@app.get("/healthz")
def health():
    with db() as conn:
        conn.execute("SELECT 1 FROM projects LIMIT 1").fetchone()
    if is_local_mode():
        return {"status": "ok", "local_mode": True, "data_dir": str(root())}
    return {"status": "ok"}


@app.get("/api/auth/mode")
def auth_mode():
    if is_local_mode():
        return {"login_code_enabled": False, "local_mode": True}
    return {"login_code_enabled": bool(login_codes())}


@app.post("/api/auth/login")
def login_with_code(body: LoginCodeInput, request: Request):
    codes = login_codes()
    if not codes:
        raise HTTPException(404, "LOGIN_CODE_NOT_ENABLED")
    client_key = _client_key(request)
    current = time.monotonic()
    recent = _prune_failures(client_key, current)
    if len(recent) >= LOGIN_MAX_FAILURES:
        LOG.warning("Login rate-limited for client=%s", client_key)
        raise HTTPException(429, "TOO_MANY_LOGIN_ATTEMPTS")
    provided_digest = hashlib.sha256(body.code.encode()).digest()
    matched_identity = None
    matched_code_hash = None
    for identity, expected_code in codes.items():
        expected_digest = hashlib.sha256(expected_code.encode()).digest()
        if secrets.compare_digest(expected_digest, provided_digest):
            matched_identity = identity
            matched_code_hash = expected_digest.hex()
            break
    if matched_identity is None:
        recent.append(current)
        _login_failures[client_key] = recent
        LOG.warning("Invalid login code attempt from client=%s", client_key)
        raise HTTPException(401, "INVALID_LOGIN_CODE")
    _login_failures.pop(client_key, None)
    token = secrets.token_urlsafe(36)
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    with db(write=True) as conn:
        conn.execute("INSERT INTO auth_sessions VALUES(?,?,?,?)",
                     (token_hash, matched_identity, matched_code_hash, now()))
        caps = capabilities_payload(conn, matched_identity)
    return {"token": token, "identity": matched_identity, "capabilities": caps}


@app.post("/api/auth/logout")
def logout(auth: Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))]):
    if auth and auth.credentials:
        token_hash = hashlib.sha256(auth.credentials.encode()).hexdigest()
        with db(write=True) as conn:
            conn.execute("DELETE FROM auth_sessions WHERE token_hash=?", (token_hash,))
    return {"logged_out": True}


@app.get("/api/capabilities")
def capabilities(identity: Owner):
    with db() as conn:
        return capabilities_payload(conn, identity)


_DASHBOARD_STAGE_LABELS = {
    "language": "需求理解 (Language)",
    "compiler": "CAD 编译 (Compiler)",
    "comsol": "仿真配置 (COMSOL)",
    "analysis": "结果分析 (Analysis)",
    "error_feedback": "错误诊断 (Feedback)",
    "title": "项目命名 (Title)",
}

_DASHBOARD_CHIP_LABELS = {
    "blocks": "积木式自由布局 (blocks)",
    "modular": "顺序拼接 (modular)",
    "T_junction": "T 型液滴 (T_junction)",
    "Y_junction": "Y 型混合 (Y_junction)",
    "straight": "直通道 (straight)",
}

_DASHBOARD_BLOCK_LABELS = {
    "well": "储液孔 / 端口 (well)",
    "chamber": "腔室 (chamber)",
    "channel": "微通道 (channel)",
    "node": "连接节点 (node)",
    "linear_array": "线性阵列 (linear_array)",
    "pillar_array": "微柱阵列 (pillar_array)",
    "spiral": "螺旋通道 (spiral)",
    "bifurcation_tree": "二叉分流树 (bifurcation_tree)",
    "gradient_tree": "浓度梯度树 (gradient_tree)",
}

_DASHBOARD_RUN_LABELS = {
    "completed": "已完成",
    "awaiting_confirmation": "待确认",
    "needs_input": "追问澄清",
    "engineering": "工程计算中",
    "parsing": "解析中",
    "queued": "排队中",
    "failed": "失败",
    "rejected": "已拒绝",
    "cancelled": "已取消",
}


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


@app.get("/api/dashboard/summary")
def dashboard_summary(
    identity: Owner,
    time_range: Literal["7d", "30d", "all"] = Query("30d", alias="range"),
    project_id: str | None = Query(None),
):
    now_dt = datetime.now(timezone.utc)
    since_iso: str | None = None
    days_window = 0
    if time_range == "7d":
        days_window = 7
        since_iso = (now_dt - timedelta(days=7)).isoformat()
    elif time_range == "30d":
        days_window = 30
        since_iso = (now_dt - timedelta(days=30)).isoformat()

    with db() as conn:
        if project_id:
            project(conn, project_id, identity)

        solver = solver_capabilities(conn, identity)
        proj_rows = conn.execute(
            "SELECT id, name, created_at FROM projects WHERE owner=? ORDER BY created_at DESC",
            (identity,),
        ).fetchall()
        proj_map = {r["id"]: dict(r) for r in proj_rows}
        target_proj_ids = [project_id] if project_id else list(proj_map.keys())

        # --- Token usage ---
        usage_where = ["owner=?"]
        usage_params: list = [identity]
        if since_iso:
            usage_where.append("created_at>=?")
            usage_params.append(since_iso)
        if project_id:
            usage_where.append("project_id=?")
            usage_params.append(project_id)
        usage_sql = " AND ".join(usage_where)

        usage_rows = conn.execute(
            f"""SELECT project_id, stage, provider, model,
                       input_tokens, output_tokens, cached_tokens, total_tokens,
                       latency_ms, created_at
                FROM llm_usage WHERE {usage_sql} ORDER BY created_at ASC""",
            usage_params,
        ).fetchall()

        total_tokens = 0
        input_tokens = 0
        output_tokens = 0
        cached_tokens = 0
        latency_sum = 0
        daily_map: dict[str, dict] = {}
        if days_window > 0:
            for offset in range(days_window - 1, -1, -1):
                day_str = (now_dt - timedelta(days=offset)).strftime("%Y-%m-%d")
                daily_map[day_str] = {
                    "date": day_str,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "total_tokens": 0,
                    "calls": 0,
                }

        model_agg: dict[tuple[str, str], dict] = {}
        stage_agg: dict[str, dict] = {}
        proj_tokens: dict[str, int] = {}

        for r in usage_rows:
            inp = int(r["input_tokens"] or 0)
            out = int(r["output_tokens"] or 0)
            cac = int(r["cached_tokens"] or 0)
            tot = int(r["total_tokens"] or (inp + out))
            lat = int(r["latency_ms"] or 0)

            total_tokens += tot
            input_tokens += inp
            output_tokens += out
            cached_tokens += cac
            latency_sum += lat

            day_str = str(r["created_at"])[:10]
            if day_str not in daily_map:
                daily_map[day_str] = {
                    "date": day_str,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "total_tokens": 0,
                    "calls": 0,
                }
            daily_map[day_str]["input_tokens"] += inp
            daily_map[day_str]["output_tokens"] += out
            daily_map[day_str]["total_tokens"] += tot
            daily_map[day_str]["calls"] += 1

            mkey = (str(r["provider"]), str(r["model"]))
            if mkey not in model_agg:
                model_agg[mkey] = {
                    "provider": mkey[0],
                    "model": mkey[1],
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "total_tokens": 0,
                    "calls": 0,
                    "_lat_sum": 0,
                }
            model_agg[mkey]["input_tokens"] += inp
            model_agg[mkey]["output_tokens"] += out
            model_agg[mkey]["total_tokens"] += tot
            model_agg[mkey]["calls"] += 1
            model_agg[mkey]["_lat_sum"] += lat

            st = str(r["stage"] or "other")
            if st not in stage_agg:
                stage_agg[st] = {
                    "stage": st,
                    "label": _DASHBOARD_STAGE_LABELS.get(st, st),
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "total_tokens": 0,
                    "calls": 0,
                    "_lat_sum": 0,
                }
            stage_agg[st]["input_tokens"] += inp
            stage_agg[st]["output_tokens"] += out
            stage_agg[st]["total_tokens"] += tot
            stage_agg[st]["calls"] += 1
            stage_agg[st]["_lat_sum"] += lat

            if r["project_id"]:
                proj_tokens[r["project_id"]] = proj_tokens.get(r["project_id"], 0) + tot

        llm_calls = len(usage_rows)
        avg_latency_ms = int(round(latency_sum / llm_calls)) if llm_calls else 0

        by_model = sorted(
            [
                {
                    "provider": v["provider"],
                    "model": v["model"],
                    "input_tokens": v["input_tokens"],
                    "output_tokens": v["output_tokens"],
                    "total_tokens": v["total_tokens"],
                    "calls": v["calls"],
                    "avg_latency_ms": int(round(v["_lat_sum"] / v["calls"])) if v["calls"] else 0,
                }
                for v in model_agg.values()
            ],
            key=lambda x: x["total_tokens"],
            reverse=True,
        )
        by_stage = sorted(
            [
                {
                    "stage": v["stage"],
                    "label": v["label"],
                    "input_tokens": v["input_tokens"],
                    "output_tokens": v["output_tokens"],
                    "total_tokens": v["total_tokens"],
                    "calls": v["calls"],
                    "avg_latency_ms": int(round(v["_lat_sum"] / v["calls"])) if v["calls"] else 0,
                }
                for v in stage_agg.values()
            ],
            key=lambda x: x["total_tokens"],
            reverse=True,
        )
        daily_tokens = [daily_map[k] for k in sorted(daily_map.keys())]

        # --- Versions, Runs, Jobs, Artifacts ---
        versions_rows = []
        runs_rows = []
        jobs_rows = []
        artifacts_count = 0
        artifacts_bytes = 0

        if target_proj_ids:
            placeholders = ",".join("?" for _ in target_proj_ids)
            time_clause = " AND created_at>=?" if since_iso else ""
            base_params = [*target_proj_ids, *([since_iso] if since_iso else [])]

            versions_rows = conn.execute(
                f"SELECT id, project_id, parameters, created_at FROM versions WHERE project_id IN ({placeholders}){time_clause} ORDER BY created_at DESC",
                base_params,
            ).fetchall()

            runs_rows = conn.execute(
                f"SELECT id, project_id, status, created_at FROM runs WHERE project_id IN ({placeholders}){time_clause} ORDER BY created_at DESC",
                base_params,
            ).fetchall()

            jobs_rows = conn.execute(
                f"SELECT id, project_id, version_id, state, stage, output, created_at, started_at, finished_at FROM jobs WHERE project_id IN ({placeholders}){time_clause} ORDER BY created_at DESC",
                base_params,
            ).fetchall()

            art_row = conn.execute(
                f"""SELECT COUNT(*) AS cnt, COALESCE(SUM(a.size), 0) AS total_size
                    FROM artifacts a JOIN jobs j ON j.id=a.job_id
                    WHERE a.project_id IN ({placeholders})"""
                + (" AND j.created_at>=?" if since_iso else ""),
                base_params,
            ).fetchone()
            if art_row is not None:
                artifacts_count = int(art_row["cnt"] or 0)
                artifacts_bytes = int(art_row["total_size"] or 0)

        chip_type_counts: dict[str, int] = {}
        block_counts: dict[str, int] = {}
        latest_chip_by_proj: dict[str, str] = {}
        versions_by_proj: dict[str, int] = {}
        version_chip_map: dict[str, str] = {}

        for v in versions_rows:
            pid = v["project_id"]
            versions_by_proj[pid] = versions_by_proj.get(pid, 0) + 1
            try:
                params_obj = json.loads(v["parameters"])
            except Exception:
                params_obj = {}
            ctype = str(params_obj.get("chip_type") or "unknown")
            version_chip_map[v["id"]] = ctype
            if pid not in latest_chip_by_proj:
                latest_chip_by_proj[pid] = ctype
            chip_type_counts[ctype] = chip_type_counts.get(ctype, 0) + 1
            geom = params_obj.get("geometry") or {}
            elements = geom.get("elements")
            if isinstance(elements, list):
                for el in elements:
                    if isinstance(el, dict) and el.get("kind"):
                        k = str(el["kind"])
                        block_counts[k] = block_counts.get(k, 0) + 1

        chip_types = sorted(
            [
                {"chip_type": k, "label": _DASHBOARD_CHIP_LABELS.get(k, k), "count": c}
                for k, c in chip_type_counts.items()
            ],
            key=lambda x: x["count"],
            reverse=True,
        )
        top_blocks = sorted(
            [
                {"kind": k, "label": _DASHBOARD_BLOCK_LABELS.get(k, k), "count": c}
                for k, c in block_counts.items()
            ],
            key=lambda x: x["count"],
            reverse=True,
        )[:6]

        run_status_counts: dict[str, int] = {}
        runs_by_proj: dict[str, int] = {}
        latest_run_by_proj: dict[str, tuple[str, str]] = {}
        for r in runs_rows:
            st = str(r["status"])
            pid = r["project_id"]
            run_status_counts[st] = run_status_counts.get(st, 0) + 1
            runs_by_proj[pid] = runs_by_proj.get(pid, 0) + 1
            if pid not in latest_run_by_proj:
                latest_run_by_proj[pid] = (st, str(r["created_at"]))

        run_statuses = sorted(
            [
                {"status": k, "label": _DASHBOARD_RUN_LABELS.get(k, k), "count": c}
                for k, c in run_status_counts.items()
            ],
            key=lambda x: x["count"],
            reverse=True,
        )

        jobs_total = len(jobs_rows)
        jobs_succeeded = 0
        jobs_failed = 0
        simulations_succeeded = 0
        simulations_converged = 0
        cad_durations: list[float] = []
        sim_durations: list[float] = []
        recent_sims: list[dict] = []

        for j in jobs_rows:
            state = str(j["state"])
            if state == "succeeded":
                jobs_succeeded += 1
            elif state == "failed":
                jobs_failed += 1

            out_obj = {}
            if j["output"]:
                try:
                    out_obj = json.loads(j["output"])
                except Exception:
                    out_obj = {}
            sim_status = out_obj.get("simulation_status")

            t_start = _parse_iso(j["started_at"])
            t_end = _parse_iso(j["finished_at"])
            dur_s = (t_end - t_start).total_seconds() if (t_start and t_end and t_end >= t_start) else None
            if dur_s is not None and state == "succeeded":
                if sim_status == "succeeded":
                    sim_durations.append(dur_s)
                else:
                    cad_durations.append(dur_s)

            if sim_status == "succeeded":
                simulations_succeeded += 1
                res_obj = out_obj.get("result") or {}
                conv = bool(res_obj.get("converged", False))
                if conv:
                    simulations_converged += 1
                metrics_obj = res_obj.get("metrics") or {}
                if len(recent_sims) < 5:
                    pid = j["project_id"]
                    recent_sims.append({
                        "project_id": pid,
                        "project_name": (proj_map.get(pid) or {}).get("name") or "未命名项目",
                        "job_id": j["id"],
                        "chip_type": version_chip_map.get(j["version_id"] or "") or latest_chip_by_proj.get(pid) or "unknown",
                        "dimension": res_obj.get("dimension") or "2D",
                        "converged": conv,
                        "pressure_drop_pa": metrics_obj.get("pressure_drop_pa"),
                        "max_velocity_m_s": metrics_obj.get("max_velocity_m_s"),
                        "finished_at": j["finished_at"] or j["created_at"],
                    })

        finished_jobs = jobs_succeeded + jobs_failed
        job_success_rate = round((jobs_succeeded / finished_jobs) * 100, 1) if finished_jobs else None
        convergence_rate = (
            round((simulations_converged / simulations_succeeded) * 100, 1)
            if simulations_succeeded
            else None
        )

        # Recent projects ledger (always sorted by latest activity)
        recent_projects = []
        for pid in target_proj_ids:
            p = proj_map[pid]
            last_st, last_ts = latest_run_by_proj.get(pid, ("idle", p["created_at"]))
            recent_projects.append({
                "id": pid,
                "name": p["name"],
                "chip_type": latest_chip_by_proj.get(pid) or None,
                "versions_count": versions_by_proj.get(pid, 0),
                "runs_count": runs_by_proj.get(pid, 0),
                "last_status": last_st,
                "total_tokens": proj_tokens.get(pid, 0),
                "updated_at": last_ts,
            })
        recent_projects.sort(key=lambda x: x["updated_at"], reverse=True)

        return {
            "range": time_range,
            "project_id": project_id,
            "kpis": {
                "total_tokens": total_tokens,
                "input_tokens": input_tokens,
                "output_tokens": output_tokens,
                "cached_tokens": cached_tokens,
                "llm_calls": llm_calls,
                "avg_latency_ms": avg_latency_ms,
                "projects_count": len(target_proj_ids),
                "versions_count": len(versions_rows),
                "runs_count": len(runs_rows),
                "jobs_total": jobs_total,
                "jobs_succeeded": jobs_succeeded,
                "jobs_failed": jobs_failed,
                "job_success_rate": job_success_rate,
                "simulations_succeeded": simulations_succeeded,
                "simulations_converged": simulations_converged,
                "convergence_rate": convergence_rate,
                "artifacts_count": artifacts_count,
                "artifacts_bytes": artifacts_bytes,
                "compute_nodes_online": solver["compute_nodes_online"],
                "solver_configured": solver["solver_configured"],
            },
            "daily_tokens": daily_tokens,
            "by_model": by_model,
            "by_stage": by_stage,
            "chip_types": chip_types,
            "top_blocks": top_blocks,
            "run_statuses": run_statuses,
            "sim_performance": {
                "avg_cad_seconds": round(sum(cad_durations) / len(cad_durations), 1) if cad_durations else None,
                "avg_sim_seconds": round(sum(sim_durations) / len(sim_durations), 1) if sim_durations else None,
                "total_sim_runs": simulations_succeeded,
                "recent_sims": recent_sims,
            },
            "recent_projects": recent_projects[:12],
        }


@app.post("/api/projects", status_code=201)
def create_project(body: ProjectInput, identity: Owner, key: Key):
    with db(write=True) as conn:
        old, fingerprint = replay(conn, identity, "project", key, body)
        if old:
            return dict(project(conn, old, identity))
        project_id = uid()
        conn.execute("INSERT INTO projects VALUES(?,?,?,?)", (project_id, identity, body.name, now()))
        remember(conn, identity, "project", key, fingerprint, project_id)
        return dict(project(conn, project_id, identity))


@app.get("/api/projects")
def projects(identity: Owner, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
    with db() as conn:
        return [dict(r) for r in conn.execute(
            "SELECT id,name,created_at FROM projects WHERE owner=? ORDER BY created_at DESC LIMIT ? OFFSET ?",
            (identity, limit, offset))]


@app.put("/api/projects/{project_id}")
def rename_project(project_id: ID, body: ProjectInput, identity: Owner):
    with db(write=True) as conn:
        project(conn, project_id, identity)
        conn.execute("UPDATE projects SET name=? WHERE id=? AND owner=?", (body.name, project_id, identity))
        return dict(project(conn, project_id, identity))


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: ID, identity: Owner):
    with db(write=True) as conn:
        project(conn, project_id, identity)
        busy_run = conn.execute(
            "SELECT 1 FROM runs WHERE project_id=? AND status IN ('queued','parsing','engineering') LIMIT 1",
            (project_id,),
        ).fetchone()
        busy_job = conn.execute(
            "SELECT 1 FROM jobs WHERE project_id=? AND state IN ('queued','running') LIMIT 1",
            (project_id,),
        ).fetchone()
        if busy_run or busy_job:
            raise HTTPException(409, "项目仍有运行中的任务，请等待完成后再删除")
        job_ids = [r["id"] for r in conn.execute("SELECT id FROM jobs WHERE project_id=?", (project_id,))]
        artifact_keys = [
            r["storage_key"]
            for r in conn.execute("SELECT storage_key FROM artifacts WHERE project_id=?", (project_id,))
        ]
        conn.execute("DELETE FROM artifacts WHERE project_id=?", (project_id,))
        conn.execute("DELETE FROM compute_tasks WHERE job_id IN (SELECT id FROM jobs WHERE project_id=?)", (project_id,))
        conn.execute("DELETE FROM jobs WHERE project_id=?", (project_id,))
        conn.execute("DELETE FROM events WHERE run_id IN (SELECT id FROM runs WHERE project_id=?)", (project_id,))
        conn.execute("DELETE FROM run_model_configs WHERE run_id IN (SELECT id FROM runs WHERE project_id=?)", (project_id,))
        conn.execute(
            """DELETE FROM requests WHERE owner=? AND (
                   scope IN (?, ?)
                   OR (scope='project' AND resource_id=?)
                   OR resource_id IN (SELECT id FROM runs WHERE project_id=?)
               )""",
            (identity, f"run:{project_id}", f"design:{project_id}", project_id, project_id),
        )
        conn.execute("DELETE FROM runs WHERE project_id=?", (project_id,))
        conn.execute("UPDATE versions SET parent_id=NULL WHERE project_id=?", (project_id,))
        conn.execute("DELETE FROM versions WHERE project_id=?", (project_id,))
        conn.execute("DELETE FROM projects WHERE id=? AND owner=?", (project_id, identity))
    base = root()
    for key in artifact_keys:
        path = (base / key).resolve()
        if path.is_relative_to(base) and path.is_file():
            try:
                path.unlink()
            except OSError:
                LOG.warning("Failed to unlink artifact %s during project deletion", path, exc_info=True)
    jobs_root = base / "jobs"
    for job_id in job_ids:
        job_dir = jobs_root / job_id
        if job_dir.parent == jobs_root and job_dir.resolve() == job_dir and job_dir.is_dir():
            shutil.rmtree(job_dir, ignore_errors=True)
    return {"deleted": True}


@app.get("/api/projects/{project_id}/versions")
def versions(project_id: ID, identity: Owner, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
    with db() as conn:
        project(conn, project_id, identity)
        return [{**dict(r), "parameters": json.loads(r["parameters"])} for r in conn.execute(
            "SELECT * FROM versions WHERE project_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?",
            (project_id, limit, offset))]


@app.post("/api/projects/{project_id}/versions", status_code=201)
def create_version(project_id: ID, body: Design, identity: Owner):
    params = body.model_dump(mode="json")
    with db(write=True) as conn:
        project(conn, project_id, identity)
        version_id = uid()
        created_at = now()
        conn.execute(
            "INSERT INTO versions VALUES(?,?,?,?,?)",
            (version_id, project_id, None, encode(params), created_at),
        )
    return {
        "id": version_id,
        "project_id": project_id,
        "parent_id": None,
        "parameters": params,
        "created_at": created_at,
    }


@app.get("/api/projects/{project_id}/runs")
def runs(project_id: ID, identity: Owner, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
    with db() as conn:
        project(conn, project_id, identity)
        return [dict(r) | {"parent_version_id": r["parent_id"]} for r in conn.execute(
            """SELECT id,thread_id,parent_id,version_id,message,answer,status,created_at FROM runs
               WHERE project_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?""", (project_id, limit, offset))]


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
            agent_models = {role: llm.selected_config(conn, identity, config_id)
                            for role, config_id in body.agent_models.items()}
        except LookupError:
            raise HTTPException(404, "MODEL_CONFIG_NOT_FOUND") from None
        if model_config is None:
            raise HTTPException(503, "MODEL_NOT_CONFIGURED")
        if body.model:
            model_config = model_config | {"model": body.model}
        if body.thread_id:
            thread = one(conn, "SELECT * FROM runs WHERE project_id=? AND thread_id=? ORDER BY created_at DESC LIMIT 1",
                         project_id, body.thread_id)
            if thread["status"] not in TERMINAL:
                raise HTTPException(409, "Previous round is still active")
        else:
            thread = None
        parent = body.parent_version_id or (thread["version_id"] or thread["parent_id"] if thread else None)
        if parent:
            one(conn, "SELECT id FROM versions WHERE id=? AND project_id=?", parent, project_id)
        else:
            latest = conn.execute("SELECT id FROM versions WHERE project_id=? ORDER BY created_at DESC LIMIT 1",
                                  (project_id,)).fetchone()
            parent = latest["id"] if latest else None
        active = conn.execute("""SELECT COUNT(*) FROM runs r JOIN projects p ON p.id=r.project_id
                                 WHERE p.owner=? AND r.status IN ('queued','parsing','engineering')""",
                              (identity,)).fetchone()[0]
        if active >= 8:
            raise HTTPException(429, "Too many active runs")
        run_id = uid()
        conn.execute("""INSERT INTO runs(id,project_id,thread_id,parent_id,message,status,created_at)
                        VALUES(?,?,?,?,?,'queued',?)""",
                     (run_id, project_id, body.thread_id or run_id, parent, body.message, now()))
        conn.execute("INSERT INTO run_model_configs VALUES(?,?)", (run_id, llm.encrypt(model_config)))
        conn.execute("INSERT INTO agent_settings VALUES(?,?,?)",
                     (run_id, body.agent_mode, llm.encrypt(agent_models)))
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
        tasks = [dict(t) | {"skills": json.loads(t["skills"])} for t in conn.execute(
            "SELECT * FROM agent_tasks WHERE run_id=? ORDER BY rowid", (run_id,))]
        messages = [dict(m) for m in conn.execute(
            "SELECT * FROM agent_messages WHERE run_id=? ORDER BY id", (run_id,))]
        return {"mode": row["mode"] if row else "subagents", "tasks": tasks, "messages": messages}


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
        conn.execute("""INSERT INTO runs(id,project_id,thread_id,parent_id,message,status,pending,created_at)
                        VALUES(?,?,?,?,?,'awaiting_confirmation',?,?)""",
                     (run_id, project_id, run_id, parent_id, "手动提交设计参数", encode(pending), now()))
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
            if conn.execute("""SELECT COUNT(*) FROM jobs j JOIN projects p ON j.project_id=p.id
                               WHERE p.owner=? AND j.state IN ('queued','running')""",
                            (identity,)).fetchone()[0] >= 8:
                raise HTTPException(429, "Too many engineering jobs")
            parameters = body.parameters.model_dump(mode="json") if body.parameters else pending["parameters"]
            if body.parameters and parameters != pending["parameters"]:
                from backend import agent

                try:
                    agent._validate_design_geometry(body.parameters)
                    if body.parameters.simulation:
                        state = {"parent": parameters}
                        payload = agent.prepare_simulation(state)
                        if not payload.get("geometry_ports"):
                            raise ValueError("无法匹配仿真端口，请检查修改后的几何。")
                        checked = agent.validate_simulation(state, payload, {"simulation": parameters["simulation"]}, "")
                        if "proposal" not in checked:
                            raise ValueError(checked["answer"])
                except ValueError as exc:
                    raise HTTPException(422, agent._format_constraint_hint(exc)[:1000]) from None
                event(conn, run_id, "decision.edited", source="user")
            version_id, job_id = uid(), uid()
            conn.execute("INSERT INTO versions VALUES(?,?,?,?,?)",
                         (version_id, row["project_id"], row["parent_id"], encode(parameters), now()))
            reused = bool(parameters.get("simulation")) and _prepare_reusable_cad(
                conn, row["project_id"], row["parent_id"], job_id, parameters
            )
            stage = "submit_simulation" if reused else "build_cad"
            conn.execute("""INSERT INTO jobs(id,project_id,run_id,version_id,state,stage,created_at)
                            VALUES(?,?,?,?,'queued',?,?)""",
                         (job_id, row["project_id"], run_id, version_id, stage, now()))
            event(conn, run_id, "tool.progress", tool=stage, state="queued", job_id=job_id,
                  version_id=version_id)
            set_run(conn, run_id, "engineering", pending=None, version_id=version_id)
        return snapshot(conn, scoped(conn, "runs", run_id, identity))


@app.get("/api/runs/{run_id}/events")
async def events(run_id: ID, request: Request, identity: Owner,
                 after: int = Query(0, ge=0, le=2**63 - 1), last_event_id: str | None = Header(None)):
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
                    batch = conn.execute("SELECT * FROM events WHERE run_id=? AND id>? ORDER BY id LIMIT 100",
                                         (run_id, cursor)).fetchall()
                for item in batch:
                    cursor = item["id"]
                    yield f"id: {cursor}\nevent: {item['type']}\ndata: {item['payload']}\n\n"
                if len(batch) == 100:
                    continue
                if state in TERMINAL:
                    return
                idle = 0 if batch else idle + 1
                if idle == 25:
                    idle = 0
                    yield ": heartbeat\n\n"
                await asyncio.sleep(0.5)
        except Exception:
            LOG.exception("SSE event stream crashed for run_id=%s", run_id)
            raise

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


@app.get("/api/simulations/{job_id}")
def job(job_id: ID, identity: Owner):
    with db() as conn:
        row = dict(scoped(conn, "jobs", job_id, identity))
        row["output"] = json.loads(row["output"]) if row["output"] else None
        row["artifacts"] = [dict(r) for r in conn.execute(
            "SELECT id,name,media_type,size,sha256 FROM artifacts WHERE job_id=? ORDER BY name", (job_id,))]
        return row


@app.get("/api/artifacts/{artifact_id}")
def artifact(artifact_id: ID, identity: Owner):
    with db() as conn:
        row = scoped(conn, "artifacts", artifact_id, identity)
        job_dir = (root() / "jobs" / row["job_id"]).resolve()
        path = (root() / row["storage_key"]).resolve()
        if not path.is_relative_to(job_dir) or not path.is_file():
            raise HTTPException(404, "Artifact unavailable")
        return FileResponse(path, media_type=row["media_type"], filename=row["name"],
                            headers={"X-Content-Type-Options": "nosniff"})


@app.post("/api/cad/export-dxf")
def export_cad_dxf(body: Design, identity: Owner):
    with tempfile.TemporaryDirectory(prefix="flowchip_dxf_") as tmp:
        target = Path(tmp)
        try:
            generate_cad(body, target)
        except ValueError as exc:
            raise HTTPException(422, str(exc) or "Invalid geometry layout") from None
        dxf_bytes = (target / "geometry.dxf").read_bytes()
    return Response(
        content=dxf_bytes,
        media_type="application/dxf",
        headers={
            "Content-Disposition": 'attachment; filename="geometry.dxf"',
            "X-Content-Type-Options": "nosniff",
        },
    )


@app.post("/api/artifacts/{artifact_id}/open-local")
def open_artifact_local(artifact_id: ID, request: Request, identity: Owner):
    if not (is_local_mode() and _is_loopback_request(request)):
        raise HTTPException(403, "LOCAL_MODE_ONLY")
    with db() as conn:
        row = scoped(conn, "artifacts", artifact_id, identity)
        job_dir = (root() / "jobs" / row["job_id"]).resolve()
        path = (root() / row["storage_key"]).resolve()
    if not path.is_relative_to(job_dir) or not path.is_file():
        raise HTTPException(404, "Artifact unavailable")
    if path.suffix.lower() not in _OPENABLE_ARTIFACT_EXTS:
        raise HTTPException(400, "UNSUPPORTED_FILE_TYPE")

    try:
        if sys.platform == "win32":
            os.startfile(str(path))
        elif sys.platform == "darwin":
            subprocess.Popen(["open", str(path)])
        else:
            subprocess.Popen(["xdg-open", str(path)])
    except OSError as exc:
        raise HTTPException(500, f"调用本机软件打开失败: {exc}") from None

    return {"opened": True, "path": str(path)}


_exe_build_lock = threading.Lock()
_exe_build_state: dict = {
    "state": "idle",
    "log_lines": [],
    "error": None,
}


def _repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


def _exe_build_status_payload() -> dict:
    repo = _repo_root()
    exe_path = repo / "dist" / "FlowChipStudio.exe"
    spec_exists = (repo / "FlowChipStudio.spec").is_file()
    supported = (not getattr(sys, "frozen", False)) and spec_exists and os.name == "nt"
    exists = exe_path.is_file()
    size_mb = round(exe_path.stat().st_size / (1024 * 1024), 1) if exists else None
    with _exe_build_lock:
        return {
            "supported": supported,
            "state": _exe_build_state["state"],
            "exe_exists": exists,
            "exe_path": str(exe_path),
            "exe_size_mb": size_mb,
            "log_tail": "\n".join(_exe_build_state["log_lines"][-40:]),
            "error": _exe_build_state["error"],
        }


def _run_exe_build_worker(skip_frontend: bool) -> None:
    repo = _repo_root()
    script = repo / "deploy" / "build-local-exe.ps1"
    cmd = ["powershell", "-ExecutionPolicy", "Bypass", "-File", str(script)]
    if skip_frontend:
        cmd.append("-SkipFrontendBuild")
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=str(repo),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        assert proc.stdout is not None
        for line in proc.stdout:
            text = line.rstrip()
            if text:
                with _exe_build_lock:
                    _exe_build_state["log_lines"].append(text)
                    if len(_exe_build_state["log_lines"]) > 200:
                        _exe_build_state["log_lines"] = _exe_build_state["log_lines"][-120:]
        rc = proc.wait()
        with _exe_build_lock:
            if rc == 0:
                _exe_build_state["state"] = "succeeded"
                _exe_build_state["error"] = None
            else:
                _exe_build_state["state"] = "failed"
                _exe_build_state["error"] = f"PyInstaller build exited with code {rc}"
    except Exception as exc:
        with _exe_build_lock:
            _exe_build_state["state"] = "failed"
            _exe_build_state["error"] = str(exc)


@app.get("/api/local/build-exe/status")
def local_build_exe_status(request: Request):
    if not (is_local_mode() and _is_loopback_request(request)):
        raise HTTPException(403, "LOCAL_MODE_ONLY")
    return _exe_build_status_payload()


@app.post("/api/local/build-exe")
def local_build_exe_start(request: Request, skip_frontend: bool = Query(False)):
    if not (is_local_mode() and _is_loopback_request(request)):
        raise HTTPException(403, "LOCAL_MODE_ONLY")
    payload = _exe_build_status_payload()
    if not payload["supported"]:
        raise HTTPException(400, "PYINSTALLER_BUILD_UNAVAILABLE_IN_CURRENT_ENV")
    with _exe_build_lock:
        if _exe_build_state["state"] == "running":
            return _exe_build_status_payload()
        _exe_build_state["state"] = "running"
        _exe_build_state["log_lines"] = ["正在启动 PyInstaller 打包流程…"]
        _exe_build_state["error"] = None
    threading.Thread(target=_run_exe_build_worker, args=(skip_frontend,), daemon=True).start()
    return _exe_build_status_payload()


@app.get("/api/local/build-exe/download")
def local_build_exe_download(request: Request):
    if not (is_local_mode() and _is_loopback_request(request)):
        raise HTTPException(403, "LOCAL_MODE_ONLY")
    exe_path = _repo_root() / "dist" / "FlowChipStudio.exe"
    if not exe_path.is_file():
        raise HTTPException(404, "EXE_NOT_BUILT")
    return FileResponse(
        exe_path,
        media_type="application/octet-stream",
        filename="FlowChipStudio.exe",
        headers={"X-Content-Type-Options": "nosniff"},
    )


def _resolve_static_dist() -> Path | None:
    env_dir = os.getenv("FLOWCHIP_STATIC_DIR", "").strip()
    if env_dir:
        cand = Path(env_dir).expanduser().resolve()
        if (cand / "index.html").is_file():
            return cand
    if getattr(sys, "frozen", False):
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            cand = (Path(meipass) / "frontend_dist").resolve()
            if (cand / "index.html").is_file():
                return cand
    if is_local_mode():
        cand = (Path(__file__).resolve().parent.parent / "frontend" / "dist").resolve()
        if (cand / "index.html").is_file():
            return cand
    return None


_STATIC_DIST = _resolve_static_dist()
if _STATIC_DIST is not None:
    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_local_frontend(full_path: str):
        if full_path.startswith("api/") or full_path == "api" or full_path == "healthz":
            raise HTTPException(404, "Not found")
        candidate = (_STATIC_DIST / full_path).resolve()
        if full_path and candidate.is_relative_to(_STATIC_DIST) and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(_STATIC_DIST / "index.html")
