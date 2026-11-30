import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Card } from '@astryxdesign/core/Card';
import { Heading } from '@astryxdesign/core/Heading';
import { Text } from '@astryxdesign/core/Text';
import { Badge, type BadgeVariant } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { ProgressBar, type ProgressBarVariant } from '@astryxdesign/core/ProgressBar';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Spinner } from '@astryxdesign/core/Spinner';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Table, pixel, proportional, type TableColumn } from '@astryxdesign/core/Table';
import {
  Activity,
  ArrowUpRight,
  Cpu,
  Database,
  Layers,
  RefreshCw,
  Sparkles,
  Waves,
} from 'lucide-react';
import { fetchDashboardSummary } from '../api';
import {
  DashboardDailyTokenPoint,
  DashboardProjectRow,
  DashboardRange,
  DashboardSummary,
  ProjectSummary,
} from '../types';

interface DashboardPageProps {
  projects: ProjectSummary[];
  onOpenProject: (projectId: string) => void;
  onStartNewDesign: () => void;
}

function formatCompactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString('zh-CN');
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatDuration(seconds: number | null): string {
  if (seconds == null) return '—';
  if (seconds >= 60) {
    const mins = Math.floor(seconds / 60);
    const rem = Math.round(seconds % 60);
    return `${mins}m ${rem}s`;
  }
  return `${seconds.toFixed(1)}s`;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '—';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  return iso.slice(0, 10);
}

const STATUS_META: Record<string, { label: string; variant: BadgeVariant }> = {
  completed: { label: '已完成', variant: 'success' },
  awaiting_confirmation: { label: '待确认', variant: 'info' },
  needs_input: { label: '待补充', variant: 'warning' },
  engineering: { label: '计算中', variant: 'blue' },
  parsing: { label: '解析中', variant: 'blue' },
  queued: { label: '排队中', variant: 'neutral' },
  failed: { label: '失败', variant: 'error' },
  rejected: { label: '已拒绝', variant: 'neutral' },
  cancelled: { label: '已取消', variant: 'neutral' },
  idle: { label: '新建', variant: 'neutral' },
};

const CHIP_TYPE_SHORT: Record<string, string> = {
  blocks: '积木布局',
  modular: '顺序拼接',
  T_junction: 'T 型液滴',
  Y_junction: 'Y 型混合',
  straight: '直通道',
};

const PROGRESS_VARIANTS: ProgressBarVariant[] = ['accent', 'success', 'warning', 'neutral'];

