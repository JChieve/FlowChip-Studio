"""FlowChip Studio v2.0 FastAPI application assembly (<115 lines)."""
from __future__ import annotations

import inspect
import logging
import os
import re
import sys
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from backend.auth import is_local_mode, is_loopback_request, local_identity, login_codes, owner
from backend.logging_setup import install_fastapi_error_logging, setup_logging
from backend.services import register_services
from backend.storage import init

LOG = logging.getLogger("flowchip.api")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    log_path = setup_logging("api")
    init()
    LOG.info("FlowChip API v2.0 started (log_file=%s)", log_path)
    yield
    LOG.info("FlowChip API shutting down")


app = FastAPI(title="FlowChip Studio", version="3.0.0", lifespan=lifespan)
install_fastapi_error_logging(app)

_LOOPBACK_ORIGIN_RE = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$")
origins = [v.strip() for v in os.getenv("FLOWCHIP_CORS_ORIGINS", "").split(",") if v.strip() and v.strip() != "*"]
if is_local_mode():
    cors_kwargs = {
        "allow_origins": origins,
        "allow_origin_regex": _LOOPBACK_ORIGIN_RE.pattern,
        "allow_methods": ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        "allow_headers": ["Authorization", "Content-Type", "Idempotency-Key", "Last-Event-ID"],
    }
    if "allow_private_network" in inspect.signature(CORSMiddleware.__init__).parameters:
        cors_kwargs["allow_private_network"] = True
    app.add_middleware(CORSMiddleware, **cors_kwargs)

    @app.middleware("http")
    async def _private_network_access_header(request: Request, call_next):
        response = await call_next(request)
        origin = request.headers.get("origin", "")
        origin_allowed = bool(origin) and (origin in origins or bool(_LOOPBACK_ORIGIN_RE.match(origin)))
        if origin_allowed and request.headers.get("access-control-request-private-network", "").lower() == "true":
            response.headers["Access-Control-Allow-Private-Network"] = "true"
        return response
elif origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "Last-Event-ID"],
    )

register_services(app)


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
        return FileResponse(
            _STATIC_DIST / "index.html",
            headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
        )


__all__ = ["app", "is_local_mode", "local_identity", "login_codes", "owner"]
