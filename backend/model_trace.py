"""Bounded, user-visible diagnostics. Never inspect reasoning content."""
import json
import os
import re

from backend import llm


def _excerpt(value):
    # Only retain a short, masked structural suffix unless explicitly enabled.
    tail = value[-180:].encode("utf-8", "replace").decode()
    if os.getenv("FLOWCHIP_TRACE_OUTPUT_TAIL") != "1":
        return re.sub(r"[\w]+", "…", tail)
    if re.search(r"(?i)api[_-]?key|authorization|password|bearer|token|secret|sk-", value):
        return "[已隐藏敏感内容]"
    return re.sub(r"[A-Za-z0-9_+/=-]{24,}", "[…]", tail)


def model_end(reply, limit):
    data = llm.extract_token_usage(reply)
    if reply is None:
        return dict(data, outcome="failed")
    meta = getattr(reply, "response_metadata", None) or {}
    reason = meta.get("finish_reason") or meta.get("stop_reason")
    cut = reason in ("length", "max_tokens")
    data.update(outcome="truncated" if cut else "completed", finish_reason=reason, limit=limit)
    usage = getattr(reply, "usage_metadata", None) or {}
    reasoning = usage.get("reasoning_tokens")
    if isinstance(reasoning, int):
        data["reasoning_tokens"] = reasoning
    if not cut:
        return data

    text = getattr(reply, "content", "") or ""
    if not isinstance(text, str):
        text = ""
    calls = getattr(reply, "tool_calls", None) or []
    broken = getattr(reply, "invalid_tool_calls", None) or []
    parts = [text]
    tools = []
    for call in [*calls, *broken]:
        args = call.get("args")
        raw = args if isinstance(args, str) else json.dumps(args, ensure_ascii=False, default=str)
        parts.append(raw)
        tools.append(dict(name=str(call.get("name") or "?")[:80], chars=len(raw),
                          invalid=isinstance(args, str)))
    # Repeated overlapping 64-character windows, sampled every 8 characters.
    windows = [part[i:i+64] for part in parts for i in range(0, len(part)-63, 8)]
    data.update(text_chars=len(text), argument_chars=sum(map(len, parts[1:])),
                tool_count=len(tools), tool_summary=tools[-5:],
                repeat_pct=round(100*(1-len(set(windows))/len(windows)), 1) if windows else None)
    if broken or text or calls:
        data["tail_source"] = "invalid_args" if broken else "text" if text else "parsed_args"
        data["tail"] = _excerpt(parts[-1] if broken or not text else text)
        data["tail_masked"] = os.getenv("FLOWCHIP_TRACE_OUTPUT_TAIL") != "1"
    return data
