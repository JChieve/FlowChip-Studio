import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, Cpu, Folder, Loader2, RefreshCw, Waves } from 'lucide-react';
import { fetchDashboardSummary } from '../../api';
import type { DashboardRange, DashboardSummary } from '../../types';

export interface TelemetryViewProps {
  apiHealthy: boolean | null;
  onOpenProjectById: (projectId: string) => void;
}

export const TelemetryView: React.FC<TelemetryViewProps> = ({
  apiHealthy,
  onOpenProjectById,
}) => {
  const [range, setRange] = useState<DashboardRange>('30d');
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(
    async (r: DashboardRange) => {
      if (!apiHealthy) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++reqSeqRef.current;

      setLoading(true);
      setError(null);
      try {
        const res = await fetchDashboardSummary(r, undefined, controller.signal);
        if (controller.signal.aborted || reqSeqRef.current !== seq) return;
        setData(res);
      } catch (err) {
        if (controller.signal.aborted || reqSeqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : '加载统计数据失败');
      } finally {
        if (reqSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [apiHealthy]
  );

  useEffect(() => {
    void load(range);
    return () => {
      abortRef.current?.abort();
    };
  }, [range, load]);

  return (
    <div className="fc-scroll flex h-full flex-1 flex-col bg-[var(--bg)] p-5">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div>
            <h1 className="m-0 flex items-center gap-2 text-[16px] font-semibold text-[var(--text)]">
              <BarChart3 className="h-4 w-4 text-[var(--accent-text)]" />
              <span>模型用量与工程统计</span>
            </h1>
            <p className="mt-1 mb-0 text-[12px] text-[var(--text-2)]">
              实时汇总本地项目的 Token 消耗、Agent 轮次、CAD/COMSOL 作业成功率与收敛情况。
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {(['7d', '30d', 'all'] as DashboardRange[]).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={`fc-btn h-7 px-2.5 text-[11.5px] ${
                  range === r ? 'fc-btn-primary' : 'fc-btn-secondary'
                }`}
              >
                {r === '7d' ? '近 7 天' : r === '30d' ? '近 30 天' : '全部'}
              </button>
            ))}
            <button
              type="button"
              disabled={loading}
              onClick={() => void load(range)}
              className="fc-btn fc-btn-secondary h-7 px-2"
              title="刷新"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'fc-spin' : ''}`} />
            </button>
          </div>
        </div>

        {!apiHealthy ? (
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-6 text-center text-[12.5px] text-[var(--text-2)]">
            本地引擎未连接，连接后自动展示统计数据。
          </div>
        ) : error ? (
          <div className="rounded-lg border border-[var(--danger)] bg-[var(--danger-soft)] p-3 text-[12px] text-[var(--text)]">
            {error}
          </div>
        ) : loading && !data ? (
          <div className="flex items-center justify-center gap-2 py-16 text-[12.5px] text-[var(--text-2)]">
            <Loader2 className="fc-spin h-4 w-4" />
            <span>正在加载统计数据…</span>
          </div>
        ) : data ? (
          <>
            {/* KPI Grid */}
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--text-3)]">
                  <span>累计 Tokens</span>
                  <Cpu className="h-3.5 w-3.5" />
                </div>
                <div className="mono mt-1 text-[20px] font-semibold text-[var(--text)]">
                  {data.kpis.total_tokens.toLocaleString()}
                </div>
                <div className="mono mt-0.5 text-[11px] text-[var(--text-3)]">
                  {data.kpis.llm_calls} 次调用 · 均耗时 {data.kpis.avg_latency_ms} ms
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--text-3)]">
                  <span>项目 / 版本 / 轮次</span>
                  <Folder className="h-3.5 w-3.5" />
                </div>
                <div className="mono mt-1 text-[20px] font-semibold text-[var(--text)]">
                  {data.kpis.projects_count} / {data.kpis.versions_count}
                </div>
                <div className="mono mt-0.5 text-[11px] text-[var(--text-3)]">
                  共 {data.kpis.runs_count} 轮 Agent 运行
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--text-3)]">
                  <span>工程作业成功率</span>
                  <Waves className="h-3.5 w-3.5" />
                </div>
                <div className="mono mt-1 text-[20px] font-semibold text-[var(--text)]">
                  {data.kpis.job_success_rate !== null ? `${data.kpis.job_success_rate}%` : '—'}
                </div>
                <div className="mono mt-0.5 text-[11px] text-[var(--text-3)]">
                  成功 {data.kpis.jobs_succeeded} / 共 {data.kpis.jobs_total}
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <div className="flex items-center justify-between text-[11.5px] text-[var(--text-3)]">
                  <span>仿真收敛率</span>
                  <Waves className="h-3.5 w-3.5" />
                </div>
                <div className="mono mt-1 text-[20px] font-semibold text-[var(--text)]">
                  {data.kpis.convergence_rate !== null ? `${data.kpis.convergence_rate}%` : '—'}
                </div>
                <div className="mono mt-0.5 text-[11px] text-[var(--text-3)]">
                  收敛 {data.kpis.simulations_converged} / 成功 {data.kpis.simulations_succeeded}
                </div>
              </div>
            </div>

            {/* Model Usage & Stage Breakdown */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <div className="mb-2.5 text-[12.5px] font-semibold text-[var(--text)]">按模型统计</div>
                {data.by_model.length === 0 ? (
                  <div className="text-[12px] text-[var(--text-3)]">暂无记录</div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {data.by_model.map((m) => (
                      <div
                        key={`${m.provider}-${m.model}`}
                        className="flex items-center justify-between rounded bg-[var(--surface-2)] px-2.5 py-1.5 text-[12px]"
                      >
                        <span className="mono truncate font-medium text-[var(--text)]">
                          {m.provider} / {m.model}
                        </span>
                        <span className="mono shrink-0 text-[11.5px] text-[var(--text-2)]">
                          {m.total_tokens.toLocaleString()} tok · {m.calls} 次
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                <div className="mb-2.5 text-[12.5px] font-semibold text-[var(--text)]">按阶段统计</div>
                {data.by_stage.length === 0 ? (
                  <div className="text-[12px] text-[var(--text-3)]">暂无记录</div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {data.by_stage.map((s) => (
                      <div
                        key={s.stage}
                        className="flex items-center justify-between rounded bg-[var(--surface-2)] px-2.5 py-1.5 text-[12px]"
                      >
                        <span className="truncate font-medium text-[var(--text)]">{s.label}</span>
                        <span className="mono shrink-0 text-[11.5px] text-[var(--text-2)]">
                          {s.total_tokens.toLocaleString()} tok · {s.avg_latency_ms}ms
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Recent Projects Table */}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
              <div className="mb-2.5 text-[12.5px] font-semibold text-[var(--text)]">近期活跃项目</div>
              {data.recent_projects.length === 0 ? (
                <div className="text-[12px] text-[var(--text-3)]">暂无项目</div>
              ) : (
                <div className="divide-y divide-[var(--border)]">
                  {data.recent_projects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onOpenProjectById(p.id)}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent px-1 py-2 text-left text-[12px] hover:bg-[var(--surface-hover)]"
                    >
                      <span className="truncate font-medium text-[var(--text)]">{p.name}</span>
                      <span className="mono shrink-0 text-[11px] text-[var(--text-3)]">
                        {p.chip_type || '-'} · {p.versions_count} 版本 · {p.runs_count} 轮 ·{' '}
                        {p.total_tokens.toLocaleString()} tok
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
};
