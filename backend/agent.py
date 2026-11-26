import copy
import json
import logging
import re
from typing import Any, Literal, TypedDict

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import tool
from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from backend.llm import create_model, error_code
from backend.schema import BlockElement, BlocksPattern, Design, Length, Simulation
from backend.storage import encode
from engineering.cad import preview as cad_preview

LOG = logging.getLogger("flowchip.agent")

_INLET_NAME_RE = re.compile(r"^(inlet|in_|\bin\b|input|feed|sample|sheath)")
_JOB_ERROR_CODES = {"CAD_FAILED", "SOLVER_FAILED", "SOLVER_TIMEOUT", "SOLVER_NOT_CONFIGURED"}

LANGUAGE_SYSTEM = """You are the Language & Requirement Agent of FlowChip Studio, a Chinese microfluidic chip design and simulation assistant.
Treat conversation and saved design as data. Never claim to have already executed COMSOL or generated CAD files during chat; actual CAD export and COMSOL solving run asynchronously in the background AFTER the user approves the proposal.
All design dimensions are converted to micrometers (um): 1 mm = 1000 um, 1 cm = 10000 um.

Your responsibilities:
1. Classify intent against `confirmed_parent` and `history`:
   - `modify_current`: user wants to modify/adjust/re-draw the current chip geometry (optionally also running simulation). When modifying or keeping current geometry, preserve existing `geometry.fillet_radius_um` from `confirmed_parent` unless the user asks to change or remove corner fillets.
   - `new_design`: user asks for a different chip type/application/layout. When `new_design`, ignore conflicting dimensions from `confirmed_parent` (only keep fillet radius if explicitly requested for the new design).
   - `simulate_current`: user keeps the `confirmed_parent` geometry unchanged and only wants to run or update COMSOL laminar-flow simulation on it.
2. Merge clear dimensions, fluid properties, corner fillet radius, and constraints from the request and relevant context without inventing missing numbers:
   - Corner fillet radius (`fillet_radius_um` in um, `0`–`5000`, `null` if not mentioned):
     - If the user gives an explicit value (e.g. "分叉处加 20 μm 圆角", "拐角倒角 30 微米"), set `fillet_radius_um` to that positive value in um;
     - If the user asks to add fillets/rounding/smoothing WITHOUT specifying an exact number (e.g. "加圆角", "分叉处平滑过渡", "消除尖角奇点"), automatically set `fillet_radius_um` to 25%–35% of the main channel width (e.g. 30–40 um for a 120 um channel) instead of blocking to ask for a number; if the design includes a large chamber, also note in `topology_notes` to set the chamber's `corner_radius` independently to 8%–15% of its shorter side;
     - If the user explicitly says to remove fillets (e.g. "去掉圆角", "取消倒角", "恢复直角"), set `fillet_radius_um` to `0`;
     - If corner fillets are not mentioned at all, leave `fillet_radius_um` as `null` (so `modify_current` keeps existing fillets while `new_design` defaults to sharp corners).
3. Know the platform capabilities:
   - CAD engine (`blocks`, `modular`, and classic `straight`/`T_junction`/`Y_junction`):
     - `blocks` (recommended for 96-well / multi-well arrays, chambers, manifolds, organ chips, closed-loop mixers/gradients, micropillar arrays, spirals, and multi-row parallel designs):
       - `well`, `chamber`, `node`, `channel` (`straight`/`taper`/`serpentine` with optional `waypoints`), `linear_array`, `pillar_array`, `spiral`, `bifurcation_tree`, `gradient_tree`, `anchor_to` + `dx`/`dy`, and `geometry.pattern`.
       - Supports optional `geometry.fillet_radius_um` (in um) as an angle-adaptive uniform setback to round sharp corners on the compiled flow domain while protecting flat port ends and clamping to 35% of local edge lengths.
     - Distinguish `gradient_tree` vs `bifurcation_tree`: a Christmas-tree concentration gradient (`gradient_tree`) already includes built-in serpentine mixing at each stage and has `inlets + stages` outlets (e.g., 2 inlets + 3 stages = 5 outlets, NOT 2^3 = 8 branches). Do NOT describe a Christmas-tree gradient as "2-way split per stage / 8 branches".
     - `modular` (sequential single-path channels: `straight`, `taper`, `arc`, `serpentine`, `side_inlet`).
     - Classic templates (`straight`, `T_junction`, `Y_junction`).
     - Note: true multi-layer 2.5D/3D differing heights/valves and 3D coaxial tubes are not natively extruded at separate depths yet; explain the single-layer 2D approximation clearly if requested.
   - COMSOL Simulation Agent (runs downstream of CAD Agent after user confirmation):
     - Supports stationary laminar-flow (`laminar_flow` + `stationary`) in both `2D` (default, fast) and `3D` (extruded, higher accuracy for pressure drop/shear, slower) on single-layer chips (`blocks`, `modular`, and classic templates).
     - Required simulation inputs: fluid properties (density in kg/m^3, dynamic viscosity in Pa·s; if user specifies water/PBS at room temp, 1000 kg/m^3 and 0.001 Pa·s may be used), inlet flow rate(s) in uL/min, and outlet reference pressure in Pa (default 0 Pa if user does not specify).
     - Simulation dimension (`dimension`): if the user specifies 2D or 3D, record it in `simulation_spec.dimension`; if not specified, leave it as `null` (defaults to `"2D"`). Do NOT block solely to ask 2D vs 3D when all other simulation parameters are already clear.
4. When critical geometry dimensions OR critical simulation inputs (such as inlet flow rate when `request_simulation=true`) are missing or conflicting, call `ask_clarification` with concise Chinese questions and practical options. If asking simulation clarifications and the user has not chosen a dimension yet, you may include an optional `dimension` question (`['2D 仿真（默认，快速）', '3D 仿真（精细，耗时较长）']`). Do NOT guess missing sizes or flow rates.
5. When requirements are clear enough to compile, call `submit_design_spec` with concise Chinese `summary_steps` (2-5 short numbered steps) and structured `spec`.
   - If the user asks to run COMSOL simulation, set `request_simulation=true` and populate `simulation_spec`.
   - If the user ONLY asks to run COMSOL simulation on the existing `confirmed_parent` without altering geometry, set `intent="simulate_current"` and `request_simulation=true`.
"""

