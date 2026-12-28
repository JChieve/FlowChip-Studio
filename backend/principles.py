"""Self-evolving First-Principles Engineering Memory (Principle Distiller).

Stores, retrieves, and distills chip-agnostic engineering first
principles from:
  1. CAD visual supervision corrections (`cad_vision`)
  2. COMSOL visual supervision flow-field diagnoses (`comsol_vision`)
  3. Direct user corrections (`user_correction`)
  4. Manual lab/process rules added by the user (`manual`)

Distillation runs inside the budgeted worker before it exits.
"""
from __future__ import annotations

import json
import logging
import threading
import re
from difflib import SequenceMatcher
from typing import Any

from backend import agent_team, llm
from backend.llm_client import LLMMessage
from backend.storage import db, encode, now, root, uid

LOG = logging.getLogger("flowchip.principles")

VALID_CATEGORIES = ("几何形态", "流场物理", "端口拓扑", "阵列排布", "加工工艺")

# Curated, chip-agnostic microfluidic engineering first principles seeded on first use.
BUILTIN_PRINCIPLES: tuple[dict[str, Any], ...] = (
    {
        "category": "几何形态",
        "tags": ["曲线", "圆弧", "泪滴", "旁路", "弯道", "螺旋"],
        "principle": "凡需光滑弧线、泪滴旁路、螺旋或缓变收缩段的流道，必须用多点采样平滑曲线（≥12 点/弧段或圆弧插值）构建，严禁用 2–3 段折线或三角尖角近似，避免局部高剪切与死区。",
    },
    {
        "category": "端口拓扑",
        "tags": ["端口", "储液孔", "入口", "出口", "连通"],
        "principle": "每个入口/出口储液孔圆心必须与相连微通道末端严格重合（或通道末端伸入孔内 ≥0.5 倍通道宽），确保单连通流体域无视觉断口；多端口圆心间距应大于两孔半径之和加 ≥150 μm 安全间隙。",
    },
    {
        "category": "流场物理",
        "tags": ["分叉", "并行", "多出口", "流阻", "均分", "梯度"],
        "principle": "多支路并联或树状分叉结构须保证各支路水力阻力匹配（对称路径等长等宽，或按 Hagen-Poiseuille 律补偿宽度/长度），防止流体优先走短路径导致远端支路断流或浓度失衡。",
    },
    {
        "category": "流场物理",
        "tags": ["扩张", "腔室", "过渡", "死区", "回流", "层流"],
        "principle": "窄通道汇入宽腔室或端口突扩处通常宜采用渐扩/渐缩过渡或圆角倒角以减少死区；但若用户规格明确指定窄缝直接进入腔室或规定了出口到障碍物的精确间距，须严格遵守规格尺寸，不得擅自插入过渡段改变净长或间距。",
    },
    {
        "category": "阵列排布",
        "tags": ["微柱", "阵列", "间隙", "壁面", "短路", "障碍"],
        "principle": "腔室内排布微柱、挡板或障碍物阵列时，最外排微柱与腔室侧壁的净距必须与柱间净距保持同量级（通常 0.8–1.2 倍），严禁在壁面留出过宽通道导致流体沿侧壁短路旁路。",
    },
    {
        "category": "阵列排布",
        "tags": ["蛇形", "混合", "折叠", "间距", "粘连"],
        "principle": "蛇形、螺旋或平行排布的相邻流道之间必须保留足够壁厚（通常 ≥0.8 倍通道宽且不小于 40 μm），防止相邻流道布尔并集粘连或加工时侧壁坍塌。",
    },
    {
        "category": "端口拓扑",
        "tags": ["拓扑", "悬空", "分支", "汇合", "单连通"],
        "principle": "全芯片流体域必须构成单一连通整体（除明确要求的多腔独立芯片外），每条入口路径均须有可追溯的连续流道通往出口，杜绝孤立支路、未接通端口或悬挂盲端。",
    },
    {
        "category": "加工工艺",
        "tags": ["高宽比", "深宽比", "光刻", "PDMS", "脱模", "塌陷"],
        "principle": "常规 SU-8 光刻与 PDMS 软光刻中，宽腔室（宽/高 > 15）易发生顶部塌陷，细微柱（高/径 > 3）或极窄间隙（< 20 μm）易脱模断裂；设计时应兼顾可制造性与流体力学性能。",
    },
)

