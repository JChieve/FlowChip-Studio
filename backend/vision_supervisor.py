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
import re
from pathlib import Path
from typing import Any

from backend import agent_team, capabilities, llm
from backend.llm_client import LLMMessage
from engineering.cad.render import render_preview_png_b64, render_zoom_preview_png_b64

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


def run_physics_preflight(spec: dict[str, Any]) -> dict[str, Any]:
    """Fast deterministic physics & fabrication preflight run alongside CAD."""
    notes: list[str] = []
    h_um = float(spec.get("channel_height_um") or spec.get("channel_height") or 50.0)
    sim_req = bool(spec.get("request_simulation"))
    flows = (spec.get("simulation_spec") or {}).get("inlet_flow_ul_min") or spec.get("inlet_flow_ul_min") or []
    if isinstance(flows, (int, float)):
        flows = [float(flows)]
    total_flow_ul_min = sum(float(f) for f in flows if isinstance(f, (int, float)) and f > 0)

    # Rough Reynolds number estimate for water (nu = 1e-6 m^2/s) at characteristic width ~ 200 um
    if sim_req and total_flow_ul_min > 0:
        q_m3_s = total_flow_ul_min * 1e-9 / 60.0
        w_m = 200e-6
        h_m = max(h_um, 1.0) * 1e-6
        dh = 2.0 * w_m * h_m / (w_m + h_m)
        vel = q_m3_s / max(w_m * h_m, 1e-15)
        re_est = vel * dh / 1e-6
        if re_est > 100.0:
            notes.append(f"估算特征雷诺数 Re≈{re_est:.0f}（偏高，需关注是否仍满足稳态层流假设）")

    # Check high/low channel height fabrication limits
    if h_um < 5.0:
        notes.append(f"通道高度 {h_um:.1f} μm 极浅，常规 SU-8 光刻与 PDMS 键合对洁净度要求极高")
    elif h_um > 500.0:
        notes.append(f"通道高度 {h_um:.0f} μm 较深，建议关注深宽比与 2D 平面拉伸近似误差")

    return {
        "total_flow_ul_min": round(total_flow_ul_min, 4),
        "channel_height_um": h_um,
        "preflight_notes": notes,
    }


def _invoke_vision(cfg: dict[str, Any], messages: list[LLMMessage], invoke=None):
    model = llm.create_model(cfg)
    if hasattr(model, "with_max_tokens"):
        model = model.with_max_tokens(4096)
    if hasattr(model, "with_reasoning_effort"):
        model = model.with_reasoning_effort("low")
    try:
        return invoke(model, messages) if invoke else model.invoke(messages)
    except RuntimeError as exc:
        if "MODEL_MAX_TOKENS" in str(exc):
            LOG.warning("Vision supervisor hit MODEL_MAX_TOKENS; retrying with disable_thinking=True and max_tokens=16384")
            retry_model = model
            if hasattr(retry_model, "with_max_tokens"):
                retry_model = retry_model.with_max_tokens(16384)
            if hasattr(retry_model, "with_disable_thinking"):
                retry_model = retry_model.with_disable_thinking(True)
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
) -> dict[str, Any]:
    """Run Residual CAD Visual Supervisor on a rendered 2D CAD preview PNG.

    Returns `{skipped, status, issue, watch_notes}`.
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
        png_b64 = render_preview_png_b64(preview_data, channel_height_um=h_um)
        zoom_b64 = render_zoom_preview_png_b64(preview_data, channel_height_um=h_um)
    except Exception as exc:
        LOG.warning("CAD vision render failed; skipping residual vision check: %s", exc)
        return {"skipped": True, "reason": "render_failed", "status": "skipped", "issue": "", "watch_notes": ""}

    images = [png_b64] + ([zoom_b64] if zoom_b64 else [])
    img_note = (
        "附带 2 张 2D 工程渲染图：图 1 为整片宏观布局，图 2 为系统自动裁切的微结构高倍放大特写（请结合两张图共同核对宏观拓扑与微米级局部细节）。"
        if zoom_b64
        else "请仔细观察附带的 2D 工程渲染图并输出严格 JSON 审查结论。"
    )
    ports_summary = [
        {"name": p.get("name"), "center_um": p.get("center_um"), "diameter_um": p.get("diameter_um") or p.get("port_diameter_um")}
        for p in (preview_data.get("ports") or [])
    ]
    principles_block = f"\n{learned_principles.strip()}\n" if learned_principles and learned_principles.strip() else ""
    user_prompt = (
        f"用户原始需求：{user_request[:1200]}\n"
        f"构型：{draft_design.get('chip_type')}，通道高度：{h_um} μm\n"
        f"端口清单：{json.dumps(ports_summary, ensure_ascii=False)}\n"
        f"{principles_block}"
        f"{img_note}"
    )

    try:
        messages = [
            LLMMessage(role="system", content=_load_prompt("cad_vision")),
            LLMMessage(role="user", content=user_prompt, images_b64=images),
        ]
        reply = _invoke_vision(cfg, messages, invoke)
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
        if status not in {"pass", "revise_cad", "revise_main"} or (status != "pass" and not str(parsed.get("issue") or "").strip()):
            return {"skipped": True, "reason": "invalid_verdict", "status": "skipped", "issue": "", "watch_notes": ""}
        return {
            "skipped": False,
            "status": status,
            "issue": str(parsed.get("issue") or "").strip()[:500],
            "watch_notes": str(parsed.get("watch_notes") or "").strip()[:400],
        }
    except Exception as exc:
        LOG.info("cad_vision skipped (residual identity pass-through): %s", type(exc).__name__)
        return {"skipped": True, "reason": type(exc).__name__, "status": "skipped", "issue": "", "watch_notes": ""}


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
        reply = _invoke_vision(cfg, messages, invoke)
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
        LOG.info("comsol_vision skipped (residual identity pass-through): %s", type(exc).__name__)
        return {"skipped": True, "reason": type(exc).__name__, "status": "skipped", "summary": "", "cad_fix_prompt": "", "cross_notes": ""}