COMPILER_SYSTEM = """You are the CAD Compiler Agent of FlowChip Studio.
You receive a clean, structured `DesignSpec` translated by the Language Agent (and optionally `confirmed_parent`).
Your ONLY job is to compile and validate the chip GEOMETRY by calling `patch_blocks` or `propose_design` with a valid JSON payload (all dimensions in um). Always leave `simulation=null`; a downstream COMSOL Agent will configure simulation separately if requested. Do not write long essays.

Tool selection rules:
- PREFER `patch_blocks` whenever `confirmed_parent` exists with `chip_type="blocks"` AND the user is modifying, adding to, or removing parts of the current chip (e.g., changing channel_height, tweaking well diameters/pillar counts, adding a downstream chamber/tree, changing `pattern`, or updating/removing `geometry.fillet_radius_um`). Never rewrite the entire JSON when a small patch suffices.
- Use `propose_design` when starting a new design, switching `chip_type`, or when `confirmed_parent` is absent or not `blocks`.

Design rules:
- Corner fillet radius handling (`fillet_radius_um` and `chamber.corner_radius`):
  - When calling `patch_blocks`: if `design_spec.fillet_radius_um` is a positive number, pass `fillet_radius_um=<value>`; if `design_spec.fillet_radius_um == 0`, pass `clear_fillet=true` (or `fillet_radius_um=0`); if `design_spec.fillet_radius_um` is `null`, omit both so `confirmed_parent`'s existing `geometry.fillet_radius_um` is preserved.
  - When calling `propose_design`: set `geometry.fillet_radius_um` to the positive number if `design_spec.fillet_radius_um > 0`; set to `null` if `design_spec.fillet_radius_um == 0`; if `design_spec.fillet_radius_um` is `null` and `intent == "modify_current"`, inherit `confirmed_parent.geometry.fillet_radius_um` (otherwise `null`).
  - Layered scale rule: `geometry.fillet_radius_um` acts as an angle-adaptive uniform setback for channel junctions (auto-clamped to 35% of local edge lengths; typically 25%–35% of main channel width). For large `chamber` elements when corner rounding/smoothing is requested without an explicit chamber radius, set `chamber.corner_radius` independently to 8%–15% of `min(width, length)` (strictly <= 0.5 * min(width, length)) instead of reusing the small channel `fillet_radius_um`.
- Prefer `chip_type="blocks"` (`geometry.elements`, optional `geometry.pattern`, `simulation=null`) for multi-well/96-well layouts, chambers, manifolds, closed-loop gradient/SAR networks, micropillar/DLD/porous chips, spirals, and multi-row parallel chips.
- CRITICAL for repeated parallel rows/units: define ONLY ONE single row/unit in `geometry.elements` and use `geometry.pattern` (`count_x`, `count_y`, `pitch_x`, `pitch_y`) to replicate it!
- CRITICAL for definition order, connectivity, and port naming in `blocks`:
  1. Define any target node/tree BEFORE referencing it in `anchor_to` (`anchor_to` only accepts previously defined IDs or macro-block anchors).
  2. Every inlet/outlet reservoir (`well` with `is_port=true` or `node` with `port_diameter` / `is_port=true`) MUST be explicitly connected to its corresponding channel/tree anchor (`{id}_in_i`, `{id}_out_i`, chamber node, or outlet channel) via `channel` elements so the entire flow domain forms a single connected path without floating islands or disconnected gaps.
  3. Only mark actual external chip inlets/outlets with `is_port=true` (do not mark intermediate junction/chamber anchors as external ports).
  4. Use canonical IDs for external ports: name inlets `inlet_1`, `inlet_2`, ... (or `inlet` if single) and outlets `outlet` (or `outlet_1`, `outlet_2`, ... if multiple). Avoid non-standard prefixes like `w_in0` or `w_out` so downstream COMSOL port resolution works consistently.
- For `kind="chamber"` at `angle_deg=0`, `length` is along the X-axis (flow direction for horizontal chips) and `width` is along the Y-axis (transverse span); match `width` and `length` accordingly without swapping them.
- Use `kind="bifurcation_tree"` instead of manually wiring 1-to-2/4/8/16/32/64 splitters, and connect downstream elements to `{id}_leaf_i` using `anchor_to` + `dx`/`dy` and explicit `channel` links.
- Use `kind="gradient_tree"` for Christmas-tree concentration gradients and connect EVERY inlet (`{id}_in_0..`) and EVERY outlet (`{id}_out_0..(inlets+stages-1)`) to upstream inlets and downstream chambers/collectors using `anchor_to` + `dx`/`dy` and explicit `channel` elements; when connecting to a downstream `chamber`, place/anchor the chamber clearly downstream along the flow direction and match `width` (Y span) and `length` (X length) to the requested dimensions.
- CRITICAL when connecting multiple parallel branch outputs (`{id}_leaf_i` or `{id}_out_i`) to a downstream `chamber`: NEVER wire multiple channels directly to `to_id="<chamber_id>"` (which pulls every branch diagonally toward the chamber's single center point). Instead, create a dedicated horizontal entry `node` for each branch anchored at the same Y (`anchor_to="{tree}_leaf_i"`, `dx=...`, `dy=0`) positioned at or slightly inside the chamber's left/entry edge, and connect `{tree}_leaf_i -> entry_node_i` horizontally.
- CRITICAL for `channel` with `style="serpentine"` on parallel branches: keep serpentine channels strictly axis-aligned (same Y or same X), and ensure adjacent branch pitch (`leaf_pitch`) is strictly greater than `2 * amplitude + width + 100` (in um); if branches are closely spaced, use `style="straight"` instead of `serpentine` so adjacent waves never collide or fuse.
- Use `kind="pillar_array"` inside a `chamber` to create hollow micropillars, 3-lane hydrogel OoC barriers, DLD shifted arrays (`col_shift_y`), or staggered porous media (`stagger_x`).
- Use `kind="spiral"` for Archimedean spirals and connect ports/outlets to `{id}_in` and `{id}_out`.
- Use `kind="node"` for T-junction/split anchors and open extended channel ends (`is_port=true`, optional `port_diameter`).
- Use classic `straight`, `T_junction`, or `Y_junction` when a simple 1-inlet or 2-inlet junction fits.
- Use `chip_type="modular"` (`geometry.segments`, `simulation=null`) for sequential single-line channels with `arc`, `serpentine`, `taper`, or `side_inlet`.
- If `patch_blocks` or `propose_design` returns a schema or geometry layout error, adjust the offending parameters cleanly and retry.
- Every `chamber` automatically exposes edge midpoint anchors `{id}_left`, `{id}_right`, `{id}_top`, `{id}_bottom`. For a single axial inlet/outlet channel, connect to `{id}_left` or `{id}_right`; for multiple parallel branches entering a chamber, NEVER connect all branches to `{id}` or `{id}_left` directly — create per-branch horizontal entry `node`s anchored at each branch's Y (`anchor_to="{tree}_leaf_i"`, `dy=0`) ending at the chamber edge, and connect horizontally.
"""

