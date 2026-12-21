"""Shared Agent state, Pydantic tool schemas, and deterministic patch/summary helpers."""
from __future__ import annotations

import copy
import json
import os
import time
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any, Callable, Literal, TypedDict

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from backend.llm import record_usage
from backend.schema import BlockElement, BlocksPattern, Design, Length
from backend.storage import encode
from engineering.cad import lint_design

_PARENT_SUMMARY_THRESHOLD = 12_000


def is_3d_sim_enabled() -> bool:
    # In Local Agent mode, 3D simulation is enabled by default unless explicitly disabled.
    raw = os.getenv("FLOWCHIP_ENABLE_3D_SIM")
    if raw is not None and raw.strip() != "":
        return raw.strip().lower() in {"1", "true", "yes", "on"}
    return os.getenv("FLOWCHIP_LOCAL_MODE", "").strip().lower() in {"1", "true", "yes", "on"}


_active_stream_cb: ContextVar[Callable[[str], None] | None] = ContextVar("flowchip_stream_cb", default=None)


@contextmanager
def use_stream_callback(cb: Callable[[str], None] | None):
    token = _active_stream_cb.set(cb)
    try:
        yield
    finally:
        _active_stream_cb.reset(token)


def invoke_llm(runnable: Any, messages: list[Any], stage: str) -> Any:
    t0 = time.monotonic()
    cb = _active_stream_cb.get() if stage in ("language", "analysis", "error_feedback") else None
    if cb is not None:
        try:
            response = runnable.invoke(messages, on_text_delta=cb)
        except TypeError:
            response = runnable.invoke(messages)
    else:
        response = runnable.invoke(messages)
    latency_ms = int((time.monotonic() - t0) * 1000)
    record_usage(response, stage=stage, latency_ms=latency_ms)
    return response


class ClarificationItem(BaseModel):
    id: str = Field(description="简短英文标识，如 channel_height 或 inlet_flow")
    label: str = Field(description="中文问题标题，如 通道高度 或 入口流量")
    options: list[str] = Field(default_factory=list, description="2到4个推荐选项")
    unit: str = Field(default="", description="单位提示，如 μm、μL/min 或 Pa")
    placeholder: str = Field(default="自定义输入", description="自定义输入框占位提示")


class AskClarificationInput(BaseModel):
    summary: str = Field(description="简短中文说明需要补充哪些参数或方案选择")
    questions: list[ClarificationItem] = Field(default_factory=list)


class SimulationSpec(BaseModel):
    physics: Literal["laminar_flow"] = "laminar_flow"
    dimension: Literal["2D", "3D"] | None = Field(default=None, description="仿真维度：2D（默认）或 3D")
    fluid_name: str = Field(default="", max_length=64, description="流体名称，如 水、PBS、培养基")
    density_kg_m3: float | None = Field(default=None, gt=0, le=25000)
    dynamic_viscosity_pa_s: float | None = Field(default=None, gt=0, le=1000)
    inlet_flow_ul_min: list[float] | None = Field(default=None, description="各入口流量列表（μL/min）")
    outlet_pressure_pa: float | None = Field(default=None, ge=-1e7, le=1e7)
    notes: str = Field(default="", max_length=300)


class DesignSpec(BaseModel):
    intent: Literal["new_design", "modify_current", "simulate_current", "param_tweak", "qa_only"] = "new_design"
    preferred_mode: Literal["blocks", "modular", "classic", "script"] = "blocks"
    pattern_tags: list[str] = Field(
        default_factory=list,
        description="微流控构型标签，如 gradient_tree / bifurcation_tree / pillar_dld / spiral / droplet / tesla / complex_script",
    )
    chip_summary: str = Field(min_length=1, max_length=300, description="芯片构型与核心用途简述")
    channel_height_um: float | None = Field(default=None, gt=0, le=200_000)
    fillet_radius_um: float | None = Field(default=None, ge=0.0, le=5000.0, allow_inf_nan=False)
    dimensions_um: dict[str, float | int | str | list[float]] = Field(default_factory=dict)
    topology_notes: list[str] = Field(default_factory=list)
    request_simulation: bool = False
    simulation_spec: SimulationSpec | None = None


class SubmitDesignSpecInput(BaseModel):
    summary_steps: str = Field(description="2–5 条简短中文要点概括本次实际要画的单层结构与尺寸")
    spec: DesignSpec


class BlockElementUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    target_id: str = Field(min_length=1, max_length=132)
    changes: dict[str, Any] = Field(min_length=1)


class BlocksPatchInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    channel_height: Length | None = None
    fillet_radius_um: float | None = Field(default=None, ge=0.0, le=5000.0, allow_inf_nan=False)
    clear_fillet: bool = False
    pattern: BlocksPattern | None = None
    clear_pattern: bool = False
    remove_ids: list[str] = Field(default_factory=list)
    update_elements: list[BlockElementUpdate] = Field(default_factory=list)
    add_elements: list[BlockElement] = Field(default_factory=list)


class CadScriptInput(BaseModel):
    """Code-as-CAD script proposal using MicrofluidicsKernel for complex/novel chips."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    channel_height: Length = Field(description="Uniform single-layer channel height in um")
    fillet_radius_um: float | None = Field(default=None, ge=0.0, le=5000.0, allow_inf_nan=False)
    script_summary: str = Field(min_length=1, max_length=400, description="Brief Chinese summary of the scripted geometry")
    script_code: str = Field(
        min_length=20,
        max_length=40_000,
        description="Python code defining `def build(chip: ChipBuilder): ...` using MicrofluidicsKernel",
    )


class RunState(TypedDict, total=False):
    message: str
    history: list[dict[str, Any]]
    parent: dict[str, Any] | None
    checkpoint: dict[str, Any] | None
    last_simulation_summary: dict[str, Any] | None
    spec: dict[str, Any] | None
    spec_steps: str
    draft_design: dict[str, Any] | None
    cad_summary: str
    error_info: dict[str, Any] | None
    answer: str
    proposal: dict[str, Any]
    new_checkpoint: dict[str, Any] | None


def element_key(el: dict[str, Any]) -> str:
    kind = el.get("kind")
    if kind == "linear_array":
        return str(el.get("prefix", ""))
    if kind == "channel":
        return f"{el.get('from_id', '')}->{el.get('to_id', '')}"
    return str(el.get("id", ""))


def summarize_parent_design(parent: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(parent, dict):
        return None
    if len(encode(parent)) <= _PARENT_SUMMARY_THRESHOLD:
        return parent
    geom = parent.get("geometry") or {}
    summary: dict[str, Any] = {
        "chip_type": parent.get("chip_type"),
        "channel_height_um": geom.get("channel_height"),
        "fillet_radius_um": geom.get("fillet_radius_um"),
        "has_simulation": bool(parent.get("simulation")),
        "_truncated": True,
    }
    if geom.get("pattern"):
        summary["pattern"] = geom.get("pattern")
    elements = geom.get("elements")
    if isinstance(elements, list):
        compact_els: list[dict[str, Any]] = []
        for el in elements[:60]:
            if not isinstance(el, dict):
                continue
            item: dict[str, Any] = {"kind": el.get("kind"), "key": element_key(el)}
            for field in (
                "x", "y", "anchor_to", "dx", "dy",
                "diameter", "width", "length", "corner_radius", "style",
                "width_start", "width_end", "cycles", "amplitude", "pitch",
                "count_x", "count_y", "pitch_x", "pitch_y",
                "inlets", "stages", "levels", "channel_width", "is_port",
            ):
                if el.get(field) is not None:
                    item[field] = el[field]
            compact_els.append(item)
        summary["elements_count"] = len(elements)
        summary["elements"] = compact_els
    elif geom.get("script_code"):
        summary["script_summary"] = geom.get("script_summary")
        summary["script_code_preview"] = str(geom.get("script_code"))[:2000]
    else:
        summary["geometry"] = geom
    return summary


def summarize_compiled_design(design_dict: dict[str, Any]) -> str:
    geom = design_dict.get("geometry") or {}
    chip_type = design_dict.get("chip_type") or "unknown"
    h = geom.get("channel_height")
    fillet = geom.get("fillet_radius_um")
    parts = [f"单层统一高度 {h:g} μm" if isinstance(h, (int, float)) else "单层统一高度"]
    if isinstance(fillet, (int, float)) and fillet > 0:
        parts.append(f"流道倒角 {fillet:g} μm")
    else:
        parts.append("直角过渡（无全局倒角）")

    if chip_type == "blocks":
        els = geom.get("elements") or []
        counts: dict[str, int] = {}
        for el in els:
            if isinstance(el, dict) and el.get("kind"):
                k = str(el["kind"])
                counts[k] = counts.get(k, 0) + 1
        if counts:
            parts.append("元件：" + "、".join(f"{k}×{v}" for k, v in counts.items()))
        pat = geom.get("pattern")
        if isinstance(pat, dict):
            parts.append(f"阵列复制 {pat.get('count_x', 1)}×{pat.get('count_y', 1)}")
    elif chip_type == "script":
        parts.append("参数化脚本建模 (MicrofluidicsKernel)")
    elif chip_type == "modular":
        parts.append(f"顺序段数 {len(geom.get('segments') or [])}")
    else:
        parts.append(f"经典构型 {chip_type}")
    return "实际生效参数（" + "；".join(parts) + "）"


def format_constraint_hint(exc: Exception) -> str:
    if isinstance(exc, ValidationError):
        parts: list[str] = []
        for err in exc.errors(include_url=False, include_input=False):
            loc = ".".join(str(x) for x in err.get("loc", ())) or "参数"
            msg = str(err.get("msg", "不符合参数约束"))
            parts.append(f"`{loc}`：{msg}")
        return "；".join(parts[:4]) or "部分尺寸或字段不符合参数约束"
    if isinstance(exc, json.JSONDecodeError):
        return f"参数 JSON 解析失败（{exc.msg}）"
    text = str(exc).strip()
    return text or "几何拓扑自交或端口净距不足"


def format_clarification_reply(lead_text: str, args: dict[str, Any]) -> str:
    summary = str(args.get("summary") or "").strip()
    text = summary or lead_text.strip() or "请补充以下关键参数（也可直接在下方打字描述）："
    questions = args.get("questions") or []
    payload = json.dumps({"questions": questions}, ensure_ascii=False)
    return f"{text}\n\n```flowchip-options\n{payload}\n```"[:6000]


def validate_design_with_linter(design: Design) -> dict[str, Any]:
    report = lint_design(design)
    if not report.ok:
        raise ValueError(report.to_prompt_feedback())
    return report.summary


def apply_blocks_patch(
    parent_design: dict[str, Any] | Design,
    patch: BlocksPatchInput | dict[str, Any],
) -> Design:
    base = (
        parent_design.model_dump(mode="json")
        if isinstance(parent_design, Design)
        else copy.deepcopy(parent_design)
    )
    if base.get("chip_type") != "blocks":
        raise ValueError(
            "patch_blocks can only be used when confirmed_parent has chip_type='blocks'; "
            "use propose_design to create or convert a design."
        )

    patch_obj = patch if isinstance(patch, BlocksPatchInput) else BlocksPatchInput.model_validate(patch)
    geom = base.setdefault("geometry", {})
    elements: list[dict[str, Any]] = list(geom.get("elements") or [])

    if patch_obj.channel_height is not None:
        geom["channel_height"] = patch_obj.channel_height
    if patch_obj.clear_fillet:
        geom["fillet_radius_um"] = None
    elif patch_obj.fillet_radius_um is not None:
        geom["fillet_radius_um"] = None if patch_obj.fillet_radius_um <= 0 else patch_obj.fillet_radius_um
    if patch_obj.clear_pattern:
        geom["pattern"] = None
    elif patch_obj.pattern is not None:
        geom["pattern"] = patch_obj.pattern.model_dump(mode="json")

    if patch_obj.remove_ids:
        remove_set = set(patch_obj.remove_ids)
        kept: list[dict[str, Any]] = []
        removed_prefixes: set[str] = set()
        for el in elements:
            key = element_key(el)
            if key in remove_set:
                if el.get("kind") in ("linear_array", "spiral", "bifurcation_tree", "gradient_tree"):
                    removed_prefixes.add(key)
                continue
            kept.append(el)

        def _is_dangling(node_ref: str) -> bool:
            if node_ref in remove_set:
                return True
            return any(node_ref.startswith(f"{p}_") for p in removed_prefixes)

        elements = [
            el
            for el in kept
            if el.get("kind") != "channel"
            or (not _is_dangling(str(el.get("from_id", ""))) and not _is_dangling(str(el.get("to_id", ""))))
        ]

    for upd in patch_obj.update_elements:
        matched = False
        for idx, el in enumerate(elements):
            if element_key(el) == upd.target_id:
                elements[idx] = {**el, **upd.changes}
                matched = True
                break
        if not matched:
            available = [element_key(e) for e in elements]
            raise ValueError(f"update_elements target_id '{upd.target_id}' not found. Available keys: {available}")

    for new_el in patch_obj.add_elements:
        elements.append(new_el.model_dump(mode="json", exclude_none=True))

    geom["elements"] = elements
    base["simulation"] = None

    validated = Design.model_validate(base)
    validate_design_with_linter(validated)
    return validated
