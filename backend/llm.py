"""Provider configuration, encrypted credentials and shared chat model factory."""
import os
from contextlib import contextmanager
from contextvars import ContextVar
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
from filelock import FileLock
from langchain_openai import ChatOpenAI
from pydantic import Field, SecretStr, model_validator

from backend.schema import Strict
from backend.storage import encode, root, uid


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
    model: str = Field(min_length=1, max_length=200)
    base_url: str | None = Field(default=None, max_length=2000)
    api_key: SecretStr | None = None
    available_models: list[str] = Field(default_factory=list, max_length=500)
    temperature: float | None = Field(default=None, ge=0, le=2, allow_inf_nan=False)
    max_tokens: int = Field(default=4096, ge=1, le=131072)
    timeout: float = Field(default=180, ge=1, le=600, allow_inf_nan=False)
    max_retries: int = Field(default=1, ge=0, le=3)

    @model_validator(mode="after")
    def validate_provider(self):
        if self.provider not in PROVIDERS:
            raise ValueError("Unsupported provider")
        base = (self.base_url or PROVIDERS[self.provider][2] or "").strip().rstrip("/")
        if PROVIDERS[self.provider][1] == "anthropic" and base.endswith("/v1"):
            base = base[:-3].rstrip("/")
        self.base_url = base
        parsed = urlsplit(self.base_url)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname or
                parsed.username or parsed.password or parsed.query or parsed.fragment):
            raise ValueError("Provide an HTTP(S) API base URL without credentials, query or fragment")
        self.available_models = list(dict.fromkeys(
            m.strip() for m in self.available_models if isinstance(m, str) and m.strip()
        ))[:500]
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
    return config | {"id": row["id"], "is_default": bool(row["is_default"]),
                     "has_api_key": has_key, "created_at": row["created_at"]}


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


def selected_config_summary(conn, owner):
    row = conn.execute("SELECT * FROM model_configs WHERE owner=? AND is_default=1", (owner,)).fetchone()
    if row is not None:
        config = decrypt(row["config"])
        return {
            "name": config["name"],
            "provider": config["provider"],
            "model": config["model"],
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


active_config = ContextVar("flowchip_model_config", default=None)
active_session = ContextVar("flowchip_model_session", default=None)


@contextmanager
def use_config(config, session_id=None):
    token = active_config.set(config)
    session_token = active_session.set(session_id)
    try:
        yield
    finally:
        active_config.reset(token)
        active_session.reset(session_token)


def provider_headers(config):
    if config["provider"] == "opencode_go":
        return {"User-Agent": "FlowChip-Studio/0.1", "x-opencode-session": "flowchip_" + (active_session.get() or uid())}
    return {}


def create_model(config=None):
    config = config or active_config.get() or environment_config()
    if not config:
        raise RuntimeError("MODEL_NOT_CONFIGURED")
    provider_info = PROVIDERS.get(config["provider"])
    if not provider_info:
        raise RuntimeError("MODEL_NOT_CONFIGURED")
    options = {key: config[key] for key in ("model", "base_url", "timeout", "max_retries", "max_tokens")}
    min_timeout = float((os.getenv("FLOWCHIP_LLM_MIN_TIMEOUT") or "").strip() or "180")
    min_max_tokens = int((os.getenv("FLOWCHIP_LLM_MIN_MAX_TOKENS") or "").strip() or "4096")
    options["timeout"] = max(float(options.get("timeout") or 0), min_timeout)
    options["max_tokens"] = max(int(options.get("max_tokens") or 0), min_max_tokens)
    options["api_key"] = config["api_key"] or "ollama"
    if config.get("temperature") is not None:
        options["temperature"] = config["temperature"]
    headers = provider_headers(config)
    if headers:
        options["default_headers"] = headers
    if provider_info[1] == "anthropic":
        from langchain_anthropic import ChatAnthropic
        return ChatAnthropic(**options)
    return ChatOpenAI(**options)


def error_code(exc):
    """Return stable errors without reflecting upstream messages or credentials."""
    status = getattr(exc, "status_code", None)
    if status is None and getattr(exc, "response", None) is not None:
        status = getattr(exc.response, "status_code", None)
    exc_name = type(exc).__name__
    exc_mod = type(exc).__module__ or ""

    if status in {401, 403}:
        return "MODEL_AUTH_FAILED"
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
    if isinstance(exc, ConnectionError) or "Connect" in exc_name or "Connection" in exc_name:
        return "MODEL_CONNECTION_ERROR"
    if exc_mod.startswith(("openai", "anthropic", "httpx", "httpcore", "urllib3")):
        return "MODEL_REQUEST_FAILED"
    return "INTERNAL_ERROR"