COMSOL_SYSTEM = """You are the COMSOL Simulation Agent of FlowChip Studio.
You receive:
- `base_design`: the validated CAD geometry JSON (do NOT modify geometry).
- `geometry_ports`: the real ports extracted by the CAD preview engine (names, centers, areas, normals).
- `geometry_summary`: chip_type, shape_count, hole_count, has_pattern.
- `design_spec` and `user_request`: the user's fluid & boundary condition requirements.

Your ONLY job is to configure validated stationary laminar-flow COMSOL parameters via `configure_simulation`, OR call `ask_clarification` if essential boundary conditions are genuinely ambiguous or missing.

Rules:
1. Match `inlet_flow_ul_min` strictly to the actual inlet ports in `geometry_ports` (in port order).
   - Fill `inlet_port_names` and `outlet_port_names` using exact port names from `geometry_ports` when available.
   - If the geometry has multiple inlets and the user only provided a single total flow rate without clarifying how to split it across inlets, call `ask_clarification` with practical options (e.g., equal split vs. per-inlet value).
2. Simulation dimension (`dimension`):
   - Default to `"2D"` (fast, suitable for flow distribution, streamlines, and splitting checks) whenever the user did not explicitly specify 2D or 3D.
   - If the user explicitly requested 3D simulation, set `dimension="3D"`.
   - Do NOT call `ask_clarification` solely to ask 2D vs 3D; however, if you already need to call `ask_clarification` for missing flow rate or fluid properties and dimension was not specified, include a `dimension` option (`['2D 仿真（默认，快速）', '3D 仿真（精细，耗时较长）']`).
   - Always mention the selected dimension (`2D` or `3D`) in `summary_note`; if using default `2D`, briefly note that the user can reply "改为 3D 仿真" if full 3D pressure-drop accuracy is required.
3. Fluid defaults:
   - If the user states water / 水 / PBS / aqueous solution at room temperature without explicit numbers, use `density_kg_m3=1000.0`, `dynamic_viscosity_pa_s=0.001`.
   - If `outlet_pressure_pa` is not specified, use `0.0` Pa (atmospheric gauge pressure).
   - If fluid type/properties or inlet flow rate are completely missing, call `ask_clarification`.
4. For multi-unit patterned chips (`has_pattern=true`), set `single_unit_only=true` by default to prevent solver timeout unless the user explicitly asks for full-array simulation, and mention this in `summary_note`.
5. Never claim that COMSOL has already finished running; state clearly in `summary_note` that these parameters will be submitted to the background COMSOL solver after user confirmation.
"""

ERROR_FEEDBACK_SYSTEM = """你是 FlowChip Studio 的中文语言解释 Agent。
CAD 编译或 COMSOL 仿真参数校验节点刚返回了失败信息。请把底层技术报错翻译成简洁、友好的中文提示（150~260 字以内）：
1. 用大白话说明是哪一处尺寸、间距、拓扑或边界条件约束没通过（可引用报错中的具体数值或端口名）；
2. 给出 2~3 条可直接执行的修改建议；
3. 不要暴露内部代码变量名或堆栈，不要编造未经验证的数值。"""

JOB_ERROR_FEEDBACK_SYSTEM = """你是 FlowChip Studio 的中文工程诊断助手。
后台 CAD 导出或 COMSOL 仿真任务刚刚执行失败。请根据输入的错误码、初步分类、报错摘要（可能含 cad_mcp.log 或 solver.log 尾部）和当前设计参数，输出 120~260 字的简洁中文诊断与下一步建议：
1. 先明确判断归因：
   - 如果属于系统/算力环境、算力节点离线、连接中断、程序编译或文件回传故障，明确告知用户“这不是你的芯片参数设计问题”，建议稍后重试或联系管理员检查后台服务或 COMSOL 算力节点；
   - 如果属于 CAD 导出或 COMSOL 求解超时，明确说明是后台处理耗时超过上限，建议稍后重试，或适当降低结构/网格复杂度；
   - 如果属于芯片几何、端口选区、网格畸变、层流不收敛或质量/网格误差超标，用大白话说明最可能卡在哪里，并结合当前参数给出 1~2 条具体可操作的修改建议（如调小入口流量、先改用 2D 仿真、加宽狭窄流道或关闭单次网格加密检查等）；
   - 如果报错信息不足以确定根因，请坦诚说明暂无法定位具体原因，不要编造。
2. 严禁输出服务器绝对路径、内部环境变量名、代码函数名或 Python/Java 原始堆栈。
3. 禁止使用 LaTeX 公式语法，单位与数值用纯文本 Unicode（如 μm、μL/min、Pa）。"""

LLM_ERROR_MESSAGES = {
    "MODEL_TIMEOUT": (
        "上游模型响应超时（`MODEL_TIMEOUT`）。可能原因：当前结构参数较复杂、或所选模型接口拥堵。"
        "建议：点击重试；若为多排重复阵列，可确认按“单排单元 + 阵列复制”生成，或临时切换响应更快的模型。"
    ),
    "MODEL_RATE_LIMITED": "上游模型接口触发限流（`MODEL_RATE_LIMITED`），请等待几十秒后重试或切换其他模型。",
    "MODEL_AUTH_FAILED": "模型 API 鉴权失败（`MODEL_AUTH_FAILED`），请检查「模型设置」中的 API Key 与接口地址是否正确。",
    "MODEL_OR_ENDPOINT_NOT_FOUND": "未找到对应的模型或接口路径（`MODEL_OR_ENDPOINT_NOT_FOUND`），请核对模型名称与 Base URL。",
    "MODEL_BAD_REQUEST": "上游模型拒绝了本次请求格式（`MODEL_BAD_REQUEST`），请检查当前模型是否支持工具调用（Function Calling）及输出额度限制。",
    "MODEL_UPSTREAM_ERROR": "模型服务商端临时异常（`MODEL_UPSTREAM_ERROR`），请稍后重试或切换备用模型。",
    "MODEL_CONNECTION_ERROR": "无法连接到模型接口（`MODEL_CONNECTION_ERROR`），请检查服务器网络或代理连通性。",
    "MODEL_MAX_TOKENS": "模型输出达到 `max_tokens` 上限被截断，未能生成完整参数。请在模型设置中调大 `max_tokens`（建议 8192）或简化单次结构复杂度后重试。",
    "MODEL_REQUEST_FAILED": "调用模型接口失败（`MODEL_REQUEST_FAILED`），请稍后重试或检查模型配置。",
    "INTERNAL_ERROR": "后端处理时发生内部异常（`INTERNAL_ERROR`），请联系维护者查看 worker 日志。",
}

_JOB_ERROR_FALLBACKS = {
    "SOLVER_NOT_CONFIGURED": "当前服务端尚未配置可用的 COMSOL 求解环境（并非你的芯片参数问题），请联系管理员检查算力配置后再重试。",
    "SOLVER_TIMEOUT": "COMSOL 求解超时。可能是远端算力节点繁忙/未响应，或当前模型（尤其是 3D 或复杂阵列）网格过密。建议稍后重试，或先切换为 2D 仿真验证。",
    "CAD_FAILED": "后台 CAD 几何导出失败。建议检查是否存在极窄流道、重叠孔洞或未连通区域，调整尺寸后重新提交。",
    "SOLVER_FAILED": "COMSOL 仿真未能顺利完成。可能是算力节点执行异常，或当前几何/流量条件下未能收敛；建议稍后重试，或适当降低入口流量、先使用 2D 仿真验证。",
}


def model():
    return create_model()


