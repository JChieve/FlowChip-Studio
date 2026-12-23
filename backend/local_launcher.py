"""Unified Local Agent launcher for FlowChip Studio.

Starts the FastAPI server (bound strictly to 127.0.0.1) together with the
background runs/jobs workers in a single command. All projects, CAD files,
simulations, and encrypted API keys remain 100% on the user's computer.

Usage:
    python -m backend.local_launcher
    python -m backend.local_launcher --port 18765 --no-browser
"""
from __future__ import annotations

import argparse
import multiprocessing
import os
import signal
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path


def _is_writable_dir(path: Path) -> bool:
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / f".write_test_{os.getpid()}"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return True
    except OSError:
        return False


def _default_data_dir() -> Path:
    env_dir = os.getenv("FLOWCHIP_DATA", "").strip()
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    if getattr(sys, "frozen", False):
        portable_dir = (Path(sys.executable).resolve().parent / "FlowChipData").resolve()
        if _is_writable_dir(portable_dir):
            return portable_dir
        fallback = (Path.home() / ".flowchip-studio").resolve()
        print(
            f"  [WARN] 程序所在目录无写入权限 ({portable_dir})，已自动回退至默认目录: {fallback}",
            flush=True,
        )
        return fallback
    return (Path.home() / ".flowchip-studio").resolve()


def _detect_local_comsol() -> str | None:
    try:
        from engineering.comsol.solver import detect_comsol

        found = detect_comsol()
        if found is not None:
            return f"{found.version} ({found.root})"
    except Exception:
        pass
    return None


def _wait_and_open_browser(url: str, open_browser: bool) -> None:
    health_url = f"{url}/healthz"
    for _ in range(60):
        try:
            with urllib.request.urlopen(health_url, timeout=1.5) as resp:
                if resp.status == 200:
                    break
        except Exception:
            time.sleep(0.35)
    else:
        return

    print(f"\n  [OK] FlowChip Local Agent 已就绪！")
    print(f"  本地工作台地址: {url}/#/workbench")
    print(f"  本地首页地址:   {url}/")
    print(f"  (按 Ctrl+C 停止服务)\n", flush=True)
    if open_browser:
        try:
            webbrowser.open(f"{url}/#/workbench")
        except Exception:
            pass


