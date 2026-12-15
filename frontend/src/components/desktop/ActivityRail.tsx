import React from 'react';
import {
  BarChart3,
  LayoutGrid,
  MessageSquareCode,
  Settings,
} from 'lucide-react';

export type DesktopNav = 'workbench' | 'templates' | 'telemetry';

export interface ActivityRailProps {
  activeNav: DesktopNav;
  onSelectNav: (nav: DesktopNav) => void;
  onOpenSettings: () => void;
  settingsAlert?: boolean;
}

export const ActivityRail: React.FC<ActivityRailProps> = ({
  activeNav,
  onSelectNav,
  onOpenSettings,
  settingsAlert = false,
}) => {
  const navItems: Array<{ id: DesktopNav; label: string; icon: React.ReactNode }> = [
    { id: 'workbench', label: '设计工作台', icon: <MessageSquareCode className="h-[18px] w-[18px]" /> },
    { id: 'templates', label: '标准芯片模板', icon: <LayoutGrid className="h-[18px] w-[18px]" /> },
    { id: 'telemetry', label: '用量与仿真统计', icon: <BarChart3 className="h-[18px] w-[18px]" /> },
  ];

  return (
    <aside
      className="flex shrink-0 flex-col items-center justify-between border-r border-[var(--border)] bg-[var(--bg-rail)] py-2"
      style={{ width: 'var(--rail-w)' }}
    >
      <div className="flex flex-col items-center gap-1.5">
        {navItems.map((item) => {
          const active = activeNav === item.id;
          return (
            <button
              key={item.id}
              type="button"
              title={item.label}
              aria-label={item.label}
              onClick={() => onSelectNav(item.id)}
              className={`relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border-0 transition-colors ${
                active
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'bg-transparent text-[var(--text-3)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
              }`}
            >
              {active && (
                <span className="absolute top-2 bottom-2 left-0 w-[2.5px] rounded-r bg-[var(--accent)]" />
              )}
              {item.icon}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col items-center">
        <button
          type="button"
          title={settingsAlert ? '设置（有模型或角色配置待处理）' : '设置 (模型 / Agent / 引擎 / 外观)'}
          aria-label="设置"
          onClick={onOpenSettings}
          className="relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-[var(--text-3)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
        >
          <Settings className="h-[18px] w-[18px]" />
          {settingsAlert && (
            <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[var(--warning)]" />
          )}
        </button>
      </div>
    </aside>
  );
};
