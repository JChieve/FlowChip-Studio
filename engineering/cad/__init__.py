"""FlowChip Studio v2.0 CAD Engineering Kernel.

Unified dual-track geometry engine supporting:
1. Declarative microfluidic designs (`classic`, `modular`, `blocks`)
2. Parametric Code-as-CAD scripts (`script`) via `MicrofluidicsKernel` + sandbox
3. Deterministic `GeometryLinter` for zero-LLM geometry/port self-check
"""
from __future__ import annotations

from collections import OrderedDict
import copy
import hashlib
import json
import math
from pathlib import Path
import threading
from typing import Any

import ezdxf

from backend.schema import Design
from engineering.cad import components
from engineering.cad.declarative import (
    export_freecad,
    freecad_artifacts,
    layout_shapes as _declarative_layout_shapes,
)
from engineering.cad.kernel import Anchor, ChipBuilder, ShapeRef
from engineering.cad.linter import LintIssue, LintReport, lint_shapes
from engineering.cad.sandbox import execute_cad_script, execute_cad_script_full, validate_script_ast


_LAYOUT_CACHE_MAX = 32
_LAYOUT_CACHE: OrderedDict[str, tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]] = OrderedDict()
_LAYOUT_CACHE_LOCK = threading.Lock()


def _design_cache_key(design: Design) -> str:
    payload = json.dumps(
        {
            "chip_type": design.chip_type,
            "geometry": design.geometry.model_dump(mode="json"),
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def layout_full(design: Design) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    key = _design_cache_key(design)
    with _LAYOUT_CACHE_LOCK:
        cached = _LAYOUT_CACHE.get(key)
        if cached is not None:
            _LAYOUT_CACHE.move_to_end(key)
            return copy.deepcopy(cached)
    if design.chip_type == "script":
        result = execute_cad_script_full(
            design.geometry.script_code or "",
            channel_height_um=design.geometry.channel_height,
            fillet_radius_um=design.geometry.fillet_radius_um,
        )
    else:
        shapes, ports = _declarative_layout_shapes(design)
        result = (shapes, ports, [])
    with _LAYOUT_CACHE_LOCK:
        _LAYOUT_CACHE[key] = copy.deepcopy(result)
        _LAYOUT_CACHE.move_to_end(key)
        while len(_LAYOUT_CACHE) > _LAYOUT_CACHE_MAX:
            _LAYOUT_CACHE.popitem(last=False)
    return result


def layout_shapes(design: Design) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    shapes, ports, _annotations = layout_full(design)
    return shapes, ports


def layout_outlines(design: Design) -> tuple[list[list[tuple[float, float]]], list[dict[str, Any]]]:
    shapes, ports = layout_shapes(design)
    return [s["exterior"] for s in shapes], ports


def layout(design: Design):
    shapes, ports = layout_shapes(design)
    return shapes[0]["exterior"], ports


def preview(design: Design) -> dict[str, Any]:
    shapes, ports, annotations = layout_full(design)
    outlines = [s["exterior"] for s in shapes]
    out: dict[str, Any] = {
        "unit": "um",
        "outline": outlines[0],
        "outlines": outlines,
        "shapes": shapes,
        "ports": ports,
    }
    if annotations:
        out["annotations"] = annotations
    return out


def lint_design(design: Design) -> LintReport:
    shapes, ports = layout_shapes(design)
    allow_multi = bool(design.chip_type == "blocks" and design.geometry.pattern is not None)
    return lint_shapes(shapes, ports, allow_multi_region=allow_multi)


def _circle_from_3pts(
    p1: tuple[float, float], p2: tuple[float, float], p3: tuple[float, float]
) -> tuple[float, float, float] | None:
    x1, y1 = p1
    x2, y2 = p2
    x3, y3 = p3
    d = 2.0 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2))
    if abs(d) < 1e-9:
        return None
    ux = (
        (x1 * x1 + y1 * y1) * (y2 - y3)
        + (x2 * x2 + y2 * y2) * (y3 - y1)
        + (x3 * x3 + y3 * y3) * (y1 - y2)
    ) / d
    uy = (
        (x1 * x1 + y1 * y1) * (x3 - x2)
        + (x2 * x2 + y2 * y2) * (x1 - x3)
        + (x3 * x3 + y3 * y3) * (x2 - x1)
    ) / d
    r = math.hypot(x1 - ux, y1 - uy)
    if not math.isfinite(r) or r < 0.5 or r > 5e5:
        return None
    return ux, uy, r


