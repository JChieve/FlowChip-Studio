"""Run with the Python interpreter from the FreeCAD installation."""
import FreeCAD as app
import Part
import json
import math
import sys
from pathlib import Path


def export(directory: Path):

    points = json.loads((directory / "preview.json").read_text("utf-8"))["outline"]
    parameters = json.loads((directory / "parameters.json").read_text("utf-8"))
    height_mm = parameters["geometry"]["channel_height"] / 1000
    vertices = [app.Vector(x / 1000, y / 1000, 0) for x, y in points]
    face = Part.Face(Part.makePolygon([*vertices, vertices[0]]))
    solid = face.extrude(app.Vector(0, 0, height_mm))
    if (not solid.isValid() or len(solid.Solids) != 1 or solid.Volume <= 0
            or not math.isclose(solid.Volume, face.Area * height_mm, rel_tol=1e-7)):
        raise ValueError("FreeCAD did not produce a valid flow-domain solid")

    doc = app.newDocument("FlowChip")
    obj = doc.addObject("Part::Feature", "FlowDomain")
    obj.Label = "Channel fluid domain"
    obj.Shape = solid
    doc.recompute()
    doc.saveAs(str(directory / "geometry.FCStd"))
    solid.exportStep(str(directory / "geometry.step"))
    app.closeDocument(doc.Name)


if __name__ == "__main__":
    export(Path(sys.argv[1]))
