"""DXF export with collinear cleanup, analytic circles/arcs, and smooth SPLINE fitting."""
from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import ezdxf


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


def _clean_ring_points(raw_pts: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Remove duplicate and strictly collinear intermediate vertices from a closed polygon ring."""
    pts: list[tuple[float, float]] = []
    for x, y in raw_pts:
        fx, fy = float(x), float(y)
        if not pts or math.hypot(fx - pts[-1][0], fy - pts[-1][1]) > 1e-5:
            pts.append((fx, fy))
    if len(pts) >= 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) <= 1e-5:
        pts.pop()
    if len(pts) < 3:
        return pts

    # Sequentially drop strictly collinear vertices against the last kept vertex so finely
    # tessellated large-radius curves are never collapsed simultaneously.
    for _ in range(4):
        n = len(pts)
        if n < 3:
            break
        keep: list[tuple[float, float]] = [pts[0]]
        changed = False
        for i in range(1, n):
            p_prev = keep[-1]
            p_cur = pts[i]
            p_next = pts[(i + 1) % n]
            ux, uy = p_cur[0] - p_prev[0], p_cur[1] - p_prev[1]
            vx, vy = p_next[0] - p_cur[0], p_next[1] - p_cur[1]
            wx, wy = p_next[0] - p_prev[0], p_next[1] - p_prev[1]
            lu = math.hypot(ux, uy)
            lv = math.hypot(vx, vy)
            lw = math.hypot(wx, wy)
            if lu <= 1e-5 or lv <= 1e-5:
                changed = True
                continue
            if lw > 1e-5:
                dot = (ux * vx + uy * vy) / (lu * lv)
                perp = abs(ux * wy - uy * wx) / lw
                if dot > 0.999999 and perp <= 1e-3:
                    changed = True
                    continue
            keep.append(p_cur)
        # Also check wrap-around collinearity of keep[0]
        if len(keep) >= 3:
            p_prev, p_cur, p_next = keep[-1], keep[0], keep[1]
            ux, uy = p_cur[0] - p_prev[0], p_cur[1] - p_prev[1]
            vx, vy = p_next[0] - p_cur[0], p_next[1] - p_cur[1]
            wx, wy = p_next[0] - p_prev[0], p_next[1] - p_prev[1]
            lu, lv, lw = math.hypot(ux, uy), math.hypot(vx, vy), math.hypot(wx, wy)
            if lu > 1e-5 and lv > 1e-5 and lw > 1e-5:
                dot = (ux * vx + uy * vy) / (lu * lv)
                perp = abs(ux * wy - uy * wx) / lw
                if dot > 0.999999 and perp <= 1e-3:
                    keep.pop(0)
                    changed = True
        pts = keep
        if not changed:
            break
    return pts


def _vertex_turning_angle(
    p_prev: tuple[float, float], p_cur: tuple[float, float], p_next: tuple[float, float]
) -> float:
    a1 = math.atan2(p_cur[1] - p_prev[1], p_cur[0] - p_prev[0])
    a2 = math.atan2(p_next[1] - p_cur[1], p_next[0] - p_cur[0])
    return _signed_angle_delta(a1, a2)


def _fit_single_circle(
    span: list[tuple[float, float]],
) -> tuple[float, float, float, float, float, float] | None:
    """Test whether an entire polyline span fits a single circular arc within tight CAD tolerance.

    Returns (cx, cy, r, a_start, a_end, total_sweep) or None.
    """
    m = len(span)
    if m < 4:
        return None
    # Use exact endpoints (0, mid, m-1) so the fitted circle passes through both endpoints
    # with zero gap against adjacent LINE/SPLINE segments.
    circ = _circle_from_3pts(span[0], span[m // 2], span[-1])
    if circ is None:
        return None
    cx, cy, r = circ
    tol = max(0.06, r * 1.5e-3)
    for px, py in span:
        if abs(math.hypot(px - cx, py - cy) - r) > tol:
            return None
    angles = [math.atan2(py - cy, px - cx) for px, py in span]
    deltas = [_signed_angle_delta(angles[k], angles[k + 1]) for k in range(m - 1)]
    non_tiny = [d for d in deltas if abs(d) > 1e-4]
    if len(non_tiny) < 2:
        return None
    if not (all(d > 0 for d in non_tiny) or all(d < 0 for d in non_tiny)):
        return None
    if any(abs(d) >= 0.95 for d in deltas):
        return None
    total_sweep = sum(deltas)
    if abs(total_sweep) < 0.05 or abs(total_sweep) >= math.pi * 1.95:
        return None
    return cx, cy, r, angles[0], angles[-1], total_sweep


def _clean_spline_fit_points(span: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Drop tiny union-seam micro-stubs (< 0.35 um) near endpoints while preserving exact endpoints."""
    if len(span) <= 3:
        return list(span)
    out = [span[0]]
    for pt in span[1:-1]:
        if math.hypot(pt[0] - out[-1][0], pt[1] - out[-1][1]) >= 0.35:
            out.append(pt)
    if len(out) > 1 and math.hypot(span[-1][0] - out[-1][0], span[-1][1] - out[-1][1]) < 0.35:
        out.pop()
    out.append(span[-1])
    return out


def add_ring_to_dxf(msp: Any, raw_pts: list[tuple[float, float]], layer: str) -> None:
    """Write a closed polygon ring as a DXF CIRCLE, clean LWPOLYLINE, or LINE+ARC+SPLINE loop."""
    pts = _clean_ring_points(raw_pts)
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

    # 2. Rotate ring so index 0 starts at a sharp corner or start of the longest straight edge,
    #    preventing any circular arc or smooth curve from being split across index 0.
    turns = [
        abs(_vertex_turning_angle(pts[(i - 1) % n], pts[i], pts[(i + 1) % n]))
        for i in range(n)
    ]
    elens = [
        math.hypot(pts[(i + 1) % n][0] - pts[i][0], pts[(i + 1) % n][1] - pts[i][1])
        for i in range(n)
    ]
    sharp_indices = [i for i in range(n) if turns[i] > 0.42]
    if sharp_indices:
        start_idx = max(sharp_indices, key=lambda idx: elens[idx])
    else:
        start_idx = max(range(n), key=lambda idx: elens[idx])
    if start_idx > 0:
        pts = pts[start_idx:] + pts[:start_idx]
        turns = turns[start_idx:] + turns[:start_idx]
        elens = elens[start_idx:] + elens[:start_idx]

    # 3. Classify macro straight edges vs smooth curved runs.
    #    An edge e[k] (pts[k] -> pts[k+1]) is marked as a straight edge when:
    #      - it is much longer than its neighbor chords (wall meeting a fillet/taper), OR
    #      - both endpoints are sharp corners (> 24 deg).
    is_straight_edge = [False] * n
    for k in range(n):
        prev_len = elens[(k - 1) % n]
        next_len = elens[(k + 1) % n]
        t_start = turns[k]
        t_end = turns[(k + 1) % n]
        # Ignore <0.5 um union-seam micro-stubs when applying the chord-ratio test
        eff_prev = prev_len if prev_len >= 0.5 else elens[(k - 2) % n]
        eff_next = next_len if next_len >= 0.5 else elens[(k + 2) % n]
        if (t_start > 0.42 and t_end > 0.42) or (
            elens[k] >= 2.0 and elens[k] > max(eff_prev, eff_next) * 2.2
        ) or (
            elens[k] >= 5.0 and ((eff_prev >= 0.5 and elens[k] > eff_prev * 2.8) or (eff_next >= 0.5 and elens[k] > eff_next * 2.8))
        ):
            is_straight_edge[k] = True

    # 4. Build typed segment list: ('line', p0, p1) | ('arc', p0, p1, cx, cy, r, a0, a1, sweep) | ('spline', span_pts)
    segments: list[tuple[Any, ...]] = []
    has_spline = False
    i = 0
    while i < n:
        if is_straight_edge[i]:
            segments.append(("line", pts[i], pts[(i + 1) % n]))
            i += 1
            continue

        # Collect contiguous non-straight run up to the next straight edge or sharp corner
        j = i
        while j < n and not is_straight_edge[j]:
            if j > i and turns[j] > 0.45 and elens[j - 1] >= 0.4 and elens[j] >= 0.4:
                break
            j += 1

        span_len = j - i  # number of edges in [i .. j)
        span_pts = [pts[k % n] for k in range(i, j + 1)]
        if span_len >= 3:
            arc_fit = _fit_single_circle(span_pts)
            if arc_fit is not None:
                cx, cy, r, a0, a1, sweep = arc_fit
                segments.append(("arc", span_pts[0], span_pts[-1], cx, cy, r, a0, a1, sweep))
                i = j
                continue
            # Non-circular smooth curve (e.g. cosine S-curve, Bezier taper, spiral):
            # emit as a single native DXF SPLINE instead of fragmented mini-arcs.
            interior_turns = [
                abs(_vertex_turning_angle(span_pts[k - 1], span_pts[k], span_pts[k + 1]))
                for k in range(1, len(span_pts) - 1)
                if math.hypot(span_pts[k][0] - span_pts[k - 1][0], span_pts[k][1] - span_pts[k - 1][1]) >= 0.35
                and math.hypot(span_pts[k + 1][0] - span_pts[k][0], span_pts[k + 1][1] - span_pts[k][1]) >= 0.35
            ]
            if span_len >= 4 and interior_turns and max(interior_turns) < 0.48:
                clean_fit = _clean_spline_fit_points(span_pts)
                if len(clean_fit) >= 4:
                    segments.append(("spline", clean_fit))
                    has_spline = True
                    i = j
                    continue

        # Fallback: emit individual line segments for short/polygonal runs
        for k in range(i, j):
            segments.append(("line", pts[k % n], pts[(k + 1) % n]))
        i = j

    # 5. Merge any adjacent collinear line segments (e.g. from fallback)
    merged: list[tuple[Any, ...]] = []
    for seg in segments:
        if seg[0] == "line" and merged and merged[-1][0] == "line":
            p0, p1 = merged[-1][1], merged[-1][2]
            p2 = seg[2]
            ux, uy = p1[0] - p0[0], p1[1] - p0[1]
            vx, vy = p2[0] - p1[0], p2[1] - p1[1]
            wx, wy = p2[0] - p0[0], p2[1] - p0[1]
            lu, lv, lw = math.hypot(ux, uy), math.hypot(vx, vy), math.hypot(wx, wy)
            if lu > 1e-6 and lv > 1e-6 and lw > 1e-6:
                dot = (ux * vx + uy * vy) / (lu * lv)
                perp = abs(ux * wy - uy * wx) / lw
                if dot > 0.999998 and perp <= 1e-3:
                    merged[-1] = ("line", p0, p2)
                    continue
        merged.append(seg)
    # Also check wrap-around merge between last and first line segment
    if len(merged) >= 2 and merged[0][0] == "line" and merged[-1][0] == "line":
        p0, p1 = merged[-1][1], merged[-1][2]
        p2 = merged[0][2]
        ux, uy = p1[0] - p0[0], p1[1] - p0[1]
        vx, vy = p2[0] - p1[0], p2[1] - p1[1]
        wx, wy = p2[0] - p0[0], p2[1] - p0[1]
        lu, lv, lw = math.hypot(ux, uy), math.hypot(vx, vy), math.hypot(wx, wy)
        if lu > 1e-6 and lv > 1e-6 and lw > 1e-6:
            dot = (ux * vx + uy * vy) / (lu * lv)
            perp = abs(ux * wy - uy * wx) / lw
            if dot > 0.999998 and perp <= 1e-3:
                merged[0] = ("line", p0, p2)
                merged.pop()

    # 6. Emit DXF entities
    if not has_spline:
        lw_pts: list[tuple[float, float, float, float, float]] = []
        for seg in merged:
            if seg[0] == "line":
                p0 = seg[1]
                lw_pts.append((p0[0], p0[1], 0.0, 0.0, 0.0))
            elif seg[0] == "arc":
                p0 = seg[1]
                sweep = seg[8]
                lw_pts.append((p0[0], p0[1], 0.0, 0.0, math.tan(sweep / 4.0)))
        if len(lw_pts) >= 2:
            msp.add_lwpolyline(lw_pts, format="xyseb", close=True, dxfattribs={"layer": layer})
        return

    # Ring has smooth non-circular spline(s): emit watertight LINE + ARC + SPLINE entities
    for seg in merged:
        kind = seg[0]
        if kind == "line":
            msp.add_line(seg[1], seg[2], dxfattribs={"layer": layer})
        elif kind == "arc":
            _, _, _, cx, cy, r, a0, a1, sweep = seg
            if sweep >= 0:
                sa, ea = math.degrees(a0), math.degrees(a1)
            else:
                sa, ea = math.degrees(a1), math.degrees(a0)
            msp.add_arc((cx, cy), radius=r, start_angle=sa, end_angle=ea, dxfattribs={"layer": layer})
        elif kind == "spline":
            try:
                # Emit full cubic B-spline with control points + knot vector for universal
                # SolidWorks / AutoCAD / FreeCAD / COMSOL / KLayout compatibility.
                msp.add_spline_control_frame(
                    fit_points=seg[1],
                    degree=3,
                    method="chord",
                    dxfattribs={"layer": layer},
                )
            except Exception:
                msp.add_lwpolyline(seg[1], close=False, dxfattribs={"layer": layer})


def export_dxf(
    shapes: list[dict[str, Any]],
    annotations: list[dict[str, Any]],
    dxf_path: Path,
) -> None:
    """Write multi-layer DXF R2000 file in micrometer units with analytic circles, arcs, and splines."""
    doc = ezdxf.new("R2000")
    doc.header["$INSUNITS"] = 13  # micrometers (um)
    msp = doc.modelspace()

    aci_palette = (5, 6, 3, 2, 4, 1)  # blue, magenta, green, yellow, cyan, red
    has_multilayer = any(sh.get("layer") not in (None, "main") for sh in shapes)
    dxf_layer_colors: dict[str, int] = {}

    def _ensure_dxf_layer(lname: str, kind: str) -> str:
        clean = "".join(ch if (ch.isalnum() or ch in "_-") else "_" for ch in lname.upper())[:48] or "FLUID"
        if clean not in doc.layers:
            if kind == "membrane":
                aci = 4
            elif kind == "via":
                aci = 30
            elif kind == "alignment":
                aci = 8
            else:
                aci = aci_palette[len(dxf_layer_colors) % len(aci_palette)]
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
        add_ring_to_dxf(msp, ext_pts, ext_layer)
        all_xs.extend(p[0] for p in ext_pts)
        all_ys.extend(p[1] for p in ext_pts)
        for hole in shape["holes"]:
            hole_pts = [(float(x), float(y)) for x, y in hole]
            add_ring_to_dxf(msp, hole_pts, hole_layer)

    if annotations:
        if "ANNOTATIONS" not in doc.layers:
            doc.layers.add("ANNOTATIONS", color=2)
        span_ref = max(
            (max(all_xs) - min(all_xs)) if all_xs else 1000.0,
            (max(all_ys) - min(all_ys)) if all_ys else 1000.0,
            100.0,
        )
        text_h = max(8.0, min(60.0, span_ref * 0.012))
        for ann in annotations:
            if ann.get("recommended") is False:
                continue
            kind = ann.get("kind")
            lbl = str(ann.get("label") or "")
            if kind in ("linear", "dim"):
                p1 = ann.get("p1") or [0.0, 0.0]
                p2 = ann.get("p2") or [0.0, 0.0]
                x1, y1 = float(p1[0]), float(p1[1])
                x2, y2 = float(p2[0]), float(p2[1])
                off = float(ann.get("offset") or 0.0)
                dx, dy = x2 - x1, y2 - y1
                length = (dx * dx + dy * dy) ** 0.5 or 1.0
                nx, ny = -dy / length, dx / length
                ax1, ay1 = x1 + nx * off, y1 + ny * off
                ax2, ay2 = x2 + nx * off, y2 + ny * off
                msp.add_line((ax1, ay1), (ax2, ay2), dxfattribs={"layer": "ANNOTATIONS"})
                if abs(off) > 1e-3:
                    msp.add_line((x1, y1), (ax1, ay1), dxfattribs={"layer": "ANNOTATIONS"})
                    msp.add_line((x2, y2), (ax2, ay2), dxfattribs={"layer": "ANNOTATIONS"})
                if lbl:
                    msp.add_text(
                        lbl,
                        dxfattribs={
                            "layer": "ANNOTATIONS",
                            "height": text_h,
                            "insert": ((ax1 + ax2) / 2.0, (ay1 + ay2) / 2.0),
                        },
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
                        dxfattribs={
                            "layer": "ANNOTATIONS",
                            "height": text_h,
                            "insert": (vx, vy),
                        },
                    )

    if all_xs and all_ys:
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
    doc.saveas(dxf_path)
