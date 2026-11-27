"""Outbound-only local COMSOL compute relay agent for FlowChip Studio.

Run this on your local Windows PC (where COMSOL is installed) when FlowChip
Studio is deployed on a remote cloud server. No public IP, port forwarding,
or SSH tunnel is required — all connections are outbound HTTPS to the server.

Usage:
  python -m engineering.comsol_relay --server https://your-server --token <FLOWCHIP_COMPUTE_TOKEN>
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import json
import logging
import os
import re
import shutil
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

import httpx
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from engineering.comsol_solver import detect_comsol

LOG = logging.getLogger("flowchip.comsol_relay")
_MAX_FAILURE_LOG_BYTES = 512 * 1024
_SAFE_ID_RE = re.compile(r"[^A-Za-z0-9._-]+")


def _configure_logging() -> None:
    try:
        from backend.logging_setup import setup_logging

        log_path = setup_logging("comsol-relay")
        LOG.info("COMSOL Relay logging initialized (log_file=%s)", log_path)
    except Exception:
        logging.basicConfig(
            level=logging.INFO,
            stream=sys.stderr,
            format="%(asctime)s | %(levelname)-7s | pid=%(process)d | %(name)s | %(message)s",
        )


def _format_exception(exc: BaseException) -> str:
    """Unwrap Python 3.11+ ExceptionGroup / TaskGroup so the real error message is reported."""
    leaves: list[BaseException] = []

    def _collect(err: BaseException) -> None:
        sub = getattr(err, "exceptions", None)
        if isinstance(sub, tuple) and sub:
            for child in sub:
                _collect(child)
        else:
            leaves.append(err)

    _collect(exc)
    if not leaves:
        return str(exc)
    parts: list[str] = []
    for leaf in leaves:
        msg = str(leaf).strip()
        parts.append(f"{type(leaf).__name__}: {msg}" if msg else type(leaf).__name__)
    return " | ".join(parts)


def _default_work_root() -> Path:
    env_dir = os.getenv("FLOWCHIP_RELAY_WORK_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    if os.name == "nt":
        return Path("C:/FlowChipWork")
    return Path(tempfile.gettempdir()) / "flowchip_work"


def _warn_if_risky_path(path: Path) -> None:
    path_str = str(path)
    if any(ord(ch) > 127 for ch in path_str) or " " in path_str:
        LOG.warning(
            "Work directory '%s' contains non-ASCII characters or spaces; "
            "COMSOL CLI on Windows may fail. Recommend using an ASCII path like C:\\FlowChipWork.",
            path_str,
        )


def _prepare_job_dir(work_root: Path, job_id: str) -> Path:
    root_resolved = work_root.resolve()
    safe_job = _SAFE_ID_RE.sub("_", str(job_id)).strip("._-") or "unknown"
    candidate = (root_resolved / f"job_{safe_job}").resolve()
    if candidate.parent != root_resolved:
        raise ValueError(f"Unsafe job work directory derived from job_id={job_id!r}")
    if candidate.exists():
        suffix = time.strftime("%Y%m%d_%H%M%S")
        candidate = (root_resolved / f"job_{safe_job}_{suffix}").resolve()
    candidate.mkdir(parents=True, exist_ok=True)
    return candidate


def _heartbeat_loop(
    *,
    base: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    interval: float,
    stop_event: threading.Event,
) -> None:
    """Continuously send node heartbeats in a background thread so long simulations never mark the node offline."""
    with httpx.Client(headers=headers, timeout=30.0) as hb_client:
        while not stop_event.is_set():
            try:
                hb = hb_client.post(f"{base}/api/compute/nodes/heartbeat", json=payload)
                hb.raise_for_status()
            except Exception as exc:
                LOG.warning("Heartbeat failed: %s", exc)
            if stop_event.wait(interval):
                break


def _encode_failure_solver_log(work_dir: Path) -> dict[str, str]:
    """Read and base64-encode solver.log on failure so the cloud server can persist and diagnose it."""
    log_path = work_dir / "solver.log"
    try:
        if log_path.is_symlink() or not log_path.is_file() or log_path.stat().st_size <= 0:
            return {}
        raw = log_path.read_bytes()
        if len(raw) > _MAX_FAILURE_LOG_BYTES:
            raw = raw[-_MAX_FAILURE_LOG_BYTES:]
        return {"solver.log": base64.b64encode(raw).decode("ascii")}
    except Exception:
        LOG.warning("Failed to read solver.log from %s", work_dir, exc_info=True)
        return {}


async def _run_local_mcp_simulation(
    payload: dict[str, Any],
    template_version: str,
    timeout: int,
    job_dir: str | None = None,
) -> dict[str, Any]:
    server = StdioServerParameters(
        command=sys.executable,
        args=["-m", "engineering.comsol_mcp"],
        env=dict(os.environ),
    )
    tool_args: dict[str, Any] = {
        "parameters": payload["parameters"],
        "ports": payload["ports"],
        "outline": payload.get("outline"),
        "geometry_dxf_b64": payload.get("geometry_dxf_b64"),
        "template_version": template_version,
        "include_artifacts": True,
    }
    if job_dir:
        tool_args["job_dir"] = job_dir

    async with asyncio.timeout(timeout + 60):
        async with stdio_client(server) as (read, write), ClientSession(read, write) as session:
            await session.initialize()
            res = await session.call_tool("run_comsol_simulation", tool_args)
            if res.isError:
                err_txt = getattr(res.content[0], "text", "COMSOL MCP error") if res.content else "COMSOL MCP error"
                raise RuntimeError(err_txt)
            if res.structuredContent:
                return dict(res.structuredContent)
            return json.loads(res.content[0].text)


def run_relay(
    *,
    server_url: str,
    token: str,
    node_id: str | None = None,
    work_dir: str | Path | None = None,
    cleanup_work_dir: bool = False,
    poll_interval: float = 3.0,
    heartbeat_interval: float = 30.0,
    timeout: int = 1800,
    once: bool = False,
) -> None:
    install = detect_comsol()
    if install is None:
        raise RuntimeError(
            "Local COMSOL installation not found. Set FLOWCHIP_COMSOL_ROOT or FLOWCHIP_COMSOL_BATCH."
        )

    work_root = Path(work_dir) if work_dir else _default_work_root()
    work_root.mkdir(parents=True, exist_ok=True)
    work_root = work_root.resolve()
    _warn_if_risky_path(work_root)

    base = server_url.rstrip("/")
    hostname = socket.gethostname()
    eff_node_id = node_id or f"comsol-{hostname}"
    headers = {"Authorization": f"Bearer {token}"}
    hb_payload = {
        "node_id": eff_node_id,
        "hostname": hostname,
        "version": install.version,
        "cpu_count": os.cpu_count() or 1,
    }

    LOG.info(
        "COMSOL Compute Relay starting | node=%s | comsol=%s | work_dir=%s | server=%s",
        eff_node_id,
        install.version,
        work_root,
        base,
    )

    stop_event = threading.Event()
    hb_thread = threading.Thread(
        target=_heartbeat_loop,
        kwargs={
            "base": base,
            "headers": headers,
            "payload": hb_payload,
            "interval": max(5.0, float(heartbeat_interval)),
            "stop_event": stop_event,
        },
        name="comsol-relay-heartbeat",
        daemon=True,
    )
    hb_thread.start()

    try:
        with httpx.Client(headers=headers, timeout=60.0) as client:
            while True:
                try:
                    resp = client.post(
                        f"{base}/api/compute/tasks/claim",
                        json={"node_id": eff_node_id},
                    )
                    if resp.status_code == 204:
                        if once:
                            return
                        time.sleep(poll_interval)
                        continue
                    resp.raise_for_status()
                    task = resp.json()
                except Exception as exc:
                    LOG.warning("Claim failed: %s", exc)
                    if once:
                        raise
                    time.sleep(max(poll_interval, 5.0))
                    continue

                task_id = task["task_id"]
                job_id = task["job_id"]
                template_version = task["template_version"]
                job_dir = _prepare_job_dir(work_root, job_id)
                LOG.info("Claimed simulation task %s (job %s, dir=%s)", task_id, job_id, job_dir)

                try:
                    output = asyncio.run(
                        _run_local_mcp_simulation(
                            task["payload"],
                            template_version,
                            timeout,
                            job_dir=str(job_dir),
                        )
                    )
                    complete_body: dict[str, Any] = {
                        "node_id": eff_node_id,
                        "status": "succeeded",
                        "result": output["result"],
                        "artifacts_b64": output.get("artifacts_b64") or {},
                    }
                    mph_path = job_dir / "solution.mph"
                    if mph_path.is_file():
                        LOG.info("Simulation task %s succeeded (local mph=%s), uploading artifacts...", task_id, mph_path)
                    else:
                        LOG.info("Simulation task %s succeeded, uploading artifacts...", task_id)
                except Exception as exc:
                    err_msg = _format_exception(exc)
                    LOG.exception("Simulation task %s failed: %s", task_id, err_msg)
                    failure_artifacts = _encode_failure_solver_log(job_dir)
                    complete_body = {
                        "node_id": eff_node_id,
                        "status": "failed",
                        "error": err_msg[:7500],
                        "artifacts_b64": failure_artifacts,
                    }
                    LOG.info(
                        "Uploading failure report for task %s (has_solver_log=%s)",
                        task_id,
                        "solver.log" in failure_artifacts,
                    )

                try:
                    done = client.post(
                        f"{base}/api/compute/tasks/{task_id}/complete",
                        json=complete_body,
                        timeout=300.0,
                    )
                    done.raise_for_status()
                    LOG.info("Reported completion for task %s (%s)", task_id, complete_body["status"])
                except Exception:
                    LOG.exception("Failed to report completion for task %s", task_id)
                    if once:
                        raise
                    time.sleep(max(poll_interval, 5.0))
                finally:
                    if cleanup_work_dir:
                        shutil.rmtree(job_dir, ignore_errors=True)
                    else:
                        LOG.info("Local simulation files kept at: %s", job_dir)

                if once:
                    return
    finally:
        stop_event.set()
        hb_thread.join(timeout=5.0)


def main() -> None:
    parser = argparse.ArgumentParser(description="FlowChip Local COMSOL Compute Relay")
    parser.add_argument(
        "--server",
        default=os.getenv("FLOWCHIP_REMOTE_SERVER", ""),
        help="Remote FlowChip server URL (e.g. https://api.flowchip.example)",
    )
    parser.add_argument(
        "--token",
        default=os.getenv("FLOWCHIP_COMPUTE_TOKEN", ""),
        help="Compute token configured on the remote server",
    )
    parser.add_argument("--node-id", default=os.getenv("FLOWCHIP_COMPUTE_NODE_ID", ""))
    parser.add_argument(
        "--work-dir",
        default=os.getenv("FLOWCHIP_RELAY_WORK_DIR", ""),
        help="Local ASCII working directory for COMSOL runs (Windows default: C:\\FlowChipWork)",
    )
    parser.add_argument(
        "--cleanup-work-dir",
        action="store_true",
        help="Remove per-job local directory after uploading results (default: keep local .mph and logs)",
    )
    parser.add_argument("--poll-interval", type=float, default=3.0)
    parser.add_argument("--heartbeat-interval", type=float, default=30.0)
    parser.add_argument("--timeout", type=int, default=int(os.getenv("FLOWCHIP_SOLVER_TIMEOUT", "1800")))
    args = parser.parse_args()

    _configure_logging()
    if not args.server or not args.token:
        raise SystemExit("Both --server (or FLOWCHIP_REMOTE_SERVER) and --token (or FLOWCHIP_COMPUTE_TOKEN) are required")
    run_relay(
        server_url=args.server,
        token=args.token,
        node_id=args.node_id or None,
        work_dir=args.work_dir or None,
        cleanup_work_dir=args.cleanup_work_dir,
        poll_interval=args.poll_interval,
        heartbeat_interval=args.heartbeat_interval,
        timeout=args.timeout,
    )


if __name__ == "__main__":
    main()