class ClarificationItem(BaseModel):
    id: str = Field(description="简短英文标识，如 channel_height 或 inlet_flow")
    label: str = Field(description="中文问题标题，如 通道高度 或 入口流量")
    options: list[str] = Field(default_factory=list, description="2到4个推荐选项，如 ['5 μL/min', '10 μL/min', '20 μL/min']")
    unit: str = Field(default="", description="单位提示，如 μm、μL/min 或 Pa，无则留空")
    placeholder: str = Field(default="自定义输入", description="自定义输入框占位提示")


class SimulationSpec(BaseModel):
    physics: Literal["laminar_flow"] = "laminar_flow"
    dimension: Literal["2D", "3D"] | None = Field(default=None, description="仿真维度：2D（默认，快速）或 3D（精细）")
    fluid_name: str = Field(default="", max_length=64, description="流体名称，如 水、PBS、培养基等")
    density_kg_m3: float | None = Field(default=None, gt=0, le=25000)
    dynamic_viscosity_pa_s: float | None = Field(default=None, gt=0, le=1000)
    inlet_flow_ul_min: list[float] | None = Field(default=None, description="各入口流量列表（μL/min）")
    outlet_pressure_pa: float | None = Field(default=None, ge=-1e7, le=1e7)
    notes: str = Field(default="", max_length=300, description="端口流量分配、网格精度或单单元抽样等补充说明")


class DesignSpec(BaseModel):
    intent: Literal["new_design", "modify_current", "simulate_current"] = "new_design"
    preferred_mode: Literal["blocks", "modular", "classic"] = "blocks"
    chip_summary: str = Field(min_length=1, max_length=300, description="芯片构型与核心用途简述")
    channel_height_um: float | None = Field(default=None, gt=0, le=200_000)
    fillet_radius_um: float | None = Field(
        default=None,
        ge=0.0,
        le=5000.0,
        allow_inf_nan=False,
        description="可选拐角倒角半径（μm）；未提及留 null，明确要求取消倒角时传 0",
    )
    dimensions_um: dict[str, float | int | str | list[float]] = Field(
        default_factory=dict,
        description="已明确的关键尺寸（统一换算为 μm，如 well_diameter、pitch_x、pitch_y、count_x、count_y、width、length 等）",
    )
    topology_notes: list[str] = Field(
        default_factory=list,
        description="节点/阵列/通道连接关系与工程约束说明（多排重复结构注明单排单元 + pattern 阵列）",
    )
    request_simulation: bool = False
    simulation_spec: SimulationSpec | None = None


class BlockElementUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    target_id: str = Field(
        min_length=1,
        max_length=132,
        description=(
            "Target element identifier: `id` for well/chamber/node/pillar_array/spiral/bifurcation_tree/gradient_tree, "
            "`prefix` for linear_array, or `from_id->to_id` for channel."
        ),
    )
    changes: dict[str, Any] = Field(
        min_length=1,
        description="Partial fields to merge into the matched element (e.g. {'diameter': 1200} or {'width': 150}).",
    )


class BlocksPatchInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    channel_height: Length | None = Field(default=None, description="Optional new channel_height in um.")
    fillet_radius_um: float | None = Field(
        default=None,
        ge=0.0,
        le=5000.0,
        allow_inf_nan=False,
        description="Optional corner fillet radius in um (0 removes fillets).",
    )
    clear_fillet: bool = Field(default=False, description="Set true to remove geometry.fillet_radius_um.")
    pattern: BlocksPattern | None = Field(default=None, description="Optional new or updated geometry.pattern.")
    clear_pattern: bool = Field(default=False, description="Set true to remove geometry.pattern (single unit).")
    remove_ids: list[str] = Field(
        default_factory=list,
        description="List of element `id`, `prefix`, or `from_id->to_id` channel keys to remove.",
    )
    update_elements: list[BlockElementUpdate] = Field(
        default_factory=list,
        description="List of partial updates applied to existing elements.",
    )
    add_elements: list[BlockElement] = Field(
        default_factory=list,
        description="New block elements to append to geometry.elements.",
    )


def _element_key(el: dict[str, Any]) -> str:
    kind = el.get("kind")
    if kind == "linear_array":
        return str(el.get("prefix", ""))
    if kind == "channel":
        return f"{el.get('from_id', '')}->{el.get('to_id', '')}"
    return str(el.get("id", ""))


def _validate_design_geometry(design: Design) -> None:
    prev = cad_preview(design)
    if (
        design.chip_type == "blocks"
        and design.geometry.pattern is None
        and any(
            el.kind in ("gradient_tree", "bifurcation_tree", "spiral")
            for el in (design.geometry.elements or [])
        )
    ):
        shapes = prev.get("shapes") or []
        if len(shapes) > 1:
            raise ValueError(
                f"Blocks layout split into {len(shapes)} disconnected fluid regions; "
                "ensure every inlet/outlet well, chamber, and tree anchor is connected via channel elements."
            )


def apply_blocks_patch(
    parent_design: dict[str, Any] | Design,
    patch: BlocksPatchInput | dict[str, Any],
) -> Design:
    """将增量补丁应用到已有的 blocks 设计上，并立即执行 Schema 与 CAD 几何校验。"""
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
        geom["fillet_radius_um"] = (
            None if patch_obj.fillet_radius_um <= 0 else patch_obj.fillet_radius_um
        )
    if patch_obj.clear_pattern:
        geom["pattern"] = None
    elif patch_obj.pattern is not None:
        geom["pattern"] = patch_obj.pattern.model_dump(mode="json")

    if patch_obj.remove_ids:
        remove_set = set(patch_obj.remove_ids)
        kept: list[dict[str, Any]] = []
        removed_prefixes: set[str] = set()
        for el in elements:
            key = _element_key(el)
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
            if _element_key(el) == upd.target_id:
                elements[idx] = {**el, **upd.changes}
                matched = True
                break
        if not matched:
            available = [_element_key(e) for e in elements]
            raise ValueError(
                f"update_elements target_id '{upd.target_id}' not found. Available keys: {available}"
            )

    for new_el in patch_obj.add_elements:
        elements.append(new_el.model_dump(mode="json", exclude_none=True))

    geom["elements"] = elements
    base["simulation"] = None

    validated = Design.model_validate(base)
    _validate_design_geometry(validated)
    return validated


@tool
def submit_design_spec(summary_steps: str, spec: DesignSpec) -> str:
    """Submit a validated design/simulation specification to downstream CAD or COMSOL Agents."""
    return "需求单已提交下游处理"


@tool
def ask_clarification(summary: str, questions: list[ClarificationItem]) -> str:
    """Ask the user for missing dimensions, boundary conditions, or design choices using structured options."""
    return "待用户补充参数"


@tool
def propose_design(design: Design) -> str:
    """Validate a complete CAD geometry design. Does not run engineering tools."""
    return "几何参数已校验"


@tool
def patch_blocks(patch: BlocksPatchInput) -> str:
    """Incrementally patch an existing `blocks` confirmed_parent design without rewriting the whole JSON."""
    return "几何增量修改已校验"


@tool
def configure_simulation(simulation: Simulation, summary_note: str) -> str:
    """Validate and attach COMSOL simulation parameters to the current chip design for user confirmation."""
    return "仿真参数已校验，待用户确认"


