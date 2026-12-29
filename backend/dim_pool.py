"""Shared Dimension & Fact Pool (`dim_pool`) for Multi-Agent CAD Governance.

Acts like a versioned per-run shared memory table across `main`, `cad`,
`cad_vision`, `review`, and `simulation`:
  - `spec_dims`: owned by `main` (target design parameters, read-only to others)
  - `actual_dims`: owned by the deterministic Shapely geometry engine (cannot be
    hallucinated by any LLM; atomically replaced on every CAD revision)
  - `script_ref`: latest CAD script & declared `key_params`
  - `governance`: revision-bound `cad_vision` findings & `main` arbitration outcomes
"""
from __future__ import annotations

import json
from typing import Any

from engineering.cad.linter import lint_shapes


def get_pool(state: dict[str, Any]) -> dict[str, Any]:
    pool = state.get("dim_pool")
    if not isinstance(pool, dict):
        pool = {
            "revision": 0,
            "spec_dims": {},
            "actual_dims": {},
            "script_ref": {},
            "governance": [],
        }
        state["dim_pool"] = pool
    return pool


def init_or_update_spec(
    state: dict[str, Any],
    spec: dict[str, Any],
    user_request: str = "",
) -> dict[str, Any]:
    """Owned by `main`: write authoritative target dimensions into `spec_dims`."""
    pool = get_pool(state)
    spec_dims: dict[str, Any] = {
        "intent": spec.get("intent"),
        "chip_summary": str(spec.get("chip_summary") or "")[:300] or None,
        "chip_type": spec.get("chip_type"),
        "channel_height_um": spec.get("channel_height_um") or spec.get("channel_height"),
        "fillet_radius_um": spec.get("fillet_radius_um"),
        "request_simulation": bool(spec.get("request_simulation")),
    }
    if isinstance(spec.get("dimensions_um"), dict) and spec["dimensions_um"]:
        spec_dims["dimensions_um"] = spec["dimensions_um"]
    if spec.get("topology_notes"):
        spec_dims["topology_notes"] = str(spec["topology_notes"])[:800]
    if isinstance(spec.get("simulation_spec"), dict) and spec["simulation_spec"]:
        spec_dims["simulation_spec"] = spec["simulation_spec"]
    for k in (
        "continuous_channel_width",
        "dispersed_channel_width",
        "outlet_width",
        "continuous_channel_length",
        "dispersed_channel_length",
        "outlet_length",
        "inlet_port_diameter",
        "outlet_port_diameter",
    ):
        v = spec.get(k)
        if v is not None:
            spec_dims[k] = v
    if spec.get("design_notes"):
        spec_dims["design_notes"] = str(spec["design_notes"])[:600]
    if user_request:
        spec_dims["user_request_excerpt"] = str(user_request).strip()[:1200]
    pool["spec_dims"] = {k: v for k, v in spec_dims.items() if v is not None}
    return pool


