import json
import math
import os
import subprocess
from pathlib import Path

import ezdxf
from shapely.affinity import translate
from shapely.geometry import LineString, Polygon
from shapely.ops import unary_union

from backend.schema import (
    BlockBifurcationTree,
    BlockGradientTree,
    BlockPillarArray,
    BlockSpiral,
    Design,
)


def freecad_artifacts():
    if os.getenv("FLOWCHIP_FREECAD_PYTHON"):
        return {"geometry.FCStd": "application/octet-stream", "geometry.step": "model/step"}
    return {}


def export_freecad(target: Path):
    python = Path(os.environ["FLOWCHIP_FREECAD_PYTHON"])
    if not python.is_absolute() or not python.is_file():
        raise ValueError("Configure an absolute FreeCAD Python executable")
    script = Path(__file__).with_name("freecad_export.py").resolve()
    keep_vars = (
        "HOME",
        "PATH",
        "SYSTEMROOT",
        "WINDIR",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
    )
    env = {name: os.environ[name] for name in keep_vars if name in os.environ}
    env["PYTHONPATH"] = str(python.parent.parent / "lib")
    freecad_timeout = max(30, int(os.getenv("FLOWCHIP_FREECAD_TIMEOUT", "600")))
    proc = subprocess.run(
        [str(python), str(script), str(target.resolve())],
        cwd=target,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        check=False,
        timeout=freecad_timeout,
    )
    if proc.returncode != 0:
        err_tail = "\n".join(((proc.stderr or "") + "\n" + (proc.stdout or "")).strip().splitlines()[-15:])
        raise RuntimeError(f"FreeCAD export failed (exit={proc.returncode}): {err_tail}")


def _point(dx: float, dy: float, distance: float, side: float) -> tuple[float, float]:
    return dx * distance - dy * side, dy * distance + dx * side


def _local_to_global(
    x0: float, y0: float, heading: float, lx: float, ly: float
) -> tuple[float, float]:
    cos_h = math.cos(heading)
    sin_h = math.sin(heading)
    return x0 + lx * cos_h - ly * sin_h, y0 + lx * sin_h + ly * cos_h


def _local_poly(
    x0: float, y0: float, heading: float, local_pts: list[tuple[float, float]]
) -> Polygon:
    return Polygon([_local_to_global(x0, y0, heading, lx, ly) for lx, ly in local_pts])


def _circle_poly(cx: float, cy: float, diameter: float, segments: int = 48) -> Polygon:
    r = diameter / 2.0
    pts = [
        (cx + r * math.cos(2.0 * math.pi * i / segments), cy + r * math.sin(2.0 * math.pi * i / segments))
        for i in range(segments)
    ]
    return Polygon(pts)


def _junction_circle_poly(
    cx: float,
    cy: float,
    diameter: float,
    conns: list[tuple[tuple[float, float], float]],
    segments: int = 48,
) -> Polygon:
    """构造节点过渡圆多边形，并将相连通道的端面角点角度精确纳入顶点，消除内接弦差台阶。"""
    r = diameter / 2.0
    angles: list[float] = [2.0 * math.pi * i / segments for i in range(segments)]
    for (ox, oy), _ in conns:
        vx, vy = ox - cx, oy - cy
        if math.hypot(vx, vy) > 1e-9:
            ang = math.atan2(vy, vx)
            angles.append((ang + math.pi / 2.0) % (2.0 * math.pi))
            angles.append((ang - math.pi / 2.0) % (2.0 * math.pi))

    angles.sort()
    dedup: list[float] = []
    for a in angles:
        if not dedup or (a - dedup[-1]) > 1e-6:
            dedup.append(a)
    if len(dedup) > 1 and (2.0 * math.pi - dedup[-1] + dedup[0]) <= 1e-6:
        dedup.pop()

    pts = [(cx + r * math.cos(a), cy + r * math.sin(a)) for a in dedup]
    return Polygon(pts)


def _rounded_rect_poly(
    cx: float, cy: float, width: float, length: float, corner_radius: float, angle_deg: float, seg_pts: int = 8
) -> Polygon:
    """构造以 (cx, cy) 为中心、沿局部 x 轴长度为 length、局部 y 轴宽度为 width 的带圆角矩形。"""
    hw = length / 2.0
    hh = width / 2.0
    r = max(0.0, min(float(corner_radius), hw, hh))
    if r <= 1e-9:
        local = [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]
        return _local_poly(cx, cy, math.radians(angle_deg), local)

    corners = [
        (hw - r, hh - r, 0.0, math.pi / 2.0),
        (-hw + r, hh - r, math.pi / 2.0, math.pi),
        (-hw + r, -hh + r, math.pi, 1.5 * math.pi),
        (hw - r, -hh + r, 1.5 * math.pi, 2.0 * math.pi),
    ]
    local: list[tuple[float, float]] = []
    for ox, oy, a0, a1 in corners:
        for k in range(seg_pts + 1):
            ang = a0 + (a1 - a0) * (k / seg_pts)
            local.append((ox + r * math.cos(ang), oy + r * math.sin(ang)))
    return _local_poly(cx, cy, math.radians(angle_deg), local)


def _chamber_edge_anchors(
    chamber_id: str, cx: float, cy: float, width: float, length: float, angle_deg: float
) -> dict[str, tuple[float, float]]:
    """计算腔室左/右/上/下四个边缘中点的全局坐标锚点。"""
    heading = math.radians(angle_deg)
    hw = length / 2.0
    hh = width / 2.0
    return {
        f"{chamber_id}_left": _local_to_global(cx, cy, heading, -hw, 0.0),
        f"{chamber_id}_right": _local_to_global(cx, cy, heading, hw, 0.0),
        f"{chamber_id}_top": _local_to_global(cx, cy, heading, 0.0, hh),
        f"{chamber_id}_bottom": _local_to_global(cx, cy, heading, 0.0, -hh),
    }


def _chamber_edge_inward(
    chamber_id: str, width: float, length: float, angle_deg: float
) -> dict[str, tuple[tuple[float, float], float]]:
    """返回腔室四条边锚点的 (向内单位法向量, 到腔室中心的安全半距)。"""
    heading = math.radians(angle_deg)
    cos_h = math.cos(heading)
    sin_h = math.sin(heading)
    hw = length / 2.0
    hh = width / 2.0
    return {
        f"{chamber_id}_left": ((cos_h, sin_h), hw),
        f"{chamber_id}_right": ((-cos_h, -sin_h), hw),
        f"{chamber_id}_top": ((sin_h, -cos_h), hh),
        f"{chamber_id}_bottom": ((-sin_h, cos_h), hh),
    }


def _extend_anchor_into_chamber(
    p_anchor: tuple[float, float],
    p_adj: tuple[float, float],
    width: float,
    inward_info: tuple[tuple[float, float], float],
) -> tuple[float, float]:
    """将接入腔室边缘的通道端点沿通道方向向腔室内延伸，避免斜交平头端帽留下三角缝隙。"""
    (inx, iny), max_depth = inward_info
    vx, vy = p_anchor[0] - p_adj[0], p_anchor[1] - p_adj[1]
    vlen = math.hypot(vx, vy)
    if vlen <= 1e-9:
        return p_anchor
    ux, uy = vx / vlen, vy / vlen
    cos_a = ux * inx + uy * iny
    if cos_a <= 0.1:
        return p_anchor

    sin_a = math.sqrt(max(0.0, 1.0 - cos_a * cos_a))
    margin = min(1.0, 0.05 * width)
    req_ext = (width / 2.0) * (sin_a / cos_a) + margin
    ext = min(req_ext, (0.8 * max_depth) / cos_a, max_depth)
    return (p_anchor[0] + ux * ext, p_anchor[1] + uy * ext)


def _polyline_ribbon_poly(pts: list[tuple[float, float]], width: float) -> Polygon:
    """沿折线中心点列生成恒定宽度的连通流道多边形（平头端帽 + 圆角拐点，避免宽通道端头半圆凸出）。"""
    if len(pts) < 2:
        raise ValueError("Polyline requires at least 2 points")
    clean_pts = [pts[0]]
    for p in pts[1:]:
        if math.hypot(p[0] - clean_pts[-1][0], p[1] - clean_pts[-1][1]) > 1e-6:
            clean_pts.append(p)
    if len(clean_pts) < 2:
        return _circle_poly(pts[0][0], pts[0][1], width, segments=24)

    merged = LineString(clean_pts).buffer(
        width / 2.0,
        quad_segs=6,
        cap_style=2,   # 2 = flat（平头端帽）
        join_style=1,  # 1 = round（单条折线内部拐点保持平滑）
    )
    if not merged.is_valid:
        merged = merged.buffer(0)
    if not merged.is_valid or merged.area <= 0:
        raise ValueError("Failed to construct valid channel ribbon")
    if merged.geom_type == "MultiPolygon":
        merged = max(merged.geoms, key=lambda g: g.area)
    return merged