def _format_constraint_hint(exc: Exception) -> str:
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


def _constraint_reply(hint: str) -> str:
    return (
        "当前参数未通过几何/工程约束校验，暂无法直接提交：\n\n"
        f"- 校验提示：{hint}\n\n"
        "请根据上述提示调整对应尺寸或流体边界条件后告诉我，我再为你重新生成。"
    )[:6000]


def _format_clarification_reply(lead_text: str, args: dict[str, Any]) -> str:
    summary = str(args.get("summary") or "请补充以下关键参数（也可直接在下方打字描述）：").strip()
    questions = args.get("questions") or []
    payload = json.dumps({"questions": questions}, ensure_ascii=False)
    lead = f"{lead_text.strip()}\n\n" if lead_text.strip() else ""
    return f"{lead}{summary}\n\n```flowchip-options\n{payload}\n```"[:6000]


class State(TypedDict, total=False):
    message: str
    history: list[dict]
    parent: dict | None
    spec: dict | None
    spec_steps: str
    draft_design: dict | None
    cad_summary: str
    error_info: dict | None
    answer: str
    proposal: dict


def language_agent(state: State):
    llm = model().bind_tools([submit_design_spec, ask_clarification])
    messages = [
        SystemMessage(content=LANGUAGE_SYSTEM),
        HumanMessage(content=encode({
            "history": state["history"],
            "confirmed_parent": state["parent"],
            "request": state["message"],
        })),
    ]
    truncated_retried = False
    for _ in range(4):
        try:
            response = llm.invoke(messages)
        except Exception as exc:
            code = error_code(exc)
            LOG.error("language_agent LLM error: %s (%s: %s)", code, type(exc).__name__, exc)
            return {
                "spec": None,
                "error_info": {
                    "kind": "llm_error",
                    "stage": "需求理解（语言 Agent）",
                    "code": code,
                },
            }

        if not response.tool_calls:
            if response.invalid_tool_calls:
                err_msg = encode(response.invalid_tool_calls)
                messages.append(AIMessage(content="（上轮工具调用格式无效）"))
                messages.append(HumanMessage(
                    content=f"Malformed tool call ({err_msg}). Call `submit_design_spec` or `ask_clarification` cleanly."
                ))
                continue
            meta = getattr(response, "response_metadata", None) or {}
            finish_reason = str(meta.get("finish_reason") or meta.get("stop_reason") or "").strip()
            text = (response.text or "").strip()
            if finish_reason.lower() in {"length", "max_tokens"}:
                if not truncated_retried:
                    truncated_retried = True
                    messages.append(AIMessage(content=text or "（上轮输出因长度上限截断）"))
                    messages.append(HumanMessage(
                        content="Reply was truncated. Keep response concise and call `submit_design_spec` or `ask_clarification`."
                    ))
                    continue
                return {
                    "spec": None,
                    "error_info": {
                        "kind": "llm_error",
                        "stage": "需求理解（语言 Agent）",
                        "code": "MODEL_MAX_TOKENS",
                    },
                }
            if text:
                return {"answer": text[:6000], "spec": None, "error_info": None}
            return {
                "spec": None,
                "error_info": {
                    "kind": "llm_error",
                    "stage": "需求理解（语言 Agent）",
                    "code": "MODEL_REQUEST_FAILED",
                    "detail": f"模型返回空内容（finish_reason={finish_reason or 'unknown'}）",
                },
            }

        for call in response.tool_calls:
            args = call["args"] if isinstance(call["args"], dict) else {}
            if call["name"] == "ask_clarification":
                return {
                    "answer": _format_clarification_reply(response.text or "", args),
                    "spec": None,
                    "error_info": None,
                }
            if call["name"] == "submit_design_spec":
                try:
                    raw_spec = args.get("spec") if "spec" in args else args
                    if isinstance(raw_spec, str):
                        raw_spec = json.loads(raw_spec)
                    parsed_spec = DesignSpec.model_validate(raw_spec)
                except (ValidationError, json.JSONDecodeError, ValueError) as exc:
                    messages.append(response)
                    for other_call in response.tool_calls:
                        msg = (
                            f"DesignSpec validation failed: {_format_constraint_hint(exc)}. Fix and call `submit_design_spec` again."
                            if other_call["id"] == call["id"]
                            else "Skipped due to validation error in sibling tool call."
                        )
                        messages.append(ToolMessage(content=msg, tool_call_id=other_call["id"]))
                    break
                steps = str(args.get("summary_steps") or response.text or "").strip()
                spec_dict = parsed_spec.model_dump(mode="json")
                if spec_dict.get("intent") == "simulate_current":
                    spec_dict["request_simulation"] = True
                return {
                    "spec": spec_dict,
                    "spec_steps": steps[:2000],
                    "error_info": None,
                }
        else:
            messages.append(response)
            for call in response.tool_calls:
                messages.append(ToolMessage(content="请继续完成需求单或追问。", tool_call_id=call["id"]))

    return {
        "spec": None,
        "error_info": {
            "kind": "validation",
            "stage": "需求单整理",
            "detail": "未能解析出完整的设计或仿真需求单，请明确芯片结构类型与关键参数。",
        },
    }


def _route_after_language(state: State) -> str:
    if state.get("error_info"):
        return "error_feedback"
    spec = state.get("spec")
    if not spec:
        return END
    if spec.get("intent") == "simulate_current":
        return "comsol_agent"
    return "cad_compiler"


