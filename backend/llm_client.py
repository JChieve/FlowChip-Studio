"""Framework-free native LLM client for FlowChip Studio v2.0.

Directly wraps `openai.OpenAI` and `anthropic.Anthropic` with zero LangChain/LangGraph
dependencies. Provides:
- Unified `LLMMessage`, `ToolDef`, `LLMResponse` across OpenAI-compatible & Anthropic APIs
- Automatic Pydantic -> OpenAI / Anthropic tool JSON Schema conversion
- Normalized `usage_metadata` (including cached_tokens)
- Compatible `.bind_tools(...)` / `.invoke(...)` interface for seamless migration & testing
"""
from __future__ import annotations

import inspect
import json
import logging
import os
import threading
import time
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, Callable, Sequence

import httpx
from pydantic import BaseModel, create_model

LOG = logging.getLogger("flowchip.llm_client")


class StreamPreemptedError(RuntimeError):
    """Raised when an active streaming LLM call is preempted by a user pause/steer/cancel signal."""


active_abort_check: ContextVar[Callable[[], bool] | None] = ContextVar("active_abort_check", default=None)

# Remember (base_url, model) pairs whose gateway rejects OpenAI `reasoning_effort` with HTTP 400/422
# so we don't waste round-trips and can jump straight to `disable_thinking` on runaway reasoning.
_UNSUPPORTED_REASONING_EFFORT: set[tuple[str, str]] = set()
_ANTHROPIC_PROTOCOL_ENDPOINTS: set[tuple[str, str]] = set()
_UNSUPPORTED_LOCK = threading.Lock()


def _is_reasoning_effort_unsupported(key: tuple[str, str]) -> bool:
    with _UNSUPPORTED_LOCK:
        return key in _UNSUPPORTED_REASONING_EFFORT


def _mark_reasoning_effort_unsupported(key: tuple[str, str]) -> None:
    with _UNSUPPORTED_LOCK:
        _UNSUPPORTED_REASONING_EFFORT.add(key)


def _needs_anthropic_protocol(key: tuple[str, str]) -> bool:
    with _UNSUPPORTED_LOCK:
        return key in _ANTHROPIC_PROTOCOL_ENDPOINTS


def _mark_needs_anthropic_protocol(key: tuple[str, str]) -> None:
    with _UNSUPPORTED_LOCK:
        _ANTHROPIC_PROTOCOL_ENDPOINTS.add(key)


def _is_anthropic_messages_required(exc: Exception) -> bool:
    status = getattr(exc, "status_code", None)
    if status is None and getattr(exc, "response", None) is not None:
        status = getattr(exc.response, "status_code", None)
    if status not in {400, 404, 422}:
        return False
    msg = str(exc).lower()
    return (
        "anthropic messages" in msg
        or "messages shape" in msg
        or ("must be called via" in msg and "/messages" in msg)
        or ("use" in msg and "/v1/messages" in msg)
    )


def _is_stream_max_tokens_error(exc: Exception) -> bool:
    """Detect non-standard gateways that emit an in-stream APIError instead of finish_reason='length'."""
    msg = str(exc).lower()
    return (
        "输出长度已达上限" in msg
        or "思考模型的推理" in msg
        or ("max_tokens" in msg and ("上限" in msg or "limit" in msg or "exceed" in msg or "调大" in msg))
        or ("reasoning effort" in msg and ("max_tokens" in msg or "limit" in msg or "上限" in msg))
        or "output token limit" in msg
        or "maximum output length" in msg
    )


def _is_transient_stream_error(exc: Exception) -> bool:
    """Detect transient mid-stream gateway/network errors safe to retry."""
    status = getattr(exc, "status_code", None)
    if status is None and getattr(exc, "response", None) is not None:
        status = getattr(exc.response, "status_code", None)
    if status in {400, 401, 403, 404, 422}:
        return False
    msg = str(exc).lower()
    if any(k in msg for k in ("weekly usage limit", "monthly usage limit", "insufficient_quota", "quota exceeded", "not_in_plan")):
        return False
    if isinstance(status, int) and status >= 500:
        return True
    name = type(exc).__name__
    if name in {"RemoteProtocolError", "ReadError", "ChunkedEncodingError", "APIConnectionError", "InternalServerError"}:
        return True
    if name == "APIError" and status is None:
        return True
    return any(k in msg for k in ("未知错误", "请重试", "bad gateway", "overloaded", "server error", "connection reset", "incomplete chunked read"))


def _anthropic_base_url(base_url: str | None) -> str | None:
    if not base_url:
        return None
    clean = base_url.strip().rstrip("/")
    if clean.endswith("/chat/completions"):
        clean = clean[: -len("/chat/completions")].rstrip("/")
    if clean.endswith("/openai/v1"):
        clean = clean[: -len("/openai/v1")].rstrip("/")
    elif clean.endswith("/v1"):
        clean = clean[:-3].rstrip("/")
    return clean or None


@dataclass
class LLMMessage:
    role: str  # "system" | "user" | "assistant" | "tool"
    content: str = ""
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    tool_call_id: str | None = None
    name: str | None = None
    images_b64: list[str] = field(default_factory=list)  # Optional base64 PNGs for VLM visual critic
    response_metadata: dict[str, Any] = field(default_factory=dict)
    invalid_tool_calls: list[dict[str, Any]] = field(default_factory=list)

    @property
    def text(self) -> str:
        return self.content or ""


