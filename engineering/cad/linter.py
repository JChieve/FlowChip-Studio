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
from shapely.ops import unary_union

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


def detect_corner_notches(
    polys: list[Polygon],
    *,
    min_step_um: float = 4.0,
    max_step_um: float = 600.0,
) -> list[dict[str, float]]:
    """Detect W/2 x W/2 inward staircase notches at 90-deg outer bends caused by joining two cap='flat' segments."""
    notches: list[dict[str, float]] = []

    def _merge_collinear(pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
        if len(pts) < 4:
            return pts
        out: list[tuple[float, float]] = []
        n = len(pts)
        for i in range(n):
            p0 = pts[(i - 1) % n]
            p1 = pts[i]
            p2 = pts[(i + 1) % n]
            dx1, dy1 = p1[0] - p0[0], p1[1] - p0[1]
            dx2, dy2 = p2[0] - p1[0], p2[1] - p1[1]
            l1, l2 = math.hypot(dx1, dy1), math.hypot(dx2, dy2)
            if l1 < 1e-6 or l2 < 1e-6:
                continue
            cross = abs(dx1 * dy2 - dy1 * dx2) / (l1 * l2)
            dot = (dx1 * dx2 + dy1 * dy2) / (l1 * l2)
            if cross < 0.01 and dot > 0.99:
                continue
            out.append(p1)
        return out

    def _signed_area2(pts: list[tuple[float, float]]) -> float:
        n = len(pts)
        return sum(pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1] for i in range(n))

    def _scan_ring(coords: list[tuple[float, float]], *, is_exterior: bool) -> None:
        pts = list(coords)
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts = pts[:-1]
        pts = _merge_collinear(pts)
        n = len(pts)
        if n < 6:
            return
        # Exterior ring in CCW (+area): an inward notch has convex(+)->concave(-)->convex(+) turns.
        # Hole ring in CW (-area): an inward notch into fluid also has outer-convex->inner-concave->outer-convex.
        area2 = _signed_area2(pts)
        ccw = area2 > 0
        # For CCW exterior: convex turn is c > 0, concave turn is c < 0.
        # For CW hole: fluid is on the RIGHT, so a notch cutting into fluid has convex-to-hole c < 0, concave c > 0.
        # Wait: on exterior (CCW, fluid on LEFT), a notch cutting INTO fluid turns LEFT(+)->RIGHT(-)->LEFT(+).
        # On hole (CW, fluid on LEFT of reversed = RIGHT of CW), a notch cutting INTO fluid turns RIGHT(-)->LEFT(+)->RIGHT(-).
        expected_convex_sign = 1.0 if (ccw == is_exterior) else -1.0

        vecs: list[tuple[float, float, float]] = []
        for i in range(n):
            dx = pts[(i + 1) % n][0] - pts[i][0]
            dy = pts[(i + 1) % n][1] - pts[i][1]
            L = math.hypot(dx, dy)
            vecs.append((dx, dy, L))
        for i in range(n):
            dx0, dy0, l0 = vecs[i]
            dx1, dy1, l1 = vecs[(i + 1) % n]
            dx2, dy2, l2 = vecs[(i + 2) % n]
            dx3, dy3, l3 = vecs[(i + 3) % n]
            if not (min_step_um <= l1 <= max_step_um and min_step_um <= l2 <= max_step_um):
                continue
            ratio = l1 / max(l2, 1e-9)
            if not (0.65 <= ratio <= 1.55):
                continue
            if l0 <= l2 * 1.15 or l3 <= l1 * 1.15:
                continue
            u0x, u0y = dx0 / l0, dy0 / l0
            u1x, u1y = dx1 / l1, dy1 / l1
            u2x, u2y = dx2 / l2, dy2 / l2
            u3x, u3y = dx3 / l3, dy3 / l3
            if abs(u0x * u1x + u0y * u1y) > 0.06:
                continue
            if abs(u1x * u2x + u1y * u2y) > 0.06:
                continue
            if abs(u2x * u3x + u2y * u3y) > 0.06:
                continue
            if (u0x * u2x + u0y * u2y) < 0.99 or (u1x * u3x + u1y * u3y) < 0.99:
                continue
            c01 = u0x * u1y - u0y * u1x
            c12 = u1x * u2y - u1y * u2x
            c23 = u2x * u3y - u2y * u3x
            if (c01 * expected_convex_sign > 0) and (c12 * expected_convex_sign < 0) and (c23 * expected_convex_sign > 0):
                vx, vy = pts[(i + 2) % n]
                notches.append({"x": round(vx, 1), "y": round(vy, 1), "size_um": round((l1 + l2) / 2.0, 1)})

    for poly in polys:
        if poly.is_empty:
            continue
        _scan_ring(list(poly.exterior.coords), is_exterior=True)
        for interior in poly.interiors:
            _scan_ring(list(interior.coords), is_exterior=False)
    return notches


