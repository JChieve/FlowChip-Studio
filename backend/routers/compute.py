"""Remote COMSOL compute relay API endpoints for FlowChip Studio.

Supports both:
  1. Per-user personal compute tokens (stored hashed in `compute_tokens`),
     so each user's local COMSOL relay only claims tasks owned by that user.
  2. Optional global shared token (`FLOWCHIP_COMPUTE_TOKEN`) for internal testing.
"""
from __future__ import annotations

import hashlib
import io
import json
import logging
import os
import re
import secrets
import threading
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Callable, Literal

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, field_validator

from backend.storage import db, encode, now, root
from engineering.comsol.client import _filter_online_nodes, write_artifacts_b64
from engineering.comsol.solver import REQUIRED_RESULT_FILES, validate_solver_result

LOG = logging.getLogger("flowchip.compute_api")
_SCHEMA_LOCK = threading.Lock()
_SCHEMA_READY = False
_SAFE_URL_RE = re.compile(r"^https?://[A-Za-z0-9._:/-]+$")
_SAFE_TOKEN_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_SAFE_WIN_PATH_RE = re.compile(r"^[A-Za-z]:\\(?:[A-Za-z0-9._-]+\\?)*$")


@dataclass(frozen=True)
class ComputeIdentity:
    owner: str | None  # None means global shared node (FLOWCHIP_COMPUTE_TOKEN)
    is_global: bool


class HeartbeatInput(BaseModel):
    node_id: str = Field(min_length=2, max_length=128)
    hostname: str = Field(min_length=1, max_length=128)
    version: str | None = Field(default=None, max_length=256)
    cpu_count: int = Field(default=1, ge=1, le=512)


class ClaimInput(BaseModel):
    node_id: str = Field(min_length=2, max_length=128)


class ClientBundleInput(BaseModel):
    server_url: str | None = Field(default=None, max_length=256)
    token: str | None = Field(default=None, max_length=256)
    work_dir: str = Field(default=r"C:\FlowChipWork", max_length=128)


class CompleteTaskInput(BaseModel):
    node_id: str = Field(min_length=2, max_length=128)
    status: Literal["succeeded", "failed"]
    result: dict[str, Any] | None = None
    artifacts_b64: dict[str, str] = Field(default_factory=dict)
    error: str | None = Field(default=None, max_length=8000)

    @field_validator("error", mode="before")
    @classmethod
    def _truncate_error(cls, value: Any) -> str | None:
        if value is None:
            return None
        text = str(value).strip()
        return text[:8000] if text else None


def _ensure_compute_schema() -> None:
    """Idempotently ensure multi-user compute token table and node owner column exist."""
    global _SCHEMA_READY
    if _SCHEMA_READY:
        return
    with _SCHEMA_LOCK:
        if _SCHEMA_READY:
            return
        with db(write=True) as conn:
            conn.execute(
                """CREATE TABLE IF NOT EXISTS compute_tokens (
                       owner TEXT PRIMARY KEY,
                       token_hash TEXT UNIQUE NOT NULL,
                       created_at TEXT NOT NULL
                   )"""
            )
            cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(compute_nodes)").fetchall()
            }
            if "owner" not in cols:
                conn.execute("ALTER TABLE compute_nodes ADD COLUMN owner TEXT")
        _SCHEMA_READY = True


def _relay_exe_path() -> Path:
    custom = os.getenv("FLOWCHIP_RELAY_EXE", "").strip()
    if custom:
        return Path(custom).resolve()
    return (Path(__file__).resolve().parent.parent / "downloads" / "FlowChipRelay.exe").resolve()


