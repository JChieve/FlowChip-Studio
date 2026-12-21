"""Local PyInstaller EXE build & download router (extracted from api.py)."""
from __future__ import annotations

import os
import subprocess
import sys
import threading
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse

_exe_build_lock = threading.Lock()
_exe_build_state: dict = {
    "state": "idle",
    "log_lines": [],
    "error": None,
}


def _repo_root() -> Path:
    return Path(__file__).resolve().parent.parent.parent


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


def register_local_build_routes(
    app: FastAPI,
    is_local_mode_fn: Callable[[], bool],
    is_loopback_fn: Callable[[Request], bool],
) -> None:
    @app.get("/api/local/build-exe/status")
    def local_build_exe_status(request: Request):
        if not (is_local_mode_fn() and is_loopback_fn(request)):
            raise HTTPException(403, "LOCAL_MODE_ONLY")
        return _exe_build_status_payload()

    @app.post("/api/local/build-exe")
    def local_build_exe_start(request: Request, skip_frontend: bool = Query(False)):
        if not (is_local_mode_fn() and is_loopback_fn(request)):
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
        if not (is_local_mode_fn() and is_loopback_fn(request)):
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
