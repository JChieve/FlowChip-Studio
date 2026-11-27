"""COMSOL Multiphysics MCP server for FlowChip Studio.

Supports two transports:
  1. `stdio` (default): local integration with FlowChip worker or external MCP
     clients (Claude Desktop, Cursor, Antigravity, etc.).
  2. `http` (Streamable HTTP): remote compute over SSH reverse tunnel,
     Tailscale, FRP, or LAN with Bearer token authentication.

Usage:
  python -m engineering.comsol_mcp
  python -m engineering.comsol_mcp --transport http --host 127.0.0.1 --port 18766
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import logging
import os
import secrets
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from mcp.server.fastmcp import FastMCP

from engineering.comsol_solver import (
    DEFAULT_TEMPLATE_VERSION,
    OPTIONAL_RESULT_FILES,
    REQUIRED_RESULT_FILES,
    detect_comsol,
    run_comsol_job_dir,
)

LOG = logging.getLogger("flowchip.comsol_mcp")

mcp = FastMCP("flowchip-comsol")

# Serialize COMSOL solves by default to protect local license & RAM
_SOLVE_SEMAPHORE = threading.BoundedSemaphore(
    max(1, int(os.getenv("FLOWCHIP_COMSOL_MAX_CONCURRENCY", "1")))
)


def _configure_logging() -> None:
    try:
        from backend.logging_setup import setup_logging

        log_path = setup_logging("comsol-mcp")
        LOG.info("COMSOL MCP logging initialized (log_file=%s)", log_path)
    except Exception:
        # 独立环境兜底：强制输出到 stderr，避免破坏 stdio 传输协议
        logging.basicConfig(
            level=logging.INFO,
            stream=sys.stderr,
            format="%(asctime)s | %(levelname)-7s | pid=%(process)d | %(name)s | %(message)s",
        )


def _read_solver_log_tail(work_dir: Path, max_lines: int = 50, max_chars: int = 2500) -> str:
    log_path = work_dir / "solver.log"
    try:
        if log_path.is_symlink() or not log_path.is_file() or log_path.stat().st_size <= 0:
            return ""
        lines = [line.rstrip() for line in log_path.read_text("utf-8", errors="replace").splitlines() if line.strip()]
        return "\n".join(lines[-max_lines:])[-max_chars:]
    except Exception:
        return ""


@mcp.tool()
def comsol_status() -> dict[str, Any]:
    """Check whether local COMSOL Multiphysics is installed and ready to run simulations."""
    install = detect_comsol()
    return {
        "available": install is not None,
        "version": install.version if install else None,
        "root": str(install.root) if install else None,
        "batch_executable": str(install.batch_exe) if install else None,
        "hostname": socket.gethostname(),
        "cpu_count": os.cpu_count() or 1,
        "template_version": os.getenv("FLOWCHIP_SOLVER_TEMPLATE_VERSION", DEFAULT_TEMPLATE_VERSION),
    }


@mcp.tool()
def run_comsol_simulation(
    parameters: dict[str, Any],
    ports: list[dict[str, Any]],
    outline: list[list[float]] | None = None,
    geometry_dxf_b64: str | None = None,
    template_version: str = DEFAULT_TEMPLATE_VERSION,
    job_dir: str | None = None,
    include_artifacts: bool = True,
    include_mph: bool | None = None,
    mesh_level: int | None = None,
    enable_mesh_check: bool | None = None,
) -> dict[str, Any]:
    """Run a 2D/3D laminar-flow COMSOL simulation from FlowChip design inputs.

    Works both locally (when `job_dir` points to a local job folder) and remotely
    over Streamable HTTP (self-contained inputs + base64-encoded output artifacts).
    """
    dim = str((parameters.get("simulation") or {}).get("dimension", "2D"))
    eff_include_mph = (
        include_mph
        if include_mph is not None
        else os.getenv("FLOWCHIP_UPLOAD_MPH", "0").strip().lower() in {"1", "true", "yes"}
    )
    start = time.monotonic()
    LOG.info(
        "run_comsol_simulation queued (dim=%s, template=%s, has_job_dir=%s, include_artifacts=%s, include_mph=%s)",
        dim, template_version, bool(job_dir), include_artifacts, eff_include_mph,
    )

    def _execute(work_dir: Path) -> dict[str, Any]:
        try:
            _prepare_inputs(work_dir, parameters, ports, outline, geometry_dxf_b64)
            result = run_comsol_job_dir(
                work_dir,
                template_version=template_version,
                mesh_level=mesh_level,
                enable_mesh_check=enable_mesh_check,
            )
            payload: dict[str, Any] = {"result": result}
            if job_dir:
                payload["job_dir"] = str(work_dir)
            if include_artifacts:
                payload["artifacts_b64"] = _encode_artifacts(work_dir, include_mph=eff_include_mph)
            elif not job_dir:
                payload["artifacts_b64"] = {}
            LOG.info(
                "run_comsol_simulation succeeded (dim=%s, elapsed=%.1fs, work_dir=%s)",
                dim, time.monotonic() - start, work_dir,
            )
            return payload
        except Exception:
            LOG.exception(
                "run_comsol_simulation failed (dim=%s, elapsed=%.1fs, work_dir=%s)",
                dim, time.monotonic() - start, work_dir,
            )
            tail = _read_solver_log_tail(work_dir)
            if tail:
                LOG.error("COMSOL solver.log tail (work_dir=%s):\n%s", work_dir, tail)
            raise

    with _SOLVE_SEMAPHORE:
        if job_dir:
            work_dir = Path(job_dir).resolve()
            work_dir.mkdir(parents=True, exist_ok=True)
            return _execute(work_dir)

        with tempfile.TemporaryDirectory(prefix="flowchip_comsol_") as tmp:
            return _execute(Path(tmp))


@mcp.tool()
def run_comsol_job(
    job_id: str,
    template_version: str = DEFAULT_TEMPLATE_VERSION,
) -> dict[str, Any]:
    """Run COMSOL simulation for an approved local FlowChip job directory."""
    from backend.storage import db, root

    with db() as conn:
        row = conn.execute(
            "SELECT state, stage FROM jobs WHERE id=?",
            (job_id,),
        ).fetchone()
    if not row or row["state"] != "running" or row["stage"] != "submit_simulation":
        LOG.error("run_comsol_job rejected: job_id=%s is not an active approved simulation job", job_id)
        raise ValueError("No active approved simulation job")

    directory = root() / "jobs" / job_id
    start = time.monotonic()
    with _SOLVE_SEMAPHORE:
        try:
            result = run_comsol_job_dir(directory, template_version=template_version)
            LOG.info("run_comsol_job succeeded (job_id=%s, elapsed=%.1fs)", job_id, time.monotonic() - start)
            return {"job_id": job_id, "result": result}
        except Exception:
            LOG.exception("run_comsol_job failed (job_id=%s, elapsed=%.1fs)", job_id, time.monotonic() - start)
            tail = _read_solver_log_tail(directory)
            if tail:
                LOG.error("COMSOL solver.log tail (job_id=%s):\n%s", job_id, tail)
            raise


def _prepare_inputs(
    work_dir: Path,
    parameters: dict[str, Any],
    ports: list[dict[str, Any]],
    outline: list[list[float]] | None,
    geometry_dxf_b64: str | None,
) -> None:
    if not (work_dir / "parameters.json").is_file():
        (work_dir / "parameters.json").write_text(
            json.dumps(parameters, ensure_ascii=False), encoding="utf-8"
        )
    if not (work_dir / "ports.json").is_file():
        (work_dir / "ports.json").write_text(
            json.dumps({"unit": "um", "ports": ports}, ensure_ascii=False), encoding="utf-8"
        )
    if outline and not (work_dir / "preview.json").is_file():
        (work_dir / "preview.json").write_text(
            json.dumps({"unit": "um", "outline": outline, "ports": ports}, ensure_ascii=False),
            encoding="utf-8",
        )
    if geometry_dxf_b64 and not (work_dir / "geometry.dxf").is_file():
        (work_dir / "geometry.dxf").write_bytes(base64.b64decode(geometry_dxf_b64))


def _encode_artifacts(work_dir: Path, *, include_mph: bool = False) -> dict[str, str]:
    encoded: dict[str, str] = {}
    for name in (*REQUIRED_RESULT_FILES, *OPTIONAL_RESULT_FILES):
        if name == "solution.mph" and not include_mph:
            continue
        path = work_dir / name
        if path.is_file() and path.stat().st_size > 0:
            encoded[name] = base64.b64encode(path.read_bytes()).decode("ascii")
    return encoded


def create_http_app(token: str | None = None):
    """Build an ASGI Streamable HTTP app with optional Bearer token auth and /healthz."""
    inner_app = mcp.streamable_http_app()
    expected_token = (token or os.getenv("FLOWCHIP_COMSOL_MCP_TOKEN", "")).strip()
    expected_digest = hashlib.sha256(expected_token.encode()).digest() if expected_token else None

    async def app(scope, receive, send):
        if scope["type"] == "http" and scope.get("path") == "/healthz":
            body = json.dumps(comsol_status(), ensure_ascii=False).encode("utf-8")
            await send({
                "type": "http.response.start",
                "status": 200,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode("ascii")),
                ],
            })
            await send({"type": "http.response.body", "body": body})
            return

        if scope["type"] == "http" and expected_digest is not None:
            headers = {k.lower(): v for k, v in scope.get("headers", [])}
            auth = headers.get(b"authorization", b"").decode("latin-1").strip()
            provided = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
            provided_digest = hashlib.sha256(provided.encode()).digest()
            if not provided or not secrets.compare_digest(expected_digest, provided_digest):
                LOG.error("Unauthorized COMSOL MCP HTTP request: path=%s", scope.get("path"))
                body = b'{"detail":"Unauthorized COMSOL MCP request"}'
                await send({
                    "type": "http.response.start",
                    "status": 401,
                    "headers": [
                        (b"content-type", b"application/json"),
                        (b"www-authenticate", b"Bearer"),
                        (b"content-length", str(len(body)).encode("ascii")),
                    ],
                })
                await send({"type": "http.response.body", "body": body})
                return

        try:
            await inner_app(scope, receive, send)
        except Exception:
            LOG.exception("Unhandled exception in COMSOL MCP HTTP app (path=%s)", scope.get("path"))
            raise

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="FlowChip COMSOL MCP Server")
    parser.add_argument("--transport", choices=("stdio", "http"), default="stdio")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18766)
    parser.add_argument("--token", default="", help="Bearer token for HTTP transport (or FLOWCHIP_COMSOL_MCP_TOKEN)")
    args = parser.parse_args()

    _configure_logging()
    if args.transport == "stdio":
        mcp.run(transport="stdio")
        return

    import uvicorn

    token = args.token.strip() or os.getenv("FLOWCHIP_COMSOL_MCP_TOKEN", "").strip()
    if not token and args.host not in {"127.0.0.1", "localhost", "::1"}:
        raise SystemExit(
            "Refusing to bind non-loopback host without --token or FLOWCHIP_COMSOL_MCP_TOKEN"
        )
    LOG.info("Starting COMSOL MCP HTTP server on http://%s:%d/mcp", args.host, args.port)
    uvicorn.run(create_http_app(token), host=args.host, port=args.port)


if __name__ == "__main__":
    main()