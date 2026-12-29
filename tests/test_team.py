import json
from threading import Barrier

import pytest
from backend.llm_client import AIMessage

from backend import agent, llm, pi_runtime, worker
from backend.storage import db
from test_flow import DESIGN, approve, client, project, send
from test_models import create


SCRIPT_T = {
    "channel_height": 50,
    "script_summary": "T 型微流控芯片",
    "script_code": (
        "def build(chip):\n"
        "    chip.channel((0, 50), (1500, 50), width=100)\n"
        "    chip.channel((760, 50), (760, 800), width=120)\n"
        "    chip.mark_inlet('inlet_1', (0, 50), width=100)\n"
        "    chip.mark_inlet('inlet_2', (760, 800), width=120)\n"
        "    chip.mark_outlet('outlet', (1500, 50), width=100)\n"
    ),
}


@pytest.mark.parametrize("conflict", [False, True])
def test_strict_review(client, monkeypatch, conflict):
    create(client)
    alternate = create(client, provider="openai", model="review-model")
    pid = project(client)
    run = send(client, f"/api/projects/{pid}/agent-runs", {
        "message": "核对 T 型芯片", "review_level": "strict", "agent_models": {"review": alternate["id"]},
    })
    assert client.delete(f"/api/model-configs/{alternate['id']}").status_code == 200

    def respond(model, messages, stage):
        if stage == "language":
            name, args = "submit_design_spec", {"spec": {"chip_summary": "T 型"}}
        elif stage == "compiler":
            name, args = "propose_cad_script", {"script": SCRIPT_T}
        else:
            assert stage == "review"
            assert llm.active_config.get()["model"] == "review-model"
            assert [t["function"]["name"] for t in model.kwargs["tools"]] == ["submit_review"]
            name = "submit_review"
            args = {"target": "pass"}
            if conflict:
                args = {"target": "user", "issue": "尺寸需确认"}
        return AIMessage(content="", tool_calls=[{"id": stage, "name": name, "args": args}])

    monkeypatch.setattr(agent, "_invoke_llm", respond)
    assert worker.tick()
    path = f"/api/runs/{run['id']}"
    result = client.get(path).json()
    assert result["status"] == ("needs_input" if conflict else "awaiting_confirmation"), result
    board = client.get(path + "/agents").json()
    assert board["mode"] == "subagents"
    assert board["review_level"] == "strict"
    assert {t["role"] for t in board["tasks"]} == {"main", "cad", "review"}
    assert "secret-test-key" not in json.dumps(board)
    assert not worker.tick()
    assert client.get(path + "/agents", headers={"Authorization": "Bearer " + "B"*32}).status_code == 404
    assert client.delete(f"/api/projects/{pid}").status_code == 200
    with db() as conn:
        for table in ("agent_settings", "agent_tasks", "agent_messages"):
            assert not conn.execute(f"SELECT 1 FROM {table}").fetchone()


def test_analysis_is_readonly(client, monkeypatch):
    create(client)
    run = approve(client, send(client, f"/api/projects/{project(client)}/design-runs", DESIGN))

    def respond(model, messages, stage):
        assert stage == "analysis" and not getattr(model, "kwargs", {}).get("tools")
        assert "出口参考压力" in messages[0].content
        assert json.loads(messages[1].content)["validated_metrics"] == {"pressure": 42}
        return AIMessage(content="压力 42 Pa")

    monkeypatch.setattr(agent, "_invoke_llm", respond)
    with llm.use_config(worker.run_model_config(run["id"]), run_id=run["id"]):
        assert pi_runtime.analyze(DESIGN, {"pressure": 42}, run["id"], lambda: False) == "压力 42 Pa"
    task = client.get(f"/api/runs/{run['id']}/agents").json()["tasks"][0]
    assert task["skills"] == ["pressure"] and task["state"] == "completed"


def test_role_config_scoped_to_owner(client):
    foreign = client.post("/api/model-configs", headers={"Authorization": "Bearer " + "B"*32},
                          json={"name": "private", "provider": "deepseek", "model": "test",
                                "api_key": "fixture-key"}).json()
    create(client)
    path = f"/api/projects/{project(client)}/agent-runs"
    send(client, path, {"message": "test", "agent_models": {"main": foreign["id"]}}, status=404)
    send(client, path, {"message": "test", "agent_models": {"other": foreign["id"]}}, status=422)


