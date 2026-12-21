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
import socket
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


def _wait_for_health(url: str, timeout_s: float = 25.0) -> bool:
    health_url = f"{url}/healthz"
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(health_url, timeout=1.5) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.25)
    return False


def _pick_available_port(preferred: int) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", preferred))
            return preferred
        except OSError:
            s.bind(("127.0.0.1", 0))
            return int(s.getsockname()[1])


def _wait_and_open_browser(url: str, open_browser: bool) -> None:
    if not _wait_for_health(url):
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
    parser.add_argument("--check-agent", action="store_true", help="Verify the bundled Pi runtime offline")
    parser.add_argument("--port", type=int, default=int(os.getenv("FLOWCHIP_PORT", "18765")))
    parser.add_argument("--data-dir", type=str, default="")
    parser.add_argument("--no-browser", action="store_true", help="Do not open any UI automatically")
    parser.add_argument("--browser", action="store_true", help="Open in external system browser instead of native desktop window")
    args = parser.parse_args()
    if args.check_agent:
        from backend.pi_runtime import check_runtime

        check_runtime()
        print("Pi runtime OK")
        return 0

    data_dir = Path(args.data_dir).expanduser().resolve() if args.data_dir else _default_data_dir()
    log_dir = data_dir / "logs"
    data_dir.mkdir(parents=True, exist_ok=True)
    log_dir.mkdir(parents=True, exist_ok=True)

    # Guard stdout/stderr when running as a windowless Windows GUI executable (console=False)
    if sys.stdout is None or sys.stderr is None:
        launcher_log = open(log_dir / "launcher.log", "a", encoding="utf-8")
        if sys.stdout is None:
            sys.stdout = launcher_log
        if sys.stderr is None:
            sys.stderr = launcher_log

    chosen_port = _pick_available_port(args.port)
    env = os.environ.copy()
    env["FLOWCHIP_LOCAL_MODE"] = "1"
    env["FLOWCHIP_DATA"] = str(data_dir)
    env["FLOWCHIP_LOG_DIR"] = str(log_dir)
    env["FLOWCHIP_PORT"] = str(chosen_port)

    # Auto-enable local COMSOL if installed on this machine and not overridden
    comsol_info = _detect_local_comsol()
    if comsol_info and not env.get("FLOWCHIP_COMSOL_MODE"):
        env["FLOWCHIP_COMSOL_MODE"] = "local"

    # Also apply to current process for uvicorn
    os.environ.update({
        "FLOWCHIP_LOCAL_MODE": "1",
        "FLOWCHIP_DATA": str(data_dir),
        "FLOWCHIP_LOG_DIR": str(log_dir),
        "FLOWCHIP_PORT": str(chosen_port),
    })
    if comsol_info and not os.environ.get("FLOWCHIP_COMSOL_MODE"):
        os.environ["FLOWCHIP_COMSOL_MODE"] = "local"

    base_url = f"http://127.0.0.1:{chosen_port}"
    print("=" * 62)
    print("  FlowChip Studio — Local Agent (本机私有运行模式)")
    print("=" * 62)
    print(f"  数据目录:   {data_dir}")
    print(f"  监听地址:   {base_url} (仅本机可访问)")
    print(f"  COMSOL:     {comsol_info or '未检测到本机 COMSOL (CAD 与浏览器预览正常可用)'}")
    print("  API Key:    请在工作台「设置 -> 模型」中填写你自己的 Key")
    print("=" * 62, flush=True)

    workers: list[subprocess.Popen] = []
    worker_logs: list = []

    def stop_workers() -> None:
        for proc in workers:
            if proc.poll() is None:
                try:
                    proc.terminate()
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
        popen_kwargs: dict = {}
        if os.name == "nt":
            popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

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
                stdout=log_file,
                stderr=subprocess.STDOUT,
                **popen_kwargs,
            )
            workers.append(proc)

        import uvicorn
        from backend.api import app as fastapi_app

        use_native_window = (not args.no_browser) and (not args.browser)
        webview_mod = None
        if use_native_window:
            try:
                import webview as _webview  # type: ignore

                webview_mod = _webview
            except Exception:
                webview_mod = None

        if webview_mod is not None:
            server = uvicorn.Server(
                uvicorn.Config(
                    fastapi_app,
                    host="127.0.0.1",
                    port=chosen_port,
                    log_level="warning",
                    access_log=False,
                )
            )
            server_thread = threading.Thread(target=server.run, daemon=True)
            server_thread.start()
            _wait_for_health(base_url)

            webview_mod.create_window(
                "FlowChip Studio",
                f"{base_url}/#/workbench",
                width=1440,
                height=900,
                min_size=(1024, 680),
            )
            try:
                if os.name == "nt":
                    webview_mod.start(gui="edgechromium")
                else:
                    webview_mod.start()
            finally:
                server.should_exit = True
                server_thread.join(timeout=3.0)
        else:
            threading.Thread(
                target=_wait_and_open_browser,
                args=(base_url, not args.no_browser),
                daemon=True,
            ).start()
            uvicorn.run(
                fastapi_app,
                host="127.0.0.1",
                port=chosen_port,
                log_level="warning",
                access_log=False,
            )
    finally:
        stop_workers()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
