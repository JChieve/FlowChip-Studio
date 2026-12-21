"""Dual-Track CAD Compiler Agent (Main Model Tier) for FlowChip Studio v2.0.

Track 1 (Declarative): `patch_blocks` / `propose_design` for standard/classic/modular/blocks chips.
Track 2 (Code-as-CAD): `propose_cad_script` using `MicrofluidicsKernel` in a restricted sandbox
for complex, curved, boolean, or innovative microfluidic geometries.

Every proposal is immediately verified by the deterministic `GeometryLinter` (0 LLM cost).
"""
from __future__ import annotations

import json
import logging
from typing import Any, Callable

from pydantic import ValidationError

from backend.agents.patterns.registry import build_pattern_context
from backend.agents.visual_critic import run_visual_critic
from backend.agents.state import (
    BlocksPatchInput,
    CadScriptInput,
    RunState,
    apply_blocks_patch,
    format_constraint_hint,
    invoke_llm,
    summarize_compiled_design,
    validate_design_with_linter,
)
from backend.llm import error_code
from backend.llm_client import LLMMessage, ToolDef
from backend.schema import Design
from backend.storage import encode

LOG = logging.getLogger("flowchip.agent.cad")

PROPOSE_DESIGN_TOOL = ToolDef.from_pydantic(
    "propose_design",
    "Validate a complete declarative CAD geometry design (`classic`, `modular`, or `blocks`).",
    Design,
    wrap_key="design",
)

PATCH_BLOCKS_TOOL = ToolDef.from_pydantic(
    "patch_blocks",
    "Incrementally patch an existing `blocks` confirmed_parent design without rewriting the whole JSON.",
    BlocksPatchInput,
    wrap_key="patch",
)

PROPOSE_CAD_SCRIPT_TOOL = ToolDef.from_pydantic(
    "propose_cad_script",
    "Propose a parametric Python modeling script using `MicrofluidicsKernel` for complex or novel microfluidic chips.",
    CadScriptInput,
    wrap_key="script",
)

_BASE_COMPILER_SYSTEM = """You are the CAD Compiler Agent of FlowChip Studio v2.0.
Your ONLY job is to compile and validate a **single-layer uniform-height** microfluidic chip geometry (all dimensions in um).
Always leave `simulation=null`; a downstream COMSOL Agent configures simulation separately if requested.

Tool selection rules:
1. PREFER `patch_blocks` whenever `confirmed_parent` exists with `chip_type="blocks"` AND the user is modifying or tweaking the current chip.
2. Use `propose_design` for standard `classic` (`straight`, `T_junction`, `Y_junction`), `modular`, or standard `blocks` layouts.
3. Use `propose_cad_script` when `preferred_mode="script"` OR when the geometry requires curves, polar arrays, Tesla valves, droplet traps, Voronoi/custom shapes, or complex boolean operations that are cleaner in Python `MicrofluidicsKernel`.

Core engineering rules:
- Use canonical external port IDs: `inlet_1`, `inlet_2`, ... (or `inlet`) and `outlet` / `outlet_1`, `outlet_2`, ...
- Ensure the entire fluid domain forms ONE connected region (unless `geometry.pattern` replicates independent parallel units).
- For repeated parallel units in `blocks`, define ONE unit and use `geometry.pattern` (`count_x`, `count_y`, `pitch_x`, `pitch_y`).
- If the deterministic Geometry Linter returns errors, fix the exact reported issues and retry immediately.
"""


