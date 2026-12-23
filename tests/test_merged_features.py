import json
import re
from pathlib import Path

import ezdxf
import pytest
from backend import agent, principles, vision_supervisor, worker
from backend.agent_team import Team
from backend.cad_workspace import load_checkpoint
from backend.llm_client import LLMResponse, NativeChatModel
from backend.schema import Design
from backend.storage import db
from engineering.cad import generate, lint_design
from engineering.comsol.solver import validate_solver_result
from test_cad_workspace import SCRIPT
from test_flow import client, project, send
from test_models import create


def test_multilayer_skill_export(tmp_path):
    text = Path("agent/skills/script/SKILL.md").read_text(encoding="utf8")
    code = next(x for x in re.findall(r"```python(.*?)```", text, re.S) if "vascular" in x)
    design = Design(chip_type="script", geometry=dict(unit="um", channel_height=100, script_code=code))
    report = lint_design(design)
    assert report.ok and report.summary["port_count"] == 4
    generate(design, tmp_path)
    layers = {entity.dxf.layer for entity in ezdxf.readfile(tmp_path / "geometry.dxf").modelspace()}
    assert layers == {"VASCULAR", "TISSUE", "MEMBRANE", "ALIGNMENT"}


def test_solver_threshold(monkeypatch):
    monkeypatch.delenv("FLOWCHIP_MASS_BALANCE_LIMIT", raising=False)
    result = dict(template_version="v", solver_version="test", converged=True,
                  metrics=dict(max_velocity_m_s=1, pressure_drop_pa=2, mass_balance_error_fraction=.02,
                               mesh_refinement_delta_fraction=.01))
    with pytest.raises(ValueError):
        validate_solver_result(result, "v")
    monkeypatch.setenv("FLOWCHIP_MASS_BALANCE_LIMIT", "0.03")
    assert validate_solver_result(result, "v") is result


@pytest.mark.parametrize("engine", ["pi", "legacy"])
@pytest.mark.parametrize("alias", [False, True])
def test_vision_handoff_preserves_workspace(client, monkeypatch, engine, alias):
    monkeypatch.setenv("FLOWCHIP_SCHEDULER", engine)
    create(client)
    vision = create(client, provider="deepseek" if alias else "openai", model="gpt-4o", max_tokens=1024)
    selection = vision["id"] + ("::qwen-plus-gateway" if alias else "")
    def respond(model, messages, stage):
        name, args = {
            "language": ("submit_design_spec", {"spec": {"chip_summary": "Murray", "channel_height_um": 100}}),
            "compiler": ("propose_cad_script", {"script": {"script_code": SCRIPT, "channel_height": 100,
                                                            "script_summary": "Murray"}}),
            "review": ("submit_review", {"target": "pass"}),
        }[stage]
        return LLMResponse(tool_calls=[{"name": name, "args": args, "id": stage}],
                           usage_metadata={"output_tokens": 10})

    def inspect(model, messages):
        assert model.model == ("qwen-plus-gateway" if alias else "gpt-4o")
        assert model.max_tokens == 1024 and messages[-1].images_b64
        return LLMResponse(content=json.dumps({"status": "pass", "watch_notes": "check ring"}),
                           usage_metadata={"output_tokens": 37})
    monkeypatch.setattr(agent, "_invoke_llm", respond)
    monkeypatch.setattr(NativeChatModel, "invoke", inspect)
    run = send(client, f"/api/projects/{project(client)}/agent-runs",
               {"message": "Murray", "agent_models": {"cad_vision": selection}})
    assert worker.tick()
    rid = run["id"]
    saved = load_checkpoint(rid)
    assert saved["current"]["script_code"] == SCRIPT
    assert saved["cad_vision_notes"] == "check ring"
    assert Team(rid).budget.used == 67
    with db() as conn:
        trace = [json.loads(r[0]) for r in conn.execute(
            "SELECT payload FROM events WHERE run_id=? AND type='agent.trace'", (rid,))]
    assert any(e["agent"] == "cad_vision" and e["phase"] == "model_end" for e in trace)


def test_unreviewed_memory_is_private_and_disabled(client):
    rule = principles.add_principle("alice", principle="Unique radial collector clearance", source="cad_vision")
    assert not rule["enabled"]
    assert rule["id"] not in {p["id"] for p in principles.list_principles("alice", only_enabled=True)}
    assert not principles.update_principle("bob", rule["id"], enabled=True)
    assert principles.update_principle("alice", rule["id"], enabled=True)["enabled"]


def test_text_only_is_not_approval():
    result = vision_supervisor.run_cad_vision_supervision(user_request="", spec={}, draft_design={},
        preview_data={}, model_config={"model": "deepseek-chat"})
    assert result["skipped"] and result["status"] == "skipped"


def test_invalid_vision_verdict_does_not_pass(monkeypatch):
    monkeypatch.setattr(vision_supervisor, "render_preview_png_b64", lambda *a, **kw: "mock")
    monkeypatch.setattr(NativeChatModel, "invoke", lambda *args: LLMResponse(content='{"status":"unknown"}'))
    response = vision_supervisor.run_cad_vision_supervision(
        user_request="", spec={}, draft_design={}, preview_data={},
        model_config={"model":"gpt-4o", "provider":"openai", "api_key":"fixture"})
    assert response["skipped"] and response["status"] == "skipped"


def test_preflight_uses_design_spec_units():
    result = vision_supervisor.run_physics_preflight({
        "channel_height_um": 110, "simulation_spec": {"inlet_flow_ul_min": [50, 150]}})
    assert result["channel_height_um"] == 110 and result["total_flow_ul_min"] == 200


def test_explicit_comsol_vision_alias(client, tmp_path):
    import base64
    from backend.routers.models import _TINY_VISION_PROBE_PNG_B64
    connection = create(client)
    run = send(client, f"/api/projects/{project(client)}/agent-runs",
               {"message": "fixture", "agent_models": {
                   "comsol_vision": connection["id"] + "::qwen-plus-gateway"}})
    cfg = Team(run["id"]).models["comsol_vision"]
    image = tmp_path / "velocity.png"
    image.write_bytes(base64.b64decode(_TINY_VISION_PROBE_PNG_B64))

    def inspect(model, messages):
        assert model.model == "qwen-plus-gateway"
        assert messages[-1].images_b64 == [_TINY_VISION_PROBE_PNG_B64]
        return LLMResponse(content='{"status":"pass","summary":"verified"}')

    result = vision_supervisor.run_comsol_vision_supervision(
        user_request="fixture", design={}, metrics={}, image_paths=[image],
        model_config=cfg, invoke=inspect)
    assert not result["skipped"] and result["summary"] == "verified"
