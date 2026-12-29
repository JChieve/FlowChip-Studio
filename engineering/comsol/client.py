"""Unified COMSOL solver client for FlowChip worker.

Supports four execution modes in priority order:
  1. Remote COMSOL MCP over Streamable HTTP (`FLOWCHIP_COMSOL_MCP_URL`)
  2. Remote Pull-based Compute Relay (`FLOWCHIP_COMSOL_MODE=relay`)
  3. Local COMSOL MCP over stdio (`FLOWCHIP_COMSOL_MODE=local`, `FLOWCHIP_COMSOL_ROOT`, or `FLOWCHIP_COMSOL_BATCH`)
  4. Legacy local executable (`FLOWCHIP_SOLVER_EXECUTABLE` + `FLOWCHIP_SOLVER_TEMPLATE_VERSION`)
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from engineering.comsol.solver import (
    DEFAULT_TEMPLATE_VERSION,
    OPTIONAL_RESULT_FILES,
    REQUIRED_RESULT_FILES,
    detect_comsol,
    validate_solver_result,
)

LOG = logging.getLogger("flowchip.comsol_client")
RELAY_HEARTBEAT_TTL_SECONDS = 90


def active_solver_mode() -> str | None:
    """Return the configured solver mode: 'mcp_http' | 'relay' | 'mcp_local' | 'executable' | None."""
    if os.getenv("FLOWCHIP_COMSOL_MCP_URL", "").strip():
        return "mcp_http"
    mode = os.getenv("FLOWCHIP_COMSOL_MODE", "").strip().lower()
    if mode == "relay":
        return "relay"
    if mode == "local" or os.getenv("FLOWCHIP_COMSOL_ROOT", "").strip() or os.getenv("FLOWCHIP_COMSOL_BATCH", "").strip():
        return "mcp_local"
    if os.getenv("FLOWCHIP_SOLVER_EXECUTABLE", "").strip() and os.getenv("FLOWCHIP_SOLVER_TEMPLATE_VERSION", "").strip():
        return "executable"
    return None


def effective_template_version() -> str:
    return os.getenv("FLOWCHIP_SOLVER_TEMPLATE_VERSION", "").strip() or DEFAULT_TEMPLATE_VERSION


def solver_capabilities(conn=None, identity: str | None = None) -> dict[str, Any]:
    """Return capability metadata for `/api/capabilities`."""
    mode = active_solver_mode()
    info: dict[str, Any] = {
        "solver_configured": mode is not None,
        "solver_mode": mode,
        "template_version": effective_template_version() if mode else None,
        "compute_nodes_online": 0,
    }
    if mode == "relay" and conn is not None:
        cols = {
            r["name"]
            for r in conn.execute("PRAGMA table_info(compute_nodes)").fetchall()
        }
        if identity and "owner" in cols:
            rows = conn.execute(
                "SELECT id, hostname, version, cpu_count, last_seen FROM compute_nodes WHERE owner=? OR owner IS NULL",
                (identity,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT id, hostname, version, cpu_count, last_seen FROM compute_nodes"
            ).fetchall()
        online = _filter_online_nodes(rows)
        info["compute_nodes_online"] = len(online)
    elif mode == "mcp_local":
        install = detect_comsol()
        info["comsol_detected"] = install is not None
        if install:
            info["comsol_version"] = install.version
    return info


def _filter_online_nodes(rows) -> list[dict[str, Any]]:
    cutoff = datetime.now(timezone.utc).timestamp() - RELAY_HEARTBEAT_TTL_SECONDS
    online: list[dict[str, Any]] = []
    for row in rows:
        try:
            ts = datetime.fromisoformat(row["last_seen"]).timestamp()
        except Exception:
            continue
        if ts >= cutoff:
            online.append(dict(row))
    return online


def _read_job_inputs(directory: Path) -> dict[str, Any]:
    parameters = json.loads((directory / "parameters.json").read_text("utf-8"))
    ports_raw = json.loads((directory / "ports.json").read_text("utf-8"))
    ports = ports_raw["ports"] if isinstance(ports_raw, dict) else ports_raw
    outline = None
    preview_path = directory / "preview.json"
    if preview_path.is_file():
        outline = json.loads(preview_path.read_text("utf-8")).get("outline")
    dxf_b64 = None
    dxf_path = directory / "geometry.dxf"
    if dxf_path.is_file():
        dxf_b64 = base64.b64encode(dxf_path.read_bytes()).decode("ascii")
    return {
        "parameters": parameters,
        "ports": ports,
        "outline": outline,
        "geometry_dxf_b64": dxf_b64,
    }


def write_artifacts_b64(directory: Path, artifacts_b64: dict[str, str]) -> None:
    """Safely write base64-encoded COMSOL output artifacts into `directory`."""
    directory = directory.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    allowed = set(REQUIRED_RESULT_FILES) | set(OPTIONAL_RESULT_FILES)
    for name, b64_data in artifacts_b64.items():
        if name not in allowed:
            LOG.warning("Skipping unrecognized artifact '%s' for dir=%s", name, directory)
            continue
        target = (directory / name).resolve()
        if target.parent != directory:
            LOG.error("Blocked unsafe artifact path '%s' for dir=%s", name, directory)
            raise ValueError(f"Unsafe artifact path: {name}")
        target.write_bytes(base64.b64decode(b64_data))


def _extract_mcp_payload(call_result) -> dict[str, Any]:
    if call_result.isError:
        text = ""
        if call_result.content:
            text = getattr(call_result.content[0], "text", "") or str(call_result.content[0])
        LOG.error("COMSOL MCP returned error: %s", text)
        raise RuntimeError(f"COMSOL MCP tool error: {text}")
    if call_result.structuredContent:
        return dict(call_result.structuredContent)
    if call_result.content:
        text = getattr(call_result.content[0], "text", "")
        if text:
            return json.loads(text)
    LOG.error("Empty response from COMSOL MCP server")
    raise RuntimeError("Empty response from COMSOL MCP server")


async def _call_local_mcp(directory: Path, template_version: str, timeout: int) -> dict[str, Any]:
    inputs = _read_job_inputs(directory)
    mcp_args = (
        ["--internal-comsol-mcp"]
        if getattr(sys, "frozen", False)
        else ["-m", "engineering.comsol.mcp_server"]
    )
    data_dir = os.getenv("FLOWCHIP_DATA") or str(directory.resolve().parent.parent)
    server = StdioServerParameters(
        command=sys.executable,
        args=mcp_args,
        env={**os.environ, "FLOWCHIP_DATA": data_dir},
    )
    async with asyncio.timeout(timeout + 60):
        async with stdio_client(server) as (read, write), ClientSession(read, write) as session:
            await session.initialize()
            res = await session.call_tool(
                "run_comsol_simulation",
                {
                    "parameters": inputs["parameters"],
                    "ports": inputs["ports"],
                    "outline": inputs["outline"],
                    "geometry_dxf_b64": inputs["geometry_dxf_b64"],
                    "template_version": template_version,
                    "job_dir": str(directory.resolve()),
                    "include_artifacts": False,
                },
            )
    payload = _extract_mcp_payload(res)
    return validate_solver_result(payload["result"], template_version)


async def _call_http_mcp(
    directory: Path,
    template_version: str,
    url: str,
    token: str,
    timeout: int,
) -> dict[str, Any]:
    from mcp.client.streamable_http import streamablehttp_client

    inputs = _read_job_inputs(directory)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    async with asyncio.timeout(timeout + 120):
        async with streamablehttp_client(
            url,
            headers=headers,
            timeout=60,
            sse_read_timeout=timeout + 60,
        ) as (read, write, _get_session_id):
            async with ClientSession(read, write) as session:
                await session.initialize()
                res = await session.call_tool(
                    "run_comsol_simulation",
                    {
                        "parameters": inputs["parameters"],
                        "ports": inputs["ports"],
                        "outline": inputs["outline"],
                        "geometry_dxf_b64": inputs["geometry_dxf_b64"],
                        "template_version": template_version,
                        "include_artifacts": True,
                    },
                )
    payload = _extract_mcp_payload(res)
    artifacts_b64 = payload.get("artifacts_b64") or {}
    write_artifacts_b64(directory, artifacts_b64)
    return validate_solver_result(payload["result"], template_version)


def _solve_via_relay(job_id: str, directory: Path, template_version: str, timeout: int) -> dict[str, Any]:
    from backend.compute_relay import solve_via_relay

    return solve_via_relay(
        job_id,
        directory,
        template_version,
        timeout,
        inputs=_read_job_inputs(directory),
        write_artifacts_fn=write_artifacts_b64,
    )


def _unwrap_exc(exc: BaseException) -> BaseException:
    while isinstance(exc, BaseExceptionGroup) and exc.exceptions:
        exc = exc.exceptions[0]
    return exc


def solve_with_comsol(job_id: str, directory: Path, template_version: str) -> dict[str, Any]:
    """Dispatch simulation to the configured COMSOL MCP or Remote Compute Relay backend."""
    mode = active_solver_mode()
    timeout = int((os.getenv("FLOWCHIP_SOLVER_TIMEOUT") or "").strip() or "1800")
    LOG.info("Dispatching COMSOL solve: job_id=%s mode=%s timeout=%ss", job_id, mode, timeout)

    if mode == "mcp_http":
        url = os.environ["FLOWCHIP_COMSOL_MCP_URL"].strip()
        token = os.getenv("FLOWCHIP_COMSOL_MCP_TOKEN", "").strip()
        try:
            return asyncio.run(_call_http_mcp(directory, template_version, url, token, timeout))
        except BaseException as exc:
            leaf = _unwrap_exc(exc)
            if isinstance(leaf, TimeoutError):
                LOG.error("HTTP MCP timed out after %ss: job_id=%s url=%s", timeout, job_id, url)
                raise subprocess.TimeoutExpired(cmd=url, timeout=timeout) from leaf
            if leaf is not exc:
                raise leaf from exc
            raise

    if mode == "relay":
        return _solve_via_relay(job_id, directory, template_version, timeout)

    if mode == "mcp_local":
        try:
            return asyncio.run(_call_local_mcp(directory, template_version, timeout))
        except BaseException as exc:
            leaf = _unwrap_exc(exc)
            if isinstance(leaf, TimeoutError):
                LOG.error("Local MCP timed out after %ss: job_id=%s", timeout, job_id)
                raise subprocess.TimeoutExpired(cmd="engineering.comsol.mcp_server", timeout=timeout) from leaf
            if leaf is not exc:
                raise leaf from exc
            raise

    LOG.error("Solver dispatch aborted: no COMSOL mode configured (job_id=%s)", job_id)
    raise RuntimeError("SOLVER_NOT_CONFIGURED")