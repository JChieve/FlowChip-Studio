"""Analytics dashboard summary route (tokens, jobs, convergence, recent projects)."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import FastAPI, Query

from backend.auth import Owner, project
from backend.storage import db
from engineering.comsol.client import solver_capabilities

_DASHBOARD_STAGE_LABELS = {
    "language": "需求理解 (Language)",
    "compiler": "CAD 编译 (Compiler)",
    "comsol": "仿真配置 (COMSOL)",
    "review": "工程评审 (Review)",
    "audit": "工程复核 (Audit)",
    "analysis": "结果分析 (Analysis)",
    "error_feedback": "错误诊断 (Feedback)",
    "title": "项目命名 (Title)",
}

_DASHBOARD_CHIP_LABELS = {
    "blocks": "积木式自由布局 (blocks)",
    "script": "参数化脚本 (script)",
    "modular": "顺序拼接 (modular)",
    "T_junction": "T 型液滴 (T_junction)",
    "Y_junction": "Y 型混合 (Y_junction)",
    "straight": "直通道 (straight)",
}

_DASHBOARD_BLOCK_LABELS = {
    "well": "储液孔 / 端口 (well)",
    "chamber": "腔室 (chamber)",
    "channel": "微通道 (channel)",
    "node": "连接节点 (node)",
    "linear_array": "线性阵列 (linear_array)",
    "pillar_array": "微柱阵列 (pillar_array)",
    "spiral": "螺旋通道 (spiral)",
    "bifurcation_tree": "二叉分流树 (bifurcation_tree)",
    "gradient_tree": "浓度梯度树 (gradient_tree)",
}

_DASHBOARD_RUN_LABELS = {
    "completed": "已完成",
    "awaiting_confirmation": "待确认",
    "needs_input": "追问澄清",
    "engineering": "工程计算中",
    "parsing": "解析中",
    "queued": "排队中",
    "failed": "失败",
    "rejected": "已拒绝",
    "cancelled": "已取消",
}


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def register_dashboard_routes(app: FastAPI) -> None:
    @app.get("/api/dashboard/summary")
    def dashboard_summary(
        identity: Owner,
        time_range: Literal["7d", "30d", "all"] = Query("30d", alias="range"),
        project_id: str | None = Query(None),
    ):
        now_dt = datetime.now(timezone.utc)
        since_iso: str | None = None
        days_window = 0
        if time_range == "7d":
            days_window = 7
            since_iso = (now_dt - timedelta(days=7)).isoformat()
        elif time_range == "30d":
            days_window = 30
            since_iso = (now_dt - timedelta(days=30)).isoformat()

        with db() as conn:
            if project_id:
                project(conn, project_id, identity)

            solver = solver_capabilities(conn, identity)
            proj_rows = conn.execute(
                "SELECT id, name, created_at FROM projects WHERE owner=? ORDER BY created_at DESC",
                (identity,),
            ).fetchall()
            proj_map = {r["id"]: dict(r) for r in proj_rows}
            target_proj_ids = [project_id] if project_id else list(proj_map.keys())

            usage_where = ["owner=?"]
            usage_params: list = [identity]
            if since_iso:
                usage_where.append("created_at>=?")
                usage_params.append(since_iso)
            if project_id:
                usage_where.append("project_id=?")
                usage_params.append(project_id)

            usage_rows = conn.execute(
                f"""SELECT project_id, stage, provider, model,
                           input_tokens, output_tokens, cached_tokens, total_tokens,
                           latency_ms, created_at
                    FROM llm_usage WHERE {' AND '.join(usage_where)} ORDER BY created_at ASC""",
                usage_params,
            ).fetchall()

            total_tokens = input_tokens = output_tokens = cached_tokens = latency_sum = 0
            daily_map: dict[str, dict] = {}
            if days_window > 0:
                for offset in range(days_window - 1, -1, -1):
                    day_str = (now_dt - timedelta(days=offset)).strftime("%Y-%m-%d")
                    daily_map[day_str] = {
                        "date": day_str, "input_tokens": 0, "output_tokens": 0, "total_tokens": 0, "calls": 0,
                    }

            model_agg: dict[tuple[str, str], dict] = {}
            stage_agg: dict[str, dict] = {}
            proj_tokens: dict[str, int] = {}

            for r in usage_rows:
                inp = int(r["input_tokens"] or 0)
                out = int(r["output_tokens"] or 0)
                cac = int(r["cached_tokens"] or 0)
                tot = int(r["total_tokens"] or (inp + out))
                lat = int(r["latency_ms"] or 0)
                total_tokens += tot
                input_tokens += inp
                output_tokens += out
                cached_tokens += cac
                latency_sum += lat

                day_str = str(r["created_at"])[:10]
                d_entry = daily_map.setdefault(day_str, {
                    "date": day_str, "input_tokens": 0, "output_tokens": 0, "total_tokens": 0, "calls": 0,
                })
                d_entry["input_tokens"] += inp
                d_entry["output_tokens"] += out
                d_entry["total_tokens"] += tot
                d_entry["calls"] += 1

                mkey = (str(r["provider"]), str(r["model"]))
                m_entry = model_agg.setdefault(mkey, {
                    "provider": mkey[0], "model": mkey[1],
                    "input_tokens": 0, "output_tokens": 0, "total_tokens": 0, "calls": 0, "_lat_sum": 0,
                })
                m_entry["input_tokens"] += inp
                m_entry["output_tokens"] += out
                m_entry["total_tokens"] += tot
                m_entry["calls"] += 1
                m_entry["_lat_sum"] += lat

                st = str(r["stage"] or "other")
                s_entry = stage_agg.setdefault(st, {
                    "stage": st, "label": _DASHBOARD_STAGE_LABELS.get(st, st),
                    "input_tokens": 0, "output_tokens": 0, "total_tokens": 0, "calls": 0, "_lat_sum": 0,
                })
                s_entry["input_tokens"] += inp
                s_entry["output_tokens"] += out
                s_entry["total_tokens"] += tot
                s_entry["calls"] += 1
                s_entry["_lat_sum"] += lat

                if r["project_id"]:
                    proj_tokens[r["project_id"]] = proj_tokens.get(r["project_id"], 0) + tot

            llm_calls = len(usage_rows)
            avg_latency_ms = int(round(latency_sum / llm_calls)) if llm_calls else 0

            by_model = sorted(
                [
                    {
                        "provider": v["provider"], "model": v["model"],
                        "input_tokens": v["input_tokens"], "output_tokens": v["output_tokens"],
                        "total_tokens": v["total_tokens"], "calls": v["calls"],
                        "avg_latency_ms": int(round(v["_lat_sum"] / v["calls"])) if v["calls"] else 0,
                    }
                    for v in model_agg.values()
                ],
                key=lambda x: x["total_tokens"],
                reverse=True,
            )
            by_stage = sorted(
                [
                    {
                        "stage": v["stage"], "label": v["label"],
                        "input_tokens": v["input_tokens"], "output_tokens": v["output_tokens"],
                        "total_tokens": v["total_tokens"], "calls": v["calls"],
                        "avg_latency_ms": int(round(v["_lat_sum"] / v["calls"])) if v["calls"] else 0,
                    }
                    for v in stage_agg.values()
                ],
                key=lambda x: x["total_tokens"],
                reverse=True,
            )
            daily_tokens = [daily_map[k] for k in sorted(daily_map.keys())]

            versions_rows = []
            runs_rows = []
            jobs_rows = []
            artifacts_count = 0
            artifacts_bytes = 0

            if target_proj_ids:
                placeholders = ",".join("?" for _ in target_proj_ids)
                time_clause = " AND created_at>=?" if since_iso else ""
                base_params = [*target_proj_ids, *([since_iso] if since_iso else [])]
                versions_rows = conn.execute(
                    f"SELECT id, project_id, parameters, created_at FROM versions WHERE project_id IN ({placeholders}){time_clause} ORDER BY created_at DESC",
                    base_params,
                ).fetchall()
                runs_rows = conn.execute(
                    f"SELECT id, project_id, status, created_at FROM runs WHERE project_id IN ({placeholders}){time_clause} ORDER BY created_at DESC",
                    base_params,
                ).fetchall()
                jobs_rows = conn.execute(
                    f"SELECT id, project_id, version_id, state, stage, output, created_at, started_at, finished_at FROM jobs WHERE project_id IN ({placeholders}){time_clause} ORDER BY created_at DESC",
                    base_params,
                ).fetchall()
                art_row = conn.execute(
                    f"""SELECT COUNT(*) AS cnt, COALESCE(SUM(a.size), 0) AS total_size
                        FROM artifacts a JOIN jobs j ON j.id=a.job_id
                        WHERE a.project_id IN ({placeholders})"""
                    + (" AND j.created_at>=?" if since_iso else ""),
                    base_params,
                ).fetchone()
                if art_row is not None:
                    artifacts_count = int(art_row["cnt"] or 0)
                    artifacts_bytes = int(art_row["total_size"] or 0)

            chip_type_counts: dict[str, int] = {}
            block_counts: dict[str, int] = {}
            latest_chip_by_proj: dict[str, str] = {}
            versions_by_proj: dict[str, int] = {}
            version_chip_map: dict[str, str] = {}

            for v in versions_rows:
                pid = v["project_id"]
                versions_by_proj[pid] = versions_by_proj.get(pid, 0) + 1
                try:
                    params_obj = json.loads(v["parameters"])
                except Exception:
                    params_obj = {}
                ctype = str(params_obj.get("chip_type") or "unknown")
                version_chip_map[v["id"]] = ctype
                latest_chip_by_proj.setdefault(pid, ctype)
                chip_type_counts[ctype] = chip_type_counts.get(ctype, 0) + 1
                for el in (params_obj.get("geometry") or {}).get("elements") or []:
                    if isinstance(el, dict) and el.get("kind"):
                        k = str(el["kind"])
                        block_counts[k] = block_counts.get(k, 0) + 1

            chip_types = sorted(
                [{"chip_type": k, "label": _DASHBOARD_CHIP_LABELS.get(k, k), "count": c} for k, c in chip_type_counts.items()],
                key=lambda x: x["count"],
                reverse=True,
            )
            top_blocks = sorted(
                [{"kind": k, "label": _DASHBOARD_BLOCK_LABELS.get(k, k), "count": c} for k, c in block_counts.items()],
                key=lambda x: x["count"],
                reverse=True,
            )[:6]

            run_status_counts: dict[str, int] = {}
            runs_by_proj: dict[str, int] = {}
            latest_run_by_proj: dict[str, tuple[str, str]] = {}
            for r in runs_rows:
                st = str(r["status"])
                pid = r["project_id"]
                run_status_counts[st] = run_status_counts.get(st, 0) + 1
                runs_by_proj[pid] = runs_by_proj.get(pid, 0) + 1
                latest_run_by_proj.setdefault(pid, (st, str(r["created_at"])))

            run_statuses = sorted(
                [{"status": k, "label": _DASHBOARD_RUN_LABELS.get(k, k), "count": c} for k, c in run_status_counts.items()],
                key=lambda x: x["count"],
                reverse=True,
            )

            jobs_total = len(jobs_rows)
            jobs_succeeded = jobs_failed = simulations_succeeded = simulations_converged = 0
            cad_durations: list[float] = []
            sim_durations: list[float] = []
            recent_sims: list[dict] = []

            for j in jobs_rows:
                state = str(j["state"])
                if state == "succeeded":
                    jobs_succeeded += 1
                elif state == "failed":
                    jobs_failed += 1
                out_obj = {}
                if j["output"]:
                    try:
                        out_obj = json.loads(j["output"])
                    except Exception:
                        out_obj = {}
                sim_status = out_obj.get("simulation_status")
                t_start, t_end = _parse_iso(j["started_at"]), _parse_iso(j["finished_at"])
                dur_s = (t_end - t_start).total_seconds() if (t_start and t_end and t_end >= t_start) else None
                if dur_s is not None and state == "succeeded":
                    (sim_durations if sim_status == "succeeded" else cad_durations).append(dur_s)
                if sim_status == "succeeded":
                    simulations_succeeded += 1
                    res_obj = out_obj.get("result") or {}
                    conv = bool(res_obj.get("converged", False))
                    if conv:
                        simulations_converged += 1
                    metrics_obj = res_obj.get("metrics") or {}
                    if len(recent_sims) < 5:
                        pid = j["project_id"]
                        recent_sims.append({
                            "project_id": pid,
                            "project_name": (proj_map.get(pid) or {}).get("name") or "未命名项目",
                            "job_id": j["id"],
                            "chip_type": version_chip_map.get(j["version_id"] or "") or latest_chip_by_proj.get(pid) or "unknown",
                            "dimension": res_obj.get("dimension") or "2D",
                            "converged": conv,
                            "pressure_drop_pa": metrics_obj.get("pressure_drop_pa"),
                            "max_velocity_m_s": metrics_obj.get("max_velocity_m_s"),
                            "finished_at": j["finished_at"] or j["created_at"],
                        })

            finished_jobs = jobs_succeeded + jobs_failed
            recent_projects = [
                {
                    "id": pid,
                    "name": proj_map[pid]["name"],
                    "chip_type": latest_chip_by_proj.get(pid),
                    "versions_count": versions_by_proj.get(pid, 0),
                    "runs_count": runs_by_proj.get(pid, 0),
                    "last_status": latest_run_by_proj.get(pid, ("idle", proj_map[pid]["created_at"]))[0],
                    "total_tokens": proj_tokens.get(pid, 0),
                    "updated_at": latest_run_by_proj.get(pid, ("idle", proj_map[pid]["created_at"]))[1],
                }
                for pid in target_proj_ids
            ]
            recent_projects.sort(key=lambda x: x["updated_at"], reverse=True)

            return {
                "range": time_range,
                "project_id": project_id,
                "kpis": {
                    "total_tokens": total_tokens,
                    "input_tokens": input_tokens,
                    "output_tokens": output_tokens,
                    "cached_tokens": cached_tokens,
                    "llm_calls": llm_calls,
                    "avg_latency_ms": avg_latency_ms,
                    "projects_count": len(target_proj_ids),
                    "versions_count": len(versions_rows),
                    "runs_count": len(runs_rows),
                    "jobs_total": jobs_total,
                    "jobs_succeeded": jobs_succeeded,
                    "jobs_failed": jobs_failed,
                    "job_success_rate": round((jobs_succeeded / finished_jobs) * 100, 1) if finished_jobs else None,
                    "simulations_succeeded": simulations_succeeded,
                    "simulations_converged": simulations_converged,
                    "convergence_rate": round((simulations_converged / simulations_succeeded) * 100, 1) if simulations_succeeded else None,
                    "artifacts_count": artifacts_count,
                    "artifacts_bytes": artifacts_bytes,
                    "compute_nodes_online": solver["compute_nodes_online"],
                    "solver_configured": solver["solver_configured"],
                },
                "daily_tokens": daily_tokens,
                "by_model": by_model,
                "by_stage": by_stage,
                "chip_types": chip_types,
                "top_blocks": top_blocks,
                "run_statuses": run_statuses,
                "sim_performance": {
                    "avg_cad_seconds": round(sum(cad_durations) / len(cad_durations), 1) if cad_durations else None,
                    "avg_sim_seconds": round(sum(sim_durations) / len(sim_durations), 1) if sim_durations else None,
                    "total_sim_runs": simulations_succeeded,
                    "recent_sims": recent_sims,
                },
                "recent_projects": recent_projects[:12],
            }
