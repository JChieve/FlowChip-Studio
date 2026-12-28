import React, { Suspense, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Box,
  Download,
  ExternalLink,
  FileCode2,
  GitBranch,
  Layers,
  Loader2,
  Play,
  Sliders,
  Waves,
  X,
} from 'lucide-react';
import type {
  ArtifactItem,
  Design,
  PreviewData,
  SimField3DData,
  SimulationJobResponse,
  SimulationMetrics,
  VersionRecord,
} from '../../types';
import type { CanvasViewMode, InspectorTab } from '../../hooks/useDesktopLayout';
import { ChipCanvas } from '../ChipCanvas';
import { ErrorBoundary } from '../ErrorBoundary';
import { ParamInspector } from './ParamInspector';
import { ViewportBufferOverlay } from './ViewportBufferOverlay';
import { CHIP_TYPE_LABELS, formatArtifactLabel } from '../../utils/designHelpers';
import type { ViewportBufferState } from '../../utils/viewportBuffer';

const ChipCanvas3D = React.lazy(() => import('../ChipCanvas3D'));
const SimCanvas3D = React.lazy(() =>
  import('../SimCanvas3D').then((m) => ({ default: m.SimCanvas3D }))
);

export type ViewportTab = 'preview' | 'sim' | 'params' | 'files' | 'versions';

export interface ViewportPanelProps {
  activeTab: ViewportTab;
  onChangeTab: (tab: ViewportTab) => void;
  canvasViewMode: CanvasViewMode;
  onChangeCanvasViewMode: (mode: CanvasViewMode) => void;
  inspectorOpen: boolean;
  inspectorTab: InspectorTab;
  onChangeInspectorTab: (tab: InspectorTab) => void;
  onOpenInspector: () => void;
  onCloseInspector: () => void;
  hasDesign?: boolean;
  design: Design;
  onChangeDesign: (next: Design) => void;
  previewData: PreviewData;
  isServerPreview: boolean;
  simConverged: boolean;
  liveJob: SimulationJobResponse | null;
  liveMetrics?: SimulationMetrics;
  simImageUrls: { velocity?: string; pressure?: string; streamlines?: string };
  simField3D: SimField3DData | null;
  sim3DLoading: boolean;
  onLoadSimField3D: () => void;
  artifacts: ArtifactItem[];
  versions: VersionRecord[];
  selectedVersionId: string | null;
  onSelectVersion: (ver: VersionRecord) => void;
  localMode: boolean;
  solverConfigured: boolean;
  hasPendingConfirmation: boolean;
  busy: boolean;
  exportingDxf?: boolean;
  cadBuffer?: ViewportBufferState | null;
  simBuffer?: ViewportBufferState | null;
  onDownloadArtifact: (art: ArtifactItem) => void;
  onOpenArtifactLocal: (art: ArtifactItem) => void;
  onExportCurrentDxf: () => void;
  onSubmitDesignRun: (design: Design) => void;
  onApproveEditedPending: (design: Design) => void;
  onRunSimulation: (design: Design) => void;
  onRequestScriptParamUpdate?: (prompt: string) => void;
}

