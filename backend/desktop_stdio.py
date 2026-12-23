"""Desktop operation registry. Direct function calls, no ASGI application or loopback socket."""
import asyncio
import base64
import inspect
import json
import logging
import sys
import threading
from urllib.parse import urlsplit, unquote

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.security import HTTPBearer
from starlette.datastructures import Headers, QueryParams

from backend.auth import is_local_mode, owner
from backend.services import register_services

CHUNK = 65536
LOG = logging.getLogger(__name__)


class Operations:
    def __init__(self):
        if not is_local_mode():
            raise RuntimeError("Local mode required")
        registry = APIRouter()
        register_services(registry)
        self.routes = [r for r in registry.routes if not r.path.startswith(("/api/compute/tasks", "/api/compute/nodes"))]

    async def invoke(self, frame):
        url = urlsplit(frame["path"])
        path = unquote(url.path)
        if url.scheme or url.netloc or ".." in path or "\\" in path:
            raise HTTPException(400, "Invalid operation")
        for route in self.routes:
            match = route.path_regex.fullmatch(path)
            if match and frame["method"] in route.methods:
                break
        else:
            raise HTTPException(404, "Unknown operation")
        dep = route.dependant
        headers = Headers(frame.get("headers", {}))
        # Request metadata is needed by local identity checks and the SSE iterator.
        async def receive():
            await asyncio.Event().wait()

        request = Request(dict(type="http", method=frame["method"], path=path, scheme="http",
                               headers=headers.raw, server=("localhost", 80), client=("127.0.0.1", 0),
                               query_string=url.query.encode()), receive)
        values = {}
        if dep.request_param_name:
            values[dep.request_param_name] = request
        for dependency in dep.dependencies:
            if dependency.call == owner:
                values[dependency.name] = owner(request, None)
            elif isinstance(dependency.call, HTTPBearer):
                values[dependency.name] = None
            else:
                raise HTTPException(403, "Unsupported dependency")
        for fields, source in ((dep.path_params, match.groupdict()), (dep.query_params, QueryParams(url.query)),
                               (dep.header_params, headers), (dep.body_params, None)):
            for field in fields:
                if source is None and frame.get("body") is not None:
                    value = json.loads(frame["body"])
                elif source is not None and field.alias in source:
                    value = source[field.alias]
                elif not field.field_info.is_required():
                    values[field.name] = field.field_info.get_default(call_default_factory=True)
                    continue
                else:
                    raise HTTPException(422, "Missing " + field.alias)
                value, errors = field.validate(value, loc=(field.alias,))
                if errors:
                    raise HTTPException(422, [{"loc": e["loc"], "msg": e["msg"], "type": e["type"]} for e in errors])
                values[field.name] = value
        if inspect.iscoroutinefunction(route.endpoint):
            result = await route.endpoint(**values)
        else:
            result = await asyncio.to_thread(route.endpoint, **values)
        return result if isinstance(result, Response) else JSONResponse(result, status_code=route.status_code or 200)


async def chunks(response):
    if isinstance(response, FileResponse):
        with open(response.path, "rb") as handle:
            while data := await asyncio.to_thread(handle.read, CHUNK):
                yield data
    elif isinstance(response, StreamingResponse):
        async for item in response.body_iterator:
            yield item.encode() if isinstance(item, str) else item
    else:
        for offset in range(0, len(response.body), CHUNK):
            yield response.body[offset:offset + CHUNK]


async def service(wire, workers):
    ops = Operations()
    active = {}

    def send(**frame):
        wire.write(json.dumps(frame, separators=(",", ":")).encode() + b"\n")
        wire.flush()

    async def execute(key, frame, credit):
        try:
            try:
                response = await ops.invoke(frame)
            except HTTPException as exc:
                response = JSONResponse({"detail": exc.detail}, status_code=exc.status_code)
            except (ValueError, KeyError):
                response = JSONResponse({"detail": "Invalid input"}, status_code=422)
            send(id=key, status=response.status_code, headers=dict(response.headers))
            async for data in chunks(response):
                await asyncio.wait_for(credit.wait(), 60)
                credit.clear()
                send(id=key, chunk=base64.b64encode(data).decode())
            send(id=key, done=True)
        except Exception:
            LOG.exception("Desktop operation failed")
            send(id=key, error="Operation failed")
        finally:
            active.pop(key, None)

    async def monitor():
        while True:
            if any(p.poll() is not None for p in workers):
                send(error="Worker exited")
                return
            await asyncio.sleep(1)

    async def read():
        loop = asyncio.get_running_loop()
        q: asyncio.Queue[bytes] = asyncio.Queue()

        def _stdin_pump():
            try:
                while True:
                    raw = sys.stdin.buffer.readline(40_000_000)
                    loop.call_soon_threadsafe(q.put_nowait, raw)
                    if not raw:
                        break
            except Exception:
                try:
                    loop.call_soon_threadsafe(q.put_nowait, b"")
                except Exception:
                    pass

        threading.Thread(target=_stdin_pump, daemon=True).start()
        last = 0
        while line := await q.get():
            frame = json.loads(line)
            key = frame["id"]
            if frame.get("op") == "start" and key > last:
                last = key
                credit = asyncio.Event()
                active[key] = asyncio.create_task(execute(key, frame, credit)), credit
            elif key in active:
                task, credit = active[key]
                if frame.get("op") == "pull":
                    credit.set()
                elif frame.get("op") == "cancel":
                    task.cancel()

    send(ready=1)
    await asyncio.wait([asyncio.create_task(read()), asyncio.create_task(monitor())],
                       return_when=asyncio.FIRST_COMPLETED)


def serve(wire, workers):
    asyncio.run(service(wire, workers))