class SystemMessage(LLMMessage):
    def __init__(self, content: str = "", **kwargs: Any):
        super().__init__(role="system", content=content, **kwargs)


class HumanMessage(LLMMessage):
    def __init__(self, content: str = "", **kwargs: Any):
        super().__init__(role="user", content=content, **kwargs)


class AIMessage(LLMMessage):
    def __init__(self, content: str = "", tool_calls: list[dict[str, Any]] | None = None, **kwargs: Any):
        super().__init__(role="assistant", content=content, tool_calls=list(tool_calls or []), **kwargs)


class ToolMessage(LLMMessage):
    def __init__(self, content: str = "", tool_call_id: str | None = None, **kwargs: Any):
        super().__init__(role="tool", content=content, tool_call_id=tool_call_id, **kwargs)


class SimpleTool:
    """Zero-dependency replacement for langchain_core.tools.tool."""

    def __init__(self, fn: Callable[..., Any]):
        self._fn = fn
        self.name: str = fn.__name__
        self.description: str = (inspect.getdoc(fn) or f"Invoke {fn.__name__}").strip()
        sig = inspect.signature(fn)
        fields: dict[str, Any] = {}
        for pname, param in sig.parameters.items():
            ann = Any if param.annotation is inspect.Parameter.empty else param.annotation
            default = ... if param.default is inspect.Parameter.empty else param.default
            fields[pname] = (ann, default)
        self._schema_cls: type[BaseModel] = create_model(f"{fn.__name__}Input", **fields)

    def get_input_schema(self) -> type[BaseModel]:
        return self._schema_cls

    def invoke(self, args: dict[str, Any]) -> Any:
        validated = self._schema_cls.model_validate(args)
        return self._fn(**{k: getattr(validated, k) for k in self._schema_cls.model_fields})

    def __call__(self, *args: Any, **kwargs: Any) -> Any:
        return self._fn(*args, **kwargs)


def tool(fn: Callable[..., Any]) -> SimpleTool:
    return SimpleTool(fn)


@dataclass
class LLMResponse:
    content: str = ""
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    invalid_tool_calls: list[dict[str, Any]] = field(default_factory=list)
    response_metadata: dict[str, Any] = field(default_factory=dict)
    usage_metadata: dict[str, Any] = field(default_factory=dict)

    @property
    def text(self) -> str:
        return self.content or ""


def _python_type_to_schema(ann: Any) -> dict[str, Any]:
    if ann is str:
        return {"type": "string"}
    if ann is int:
        return {"type": "integer"}
    if ann is float:
        return {"type": "number"}
    if ann is bool:
        return {"type": "boolean"}
    if inspect.isclass(ann) and issubclass(ann, BaseModel):
        return ann.model_json_schema()
    origin = getattr(ann, "__origin__", None)
    args = getattr(ann, "__args__", ())
    if origin is list and args:
        return {"type": "array", "items": _python_type_to_schema(args[0])}
    if origin is dict:
        return {"type": "object"}
    return {"type": "object"}


def tool_to_openai_schema(tool_obj: Any) -> dict[str, Any]:
    """Convert a ToolDef, Pydantic model, or plain Python function into an OpenAI tool schema."""
    if isinstance(tool_obj, dict) and tool_obj.get("type") == "function":
        return tool_obj
    if isinstance(tool_obj, ToolDef):
        return {
            "type": "function",
            "function": {
                "name": tool_obj.name,
                "description": tool_obj.description,
                "parameters": tool_obj.parameters,
            },
        }
    if hasattr(tool_obj, "get_input_schema") and hasattr(tool_obj, "name"):
        schema_cls = tool_obj.get_input_schema()
        return {
            "type": "function",
            "function": {
                "name": str(tool_obj.name),
                "description": str(getattr(tool_obj, "description", "") or f"Invoke {tool_obj.name}"),
                "parameters": schema_cls.model_json_schema(),
            },
        }
    if callable(tool_obj):
        name = getattr(tool_obj, "__name__", "tool")
        doc = (inspect.getdoc(tool_obj) or f"Invoke {name}").strip()
        sig = inspect.signature(tool_obj)
        props: dict[str, Any] = {}
        required: list[str] = []
        for pname, param in sig.parameters.items():
            props[pname] = _python_type_to_schema(param.annotation)
            if param.default is inspect.Parameter.empty:
                required.append(pname)
        return {
            "type": "function",
            "function": {
                "name": name,
                "description": doc,
                "parameters": {
                    "type": "object",
                    "properties": props,
                    "required": required,
                },
            },
        }
    raise TypeError(f"Unsupported tool definition: {type(tool_obj).__name__}")


def tool_to_anthropic_schema(tool_obj: Any) -> dict[str, Any]:
    oai = tool_to_openai_schema(tool_obj)["function"]
    return {
        "name": oai["name"],
        "description": oai.get("description", ""),
        "input_schema": oai.get("parameters", {"type": "object", "properties": {}}),
    }


@dataclass(frozen=True)
class ToolDef:
    name: str
    description: str
    parameters: dict[str, Any]

    @classmethod
    def from_pydantic(cls, name: str, description: str, model_cls: type[BaseModel], *, wrap_key: str | None = None) -> "ToolDef":
        schema = model_cls.model_json_schema()
        if wrap_key:
            defs = schema.pop("$defs", None)
            params: dict[str, Any] = {
                "type": "object",
                "properties": {wrap_key: schema},
                "required": [wrap_key],
            }
            if defs:
                params["$defs"] = defs
        else:
            params = schema
        return cls(name=name, description=description, parameters=params)