def _issue_personal_compute_token(identity: str) -> tuple[str, str]:
    _ensure_compute_schema()
    token = f"fc_{secrets.token_urlsafe(32)}"
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    ts = now()
    with db(write=True) as conn:
        conn.execute(
            """INSERT INTO compute_tokens(owner, token_hash, created_at)
               VALUES(?, ?, ?)
               ON CONFLICT(owner) DO UPDATE SET
                 token_hash=excluded.token_hash,
                 created_at=excluded.created_at""",
            (identity, token_hash, ts),
        )
    LOG.info("Rotated personal compute token for owner=%s", identity)
    return token, ts


def _resolve_server_url(request: Request, requested: str | None) -> str:
    candidates = [
        (requested or "").strip().rstrip("/"),
        (request.headers.get("origin") or "").strip().rstrip("/"),
    ]
    forwarded_host = (request.headers.get("x-forwarded-host") or "").split(",")[0].strip()
    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip()
    if forwarded_host:
        proto = forwarded_proto or request.url.scheme or "https"
        candidates.append(f"{proto}://{forwarded_host}".rstrip("/"))
    candidates.append(str(request.base_url).rstrip("/"))

    for cand in candidates:
        if cand and _SAFE_URL_RE.match(cand):
            return cand
    raise HTTPException(400, "Invalid server URL")


def _scoped_node_id(identity: ComputeIdentity, raw_node_id: str) -> str:
    if identity.is_global or not identity.owner:
        return raw_node_id
    return f"{identity.owner}:{raw_node_id}"


def _relay_enabled() -> bool:
    return (
        os.getenv("FLOWCHIP_COMSOL_MODE", "").strip().lower() == "relay"
        or bool(os.getenv("FLOWCHIP_COMPUTE_TOKEN", "").strip())
    )


def _compute_auth(
    auth: Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))],
) -> ComputeIdentity:
    if not _relay_enabled():
        LOG.error("Compute relay request rejected: relay mode is not enabled")
        raise HTTPException(404, "COMPUTE_RELAY_NOT_ENABLED")
    if not auth or not auth.credentials:
        LOG.error("Compute relay auth failed: missing Bearer token")
        raise HTTPException(401, "Invalid compute token", headers={"WWW-Authenticate": "Bearer"})

    _ensure_compute_schema()
    provided_digest = hashlib.sha256(auth.credentials.encode()).digest()

    # 1. 优先校验个人 Compute Token（多用户隔离）
    token_hash = provided_digest.hex()
    with db() as conn:
        row = conn.execute(
            "SELECT owner FROM compute_tokens WHERE token_hash=?",
            (token_hash,),
        ).fetchone()
    if row is not None:
        return ComputeIdentity(owner=row["owner"], is_global=False)

    # 2. 兼容全局 FLOWCHIP_COMPUTE_TOKEN（仅内部测试使用，公布时删除该环境变量即可关闭）
    expected = os.getenv("FLOWCHIP_COMPUTE_TOKEN", "").strip()
    if expected:
        expected_digest = hashlib.sha256(expected.encode()).digest()
        if secrets.compare_digest(expected_digest, provided_digest):
            return ComputeIdentity(owner=None, is_global=True)

    LOG.error("Compute relay auth failed: invalid Bearer token")
    raise HTTPException(401, "Invalid compute token", headers={"WWW-Authenticate": "Bearer"})


def _extract_target_node(payload_raw: str | None) -> str | None:
    """从任务 payload.parameters.simulation.compute_node_id 中提取目标节点策略。"""
    if not payload_raw:
        return None
    try:
        payload = json.loads(payload_raw)
        sim = (payload.get("parameters") or {}).get("simulation") or {}
        val = sim.get("compute_node_id")
        if isinstance(val, str):
            cleaned = val.strip()
            if cleaned and cleaned.lower() != "auto":
                return cleaned
    except Exception:
        pass
    return None


