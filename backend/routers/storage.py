"""Desktop storage statistics and heavy-artifact cache cleanup router."""
from __future__ import annotations

from typing import Callable

from fastapi import Depends, FastAPI, Query

from backend.storage import cleanup_heavy_artifacts, storage_stats


def register_storage_routes(app: FastAPI, owner_dep: Callable) -> None:
    @app.get("/api/storage/stats")
    def get_storage_stats(_owner: str = Depends(owner_dep)):
        return storage_stats()

    @app.post("/api/storage/cleanup")
    def post_storage_cleanup(
        keep_latest_jobs: int = Query(3, ge=0, le=100),
        _owner: str = Depends(owner_dep),
    ):
        return cleanup_heavy_artifacts(keep_latest_jobs=keep_latest_jobs)
