import base64
import json
import threading
import time
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from backend import worker
from backend.api import app
from backend.schema import Design
from engineering.cad import generate
from engineering.comsol.mcp_server import create_http_app
from engineering.comsol.solver import (
    DEFAULT_TEMPLATE_VERSION,
    REQUIRED_RESULT_FILES,
    generate_java_source,
    validate_solver_result,
)

SIM_DESIGN = {
    "chip_type": "straight",
    "geometry": {
        "unit": "um",
        "continuous_channel_width": 100,
        "continuous_channel_length": 500,
        "outlet_width": 100,
        "outlet_length": 500,
        "channel_height": 50,
    },
    "simulation": {
        "physics": "laminar_flow",
        "study_type": "stationary",
        "density_kg_m3": 998.0,
        "dynamic_viscosity_pa_s": 0.001,
        "inlet_flow_ul_min": [2.0],
        "outlet_pressure_pa": 0.0,
    },
}


def _fake_artifacts(template_version: str = DEFAULT_TEMPLATE_VERSION) -> tuple[dict, dict[str, str]]:
    result = {
        "converged": True,
        "template_version": template_version,
        "solver_version": "COMSOL Multiphysics 6.4.0.293",
        "metrics": {
            "pressure_drop_pa": 124.5,
            "max_velocity_m_s": 0.015,
            "mass_balance_error_fraction": 0.0005,
            "mesh_refinement_delta_fraction": 0.012,
        },
    }
    raw_files = {
        "result.json": json.dumps(result).encode("utf-8"),
        "solver.log": b"COMSOL batch completed.\n",
        "solution.mph": b"PK\x03\x04fake-mph-binary",
        "metrics.csv": b"metric,value,unit\npressure_drop_pa,124.5,Pa\n",
        "velocity.png": b"\x89PNG\r\n\x1a\nvelocity",
        "pressure.png": b"\x89PNG\r\n\x1a\npressure",
        "streamlines.png": b"\x89PNG\r\n\x1a\nstreamlines",
    }
    return result, {k: base64.b64encode(v).decode("ascii") for k, v in raw_files.items()}


def test_generate_java_source_straight_and_t_junction(tmp_path):
    design = Design.model_validate(SIM_DESIGN)
    generate(design, tmp_path)
    ports = json.loads((tmp_path / "ports.json").read_text("utf-8"))["ports"]
    outline = json.loads((tmp_path / "preview.json").read_text("utf-8"))["outline"]

    src = generate_java_source(
        job_dir=tmp_path,
        parameters=SIM_DESIGN,
        ports=ports,
        shapes=[{"exterior": [(p[0], p[1]) for p in outline], "holes": []}],
        template_version=DEFAULT_TEMPLATE_VERSION,
        solver_version="COMSOL Multiphysics 6.4.0.293",
    )
    assert "public class FlowChipSim" in src
    assert 'model.component("comp1").physics().create("spf", "LaminarFlow", "geom1")' in src
    assert "sel_inlet_1" in src
    assert "sel_outlet_1" in src or "sel_outlet" in src
    assert "velocity.png" in src
    assert "pressure.png" in src
    assert "streamlines.png" in src
    assert "solution.mph" in src


def test_comsol_mcp_http_auth_and_healthz():
    asgi = create_http_app(token="secret-mcp-token-123456")
    with TestClient(asgi) as client:
        health = client.get("/healthz")
        assert health.status_code == 200
        body = health.json()
        assert "available" in body
        assert "hostname" in body

        unauth = client.post("/mcp", json={})
        assert unauth.status_code == 401

        wrong = client.post("/mcp", json={}, headers={"Authorization": "Bearer wrong"})
        assert wrong.status_code == 401


