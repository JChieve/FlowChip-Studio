"""Modular FastAPI routers package."""
from backend.routers.artifacts import register_artifact_routes
from backend.routers.auth import register_auth_routes
from backend.routers.compute import register_compute_routes
from backend.routers.dashboard import register_dashboard_routes
from backend.routers.local_build import register_local_build_routes
from backend.routers.models import register_routes as register_model_routes
from backend.routers.principles import register_principle_routes
from backend.routers.projects import register_project_routes
from backend.routers.runs import register_run_routes
from backend.routers.storage import register_storage_routes

__all__ = [
    "register_artifact_routes",
    "register_auth_routes",
    "register_compute_routes",
    "register_dashboard_routes",
    "register_local_build_routes",
    "register_model_routes",
    "register_principle_routes",
    "register_project_routes",
    "register_run_routes",
    "register_storage_routes",
]
