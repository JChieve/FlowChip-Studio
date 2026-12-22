"""Verification suite for FlowChip Studio v2.0 fused architecture (Electron + Pi + MicrofluidicsKernel)."""
from __future__ import annotations

import os
from pathlib import Path

from backend import agent, llm
from backend.agent_team import profile
from backend.schema import Design
from backend.storage import (
    LATEST_SCHEMA_VERSION,
    cleanup_heavy_artifacts,
    db,
    init,
    record_verified_sample,
    storage_stats,
)
from engineering.cad import (
    execute_cad_script,
    generate,
    lint_design,
    lint_shapes,
    preview,
    validate_script_ast,
)


TESLA_SCRIPT = """
def build(chip):
    chip.set_height(100)
    chip.set_fillet(20)
    valve = chip.add(tesla_valve(stages=3, channel_width=120))
    w_in = chip.well(1000, center=(valve.inlets[0].x - 700, valve.inlets[0].y))
    w_out = chip.well(1000, center=(valve.outlets[0].x + 700, valve.outlets[0].y))
    chip.connect(w_in.right, valve.inlets[0], width=120)
    chip.connect(valve.outlets[0], w_out.left, width=120)
    chip.mark_inlet("inlet_1", w_in)
    chip.mark_outlet("outlet_1", w_out)
"""


def test_microfluidics_kernel_script_and_dxf_export(tmp_path: Path):
    design = Design.model_validate({
        "chip_type": "script",
        "geometry": {
            "unit": "um",
            "channel_height": 100,
            "fillet_radius_um": 20,
            "script_summary": "3级Tesla阀微流控芯片",
            "script_code": TESLA_SCRIPT,
        },
    })
    report = lint_design(design)
    assert report.ok, report.to_prompt_feedback()
    assert report.summary["shape_count"] == 1
    assert report.summary["port_names"] == ["inlet_1", "outlet_1"]

    prev = preview(design)
    assert len(prev["ports"]) == 2
    generate(design, tmp_path)
    assert (tmp_path / "geometry.dxf").is_file()
    assert b"LWPOLYLINE" in (tmp_path / "geometry.dxf").read_bytes()


def test_sandbox_blocks_unsafe_code():
    for bad in (
        "import os\ndef build(chip): pass",
        "def build(chip): open('x.txt', 'w')",
        "def build(chip): return chip.__class__",
    ):
        try:
            validate_script_ast(bad)
            raise AssertionError(f"Expected ValueError for unsafe code: {bad}")
        except ValueError:
            pass


def test_linter_detects_disconnected_regions_and_floating_ports():
    bad_script = """
def build(chip):
    chip.set_height(100)
    w1 = chip.well(500, center=(0, 0))
    w2 = chip.well(500, center=(5000, 0))
    chip.mark_inlet("inlet_1", w1)
    chip.mark_outlet("outlet_1", (9000, 9000))
"""
    shapes, ports = execute_cad_script(bad_script, channel_height_um=100)
    report = lint_shapes(shapes, ports)
    assert not report.ok
    codes = {e.code for e in report.errors}
    assert "DISCONNECTED_REGIONS" in codes
    assert "FLOATING_PORT" in codes


def test_branching_cad_truncation_retry(monkeypatch):
    from contextlib import nullcontext
    from unittest.mock import Mock
    import pytest
    from backend.llm_client import LLMResponse
    from backend.pi_runtime import Round

    from backend.agent_team import Budget
    team = Mock(remaining=16, budget=Budget())
    team.model.return_value = nullcontext()
    monkeypatch.setattr(agent, "model", Mock())
    task = Round(team, lambda: False, {"spec": {"request": "四向分叉，64 条末端接环形集流道"}, "spec_steps": ""})
    task.parent = None
    frame = task.start_cad()
    assert frame["tools"] == ["propose_cad_script", "cad_workspace"]
    assert "ChipBuilder" in frame["prompt"]
    invoke = Mock(return_value=LLMResponse(response_metadata={"finish_reason": "length"},
                                           invalid_tool_calls=[{"name": "propose_cad_script"}]))
    monkeypatch.setattr(agent, "_invoke_llm", invoke)
    with pytest.raises(RuntimeError, match="MODEL_MAX_TOKENS"):
        task.complete([])
    assert invoke.call_count == 2
    assert "循环" in task.messages[-1].content


def test_pi_cad_profile_loads_script_skill_and_tool():
    prompt, selected, skills = profile(
        "cad",
        {"request": "请画一个3级Tesla阀微流控芯片"},
        [agent.propose_design, agent.patch_blocks, agent.propose_cad_script],
        {"sim_section": "", "dim_rule": ""},
    )
    assert "propose_cad_script" in selected
    assert "script" in skills
    assert "MicrofluidicsKernel" in prompt

    design = agent.validate_cad_script_proposal(
        {
            "script": {
                "channel_height": 100,
                "fillet_radius_um": 20,
                "script_summary": "3级Tesla阀",
                "script_code": TESLA_SCRIPT,
            }
        },
        {"channel_height_um": 100},
    )
    assert design.chip_type == "script"


def test_fused_api_storage_v3_and_fast_tier(tmp_path: Path):
    from fastapi.testclient import TestClient
    from backend.api import app

    os.environ["FLOWCHIP_DATA"] = str(tmp_path)
    os.environ["FLOWCHIP_LOCAL_MODE"] = "1"

    with TestClient(app) as api:
        with db() as conn:
            ver = conn.execute("PRAGMA user_version").fetchone()[0]
            assert ver == LATEST_SCHEMA_VERSION
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
            assert {"agent_settings", "agent_tasks", "agent_messages"}.issubset(tables)

        caps = api.get("/api/capabilities").json()
        assert caps["agent_runtime"] == "pi"
        assert "team" in caps["agent_modes"]

        assert api.get("/api/storage/stats").status_code == 200
        assert api.post("/api/storage/cleanup").status_code == 200

        c1 = api.post(
            "/api/model-configs",
            json={"name": "Main", "provider": "deepseek", "model": "deepseek-reasoner", "api_key": "sk-1"},
        ).json()
        c2 = api.post(
            "/api/model-configs",
            json={"name": "Fast", "provider": "deepseek", "model": "deepseek-chat", "api_key": "sk-2"},
        ).json()
        t1 = api.post(f"/api/model-configs/{c2['id']}/fast").json()
        assert t1["tier"] == "fast"
        with db() as conn:
            fc = llm.selected_fast_config(conn, "local")
        assert fc is not None and fc["model"] == "deepseek-chat"
        record_verified_sample(prompt="Tesla", design={"chip_type": "script"})
        assert (tmp_path / "flywheel" / "verified_samples.jsonl").is_file()