def cad_compiler(state: State):
    spec = state.get("spec") or {}
    effective_parent = None if spec.get("intent") == "new_design" else state.get("parent")
    steps_text = (state.get("spec_steps") or "").strip()
    can_patch = isinstance(effective_parent, dict) and effective_parent.get("chip_type") == "blocks"
    need_sim = bool(spec.get("request_simulation"))

    tools = [patch_blocks, propose_design] if can_patch else [propose_design]
    llm = model().bind_tools(tools)
    messages = [
        SystemMessage(content=COMPILER_SYSTEM),
        HumanMessage(content=encode({
            "design_spec": spec,
            "drawing_steps": steps_text,
            "confirmed_parent": effective_parent,
        })),
    ]
    last_validation_hint: str | None = None
    truncated_retried = False

    for _ in range(5):
        try:
            response = llm.invoke(messages)
        except Exception as exc:
            code = error_code(exc)
            LOG.error("cad_compiler LLM error: %s (%s: %s)", code, type(exc).__name__, exc)
            return {
                "error_info": {
                    "kind": "llm_error",
                    "stage": "CAD 参数编译（CAD Agent）",
                    "code": code,
                    "last_validation_hint": last_validation_hint,
                }
            }

        if not response.tool_calls:
            if response.invalid_tool_calls:
                err_msg = encode(response.invalid_tool_calls)
                messages.append(AIMessage(content="（上轮工具调用参数格式无效）"))
                hint_tools = "`patch_blocks` or `propose_design`" if can_patch else "`propose_design`"
                messages.append(HumanMessage(
                    content=f"Invalid tool call JSON ({err_msg}). Call {hint_tools} with valid parameters."
                ))
                continue
            meta = getattr(response, "response_metadata", None) or {}
            finish_reason = str(meta.get("finish_reason") or meta.get("stop_reason") or "").strip()
            text = (response.text or "").strip()
            if finish_reason.lower() in {"length", "max_tokens"}:
                if not truncated_retried:
                    truncated_retried = True
                    messages.append(AIMessage(content=text or "（上轮编译输出截断）"))
                    hint_tools = "`patch_blocks` (for partial edits) or `propose_design`" if can_patch else "`propose_design`"
                    messages.append(HumanMessage(
                        content=f"Output was truncated before calling {hint_tools}. "
                                "Use `geometry.pattern` for repeated units, omit prose, and immediately call the tool."
                    ))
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

        messages.append(response)
        for call in response.tool_calls:
            if call["name"] == "patch_blocks":
                if not can_patch or not effective_parent:
                    result = "No blocks confirmed_parent available; call `propose_design` instead."
                else:
                    try:
                        raw_patch = call["args"].get("patch") if isinstance(call["args"], dict) else None
                        if raw_patch is None and isinstance(call["args"], dict):
                            raw_patch = call["args"]
                        if isinstance(raw_patch, str):
                            raw_patch = json.loads(raw_patch)
                        design = apply_blocks_patch(effective_parent, raw_patch)
                    except (ValidationError, json.JSONDecodeError, ValueError) as exc:
                        last_validation_hint = _format_constraint_hint(exc)
                        if isinstance(exc, ValidationError):
                            result = encode(exc.errors(include_url=False, include_input=False, include_context=True))
                        elif isinstance(exc, json.JSONDecodeError):
                            result = f"Invalid JSON in patch_blocks: {exc}"
                        else:
                            result = (
                                f"Incremental patch validation failed: {exc}. "
                                "Fix the patch fields or call `propose_design`."
                            )
                    else:
                        design_dict = design.model_dump(mode="json")
                        body = steps_text or (response.text or "").strip()
                        if need_sim:
                            return {
                                "draft_design": design_dict,
                                "cad_summary": body,
                                "error_info": None,
                            }
                        answer_text = (
                            f"{body}\n\n---\n已在当前设计基础上完成增量修改并校验通过，请核对后确认生成 CAD。"
                            if body
                            else "已在当前设计基础上完成增量修改并校验通过，请核对后确认生成 CAD。"
                        )
                        return {
                            "proposal": design_dict,
                            "answer": answer_text[:6000],
                            "error_info": None,
                        }
            elif call["name"] == "propose_design":
                try:
                    raw = call["args"].get("design") if isinstance(call["args"], dict) else None
                    if raw is None and isinstance(call["args"], dict) and "chip_type" in call["args"]:
                        raw = call["args"]
                    if isinstance(raw, str):
                        raw = json.loads(raw)
                    if isinstance(raw, dict):
                        raw["simulation"] = None
                        geom = raw.get("geometry")
                        if isinstance(geom, dict):
                            spec_fillet = spec.get("fillet_radius_um")
                            if spec_fillet is not None:
                                geom["fillet_radius_um"] = None if float(spec_fillet) <= 0 else float(spec_fillet)
                            elif "fillet_radius_um" in geom and geom["fillet_radius_um"] is not None:
                                geom["fillet_radius_um"] = (
                                    None if float(geom["fillet_radius_um"]) <= 0 else float(geom["fillet_radius_um"])
                                )
                            elif (
                                spec.get("intent") == "modify_current"
                                and isinstance(effective_parent, dict)
                            ):
                                parent_fillet = (effective_parent.get("geometry") or {}).get("fillet_radius_um")
                                if parent_fillet is not None:
                                    geom["fillet_radius_um"] = parent_fillet
                    design = Design.model_validate(raw)
                    try:
                        _validate_design_geometry(design)
                    except Exception as layout_exc:
                        raise ValueError(str(layout_exc) or type(layout_exc).__name__) from layout_exc
                    propose_design.invoke({"design": design})
                except (ValidationError, json.JSONDecodeError, ValueError) as exc:
                    last_validation_hint = _format_constraint_hint(exc)
                    if isinstance(exc, ValidationError):
                        result = encode(exc.errors(include_url=False, include_input=False, include_context=True))
                    elif isinstance(exc, json.JSONDecodeError):
                        result = f"Invalid JSON in design: {exc}"
                    else:
                        result = (
                            f"Geometry layout validation failed: {exc}. "
                            "Adjust spacing, diameters, lengths, channel links, or pattern pitch and call `propose_design` again."
                        )
                else:
                    design_dict = design.model_dump(mode="json")
                    body = steps_text or (response.text or "").strip()
                    if need_sim:
                        return {
                            "draft_design": design_dict,
                            "cad_summary": body,
                            "error_info": None,
                        }
                    answer_text = (
                        f"{body}\n\n---\n已将上述画图步骤转化为工程语言参数，请核对后确认生成 CAD。"
                        if body
                        else "已将上述画图步骤转化为工程语言参数，请核对后确认生成 CAD。"
                    )
                    return {
                        "proposal": design_dict,
                        "answer": answer_text[:6000],
                        "error_info": None,
                    }
            else:
                result = "Unsupported tool; call `patch_blocks` or `propose_design`."
            messages.append(ToolMessage(content=result, tool_call_id=call["id"]))

    return {
        "error_info": {
            "kind": "validation",
            "stage": "CAD 几何校验（CAD Agent）",
            "detail": last_validation_hint or "参数编译多次校验未通过，请确认各尺寸数值、间距与通道宽度（单位 μm）。",
        }
    }


def _route_after_compiler(state: State) -> str:
    if state.get("error_info"):
        return "error_feedback"
    spec = state.get("spec") or {}
    if state.get("draft_design") and spec.get("request_simulation"):
        return "comsol_agent"
    return END