def run_cad_agent(state: RunState, get_model: Callable[..., Any]) -> RunState:
    spec = state.get("spec") or {}
    effective_parent = None if spec.get("intent") == "new_design" else state.get("parent")
    steps_text = (state.get("spec_steps") or "").strip()
    can_patch = isinstance(effective_parent, dict) and effective_parent.get("chip_type") == "blocks"
    need_sim = bool(spec.get("request_simulation"))

    tools: list[ToolDef] = [PROPOSE_DESIGN_TOOL, PROPOSE_CAD_SCRIPT_TOOL]
    if can_patch:
        tools.insert(0, PATCH_BLOCKS_TOOL)

    pattern_ctx = build_pattern_context(spec.get("pattern_tags"), str(spec.get("preferred_mode") or "blocks"))
    system_prompt = f"{_BASE_COMPILER_SYSTEM}\n\n{pattern_ctx}".strip()

    llm = get_model(tier="main").bind_tools(tools)
    messages: list[Any] = [
        LLMMessage(role="system", content=system_prompt),
        LLMMessage(
            role="user",
            content=encode({
                "design_spec": spec,
                "drawing_steps": steps_text,
                "confirmed_parent": effective_parent,
                "last_simulation_summary": state.get("last_simulation_summary"),
            }),
        ),
    ]

    last_validation_hint: str | None = None
    truncated_retried = False
    visual_checked = False

    for _ in range(5):
        try:
            response = invoke_llm(llm, messages, "compiler")
        except Exception as exc:
            code = error_code(exc)
            LOG.error("cad_agent LLM error: %s (%s: %s)", code, type(exc).__name__, exc)
            return {
                "error_info": {
                    "kind": "llm_error",
                    "stage": "CAD 参数编译（CAD Agent）",
                    "code": code,
                    "last_validation_hint": last_validation_hint,
                }
            }

        tool_calls = getattr(response, "tool_calls", None) or []
        invalid_calls = getattr(response, "invalid_tool_calls", None) or []
        if not tool_calls:
            if invalid_calls:
                messages.append(LLMMessage(role="assistant", content="（上轮工具调用参数格式无效）"))
                messages.append(
                    LLMMessage(
                        role="user",
                        content=f"Invalid tool call JSON ({encode(invalid_calls)}). Call a valid CAD tool cleanly.",
                    )
                )
                continue
            meta = getattr(response, "response_metadata", None) or {}
            finish_reason = str(meta.get("finish_reason") or meta.get("stop_reason") or "").strip()
            text = (getattr(response, "text", None) or getattr(response, "content", "") or "").strip()
            if finish_reason.lower() in {"length", "max_tokens"}:
                if not truncated_retried:
                    truncated_retried = True
                    messages.append(LLMMessage(role="assistant", content=text or "（输出截断）"))
                    messages.append(
                        LLMMessage(
                            role="user",
                            content="Output was truncated. Use `geometry.pattern` or concise `propose_cad_script`, omit prose, and call the tool.",
                        )
                    )
                    continue
                return {
                    "error_info": {
                        "kind": "llm_error",
                        "stage": "CAD 参数编译（CAD Agent）",
                        "code": "MODEL_MAX_TOKENS",
                        "last_validation_hint": last_validation_hint,
                    }
                }
            if last_validation_hint:
                return {
                    "error_info": {
                        "kind": "validation",
                        "stage": "CAD 几何校验（CAD Agent）",
                        "detail": last_validation_hint,
                    }
                }
            if text:
                prefix = f"{steps_text}\n\n" if steps_text else ""
                return {"answer": f"{prefix}{text}"[:6000], "error_info": None}
            return {
                "error_info": {
                    "kind": "llm_error",
                    "stage": "CAD 参数编译（CAD Agent）",
                    "code": "MODEL_REQUEST_FAILED",
                    "detail": f"编译节点返回空内容（finish_reason={finish_reason or 'unknown'}）",
                }
            }

        messages.append(
            LLMMessage(role="assistant", content=getattr(response, "text", "") or "", tool_calls=tool_calls)
        )
        for call in tool_calls:
            name = call.get("name")
            args = call.get("args") if isinstance(call.get("args"), dict) else {}
            result = ""

            if name == "patch_blocks":
                if not can_patch or not effective_parent:
                    result = "No blocks confirmed_parent available; call `propose_design` instead."
                else:
                    try:
                        raw_patch = args.get("patch") if "patch" in args else args
                        if isinstance(raw_patch, str):
                            raw_patch = json.loads(raw_patch)
                        design = apply_blocks_patch(effective_parent, raw_patch)
                    except (ValidationError, json.JSONDecodeError, ValueError) as exc:
                        last_validation_hint = format_constraint_hint(exc)
                        result = f"Incremental patch failed: {last_validation_hint}"
                    else:
                        return _finalize_cad_output(design, steps_text, getattr(response, "text", "") or "", need_sim, is_patch=True)

            elif name == "propose_cad_script":
                try:
                    raw_script = args.get("script") if "script" in args else args
                    if isinstance(raw_script, str):
                        raw_script = json.loads(raw_script)
                    script_obj = CadScriptInput.model_validate(raw_script)
                    design = Design.model_validate({
                        "chip_type": "script",
                        "geometry": {
                            "unit": "um",
                            "channel_height": script_obj.channel_height,
                            "fillet_radius_um": script_obj.fillet_radius_um,
                            "script_code": script_obj.script_code,
                            "script_summary": script_obj.script_summary,
                        },
                        "simulation": None,
                    })
                    validate_design_with_linter(design)
                    if not visual_checked:
                        visual_checked = True
                        critique = run_visual_critic(design, str(spec.get("chip_summary") or ""), get_model)
                        if not critique.ok and critique.issue:
                            raise ValueError(f"Visual inspection defect: {critique.issue}")
                except (ValidationError, json.JSONDecodeError, ValueError, TimeoutError) as exc:
                    last_validation_hint = format_constraint_hint(exc)
                    result = (
                        f"CAD script Linter failed: {last_validation_hint}. "
                        "Fix the geometry, connectivity, or port declarations in `build(chip)` and call `propose_cad_script` again."
                    )
                else:
                    return _finalize_cad_output(design, steps_text or script_obj.script_summary, getattr(response, "text", "") or "", need_sim, is_patch=False)

            elif name == "propose_design":
                try:
                    raw = args.get("design") if "design" in args else args
                    if isinstance(raw, str):
                        raw = json.loads(raw)
                    if isinstance(raw, dict):
                        raw["simulation"] = None
                        geom = raw.get("geometry")
                        if isinstance(geom, dict):
                            spec_fillet = spec.get("fillet_radius_um")
                            if spec_fillet is not None:
                                geom["fillet_radius_um"] = None if float(spec_fillet) <= 0 else float(spec_fillet)
                            elif (
                                spec.get("intent") in ("modify_current", "param_tweak")
                                and isinstance(effective_parent, dict)
                            ):
                                parent_fillet = (effective_parent.get("geometry") or {}).get("fillet_radius_um")
                                if parent_fillet is not None and "fillet_radius_um" not in geom:
                                    geom["fillet_radius_um"] = parent_fillet
                    design = Design.model_validate(raw)
                    validate_design_with_linter(design)
                    if not visual_checked:
                        visual_checked = True
                        critique = run_visual_critic(design, str(spec.get("chip_summary") or ""), get_model)
                        if not critique.ok and critique.issue:
                            raise ValueError(f"Visual inspection defect: {critique.issue}")
                except (ValidationError, json.JSONDecodeError, ValueError) as exc:
                    last_validation_hint = format_constraint_hint(exc)
                    result = (
                        f"Geometry validation/Linter failed: {last_validation_hint}. "
                        "Adjust parameters and call `propose_design` again."
                    )
                else:
                    return _finalize_cad_output(design, steps_text, getattr(response, "text", "") or "", need_sim, is_patch=False)
            else:
                result = "Unsupported tool; call `patch_blocks`, `propose_design`, or `propose_cad_script`."

            messages.append(LLMMessage(role="tool", content=result, tool_call_id=call["id"]))

    return {
        "error_info": {
            "kind": "validation",
            "stage": "CAD 几何校验（CAD Agent）",
            "detail": last_validation_hint or "参数编译多次校验未通过，请确认各尺寸数值、间距与通道宽度（单位 μm）。",
        }
    }


def _finalize_cad_output(
    design: Design,
    steps_text: str,
    response_text: str,
    need_sim: bool,
    *,
    is_patch: bool,
) -> RunState:
    design_dict = design.model_dump(mode="json")
    actual_note = summarize_compiled_design(design_dict)
    body = steps_text or response_text.strip()
    if need_sim:
        return {
            "draft_design": design_dict,
            "cad_summary": f"{body}\n\n{actual_note}".strip(),
            "error_info": None,
        }
    suffix = (
        "已在当前设计基础上完成增量修改并校验通过，请核对后确认生成 CAD。"
        if is_patch
        else "已完成参数编译与几何自检，请核对后确认生成 CAD。"
    )
    answer_text = f"{body}\n\n---\n{actual_note}。{suffix}" if body else f"{actual_note}。{suffix}"
    return {
        "proposal": design_dict,
        "answer": answer_text[:6000],
        "error_info": None,
    }
