"""Run with the Python interpreter from the FreeCAD installation."""
import FreeCAD as app
import Part
import json
import math
import sys
from pathlib import Path


def _signed_area(pts: list[tuple[float, float]]) -> float:
    area2 = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        area2 += x1 * y2 - x2 * y1
    return 0.5 * area2


def _simplify_collinear(
    pts: list[tuple[float, float]], tol_um: float = 0.002
) -> list[tuple[float, float]]:
    if len(pts) <= 3:
        return pts
    result: list[tuple[float, float]] = []
    n = len(pts)
    for i in range(n):
        prev_pt = result[-1] if result else pts[(i - 1) % n]
        curr_pt = pts[i]
        next_pt = pts[(i + 1) % n]
        vx, vy = next_pt[0] - prev_pt[0], next_pt[1] - prev_pt[1]
        seg_len2 = vx * vx + vy * vy
        if seg_len2 <= 1e-18:
            continue
        wx, wy = curr_pt[0] - prev_pt[0], curr_pt[1] - prev_pt[1]
        dot = wx * vx + wy * vy
        if 0.0 < dot < seg_len2:
            cross = abs(wx * vy - wy * vx)
            if cross <= tol_um * math.sqrt(seg_len2):
                continue
        result.append(curr_pt)
    return result if len(result) >= 3 else pts


def _clean_ring(
    points: list[list[float]], min_edge_um: float = 0.01, ccw: bool = True
) -> list[tuple[float, float]]:
    # 过滤小于 0.01 um (1e-5 mm) 的极短微边，避开 OpenCASCADE 1e-7 mm 点重合容差边界
    cleaned: list[tuple[float, float]] = []
    for x, y in points:
        fx, fy = float(x), float(y)
        if not cleaned or math.hypot(fx - cleaned[-1][0], fy - cleaned[-1][1]) >= min_edge_um:
            cleaned.append((fx, fy))
    while (
        len(cleaned) > 2
        and math.hypot(cleaned[0][0] - cleaned[-1][0], cleaned[0][1] - cleaned[-1][1]) < min_edge_um
    ):
        cleaned.pop()
    cleaned = _simplify_collinear(cleaned)
    if len(cleaned) < 3:
        raise ValueError("Ring has fewer than 3 distinct vertices for FreeCAD extrusion")
    area = _signed_area(cleaned)
    if (ccw and area < 0) or ((not ccw) and area > 0):
        cleaned.reverse()
    return cleaned


def _make_wire(ring_um: list[tuple[float, float]]):
    verts = [app.Vector(x / 1000.0, y / 1000.0, 0.0) for x, y in ring_um]
    return Part.makePolygon([*verts, verts[0]])


def _build_face_with_holes(outer_ring: list[tuple[float, float]], hole_rings: list[list[tuple[float, float]]]):
    outer_wire = _make_wire(outer_ring)
    if not hole_rings:
        return Part.Face(outer_wire)

    outer_area_mm2 = abs(_signed_area(outer_ring)) / 1_000_000.0
    holes_area_mm2 = sum(abs(_signed_area(h)) for h in hole_rings) / 1_000_000.0
    expected_area = max(0.0, outer_area_mm2 - holes_area_mm2)

    hole_wires = [_make_wire(h) for h in hole_rings]

    # 优先使用 Bullseye FaceMaker 一次性构面（微柱数量多时速度快）
    if hasattr(Part, "makeFace"):
        try:
            face = Part.makeFace([outer_wire, *hole_wires], "Part::FaceMakerBullseye")
            if face.isValid() and math.isclose(face.Area, expected_area, rel_tol=1e-4, abs_tol=1e-6):
                return face
        except Exception:
            pass

    # 次选：外 CCW + 内 CW 线框构面
    try:
        face = Part.Face([outer_wire, *hole_wires])
        if face.isValid() and math.isclose(face.Area, expected_area, rel_tol=1e-4, abs_tol=1e-6):
            return face
    except Exception:
        pass

    # 兜底：二维布尔差集（兼容所有 OpenCASCADE 版本）
    outer_face = Part.Face(outer_wire)
    hole_faces = [Part.Face(hw) for hw in hole_wires]
    cut_target = hole_faces[0] if len(hole_faces) == 1 else Part.makeCompound(hole_faces)
    cut_shape = outer_face.cut(cut_target)
    if not cut_shape.Faces:
        raise ValueError("FreeCAD failed to construct face with interior holes")
    return cut_shape.Faces[0] if len(cut_shape.Faces) == 1 else Part.makeCompound(cut_shape.Faces)


def export(directory: Path):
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
    height_mm = parameters["geometry"]["channel_height"] / 1000.0
    if height_mm <= 0:
        raise ValueError("channel_height must be positive")

    solids = []
    expected_volume = 0.0
    for idx, shape_item in enumerate(shapes):
        outer_ring = _clean_ring(shape_item["exterior"], ccw=True)
        hole_rings = [_clean_ring(h, ccw=False) for h in (shape_item.get("holes") or [])]
        face_or_comp = _build_face_with_holes(outer_ring, hole_rings)
        extruded = face_or_comp.extrude(app.Vector(0, 0, height_mm))
        if (
            not extruded.isValid()
            or not extruded.Solids
            or extruded.Volume <= 0
            or not math.isclose(extruded.Volume, face_or_comp.Area * height_mm, rel_tol=1e-5)
        ):
            raise ValueError(f"FreeCAD did not produce a valid flow-domain solid for shape #{idx + 1}")
        solids.extend(extruded.Solids)
        expected_volume += face_or_comp.Area * height_mm

    shape = solids[0] if len(solids) == 1 else Part.makeCompound(solids)
    if (
        not shape.isValid()
        or len(shape.Solids) != len(solids)
        or not math.isclose(shape.Volume, expected_volume, rel_tol=1e-5)
    ):
        raise ValueError("FreeCAD did not produce a valid multi-domain flow compound")

    doc = app.newDocument("FlowChip")
    try:
        obj = doc.addObject("Part::Feature", "FlowDomain")
        obj.Label = "Channel fluid domain"
        obj.Shape = shape
        doc.recompute()
        doc.saveAs(str(directory / "geometry.FCStd"))
        shape.exportStep(str(directory / "geometry.step"))
    finally:
        app.closeDocument(doc.Name)


if __name__ == "__main__":
    export(Path(sys.argv[1]))