def record_actual_geometry(
    state: dict[str, Any],
    draft_design: dict[str, Any],
    preview_data: dict[str, Any],
) -> dict[str, Any]:
    """Owned by the deterministic Shapely geometry engine: bump revision & refresh `actual_dims`."""
    pool = get_pool(state)
    pool["revision"] = int(pool.get("revision") or 0) + 1
    rev = pool["revision"]

    shapes = preview_data.get("shapes") or []
    ports = preview_data.get("ports") or []
    report = lint_shapes(shapes, ports, allow_multi_region=True)
    summary = dict(report.summary or {})

    port_table = [
        {
            "name": str(p.get("name") or ""),
            "center_um": [round(float(c), 1) for c in (p.get("center_um") or [0.0, 0.0])[:2]],
            "diameter_um": round(float(p.get("diameter_um") or p.get("port_diameter_um") or 0.0), 1) or None,
            "lead_width_um": p.get("lead_width_um"),
            "lead_length_um": p.get("lead_length_um"),
            "layer": str(p.get("layer") or "main"),
        }
        for p in ports[:32]
    ]

    # Compute deterministic inlet/outlet lead symmetry: prefer exact kernel-measured lead_length_um
    lead_symmetry_note = ""
    inlet_ports = [p for p in port_table if "inlet" in p["name"].lower()]
    outlet_ports = [p for p in port_table if "outlet" in p["name"].lower()]
    if (
        len(inlet_ports) == 1
        and len(outlet_ports) == 1
        and inlet_ports[0].get("lead_length_um")
        and outlet_ports[0].get("lead_length_um")
    ):
        left_lead = float(inlet_ports[0]["lead_length_um"])
        right_lead = float(outlet_ports[0]["lead_length_um"])
        diff = abs(left_lead - right_lead)
        if diff > max(80.0, 0.2 * max(left_lead, right_lead)):
            lead_symmetry_note = (
                f"入口引出直段实测 {left_lead:.0f} μm，出口引出直段实测 {right_lead:.0f} μm（相差 {diff:.0f} μm），"
                "若设计要求进/出口主干道等长或对称请统一引出段净长"
            )
    if not lead_symmetry_note:
        inlet_pts = [p["center_um"] for p in inlet_ports]
        outlet_pts = [p["center_um"] for p in outlet_ports]
        # Exclude tiny support-pillar holes (span <= 120 um) when larger structural voids (e.g. tree loops) exist
        all_hole_xs: list[float] = []
        struct_hole_xs: list[float] = []
        for sh in shapes:
            if sh.get("kind", "fluid") != "fluid":
                continue
            for ring in sh.get("holes") or []:
                if not ring:
                    continue
                rxs = [float(pt[0]) for pt in ring]
                rys = [float(pt[1]) for pt in ring]
                all_hole_xs.extend(rxs)
                if max(max(rxs) - min(rxs), max(rys) - min(rys)) > 120.0:
                    struct_hole_xs.extend(rxs)
        hole_xs = struct_hole_xs or all_hole_xs
        if len(inlet_pts) == 1 and len(outlet_pts) == 1 and hole_xs:
            in_x, in_y = inlet_pts[0]
            out_x, out_y = outlet_pts[0]
            if abs(in_y - out_y) <= 50.0 and out_x > in_x:
                left_lead = round(min(hole_xs) - in_x, 1)
                right_lead = round(out_x - max(hole_xs), 1)
                if left_lead > 0 and right_lead > 0:
                    diff = abs(left_lead - right_lead)
                    if diff > max(120.0, 0.25 * max(left_lead, right_lead)):
                        lead_symmetry_note = (
                            f"入口引出段约 {left_lead} μm，出口引出段约 {right_lead} μm（相差 {diff:.0f} μm），"
                            "若设计要求左右对称请统一进出口引出长度"
                        )

    geom = draft_design.get("geometry") or {}
    actual_dims: dict[str, Any] = {
        "revision": rev,
        "chip_type": draft_design.get("chip_type"),
        "channel_height_um": geom.get("channel_height"),
        "bbox_um": summary.get("bbox_um"),
        "span_um": summary.get("span_um"),
        "fluid_regions": summary.get("shape_count", 0),
        "hole_count": summary.get("hole_count", 0),
        "port_count": summary.get("port_count", len(ports)),
        "ports": port_table,
        "lead_symmetry_note": lead_symmetry_note,
        "corner_notch_count": summary.get("corner_notch_count", 0),
        "corner_notches_sample": summary.get("corner_notches_sample") or [],
        "v_notch_count": summary.get("v_notch_count", 0),
        "v_notches_sample": summary.get("v_notches_sample") or [],
        "thin_wall_slit_count": summary.get("thin_wall_slit_count", 0),
        "thin_wall_slits_sample": summary.get("thin_wall_slits_sample") or [],
        "lint_warnings": [w.to_dict() for w in report.warnings[:8]],
    }
    pool["actual_dims"] = actual_dims

    script_ref: dict[str, Any] = {
        "revision": rev,
        "script_summary": str(geom.get("script_summary") or "")[:400],
        "key_params": geom.get("key_params") if isinstance(geom.get("key_params"), dict) else {},
        "script_code": str(geom.get("script_code") or ""),
    }
    pool["script_ref"] = script_ref
    return pool


def record_governance(
    state: dict[str, Any],
    *,
    actor: str,
    decision: str,
    note: str,
) -> dict[str, Any]:
    """Append a revision-bound governance event (`cad_vision` finding or `main` arbitration)."""
    pool = get_pool(state)
    rev = int(pool.get("revision") or 0)
    gov = list(pool.get("governance") or [])
    gov.append({
        "revision": rev,
        "actor": str(actor),
        "decision": str(decision),
        "note": str(note)[:500],
    })
    pool["governance"] = gov[-12:]
    return pool


def record_user_steer(state: dict[str, Any], message: str) -> dict[str, Any]:
    """Persist a mid-run user hot-steer instruction into the shared blackboard so all downstream threads obey it."""
    clean = str(message or "").strip()[:800]
    if not clean:
        return get_pool(state)
    pool = get_pool(state)
    rev = int(pool.get("revision") or 0)
    steers = list(pool.get("user_steers") or [])
    if not steers or steers[-1].get("note") != clean:
        steers.append({"revision": rev, "note": clean})
    pool["user_steers"] = steers[-8:]
    return pool


