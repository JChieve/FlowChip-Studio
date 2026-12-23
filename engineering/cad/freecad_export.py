"""Run with the Python interpreter from the FreeCAD installation."""
import FreeCAD as app
import Part
import json
import math
import sys
import time
from pathlib import Path


def _log(msg: str) -> None:
    print(f"[freecad_export] {msg}", file=sys.stderr, flush=True)


def _signed_area(pts: list[tuple[float, float]]) -> float:
    area2 = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        area2 += x1 * y2 - x2 * y1
    return 0.5 * area2


def _rdp_open(pts: list[tuple[float, float]], tol_um: float) -> list[tuple[float, float]]:
    """非递归 Ramer-Douglas-Peucker 折线简化：严格保留尖角和平直端口边。"""
    n = len(pts)
    if n <= 2 or tol_um <= 0.0:
        return pts
    keep = [False] * n
    keep[0] = True
    keep[n - 1] = True
    stack = [(0, n - 1)]
    tol2 = tol_um * tol_um
    while stack:
        start, end = stack.pop()
        ax, ay = pts[start]
        bx, by = pts[end]
        vx, vy = bx - ax, by - ay
        seg_len2 = vx * vx + vy * vy
        max_d2 = -1.0
        max_idx = -1
        for i in range(start + 1, end):
            px, py = pts[i]
            if seg_len2 <= 1e-18:
                dx, dy = px - ax, py - ay
                d2 = dx * dx + dy * dy
            else:
                t = ((px - ax) * vx + (py - ay) * vy) / seg_len2
                if t <= 0.0:
                    dx, dy = px - ax, py - ay
                elif t >= 1.0:
                    dx, dy = px - bx, py - by
                else:
                    dx, dy = px - (ax + t * vx), py - (ay + t * vy)
                d2 = dx * dx + dy * dy
            if d2 > max_d2:
                max_d2 = d2
                max_idx = i
        if max_d2 > tol2 and max_idx != -1:
            keep[max_idx] = True
            stack.append((start, max_idx))
            stack.append((max_idx, end))
    return [pt for pt, k in zip(pts, keep) if k]


def _rdp_ring(pts: list[tuple[float, float]], tol_um: float) -> list[tuple[float, float]]:
    n = len(pts)
    if n <= 4 or tol_um <= 0.0:
        return pts
    x0, y0 = pts[0]
    far_idx = max(
        range(1, n),
        key=lambda i: (pts[i][0] - x0) ** 2 + (pts[i][1] - y0) ** 2,
    )
    part1 = _rdp_open(pts[: far_idx + 1], tol_um)
    part2 = _rdp_open([*pts[far_idx:], pts[0]], tol_um)
    merged = part1[:-1] + part2[:-1]
    return merged if len(merged) >= 3 else pts


def _clean_ring(
    points: list[list[float]],
    min_edge_um: float = 0.02,
    ccw: bool = True,
    max_vertices: int = 2000,
) -> list[tuple[float, float]]:
    # 过滤小于 0.02 um 的极短微边，避开 OpenCASCADE 1e-7 mm 点重合容差边界
    cleaned: list[tuple[float, float]] = []
    for x, y in points:
        fx, fy = float(x), float(y)
        if not math.isfinite(fx) or not math.isfinite(fy):
            continue
        if not cleaned or math.hypot(fx - cleaned[-1][0], fy - cleaned[-1][1]) >= min_edge_um:
            cleaned.append((fx, fy))
    while (
        len(cleaned) > 2
        and math.hypot(cleaned[0][0] - cleaned[-1][0], cleaned[0][1] - cleaned[-1][1]) < min_edge_um
    ):
        cleaned.pop()

    # 先用极小容差去除共线冗余点
    cleaned = _rdp_ring(cleaned, tol_um=0.02)

    # 若单环顶点依然密集（如大量倒角圆弧/蛇形曲线），按阶梯弦高容差做保形简化
    if len(cleaned) > max_vertices:
        for tol in (0.15, 0.35, 0.75, 1.5):
            candidate = _rdp_ring(cleaned, tol_um=tol)
            if len(candidate) >= 3 and abs(_signed_area(candidate)) > 1e-6:
                cleaned = candidate
            if len(cleaned) <= max_vertices:
                break

    if len(cleaned) < 3 or abs(_signed_area(cleaned)) < 1e-6:
        raise ValueError("Ring has fewer than 3 valid vertices for FreeCAD extrusion")
    area = _signed_area(cleaned)
    if (ccw and area < 0) or ((not ccw) and area > 0):
        cleaned.reverse()
    return cleaned


def _make_wire(ring_um: list[tuple[float, float]]):
    verts = [app.Vector(x / 1000.0, y / 1000.0, 0.0) for x, y in ring_um]
    return Part.makePolygon([*verts, verts[0]])


def _area_matches(actual: float, expected: float) -> bool:
    if expected <= 0.0:
        return actual > 0.0
    return math.isclose(actual, expected, rel_tol=2e-3, abs_tol=1e-5)


