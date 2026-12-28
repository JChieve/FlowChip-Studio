import json

import httpx
import pytest
from backend import agent, llm, worker
from backend.llm_client import LLMResponse
from backend.storage import db, init
from test_flow import client, project, send


CONFIG = {"name": "DeepSeek", "provider": "deepseek", "model": "test-model", "api_key": "secret-test-key"}


def create(client, **fields):
    response = client.post("/api/model-configs", json=CONFIG | fields)
    assert response.status_code == 201, response.text
    return response.json()


def test_output_limit(monkeypatch):
    monkeypatch.delenv("FLOWCHIP_LLM_MIN_MAX_TOKENS", raising=False)
    config = llm.ModelConfig(**CONFIG).private_dict()
    assert config["max_tokens"] == 16384
    for limit in (512, 4096, 8192, 131072):
        assert llm.create_model(config | {"max_tokens": limit}, strict_limits=True).max_tokens == limit


def test_config_crud_isolation_and_encryption(client):
    first = create(client)
    second = create(client, name="Other")
    assert first["is_default"] and not second["is_default"]
    assert first["has_api_key"] and "api_key" not in first
    with db() as conn:
        stored = conn.execute("SELECT config FROM model_configs WHERE id=?", (first["id"],)).fetchone()[0]
    assert CONFIG["api_key"] not in stored
    assert llm.decrypt(stored)["api_key"] == CONFIG["api_key"]
    path = f"/api/model-configs/{first['id']}"
    other = {"Authorization": "Bearer " + "B" * 32}
    assert client.get("/api/model-configs", headers=other).json() == []
    assert client.post(path + "/default", headers=other).status_code == 404
    assert client.delete(path, headers=other).status_code == 404
    assert client.post(path + "/test", headers=other).status_code == 404
    body = {k: v for k, v in CONFIG.items() if k != "api_key"} | {"name": "Renamed"}
    assert client.put(path, json=body).json()["has_api_key"]
    assert client.put(path, json=body | {"base_url": "https://other.invalid/v1"}).status_code == 422
    assert client.post(f"/api/model-configs/{second['id']}/default").json()["is_default"]
    assert client.delete(f"/api/model-configs/{second['id']}").status_code == 200
    assert client.get("/api/model-configs").json()[0]["is_default"]
    init()  # Existing databases can initialize again without losing credentials.
    assert client.get("/api/capabilities").json()["model_configured"]
    assert client.delete(path).status_code == 200
    assert not client.get("/api/capabilities").json()["model_configured"]


def test_submission_freezes_model_and_worker_uses_it(client, monkeypatch):
    first = create(client)
    second = create(client, provider="openai", model="another-model")
    pid = project(client)
    run = send(client, f"/api/projects/{pid}/agent-runs", {
        "message": "请补充参数", "model_config_id": second["id"],
    })
    assert client.delete(f"/api/model-configs/{second['id']}").status_code == 200
    used = []

    class FakeModel:
        def bind_tools(self, tools):
            return self

        def invoke(self, messages):
            used.append(llm.active_config.get())
            return LLMResponse(content="请提供通道宽度。")

    monkeypatch.setattr(agent, "model", lambda: FakeModel())
    assert worker.tick()
    assert used[0]["provider"] == "openai" and used[0]["model"] == "another-model"
    assert llm.active_config.get() is None
    assert client.get(f"/api/runs/{run['id']}").json()["status"] == "needs_input"
    assert "secret-test-key" not in client.get(f"/api/runs/{run['id']}").text
    missing = client.post(f"/api/projects/{pid}/agent-runs", json={
        "message": "test", "model_config_id": second["id"],
    }, headers={"Idempotency-Key": "missing-model"})
    assert missing.status_code == 404
    assert client.get("/api/model-configs").json()[0]["id"] == first["id"]


