"""Residual Visual Supervision Layer (CAD Vision + COMSOL Vision + Cross-Vision Bus).

Implements the decoupled residual visual supervision architecture:
- `cad_vision`: inspects 2D rendered CAD PNGs, feeds visual residual corrections
  directly back to CAD / Main Agent, and publishes geometric `watch_notes` to the
  shared blackboard for `comsol_vision`.
- `comsol_vision`: inspects COMSOL velocity / streamlines / pressure PNGs together
  with `cad_vision`'s `watch_notes` and numeric metrics, identifying physical flow
  anomalies (edge bypass, dead zones, starved branches) and returning cross-stage
  CAD/simulation refinement instructions.
- Graceful Residual Identity Pass-through: if the active model is text-only or
  rejects multimodal image input, supervision degrades cleanly to pass-through
  without blocking the forward pipeline.
"""
from __future__ import annotations

import base64
import json
import logging
import math
import re
from pathlib import Path
from typing import Any

from backend import agent_team, capabilities, llm
from backend.llm_client import LLMMessage
from engineering.cad.render import (
    measure_region_geometry,
    render_preview_png_b64,
    render_region_png_b64,
)

LOG = logging.getLogger("flowchip.vision")

_TEXT_ONLY_MODEL_HINTS = (
    "deepseek-chat",
    "deepseek-reasoner",
    "deepseek-r1",
    "deepseek-v3",
    "deepseek-v4",
    "qwen-turbo",
    "qwen-plus",
    "qwen-max",
    "qwen2.5",
)


def _is_likely_text_only(config: dict[str, Any] | None) -> bool:
    if not config:
        return True
    if config.get("_explicit_vision"):
        return False
    model_name = str(config.get("model") or "").strip().lower()
    if any(tok in model_name for tok in ("vl", "vision", "gemini", "gpt-4o", "gpt-4.1", "gpt-5", "claude-3", "claude-4", "sonnet", "opus", "haiku", "o3", "o4")):
        return False
    return config.get("provider") == "deepseek" or any(model_name.startswith(h) or h in model_name for h in _TEXT_ONLY_MODEL_HINTS)