def _build_face_with_holes(
    outer_ring: list[tuple[float, float]],
    hole_rings: list[list[tuple[float, float]]],
):
    outer_wire = _make_wire(outer_ring)
    if not hole_rings:
        face = Part.Face(outer_wire)
        if face.Area <= 0:
            raise ValueError("FreeCAD failed to construct valid outer face")
        return face

    outer_area_mm2 = abs(_signed_area(outer_ring)) / 1_000_000.0
    holes_area_mm2 = sum(abs(_signed_area(h)) for h in hole_rings) / 1_000_000.0
    expected_area = max(0.0, outer_area_mm2 - holes_area_mm2)

    hole_wires = [_make_wire(h) for h in hole_rings]

    # 1. 优先使用 Bullseye FaceMaker 一次性构面（微柱数量多时速度快）
    if hasattr(Part, "makeFace"):
        try:
            face = Part.makeFace([outer_wire, *hole_wires], "Part::FaceMakerBullseye")
            if _area_matches(face.Area, expected_area):
                return face
        except Exception:
            pass

    # 2. 次选：外 CCW + 内 CW 线框构面
    try:
        face = Part.Face([outer_wire, *hole_wires])
        if _area_matches(face.Area, expected_area):
            return face
    except Exception:
        pass

    # 3. 兜底：二维布尔差集（兼容所有 OpenCASCADE 版本）
    outer_face = Part.Face(outer_wire)
    hole_faces = [Part.Face(hw) for hw in hole_wires]
    cut_target = hole_faces[0] if len(hole_faces) == 1 else Part.makeCompound(hole_faces)
    cut_shape = outer_face.cut(cut_target)
    if not cut_shape.Faces:
        raise ValueError("FreeCAD failed to construct face with interior holes")
    return cut_shape.Faces[0] if len(cut_shape.Faces) == 1 else Part.makeCompound(cut_shape.Faces)


def export(directory: Path):
    t0 = time.monotonic()
    preview_data = json.loads((directory / "preview.json").read_text("utf-8"))
    raw_shapes = preview_data.get("shapes")
    if isinstance(raw_shapes, list) and raw_shapes:
        shapes = raw_shapes
    else:
        raw_outlines = preview_data.get("outlines")
        if isinstance(raw_outlines, list) and raw_outlines:
            shapes = [{"exterior": pts, "holes": []} for pts in raw_outlines]
        elif preview_data.get("outline"):
            shapes = [{"exterior": preview_data["outline"], "holes": []}]
        else:
            raise ValueError("preview.json does not contain outline or shapes data")

    parameters = json.loads((directory / "parameters.json").read_text("utf-8"))
    height_mm = float(parameters["geometry"]["channel_height"]) / 1000.0
    if height_mm <= 0:
        raise ValueError("channel_height must be positive")

    solids = []
    expected_volume = 0.0
    for idx, shape_item in enumerate(shapes):
        kind = str(shape_item.get("kind") or "fluid").lower()
        if kind == "alignment":
            continue
        t_shape = time.monotonic()
        raw_outer = shape_item["exterior"]
        raw_holes = shape_item.get("holes") or []
        outer_ring = _clean_ring(raw_outer, ccw=True, max_vertices=2000)
        hole_rings = [_clean_ring(h, ccw=False, max_vertices=600) for h in raw_holes]
        _log(
            f"shape #{idx + 1}: outer {len(raw_outer)}->{len(outer_ring)} pts, "
            f"holes={len(hole_rings)} (clean={time.monotonic() - t_shape:.2f}s)"
        )

        t_face = time.monotonic()
        face_or_comp = _build_face_with_holes(outer_ring, hole_rings)
        _log(f"shape #{idx + 1}: face built in {time.monotonic() - t_face:.2f}s")

        z_bot_raw = shape_item.get("z_bottom")
        z_top_raw = shape_item.get("z_top")
        if z_bot_raw is not None and z_top_raw is not None:
            z_bot_mm = float(z_bot_raw) / 1000.0
            layer_h_mm = (float(z_top_raw) - float(z_bot_raw)) / 1000.0
            if layer_h_mm <= 0:
                continue
            if abs(z_bot_mm) > 1e-9:
                face_or_comp.translate(app.Vector(0, 0, z_bot_mm))
        else:
            layer_h_mm = height_mm

        t_ext = time.monotonic()
        extruded = face_or_comp.extrude(app.Vector(0, 0, layer_h_mm))
        expected_vol = face_or_comp.Area * layer_h_mm
        if (
            not extruded.Solids
            or extruded.Volume <= 0
            or not math.isclose(extruded.Volume, expected_vol, rel_tol=2e-3, abs_tol=1e-6)
        ):
            raise ValueError(f"FreeCAD did not produce a valid flow-domain solid for shape #{idx + 1}")
        _log(f"shape #{idx + 1}: extruded in {time.monotonic() - t_ext:.2f}s")

        solids.extend(extruded.Solids)
        expected_volume += expected_vol

    shape = solids[0] if len(solids) == 1 else Part.makeCompound(solids)
    if (
        len(shape.Solids) != len(solids)
        or not math.isclose(shape.Volume, expected_volume, rel_tol=2e-3, abs_tol=1e-6)
    ):
        raise ValueError("FreeCAD did not produce a valid multi-domain flow compound")

    doc = app.newDocument("FlowChip")
    try:
        obj = doc.addObject("Part::Feature", "FlowDomain")
        obj.Label = "Channel fluid domain"
        obj.Shape = shape
        doc.recompute()

        t_save = time.monotonic()
        doc.saveAs(str(directory / "geometry.FCStd"))
        _log(f"saved geometry.FCStd in {time.monotonic() - t_save:.2f}s")

        t_step = time.monotonic()
        shape.exportStep(str(directory / "geometry.step"))
        _log(f"exported geometry.step in {time.monotonic() - t_step:.2f}s (total={time.monotonic() - t0:.2f}s)")
    finally:
        app.closeDocument(doc.Name)


if __name__ == "__main__":
    export(Path(sys.argv[1]))