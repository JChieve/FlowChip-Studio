"""VLM Visual Self-Check Critic for complex CAD geometries (FlowChip Studio v2.0).

Renders a lightweight, zero-dependency 2D raster PNG (pure Python + zlib, works inside
PyInstaller without Pillow/matplotlib) showing fluid domains, holes, and inlet/outlet
markers, then asks a vision-capable model to verify visual alignment with the user's
intent. Gracefully skips if visual critic is disabled or the model is text-only.
"""
from __future__ import annotations

import base64
import json
import logging
import os
import struct
import zlib
from dataclasses import dataclass
from typing import Any, Callable

from backend.agents.state import invoke_llm
from backend.llm_client import LLMMessage
from engineering.cad import preview as cad_preview
from backend.schema import Design

LOG = logging.getLogger("flowchip.agent.visual_critic")

_CRITIC_SYSTEM = """You are a Microfluidic CAD Visual Quality Inspector.
Inspect the rendered 2D microfluidic chip image (blue = fluid domain, white holes = pillars/obstacles,
green dots = inlets, red dots = outlets) against the user's requested chip description.

Respond ONLY with compact JSON:
{"ok": true, "issue": ""}
OR if there is a clear topological/visual defect (e.g. broken symmetry, overlapping serpentine waves,
missing requested feature, or ports on the wrong side):
{"ok": false, "issue": "concise actionable fix instruction in English"}
Be pragmatic: minor aesthetic differences are OK; flag only genuine geometric defects."""


@dataclass(frozen=True)
class VisualCritique:
    ok: bool
    issue: str = ""
    skipped: bool = False


def is_visual_critic_enabled() -> bool:
    return os.getenv("FLOWCHIP_VISUAL_CRITIC", "0").strip().lower() in {"1", "true", "yes", "on"}


def _encode_png_rgb(width: int, height: int, rgb: bytearray) -> bytes:
    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", crc)

    raw = bytearray()
    stride = width * 3
    for y in range(height):
        raw.append(0)  # filter type 0 (None)
        raw.extend(rgb[y * stride : (y + 1) * stride])

    ihdr = struct.pack("!IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", ihdr)
        + _chunk(b"IDAT", zlib.compress(bytes(raw), level=6))
        + _chunk(b"IEND", b"")
    )


def _fill_polygon(buf: bytearray, w: int, h: int, pts: list[tuple[float, float]], color: tuple[int, int, int]) -> None:
    if len(pts) < 3:
        return
    min_y = max(0, int(min(p[1] for p in pts)))
    max_y = min(h - 1, int(max(p[1] for p in pts)))
    r, g, b = color
    n = len(pts)
    for y in range(min_y, max_y + 1):
        yf = y + 0.5
        xs: list[float] = []
        for i in range(n):
            x1, y1 = pts[i]
            x2, y2 = pts[(i + 1) % n]
            if (y1 <= yf < y2) or (y2 <= yf < y1):
                xs.append(x1 + (yf - y1) * (x2 - x1) / (y2 - y1))
        xs.sort()
        for k in range(0, len(xs) - 1, 2):
            x_start = max(0, int(xs[k]))
            x_end = min(w - 1, int(xs[k + 1]))
            row_off = y * w * 3
            for x in range(x_start, x_end + 1):
                idx = row_off + x * 3
                buf[idx] = r
                buf[idx + 1] = g
                buf[idx + 2] = b


def _draw_dot(buf: bytearray, w: int, h: int, cx: float, cy: float, radius: int, color: tuple[int, int, int]) -> None:
    r, g, b = color
    r2 = radius * radius
    x0, x1 = max(0, int(cx - radius)), min(w - 1, int(cx + radius))
    y0, y1 = max(0, int(cy - radius)), min(h - 1, int(cy + radius))
    for y in range(y0, y1 + 1):
        dy = y - cy
        row_off = y * w * 3
        for x in range(x0, x1 + 1):
            dx = x - cx
            if dx * dx + dy * dy <= r2:
                idx = row_off + x * 3
                buf[idx] = r
                buf[idx + 1] = g
                buf[idx + 2] = b


def render_preview_png_b64(design: Design, *, width: int = 512, height: int = 320) -> str:
    """Render a clean 2D preview PNG (base64) of the fluid domain, holes, and ports."""
    prev = cad_preview(design)
    shapes = prev.get("shapes") or []
    ports = prev.get("ports") or []

    all_x: list[float] = []
    all_y: list[float] = []
    for sh in shapes:
        for x, y in sh.get("exterior") or []:
            all_x.append(float(x))
            all_y.append(float(y))
    if not all_x:
        raise ValueError("Empty preview shapes")

    min_x, max_x = min(all_x), max(all_x)
    min_y, max_y = min(all_y), max(all_y)
    span_x = max(max_x - min_x, 1.0)
    span_y = max(max_y - min_y, 1.0)
    pad = 24.0
    scale = min((width - 2 * pad) / span_x, (height - 2 * pad) / span_y)
    ox = (width - span_x * scale) / 2.0
    oy = (height - span_y * scale) / 2.0

    def _map(x: float, y: float) -> tuple[float, float]:
        return (ox + (x - min_x) * scale, height - (oy + (y - min_y) * scale))

    buf = bytearray([248, 250, 252] * (width * height))
    for sh in shapes:
        ext = [_map(float(x), float(y)) for x, y in (sh.get("exterior") or [])]
        _fill_polygon(buf, width, height, ext, (37, 99, 235))
        for hole in sh.get("holes") or []:
            hpts = [_map(float(x), float(y)) for x, y in hole]
            _fill_polygon(buf, width, height, hpts, (248, 250, 252))

    for p in ports:
        name = str(p.get("name") or "").lower()
        c = p.get("center_um") or [0.0, 0.0, 0.0]
        px, py = _map(float(c[0]), float(c[1]))
        is_inlet = name.startswith(("inlet", "in_", "in", "sample", "sheath", "feed"))
        _draw_dot(buf, width, height, px, py, radius=5, color=(22, 163, 74) if is_inlet else (220, 38, 38))

    png_bytes = _encode_png_rgb(width, height, buf)
    return base64.b64encode(png_bytes).decode("ascii")


def run_visual_critic(
    design: Design,
    user_summary: str,
    get_model: Callable[..., Any],
    *,
    force: bool = False,
) -> VisualCritique:
    """Ask a vision-capable model to visually inspect the rendered CAD preview."""
    if not force and not is_visual_critic_enabled():
        return VisualCritique(ok=True, skipped=True)
    try:
        png_b64 = render_preview_png_b64(design)
        response = invoke_llm(
            get_model(tier="fast"),
            [
                LLMMessage(role="system", content=_CRITIC_SYSTEM),
                LLMMessage(
                    role="user",
                    content=f"Requested chip: {user_summary[:500]}\nInspect the rendered 2D preview image.",
                    images_b64=[png_b64],
                ),
            ],
            "visual_critic",
        )
        raw = (getattr(response, "text", None) or getattr(response, "content", "") or "").strip()
        start = raw.find("{")
        end = raw.rfind("}")
        if start != -1 and end > start:
            parsed = json.loads(raw[start : end + 1])
            ok = bool(parsed.get("ok", True))
            issue = str(parsed.get("issue") or "").strip()
            return VisualCritique(ok=ok, issue=issue, skipped=False)
    except Exception as exc:
        LOG.info("Visual critic skipped gracefully (%s: %s)", type(exc).__name__, exc)
        return VisualCritique(ok=True, skipped=True)
    return VisualCritique(ok=True, skipped=False)
