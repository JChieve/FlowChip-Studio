import copy
import json
import logging
import os
import re
import time
from typing import Any, Literal, TypedDict

from backend.llm_client import HumanMessage, SystemMessage, tool
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from backend.llm import create_model, record_usage
from backend.schema import BlockElement, BlocksPattern, Design, Length, Simulation
from backend.storage import encode
from engineering.cad import lint_design, preview as cad_preview

LOG = logging.getLogger("flowchip.agent")

_INLET_NAME_RE = re.compile(r"^(inlet|in_|\bin\b|input|feed|sample|sheath)")
_JOB_ERROR_CODES = {"CAD_FAILED", "SOLVER_FAILED", "SOLVER_TIMEOUT", "SOLVER_NOT_CONFIGURED"}
_PARENT_SUMMARY_THRESHOLD = 12_000
_3D_SIM_BLOCKED_MSG = (
    "当前在线算力节点受硬件资源限制，暂仅开放 **2D 层流仿真**，暂不支持在线 3D 求解。\n\n"
    "您可以：\n"
    "- 直接回复「改用 2D 仿真」，在平台快速验证流场分布与分流情况；\n"
    "- 或先确认生成 CAD，下载 3D STEP 模型文件到本地 COMSOL 进行 3D 求解。"
)


def _is_3d_sim_enabled() -> bool:
    return (os.getenv("FLOWCHIP_ENABLE_3D_SIM") or "0").strip().lower() in {"1", "true", "yes", "on"}


def language_simulation_rules() -> str:
    if _is_3d_sim_enabled():
        sim_section = (
            "【五、COMSOL 仿真能力与参数】\n"
            "- 支持单层芯片的稳态层流仿真（`laminar_flow`），支持 `2D`（默认，快速）和 `3D`（精细，较慢）。\n"
            "- 必需参数：流体物性（若为常温水/PBS，可直接用密度 1000 kg/m³、动力黏度 0.001 Pa·s）、各入口流量（μL/min）、出口参考压力（默认 0 Pa）。\n"
            "- 用户未说明 2D/3D 时将 `simulation_spec.dimension` 留 `null`（默认 2D），不要仅为了问 2D/3D 而打断流程；若本身需要追问流量/物性，可附带 `dimension` 选项 `['2D 仿真（默认，快速）', '3D 仿真（精细，耗时较长）']`。"
        )
    else:
        sim_section = (
            "【五、COMSOL 仿真能力与参数】\n"
            "- 当前在线算力节点**仅支持单层芯片的 2D 稳态层流仿真（`laminar_flow`）**，暂不开放 3D 在线仿真。\n"
            "- 若用户明确要求 3D 仿真，切勿答应或提交 3D 仿真需求，请调用 `ask_clarification` 说明当前仅开放 2D 在线仿真，并提供选项 `['改用 2D 仿真运行', '仅生成 CAD / 3D STEP 文件（不仿真）']`。\n"
            "- 必需参数：流体物性（若为常温水/PBS，可直接用密度 1000 kg/m³、动力黏度 0.001 Pa·s）、各入口流量（μL/min）、出口参考压力（默认 0 Pa）。\n"
            "- `simulation_spec.dimension` 固定留 `null` 或填 `\"2D\"`，不要向用户询问 2D 还是 3D。"
        )

    return sim_section


