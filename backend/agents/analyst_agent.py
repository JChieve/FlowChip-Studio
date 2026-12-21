"""Feedback, Simulation Result Analyst, and Title Summarizer (Fast Model Tier)."""
from __future__ import annotations

import logging
import re
from typing import Any, Callable

from backend.agents.state import RunState, invoke_llm, is_3d_sim_enabled
from backend.llm_client import LLMMessage
from backend.storage import encode

LOG = logging.getLogger("flowchip.agent.analyst")

_JOB_ERROR_CODES = {"CAD_FAILED", "SOLVER_FAILED", "SOLVER_TIMEOUT", "SOLVER_NOT_CONFIGURED"}

ERROR_FEEDBACK_SYSTEM = """你是 FlowChip Studio 的中文语言解释 Agent。
CAD 编译或 COMSOL 仿真参数校验节点刚返回了失败信息。请把底层技术报错翻译成简洁、友好的中文提示（150~260 字以内）：
1. 用大白话说明是哪一处尺寸、间距、拓扑或边界条件约束没通过；
2. 给出 2~3 条可直接执行的修改建议；
3. 不要暴露内部代码变量名或堆栈，不要编造未经验证的数值。"""

JOB_ERROR_FEEDBACK_SYSTEM = """你是 FlowChip Studio 的中文工程诊断助手。
后台 CAD 导出或 COMSOL 仿真任务刚刚执行失败。请根据错误码、初步分类、报错摘要和当前设计参数，输出 120~260 字的简洁中文诊断与建议：
1. 若属于系统/算力环境/连接故障，明确告知用户“这不是你的芯片参数设计问题”；
2. 若属于几何、端口、网格或层流收敛问题，用大白话指出最可能原因并给出 1~2 条具体可操作建议；
3. 严禁输出服务器路径、内部环境变量名或原始堆栈；禁止使用 LaTeX 语法。"""

LLM_ERROR_MESSAGES = {
    "MODEL_TIMEOUT": "上游模型响应超时（`MODEL_TIMEOUT`）。建议点击重试，或临时切换响应更快的模型。",
    "MODEL_RATE_LIMITED": "上游模型接口触发限流（`MODEL_RATE_LIMITED`），请等待几十秒后重试或切换其他模型。",
    "MODEL_AUTH_FAILED": "模型 API 鉴权失败（`MODEL_AUTH_FAILED`），请检查「模型设置」中的 API Key 与接口地址。",
    "MODEL_OR_ENDPOINT_NOT_FOUND": "未找到对应的模型或接口路径（`MODEL_OR_ENDPOINT_NOT_FOUND`），请核对模型名称与 Base URL。",
    "MODEL_BAD_REQUEST": "上游模型拒绝了本次请求格式（`MODEL_BAD_REQUEST`），请检查模型是否支持工具调用。",
    "MODEL_UPSTREAM_ERROR": "模型服务商端临时异常（`MODEL_UPSTREAM_ERROR`），请稍后重试或切换备用模型。",
    "MODEL_CONNECTION_ERROR": "无法连接到模型接口（`MODEL_CONNECTION_ERROR`），请检查网络或代理连通性。",
    "MODEL_MAX_TOKENS": "模型输出达到 `max_tokens` 上限被截断，请在模型设置中调大 `max_tokens`（建议 8192）后重试。",
    "MODEL_REQUEST_FAILED": "调用模型接口失败（`MODEL_REQUEST_FAILED`），请稍后重试或检查模型配置。",
    "INTERNAL_ERROR": "后端处理时发生内部异常（`INTERNAL_ERROR`），请查看本地 worker 日志。",
}

_JOB_ERROR_FALLBACKS = {
    "SOLVER_NOT_CONFIGURED": "当前尚未配置可用的 COMSOL 求解环境（并非你的芯片参数问题），请检查本机 COMSOL 安装或算力节点配置。",
    "SOLVER_TIMEOUT": "COMSOL 求解超时。建议稍后重试或适当简化结构/网格复杂度。",
    "CAD_FAILED": "后台 CAD 几何导出失败。建议检查是否存在极窄流道、重叠孔洞或未连通区域。",
    "SOLVER_FAILED": "COMSOL 仿真未能顺利完成。建议稍后重试，或适当降低入口流量后验证。",
}