_SEED_LOCK = threading.Lock()
_SEEDED_OWNERS: set[tuple[str, str]] = set()
_CORRECTION_CUES = (
    "错了", "不对", "没连", "没接", "重叠", "粘连", "反了", "短路",
    "太近", "太宽", "太窄", "改为", "改成", "修正", "重新画", "不要用",
)


def looks_like_user_correction(message: str, has_parent: bool) -> bool:
    if not has_parent:
        return False
    text = (message or "").strip()
    return any(cue in text for cue in _CORRECTION_CUES)


def _row_to_dict(row) -> dict[str, Any]:
    try:
        tags = json.loads(row["tags"]) if row["tags"] else []
    except Exception:
        tags = []
    if not isinstance(tags, list):
        tags = []
    return {
        "id": row["id"],
        "category": row["category"],
        "tags": [str(t) for t in tags if str(t).strip()],
        "principle": row["principle"],
        "source": row["source"],
        "enabled": bool(row["enabled"]),
        "hit_count": int(row["hit_count"] or 0),
        "created_at": row["created_at"],
    }


def ensure_builtin_principles(owner: str) -> None:
    """Seed foundational first principles once per owner (never re-adds deleted items)."""
    if not owner:
        return
    cache_key = (str(root()), owner)
    if cache_key in _SEEDED_OWNERS:
        return
    with _SEED_LOCK:
        if cache_key in _SEEDED_OWNERS:
            return
        try:
            with db() as conn:
                seeded = conn.execute(
                    "SELECT 1 FROM engineering_principle_seeds WHERE owner=?",
                    (owner,),
                ).fetchone()
                if seeded:
                    _SEEDED_OWNERS.add(cache_key)
                    return
        except Exception:
            pass
        with db(write=True) as conn:
            conn.execute(
                """CREATE TABLE IF NOT EXISTS engineering_principle_seeds (
                    owner TEXT PRIMARY KEY,
                    seeded_at TEXT NOT NULL
                )"""
            )
            seeded = conn.execute(
                "SELECT 1 FROM engineering_principle_seeds WHERE owner=?",
                (owner,),
            ).fetchone()
            if seeded:
                _SEEDED_OWNERS.add(cache_key)
                return
            ts = now()
            for item in BUILTIN_PRINCIPLES:
                conn.execute(
                    """INSERT INTO engineering_principles(
                        id, owner, category, tags, principle, source, enabled, hit_count, created_at
                    ) VALUES(?,?,?,?,?,?,1,0,?)""",
                    (
                        uid(),
                        owner,
                        item["category"],
                        encode(item["tags"]),
                        item["principle"],
                        "builtin",
                        ts,
                    ),
                )
            conn.execute(
                "INSERT OR IGNORE INTO engineering_principle_seeds(owner, seeded_at) VALUES(?,?)",
                (owner, ts),
            )
            _SEEDED_OWNERS.add(cache_key)
            LOG.info("Seeded %d builtin first principles for owner=%s", len(BUILTIN_PRINCIPLES), owner)


def restore_builtin_principles(owner: str) -> int:
    """Restore any missing builtin principles without duplicating existing ones."""
    if not owner:
        return 0
    ensure_builtin_principles(owner)
    existing = list_principles(owner, only_enabled=False)
    added = 0
    ts = now()
    with db(write=True) as conn:
        for item in BUILTIN_PRINCIPLES:
            if _is_near_duplicate(existing, item["principle"]):
                continue
            conn.execute(
                """INSERT INTO engineering_principles(
                    id, owner, category, tags, principle, source, enabled, hit_count, created_at
                ) VALUES(?,?,?,?,?,?,1,0,?)""",
                (
                    uid(),
                    owner,
                    item["category"],
                    encode(item["tags"]),
                    item["principle"],
                    "builtin",
                    ts,
                ),
            )
            existing.append({"principle": item["principle"]})
            added += 1
    return added