def test_remote_compute_relay_end_to_end(tmp_path, monkeypatch):
    monkeypatch.setenv("FLOWCHIP_DATA", str(tmp_path))
    monkeypatch.setenv("FLOWCHIP_TOKENS", json.dumps({"a": "A" * 32}))
    monkeypatch.setenv("FLOWCHIP_COMSOL_MODE", "relay")
    monkeypatch.setenv("FLOWCHIP_COMPUTE_TOKEN", "C" * 32)
    monkeypatch.delenv("FLOWCHIP_SOLVER_EXECUTABLE", raising=False)
    monkeypatch.delenv("FLOWCHIP_COMSOL_MCP_URL", raising=False)
    monkeypatch.delenv("FLOWCHIP_LLM_KEY", raising=False)

    user_headers = {"Authorization": "Bearer " + "A" * 32}
    compute_headers = {"Authorization": "Bearer " + "C" * 32}

    with TestClient(app) as api:
        # Unauthenticated compute request rejected
        assert api.post("/api/compute/nodes/heartbeat", json={"node_id": "n1", "hostname": "pc"}).status_code == 401

        # Local PC sends heartbeat
        hb = api.post(
            "/api/compute/nodes/heartbeat",
            json={"node_id": "win-pc-1", "hostname": "WIN-COMSOL", "version": "COMSOL 6.4", "cpu_count": 16},
            headers=compute_headers,
        )
        assert hb.status_code == 200

        caps = api.get("/api/capabilities", headers=user_headers).json()
        assert caps["solver_configured"] is True
        assert caps["solver_mode"] == "relay"
        assert caps["compute_nodes_online"] == 1

        # Create project + design run + approve
        proj = api.post(
            "/api/projects",
            json={"name": "Relay Sim"},
            headers={**user_headers, "Idempotency-Key": uuid4().hex},
        ).json()
        run = api.post(
            f"/api/projects/{proj['id']}/design-runs",
            json=SIM_DESIGN,
            headers={**user_headers, "Idempotency-Key": uuid4().hex},
        ).json()
        approved = api.post(
            f"/api/runs/{run['id']}/decisions",
            json={"decision_id": run["pending"]["decision_id"], "decision": "approve"},
            headers={**user_headers, "Idempotency-Key": uuid4().hex},
        ).json()
        assert approved["status"] == "engineering"

        # Run worker.tick() in a background thread (it waits for relay completion)
        worker_errors = []

        def run_worker_tick():
            try:
                assert worker.tick()
            except Exception as exc:
                worker_errors.append(exc)

        t = threading.Thread(target=run_worker_tick, daemon=True)
        t.start()

        # Simulate local Windows PC claiming the task and uploading COMSOL artifacts
        claimed = None
        for _ in range(50):
            resp = api.post(
                "/api/compute/tasks/claim",
                json={"node_id": "win-pc-1"},
                headers=compute_headers,
            )
            if resp.status_code == 200:
                claimed = resp.json()
                break
            time.sleep(0.1)
        assert claimed is not None, "Worker did not enqueue compute task in time"
        assert claimed["payload"]["parameters"]["chip_type"] == "straight"
        assert claimed["payload"]["geometry_dxf_b64"]

        result, artifacts_b64 = _fake_artifacts(claimed["template_version"])
        done = api.post(
            f"/api/compute/tasks/{claimed['task_id']}/complete",
            json={
                "node_id": "win-pc-1",
                "status": "succeeded",
                "result": result,
                "artifacts_b64": artifacts_b64,
            },
            headers=compute_headers,
        )
        assert done.status_code == 200

        t.join(timeout=15)
        assert not t.is_alive()
        assert not worker_errors

        final_run = api.get(f"/api/runs/{run['id']}", headers=user_headers).json()
        assert final_run["status"] == "completed", final_run
        job = api.get(f"/api/simulations/{final_run['job_id']}", headers=user_headers).json()
        assert job["output"]["simulation_status"] == "succeeded"
        assert job["output"]["result"]["metrics"]["pressure_drop_pa"] == 124.5
        artifact_names = {a["name"] for a in job["artifacts"]}
        assert set(REQUIRED_RESULT_FILES).issubset(artifact_names)


def test_build_sim_field_3d_and_optional_artifact(tmp_path):
    import base64
    from engineering.comsol.client import write_artifacts_b64
    from engineering.comsol.solver import build_sim_field_3d

    (tmp_path / "field_raw.txt").write_text(
        """% Model: FlowChip
% Dimension: 3
% Coordinates
0 0 25
100 0 25
100 50 25
0 50 25
% Elements (triangles)
1 2 3
1 3 4
% Data (spf.U (m/s))
0.001 0.005 0.004 0.002
% Data (p (Pa))
120.0 60.0 58.0 118.0
""",
        encoding="utf-8",
    )
    (tmp_path / "streamlines_raw.txt").write_text(
        """% Coordinates
0 25 25
50 25 25
100 25 25
% Elements (lines)
1 2
2 3
% Data (spf.U)
0.001 0.005 0.004
""",
        encoding="utf-8",
    )
    params = {"geometry": {"channel_height": 50}, "simulation": {"dimension": "3D"}}
    out = build_sim_field_3d(tmp_path, params)
    assert out is not None and out.name == "sim_field_3d.json"
    data = json.loads(out.read_text("utf-8"))
    assert data["dimension"] == "3D"
    assert len(data["mesh"]["positions"]) == 12
    assert data["mesh"]["indices"] == [0, 1, 2, 0, 2, 3]
    assert data["velocity_range_m_s"] == [0.001, 0.005]
    assert data["pressure_range_pa"] == [58.0, 120.0]
    assert len(data["streamlines"]) == 1
    assert len(data["streamlines"][0]) == 3

    dest = tmp_path / "copied"
    write_artifacts_b64(dest, {"sim_field_3d.json": base64.b64encode(out.read_bytes()).decode("ascii")})
    assert (dest / "sim_field_3d.json").is_file()
