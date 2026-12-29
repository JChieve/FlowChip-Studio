"""Read-only proposal review for the Pi runtime."""
import hashlib
import json
import re
from typing import Any, Literal

from backend.llm_client import tool

from backend.schema import Design

_EQUAL_LEAD_RE = re.compile(
    r"(?:进|入)[^\n。；;]{0,16}出[^\n。；;]{0,20}(?:相同|一样|等长|一致|对称)"
    r"|(?:相同|一样|等长|一致)(?:的)?(?:主干道|引出段|主流道|长度)"
    r"|主干道(?:长度)?(?:相同|一样|等长|一致)"
)


@tool
def submit_review(target: Literal["pass", "cad", "simulation", "user"], issue: str = "") -> str:
    """Return a review verdict and a concrete correction or clarification when required."""
    return target


def geometry_hash(design: dict) -> str:
    normalized = Design.model_validate({**design, "simulation": None}).model_dump(mode="json")
    data = json.dumps(normalized, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(data.encode()).hexdigest()


def check_geometry(
    spec: dict,
    geometry: dict,
    *,
    preview_data: dict[str, Any] | None = None,
    user_request: str = "",
) -> str | None:
    for key, field, label in (("channel_height_um", "channel_height", "通道高度"),
                              ("fillet_radius_um", "fillet_radius_um", "圆角半径")):
        expected = spec.get(key)
        raw_actual = geometry.get(field)
        actual = (raw_actual or 0) if field != "fillet_radius_um" else raw_actual
        if expected is not None and expected != actual:
            return f"{label}应为 {expected} μm，草稿为 {actual} μm。"

    if preview_data:
        ports = preview_data.get("ports") or []
        shapes = preview_data.get("shapes") or []
        inlets = [p for p in ports if "inlet" in str(p.get("name") or "").lower()]
        outlets = [p for p in ports if "outlet" in str(p.get("name") or "").lower()]

        # Deterministic Spec Assertions (10 ms zero-LLM verification)
        assertions = spec.get("assertions") if isinstance(spec.get("assertions"), dict) else {}
        if assertions:
            min_in = assertions.get("min_inlets")
            if isinstance(min_in, (int, float)) and len(inlets) < int(min_in):
                return f"规格断言要求至少 {int(min_in)} 个入口，但实测仅有 {len(inlets)} 个入口，请补齐 mark_inlet/attach_port。"
            min_out = assertions.get("min_outlets")
            if isinstance(min_out, (int, float)) and len(outlets) < int(min_out):
                return f"规格断言要求至少 {int(min_out)} 个出口，但实测仅有 {len(outlets)} 个出口，请补齐 mark_outlet/attach_port。"
            min_holes = assertions.get("min_hole_count")
            if isinstance(min_holes, (int, float)):
                fluid_holes = sum(len(s.get("holes") or []) for s in shapes if s.get("kind", "fluid") == "fluid")
                if fluid_holes < int(min_holes):
                    return f"规格断言要求流体域至少包含 {int(min_holes)} 处内孔/障碍物，但实测仅 {fluid_holes} 处，请检查是否遗漏阵列/障碍物。"
            exp_layers = assertions.get("expected_layers")
            if isinstance(exp_layers, (int, float)):
                fluid_layers = {str(s.get("layer") or "main") for s in shapes if s.get("kind", "fluid") in ("fluid", "membrane")}
                if len(fluid_layers) < int(exp_layers):
                    return f"规格断言要求至少 {int(exp_layers)} 个结构图层，但实测仅 {len(fluid_layers)} 层（{sorted(fluid_layers)}）。"

        if (
            len(inlets) == 1
            and len(outlets) == 1
            and inlets[0].get("lead_length_um")
            and outlets[0].get("lead_length_um")
        ):
            combined_req = f"{user_request}\n{spec.get('chip_summary') or ''}\n{spec.get('topology_notes') or ''}"
            want_equal = bool(assertions.get("equal_inlet_outlet_leads")) or bool(_EQUAL_LEAD_RE.search(combined_req))
            if want_equal:
                in_len = float(inlets[0]["lead_length_um"])
                out_len = float(outlets[0]["lead_length_um"])
                diff = abs(in_len - out_len)
                if diff > max(50.0, 0.15 * max(in_len, out_len)):
                    return (
                        f"用户明确要求进/出口主干道等长，但内核实测入口引出直段为 {in_len:.0f} μm、"
                        f"出口引出直段为 {out_len:.0f} μm（相差 {diff:.0f} μm）。"
                        "请用同一参数（如 l_main）配合 chip.attach_port 对称延伸进/出口直段净长。"
                    )
    return None


def check_simulation(spec: dict, simulation: dict) -> str | None:
    requested = spec.get("simulation_spec") or {}
    inlet_mode = requested.get("inlet_mode") or simulation.get("inlet_mode") or "flow_rate"
    fields = [
        "dimension",
        "density_kg_m3",
        "dynamic_viscosity_pa_s",
        "inlet_mode",
        "outlet_pressure_pa",
        "shallow_channel",
        "mesh_level",
    ]
    if inlet_mode == "pressure":
        fields.append("inlet_pressure_pa")
    else:
        fields.append("inlet_flow_ul_min")
    for field in fields:
        expected = requested.get(field)
        if expected is not None and simulation.get(field) != expected:
            return f"{field} 应为 {expected}，当前配置为 {simulation.get(field)}。"
    return None
