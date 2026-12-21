"""COMSOL Simulation Planner Agent for FlowChip Studio v2.0.

Key v2.0 upgrades:
1. Deterministic fast-path: For unambiguous single-inlet water/PBS cases with explicit
   flow rate, attaches validated `Simulation` directly (0 extra LLM calls!).
2. Breakpoint preservation: When asking the user for missing flow/fluid parameters
   after `cad_agent` already built `draft_design`, saves `new_checkpoint` so the next
   turn resumes directly at `comsol_agent` without redrawing!
"""
from __future__ import annotations

import copy
import json
import logging
import re
from typing import Any, Callable

from pydantic import BaseModel, Field, ValidationError

from backend.agents.router_agent import ASK_CLARIFICATION_TOOL
from backend.agents.state import (
    RunState,
    format_clarification_reply,
    format_constraint_hint,
    invoke_llm,
    is_3d_sim_enabled,
)
from backend.llm import error_code
from backend.llm_client import LLMMessage, ToolDef
from backend.schema import Design, Simulation
from backend.storage import encode
from engineering.cad import preview as cad_preview

LOG = logging.getLogger("flowchip.agent.comsol")

_INLET_NAME_RE = re.compile(r"^(inlet|in_|\bin\b|input|feed|sample|sheath)", re.IGNORECASE)
_OUTLET_NAME_RE = re.compile(r"^(outlet|out_|\bout\b|output|waste|collect|drain)", re.IGNORECASE)
_WATER_FLUID_RE = re.compile(r"^(水|常温水|纯水|去离子水|water|pbs|buffer|水溶液|缓冲液|培养基)$", re.IGNORECASE)

_3D_SIM_BLOCKED_MSG = (
    "当前在线算力节点受硬件资源限制，暂仅开放 **2D 层流仿真**，暂不支持在线 3D 求解。\n\n"
    "你可以：\n"
    "- 直接回复「改用 2D 仿真」，快速验证流场分布与分流情况；\n"
    "- 或先确认生成 CAD，下载 3D STEP 模型文件到本地 COMSOL 进行 3D 求解。"
)


class ConfigureSimulationInput(BaseModel):
    simulation: Simulation
    summary_note: str = Field(description="简短中文说明流体物性、入口流量、出口压力与仿真维度")


CONFIGURE_SIM_TOOL = ToolDef.from_pydantic(
    "configure_simulation",
    "Validate and attach COMSOL simulation parameters to the current chip design for user confirmation.",
    ConfigureSimulationInput,
)


def _comsol_system_prompt() -> str:
    if is_3d_sim_enabled():
        dim_rule = (
            "2. Simulation dimension (`dimension`): Default to `'2D'` unless user requested `'3D'`. "
            "Mention selected dimension in `summary_note`."
        )
    else:
        dim_rule = (
            "2. Simulation dimension (`dimension`): Online 3D simulation is disabled. Always set `dimension='2D'`."
        )
    return f"""You are the COMSOL Simulation Planner Agent of FlowChip Studio v2.0.
You receive `base_design` (do NOT modify geometry), `geometry_ports` (real ports extracted by the CAD engine),
`design_spec`, `last_simulation_summary`, and `user_request`.

Rules:
1. Match `inlet_flow_ul_min` strictly to the actual inlet ports in `geometry_ports` (in order), and fill `inlet_port_names` / `outlet_port_names` using exact port names.
   If there are multiple inlets and user only gave a single total flow rate without clarifying split, call `ask_clarification`.
{dim_rule}
3. Fluid defaults: room-temperature water / PBS -> `density_kg_m3=1000.0`, `dynamic_viscosity_pa_s=0.001`, `outlet_pressure_pa=0.0`.
   If fluid or inlet flow rate is genuinely missing, call `ask_clarification`.
4. For patterned chips (`has_pattern=true`), set `single_unit_only=true` by default unless user asks for full-array simulation.
5. Never claim COMSOL has already finished running.
"""