export const ViewportPanel: React.FC<ViewportPanelProps> = ({
  canvasViewMode,
  onChangeCanvasViewMode,
  inspectorOpen,
  inspectorTab,
  onChangeInspectorTab,
  onOpenInspector,
  onCloseInspector,
  hasDesign = true,
  design,
  onChangeDesign,
  previewData,
  isServerPreview,
  simConverged,
  liveJob,
  liveMetrics,
  simImageUrls,
  simField3D,
  sim3DLoading,
  onLoadSimField3D,
  artifacts,
  versions,
  selectedVersionId,
  onSelectVersion,
  localMode,
  solverConfigured,
  hasPendingConfirmation,
  busy,
  exportingDxf = false,
  cadBuffer = null,
  simBuffer = null,
  onDownloadArtifact,
  onOpenArtifactLocal,
  onExportCurrentDxf,
  onSubmitDesignRun,
  onApproveEditedPending,
  onRunSimulation,
  onRequestScriptParamUpdate,
}) => {
  const [simViewMode, setSimViewMode] = useState<'2d' | '3d'>('2d');
  const [simField, setSimField] = useState<'velocity' | 'pressure' | 'streamlines'>('velocity');

  const inspectorTabs: Array<{ id: InspectorTab; label: string; count?: number; icon: React.ReactNode }> = [
    { id: 'params', label: '参数', icon: <Sliders className="h-3.5 w-3.5" /> },
    { id: 'files', label: '文件', count: artifacts.length || undefined, icon: <FileCode2 className="h-3.5 w-3.5" /> },
    { id: 'versions', label: '版本', count: versions.length || undefined, icon: <GitBranch className="h-3.5 w-3.5" /> },
  ];

  const has3DFieldArt = artifacts.some((a) => a.name === 'sim_field_3d.json');
  const activeSimImg = simImageUrls[simField];

  useEffect(() => {
    if (!has3DFieldArt && simViewMode === '3d') {
      setSimViewMode('2d');
    } else if (has3DFieldArt && simViewMode === '3d' && !simField3D && !sim3DLoading) {
      onLoadSimField3D();
    }
  }, [has3DFieldArt, simViewMode, simField3D, sim3DLoading, onLoadSimField3D]);

  const modeItems: Array<{ id: CanvasViewMode; label: string; icon: React.ReactNode; pulse?: boolean }> = [
    { id: '2d', label: '2D 图纸', icon: <Layers className="h-3 w-3" />, pulse: Boolean(cadBuffer) },
    { id: '3d', label: '3D 模型', icon: <Box className="h-3 w-3" /> },
    { id: 'sim', label: '流场仿真', icon: <Waves className="h-3 w-3" />, pulse: Boolean(simBuffer) },
  ];

  return (
    <aside className="@container relative flex min-w-0 flex-1 overflow-hidden bg-[var(--bg)]">
      {/* Edge-to-Edge Frameless CAD / Simulation Canvas */}
      <div className="@container relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* Top Floating Viewport Bar: Mode Pill + Right Inspector Toggle (never overlaps on narrow widths) */}
        <div className="pointer-events-none absolute top-3 right-3 left-3 z-30 flex items-center justify-between gap-2">
          <div className="hidden w-[72px] shrink-0 @[480px]:block" aria-hidden="true" />
          <div className="pointer-events-auto flex items-center gap-0.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface)]/88 p-0.5 shadow-[var(--shadow-md)] backdrop-blur-md">
            {modeItems.map((m) => {
              const active = canvasViewMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onChangeCanvasViewMode(m.id)}
                  className={`relative flex h-6 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-medium transition-all @[480px]:px-3 ${
                    active
                      ? 'border border-[var(--border)] bg-[var(--accent-soft)] text-[var(--accent-text)] shadow-xs'
                      : 'border border-transparent bg-transparent text-[var(--text-2)] hover:text-[var(--text)]'
                  }`}
                >
                  {m.icon}
                  <span>{m.label}</span>
                  {m.pulse && (
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center justify-end @[480px]:min-w-[72px]">
            {!inspectorOpen && (
              <button
                type="button"
                onClick={onOpenInspector}
                title="展开属性抽屉（参数 / 文件导出 / 版本历史）"
                className="pointer-events-auto flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border-strong)] bg-[var(--surface)]/88 px-2.5 text-[11.5px] font-medium text-[var(--text-2)] shadow-[var(--shadow-md)] backdrop-blur-md transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--text)]"
              >
                <Sliders className="h-3 w-3" />
                <span className="hidden @[380px]:inline">属性</span>
                {artifacts.length > 0 && (
                  <span className="mono rounded-full bg-[var(--accent-soft)] px-1.5 text-[10px] font-semibold text-[var(--accent-text)]">
                    {artifacts.length}
                  </span>
                )}
              </button>
            )}
          </div>
        </div>

        {(canvasViewMode === '2d' || canvasViewMode === '3d') && (
          <div className="relative h-full w-full">
            {!hasDesign && !cadBuffer ? (
              <div className="fc-empty-canvas flex h-full flex-col items-center justify-center px-6 text-center">
                <div className="flex max-w-[340px] flex-col items-center rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)]/85 px-7 py-6 shadow-md backdrop-blur-md">
                  <div className="mb-3.5 flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--accent-soft)] text-[var(--accent-text)]">
                    <Layers className="h-5 w-5" />
                  </div>
                  <div className="text-[14px] font-semibold tracking-tight text-[var(--text)]">
                    2D / 3D CAD 工程视口就绪
                  </div>
                  <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-2)]">
                    在左侧对话区输入微流控拓扑与尺寸需求，或点选蓝图示例，实时生成可 5000% 矢量缩放的精确 CAD 图纸。
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5">
                    {['实时 μm 坐标', '动态比例尺', 'DXF / STEP 导出'].map((tag) => (
                      <span
                        key={tag}
                        className="mono rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-0.5 text-[10.5px] text-[var(--text-2)]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <>
            {canvasViewMode === '2d' ? (
              <ChipCanvas
                mode="preview"
                design={design}
                previewData={previewData}
                preferServerOutline={isServerPreview}
                versionLabel={selectedVersionId ? `ver·${selectedVersionId.slice(0, 6)}` : '实时预览'}
                geometryId={liveJob?.output?.geometry_id}
              />
            ) : (
              <ErrorBoundary
                title="3D CAD 视图渲染失败"
                description="WebGL 上下文初始化或 3D 几何构建异常，可切回顶部「2D 图纸」继续设计。"
                resetKey={`${design.chip_type}-${selectedVersionId ?? 'live'}`}
              >
                <Suspense
                  fallback={
                    <div className="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--text-2)]">
                      <Loader2 className="fc-spin h-4 w-4" />
                      <span>加载 3D CAD 引擎…</span>
                    </div>
                  }
                >
                  <ChipCanvas3D
                    design={design}
                    previewData={previewData}
                    versionLabel={selectedVersionId ? `ver·${selectedVersionId.slice(0, 6)}` : '实时预览'}
                    geometryId={liveJob?.output?.geometry_id}
                  />
                </Suspense>
              </ErrorBoundary>
            )}

            {/* Pending Draft Preview Banner (below floating mode pill) */}
            {hasPendingConfirmation && !cadBuffer && (
              <div className="pointer-events-none absolute top-14 left-1/2 z-10 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-2 rounded-full border border-[var(--warning)]/40 bg-[var(--surface)]/92 px-3.5 py-1.5 text-[11.5px] shadow-[var(--shadow-md)] backdrop-blur">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
                <span className="font-medium text-[var(--warning)]">候选方案预览 · 尚未生成正式 CAD</span>
                <span className="hidden text-[11px] text-[var(--text-2)] sm:inline">
                  请在左侧核对后点击「确认并生成」
                </span>
              </div>
            )}

            {/* Floating Viewport HUD (shown only when canvas container is wide enough to avoid dock collision) */}
            <div
              className={`pointer-events-none absolute bottom-3 ${
                canvasViewMode === '2d' ? 'right-3' : 'left-3'
              } hidden max-w-[340px] flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)]/90 px-2.5 py-1.5 text-[11px] backdrop-blur @[840px]:flex`}
            >
              <span className="font-medium text-[var(--text)]">
                {CHIP_TYPE_LABELS[design.chip_type] || design.chip_type}
              </span>
              <span className="text-[var(--text-3)]">·</span>
              <span className="mono text-[var(--text-2)]">H={design.geometry.channel_height} μm</span>
              <span className="text-[var(--text-3)]">·</span>
              <span className="mono text-[var(--text-2)]">{previewData.ports.length} 端口</span>
              <span
                className="rounded px-1.5 py-0.5 text-[10px]"
                style={{
                  background: hasPendingConfirmation
                    ? 'var(--warning-soft)'
                    : isServerPreview
                      ? 'var(--success-soft)'
                      : 'var(--surface-2)',
                  color: hasPendingConfirmation
                    ? 'var(--warning)'
                    : isServerPreview
                      ? 'var(--success)'
                      : 'var(--text-3)',
                }}
              >
                {hasPendingConfirmation
                  ? '候选方案预览'
                  : isServerPreview
                    ? '服务端精确轮廓'
                    : '实时预览'}
              </span>
            </div>
              </>
            )}

            {cadBuffer && <ViewportBufferOverlay buffer={cadBuffer} />}
          </div>
        )}

        {canvasViewMode === 'sim' && (
          <div className="relative flex h-full flex-col overflow-hidden pt-11">
            <div className="fc-scroll flex h-full flex-col gap-3 p-3.5">
            {!simConverged ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text-3)]">
                  <Waves className="h-5 w-5" />
                </div>
                <div className="text-[13px] font-medium text-[var(--text)]">
                  {liveJob?.state === 'running' || liveJob?.state === 'queued'
                    ? 'COMSOL 层流求解执行中…'
                    : '尚无已收敛的层流仿真结果'}
                </div>
                <p className="max-w-[320px] text-[12px] text-[var(--text-2)]">
                  {solverConfigured
                    ? '可在对话中指定仿真条件，或在「参数」面板启用层流仿真后运行求解。'
                    : '当前环境未配置 COMSOL 求解器，不展示模拟流场数值；CAD 图纸导出正常可用。'}
                </p>
                {solverConfigured && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRunSimulation(design)}
                    className="fc-btn fc-btn-primary"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>启动层流仿真</span>
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    {(['velocity', 'pressure', 'streamlines'] as const).map((field) => (
                      <button
                        key={field}
                        type="button"
                        onClick={() => setSimField(field)}
                        className={`fc-btn h-6 px-2 text-[11px] ${
                          simField === field ? 'fc-btn-primary' : 'fc-btn-secondary'
                        }`}
                      >
                        {field === 'velocity' ? '速度场' : field === 'pressure' ? '压力场' : '流线'}
                      </button>
                    ))}
                  </div>
                  {has3DFieldArt && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setSimViewMode('2d')}
                        className={`fc-btn h-6 px-2 text-[11px] ${
                          simViewMode === '2d' ? 'fc-btn-primary' : 'fc-btn-secondary'
                        }`}
                      >
                        2D 云图
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSimViewMode('3d');
                          onLoadSimField3D();
                        }}
                        className={`fc-btn h-6 px-2 text-[11px] ${
                          simViewMode === '3d' ? 'fc-btn-primary' : 'fc-btn-secondary'
                        }`}
                      >
                        3D 流场
                      </button>
                    </div>
                  )}
                </div>

                <div className="relative flex min-h-[280px] flex-1 items-center justify-center overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]">
                  {simViewMode === '3d' ? (
                    sim3DLoading ? (
                      <div className="flex items-center gap-2 text-[12px] text-[var(--text-2)]">
                        <Loader2 className="fc-spin h-4 w-4" />
                        <span>加载 3D 流场网格…</span>
                      </div>
                    ) : simField3D ? (
                      <ErrorBoundary
                        title="3D 流场渲染失败"
                        description="WebGL 3D 流场视图发生错误，可切换回 2D 云图查看仿真结果。"
                        resetKey={simField}
                        actionLabel="切换回 2D 云图"
                        onFallbackAction={() => setSimViewMode('2d')}
                      >
                        <Suspense fallback={<Loader2 className="fc-spin h-4 w-4" />}>
                          <SimCanvas3D
                            fieldData={simField3D}
                            previewData={previewData}
                            versionLabel={selectedVersionId ? `ver·${selectedVersionId.slice(0, 6)}` : '当前仿真'}
                            simField={simField}
                            onChangeSimField={setSimField}
                            onSwitchTo2D={() => setSimViewMode('2d')}
                          />
                        </Suspense>
                      </ErrorBoundary>
                    ) : (
                      <span className="text-[12px] text-[var(--text-3)]">暂无 3D 流场数据</span>
                    )
                  ) : activeSimImg ? (
                    <img
                      src={activeSimImg}
                      alt={simField}
                      className="max-h-full max-w-full object-contain"
                    />
                  ) : (
                    <span className="text-[12px] text-[var(--text-3)]">暂无对应云图</span>
                  )}
                </div>

                {liveMetrics && (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
                      <div className="text-[11px] text-[var(--text-3)]">最大流速</div>
                      <div className="mono text-[15px] font-semibold">
                        {(liveMetrics.max_velocity_m_s * 1000).toFixed(2)} mm/s
                      </div>
                    </div>
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
                      <div className="text-[11px] text-[var(--text-3)]">压降 ΔP</div>
                      <div className="mono text-[15px] font-semibold">
                        {liveMetrics.pressure_drop_pa.toFixed(1)} Pa
                      </div>
                    </div>
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
                      <div className="text-[11px] text-[var(--text-3)]">质量守恒误差</div>
                      <div className="mono text-[14px] font-semibold">
                        {(liveMetrics.mass_balance_error_fraction * 100).toFixed(3)}%
                      </div>
                    </div>
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
                      <div className="text-[11px] text-[var(--text-3)]">网格加密偏差</div>
                      <div className="mono text-[14px] font-semibold">
                        {(liveMetrics.mesh_refinement_delta_fraction * 100).toFixed(3)}%
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
            </div>
            {simBuffer && <ViewportBufferOverlay buffer={simBuffer} />}
          </div>
        )}
      </div>

      {/* Collapsible Right Inspector Drawer (Params / Files / Versions) */}
      {inspectorOpen && (
        <div className="absolute inset-y-0 right-0 z-30 flex w-[min(320px,calc(100%-16px))] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--bg-sidebar)] shadow-xl @[680px]:static @[680px]:w-[320px] @[680px]:shadow-md">
          <div className="flex h-[38px] shrink-0 items-center justify-between border-b border-[var(--border)] px-2.5">
            <div className="flex items-center gap-0.5 rounded-lg bg-[var(--surface-2)] p-0.5">
              {inspectorTabs.map((tab) => {
                const active = inspectorTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => onChangeInspectorTab(tab.id)}
                    className={`flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-2 text-[11.5px] font-medium transition-all ${
                      active
                        ? 'border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-xs'
                        : 'border border-transparent bg-transparent text-[var(--text-3)] hover:text-[var(--text-2)]'
                    }`}
                  >
                    {tab.icon}
                    <span>{tab.label}</span>
                    {tab.count !== undefined && (
                      <span className="mono rounded-full bg-[var(--surface-2)] px-1 text-[10px] text-[var(--text-2)]">
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={onCloseInspector}
              aria-label="收起属性抽屉"
              title="收起属性抽屉"
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--text-3)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="relative min-h-0 flex-1 overflow-hidden">
        {inspectorTab === 'params' && (
          !hasDesign ? (
            <div className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center text-[12px] text-[var(--text-3)]">
              <Sliders className="h-7 w-7 opacity-50" />
              <div className="text-[13px] font-medium text-[var(--text-2)]">尚无芯片设计参数</div>
              <div className="max-w-[260px] leading-relaxed">
                请在左侧输入微流控芯片需求，AI 生成方案后将在此动态展示本项目专属尺寸与边界参数。
              </div>
            </div>
          ) : (
            <ParamInspector
              design={design}
              onChange={onChangeDesign}
              hasPendingConfirmation={hasPendingConfirmation}
              solverConfigured={solverConfigured}
              busy={busy}
              onSubmitDesignRun={onSubmitDesignRun}
              onApproveEditedPending={onApproveEditedPending}
              onRunSimulation={onRunSimulation}
              onRequestScriptParamUpdate={onRequestScriptParamUpdate}
            />
          )
        )}

        {inspectorTab === 'files' && (
          <div className="fc-scroll flex h-full flex-col gap-2 p-3">
            {hasDesign && (!artifacts.some((a) => a.name.toLowerCase().endsWith('.dxf')) || !isServerPreview) && (
              <button
                type="button"
                disabled={exportingDxf}
                onClick={onExportCurrentDxf}
                className="fc-btn fc-btn-secondary w-full justify-center py-1.5 text-[11.5px]"
                title="直接导出当前实时预览几何的标准 DXF"
              >
                {exportingDxf ? (
                  <Loader2 className="fc-spin h-3.5 w-3.5" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>{exportingDxf ? '正在导出 DXF…' : '导出当前预览 DXF'}</span>
              </button>
            )}
            {artifacts.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-[12px] text-[var(--text-3)]">
                <Box className="h-6 w-6 opacity-60" />
                <span>确认设计方案后，生成的 DXF / STEP / 仿真文件将出现在这里</span>
              </div>
            ) : (
              artifacts.map((art) => {
                const ext = (art.name.split('.').pop() || 'FILE').toUpperCase();
                const sizeText = art.size
                  ? art.size > 1024 * 1024
                    ? `${(art.size / (1024 * 1024)).toFixed(1)} MB`
                    : `${Math.max(1, Math.round(art.size / 1024))} KB`
                  : '';
                return (
                  <div
                    key={art.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="mono flex h-7 w-10 shrink-0 items-center justify-center rounded bg-[var(--accent-soft)] text-[10px] font-semibold text-[var(--accent-text)]">
                        {ext.slice(0, 4)}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate text-[12.5px] font-medium text-[var(--text)]">
                          {formatArtifactLabel(art.name)}
                        </div>
                        <div className="mono truncate text-[11px] text-[var(--text-3)]">
                          {art.name}
                          {sizeText ? ` · ${sizeText}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {localMode && (
                        <button
                          type="button"
                          onClick={() => onOpenArtifactLocal(art)}
                          className="fc-btn fc-btn-ghost h-7 px-2 text-[11.5px]"
                          title="调用本机默认软件打开"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDownloadArtifact(art)}
                        className="fc-btn fc-btn-secondary h-7 px-2 text-[11.5px]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>保存</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {inspectorTab === 'versions' && (
          <div className="fc-scroll flex h-full flex-col gap-2 p-3.5">
            {versions.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-[12px] text-[var(--text-3)]">
                <GitBranch className="h-6 w-6 opacity-60" />
                <span>暂无已确认的版本记录</span>
              </div>
            ) : (
              versions.map((ver, idx) => {
                const isSelected = selectedVersionId === ver.id || (!selectedVersionId && idx === 0);
                return (
                  <button
                    key={ver.id}
                    type="button"
                    onClick={() => onSelectVersion(ver)}
                    className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="mono text-[12px] font-semibold text-[var(--text)]">
                          v{versions.length - idx} · {ver.id.slice(0, 6)}
                        </span>
                        <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-2)]">
                          {ver.parameters.chip_type}
                        </span>
                      </div>
                      <div className="mono mt-0.5 text-[11px] text-[var(--text-3)]">
                        H={ver.parameters.geometry.channel_height} μm ·{' '}
                        {new Date(ver.created_at).toLocaleString()}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        )}
          </div>
        </div>
      )}
    </aside>
  );
};