def simulation_dimension_rules() -> str:
    if _is_3d_sim_enabled():
        dim_rule = (
            "2. Simulation dimension (`dimension`):\n"
            "   - Default to `\"2D\"` (fast, suitable for flow distribution, streamlines, and splitting checks) whenever the user did not explicitly specify 2D or 3D.\n"
            "   - If the user explicitly requested 3D simulation, set `dimension=\"3D\"`.\n"
            "   - Do NOT call `ask_clarification` solely to ask 2D vs 3D; however, if you already need to call `ask_clarification` for missing flow rate or fluid properties and dimension was not specified, include a `dimension` option (`['2D 仿真（默认，快速）', '3D 仿真（精细，耗时较长）']`).\n"
            "   - Always mention the selected dimension (`2D` or `3D`) in `summary_note`; if using default `2D`, briefly note that the user can reply \"改为 3D 仿真\" if full 3D pressure-drop accuracy is required."
        )
    else:
        dim_rule = (
            "2. Simulation dimension (`dimension`):\n"
            "   - Online 3D simulation is currently DISABLED due to compute hardware limits. Always set `dimension=\"2D\"`.\n"
            "   - Do NOT offer 3D options in `ask_clarification` and do NOT tell the user to reply \"改为 3D 仿真\" in `summary_note`."
        )

    return dim_rule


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
   - 如果属于芯片几何、端口选区、网格畸变、层流不收敛或质量/网格误差超标，用大白话说明最可能卡在哪里，并结合当前参数给出 1~2 条具体可操作的修改建议（如调小入口流量、加宽狭窄流道或关闭单次网格加密检查等）；
   - 如果报错信息不足以确定根因，请坦诚说明暂无法定位具体原因，不要编造。