def _normalize_messages(messages: str | Sequence[Any]) -> list[LLMMessage]:
    if isinstance(messages, str):
        return [LLMMessage(role="user", content=messages)]
    normalized: list[LLMMessage] = []
    for msg in messages:
        if isinstance(msg, LLMMessage):
            normalized.append(msg)
        elif isinstance(msg, LLMResponse):
            normalized.append(LLMMessage(role="assistant", content=msg.content, tool_calls=msg.tool_calls))
        elif isinstance(msg, dict):
            normalized.append(
                LLMMessage(
                    role=str(msg.get("role", "user")),
                    content=str(msg.get("content") or ""),
                    tool_calls=list(msg.get("tool_calls") or []),
                    tool_call_id=msg.get("tool_call_id"),
                )
            )
        else:
            # Duck-type compatibility with message objects having `.content`
            cls_name = type(msg).__name__.lower()
            role = "user"
            if "system" in cls_name:
                role = "system"
            elif "ai" in cls_name or "assistant" in cls_name:
                role = "assistant"
            elif "tool" in cls_name:
                role = "tool"
            normalized.append(
                LLMMessage(
                    role=role,
                    content=str(getattr(msg, "content", "") or ""),
                    tool_calls=list(getattr(msg, "tool_calls", None) or []),
                    tool_call_id=getattr(msg, "tool_call_id", None),
                )
            )
    return normalized


def _reasoning_usage(usage):
    details = getattr(usage, "completion_tokens_details", None) or getattr(usage, "output_tokens_details", None)
    n = details.get("reasoning_tokens") if isinstance(details, dict) else getattr(details, "reasoning_tokens", None)
    if n is None:
        n = getattr(usage, "reasoning_tokens", None)
    return {"reasoning_tokens": n} if isinstance(n, int) else {}