def _signed_angle_delta(a1: float, a2: float) -> float:
    da = a2 - a1
    while da > math.pi:
        da -= 2.0 * math.pi
    while da <= -math.pi:
        da += 2.0 * math.pi
    return da


def _add_ring_to_dxf(msp: Any, raw_pts: list[tuple[float, float]], layer: str) -> None:
    """Write a closed polygon ring as a true DXF CIRCLE or LWPOLYLINE with analytic bulge arcs."""
    pts: list[tuple[float, float]] = []
    for x, y in raw_pts:
        fx, fy = float(x), float(y)
        if not pts or math.hypot(fx - pts[-1][0], fy - pts[-1][1]) > 1e-6:
            pts.append((fx, fy))
    if len(pts) >= 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) <= 1e-6:
        pts.pop()
    n = len(pts)
    if n < 3:
        return

    # 1. Full circle detection -> emit true DXF CIRCLE entity
    if n >= 12:
        circ = _circle_from_3pts(pts[0], pts[n // 3], pts[(2 * n) // 3])
        if circ is not None:
            cx, cy, r = circ
            tol = max(0.05, r * 8e-4)
            if all(abs(math.hypot(px - cx, py - cy) - r) <= tol for px, py in pts):
                angles = [math.atan2(py - cy, px - cx) for px, py in pts]
                deltas = [_signed_angle_delta(angles[k], angles[(k + 1) % n]) for k in range(n)]
                if (all(d > 0 for d in deltas) or all(d < 0 for d in deltas)) and abs(sum(deltas)) > 6.0:
                    msp.add_circle((cx, cy), radius=r, dxfattribs={"layer": layer})
                    return

    # 2. Fit contiguous circular arcs inside LWPOLYLINE via DXF bulge
    lw_pts: list[tuple[float, float, float, float, float]] = []
    i = 0
    while i < n:
        if i + 3 < n:
            p0, p1, p2, p3 = pts[i], pts[i + 1], pts[i + 2], pts[i + 3]
            c0 = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
            c1 = math.hypot(p2[0] - p1[0], p2[1] - p1[1])
            c2 = math.hypot(p3[0] - p2[0], p3[1] - p2[1])
            c_min, c_max = min(c0, c1, c2), max(c0, c1, c2)
            circ = _circle_from_3pts(p0, p1, p2) if c_min > 1e-4 and c_max <= c_min * 1.35 else None
            if circ is not None:
                cx, cy, r = circ
                tol = max(0.06, r * 1.2e-3)
                a0 = math.atan2(p0[1] - cy, p0[0] - cx)
                a1 = math.atan2(p1[1] - cy, p1[0] - cx)
                a2 = math.atan2(p2[1] - cy, p2[0] - cx)
                d0 = _signed_angle_delta(a0, a1)
                d1 = _signed_angle_delta(a1, a2)
                if (
                    abs(math.hypot(p3[0] - cx, p3[1] - cy) - r) <= tol
                    and d0 * d1 > 0
                    and 0.01 < abs(d0) < 0.9
                    and 0.01 < abs(d1) < 0.9
                ):
                    sign = 1.0 if d0 > 0 else -1.0
                    # Extend arc run as far as points remain on the same circle with consistent step
                    j = i + 2
                    total_sweep = d0 + d1
                    prev_a = a2
                    ref_chord = (c0 + c1) * 0.5
                    while j + 1 < n:
                        pn = pts[j + 1]
                        if abs(math.hypot(pn[0] - cx, pn[1] - cy) - r) > tol:
                            break
                        ch = math.hypot(pn[0] - pts[j][0], pn[1] - pts[j][1])
                        if ch < 1e-4 or ch > ref_chord * 1.45:
                            break
                        an = math.atan2(pn[1] - cy, pn[0] - cx)
                        dn = _signed_angle_delta(prev_a, an)
                        if dn * sign <= 0 or abs(dn) >= 0.9 or abs(total_sweep + dn) >= math.pi * 1.95:
                            break
                        total_sweep += dn
                        prev_a = an
                        j += 1
                    # Also absorb a short leading chord if the immediately previous point sits on the exact same circle
                    if lw_pts and abs(lw_pts[-1][4]) < 1e-9:
                        pp = (lw_pts[-1][0], lw_pts[-1][1])
                        ch_prev = math.hypot(p0[0] - pp[0], p0[1] - pp[1])
                        if (
                            1e-4 < ch_prev <= ref_chord * 1.45
                            and abs(math.hypot(pp[0] - cx, pp[1] - cy) - r) <= tol
                        ):
                            ap = math.atan2(pp[1] - cy, pp[0] - cx)
                            dp = _signed_angle_delta(ap, a0)
                            if dp * sign > 0 and abs(dp) < 0.9 and abs(total_sweep + dp) < math.pi * 1.95:
                                lw_pts.pop()
                                p0 = pp
                                total_sweep += dp
                    if j - i >= 3:
                        bulge = math.tan(total_sweep / 4.0)
                        lw_pts.append((p0[0], p0[1], 0.0, 0.0, bulge))
                        i = j
                        continue
        lw_pts.append((pts[i][0], pts[i][1], 0.0, 0.0, 0.0))
        i += 1

    msp.add_lwpolyline(lw_pts, format="xyseb", close=True, dxfattribs={"layer": layer})


def generate(design: Design, target: Path) -> None:
    shapes, ports, annotations = layout_full(design)
    outlines = [s["exterior"] for s in shapes]
    target.mkdir(parents=True, exist_ok=True)

    doc = ezdxf.new("R2000")
    doc.header["$INSUNITS"] = 13  # micrometers (um)
    msp = doc.modelspace()

    # AutoCAD ACI colors per distinct named layer for multi-layer lithography masks
    _ACI_PALETTE = (5, 6, 3, 2, 4, 1)  # blue, magenta, green, yellow, cyan, red
    has_multilayer = any(sh.get("layer") not in (None, "main") for sh in shapes)
    dxf_layer_colors: dict[str, int] = {}

    def _ensure_dxf_layer(lname: str, kind: str) -> str:
        clean = "".join(ch if (ch.isalnum() or ch in "_-") else "_" for ch in lname.upper())[:48] or "FLUID"
        if clean not in doc.layers:
            if kind == "membrane":
                aci = 4  # cyan
            elif kind == "via":
                aci = 30  # orange
            elif kind == "alignment":
                aci = 8  # gray
            else:
                aci = _ACI_PALETTE[len(dxf_layer_colors) % len(_ACI_PALETTE)]
                dxf_layer_colors[clean] = aci
            doc.layers.add(clean, color=aci)
        return clean

    all_xs: list[float] = []
    all_ys: list[float] = []
    for shape in shapes:
        kind = str(shape.get("kind") or "fluid").lower()
        raw_layer = str(shape.get("layer") or "main")
        if has_multilayer:
            ext_layer = _ensure_dxf_layer(raw_layer, kind)
            hole_layer = _ensure_dxf_layer(f"{raw_layer}_HOLES", kind) if shape.get("holes") else "HOLES"
        else:
            ext_layer = "FLUID"
            hole_layer = "HOLES"
        ext_pts = [(float(x), float(y)) for x, y in shape["exterior"]]
        _add_ring_to_dxf(msp, ext_pts, ext_layer)
        all_xs.extend(p[0] for p in ext_pts)
        all_ys.extend(p[1] for p in ext_pts)
        for hole in shape["holes"]:
            hole_pts = [(float(x), float(y)) for x, y in hole]
            _add_ring_to_dxf(msp, hole_pts, hole_layer)

    if annotations:
        if "ANNOTATIONS" not in doc.layers:
            doc.layers.add("ANNOTATIONS", color=2)  # yellow non-fluid annotation layer
        span_ref = max((max(all_xs) - min(all_xs)) if all_xs else 1000.0, (max(all_ys) - min(all_ys)) if all_ys else 1000.0, 100.0)
        text_h = max(8.0, min(60.0, span_ref * 0.012))
        for ann in annotations:
            kind = ann.get("kind")
            lbl = str(ann.get("label") or "")
            if kind == "linear":
                p1 = ann.get("p1") or [0.0, 0.0]
                p2 = ann.get("p2") or [0.0, 0.0]
                x1, y1 = float(p1[0]), float(p1[1])
                x2, y2 = float(p2[0]), float(p2[1])
                off = float(ann.get("offset") or 0.0)
                dx, dy = x2 - x1, y2 - y1
                L = (dx * dx + dy * dy) ** 0.5 or 1.0
                nx, ny = -dy / L, dx / L
                ax1, ay1 = x1 + nx * off, y1 + ny * off
                ax2, ay2 = x2 + nx * off, y2 + ny * off
                msp.add_line((ax1, ay1), (ax2, ay2), dxfattribs={"layer": "ANNOTATIONS"})
                if abs(off) > 1e-3:
                    msp.add_line((x1, y1), (ax1, ay1), dxfattribs={"layer": "ANNOTATIONS"})
                    msp.add_line((x2, y2), (ax2, ay2), dxfattribs={"layer": "ANNOTATIONS"})
                if lbl:
                    msp.add_text(
                        lbl,
                        dxfattribs={"layer": "ANNOTATIONS", "height": text_h, "insert": ((ax1 + ax2) / 2.0, (ay1 + ay2) / 2.0)},
                    )
            elif kind == "angle":
                v = ann.get("vertex") or [0.0, 0.0]
                p1 = ann.get("p1") or [0.0, 0.0]
                p2 = ann.get("p2") or [0.0, 0.0]
                vx, vy = float(v[0]), float(v[1])
                msp.add_line((vx, vy), (float(p1[0]), float(p1[1])), dxfattribs={"layer": "ANNOTATIONS"})
                msp.add_line((vx, vy), (float(p2[0]), float(p2[1])), dxfattribs={"layer": "ANNOTATIONS"})
                if lbl:
                    msp.add_text(
                        lbl,
                        dxfattribs={"layer": "ANNOTATIONS", "height": text_h, "insert": (vx, vy)},
                    )

    min_x, max_x = min(all_xs), max(all_xs)
    min_y, max_y = min(all_ys), max(all_ys)
    doc.header["$EXTMIN"] = (min_x, min_y, 0.0)
    doc.header["$EXTMAX"] = (max_x, max_y, 0.0)
    if hasattr(doc, "set_modelspace_vport"):
        span = max(max_x - min_x, max_y - min_y, 1.0)
        doc.set_modelspace_vport(
            height=span * 1.2,
            center=((min_x + max_x) / 2.0, (min_y + max_y) / 2.0),
        )
    doc.saveas(target / "geometry.dxf")

    for name, value in [
        ("parameters.json", design.model_dump(mode="json")),
        ("ports.json", {"unit": "um", "ports": ports}),
        (
            "preview.json",
            {
                "unit": "um",
                "outline": outlines[0],
                "outlines": outlines,
                "shapes": shapes,
                "ports": ports,
                **({"annotations": annotations} if annotations else {}),
            },
        ),
    ]:
        (target / name).write_text(json.dumps(value, ensure_ascii=False, allow_nan=False), encoding="utf-8")


__all__ = [
    "Anchor",
    "ChipBuilder",
    "LintIssue",
    "LintReport",
    "ShapeRef",
    "components",
    "execute_cad_script",
    "export_freecad",
    "freecad_artifacts",
    "generate",
    "layout",
    "layout_outlines",
    "layout_shapes",
    "lint_design",
    "lint_shapes",
    "preview",
    "validate_script_ast",
]
