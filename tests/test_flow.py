import json
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from backend import agent, worker
from backend.api import app
from backend.llm_client import NativeChatModel

DESIGN = {
    "chip_type": "T_junction",
    "geometry": {
        "unit": "um", "continuous_channel_width": 100, "continuous_channel_length": 1500,
        "dispersed_channel_width": 120, "dispersed_channel_length": 800,
        "outlet_width": 150, "outlet_length": 2500, "channel_height": 50,
    },
}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("FLOWCHIP_DATA", str(tmp_path))
    monkeypatch.setenv("FLOWCHIP_TOKENS", json.dumps({"a": "A" * 32, "b": "B" * 32}))
    monkeypatch.delenv("FLOWCHIP_LLM_KEY", raising=False)
    monkeypatch.delenv("DASHSCOPE_API_KEY", raising=False)
    monkeypatch.delenv("FLOWCHIP_SOLVER_EXECUTABLE", raising=False)
    with TestClient(app, headers={"Authorization": "Bearer " + "A" * 32}) as api:
        yield api


def send(client, path, body, key=None, status=202):
    response = client.post(path, json=body, headers={"Idempotency-Key": key or uuid4().hex})
    assert response.status_code == status, response.text
    return response.json()


def project(client):
    return send(client, "/api/projects", {"name": "Test"}, status=201)["id"]


def approve(client, run):
    return send(client, f"/api/runs/{run['id']}/decisions",
                {"decision_id": run["pending"]["decision_id"], "decision": "approve"}, status=200)


def test_agent_tools_confirmation_and_sse(client, monkeypatch):
    calls = []

    def model_api(request):
        body = json.loads(request.content)
        calls.append(body)
        tool_names = {t["function"]["name"] for t in body["tools"]}
        if len(calls) == 1:
            assert tool_names == {"submit_design_spec", "ask_clarification"}
            name, args = "submit_design_spec", {
                "summary_steps": "1. 创建 T 型微流控通道",
                "spec": {
                    "intent": "new_design",
                    "preferred_mode": "classic",
                    "chip_summary": "T 型芯片，测试 CAD",
                    "channel_height_um": 50,
                },
            }
        elif tool_names == {"submit_review"}:
            name, args = "submit_review", {"target": "pass"}
        else:
            assert "propose_design" in tool_names
            name, args = "propose_design", {"design": DESIGN}
        return httpx.Response(200, json={"id": f"mock-{len(calls)}", "object": "chat.completion",
            "model": "qwen-plus", "choices": [{"index": 0, "finish_reason": "tool_calls",
                "message": {"role": "assistant", "content": None, "tool_calls": [
                    {"id": f"call-{len(calls)}", "type": "function",
                     "function": {"name": name, "arguments": json.dumps(args)}}]}}]})

    monkeypatch.setenv("FLOWCHIP_LLM_KEY", "fixture-only")
    http = httpx.Client(transport=httpx.MockTransport(model_api))
    monkeypatch.setattr(agent, "model", lambda **kwargs: NativeChatModel(
        protocol="openai", model="qwen-plus", api_key="fixture",
        base_url="https://fixture.invalid/v1", http_client=http, max_retries=0,
    ))
    pid = project(client)
    run = send(client, f"/api/projects/{pid}/agent-runs", {"message": "生成 T 型芯片，测试 CAD"})
    assert worker.tick()
    pending = client.get(f"/api/runs/{run['id']}").json()
    assert pending["status"] == "awaiting_confirmation", pending
    assert not worker.tick()
    assert len(pending["pending"]["preview"]["ports"]) == 3
    approved = approve(client, pending)
    assert approved["status"] == "engineering"
    assert worker.tick()
    done = client.get(f"/api/runs/{run['id']}").json()
    assert done["status"] == "completed", done
    progress = client.get(f"/api/runs/{run['id']}/events").text
    assert "event: agent.progress" in progress
    assert '"agent":"main"' in progress and '"agent":"cad"' in progress
    assert "fixture-only" not in progress
    assert len(calls) == 3  # language, CAD, review
    job = client.get(f"/api/simulations/{done['job_id']}").json()
    assert job["output"]["simulation_status"] == "not_requested"
    artifact = next(a for a in job["artifacts"] if a["name"] == "geometry.dxf")
    assert b"LWPOLYLINE" in client.get(f"/api/artifacts/{artifact['id']}").content
    frames = client.get(f"/api/runs/{run['id']}/events",
                        headers={"Last-Event-ID": str(pending["last_event_id"])}).text
    assert "event: artifact.ready" in frames
    assert "event: decision.required" not in frames
    assert '"status":"completed"' in frames
    other = {"Authorization": "Bearer " + "B" * 32}
    for path in (f"/api/runs/{run['id']}", f"/api/runs/{run['id']}/events",
                 f"/api/simulations/{done['job_id']}", f"/api/artifacts/{artifact['id']}"):
        assert client.get(path, headers=other).status_code == 404


