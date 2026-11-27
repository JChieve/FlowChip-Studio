"""Outbound-only local COMSOL compute relay agent for FlowChip Studio.

Run this on your local Windows PC (where COMSOL is installed) when FlowChip
Studio is deployed on a remote cloud server. No public IP, port forwarding,
or SSH tunnel is required — all connections are outbound HTTPS to the server.

Usage:
  python -m engineering.comsol_relay --server https://your-server --token <FLOWCHIP_COMPUTE_TOKEN>
  FlowChipRelay.exe --server https://your-server --token <FLOWCHIP_COMPUTE_TOKEN>
"""
from __future__ import annotations

import argparse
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

from engineering.comsol_solver import (
    OPTIONAL_RESULT_FILES,
    REQUIRED_RESULT_FILES,
    detect_comsol,
    run_comsol_job_dir,
)

LOG = logging.getLogger("flowchip.comsol_relay")
_MAX_FAILURE_LOG_BYTES = 512 * 1024
_SAFE_ID_RE = re.compile(r"[^A-Za-z0-9._-]+")


def _configure_logging() -> None:
    fmt = "%(asctime)s | %(levelname)-7s | %(name)s | %(message)s"
    if not getattr(sys, "frozen", False):
        try:
            from backend.logging_setup import setup_logging

            log_path = setup_logging("comsol-relay")
            root_logger = logging.getLogger()
            if not any(isinstance(h, logging.StreamHandler) for h in root_logger.handlers):
                sh = logging.StreamHandler(sys.stdout)
                sh.setFormatter(logging.Formatter(fmt))
                root_logger.addHandler(sh)
            LOG.info("COMSOL Relay logging initialized (log_file=%s)", log_path)
            return
        except Exception:
            pass

    logging.basicConfig(
        level=logging.INFO,
        stream=sys.stdout,
        format=fmt,
        force=True,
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


def _prepare_inputs(work_dir: Path, payload: dict[str, Any]) -> None:
    parameters = payload["parameters"]
    ports = payload["ports"]
    outline = payload.get("outline")
    geometry_dxf_b64 = payload.get("geometry_dxf_b64")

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


def _run_local_simulation(
    payload: dict[str, Any],
    template_version: str,
    timeout: int,
    job_dir: Path,
) -> dict[str, Any]:
    include_mph = os.getenv("FLOWCHIP_UPLOAD_MPH", "0").strip().lower() in {"1", "true", "yes"}
    _prepare_inputs(job_dir, payload)
    result = run_comsol_job_dir(
        job_dir,
        template_version=template_version,
        timeout=timeout,
    )
    return {
        "result": result,
        "artifacts_b64": _encode_artifacts(job_dir, include_mph=include_mph),
    }


def _heartbeat_loop(
    *,
    base: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    interval: float,
    verify_ssl: bool,
    stop_event: threading.Event,
) -> None:
    """Continuously send node heartbeats in a background thread so long simulations never mark the node offline."""
    connected_once = False
    with httpx.Client(headers=headers, timeout=30.0, verify=verify_ssl) as hb_client:
        while not stop_event.is_set():
            try:
                hb = hb_client.post(f"{base}/api/compute/nodes/heartbeat", json=payload)
                hb.raise_for_status()
                if not connected_once:
                    connected_once = True
                    LOG.info("Connected to server successfully. Waiting for simulation tasks...")
            except Exception as exc:
                LOG.warning("Heartbeat failed: %s", exc)
            if stop_event.wait(interval):
                break


def _saved_comsol_path_file() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent / "comsol_path.txt"
    return Path.cwd() / "comsol_path.txt"


def _extract_install_dir() -> Path:
    """获取客户端解压目录（打包后为 FlowChipRelay.exe 所在目录）。"""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path.cwd().resolve()


def _choose_work_dir_dialog(fallback_dir: Path) -> Path:
    """启动后先给提示，再弹出系统文件夹选择框；默认定位到解压目录。"""
    extract_dir = _extract_install_dir()
    cfg_file = extract_dir / "work_dir.txt"

    initial = extract_dir
    if cfg_file.is_file():
        saved = cfg_file.read_text(encoding="utf-8", errors="ignore").strip().strip('"')
        if saved:
            initial = Path(saved)
    elif fallback_dir:
        initial = Path(fallback_dir)

    try:
        initial.mkdir(parents=True, exist_ok=True)
    except OSError:
        initial = extract_dir

    print("\n[提示] 即将弹出文件夹选择窗口，用于存放 COMSOL 仿真临时文件与计算结果。")
    print(f"[提示] 默认定位在解压目录（{initial}），直接点“选择文件夹”确认即可，也可切换到其他目录。")

    if sys.stdin and sys.stdin.isatty():
        try:
            import tkinter as tk
            from tkinter import filedialog

            root = tk.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            selected = filedialog.askdirectory(
                title="选择 FlowChip COMSOL 工作目录（默认解压目录）",
                initialdir=str(initial),
                mustexist=False,
            )
            root.destroy()

            if selected:
                chosen = Path(selected).resolve()
                chosen.mkdir(parents=True, exist_ok=True)
                try:
                    cfg_file.write_text(str(chosen), encoding="utf-8")
                except OSError:
                    pass
                print(f"[已选定工作目录] {chosen}\n")
                return chosen
        except Exception as exc:
            LOG.warning("Folder dialog unavailable, using %s: %s", initial, exc)

    initial.mkdir(parents=True, exist_ok=True)
    print(f"[使用默认工作目录] {initial}\n")
    return initial


def _ensure_comsol_install():
    # 1. 先尝试直接自动探测
    install = detect_comsol()
    if install is not None:
        return install

    # 2. 尝试读取上次手动保存过的路径
    cfg_file = _saved_comsol_path_file()
    if cfg_file.is_file():
        saved = cfg_file.read_text(encoding="utf-8", errors="ignore").strip().strip('"')
        if saved:
            os.environ["FLOWCHIP_COMSOL_BATCH"] = saved
            install = detect_comsol()
            if install is not None:
                LOG.info("Loaded saved COMSOL path from %s", cfg_file)
                return install

    # 3. 交互式引导用户输入或拖入路径（仅在有控制台窗口时触发）
    if sys.stdin and sys.stdin.isatty():
        print("\n[提示] 未能自动检测到本机的 COMSOL Multiphysics 安装目录。")
        print("请粘贴 COMSOL 安装目录（或 comsol.exe / comsolbatch.exe 路径），")
        print("也可以直接把 COMSOL 文件夹或程序拖进此窗口后按回车（直接回车退出）：")
        while True:
            try:
                raw = input("> ").strip().strip('"').strip("'")
            except EOFError:
                break
            if not raw:
                break
            os.environ["FLOWCHIP_COMSOL_BATCH"] = raw
            os.environ["FLOWCHIP_COMSOL_ROOT"] = raw
            install = detect_comsol()
            if install is not None:
                os.environ["FLOWCHIP_COMSOL_BATCH"] = str(install.batch_exe)
                try:
                    cfg_file.write_text(str(install.batch_exe), encoding="utf-8")
                    print(f"[成功] 已识别 {install.version}，路径已保存到 {cfg_file.name}。\n")
                except OSError:
                    print(f"[成功] 已识别 {install.version}。\n")
                return install
            print("[未识别] 该路径下未找到 comsolbatch.exe 与 comsolcompile.exe，请重新输入（直接回车退出）：")

    raise RuntimeError(
        "Local COMSOL installation not found. Set FLOWCHIP_COMSOL_ROOT or FLOWCHIP_COMSOL_BATCH."
    )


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
    verify_ssl: bool = True,
    once: bool = False,
    prompt_work_dir: bool = True,
) -> None:
    base_dir = Path(work_dir) if work_dir else _default_work_root()
    if prompt_work_dir and not once:
        work_root = _choose_work_dir_dialog(base_dir)
    else:
        work_root = base_dir
        work_root.mkdir(parents=True, exist_ok=True)
    work_root = work_root.resolve()
    _warn_if_risky_path(work_root)

    install = _ensure_comsol_install()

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
            "verify_ssl": verify_ssl,
            "stop_event": stop_event,
        },
        name="comsol-relay-heartbeat",
        daemon=True,
    )
    hb_thread.start()

    try:
        with httpx.Client(headers=headers, timeout=60.0, verify=verify_ssl) as client:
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
                    output = _run_local_simulation(
                        task["payload"],
                        template_version,
                        timeout,
                        job_dir=job_dir,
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
    parser.add_argument(
        "--insecure",
        action="store_true",
        help="Disable TLS certificate verification (only for self-signed test servers)",
    )
    args = parser.parse_args()

    _configure_logging()
    if not args.server or not args.token:
        raise SystemExit("Both --server (or FLOWCHIP_REMOTE_SERVER) and --token (or FLOWCHIP_COMPUTE_TOKEN) are required")
    try:
        run_relay(
            server_url=args.server,
            token=args.token,
            node_id=args.node_id or None,
            work_dir=args.work_dir or None,
            cleanup_work_dir=args.cleanup_work_dir,
            poll_interval=args.poll_interval,
            heartbeat_interval=args.heartbeat_interval,
            timeout=args.timeout,
            verify_ssl=not args.insecure,
        )
    except KeyboardInterrupt:
        LOG.info("COMSOL Compute Relay stopped by user.")


if __name__ == "__main__":
    main()