def _build_smooth_serpentine_polys(
    p_start: tuple[float, float],
    p_end: tuple[float, float],
    width: float,
    cycles: int,
    amplitude: float,
    pitch: float,
    label: str,
    flip_y: bool = False,
) -> list[Polygon]:
    """在两点间生成带平滑圆弧拐角和两端直引线的蛇形通道多边形列表（支持上下镜像翻转）。"""
    dx, dy = p_end[0] - p_start[0], p_end[1] - p_start[1]
    span = math.hypot(dx, dy)
    if span <= 1e-6:
        raise ValueError(f"Serpentine channel '{label}' start and end overlap")

    heading = math.atan2(dy, dx)
    w = float(width)
    amp = float(amplitude)
    cyc = int(cycles)
    min_pitch = 2.4 * w
    min_amp = 1.4 * w

    if amp < min_amp:
        raise ValueError(
            f"Serpentine channel '{label}' amplitude ({amp:.1f} um) "
            f"must be >= {min_amp:.1f} um (1.4 * width)"
        )

    max_fit_pitch = (span * 0.92) / (cyc + 0.5)
    eff_pitch = min(float(pitch), max_fit_pitch)
    if eff_pitch < min_pitch:
        raise ValueError(
            f"Serpentine channel '{label}' span ({span:.1f} um) is too short "
            f"for {cyc} cycles at width {w:.1f} um; increase distance, reduce cycles, or use style='straight'"
        )

    r = min(eff_pitch / 4.0, amp / 2.0)
    total_serp_dx = 2.0 * r + cyc * eff_pitch
    lead = max(0.0, (span - total_serp_dx) / 2.0)
    sx, sy = _local_to_global(p_start[0], p_start[1], heading, lead, 0.0)
    serp_poly, (ex, ey, _) = _serpentine_rounded_polygon(
        sx, sy, heading, w, cyc, amp, eff_pitch, flip_y=flip_y
    )
    if not serp_poly.is_valid:
        serp_poly = serp_poly.buffer(0)
    if serp_poly.geom_type == "MultiPolygon":
        serp_poly = max(serp_poly.geoms, key=lambda g: g.area)
    if serp_poly.geom_type != "Polygon" or not serp_poly.is_valid or serp_poly.area <= 0:
        raise ValueError(f"Serpentine channel '{label}' produced an invalid geometry")

    parts: list[Polygon] = [serp_poly]
    if lead > 1e-3:
        parts.append(_polyline_ribbon_poly([p_start, (sx, sy)], w))
        parts.append(_polyline_ribbon_poly([(ex, ey), p_end], w))
    else:
        parts.append(_circle_poly(p_start[0], p_start[1], w, segments=24))
        parts.append(_circle_poly(p_end[0], p_end[1], w, segments=24))
    return parts


def _spiral_ribbon_poly(
    el: BlockSpiral, ox: float, oy: float
) -> tuple[
    Polygon,
    tuple[float, float],
    tuple[float, float],
    tuple[float, float],
    tuple[float, float],
]:
    """生成阿基米德螺旋通道多边形，并返回内/外端锚点及指向螺旋内部的切向邻点。"""
    w2 = el.width / 2.0
    b = el.pitch / (2.0 * math.pi)
    phi0 = math.radians(el.start_angle_deg)
    sign = 1.0 if el.direction == "ccw" else -1.0
    total_theta = 2.0 * math.pi * el.turns
    steps = max(24, int(math.ceil(el.turns * 72)))

    left_pts: list[tuple[float, float]] = []
    right_pts: list[tuple[float, float]] = []
    p_in = (0.0, 0.0)
    p_out = (0.0, 0.0)
    p_in_next = (0.0, 0.0)
    p_out_prev = (0.0, 0.0)

    for i in range(steps + 1):
        theta = total_theta * (i / steps)
        r = el.inner_radius + b * theta
        phi = phi0 + sign * theta
        cos_p = math.cos(phi)
        sin_p = math.sin(phi)
        px = ox + r * cos_p
        py = oy + r * sin_p

        tx = b * cos_p - sign * r * sin_p
        ty = b * sin_p + sign * r * cos_p
        t_len = math.hypot(tx, ty)
        if t_len < 1e-12:
            continue
        ux, uy = tx / t_len, ty / t_len
        if i == 0:
            p_in = (px, py)
            p_in_next = (px + ux * el.width, py + uy * el.width)
        if i == steps:
            p_out = (px, py)
            p_out_prev = (px - ux * el.width, py - uy * el.width)

        nx = -uy
        ny = ux
        left_pts.append((px + nx * w2, py + ny * w2))
        right_pts.append((px - nx * w2, py - ny * w2))

    poly = Polygon(right_pts + list(reversed(left_pts)))
    if not poly.is_valid:
        poly = poly.buffer(0)
    if poly.geom_type == "MultiPolygon":
        poly = max(poly.geoms, key=lambda g: g.area)
    if poly.geom_type != "Polygon" or not poly.is_valid or poly.area <= 0:
        raise ValueError(
            f"Spiral '{el.id}' produced an invalid geometry; increase inner_radius or pitch"
        )
    return poly, p_in, p_out, p_in_next, p_out_prev


def _pillar_array_polys(el: BlockPillarArray, ox: float, oy: float) -> list[Polygon]:
    """生成微柱/障碍物阵列多边形列表（支持矩形网格、交错排布及 DLD 列偏移包裹）。"""
    heading = math.radians(el.angle_deg)
    x_start = -((el.count_x - 1) * el.pitch_x) / 2.0
    total_y_span = el.count_y * el.pitch_y
    use_col_shift = abs(el.col_shift_y) > 1e-9

    polys: list[Polygon] = []
    for ix in range(el.count_x):
        lx_base = x_start + ix * el.pitch_x
        for iy in range(el.count_y):
            lx = lx_base + (el.stagger_x if (iy % 2 == 1) else 0.0)
            if use_col_shift:
                ly = ((iy * el.pitch_y + el.pitch_y / 2.0 + ix * el.col_shift_y) % total_y_span) - (
                    total_y_span / 2.0
                )
            else:
                ly = -((el.count_y - 1) * el.pitch_y) / 2.0 + iy * el.pitch_y

            gx, gy = _local_to_global(ox, oy, heading, lx, ly)
            if el.shape == "circle":
                assert el.diameter is not None
                polys.append(_circle_poly(gx, gy, el.diameter, segments=24))
            else:
                assert el.pillar_width is not None and el.pillar_length is not None
                polys.append(_rounded_rect_poly(gx, gy, el.pillar_width, el.pillar_length, 0.0, el.angle_deg))
    return polys


def _resolve_origin(el, node_centers: dict[str, tuple[float, float]]) -> tuple[float, float]:
    anchor_to = getattr(el, "anchor_to", None)
    if anchor_to:
        if anchor_to not in node_centers:
            raise ValueError(f"Unknown anchor_to target '{anchor_to}'")
        ax, ay = node_centers[anchor_to]
        return ax + float(getattr(el, "dx", 0.0)), ay + float(getattr(el, "dy", 0.0))
    return float(el.x), float(el.y)


def _bifurcation_tree_polys(
    el: BlockBifurcationTree, ox: float, oy: float
) -> tuple[
    list[Polygon],
    dict[str, tuple[float, float]],
    dict[str, list[tuple[tuple[float, float], float]]],
]:
    """生成对称二叉正交分流/汇流树多边形、锚点字典及端头连接元数据。"""
    heading = {"right": 0.0, "up": math.pi / 2.0, "left": math.pi, "down": -math.pi / 2.0}[el.direction]
    levels = el.levels
    n_leaves = 1 << levels
    w_leaf = float(el.width)
    w_trunk = float(el.trunk_width if el.trunk_width is not None else el.width)

    level_ys: list[list[float]] = [[] for _ in range(levels + 1)]
    level_ys[levels] = [(i - (n_leaves - 1) / 2.0) * el.leaf_pitch for i in range(n_leaves)]
    for lv in range(levels - 1, -1, -1):
        child_ys = level_ys[lv + 1]
        level_ys[lv] = [0.5 * (child_ys[2 * i] + child_ys[2 * i + 1]) for i in range(1 << lv)]

    polys: list[Polygon] = []
    for lv in range(levels):
        x0 = lv * el.stage_length
        x1 = (lv + 1) * el.stage_length
        x_mid = 0.5 * (x0 + x1)
        t = lv / max(1, levels - 1) if levels > 1 else 1.0
        w_cur = w_trunk + (w_leaf - w_trunk) * t
        for i, y_parent in enumerate(level_ys[lv]):
            for child_idx in (2 * i, 2 * i + 1):
                y_child = level_ys[lv + 1][child_idx]
                local_pts = [(x0, y_parent), (x_mid, y_parent), (x_mid, y_child), (x1, y_child)]
                global_pts = [_local_to_global(ox, oy, heading, lx, ly) for lx, ly in local_pts]
                polys.append(_polyline_ribbon_poly(global_pts, w_cur))

    w_root = w_trunk if levels > 1 else w_leaf
    anchors: dict[str, tuple[float, float]] = {
        f"{el.id}_root": (ox, oy),
    }
    anchor_conns: dict[str, list[tuple[tuple[float, float], float]]] = {
        f"{el.id}_root": [(_local_to_global(ox, oy, heading, 0.5 * el.stage_length, 0.0), w_root)],
    }
    x_leaf = levels * el.stage_length
    x_leaf_prev = (levels - 0.5) * el.stage_length
    for i, y_l in enumerate(level_ys[levels]):
        leaf_name = f"{el.id}_leaf_{i}"
        anchors[leaf_name] = _local_to_global(ox, oy, heading, x_leaf, y_l)
        anchor_conns[leaf_name] = [(_local_to_global(ox, oy, heading, x_leaf_prev, y_l), w_leaf)]
    return polys, anchors, anchor_conns


