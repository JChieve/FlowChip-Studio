"""Authenticated per-owner model connection management."""
import logging
import re
import time
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import Depends, HTTPException
from pydantic import BaseModel, Field

from backend import llm
from backend.llm_client import LLMMessage
from backend.schema import ID
from backend.storage import db, now, uid

LOG = logging.getLogger("flowchip.models")


class DiscoverModelsInput(BaseModel):
    provider: str = Field(max_length=40)
    base_url: str | None = Field(default=None, max_length=2000)
    api_key: str | None = Field(default=None, max_length=2000)
    config_id: str | None = Field(default=None, max_length=128)


class TestModelInput(BaseModel):
    model: str | None = Field(default=None, max_length=200)
    vision: bool = False
    timeout: float | None = Field(default=None, ge=3.0, le=60.0)


class RecommendCandidateItem(BaseModel):
    value: str = Field(max_length=300)
    model_id: str = Field(max_length=200)
    provider: str = Field(default="", max_length=60)
    is_default: bool = False
    health_status: str | None = Field(default=None, max_length=20)
    latency_ms: int | None = None


class RecommendRolesInput(BaseModel):
    roles: list[str] = Field(default_factory=list, max_length=16)
    candidates: list[RecommendCandidateItem] = Field(default_factory=list, max_length=120)


# 256 x 256 solid blue PNG. Never send a user artifact for a connection test.
_TINY_VISION_PROBE_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEAAQMAAABmvDolAAAABlBMVEUAAP////973JksAAAAH0lEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAvg0hAAAB8Wch7gAAAABJRU5ErkJggg=="
)


_NON_CHAT_MODEL_RE = re.compile(
    r"(?:^|[-_/.])("
    r"t2v|i2v|s2v|v2v|t2i|i2i|tts\d*|asr|stt|whisper|speech|voice|audio|realtime|"
    r"embedding|embed|rerank(?:er)?|moderation|hailuo|seedance|seedream|wan\d|sora|kling|vidu|"
    r"cogvideo|happyhorse|dall-?e|midjourney|flux|sdxl|stable-diffusion|imagen|veo|lyria|chirp"
    r")(?:[-_/.0-9]|$)",
    re.IGNORECASE,
)


def _is_non_chat_model(model_id: str) -> bool:
    return bool(_NON_CHAT_MODEL_RE.search(model_id or ""))


