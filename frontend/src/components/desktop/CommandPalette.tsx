import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Cpu,
  Folder,
  LayoutGrid,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  Users,
} from 'lucide-react';
import type { AgentMode, ProjectSummary } from '../../types';
import type { DesktopSettingsTab } from './SettingsDialog';

export interface CommandItem {
  id: string;
  label: string;
  group: string;
  hint?: string;
  disabled?: boolean;
  icon: React.ReactNode;
  run: () => void;
}

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  projects: ProjectSummary[];
  theme: 'dark' | 'light';
  agentMode: AgentMode;
  supportsMultiAgent: boolean;
  isRunning?: boolean;
  onNewProject: () => void;
  onSelectProject: (p: ProjectSummary) => void;
  onToggleTheme: () => void;
  onSelectAgentMode: (mode: AgentMode) => void;
  onNavigate: (nav: 'workbench' | 'templates' | 'telemetry') => void;
  onOpenSettings: (tab: DesktopSettingsTab) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  projects,
  theme,
  agentMode,
  supportsMultiAgent,
  isRunning = false,
  onNewProject,
  onSelectProject,
  onToggleTheme,
  onSelectAgentMode,
  onNavigate,
  onOpenSettings,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);

  const items = useMemo<CommandItem[]>(() => {
    const base: CommandItem[] = [
      {
        id: 'new-project',
        label: '新建芯片设计',
        group: '常用操作',
        hint: 'Ctrl+N',
        icon: <Plus className="h-3.5 w-3.5" />,
        run: onNewProject,
      },
      {
        id: 'toggle-theme',
        label: theme === 'dark' ? '切换为浅色主题' : '切换为深色主题',
        group: '常用操作',
        icon: theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />,
        run: onToggleTheme,
      },
      ...(supportsMultiAgent
        ? [
            {
              id: 'toggle-mode',
              label: agentMode === 'team' ? '切换为专家协作模式' : '切换为团队协作模式',
              group: '多 Agent 协作',
              hint: isRunning ? '运行中已锁定' : undefined,
              disabled: isRunning,
              icon: <Users className="h-3.5 w-3.5" />,
              run: () => {
                if (!isRunning) {
                  onSelectAgentMode(agentMode === 'team' ? 'subagents' : 'team');
                }
              },
            },
          ]
        : []),
      {
        id: 'open-templates',
        label: '打开标准芯片模板库',
        group: '导航',
        icon: <LayoutGrid className="h-3.5 w-3.5" />,
        run: () => onNavigate('templates'),
      },
      {
        id: 'open-telemetry',
        label: '查看用量与仿真统计',
        group: '导航',
        icon: <BarChart3 className="h-3.5 w-3.5" />,
        run: () => onNavigate('telemetry'),
      },
      {
        id: 'open-models',
        label: '管理模型连接与 API Key',
        group: '设置',
        icon: <Cpu className="h-3.5 w-3.5" />,
        run: () => onOpenSettings('providers'),
      },
      {
        id: 'open-agents',
        label: '配置多 Agent 与角色模型',
        group: '设置',
        icon: <Users className="h-3.5 w-3.5" />,
        run: () => onOpenSettings('agents'),
      },
      {
        id: 'open-settings',
        label: '打开外观与快捷键设置',
        group: '设置',
        icon: <Settings className="h-3.5 w-3.5" />,
        run: () => onOpenSettings('appearance'),
      },
      ...projects.slice(0, 12).map((p) => ({
        id: `proj-${p.id}`,
        label: `打开项目：${p.name}`,
        group: '最近项目',
        icon: <Folder className="h-3.5 w-3.5" />,
        run: () => onSelectProject(p),
      })),
    ];

    const q = query.trim().toLowerCase();
    if (!q) return base;
    return base.filter(
      (item) =>
        item.label.toLowerCase().includes(q) || item.group.toLowerCase().includes(q)
    );
  }, [
    projects,
    query,
    theme,
    agentMode,
    supportsMultiAgent,
    isRunning,
    onNewProject,
    onSelectProject,
    onToggleTheme,
    onSelectAgentMode,
    onNavigate,
    onOpenSettings,
  ]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIdx(0);
    }
  }, [isOpen]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const execute = (item: CommandItem | undefined) => {
    if (!item || item.disabled) return;
    onClose();
    item.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 pt-[14vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        className="w-[520px] max-w-[92vw] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-[var(--shadow-lg)]"
      >
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-3.5 py-2.5">
          <Search className="h-4 w-4 text-[var(--text-3)]" />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => (items.length ? (i + 1) % items.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                execute(items[selectedIdx]);
              }
            }}
            placeholder="输入命令或搜索项目…"
            className="w-full border-0 bg-transparent text-[13px] text-[var(--text)] outline-none placeholder:text-[var(--text-3)]"
          />
          <button
            type="button"
            onClick={onClose}
            title="关闭搜索栏 (Esc)"
            className="mono shrink-0 cursor-pointer rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] text-[var(--text-3)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
          >
            ESC
          </button>
        </div>

        <div className="fc-scroll max-h-[340px] p-1.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-[12px] text-[var(--text-3)]">未找到匹配命令</div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                disabled={item.disabled}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => execute(item)}
                className={`flex w-full items-center justify-between gap-3 rounded-lg border-0 px-3 py-2 text-left text-[12.5px] transition-colors ${
                  item.disabled
                    ? 'cursor-not-allowed bg-transparent text-[var(--text-3)] opacity-55'
                    : idx === selectedIdx
                    ? 'cursor-pointer bg-[var(--accent-soft)] text-[var(--text)]'
                    : 'cursor-pointer bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-hover)]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="text-[var(--text-3)]">{item.icon}</span>
                  <span className="truncate font-medium">{item.label}</span>
                </span>
                <span className="shrink-0 text-[11px] text-[var(--text-3)]">
                  {item.hint || item.group}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
