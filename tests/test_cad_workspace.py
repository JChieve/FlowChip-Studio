import json
from types import SimpleNamespace

import pytest

from backend import agent, worker
from backend.agent_team import Budget
from backend.cad_workspace import Workspace, load_checkpoint
from backend.llm_client import LLMResponse
from engineering.cad import generate, lint_design
from test_flow import client, project, send
from test_models import create


SCRIPT = "def build(chip):\n    radial_bifurcation_tree(chip, levels=4)"


def test_radial_export(tmp_path):
    design = agent.validate_cad_script_proposal(
        dict(channel_height=100, script_summary="64 路", script_code=SCRIPT), {})
    report = lint_design(design)
    assert report.ok and report.summary["hole_count"] == 64
    assert report.summary["shape_count"] == 1
    assert report.summary["port_names"] == ["inlet_1", "outlet_1"]
    assert all(abs(x) <= 19900.01 for x in report.summary["bbox_um"])
    generate(design, tmp_path)
    assert b"LWPOLYLINE" in (tmp_path / "geometry.dxf").read_bytes()


def test_workspace_rolls_back():
    w = Workspace("test")
    assert w.edit(dict(action="create", height=100, code=SCRIPT), {})
    w.validate({})
    assert w.edit(dict(action="patch", search="levels=4", code="levels=14"), {})
    with pytest.raises(ValueError):
        w.validate({})
    assert w.edit(dict(action="restore"), {})
    assert SCRIPT in w.edit(dict(action="read"), {})
    with pytest.raises(ValueError, match="重复草稿"):
        w.edit(dict(action="patch", search="levels=4", code="levels=14"), {})
    assert w.edit(dict(action="append", code="    # done"), {})
    with pytest.raises(ValueError):
        w.edit(dict(action="patch", search="chip", code="other"), {})


def test_default_unlimited_output_still_caps_calls(monkeypatch):
    monkeypatch.delenv("FLOWCHIP_MAX_TASK_OUTPUT_TOKENS", raising=False)
    monkeypatch.setenv("FLOWCHIP_MAX_AGENT_STEPS", "10")
    b = Budget()
    def use(model):
        assert model.max_tokens == 8192
        return LLMResponse(usage_metadata={"output_tokens": 8192})

    model = SimpleNamespace(max_tokens=8192)
    for _ in range(10):
        b.invoke(model, use)
    assert b.limit == 0 and b.used == 81920 and b.held == 0
    with pytest.raises(RuntimeError, match="AGENT_BUDGET"):
        b.invoke(model, use)


def test_task_budget(monkeypatch):
    monkeypatch.setenv("FLOWCHIP_MAX_TASK_OUTPUT_TOKENS", "9000")
    b = Budget()
    model = SimpleNamespace(max_tokens=8192)
    seen = []

    def use(m):
        seen.append(m.max_tokens)
        return LLMResponse(usage_metadata={"output_tokens": m.max_tokens})

    b.invoke(model, use)
    b.invoke(model, use)
    assert seen == [8192, 808] and model.max_tokens == 8192
    with pytest.raises(RuntimeError, match="AGENT_BUDGET"):
        b.invoke(model, use)


def test_review_reserves_shared_budget(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    monkeypatch.setenv("FLOWCHIP_MAX_TASK_OUTPUT_TOKENS", "10000")
    b = Budget()
    barrier = Barrier(2, timeout=5)
    seen = []

    def review(model):
        seen.append(model.max_tokens)
        barrier.wait()
        return LLMResponse(usage_metadata={"output_tokens": 75})

    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(b.invoke, SimpleNamespace(max_tokens=8192), review) for _ in range(2)]
        for job in jobs:
            job.result()
    assert sorted(seen) == [1808, 8192]
    assert (b.held, b.used) == (0, 150)


def test_parent_summary_omits_script():
    summary = agent._summarize_parent_design({"chip_type": "script", "geometry": {"script_code": SCRIPT}})
    assert "script_code" not in summary["geometry"]
    assert summary["source_length"] == len(SCRIPT)


def test_resume_failed_run_with_patch(client, monkeypatch):
    create(client)
    url = f"/api/projects/{project(client)}/agent-runs"
    calls = []

    def respond(model, messages, stage):
        calls.append(stage)
        n = len(calls)
        if n == 1:
            name, args = "submit_design_spec", {"spec": {"chip_summary": "Murray 64 路", "channel_height_um": 100}}
        elif n == 2:
            name, args = "cad_workspace", {"action": "create", "code": SCRIPT.replace("levels=4", "levels=14")}
        elif n in (3, 4):
            return LLMResponse(response_metadata={"finish_reason": "length"}, usage_metadata={"output_tokens": 8192})
        elif n == 5:
            assert "levels=14" in json.loads(messages[1].content)["draft"]["script"]["script_code"]
            name, args = "cad_workspace", {"action": "patch", "search": "levels=14", "code": "levels=4"}
        elif n == 6:
            name, args = "cad_workspace", {"action": "finalize"}
        else:
            name, args = "submit_review", {"target": "pass"}
        return LLMResponse(tool_calls=[{"id": str(n), "name": name, "args": args}],
                           usage_metadata={"output_tokens": 100})

    monkeypatch.setattr(agent, "_invoke_llm", respond)
    first = send(client, url, {"message": "设计 Murray 四向分叉环形集流道"})
    assert worker.tick()
    failed = client.get("/api/runs/" + first["id"]).json()
    assert failed["error"] == "MODEL_MAX_TOKENS"
    assert failed["can_resume_cad"]
    trace_url = "/api/runs/" + first["id"] + "/events?trace_only=true"
    stream = client.get(trace_url).text
    assert "agent.trace" in stream and "assistant.message" not in stream
    assert SCRIPT.split("(")[0] not in stream and "secret-test-key" not in stream
    records = [json.loads(line[6:]) for line in stream.splitlines() if line.startswith("data: ")]
    assert all(item.get("timestamp") for item in records)
    assert sum(item.get("outcome") == "truncated" for item in records) == 2
    assert any(item.get("action") == "create" and item["phase"] == "tool_end" for item in records)
    assert client.get(trace_url, headers={"Authorization": "Bearer " + "B"*32}).status_code == 404
    assert "继续草稿" in failed["answer"]
    assert load_checkpoint(first["id"])["revision"] == 1
    second = send(client, url, {"message": "继续草稿", "thread_id": first["thread_id"]})
    assert worker.tick()
    path = "/api/runs/" + second["id"]
    out = client.get(path).json()
    assert out["status"] == "awaiting_confirmation", out
    assert out["pending"]["parameters"]["geometry"]["script_code"] == SCRIPT
    assert calls.count("language") == 1
    tasks = client.get(path + "/agents").json()["tasks"]
    assert tasks[0]["metrics"]["revision"] == 2
    assert tasks[-1]["metrics"]["used"] == 300