@pytest.mark.parametrize("scenario", ["retry", "cancel", "clarify", "simulate_current", "exhaust"])
def test_pi_delegation(client, monkeypatch, scenario):
    from backend.llm_client import AIMessage, ToolMessage

    monkeypatch.setenv("FLOWCHIP_LLM_KEY", "fixture-only")
    stages = []

    def respond(model, messages, stage):
        stages.append(stage)
        if stage == "language":
            if scenario == "clarify":
                name, args = "ask_clarification", {"summary": "请确认高度", "questions": [
                    {"id": "height", "label": "通道高度", "options": ["50", "80"]}]}
            else:
                name, args = "submit_design_spec", {"summary_steps": "生成 T 型",
                    "spec": {"chip_summary": "T 型", "intent": "simulate_current" if scenario == "simulate_current"
                             else "new_design"}}
        elif stage == "review":
            name, args = "submit_review", {"target": "pass"}
        else:
            assert stage == "compiler"
            if scenario == "cancel":
                assert client.post(f"/api/runs/{run['id']}/cancel").status_code == 200
            if len(stages) > 2:
                assert isinstance(messages[-1], ToolMessage)
                assert messages[-1].tool_call_id == str(len(stages) - 1)
            invalid = scenario == "exhaust" or (scenario == "retry" and len(stages) == 2)
            name, args = "propose_design", {"design": {} if invalid else DESIGN}
        return AIMessage(content="", tool_calls=[{"id": str(len(stages)), "name": name, "args": args}])

    monkeypatch.setattr(agent, "_invoke_llm", respond)
    pid = project(client)
    run = send(client, f"/api/projects/{pid}/agent-runs", {"message": "T 型"})
    assert worker.tick()
    result = client.get(f"/api/runs/{run['id']}").json()
    assert client.get(f"/api/projects/{pid}/versions").json() == []
    assert not worker.tick()
    if scenario == "retry":
        assert stages == ["language", "compiler", "compiler", "review"]
        assert result["status"] == "awaiting_confirmation"
    elif scenario == "cancel":
        assert result["status"] == "cancelled" and not result.get("pending")
    elif scenario == "exhaust":
        assert stages.count("compiler") == 3  # initial call plus two repeated errors
        assert result["status"] == "needs_input" and not result.get("pending")
    else:
        assert stages == ["language"]
        assert result["status"] == "needs_input"
        assert ("flowchip-options" if scenario == "clarify" else "几何结构") in result["answer"]


SIMULATION = {"density_kg_m3": 998, "dynamic_viscosity_pa_s": 0.001,
              "inlet_flow_ul_min": [4, 4], "outlet_pressure_pa": 0}


