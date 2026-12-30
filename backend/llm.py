"""Provider configuration, encrypted credentials and shared chat model factory."""
import logging
import os
from contextlib import contextmanager
from contextvars import ContextVar
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
from filelock import FileLock
from pydantic import Field, SecretStr, model_validator

from backend.llm_client import NativeChatModel
from backend.schema import Strict
from backend.storage import db, encode, now, root, uid

LOG = logging.getLogger("flowchip.llm")


PROVIDERS = {
    "openai": ("OpenAI", "openai", "https://api.openai.com/v1"),
    "anthropic": ("Anthropic Claude", "anthropic", "https://api.anthropic.com"),
    "gemini": ("Google Gemini", "openai", "https://generativelanguage.googleapis.com/v1beta/openai"),
    "qwen": ("通义千问 / 百炼", "openai", "https://dashscope.aliyuncs.com/compatible-mode/v1"),
    "deepseek": ("DeepSeek", "openai", "https://api.deepseek.com"),
    "moonshot": ("Moonshot / Kimi", "openai", "https://api.moonshot.cn/v1"),
    "glm": ("智谱 GLM", "openai", "https://open.bigmodel.cn/api/paas/v4"),
    "doubao": ("豆包 / 火山方舟", "openai", "https://ark.cn-beijing.volces.com/api/v3"),
    "siliconflow": ("硅基流动", "openai", "https://api.siliconflow.cn/v1"),
    "openrouter": ("OpenRouter", "openai", "https://openrouter.ai/api/v1"),
    "opencode_go": ("OpenCode Go", "openai", "https://opencode.ai/inference/go/openai/v1"),
    "azure": ("Azure OpenAI v1", "openai", None),
    "ollama": ("Ollama", "openai", "http://localhost:11434/v1"),
    "custom": ("自定义 OpenAI 兼容接口", "openai", None),
}


class ModelConfig(Strict):
    name: str = Field(min_length=1, max_length=120)
    provider: str = Field(max_length=40)
    model: str = Field(default="", max_length=200)
    base_url: str | None = Field(default=None, max_length=2000)
    api_key: SecretStr | None = None
    available_models: list[str] = Field(default_factory=list, max_length=500)
    temperature: float | None = Field(default=None, ge=0, le=2, allow_inf_nan=False)
    max_tokens: int = Field(default=16384, ge=1, le=131072)
    timeout: float = Field(default=180, ge=1, le=600, allow_inf_nan=False)
    max_retries: int = Field(default=1, ge=0, le=3)

    @model_validator(mode="after")
    def validate_provider(self):
        if self.provider not in PROVIDERS:
            raise ValueError("Unsupported provider")
        base = (self.base_url or PROVIDERS[self.provider][2] or "").strip().rstrip("/")
        if base.endswith("/chat/completions"):
            base = base[:-len("/chat/completions")].rstrip("/")
        if PROVIDERS[self.provider][1] == "anthropic" and base.endswith("/v1"):
            base = base[:-3].rstrip("/")
        self.base_url = base
        parsed = urlsplit(self.base_url)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname or
                parsed.username or parsed.password or parsed.query or parsed.fragment):
            raise ValueError("Provide an HTTP(S) API base URL without credentials, query or fragment")
        self.model = (self.model or "").strip()
        self.available_models = list(dict.fromkeys(
            m.strip() for m in self.available_models if isinstance(m, str) and m.strip()
        ))[:500]
        if not self.model and not self.available_models:
            raise ValueError("请先拉取模型列表或手动填写至少一个模型 ID")
        return self

    def private_dict(self):
        return self.model_dump(mode="json", exclude={"api_key"}) | {
            "api_key": self.api_key.get_secret_value().strip() if self.api_key else "",
        }


def cipher():
    directory = root()
    directory.mkdir(parents=True, exist_ok=True)
    with FileLock(str(directory / "llm-key.lock")):
        path = directory / "llm.key"
        if not path.exists():
            with path.open("xb") as output:
                os.chmod(path, 0o600)
                output.write(Fernet.generate_key())
        return Fernet(path.read_bytes())


def encrypt(config):
    return cipher().encrypt(encode(config).encode()).decode()


def decrypt(value):
    import json
    return json.loads(cipher().decrypt(value.encode()))


def public_config(row):
    config = decrypt(row["config"])
    has_key = bool(config.pop("api_key", ""))
    config.setdefault("available_models", [])
    tier = row["tier"] if "tier" in row.keys() and row["tier"] else "main"
    return config | {"id": row["id"], "is_default": bool(row["is_default"]),
                     "tier": tier, "has_api_key": has_key, "created_at": row["created_at"]}


