"""FlowChip Studio v2.0 CAD Engineering Kernel.

Unified dual-track geometry engine supporting:
1. Declarative microfluidic designs (`classic`, `modular`, `blocks`)
2. Parametric Code-as-CAD scripts (`script`) via `MicrofluidicsKernel` + sandbox
3. Deterministic `GeometryLinter` for zero-LLM geometry/port self-check
"""
from __future__ import annotations

import json
from pathlib import Path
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


def layout_full(design: Design) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    if design.chip_type == "script":
        return execute_cad_script_full(
            design.geometry.script_code or "",
            channel_height_um=design.geometry.channel_height,
            fillet_radius_um=design.geometry.fillet_radius_um,
        )
    shapes, ports = _declarative_layout_shapes(design)
    return shapes, ports, []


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
        msp.add_lwpolyline(ext_pts, close=True, dxfattribs={"layer": ext_layer})
        all_xs.extend(p[0] for p in ext_pts)
        all_ys.extend(p[1] for p in ext_pts)
        for hole in shape["holes"]:
            hole_pts = [(float(x), float(y)) for x, y in hole]
            msp.add_lwpolyline(hole_pts, close=True, dxfattribs={"layer": hole_layer})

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
