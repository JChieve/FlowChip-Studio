import json
import math
import os
import subprocess
from pathlib import Path

import ezdxf
from shapely.geometry import Polygon
from shapely.ops import unary_union

from backend.schema import Design


def freecad_artifacts():
    if os.getenv("FLOWCHIP_FREECAD_PYTHON"):
        return {"geometry.FCStd": "application/octet-stream", "geometry.step": "model/step"}
    return {}


def export_freecad(target: Path):
    python = Path(os.environ["FLOWCHIP_FREECAD_PYTHON"])
    if not python.is_absolute() or not python.is_file():
        raise ValueError("Configure an absolute FreeCAD Python executable")
    script = Path(__file__).with_name("freecad_export.py").resolve()
    env = {name: os.environ[name] for name in ("HOME", "PATH", "SYSTEMROOT") if name in os.environ}
    env["PYTHONPATH"] = str(python.parent.parent / "lib")
    subprocess.run([str(python), str(script), str(target.resolve())], cwd=target,
                   env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   check=True, timeout=40)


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
                if r_a.intersects(r_b):
                    raise ValueError(
                        f"Port reservoirs '{name_a}' and '{name_b}' overlap; "
                        "reduce port diameters or increase channel lengths"
                    )
                min_gap = max(0.5 * min(w_a, w_b), 0.15 * min(d_a, d_b))
                gap = r_a.distance(r_b)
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
            f"Layout split into {merged.geom_type} instead of a single connected channel; "
            "check segment alignment or use a classic template (straight/T_junction/Y_junction)"
        )
    if merged.interiors:
        raise ValueError(
            "Layout self-intersected and created an enclosed hole/loop; "
            "adjust branch_angle_deg, arc angle/length, or serpentine spacing so channels and ports do not loop back"
        )
    if not merged.is_valid or merged.area <= 0:
        raise ValueError("Layout produced an invalid polygon; check channel widths, lengths, and port diameters")
    return merged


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
) -> tuple[Polygon, tuple[float, float, float]]:
    w2 = width / 2.0
    r = min(pitch / 4.0, amplitude / 2.0)
    horiz_span = pitch / 2.0 - 2.0 * r
    vert_half = amplitude - 2.0 * r
    vert_full = 2.0 * (amplitude - r)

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

    add_arc(math.pi / 2.0)
    add_straight(vert_half)
    for i in range(cycles):
        if i > 0:
            add_straight(vert_full)
        add_arc(-math.pi / 2.0)
        add_straight(horiz_span)
        add_arc(-math.pi / 2.0)
        add_straight(vert_full)
        add_arc(math.pi / 2.0)
        add_straight(horiz_span)
        add_arc(math.pi / 2.0)
    add_straight(vert_half)
    add_arc(-math.pi / 2.0)

    total_dx = 2.0 * r + cycles * pitch
    end_x, end_y = _local_to_global(x0, y0, heading, total_dx, 0.0)
    left_pts[-1] = _local_to_global(end_x, end_y, heading, 0.0, w2)
    right_pts[-1] = _local_to_global(end_x, end_y, heading, 0.0, -w2)

    poly = Polygon(right_pts + list(reversed(left_pts)))
    return poly, (end_x, end_y, heading)


def _clean_outline(
    coords: list[tuple[float, float]], min_dist: float = 0.01
) -> list[tuple[float, float]]:
    """清理极短微边（默认 0.01 um = 1e-5 mm，安全避开 OpenCASCADE 1e-7 mm 容差）及直边冗余共线点。"""
    pts: list[tuple[float, float]] = []
    for x, y in coords:
        px, py = float(x), float(y)
        if not pts or math.hypot(px - pts[-1][0], py - pts[-1][1]) >= min_dist:
            pts.append((px, py))
    while len(pts) > 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < min_dist:
        pts.pop()
    if len(pts) < 3:
        return [(float(x), float(y)) for x, y in coords]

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
            return simplified
    return pts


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
            radius = seg.length / abs(angle_rad)
            left_pts, right_pts, (x_cur, y_cur, heading) = _arc_ribbon_points(
                x_cur, y_cur, heading, seg.width, radius, angle_rad, step_deg=3.0
            )
            add_poly(Polygon(right_pts + list(reversed(left_pts))), seg_idx, "main")
            last_w = seg.width

        elif seg.kind == "serpentine":
            if (seg.corner_style or "square") == "rounded":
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
            # 汇流区半长覆盖斜支路在主通道壁面上的投影，90° 时退化为 w/2（与原垂直汇流一致）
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
    return _clean_outline(list(merged.exterior.coords)[:-1]), ports


def layout(design: Design):
    if design.chip_type == "modular":
        return _modular_layout(design)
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
    return _clean_outline(list(merged.exterior.coords)[:-1]), ports


def preview(design: Design):
    points, ports = layout(design)
    return {"unit": "um", "outline": points, "ports": ports}


def generate(design: Design, target: Path):
    points, ports = layout(design)
    target.mkdir(parents=True, exist_ok=True)

    doc = ezdxf.new("R2000")
    doc.header["$INSUNITS"] = 13  # 13 = micrometers (um)
    msp = doc.modelspace()
    pts = [(float(x), float(y)) for x, y in points]
    msp.add_lwpolyline(pts, close=True, dxfattribs={"layer": "0"})

    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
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
        ("preview.json", {"unit": "um", "outline": points, "ports": ports}),
    ]:
        (target / name).write_text(json.dumps(value, ensure_ascii=False, allow_nan=False), encoding="utf-8")