def _gradient_tree_polys(
    el: BlockGradientTree, ox: float, oy: float
) -> tuple[
    list[Polygon],
    dict[str, tuple[float, float]],
    dict[str, list[tuple[tuple[float, float], float]]],
]:
    """生成圣诞树形多级浓度梯度网络多边形（上下镜像对称蛇形）、进/出口锚点及端头连接元数据。"""
    heading = 0.0 if el.direction == "right" else math.pi
    w = float(el.channel_width)
    split_dx = max(el.pitch_y * 0.65, w * 4.0)
    polys: list[Polygon] = []
    anchors: dict[str, tuple[float, float]] = {}
    local_nodes: dict[tuple[float, float], tuple[float, float]] = {}
    local_conns: dict[tuple[float, float], list[tuple[tuple[float, float], float]]] = {}

    def node_key(pt: tuple[float, float]) -> tuple[float, float]:
        return (round(pt[0], 4), round(pt[1], 4))

    def add_conn(p_node: tuple[float, float], p_other: tuple[float, float]):
        k = node_key(p_node)
        local_nodes.setdefault(k, p_node)
        local_conns.setdefault(k, []).append((p_other, w))

    def to_g(lx: float, ly: float) -> tuple[float, float]:
        return _local_to_global(ox, oy, heading, lx, ly)

    def stage_ys(count: int) -> list[float]:
        return [(i - (count - 1) / 2.0) * el.pitch_y for i in range(count)]

    cur_x = 0.0
    prev_ys = stage_ys(el.inlets)
    for i, y0 in enumerate(prev_ys):
        anchors[f"{el.id}_in_{i}"] = to_g(cur_x, y0)

    for s in range(1, el.stages + 1):
        next_count = el.inlets + s
        next_ys = stage_ys(next_count)
        mix_x0 = cur_x + split_dx
        mix_x1 = mix_x0 + el.stage_length

        for i, y_up in enumerate(prev_ys):
            pa = to_g(cur_x, y_up)
            for j in (i, i + 1):
                y_dn = next_ys[j]
                pb = to_g(mix_x0, y_dn)
                polys.append(_polyline_ribbon_poly([pa, pb], w))
                add_conn(pa, pb)
                add_conn(pb, pa)

        for y_dn in next_ys:
            p0 = to_g(mix_x0, y_dn)
            p1 = to_g(mix_x1, y_dn)
            flip_y = y_dn < -1e-6
            if el.serpentine_cycles > 0:
                target_pitch = (el.stage_length * 0.92) / (el.serpentine_cycles + 0.5)
                if el.serpentine_amplitude >= 1.4 * w and target_pitch >= 2.4 * w:
                    polys.extend(
                        _build_smooth_serpentine_polys(
                            p0,
                            p1,
                            w,
                            el.serpentine_cycles,
                            el.serpentine_amplitude,
                            target_pitch,
                            f"{el.id}_s{s}",
                            flip_y=flip_y,
                        )
                    )
                    add_conn(p0, p1)
                    add_conn(p1, p0)
                else:
                    amp_signed = -el.serpentine_amplitude if flip_y else el.serpentine_amplitude
                    lead = max(0.08 * el.stage_length, 0.5 * w)
                    inner_span = el.stage_length - 2.0 * lead
                    cycle_dx = inner_span / el.serpentine_cycles if inner_span > 0 else 0.0
                    serp_pts = [p0]
                    if cycle_dx >= 2.3 * w:
                        # 规整正交圆角方波回退（带水平引线，拐点由 join_style=1 自动圆滑）
                        x_start = mix_x0 + lead
                        serp_pts.append(to_g(x_start, y_dn))
                        for k in range(el.serpentine_cycles):
                            x_a = x_start + k * cycle_dx
                            x_b = x_a + 0.5 * cycle_dx
                            x_c = x_a + cycle_dx
                            serp_pts.append(to_g(x_a, y_dn + amp_signed))
                            serp_pts.append(to_g(x_b, y_dn + amp_signed))
                            serp_pts.append(to_g(x_b, y_dn - amp_signed))
                            serp_pts.append(to_g(x_c, y_dn - amp_signed))
                        serp_pts.append(to_g(mix_x1 - lead, y_dn))
                    else:
                        # 极紧凑空间下的对称三角波回退（保留水平引线）
                        compact_lead = min(0.1 * el.stage_length, 0.5 * w)
                        usable = max(el.stage_length - 2.0 * compact_lead, 1e-3)
                        x_start = mix_x0 + compact_lead
                        serp_pts.append(to_g(x_start, y_dn))
                        step_x = usable / (el.serpentine_cycles * 2)
                        for k in range(el.serpentine_cycles * 2):
                            lx = x_start + (k + 0.5) * step_x
                            ly = y_dn + (amp_signed if k % 2 == 0 else -amp_signed)
                            serp_pts.append(to_g(lx, ly))
                        serp_pts.append(to_g(mix_x1 - compact_lead, y_dn))
                    serp_pts.append(p1)
                    polys.append(_polyline_ribbon_poly(serp_pts, w))
                    add_conn(p0, serp_pts[1])
                    add_conn(p1, serp_pts[-2])
            else:
                polys.append(_polyline_ribbon_poly([p0, p1], w))
                add_conn(p0, p1)
                add_conn(p1, p0)

        cur_x = mix_x1
        prev_ys = next_ys

    for i, y_end in enumerate(prev_ys):
        anchors[f"{el.id}_out_{i}"] = to_g(cur_x, y_end)

    # 树内多分支交汇点（含 gt_in_* 的双斜支路）按树宽 w 补圆，避免外接细通道时树内两支路露缝
    for k, conns in local_conns.items():
        if len(conns) >= 2:
            cx, cy = local_nodes[k]
            polys.append(_junction_circle_poly(cx, cy, w, conns, segments=48))

    anchor_conns: dict[str, list[tuple[tuple[float, float], float]]] = {
        name: list(local_conns.get(node_key(pt), []))
        for name, pt in anchors.items()
    }
    return polys, anchors, anchor_conns


def _signed_area(coords: list[tuple[float, float]]) -> float:
    area2 = 0.0
    n = len(coords)
    for i in range(n):
        x1, y1 = coords[i]
        x2, y2 = coords[(i + 1) % n]
        area2 += x1 * y2 - x2 * y1
    return 0.5 * area2


def _orient_ring(coords: list[tuple[float, float]], ccw: bool = True) -> list[tuple[float, float]]:
    if len(coords) < 3:
        return coords
    area = _signed_area(coords)
    if (ccw and area < 0) or ((not ccw) and area > 0):
        return list(reversed(coords))
    return coords


def _clean_outline(
    coords: list[tuple[float, float]], min_dist: float = 0.01, ccw: bool = True
) -> list[tuple[float, float]]:
    """清理极短微边（默认 0.01 um = 1e-5 mm，安全避开 OpenCASCADE 1e-7 mm 容差）、直边共线点并规范绕向。"""
    pts: list[tuple[float, float]] = []
    for x, y in coords:
        px, py = float(x), float(y)
        if not pts or math.hypot(px - pts[-1][0], py - pts[-1][1]) >= min_dist:
            pts.append((px, py))
    while len(pts) > 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < min_dist:
        pts.pop()
    if len(pts) < 3:
        return _orient_ring([(float(x), float(y)) for x, y in coords], ccw=ccw)

    simplified: list[tuple[float, float]] = []
    n = len(pts)
    for i in range(n):
        p_prev = pts[(i - 1) % n]
        p_curr = pts[i]
        p_next = pts[(i + 1) % n]
        vx, vy = p_next[0] - p_prev[0], p_next[1] - p_prev[1]
        base = math.hypot(vx, vy)
        if base < min_dist:
            continue
        cross = abs((p_curr[0] - p_prev[0]) * vy - (p_curr[1] - p_prev[1]) * vx)
        dot = (p_curr[0] - p_prev[0]) * (p_next[0] - p_curr[0]) + (p_curr[1] - p_prev[1]) * (
            p_next[1] - p_curr[1]
        )
        if cross / base < 1e-5 and dot > 0:
            continue
        simplified.append(p_curr)

    if len(simplified) >= 3:
        candidate = Polygon(simplified)
        if candidate.is_valid and candidate.area > 0 and not candidate.interiors:
            return _orient_ring(simplified, ccw=ccw)
    return _orient_ring(pts, ccw=ccw)


def _point_to_segment_dist(
    px: float, py: float, a: tuple[float, float], b: tuple[float, float]
) -> float:
    vx, vy = b[0] - a[0], b[1] - a[1]
    seg_len2 = vx * vx + vy * vy
    if seg_len2 <= 1e-12:
        return math.hypot(px - a[0], py - a[1])
    t = max(0.0, min(1.0, ((px - a[0]) * vx + (py - a[1]) * vy) / seg_len2))
    proj_x = a[0] + t * vx
    proj_y = a[1] + t * vy
    return math.hypot(px - proj_x, py - proj_y)


def _collect_protected_port_segments(
    ports: list[dict], channel_height: float
) -> list[tuple[tuple[float, float], tuple[float, float]]]:
    """收集所有无圆形储液池的平口端口边界线段，倒角时跳过这些端面角点以保持边界平直。"""
    segs: list[tuple[tuple[float, float], tuple[float, float]]] = []
    h = max(float(channel_height), 1e-9)
    for port in ports:
        if port.get("port_diameter_um") is not None:
            continue
        normal = port.get("normal") or [0.0, 0.0, 1.0]
        nx, ny = float(normal[0]), float(normal[1])
        norm = math.hypot(nx, ny)
        if norm < 1e-6:
            continue
        nx, ny = nx / norm, ny / norm
        tx, ty = -ny, nx
        px, py = float(port["center_um"][0]), float(port["center_um"][1])
        width = float(port.get("area_um2", 0.0)) / h
        hw = 0.5 * width
        segs.append(((px - tx * hw, py - ty * hw), (px + tx * hw, py + ty * hw)))
    return segs


