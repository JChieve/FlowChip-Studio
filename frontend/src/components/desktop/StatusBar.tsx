import React, { useMemo } from 'react';
import { AlertTriangle, Cpu, Server, Users, Waves } from 'lucide-react';
import type { AgentMode, AgentModels, Capabilities, ModelConfigPublic } from '../../types';
import type { DesktopSettingsTab } from './SettingsDialog';

export interface StatusBarProps {
  apiHealthy: boolean | null;
  localMode: boolean;
  apiBaseUrl: string;
  capabilities: Capabilities | null;
  agentMode: AgentMode;
  agentModels: AgentModels;
  modelConfigs?: ModelConfigPublic[];
  selectedModelConfigId?: string | null;
  invalidRoleCount?: number;
  onOpenSettings: (tab: DesktopSettingsTab) => void;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  apiHealthy,
  localMode,
  apiBaseUrl,
  capabilities,
  agentMode,
  agentModels,
  modelConfigs = [],
  selectedModelConfigId = null,
  invalidRoleCount = 0,
  onOpenSettings,
}) => {
  const overrideCount = Object.values(agentModels).filter((v) => Boolean(v && v.trim())).length;

  const activeModelLabel = useMemo(() => {
    if (selectedModelConfigId) {
      const sep = selectedModelConfigId.indexOf('::');
      const cid = sep >= 0 ? selectedModelConfigId.slice(0, sep) : selectedModelConfigId;
      const modelOverride = sep >= 0 ? selectedModelConfigId.slice(sep + 2) : '';
      const cfg = modelConfigs.find((c) => c.id === cid);
      if (cfg) {
        return `${cfg.name} / ${modelOverride || cfg.model}`;
      }
      if (modelOverride) return modelOverride;
    }
    if (capabilities?.active_model) {
      return `${capabilities.active_model.name} / ${capabilities.active_model.model}`;
    }
    return capabilities?.model_configured ? '模型已配置' : '未配置模型';
  }, [selectedModelConfigId, modelConfigs, capabilities]);

  return (
    <footer
      className="flex shrink-0 items-center justify-between gap-4 overflow-hidden border-t border-[var(--border)] bg-[var(--bg-rail)] px-3 text-[11px] text-[var(--text-2)]"
      style={{ height: 'var(--statusbar-h)' }}
    >
      <div className="flex shrink-0 items-center gap-3 whitespace-nowrap">
        <button
          type="button"
          onClick={() => onOpenSettings('engine')}
          title={apiBaseUrl ? `后端地址：${apiBaseUrl}` : '点击管理本地引擎与连接设置'}
          className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-[11px] text-[var(--text-2)] transition-colors hover:text-[var(--text)]"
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
          <Server className="h-3 w-3 text-[var(--text-3)]" />
          <span>{apiHealthy ? (localMode ? '本地引擎在线' : '远端引擎已连接') : '引擎未连接'}</span>
        </button>

        {capabilities?.agent_modes && capabilities.agent_modes.length > 0 && (
          <button
            type="button"
            onClick={() => onOpenSettings('agents')}
            className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-[11px] text-[var(--text-2)] transition-colors hover:text-[var(--text)]"
          >
            <Users className="h-3 w-3 text-[var(--accent-text)]" />
            <span>{agentMode === 'team' ? '多专家协作' : '专家模式'}</span>
            {invalidRoleCount > 0 ? (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--warning-soft)] px-1.5 text-[10px] text-[var(--warning)]">
                <AlertTriangle className="h-2.5 w-2.5" />
                <span>{invalidRoleCount} 失效</span>
              </span>
            ) : overrideCount > 0 ? (
              <span className="rounded-full bg-[var(--accent-soft)] px-1.5 text-[10px] text-[var(--accent-text)]">
                {overrideCount} 角色独立配置
              </span>
            ) : null}
          </button>
        )}

        <span className="flex items-center gap-1 text-[var(--text-3)]">
          <Waves className="h-3 w-3" />
          <span>
            {capabilities?.solver_configured
              ? `COMSOL 就绪`
              : '纯 CAD 模式'}
          </span>
        </span>
      </div>

      <button
        type="button"
        onClick={() => onOpenSettings('providers')}
        title={activeModelLabel}
        className="flex min-w-0 max-w-[300px] cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-[11px] text-[var(--text-2)] hover:text-[var(--text)]"
      >
        <Cpu className="h-3 w-3 shrink-0 text-[var(--text-3)]" />
        <span className="mono truncate">{activeModelLabel}</span>
      </button>
    </footer>
  );
};