2. 严禁输出服务器绝对路径、内部环境变量名、代码函数名或 Python/Java 原始堆栈。
3. 禁止使用 LaTeX 公式语法，单位与数值用纯文本 Unicode（如 μm、μL/min、Pa）。"""

LLM_ERROR_MESSAGES = {
    "PI_RUNTIME_UNAVAILABLE": "多 Agent 协作引擎无法启动或通信中断，请检查本地运行环境或重新安装完整发行包。",
    "MODEL_TIMEOUT": (
        "上游模型响应超时（`MODEL_TIMEOUT`）。可能原因：当前结构参数较复杂、或所选模型接口拥堵。"
        "建议：点击重试；若为多排重复阵列，可确认按“单排单元 + 阵列复制”生成，或临时切换响应更快的模型。"
    ),
    "MODEL_RATE_LIMITED": "上游模型接口触发限流（`MODEL_RATE_LIMITED`），请等待几十秒后重试或切换其他模型。",
    "MODEL_AUTH_FAILED": "模型 API 鉴权失败（`MODEL_AUTH_FAILED`），请检查「模型设置」中的 API Key 与接口地址是否正确。",
    "MODEL_INSUFFICIENT_BALANCE": "模型 API 账户余额不足或额度已用完（`HTTP 402`），请前往对应 API 服务商后台充值或切换其他模型连接。",
    "MODEL_OR_ENDPOINT_NOT_FOUND": "未找到对应的模型或接口路径（`MODEL_OR_ENDPOINT_NOT_FOUND`），请核对模型名称与 Base URL。",
    "MODEL_BAD_REQUEST": "上游模型拒绝了本次请求格式（`MODEL_BAD_REQUEST`），请检查当前模型是否支持工具调用（Function Calling）及输出额度限制。",
    "MODEL_UPSTREAM_ERROR": "模型服务商端临时异常（`MODEL_UPSTREAM_ERROR`），请稍后重试或切换备用模型。",
    "MODEL_CONNECTION_ERROR": "无法连接到模型接口（`MODEL_CONNECTION_ERROR`），请检查服务器网络或代理连通性。",
    "MODEL_MAX_TOKENS": "模型单次输出达到长度上限被截断。请在「执行流程」中查看详情，或在模型设置中调大单次最大输出量（建议 16384 或 32768）或切换更快的编程模型后重试。",
    "MODEL_REQUEST_FAILED": "调用模型接口失败（`MODEL_REQUEST_FAILED`），请稍后重试或检查模型配置。",
    "INTERNAL_ERROR": "后端处理时发生内部异常（`INTERNAL_ERROR`），请稍后重试或联系技术支持查看后台运行日志。",
}

_JOB_ERROR_FALLBACKS = {
    "SOLVER_NOT_CONFIGURED": "当前服务端尚未配置可用的 COMSOL 求解环境（并非您的芯片参数问题），请联系管理员检查算力配置后再重试。",
    "SOLVER_TIMEOUT": "COMSOL 求解超时。可能是远端算力节点繁忙/未响应，或当前模型网格过密。建议稍后重试或适当简化结构复杂度。",
    "CAD_FAILED": "后台 CAD 几何导出失败。建议检查是否存在极窄流道、重叠孔洞或未连通区域，调整尺寸后重新提交。",
    "SOLVER_FAILED": "COMSOL 仿真未能顺利完成。可能是算力节点执行异常，或当前几何/流量条件下未能收敛；建议稍后重试，或适当降低入口流量后验证。",
}


def model():
    return create_model()


def _invoke_llm(runnable, messages, stage: str):
    t0 = time.monotonic()
    response = runnable.invoke(messages)
    latency_ms = int((time.monotonic() - t0) * 1000)
    record_usage(response, stage=stage, latency_ms=latency_ms)
    return response


class ClarificationItem(BaseModel):
    id: str = Field(description="简短英文标识，如 channel_height 或 inlet_flow")
    label: str = Field(description="中文问题标题，如 通道高度 或 入口流量")
    options: list[str] = Field(default_factory=list, description="2到4个推荐选项，如 ['5 μL/min', '10 μL/min', '20 μL/min']")
    unit: str = Field(default="", description="单位提示，如 μm、μL/min 或 Pa，无则留空")
    placeholder: str = Field(default="自定义输入", description="自定义输入框占位提示")


class SimulationSpec(BaseModel):
    physics: Literal["laminar_flow"] = "laminar_flow"
    dimension: Literal["2D", "3D"] | None = Field(default=None, description="仿真维度：2D（默认，快速）或 3D（需服务端开启）")
    fluid_name: str = Field(default="", max_length=64, description="流体名称，如 水、PBS、培养基等")
    density_kg_m3: float | None = Field(default=None, gt=0, le=25000)
    dynamic_viscosity_pa_s: float | None = Field(default=None, gt=0, le=1000)
    inlet_mode: Literal["flow_rate", "pressure"] | None = Field(default=None, description="入口驱动方式：flow_rate（恒流）或 pressure（恒压）")
    inlet_flow_ul_min: list[float] | None = Field(default=None, description="各入口流量列表（μL/min）")
    inlet_pressure_pa: list[float] | None = Field(default=None, description="各入口驱动压力列表（Pa，仅 inlet_mode=pressure 时使用）")
    outlet_pressure_pa: float | None = Field(default=None, ge=-1e7, le=1e7)
    shallow_channel: bool | None = Field(default=None, description="2D 浅通道近似（宽扁微流道建议 true）")
    mesh_level: int | None = Field(default=None, ge=1, le=9, description="可选网格精细度 1..9（3 极细 / 5 常规 / 6 较粗）")
    notes: str = Field(default="", max_length=300, description="端口流量分配、网格精度或单单元抽样等补充说明")


class DesignSpec(BaseModel):
    intent: Literal["new_design", "modify_current", "simulate_current"] = "new_design"
    preferred_mode: Literal["script", "blocks", "modular", "classic"] = "script"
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
    assertions: dict[str, int | float | bool | str] | None = Field(
        default=None,
        description="可选确定性几何验收断言（如 min_inlets, min_outlets, equal_inlet_outlet_leads, min_hole_count, expected_layers），由内核 10ms 硬校验",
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


def _summarize_parent_design(parent: dict[str, Any] | None) -> dict[str, Any] | None:
    """极端超长 JSON 时的降级摘要，避免超出上下文窗口。"""
    if not isinstance(parent, dict):
        return None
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
            item: dict[str, Any] = {"kind": el.get("kind"), "key": _element_key(el)}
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
    elif isinstance(geom.get("segments"), list):
        summary["segments_count"] = len(geom["segments"])
        summary["segments"] = geom["segments"][:30]
    elif parent.get("chip_type") == "script":
        summary["geometry"] = {k: v for k, v in geom.items() if k != "script_code" and v is not None}
        summary["source_length"] = len(geom.get("script_code") or "")
    else:
        summary["geometry"] = geom
    return summary


def _summarize_compiled_design(design_dict: dict[str, Any]) -> str:
    """基于实际校验通过的工程参数生成简洁核对摘要，避免文案与实际 CAD 脱节。"""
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
    elif chip_type == "modular":
        parts.append(f"顺序段数 {len(geom.get('segments') or [])}")
    elif chip_type == "script":
        parts.append(geom.get("script_summary") or "参数化脚本")
    else:
        parts.append(f"经典构型 {chip_type}")
    return "实际生效参数（" + "；".join(parts) + "）"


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
            0.0 if patch_obj.fillet_radius_um <= 0 else patch_obj.fillet_radius_um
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
def submit_design_spec(
    summary_steps: str,
    spec: DesignSpec,
    acknowledge_physics_risks: bool = False,
) -> str:
    """Submit a validated design/simulation specification to downstream CAD or COMSOL Agents.
    Set acknowledge_physics_risks=True only when the user has already confirmed proceeding despite physics/fabrication warnings.
    """
    return "需求单已提交下游处理"


@tool
def ask_clarification(summary: str, questions: list[ClarificationItem] | None = None) -> str:
    """Reply to the user for engineering Q&A/discussion (questions=[]) or ask for missing dimensions, boundary conditions, or design confirmation using structured options."""
    return "待用户确认或补充"


@tool
def propose_design(design: Design) -> str:
    """Validate a complete CAD geometry design. Does not run engineering tools."""
    return "几何参数已校验"


@tool
def patch_blocks(patch: BlocksPatchInput) -> str:
    """Incrementally patch an existing `blocks` confirmed_parent design without rewriting the whole JSON."""
    return "几何增量修改已校验"


class CadScriptInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    channel_height: Length = Field(description="Uniform single-layer channel height in um")
    fillet_radius_um: float | None = Field(default=None, ge=0.0, le=5000.0, allow_inf_nan=False)
    script_summary: str = Field(min_length=1, max_length=400, description="Brief Chinese summary of the scripted geometry")
    key_params: dict[str, str] | None = Field(
        default=None,
        max_length=20,
        description="3-12 concise Chinese parameter name -> formatted value pairs tailored to this chip (e.g. {'主腔室尺寸': '3000 × 800 μm', '微柱直径': '40 μm', '偏移周期': 'N = 10'})",
    )
    script_code: str = Field(
        min_length=20,
        max_length=40_000,
        description="Python code defining `def build(chip: ChipBuilder): ...` using MicrofluidicsKernel",
    )

    @model_validator(mode="before")
    @classmethod
    def _trim_key_params(cls, data: Any) -> Any:
        if isinstance(data, dict) and isinstance(data.get("key_params"), dict):
            kp = {
                str(k).strip()[:64]: str(v).strip()[:120]
                for k, v in data["key_params"].items()
                if str(k).strip() and v is not None and str(v).strip()
            }
            if len(kp) > 20:
                kp = dict(list(kp.items())[:20])
            data = dict(data, key_params=kp or None)
        return data


@tool
def propose_cad_script(script: CadScriptInput) -> str:
    """Validate a parametric Python CAD script using MicrofluidicsKernel and GeometryLinter."""
    return "参数化脚本几何已校验"


def validate_cad_script_proposal(args: dict[str, Any], spec: dict[str, Any]) -> Design:
    return inspect_cad_script(args, spec)[0]


def inspect_cad_script(args: dict[str, Any], spec: dict[str, Any]) -> tuple[Design, dict]:
    raw = args.get("script") if isinstance(args, dict) and "script" in args else args
    if isinstance(raw, str):
        raw = json.loads(raw)
    script_obj = CadScriptInput.model_validate(raw)
    fillet = script_obj.fillet_radius_um
    if fillet is None and spec.get("fillet_radius_um") is not None:
        sf = float(spec["fillet_radius_um"])
        fillet = 0.0 if sf <= 0 else sf
    design = Design.model_validate({
        "chip_type": "script",
        "geometry": {
            "unit": "um",
            "channel_height": script_obj.channel_height,
            "fillet_radius_um": fillet,
            "script_code": script_obj.script_code,
            "script_summary": script_obj.script_summary,
            "key_params": script_obj.key_params,
        },
        "simulation": None,
    })
    report = lint_design(design)
    if not report.ok:
        raise ValueError(report.to_prompt_feedback())
    from engineering.cad.sandbox import find_unused_chip_params
    unused_params = find_unused_chip_params(script_obj.script_code)
    if unused_params:
        raise ValueError(
            f"脚本声明了参数化变量 {', '.join(unused_params)}（chip.param），但在几何代码中从未使用（疑似仍写死了旧常量）；"
            "请把对应坐标/尺寸改为引用这些变量后再提交。"
        )
    return design, report.summary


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


def _humanize_constraint_hint(hint: str) -> str:
    """Strip internal agent tool instructions and translate raw linter diagnostics to concise Chinese."""
    lines = [ln.strip() for ln in (hint or "").splitlines() if ln.strip()]
    cleaned_lines = [
        ln
        for ln in lines
        if not any(tok in ln for tok in ("cad_workspace", "patch 操作", "再 finalize"))
    ]
    raw = "\n".join(cleaned_lines).strip()
    if not raw:
        return "几何拓扑或端口边界未满足工程约束。"

    low = raw.lower()
    if "disconnected_regions" in low:
        m_cnt = re.search(r"split into\s+(\d+)\s+disconnected", raw, re.IGNORECASE)
        m_gap = re.search(r"gap_to_main=([0-9.]+)\s*um", raw, re.IGNORECASE)
        cnt_txt = f"分裂为 {m_cnt.group(1)} 个互不连通的区域" if m_cnt else "存在互不连通的孤立区域"
        gap_txt = f"（局部断口间距约 {m_gap.group(1)} μm）" if m_gap else ""
        return f"流体域拓扑不连通：主流道{cnt_txt}{gap_txt}。"
    if "port_not_on_boundary" in low or "port_outside" in low or "outside fluid" in low:
        return "进出口端口位置未贴合流体域外边界，无法建立有效边界条件。"
    if "self_intersection" in low or "invalid geometry" in low:
        return "流道轮廓存在自交或无效多边形边界。"
    if "empty" in low or "zero_area" in low or "no fluid" in low:
        return "生成的有效流体域面积为空，请检查通道尺寸或布尔相减范围。"
    if "timeout" in low or "timed out" in low or ("exceeded" in low and "s timeout" in low):
        return "几何脚本编译耗时超过安全上限。"
    # Strip English-only linter coaching tail if present
    raw = re.sub(r"Locate the island[\s\S]*$", "", raw).strip()
    return raw[:500]


def _constraint_reply(hint: str) -> str:
    reason = _humanize_constraint_hint(hint)
    return (
        "当前自动生成的几何草稿尚未通过工程规范校验，暂未提交生成：\n\n"
        f"- 校验原因：{reason}\n\n"
        "本轮自动修正已达到重试上限。您可以发送「继续草稿」让系统继续尝试修复，或新建对话重新生成。"
    )[:6000]


def _format_clarification_reply(lead_text: str, args: dict[str, Any]) -> str:
    """优先使用工具参数 summary，避免与模型正文重复输出两遍相同的追问文案；无选项时作为纯工程对话返回。"""
    summary = str(args.get("summary") or "").strip()
    text = summary or lead_text.strip() or "请补充以下关键参数（也可直接在下方打字描述）："
    questions = [q for q in (args.get("questions") or []) if isinstance(q, dict)]
    if not questions:
        return text[:6000]
    payload = json.dumps({"questions": questions}, ensure_ascii=False)
    return f"{text}\n\n```flowchip-options\n{payload}\n```"[:6000]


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


def validate_cad_proposal(args: dict, spec: dict, effective_parent: dict | None) -> Design:
    raw = args.get("design") if isinstance(args, dict) else None
    if raw is None and isinstance(args, dict) and "chip_type" in args:
        raw = args
    if isinstance(raw, str):
        raw = json.loads(raw)
    if isinstance(raw, dict):
        raw["simulation"] = None
        geom = raw.get("geometry")
        if isinstance(geom, dict):
            spec_fillet = spec.get("fillet_radius_um")
            if spec_fillet is not None:
                geom["fillet_radius_um"] = 0.0 if float(spec_fillet) <= 0 else float(spec_fillet)
            elif "fillet_radius_um" in geom and geom["fillet_radius_um"] is not None:
                geom["fillet_radius_um"] = (
                    0.0 if float(geom["fillet_radius_um"]) <= 0 else float(geom["fillet_radius_um"])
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
    return design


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


def prepare_simulation(state: State) -> dict:
    base_design = copy.deepcopy(state.get("draft_design") or state.get("parent"))
    if not isinstance(base_design, dict):
        return {
            "answer": "当前还没有可仿真的芯片几何结构。请先描述芯片构型与尺寸生成 CAD，再配置 COMSOL 仿真。",
            "error_info": None,
        }

    spec = state.get("spec") or {}
    cad_summary = (state.get("cad_summary") or state.get("spec_steps") or "").strip()

    # 3D 仿真开关关闭时，入口处直接拦截显式 3D 仿真需求
    spec_dim = (spec.get("simulation_spec") or {}).get("dimension") if isinstance(spec, dict) else None
    if not _is_3d_sim_enabled() and str(spec_dim or "").upper() == "3D":
        prefix = f"{cad_summary}\n\n---\n" if (state.get("draft_design") and cad_summary) else ""
        return {
            "answer": f"{prefix}{_3D_SIM_BLOCKED_MSG}"[:6000],
            "error_info": None,
        }

    ports_info, geom_summary = _inspect_geometry_for_comsol(base_design)
    return {
        "user_request": state.get("message", ""),
        "design_spec": spec,
        "geometry_summary": geom_summary,
        "geometry_ports": ports_info,
        "base_design": base_design,
    }


def validate_simulation(state: State, payload: dict, args: dict, text: str) -> dict:
    base_design = payload["base_design"]
    ports_info = payload["geometry_ports"]
    spec_dim = (payload["design_spec"].get("simulation_spec") or {}).get("dimension")
    cad_summary = (state.get("cad_summary") or state.get("spec_steps") or "").strip()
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

    raw_sim = args.get("simulation") if "simulation" in args else args
    if isinstance(raw_sim, str):
        raw_sim = json.loads(raw_sim)
    if isinstance(raw_sim, dict):
        if not _is_3d_sim_enabled() and str(raw_sim.get("dimension") or "").upper() == "3D":
            prefix = f"{cad_summary}\n\n---\n" if (state.get("draft_design") and cad_summary) else ""
            return {
                "answer": f"{prefix}{_3D_SIM_BLOCKED_MSG}"[:6000],
                "error_info": None,
            }
        if not raw_sim.get("dimension"):
            raw_sim["dimension"] = (spec_dim if _is_3d_sim_enabled() else None) or "2D"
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
    is_pressure_mode = sim_obj.inlet_mode == "pressure"
    inlet_values = (sim_obj.inlet_pressure_pa or []) if is_pressure_mode else sim_obj.inlet_flow_ul_min
    inlet_field = "inlet_pressure_pa" if is_pressure_mode else "inlet_flow_ul_min"
    if sim_obj.inlet_port_names:
        if len(sim_obj.inlet_port_names) != len(inlet_values):
            raise ValueError(
                f"inlet_port_names has {len(sim_obj.inlet_port_names)} port(s) "
                f"({sim_obj.inlet_port_names}), but {inlet_field} has "
                f"{len(inlet_values)} value(s)."
            )
    elif available_port_names and not inlet_ports:
        raise ValueError(
            f"Port names {sorted(available_port_names)} do not match standard inlet prefixes; "
            "explicitly specify `inlet_port_names` and `outlet_port_names` from `geometry_ports`."
        )
    elif inlet_ports and not sim_obj.single_unit_only and len(inlet_ports) != len(inlet_values):
        raise ValueError(
            f"Geometry has {len(inlet_ports)} inlet port(s) "
            f"({[p.get('name') for p in inlet_ports]}), "
            f"but {inlet_field} has {len(inlet_values)} value(s). "
            f"Match {inlet_field} to the actual inlet ports or call `ask_clarification`."
        )
    merged = copy.deepcopy(base_design)
    merged["simulation"] = sim_obj.model_dump(mode="json", exclude_none=True)
    final_design = Design.model_validate(merged)
    sim_note = str(args.get("summary_note") or (text or "")).strip()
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
            response = _invoke_llm(model(), [
                SystemMessage(content=JOB_ERROR_FEEDBACK_SYSTEM),
                HumanMessage(content=encode({
                    "stage": stage,
                    "error_code": code or "SOLVER_FAILED",
                    "category": category or "未分类",
                    "guidance": str(state.get("message") or "")[:1000],
                    "design_spec": state.get("spec"),
                    "error_detail": detail[:2200],
                })),
            ], "error_feedback")
            explained = (response.text or "").strip()
            if explained:
                return {"answer": explained[:6000]}
        except Exception as exc:
            LOG.warning("error_feedback job diagnosis LLM polish failed: %s", exc)
        fallback = _JOB_ERROR_FALLBACKS.get(code, _JOB_ERROR_FALLBACKS["SOLVER_FAILED"])
        if "系统/算力环境" in category:
            fallback = f"后台{stage}遇到系统或算力环境异常（并非您的芯片参数问题），请稍后重试或联系管理员检查服务或 COMSOL 算力节点。"
        elif "超时" in category:
            fallback = f"后台{stage}执行超时，请稍后重试或适当简化模型复杂度。"
        return {"answer": fallback}

    # 2. 对话阶段 CAD / COMSOL 参数校验失败
    if kind == "validation":
        detail = str(info.get("detail") or "几何/参数校验未通过")
        try:
            response = _invoke_llm(model(), [
                SystemMessage(content=ERROR_FEEDBACK_SYSTEM),
                HumanMessage(content=encode({
                    "user_request": state.get("message", "")[:1000],
                    "design_spec": state.get("spec"),
                    "validation_error": detail,
                })),
            ], "error_feedback")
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
        parts.append(f"\n---\n设计总控已整理好的建模步骤（可直接回复「按上述步骤重试」）：\n{steps_text}")
    return {"answer": "\n".join(parts)[:6000]}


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

    response = _invoke_llm(model(), [
        SystemMessage(
            content="你是微流控芯片设计助手。请根据用户的芯片构型或核心用途，提炼简短准确的中文项目名称"
                    "（6到14个字，例如“T型液滴生成芯片”、“双入口混合芯片”、“挤压碰撞分流芯片”）。"
                    "只输出芯片或项目短名，不要拼接“仿真”“待确认”“运行”“设计”等流程状态词，不要引号、句号或多余解释。"
        ),
        HumanMessage(content=encode({"request": message[:1000], "assistant_reply": answer[:500]})),
    ], "title")
    title = response.text.strip().strip('"\'“”《》。，、：: ')
    title = re.sub(r"(仿真|待确认|运行中|已确认|提交|设计)$", "", title).strip()
    return title[:18] if title else ""
