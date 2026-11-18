import json
import os
import subprocess
from pathlib import Path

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


def layout(design: Design):
    g = design.geometry
    branch = design.chip_type != "straight"
    directions = {
        "straight": [(-1, 0), (1, 0)],
        "T_junction": [(-1, 0), (0, 1), (1, 0)],
        "Y_junction": [(-0.866025403784, -0.5), (-0.866025403784, 0.5), (1, 0)],
    }[design.chip_type]
    dimensions = [(g.continuous_channel_width, g.continuous_channel_length)]
    if branch:
        dimensions.append((g.dispersed_channel_width, g.dispersed_channel_length))
    dimensions.append((g.outlet_width, g.outlet_length))
    overlap = max(g.continuous_channel_width, g.dispersed_channel_width or 0, g.outlet_width) / 2 if branch else 0
    arms, ports = [], []
    for i, ((dx, dy), (width, length)) in enumerate(zip(directions, dimensions, strict=True)):
        def point(distance, side):
            return (dx * distance - dy * side, dy * distance + dx * side)
        ends = [point(length, width / 2), point(length, -width / 2)]
        arms.append(Polygon([point(-overlap, -width / 2), *reversed(ends), point(-overlap, width / 2)]))
        name = "outlet" if i == len(dimensions) - 1 else f"inlet_{i + 1}"
        ports.append({"name": name, "center_um": [*point(length, 0), g.channel_height / 2],
                      "normal": [dx, dy, 0], "area_um2": width * g.channel_height})
    outline = unary_union(arms)
    if outline.geom_type != "Polygon" or not outline.is_valid or outline.interiors:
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
