"""Run on a deployed host. Checks API, durable queue, actual MCP process and DXF download."""
import argparse
import json
import time
from urllib.request import Request, urlopen
from uuid import uuid4


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:18765")
    parser.add_argument("--user", default="operator")
    parser.add_argument("--llm", action="store_true")
    args = parser.parse_args()
    import os
    token = json.loads(os.environ["FLOWCHIP_TOKENS"])[args.user]

    def get(path, data=None, raw=False):
        request = Request(args.base + path, data=json.dumps(data).encode() if data is not None else None,
                          headers={"Authorization": "Bearer " + token, "Content-Type": "application/json",
                                   "Idempotency-Key": uuid4().hex})
        with urlopen(request, timeout=15) as response:
            return response.read() if raw else json.load(response)

    def wait(run_id, active):
        deadline = time.monotonic() + 125
        while time.monotonic() < deadline:
            run = get(f"/api/runs/{run_id}")
            if run["status"] not in active:
                return run
            time.sleep(1)
        raise TimeoutError("Run did not leave active status")

    assert get("/healthz") == {"status": "ok"}
    print("Capabilities:", get("/api/capabilities"))
    pid = get("/api/projects", {"name": "Deployment smoke test"})["id"]
    if args.llm:
        run = get(f"/api/projects/{pid}/agent-runs", {
            "message": "只生成CAD。直通道总长2000微米，宽100微米，高50微米，入口和出口各一段且等长。"
        })
        run = wait(run["id"], {"queued", "parsing"})
    else:
        run = get(f"/api/projects/{pid}/design-runs", {"chip_type": "straight", "geometry": {
            "continuous_channel_width": 100, "continuous_channel_length": 1000,
            "outlet_width": 100, "outlet_length": 1000, "channel_height": 50,
        }})
    assert run["status"] == "awaiting_confirmation", run
    get(f"/api/runs/{run['id']}/decisions", {"decision_id": run["pending"]["decision_id"], "decision": "approve"})
    done = wait(run["id"], {"engineering"})
    assert done["status"] == "completed", done
    assert b"artifact.ready" in get(f"/api/runs/{run['id']}/events?after={run['last_event_id']}", raw=True)
    job = get(f"/api/simulations/{done['job_id']}")
    dxf = next(a for a in job["artifacts"] if a["name"] == "geometry.dxf")
    assert b"LWPOLYLINE" in get(f"/api/artifacts/{dxf['id']}", raw=True)
    print("Passed: confirmation, SSE replay, MCP CAD, authenticated DXF download")


if __name__ == "__main__":
    main()
