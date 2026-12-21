"""Intent Router Agent (Fast Model Tier) for FlowChip Studio v2.0.

Classifies user intent into short-circuit paths:
- `qa_only`: Direct streaming/text answer (1 LLM call, skips compilers)
- `param_tweak` / `modify_current` / `new_design`: Structured `DesignSpec` -> CAD Agent
- `simulate_current`: Direct jump to COMSOL Agent
- Missing critical parameters or 2.5D multi-depth redline -> `ask_clarification`
"""
from __future__ import annotations

import json
import logging
from typing import Any, Callable

from pydantic import ValidationError

from backend.agents.state import (
    AskClarificationInput,
    DesignSpec,
    RunState,
    SubmitDesignSpecInput,
    format_clarification_reply,
    format_constraint_hint,
    invoke_llm,
    is_3d_sim_enabled,
    summarize_parent_design,
)
from backend.llm import error_code
from backend.llm_client import LLMMessage, ToolDef
from backend.storage import encode

LOG = logging.getLogger("flowchip.agent.router")

SUBMIT_DESIGN_SPEC_TOOL = ToolDef.from_pydantic(
    "submit_design_spec",
    "Submit a validated design or simulation specification to downstream CAD / COMSOL Agents.",
    SubmitDesignSpecInput,
)

ASK_CLARIFICATION_TOOL = ToolDef.from_pydantic(
    "ask_clarification",
    "Ask the user for missing dimensions, boundary conditions, or design choices using structured options.",
    AskClarificationInput,
)


def _router_system_prompt() -> str:
    if is_3d_sim_enabled():
        sim_rules = (
            "【五、COMSOL 仿真能力】\n"
            "- 支持单层芯片的稳态层流仿真（`laminar_flow`），支持 `2D`（默认，快速）和 `3D`（精细）。\n"
            "- 常温水/PBS 可默认密度 1000 kg/m³、动力黏度 0.001 Pa·s；出口参考压力默认 0 Pa。\n"
            "- 用户未说明 2D/3D 时将 `simulation_spec.dimension` 留 `null`（默认 2D）。"
        )
    else:
        sim_rules = (
            "【五、COMSOL 仿真能力】\n"
            "- 当前仅开放 2D 稳态层流仿真（`laminar_flow`）；若用户明确要求 3D 仿真，调用 `ask_clarification` 说明并提供 2D 或仅生成 CAD/STEP 选项。\n"
            "- 常温水/PBS 默认密度 1000 kg/m³、动力黏度 0.001 Pa·s；出口参考压力默认 0 Pa。"
        )

    return f"""你是 FlowChip Studio v2.0 的中文意图路由与需求理解 Agent。
你的职责：快速精准识别用户意图，决定走纯问答直出、发起简洁追问，还是提交结构化 `DesignSpec` 给下游编译器。
所有尺寸统一换算为微米（μm）：1 mm = 1000 μm，1 cm = 10000 μm。切勿宣称已完成 CAD 导出或 COMSOL 求解。

【一、平台能力红线（最高优先级）】
1. 当前仅支持**单层统一高度**流体域，不支持双层叠放/多深度微槽/3D立体交叉/阀门/多孔膜。
2. 遇到多深度/双层需求时，必须调用 `ask_clarification` 坦诚说明并给出 2–3 个单层替代方案。
3. 严禁编造缺失的关键尺寸或入口流量；有歧义时调用 `ask_clarification` 给出 2–4 个实用选项。

【二、意图分类与短链路由】
- 纯微流控知识问答、或仅咨询/解读 `last_simulation_summary` 中的历史仿真指标 → **直接用中文回复**（不要调用工具）。
- `param_tweak`：在当前已确认芯片上做轻量单参数微调（如改高度、改倒角、改单个通道宽/孔径）。
- `modify_current`：在当前已确认芯片基础上增删或调整结构。
- `new_design`：绘制全新芯片。
- `simulate_current`：保持当前几何不变，仅配置或更新 COMSOL 层流仿真。

【三、建模模式选择（`preferred_mode` + `pattern_tags`）】
- 经典直道/T型/Y型 → `classic`
- 简单顺序拼接 → `modular`
- 多孔/腔室/蛇形/分流树/圣诞树梯度/微柱阵列/螺旋/平行阵列 → `blocks`（并填写 `pattern_tags` 如 `['gradient_tree']`、`['pillar_dld']`、`['spiral']`）
- 复杂/创新非标结构（如 Tesla 阀、液滴捕获微陷阱阵、放射状类器官芯片、贝塞尔曲线流道、复杂布尔组合）→ `script`（`pattern_tags=['complex_script']`），由下游 `MicrofluidicsKernel` 参数化脚本引擎生成！

【四、倒角规则（`fillet_radius_um`）】
- 明确给出数值 → 填该正数；要求平滑/圆角但未给数字 → 按主通道宽的 25%–35% 填入；明确要求去掉圆角 → 填 `0`；未提及 → 留 `null`。

{sim_rules}

【六、输出要求】
- 需求清晰时调用 `submit_design_spec`，`summary_steps` 用 2–5 条简短中文要点概括本次实际要做的结构与尺寸。
"""


