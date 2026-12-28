import React, { useEffect, useState } from 'react';
import {
  Command,
  Copy,
  Minus,
  Moon,
  PanelLeft,
  PanelRight,
  Square,
  Sun,
  X,
} from 'lucide-react';
import type { RunStatus } from '../../types';

export interface TitleBarProps {
  projectName: string;
  runStatus?: RunStatus | null;
  sidebarOpen: boolean;
  viewportOpen: boolean;
  theme: 'dark' | 'light';
  onToggleSidebar: () => void;
  onToggleViewport: () => void;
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
  sidebarOpen,
  viewportOpen,
  theme,
  onToggleSidebar,
  onToggleViewport,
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

  return (
    <header
      className="titlebar-drag flex shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--bg-rail)] px-3"
      style={{ height: 'var(--titlebar-h)' }}
    >
      {/* Left: Unified Brand Emblem & Project Breadcrumb */}
      <div className="titlebar-no-drag flex min-w-0 items-center gap-2">
        <div
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-white shadow-sm"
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
        <span className="shrink-0 whitespace-nowrap text-[12.5px] font-semibold tracking-tight text-[var(--text)]">
          FlowChip Studio
        </span>
        <span className="shrink-0 text-[var(--text-3)]">/</span>
        <span className="max-w-[220px] truncate text-[12px] font-medium text-[var(--text-2)]">
          {projectName}
        </span>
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

      {/* Center: Command Palette Pill */}
      <button
        type="button"
        onClick={onOpenCommandPalette}
        className="titlebar-no-drag hidden h-[26px] w-[280px] shrink-0 cursor-pointer items-center justify-between whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-[11.5px] text-[var(--text-3)] shadow-xs transition-all hover:border-[var(--border-strong)] hover:text-[var(--text-2)] md:flex"
      >
        <span className="flex items-center gap-1.5">
          <Command className="h-3 w-3" />
          <span>搜索项目或执行命令…</span>
        </span>
        <kbd className="mono rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-1.5 text-[10px]">
          Ctrl K
        </kbd>
      </button>

      {/* Right: Layout Toggles + Native Window Controls */}
      <div className="titlebar-no-drag flex items-center gap-1">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarOpen ? '隐藏项目列表' : '显示项目列表'}
          className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded border-0 bg-transparent transition-colors hover:bg-[var(--surface-hover)] ${
            sidebarOpen ? 'text-[var(--text)]' : 'text-[var(--text-3)]'
          }`}
        >
          <PanelLeft className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onToggleViewport}
          title={viewportOpen ? '隐藏右侧视口' : '显示右侧视口'}
          className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded border-0 bg-transparent transition-colors hover:bg-[var(--surface-hover)] ${
            viewportOpen ? 'text-[var(--text)]' : 'text-[var(--text-3)]'
          }`}
        >
          <PanelRight className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切换浅色主题' : '切换深色主题'}
          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--text-2)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
        >
          {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </button>

        {desktop && (
          <>
            <div className="mx-1 h-3.5 w-[1px] bg-[var(--border)]" />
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
              className="flex h-7 w-8 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--text-2)] hover:bg-[#e81123] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    </header>
  );
};