def _try_fillet_ring(
    ring: list[tuple[float, float]],
    radius: float,
    protected_segs: list[tuple[tuple[float, float], tuple[float, float]]],
    *,
    ccw: bool,
    max_corner_deg: float = 158.0,
    arc_step_deg: float = 10.0,
) -> list[tuple[float, float]] | None:
    """按真实圆角半径对闭合轮廓做自适应圆弧倒角；若生成多边形无效则返回 None。"""
    n = len(ring)
    if n < 3 or radius <= 1e-6:
        return ring

    max_corner_rad = math.radians(max_corner_deg)
    min_corner_rad = math.radians(5.0)
    out: list[tuple[float, float]] = []

    for i in range(n):
        p_prev = ring[(i - 1) % n]
        p_curr = ring[i]
        p_next = ring[(i + 1) % n]

        if protected_segs and any(
            _point_to_segment_dist(p_curr[0], p_curr[1], a, b) <= 1.0
            for a, b in protected_segs
        ):
            out.append(p_curr)
            continue

        v1x, v1y = p_prev[0] - p_curr[0], p_prev[1] - p_curr[1]
        v2x, v2y = p_next[0] - p_curr[0], p_next[1] - p_curr[1]
        l1 = math.hypot(v1x, v1y)
        l2 = math.hypot(v2x, v2y)
        if l1 <= 1e-3 or l2 <= 1e-3:
            out.append(p_curr)
            continue

        u1x, u1y = v1x / l1, v1y / l1
        u2x, u2y = v2x / l2, v2y / l2
        dot = max(-1.0, min(1.0, u1x * u2x + u1y * u2y))
        theta = math.acos(dot)
        if theta >= max_corner_rad or theta <= min_corner_rad:
            out.append(p_curr)
            continue

        half_theta = 0.5 * theta
        tan_half = math.tan(half_theta)
        sin_half = math.sin(half_theta)
        if tan_half <= 1e-9 or sin_half <= 1e-9:
            out.append(p_curr)
            continue

        # 按真实圆角半径反算切点退让距离，并用边长比例限幅
        d_req = radius / tan_half
        d_max = 0.35 * min(l1, l2)
        d = min(d_req, d_max)
        r_eff = d * tan_half
        if r_eff < 0.5:
            out.append(p_curr)
            continue

        t1 = (p_curr[0] + u1x * d, p_curr[1] + u1y * d)
        t2 = (p_curr[0] + u2x * d, p_curr[1] + u2y * d)

        bx, by = u1x + u2x, u1y + u2y
        blen = math.hypot(bx, by)
        if blen <= 1e-9:
            out.append(p_curr)
            continue

        dist_c = r_eff / sin_half
        cx = p_curr[0] + (bx / blen) * dist_c
        cy = p_curr[1] + (by / blen) * dist_c

        a1 = math.atan2(t1[1] - cy, t1[0] - cx)
        a2 = math.atan2(t2[1] - cy, t2[0] - cx)
        da = a2 - a1
        while da <= -math.pi:
            da += 2.0 * math.pi
        while da > math.pi:
            da -= 2.0 * math.pi

        steps = max(4, min(16, int(math.ceil(abs(math.degrees(da)) / arc_step_deg))))
        out.append(t1)
        for k in range(1, steps):
            ang = a1 + da * (k / steps)
            out.append((cx + r_eff * math.cos(ang), cy + r_eff * math.sin(ang)))
        out.append(t2)

    cleaned = _clean_outline(out, ccw=ccw)
    cand = Polygon(cleaned)
    if cand.is_valid and cand.area > 0 and not cand.interiors:
        return cleaned
    return None


def _fillet_ring(
    ring: list[tuple[float, float]],
    radius: float,
    protected_segs: list[tuple[tuple[float, float], tuple[float, float]]],
    *,
    ccw: bool,
    max_corner_deg: float = 158.0,
    arc_step_deg: float = 10.0,
) -> list[tuple[float, float]]:
    """对闭合轮廓中的尖角做自适应圆弧倒角，若极窄处发生自交则阶梯缩小半径重试，避免整片丢失倒角。"""
    if len(ring) < 3 or radius <= 1e-6:
        return ring
    for scale in (1.0, 0.5, 0.25):
        r_try = radius * scale
        if r_try < 0.5:
            break
        res = _try_fillet_ring(
            ring,
            r_try,
            protected_segs,
            ccw=ccw,
            max_corner_deg=max_corner_deg,
            arc_step_deg=arc_step_deg,
        )
        if res is not None:
            return res
    return ring


def _apply_fillet_to_shapes(
    shapes: list[dict], ports: list[dict], channel_height: float, fillet_radius: float | None
) -> list[dict]:
    if fillet_radius is None or fillet_radius <= 0:
        return shapes
    radius = float(fillet_radius)
    protected_segs = _collect_protected_port_segments(ports, channel_height)
    result: list[dict] = []
    for shape in shapes:
        new_ext = _fillet_ring(shape["exterior"], radius, protected_segs, ccw=True)
        new_holes = [
            _fillet_ring(h, radius, [], ccw=False)
            for h in (shape.get("holes") or [])
        ]
        cand = Polygon(new_ext, new_holes)
        if cand.is_valid and cand.area > 0:
            result.append({"exterior": new_ext, "holes": new_holes})
        else:
            result.append(shape)
    return result


def _polygon_to_shape_dict(poly: Polygon) -> dict:
    exterior = _clean_outline(list(poly.exterior.coords)[:-1], ccw=True)
    holes: list[list[tuple[float, float]]] = []
    for ring in poly.interiors:
        ring_coords = list(ring.coords)[:-1]
        if len(ring_coords) >= 3 and Polygon(ring_coords).area > 1e-2:
            holes.append(_clean_outline(ring_coords, ccw=False))
    return {"exterior": exterior, "holes": holes}


def _extract_valid_polygons(geom, allow_holes: bool = False) -> list[Polygon]:
    if geom.is_empty:
        raise ValueError("Layout produced empty geometry; check pillar subtraction or element positions")
    if geom.geom_type == "Polygon":
        polys = [geom]
    elif geom.geom_type == "MultiPolygon":
        polys = list(geom.geoms)
    elif geom.geom_type == "GeometryCollection":
        polys = [g for g in geom.geoms if g.geom_type == "Polygon" and g.area > 1e-2]
    else:
        raise ValueError(f"Layout produced unsupported geometry type: {geom.geom_type}")
    if not polys:
        raise ValueError("Layout produced no valid fluid polygons")
    for p in polys:
        if not allow_holes and p.interiors:
            raise ValueError(
                "Layout formed an enclosed hole/loop; "
                "adjust channel waypoints, node spacing, or serpentine amplitude/cycles"
            )
        if not p.is_valid or p.area <= 0:
            raise ValueError("Layout produced an invalid polygon; check dimensions and spacing")
    polys.sort(key=lambda p: (round(p.bounds[1], 3), round(p.bounds[0], 3)))
    return polys


def _reservoir_polygon(
    px: float,
    py: float,
    nx: float,
    ny: float,
    width: float,
    diameter: float,
    step_deg: float = 5.0,
    include_overlap: bool = True,
) -> tuple[Polygon, tuple[float, float]]:
    """在端口外侧构造与通道角点精确衔接的圆形储液池多边形，避免吃掉通道有效长度。"""
    r = diameter / 2.0
    w2 = width / 2.0
    if r < w2 - 1e-9:
        raise ValueError(f"Port diameter ({diameter} um) must be >= channel width ({width} um)")

    norm_len = math.hypot(nx, ny)
    if norm_len < 1e-12:
        raise ValueError("Invalid port normal vector")
    nx, ny = nx / norm_len, ny / norm_len

    d_out = math.sqrt(max(0.0, r * r - w2 * w2))
    cx = px + nx * d_out
    cy = py + ny * d_out

    bx, by = -nx, -ny
    tx, ty = ny, -nx

    alpha = math.asin(min(1.0, w2 / r))
    sweep = 2.0 * math.pi - 2.0 * alpha
    steps = max(24, int(math.ceil(math.degrees(sweep) / step_deg)))

    p_left = (px + tx * w2, py + ty * w2)
    p_right = (px - tx * w2, py - ty * w2)

    arc_pts: list[tuple[float, float]] = []
    for i in range(1, steps):
        phi = alpha + sweep * (i / steps)
        cos_p = math.cos(phi)
        sin_p = math.sin(phi)
        arc_pts.append((
            cx + r * (cos_p * bx + sin_p * tx),
            cy + r * (cos_p * by + sin_p * ty),
        ))

    if include_overlap:
        overlap = min(0.25, width * 0.1)
        p_tip = (px + bx * overlap, py + by * overlap)
        poly = Polygon([p_tip, p_left, *arc_pts, p_right])
    else:
        poly = Polygon([p_left, *arc_pts, p_right])

    if not poly.is_valid or poly.area <= 0:
        raise ValueError("Failed to construct valid port reservoir polygon")
    return poly, (cx, cy)


def _attach_port_reservoirs(
    base_polys: list[Polygon],
    ports: list[dict],
    port_widths: list[float],
    port_diameters: list[float | None],
    channel_height: float,
    poly_entries: list[tuple[Polygon, int, str]] | None = None,
    port_owners: list[tuple[int, int, str]] | None = None,
) -> Polygon:
    all_polys = list(base_polys)
    port_checks: list[tuple[str, float, float | None, Polygon | None, Polygon]] = []

    for port, width, diameter in zip(ports, port_widths, port_diameters, strict=True):
        px, py = port["center_um"][0], port["center_um"][1]
        nx, ny = port["normal"][0], port["normal"][1]
        if diameter is None:
            port["port_diameter_um"] = None
            port["reservoir_center_um"] = None
            cap_poly, _ = _reservoir_polygon(
                px, py, nx, ny, width, width * 1.4, include_overlap=False
            )
            port_checks.append((port["name"], width, None, None, cap_poly))
            continue

        r_poly, (rcx, rcy) = _reservoir_polygon(
            px, py, nx, ny, width, diameter, include_overlap=True
        )
        cap_poly, _ = _reservoir_polygon(
            px, py, nx, ny, width, diameter, include_overlap=False
        )
        all_polys.append(r_poly)
        port["port_diameter_um"] = float(diameter)
        port["reservoir_center_um"] = [rcx, rcy, channel_height / 2]
        port_checks.append((port["name"], width, float(diameter), r_poly, cap_poly))

    # 1. 端口之间重叠与最小净距校验
    for i in range(len(port_checks)):
        name_a, w_a, d_a, r_a, cap_a = port_checks[i]
        for j in range(i + 1, len(port_checks)):
            name_b, w_b, d_b, r_b, cap_b = port_checks[j]
            if d_a is not None and d_b is not None and r_a is not None and r_b is not None:
                min_gap = max(0.5 * min(w_a, w_b), 0.15 * min(d_a, d_b))
                gap = r_a.distance(r_b)
                if r_a.intersects(r_b):
                    raise ValueError(
                        f"Port reservoirs '{name_a}' and '{name_b}' overlap (gap {gap:.1f} um < required {min_gap:.1f} um); "
                        "reduce port diameters or increase spacing/lengths"
                    )
                if gap < min_gap:
                    raise ValueError(
                        f"Port reservoirs '{name_a}' and '{name_b}' are too close "
                        f"(gap {gap:.1f} um < minimum {min_gap:.1f} um); "
                        "reduce port diameters, increase channel spacing, or adjust branch_angle_deg"
                    )
            else:
                if cap_a.intersects(cap_b):
                    raise ValueError(
                        f"Ports '{name_a}' and '{name_b}' are too close for fabrication/punching; "
                        "increase channel/branch lengths, move side_inlet to the opposite side, "
                        "or adjust branch_angle_deg"
                    )

    # 2. 模块化设计中，端口外侧占位区与非归属通道壁面的净距校验
    if poly_entries is not None and port_owners is not None:
        max_seg_idx = max((seg_i for _, seg_i, _ in poly_entries), default=0)
        for (name, width, diameter, _r_poly, cap_poly), (
            owner_poly_idx,
            owner_seg_idx,
            owner_role,
        ) in zip(port_checks, port_owners, strict=True):
            min_wall = (
                max(0.4 * width, 0.08 * diameter)
                if diameter is not None
                else 0.35 * width
            )
            for q_idx, (q_poly, q_seg, q_role) in enumerate(poly_entries):
                if owner_role != "main":
                    if q_idx == owner_poly_idx:
                        continue
                    immediate_serial = False
                else:
                    if q_seg == owner_seg_idx and q_role == "main":
                        continue
                    immediate_serial = (q_role == "main") and (
                        (owner_seg_idx == 0 and q_seg == 1)
                        or (owner_seg_idx == max_seg_idx and q_seg == max_seg_idx - 1)
                    )

                if immediate_serial:
                    if cap_poly.intersects(q_poly):
                        raise ValueError(
                            f"Port '{name}' collides with an adjacent channel; "
                            "increase leading/trailing straight length, adjust bend angle, or reduce port diameter"
                        )
                    continue

                gap = cap_poly.distance(q_poly)
                if gap < min_wall:
                    raise ValueError(
                        f"Port '{name}' is too close to an adjacent channel "
                        f"(clearance {gap:.1f} um < minimum {min_wall:.1f} um); "
                        "place side_inlet on the outer side, adjust branch_angle_deg (e.g. 110-135 deg), "
                        "add straight spacing, or reduce port diameter"
                    )

    merged = unary_union(all_polys)
    if merged.geom_type != "Polygon":
        raise ValueError(
            f"Layout split into {merged.geom_type} instead of a single connected flow domain; "
            "check segment alignment or use a classic template (straight/T_junction/Y_junction)"
        )
    if merged.interiors:
        raise ValueError(
            "Layout formed an enclosed hole/loop; "
            "adjust branch_angle_deg, arc angle/length, or serpentine spacing so channels and ports do not loop back"
        )
    if not merged.is_valid or merged.area <= 0:
        raise ValueError("Layout produced an invalid polygon; check dimensions, spacing, and radii")
    return merged