class NativeChatModel:
    """Lightweight native chat client supporting OpenAI-compatible and Anthropic protocols."""

    def __init__(
        self,
        *,
        protocol: str,
        model: str,
        api_key: str,
        base_url: str | None = None,
        timeout: float = 180.0,
        max_retries: int = 1,
        max_tokens: int = 8192,
        temperature: float | None = None,
        default_headers: dict[str, str] | None = None,
        http_client: httpx.Client | None = None,
        tools: list[Any] | None = None,
        tool_choice: str | None = None,
        reasoning_effort: str | None = None,
        disable_thinking: bool = False,
    ):
        self.protocol = protocol
        self.model = model
        self.api_key = api_key
        self.base_url = base_url
        self.timeout = timeout
        self.max_retries = max_retries
        self.max_tokens = max_tokens
        self.temperature = temperature
        self.default_headers = dict(default_headers or {})
        self.http_client = http_client
        self._tools: list[Any] = list(tools or [])
        self._tool_choice: str | None = tool_choice
        self.reasoning_effort: str | None = reasoning_effort
        self.disable_thinking: bool = bool(disable_thinking)
        self.client: Any = None  # Allows test transport injection
        self._client: Any = None  # Allows Anthropic test transport injection

    @property
    def kwargs(self) -> dict[str, Any]:
        return {"tools": [tool_to_openai_schema(t) for t in self._tools]}

    def bind_tools(self, tools: Sequence[Any], *, tool_choice: str | None = None) -> "NativeChatModel":
        clone = NativeChatModel(
            protocol=self.protocol,
            model=self.model,
            api_key=self.api_key,
            base_url=self.base_url,
            timeout=self.timeout,
            max_retries=self.max_retries,
            max_tokens=self.max_tokens,
            temperature=self.temperature,
            default_headers=self.default_headers,
            http_client=self.http_client,
            tools=list(tools),
            tool_choice=tool_choice,
            reasoning_effort=self.reasoning_effort,
            disable_thinking=self.disable_thinking,
        )
        clone.client = self.client
        clone._client = self._client
        return clone

    def with_max_tokens(self, max_tokens: int) -> "NativeChatModel":
        clone = NativeChatModel(
            protocol=self.protocol,
            model=self.model,
            api_key=self.api_key,
            base_url=self.base_url,
            timeout=self.timeout,
            max_retries=self.max_retries,
            max_tokens=int(max_tokens),
            temperature=self.temperature,
            default_headers=self.default_headers,
            http_client=self.http_client,
            tools=list(self._tools),
            tool_choice=self._tool_choice,
            reasoning_effort=self.reasoning_effort,
            disable_thinking=self.disable_thinking,
        )
        clone.client = self.client
        clone._client = self._client
        return clone

    def with_reasoning_effort(self, reasoning_effort: str | None) -> "NativeChatModel":
        clone = NativeChatModel(
            protocol=self.protocol,
            model=self.model,
            api_key=self.api_key,
            base_url=self.base_url,
            timeout=self.timeout,
            max_retries=self.max_retries,
            max_tokens=self.max_tokens,
            temperature=self.temperature,
            default_headers=self.default_headers,
            http_client=self.http_client,
            tools=list(self._tools),
            tool_choice=self._tool_choice,
            reasoning_effort=reasoning_effort,
            disable_thinking=self.disable_thinking,
        )
        clone.client = self.client
        clone._client = self._client
        return clone

    def with_disable_thinking(self, disable: bool = True) -> "NativeChatModel":
        clone = NativeChatModel(
            protocol=self.protocol,
            model=self.model,
            api_key=self.api_key,
            base_url=self.base_url,
            timeout=self.timeout,
            max_retries=self.max_retries,
            max_tokens=self.max_tokens,
            temperature=self.temperature,
            default_headers=self.default_headers,
            http_client=self.http_client,
            tools=list(self._tools),
            tool_choice=self._tool_choice,
            reasoning_effort=None if disable else self.reasoning_effort,
            disable_thinking=bool(disable),
        )
        clone.client = self.client
        clone._client = self._client
        return clone

    def invoke(
        self,
        messages: str | Sequence[Any],
        *,
        on_text_delta: Callable[[str], None] | None = None,
    ) -> LLMResponse:
        norm = _normalize_messages(messages)
        if self.protocol == "anthropic":
            return self._invoke_anthropic(norm, on_text_delta=on_text_delta)
        endpoint_key = (str(self.base_url or ""), str(self.model or ""))
        if _needs_anthropic_protocol(endpoint_key) and self.client is None:
            return self._invoke_anthropic(
                norm,
                on_text_delta=on_text_delta,
                base_url_override=_anthropic_base_url(self.base_url),
                include_bearer_auth=True,
            )
        try:
            return self._invoke_openai(norm, on_text_delta=on_text_delta)
        except Exception as exc:
            if self.client is None and _is_anthropic_messages_required(exc):
                _mark_needs_anthropic_protocol(endpoint_key)
                anth_base = _anthropic_base_url(self.base_url)
                LOG.info(
                    "Gateway requires Anthropic Messages protocol for model=%s; auto-switching to %s/v1/messages",
                    self.model,
                    anth_base or "default",
                )
                return self._invoke_anthropic(
                    norm,
                    on_text_delta=on_text_delta,
                    base_url_override=anth_base,
                    include_bearer_auth=True,
                )
            raise

    def _invoke_openai(
        self,
        messages: list[LLMMessage],
        *,
        on_text_delta: Callable[[str], None] | None = None,
    ) -> LLMResponse:
        from openai import OpenAI

        owned_sdk_client: Any = None
        if self.client is not None:
            completions = self.client
        else:
            kwargs: dict[str, Any] = {
                "api_key": self.api_key,
                "base_url": self.base_url,
                "timeout": self.timeout,
                "max_retries": self.max_retries,
            }
            if self.default_headers:
                kwargs["default_headers"] = self.default_headers
            if self.http_client is not None:
                kwargs["http_client"] = self.http_client
            owned_sdk_client = OpenAI(**kwargs)
            completions = owned_sdk_client.chat.completions

        payload_msgs: list[dict[str, Any]] = []
        for m in messages:
            if m.role == "tool":
                payload_msgs.append({
                    "role": "tool",
                    "tool_call_id": m.tool_call_id or "call_0",
                    "content": m.content,
                })
            elif m.role == "assistant" and m.tool_calls:
                oai_calls = []
                for tc in m.tool_calls:
                    args = tc.get("args", {})
                    oai_calls.append({
                        "id": tc.get("id", "call_0"),
                        "type": "function",
                        "function": {
                            "name": tc.get("name", ""),
                            "arguments": args if isinstance(args, str) else json.dumps(args, ensure_ascii=False),
                        },
                    })
                payload_msgs.append({
                    "role": "assistant",
                    "content": m.content or None,
                    "tool_calls": oai_calls,
                })
            elif m.images_b64 and m.role == "user":
                parts: list[dict[str, Any]] = [{"type": "text", "text": m.content}]
                for b64 in m.images_b64:
                    parts.append({"type": "image_url", "image_url": {"url": f"data:image/png;base64,{b64}"}})
                payload_msgs.append({"role": "user", "content": parts})
            else:
                payload_msgs.append({"role": m.role, "content": m.content})

        req: dict[str, Any] = {
            "model": self.model,
            "messages": payload_msgs,
            "max_tokens": self.max_tokens,
        }
        endpoint_key = (str(self.base_url or ""), str(self.model or ""))
        if self.temperature is not None:
            req["temperature"] = self.temperature
        if self.disable_thinking:
            m_low = (self.model or "").lower()
            if "glm" in m_low:
                req["extra_body"] = {"thinking": {"type": "disabled"}}
            else:
                req["extra_body"] = {"enable_thinking": False}
        elif self.reasoning_effort and not _is_reasoning_effort_unsupported(endpoint_key):
            req["reasoning_effort"] = self.reasoning_effort
        if self._tools:
            req["tools"] = [tool_to_openai_schema(t) for t in self._tools]
            if self._tool_choice:
                req["tool_choice"] = (
                    self._tool_choice
                    if self._tool_choice in {"auto", "none", "required"}
                    else {"type": "function", "function": {"name": self._tool_choice}}
                )

        try:
            # Always prefer SSE streaming for live SDK calls so long-running reasoning
            # generations keep the HTTP connection alive and never hit Cloudflare/proxy 524 timeouts.
            if self.client is None:
                max_stream_attempts = 1 + max(0, int(self.max_retries))
                for s_attempt in range(max_stream_attempts):
                    try:
                        return self._stream_openai(completions, req, on_text_delta)
                    except Exception as stream_exc:
                        if _is_anthropic_messages_required(stream_exc):
                            raise
                        if s_attempt + 1 < max_stream_attempts and _is_transient_stream_error(stream_exc):
                            wait_s = 1.5 * (s_attempt + 1)
                            LOG.warning(
                                "Transient mid-stream error (model=%s, attempt=%d/%d, retry in %.1fs): %s",
                                self.model,
                                s_attempt + 1,
                                max_stream_attempts,
                                wait_s,
                                str(stream_exc)[:180],
                            )
                            time.sleep(wait_s)
                            continue
                        status = getattr(stream_exc, "status_code", None)
                        if status is None and getattr(stream_exc, "response", None) is not None:
                            status = getattr(stream_exc.response, "status_code", None)
                        if status in {400, 422} and ("reasoning_effort" in req or "extra_body" in req):
                            _mark_reasoning_effort_unsupported(endpoint_key)
                            req.pop("reasoning_effort", None)
                            req.pop("extra_body", None)
                            try:
                                return self._stream_openai(completions, req, on_text_delta)
                            except Exception as retry_exc:
                                if _is_anthropic_messages_required(retry_exc):
                                    raise
                                r_status = getattr(retry_exc, "status_code", None)
                                if r_status is None and getattr(retry_exc, "response", None) is not None:
                                    r_status = getattr(retry_exc.response, "status_code", None)
                                if r_status not in {400, 422}:
                                    raise
                        elif status not in {400, 422}:
                            raise
                        # Rare provider that explicitly rejects stream=True: fall back to non-streaming.
                        break

            try:
                resp = completions.create(**req)
            except Exception as sync_exc:
                if _is_anthropic_messages_required(sync_exc):
                    raise
                s_status = getattr(sync_exc, "status_code", None)
                if s_status is None and getattr(sync_exc, "response", None) is not None:
                    s_status = getattr(sync_exc.response, "status_code", None)
                if s_status in {400, 422} and ("reasoning_effort" in req or "extra_body" in req):
                    if "reasoning_effort" in req:
                        _mark_reasoning_effort_unsupported(endpoint_key)
                        req.pop("reasoning_effort", None)
                    req.pop("extra_body", None)
                    resp = completions.create(**req)
                else:
                    raise
        finally:
            if owned_sdk_client is not None and self.http_client is None:
                try:
                    owned_sdk_client.close()
                except Exception:
                    pass
        choices = getattr(resp, "choices", None) or []
        if not choices:
            raise RuntimeError("INVALID_MODEL_OUTPUT")
        choice = choices[0]
        msg = choice.message
        text = msg.content or ""
        parsed_calls: list[dict[str, Any]] = []
        invalid_calls: list[dict[str, Any]] = []

        for tc in getattr(msg, "tool_calls", None) or []:
            raw_args = tc.function.arguments or "{}"
            try:
                args_dict = json.loads(raw_args) if isinstance(raw_args, str) else dict(raw_args)
                if not isinstance(args_dict, dict):
                    raise ValueError("Tool arguments must be a JSON object")
                parsed_calls.append({
                    "id": tc.id,
                    "name": tc.function.name,
                    "args": args_dict,
                })
            except Exception as exc:
                invalid_calls.append({
                    "id": tc.id,
                    "name": tc.function.name,
                    "args": raw_args,
                    "error": str(exc),
                })

        usage_obj = getattr(resp, "usage", None)
        usage_meta: dict[str, Any] = {}
        if usage_obj is not None:
            in_tok = int(getattr(usage_obj, "prompt_tokens", 0) or 0)
            out_tok = int(getattr(usage_obj, "completion_tokens", 0) or 0)
            tot_tok = int(getattr(usage_obj, "total_tokens", 0) or (in_tok + out_tok))
            details = getattr(usage_obj, "prompt_tokens_details", None)
            cached = int(getattr(details, "cached_tokens", 0) or 0) if details else 0
            usage_meta = {
                **_reasoning_usage(usage_obj),
                "input_tokens": in_tok,
                "output_tokens": out_tok,
                "total_tokens": tot_tok,
                "input_token_details": {"cache_read": cached},
            }

        return LLMResponse(
            content=text,
            tool_calls=parsed_calls,
            invalid_tool_calls=invalid_calls,
            response_metadata={"finish_reason": getattr(choice, "finish_reason", None)},
            usage_metadata=usage_meta,
        )

    def _stream_openai(
        self,
        completions: Any,
        req: dict[str, Any],
        on_text_delta: Callable[[str], None] | None = None,
    ) -> LLMResponse:
        stream_req = {**req, "stream": True, "stream_options": {"include_usage": True}}
        text_parts: list[str] = []
        tc_acc: dict[int, dict[str, str]] = {}
        finish_reason: str | None = None
        usage_meta: dict[str, Any] = {}
        reasoning_chars = 0
        reasoning_runaway = False
        stream_started = time.monotonic()
        disable_thinking = bool(getattr(self, "disable_thinking", False))
        default_r_chars = 65000 if disable_thinking else 40000
        default_r_secs = 240.0 if disable_thinking else 180.0
        try:
            env_chars = os.getenv("FLOWCHIP_MAX_REASONING_CHARS", "").strip()
            max_r_chars = int(env_chars) if env_chars else default_r_chars
        except ValueError:
            max_r_chars = default_r_chars
        try:
            env_secs = os.getenv("FLOWCHIP_MAX_REASONING_SECONDS", "").strip()
            max_r_secs = float(env_secs) if env_secs else default_r_secs
        except ValueError:
            max_r_secs = default_r_secs

        try:
            stream_iter = completions.create(**stream_req)
        except Exception as exc:
            if _is_anthropic_messages_required(exc):
                raise
            status = getattr(exc, "status_code", None)
            if status is None and getattr(exc, "response", None) is not None:
                status = getattr(exc.response, "status_code", None)
            if status not in {400, 422}:
                raise
            # Fallback if provider does not support stream_options
            stream_req.pop("stream_options", None)
            stream_iter = completions.create(**stream_req)

        # Some OpenAI-compatible gateways/mocks ignore `stream=True` and return a regular
        # `application/json` ChatCompletion payload instead of `text/event-stream`.
        raw_http_resp = getattr(stream_iter, "response", None)
        if raw_http_resp is not None:
            ctype = str(raw_http_resp.headers.get("content-type") or "").lower()
            if "application/json" in ctype:
                raw_http_resp.read()
                payload = raw_http_resp.json()
                choices = payload.get("choices") or []
                if not choices:
                    raise RuntimeError("INVALID_MODEL_OUTPUT")
                ch0 = choices[0] or {}
                msg0 = ch0.get("message") or {}
                txt0 = msg0.get("content") or ""
                if txt0 and on_text_delta is not None:
                    on_text_delta(txt0)
                p_calls: list[dict[str, Any]] = []
                i_calls: list[dict[str, Any]] = []
                for idx, tc in enumerate(msg0.get("tool_calls") or []):
                    fn = tc.get("function") or {}
                    raw_a = fn.get("arguments") or "{}"
                    try:
                        ad = json.loads(raw_a) if isinstance(raw_a, str) else dict(raw_a)
                        if not isinstance(ad, dict):
                            raise ValueError("Tool arguments must be a JSON object")
                        p_calls.append({"id": tc.get("id") or f"call_{idx}", "name": fn.get("name") or "", "args": ad})
                    except Exception as exc:
                        i_calls.append({"id": tc.get("id") or f"call_{idx}", "name": fn.get("name") or "", "args": raw_a, "error": str(exc)})
                u0 = payload.get("usage") or {}
                um0: dict[str, Any] = {}
                if u0:
                    in_t = int(u0.get("prompt_tokens") or 0)
                    out_t = int(u0.get("completion_tokens") or 0)
                    um0 = {
                        "input_tokens": in_t,
                        "output_tokens": out_t,
                        "total_tokens": int(u0.get("total_tokens") or (in_t + out_t)),
                    }
                return LLMResponse(
                    content=txt0,
                    tool_calls=p_calls,
                    invalid_tool_calls=i_calls,
                    response_metadata={"finish_reason": ch0.get("finish_reason")},
                    usage_metadata=um0,
                )

        try:
            for chunk in stream_iter:
                abort_fn = active_abort_check.get()
                if abort_fn is not None and abort_fn():
                    try:
                        stream_iter.close()
                    except Exception:
                        pass
                    raise StreamPreemptedError("STREAM_PREEMPTED")
                usage_obj = getattr(chunk, "usage", None)
                if usage_obj is not None:
                    in_tok = int(getattr(usage_obj, "prompt_tokens", 0) or 0)
                    out_tok = int(getattr(usage_obj, "completion_tokens", 0) or 0)
                    tot_tok = int(getattr(usage_obj, "total_tokens", 0) or (in_tok + out_tok))
                    details = getattr(usage_obj, "prompt_tokens_details", None)
                    cached = int(getattr(details, "cached_tokens", 0) or 0) if details else 0
                    usage_meta = {
                        **_reasoning_usage(usage_obj),
                        "input_tokens": in_tok,
                        "output_tokens": out_tok,
                        "total_tokens": tot_tok,
                        "input_token_details": {"cache_read": cached},
                    }
                choices = getattr(chunk, "choices", None) or []
                if not choices:
                    continue
                ch = choices[0]
                if getattr(ch, "finish_reason", None):
                    finish_reason = ch.finish_reason
                delta = getattr(ch, "delta", None)
                if delta is None:
                    continue
                r_piece = getattr(delta, "reasoning_content", None) or getattr(delta, "reasoning", None)
                if isinstance(r_piece, str) and r_piece:
                    reasoning_chars += len(r_piece)
                piece = getattr(delta, "content", None)
                if piece:
                    text_parts.append(piece)
                    if on_text_delta is not None:
                        on_text_delta(piece)
                for tc in getattr(delta, "tool_calls", None) or []:
                    idx = int(getattr(tc, "index", 0) or 0)
                    slot = tc_acc.setdefault(idx, {"id": "", "name": "", "arguments": ""})
                    if getattr(tc, "id", None):
                        slot["id"] = tc.id
                    fn = getattr(tc, "function", None)
                    if fn is not None:
                        if getattr(fn, "name", None):
                            slot["name"] += fn.name
                        if getattr(fn, "arguments", None):
                            slot["arguments"] += fn.arguments
                if (
                    not text_parts
                    and not tc_acc
                    and max_r_chars > 0
                    and (
                        reasoning_chars >= max_r_chars
                        or (reasoning_chars >= 2000 and max_r_secs > 0 and (time.monotonic() - stream_started) >= max_r_secs)
                    )
                ):
                    reasoning_runaway = True
                    finish_reason = "length"
                    LOG.warning(
                        "Runaway reasoning circuit breaker triggered (model=%s, reasoning_chars=%d, elapsed=%.1fs)",
                        self.model, reasoning_chars, time.monotonic() - stream_started,
                    )
                    break
        except Exception as iter_exc:
            if _is_stream_max_tokens_error(iter_exc):
                finish_reason = "length"
                if not text_parts and not tc_acc:
                    reasoning_runaway = True
                LOG.warning(
                    "In-stream max_tokens APIError normalized to finish_reason=length (model=%s, runaway=%s): %s",
                    self.model,
                    reasoning_runaway,
                    str(iter_exc)[:180],
                )
            else:
                raise
        finally:
            close_fn = getattr(stream_iter, "close", None)
            if callable(close_fn):
                try:
                    close_fn()
                except Exception:
                    pass

        parsed_calls: list[dict[str, Any]] = []
        invalid_calls: list[dict[str, Any]] = []
        for idx in sorted(tc_acc.keys()):
            slot = tc_acc[idx]
            raw_args = slot["arguments"] or "{}"
            try:
                args_dict = json.loads(raw_args)
                if not isinstance(args_dict, dict):
                    raise ValueError("Tool arguments must be a JSON object")
                parsed_calls.append({"id": slot["id"] or f"call_{idx}", "name": slot["name"], "args": args_dict})
            except Exception as exc:
                invalid_calls.append({"id": slot["id"] or f"call_{idx}", "name": slot["name"], "args": raw_args, "error": str(exc)})

        resp_meta: dict[str, Any] = {"finish_reason": finish_reason}
        if self is not None and _is_reasoning_effort_unsupported((str(self.base_url or ""), str(self.model or ""))):
            resp_meta["reasoning_effort_unsupported"] = True
        if reasoning_runaway:
            resp_meta["reasoning_runaway"] = True
            resp_meta["reasoning_chars"] = reasoning_chars
        return LLMResponse(
            content="".join(text_parts),
            tool_calls=parsed_calls,
            invalid_tool_calls=invalid_calls,
            response_metadata=resp_meta,
            usage_metadata=usage_meta,
        )

    def _invoke_anthropic(
        self,
        messages: list[LLMMessage],
        *,
        on_text_delta: Callable[[str], None] | None = None,
        base_url_override: str | None = None,
        include_bearer_auth: bool = False,
    ) -> LLMResponse:
        from anthropic import Anthropic

        owned_sdk_client: Any = None
        if self.client is not None:
            client = self.client
        elif self._client is not None and base_url_override is None:
            client = self._client
        else:
            effective_base = base_url_override if base_url_override is not None else self.base_url
            kwargs: dict[str, Any] = {
                "api_key": self.api_key,
                "base_url": effective_base,
                "timeout": self.timeout,
                "max_retries": self.max_retries,
            }
            headers = dict(self.default_headers or {})
            if include_bearer_auth and self.api_key and "Authorization" not in headers:
                headers["Authorization"] = f"Bearer {self.api_key}"
            if headers:
                kwargs["default_headers"] = headers
            if self.http_client is not None:
                kwargs["http_client"] = self.http_client
            owned_sdk_client = Anthropic(**kwargs)
            client = owned_sdk_client

        def _as_blocks(content: Any) -> list[dict[str, Any]]:
            if isinstance(content, list):
                return list(content)
            text = str(content or "")
            return [{"type": "text", "text": text}] if text else []

        def _append_anth(role: str, content: Any) -> None:
            if anth_msgs and anth_msgs[-1]["role"] == role:
                merged = _as_blocks(anth_msgs[-1]["content"]) + _as_blocks(content)
                anth_msgs[-1]["content"] = merged or [{"type": "text", "text": ""}]
            else:
                anth_msgs.append({"role": role, "content": content})

        system_parts: list[str] = []
        anth_msgs: list[dict[str, Any]] = []
        for m in messages:
            if m.role == "system":
                system_parts.append(m.content)
            elif m.role == "tool":
                _append_anth("user", [{
                    "type": "tool_result",
                    "tool_use_id": m.tool_call_id or "toolu_0",
                    "content": m.content,
                }])
            elif m.role == "assistant" and m.tool_calls:
                blocks: list[dict[str, Any]] = []
                if m.content:
                    blocks.append({"type": "text", "text": m.content})
                for tc in m.tool_calls:
                    blocks.append({
                        "type": "tool_use",
                        "id": tc.get("id", "toolu_0"),
                        "name": tc.get("name", ""),
                        "input": tc.get("args") if isinstance(tc.get("args"), dict) else {},
                    })
                _append_anth("assistant", blocks)
            elif m.images_b64 and m.role == "user":
                blocks = [{"type": "text", "text": m.content}]
                for b64 in m.images_b64:
                    blocks.append({
                        "type": "image",
                        "source": {"type": "base64", "media_type": "image/png", "data": b64},
                    })
                _append_anth("user", blocks)
            else:
                _append_anth(m.role, m.content)

        req: dict[str, Any] = {
            "model": self.model,
            "messages": anth_msgs,
            "max_tokens": self.max_tokens,
        }
        if system_parts:
            req["system"] = "\n\n".join(system_parts)
        if self.temperature is not None:
            req["temperature"] = self.temperature
        if self._tools:
            req["tools"] = [tool_to_anthropic_schema(t) for t in self._tools]
            if self._tool_choice:
                if self._tool_choice in {"auto", "any"}:
                    req["tool_choice"] = {"type": self._tool_choice}
                elif self._tool_choice == "required":
                    req["tool_choice"] = {"type": "any"}
                else:
                    req["tool_choice"] = {"type": "tool", "name": self._tool_choice}

        endpoint_key = (str(base_url_override or self.base_url or ""), str(self.model or ""))
        tool_choice_allows_thinking = self._tool_choice in {None, "auto", "none"}
        if self.disable_thinking and not _is_reasoning_effort_unsupported(endpoint_key):
            req["thinking"] = {"type": "disabled"}
        elif (
            tool_choice_allows_thinking
            and self.reasoning_effort in {"low", "medium", "high"}
            and self.max_tokens >= 3072
            and not _is_reasoning_effort_unsupported(endpoint_key)
        ):
            budget_map = {"low": 1024, "medium": 3072, "high": 6144}
            budget_tok = min(budget_map[self.reasoning_effort], self.max_tokens - 1024)
            if budget_tok >= 1024:
                req["thinking"] = {"type": "enabled", "budget_tokens": budget_tok}
                # Anthropic extended thinking requires temperature to be omitted or 1.0
                req.pop("temperature", None)

        try:
            if self.client is None and self._client is None and hasattr(client.messages, "stream"):
                max_stream_attempts = 1 + max(0, int(self.max_retries))
                resp = None
                stripped_thinking = False
                s_attempt = 0
                while s_attempt < max_stream_attempts:
                    try:
                        abort_fn = active_abort_check.get()
                        with client.messages.stream(**req) as stream:
                            for ev in stream:
                                if abort_fn is not None and abort_fn():
                                    raise StreamPreemptedError("USER_PREEMPT")
                                if getattr(ev, "type", None) == "content_block_delta":
                                    delta = getattr(ev, "delta", None)
                                    if getattr(delta, "type", None) == "text_delta":
                                        text_chunk = getattr(delta, "text", None)
                                        if text_chunk and on_text_delta is not None:
                                            on_text_delta(text_chunk)
                            resp = stream.get_final_message()
                        break
                    except StreamPreemptedError:
                        raise
                    except Exception as stream_exc:
                        status = getattr(stream_exc, "status_code", None)
                        if status is None and getattr(stream_exc, "response", None) is not None:
                            status = getattr(stream_exc.response, "status_code", None)
                        if status in {400, 422} and "thinking" in req and not stripped_thinking:
                            stripped_thinking = True
                            _mark_reasoning_effort_unsupported(endpoint_key)
                            req.pop("thinking", None)
                            if self.temperature is not None:
                                req["temperature"] = self.temperature
                            continue
                        if s_attempt + 1 < max_stream_attempts and _is_transient_stream_error(stream_exc):
                            wait_s = 1.5 * (s_attempt + 1)
                            LOG.warning(
                                "Transient Anthropic mid-stream error (model=%s, attempt=%d/%d, retry in %.1fs): %s",
                                self.model,
                                s_attempt + 1,
                                max_stream_attempts,
                                wait_s,
                                str(stream_exc)[:180],
                            )
                            time.sleep(wait_s)
                            s_attempt += 1
                            continue
                        if status not in {400, 422}:
                            raise
                        resp = client.messages.create(**req)
                        break
            else:
                try:
                    resp = client.messages.create(**req)
                except Exception as create_exc:
                    status = getattr(create_exc, "status_code", None)
                    if status is None and getattr(create_exc, "response", None) is not None:
                        status = getattr(create_exc.response, "status_code", None)
                    if status in {400, 422} and "thinking" in req:
                        _mark_reasoning_effort_unsupported(endpoint_key)
                        req.pop("thinking", None)
                        if self.temperature is not None:
                            req["temperature"] = self.temperature
                        resp = client.messages.create(**req)
                    else:
                        raise
        finally:
            if owned_sdk_client is not None and self.http_client is None:
                try:
                    owned_sdk_client.close()
                except Exception:
                    pass
        text_parts: list[str] = []
        parsed_calls: list[dict[str, Any]] = []
        for block in getattr(resp, "content", None) or []:
            btype = getattr(block, "type", "")
            if btype == "text":
                text_parts.append(getattr(block, "text", ""))
            elif btype == "tool_use":
                parsed_calls.append({
                    "id": getattr(block, "id", "toolu_0"),
                    "name": getattr(block, "name", ""),
                    "args": dict(getattr(block, "input", None) or {}),
                })

        usage_obj = getattr(resp, "usage", None)
        usage_meta: dict[str, Any] = {}
        if usage_obj is not None:
            in_tok = int(getattr(usage_obj, "input_tokens", 0) or 0)
            out_tok = int(getattr(usage_obj, "output_tokens", 0) or 0)
            cached = int(getattr(usage_obj, "cache_read_input_tokens", 0) or 0)
            usage_meta = {
                **_reasoning_usage(usage_obj),
                "input_tokens": in_tok,
                "output_tokens": out_tok,
                "total_tokens": in_tok + out_tok,
                "input_token_details": {"cache_read": cached},
            }

        return LLMResponse(
            content="\n".join(text_parts).strip(),
            tool_calls=parsed_calls,
            response_metadata={"stop_reason": getattr(resp, "stop_reason", None)},
            usage_metadata=usage_meta,
        )