def _fetch_remote_models(provider: str, base_url: str, api_key: str, timeout: float = 20.0) -> tuple[list[str], bool]:
    if provider not in llm.PROVIDERS:
        raise HTTPException(422, "UNSUPPORTED_PROVIDER")
    clean_base = (base_url or llm.PROVIDERS[provider][2] or "").strip().rstrip("/")
    if clean_base.endswith("/chat/completions"):
        clean_base = clean_base[:-len("/chat/completions")].rstrip("/")
    anthropic = llm.PROVIDERS[provider][1] == "anthropic"
    if anthropic and clean_base.endswith("/v1"):
        clean_base = clean_base[:-3].rstrip("/")
    if not clean_base.startswith(("http://", "https://")):
        raise HTTPException(422, "INVALID_BASE_URL")
    parsed_base = urlparse(clean_base)
    if parsed_base.scheme not in {"http", "https"} or not parsed_base.hostname:
        raise HTTPException(422, "INVALID_BASE_URL")
    headers = (
        {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
        if anthropic
        else {"Authorization": "Bearer " + (api_key or "ollama")}
    )
    path = "/v1/models" if anthropic else "/models"
    if provider == "opencode_go" and clean_base.endswith("/openai/v1"):
        clean_base = clean_base.removesuffix("/openai/v1")
        path = "/v1/models"
    headers.update(llm.provider_headers({"provider": provider}))
    url = clean_base + path
    with httpx.Client(timeout=min(float(timeout or 20.0), 30.0), follow_redirects=False) as client:
        response = client.get(url, headers=headers)
        for _ in range(3):
            if not response.is_redirect or not response.headers.get("location"):
                break
            next_url = urljoin(str(response.url), response.headers["location"])
            cur_u, nxt_u = urlparse(str(response.url)), urlparse(next_url)
            if nxt_u.hostname != cur_u.hostname or nxt_u.scheme not in {"http", "https"}:
                break
            response = client.get(next_url, headers=headers)
        response.raise_for_status()
        try:
            data = response.json()
        except ValueError:
            raise HTTPException(502, "MODEL_LIST_UNAVAILABLE") from None
    raw_items = data.get("data") if isinstance(data, dict) else data
    if raw_items is None and isinstance(data, dict):
        raw_items = data.get("models", [])
    items = raw_items if isinstance(raw_items, list) else []
    strip_prefix = provider == "gemini"
    model_ids = list(dict.fromkeys(
        (item["id"].strip()[len("models/"):] if strip_prefix and item["id"].strip().startswith("models/") else item["id"].strip())
        for item in items
        if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip()
    ))
    filtered_ids = [mid for mid in model_ids if not _is_non_chat_model(mid)]
    if filtered_ids:
        model_ids = filtered_ids
    has_more = bool(data.get("has_more", False)) if isinstance(data, dict) else False
    return model_ids, has_more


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


def _save_model_health(
    owner_id: str,
    selection_key: str,
    result: dict,
    *,
    vision: bool = False,
) -> None:
    if not selection_key:
        return
    storage_key = f"{selection_key}::vision" if vision and not selection_key.endswith("::vision") else selection_key
    if not result.get("ok") and result.get("error") == "MODEL_RATE_LIMITED":
        detail_low = str(result.get("detail") or "").lower()
        is_quota = any(
            k in detail_low
            for k in (
                "weekly usage limit",
                "monthly usage limit",
                "daily usage limit",
                "usage limit for your plan",
                "insufficient_quota",
                "quota exceeded",
                "credit balance",
            )
        )
        if not is_quota:
            # Transient 429 rate limit is not a broken model; do not poison persistent health table.
            return
    if result.get("ok"):
        status = "ok"
    else:
        combined = f"{result.get('error', '')} {result.get('detail', '')}".lower()
        status = (
            "timeout"
            if any(k in combined for k in ("model_timeout", "timeout", "timed out", "524", "504"))
            else "error"
        )
    try:
        with db(write=True) as conn:
            conn.execute(
                """INSERT INTO model_health(owner, selection_key, status, latency_ms, error, detail, vision, checked_at)
                   VALUES(?,?,?,?,?,?,?,?)
                   ON CONFLICT(owner, selection_key) DO UPDATE SET
                     status=excluded.status,
                     latency_ms=excluded.latency_ms,
                     error=excluded.error,
                     detail=excluded.detail,
                     vision=excluded.vision,
                     checked_at=excluded.checked_at""",
                (
                    owner_id,
                    storage_key,
                    status,
                    result.get("latency_ms"),
                    result.get("error"),
                    result.get("detail"),
                    int(bool(vision)),
                    time.time(),
                ),
            )
    except Exception as exc:
        LOG.debug("Failed to persist model_health for %s: %s", selection_key, exc)


def _load_model_health(owner_id: str) -> dict[str, dict]:
    try:
        with db() as conn:
            rows = conn.execute(
                "SELECT selection_key, status, latency_ms, error, detail, vision, checked_at FROM model_health WHERE owner=?",
                (owner_id,),
            ).fetchall()
        out: dict[str, dict] = {}
        for r in rows:
            # Note: _save_model_health already skips transient 429s and only persists
            # quota-exhausted MODEL_RATE_LIMITED entries, so preserve them here.
            out[r["selection_key"]] = {
                "status": r["status"],
                "latencyMs": r["latency_ms"],
                "error": r["error"],
                "detail": r["detail"],
                "vision": bool(r["vision"]),
                "checkedAt": int(float(r["checked_at"]) * 1000),
            }
        return out
    except Exception:
        return {}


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

    @app.get("/api/model-configs/health")
    def get_health(identity: str = Depends(owner)):
        return _load_model_health(identity)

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
            if (
                "available_models" not in body.model_fields_set
                and not config["available_models"]
                and (config["provider"], config["base_url"]) == (previous["provider"], previous["base_url"])
            ):
                config["available_models"] = previous.get("available_models", [])
            if not config["api_key"] and config["provider"] != "ollama":
                raise HTTPException(422, "API_KEY_REQUIRED")
            if (config["provider"], config["base_url"]) != (previous["provider"], previous["base_url"]):
                conn.execute(
                    "DELETE FROM model_health WHERE owner=? AND (selection_key=? OR selection_key LIKE ?)",
                    (identity, config_id, f"{config_id}::%"),
                )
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
            conn.execute(
                "DELETE FROM model_health WHERE owner=? AND (selection_key=? OR selection_key LIKE ?)",
                (identity, config_id, f"{config_id}::%"),
            )
            if row["is_default"]:
                conn.execute("""UPDATE model_configs SET is_default=1 WHERE id=(
                    SELECT id FROM model_configs WHERE owner=? ORDER BY created_at,id LIMIT 1)""", (identity,))
        return {"deleted": True}

    @app.post("/api/model-configs/{config_id}/test")
    def test(config_id: ID, body: TestModelInput | None = None, identity: str = Depends(owner)):
        with db() as conn:
            config = llm.decrypt(owned(conn, config_id, identity)["config"])
        model_override = body.model.strip() if (body and body.model and body.model.strip()) else None
        if model_override:
            config = config | {"model": model_override}
        elif not (config.get("model") or "").strip():
            avail = config.get("available_models") or []
            if avail:
                config = config | {"model": str(avail[0]).strip()}
        is_vision = bool(body and body.vision)
        selection_key = f"{config_id}::{model_override}" if model_override else str(config_id)
        probe_timeout = (
            float(body.timeout)
            if body and body.timeout is not None
            else min(float(config.get("timeout") or 30.0), 30.0)
        )
        probe_config = config | {
            "timeout": probe_timeout,
            "max_retries": 0,
            "max_tokens": min(int(config.get("max_tokens") or 1024), 1024),
        }
        started = time.monotonic()
        try:
            base_model = llm.create_model(probe_config, strict_limits=True)
            if hasattr(base_model, "with_disable_thinking"):
                base_model = base_model.with_disable_thinking(True)
            if is_vision:
                resp = base_model.invoke([
                    LLMMessage(
                        role="user",
                        content="What is the dominant color of this image? Reply with one English color word.",
                        images_b64=[_TINY_VISION_PROBE_PNG_B64],
                    )
                ])
                answer = (resp.text or "").casefold().replace("*", "").strip()
                if not re.fullmatch(
                    r"(?:(?:the )?(?:dominant colou?r|colou?r|image|it) is |(?:主色调|颜色)(?:是|为)?)?"
                    r"(?:blue|蓝色?)\s*[.!。！]?", answer
                ):
                    res = {"ok": False, "error": "MODEL_VISION_UNCONFIRMED",
                           "detail": "未能确认模型识别出测试图的颜色，请检查图片是否经接口转发。"}
                    _save_model_health(identity, selection_key, res, vision=True)
                    return res
                res = {
                    "ok": True,
                    "model": llm.effective_model_id(config),
                    "tool_calling": True,
                    "latency_ms": round((time.monotonic() - started) * 1000),
                }
                _save_model_health(identity, selection_key, res, vision=True)
                return res
            probe_msg = [LLMMessage(role="user", content="Call connection_probe with value 'ok'.")]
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
                res = {"ok": False, "error": "MODEL_TOOL_CALLING_UNSUPPORTED"}
                _save_model_health(identity, selection_key, res, vision=False)
                return res
            res = {"ok": True, "model": llm.effective_model_id(config), "tool_calling": True,
                   "latency_ms": round((time.monotonic() - started) * 1000)}
            _save_model_health(identity, selection_key, res, vision=False)
            return res
        except Exception as exc:
            code = llm.error_code(exc)
            detail = _safe_error_detail(exc, config.get("api_key", ""))
            LOG.warning("Model test failed provider=%s model=%s code=%s detail=%s",
                        config.get("provider"), llm.effective_model_id(config), code, detail)
            res = {"ok": False, "error": code} if code == "INTERNAL_ERROR" else {"ok": False, "error": code, "detail": detail}
            _save_model_health(identity, selection_key, res, vision=is_vision)
            return res

    @app.post("/api/model-configs/recommend-roles")
    def recommend_roles(body: RecommendRolesInput, identity: str = Depends(owner)):
        if not body.candidates:
            return {"ok": False, "fallback": True, "reason": "无可用候选模型"}
        with db() as conn:
            rows = conn.execute(
                "SELECT * FROM model_configs WHERE owner=? ORDER BY is_default DESC, created_at, id",
                (identity,),
            ).fetchall()
        if not rows:
            return {"ok": False, "fallback": True, "reason": "尚未配置接口连接"}
        db_health = _load_model_health(identity)
        cfg_by_id = {row["id"]: llm.decrypt(row["config"]) for row in rows}
        # Only call the AI advisor if we have a fast known-healthy model (<= 6s); otherwise skip
        # straight to local heuristic ordering in 0ms instead of hanging on an untested/exhausted endpoint.
        advisor_cfg = None
        healthy_sorted = sorted(
            [
                (k, v)
                for k, v in db_health.items()
                if not k.endswith("::vision")
                and v.get("status") == "ok"
                and (not isinstance(v.get("latencyMs"), (int, float)) or v.get("latencyMs") <= 6000)
            ],
            key=lambda kv: kv[1].get("latencyMs") if isinstance(kv[1].get("latencyMs"), (int, float)) else 99999,
        )
        for sel_key, _ in healthy_sorted:
            cid, _, mid = sel_key.partition("::")
            base_cfg = cfg_by_id.get(cid)
            if base_cfg:
                advisor_cfg = (base_cfg | {"model": mid}) if mid else base_cfg
                if llm.effective_model_id(advisor_cfg):
                    break
        if advisor_cfg is None:
            return {"ok": False, "fallback": True, "reason": "已按本地能力规则快速排序"}
        probe_cfg = advisor_cfg | {
            "timeout": 6.0,
            "max_retries": 0,
            "max_tokens": 1024,
            "temperature": 0.0,
        }
        valid_values = {c.value for c in body.candidates}
        compact_list = []
        for c in body.candidates[:80]:
            h_db = db_health.get(c.value) or {}
            h_vis = db_health.get(f"{c.value}::vision") or {}
            h_status = c.health_status or h_db.get("status")
            h_lat = c.latency_ms if c.latency_ms is not None else h_db.get("latencyMs")
            vis_status = h_vis.get("status")
            compact_list.append({
                "value": c.value,
                "model_id": c.model_id,
                "provider": c.provider,
                "is_default": c.is_default,
                **({"health": h_status} if h_status else {}),
                **({"vision_health": vis_status} if vis_status else {}),
                **({"latency_ms": h_lat} if h_lat is not None else {}),
            })
        prompt = (
            "你是微流控 CAD 多 Agent 系统的模型调度顾问，遵循【性价比优先】原则。请根据下面用户已配置的模型列表，为 3 类角色各推荐最多 3 个最合适的候选（按优先顺序排列）：\n"
            "1. fast（工程审查 / 仿真分析）：辅助核对与快速检查角色，优先选择低单价、响应快、JSON 工具调用稳定的轻量模型（如 flash / mini / lite / turbo / haiku / plus）；\n"
            "2. strong（设计总控 / CAD 几何建模 / COMSOL 仿真）：核心规划与画图角色，必须优先选择需求理解、Python 代码与空间几何能力扎实、且价格适中的【中坚强模型】（如 deepseek-v4-pro / deepseek-v3 / glm-5.3 / kimi-k3 / minimax-m4 / claude-sonnet / gpt-4o / qwen3-coder），不要降档到 lite / mini / flash 等弱小模型；同时也避开价格极高或超长思考烧 Token 的模型（如 opus / o1 / o3 / reasoner / r1 / thinking / qwq / gpt-6），除非没有其他强模型可用；\n"
            "3. vision（图纸复核 / 仿真云图诊断）：优先选择轻量、高性价比且真正支持图像多模态输入的 VLM（如 glm-5v-turbo / qwen3-vl-plus / gemini-flash）。\n"
            "规则：\n"
            "- 只能从候选列表的 `value` 字段原样挑选；\n"
            "- 若某候选已标明 `health: \"timeout\"` 或 `health: \"error\"`（或视觉角色的 `vision_health` 非 `\"ok\"`），尽量避开（排在最后或不选）；\n"
            "- 严格只输出一个 JSON 对象，不要 markdown 代码块或额外解释，格式如下：\n"
            "{\"fast\": [\"value1\", \"value2\"], \"strong\": [\"value1\", \"value2\"], \"vision\": [\"value1\", \"value2\"], \"reason\": \"一句话中文说明性价比推荐依据\"}\n\n"
            f"候选模型列表：\n{llm.encode(compact_list)}"
        )
        try:
            advisor = llm.create_model(probe_cfg, strict_limits=True).with_disable_thinking(True)
            resp = advisor.invoke([LLMMessage(role="user", content=prompt)])
            raw_text = (resp.text or "").strip()
            m_json = re.search(r"\{[\s\S]*\}", raw_text)
            if not m_json:
                return {"ok": False, "fallback": True, "reason": "智能推荐结果解析失败，已自动回退本地规则"}
            import json as _json
            parsed = _json.loads(m_json.group(0))
            def _filter_vals(key: str) -> list[str]:
                arr = parsed.get(key)
                if not isinstance(arr, list):
                    return []
                out: list[str] = []
                for v in arr:
                    if isinstance(v, str) and v in valid_values and v not in out:
                        out.append(v)
                    if len(out) >= 4:
                        break
                return out
            return {
                "ok": True,
                "advisor_model": advisor_cfg.get("model", ""),
                "fast": _filter_vals("fast"),
                "strong": _filter_vals("strong"),
                "vision": _filter_vals("vision"),
                "reason": str(parsed.get("reason") or "").strip()[:200],
            }
        except Exception as exc:
            LOG.warning("AI role recommendation failed (falling back to local heuristic): %s", exc)
            return {"ok": False, "fallback": True, "reason": "智能推荐暂不可用，已自动回退本地规则"}

    @app.post("/api/model-configs/discover")
    def discover_draft(body: DiscoverModelsInput, identity: str = Depends(owner)):
        api_key = (body.api_key or "").strip()
        base_url = (body.base_url or "").strip()
        if not api_key and body.config_id:
            with db() as conn:
                saved = llm.decrypt(owned(conn, body.config_id, identity)["config"])
            saved_base = (saved.get("base_url") or "").strip().rstrip("/")
            req_base = (base_url or saved_base).strip().rstrip("/")
            if body.provider != saved.get("provider") or req_base != saved_base:
                raise HTTPException(422, "API_KEY_REQUIRED_FOR_NEW_ENDPOINT")
            api_key = saved.get("api_key", "")
            base_url = saved.get("base_url", "")
        if not api_key and body.provider != "ollama":
            raise HTTPException(422, "API_KEY_REQUIRED")
        try:
            model_ids, has_more = _fetch_remote_models(body.provider, base_url, api_key)
            return {
                "models": [{"id": mid} for mid in model_ids],
                "has_more": has_more,
            }
        except HTTPException:
            raise
        except httpx.InvalidURL:
            raise HTTPException(422, "INVALID_BASE_URL") from None
        except Exception as exc:
            status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
            raise HTTPException(502, "MODEL_LIST_UNAVAILABLE" if status in {404, 405} else llm.error_code(exc)) from None

    @app.get("/api/model-configs/{config_id}/models")
    def models(config_id: ID, identity: str = Depends(owner)):
        with db() as conn:
            config = llm.decrypt(owned(conn, config_id, identity)["config"])
        try:
            model_ids, has_more = _fetch_remote_models(
                config["provider"], config["base_url"], config["api_key"], config.get("timeout", 20.0)
            )
            with db(write=True) as conn:
                row = owned(conn, config_id, identity)
                latest = llm.decrypt(row["config"])
                latest["available_models"] = model_ids[:500]
                conn.execute("UPDATE model_configs SET config=? WHERE id=?", (llm.encrypt(latest), config_id))
            return {
                "models": [{"id": mid} for mid in model_ids],
                "has_more": has_more,
            }
        except HTTPException:
            raise
        except httpx.InvalidURL:
            raise HTTPException(422, "INVALID_BASE_URL") from None
        except Exception as exc:
            # Some compatible services do not implement model discovery; IDs can be configured manually.
            status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
            raise HTTPException(502, "MODEL_LIST_UNAVAILABLE" if status in {404, 405} else llm.error_code(exc)) from None