def _blocks_layout(design: Design) -> tuple[list[dict], list[dict]]:
    g = design.geometry
    h = g.channel_height
    elements = g.elements or []

    node_centers: dict[str, tuple[float, float]] = {}
    solid_node_polys: dict[str, Polygon] = {}
    pending_open_nodes: dict[str, tuple[float, float]] = {}
    node_connections: dict[str, list[tuple[tuple[float, float], float]]] = {}
    chamber_anchor_inward: dict[str, tuple[tuple[float, float], float]] = {}
    all_polys: list[Polygon] = []
    cut_polys: list[Polygon] = []
    unit_ports: list[dict] = []

    def register_solid_node(
        node_id: str,
        cx: float,
        cy: float,
        poly: Polygon,
        is_port: bool = False,
        port_diameter: float | None = None,
        area_um2: float | None = None,
    ):
        if node_id in node_centers:
            raise ValueError(f"Duplicate node id '{node_id}'")
        node_centers[node_id] = (cx, cy)
        solid_node_polys[node_id] = poly
        all_polys.append(poly)
        if is_port:
            unit_ports.append({
                "name": node_id,
                "center_um": [float(cx), float(cy), float(h / 2.0)],
                "normal": [0.0, 0.0, 1.0],
                "area_um2": float(area_um2 if area_um2 is not None else poly.area),
                "port_diameter_um": float(port_diameter) if port_diameter is not None else None,
                "reservoir_center_um": [float(cx), float(cy), float(h / 2.0)],
            })

    # 第一遍：展开节点、螺旋道、微柱阵、复合积木与线性阵列（全部支持 anchor_to 相对定位）
    for el in elements:
        if el.kind == "well":
            ox, oy = _resolve_origin(el, node_centers)
            poly = _circle_poly(ox, oy, el.diameter)
            register_solid_node(
                el.id,
                ox,
                oy,
                poly,
                is_port=el.is_port,
                port_diameter=el.diameter if el.is_port else None,
                area_um2=math.pi * (el.diameter / 2.0) ** 2,
            )
        elif el.kind == "chamber":
            ox, oy = _resolve_origin(el, node_centers)
            poly = _rounded_rect_poly(ox, oy, el.width, el.length, el.corner_radius, el.angle_deg)
            register_solid_node(el.id, ox, oy, poly, is_port=False, area_um2=el.width * el.length)
            for k, pt in _chamber_edge_anchors(el.id, ox, oy, el.width, el.length, el.angle_deg).items():
                node_centers.setdefault(k, pt)
            for k, info in _chamber_edge_inward(el.id, el.width, el.length, el.angle_deg).items():
                chamber_anchor_inward.setdefault(k, info)
        elif el.kind == "node":
            if el.id in node_centers:
                raise ValueError(f"Duplicate node id '{el.id}'")
            ox, oy = _resolve_origin(el, node_centers)
            if el.port_diameter is not None:
                poly = _circle_poly(ox, oy, el.port_diameter)
                register_solid_node(
                    el.id,
                    ox,
                    oy,
                    poly,
                    is_port=True,
                    port_diameter=el.port_diameter,
                    area_um2=math.pi * (el.port_diameter / 2.0) ** 2,
                )
            else:
                node_centers[el.id] = (ox, oy)
                if el.is_port:
                    pending_open_nodes[el.id] = (ox, oy)
        elif el.kind == "spiral":
            ox, oy = _resolve_origin(el, node_centers)
            poly, p_in, p_out, p_in_next, p_out_prev = _spiral_ribbon_poly(el, ox, oy)
            all_polys.append(poly)
            in_id = f"{el.id}_in"
            out_id = f"{el.id}_out"
            node_centers[in_id] = p_in
            node_centers[out_id] = p_out
            node_connections.setdefault(in_id, []).append((p_in_next, float(el.width)))
            node_connections.setdefault(out_id, []).append((p_out_prev, float(el.width)))
        elif el.kind == "pillar_array":
            ox, oy = _resolve_origin(el, node_centers)
            cut_polys.extend(_pillar_array_polys(el, ox, oy))
        elif el.kind == "bifurcation_tree":
            ox, oy = _resolve_origin(el, node_centers)
            t_polys, t_anchors, t_anchor_conns = _bifurcation_tree_polys(el, ox, oy)
            all_polys.extend(t_polys)
            node_centers.update(t_anchors)
            for k, conns in t_anchor_conns.items():
                node_connections.setdefault(k, []).extend(conns)
        elif el.kind == "gradient_tree":
            ox, oy = _resolve_origin(el, node_centers)
            g_polys, g_anchors, g_anchor_conns = _gradient_tree_polys(el, ox, oy)
            all_polys.extend(g_polys)
            node_centers.update(g_anchors)
            for k, conns in g_anchor_conns.items():
                node_connections.setdefault(k, []).extend(conns)
        elif el.kind == "linear_array":
            ox, oy = _resolve_origin(el, node_centers)
            t = el.template
            x_start = ox - ((el.count_x - 1) * el.pitch_x) / 2.0
            y_start = oy - ((el.count_y - 1) * el.pitch_y) / 2.0
            grid_ids: list[list[str]] = []
            for ix in range(el.count_x):
                col_ids: list[str] = []
                cx = x_start + ix * el.pitch_x
                for iy in range(el.count_y):
                    cy = y_start + iy * el.pitch_y
                    nid = f"{el.prefix}_{ix}_{iy}"
                    if t.kind == "well":
                        assert t.diameter is not None
                        poly = _circle_poly(cx, cy, t.diameter)
                        register_solid_node(
                            nid,
                            cx,
                            cy,
                            poly,
                            is_port=t.is_port,
                            port_diameter=t.diameter if t.is_port else None,
                            area_um2=math.pi * (t.diameter / 2.0) ** 2,
                        )
                    else:
                        assert t.width is not None and t.length is not None
                        poly = _rounded_rect_poly(cx, cy, t.width, t.length, t.corner_radius, t.angle_deg)
                        register_solid_node(nid, cx, cy, poly, is_port=False, area_um2=t.width * t.length)
                        for k, pt in _chamber_edge_anchors(nid, cx, cy, t.width, t.length, t.angle_deg).items():
                            node_centers.setdefault(k, pt)
                        for k, info in _chamber_edge_inward(nid, t.width, t.length, t.angle_deg).items():
                            chamber_anchor_inward.setdefault(k, info)
                    col_ids.append(nid)
                grid_ids.append(col_ids)

            if el.connect_x_width is not None and el.count_x > 1:
                for ix in range(el.count_x - 1):
                    for iy in range(el.count_y):
                        a_id, b_id = grid_ids[ix][iy], grid_ids[ix + 1][iy]
                        all_polys.append(_polyline_ribbon_poly([node_centers[a_id], node_centers[b_id]], el.connect_x_width))
            if el.connect_y_width is not None and el.count_y > 1:
                for ix in range(el.count_x):
                    for iy in range(el.count_y - 1):
                        a_id, b_id = grid_ids[ix][iy], grid_ids[ix][iy + 1]
                        all_polys.append(_polyline_ribbon_poly([node_centers[a_id], node_centers[b_id]], el.connect_y_width))

    # 校验所有宏观结构（gradient_tree / bifurcation_tree / spiral）的进出口锚点是否均已连接，防止悬空未接出口
    required_macro_anchors: list[str] = []
    for el in elements:
        if el.kind == "gradient_tree":
            for i in range(el.inlets):
                required_macro_anchors.append(f"{el.id}_in_{i}")
            for i in range(el.inlets + el.stages):
                required_macro_anchors.append(f"{el.id}_out_{i}")
        elif el.kind == "bifurcation_tree":
            required_macro_anchors.append(f"{el.id}_in")
            for i in range(2 ** el.levels):
                required_macro_anchors.append(f"{el.id}_leaf_{i}")
        elif el.kind == "spiral":
            required_macro_anchors.append(f"{el.id}_in")
            required_macro_anchors.append(f"{el.id}_out")
    if required_macro_anchors:
        wired_anchors: set[str] = set()
        for el in elements:
            if el.kind == "channel":
                wired_anchors.add(el.from_id)
                wired_anchors.add(el.to_id)
            elif el.kind in ("well", "node") and getattr(el, "anchor_to", None):
                if abs(float(getattr(el, "dx", 0.0) or 0.0)) < 1e-6 and abs(float(getattr(el, "dy", 0.0) or 0.0)) < 1e-6:
                    wired_anchors.add(el.anchor_to)
        unwired = [a for a in required_macro_anchors if a not in wired_anchors]
        if unwired:
            raise ValueError(
                f"Unwired macro-block anchor(s): {', '.join(unwired[:8])}. "
                "Every gradient_tree/bifurcation_tree/spiral inlet and outlet anchor MUST be connected via a channel or port well "
                "(note: a gradient_tree with `inlets` and `stages` has `inlets + stages` outlets: out_0..out_{N-1})."
            )

    # 校验实体节点（well / chamber / 带圆孔 node）之间的最小净壁厚
    node_items = list(solid_node_polys.items())
    for i in range(len(node_items)):
        id_a, poly_a = node_items[i]
        for j in range(i + 1, len(node_items)):
            id_b, poly_b = node_items[j]
            gap = poly_a.distance(poly_b)
            min_gap = max(20.0, min(100.0, 0.2 * min(math.sqrt(poly_a.area), math.sqrt(poly_b.area))))
            if gap < min_gap:
                raise ValueError(
                    f"Nodes '{id_a}' and '{id_b}' clearance is {gap:.1f} um (< minimum {min_gap:.1f} um); "
                    "increase spacing/pitch or reduce well diameter / chamber dimensions"
                )

    # 第二遍：生成显式 channel 连接器
    for el in elements:
        if el.kind != "channel":
            continue
        if el.from_id not in node_centers or el.to_id not in node_centers:
            raise ValueError(f"Channel references missing node '{el.from_id}' or '{el.to_id}'")
        p_start = node_centers[el.from_id]
        p_end = node_centers[el.to_id]
        pts = [p_start]
        if el.waypoints and el.style != "serpentine":
            pts.extend((wp.x, wp.y) for wp in el.waypoints)
        pts.append(p_end)

        w_start = el.width_start if el.style == "taper" and el.width_start is not None else el.width
        w_end = el.width_end if el.style == "taper" and el.width_end is not None else el.width
        p_next_from = p_end if el.style == "serpentine" else pts[1]
        p_prev_to = p_start if el.style == "serpentine" else pts[-2]
        node_connections.setdefault(el.from_id, []).append((p_next_from, w_start))
        node_connections.setdefault(el.to_id, []).append((p_prev_to, w_end))

        p_start_ext = (
            _extend_anchor_into_chamber(pts[0], p_next_from, w_start, chamber_anchor_inward[el.from_id])
            if el.from_id in chamber_anchor_inward
            else pts[0]
        )
        p_end_ext = (
            _extend_anchor_into_chamber(pts[-1], p_prev_to, w_end, chamber_anchor_inward[el.to_id])
            if el.to_id in chamber_anchor_inward
            else pts[-1]
        )

        if el.style == "straight":
            straight_pts = list(pts)
            straight_pts[0] = p_start_ext
            straight_pts[-1] = p_end_ext
            all_polys.append(_polyline_ribbon_poly(straight_pts, el.width))
        elif el.style == "taper":
            assert el.width_start is not None and el.width_end is not None
            total_segs = len(pts) - 1
            for s_i, ((x0, y0), (x1, y1)) in enumerate(zip(pts, pts[1:])):
                dx, dy = x1 - x0, y1 - y0
                seg_len = math.hypot(dx, dy)
                if seg_len <= 1e-6:
                    continue
                t0 = s_i / total_segs
                t1 = (s_i + 1) / total_segs
                w0 = el.width_start + (el.width_end - el.width_start) * t0
                w1 = el.width_start + (el.width_end - el.width_start) * t1
                heading = math.atan2(dy, dx)
                all_polys.append(
                    _local_poly(x0, y0, heading, [(0.0, -w0 / 2.0), (seg_len, -w1 / 2.0), (seg_len, w1 / 2.0), (0.0, w0 / 2.0)])
                )
            # 在渐变通道中间折点按局部插值宽度补齐过渡圆，避免拐弯外角露缝
            for s_i in range(1, len(pts) - 1):
                t_mid = s_i / total_segs
                w_mid = el.width_start + (el.width_end - el.width_start) * t_mid
                if w_mid > 1e-6:
                    all_polys.append(
                        _junction_circle_poly(
                            pts[s_i][0],
                            pts[s_i][1],
                            w_mid,
                            [(pts[s_i - 1], w_mid), (pts[s_i + 1], w_mid)],
                            segments=36,
                        )
                    )
            all_polys.append(_polyline_ribbon_poly(pts, min(el.width_start, el.width_end)))
            if p_start_ext != pts[0]:
                all_polys.append(_polyline_ribbon_poly([pts[0], p_start_ext], w_start))
            if p_end_ext != pts[-1]:
                all_polys.append(_polyline_ribbon_poly([pts[-1], p_end_ext], w_end))
        elif el.style == "serpentine":
            assert el.cycles is not None and el.amplitude is not None and el.pitch is not None
            all_polys.extend(
                _build_smooth_serpentine_polys(
                    p_start,
                    p_end,
                    el.width,
                    el.cycles,
                    el.amplitude,
                    el.pitch,
                    f"{el.from_id}->{el.to_id}",
                )
            )
            if p_start_ext != pts[0]:
                all_polys.append(_polyline_ribbon_poly([pts[0], p_start_ext], w_start))
            if p_end_ext != pts[-1]:
                all_polys.append(_polyline_ribbon_poly([pts[-1], p_end_ext], w_end))

    # 为无圆形储液池的开放端头 node 补齐端口元数据（自动计算端面朝向法向量）
    for nid, (cx, cy) in pending_open_nodes.items():
        conns = node_connections.get(nid, [])
        normal = [0.0, 0.0, 1.0]
        width_est = 100.0
        if conns:
            (ox, oy), width_est = conns[0]
            if len(conns) == 1:
                vx, vy = cx - ox, cy - oy
                vlen = math.hypot(vx, vy)
                if vlen > 1e-9:
                    normal = [vx / vlen, vy / vlen, 0.0]
        unit_ports.append({
            "name": nid,
            "center_um": [float(cx), float(cy), float(h / 2.0)],
            "normal": normal,
            "area_um2": float(width_est * h),
            "port_diameter_um": None,
            "reservoir_center_um": None,
        })

    if not all_polys:
        raise ValueError("Blocks layout produced no fluid geometry")

    # 为多条通道相交的普通节点补齐过渡圆（取最小连接宽度，既消除等宽折角缺口，又绝不超出细通道外壁）
    for nid, conns in node_connections.items():
        if nid in solid_node_polys or nid in chamber_anchor_inward or len(conns) < 2:
            continue
        cx, cy = node_centers[nid]
        min_w = min(w for _, w in conns)
        if min_w > 1e-6:
            all_polys.append(_junction_circle_poly(cx, cy, min_w, conns, segments=48))

    unit_merged = unary_union(all_polys)
    if cut_polys:
        obstacles = unary_union(cut_polys)
        unit_merged = unit_merged.difference(obstacles)
    unit_polys = _extract_valid_polygons(unit_merged, allow_holes=True)

    # 第三遍：若配置了 pattern，整组阵列复制为多组独立流道（保留每组内部镂空/闭环）
    final_polys: list[Polygon] = []
    final_ports: list[dict] = []
    if g.pattern is not None:
        pat = g.pattern
        if pat.count_x > 1:
            shifted_x = translate(unit_merged, xoff=pat.pitch_x, yoff=0.0)
            gap_x = unit_merged.distance(shifted_x)
            if gap_x < 50.0:
                raise ValueError(
                    f"Pattern copies along X collide or are too close (gap {gap_x:.1f} um < minimum 50.0 um); "
                    "increase pattern.pitch_x"
                )
        if pat.count_y > 1:
            shifted_y = translate(unit_merged, xoff=0.0, yoff=pat.pitch_y)
            gap_y = unit_merged.distance(shifted_y)
            if gap_y < 50.0:
                raise ValueError(
                    f"Pattern copies along Y collide or are too close (gap {gap_y:.1f} um < minimum 50.0 um); "
                    "increase pattern.pitch_y"
                )
        for iy in range(pat.count_y):
            for ix in range(pat.count_x):
                dx = ix * pat.pitch_x
                dy = iy * pat.pitch_y
                for p in unit_polys:
                    final_polys.append(translate(p, xoff=dx, yoff=dy))
                if pat.count_x > 1 and pat.count_y > 1:
                    suffix = f"_c{ix}_r{iy}"
                elif pat.count_y > 1:
                    suffix = f"_r{iy}"
                else:
                    suffix = f"_c{ix}"
                for port in unit_ports:
                    c = port["center_um"]
                    rc = port.get("reservoir_center_um")
                    final_ports.append({
                        **port,
                        "name": f"{port['name']}{suffix}",
                        "center_um": [c[0] + dx, c[1] + dy, c[2]],
                        "reservoir_center_um": [rc[0] + dx, rc[1] + dy, rc[2]] if rc is not None else None,
                    })
    else:
        final_polys = unit_polys
        final_ports = unit_ports

    merged_final = unary_union(final_polys)
    valid_final_polys = _extract_valid_polygons(merged_final, allow_holes=True)
    shapes = [_polygon_to_shape_dict(p) for p in valid_final_polys]
    return shapes, final_ports