@pytest.mark.parametrize("provider", ["openai", "deepseek", "qwen", "gemini", "custom", "ollama", "azure", "opencode_go"])
def test_openai_protocol_calls(provider):
    calls = []

    def respond(request):
        calls.append(json.loads(request.content))
        return httpx.Response(200, json={"id": "test", "object": "chat.completion", "model": "test-model",
            "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "ok"}}]})

    config = llm.ModelConfig(**(CONFIG | {"provider": provider, "base_url": "https://fixture.invalid/v1"}))
    model = llm.create_model(config.private_dict())
    model.http_client = httpx.Client(transport=httpx.MockTransport(respond))
    # Replace the SDK client so transport exercises the real serialization path.
    from openai import OpenAI
    model.client = OpenAI(api_key="test", base_url=config.base_url,
                          http_client=model.http_client).chat.completions
    assert model.bind_tools([llm_probe]).invoke("hello").text == "ok"
    assert calls[0]["model"] == "test-model"
    assert calls[0]["max_tokens"] == 16384
    assert calls[0]["tools"][0]["function"]["name"] == "llm_probe"
    assert "temperature" not in calls[0]


def llm_probe(value: str) -> str:
    """Return a value for protocol testing."""
    return value


def test_opencode_go_session_headers():
    config = llm.ModelConfig(**(CONFIG | {"provider": "opencode_go"})).private_dict()
    assert config["base_url"] == "https://opencode.ai/inference/go/openai/v1"
    with llm.use_config(config, "conversation-1"):
        first = llm.create_model()
        second = llm.create_model()
        assert first.default_headers == second.default_headers
        assert first.default_headers["x-opencode-session"] == "flowchip_conversation-1"
        assert first.default_headers["User-Agent"] == "FlowChip-Studio/0.1"
    assert llm.active_session.get() is None


def test_opencode_go_model_discovery(client, monkeypatch):
    saved = create(client, provider="opencode_go")
    original_client = httpx.Client

    def respond(request):
        assert str(request.url) == "https://opencode.ai/inference/go/v1/models"
        assert request.headers["x-opencode-session"].startswith("flowchip_")
        assert request.headers["user-agent"] == "FlowChip-Studio/0.1"
        return httpx.Response(200, json={"data": [{"id": "example-model"}]})

    monkeypatch.setattr(httpx, "Client", lambda **kwargs: original_client(
        **kwargs, transport=httpx.MockTransport(respond)))
    result = client.get(f"/api/model-configs/{saved['id']}/models")
    assert result.status_code == 200
    assert result.json() == {"models": [{"id": "example-model"}], "has_more": False}
    refreshed = client.get("/api/model-configs").json()[0]
    assert refreshed["available_models"] == ["example-model"]


def test_agent_run_model_override(client, monkeypatch):
    saved = create(client, provider="openai", model="gpt-4o")
    pid = project(client)
    send(client, f"/api/projects/{pid}/agent-runs", {
        "message": "请补充参数",
        "model_config_id": saved["id"],
        "model": "gpt-4.1",
    })
    used = []

    class FakeModel:
        def bind_tools(self, tools):
            return self

        def invoke(self, messages):
            used.append(llm.active_config.get())
            return LLMResponse(content="请提供通道宽度。")

    monkeypatch.setattr(agent, "model", lambda: FakeModel())
    assert worker.tick()
    assert used[0]["provider"] == "openai" and used[0]["model"] == "gpt-4.1"


def test_anthropic_protocol():
    from anthropic import Anthropic
    import httpx2
    from backend.llm_client import LLMMessage
    calls = []

    def respond(request):
        calls.append(json.loads(request.content))
        assert request.headers.get("x-api-key") == "test" or request.headers.get("authorization") == "Bearer test"
        return httpx2.Response(200, json={"id": "test", "type": "message", "role": "assistant",
            "model": "test-model", "content": [{"type": "tool_use", "id": "tool-1", "name": "llm_probe",
                                                  "input": {"value": "ok"}}],
            "stop_reason": "tool_use", "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1}})

    config = llm.ModelConfig(**(CONFIG | {"provider": "anthropic"})).private_dict()
    model = llm.create_model(config)
    model._client = Anthropic(api_key="test", http_client=httpx2.Client(transport=httpx2.MockTransport(respond)))
    result = model.bind_tools([llm_probe], tool_choice="llm_probe").invoke([
        LLMMessage(role="system", content="Test"), LLMMessage(role="user", content="hello"),
    ])
    assert result.tool_calls[0]["args"] == {"value": "ok"}
    assert calls[0]["system"] == "Test"
    assert calls[0]["tools"][0]["name"] == "llm_probe"


def test_connection_test_and_safe_error(client, monkeypatch):
    config = create(client)
    path = f"/api/model-configs/{config['id']}/test"

    class ProbeModel:
        def bind_tools(self, tools, tool_choice):
            return self

        def invoke(self, messages):
            return LLMResponse(content="", tool_calls=[
                {"name": "connection_probe", "args": {"value": "ok"}, "id": "test"},
            ])

    monkeypatch.setattr(llm, "create_model", lambda config, **kw: ProbeModel())
    assert client.post(path).json()["tool_calling"]

    def fail(config, **kw):
        raise RuntimeError("secret-test-key upstream message")

    monkeypatch.setattr(llm, "create_model", fail)
    result = client.post(path)
    assert result.json() == {"ok": False, "error": "INTERNAL_ERROR"}
    assert "secret-test-key" not in result.text


@pytest.mark.parametrize("fields", [
    {"provider": "unknown"}, {"base_url": "file:///tmp/test"},
    {"base_url": "https://secret@example.com/v1"}, {"timeout": 0}, {"max_tokens": -1},
])
def test_invalid_configuration(client, fields):
    assert client.post("/api/model-configs", json=CONFIG | fields).status_code == 422


@pytest.mark.parametrize("provider", ["openai", "anthropic"])
def test_vision_image_wire_format(client, monkeypatch, provider):
    import base64
    import struct
    import zlib
    from types import SimpleNamespace as NS

    config = create(client, provider=provider)
    model = llm.create_model(llm.ModelConfig(**(CONFIG | {"provider": provider})).private_dict())

    def respond(**payload):
        part = payload["messages"][0]["content"][1]
        if provider == "openai":
            prefix, data = part["image_url"]["url"].split(",")
            assert prefix == "data:image/png;base64"
        else:
            assert part["source"]["media_type"] == "image/png"
            data = part["source"]["data"]
        raw = base64.b64decode(data, validate=True)
        assert raw[:8] == b"\x89PNG\r\n\x1a\n"
        parts = {}
        pos = 8
        while pos < len(raw):
            n, kind = struct.unpack_from(">I4s", raw, pos)
            block = raw[pos+8:pos+8+n]
            assert zlib.crc32(kind + block) == struct.unpack_from(">I", raw, pos+8+n)[0]
            parts[kind] = block
            pos += n + 12
        assert parts[b"PLTE"][:3] == b"\x00\x00\xff"
        assert zlib.decompress(parts[b"IDAT"]) == bytes(256 * 33)
        if provider == "openai":
            return NS(choices=[NS(message=NS(content="Blue.", tool_calls=[]), finish_reason="stop")], usage=None)
        return NS(content=[NS(type="text", text="blue")], stop_reason="end_turn", usage=None)

    model.client = NS(create=respond, messages=NS(create=respond))
    monkeypatch.setattr(llm, "create_model", lambda cfg, **kw: model)
    url = f"/api/model-configs/{config['id']}/test"
    assert client.post(url, json={"vision": True}).json()["ok"]
    monkeypatch.setattr(llm.NativeChatModel, "invoke", lambda self, msgs, **kw: LLMResponse(content="ok"))
    assert client.post(url, json={"vision": True}).json()["error"] == "MODEL_VISION_UNCONFIRMED"