def run_router_agent(state: RunState, get_model: Callable[..., Any]) -> RunState:
    llm = get_model(tier="fast").bind_tools([SUBMIT_DESIGN_SPEC_TOOL, ASK_CLARIFICATION_TOOL])
    parent_payload = summarize_parent_design(state.get("parent"))
    messages: list[Any] = [
        LLMMessage(role="system", content=_router_system_prompt()),
        LLMMessage(
            role="user",
            content=encode({
                "history": state.get("history") or [],
                "confirmed_parent": parent_payload,
                "last_simulation_summary": state.get("last_simulation_summary"),
                "request": state.get("message", ""),
            }),
        ),
    ]

    truncated_retried = False
    for _ in range(4):
        try:
            response = invoke_llm(llm, messages, "language")
        except Exception as exc:
            code = error_code(exc)
            LOG.error("router_agent LLM error: %s (%s: %s)", code, type(exc).__name__, exc)
            return {
                "spec": None,
                "error_info": {
                    "kind": "llm_error",
                    "stage": "需求理解（路由 Agent）",
                    "code": code,
                },
            }

        tool_calls = getattr(response, "tool_calls", None) or []
        invalid_calls = getattr(response, "invalid_tool_calls", None) or []
        if not tool_calls:
            if invalid_calls:
                messages.append(LLMMessage(role="assistant", content="（上轮工具调用格式无效）"))
                messages.append(
                    LLMMessage(
                        role="user",
                        content=f"Malformed tool call ({encode(invalid_calls)}). Call `submit_design_spec` or `ask_clarification` cleanly.",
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
                            content="Reply was truncated. Keep concise and call `submit_design_spec` or `ask_clarification`.",
                        )
                    )
                    continue
                return {
                    "spec": None,
                    "error_info": {"kind": "llm_error", "stage": "需求理解（路由 Agent）", "code": "MODEL_MAX_TOKENS"},
                }
            if text:
                return {"answer": text[:6000], "spec": None, "error_info": None}
            return {
                "spec": None,
                "error_info": {
                    "kind": "llm_error",
                    "stage": "需求理解（路由 Agent）",
                    "code": "MODEL_REQUEST_FAILED",
                    "detail": f"模型返回空内容（finish_reason={finish_reason or 'unknown'}）",
                },
            }

        for call in tool_calls:
            args = call.get("args") if isinstance(call.get("args"), dict) else {}
            if call.get("name") == "ask_clarification":
                return {
                    "answer": format_clarification_reply(getattr(response, "text", "") or "", args),
                    "spec": None,
                    "error_info": None,
                }
            if call.get("name") == "submit_design_spec":
                try:
                    raw_spec = args.get("spec") if "spec" in args else args
                    if isinstance(raw_spec, str):
                        raw_spec = json.loads(raw_spec)
                    parsed_spec = DesignSpec.model_validate(raw_spec)
                except (ValidationError, json.JSONDecodeError, ValueError) as exc:
                    messages.append(
                        LLMMessage(role="assistant", content=getattr(response, "text", "") or "", tool_calls=tool_calls)
                    )
                    for other_call in tool_calls:
                        msg = (
                            f"DesignSpec validation failed: {format_constraint_hint(exc)}. Fix and call `submit_design_spec` again."
                            if other_call["id"] == call["id"]
                            else "Skipped due to validation error in sibling tool call."
                        )
                        messages.append(LLMMessage(role="tool", content=msg, tool_call_id=other_call["id"]))
                    break
                steps = str(args.get("summary_steps") or getattr(response, "text", "") or "").strip()
                spec_dict = parsed_spec.model_dump(mode="json")
                if spec_dict.get("intent") == "simulate_current":
                    spec_dict["request_simulation"] = True
                return {
                    "spec": spec_dict,
                    "spec_steps": steps[:2000],
                    "error_info": None,
                }
        else:
            messages.append(
                LLMMessage(role="assistant", content=getattr(response, "text", "") or "", tool_calls=tool_calls)
            )
            for call in tool_calls:
                messages.append(LLMMessage(role="tool", content="请继续完成需求单或追问。", tool_call_id=call["id"]))

    return {
        "spec": None,
        "error_info": {
            "kind": "validation",
            "stage": "需求单整理",
            "detail": "未能解析出完整的设计或仿真需求单，请明确芯片结构类型与关键参数。",
        },
    }
