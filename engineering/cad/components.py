"""Reusable parametric microfluidic components for MicrofluidicsKernel.

Each component returns a `ShapeRef` with semantic `.inlets` and `.outlets` anchors
so complex chips can be composed cleanly without manual coordinate arithmetic.
"""
from __future__ import annotations

import math
from typing import Sequence

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

from engineering.cad.kernel import Anchor, ShapeRef


def serpentine(
    width: float = 100.0,
    amplitude: float = 400.0,
    pitch: float = 400.0,
    cycles: int = 4,
    start: Anchor | tuple[float, float] = (0.0, 0.0),
    *,
    corner_style: str = "rounded",
) -> ShapeRef:
    x0, y0 = (start.x, start.y) if isinstance(start, Anchor) else (float(start[0]), float(start[1]))
    half_p = pitch / 2.0
    pts = [(x0, y0)]
    cx = x0
    for i in range(max(1, int(cycles))):
        sign = 1.0 if i % 2 == 0 else -1.0
        pts.append((cx, y0 + sign * amplitude))
        cx += half_p
        pts.append((cx, y0 + sign * amplitude))
        pts.append((cx, y0))
        cx += half_p
        pts.append((cx, y0))
    is_square = str(corner_style).strip().lower() == "square"
    # cap_style=3 (square) or 1 (round) ensures seamless overlap at (x0, y0) with zero notch
    poly = LineString(pts).buffer(
        width / 2.0,
        cap_style=3 if is_square else 1,
        join_style=2 if is_square else 1,
        quad_segs=12,
    )
    return ShapeRef(
        geom=poly,
        inlets=[Anchor(x0, y0, -1.0, 0.0, width)],
        outlets=[Anchor(cx, y0, 1.0, 0.0, width)],
    )


