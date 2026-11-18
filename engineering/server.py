"""Internal MCP server; all job paths and operations are scoped by the service."""
import json

from mcp.server.fastmcp import FastMCP
from pydantic import BaseModel

from backend.schema import Design, ID
from backend.storage import db, root
from engineering.cad import export_freecad, freecad_artifacts, generate

mcp = FastMCP("flowchip-engineering")


class CadResult(BaseModel):
    geometry_id: ID
    ports: list[dict]


@mcp.tool()
def build_cad(job_id: ID) -> CadResult:
    """Generate CAD files, preview and port metadata from the approved version."""
    with db() as conn:
        row = conn.execute(
            "SELECT j.state, j.stage, v.parameters FROM jobs j JOIN versions v ON j.version_id=v.id WHERE j.id=?",
            (job_id,),
        ).fetchone()
    if not row or row["state"] != "running" or row["stage"] != "build_cad":
        raise ValueError("No active approved CAD job")
    directory = root() / "jobs" / job_id
    generate(Design.model_validate_json(row["parameters"]), directory)
    if freecad_artifacts():
        export_freecad(directory)
    return CadResult(
        geometry_id=job_id,
        ports=json.loads((directory / "ports.json").read_text("utf-8"))["ports"],
    )


if __name__ == "__main__":
    mcp.run(transport="stdio")
