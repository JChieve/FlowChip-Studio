"""Simulation jobs, artifact downloads, standard DXF export, and local-open routes."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, Response

from backend.auth import Owner, is_local_mode, is_loopback_request, scoped
from backend.schema import ID, Design
from backend.storage import db, root
from engineering.cad import generate as generate_cad

_OPENABLE_ARTIFACT_EXTS = {
    ".dxf", ".dwg", ".step", ".stp", ".fcstd",
    ".mph", ".png", ".csv", ".md", ".json",
}


def register_artifact_routes(app: FastAPI) -> None:
    @app.get("/api/simulations/{job_id}")
    def job(job_id: ID, identity: Owner):
        with db() as conn:
            row = dict(scoped(conn, "jobs", job_id, identity))
            row["output"] = json.loads(row["output"]) if row["output"] else None
            row["artifacts"] = [
                dict(r)
                for r in conn.execute(
                    "SELECT id,name,media_type,size,sha256 FROM artifacts WHERE job_id=? ORDER BY name",
                    (job_id,),
                )
            ]
            return row

    @app.get("/api/artifacts/{artifact_id}")
    def artifact(artifact_id: ID, identity: Owner):
        with db() as conn:
            row = scoped(conn, "artifacts", artifact_id, identity)
            job_dir = (root() / "jobs" / row["job_id"]).resolve()
            path = (root() / row["storage_key"]).resolve()
            if not path.is_relative_to(job_dir) or not path.is_file():
                raise HTTPException(404, "Artifact unavailable")
            return FileResponse(
                path,
                media_type=row["media_type"],
                filename=row["name"],
                headers={"X-Content-Type-Options": "nosniff"},
            )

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
        if not (is_local_mode() and is_loopback_request(request)):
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