def bifurcation_tree(
    levels: int = 2,
    channel_width: float = 100.0,
    branch_length: float = 800.0,
    leaf_pitch: float = 600.0,
    start: Anchor | tuple[float, float] = (0.0, 0.0),
    *,
    widths: Sequence[float] | None = None,
    direction: str = "split",
) -> ShapeRef:
    """Zero-notch orthogonal symmetric binary tree (1->2^m split or 2^m->1 merge).

    Supports per-level Murray-law `widths` (length `levels + 1`, from trunk `widths[0]`
    to leaf `widths[levels]`). Uses square-capped T-junctions so every 90-deg corner
    is mathematically full-mitered with zero staircase notches or V-spikes.
    """
    x0, y0 = (start.x, start.y) if isinstance(start, Anchor) else (float(start[0]), float(start[1]))
    lv = max(1, min(8, int(levels)))
    if float(branch_length) <= 0 or float(leaf_pitch) <= 0:
        raise ValueError(f"bifurcation_tree requires branch_length > 0 and leaf_pitch > 0, got {branch_length}, {leaf_pitch}")
    n_leaves = 2 ** lv
    is_merge = str(direction or "split").strip().lower() in ("merge", "collect", "collector", "reverse")

    if widths is not None and len(widths) >= 1:
        w_seq = [max(1.0, float(w)) for w in widths]
        # Auto-normalize if caller passed [leaf -> trunk] ascending widths for a merge tree
        if is_merge and len(w_seq) >= 2 and w_seq[0] < w_seq[-1]:
            w_seq = list(reversed(w_seq))
        while len(w_seq) < lv + 1:
            w_seq.append(w_seq[-1])
        w_seq = w_seq[: lv + 1]
    else:
        w_seq = [max(1.0, float(channel_width))] * (lv + 1)

    parts = []
    # Record one canonical center-most arm per tree level for deterministic Feature-Tree auto-dimensioning
    stage_samples: dict[int, tuple[float, float, float, float]] = {}  # level_idx -> (x_mid_arm, y, width, arm_len)
    # Build canonical left-to-right split tree rooted flush at x=0 with zero back-wall stubs
    def _build(x: float, y: float, level_idx: int, span: float) -> list[tuple[float, float]]:
        w = w_seq[level_idx]
        if level_idx == lv:
            x_end = x + max(branch_length, w / 2.0 + 40.0)
            arm_len = x_end - x
            prev = stage_samples.get(level_idx)
            if prev is None or abs(y) < abs(prev[1]):
                stage_samples[level_idx] = (x + arm_len * 0.5, y, w, arm_len)
            # Overlap inside parent vertical bar (x - w/2) to exact leaf tip x_end (flat)
            parts.append(LineString([(x - w / 2.0, y), (x_end, y)]).buffer(w / 2.0, cap_style=2))
            return [(x_end, y)]
        w_child = w_seq[level_idx + 1]
        # Guarantee >= 40 um PDMS wall clearance between consecutive vertical trunks
        min_step = (w_child / 2.0 + 40.0) if level_idx == 0 else ((w + w_child) / 2.0 + max(40.0, 0.35 * w_child))
        x_mid = x + max(branch_length * 0.5, min_step)
        dy = span / 2.0
        # Horizontal parent arm stops flush with child bar back-wall (x_mid + w_child/2), zero stub!
        x_start = x if level_idx == 0 else (x - w / 2.0)
        arm_len = x_mid - x
        prev = stage_samples.get(level_idx)
        if prev is None or abs(y) < abs(prev[1]):
            stage_samples[level_idx] = (x + arm_len * 0.5, y, w, arm_len)
        parts.append(LineString([(x_start, y), (x_mid + w_child / 2.0, y)]).buffer(w / 2.0, cap_style=2))
        parts.append(LineString([(x_mid, y - dy), (x_mid, y + dy)]).buffer(w_child / 2.0, cap_style=3))
        upper = _build(x_mid, y + dy, level_idx + 1, span / 2.0)
        lower = _build(x_mid, y - dy, level_idx + 1, span / 2.0)
        return lower + upper

    total_span = (n_leaves / 2.0) * leaf_pitch
    rel_leaves = _build(0.0, 0.0, 0, total_span)
    rel_leaves.sort(key=lambda pt: pt[1])
    total_dx = rel_leaves[0][0] if rel_leaves else branch_length * (lv + 1)

    geom = unary_union(parts)
    if is_merge:
        # Mirror horizontally so leaves are at x=x0 (inlets) and single trunk exits right at x=x0+total_dx
        from shapely.affinity import scale as shp_scale, translate as shp_translate

        geom = shp_scale(geom, xfact=-1.0, yfact=1.0, origin=(0.0, 0.0))
        geom = shp_translate(geom, xoff=x0 + total_dx, yoff=y0)
        leaf_anchors = [Anchor(x0, y0 + ly, -1.0, 0.0, w_seq[lv]) for _, ly in rel_leaves]
        trunk_anchor = Anchor(x0 + total_dx, y0, 1.0, 0.0, w_seq[0])
        return ShapeRef(geom=geom, inlets=leaf_anchors, outlets=[trunk_anchor])

    from shapely.affinity import translate as shp_translate

    geom = shp_translate(geom, xoff=x0, yoff=y0)
    leaf_anchors = [Anchor(x0 + lx, y0 + ly, 1.0, 0.0, w_seq[lv]) for lx, ly in rel_leaves]
    trunk_anchor = Anchor(x0, y0, -1.0, 0.0, w_seq[0])
    stages_meta = [
        {
            "level": k,
            "x": round(x0 + sx, 3),
            "y": round(y0 + sy, 3),
            "width": round(sw, 2),
            "arm_len": round(sal, 2),
        }
        for k, (sx, sy, sw, sal) in sorted(stage_samples.items())
    ]
    tree_feature = {
        "kind": "bifurcation_tree",
        "levels": lv,
        "n_leaves": n_leaves,
        "leaf_pitch": round(float(leaf_pitch), 2),
        "branch_length": round(float(branch_length), 2),
        "total_dx": round(float(total_dx), 2),
        "x0": round(x0, 3),
        "x_end": round(x0 + total_dx, 3),
        "y0": round(y0, 3),
        "leaf_ys": [round(y0 + ly, 3) for _, ly in rel_leaves],
        "leaf_w": round(w_seq[lv], 2),
        "stages": stages_meta,
    }
    return ShapeRef(geom=geom, inlets=[trunk_anchor], outlets=leaf_anchors, features=[tree_feature])


