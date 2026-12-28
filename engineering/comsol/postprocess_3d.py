"""COMSOL 3D sectionwise field parsing and streamline post-processing."""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any


def parse_comsol_sectionwise(text: str) -> dict[str, Any]:
    """Parse COMSOL sectionwise text export (% Coordinates, % Elements, % Data)."""
    coords: list[tuple[float, float, float]] = []
    elements: list[list[int]] = []
    data_cols: list[list[float]] = []
    section: str | None = None
    cur_data: list[float] | None = None

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("%"):
            header = line[1:].strip().lower()
            if header.startswith("coordinates"):
                section = "coords"
                cur_data = None
            elif header.startswith("elements"):
                section = "elements"
                cur_data = None
            elif header.startswith("data"):
                section = "data"
                cur_data = []
                data_cols.append(cur_data)
            continue

        parts = line.split()
        if section == "coords":
            if len(parts) >= 3:
                coords.append((float(parts[0]), float(parts[1]), float(parts[2])))
            elif len(parts) == 2:
                coords.append((float(parts[0]), float(parts[1]), 0.0))
        elif section == "elements":
            idxs = [int(p) - 1 for p in parts]
            if len(idxs) >= 2:
                elements.append(idxs)
        elif section == "data" and cur_data is not None:
            for p in parts:
                try:
                    val = float(p)
                    cur_data.append(val if math.isfinite(val) else 0.0)
                except ValueError:
                    cur_data.append(0.0)

    return {"coords": coords, "elements": elements, "data": data_cols}


def chain_line_segments(
    coords: list[tuple[float, float, float]],
    segments: list[list[int]],
    values: list[float],
    default_z: float,
    max_lines: int = 40,
    max_points_per_line: int = 120,
    use_default_z: bool = False,
) -> list[list[list[float]]]:
    """Chain unordered 2-node line segments into ordered 3D streamlines [[x, y, z, vel], ...]."""
    if not coords or not segments:
        return []
    n_coords = len(coords)
    adj: dict[int, list[int]] = {}
    for seg in segments:
        if len(seg) < 2:
            continue
        a, b = seg[0], seg[1]
        if 0 <= a < n_coords and 0 <= b < n_coords and a != b:
            adj.setdefault(a, []).append(b)
            adj.setdefault(b, []).append(a)

    visited_edges: set[tuple[int, int]] = set()
    polylines: list[list[int]] = []

    def edge_key(u: int, v: int) -> tuple[int, int]:
        return (u, v) if u < v else (v, u)

    starts = [node for node, nbrs in adj.items() if len(nbrs) == 1]
    starts.extend(node for node in adj if len(adj[node]) != 1)

    for start in starts:
        for nxt in adj.get(start, ()):
            ek = edge_key(start, nxt)
            if ek in visited_edges:
                continue
            visited_edges.add(ek)
            chain = [start, nxt]
            curr = nxt
            while True:
                found = False
                for cand in adj.get(curr, ()):
                    ck = edge_key(curr, cand)
                    if ck not in visited_edges:
                        visited_edges.add(ck)
                        chain.append(cand)
                        curr = cand
                        found = True
                        break
                if not found:
                    break
            if len(chain) >= 2:
                polylines.append(chain)

    polylines.sort(key=len, reverse=True)
    result: list[list[list[float]]] = []
    for chain in polylines[:max_lines]:
        if len(chain) > max_points_per_line:
            step = (len(chain) - 1) / (max_points_per_line - 1)
            chain = [chain[round(i * step)] for i in range(max_points_per_line)]
        pts: list[list[float]] = []
        for idx in chain:
            x, y, z = coords[idx]
            zv = default_z if use_default_z else z
            vel = values[idx] if idx < len(values) else 0.0
            pts.append([round(x, 2), round(y, 2), round(zv, 2), round(vel, 6)])
        result.append(pts)
    return result