def _arc_ribbon_points(
    x0: float,
    y0: float,
    heading: float,
    width: float,
    radius: float,
    angle_rad: float,
    step_deg: float = 3.0,
) -> tuple[list[tuple[float, float]], list[tuple[float, float]], tuple[float, float, float]]:
    w2 = width / 2.0
    if radius <= w2 + 1e-6:
        raise ValueError(
            f"Arc radius ({radius:.2f} um) must be > half channel width ({w2:.2f} um)"
        )
    steps = max(8, int(math.ceil(abs(math.degrees(angle_rad)) / step_deg)))

    if angle_rad > 0:
        cx = x0 - radius * math.sin(heading)
        cy = y0 + radius * math.cos(heading)
        phi0 = heading - math.pi / 2.0
        r_left = radius - w2
        r_right = radius + w2
    else:
        cx = x0 + radius * math.sin(heading)
        cy = y0 - radius * math.cos(heading)
        phi0 = heading + math.pi / 2.0
        r_left = radius + w2
        r_right = radius - w2

    phi1 = phi0 + angle_rad
    x1 = cx + radius * math.cos(phi1)
    y1 = cy + radius * math.sin(phi1)
    h1 = heading + angle_rad

    left_pts = [_local_to_global(x0, y0, heading, 0.0, w2)]
    right_pts = [_local_to_global(x0, y0, heading, 0.0, -w2)]
    for i in range(1, steps):
        phi = phi0 + angle_rad * (i / steps)
        cos_p = math.cos(phi)
        sin_p = math.sin(phi)
        left_pts.append((cx + r_left * cos_p, cy + r_left * sin_p))
        right_pts.append((cx + r_right * cos_p, cy + r_right * sin_p))
    left_pts.append(_local_to_global(x1, y1, h1, 0.0, w2))
    right_pts.append(_local_to_global(x1, y1, h1, 0.0, -w2))
    return left_pts, right_pts, (x1, y1, h1)


