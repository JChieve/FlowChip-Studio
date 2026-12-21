"""Verification suite for FlowChip Studio v2.0 architecture overhaul."""
from __future__ import annotations

import json
from pathlib import Path

from backend.agents.pipeline import run_pipeline
from backend.llm_client import LLMResponse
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


def test_versioned_migrations_flywheel_and_cache_cleanup(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("FLOWCHIP_DATA", str(tmp_path))
    init()
    with db() as conn:
        ver = conn.execute("PRAGMA user_version").fetchone()[0]
        assert ver == LATEST_SCHEMA_VERSION
        cols = {r[1] for r in conn.execute("PRAGMA table_info(runs)").fetchall()}
        assert "checkpoint_state" in cols

    # Create fake heavy artifacts across 4 jobs
    for i in range(4):
        jdir = tmp_path / "jobs" / f"job_{i}"
        jdir.mkdir(parents=True)
        (jdir / "solution.mph").write_bytes(b"0" * 1024)
        (jdir / "geometry.dxf").write_bytes(b"dxf")
    stats = storage_stats()
    assert stats["heavy_file_count"] == 4
    cleaned = cleanup_heavy_artifacts(keep_latest_jobs=2)
    assert cleaned["removed_files"] == 2

    record_verified_sample(
        prompt="3级Tesla阀",
        design={"chip_type": "script"},
        ports=[{"name": "inlet_1"}],
        stage="cad_succeeded",
    )
    sample_file = tmp_path / "flywheel" / "verified_samples.jsonl"
    assert sample_file.is_file()
    assert "Tesla" in sample_file.read_text("utf-8")


def test_pipeline_checkpoint_resume_and_deterministic_sim():
    """Verify: (1) CAD script + COMSOL clarification saves checkpoint,
    (2) next turn resumes directly at comsol_agent without re-calling cad_agent!"""
    call_log: list[str] = []

    class FakeModel:
        def __init__(self, tier="main"):
            self.tier = tier
            self.tool_names: set[str] = set()

        def bind_tools(self, tools):
            m = FakeModel(self.tier)
            m.tool_names = {t.name for t in tools}
            return m

        def invoke(self, messages):
            if "submit_design_spec" in self.tool_names:
                call_log.append("router")
                return LLMResponse(tool_calls=[{
                    "id": "c1",
                    "name": "submit_design_spec",
                    "args": {
                        "summary_steps": "1. 绘制3级Tesla阀\n2. 配置2D层流仿真",
                        "spec": {
                            "intent": "new_design",
                            "preferred_mode": "script",
                            "pattern_tags": ["complex_script"],
                            "chip_summary": "3级Tesla阀",
                            "channel_height_um": 100,
                            "request_simulation": True,
                        },
                    },
                }])
            if "propose_cad_script" in self.tool_names:
                call_log.append("cad")
                return LLMResponse(tool_calls=[{
                    "id": "c2",
                    "name": "propose_cad_script",
                    "args": {
                        "script": {
                            "channel_height": 100,
                            "fillet_radius_um": 20,
                            "script_summary": "3级Tesla阀",
                            "script_code": TESLA_SCRIPT,
                        }
                    },
                }])
            if "configure_simulation" in self.tool_names:
                call_log.append("comsol")
                if len(call_log) == 3:
                    return LLMResponse(tool_calls=[{
                        "id": "c3",
                        "name": "ask_clarification",
                        "args": {"summary": "请补充入口流量", "questions": []},
                    }])
                return LLMResponse(tool_calls=[{
                    "id": "c4",
                    "name": "configure_simulation",
                    "args": {
                        "summary_note": "水 10 uL/min 2D层流",
                        "simulation": {
                            "physics": "laminar_flow",
                            "study_type": "stationary",
                            "dimension": "2D",
                            "density_kg_m3": 1000.0,
                            "dynamic_viscosity_pa_s": 0.001,
                            "inlet_flow_ul_min": [10.0],
                            "outlet_pressure_pa": 0.0,
                            "inlet_port_names": ["inlet_1"],
                            "outlet_port_names": ["outlet_1"],
                        },
                    },
                }])
            raise AssertionError(f"Unexpected tools: {self.tool_names}")

    # Turn 1: Router -> CAD -> COMSOL (asks clarification & saves checkpoint)
    out1 = run_pipeline({"message": "画一个3级Tesla阀并仿真", "history": [], "parent": None}, lambda tier="main": FakeModel(tier))
    assert call_log == ["router", "cad", "comsol"]
    assert out1.get("new_checkpoint") is not None
    assert out1["new_checkpoint"]["awaiting_stage"] == "comsol"

    # Turn 2: Resumes directly at COMSOL without calling router or cad again!
    out2 = run_pipeline(
        {"message": "常温水，入口流量 10 uL/min", "history": [], "parent": None, "checkpoint": out1["new_checkpoint"]},
        lambda tier="main": FakeModel(tier),
    )
    assert call_log == ["router", "cad", "comsol", "comsol"]
    assert out2.get("proposal") is not None
    assert out2["proposal"]["chip_type"] == "script"
    assert out2["proposal"]["simulation"]["inlet_flow_ul_min"] == [10.0]


def test_visual_critic_png_and_vlm_feedback():
    import base64
    from backend.agents.visual_critic import render_preview_png_b64, run_visual_critic

    d = Design.model_validate({
        "chip_type": "script",
        "geometry": {"unit": "um", "channel_height": 100, "script_code": TESLA_SCRIPT},
    })
    png = base64.b64decode(render_preview_png_b64(d))
    assert png.startswith(b"\x89PNG\r\n\x1a\n")
    assert len(png) > 500

    class FakeVLM:
        def invoke(self, messages):
            assert messages[-1].images_b64 and len(messages[-1].images_b64[0]) > 100
            return LLMResponse(content=json.dumps({"ok": True, "issue": ""}))

    critique = run_visual_critic(d, "3级Tesla阀", lambda tier="fast": FakeVLM(), force=True)
    assert critique.ok and not critique.skipped


def test_split_routers_e2e_and_zero_langchain(tmp_path: Path):
    import os
    import sys
    from fastapi.testclient import TestClient
    from backend.api import app

    os.environ["FLOWCHIP_DATA"] = str(tmp_path)
    os.environ["FLOWCHIP_LOCAL_MODE"] = "1"
    assert "langchain" not in sys.modules and "langgraph" not in sys.modules

    with TestClient(app) as api:
        assert api.get("/healthz").status_code == 200
        assert api.get("/api/dashboard/summary").status_code == 200
        assert api.get("/api/storage/stats").status_code == 200
        assert api.post("/api/storage/cleanup").status_code == 200
        p = api.post(
            "/api/projects",
            json={"name": "A-B-C Verified"},
            headers={"Idempotency-Key": "abc-verify-001"},
        ).json()
        assert api.get(f"/api/projects/{p['id']}/versions").status_code == 200


def test_fast_model_tier_routing(tmp_path: Path):
    import os
    from fastapi.testclient import TestClient
    from backend.api import app
    from backend import llm

    os.environ["FLOWCHIP_DATA"] = str(tmp_path)
    os.environ["FLOWCHIP_LOCAL_MODE"] = "1"
    with TestClient(app) as api:
        c1 = api.post(
            "/api/model-configs",
            json={"name": "Main", "provider": "deepseek", "model": "deepseek-reasoner", "api_key": "sk-1"},
        ).json()
        c2 = api.post(
            "/api/model-configs",
            json={"name": "Fast", "provider": "deepseek", "model": "deepseek-chat", "api_key": "sk-2"},
        ).json()
        assert c1["tier"] == "main" and c2["tier"] == "main"

        t1 = api.post(f"/api/model-configs/{c2['id']}/fast").json()
        assert t1["tier"] == "fast"
        with db() as conn:
            main_cfg = llm.selected_config(conn, "local")
            fast_cfg = llm.selected_fast_config(conn, "local")
        assert fast_cfg is not None and fast_cfg["model"] == "deepseek-chat"
        with llm.use_config(main_cfg, fast_config=fast_cfg):
            assert llm.create_model(tier="main").model == "deepseek-reasoner"
            assert llm.create_model(tier="fast").model == "deepseek-chat"

        t2 = api.post(f"/api/model-configs/{c2['id']}/fast").json()
        assert t2["tier"] == "main"
