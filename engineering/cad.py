import json
import math
import os
import subprocess
from pathlib import Path

from shapely.geometry import Polygon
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
    return (dx * distance - dy * side, dy * distance + dx * side)


def _modular_layout(design: Design):
    h = design.geometry.channel_height
    segs = design.geometry.segments or []
    x_cur = 0.0
    polys: list[Polygon] = []
    ports = []

    first = segs[0]
    first_w = first.width_start if first.kind == "taper" else first.width
    ports.append({
        "name": "inlet_1",
        "center_um": [0.0, 0.0, h / 2],
        "normal": [-1.0, 0.0, 0],
        "area_um2": first_w * h,
    })

    side_idx = 2
    last_w = first_w
    for seg in segs:
        if seg.kind == "straight":
            x1 = x_cur + seg.length
            w2 = seg.width / 2
            polys.append(Polygon([(x_cur, -w2), (x1, -w2), (x1, w2), (x_cur, w2)]))
            x_cur = x1
            last_w = seg.width
        elif seg.kind == "taper":
            x1 = x_cur + seg.length
            ws2, we2 = seg.width_start / 2, seg.width_end / 2
            polys.append(Polygon([(x_cur, -ws2), (x1, -we2), (x1, we2), (x_cur, ws2)]))
            x_cur = x1
            last_w = seg.width_end
        elif seg.kind == "serpentine":
            w2 = seg.width / 2
            amp = seg.amplitude
            half_p = seg.pitch / 2
            polys.append(Polygon([(x_cur, -w2), (x_cur + w2, -w2), (x_cur + w2, w2), (x_cur, w2)]))
            xc = x_cur + w2
            for _ in range(seg.cycles):
                polys.append(Polygon([(xc - w2, -w2), (xc + w2, -w2), (xc + w2, amp + w2), (xc - w2, amp + w2)]))
                polys.append(Polygon([(xc - w2, amp - w2), (xc + half_p + w2, amp - w2), (xc + half_p + w2, amp + w2), (xc - w2, amp + w2)]))
                xc += half_p
                polys.append(Polygon([(xc - w2, -amp - w2), (xc + w2, -amp - w2), (xc + w2, amp + w2), (xc - w2, amp + w2)]))
                polys.append(Polygon([(xc - w2, -amp - w2), (xc + half_p + w2, -amp - w2), (xc + half_p + w2, -amp + w2), (xc - w2, -amp + w2)]))
                xc += half_p
                polys.append(Polygon([(xc - w2, -amp - w2), (xc + w2, -amp - w2), (xc + w2, w2), (xc - w2, w2)]))
            x_cur = xc + w2
            last_w = seg.width
        elif seg.kind == "side_inlet":
            w2 = seg.width / 2
            x1 = x_cur + seg.width
            x_mid = x_cur + w2
            polys.append(Polygon([(x_cur, -w2), (x1, -w2), (x1, w2), (x_cur, w2)]))
            if seg.side in ("top", "both"):
                y_top = w2 + seg.branch_length
                polys.append(Polygon([(x_cur, 0.0), (x1, 0.0), (x1, y_top), (x_cur, y_top)]))
                ports.append({
                    "name": f"inlet_{side_idx}",
                    "center_um": [x_mid, y_top, h / 2],
                    "normal": [0.0, 1.0, 0],
                    "area_um2": seg.width * h,
                })
                side_idx += 1
            if seg.side in ("bottom", "both"):
                y_bot = -(w2 + seg.branch_length)
                polys.append(Polygon([(x_cur, y_bot), (x1, y_bot), (x1, 0.0), (x_cur, 0.0)]))
                ports.append({
                    "name": f"inlet_{side_idx}",
                    "center_um": [x_mid, y_bot, h / 2],
                    "normal": [0.0, -1.0, 0],
                    "area_um2": seg.width * h,
                })
                side_idx += 1
            x_cur = x1
            last_w = seg.width

    ports.append({
        "name": "outlet",
        "center_um": [x_cur, 0.0, h / 2],
        "normal": [1.0, 0.0, 0],
        "area_um2": last_w * h,
    })

    merged = unary_union(polys)
    if merged.geom_type != "Polygon" or not merged.is_valid or merged.area <= 0 or merged.interiors:
        raise ValueError("Modular layout did not produce a single valid flow domain")
    return list(merged.exterior.coords)[:-1], ports


def layout(design: Design):
    if design.chip_type == "modular":
        return _modular_layout(design)
    g = design.geometry
    branch = design.chip_type != "straight"
    half_sqrt3 = math.sqrt(3) / 2
    directions = {
        "straight": [(-1.0, 0.0), (1.0, 0.0)],
        "T_junction": [(-1.0, 0.0), (0.0, 1.0), (1.0, 0.0)],
        "Y_junction": [(-half_sqrt3, -0.5), (-half_sqrt3, 0.5), (1.0, 0.0)],
    }[design.chip_type]
    dimensions = [(g.continuous_channel_width, g.continuous_channel_length)]
    if branch:
        dimensions.append((g.dispersed_channel_width, g.dispersed_channel_length))
    dimensions.append((g.outlet_width, g.outlet_length))

    ports = []
    arms = []
    for i, ((dx, dy), (width, length)) in enumerate(zip(directions, dimensions, strict=True)):
        name = "outlet" if i == len(dimensions) - 1 else f"inlet_{i + 1}"
        ports.append({
            "name": name,
            "center_um": [*_point(dx, dy, length, 0.0), g.channel_height / 2],
            "normal": [dx, dy, 0],
            "area_um2": width * g.channel_height,
        })
        arms.append((dx, dy, width, length))

    # 按逆时针方向排序各通道臂，依次连接端口边与相邻壁面的精确交点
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
            vertices.append(_point(dx_a, dy_a, 0.0, width_a / 2))
            vertices.append(_point(dx_b, dy_b, 0.0, -width_b / 2))

    outline = Polygon(vertices)
    if outline.geom_type != "Polygon" or not outline.is_valid or outline.area <= 0 or outline.interiors:
        raise ValueError("Layout did not produce a single valid flow domain")
    return list(outline.exterior.coords)[:-1], ports


def preview(design: Design):
    points, ports = layout(design)
    return {"unit": "um", "outline": points, "ports": ports}


def generate(design: Design, target: Path):
    points, ports = layout(design)
    target.mkdir(parents=True, exist_ok=True)
    # AC1015 uses INSUNITS=13 for micrometers.
    dxf = ["0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1015",
           "9", "$INSUNITS", "70", "13", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES",
           "0", "LWPOLYLINE", "100", "AcDbEntity", "8", "0", "100", "AcDbPolyline",
           "90", str(len(points)), "70", "1"]
    for x, y in points:
        dxf.extend(["10", f"{x:.9f}", "20", f"{y:.9f}"])
    dxf.extend(["0", "ENDSEC", "0", "EOF"])
    (target / "geometry.dxf").write_text("\n".join(dxf) + "\n", encoding="ascii")
    for name, value in [
        ("parameters.json", design.model_dump(mode="json")),
        ("ports.json", {"unit": "um", "ports": ports}),
        ("preview.json", {"unit": "um", "outline": points, "ports": ports}),
    ]:
        (target / name).write_text(json.dumps(value, ensure_ascii=False, allow_nan=False), encoding="utf-8")