def environment_config():
    provider = (os.getenv("FLOWCHIP_LLM_PROVIDER") or "").strip() or "qwen"
    key = (os.getenv("FLOWCHIP_LLM_KEY") or os.getenv("DASHSCOPE_API_KEY") or "").strip()
    if not key and provider != "ollama":
        return None
    model_name = (os.getenv("FLOWCHIP_LLM_MODEL") or "").strip() or "qwen-plus"
    base_url = (os.getenv("FLOWCHIP_LLM_BASE_URL") or "").strip() or None
    return ModelConfig(
        name="Environment", provider=provider,
        model=model_name, api_key=key,
        base_url=base_url,
    ).private_dict()


def selected_config(conn, owner, config_id=None):
    if config_id:
        row = conn.execute("SELECT * FROM model_configs WHERE id=? AND owner=?", (config_id, owner)).fetchone()
        if row is None:
            raise LookupError("MODEL_CONFIG_NOT_FOUND")
    else:
        row = conn.execute("SELECT * FROM model_configs WHERE owner=? AND is_default=1", (owner,)).fetchone()
    return decrypt(row["config"]) if row else environment_config()


def effective_model_id(config: dict) -> str:
    m = (config.get("model") or "").strip()
    if m:
        return m
    avail = config.get("available_models") or []
    return str(avail[0]).strip() if avail else ""


def selected_config_summary(conn, owner):
    row = conn.execute("SELECT * FROM model_configs WHERE owner=? AND is_default=1", (owner,)).fetchone()
    if row is not None:
        config = decrypt(row["config"])
        return {
            "name": config["name"],
            "provider": config["provider"],
            "model": effective_model_id(config),
            "source": "user",
        }
    env_cfg = environment_config()
    if env_cfg is not None:
        return {
            "name": env_cfg["name"],
            "provider": env_cfg["provider"],
            "model": env_cfg["model"],
            "source": "env",
        }
    return None


def selected_fast_config(conn, owner):
    row = conn.execute(
        "SELECT * FROM model_configs WHERE owner=? AND tier='fast' ORDER BY created_at DESC LIMIT 1",
        (owner,),
    ).fetchone()
    return decrypt(row["config"]) if row else None


active_config = ContextVar("flowchip_model_config", default=None)
active_fast_config = ContextVar("flowchip_fast_model_config", default=None)
active_session = ContextVar("flowchip_model_session", default=None)
active_usage_context = ContextVar("flowchip_usage_context", default=None)


@contextmanager
def use_config(config, session_id=None, *, owner=None, project_id=None, run_id=None, fast_config=None):
    token = active_config.set(config)
    fast_token = active_fast_config.set(fast_config)
    session_token = active_session.set(session_id)
    usage_token = active_usage_context.set(
        {"owner": owner, "project_id": project_id, "run_id": run_id}
        if (owner or project_id or run_id)
        else None
    )
    try:
        yield
    finally:
        active_config.reset(token)
        active_fast_config.reset(fast_token)
        active_session.reset(session_token)
        active_usage_context.reset(usage_token)


def extract_token_usage(response) -> dict[str, int]:
    """Extract normalized token counts from a LangChain AIMessage across providers."""
    input_tokens = 0
    output_tokens = 0
    cached_tokens = 0
    total_tokens = 0

    usage = getattr(response, "usage_metadata", None)
    if isinstance(usage, dict):
        input_tokens = int(usage.get("input_tokens") or 0)
        output_tokens = int(usage.get("output_tokens") or 0)
        total_tokens = int(usage.get("total_tokens") or 0)
        details = usage.get("input_token_details")
        if isinstance(details, dict):
            cached_tokens = int(details.get("cache_read") or 0)

    if not (input_tokens or output_tokens or total_tokens):
        meta = getattr(response, "response_metadata", None) or {}
        raw = meta.get("token_usage") or meta.get("usage") or {}
        if isinstance(raw, dict):
            input_tokens = int(raw.get("prompt_tokens") or raw.get("input_tokens") or 0)
            output_tokens = int(raw.get("completion_tokens") or raw.get("output_tokens") or 0)
            total_tokens = int(raw.get("total_tokens") or 0)
            prompt_details = raw.get("prompt_tokens_details")
            if isinstance(prompt_details, dict):
                cached_tokens = int(prompt_details.get("cached_tokens") or 0)
            elif "cache_read_input_tokens" in raw:
                cached_tokens = int(raw.get("cache_read_input_tokens") or 0)

    if not total_tokens and (input_tokens or output_tokens):
        total_tokens = input_tokens + output_tokens

    return {
        "input_tokens": max(0, input_tokens),
        "output_tokens": max(0, output_tokens),
        "cached_tokens": max(0, cached_tokens),
        "total_tokens": max(0, total_tokens),
    }