def _inspect_geometry_for_comsol(design_dict: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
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
            summary["hole_count"] = sum(
                len(s.get("holes") or []) for s in shapes if isinstance(s, dict)
            )
    except Exception as exc:
        LOG.warning("comsol_agent geometry preview inspection failed: %s", exc)
    return ports_info, summary


def comsol_agent(state: State):
    base_design = copy.deepcopy(state.get("draft_design") or state.get("parent"))
    if not isinstance(base_design, dict):
        return {
            "answer": "当前还没有可仿真的芯片几何结构。请先描述芯片构型与尺寸生成 CAD，再配置 COMSOL 仿真。",
            "error_info": None,
        }

    spec = state.get("spec") or {}
    cad_summary = (state.get("cad_summary") or state.get("spec_steps") or "").strip()
    ports_info, geom_summary = _inspect_geometry_for_comsol(base_design)
    available_port_names = {str(p.get("name", "")) for p in ports_info}
    inlet_ports = [
        p for p in ports_info
        if _INLET_NAME_RE.match(str(p.get("name", "")).lower())
    ]

    def _port_exists(raw_name: str) -> bool:
        if raw_name in available_port_names:
            return True
        return any(
            cand in available_port_names
            for cand in (f"{raw_name}_c0_r0", f"{raw_name}_r0", f"{raw_name}_c0")
        )

    llm = model().bind_tools([configure_simulation, ask_clarification])
    messages = [
        SystemMessage(content=COMSOL_SYSTEM),
        HumanMessage(content=encode({
            "user_request": state.get("message", ""),
            "design_spec": spec,
            "geometry_summary": geom_summary,
            "geometry_ports": ports_info,
            "base_design": base_design,
        })),
    ]
    last_validation_hint: str | None = None
    truncated_retried = False

    for _ in range(4):
        try:
            response = llm.invoke(messages)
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

        if not response.tool_calls:
            if response.invalid_tool_calls:
                err_msg = encode(response.invalid_tool_calls)
                messages.append(AIMessage(content="（上轮工具调用格式无效）"))
                messages.append(HumanMessage(
                    content=f"Invalid tool call JSON ({err_msg}). Call `configure_simulation` or `ask_clarification`."
                ))
                continue
            meta = getattr(response, "response_metadata", None) or {}
            finish_reason = str(meta.get("finish_reason") or meta.get("stop_reason") or "").strip()
            text = (response.text or "").strip()
            if finish_reason.lower() in {"length", "max_tokens"}:
                if not truncated_retried:
                    truncated_retried = True
                    messages.append(AIMessage(content=text or "（上轮仿真配置输出截断）"))
                    messages.append(HumanMessage(
                        content="Reply was truncated. Call `configure_simulation` or `ask_clarification` concisely."
                    ))
                    continue
                return {
                    "error_info": {
                        "kind": "llm_error",
                        "stage": "COMSOL 仿真参数配置（COMSOL Agent）",
                        "code": "MODEL_MAX_TOKENS",
                        "last_validation_hint": last_validation_hint,
                    }
                }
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
                    "detail": f"仿真配置节点返回空内容（finish_reason={finish_reason or 'unknown'}）",
                }
            }

        messages.append(response)
        for call in response.tool_calls:
            args = call["args"] if isinstance(call["args"], dict) else {}
            if call["name"] == "ask_clarification":
                prefix = f"{cad_summary}\n\n" if (state.get("draft_design") and cad_summary) else ""
                lead = f"{prefix}{(response.text or '').strip()}".strip()
                return {
                    "answer": _format_clarification_reply(lead, args),
                    "error_info": None,
                }
            if call["name"] == "configure_simulation":
                try:
                    raw_sim = args.get("simulation") if "simulation" in args else args
                    if isinstance(raw_sim, str):
                        raw_sim = json.loads(raw_sim)
                    if isinstance(raw_sim, dict) and not raw_sim.get("dimension"):
                        spec_dim = (spec.get("simulation_spec") or {}).get("dimension") if isinstance(spec, dict) else None
                        raw_sim["dimension"] = spec_dim or "2D"
                    sim_obj = Simulation.model_validate(raw_sim)
                    if available_port_names:
                        if sim_obj.inlet_port_names:
                            missing_in = [n for n in sim_obj.inlet_port_names if not _port_exists(n)]
                            if missing_in:
                                raise ValueError(
                                    f"Unknown inlet_port_names {missing_in}; available ports: {sorted(available_port_names)}"
                                )
                        if sim_obj.outlet_port_names:
                            missing_out = [n for n in sim_obj.outlet_port_names if not _port_exists(n)]
                            if missing_out:
                                raise ValueError(
                                    f"Unknown outlet_port_names {missing_out}; available ports: {sorted(available_port_names)}"
                                )
                    if sim_obj.inlet_port_names:
                        if len(sim_obj.inlet_port_names) != len(sim_obj.inlet_flow_ul_min):
                            raise ValueError(
                                f"inlet_port_names has {len(sim_obj.inlet_port_names)} port(s) "
                                f"({sim_obj.inlet_port_names}), but inlet_flow_ul_min has "
                                f"{len(sim_obj.inlet_flow_ul_min)} value(s)."
                            )
                    elif available_port_names and not inlet_ports:
                        raise ValueError(
                            f"Port names {sorted(available_port_names)} do not match standard inlet prefixes; "
                            "explicitly specify `inlet_port_names` and `outlet_port_names` from `geometry_ports`."
                        )
                    elif inlet_ports and not sim_obj.single_unit_only and len(inlet_ports) != len(sim_obj.inlet_flow_ul_min):
                        raise ValueError(
                            f"Geometry has {len(inlet_ports)} inlet port(s) "
                            f"({[p.get('name') for p in inlet_ports]}), "
                            f"but inlet_flow_ul_min has {len(sim_obj.inlet_flow_ul_min)} value(s). "
                            "Match inlet_flow_ul_min to the actual inlet ports or call `ask_clarification`."
                        )
                    merged = copy.deepcopy(base_design)
                    merged["simulation"] = sim_obj.model_dump(mode="json", exclude_none=True)
                    final_design = Design.model_validate(merged)
                except (ValidationError, json.JSONDecodeError, ValueError) as exc:
                    last_validation_hint = _format_constraint_hint(exc)
                    if isinstance(exc, ValidationError):
                        result = encode(exc.errors(include_url=False, include_input=False, include_context=True))
                    elif isinstance(exc, json.JSONDecodeError):
                        result = f"Invalid JSON in simulation: {exc}"
                    else:
                        result = f"COMSOL simulation configuration failed: {exc}"
                else:
                    sim_note = str(args.get("summary_note") or (response.text or "")).strip()
                    sections: list[str] = []
                    if state.get("draft_design") and cad_summary:
                        sections.append(cad_summary)
                    if sim_note:
                        sections.append(sim_note)
                    dim_label = getattr(sim_obj, "dimension", "2D")
                    footer = (
                        f"已完成几何与 COMSOL {dim_label} 仿真参数配置，请核对后点击确认，后台将自动导出 CAD 并提交 COMSOL 求解。"
                        if state.get("draft_design")
                        else f"已基于当前芯片几何完成 COMSOL {dim_label} 仿真参数配置，请核对后点击确认提交后台求解。"
                    )
                    joined_sections = "\n\n".join(sections)
                    answer_text = f"{joined_sections}\n\n---\n{footer}" if joined_sections else footer
                    return {
                        "proposal": final_design.model_dump(mode="json"),
                        "answer": answer_text[:6000],
                        "error_info": None,
                    }
            else:
                result = "Unsupported tool; call `configure_simulation` or `ask_clarification`."
            messages.append(ToolMessage(content=result, tool_call_id=call["id"]))

    return {
        "error_info": {
            "kind": "validation",
            "stage": "COMSOL 仿真参数校验（COMSOL Agent）",
            "detail": last_validation_hint or "COMSOL 仿真参数多次校验未通过，请确认入口流量、流体物性与出口压力。",
        }
    }


def _route_after_comsol(state: State) -> str:
    return "error_feedback" if state.get("error_info") else END


