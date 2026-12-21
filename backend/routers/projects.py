"""Projects, versions, and project run-history routes."""
from __future__ import annotations

import json
import logging
import shutil

from fastapi import FastAPI, HTTPException, Query

from backend.auth import Key, Owner, project, remember, replay
from backend.schema import ID, Design, ProjectInput
from backend.storage import db, encode, now, root, uid

LOG = logging.getLogger("flowchip.api.projects")


def register_project_routes(app: FastAPI) -> None:
    @app.post("/api/projects", status_code=201)
    def create_project(body: ProjectInput, identity: Owner, key: Key):
        with db(write=True) as conn:
            old, fingerprint = replay(conn, identity, "project", key, body)
            if old:
                return dict(project(conn, old, identity))
            project_id = uid()
            conn.execute("INSERT INTO projects VALUES(?,?,?,?)", (project_id, identity, body.name, now()))
            remember(conn, identity, "project", key, fingerprint, project_id)
            return dict(project(conn, project_id, identity))

    @app.get("/api/projects")
    def projects(identity: Owner, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        with db() as conn:
            return [
                dict(r)
                for r in conn.execute(
                    "SELECT id,name,created_at FROM projects WHERE owner=? ORDER BY created_at DESC LIMIT ? OFFSET ?",
                    (identity, limit, offset),
                )
            ]

    @app.put("/api/projects/{project_id}")
    def rename_project(project_id: ID, body: ProjectInput, identity: Owner):
        with db(write=True) as conn:
            project(conn, project_id, identity)
            conn.execute("UPDATE projects SET name=? WHERE id=? AND owner=?", (body.name, project_id, identity))
            return dict(project(conn, project_id, identity))

    @app.delete("/api/projects/{project_id}")
    def delete_project(project_id: ID, identity: Owner):
        with db(write=True) as conn:
            project(conn, project_id, identity)
            busy_run = conn.execute(
                "SELECT 1 FROM runs WHERE project_id=? AND status IN ('queued','parsing','engineering') LIMIT 1",
                (project_id,),
            ).fetchone()
            busy_job = conn.execute(
                "SELECT 1 FROM jobs WHERE project_id=? AND state IN ('queued','running') LIMIT 1",
                (project_id,),
            ).fetchone()
            if busy_run or busy_job:
                raise HTTPException(409, "项目仍有运行中的任务，请等待完成后再删除")
            job_ids = [r["id"] for r in conn.execute("SELECT id FROM jobs WHERE project_id=?", (project_id,))]
            artifact_keys = [
                r["storage_key"]
                for r in conn.execute("SELECT storage_key FROM artifacts WHERE project_id=?", (project_id,))
            ]
            conn.execute("DELETE FROM artifacts WHERE project_id=?", (project_id,))
            conn.execute("DELETE FROM compute_tasks WHERE job_id IN (SELECT id FROM jobs WHERE project_id=?)", (project_id,))
            conn.execute("DELETE FROM jobs WHERE project_id=?", (project_id,))
            conn.execute("DELETE FROM events WHERE run_id IN (SELECT id FROM runs WHERE project_id=?)", (project_id,))
            conn.execute("DELETE FROM run_model_configs WHERE run_id IN (SELECT id FROM runs WHERE project_id=?)", (project_id,))
            conn.execute(
                """DELETE FROM requests WHERE owner=? AND (
                       scope IN (?, ?)
                       OR (scope='project' AND resource_id=?)
                       OR resource_id IN (SELECT id FROM runs WHERE project_id=?)
                   )""",
                (identity, f"run:{project_id}", f"design:{project_id}", project_id, project_id),
            )
            conn.execute("DELETE FROM runs WHERE project_id=?", (project_id,))
            conn.execute("UPDATE versions SET parent_id=NULL WHERE project_id=?", (project_id,))
            conn.execute("DELETE FROM versions WHERE project_id=?", (project_id,))
            conn.execute("DELETE FROM projects WHERE id=? AND owner=?", (project_id, identity))
        base = root()
        for akey in artifact_keys:
            path = (base / akey).resolve()
            if path.is_relative_to(base) and path.is_file():
                try:
                    path.unlink()
                except OSError:
                    LOG.warning("Failed to unlink artifact %s during project deletion", path, exc_info=True)
        jobs_root = base / "jobs"
        for job_id in job_ids:
            job_dir = jobs_root / job_id
            if job_dir.parent == jobs_root and job_dir.resolve() == job_dir and job_dir.is_dir():
                shutil.rmtree(job_dir, ignore_errors=True)
        return {"deleted": True}

    @app.get("/api/projects/{project_id}/versions")
    def versions(project_id: ID, identity: Owner, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        with db() as conn:
            project(conn, project_id, identity)
            return [
                {**dict(r), "parameters": json.loads(r["parameters"])}
                for r in conn.execute(
                    "SELECT * FROM versions WHERE project_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?",
                    (project_id, limit, offset),
                )
            ]

    @app.post("/api/projects/{project_id}/versions", status_code=201)
    def create_version(project_id: ID, body: Design, identity: Owner):
        params = body.model_dump(mode="json")
        with db(write=True) as conn:
            project(conn, project_id, identity)
            version_id = uid()
            created_at = now()
            conn.execute(
                "INSERT INTO versions VALUES(?,?,?,?,?)",
                (version_id, project_id, None, encode(params), created_at),
            )
        return {
            "id": version_id,
            "project_id": project_id,
            "parent_id": None,
            "parameters": params,
            "created_at": created_at,
        }

    @app.get("/api/projects/{project_id}/runs")
    def runs(project_id: ID, identity: Owner, limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
        with db() as conn:
            project(conn, project_id, identity)
            return [
                dict(r) | {"parent_version_id": r["parent_id"]}
                for r in conn.execute(
                    """SELECT id,thread_id,parent_id,version_id,message,answer,status,created_at FROM runs
                       WHERE project_id=? ORDER BY created_at DESC LIMIT ? OFFSET ?""",
                    (project_id, limit, offset),
                )
            ]