def gradient_tree(
    inlets: int = 2,
    stages: int = 3,
    channel_width: float = 100.0,
    stage_dx: float = 1400.0,
    branch_pitch: float = 700.0,
    serpentine_cycles: int = 2,
    start: Anchor | tuple[float, float] = (0.0, 0.0),
) -> ShapeRef:
    """Christmas-tree concentration gradient generator (outlets = inlets + stages)."""
    x0, y0 = (start.x, start.y) if isinstance(start, Anchor) else (float(start[0]), float(start[1]))
    n_in = max(2, min(6, int(inlets)))
    n_st = max(1, min(6, int(stages)))
    parts = []

    def _row_ys(count: int) -> list[float]:
        half = (count - 1) / 2.0
        return [y0 + (i - half) * branch_pitch for i in range(count)]

    in_ys = _row_ys(n_in)
    inlet_anchors = [Anchor(x0, y, -1.0, 0.0, channel_width) for y in in_ys]

    curr_x = x0
    curr_ys = in_ys
    for s in range(n_st):
        next_count = len(curr_ys) + 1
        next_ys = _row_ys(next_count)
        split_x = curr_x + stage_dx * 0.25
        # Split & recombine manifold
        for y in curr_ys:
            parts.append(LineString([(curr_x, y), (split_x, y)]).buffer(channel_width / 2.0, cap_style=3))
        parts.append(LineString([(split_x, min(next_ys)), (split_x, max(next_ys))]).buffer(channel_width / 2.0, cap_style=3))

        mix_start_x = split_x
        mix_end_x = curr_x + stage_dx
        mix_len = mix_end_x - mix_start_x
        serp_amp = min(branch_pitch * 0.28, channel_width * 2.2)
        for y in next_ys:
            if serpentine_cycles > 0 and branch_pitch > 2 * serp_amp + channel_width + 60:
                serp_pitch = mix_len / max(1, serpentine_cycles)
                sref = serpentine(
                    width=channel_width,
                    amplitude=serp_amp,
                    pitch=serp_pitch,
                    cycles=serpentine_cycles,
                    start=(mix_start_x, y),
                )
                parts.append(sref.geom)
            else:
                parts.append(LineString([(mix_start_x, y), (mix_end_x, y)]).buffer(channel_width / 2.0, cap_style=3))
        curr_x = mix_end_x
        curr_ys = next_ys

    outlet_anchors = [Anchor(curr_x, y, 1.0, 0.0, channel_width) for y in curr_ys]
    return ShapeRef(
        geom=unary_union(parts),
        inlets=inlet_anchors,
        outlets=outlet_anchors,
    )


def pillar_array(
    bounds: tuple[float, float, float, float],
    diameter: float = 60.0,
    pitch_x: float = 180.0,
    pitch_y: float = 180.0,
    *,
    shape: str = "circle",
    stagger_x: float = 0.0,
    col_shift_y: float = 0.0,
) -> ShapeRef:
    """Create a micropillar obstacle array (intended for `chip.subtract(pillars)`)."""
    minx, miny, maxx, maxy = bounds
    diameter = float(diameter)
    pitch_x = float(pitch_x)
    pitch_y = float(pitch_y)
    if diameter <= 0 or pitch_x <= 0 or pitch_y <= 0:
        raise ValueError(f"pillar_array requires positive diameter ({diameter}), pitch_x ({pitch_x}), and pitch_y ({pitch_y})")
    r = diameter / 2.0
    pillars = []
    col = 0
    x = minx + r
    while x <= maxx - r + 1e-6:
        y_shift = (col * col_shift_y) % pitch_y if col_shift_y else 0.0
        row = 0
        y = miny + r + y_shift
        while y <= maxy - r + 1e-6:
            px = x + (stagger_x if row % 2 == 1 else 0.0)
            if minx + r - 1e-6 <= px <= maxx - r + 1e-6:
                if len(pillars) >= 20_000:
                    raise ValueError("pillar_array exceeds maximum 20,000 pillars; increase pitch or shrink bounds")
                if shape == "square":
                    pillars.append(Polygon([
                        (px - r, y - r), (px + r, y - r), (px + r, y + r), (px - r, y + r),
                    ]))
                else:
                    pillars.append(Point(px, y).buffer(r, resolution=16))
            y += pitch_y
            row += 1
        x += pitch_x
        col += 1
    if not pillars:
        raise ValueError("pillar_array bounds too small to place any pillars")
    c0 = pillars[0].centroid
    p_feat = {"kind": "support_pillars", "d": diameter, "pitch": pitch_x, "cx": float(c0.x), "cy": float(c0.y)}
    return ShapeRef(geom=unary_union(pillars), features=[p_feat])