def format_pool_for_prompt(
    state: dict[str, Any],
    *,
    include_script: bool = True,
    max_script_chars: int = 3600,
) -> str:
    """Format a compact, high-signal hot summary of `dim_pool` for LLM agents."""
    pool = state.get("dim_pool")
    if not isinstance(pool, dict):
        return ""
    rev = pool.get("revision", 0)
    spec_dims = pool.get("spec_dims") or {}
    actual = pool.get("actual_dims") or {}
    script_ref = pool.get("script_ref") or {}

    lines = [f"【共享尺寸与事实池 rev={rev}（以下实测数据由几何引擎精确计算，不可伪造）】"]
    if spec_dims:
        compact_spec = {k: v for k, v in spec_dims.items() if k != "user_request_excerpt" and v is not None}
        if compact_spec:
            lines.append(f"- 目标规格(main): {json.dumps(compact_spec, ensure_ascii=False)}")
    steers = [s for s in (pool.get("user_steers") or []) if s.get("note")]
    if steers:
        lines.append(
            "- 【用户运行中热插话指令（最高优先级，必须遵守）】: "
            + " | ".join(str(s["note"])[:200] for s in steers[-4:])
        )
    if actual:
        span = actual.get("span_um") or []
        bbox = actual.get("bbox_um") or []
        lines.append(
            f"- 几何实测(Shapely): 外包框={bbox} μm, 总尺寸={span[0] if len(span) >= 2 else '?'}×{span[1] if len(span) >= 2 else '?'} μm, "
            f"通道高={actual.get('channel_height_um')} μm, 流体域={actual.get('fluid_regions')}, "
            f"内孔/微柱={actual.get('hole_count')}, 端口数={actual.get('port_count')}"
        )
        notches = int(actual.get("corner_notch_count") or 0)
        if notches > 0:
            samples = actual.get("corner_notches_sample") or []
            lines.append(
                f"- ⚠ 确定性体检告警: 检测到 {notches} 处 90° 外拐角方形阶梯缺口（典型原因：两段 cap='flat' 直线拼直角而非 polyline_channel），"
                f"示例坐标={json.dumps(samples[:4], ensure_ascii=False)}"
            )
        v_notches = int(actual.get("v_notch_count") or 0)
        if v_notches > 0:
            vsamples = actual.get("v_notches_sample") or []
            lines.append(
                f"- ⚠ 确定性体检告警: 检测到 {v_notches} 处斜接锐角 V 形尖刺凹口（典型原因：斜向 taper/channel 用了 cap='flat' 直接拼接水平道），"
                f"示例坐标={json.dumps(vsamples[:4], ensure_ascii=False)}"
            )
        slits = int(actual.get("thin_wall_slit_count") or 0)
        if slits > 0:
            ssamples = actual.get("thin_wall_slits_sample") or []
            lines.append(
                f"- ⚠ 确定性体检告警: 检测到 {slits} 处极薄 PDMS 窄缝壁（<16 μm，典型原因：相邻立柱/通道中心距小于两级半宽之和 + 40 μm），"
                f"示例坐标={json.dumps(ssamples[:4], ensure_ascii=False)}"
            )
        ports_info = actual.get("ports") or []
        if ports_info:
            port_strs: list[str] = []
            for p in ports_info[:8]:
                seg = p.get("name", "?")
                if p.get("diameter_um"):
                    seg += f" Ø{p['diameter_um']:g}"
                if p.get("lead_width_um") and p.get("lead_length_um"):
                    seg += f"(引出W{p['lead_width_um']:g}×L{p['lead_length_um']:g}μm)"
                port_strs.append(seg)
            lines.append(f"- 端口实测(Shapely): {', '.join(port_strs)}")
        if actual.get("lead_symmetry_note"):
            lines.append(f"- ⚠ 左右对称性实测: {actual['lead_symmetry_note']}")
    if script_ref.get("key_params"):
        lines.append(f"- CAD 声明关键参数: {json.dumps(script_ref['key_params'], ensure_ascii=False)}")
    if include_script and script_ref.get("script_code"):
        code = str(script_ref["script_code"]).strip()
        if len(code) > max_script_chars:
            code = code[:max_script_chars] + "\n# ... (truncated)"
        lines.append(f"- 当前 CAD 脚本代码（可用于核对精确坐标与净长）:\n```python\n{code}\n```")
    gov = [g for g in (pool.get("governance") or []) if g.get("revision") == rev]
    if gov:
        lines.append("- 本版审核记录: " + " | ".join(f"{g['actor']}:{g['decision']}({g['note'][:80]})" for g in gov[-3:]))
    return "\n".join(lines)
