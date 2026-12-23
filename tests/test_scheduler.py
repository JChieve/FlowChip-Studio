import json
import pytest
from backend import agent, worker
from backend.llm_client import LLMResponse
from backend.storage import db
from test_flow import client, project, send, approve, DESIGN, SIMULATION
from test_models import create


@pytest.mark.parametrize("engine", ["legacy", "pi"])
def test_round_and_job_trace(client, monkeypatch, engine):
    monkeypatch.setenv("FLOWCHIP_SCHEDULER", engine)
    create(client)
    def model(model, messages, stage):
        if stage == "analysis":
            return LLMResponse(content="validated", usage_metadata={"output_tokens": 5})
        name, args = {
            "language": ("submit_design_spec", {"spec": {"chip_summary": "T", "request_simulation": True}}),
            "compiler": ("propose_design", {"design": DESIGN}),
            "comsol": ("configure_simulation", {"simulation": SIMULATION, "summary_note": "2D"}),
            "review": ("submit_review", {"target": "pass"}),
        }[stage]
        return LLMResponse(tool_calls=[dict(id=stage, name=name, args=args)], usage_metadata={"output_tokens": 5})

    def solve(directory, template):
        for name in worker.RESULTS:
            (directory / name).write_bytes(b"fixture")
        return {"metrics": {"pressure": 42}}

    monkeypatch.setattr(agent, "_invoke_llm", model)
    monkeypatch.setattr(worker, "active_solver_mode", lambda: "executable")
    monkeypatch.setattr(worker, "solve", solve)
    monkeypatch.setattr(worker.vision_supervisor, "run_comsol_vision_supervision",
                        lambda **kw: dict(status="warn", summary="check", sim_coaching="mesh"))
    recorded = []
    monkeypatch.setattr(worker.principles, "distill_principle_sync", lambda **kw: recorded.append(kw["source"]))
    rid = send(client, f"/api/projects/{project(client)}/agent-runs", {"message": "T"})["id"]
    assert worker.tick()
    path = f"/api/runs/{rid}"
    monkeypatch.setenv("FLOWCHIP_SCHEDULER", "legacy" if engine == "pi" else "pi")
    assert worker.pi_runtime.scheduler(rid) == engine
    approve(client, client.get(path).json())
    assert worker.tick()
    with db() as conn:
        events = [json.loads(r[0]) for r in conn.execute(
            "SELECT payload FROM events WHERE run_id=? AND type='agent.trace' ORDER BY id", (rid,))]
        starts = [e for e in events if e["phase"] == "start"]
        names = {e["task_id"]: e["agent"] for e in starts}
        graph = [(e["agent"], [names[p] for p in e["parents"]]) for e in starts]
        assert graph == [("main", []), ("cad", ["main"]), ("simulation", ["cad"]),
                         ("review", ["simulation"]), ("comsol_vision", []),
                         ("analysis", ["comsol_vision"]), ("principle_distiller", ["comsol_vision"])]
        assert recorded == ["comsol_vision"]
        assert worker.Team(rid).budget.used == 25
        assert "validated" in conn.execute("SELECT output FROM jobs WHERE run_id=?", (rid,)).fetchone()[0]


def test_recover_once_without_replaying_jobs(client):
    create(client)
    rid = send(client, f"/api/projects/{project(client)}/agent-runs", {"message": "fixture"})["id"]
    assert worker._claim_next_run()["id"] == rid
    approved = approve(client, send(client, f"/api/projects/{project(client)}/design-runs", DESIGN))
    with db(write=True) as conn:
        conn.execute("UPDATE jobs SET state='running' WHERE run_id=?", (approved["id"],))
    worker.recover()
    worker.recover()
    for key in (rid, approved["id"]):
        assert client.get("/api/runs/" + key).json()["error"] == "WORKER_INTERRUPTED"
        with db() as conn:
            assert conn.execute("SELECT count(*) FROM events WHERE run_id=? AND type='run.error'", (key,)).fetchone()[0] == 1
    assert not worker.tick()


def test_call_replay_and_argument_replacement_are_refused():
    from types import SimpleNamespace
    from backend.pi_bridge import Capabilities
    writes = []
    session = SimpleNamespace(team=SimpleNamespace(remaining=4), role="cad", task_id="t", output=None,
                              state={}, pending={"name": "cad_workspace", "args": {"action": "save"}},
                              request=lambda f, facts: writes.append(f["call_id"]) or {})
    caps = Capabilities(session)
    caps.tasks["t"] = session
    frame = dict(type="tool.request", task_id="t", role="cad", name="cad_workspace",
                 args={"action": "save"}, call_id="c")
    caps.dispatch(frame)
    with pytest.raises(RuntimeError, match="INVALID_MODEL_OUTPUT"):
        caps.dispatch(frame)
    session.pending = {"name": "cad_workspace", "args": {"action": "read"}}
    with pytest.raises(RuntimeError, match="INVALID_MODEL_OUTPUT"):
        caps.dispatch(dict(frame, call_id="d"))
    assert writes == ["c"]
