"""FlowChip Studio CAD Engineering Kernel.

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
from pathlib import Path
import threading
from typing import Any

from engineering.schema import Design
from engineering.cad import components
from engineering.cad.declarative import (
    export_freecad,
    freecad_artifacts,
    layout_shapes as _declarative_layout_shapes,
)
from engineering.cad.dxf_export import add_ring_to_dxf as _add_ring_to_dxf, export_dxf
from engineering.cad.kernel import Anchor, ChipBuilder, ShapeRef
from engineering.cad.linter import LintIssue, LintReport, lint_shapes
from engineering.cad.sandbox import (
    execute_cad_script,
    execute_cad_script_bundle,
    execute_cad_script_full,
    validate_script_ast,
)


_LAYOUT_CACHE_MAX = 32
_LAYOUT_CACHE: OrderedDict[str, tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]] = OrderedDict()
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


def layout_bundle(
    design: Design,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    key = _design_cache_key(design)
    with _LAYOUT_CACHE_LOCK:
        cached = _LAYOUT_CACHE.get(key)
        if cached is not None:
            _LAYOUT_CACHE.move_to_end(key)
            return copy.deepcopy(cached)
    if design.chip_type == "script":
        result = execute_cad_script_bundle(
            design.geometry.script_code or "",
            channel_height_um=design.geometry.channel_height,
            fillet_radius_um=design.geometry.fillet_radius_um,
            param_overrides=design.geometry.script_params,
        )
    else:
        shapes, ports = _declarative_layout_shapes(design)
        result = (shapes, ports, [], [])
    with _LAYOUT_CACHE_LOCK:
        _LAYOUT_CACHE[key] = copy.deepcopy(result)
        _LAYOUT_CACHE.move_to_end(key)
        while len(_LAYOUT_CACHE) > _LAYOUT_CACHE_MAX:
            _LAYOUT_CACHE.popitem(last=False)
    return result


def layout_full(design: Design) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    shapes, ports, annotations, _param_defs = layout_bundle(design)
    return shapes, ports, annotations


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
    shapes, ports, annotations, param_defs = layout_bundle(design)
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
    if param_defs:
        out["param_defs"] = param_defs
    return out


def lint_design(design: Design) -> LintReport:
    shapes, ports = layout_shapes(design)
    allow_multi = bool(design.chip_type == "blocks" and design.geometry.pattern is not None)
    return lint_shapes(shapes, ports, allow_multi_region=allow_multi)


def generate(design: Design, target: Path) -> None:
    shapes, ports, annotations, param_defs = layout_bundle(design)
    outlines = [s["exterior"] for s in shapes]
    target.mkdir(parents=True, exist_ok=True)
    export_dxf(shapes, annotations, target / "geometry.dxf")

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
                **({"param_defs": param_defs} if param_defs else {}),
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
    "export_dxf",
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