def _serpentine_rounded_polygon(
    x0: float,
    y0: float,
    heading: float,
    width: float,
    cycles: int,
    amplitude: float,
    pitch: float,
    flip_y: bool = False,
) -> tuple[Polygon, tuple[float, float, float]]:
    w2 = width / 2.0
    r = min(pitch / 4.0, amplitude / 2.0)
    if r <= w2 + 1e-6:
        raise ValueError(
            f"Rounded serpentine bend radius ({r:.2f} um) must be > half channel width ({w2:.2f} um); "
            "increase pitch (>= 2.4 * width) and amplitude (>= 1.4 * width)"
        )
    horiz_span = pitch / 2.0 - 2.0 * r
    vert_half = amplitude - 2.0 * r
    vert_full = 2.0 * (amplitude - r)
    s = -1.0 if flip_y else 1.0

    px, py, ph = x0, y0, heading
    left_pts = [_local_to_global(px, py, ph, 0.0, w2)]
    right_pts = [_local_to_global(px, py, ph, 0.0, -w2)]

    def add_straight(dist: float):
        nonlocal px, py
        if dist <= 1e-6:
            return
        px, py = _local_to_global(px, py, ph, dist, 0.0)
        left_pts.append(_local_to_global(px, py, ph, 0.0, w2))
        right_pts.append(_local_to_global(px, py, ph, 0.0, -w2))

    def add_arc(angle_rad: float):
        nonlocal px, py, ph
        lp, rp, (px, py, ph) = _arc_ribbon_points(px, py, ph, width, r, angle_rad, step_deg=5.0)
        left_pts.extend(lp[1:])
        right_pts.extend(rp[1:])

    add_arc(s * math.pi / 2.0)
    add_straight(vert_half)
    for i in range(cycles):
        if i > 0:
            add_straight(vert_full)
        add_arc(-s * math.pi / 2.0)
        add_straight(horiz_span)
        add_arc(-s * math.pi / 2.0)
        add_straight(vert_full)
        add_arc(s * math.pi / 2.0)
        add_straight(horiz_span)
        add_arc(s * math.pi / 2.0)
    add_straight(vert_half)
    add_arc(-s * math.pi / 2.0)

    total_dx = 2.0 * r + cycles * pitch
    end_x, end_y = _local_to_global(x0, y0, heading, total_dx, 0.0)
    left_pts[-1] = _local_to_global(end_x, end_y, heading, 0.0, w2)
    right_pts[-1] = _local_to_global(end_x, end_y, heading, 0.0, -w2)

    poly = Polygon(right_pts + list(reversed(left_pts)))
    return poly, (end_x, end_y, heading)


def _modular_layout(design: Design):
    g = design.geometry
    h = g.channel_height
    segs = g.segments or []
    x_cur, y_cur, heading = 0.0, 0.0, 0.0
    polys: list[Polygon] = []
    poly_entries: list[tuple[Polygon, int, str]] = []
    ports: list[dict] = []
    port_widths: list[float] = []
    port_diameters: list[float | None] = []
    port_owners: list[tuple[int, int, str]] = []
    last_main_poly_idx = 0

    def add_poly(poly: Polygon, seg_idx: int, role: str = "main") -> int:
        nonlocal last_main_poly_idx
        idx = len(polys)
        polys.append(poly)
        poly_entries.append((poly, seg_idx, role))
        if role == "main":
            last_main_poly_idx = idx
        return idx

    first = segs[0]
    first_w = first.width_start if first.kind == "taper" else first.width
    ports.append({
        "name": "inlet_1",
        "center_um": [0.0, 0.0, h / 2],
        "normal": [-1.0, 0.0, 0],
        "area_um2": first_w * h,
    })
    port_widths.append(first_w)
    port_diameters.append(g.inlet_port_diameter)
    port_owners.append((0, 0, "main"))

    side_idx = 2
    last_w = first_w

    for seg_idx, seg in enumerate(segs):
        curr_start_w = seg.width_start if seg.kind == "taper" else seg.width
        if polys and not math.isclose(last_w, curr_start_w, rel_tol=0.0, abs_tol=1e-6):
            narrow_w = min(last_w, curr_start_w)
            pen = min(0.05, 0.05 * narrow_w)
            nw2 = narrow_w / 2.0
            add_poly(
                _local_poly(x_cur, y_cur, heading, [
                    (-pen, -nw2), (pen, -nw2), (pen, nw2), (-pen, nw2),
                ]),
                seg_idx,
                "main",
            )

        if seg.kind == "straight":
            w2 = seg.width / 2.0
            add_poly(
                _local_poly(x_cur, y_cur, heading, [
                    (0.0, -w2), (seg.length, -w2), (seg.length, w2), (0.0, w2),
                ]),
                seg_idx,
                "main",
            )
            x_cur, y_cur = _local_to_global(x_cur, y_cur, heading, seg.length, 0.0)
            last_w = seg.width

        elif seg.kind == "taper":
            ws2, we2 = seg.width_start / 2.0, seg.width_end / 2.0
            add_poly(
                _local_poly(x_cur, y_cur, heading, [
                    (0.0, -ws2), (seg.length, -we2), (seg.length, we2), (0.0, ws2),
                ]),
                seg_idx,
                "main",
            )
            x_cur, y_cur = _local_to_global(x_cur, y_cur, heading, seg.length, 0.0)
            last_w = seg.width_end

        elif seg.kind == "arc":
            angle_rad = math.radians(seg.angle_deg)
            if abs(angle_rad) <= 1e-9:
                raise ValueError(f"Arc segment #{seg_idx} angle_deg must be non-zero")
            radius = seg.length / abs(angle_rad)
            if radius <= seg.width / 2.0 + 1e-3:
                raise ValueError(
                    f"Arc segment #{seg_idx} radius ({radius:.1f} um) is too tight for width ({seg.width:.1f} um); "
                    "increase arc length or reduce angle_deg"
                )
            left_pts, right_pts, (x_cur, y_cur, heading) = _arc_ribbon_points(
                x_cur, y_cur, heading, seg.width, radius, angle_rad, step_deg=3.0
            )
            add_poly(Polygon(right_pts + list(reversed(left_pts))), seg_idx, "main")
            last_w = seg.width

        elif seg.kind == "serpentine":
            if (seg.corner_style or "square") == "rounded":
                min_pitch = 2.4 * seg.width
                min_amp = 1.4 * seg.width
                if seg.pitch < min_pitch or seg.amplitude < min_amp:
                    raise ValueError(
                        f"Rounded serpentine segment #{seg_idx} requires pitch >= {min_pitch:.1f} um "
                        f"and amplitude >= {min_amp:.1f} um for width {seg.width:.1f} um"
                    )
                poly, (x_cur, y_cur, heading) = _serpentine_rounded_polygon(
                    x_cur, y_cur, heading, seg.width, seg.cycles, seg.amplitude, seg.pitch
                )
                add_poly(poly, seg_idx, "main")
            else:
                w2 = seg.width / 2.0
                amp = seg.amplitude
                half_p = seg.pitch / 2.0
                add_poly(
                    _local_poly(x_cur, y_cur, heading, [
                        (0.0, -w2), (w2, -w2), (w2, w2), (0.0, w2),
                    ]),
                    seg_idx,
                    "main",
                )
                xc = w2
                for _ in range(seg.cycles):
                    add_poly(
                        _local_poly(x_cur, y_cur, heading, [
                            (xc - w2, -w2), (xc + w2, -w2), (xc + w2, amp + w2), (xc - w2, amp + w2),
                        ]),
                        seg_idx,
                        "main",
                    )
                    add_poly(
                        _local_poly(x_cur, y_cur, heading, [
                            (xc - w2, amp - w2), (xc + half_p + w2, amp - w2),
                            (xc + half_p + w2, amp + w2), (xc - w2, amp + w2),
                        ]),
                        seg_idx,
                        "main",
                    )
                    xc += half_p
                    add_poly(
                        _local_poly(x_cur, y_cur, heading, [
                            (xc - w2, -amp - w2), (xc + w2, -amp - w2),
                            (xc + w2, amp + w2), (xc - w2, amp + w2),
                        ]),
                        seg_idx,
                        "main",
                    )
                    add_poly(
                        _local_poly(x_cur, y_cur, heading, [
                            (xc - w2, -amp - w2), (xc + half_p + w2, -amp - w2),
                            (xc + half_p + w2, -amp + w2), (xc - w2, -amp + w2),
                        ]),
                        seg_idx,
                        "main",
                    )
                    xc += half_p
                    add_poly(
                        _local_poly(x_cur, y_cur, heading, [
                            (xc - w2, -amp - w2), (xc + w2, -amp - w2), (xc + w2, w2), (xc - w2, w2),
                        ]),
                        seg_idx,
                        "main",
                    )
                x_cur, y_cur = _local_to_global(x_cur, y_cur, heading, xc + w2, 0.0)
            last_w = seg.width

        elif seg.kind == "side_inlet":
            w2 = seg.width / 2.0
            branch_angle = seg.branch_angle_deg if seg.branch_angle_deg is not None else 90.0
            theta = math.radians(branch_angle)
            sin_t = math.sin(theta)
            cos_t = math.cos(theta)
            s_outer = w2 * (1.0 + abs(cos_t)) / sin_t
            junction_len = 2.0 * s_outer
            jx = s_outer
            dist_end = s_outer + seg.branch_length

            add_poly(
                _local_poly(x_cur, y_cur, heading, [
                    (0.0, -w2), (junction_len, -w2), (junction_len, w2), (0.0, w2),
                ]),
                seg_idx,
                "main",
            )

            cos_h = math.cos(heading)
            sin_h = math.sin(heading)

            if seg.side in ("top", "both"):
                dx, dy = cos_t, sin_t
                tx, ty = -dy, dx
                d_top = (
                    seg.top_port_diameter
                    if seg.top_port_diameter is not None
                    else (seg.port_diameter if seg.port_diameter is not None else g.inlet_port_diameter)
                )
                branch_idx = add_poly(
                    _local_poly(x_cur, y_cur, heading, [
                        (jx - tx * w2, -ty * w2),
                        (jx + tx * w2, ty * w2),
                        (jx + dx * dist_end + tx * w2, dy * dist_end + ty * w2),
                        (jx + dx * dist_end - tx * w2, dy * dist_end - ty * w2),
                    ]),
                    seg_idx,
                    "branch_top",
                )
                px, py = _local_to_global(x_cur, y_cur, heading, jx + dx * dist_end, dy * dist_end)
                nx = dx * cos_h - dy * sin_h
                ny = dx * sin_h + dy * cos_h
                ports.append({
                    "name": f"inlet_{side_idx}",
                    "center_um": [px, py, h / 2],
                    "normal": [nx, ny, 0],
                    "area_um2": seg.width * h,
                })
                port_widths.append(seg.width)
                port_diameters.append(d_top)
                port_owners.append((branch_idx, seg_idx, "branch_top"))
                side_idx += 1

            if seg.side in ("bottom", "both"):
                dx, dy = cos_t, -sin_t
                tx, ty = -dy, dx
                d_bot = (
                    seg.bottom_port_diameter
                    if seg.bottom_port_diameter is not None
                    else (seg.port_diameter if seg.port_diameter is not None else g.inlet_port_diameter)
                )
                branch_idx = add_poly(
                    _local_poly(x_cur, y_cur, heading, [
                        (jx - tx * w2, -ty * w2),
                        (jx + tx * w2, ty * w2),
                        (jx + dx * dist_end + tx * w2, dy * dist_end + ty * w2),
                        (jx + dx * dist_end - tx * w2, dy * dist_end - ty * w2),
                    ]),
                    seg_idx,
                    "branch_bottom",
                )
                px, py = _local_to_global(x_cur, y_cur, heading, jx + dx * dist_end, dy * dist_end)
                nx = dx * cos_h - dy * sin_h
                ny = dx * sin_h + dy * cos_h
                ports.append({
                    "name": f"inlet_{side_idx}",
                    "center_um": [px, py, h / 2],
                    "normal": [nx, ny, 0],
                    "area_um2": seg.width * h,
                })
                port_widths.append(seg.width)
                port_diameters.append(d_bot)
                port_owners.append((branch_idx, seg_idx, "branch_bottom"))
                side_idx += 1

            x_cur, y_cur = _local_to_global(x_cur, y_cur, heading, junction_len, 0.0)
            last_w = seg.width

    ports.append({
        "name": "outlet",
        "center_um": [x_cur, y_cur, h / 2],
        "normal": [math.cos(heading), math.sin(heading), 0],
        "area_um2": last_w * h,
    })
    port_widths.append(last_w)
    port_diameters.append(g.outlet_port_diameter)
    port_owners.append((last_main_poly_idx, len(segs) - 1, "main"))

    merged = _attach_port_reservoirs(
        polys,
        ports,
        port_widths,
        port_diameters,
        h,
        poly_entries=poly_entries,
        port_owners=port_owners,
    )
    return _clean_outline(list(merged.exterior.coords)[:-1], ccw=True), ports