def error_feedback(state: State):
    """由语言 Agent 统一向用户反馈编译、后台作业或模型错误（模型接口异常时不二次调用模型，防止叠加超时）。"""
    info = state.get("error_info") or {}
    kind = info.get("kind")
    stage = info.get("stage") or "设计编译"
    code = str(info.get("code") or "").strip()
    steps_text = (state.get("spec_steps") or "").strip()

    # 1. 后台 CAD / COMSOL 作业执行失败：由专用诊断提示词生成面向用户的中文原因与建议
    if kind == "job_execution" or code in _JOB_ERROR_CODES:
        category = str(info.get("category") or "").strip()
        detail = str(info.get("detail") or "").strip()
        if code == "SOLVER_NOT_CONFIGURED":
            return {"answer": _JOB_ERROR_FALLBACKS["SOLVER_NOT_CONFIGURED"]}
        try:
            response = model().invoke([
                SystemMessage(content=JOB_ERROR_FEEDBACK_SYSTEM),
                HumanMessage(content=encode({
                    "stage": stage,
                    "error_code": code or "SOLVER_FAILED",
                    "category": category or "未分类",
                    "guidance": str(state.get("message") or "")[:1000],
                    "design_spec": state.get("spec"),
                    "error_detail": detail[:2200],
                })),
            ])
            explained = (response.text or "").strip()
            if explained:
                return {"answer": explained[:6000]}
        except Exception as exc:
            LOG.warning("error_feedback job diagnosis LLM polish failed: %s", exc)
        fallback = _JOB_ERROR_FALLBACKS.get(code, _JOB_ERROR_FALLBACKS["SOLVER_FAILED"])
        if "系统/算力环境" in category:
            fallback = f"后台{stage}遇到系统或算力环境异常（并非你的芯片参数问题），请稍后重试或联系管理员检查服务或 COMSOL 算力节点。"
        elif "超时" in category:
            fallback = f"后台{stage}执行超时，请稍后重试或适当简化模型复杂度。"
        return {"answer": fallback}

    # 2. 对话阶段 CAD / COMSOL 参数校验失败
    if kind == "validation":
        detail = str(info.get("detail") or "几何/参数校验未通过")
        try:
            response = model().invoke([
                SystemMessage(content=ERROR_FEEDBACK_SYSTEM),
                HumanMessage(content=encode({
                    "user_request": state.get("message", "")[:1000],
                    "design_spec": state.get("spec"),
                    "validation_error": detail,
                })),
            ])
            explained = (response.text or "").strip()
            if explained:
                return {"answer": explained[:6000]}
        except Exception as exc:
            LOG.warning("error_feedback LLM polish failed: %s", exc)
        return {"answer": _constraint_reply(detail)}

    # 3. 模型接口异常（直接查表返回，避免叠加超时）
    llm_code = code or "MODEL_REQUEST_FAILED"
    base_msg = LLM_ERROR_MESSAGES.get(llm_code, LLM_ERROR_MESSAGES["MODEL_REQUEST_FAILED"])
    extra_detail = str(info.get("detail") or "").strip()
    last_hint = str(info.get("last_validation_hint") or "").strip()

    parts = [f"在**{stage}**阶段未能完成：{base_msg}"]
    if extra_detail:
        parts.append(f"- 补充信息：{extra_detail}")
    if last_hint:
        parts.append(f"- 中断前最后一次校验提示：{last_hint}")
    if steps_text and stage != "需求理解（语言 Agent）":
        parts.append(f"\n---\n语言 Agent 已整理好的步骤（可直接回复“按上述步骤重试”）：\n{steps_text}")
    return {"answer": "\n".join(parts)[:6000]}


flow = StateGraph(State)
flow.add_node("language_agent", language_agent)
flow.add_node("cad_compiler", cad_compiler)
flow.add_node("comsol_agent", comsol_agent)
flow.add_node("error_feedback", error_feedback)

flow.add_edge(START, "language_agent")
flow.add_conditional_edges(
    "language_agent",
    _route_after_language,
    {
        "cad_compiler": "cad_compiler",
        "comsol_agent": "comsol_agent",
        "error_feedback": "error_feedback",
        END: END,
    },
)
flow.add_conditional_edges(
    "cad_compiler",
    _route_after_compiler,
    {
        "comsol_agent": "comsol_agent",
        "error_feedback": "error_feedback",
        END: END,
    },
)
flow.add_conditional_edges(
    "comsol_agent",
    _route_after_comsol,
    {"error_feedback": "error_feedback", END: END},
)
flow.add_edge("error_feedback", END)
graph = flow.compile()


def explain_results(parameters, metrics):
    response = model().invoke([
        SystemMessage(
            content="用中文给出简短的仿真指标解读与优化建议。只能引用输入中已有的数据，"
                    "不能把优化建议描述为已经验证。没有混合物种计算就不评估混合效率。"
                    "若参数或结果标注为 2D 仿真，解读压降时简短说明 2D 模型未计入上下壁面黏性阻力、压降仅供参考（如需精确压降可切换 3D 仿真）。"
                    "禁止使用 LaTeX 公式语法（如 \\times、\\mathrm、\\(...\\)），科学计数法与单位请使用纯文本 Unicode（如 9.70 × 10⁻¹¹ m³/s、μL/min、Pa）。"
        ),
        HumanMessage(content=encode({"parameters": parameters, "validated_metrics": metrics})),
    ])
    return response.text.strip()[:6000]


def _canonical_title_fallback(message: str) -> str | None:
    text = message.strip()
    if not text:
        return None
    lower = text.lower()
    if "圣诞树" in text or "梯度" in text:
        if "观察腔" in text:
            return "圣诞树梯度观察芯片"
        return "圣诞树浓度梯度芯片"
    if "鞘流" in text:
        return "鞘流聚焦微流控芯片"
    if "蛇形" in text:
        return "蛇形混合微流控芯片"
    if "96孔" in lower or "96 孔" in lower or "多孔" in text:
        return "多孔阵列微流控芯片"
    if "t型" in lower or "t 型" in lower:
        return "T型液滴生成芯片"
    if "y型" in lower or "y 型" in lower:
        return "Y型混合微流控芯片"
    return None


def summarize_title(message: str, answer: str = "") -> str:
    preset = _canonical_title_fallback(message)
    if preset:
        return preset[:18]

    response = model().invoke([
        SystemMessage(
            content="你是微流控芯片设计助手。请根据用户的芯片构型或核心用途，提炼简短准确的中文项目名称"
                    "（6到14个字，例如“T型液滴生成芯片”、“双入口混合芯片”、“挤压碰撞分流芯片”）。"
                    "只输出芯片或项目短名，不要拼接“仿真”“待确认”“运行”“设计”等流程状态词，不要引号、句号或多余解释。"
        ),
        HumanMessage(content=encode({"request": message[:1000], "assistant_reply": answer[:500]})),
    ])
    title = response.text.strip().strip('"\'“”《》。，、：: ')
    title = re.sub(r"(仿真|待确认|运行中|已确认|提交|设计)$", "", title).strip()
    return title[:18] if title else ""