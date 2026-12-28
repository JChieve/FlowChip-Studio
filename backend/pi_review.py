"""Read-only proposal review for the Pi runtime."""
import hashlib
import json
from typing import Literal

from backend.llm_client import tool

from backend.schema import Design


@tool
def submit_review(target: Literal["pass", "cad", "simulation", "user"], issue: str = "") -> str:
    """Return a review verdict and a concrete correction or clarification when required."""
    return target


def geometry_hash(design: dict) -> str:
    normalized = Design.model_validate({**design, "simulation": None}).model_dump(mode="json")
    data = json.dumps(normalized, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(data.encode()).hexdigest()


def check_geometry(spec: dict, geometry: dict) -> str | None:
    for key, field, label in (("channel_height_um", "channel_height", "通道高度"),
                              ("fillet_radius_um", "fillet_radius_um", "圆角半径")):
        expected = spec.get(key)
        raw_actual = geometry.get(field)
        actual = (raw_actual or 0) if field != "fillet_radius_um" else raw_actual
        if expected is not None and expected != actual:
            return f"{label}应为 {expected} μm，草稿为 {actual} μm。"
    return None


def check_simulation(spec: dict, simulation: dict) -> str | None:
    requested = spec.get("simulation_spec") or {}
    for field in ("dimension", "density_kg_m3", "dynamic_viscosity_pa_s",
                  "inlet_flow_ul_min", "outlet_pressure_pa"):
        expected = requested.get(field)
        if expected is not None and simulation.get(field) != expected:
            return f"{field} 应为 {expected}，当前配置为 {simulation.get(field)}。"
    return None