def layout_shapes(design: Design) -> tuple[list[dict], list[dict]]:
    fillet_r = getattr(design.geometry, "fillet_radius_um", None)
    if design.chip_type == "blocks":
        shapes, ports = _blocks_layout(design)
        return _apply_fillet_to_shapes(shapes, ports, design.geometry.channel_height, fillet_r), ports
    if design.chip_type == "modular":
        points, ports = _modular_layout(design)
        shapes = [{"exterior": points, "holes": []}]
        return _apply_fillet_to_shapes(shapes, ports, design.geometry.channel_height, fillet_r), ports

    g = design.geometry
    branch = design.chip_type != "straight"
    half_sqrt3 = math.sqrt(3) / 2
    branch_angle = g.branch_angle_deg if g.branch_angle_deg is not None else 90.0
    branch_dir = (0.0, 1.0) if math.isclose(branch_angle, 90.0, abs_tol=1e-6) else (
        math.cos(math.radians(branch_angle)),
        math.sin(math.radians(branch_angle)),
    )
    directions = {
        "straight": [(-1.0, 0.0), (1.0, 0.0)],
        "T_junction": [(-1.0, 0.0), branch_dir, (1.0, 0.0)],
        "Y_junction": [(-half_sqrt3, -0.5), (-half_sqrt3, 0.5), (1.0, 0.0)],
    }[design.chip_type]
    dimensions = [(g.continuous_channel_width, g.continuous_channel_length)]
    port_diameters: list[float | None] = [g.inlet_port_diameter]
    if branch:
        dimensions.append((g.dispersed_channel_width, g.dispersed_channel_length))
        port_diameters.append(
            g.dispersed_inlet_port_diameter
            if g.dispersed_inlet_port_diameter is not None
            else g.inlet_port_diameter
        )
    dimensions.append((g.outlet_width, g.outlet_length))
    port_diameters.append(g.outlet_port_diameter)

    ports = []
    port_widths = []
    arms = []
    for i, ((dx, dy), (width, length)) in enumerate(zip(directions, dimensions, strict=True)):
        name = "outlet" if i == len(dimensions) - 1 else f"inlet_{i + 1}"
        ports.append({
            "name": name,
            "center_um": [*_point(dx, dy, length, 0.0), g.channel_height / 2],
            "normal": [dx, dy, 0],
            "area_um2": width * g.channel_height,
        })
        port_widths.append(width)
        arms.append((dx, dy, width, length))

    arms.sort(key=lambda arm: math.atan2(arm[1], arm[0]))
    vertices = []
    count = len(arms)
    for i, (dx_a, dy_a, width_a, length_a) in enumerate(arms):
        vertices.append(_point(dx_a, dy_a, length_a, -width_a / 2))
        vertices.append(_point(dx_a, dy_a, length_a, width_a / 2))
        dx_b, dy_b, width_b, _ = arms[(i + 1) % count]
        cross = dx_a * dy_b - dy_a * dx_b
        if abs(cross) > 1e-12:
            vertices.append((
                (width_a * dx_b + width_b * dx_a) / (2 * cross),
                (width_a * dy_b + width_b * dy_a) / (2 * cross),
            ))
        elif not math.isclose(width_a, width_b, rel_tol=0.0, abs_tol=1e-6):
            angle = g.transition_angle_deg if g.transition_angle_deg is not None else 45.0
            half_run = 0.0 if math.isclose(angle, 90.0, abs_tol=1e-6) else (
                abs(width_a - width_b) / (4 * math.tan(math.radians(angle)))
            )
            vertices.append(_point(dx_a, dy_a, half_run, width_a / 2))
            vertices.append(_point(dx_b, dy_b, half_run, -width_b / 2))

    outline = Polygon(vertices)
    if outline.geom_type != "Polygon" or not outline.is_valid or outline.area <= 0 or outline.interiors:
        raise ValueError("Layout did not produce a single valid flow domain")

    merged = _attach_port_reservoirs([outline], ports, port_widths, port_diameters, g.channel_height)
    pts = _clean_outline(list(merged.exterior.coords)[:-1], ccw=True)
    shapes = [{"exterior": pts, "holes": []}]
    return _apply_fillet_to_shapes(shapes, ports, g.channel_height, fillet_r), ports


def layout_outlines(design: Design) -> tuple[list[list[tuple[float, float]]], list[dict]]:
    shapes, ports = layout_shapes(design)
    return [s["exterior"] for s in shapes], ports


def layout(design: Design):
    shapes, ports = layout_shapes(design)
    return shapes[0]["exterior"], ports


def preview(design: Design):
    shapes, ports = layout_shapes(design)
    outlines = [s["exterior"] for s in shapes]
    return {
        "unit": "um",
        "outline": outlines[0],
        "outlines": outlines,
        "shapes": shapes,
        "ports": ports,
    }


def generate(design: Design, target: Path):
    shapes, ports = layout_shapes(design)
    outlines = [s["exterior"] for s in shapes]
    target.mkdir(parents=True, exist_ok=True)

    doc = ezdxf.new("R2000")
    doc.header["$INSUNITS"] = 13  # 13 = micrometers (um)
    msp = doc.modelspace()

    all_xs: list[float] = []
    all_ys: list[float] = []
    for shape in shapes:
        ext_pts = [(float(x), float(y)) for x, y in shape["exterior"]]
        msp.add_lwpolyline(ext_pts, close=True, dxfattribs={"layer": "FLUID"})
        all_xs.extend(p[0] for p in ext_pts)
        all_ys.extend(p[1] for p in ext_pts)
        for hole in shape["holes"]:
            hole_pts = [(float(x), float(y)) for x, y in hole]
            msp.add_lwpolyline(hole_pts, close=True, dxfattribs={"layer": "HOLES"})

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
            },
        ),
    ]:
        (target / name).write_text(json.dumps(value, ensure_ascii=False, allow_nan=False), encoding="utf-8")