def spiral(
    turns: float = 3.0,
    inner_radius: float = 1000.0,
    channel_width: float = 150.0,
    spacing: float = 400.0,
    center: Anchor | tuple[float, float] = (0.0, 0.0),
) -> ShapeRef:
    turns = float(turns)
    inner_radius = float(inner_radius)
    channel_width = float(channel_width)
    spacing = float(spacing)
    if turns <= 0 or channel_width <= 0 or spacing <= 0 or inner_radius < 0:
        raise ValueError("spiral requires turns > 0, channel_width > 0, spacing > 0, and inner_radius >= 0")
    cx, cy = (center.x, center.y) if isinstance(center, Anchor) else (float(center[0]), float(center[1]))
    steps = max(48, int(turns * 64))
    pts = []
    for i in range(steps + 1):
        t = (i / steps) * turns * 2.0 * math.pi
        r = inner_radius + (spacing / (2.0 * math.pi)) * t
        pts.append((cx + r * math.cos(t), cy + r * math.sin(t)))
    poly = LineString(pts).buffer(channel_width / 2.0, cap_style=1, join_style=1, quad_segs=12)
    dx0, dy0 = pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]
    n0 = math.hypot(dx0, dy0) or 1.0
    dx1, dy1 = pts[-1][0] - pts[-2][0], pts[-1][1] - pts[-2][1]
    n1 = math.hypot(dx1, dy1) or 1.0
    return ShapeRef(
        geom=poly,
        inlets=[Anchor(pts[0][0], pts[0][1], dx0 / n0, dy0 / n0, channel_width)],
        outlets=[Anchor(pts[-1][0], pts[-1][1], dx1 / n1, dy1 / n1, channel_width)],
    )


def tesla_valve(
    stages: int = 4,
    channel_width: float = 120.0,
    stage_length: float = 900.0,
    loop_offset: float = 340.0,
    bypass_width: float | None = None,
    start: Anchor | tuple[float, float] = (0.0, 0.0),
) -> ShapeRef:
    """Parametric multi-stage Tesla valvular conduit with alternating smooth Bezier teardrop loops."""
    x0, y0 = (start.x, start.y) if isinstance(start, Anchor) else (float(start[0]), float(start[1]))
    bw = float(bypass_width) if bypass_width is not None else float(channel_width)
    parts = []
    cx = x0
    for i in range(max(1, int(stages))):
        sign = 1.0 if i % 2 == 0 else -1.0
        x_next = cx + stage_length
        # Straight main trunk
        parts.append(LineString([(cx, y0), (x_next, y0)]).buffer(channel_width / 2.0, cap_style=1, quad_segs=10))
        # Smooth cubic Bezier teardrop return loop:
        # Leaves main trunk at a shallow forward angle, curves smoothly around, and re-enters
        # opposing reverse flow at a sharp angle.
        p0 = (cx + stage_length * 0.14, y0)
        p1 = (cx + stage_length * 0.52, y0 + sign * loop_offset * 1.35)
        p2 = (cx + stage_length * 1.06, y0 + sign * loop_offset * 0.95)
        p3 = (cx + stage_length * 0.86, y0)
        curve_pts = []
        steps = 28
        for k in range(steps + 1):
            t = k / steps
            mt = 1.0 - t
            bx = (mt**3) * p0[0] + 3 * (mt**2) * t * p1[0] + 3 * mt * (t**2) * p2[0] + (t**3) * p3[0]
            by = (mt**3) * p0[1] + 3 * (mt**2) * t * p1[1] + 3 * mt * (t**2) * p2[1] + (t**3) * p3[1]
            curve_pts.append((bx, by))
        parts.append(
            LineString(curve_pts).buffer(bw / 2.0, cap_style=1, join_style=1, quad_segs=12)
        )
        cx = x_next
    return ShapeRef(
        geom=unary_union(parts),
        inlets=[Anchor(x0, y0, -1.0, 0.0, channel_width)],
        outlets=[Anchor(cx, y0, 1.0, 0.0, channel_width)],
    )