def detect_v_notches(
    polys: list[Polygon],
    *,
    max_angle_deg: float = 75.0,
    min_leg_um: float = 2.0,
    max_leg_um: float = 120.0,
) -> list[dict[str, float]]:
    """Detect acute inward V-notches caused by joining oblique flat-capped channels/tapers at a bend.

    Requires the local `convex -> concave -> convex` indentation signature so intentional convex
    solid obstacles (e.g. filleted 60-deg wedges, diamonds, chevrons) never false-positive.
    """
    v_notches: list[dict[str, float]] = []
    cos_thresh = math.cos(math.radians(max_angle_deg))

    def _signed_area2(pts: list[tuple[float, float]]) -> float:
        n = len(pts)
        return sum(pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1] for i in range(n))

    def _turn_cross(p0: tuple[float, float], p1: tuple[float, float], p2: tuple[float, float]) -> float:
        e1x, e1y = p1[0] - p0[0], p1[1] - p0[1]
        e2x, e2y = p2[0] - p1[0], p2[1] - p1[1]
        l1, l2 = math.hypot(e1x, e1y), math.hypot(e2x, e2y)
        if l1 < 1e-6 or l2 < 1e-6:
            return 0.0
        return (e1x * e2y - e1y * e2x) / (l1 * l2)

    def _scan_ring(coords: list[tuple[float, float]], *, is_exterior: bool) -> None:
        pts = list(coords)
        if len(pts) > 1 and pts[0] == pts[-1]:
            pts = pts[:-1]
        n = len(pts)
        if n < 5:
            return
        ccw = _signed_area2(pts) > 0
        # For CCW exterior (or CW hole), an INWARD concave vertex has negative cross product
        concave_sign = -1.0 if (ccw == is_exterior) else 1.0

        for i in range(n):
            p_prev2 = pts[(i - 2) % n]
            p_prev = pts[(i - 1) % n]
            p_cur = pts[i]
            p_next = pts[(i + 1) % n]
            p_next2 = pts[(i + 2) % n]
            v1x, v1y = p_prev[0] - p_cur[0], p_prev[1] - p_cur[1]
            v2x, v2y = p_next[0] - p_cur[0], p_next[1] - p_cur[1]
            l1, l2 = math.hypot(v1x, v1y), math.hypot(v2x, v2y)
            if l1 < min_leg_um or l2 < min_leg_um or min(l1, l2) > max_leg_um:
                continue
            cross_cur = _turn_cross(p_prev, p_cur, p_next)
            if cross_cur * concave_sign <= 0:
                continue
            # Require flanking vertices to be convex turns (proves an inward notch, not a solid wedge tip)
            cross_prev = _turn_cross(p_prev2, p_prev, p_cur)
            cross_next = _turn_cross(p_cur, p_next, p_next2)
            if cross_prev * concave_sign >= 0 or cross_next * concave_sign >= 0:
                continue
            cos_ang = (v1x * v2x + v1y * v2y) / (l1 * l2)
            if cos_ang > cos_thresh:
                ang_deg = math.degrees(math.acos(max(-1.0, min(1.0, cos_ang))))
                v_notches.append({
                    "x": round(p_cur[0], 1),
                    "y": round(p_cur[1], 1),
                    "angle_deg": round(ang_deg, 1),
                    "depth_um": round(min(l1, l2), 1),
                })

    for poly in polys:
        if poly.is_empty:
            continue
        _scan_ring(list(poly.exterior.coords), is_exterior=True)
        for interior in poly.interiors:
            _scan_ring(list(interior.coords), is_exterior=False)
    return v_notches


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

    corner_notches = detect_corner_notches(polys)
    if corner_notches:
        sample_str = ", ".join(f"({n['x']}, {n['y']}, ~{n['size_um']}um)" for n in corner_notches[:4])
        warnings.append(
            LintIssue(
                "warning",
                "CORNER_NOTCH",
                f"Detected {len(corner_notches)} staircase notch(es) at 90-deg bends (e.g. {sample_str}). "
                "Use `chip.polyline_channel([p1, p2, p3], width=W, rounded=False)` instead of joining two `cap='flat'` segments.",
            )
        )

    v_notches = detect_v_notches(polys)
    if v_notches:
        sample_str = ", ".join(f"({n['x']}, {n['y']}, {n['angle_deg']}deg)" for n in v_notches[:4])
        warnings.append(
            LintIssue(
                "warning",
                "OBLIQUE_V_NOTCH",
                f"Detected {len(v_notches)} acute V-notch spike(s) at oblique junctions (e.g. {sample_str}). "
                "Use orthogonal constant-width `chip.polyline_channel` for binary trees, or pass `cap='round'` on oblique `chip.taper`/`chip.channel` joints.",
            )
        )

    thin_wall_slits = detect_thin_wall_slits(list(fluid_by_layer.values()) or [polys])
    if thin_wall_slits:
        sample_str = ", ".join(
            f"({s['x']}, {s['y']}, {s['thickness_um']}x{s['length_um']}um)"
            for s in thin_wall_slits[:4]
        )
        warnings.append(
            LintIssue(
                "warning",
                "THIN_WALL_SLIT",
                f"Detected {len(thin_wall_slits)} razor-thin PDMS wall slit(s) (<16 um thick, e.g. {sample_str}). "
                "Adjacent trunk/channel center-to-center spacing must exceed (w1 + w2)/2 + 40 um; increase stage length or use `bifurcation_tree`.",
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
        "corner_notch_count": len(corner_notches),
        "corner_notches_sample": corner_notches[:6],
        "v_notch_count": len(v_notches),
        "v_notches_sample": v_notches[:6],
        "thin_wall_slit_count": len(thin_wall_slits),
        "thin_wall_slits_sample": thin_wall_slits[:6],
    }
    return LintReport(ok=len(errors) == 0, errors=errors, warnings=warnings, summary=summary)


def detect_thin_wall_slits(
    layer_poly_groups: list[list[Polygon]],
    *,
    max_thickness_um: float = 16.0,
    min_length_um: float = 60.0,
    min_aspect: float = 4.0,
) -> list[dict[str, float]]:
    """Detect unmanufacturable razor-thin PDMS wall slits between nearby fluid channels.

    Uses morphological closing (`buffer(+r).buffer(-r) - fluid`) per Z-layer so genuine
    compact obstacles (micropillars, wedges) are ignored while elongated paper-thin slits
    (e.g. 8.5 um x 500 um between overly close tree trunks) are caught deterministically.
    """
    r_close = max_thickness_um / 2.0
    slits: list[dict[str, float]] = []
    for group in layer_poly_groups:
        if not group:
            continue
        try:
            fluid = unary_union(group)
            if fluid.is_empty:
                continue
            closed = fluid.buffer(r_close, join_style=2).buffer(-r_close, join_style=2)
            diff = closed.difference(fluid)
            if diff.is_empty:
                continue
            parts = list(diff.geoms) if hasattr(diff, "geoms") else [diff]
            for p in parts:
                if p.area < 1.0:
                    continue
                minx, miny, maxx, maxy = p.bounds
                span = max(maxx - minx, maxy - miny)
                thick = p.area / max(span, 1e-6)
                if span >= min_length_um and thick <= max_thickness_um and (span / max(thick, 1e-6)) >= min_aspect:
                    c = p.centroid
                    slits.append({
                        "x": round(c.x, 1),
                        "y": round(c.y, 1),
                        "thickness_um": round(thick, 1),
                        "length_um": round(span, 1),
                    })
        except Exception:
            continue
    return slits
