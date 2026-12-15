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

  return (
    <header
      className="titlebar-drag flex shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--bg-rail)] px-2.5"
      style={{ height: 'var(--titlebar-h)' }}
    >
      {/* Left: Brand & Project */}
      <div className="titlebar-no-drag flex min-w-0 items-center gap-2">
        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--accent-soft)] text-[var(--accent-text)]">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" aria-hidden="true">
            <path d="M4.6 6.9c3.5 1.3 4.9 3.4 6.9 4.8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <path d="M4.6 17.1c3.5-1.3 4.9-3.4 6.9-4.8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <path d="M12.1 12h7.3" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
            <circle cx="11.9" cy="12" r="1.2" fill="currentColor" />
          </svg>
        </div>
        <span className="text-[12.5px] font-semibold tracking-tight text-[var(--text)]">
          FlowChip Studio
        </span>
        <span className="text-[var(--text-3)]">/</span>
        <span className="max-w-[200px] truncate text-[12px] text-[var(--text-2)]">
          {projectName}
        </span>
        {statusMeta && (
          <span
            className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
            style={{ color: statusMeta.color, background: statusMeta.bg }}
          >
            {statusMeta.label}
          </span>
        )}
      </div>

      {/* Center: Command Palette Pill */}
      <button
        type="button"
        onClick={onOpenCommandPalette}
        className="titlebar-no-drag hidden h-[24px] w-[260px] cursor-pointer items-center justify-between rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[11.5px] text-[var(--text-3)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-2)] md:flex"
      >
        <span className="flex items-center gap-1.5">
          <Command className="h-3 w-3" />
          <span>搜索项目或执行命令…</span>
        </span>
        <kbd className="mono rounded border border-[var(--border)] bg-[var(--surface-2)] px-1 text-[10px]">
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