def _node_can_claim_task(
    *,
    compute_id: ComputeIdentity,
    scoped_id: str,
    target_node: str | None,
    task_owner: str | None,
    online_personal_owners: set[str],
) -> bool:
    if target_node == "personal":
        return not compute_id.is_global
    if target_node == "public":
        return compute_id.is_global
    if target_node:
        # 指定了具体节点 ID（如 "alice:comsol-PC1" 或公共节点 ID）
        return scoped_id == target_node

    # 未指定（auto）：个人节点可直接领本人任务；公共节点在任务所有者有在线个人节点时让步不抢单
    if compute_id.is_global and task_owner and task_owner in online_personal_owners:
        return False
    return True


def register_compute_routes(app: FastAPI, owner_dep: Callable[..., str] | None = None) -> None:
    # --- 面向已登录用户的个人算力配置接口 ---
    if owner_dep is not None:
        @app.post("/api/compute/token")
        def rotate_personal_compute_token(identity: str = Depends(owner_dep)):
            """为当前登录用户生成或重置个人 COMSOL Relay Token（仅本次明文返回）。"""
            token, ts = _issue_personal_compute_token(identity)
            return {"token": token, "created_at": ts}

        @app.delete("/api/compute/token")
        def revoke_personal_compute_token(identity: str = Depends(owner_dep)):
            """吊销当前登录用户的个人 COMSOL Relay Token。"""
            _ensure_compute_schema()
            with db(write=True) as conn:
                conn.execute("DELETE FROM compute_tokens WHERE owner=?", (identity,))
            LOG.info("Revoked personal compute token for owner=%s", identity)
            return {"revoked": True}

        @app.get("/api/compute/my-nodes")
        def my_compute_nodes(identity: str = Depends(owner_dep)):
            """查询当前登录用户可用的在线 COMSOL 节点（含个人节点与可选全局节点）。"""
            _ensure_compute_schema()
            with db() as conn:
                rows = conn.execute(
                    """SELECT id, hostname, version, cpu_count, last_seen, owner
                       FROM compute_nodes
                       WHERE owner=? OR owner IS NULL
                       ORDER BY last_seen DESC""",
                    (identity,),
                ).fetchall()
                has_token = (
                    conn.execute(
                        "SELECT 1 FROM compute_tokens WHERE owner=?",
                        (identity,),
                    ).fetchone()
                    is not None
                )
            return {
                "has_personal_token": has_token,
                "client_bundle_ready": _relay_exe_path().is_file(),
                "nodes": _filter_online_nodes(rows),
            }

        @app.post("/api/compute/client-bundle")
        def download_client_bundle(
            request: Request,
            body: ClientBundleInput = ClientBundleInput(),
            identity: str = Depends(owner_dep),
        ):
            """打包下载含 FlowChipRelay.exe 与预填专属 Token 的 Windows 启动包 (.zip)。"""
            exe_path = _relay_exe_path()
            if not exe_path.is_file():
                raise HTTPException(
                    503,
                    "服务端尚未上传 FlowChipRelay.exe（请联系管理员放置到 downloads/FlowChipRelay.exe）",
                )

            server_url = _resolve_server_url(request, body.server_url)
            work_dir = body.work_dir.strip() or r"C:\FlowChipWork"
            if not _SAFE_WIN_PATH_RE.match(work_dir):
                raise HTTPException(400, "工作目录仅支持纯英文 Windows 路径，例如 C:\\FlowChipWork")

            token = (body.token or "").strip()
            token_rotated = False
            if token:
                if not _SAFE_TOKEN_RE.match(token):
                    raise HTTPException(400, "Invalid token format")
                token_hash = hashlib.sha256(token.encode()).hexdigest()
                with db() as conn:
                    row = conn.execute(
                        "SELECT 1 FROM compute_tokens WHERE owner=? AND token_hash=?",
                        (identity, token_hash),
                    ).fetchone()
                if row is None:
                    token, _ = _issue_personal_compute_token(identity)
                    token_rotated = True
            else:
                token, _ = _issue_personal_compute_token(identity)
                token_rotated = True

            bat_content = (
                "@echo off\r\n"
                "chcp 65001 >nul\r\n"
                "title FlowChip COMSOL Compute Relay\r\n"
                'cd /d "%~dp0"\r\n'
                "echo ========================================================\r\n"
                "echo   FlowChip Studio - Local COMSOL Compute Relay\r\n"
                "echo ========================================================\r\n"
                f"echo Server  : {server_url}\r\n"
                f"echo WorkDir : {work_dir}\r\n"
                "echo.\r\n"
                f'"%~dp0FlowChipRelay.exe" --server "{server_url}" --token "{token}" --work-dir "{work_dir}"\r\n'
                "echo.\r\n"
                "echo [Exited with code %ERRORLEVEL%]\r\n"
                "pause\r\n"
            )
            readme_content = (
                "FlowChip Studio 本地 COMSOL 算力客户端使用说明\r\n"
                "================================================\r\n"
                "1. 请先将压缩包完整解压到纯英文路径（例如 C:\\FlowChipRelay），不要在压缩包内直接双击。\r\n"
                "2. 确保本机已安装 COMSOL Multiphysics。\r\n"
                "3. 双击运行 start.bat 即可自动连接服务器。\r\n"
                "4. 若 Windows 弹出 SmartScreen 提示“Windows 已保护你的电脑”，请点击【更多信息】->【仍要运行】。\r\n"
                f"5. 仿真求解产生的 solution.mph 与日志默认保存在 {work_dir} 目录下。\r\n"
                "6. 请勿将 start.bat 分享给他人（内含您的个人专属 Token）；如泄露请在网页端点击“吊销/重置 Token”。\r\n"
            )

            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as zf:
                zf.write(exe_path, arcname="FlowChipRelay.exe", compress_type=zipfile.ZIP_STORED)
                zf.writestr("start.bat", bat_content.encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
                zf.writestr("README.txt", readme_content.encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)

            return Response(
                content=buf.getvalue(),
                media_type="application/zip",
                headers={
                    "Content-Disposition": 'attachment; filename="FlowChip-COMSOL-Client.zip"',
                    "X-FlowChip-Token-Rotated": "1" if token_rotated else "0",
                    "Cache-Control": "no-store",
                },
            )

    # --- 面向本地 comsol_relay.py 的出站接口 ---
    @app.post("/api/compute/nodes/heartbeat")
    def compute_heartbeat(
        body: HeartbeatInput,
        compute_id: Annotated[ComputeIdentity, Depends(_compute_auth)],
    ):
        _ensure_compute_schema()
        ts = now()
        scoped_id = _scoped_node_id(compute_id, body.node_id)
        with db(write=True) as conn:
            conn.execute(
                """INSERT INTO compute_nodes(id, hostname, version, cpu_count, last_seen, owner)
                   VALUES(?, ?, ?, ?, ?, ?)
                   ON CONFLICT(id) DO UPDATE SET
                     hostname=excluded.hostname,
                     version=excluded.version,
                     cpu_count=excluded.cpu_count,
                     last_seen=excluded.last_seen,
                     owner=excluded.owner""",
                (scoped_id, body.hostname, body.version, body.cpu_count, ts, compute_id.owner),
            )
        return {"ok": True, "last_seen": ts}

    @app.get("/api/compute/nodes")
    def compute_nodes(compute_id: Annotated[ComputeIdentity, Depends(_compute_auth)]):
        _ensure_compute_schema()
        with db() as conn:
            if compute_id.is_global:
                rows = conn.execute(
                    "SELECT id, hostname, version, cpu_count, last_seen, owner FROM compute_nodes ORDER BY last_seen DESC"
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT id, hostname, version, cpu_count, last_seen, owner FROM compute_nodes WHERE owner=? ORDER BY last_seen DESC",
                    (compute_id.owner,),
                ).fetchall()
        return {"nodes": _filter_online_nodes(rows)}

    @app.post("/api/compute/tasks/claim")
    def claim_compute_task(
        body: ClaimInput,
        compute_id: Annotated[ComputeIdentity, Depends(_compute_auth)],
    ):
        _ensure_compute_schema()
        ts = now()
        scoped_id = _scoped_node_id(compute_id, body.node_id)
        with db(write=True) as conn:
            if compute_id.is_global:
                rows = conn.execute(
                    """SELECT ct.*, p.owner AS task_owner FROM compute_tasks ct
                                                                   LEFT JOIN jobs j ON j.id = ct.job_id
                                                                   LEFT JOIN projects p ON p.id = j.project_id
                                                                   LEFT JOIN runs r ON r.id = j.run_id
                       WHERE ct.status='queued'
                         AND (j.state IS NULL OR j.state NOT IN ('cancelled', 'failed', 'succeeded'))
                         AND (r.status IS NULL OR r.status NOT IN ('cancelled', 'failed', 'rejected'))
                       ORDER BY ct.created_at LIMIT 50""",
                ).fetchall()
            else:
                rows = conn.execute(
                    """SELECT ct.*, p.owner AS task_owner FROM compute_tasks ct
                                                                   JOIN jobs j ON j.id = ct.job_id
                                                                   JOIN projects p ON p.id = j.project_id
                                                                   LEFT JOIN runs r ON r.id = j.run_id
                       WHERE ct.status='queued'
                         AND p.owner = ?
                         AND j.state NOT IN ('cancelled', 'failed', 'succeeded')
                         AND (r.status IS NULL OR r.status NOT IN ('cancelled', 'failed', 'rejected'))
                       ORDER BY ct.created_at LIMIT 50""",
                    (compute_id.owner,),
                ).fetchall()

            online_personal_owners: set[str] = set()
            if compute_id.is_global and rows:
                node_rows = conn.execute(
                    """SELECT id, hostname, version, cpu_count, last_seen, owner
                       FROM compute_nodes
                       WHERE owner IS NOT NULL"""
                ).fetchall()
                for n in _filter_online_nodes(node_rows):
                    owner_val = n.get("owner") if isinstance(n, dict) else n["owner"]
                    if owner_val:
                        online_personal_owners.add(str(owner_val))

            row = None
            for candidate in rows:
                target_node = _extract_target_node(candidate["payload"])
                if not _node_can_claim_task(
                    compute_id=compute_id,
                    scoped_id=scoped_id,
                    target_node=target_node,
                    task_owner=candidate["task_owner"],
                    online_personal_owners=online_personal_owners,
                ):
                    continue
                cur = conn.execute(
                    """UPDATE compute_tasks
                       SET status='running', worker_node=?, claimed_at=?
                       WHERE id=? AND status='queued'""",
                    (scoped_id, ts, candidate["id"]),
                )
                if cur.rowcount == 1:
                    row = candidate
                    break

            if row is None:
                return Response(status_code=204)

        LOG.info(
            "Compute task claimed: task_id=%s job_id=%s node=%s owner=%s target=%s template=%s",
            row["id"],
            row["job_id"],
            scoped_id,
            compute_id.owner or "global",
            _extract_target_node(row["payload"]) or "auto",
            row["template_version"],
        )
        return {
            "task_id": row["id"],
            "job_id": row["job_id"],
            "template_version": row["template_version"],
            "payload": json.loads(row["payload"]),
        }

    @app.post("/api/compute/tasks/{task_id}/complete")
    def complete_compute_task(
        task_id: str,
        body: CompleteTaskInput,
        compute_id: Annotated[ComputeIdentity, Depends(_compute_auth)],
    ):
        _ensure_compute_schema()
        scoped_id = _scoped_node_id(compute_id, body.node_id)
        with db() as conn:
            row = conn.execute("SELECT * FROM compute_tasks WHERE id=?", (task_id,)).fetchone()
        if row is None:
            LOG.error("Complete rejected: task_id=%s not found (node=%s)", task_id, scoped_id)
            raise HTTPException(404, "Compute task not found")
        if row["status"] != "running":
            LOG.error(
                "Complete rejected: task_id=%s job_id=%s status=%s (expected running, node=%s)",
                task_id, row["job_id"], row["status"], scoped_id,
            )
            raise HTTPException(409, f"Compute task is not running (status={row['status']})")
        if row["worker_node"] != scoped_id:
            LOG.error(
                "Complete rejected: task_id=%s owned by %s, got %s",
                task_id, row["worker_node"], scoped_id,
            )
            raise HTTPException(403, "Task is owned by a different compute node")

        jobs_root = (root() / "jobs").resolve()
        job_dir = (jobs_root / row["job_id"]).resolve()
        if not job_dir.is_relative_to(jobs_root):
            LOG.error("Complete rejected: invalid job_dir for job_id=%s", row["job_id"])
            raise HTTPException(400, "Invalid job directory")

        if body.status == "succeeded":
            if not body.result:
                LOG.error("Complete rejected: task_id=%s job_id=%s missing result payload", task_id, row["job_id"])
                raise HTTPException(422, "Missing result payload for succeeded task")
            try:
                validated = validate_solver_result(body.result, row["template_version"])
                write_artifacts_b64(job_dir, body.artifacts_b64)
                missing = [
                    name for name in REQUIRED_RESULT_FILES
                    if not (job_dir / name).is_file() or (job_dir / name).stat().st_size <= 0
                ]
                if missing:
                    raise ValueError(f"Missing or empty result files: {', '.join(missing)}")
            except Exception as exc:
                LOG.exception(
                    "Compute task artifact/result validation failed: task_id=%s job_id=%s node=%s",
                    task_id, row["job_id"], scoped_id,
                )
                with db(write=True) as conn:
                    conn.execute(
                        "UPDATE compute_tasks SET status='failed', error=?, finished_at=? "
                        "WHERE id=? AND status='running' AND worker_node=?",
                        (f"Artifact validation failed: {exc}", now(), task_id, scoped_id),
                    )
                raise HTTPException(422, f"Invalid simulation artifacts: {exc}") from None
            with db(write=True) as conn:
                cur = conn.execute(
                    "UPDATE compute_tasks SET status='succeeded', result=?, finished_at=? "
                    "WHERE id=? AND status='running' AND worker_node=?",
                    (encode(validated), now(), task_id, scoped_id),
                )
                if cur.rowcount == 0:
                    raise HTTPException(409, "TASK_NO_LONGER_RUNNING")
            LOG.info(
                "Compute task succeeded: task_id=%s job_id=%s node=%s artifacts=%d",
                task_id, row["job_id"], scoped_id, len(body.artifacts_b64),
            )
            return {"ok": True, "status": "succeeded"}

        if "solver.log" in body.artifacts_b64:
            try:
                write_artifacts_b64(job_dir, {"solver.log": body.artifacts_b64["solver.log"]})
            except Exception:
                LOG.exception(
                    "Failed to persist solver.log for failed task_id=%s job_id=%s",
                    task_id, row["job_id"],
                )
        err_msg = body.error or "Remote COMSOL solver failed"
        LOG.error(
            "Compute task reported failed: task_id=%s job_id=%s node=%s has_solver_log=%s error=%s",
            task_id, row["job_id"], scoped_id, "solver.log" in body.artifacts_b64, err_msg,
        )
        with db(write=True) as conn:
            cur = conn.execute(
                "UPDATE compute_tasks SET status='failed', error=?, finished_at=? "
                "WHERE id=? AND status='running' AND worker_node=?",
                (err_msg, now(), task_id, scoped_id),
            )
            if cur.rowcount == 0:
                raise HTTPException(409, "TASK_NO_LONGER_RUNNING")
        return {"ok": True, "status": "failed"}