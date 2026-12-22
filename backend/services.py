"""Bind the same typed operations to the web application or desktop registry."""
from backend.auth import is_local_mode, is_loopback_request, owner
from backend.routers import (
    register_artifact_routes,
    register_auth_routes,
    register_compute_routes,
    register_dashboard_routes,
    register_local_build_routes,
    register_model_routes,
    register_principle_routes,
    register_project_routes,
    register_run_routes,
    register_storage_routes,
)


def register_services(app):
    register_auth_routes(app)
    register_model_routes(app, owner)
    register_principle_routes(app, owner)
    register_compute_routes(app, owner)
    register_dashboard_routes(app)
    register_project_routes(app)
    register_run_routes(app)
    register_artifact_routes(app)
    register_storage_routes(app, owner)
    register_local_build_routes(app, is_local_mode, is_loopback_request)