def list_principles(owner: str, *, only_enabled: bool = False) -> list[dict[str, Any]]:
    ensure_builtin_principles(owner)
    with db() as conn:
        sql = (
            "SELECT * FROM engineering_principles WHERE owner=? AND enabled=1 ORDER BY hit_count DESC, created_at DESC"
            if only_enabled
            else "SELECT * FROM engineering_principles WHERE owner=? ORDER BY enabled DESC, created_at DESC"
        )
        rows = conn.execute(sql, (owner,)).fetchall()
    return [_row_to_dict(r) for r in rows]


def _is_near_duplicate(existing: list[dict[str, Any]], candidate: str) -> bool:
    norm_cand = re.sub(r"\s+", "", candidate).lower()
    if len(norm_cand) < 8:
        return True
    for item in existing:
        norm_old = re.sub(r"\s+", "", item["principle"]).lower()
        if norm_cand == norm_old:
            return True
        if SequenceMatcher(None, norm_cand, norm_old).ratio() >= 0.78:
            return True
    return False


def add_principle(
    owner: str,
    *,
    principle: str,
    category: str = "几何形态",
    tags: list[str] | None = None,
    source: str = "manual",
    dedupe: bool = True,
    enabled: bool | None = None,
) -> dict[str, Any] | None:
    clean_text = (principle or "").strip()[:300]
    if len(clean_text) < 6:
        return None
    clean_cat = category.strip() if category and category.strip() in VALID_CATEGORIES else "几何形态"
    clean_tags = list(dict.fromkeys(str(t).strip()[:30] for t in (tags or []) if str(t).strip()))[:8]
    if dedupe:
        existing = list_principles(owner, only_enabled=False)
        if _is_near_duplicate(existing, clean_text):
            LOG.info("Skipping near-duplicate principle for owner=%s", owner)
            return None
    is_enabled = int(bool(enabled)) if enabled is not None else int(source in ("manual", "builtin"))
    pid = uid()
    ts = now()
    with db(write=True) as conn:
        conn.execute(
            """INSERT INTO engineering_principles(
                id, owner, category, tags, principle, source, enabled, hit_count, created_at
            ) VALUES(?,?,?,?,?,?,?,0,?)""",
            (pid, owner, clean_cat, encode(clean_tags), clean_text, source[:32], is_enabled, ts),
        )
        row = conn.execute("SELECT * FROM engineering_principles WHERE id=?", (pid,)).fetchone()
    return _row_to_dict(row)


def update_principle(
    owner: str,
    principle_id: str,
    *,
    enabled: bool | None = None,
    principle: str | None = None,
    category: str | None = None,
    tags: list[str] | None = None,
) -> dict[str, Any] | None:
    with db(write=True) as conn:
        row = conn.execute(
            "SELECT * FROM engineering_principles WHERE id=? AND owner=?",
            (principle_id, owner),
        ).fetchone()
        if row is None:
            return None
        next_enabled = int(enabled) if enabled is not None else int(row["enabled"])
        next_principle = principle.strip()[:300] if isinstance(principle, str) and principle.strip() else row["principle"]
        next_cat = (
            category.strip()
            if isinstance(category, str) and category.strip() in VALID_CATEGORIES
            else row["category"]
        )
        next_tags = (
            encode(list(dict.fromkeys(str(t).strip()[:30] for t in tags if str(t).strip()))[:8])
            if tags is not None
            else row["tags"]
        )
        conn.execute(
            """UPDATE engineering_principles
               SET enabled=?, principle=?, category=?, tags=?
               WHERE id=? AND owner=?""",
            (next_enabled, next_principle, next_cat, next_tags, principle_id, owner),
        )
        updated = conn.execute("SELECT * FROM engineering_principles WHERE id=?", (principle_id,)).fetchone()
    return _row_to_dict(updated)


def delete_principle(owner: str, principle_id: str) -> bool:
    with db(write=True) as conn:
        cur = conn.execute(
            "DELETE FROM engineering_principles WHERE id=? AND owner=?",
            (principle_id, owner),
        )
    return cur.rowcount > 0


