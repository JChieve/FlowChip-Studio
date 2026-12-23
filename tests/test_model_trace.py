from types import SimpleNamespace as NS
from backend.llm_client import NativeChatModel, LLMResponse
from backend.model_trace import model_end


def test_stream_cut(monkeypatch):
    monkeypatch.delenv("FLOWCHIP_TRACE_OUTPUT_TAIL", raising=False)
    raw = '{"code":"secret' + "xyz"*200
    tool = NS(index=0, id="test", function=NS(name="cad_workspace", arguments=raw))
    chunk = NS(choices=[NS(delta=NS(content=None, tool_calls=[tool]), finish_reason="length")],
               usage=NS(completion_tokens=8192, completion_tokens_details=NS(reasoning_tokens=612)))
    reply = NativeChatModel._stream_openai(None, NS(create=lambda **kw: [chunk]), {}, lambda _: None)
    d = model_end(reply, 8192)
    assert d["outcome"] == "truncated" and d["reasoning_tokens"] == 612
    assert d["argument_chars"] == len(raw) and d["repeat_pct"] > 80
    assert d["tool_summary"] == [dict(name="cad_workspace", chars=len(raw), invalid=True)]
    assert d["tail_source"] == "invalid_args" and "xyz" not in str(d)


def test_stop_reason_and_preview(monkeypatch):
    monkeypatch.setenv("FLOWCHIP_TRACE_OUTPUT_TAIL", "1")
    reply = LLMResponse(content="hello "*80, response_metadata={"stop_reason": "max_tokens"})
    d = model_end(reply, 4096)
    assert len(d["tail"]) == 180 and "reasoning_tokens" not in d
    reply.content = "api_key=secret-test-key"
    assert "secret-test-key" not in str(model_end(reply, 4096))
    reply.response_metadata.clear()
    assert "tail" not in model_end(reply, 4096)