function buildMockDashboard(range: DashboardRange): DashboardSummary {
  const days = range === '7d' ? 7 : 14;
  const now = new Date();
  const daily: DashboardDailyTokenPoint[] = [];
  const seeds = [
    [18200, 6400, 7],
    [24500, 9100, 11],
    [12800, 4200, 5],
    [31900, 12400, 14],
    [28400, 10200, 12],
    [41200, 15800, 18],
    [35600, 13100, 15],
    [19400, 7300, 8],
    [27600, 9800, 10],
    [46800, 17900, 21],
    [38900, 14200, 16],
    [22100, 8100, 9],
    [33400, 11900, 13],
    [49200, 18600, 19],
  ];
  let totalIn = 0;
  let totalOut = 0;
  let totalCalls = 0;
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400_000);
    const [inp, out, calls] = seeds[(days - 1 - i) % seeds.length];
    totalIn += inp;
    totalOut += out;
    totalCalls += calls;
    daily.push({
      date: d.toISOString().slice(0, 10),
      input_tokens: inp,
      output_tokens: out,
      total_tokens: inp + out,
      calls,
    });
  }
  const totalTok = totalIn + totalOut;
  return {
    range,
    project_id: null,
    kpis: {
      total_tokens: totalTok,
      input_tokens: totalIn,
      output_tokens: totalOut,
      cached_tokens: Math.round(totalIn * 0.28),
      llm_calls: totalCalls,
      avg_latency_ms: 2140,
      projects_count: 8,
      versions_count: 26,
      runs_count: 42,
      jobs_total: 23,
      jobs_succeeded: 21,
      jobs_failed: 2,
      job_success_rate: 91.3,
      simulations_succeeded: 16,
      simulations_converged: 15,
      convergence_rate: 93.8,
      artifacts_count: 98,
      artifacts_bytes: 142 * 1024 * 1024,
      compute_nodes_online: 1,
      solver_configured: true,
    },
    daily_tokens: daily,
    by_model: [
      {
        provider: 'qwen',
        model: 'qwen-plus',
        input_tokens: Math.round(totalIn * 0.56),
        output_tokens: Math.round(totalOut * 0.52),
        total_tokens: Math.round(totalTok * 0.55),
        calls: Math.round(totalCalls * 0.58),
        avg_latency_ms: 1850,
      },
      {
        provider: 'deepseek',
        model: 'deepseek-chat',
        input_tokens: Math.round(totalIn * 0.29),
        output_tokens: Math.round(totalOut * 0.31),
        total_tokens: Math.round(totalTok * 0.3),
        calls: Math.round(totalCalls * 0.28),
        avg_latency_ms: 2420,
      },
      {
        provider: 'anthropic',
        model: 'claude-sonnet-4',
        input_tokens: Math.round(totalIn * 0.15),
        output_tokens: Math.round(totalOut * 0.17),
        total_tokens: Math.round(totalTok * 0.15),
        calls: Math.max(1, totalCalls - Math.round(totalCalls * 0.86)),
        avg_latency_ms: 2680,
      },
    ],
    by_stage: [
      {
        stage: 'compiler',
        label: 'CAD 编译 (Compiler)',
        input_tokens: Math.round(totalIn * 0.44),
        output_tokens: Math.round(totalOut * 0.51),
        total_tokens: Math.round(totalTok * 0.46),
        calls: Math.round(totalCalls * 0.38),
        avg_latency_ms: 2890,
      },
      {
        stage: 'language',
        label: '需求理解 (Language)',
        input_tokens: Math.round(totalIn * 0.31),
        output_tokens: Math.round(totalOut * 0.24),
        total_tokens: Math.round(totalTok * 0.29),
        calls: Math.round(totalCalls * 0.36),
        avg_latency_ms: 1620,
      },
      {
        stage: 'comsol',
        label: '仿真配置 (COMSOL)',
        input_tokens: Math.round(totalIn * 0.16),
        output_tokens: Math.round(totalOut * 0.14),
        total_tokens: Math.round(totalTok * 0.15),
        calls: Math.round(totalCalls * 0.16),
        avg_latency_ms: 1940,
      },
      {
        stage: 'analysis',
        label: '结果分析 (Analysis)',
        input_tokens: Math.round(totalIn * 0.09),
        output_tokens: Math.round(totalOut * 0.11),
        total_tokens: Math.round(totalTok * 0.1),
        calls: Math.max(1, totalCalls - Math.round(totalCalls * 0.9)),
        avg_latency_ms: 1510,
      },
    ],
    chip_types: [
      { chip_type: 'blocks', label: '积木式自由布局 (blocks)', count: 14 },
      { chip_type: 'modular', label: '顺序拼接 (modular)', count: 6 },
      { chip_type: 'T_junction', label: 'T 型液滴 (T_junction)', count: 4 },
      { chip_type: 'Y_junction', label: 'Y 型混合 (Y_junction)', count: 2 },
    ],
    top_blocks: [
      { kind: 'channel', label: '微通道 (channel)', count: 48 },
      { kind: 'well', label: '储液孔 / 端口 (well)', count: 34 },
      { kind: 'chamber', label: '腔室 (chamber)', count: 15 },
      { kind: 'gradient_tree', label: '浓度梯度树 (gradient_tree)', count: 6 },
      { kind: 'pillar_array', label: '微柱阵列 (pillar_array)', count: 5 },
      { kind: 'spiral', label: '螺旋通道 (spiral)', count: 3 },
    ],
    run_statuses: [
      { status: 'completed', label: '已完成', count: 24 },
      { status: 'needs_input', label: '追问澄清', count: 10 },
      { status: 'awaiting_confirmation', label: '待确认', count: 5 },
      { status: 'failed', label: '失败', count: 3 },
    ],
    sim_performance: {
      avg_cad_seconds: 6.4,
      avg_sim_seconds: 38.2,
      total_sim_runs: 16,
      recent_sims: [
        {
          project_id: 'mock-1',
          project_name: '圣诞树浓度梯度观察芯片',
          job_id: 'sim-1',
          chip_type: 'blocks',
          dimension: '2D',
          converged: true,
          pressure_drop_pa: 1842,
          max_velocity_m_s: 0.0462,
          finished_at: new Date(now.getTime() - 25 * 60000).toISOString(),
        },
        {
          project_id: 'mock-2',
          project_name: '三入口鞘流聚焦微流控芯片',
          job_id: 'sim-2',
          chip_type: 'modular',
          dimension: '2D',
          converged: true,
          pressure_drop_pa: 965,
          max_velocity_m_s: 0.0715,
          finished_at: new Date(now.getTime() - 3 * 3600_000).toISOString(),
        },
        {
          project_id: 'mock-3',
          project_name: 'DLD 微柱阵列细胞分选芯片',
          job_id: 'sim-3',
          chip_type: 'blocks',
          dimension: '2D',
          converged: true,
          pressure_drop_pa: 3120,
          max_velocity_m_s: 0.0289,
          finished_at: new Date(now.getTime() - 18 * 3600_000).toISOString(),
        },
      ],
    },
    recent_projects: [
      {
        id: 'mock-1',
        name: '圣诞树浓度梯度观察芯片',
        chip_type: 'blocks',
        versions_count: 6,
        runs_count: 9,
        last_status: 'completed',
        total_tokens: 148200,
        updated_at: new Date(now.getTime() - 25 * 60000).toISOString(),
      },
      {
        id: 'mock-2',
        name: '三入口鞘流聚焦微流控芯片',
        chip_type: 'modular',
        versions_count: 4,
        runs_count: 6,
        last_status: 'completed',
        total_tokens: 86400,
        updated_at: new Date(now.getTime() - 3 * 3600_000).toISOString(),
      },
      {
        id: 'mock-3',
        name: 'DLD 微柱阵列细胞分选芯片',
        chip_type: 'blocks',
        versions_count: 5,
        runs_count: 8,
        last_status: 'awaiting_confirmation',
        total_tokens: 112900,
        updated_at: new Date(now.getTime() - 18 * 3600_000).toISOString(),
      },
      {
        id: 'mock-4',
        name: 'T型液滴生成芯片',
        chip_type: 'T_junction',
        versions_count: 3,
        runs_count: 5,
        last_status: 'completed',
        total_tokens: 42100,
        updated_at: new Date(now.getTime() - 2 * 86400_000).toISOString(),
      },
    ],
  };
}