def build_sim_field_3d(job_dir: Path, parameters: dict[str, Any]) -> Path | None:
    """Convert raw COMSOL sectionwise exports into compact sim_field_3d.json."""
    field_path = job_dir / "field_raw.txt"
    stream_path = job_dir / "streamlines_raw.txt"
    if not field_path.is_file() and not stream_path.is_file():
        return None

    sim_cfg = parameters.get("simulation") or {}
    dimension = "3D" if str(sim_cfg.get("dimension", "2D")).upper() == "3D" else "2D"
    geom = parameters.get("geometry") or {}
    channel_height_um = float(geom.get("channel_height") or 50.0)
    mid_z = channel_height_um * 0.5

    positions: list[float] = []
    indices: list[int] = []
    velocity: list[float] = []
    pressure: list[float] = []
    min_xyz = [float("inf"), float("inf"), float("inf")]
    max_xyz = [float("-inf"), float("-inf"), float("-inf")]

    if field_path.is_file():
        parsed = parse_comsol_sectionwise(field_path.read_text("utf-8", errors="replace"))
        coords = parsed["coords"]
        elems = parsed["elements"]
        vel_col = parsed["data"][0] if len(parsed["data"]) >= 1 else []
        pres_col = parsed["data"][1] if len(parsed["data"]) >= 2 else []
        n_verts = len(coords)

        for i, (x, y, z) in enumerate(coords):
            zv = z if dimension == "3D" else mid_z
            positions.extend((round(x, 2), round(y, 2), round(zv, 2)))
            if x < min_xyz[0]:
                min_xyz[0] = x
            if y < min_xyz[1]:
                min_xyz[1] = y
            if zv < min_xyz[2]:
                min_xyz[2] = zv
            if x > max_xyz[0]:
                max_xyz[0] = x
            if y > max_xyz[1]:
                max_xyz[1] = y
            if zv > max_xyz[2]:
                max_xyz[2] = zv
            velocity.append(round(vel_col[i], 6) if i < len(vel_col) else 0.0)
            pressure.append(round(pres_col[i], 4) if i < len(pres_col) else 0.0)

        for el in elems:
            if len(el) == 3 and all(0 <= v < n_verts for v in el):
                indices.extend(el)
            elif len(el) == 4 and all(0 <= v < n_verts for v in el):
                indices.extend((el[0], el[1], el[2], el[0], el[2], el[3]))

    streamlines: list[list[list[float]]] = []
    if stream_path.is_file():
        raw_s = stream_path.read_text("utf-8", errors="replace")
        parsed_s = parse_comsol_sectionwise(raw_s)
        if parsed_s["elements"]:
            vel_s = parsed_s["data"][0] if parsed_s["data"] else []
            streamlines = chain_line_segments(
                parsed_s["coords"],
                parsed_s["elements"],
                vel_s,
                default_z=mid_z,
                use_default_z=(dimension != "3D"),
            )
        else:
            span_max = max(
                (max_xyz[0] - min_xyz[0]) if math.isfinite(min_xyz[0]) else 1000.0,
                (max_xyz[1] - min_xyz[1]) if math.isfinite(min_xyz[1]) else 1000.0,
                200.0,
            )
            max_jump_sq = max(span_max * 0.035, channel_height_um * 2.5, 140.0) ** 2
            cur_line: list[list[float]] = []

            def flush_line() -> None:
                nonlocal cur_line
                if len(cur_line) >= 3:
                    if len(cur_line) > 100:
                        step = (len(cur_line) - 1) / 99.0
                        cur_line = [cur_line[round(i * step)] for i in range(100)]
                    streamlines.append(cur_line)
                cur_line = []

            for raw_line in raw_s.splitlines():
                s = raw_line.strip()
                if not s or s.startswith("%"):
                    flush_line()
                    continue
                parts = s.split()
                try:
                    nums = [float(p) for p in parts]
                except ValueError:
                    continue
                if len(nums) >= 4 and dimension == "3D":
                    pt = [round(nums[0], 2), round(nums[1], 2), round(nums[2], 2), round(nums[3], 6)]
                elif len(nums) >= 3:
                    vel_val = nums[2] if dimension == "2D" else (nums[3] if len(nums) >= 4 else 0.0)
                    z_val = mid_z if dimension == "2D" else nums[2]
                    pt = [round(nums[0], 2), round(nums[1], 2), round(z_val, 2), round(vel_val, 6)]
                else:
                    continue
                if cur_line:
                    prev = cur_line[-1]
                    dx = pt[0] - prev[0]
                    dy = pt[1] - prev[1]
                    dz = pt[2] - prev[2]
                    if dx * dx + dy * dy + dz * dz > max_jump_sq:
                        flush_line()
                cur_line.append(pt)
            flush_line()
            streamlines = streamlines[:48]
        for line in streamlines:
            for pt in line:
                if pt[0] < min_xyz[0]:
                    min_xyz[0] = pt[0]
                if pt[1] < min_xyz[1]:
                    min_xyz[1] = pt[1]
                if pt[2] < min_xyz[2]:
                    min_xyz[2] = pt[2]
                if pt[0] > max_xyz[0]:
                    max_xyz[0] = pt[0]
                if pt[1] > max_xyz[1]:
                    max_xyz[1] = pt[1]
                if pt[2] > max_xyz[2]:
                    max_xyz[2] = pt[2]

    for tmp in (field_path, stream_path):
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass

    if not positions and not streamlines:
        return None

    if not math.isfinite(min_xyz[0]):
        min_xyz = [0.0, 0.0, 0.0]
        max_xyz = [1000.0, 1000.0, channel_height_um]

    all_vels = velocity or [pt[3] for line in streamlines for pt in line] or [0.0]
    vel_range = [min(all_vels), max(all_vels)]
    pres_range = [min(pressure), max(pressure)] if pressure else [0.0, 0.0]

    payload = {
        "version": 1,
        "dimension": dimension,
        "unit": "um",
        "channel_height_um": round(channel_height_um, 2),
        "bounds_um": {
            "min": [round(v, 2) for v in min_xyz],
            "max": [round(v, 2) for v in max_xyz],
        },
        "velocity_range_m_s": [round(vel_range[0], 6), round(vel_range[1], 6)],
        "pressure_range_pa": [round(pres_range[0], 4), round(pres_range[1], 4)],
        "mesh": {
            "positions": positions,
            "indices": indices,
            "velocity": velocity,
            "pressure": pressure,
        },
        "streamlines": streamlines,
    }
    out_path = job_dir / "sim_field_3d.json"
    out_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    return out_path