def record_usage(response, stage: str, latency_ms: int = 0, config=None):
    """Persist token usage for an LLM call into llm_usage (best-effort)."""
    ctx = active_usage_context.get() or {}
    cfg = config or active_config.get() or environment_config() or {}
    owner_id = ctx.get("owner")
    project_id = ctx.get("project_id")
    run_id = ctx.get("run_id")

    if not owner_id and run_id:
        try:
            with db() as conn:
                row = conn.execute(
                    "SELECT p.owner, r.project_id FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.id=?",
                    (run_id,),
                ).fetchone()
                if row is not None:
                    owner_id = row["owner"]
                    project_id = project_id or row["project_id"]
        except Exception:
            pass

    if not owner_id:
        return

    counts = extract_token_usage(response)
    provider = str(cfg.get("provider") or "unknown")[:40]
    model_name = str(cfg.get("model") or "unknown")[:200]
    try:
        with db(write=True) as conn:
            conn.execute(
                """INSERT INTO llm_usage(
                    id, owner, project_id, run_id, stage, provider, model,
                    input_tokens, output_tokens, cached_tokens, total_tokens,
                    latency_ms, created_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    uid(),
                    owner_id,
                    project_id,
                    run_id,
                    stage,
                    provider,
                    model_name,
                    counts["input_tokens"],
                    counts["output_tokens"],
                    counts["cached_tokens"],
                    counts["total_tokens"],
                    max(0, int(latency_ms)),
                    now(),
                ),
            )
    except Exception as exc:
        LOG.warning("Failed to record llm_usage for run=%s stage=%s: %s", run_id, stage, exc)


def provider_headers(config):
    if config["provider"] == "opencode_go":
        return {"User-Agent": "FlowChip-Studio/0.1", "x-opencode-session": "flowchip_" + (active_session.get() or uid())}
    return {}


def create_model(config=None, *, tier: str = "main", strict_limits: bool = False):
    if config is None and tier == "fast":
        config = active_fast_config.get()
    config = config or active_config.get() or environment_config()
    if not config:
        raise RuntimeError("MODEL_NOT_CONFIGURED")
    provider_info = PROVIDERS.get(config["provider"])
    if not provider_info:
        raise RuntimeError("MODEL_NOT_CONFIGURED")
    model_name = effective_model_id(config)
    if not model_name:
        raise RuntimeError("MODEL_NOT_CONFIGURED")
    if config["provider"] == "gemini" and isinstance(model_name, str) and model_name.startswith("models/"):
        model_name = model_name[len("models/"):]
    if tier == "fast":
        fast_override = (os.getenv("FLOWCHIP_FAST_LLM_MODEL") or "").strip()
        if fast_override:
            model_name = fast_override
    if strict_limits:
        timeout = max(3.0, float(config.get("timeout") or 15.0))
        max_tokens = max(64, int(config.get("max_tokens") or 1024))
    else:
        min_timeout = float((os.getenv("FLOWCHIP_LLM_MIN_TIMEOUT") or "").strip() or "180")
        min_max_tokens = int((os.getenv("FLOWCHIP_LLM_MIN_MAX_TOKENS") or "").strip() or "16384")
        timeout = max(float(config.get("timeout") or 0), min_timeout)
        max_tokens = max(int(config.get("max_tokens") or 0), min_max_tokens)
    headers = provider_headers(config)
    return NativeChatModel(
        protocol=provider_info[1],
        model=model_name,
        api_key=config["api_key"] or "ollama",
        base_url=config.get("base_url"),
        timeout=timeout,
        max_retries=int(config.get("max_retries") if config.get("max_retries") is not None else 1),
        max_tokens=max_tokens,
        temperature=config.get("temperature"),
        default_headers=headers or None,
    )


def error_code(exc):
    """Return stable errors without reflecting upstream messages or credentials."""
    status = getattr(exc, "status_code", None)
    if status is None and getattr(exc, "response", None) is not None:
        status = getattr(exc.response, "status_code", None)
    exc_name = type(exc).__name__
    exc_mod = type(exc).__module__ or ""

    if status in {401, 403}:
        return "MODEL_AUTH_FAILED"
    if status == 402:
        return "MODEL_INSUFFICIENT_BALANCE"
    if status == 429:
        return "MODEL_RATE_LIMITED"
    if status == 404:
        return "MODEL_OR_ENDPOINT_NOT_FOUND"
    if status in {400, 422}:
        return "MODEL_BAD_REQUEST"
    if isinstance(status, int) and status >= 500:
        return "MODEL_UPSTREAM_ERROR"
    if isinstance(exc, TimeoutError) or "Timeout" in exc_name:
        return "MODEL_TIMEOUT"
    if (
        isinstance(exc, ConnectionError)
        or "Connect" in exc_name
        or "Connection" in exc_name
        or "Proxy" in exc_name
        or "SSL" in exc_name
        or "RemoteProtocol" in exc_name
        or "ReadError" in exc_name
    ):
        return "MODEL_CONNECTION_ERROR"
    if exc_mod.startswith(("openai", "anthropic", "httpx", "httpcore", "urllib3")):
        return "MODEL_REQUEST_FAILED"
    return "INTERNAL_ERROR"