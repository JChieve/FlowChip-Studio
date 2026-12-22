"""Exercise the local registry directly, without Uvicorn or an HTTP client."""
import asyncio
import json
from uuid import uuid4

import pytest
from fastapi import HTTPException
from backend.desktop_stdio import Operations, chunks
from backend.storage import init
from test_flow import DESIGN


def test_local_identity_events_and_replay(tmp_path, monkeypatch):
    monkeypatch.setenv("FLOWCHIP_DATA", str(tmp_path))
    monkeypatch.setenv("FLOWCHIP_LOCAL_MODE", "1")
    monkeypatch.setenv("FLOWCHIP_LOCAL_IDENTITY", "desktop")
    init()
    ops = Operations()

    async def exercise():
        async def call(path, body=None, key=None, headers=None):
            frame = dict(method="GET" if body is None else "POST", path=path,
                         headers=headers or {"idempotency-key": key or uuid4().hex})
            if body is not None:
                frame["body"] = json.dumps(body)
            response = await ops.invoke(frame)
            data = b"".join([chunk async for chunk in chunks(response)])
            return data.decode() if response.media_type == "text/event-stream" else json.loads(data)

        key = uuid4().hex
        project = await call("/api/projects", {"name": "demo"}, key)
        assert (await call("/api/projects", {"name": "demo"}, key))["id"] == project["id"]
        with pytest.raises(HTTPException) as conflict:
            await call("/api/projects", {"name": "different"}, key)
        assert conflict.value.status_code == 409
        url = f"/api/projects/{project['id']}"
        run = await call(url + "/design-runs", DESIGN)
        path = "/api/runs/" + run["id"]
        assert (await call(path + "/cancel", {}))["status"] == "cancelled"
        events = path + "/events?trace_only=true"
        text = await call(events)
        ids = [int(line[4:]) for line in text.splitlines() if line.startswith("id: ")]
        assert ids and ids == sorted(set(ids))
        assert not await call(events, headers={"last-event-id": str(ids[-1])})
        assert "assistant.message" not in text
        monkeypatch.setenv("FLOWCHIP_LOCAL_IDENTITY", "different")
        with pytest.raises(HTTPException) as denied:
            await call(path)
        assert denied.value.status_code == 404
        for forbidden in ("/api/compute/tasks/claim", "/api/../secrets", "http://example.org/healthz"):
            with pytest.raises(HTTPException):
                await call(forbidden)
    asyncio.run(exercise())


def test_registry_disabled_on_web(monkeypatch):
    monkeypatch.delenv("FLOWCHIP_LOCAL_MODE", raising=False)
    with pytest.raises(RuntimeError):
        Operations()