def test_stale_port_edit_never_queues(client):
    run = send(client, f"/api/projects/{project(client)}/design-runs", DESIGN)
    request = {"decision_id": run["pending"]["decision_id"], "decision": "approve",
               "parameters": DESIGN | {"simulation": {
                   "density_kg_m3": 998, "dynamic_viscosity_pa_s": 0.001,
                   "inlet_flow_ul_min": [4, 4], "inlet_port_names": ["missing", "missing2"],
                   "outlet_pressure_pa": 0}}}
    send(client, f"/api/runs/{run['id']}/decisions", request, status=422)
    assert client.get(f"/api/runs/{run['id']}").json()["status"] == "awaiting_confirmation"
    assert not worker.tick()


def test_review_corrects_once_and_rechecks(client, monkeypatch):
    create(client)
    calls = []

    def respond(model, messages, stage):
        calls.append(stage)
        data = json.loads(messages[1].content)
        if stage == "language":
            name, args = "submit_design_spec", {"spec": {"chip_summary": "T 型"}}
        elif stage == "compiler":
            if calls.count("compiler") == 2:
                assert data["review_issue"] == "调整高度"
            name, args = "propose_cad_script", {"script": SCRIPT_T}
        else:
            assert data["geometry_summary"]["shape_count"] == 1
            assert len(data["ports"]) == 3
            name, args = "submit_review", {"target": "pass"}
            if stage == "review" and not data["prior_issue"]:
                args = {"target": "cad", "issue": "调整高度"}
        return AIMessage(content="", tool_calls=[{"id": stage, "name": name, "args": args}])

    monkeypatch.setattr(agent, "_invoke_llm", respond)
    run = send(client, f"/api/projects/{project(client)}/agent-runs", {"review_level": "strict", "message": "T 型"})
    assert worker.tick()
    path = f"/api/runs/{run['id']}"
    assert client.get(path).json()["status"] == "awaiting_confirmation"
    assert calls.count("compiler") == calls.count("review") == 2
    with db() as conn:
        trace = [json.loads(row[0]) for row in conn.execute(
            "SELECT payload FROM events WHERE run_id=? AND type='agent.trace' ORDER BY id", (run["id"],))]
    nodes = [frame for frame in trace if frame["phase"] == "start"]
    assert nodes[0]["parents"] == []
    assert nodes[1]["parents"] == [nodes[0]["task_id"]]
    assert nodes[2]["agent"] == "review"
    assert nodes[2]["parents"] == [nodes[1]["task_id"]]
    assert nodes[3]["parents"] == [nodes[2]["task_id"]]
    for kind in ("tool", "model"):
        starts = {e["call_id"] for e in trace if e["phase"] == kind + "_start"}
        ends = {e["call_id"] for e in trace if e["phase"] == kind + "_end"}
        assert len(starts) == 5 and starts == ends
    assert "调整高度" not in json.dumps(trace, ensure_ascii=False)
    assert any(m["recipient"] == "cad" and m["body"] == "调整高度"
               for m in client.get(path + "/agents").json()["messages"])


def test_rework_exhausted_reports_clear_reason(client, monkeypatch):
    create(client)

    def respond(model, messages, stage):
        if stage == "language":
            name, args = "submit_design_spec", {"spec": {"chip_summary": "T 型"}}
        elif stage == "compiler":
            name, args = "propose_cad_script", {"script": SCRIPT_T}
        else:
            name, args = "submit_review", {"target": "cad", "issue": "通道宽度偏差"}
        return AIMessage(content="", tool_calls=[{"id": stage, "name": name, "args": args}])

    monkeypatch.setattr(agent, "_invoke_llm", respond)
    run = send(client, f"/api/projects/{project(client)}/agent-runs", {"review_level": "strict", "message": "T 型"})
    assert worker.tick()
    result = client.get(f"/api/runs/{run['id']}").json()
    assert result["status"] == "needs_input"
    assert "自动复核返工后仍存在未解决偏差" in result["answer"]
    assert "通道宽度偏差" in result["answer"]


def test_invalid_tool_is_never_executed(client, monkeypatch):
    create(client)
    calls = []

    def respond(model, messages, stage):
        calls.append(stage)
        if len(calls) == 1:
            return AIMessage(content="", tool_calls=[{"id": "x", "name": "submit_simulation", "args": {}}])
        return AIMessage(content="请补充几何参数")

    monkeypatch.setattr(agent, "_invoke_llm", respond)
    run = send(client, f"/api/projects/{project(client)}/agent-runs", {"message": "说明"})
    assert worker.tick()
    assert calls == ["language", "language"]
    assert client.get(f"/api/runs/{run['id']}").json()["status"] == "needs_input"
    assert not worker.tick()
