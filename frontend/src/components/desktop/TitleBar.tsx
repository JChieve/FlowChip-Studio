import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  Box,
  ChevronDown,
  Copy,
  Layers,
  LayoutGrid,
  Minus,
  Moon,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  SlidersHorizontal,
  Square,
  Sun,
  Waves,
  X,
} from 'lucide-react';
import type { RunStatus } from '../../types';
import type { DesktopNav } from './ActivityRail';
import type { CanvasViewMode } from '../../hooks/useDesktopLayout';

export interface TitleBarProps {
  projectName: string;
  runStatus?: RunStatus | null;
  activeNav: DesktopNav;
  onSelectNav: (nav: DesktopNav) => void;
  canvasViewMode: CanvasViewMode;
  onChangeCanvasViewMode: (mode: CanvasViewMode) => void;
  cadBuffering?: boolean;
  simBuffering?: boolean;
  sidebarOpen: boolean;
  viewportOpen: boolean;
  inspectorOpen: boolean;
  inspectorBadgeCount?: number;
  apiHealthy: boolean | null;
  apiBaseUrl?: string;
  settingsAlert?: boolean;
  theme: 'dark' | 'light';
  onToggleSidebar: () => void;
  onToggleViewport: () => void;
  onToggleInspector: () => void;
  onOpenSettings: (tab?: 'providers' | 'agents' | 'engine') => void;
  onToggleTheme: () => void;
  onOpenCommandPalette: () => void;
}

const STATUS_BADGE: Record<string, { label: string; color: string; bg: string }> = {
  queued: { label: '排队中', color: 'var(--accent-text)', bg: 'var(--accent-soft)' },
  parsing: { label: '多 Agent 协作中', color: 'var(--accent-text)', bg: 'var(--accent-soft)' },
  awaiting_confirmation: { label: '待人工确认', color: 'var(--warning)', bg: 'var(--warning-soft)' },
  engineering: { label: 'CAD / 仿真计算中', color: 'var(--accent-text)', bg: 'var(--accent-soft)' },
  completed: { label: '已完成', color: 'var(--success)', bg: 'var(--success-soft)' },
  needs_input: { label: '待补充信息', color: 'var(--warning)', bg: 'var(--warning-soft)' },
  failed: { label: '运行异常', color: 'var(--danger)', bg: 'var(--danger-soft)' },
  cancelled: { label: '已停止', color: 'var(--text-3)', bg: 'var(--surface-2)' },
  rejected: { label: '已拒绝', color: 'var(--text-3)', bg: 'var(--surface-2)' },
};