def retrieve_relevant_principles(owner: str | None, query_text: str, *, limit: int = 5) -> list[dict[str, Any]]:
    """Retrieve top enabled principles relevant to the current chip request."""
    if not owner:
        return []
    try:
        items = list_principles(owner, only_enabled=True)
    except Exception:
        return []
    if not items:
        return []

    q_lower = (query_text or "").casefold()
    scored: list[tuple[float, dict[str, Any]]] = []
    for item in items:
        score = 0.5  # base score so universal principles still surface if pool is small
        for tag in item["tags"]:
            t = tag.casefold()
            if t and t in q_lower:
                score += 3.0
        # Lightweight character bigram overlap with principle text
        p_text = item["principle"].casefold()
        for word in re.findall(r"[\u4e00-\u9fff]{2,}|[a-z0-9_]{3,}", q_lower):
            if word in p_text:
                score += 1.2
        scored.append((score, item))

    scored.sort(key=lambda pair: (-pair[0], -pair[1]["hit_count"], pair[1]["created_at"]))
    selected = [item for _, item in scored[:limit]]

    # Best-effort hit_count bump for retrieved principles
    try:
        with db(write=True) as conn:
            for item in selected:
                conn.execute(
                    "UPDATE engineering_principles SET hit_count = hit_count + 1 WHERE id=?",
                    (item["id"],),
                )
    except Exception:
        pass
    return selected


def format_principles_for_prompt(principles: list[dict[str, Any]]) -> str:
    if not principles:
        return ""
    lines = ["【已审核的工程经验，仅供参考；以当前设计要求和校验结果为准】"]
    for idx, p in enumerate(principles, start=1):
        lines.append(f"{idx}. [{p['category']}] {p['principle']}")
    return "\n".join(lines)


def _extract_json(text: str) -> dict[str, Any] | None:
    clean = (text or "").strip()
    if not clean:
        return None
    m = re.search(r"```(?:json)?\s*\n?(\{[\s\S]*?\})\s*```", clean)
    raw = m.group(1) if m else clean
    s, e = raw.find("{"), raw.rfind("}")
    if s < 0 or e <= s:
        return None
    try:
        obj = json.loads(raw[s : e + 1])
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        return None


def _invoke_principle_llm(cfg: dict[str, Any], messages: list[LLMMessage], invoke=None):
    model = llm.create_model(cfg)
    if hasattr(model, "with_max_tokens"):
        model = model.with_max_tokens(2048)
    if hasattr(model, "with_reasoning_effort"):
        model = model.with_reasoning_effort("low")
    try:
        return invoke(model, messages) if invoke else model.invoke(messages)
    except RuntimeError as exc:
        if "MODEL_MAX_TOKENS" in str(exc):
            retry_model = model
            if hasattr(retry_model, "with_max_tokens"):
                retry_model = retry_model.with_max_tokens(4096)
            if hasattr(retry_model, "with_disable_thinking"):
                retry_model = retry_model.with_disable_thinking(True)
            return invoke(retry_model, messages) if invoke else retry_model.invoke(messages)
        raise


