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
    from backend.pi_runtime import Round

    from backend.agent_team import Budget
    team = Mock(remaining=16, budget=Budget())
    team.model.return_value = nullcontext()
    monkeypatch.setattr(agent, "model", Mock())
    task = Round(team, lambda: False, {"spec": {"request": "四向分叉，64 条末端接环形集流道"}, "spec_steps": ""})
    task.parent = None
    frame = task.start_cad()
    assert "cad_workspace" in frame["tools"]
    assert "ChipBuilder" in frame["prompt"]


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


def test_parametric_script_params_dim_and_port_leads(tmp_path):
    from engineering.cad import generate, preview
    from engineering.schema import Design

    code = """
def build(chip):
    d_in = chip.param("inlet_d", 1000, label="入口孔径", min=200, max=3000)
    d_out = chip.param("outlet_d", 1000, label="出口孔径", min=200, max=3000)
    w_lead = chip.param("lead_w", 400, label="主流道宽", min=50, max=1200)
    l_lead = chip.param("lead_l", 600, label="引出段长", min=100, max=3000)
    chamber = chip.rect(2000, 1200, (0, 0))
    w1 = chip.well(d_in, (-1000 - l_lead - d_in / 2, 0))
    w2 = chip.well(d_out, (1000 + l_lead + d_out / 2, 0))
    chip.channel(w1.center, chamber.left, w_lead)
    chip.channel(chamber.right, w2.center, w_lead)
    chip.mark_inlet("inlet", w1)
    chip.mark_outlet("outlet", w2)
    chip.dim(chamber.left, chamber.right, label="主腔室 2000 μm")
    chip.alignment_marks()
"""
    d1 = Design(chip_type="script", geometry={"channel_height": 50, "script_code": code})
    p1 = preview(d1)
    assert len(p1["param_defs"]) == 4
    assert len(p1["annotations"]) == 1
    in1 = next(p for p in p1["ports"] if p["name"] == "inlet")
    out1 = next(p for p in p1["ports"] if p["name"] == "outlet")
    assert in1["diameter_um"] == 1000.0
    assert in1["lead_width_um"] == 400.0
    assert abs(in1["lead_length_um"] - 600.0) <= 2.0
    assert out1["lead_width_um"] == 400.0
    assert abs(out1["lead_length_um"] - 600.0) <= 2.0

    # Override parameters without LLM and verify updated geometry & DXF export
    d2 = Design(
        chip_type="script",
        geometry={
            "channel_height": 50,
            "script_code": code,
            "script_params": {"inlet_d": 1400, "lead_l": 900},
        },
    )
    p2 = preview(d2)
    in2 = next(p for p in p2["ports"] if p["name"] == "inlet")
    assert in2["diameter_um"] == 1400.0
    assert abs(in2["lead_length_um"] - 900.0) <= 2.0
    generate(d2, tmp_path / "out")
    assert (tmp_path / "out" / "geometry.dxf").is_file()
    assert (tmp_path / "out" / "preview.json").is_file()

    # Guard 1: unused chip.param variable must be caught by AST check
    from engineering.cad.sandbox import find_unused_chip_params
    bad_code = code.replace("w1 = chip.well(d_in, (-1000 - l_lead - d_in / 2, 0))", "w1 = chip.well(d_in, (-1700, 0))").replace("w2 = chip.well(d_out, (1000 + l_lead + d_out / 2, 0))", "w2 = chip.well(d_out, (1500, 0))")
    assert find_unused_chip_params(code) == []
    assert find_unused_chip_params(bad_code) == ["l_lead"]

    # Guard 2: equal-lead check triggers only when requested AND asymmetric
    from backend import pi_review
    asym_preview = {"ports": [
        {"name": "inlet", "lead_length_um": 740.0},
        {"name": "outlet", "lead_length_um": 299.4},
    ]}
    assert pi_review.check_geometry({}, {"channel_height": 15}, preview_data=asym_preview, user_request="画一个普通芯片") is None
    msg = pi_review.check_geometry({}, {"channel_height": 15}, preview_data=asym_preview, user_request="入口与出口主干道统一设为相同长度")
    assert msg is not None and "740" in msg and "299" in msg
    sym_preview = {"ports": [
        {"name": "inlet", "lead_length_um": 600.0},
        {"name": "outlet", "lead_length_um": 600.0},
    ]}
    assert pi_review.check_geometry({}, {"channel_height": 15}, preview_data=sym_preview, user_request="入口与出口主干道统一设为相同长度") is None