export const TitleBar: React.FC<TitleBarProps> = ({
  projectName,
  runStatus,
  activeNav,
  onSelectNav,
  canvasViewMode,
  onChangeCanvasViewMode,
  cadBuffering = false,
  simBuffering = false,
  sidebarOpen,
  viewportOpen,
  inspectorOpen,
  inspectorBadgeCount = 0,
  apiHealthy,
  apiBaseUrl,
  settingsAlert = false,
  theme,
  onToggleSidebar,
  onToggleViewport,
  onToggleInspector,
  onOpenSettings,
  onToggleTheme,
  onOpenCommandPalette,
}) => {
  const desktop = typeof window !== 'undefined' ? window.flowchipDesktop : undefined;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!desktop) return;
    void desktop.windowIsMaximized().then(setMaximized);
    return desktop.onWindowMaximizedChange(setMaximized);
  }, [desktop]);

  const statusMeta = runStatus ? STATUS_BADGE[runStatus] : null;
  const isLiveStatus = runStatus === 'queued' || runStatus === 'parsing' || runStatus === 'engineering';

  const modeItems: Array<{ id: CanvasViewMode; label: string; icon: React.ReactNode; pulse?: boolean }> = [
    { id: '2d', label: '2D 图纸', icon: <Layers className="h-3 w-3" />, pulse: cadBuffering },
    { id: '3d', label: '3D 模型', icon: <Box className="h-3 w-3" /> },
    { id: 'sim', label: '流场仿真', icon: <Waves className="h-3 w-3" />, pulse: simBuffering },
  ];

  return (
    <header
      className="titlebar-drag flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--bg-rail)] px-3"
      style={{ height: '42px' }}
    >
      {/* Left: Brand Emblem + Collapsible Project Switcher + Live Status */}
      <div className="titlebar-no-drag flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={() => onSelectNav('workbench')}
          title="返回设计工作台"
          className="flex shrink-0 cursor-pointer items-center gap-2 border-0 bg-transparent p-0"
        >
          <div
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-white shadow-xs"
            style={{ background: 'linear-gradient(135deg, #2563eb 0%, #38bdf8 100%)' }}
          >
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" opacity="0.6" />
              <path d="M7.5 12h9" />
              <path d="M12 7.5v9" />
              <circle cx="7.5" cy="12" r="1.5" fill="currentColor" stroke="none" />
              <circle cx="16.5" cy="12" r="1.5" fill="currentColor" stroke="none" />
              <circle cx="12" cy="7.5" r="1.5" fill="currentColor" stroke="none" />
              <circle cx="12" cy="16.5" r="1.5" fill="currentColor" stroke="none" />
            </svg>
          </div>
          <span className="hidden shrink-0 whitespace-nowrap text-[12.5px] font-semibold tracking-tight text-[var(--text)] lg:inline">
            FlowChip Studio
          </span>
        </button>

        <span className="hidden shrink-0 text-[var(--text-3)] lg:inline">/</span>

        <button
          type="button"
          onClick={() => {
            if (activeNav !== 'workbench') onSelectNav('workbench');
            onToggleSidebar();
          }}
          title={sidebarOpen ? '收起项目列表' : '展开项目列表与新建设计'}
          className={`flex h-7 max-w-[200px] cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-[12px] font-medium transition-colors ${
            sidebarOpen
              ? 'border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)]'
              : 'border-transparent bg-transparent text-[var(--text-2)] hover:border-[var(--border)] hover:bg-[var(--surface)] hover:text-[var(--text)]'
          }`}
        >
          <PanelLeft className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)]" />
          <span className="truncate">{projectName}</span>
          <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-3)]" />
        </button>

        {statusMeta && (
          <span
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[10.5px] font-medium"
            style={{ color: statusMeta.color, background: statusMeta.bg }}
          >
            {isLiveStatus && (
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full"
                style={{ background: statusMeta.color }}
              />
            )}
            <span>{statusMeta.label}</span>
          </span>
        )}
      </div>

      {/* Center: Global Viewport Mode Switcher (2D | 3D | Simulation) */}
      <div className="titlebar-no-drag flex shrink-0 items-center">
        {activeNav === 'workbench' ? (
          <div className="flex items-center gap-0.5 rounded-full border border-[var(--border)] bg-[var(--surface-2)] p-0.5 shadow-xs">
            {modeItems.map((m) => {
              const active = canvasViewMode === m.id && viewportOpen;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onChangeCanvasViewMode(m.id)}
                  className={`relative flex h-6 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[11.5px] font-medium transition-all ${
                    active
                      ? 'border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-xs'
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
        ) : (
          <div className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)]">
            <span>{activeNav === 'templates' ? '标准微流控模板库' : '用量与仿真统计'}</span>
            <button
              type="button"
              onClick={() => onSelectNav('workbench')}
              className="cursor-pointer rounded-full border-0 bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent-text)] hover:brightness-105"
            >
              返回画布
            </button>
          </div>
        )}
      </div>

      {/* Right: Engine Dot + Inspector Drawer + Nav Icons + Window Controls */}
      <div className="titlebar-no-drag flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={() => onOpenSettings('engine')}
          title={
            apiHealthy === true
              ? `本地引擎在线${apiBaseUrl ? ` (${apiBaseUrl})` : ''} — 点击查看引擎设置`
              : '引擎未连接 — 点击检查引擎设置'
          }
          className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 text-[11px] text-[var(--text-2)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text)]"
        >
          <span
            className={`h-2 w-2 rounded-full ${apiHealthy === true ? 'animate-pulse' : ''}`}
            style={{
              background:
                apiHealthy === true
                  ? 'var(--success)'
                  : apiHealthy === false
                  ? 'var(--danger)'
                  : 'var(--warning)',
            }}
          />
          <span className="hidden xl:inline">{apiHealthy ? '引擎就绪' : '未连接'}</span>
        </button>

        {activeNav === 'workbench' && (
          <button
            type="button"
            onClick={onToggleInspector}
            title={inspectorOpen ? '收起右侧属性抽屉（参数 / 文件 / 版本）' : '展开右侧属性抽屉（参数 / 文件 / 版本）'}
            className={`flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 text-[11.5px] font-medium transition-colors ${
              inspectorOpen
                ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent-text)]'
                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-2)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">属性</span>
            {inspectorBadgeCount > 0 && (
              <span className="mono rounded-full bg-[var(--surface-2)] px-1.5 text-[10px] text-[var(--text-2)]">
                {inspectorBadgeCount}
              </span>
            )}
          </button>
        )}

        <div className="mx-0.5 h-3.5 w-[1px] bg-[var(--border)]" />

        <button
          type="button"
          onClick={onOpenCommandPalette}
          title="命令面板与项目搜索 (Ctrl+K)"
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--text-2)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
        >
          <Search className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => onSelectNav(activeNav === 'templates' ? 'workbench' : 'templates')}
          title="标准芯片模板库"
          className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 transition-colors ${
            activeNav === 'templates'
              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
              : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
          }`}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => onSelectNav(activeNav === 'telemetry' ? 'workbench' : 'telemetry')}
          title="用量与仿真统计"
          className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 transition-colors ${
            activeNav === 'telemetry'
              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
              : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
          }`}
        >
          <BarChart3 className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleViewport}
          title={viewportOpen ? '隐藏右侧画布（纯对话）' : '显示右侧画布'}
          className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent transition-colors hover:bg-[var(--surface-hover)] ${
            viewportOpen ? 'text-[var(--text)]' : 'text-[var(--text-3)]'
          }`}
        >
          <PanelRight className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切换浅色精密实验室主题' : '切换深色暗夜蓝图主题'}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--text-2)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
        >
          {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>

        <button
          type="button"
          onClick={() => onOpenSettings()}
          title={settingsAlert ? '设置（有模型或角色配置待处理）' : '设置 (模型 / Agent / 第一性原理 / 引擎)'}
          className="relative flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--text-2)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
        >
          <Settings className="h-3.5 w-3.5" />
          {settingsAlert && (
            <span className="absolute top-1 right-1 h-2 w-2 rounded-full bg-[var(--warning)]" />
          )}
        </button>

        {desktop && (
          <>
            <div className="mx-0.5 h-3.5 w-[1px] bg-[var(--border)]" />
            <button
              type="button"
              onClick={() => void desktop.windowMinimize()}
              aria-label="最小化"
              className="flex h-7 w-8 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void desktop.windowToggleMaximize()}
              aria-label={maximized ? '还原窗口' : '最大化'}
              className="flex h-7 w-8 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
            >
              {maximized ? <Copy className="h-3 w-3" /> : <Square className="h-3 w-3" />}
            </button>
            <button
              type="button"
              onClick={() => void desktop.windowClose()}
              aria-label="关闭窗口"
              className="flex h-7 w-8 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--text-2)] hover:bg-[var(--danger)] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    </header>
  );
};
