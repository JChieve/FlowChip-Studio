import React from 'react';
import { Moon, Sun } from 'lucide-react';

export interface SettingsAppearanceTabProps {
  theme: 'dark' | 'light';
  onChangeTheme: (theme: 'dark' | 'light') => void;
}

export const SettingsAppearanceTab: React.FC<SettingsAppearanceTabProps> = ({
  theme,
  onChangeTheme,
}) => {
  return (
    <div className="fc-scroll flex flex-1 flex-col gap-4 p-5">
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
        <div className="mb-2.5 text-[12.5px] font-semibold text-[var(--text)]">界面主题</div>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => onChangeTheme('dark')}
            className={`flex cursor-pointer items-center gap-2.5 rounded-lg border p-3 text-left ${
              theme === 'dark'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                : 'border-[var(--border)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)]'
            }`}
          >
            <Moon className="h-4 w-4 text-[var(--accent-text)]" />
            <div>
              <div className="text-[12.5px] font-medium text-[var(--text)]">石墨深色（默认）</div>
              <div className="text-[11px] text-[var(--text-3)]">
                低眩光工程暗色，适合长时间 CAD 建模与设计
              </div>
            </div>
          </button>
          <button
            type="button"
            onClick={() => onChangeTheme('light')}
            className={`flex cursor-pointer items-center gap-2.5 rounded-lg border p-3 text-left ${
              theme === 'light'
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                : 'border-[var(--border)] bg-[var(--surface-2)] hover:bg-[var(--surface-hover)]'
            }`}
          >
            <Sun className="h-4 w-4 text-[var(--warning)]" />
            <div>
              <div className="text-[12.5px] font-medium text-[var(--text)]">图纸浅色</div>
              <div className="text-[11px] text-[var(--text-3)]">明亮制图纸风格，适合汇报演示</div>
            </div>
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5 text-[12px] text-[var(--text-2)]">
        <div className="mb-2 font-semibold text-[var(--text)]">快捷键</div>
        <div className="grid grid-cols-2 gap-y-2">
          <span>打开命令面板</span>
          <span className="mono text-right text-[var(--text)]">Ctrl + K</span>
          <span>新建芯片设计</span>
          <span className="mono text-right text-[var(--text)]">Ctrl + N</span>
          <span>发送对话消息</span>
          <span className="mono text-right text-[var(--text)]">Enter</span>
          <span>输入框换行</span>
          <span className="mono text-right text-[var(--text)]">Shift + Enter</span>
        </div>
      </div>
    </div>
  );
};