def _extract_json_obj(text: str) -> dict[str, Any] | None:
    clean = (text or "").strip()
    if not clean:
        return None
    m = re.search(r"```(?:json)?\s*\n?(\{[\s\S]*?\})\s*```", clean)
    raw = m.group(1) if m else clean
    start = raw.find("{")
    end = raw.rfind("}")
    if start >= 0 and end > start:
        try:
            parsed = json.loads(raw[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
    # Fallback: scan balanced `{...}` blocks for a valid JSON object (preferring one with "status")
    fallback_dict: dict[str, Any] | None = None
    depth = 0
    blk_start = -1
    in_str = False
    esc = False
    for idx, ch in enumerate(clean):
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            if depth == 0:
                blk_start = idx
            depth += 1
        elif ch == "}" and depth > 0:
            depth -= 1
            if depth == 0 and blk_start >= 0:
                try:
                    cand = json.loads(clean[blk_start : idx + 1])
                    if isinstance(cand, dict):
                        if "status" in cand:
                            return cand
                        if fallback_dict is None:
                            fallback_dict = cand
                except json.JSONDecodeError:
                    pass
                blk_start = -1
    return fallback_dict


def _retry_json_format(
    cfg: dict[str, Any],
    raw_text: str,
    schema_hint: str,
    invoke=None,
    stage: str = "cad_vision",
) -> dict[str, Any] | None:
    """Lightweight text-only follow-up (no image re-upload) to rescue non-JSON vision verdicts."""
    snippet = (raw_text or "").strip()[:2400]
    if not snippet:
        return None
    try:
        model = llm.create_model(cfg)
        if hasattr(model, "with_max_tokens"):
            model = model.with_max_tokens(1024)
        if hasattr(model, "with_disable_thinking"):
            model = model.with_disable_thinking(True)
        retry_msgs = [
            LLMMessage(
                role="system",
                content="你是严格 JSON 格式化助手。只输出一个合法 JSON 对象，不要 markdown 代码块或任何解释。",
            ),
            LLMMessage(
                role="user",
                content=(
                    f"请把下面这段视觉复核结论整理为严格 JSON（格式：{schema_hint}）：\n\n"
                    f"{snippet}"
                ),
            ),
        ]
        reply = invoke(model, retry_msgs) if invoke else model.invoke(retry_msgs)
        llm.record_usage(reply, stage, config=cfg)
        return _extract_json_obj(reply.text)
    except RuntimeError as exc:
        if "AGENT_BUDGET" in str(exc):
            raise
        LOG.warning("Vision JSON format retry failed: %s", type(exc).__name__)
        return None
    except Exception as exc:
        LOG.warning("Vision JSON format retry failed: %s", type(exc).__name__)
        return None


def _load_prompt(role: str) -> str:
    path = agent_team.ROOT / "agents" / f"{role}.md"
    _, body = agent_team.markdown(path)
    if "{capability_boundaries}" in body:
        body = body.replace("{capability_boundaries}", capabilities.capability_boundaries(role))
    return body


def _extract_channel_widths_um(text: str) -> list[float]:
    """Extract explicit channel/throat widths in μm from spec text, ignoring wells, outer chip bounds, pillars, and pitches."""
    if not text:
        return []
    widths: list[float] = []
    # Strip non-channel dimension phrases so wells, outer chip size, pillars, and spacings are ignored
    cleaned = re.sub(
        r"(?:储液孔|进液口|出液口|进样口|出样口|打孔|圆孔|well|port|diameter|直径|Ø|芯片(?:外框|总|尺寸)?|总宽|总长|外尺寸|微柱|障碍物|柱径|壁厚|间距|步长|pitch|spacing)[^，,。;；\n]{0,24}",
        " ",
        text,
        flags=re.IGNORECASE,
    )
    patterns = (
        r"(?:通道宽(?:度)?|主干宽(?:度)?|支路宽(?:度)?|流道宽(?:度)?|窄缝(?:宽)?|throat\s*width|channel\s*width)\s*(?:为|约|=|:|：)?\s*(\d+(?:\.\d+)?)\s*(μm|um|mm)",
        r"(?:通道|主干|支路|流道|窄缝)[^，,。;；\n]{0,8}?(\d+(?:\.\d+)?)\s*(μm|um|mm)\s*宽",
    )
    for pat in patterns:
        for m in re.finditer(pat, cleaned, flags=re.IGNORECASE):
            val = float(m.group(1))
            unit = m.group(2).lower()
            w_um = val * 1000.0 if unit == "mm" else val
            if 1.0 <= w_um <= 5000.0:
                widths.append(w_um)
    return widths


def run_physics_preflight(
    spec: dict[str, Any],
    user_request: str = "",
    parent_design: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Fast deterministic physics & fabrication preflight (gating + CAD guidance)."""
    notes: list[str] = []
    blocking_risks: list[str] = []
    raw_h = spec.get("channel_height_um") or spec.get("channel_height")
    if raw_h is None and isinstance(parent_design, dict):
        raw_h = (parent_design.get("geometry") or {}).get("channel_height")
    h_um = float(raw_h) if raw_h is not None else 50.0
    sim_req = bool(spec.get("request_simulation"))
    flows = (spec.get("simulation_spec") or {}).get("inlet_flow_ul_min") or spec.get("inlet_flow_ul_min") or []
    if isinstance(flows, (int, float)):
        flows = [float(flows)]
    total_flow_ul_min = sum(float(f) for f in flows if isinstance(f, (int, float)) and f > 0)

    context_text = " ".join(
        str(x or "")
        for x in (
            user_request,
            spec.get("topology_notes"),
        )
    )
    is_multilayer = bool(re.search(r"多层|双层|堆叠|多孔膜|membrane|chip\.layer|z_bottom", context_text, flags=re.IGNORECASE))
    widths = _extract_channel_widths_um(context_text)
    dims_um = spec.get("dimensions_um")
    if isinstance(dims_um, dict):
        for k, v in dims_um.items():
            kl = str(k or "").lower()
            if (
                isinstance(v, (int, float))
                and 1.0 <= float(v) <= 5000.0
                and ("width" in kl or "throat" in kl or "宽" in kl)
                and not any(bad in kl for bad in ("well", "port", "chip", "pillar", "pitch", "spacing", "wall", "gap", "length", "height"))
            ):
                widths.append(float(v))
    has_support_pillars = bool(
        re.search(
            r"(?<!不加)(?<!无)(?<!不含)(?<!没有)(?<!不放)(?<!不设)(?:支撑柱|支撑微柱|微柱|柱阵|pillar)",
            context_text,
            flags=re.IGNORECASE,
        )
    ) and not bool(re.search(r"(?:不加|无需|不要|去掉|without|no)\s*(?:任何)?(?:支撑柱|支撑微柱|微柱|柱阵|pillar)", context_text, flags=re.IGNORECASE))
    if widths and h_um > 0 and not is_multilayer:
        max_w = max(widths)
        min_w = min(widths)
        wh_ratio = max_w / h_um
        hw_ratio = h_um / min_w
        if wh_ratio > 15.0 and not has_support_pillars:
            msg = (
                f"PDMS 顶面塌陷风险：通道/腔室最大宽度 {max_w:.0f} μm 与高度 {h_um:.1f} μm 的宽高比达 "
                f"{wh_ratio:.1f}:1（常规 PDMS 软光刻无支撑柱安全上限通常 ≤15:1），极易塌陷粘底"
            )
            notes.append(msg)
            blocking_risks.append(msg)
        if hw_ratio > 10.0:
            msg = (
                f"高深宽比加工风险：通道高度 {h_um:.1f} μm 与最窄处 {min_w:.1f} μm 的深宽比达 "
                f"{hw_ratio:.1f}:1（常规 SU-8 光刻建议 ≤10:1），脱模易断裂或塌壁"
            )
            notes.append(msg)
            blocking_risks.append(msg)

    # Rough Reynolds number estimate for water (nu = 1e-6 m^2/s) at characteristic width ~ 200 um
    if sim_req and total_flow_ul_min > 0:
        q_m3_s = total_flow_ul_min * 1e-9 / 60.0
        w_m = (widths[0] if widths else 200.0) * 1e-6
        h_m = max(h_um, 1.0) * 1e-6
        dh = 2.0 * w_m * h_m / (w_m + h_m)
        vel = q_m3_s / max(w_m * h_m, 1e-15)
        re_est = vel * dh / 1e-6
        if re_est > 100.0:
            msg = f"估算特征雷诺数 Re≈{re_est:.0f}（偏高，需关注是否仍满足稳态层流假设）"
            notes.append(msg)
            blocking_risks.append(msg)

    # Check high/low channel height fabrication limits
    if h_um < 5.0:
        msg = f"通道高度 {h_um:.1f} μm 极浅，常规 SU-8 光刻与 PDMS 键合对洁净度要求极高"
        notes.append(msg)
        blocking_risks.append(msg)
    elif h_um > 500.0:
        notes.append(f"通道高度 {h_um:.0f} μm 较深，建议关注深宽比与 2D 平面拉伸近似误差")

    return {
        "total_flow_ul_min": round(total_flow_ul_min, 4),
        "channel_height_um": h_um,
        "preflight_notes": notes,
        "blocking_risks": blocking_risks,
    }


def _invoke_vision(cfg: dict[str, Any], messages: list[LLMMessage], invoke=None, *, allow_thinking: bool = False):
    # First-principles: visual inspection is direct perception + structured JSON verdict,
    # NOT slow chain-of-thought math (exact measurements come from Shapely dim_pool).
    # Disabling extended thinking avoids 60s+ reasoning timeouts and phantom budget blowups.
    model = llm.create_model(cfg)
    default_cap = 4096 if allow_thinking else 2048
    if hasattr(model, "with_max_tokens"):
        cfg_cap = int(cfg.get("max_tokens") or default_cap)
        model = model.with_max_tokens(min(cfg_cap, default_cap))
    if not allow_thinking and hasattr(model, "with_disable_thinking"):
        model = model.with_disable_thinking(True)
    elif hasattr(model, "with_reasoning_effort"):
        model = model.with_reasoning_effort("low")
    try:
        return invoke(model, messages) if invoke else model.invoke(messages)
    except RuntimeError as exc:
        if "MODEL_MAX_TOKENS" in str(exc):
            LOG.warning("Vision supervisor hit MODEL_MAX_TOKENS; retrying with max_tokens=4096")
            retry_model = model
            if hasattr(retry_model, "with_max_tokens"):
                retry_model = retry_model.with_max_tokens(4096)
            return invoke(retry_model, messages) if invoke else retry_model.invoke(messages)
        raise


def run_cad_vision_supervision(
    *,
    user_request: str,
    spec: dict[str, Any],
    draft_design: dict[str, Any],
    preview_data: dict[str, Any],
    model_config: dict[str, Any] | None = None,
    invoke=None,
    learned_principles: str = "",
    dim_pool_summary: str = "",
) -> dict[str, Any]:
    """Run Active-Microscope CAD Visual Supervisor with Shared Dimension Pool.

    Supports up to 2 on-demand microscope rounds (`status: "inspect_regions"`)
    where the VLM picks arbitrary physical `(x_min, y_min, x_max, y_max)` windows
    and receives high-res zoomed PNGs + deterministic Shapely measurements.
    Never raises on text-only models (residual identity pass-through).
    """
    cfg = model_config or llm.active_config.get() or llm.environment_config()
    if not cfg or _is_likely_text_only(cfg):
        return {
            "skipped": True,
            "reason": "text_only_model",
            "status": "skipped",
            "issue": "",
            "watch_notes": "",
        }

    try:
        h_um = float((draft_design.get("geometry") or {}).get("channel_height") or spec.get("channel_height_um") or spec.get("channel_height") or 50.0)
        overview_b64 = render_preview_png_b64(preview_data, channel_height_um=h_um)
    except Exception as exc:
        LOG.warning("CAD vision render failed; skipping residual vision check: %s", exc)
        return {"skipped": True, "reason": "render_failed", "status": "skipped", "issue": "", "watch_notes": ""}

    ports_summary = [
        {"name": p.get("name"), "center_um": p.get("center_um"), "diameter_um": p.get("diameter_um") or p.get("port_diameter_um")}
        for p in (preview_data.get("ports") or [])
    ]
    principles_block = f"\n{learned_principles.strip()}\n" if learned_principles and learned_principles.strip() else ""
    pool_block = f"\n{dim_pool_summary.strip()}\n" if dim_pool_summary and dim_pool_summary.strip() else ""
    user_prompt = (
        f"用户原始需求：{user_request[:1200]}\n"
        f"构型：{draft_design.get('chip_type')}，通道高度：{h_um} μm\n"
        f"端口清单：{json.dumps(ports_summary, ensure_ascii=False)}\n"
        f"{pool_block}"
        f"{principles_block}"
        "附带 1200×780 带真实物理 μm 坐标轴与比例尺的整片总览图。\n"
        "请结合【共享尺寸与事实池（含目标规格、几何实测与脚本代码）】和总览图审查：\n"
        "- 若结构简单或已能明确判定，请直接输出最终 JSON（status 为 pass / revise_cad / revise_main）；\n"
        "- 若为复杂多区芯片、需核查细微结构（窄缝、障碍物、分叉拐角等），可输出 "
        '{"status":"inspect_regions","regions":[{"label":"区名","x_min":...,"y_min":...,"x_max":...,"y_max":...}]} '
        "（单轮最多 4 个区域），系统将立即返回高清局部放大图与 Shapely 实测数据。"
    )

    try:
        messages: list[LLMMessage] = [
            LLMMessage(role="system", content=_load_prompt("cad_vision")),
            LLMMessage(role="user", content=user_prompt, images_b64=[overview_b64]),
        ]
        parsed: dict[str, Any] | None = None
        max_microscope_rounds = 2
        for round_idx in range(max_microscope_rounds + 1):
            reply = _invoke_vision(cfg, messages, invoke, allow_thinking=True)
            llm.record_usage(reply, "cad_vision", config=cfg)
            parsed = _extract_json_obj(reply.text)
            if not parsed and (reply.text or "").strip():
                LOG.warning("cad_vision returned non-JSON output (head=%r); retrying text-only JSON format", (reply.text or "")[:160])
                parsed = _retry_json_format(
                    cfg,
                    reply.text,
                    '{"status":"pass"|"revise_cad"|"revise_main","issue":"具体问题","watch_notes":"关注点"}',
                    invoke=invoke,
                    stage="cad_vision",
                )
            if not parsed:
                LOG.warning("cad_vision still non-JSON after retry; passing through")
                return {"skipped": True, "reason": "non_json", "status": "skipped", "issue": "", "watch_notes": ""}
            status = str(parsed.get("status") or "").strip().lower()
            if status == "inspect_regions" and round_idx < max_microscope_rounds:
                raw_regions = parsed.get("regions") if isinstance(parsed.get("regions"), list) else []
                # Compute safe coordinate clamp envelope from chip shapes
                all_xs: list[float] = []
                all_ys: list[float] = []
                for sh in preview_data.get("shapes") or []:
                    for pt in sh.get("exterior") or []:
                        if len(pt) >= 2:
                            all_xs.append(float(pt[0]))
                            all_ys.append(float(pt[1]))
                if all_xs and all_ys:
                    gminx, gmaxx = min(all_xs), max(all_xs)
                    gminy, gmaxy = min(all_ys), max(all_ys)
                    margin = max(gmaxx - gminx, gmaxy - gminy, 2000.0) * 0.5
                    clamp_x0, clamp_x1 = gminx - margin, gmaxx + margin
                    clamp_y0, clamp_y1 = gminy - margin, gmaxy + margin
                else:
                    clamp_x0, clamp_x1, clamp_y0, clamp_y1 = -1e5, 1e5, -1e5, 1e5

                zoom_imgs: list[str] = []
                meas_lines: list[str] = []
                for idx, reg in enumerate(raw_regions[:4], start=1):
                    if not isinstance(reg, dict):
                        continue
                    try:
                        x0 = float(reg["x_min"])
                        y0 = float(reg["y_min"])
                        x1 = float(reg["x_max"])
                        y1 = float(reg["y_max"])
                    except (KeyError, TypeError, ValueError):
                        continue
                    if not all(math.isfinite(v) for v in (x0, y0, x1, y1)):
                        continue
                    x0 = max(clamp_x0, min(clamp_x1, x0))
                    x1 = max(clamp_x0, min(clamp_x1, x1))
                    y0 = max(clamp_y0, min(clamp_y1, y0))
                    y1 = max(clamp_y0, min(clamp_y1, y1))
                    lbl = str(reg.get("label") or f"Z{idx}")[:12]
                    try:
                        zoom_imgs.append(
                            render_region_png_b64(
                                preview_data,
                                x_min=x0,
                                y_min=y0,
                                x_max=x1,
                                y_max=y1,
                                channel_height_um=h_um,
                                label=lbl,
                            )
                        )
                        m = measure_region_geometry(preview_data, x_min=x0, y_min=y0, x_max=x1, y_max=y1)
                        meas_lines.append(f"- 放大图 {len(zoom_imgs)} [{lbl}]: {json.dumps(m, ensure_ascii=False)}")
                    except Exception as reg_exc:
                        LOG.warning("Region render/measure failed for %s: %s", lbl, reg_exc)
                        continue
                if zoom_imgs:
                    messages.append(LLMMessage(role="assistant", content=(reply.text or "")[:1200]))
                    final_hint = (
                        "这是最后一轮显微放大，请务必输出最终审查结论 JSON（status 只能为 pass / revise_cad / revise_main）。"
                        if round_idx + 1 >= max_microscope_rounds
                        else "请结合局部高清放大图与 Shapely 实测数据输出最终结论 JSON，若仍有未查盲区可再申请 1 轮 inspect_regions。"
                    )
                    messages.append(
                        LLMMessage(
                            role="user",
                            content="已按你指定的物理坐标渲染高清显微放大图并完成 Shapely 区域实测：\n"
                            + "\n".join(meas_lines)
                            + f"\n{final_hint}",
                            images_b64=zoom_imgs,
                        )
                    )
                    continue
            break

        if not parsed:
            return {"skipped": True, "reason": "non_json", "status": "skipped", "issue": "", "watch_notes": ""}
        status = str(parsed.get("status") or "").strip().lower()
        if status not in {"pass", "revise_cad", "revise_main"} or (status != "pass" and not str(parsed.get("issue") or "").strip()):
            return {"skipped": True, "reason": "invalid_verdict", "status": "skipped", "issue": "", "watch_notes": ""}
        return {
            "skipped": False,
            "status": status,
            "issue": str(parsed.get("issue") or "").strip()[:500],
            "watch_notes": str(parsed.get("watch_notes") or "").strip()[:400],
        }
    except Exception as exc:
        reason = "budget" if "AGENT_BUDGET" in str(exc) else type(exc).__name__
        LOG.info("cad_vision skipped (residual identity pass-through): %s", reason)
        return {"skipped": True, "reason": reason, "status": "skipped", "issue": "", "watch_notes": ""}


def arbitrate_cad_vision(
    *,
    user_request: str,
    dim_pool_summary: str,
    vision_status: str,
    vision_issue: str,
    model_config: dict[str, Any] | None = None,
    invoke=None,
) -> dict[str, Any]:
    """Chief Engineer (`main`) Arbitration Gate for `cad_vision` rework requests.

    Evaluates whether `cad_vision`'s requested revision is geometrically valid and
    faithful to the user's explicit specifications. Prevents vision hallucinations
    or over-engineering (e.g. inserting unrequested ramps that alter specified gaps).
    Returns `{decision: 'approve_rework'|'overrule_pass'|'ask_user', directive, reason}`.
    """
    cfg = model_config or llm.active_config.get() or llm.environment_config()
    fallback = {
        "skipped": True,
        "decision": "approve_rework" if vision_status == "revise_cad" else "ask_user",
        "directive": vision_issue,
        "reason": "未启用总控审核，按视觉意见执行",
    }
    if not cfg or not vision_issue.strip():
        return fallback
    try:
        sys_prompt = (
            "你是 FlowChip Studio 的设计总控（Chief Architect）。图纸复核 Agent 申请打回当前 CAD 图纸，请你作为最高设计裁决者，"
            "严格按优先级【用户明确规格 > Shapely 几何实测 > 视觉建议】判断该打回意见是否合理。\n"
            "- approve_rework：缺陷属实（如外拐角锯齿缺口、极薄 PDMS 窄缝壁、关键尺寸缩水/间距错误、拓扑缺失、粘连、未挖空），且修改不违背用户需求 → 输出精准无歧义的 CAD 几何修正指令（directive，聚焦物理尺寸与坐标；注意 ChipBuilder 挖空障碍物必须用 add=False 再 chip.subtract(...)，严禁建议去掉 add=False）；\n"
            "- overrule_pass：视觉看花眼，或视觉要求过度设计/违背用户明确尺寸（例如强行加渐扩段会破坏用户指定的精确间距）→ 驳回视觉意见并放行；\n"
            "- ask_user：确实是用户原始需求存在物理冲突或歧义 → 整理清晰问题交用户确认。\n"
            '严格只输出一个 JSON 对象：{"decision":"approve_rework"|"overrule_pass"|"ask_user","directive":"给CAD或用户的精简指令(200字内)","reason":"裁决依据(80字内)"}'
        )
        user_msg = (
            f"用户原始需求：{user_request[:1200]}\n\n"
            f"{dim_pool_summary}\n\n"
            f"图纸复核意见（建议 {vision_status}）：{vision_issue}\n"
            "请做出裁决并输出严格 JSON。"
        )
        messages = [
            LLMMessage(role="system", content=sys_prompt),
            LLMMessage(role="user", content=user_msg),
        ]
        reply = _invoke_vision(cfg, messages, invoke, allow_thinking=True)
        llm.record_usage(reply, "main", config=cfg)
        parsed = _extract_json_obj(reply.text)
        if not parsed and (reply.text or "").strip():
            parsed = _retry_json_format(
                cfg,
                reply.text,
                '{"decision":"approve_rework"|"overrule_pass"|"ask_user","directive":"精简指令","reason":"依据"}',
                invoke=invoke,
                stage="main",
            )
        if not parsed:
            return fallback
        decision = str(parsed.get("decision") or "").strip().lower()
        if decision not in {"approve_rework", "overrule_pass", "ask_user"}:
            return fallback
        return {
            "decision": decision,
            "directive": str(parsed.get("directive") or vision_issue).strip()[:450],
            "reason": str(parsed.get("reason") or "").strip()[:200],
        }
    except Exception as exc:
        LOG.info("main arbitration skipped; falling back to vision verdict: %s", type(exc).__name__)
        return fallback


def run_comsol_vision_supervision(
    *,
    user_request: str,
    design: dict[str, Any],
    metrics: dict[str, Any],
    image_paths: list[Path],
    cad_vision_notes: str = "",
    model_config: dict[str, Any] | None = None,
    invoke=None,
) -> dict[str, Any]:
    """Run Residual COMSOL Visual Supervisor on velocity/streamlines/pressure PNGs.

    Exchanges cross-stage spatial information with `cad_vision_notes` and returns
    `{skipped, status, summary, cad_fix_prompt, cross_notes}`.
    """
    cfg = model_config or llm.active_config.get() or llm.environment_config()
    if not cfg or _is_likely_text_only(cfg):
        return {
            "skipped": True,
            "reason": "text_only_model",
            "status": "skipped",
            "summary": "",
            "cad_fix_prompt": "",
            "sim_coaching": "",
            "cross_notes": "",
        }

    images_b64: list[str] = []
    image_names: list[str] = []
    for p in image_paths[:3]:
        if p.is_file() and p.stat().st_size > 0:
            images_b64.append(base64.b64encode(p.read_bytes()).decode("ascii"))
            image_names.append(p.name)
    if not images_b64:
        return {"skipped": True, "reason": "no_images", "status": "skipped", "summary": "", "cad_fix_prompt": "", "cross_notes": ""}

    user_prompt = (
        f"用户原始需求：{user_request[:1000]}\n"
        f"芯片构型：{design.get('chip_type')}，通道高度：{(design.get('geometry') or {}).get('channel_height')} μm\n"
        f"图纸复核交接关注区：{cad_vision_notes or '无特别标注'}\n"
        f"COMSOL 实测指标：{json.dumps(metrics, ensure_ascii=False)}\n"
        f"附带云图（按顺序）：{', '.join(image_names)}\n"
        "请仔细观察附带的 COMSOL 仿真云图，识别壁面短路、死区、支路断流等物理异常并输出严格 JSON。"
    )

    try:
        messages = [
            LLMMessage(role="system", content=_load_prompt("comsol_vision")),
            LLMMessage(role="user", content=user_prompt, images_b64=images_b64),
        ]
        reply = _invoke_vision(cfg, messages, invoke, allow_thinking=True)
        llm.record_usage(reply, "comsol_vision", config=cfg)
        parsed = _extract_json_obj(reply.text)
        if not parsed and (reply.text or "").strip():
            LOG.warning("comsol_vision returned non-JSON output (head=%r); retrying text-only JSON format", (reply.text or "")[:160])
            parsed = _retry_json_format(
                cfg,
                reply.text,
                '{"status":"pass"|"warn"|"revise_cad"|"revise_sim","summary":"摘要","cad_fix_prompt":"","sim_coaching":"","cross_notes":""}',
                invoke=invoke,
                stage="comsol_vision",
            )
        if not parsed:
            return {"skipped": True, "reason": "non_json", "status": "skipped", "summary": "", "cad_fix_prompt": "", "sim_coaching": "", "cross_notes": ""}
        status = str(parsed.get("status") or "").strip().lower()
        if status not in {"pass", "warn", "revise_cad", "revise_sim"}:
            return {"skipped": True, "reason": "invalid_verdict", "status": "skipped", "summary": "", "cad_fix_prompt": "", "sim_coaching": "", "cross_notes": ""}
        return {
            "skipped": False,
            "status": status,
            "summary": str(parsed.get("summary") or "").strip()[:800],
            "cad_fix_prompt": str(parsed.get("cad_fix_prompt") or "").strip()[:400],
            "sim_coaching": str(parsed.get("sim_coaching") or "").strip()[:400],
            "cross_notes": str(parsed.get("cross_notes") or "").strip()[:400],
        }
    except Exception as exc:
        reason = "budget" if "AGENT_BUDGET" in str(exc) else type(exc).__name__
        LOG.info("comsol_vision skipped (residual identity pass-through): %s", reason)
        return {"skipped": True, "reason": reason, "status": "skipped", "summary": "", "cad_fix_prompt": "", "cross_notes": ""}