def _inspect_geometry(design_dict: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    ports_info: list[dict[str, Any]] = []
    geom = design_dict.get("geometry") or {}
    summary: dict[str, Any] = {
        "chip_type": design_dict.get("chip_type"),
        "channel_height_um": geom.get("channel_height"),
        "has_pattern": bool(geom.get("pattern")),
    }
    try:
        clean_copy = copy.deepcopy(design_dict)
        clean_copy["simulation"] = None
        validated = Design.model_validate(clean_copy)
        prev = cad_preview(validated)
        if isinstance(prev, dict):
            ports_info = list(prev.get("ports") or [])
            shapes = prev.get("shapes") or []
            summary["shape_count"] = len(shapes) if shapes else (1 if prev.get("outline") else 0)
            summary["hole_count"] = sum(len(s.get("holes") or []) for s in shapes if isinstance(s, dict))
    except Exception as exc:
        LOG.warning("comsol_agent geometry inspection failed: %s", exc)
    return ports_info, summary


def _try_deterministic_sim(
    base_design: dict[str, Any],
    spec: dict[str, Any],
    ports_info: list[dict[str, Any]],
    geom_summary: dict[str, Any],
) -> tuple[Design, str] | None:
    """Fast-path: deterministically configure unambiguous simulations without an extra LLM call."""
    sim_spec = spec.get("simulation_spec")
    if not isinstance(sim_spec, dict):
        return None
    flows = sim_spec.get("inlet_flow_ul_min")
    if not isinstance(flows, list) or not flows:
        return None
    if geom_summary.get("has_pattern"):
        return None

    inlet_names = [str(p.get("name", "")) for p in ports_info if _INLET_NAME_RE.match(str(p.get("name", "")))]
    outlet_names = [str(p.get("name", "")) for p in ports_info if _OUTLET_NAME_RE.match(str(p.get("name", "")))]
    if not inlet_names or not outlet_names or len(inlet_names) != len(flows):
        return None

    density = sim_spec.get("density_kg_m3")
    viscosity = sim_spec.get("dynamic_viscosity_pa_s")
    fluid_name = str(sim_spec.get("fluid_name") or "").strip()
    if density is None or viscosity is None:
        if not fluid_name or _WATER_FLUID_RE.match(fluid_name):
            density = density or 1000.0
            viscosity = viscosity or 0.001
        else:
            return None

    dim = str(sim_spec.get("dimension") or "2D").upper()
    if dim == "3D" and not is_3d_sim_enabled():
        return None
    if dim not in ("2D", "3D"):
        dim = "2D"

    outlet_p = float(sim_spec.get("outlet_pressure_pa") or 0.0)
    try:
        sim_obj = Simulation.model_validate({
            "physics": "laminar_flow",
            "study_type": "stationary",
            "density_kg_m3": float(density),
            "dynamic_viscosity_pa_s": float(viscosity),
            "inlet_flow_ul_min": [float(v) for v in flows],
            "outlet_pressure_pa": outlet_p,
            "inlet_port_names": inlet_names,
            "outlet_port_names": outlet_names,
            "dimension": dim,
        })
        merged = copy.deepcopy(base_design)
        merged["simulation"] = sim_obj.model_dump(mode="json", exclude_none=True)
        final_design = Design.model_validate(merged)
    except Exception:
        return None

    flow_desc = "、".join(f"{n}={v:g} μL/min" for n, v in zip(inlet_names, flows))
    note = (
        f"仿真配置（{dim} 稳态层流）：流体 {fluid_name or '水/PBS'}（ρ={density:g} kg/m³，μ={viscosity:g} Pa·s），"
        f"入口流量 {flow_desc}，出口参考压力 {outlet_p:g} Pa。"
    )
    return final_design, note


def run_comsol_agent(state: RunState, get_model: Callable[..., Any]) -> RunState:
    base_design = copy.deepcopy(state.get("draft_design") or state.get("parent"))
    if not isinstance(base_design, dict):
        return {
            "answer": "当前还没有可仿真的芯片几何结构。请先描述芯片构型与尺寸生成 CAD，再配置 COMSOL 仿真。",
            "error_info": None,
        }

    spec = state.get("spec") or {}
    cad_summary = (state.get("cad_summary") or state.get("spec_steps") or "").strip()

    spec_dim = (spec.get("simulation_spec") or {}).get("dimension") if isinstance(spec, dict) else None
    if not is_3d_sim_enabled() and str(spec_dim or "").upper() == "3D":
        prefix = f"{cad_summary}\n\n---\n" if (state.get("draft_design") and cad_summary) else ""
        return {"answer": f"{prefix}{_3D_SIM_BLOCKED_MSG}"[:6000], "error_info": None}

    ports_info, geom_summary = _inspect_geometry(base_design)

    # Rule-first deterministic fast-path (saves 1 full LLM call!)
    fast_result = _try_deterministic_sim(base_design, spec, ports_info, geom_summary)
    if fast_result is not None:
        final_design, note = fast_result
        return _build_sim_proposal_state(state, final_design, cad_summary, note)

    available_port_names = {str(p.get("name", "")) for p in ports_info}
    inlet_ports = [p for p in ports_info if _INLET_NAME_RE.match(str(p.get("name", "")))]

    def _port_exists(raw_name: str) -> bool:
        if raw_name in available_port_names:
            return True
        return any(cand in available_port_names for cand in (f"{raw_name}_c0_r0", f"{raw_name}_r0", f"{raw_name}_c0"))

    llm = get_model(tier="fast").bind_tools([CONFIGURE_SIM_TOOL, ASK_CLARIFICATION_TOOL])
    messages: list[Any] = [
        LLMMessage(role="system", content=_comsol_system_prompt()),
        LLMMessage(
            role="user",
            content=encode({
                "user_request": state.get("message", ""),
                "design_spec": spec,
                "geometry_summary": geom_summary,
                "geometry_ports": ports_info,
                "last_simulation_summary": state.get("last_simulation_summary"),
                "base_design": base_design,
            }),
        ),
    ]

    last_validation_hint: str | None = None
    truncated_retried = False

    for _ in range(4):
        try:
            response = invoke_llm(llm, messages, "comsol")
        except Exception as exc:
            code = error_code(exc)
            LOG.error("comsol_agent LLM error: %s (%s: %s)", code, type(exc).__name__, exc)
            return {
                "error_info": {
                    "kind": "llm_error",
                    "stage": "COMSOL 仿真参数配置（COMSOL Agent）",
                    "code": code,
                    "last_validation_hint": last_validation_hint,
                }
            }

        tool_calls = getattr(response, "tool_calls", None) or []
        invalid_calls = getattr(response, "invalid_tool_calls", None) or []
        if not tool_calls:
            if invalid_calls:
                messages.append(LLMMessage(role="assistant", content="（上轮工具调用格式无效）"))
                messages.append(
                    LLMMessage(
                        role="user",
                        content=f"Invalid tool call JSON ({encode(invalid_calls)}). Call `configure_simulation` or `ask_clarification`.",
                    )
                )
                continue
            meta = getattr(response, "response_metadata", None) or {}
            finish_reason = str(meta.get("finish_reason") or meta.get("stop_reason") or "").strip()
            text = (getattr(response, "text", None) or getattr(response, "content", "") or "").strip()
            if finish_reason.lower() in {"length", "max_tokens"} and not truncated_retried:
                truncated_retried = True
                messages.append(LLMMessage(role="assistant", content=text or "（输出截断）"))
                messages.append(
                    LLMMessage(role="user", content="Reply was truncated. Call `configure_simulation` or `ask_clarification` concisely.")
                )
                continue
            if last_validation_hint:
                return {
                    "error_info": {
                        "kind": "validation",
                        "stage": "COMSOL 仿真参数校验（COMSOL Agent）",
                        "detail": last_validation_hint,
                    }
                }
            if text:
                prefix = f"{cad_summary}\n\n" if cad_summary else ""
                return {"answer": f"{prefix}{text}"[:6000], "error_info": None}
            return {
                "error_info": {
                    "kind": "llm_error",
                    "stage": "COMSOL 仿真参数配置（COMSOL Agent）",
                    "code": "MODEL_REQUEST_FAILED",
                }
            }

        messages.append(
            LLMMessage(role="assistant", content=getattr(response, "text", "") or "", tool_calls=tool_calls)
        )
        for call in tool_calls:
            args = call.get("args") if isinstance(call.get("args"), dict) else {}
            if call.get("name") == "ask_clarification":
                prefix = f"{cad_summary}\n\n" if (state.get("draft_design") and cad_summary) else ""
                reply = format_clarification_reply(getattr(response, "text", "") or "", args)
                # Preserve breakpoint checkpoint so next turn resumes directly at comsol_agent!
                checkpoint_payload = None
                if state.get("draft_design"):
                    checkpoint_payload = {
                        "awaiting_stage": "comsol",
                        "spec": spec,
                        "draft_design": base_design,
                        "cad_summary": cad_summary,
                    }
                return {
                    "answer": f"{prefix}{reply}"[:6000],
                    "new_checkpoint": checkpoint_payload,
                    "error_info": None,
                }

            if call.get("name") == "configure_simulation":
                try:
                    raw_sim = args.get("simulation") if "simulation" in args else args
                    if isinstance(raw_sim, str):
                        raw_sim = json.loads(raw_sim)
                    if isinstance(raw_sim, dict):
                        if not is_3d_sim_enabled() and str(raw_sim.get("dimension") or "").upper() == "3D":
                            prefix = f"{cad_summary}\n\n---\n" if (state.get("draft_design") and cad_summary) else ""
                            return {"answer": f"{prefix}{_3D_SIM_BLOCKED_MSG}"[:6000], "error_info": None}
                        if not raw_sim.get("dimension"):
                            raw_sim["dimension"] = (spec_dim if is_3d_sim_enabled() else None) or "2D"
                    sim_obj = Simulation.model_validate(raw_sim)
                    if available_port_names:
                        if sim_obj.inlet_port_names:
                            missing_in = [n for n in sim_obj.inlet_port_names if not _port_exists(n)]
                            if missing_in:
                                raise ValueError(f"Unknown inlet_port_names {missing_in}; available: {sorted(available_port_names)}")
                        if sim_obj.outlet_port_names:
                            missing_out = [n for n in sim_obj.outlet_port_names if not _port_exists(n)]
                            if missing_out:
                                raise ValueError(f"Unknown outlet_port_names {missing_out}; available: {sorted(available_port_names)}")
                    if sim_obj.inlet_port_names and len(sim_obj.inlet_port_names) != len(sim_obj.inlet_flow_ul_min):
                        raise ValueError("inlet_port_names count must match inlet_flow_ul_min count")
                    elif available_port_names and not sim_obj.inlet_port_names and not inlet_ports:
                        raise ValueError(f"Explicitly specify inlet_port_names and outlet_port_names from {sorted(available_port_names)}")
                    elif inlet_ports and not sim_obj.inlet_port_names and not sim_obj.single_unit_only and len(inlet_ports) != len(sim_obj.inlet_flow_ul_min):
                        raise ValueError(
                            f"Geometry has {len(inlet_ports)} inlet port(s), but inlet_flow_ul_min has {len(sim_obj.inlet_flow_ul_min)} value(s)."
                        )
                    merged = copy.deepcopy(base_design)
                    merged["simulation"] = sim_obj.model_dump(mode="json", exclude_none=True)
                    final_design = Design.model_validate(merged)
                except (ValidationError, json.JSONDecodeError, ValueError) as exc:
                    last_validation_hint = format_constraint_hint(exc)
                    result = f"COMSOL simulation configuration failed: {last_validation_hint}"
                else:
                    sim_note = str(args.get("summary_note") or getattr(response, "text", "") or "").strip()
                    return _build_sim_proposal_state(state, final_design, cad_summary, sim_note)
            else:
                result = "Unsupported tool; call `configure_simulation` or `ask_clarification`."
            messages.append(LLMMessage(role="tool", content=result, tool_call_id=call["id"]))

    return {
        "error_info": {
            "kind": "validation",
            "stage": "COMSOL 仿真参数校验（COMSOL Agent）",
            "detail": last_validation_hint or "COMSOL 仿真参数多次校验未通过，请确认入口流量、流体物性与出口压力。",
        }
    }


def _build_sim_proposal_state(state: RunState, final_design: Design, cad_summary: str, sim_note: str) -> RunState:
    sections: list[str] = []
    if state.get("draft_design") and cad_summary:
        sections.append(cad_summary)
    if sim_note:
        sections.append(sim_note)
    dim_label = getattr(final_design.simulation, "dimension", "2D") if final_design.simulation else "2D"
    footer = (
        f"已完成几何与 COMSOL {dim_label} 仿真参数配置，请核对后点击确认，后台将自动导出 CAD 并提交 COMSOL 求解。"
        if state.get("draft_design")
        else f"已基于当前芯片几何完成 COMSOL {dim_label} 仿真参数配置，请核对后点击确认提交后台求解。"
    )
    joined = "\n\n".join(sections)
    answer_text = f"{joined}\n\n---\n{footer}" if joined else footer
    return {
        "proposal": final_design.model_dump(mode="json"),
        "answer": answer_text[:6000],
        "new_checkpoint": None,
        "error_info": None,
    }