interface TokenTrendChartProps {
  data: DashboardDailyTokenPoint[];
}

const TokenTrendChart: React.FC<TokenTrendChartProps> = ({ data }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const maxTotal = useMemo(
    () => Math.max(1, ...data.map((d) => d.total_tokens)),
    [data]
  );

  const hasAny = data.some((d) => d.total_tokens > 0);
  if (!hasAny) {
    return (
      <EmptyState
        isCompact
        icon={<Activity className="h-6 w-6 opacity-60" />}
        title="暂无 Token 消耗记录"
        description="完成一次 AI 对话设计或结果分析后，这里会自动绘制每日 Input / Output Token 趋势。"
      />
    );
  }

  const width = 620;
  const height = 210;
  const padLeft = 48;
  const padRight = 14;
  const padTop = 16;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const slotW = plotW / Math.max(1, data.length);
  const barW = Math.min(28, Math.max(6, slotW * 0.58));

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const labelEvery = data.length > 16 ? Math.ceil(data.length / 7) : data.length > 9 ? 2 : 1;
  const activePoint = hoveredIdx !== null ? data[hoveredIdx] : null;

  return (
    <div className="relative">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{ background: 'var(--accent, #2563eb)' }}
            />
            <Text type="supporting">Input Token</Text>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{ background: 'var(--ok, #10b981)' }}
            />
            <Text type="supporting">Output Token</Text>
          </span>
        </div>
        <div className="min-h-[18px]">
          {activePoint ? (
            <Text type="supporting" hasTabularNumbers>
              {activePoint.date} · 总计 {formatCompactNumber(activePoint.total_tokens)}（入{' '}
              {formatCompactNumber(activePoint.input_tokens)} / 出{' '}
              {formatCompactNumber(activePoint.output_tokens)} · {activePoint.calls} 次调用）
            </Text>
          ) : (
            <Text type="supporting">悬浮柱体查看单日详情</Text>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-[210px] w-full select-none"
        role="img"
        aria-label="每日 Token 用量趋势图"
      >
        {ticks.map((ratio) => {
          const y = padTop + plotH * (1 - ratio);
          const val = Math.round(maxTotal * ratio);
          return (
            <g key={ratio}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="currentColor"
                strokeOpacity={ratio === 0 ? 0.2 : 0.08}
                strokeDasharray={ratio === 0 ? undefined : '3 3'}
              />
              <text
                x={padLeft - 8}
                y={y + 3.5}
                textAnchor="end"
                fontSize="10"
                fill="currentColor"
                opacity={0.55}
              >
                {formatCompactNumber(val)}
              </text>
            </g>
          );
        })}

        {data.map((pt, idx) => {
          const cx = padLeft + slotW * idx + slotW / 2;
          const x = cx - barW / 2;
          const totalH = (pt.total_tokens / maxTotal) * plotH;
          const inH = (pt.input_tokens / maxTotal) * plotH;
          const outH = Math.max(0, totalH - inH);
          const yOut = padTop + plotH - totalH;
          const yIn = yOut + outH;
          const isHovered = hoveredIdx === idx;

          return (
            <g
              key={pt.date}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              style={{ cursor: 'pointer' }}
            >
              <rect
                x={padLeft + slotW * idx}
                y={padTop}
                width={slotW}
                height={plotH}
                fill="currentColor"
                fillOpacity={isHovered ? 0.05 : 0}
                rx={4}
              />
              {inH > 0 && (
                <rect
                  x={x}
                  y={yIn}
                  width={barW}
                  height={inH}
                  rx={outH > 0 ? 0 : 3}
                  fill="var(--accent, #2563eb)"
                  fillOpacity={isHovered ? 1 : 0.85}
                />
              )}
              {outH > 0 && (
                <rect
                  x={x}
                  y={yOut}
                  width={barW}
                  height={outH}
                  rx={3}
                  fill="var(--ok, #10b981)"
                  fillOpacity={isHovered ? 1 : 0.88}
                />
              )}
              {(idx % labelEvery === 0 || idx === data.length - 1) && (
                <text
                  x={cx}
                  y={height - 10}
                  textAnchor="middle"
                  fontSize="10"
                  fill="currentColor"
                  opacity={isHovered ? 0.95 : 0.55}
                >
                  {pt.date.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export const DashboardPage: React.FC<DashboardPageProps> = ({
  projects,
  onOpenProject,
  onStartNewDesign,
}) => {
  const [range, setRange] = useState<DashboardRange>('30d');
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [breakdownTab, setBreakdownTab] = useState<'model' | 'stage'>('stage');
  const [previewMode, setPreviewMode] = useState<'live' | 'demo'>('live');
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchDashboardSummary(range, selectedProjectId || null);
      setSummary(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载仪表盘数据失败');
    } finally {
      setLoading(false);
    }
  }, [range, selectedProjectId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeData = useMemo<DashboardSummary | null>(() => {
    if (previewMode === 'demo') return buildMockDashboard(range);
    return summary;
  }, [previewMode, range, summary]);

  const isDemo = previewMode === 'demo';
  const kpis = activeData?.kpis;
  const maxModelTokens = Math.max(1, ...(activeData?.by_model.map((m) => m.total_tokens) ?? [1]));
  const maxStageTokens = Math.max(1, ...(activeData?.by_stage.map((s) => s.total_tokens) ?? [1]));
  const totalChipCount = Math.max(
    1,
    (activeData?.chip_types ?? []).reduce((acc, item) => acc + item.count, 0)
  );
  const totalRunCount = Math.max(
    1,
    (activeData?.run_statuses ?? []).reduce((acc, item) => acc + item.count, 0)
  );

  const projectColumns: TableColumn<DashboardProjectRow & Record<string, unknown>>[] = useMemo(
    () => [
      {
        key: 'name',
        header: '项目名称',
        width: proportional(2.2, { minWidth: 160 }),
        renderCell: (row) => (
          <div className="flex flex-col gap-0.5">
            <Text weight="semibold" maxLines={1}>
              {row.name}
            </Text>
            <Text type="supporting" hasTabularNumbers>
              {row.runs_count} 轮对话 · 更新于 {formatRelativeTime(row.updated_at)}
            </Text>
          </div>
        ),
      },
      {
        key: 'chip_type',
        header: '芯片构型',
        width: proportional(1.1, { minWidth: 100 }),
        renderCell: (row) =>
          row.chip_type ? (
            <Badge
              variant="info"
              label={CHIP_TYPE_SHORT[row.chip_type] || row.chip_type}
            />
          ) : (
            <Text type="supporting">—</Text>
          ),
      },
      {
        key: 'versions_count',
        header: '版本数',
        width: pixel(84),
        align: 'end',
        renderCell: (row) => <Text hasTabularNumbers>{row.versions_count}</Text>,
      },
      {
        key: 'total_tokens',
        header: 'Token 消耗',
        width: pixel(116),
        align: 'end',
        renderCell: (row) => (
          <Text hasTabularNumbers>
            {row.total_tokens > 0 ? formatCompactNumber(row.total_tokens) : '—'}
          </Text>
        ),
      },
      {
        key: 'last_status',
        header: '最新状态',
        width: pixel(104),
        renderCell: (row) => {
          const st = STATUS_META[row.last_status] || STATUS_META.idle;
          return <Badge variant={st.variant} label={st.label} />;
        },
      },
      {
        key: 'action',
        header: '',
        width: pixel(84),
        align: 'end',
        renderCell: (row) => (
          <Button
            variant="ghost"
            size="sm"
            label="打开"
            icon={<ArrowUpRight className="h-3.5 w-3.5" />}
            isDisabled={isDemo}
            onClick={() => onOpenProject(row.id)}
          />
        ),
      },
    ],
    [isDemo, onOpenProject]
  );

  return (
    <section className="scroll h-full flex-1 overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-5">
        {/* Header & Filters */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <Heading level={2}>工作台数据看板</Heading>
              {isDemo && <Badge variant="purple" label="示例预览" />}
            </div>
            <Text type="supporting">
              实时追踪 LLM Token 消耗、微流控设计迭代、CAD 产出与 COMSOL 仿真健康度
            </Text>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <SegmentedControl
              size="sm"
              label="数据模式"
              value={previewMode}
              onChange={(val) => setPreviewMode(val as 'live' | 'demo')}
            >
              <SegmentedControlItem value="live" label="实时数据" />
              <SegmentedControlItem value="demo" label="示例预览" />
            </SegmentedControl>

            <SegmentedControl
              size="sm"
              label="统计时间范围"
              value={range}
              onChange={(val) => setRange(val as DashboardRange)}
            >
              <SegmentedControlItem value="7d" label="近 7 天" />
              <SegmentedControlItem value="30d" label="近 30 天" />
              <SegmentedControlItem value="all" label="全部" />
            </SegmentedControl>

            {!isDemo && projects.length > 0 && (
              <select
                aria-label="按项目筛选"
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="h-8 rounded-lg border px-2.5 text-xs outline-none"
                style={{
                  background: 'var(--bg-elevated, transparent)',
                  borderColor: 'var(--border, rgba(128,128,128,0.25))',
                  color: 'inherit',
                }}
              >
                <option value="">全部项目 ({projects.length})</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}

            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />}
              label="刷新"
              isDisabled={loading || isDemo}
              onClick={() => void loadData()}
            />
          </div>
        </div>

        {/* Hints / Errors */}
        {error && !isDemo && (
          <Banner status="error" title="无法加载看板数据" description={error} />
        )}

        {!isDemo && !loading && kpis && kpis.llm_calls === 0 && (
          <Banner
            status="info"
            title="Token 埋点已启用，等待新的 AI 对话记录"
            description="现有项目与仿真历史已自动聚合展示；从下一次 AI 对话起，系统会自动统计每次调用的 Input / Output Token 与环节耗时。"
            endContent={
              <Button
                variant="secondary"
                size="sm"
                icon={<Sparkles className="h-3.5 w-3.5" />}
                label="切换示例预览看效果"
                onClick={() => setPreviewMode('demo')}
              />
            }
          />
        )}

        {loading && !activeData ? (
          <div className="flex min-h-[320px] items-center justify-center">
            <Spinner />
          </div>
        ) : activeData && kpis ? (
          <>
            {/* Row 1: 4 KPI Cards */}
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
              <Card padding={4}>
                <div className="flex items-start justify-between gap-2">
                  <Text type="supporting">累计 Token 用量</Text>
                  <Sparkles className="h-4 w-4 opacity-60" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <Heading level={3} type="display-3">
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {formatCompactNumber(kpis.total_tokens)}
                    </span>
                  </Heading>
                  <Badge variant="info" label={`${kpis.llm_calls} 次调用`} />
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <Text type="supporting" hasTabularNumbers>
                    入 {formatCompactNumber(kpis.input_tokens)}
                  </Text>
                  <Text type="supporting" hasTabularNumbers>
                    出 {formatCompactNumber(kpis.output_tokens)}
                  </Text>
                  {kpis.cached_tokens > 0 && (
                    <Text type="supporting" hasTabularNumbers>
                      缓存 {formatCompactNumber(kpis.cached_tokens)}
                    </Text>
                  )}
                </div>
              </Card>

              <Card padding={4}>
                <div className="flex items-start justify-between gap-2">
                  <Text type="supporting">设计项目与版本</Text>
                  <Layers className="h-4 w-4 opacity-60" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <Heading level={3} type="display-3">
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {kpis.versions_count}
                    </span>
                  </Heading>
                  <Text type="supporting">个已确认版本</Text>
                </div>
                <div className="mt-2.5 flex items-center gap-3 text-xs">
                  <Text type="supporting" hasTabularNumbers>
                    {kpis.projects_count} 个项目
                  </Text>
                  <Text type="supporting" hasTabularNumbers>
                    {kpis.runs_count} 轮 AI 交互
                  </Text>
                </div>
              </Card>

              <Card padding={4}>
                <div className="flex items-start justify-between gap-2">
                  <Text type="supporting">CAD 与仿真成功率</Text>
                  <Waves className="h-4 w-4 opacity-60" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <Heading level={3} type="display-3">
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {kpis.job_success_rate != null ? `${kpis.job_success_rate}%` : '—'}
                    </span>
                  </Heading>
                  <Badge
                    variant={
                      kpis.job_success_rate == null
                        ? 'neutral'
                        : kpis.job_success_rate >= 85
                          ? 'success'
                          : 'warning'
                    }
                    label={`${kpis.jobs_succeeded}/${kpis.jobs_total} 任务`}
                  />
                </div>
                <div className="mt-2.5 flex items-center gap-3 text-xs">
                  <Text type="supporting" hasTabularNumbers>
                    仿真完成 {kpis.simulations_succeeded} 次
                  </Text>
                  {kpis.convergence_rate != null && (
                    <Text type="supporting" hasTabularNumbers>
                      收敛率 {kpis.convergence_rate}%
                    </Text>
                  )}
                </div>
              </Card>

              <Card padding={4}>
                <div className="flex items-start justify-between gap-2">
                  <Text type="supporting">工程产物与算力</Text>
                  <Database className="h-4 w-4 opacity-60" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <Heading level={3} type="display-3">
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                      {kpis.artifacts_count}
                    </span>
                  </Heading>
                  <Text type="supporting" hasTabularNumbers>
                    份文件 · {formatBytes(kpis.artifacts_bytes)}
                  </Text>
                </div>
                <div className="mt-2.5 flex items-center gap-2 text-xs">
                  <StatusDot
                    variant={kpis.compute_nodes_online > 0 || kpis.solver_configured ? 'success' : 'warning'}
                    label={
                      kpis.compute_nodes_online > 0
                        ? `COMSOL 在线节点 ${kpis.compute_nodes_online}`
                        : kpis.solver_configured
                          ? '本地求解器已配置'
                          : '仅 CAD 模式（无在线算力）'
                    }
                  />
                </div>
              </Card>
            </div>

            {/* Row 2: Token Trend + Token Breakdown */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <Card padding={4} className="lg:col-span-7">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <Heading level={3}>Token 每日消耗趋势</Heading>
                    <Text type="supporting">
                      按日统计 Input / Output 消耗，平均单次响应{' '}
                      {kpis.avg_latency_ms > 0 ? `${(kpis.avg_latency_ms / 1000).toFixed(2)}s` : '—'}
                    </Text>
                  </div>
                </div>
                <TokenTrendChart data={activeData.daily_tokens} />
              </Card>

              <Card padding={4} className="lg:col-span-5">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <Heading level={3}>Token 消耗拆解</Heading>
                  <SegmentedControl
                    size="sm"
                    label="拆解维度"
                    value={breakdownTab}
                    onChange={(v) => setBreakdownTab(v as 'model' | 'stage')}
                  >
                    <SegmentedControlItem value="stage" label="按 Agent 环节" />
                    <SegmentedControlItem value="model" label="按模型" />
                  </SegmentedControl>
                </div>

                {breakdownTab === 'stage' ? (
                  activeData.by_stage.length > 0 ? (
                    <div className="flex flex-col gap-3.5">
                      {activeData.by_stage.map((item, idx) => (
                        <div key={item.stage} className="flex flex-col gap-1">
                          <ProgressBar
                            value={item.total_tokens}
                            max={maxStageTokens}
                            label={item.label}
                            hasValueLabel
                            variant={PROGRESS_VARIANTS[idx % PROGRESS_VARIANTS.length]}
                            formatValueLabel={() =>
                              `${formatCompactNumber(item.total_tokens)} (${item.calls}次)`
                            }
                          />
                          <div className="flex justify-between text-[11px] opacity-70">
                            <Text type="supporting" hasTabularNumbers>
                              入 {formatCompactNumber(item.input_tokens)} · 出{' '}
                              {formatCompactNumber(item.output_tokens)}
                            </Text>
                            <Text type="supporting" hasTabularNumbers>
                              均耗 {(item.avg_latency_ms / 1000).toFixed(2)}s
                            </Text>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <EmptyState
                      isCompact
                      title="暂无环节拆解数据"
                      description="Language / CAD Compiler / COMSOL 等各 Agent 的消耗将在运行后自动统计。"
                    />
                  )
                ) : activeData.by_model.length > 0 ? (
                  <div className="flex flex-col gap-3.5">
                    {activeData.by_model.map((item, idx) => (
                      <div key={`${item.provider}:${item.model}`} className="flex flex-col gap-1">
                        <ProgressBar
                          value={item.total_tokens}
                          max={maxModelTokens}
                          label={`${item.model} (${item.provider})`}
                          hasValueLabel
                          variant={PROGRESS_VARIANTS[idx % PROGRESS_VARIANTS.length]}
                          formatValueLabel={() =>
                            `${formatCompactNumber(item.total_tokens)} (${item.calls}次)`
                          }
                        />
                        <div className="flex justify-between text-[11px] opacity-70">
                          <Text type="supporting" hasTabularNumbers>
                            入 {formatCompactNumber(item.input_tokens)} · 出{' '}
                            {formatCompactNumber(item.output_tokens)}
                          </Text>
                          <Text type="supporting" hasTabularNumbers>
                            均耗 {(item.avg_latency_ms / 1000).toFixed(2)}s
                          </Text>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    isCompact
                    title="暂无模型消耗数据"
                    description="配置大模型并发起对话后，可对比各模型的 Token 占比与延迟。"
                  />
                )}
              </Card>
            </div>

            {/* Row 3: Design Profile + Simulation Health */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <Card padding={4} className="lg:col-span-6">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <Heading level={3}>芯片设计画像</Heading>
                    <Text type="supporting">芯片构型分布、高频积木组件与对话状态</Text>
                  </div>
                  <Cpu className="h-4 w-4 opacity-60" />
                </div>

                {activeData.chip_types.length > 0 ? (
                  <div className="flex flex-col gap-3">
                    {activeData.chip_types.map((ct, idx) => (
                      <ProgressBar
                        key={ct.chip_type}
                        value={ct.count}
                        max={totalChipCount}
                        label={ct.label}
                        hasValueLabel
                        variant={PROGRESS_VARIANTS[idx % PROGRESS_VARIANTS.length]}
                        formatValueLabel={(v, m) =>
                          `${v} 次 (${Math.round((v / Math.max(1, m)) * 100)}%)`
                        }
                      />
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    isCompact
                    title="尚无已确认芯片版本"
                    description="在工作台确认生成芯片 CAD 后，这里会统计各类构型的使用偏好。"
                  />
                )}

                {activeData.top_blocks.length > 0 && (
                  <>
                    <Divider className="my-4" />
                    <div className="flex flex-col gap-2">
                      <Text type="label">高频积木模块 (blocks)</Text>
                      <div className="flex flex-wrap gap-1.5">
                        {activeData.top_blocks.map((blk) => (
                          <Badge
                            key={blk.kind}
                            variant="neutral"
                            label={`${blk.label.split(' ')[0]} × ${blk.count}`}
                          />
                        ))}
                      </div>
                    </div>
                  </>
                )}

                {activeData.run_statuses.length > 0 && (
                  <>
                    <Divider className="my-4" />
                    <div className="flex flex-col gap-2">
                      <Text type="label">对话执行状态分布（共 {totalRunCount} 轮）</Text>
                      <div className="flex flex-wrap gap-2">
                        {activeData.run_statuses.map((st) => {
                          const meta = STATUS_META[st.status] || STATUS_META.idle;
                          return (
                            <Badge
                              key={st.status}
                              variant={meta.variant}
                              label={`${st.label} · ${st.count}`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}
              </Card>

              <Card padding={4} className="lg:col-span-6">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <Heading level={3}>仿真性能与物理指标</Heading>
                    <Text type="supporting">CAD 导出 / COMSOL 求解效率与最近仿真速览</Text>
                  </div>
                  <Waves className="h-4 w-4 opacity-60" />
                </div>

                <MetadataList columns={2}>
                  <MetadataListItem label="平均 CAD 导出耗时">
                    <Text weight="semibold" hasTabularNumbers>
                      {formatDuration(activeData.sim_performance.avg_cad_seconds)}
                    </Text>
                  </MetadataListItem>
                  <MetadataListItem label="平均 COMSOL 求解耗时">
                    <Text weight="semibold" hasTabularNumbers>
                      {formatDuration(activeData.sim_performance.avg_sim_seconds)}
                    </Text>
                  </MetadataListItem>
                  <MetadataListItem label="累计完成仿真">
                    <Text weight="semibold" hasTabularNumbers>
                      {activeData.sim_performance.total_sim_runs} 次
                    </Text>
                  </MetadataListItem>
                  <MetadataListItem label="层流求解收敛率">
                    <Text weight="semibold" hasTabularNumbers>
                      {kpis.convergence_rate != null ? `${kpis.convergence_rate}%` : '—'}
                    </Text>
                  </MetadataListItem>
                </MetadataList>

                <Divider className="my-4" />

                <div className="flex flex-col gap-2">
                  <Text type="label">最近仿真结果速览</Text>
                  {activeData.sim_performance.recent_sims.length > 0 ? (
                    <div className="flex flex-col gap-2">
                      {activeData.sim_performance.recent_sims.map((sim) => (
                        <div
                          key={sim.job_id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                          style={{ borderColor: 'var(--border, rgba(128,128,128,0.2))' }}
                        >
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <div className="flex items-center gap-1.5">
                              <Text weight="semibold" maxLines={1}>
                                {sim.project_name}
                              </Text>
                              <Badge variant="neutral" label={sim.dimension} />
                              <Badge
                                variant={sim.converged ? 'success' : 'warning'}
                                label={sim.converged ? '已收敛' : '未收敛'}
                              />
                            </div>
                            <Text type="supporting" hasTabularNumbers>
                              ΔP{' '}
                              {sim.pressure_drop_pa != null
                                ? `${sim.pressure_drop_pa.toFixed(0)} Pa`
                                : '—'}{' '}
                              · u_max{' '}
                              {sim.max_velocity_m_s != null
                                ? `${(sim.max_velocity_m_s * 1000).toFixed(1)} mm/s`
                                : '—'}{' '}
                              · {formatRelativeTime(sim.finished_at)}
                            </Text>
                          </div>
                          {!isDemo && (
                            <Button
                              variant="ghost"
                              size="sm"
                              label="查看"
                              onClick={() => onOpenProject(sim.project_id)}
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <EmptyState
                      isCompact
                      title="暂无仿真求解记录"
                      description="在工作台提交 2D / 3D 层流仿真后，这里会汇总压降与峰值流速。"
                    />
                  )}
                </div>
              </Card>
            </div>

            {/* Row 4: Recent Projects Ledger Table */}
            <Card padding={4}>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <Heading level={3}>最近项目与设计台账</Heading>
                  <Text type="supporting">按最近活跃时间排序，点击可直接回到对应工作区继续迭代</Text>
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  label="新建芯片设计"
                  onClick={onStartNewDesign}
                />
              </div>

              {activeData.recent_projects.length > 0 ? (
                <Table
                  data={activeData.recent_projects as Array<DashboardProjectRow & Record<string, unknown>>}
                  columns={projectColumns}
                  idKey="id"
                  density="compact"
                  dividers="rows"
                  hasHover
                />
              ) : (
                <EmptyState
                  isCompact
                  title="还没有设计项目"
                  description="点击右上角「新建芯片设计」，用自然语言描述你的第一款微流控芯片。"
                  actions={
                    <Button
                      variant="primary"
                      size="sm"
                      label="新建设计"
                      onClick={onStartNewDesign}
                    />
                  }
                />
              )}
            </Card>
          </>
        ) : null}
      </div>
    </section>
  );
};