def run_error_feedback(state: RunState, get_model: Callable[..., Any]) -> RunState:
    info = state.get("error_info") or {}
    kind = info.get("kind") or "llm_error"
    stage = info.get("stage") or "设计编译"
    code = str(info.get("code") or "").strip()
    steps_text = (state.get("spec_steps") or "").strip()

    if kind == "job_execution" or code in _JOB_ERROR_CODES:
        category = str(info.get("category") or "").strip()
        detail = str(info.get("detail") or "").strip()
        if code == "SOLVER_NOT_CONFIGURED":
            return {"answer": _JOB_ERROR_FALLBACKS["SOLVER_NOT_CONFIGURED"]}
        try:
            response = invoke_llm(
                get_model(tier="fast"),
                [
                    LLMMessage(role="system", content=JOB_ERROR_FEEDBACK_SYSTEM),
                    LLMMessage(
                        role="user",
                        content=encode({
                            "stage": stage,
                            "error_code": code or "SOLVER_FAILED",
                            "category": category or "未分类",
                            "guidance": str(state.get("message") or "")[:1000],
                            "design_spec": state.get("spec"),
                            "error_detail": detail[:2200],
                        }),
                    ),
                ],
                "error_feedback",
            )
            explained = (getattr(response, "text", None) or getattr(response, "content", "") or "").strip()
            if explained:
                return {"answer": explained[:6000]}
        except Exception as exc:
            LOG.warning("job diagnosis polish failed: %s", exc)
        return {"answer": _JOB_ERROR_FALLBACKS.get(code, _JOB_ERROR_FALLBACKS["SOLVER_FAILED"])}

    if kind == "validation":
        detail = str(info.get("detail") or "几何/参数校验未通过")
        try:
            response = invoke_llm(
                get_model(tier="fast"),
                [
                    LLMMessage(role="system", content=ERROR_FEEDBACK_SYSTEM),
                    LLMMessage(
                        role="user",
                        content=encode({
                            "user_request": str(state.get("message") or "")[:1000],
                            "design_spec": state.get("spec"),
                            "validation_error": detail,
                        }),
                    ),
                ],
                "error_feedback",
            )
            explained = (getattr(response, "text", None) or getattr(response, "content", "") or "").strip()
            if explained:
                return {"answer": explained[:6000]}
        except Exception as exc:
            LOG.warning("validation error polish failed: %s", exc)
        return {
            "answer": (
                "当前参数未通过几何/工程约束校验，暂无法直接提交：\n\n"
                f"- 校验提示：{detail}\n\n"
                "请根据上述提示调整对应尺寸或流体边界条件后告诉我，我再为你重新生成。"
            )[:6000]
        }

    llm_code = code or "MODEL_REQUEST_FAILED"
    base_msg = LLM_ERROR_MESSAGES.get(llm_code, LLM_ERROR_MESSAGES["MODEL_REQUEST_FAILED"])
    parts = [f"在**{stage}**阶段未能完成：{base_msg}"]
    if info.get("detail"):
        parts.append(f"- 补充信息：{str(info['detail']).strip()}")
    if info.get("last_validation_hint"):
        parts.append(f"- 中断前最后一次校验提示：{str(info['last_validation_hint']).strip()}")
    if steps_text and "路由" not in stage and "语言" not in stage:
        parts.append(f"\n---\n已整理好的步骤（可直接回复“按上述步骤重试”）：\n{steps_text}")
    return {"answer": "\n".join(parts)[:6000]}


def explain_simulation_results(parameters: dict[str, Any], metrics: dict[str, Any], get_model: Callable[..., Any]) -> str:
    dim_hint = (
        "若为 2D 仿真，解读压降时简短说明 2D 模型未计入上下壁面黏性阻力、压降仅供参考（如需精确压降可切换 3D 仿真）。"
        if is_3d_sim_enabled()
        else "若为 2D 仿真，解读压降时简短说明 2D 模型未计入上下壁面黏性阻力、压降仅供参考。"
    )
    response = invoke_llm(
        get_model(tier="fast"),
        [
            LLMMessage(
                role="system",
                content=(
                    "用中文给出简短的仿真指标解读与优化建议。只能引用输入中已有的数据，"
                    "不能把优化建议描述为已经验证。没有混合物种计算就不评估混合效率。"
                    f"{dim_hint}"
                    "禁止使用 LaTeX 公式语法，科学计数法与单位请使用纯文本 Unicode（如 9.70 × 10⁻¹¹ m³/s、μL/min、Pa）。"
                ),
            ),
            LLMMessage(role="user", content=encode({"parameters": parameters, "validated_metrics": metrics})),
        ],
        "analysis",
    )
    return (getattr(response, "text", None) or getattr(response, "content", "") or "").strip()[:6000]


def _canonical_title_fallback(message: str) -> str | None:
    text = message.strip()
    if not text:
        return None
    lower = text.lower()
    if "圣诞树" in text or "梯度" in text:
        return "圣诞树梯度观察芯片" if "观察腔" in text else "圣诞树浓度梯度芯片"
    if "tesla" in lower or "特斯拉" in text:
        return "Tesla阀微流控芯片"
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


def summarize_project_title(message: str, answer: str, get_model: Callable[..., Any]) -> str:
    preset = _canonical_title_fallback(message)
    if preset:
        return preset[:18]
    response = invoke_llm(
        get_model(tier="fast"),
        [
            LLMMessage(
                role="system",
                content=(
                    "你是微流控芯片设计助手。请根据用户的芯片构型或核心用途，提炼简短准确的中文项目名称"
                    "（6到14个字，例如“T型液滴生成芯片”、“双入口混合芯片”）。"
                    "只输出短名，不要拼接“仿真”“待确认”“运行”“设计”等流程状态词，不要引号或多余解释。"
                ),
            ),
            LLMMessage(role="user", content=encode({"request": message[:1000], "assistant_reply": answer[:500]})),
        ],
        "title",
    )
    title = (getattr(response, "text", None) or getattr(response, "content", "") or "").strip().strip('"\'“”《》。，、：: ')
    title = re.sub(r"(仿真|待确认|运行中|已确认|提交|设计)$", "", title).strip()
    return title[:18] if title else ""