def review_candidate_principle(
    *,
    candidate: str,
    category: str,
    existing_block: str,
    cfg: dict[str, Any],
    invoke=None,
) -> dict[str, Any]:
    """Independent AI Peer-Review Gate for auto-distilled first principles.

    Audits candidate principles for chip-agnostic generality, physical/geometric
    rigor (rejecting blanket rules with side effects like 'always use cap=flat'),
    and non-contradiction with existing principles.
    Returns `{decision: 'approve'|'revise'|'reject'|'skipped', principle, reason}`.
    """
    try:
        sys_prompt = (
            "你是微流控 CAD 第一性原理审定官。用户未必熟悉底层几何内核细节，因此你必须严格把关自动提炼出的工程原理：\n"
            "1. 通用性：必须跨芯片通用，拒绝写死特定芯片数字（如“64路”“10×30μm”）；\n"
            "2. 严谨性：严禁无边界条件的“一刀切”错误建议（例如“一律用 cap='flat'”会在 90°/斜接拐角产生缺口，应区分折角用 polyline_channel、斜接用 cap='round'、仅同轴窄缝用 cap='flat'）；\n"
            "3. 无冲突：不得与已有原理或“用户明确规格优先”原则冲突；\n"
            "4. 可执行：20–120字，简洁清晰。\n"
            "判定：\n"
            "- approve：完全严谨通用，可直接自动启用；\n"
            "- revise：核心有价值但边界条件不严谨，请直接给出润色修正后的 principle，修正后自动启用；\n"
            "- reject：过于局部、错误或与已有原理重复，直接拦截丢弃。\n"
            '严格只输出一个 JSON 对象：{"decision":"approve"|"revise"|"reject","principle":"修正或保留的原理文本","reason":"简要审定依据(50字内)"}'
        )
        user_msg = (
            f"候选原理（分类：{category}）：\n{candidate}\n\n"
            f"已有原理库：\n{existing_block}\n\n"
            "请审定并输出严格 JSON。"
        )
        messages = [
            LLMMessage(role="system", content=sys_prompt),
            LLMMessage(role="user", content=user_msg),
        ]
        reply = _invoke_principle_llm(cfg, messages, invoke)
        llm.record_usage(reply, "principle_distiller", config=cfg)
        parsed = _extract_json(reply.text)
        if not parsed:
            return {"decision": "skipped", "principle": candidate, "reason": "non_json"}
        decision = str(parsed.get("decision") or "").strip().lower()
        if decision not in {"approve", "revise", "reject"}:
            return {"decision": "skipped", "principle": candidate, "reason": "invalid"}
        refined = str(parsed.get("principle") or candidate).strip()[:300]
        return {
            "decision": decision,
            "principle": refined or candidate,
            "reason": str(parsed.get("reason") or "").strip()[:120],
        }
    except Exception as exc:
        LOG.info("Principle AI review skipped (%s); keeping candidate disabled for manual review", type(exc).__name__)
        return {"decision": "skipped", "principle": candidate, "reason": type(exc).__name__}


def distill_principle_sync(
    *,
    owner: str,
    source: str,
    context_summary: str,
    error_detail: str,
    fix_summary: str = "",
    invoke=None,
    model_config: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Synchronously invoke the First-Principles Distiller Agent, AI-review it, and persist if approved."""
    cfg = model_config or llm.active_config.get() or llm.environment_config()
    if not cfg or not owner or not error_detail.strip():
        return None
    try:
        existing = list_principles(owner, only_enabled=False)[:25]
        existing_block = "\n".join(f"- [{p['category']}] {p['principle']}" for p in existing) or "（暂无）"
        _, sys_prompt = agent_team.markdown(agent_team.ROOT / "agents" / "principle_distiller.md")
        user_msg = (
            f"错题来源：{source}\n"
            f"设计背景：{context_summary[:600]}\n"
            f"发现的错误/缺陷：{error_detail[:800]}\n"
            f"修正方向/结果：{fix_summary[:600] or '已按缺陷提示修正'}\n\n"
            f"已有原理库（避免重复）：\n{existing_block}\n\n"
            "请提炼 1 条跨芯片通用的第一性原理（严格输出 JSON）。"
        )
        messages = [
            LLMMessage(role="system", content=sys_prompt),
            LLMMessage(role="user", content=user_msg),
        ]
        reply = _invoke_principle_llm(cfg, messages, invoke)
        llm.record_usage(reply, "principle_distiller", config=cfg)
        parsed = _extract_json(reply.text)
        if not parsed or parsed.get("skip"):
            return None
        cand_text = str(parsed.get("principle") or "").strip()
        cand_cat = str(parsed.get("category") or "几何形态").strip()
        cand_tags = parsed.get("tags") if isinstance(parsed.get("tags"), list) else []
        if len(cand_text) < 6:
            return None

        # Independent AI Peer-Review Gate: auto-enable approved/revised principles; drop rejected ones
        review = review_candidate_principle(
            candidate=cand_text,
            category=cand_cat,
            existing_block=existing_block,
            cfg=cfg,
            invoke=invoke,
        )
        decision = review["decision"]
        if decision == "reject":
            LOG.info("Auto-distilled principle rejected by AI reviewer: %s", review.get("reason", ""))
            return None
        final_text = review["principle"] if decision == "revise" else cand_text
        auto_enable = decision in ("approve", "revise")
        return add_principle(
            owner,
            principle=final_text,
            category=cand_cat,
            tags=cand_tags,
            source=source,
            dedupe=True,
            enabled=auto_enable,
        )
    except Exception as exc:
        LOG.info("Principle distillation skipped (%s): %s", source, type(exc).__name__)
        return None