@pytest.mark.parametrize("scenario", [
    "geometry_rework", "flow_rework", "repeat_issue", "locked_geometry",
    "disabled_3d", "unknown_port", "clarify_flow", "cad_only_review", "height_mismatch",
])
def test_pi_review_and_simulation(client, monkeypatch, scenario):
    from backend.llm_client import AIMessage, ToolMessage

    monkeypatch.setenv("FLOWCHIP_LLM_KEY", "fixture-only")
    monkeypatch.setenv("FLOWCHIP_ENABLE_3D_SIM", "0")
    stages = []
    pid = project(client)
    intent = {"locked_geometry": "simulate_current", "cad_only_review": "modify_current"}.get(scenario, "new_design")
    if intent != "new_design":
        approve(client, send(client, f"/api/projects/{pid}/design-runs", DESIGN))
        assert worker.tick()

    def respond(model, messages, stage):
        stages.append(stage)
        payload = json.loads(messages[1].content)
        if stage == "language":
            name = "submit_design_spec"
            args = {"summary_steps": "设计 T 型", "spec": {
                "intent": intent, "chip_summary": "T 型", "request_simulation": intent == "new_design",
                "channel_height_um": 60 if scenario == "height_mismatch" else None,
                "simulation_spec": {"dimension": "3D" if scenario == "disabled_3d" else "2D",
                                    "inlet_flow_ul_min": [4, 4]},
            }}
        elif stage == "compiler":
            height = 50
            if stages.count(stage) == 2:
                assert "60" in payload["review_issue"]
                assert payload["previous_draft"]["geometry"]["channel_height"] == 50
                height = 60
            name, args = "propose_design", {"design": {**DESIGN, "geometry": {
                **DESIGN["geometry"], "channel_height": height}}}
        elif stage == "comsol":
            assert len(payload["geometry_ports"]) == 3
            sim = dict(SIMULATION)
            if scenario == "geometry_rework":
                height = 50 if stages.count(stage) == 1 else 60
                assert payload["geometry_summary"]["channel_height_um"] == height
                assert not payload["base_design"]["simulation"]
                sim["mesh_level"] = stages.count(stage)
            if scenario == "flow_rework":
                if stages.count(stage) == 1:
                    sim["inlet_flow_ul_min"] = [3, 4]
                else:
                    assert "inlet_flow_ul_min" in payload["review_issue"]
            if scenario == "unknown_port":
                if stages.count(stage) == 1:
                    sim["inlet_port_names"] = ["bad1", "bad2"]
                else:
                    assert isinstance(messages[-1], ToolMessage)
                    assert "bad1" in messages[-1].content
            name, args = "configure_simulation", {"simulation": sim, "summary_note": "已配置 2D"}
            if scenario == "clarify_flow":
                name, args = "ask_clarification", {"summary": "请确认流量", "questions": [
                    {"id": "flow", "label": "入口流量", "options": ["4", "8"]}]}
        else:
            assert stage == "review"
            assert [t["function"]["name"] for t in model.kwargs["tools"]] == ["submit_review"]
            name, args = "submit_review", {"target": "pass"}
            if scenario == "repeat_issue":
                args = {"target": "simulation", "issue": "请核实流量"}
            if scenario == "locked_geometry" or (scenario == "geometry_rework" and stages.count(stage) == 1):
                args = {"target": "cad", "issue": "高度改为 60"}
        return AIMessage(content="", tool_calls=[{"id": str(len(stages)), "name": name, "args": args}])

    monkeypatch.setattr(agent, "_invoke_llm", respond)
    run = send(client, f"/api/projects/{pid}/agent-runs", {"message": "核对 T 型设计"})
    assert worker.tick()
    result = client.get(f"/api/runs/{run['id']}").json()
    assert not worker.tick()
    if scenario in {"repeat_issue", "locked_geometry", "disabled_3d", "clarify_flow"}:
        assert result["status"] == "needs_input" and not result.get("pending"), result
        if scenario == "locked_geometry":
            assert stages == ["language", "comsol", "review"]
        elif scenario == "disabled_3d":
            assert stages == ["language", "compiler"] and "3D" in result["answer"]
        elif scenario == "clarify_flow":
            assert "flowchip-options" in result["answer"] and "review" not in stages
        else:
            assert stages.count("review") == stages.count("comsol") == 2
        return
    assert result["status"] == "awaiting_confirmation", result
    proposal = result["pending"]["parameters"]
    if scenario == "geometry_rework":
        assert stages == ["language"] + ["compiler", "comsol", "review"] * 2
        assert proposal["geometry"]["channel_height"] == 60
        assert proposal["simulation"]["mesh_level"] == 2
    elif scenario == "height_mismatch":
        assert stages == ["language", "compiler", "compiler", "comsol", "review"]
        assert proposal["geometry"]["channel_height"] == 60
    elif scenario == "cad_only_review":
        assert stages == ["language", "compiler", "review"]
        assert not proposal["simulation"]
    else:
        assert stages == ["language", "compiler", "comsol", "comsol", "review"]
        assert proposal["simulation"]["inlet_flow_ul_min"] == [4, 4]


def test_idempotency_and_rejection(client):
    pid = project(client)
    path = f"/api/projects/{pid}/design-runs"
    first = send(client, path, DESIGN, "same-key")
    assert send(client, path, DESIGN, "same-key") == first
    assert client.post(path, json=DESIGN | {"chip_type": "Y_junction"},
                       headers={"Idempotency-Key": "same-key"}).status_code == 409
    body = {"decision_id": first["pending"]["decision_id"], "decision": "reject"}
    decisions = f"/api/runs/{first['id']}/decisions"
    rejected = send(client, decisions, body, "reject-key", 200)
    assert rejected["status"] == "rejected"
    assert send(client, decisions, body, "reject-key", 200) == rejected
    assert client.get(f"/api/projects/{pid}/versions").json() == []


def test_solver_disabled_preserves_cad(client):
    run = send(client, f"/api/projects/{project(client)}/design-runs", DESIGN | {
        "simulation": {"density_kg_m3": 998, "dynamic_viscosity_pa_s": 0.001,
                       "inlet_flow_ul_min": [4, 4], "outlet_pressure_pa": 0},
    })
    accepted = approve(client, run)
    worker.tick()
    response = client.get(f"/api/simulations/{accepted['job_id']}").json()
    assert response["output"]["simulation_status"] == "unavailable"
    assert response["error"] == "SOLVER_NOT_CONFIGURED"
    assert len(response["artifacts"]) == 4


def test_model_disabled_and_bad_geometry(client):
    pid = project(client)
    response = send(client, f"/api/projects/{pid}/agent-runs", {"message": "设计一个流道"}, status=503)
    assert response["detail"] == "MODEL_NOT_CONFIGURED"
    send(client, f"/api/projects/{pid}/design-runs", DESIGN | {"chip_type": "straight"}, status=422)


def test_delete_project_cascades(client):
    pid = project(client)
    run = send(client, f"/api/projects/{pid}/design-runs", DESIGN)
    approve(client, run)
    worker.tick()
    other = {"Authorization": "Bearer " + "B" * 32}
    assert client.delete(f"/api/projects/{pid}", headers=other).status_code == 404
    deleted = client.delete(f"/api/projects/{pid}")
    assert deleted.status_code == 200
    assert deleted.json() == {"deleted": True}
    assert client.get("/api/projects").json() == []
    assert client.get(f"/api/projects/{pid}/runs").status_code == 404
