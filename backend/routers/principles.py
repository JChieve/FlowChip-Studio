"""REST API for the Self-Evolving Engineering Principles Library."""
from __future__ import annotations

from fastapi import Depends, HTTPException
from pydantic import BaseModel, Field

from backend import principles


class PrincipleCreate(BaseModel):
    category: str = Field(default="几何形态", max_length=32)
    tags: list[str] = Field(default_factory=list, max_length=8)
    principle: str = Field(min_length=6, max_length=300)


class PrinciplePatch(BaseModel):
    enabled: bool | None = None
    category: str | None = Field(default=None, max_length=32)
    tags: list[str] | None = Field(default=None, max_length=8)
    principle: str | None = Field(default=None, min_length=6, max_length=300)


def register_principle_routes(app, owner_dep):
    @app.get("/api/principles")
    def get_principles(user: str = Depends(owner_dep)):
        return {
            "items": principles.list_principles(user, only_enabled=False),
            "categories": list(principles.VALID_CATEGORIES),
        }

    @app.post("/api/principles")
    def create_principle(body: PrincipleCreate, user: str = Depends(owner_dep)):
        created = principles.add_principle(
            user,
            principle=body.principle,
            category=body.category,
            tags=body.tags,
            source="manual",
            dedupe=False,
        )
        if not created:
            raise HTTPException(400, "原理内容过短或无效")
        return created

    @app.patch("/api/principles/{principle_id}")
    def patch_principle(principle_id: str, body: PrinciplePatch, user: str = Depends(owner_dep)):
        updated = principles.update_principle(
            user,
            principle_id,
            enabled=body.enabled,
            principle=body.principle,
            category=body.category,
            tags=body.tags,
        )
        if not updated:
            raise HTTPException(404, "未找到该工程原理")
        return updated

    @app.delete("/api/principles/{principle_id}")
    def remove_principle(principle_id: str, user: str = Depends(owner_dep)):
        if not principles.delete_principle(user, principle_id):
            raise HTTPException(404, "未找到该工程原理")
        return {"deleted": True, "id": principle_id}

    @app.post("/api/principles/restore-builtins")
    def restore_builtins(user: str = Depends(owner_dep)):
        restored = principles.restore_builtin_principles(user)
        return {
            "restored": restored,
            "items": principles.list_principles(user, only_enabled=False),
        }
