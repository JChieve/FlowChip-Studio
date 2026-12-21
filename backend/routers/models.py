"""Authenticated per-owner model connection management."""
import logging
import time

import httpx
from fastapi import Depends, HTTPException

from backend import llm
from backend.llm_client import LLMMessage
from backend.schema import ID
from backend.storage import db, now, uid

LOG = logging.getLogger("flowchip.models")


def _safe_error_detail(exc: Exception, api_key: str) -> str:
    msg = str(exc).strip().replace("\n", " ")
    if api_key and len(api_key) >= 6:
        msg = msg.replace(api_key, "***")
    return msg[:240]


def owned(conn, config_id, identity):
    row = conn.execute("SELECT * FROM model_configs WHERE id=? AND owner=?", (config_id, identity)).fetchone()
    if row is None:
        raise HTTPException(404, "MODEL_CONFIG_NOT_FOUND")
    return row


def connection_probe(value: str) -> str:
    """Check tool calling by providing the value 'ok'."""
    return value


def register_routes(app, owner):
    @app.get("/api/model-providers")
    def providers(identity: str = Depends(owner)):
        return [{"id": key, "name": value[0], "protocol": value[1], "base_url": value[2]}
                for key, value in llm.PROVIDERS.items()]

    @app.get("/api/model-configs")
    def configs(identity: str = Depends(owner)):
        with db() as conn:
            return [llm.public_config(row) for row in conn.execute(
                "SELECT * FROM model_configs WHERE owner=? ORDER BY created_at,id", (identity,))]

    @app.post("/api/model-configs", status_code=201)
    def create(body: llm.ModelConfig, identity: str = Depends(owner)):
        config = body.private_dict()
        if not config["api_key"] and body.provider != "ollama":
            raise HTTPException(422, "API_KEY_REQUIRED")
        config_id = uid()
        with db(write=True) as conn:
            count = conn.execute("SELECT COUNT(*) FROM model_configs WHERE owner=?", (identity,)).fetchone()[0]
            if count >= 50:
                raise HTTPException(409, "MODEL_CONFIG_LIMIT_REACHED")
            conn.execute(
                "INSERT INTO model_configs(id, owner, config, is_default, created_at) VALUES(?,?,?,?,?)",
                (config_id, identity, llm.encrypt(config), int(count == 0), now()),
            )
            return llm.public_config(owned(conn, config_id, identity))

    @app.put("/api/model-configs/{config_id}")
    def update(config_id: ID, body: llm.ModelConfig, identity: str = Depends(owner)):
        with db(write=True) as conn:
            row = owned(conn, config_id, identity)
            previous = llm.decrypt(row["config"])
            config = body.private_dict()
            if body.api_key is None:
                if (config["provider"], config["base_url"]) != (previous["provider"], previous["base_url"]):
                    raise HTTPException(422, "API_KEY_REQUIRED_FOR_NEW_ENDPOINT")
                config["api_key"] = previous["api_key"]
            if not config["available_models"] and (config["provider"], config["base_url"]) == (
                previous["provider"], previous["base_url"]
            ):
                config["available_models"] = previous.get("available_models", [])
            if not config["api_key"] and config["provider"] != "ollama":
                raise HTTPException(422, "API_KEY_REQUIRED")
            conn.execute("UPDATE model_configs SET config=? WHERE id=?", (llm.encrypt(config), config_id))
            return llm.public_config(owned(conn, config_id, identity))

    @app.post("/api/model-configs/{config_id}/default")
    def make_default(config_id: ID, identity: str = Depends(owner)):
        with db(write=True) as conn:
            owned(conn, config_id, identity)
            conn.execute("UPDATE model_configs SET is_default=0 WHERE owner=?", (identity,))
            conn.execute("UPDATE model_configs SET is_default=1 WHERE id=?", (config_id,))
            return llm.public_config(owned(conn, config_id, identity))

    @app.post("/api/model-configs/{config_id}/fast")
    def toggle_fast_tier(config_id: ID, identity: str = Depends(owner)):
        with db(write=True) as conn:
            row = owned(conn, config_id, identity)
            current_tier = row["tier"] if "tier" in row.keys() and row["tier"] else "main"
            conn.execute("UPDATE model_configs SET tier='main' WHERE owner=? AND tier='fast'", (identity,))
            if current_tier != "fast":
                conn.execute("UPDATE model_configs SET tier='fast' WHERE id=?", (config_id,))
            return llm.public_config(owned(conn, config_id, identity))

    @app.delete("/api/model-configs/{config_id}")
    def delete(config_id: ID, identity: str = Depends(owner)):
        with db(write=True) as conn:
            row = owned(conn, config_id, identity)
            conn.execute("DELETE FROM model_configs WHERE id=?", (config_id,))
            if row["is_default"]:
                conn.execute("""UPDATE model_configs SET is_default=1 WHERE id=(
                    SELECT id FROM model_configs WHERE owner=? ORDER BY created_at,id LIMIT 1)""", (identity,))
        return {"deleted": True}

    @app.post("/api/model-configs/{config_id}/test")
    def test(config_id: ID, identity: str = Depends(owner)):
        with db() as conn:
            config = llm.decrypt(owned(conn, config_id, identity)["config"])
        started = time.monotonic()
        probe_msg = [LLMMessage(role="user", content="Call connection_probe with value 'ok'.")]
        try:
            base_model = llm.create_model(config)
            try:
                response = base_model.bind_tools([connection_probe], tool_choice="connection_probe").invoke(probe_msg)
            except Exception as first_exc:
                status = getattr(first_exc, "status_code", None)
                if status is None and getattr(first_exc, "response", None) is not None:
                    status = getattr(first_exc.response, "status_code", None)
                if status in {400, 422}:
                    response = base_model.bind_tools([connection_probe], tool_choice="auto").invoke(probe_msg)
                else:
                    raise
            valid = any(call["name"] == "connection_probe" and call["args"] == {"value": "ok"}
                        for call in response.tool_calls)
            if not valid:
                return {"ok": False, "error": "MODEL_TOOL_CALLING_UNSUPPORTED"}
            return {"ok": True, "model": config["model"], "tool_calling": True,
                    "latency_ms": round((time.monotonic() - started) * 1000)}
        except Exception as exc:
            code = llm.error_code(exc)
            detail = _safe_error_detail(exc, config.get("api_key", ""))
            LOG.warning("Model test failed provider=%s model=%s code=%s detail=%s",
                        config.get("provider"), config.get("model"), code, detail)
            return {"ok": False, "error": code, "detail": detail}

    @app.get("/api/model-configs/{config_id}/models")
    def models(config_id: ID, identity: str = Depends(owner)):
        with db() as conn:
            config = llm.decrypt(owned(conn, config_id, identity)["config"])
        anthropic = llm.PROVIDERS[config["provider"]][1] == "anthropic"
        headers = ({"x-api-key": config["api_key"], "anthropic-version": "2023-06-01"} if anthropic else
                   {"Authorization": "Bearer " + (config["api_key"] or "ollama")})
        path = "/v1/models" if anthropic else "/models"
        base_url = config["base_url"]
        if config["provider"] == "opencode_go" and base_url.endswith("/openai/v1"):
            base_url = base_url.removesuffix("/openai/v1")
            path = "/v1/models"
        headers.update(llm.provider_headers(config))
        try:
            with httpx.Client(timeout=config["timeout"], follow_redirects=False) as client:
                response = client.get(base_url + path, headers=headers)
                response.raise_for_status()
                data = response.json()
            raw_items = data.get("data") if isinstance(data, dict) else data
            if raw_items is None and isinstance(data, dict):
                raw_items = data.get("models", [])
            items = raw_items if isinstance(raw_items, list) else []
            strip_prefix = config["provider"] == "gemini"
            model_ids = list(dict.fromkeys(
                (item["id"].strip()[len("models/"):] if strip_prefix and item["id"].strip().startswith("models/") else item["id"].strip())
                for item in items
                if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip()
            ))
            with db(write=True) as conn:
                row = owned(conn, config_id, identity)
                latest = llm.decrypt(row["config"])
                latest["available_models"] = model_ids[:500]
                conn.execute("UPDATE model_configs SET config=? WHERE id=?", (llm.encrypt(latest), config_id))
            return {
                "models": [{"id": mid} for mid in model_ids],
                "has_more": bool(data.get("has_more", False)) if isinstance(data, dict) else False,
            }
        except Exception as exc:
            # Some compatible services do not implement model discovery; IDs can be configured manually.
            status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
            raise HTTPException(502, "MODEL_LIST_UNAVAILABLE" if status in {404, 405} else llm.error_code(exc)) from None