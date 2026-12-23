"""Deterministic Geometry Linter for FlowChip Studio v2.0.

Runs in milliseconds without calling any LLM, returning structured error/warning
diagnostics so `cad_agent` can self-repair on the first retry.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Literal

from shapely.geometry import Point, Polygon

_INLET_RE = re.compile(r"^(inlet|in_|\bin\b|input|feed|sample|sheath)", re.IGNORECASE)
_OUTLET_RE = re.compile(r"^(outlet|out_|\bout\b|output|waste|collect|drain)", re.IGNORECASE)


@dataclass(frozen=True)
class LintIssue:
    severity: Literal["error", "warning"]
    code: str
    message: str
    element_id: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "severity": self.severity,
            "code": self.code,
            "message": self.message,
            "element_id": self.element_id,
        }


@dataclass
class LintReport:
    ok: bool
    errors: list[LintIssue] = field(default_factory=list)
    warnings: list[LintIssue] = field(default_factory=list)
    summary: dict[str, Any] = field(default_factory=dict)

    def to_prompt_feedback(self) -> str:
        lines: list[str] = []
        for err in self.errors:
            loc = f"[{err.element_id}] " if err.element_id else ""
            lines.append(f"ERROR({err.code}): {loc}{err.message}")
        for warn in self.warnings:
            loc = f"[{warn.element_id}] " if warn.element_id else ""
            lines.append(f"WARN({warn.code}): {loc}{warn.message}")
        return "\n".join(lines)


def lint_shapes(
    shapes: list[dict[str, Any]],
    ports: list[dict[str, Any]],
    *,
    allow_multi_region: bool = False,
    min_area_um2: float = 100.0,
) -> LintReport:
    errors: list[LintIssue] = []
    warnings: list[LintIssue] = []

    if not shapes:
        errors.append(LintIssue("error", "EMPTY_GEOMETRY", "No valid 2D fluid polygons were generated."))
        return LintReport(ok=False, errors=errors, warnings=warnings, summary={"shape_count": 0})

    polys: list[Polygon] = []
    fluid_by_layer: dict[str, list[Polygon]] = {}
    vias: list[tuple[Polygon, dict[str, Any]]] = []
    total_holes = 0
    for idx, sh in enumerate(shapes):
        ext = sh.get("exterior") or []
        holes = sh.get("holes") or []
        kind = str(sh.get("kind") or "fluid").lower()
        layer_name = str(sh.get("layer") or "main")
        total_holes += len(holes)
        if len(ext) < 3:
            errors.append(LintIssue("error", "DEGENERATE_POLYGON", f"Shape #{idx} has fewer than 3 exterior vertices."))
            continue
        poly = Polygon(ext, holes)
        if not poly.is_valid:
            errors.append(LintIssue("error", "INVALID_POLYGON", f"Shape #{idx} is self-intersecting or invalid."))
        elif kind == "fluid" and poly.area < min_area_um2:
            errors.append(LintIssue("error", "TINY_DOMAIN", f"Shape #{idx} area ({poly.area:.1f} um^2) is too small."))
        if kind == "fluid":
            polys.append(poly)
            fluid_by_layer.setdefault(layer_name, []).append(poly)
        elif kind == "via":
            vias.append((poly, sh))

    def _describe_islands(region_polys: list[Polygon]) -> str:
        ranked = sorted(region_polys, key=lambda p: p.area, reverse=True)
        main_p = ranked[0]
        parts: list[str] = []
        for idx_i, p in enumerate(ranked[1:5], start=2):
            x0, y0, x1, y1 = p.bounds
            c = p.centroid
            gap = main_p.distance(p)
            parts.append(
                f"island#{idx_i}[area={p.area:.1f} um^2, center=({c.x:.1f}, {c.y:.1f}), "
                f"size={x1 - x0:.1f}x{y1 - y0:.1f} um, bbox=[{x0:.1f}, {y0:.1f}, {x1:.1f}, {y1:.1f}], "
                f"gap_to_main={gap:.1f} um]"
            )
        return "; ".join(parts)

    is_multilayer = len(fluid_by_layer) > 1 or any(sh.get("layer") not in (None, "main") for sh in shapes)
    if not allow_multi_region:
        if is_multilayer:
            for lname, lpolys in fluid_by_layer.items():
                if len(lpolys) > 1:
                    areas = [round(p.area, 1) for p in sorted(lpolys, key=lambda p: p.area, reverse=True)]
                    errors.append(
                        LintIssue(
                            "error",
                            "DISCONNECTED_REGIONS",
                            f"Layer '{lname}' split into {len(lpolys)} disconnected fluid regions (areas um^2: {areas[:5]}). "
                            f"Disconnected details: {_describe_islands(lpolys)}. "
                            "Locate the island by its center/bbox coordinates and either connect it or remove unintended cut slivers.",
                            element_id=lname,
                        )
                    )
        elif len(polys) > 1:
            areas = [round(p.area, 1) for p in sorted(polys, key=lambda p: p.area, reverse=True)]
            errors.append(
                LintIssue(
                    "error",
                    "DISCONNECTED_REGIONS",
                    f"Fluid domain split into {len(polys)} disconnected regions (areas um^2: {areas[:5]}). "
                    f"Disconnected details: {_describe_islands(polys)}. "
                    "Locate the island by its center/bbox coordinates and either connect it or remove unintended cut slivers.",
                )
            )

    # Cross-layer via alignment check
    for idx, (vpoly, sh) in enumerate(vias):
        vpt = vpoly.centroid
        for end_key in ("from_layer", "to_layer"):
            target_layer = str(sh.get(end_key) or "")
            target_polys = fluid_by_layer.get(target_layer) or []
            if target_polys and min(p.distance(vpt) for p in target_polys) > 5.0:
                errors.append(
                    LintIssue(
                        "error",
                        "MISALIGNED_VIA",
                        f"Via #{idx + 1} at ({vpt.x:.1f}, {vpt.y:.1f}) does not overlap fluid layer '{target_layer}'. "
                        "Place the via inside the XY overlap region of both connected layers.",
                        element_id=target_layer,
                    )
                )

    # Port checks
    port_names = [str(p.get("name") or "").strip() for p in ports]
    if not ports:
        warnings.append(
            LintIssue(
                "warning",
                "NO_PORTS",
                "No external ports were marked; COMSOL simulation will require explicit inlet and outlet ports.",
            )
        )
    else:
        seen: set[str] = set()
        inlets = 0
        outlets = 0
        for p in ports:
            name = str(p.get("name") or "").strip()
            if name in seen:
                errors.append(LintIssue("error", "DUPLICATE_PORT", f"Duplicate port name '{name}'.", element_id=name))
            seen.add(name)
            if _INLET_RE.match(name):
                inlets += 1
            elif _OUTLET_RE.match(name):
                outlets += 1

            center = p.get("center_um") or [0.0, 0.0, 0.0]
            pt = Point(float(center[0]), float(center[1]))
            p_layer = str(p.get("layer") or "")
            check_polys = fluid_by_layer.get(p_layer) if (p_layer and p_layer in fluid_by_layer) else polys
            if check_polys:
                min_dist = min(poly.distance(pt) for poly in check_polys)
                if min_dist > 5.0:
                    errors.append(
                        LintIssue(
                            "error",
                            "FLOATING_PORT",
                            f"Port '{name}' at ({center[0]:.1f}, {center[1]:.1f}) is {min_dist:.1f} um away from the fluid domain.",
                            element_id=name,
                        )
                    )
        # Ensure distinct circular port wells on the SAME layer do not overlap or merge into a figure-8
        well_ports = [
            (
                str(p.get("name") or "").strip(),
                float((p.get("center_um") or [0.0, 0.0])[0]),
                float((p.get("center_um") or [0.0, 0.0])[1]),
                float(p.get("diameter_um") or p.get("port_diameter_um") or 0.0) / 2.0,
                str(p.get("layer") or "main"),
            )
            for p in ports
            if float(p.get("diameter_um") or p.get("port_diameter_um") or 0.0) > 0.0
        ]
        for i in range(len(well_ports)):
            n1, x1, y1, r1, l1 = well_ports[i]
            for j in range(i + 1, len(well_ports)):
                n2, x2, y2, r2, l2 = well_ports[j]
                if l1 != l2:
                    continue
                dist = math.hypot(x2 - x1, y2 - y1)
                clearance = dist - (r1 + r2)
                if clearance < 50.0:
                    errors.append(
                        LintIssue(
                            "error",
                            "OVERLAPPING_PORTS",
                            f"Ports '{n1}' and '{n2}' on layer '{l1}' overlap or are too close (center distance {dist:.1f} um, "
                            f"combined radii {r1 + r2:.1f} um, clearance {clearance:.1f} um < 50.0 um). "
                            "Spread their Y/X coordinates apart or reduce well diameter.",
                            element_id=f"{n1},{n2}",
                        )
                    )
        if len(ports) < 2:
            errors.append(
                LintIssue(
                    "error",
                    "MISSING_PORT",
                    f"Only {len(ports)} port(s) marked ({port_names}); a microfluidic chip requires at least one inlet (`chip.mark_inlet`) and one outlet (`chip.mark_outlet`).",
                )
            )
        elif inlets == 0 or outlets == 0:
            warnings.append(
                LintIssue(
                    "warning",
                    "PORT_NAMING",
                    f"Detected {inlets} inlet(s) and {outlets} outlet(s) among {port_names}; "
                    "recommend canonical names `inlet_1..N` and `outlet_1..M`.",
                )
            )

    minx = min((p.bounds[0] for p in polys), default=0.0)
    miny = min((p.bounds[1] for p in polys), default=0.0)
    maxx = max((p.bounds[2] for p in polys), default=0.0)
    maxy = max((p.bounds[3] for p in polys), default=0.0)

    summary = {
        "shape_count": len(polys),
        "hole_count": total_holes,
        "port_count": len(ports),
        "port_names": port_names,
        "bbox_um": [round(minx, 2), round(miny, 2), round(maxx, 2), round(maxy, 2)],
        "span_um": [round(maxx - minx, 2), round(maxy - miny, 2)],
    }
    return LintReport(ok=len(errors) == 0, errors=errors, warnings=warnings, summary=summary)