def main() -> int:
    multiprocessing.freeze_support()

    # Internal child-process dispatch for PyInstaller frozen executable
    if len(sys.argv) >= 2 and sys.argv[1] == "--internal-worker":
        from backend.worker import main as worker_main

        worker_main(sys.argv[2:])
        return 0
    if len(sys.argv) >= 2 and sys.argv[1] == "--internal-cad-mcp":
        from engineering.cad.mcp_server import mcp

        mcp.run(transport="stdio")
        return 0
    if len(sys.argv) >= 2 and sys.argv[1] == "--internal-comsol-mcp":
        from engineering.comsol.mcp_server import _configure_logging, mcp as comsol_mcp

        _configure_logging()
        comsol_mcp.run(transport="stdio")
        return 0

    parser = argparse.ArgumentParser(description="FlowChip Studio Local Agent Launcher")
    parser.add_argument("--stdio", action="store_true")
    parser.add_argument("--check-agent", action="store_true", help="Verify the bundled Pi runtime offline")
    parser.add_argument("--port", type=int, default=int(os.getenv("FLOWCHIP_PORT", "18765")))
    parser.add_argument("--data-dir", type=str, default="")
    parser.add_argument("--no-browser", action="store_true", help="Do not open the browser automatically")
    args = parser.parse_args()
    if args.check_agent:
        from backend.pi_runtime import check_runtime

        check_runtime()
        print("Pi runtime OK")
        return 0

    if args.stdio:
        wire = sys.stdout.buffer
        sys.stdout = sys.stderr
    data_dir = Path(args.data_dir).expanduser().resolve() if args.data_dir else _default_data_dir()
    log_dir = data_dir / "logs"
    data_dir.mkdir(parents=True, exist_ok=True)
    log_dir.mkdir(parents=True, exist_ok=True)

    env = os.environ.copy()
    env["FLOWCHIP_LOCAL_MODE"] = "1"
    env["FLOWCHIP_DATA"] = str(data_dir)
    env["FLOWCHIP_LOG_DIR"] = str(log_dir)
    env["FLOWCHIP_PORT"] = str(args.port)

    from filelock import FileLock
    launcher_lock = FileLock(str(data_dir / "desktop.lock"), timeout=0)
    launcher_lock.acquire()
    for mode in ("runs", "jobs"):
        with FileLock(str(data_dir / f"worker-{mode}.lock"), timeout=0):
            pass

    # Auto-enable local COMSOL if installed on this machine and not overridden
    comsol_info = _detect_local_comsol()
    if comsol_info and not env.get("FLOWCHIP_COMSOL_MODE"):
        env["FLOWCHIP_COMSOL_MODE"] = "local"

    # Also apply to current process for uvicorn
    os.environ.update({
        "FLOWCHIP_LOCAL_MODE": "1",
        "FLOWCHIP_DATA": str(data_dir),
        "FLOWCHIP_LOG_DIR": str(log_dir),
        "FLOWCHIP_PORT": str(args.port),
    })
    if comsol_info and not os.environ.get("FLOWCHIP_COMSOL_MODE"):
        os.environ["FLOWCHIP_COMSOL_MODE"] = "local"

    base_url = f"http://127.0.0.1:{args.port}"
    print("=" * 62)
    print("  FlowChip Studio — Local Agent (本机私有运行模式)")
    print("=" * 62)
    print(f"  数据目录:   {data_dir}")
    print("  本地通信:   stdio" if args.stdio else f"  监听地址:   {base_url} (仅本机可访问)")
    print(f"  COMSOL:     {comsol_info or '未检测到本机 COMSOL (CAD 与浏览器预览正常可用)'}")
    print("  API Key:    请在工作台「设置 -> 模型」中填写你自己的 Key")
    print("=" * 62, flush=True)

    workers: list[subprocess.Popen] = []
    worker_logs: list = []

    def stop_workers() -> None:
        for proc in workers:
            if proc.poll() is None:
                try:
                    from engineering.comsol.solver import _terminate_process_tree
                    _terminate_process_tree(proc)
                except Exception:
                    pass
        deadline = time.time() + 4.0
        for proc in workers:
            while proc.poll() is None and time.time() < deadline:
                time.sleep(0.1)
            if proc.poll() is None:
                try:
                    proc.kill()
                except Exception:
                    pass
        for f in worker_logs:
            try:
                f.close()
            except Exception:
                pass

    def _handle_signal(signum, frame):
        stop_workers()
        raise SystemExit(0)

    signal.signal(signal.SIGINT, _handle_signal)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_signal)

    try:
        is_frozen = getattr(sys, "frozen", False)
        from backend.storage import init
        init()
        for mode in ("runs", "jobs"):
            log_file = open(log_dir / f"worker-{mode}-stdout.log", "a", encoding="utf-8")
            worker_logs.append(log_file)
            cmd = (
                [sys.executable, "--internal-worker", f"--mode={mode}"]
                if is_frozen
                else [sys.executable, "-m", "backend.worker", f"--mode={mode}"]
            )
            proc = subprocess.Popen(
                cmd,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=log_file,
                stderr=subprocess.STDOUT,
            )
            workers.append(proc)

        if args.stdio:
            from backend.desktop_stdio import serve
            serve(wire, workers)
            return 0

        threading.Thread(
            target=_wait_and_open_browser,
            args=(base_url, not args.no_browser),
            daemon=True,
        ).start()

        import uvicorn
        from backend.api import app as fastapi_app

        uvicorn.run(
            fastapi_app,
            host="127.0.0.1",
            port=args.port,
            log_level="warning",
            access_log=False,
        )
    finally:
        stop_workers()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
