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
      className="flex shrink-0 items-center justify-between border-t border-[var(--border)] bg-[var(--bg-rail)] px-3 text-[11px] text-[var(--text-2)]"
      style={{ height: 'var(--statusbar-h)' }}
    >
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => onOpenSettings('engine')}
          className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-[11px] text-[var(--text-2)] hover:text-[var(--text)]"
        >
          <span
            className="h-2 w-2 rounded-full"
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
          <span>{apiHealthy ? (localMode ? '本地引擎在线' : '服务已连接') : '引擎未连接'}</span>
          {apiBaseUrl && <span className="mono text-[var(--text-3)]">{apiBaseUrl}</span>}
        </button>

        {capabilities?.agent_modes && capabilities.agent_modes.length > 0 && (
          <button
            type="button"
            onClick={() => onOpenSettings('agents')}
            className="flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[11px] text-[var(--text-2)] hover:text-[var(--text)]"
          >
            <Users className="h-3 w-3 text-[var(--accent-text)]" />
            <span>
              {capabilities.agent_runtime || 'pi'} ·{' '}
              {agentMode === 'team' ? '团队模式' : '专家模式'}
            </span>
            {invalidRoleCount > 0 ? (
              <span className="inline-flex items-center gap-0.5 rounded bg-[var(--warning-soft)] px-1 text-[10px] text-[var(--warning)]">
                <AlertTriangle className="h-2.5 w-2.5" />
                <span>{invalidRoleCount} 失效</span>
              </span>
            ) : overrideCount > 0 ? (
              <span className="rounded bg-[var(--accent-soft)] px-1 text-[10px] text-[var(--accent-text)]">
                角色覆盖 {overrideCount}
              </span>
            ) : null}
          </button>
        )}

        <span className="flex items-center gap-1 text-[var(--text-3)]">
          <Waves className="h-3 w-3" />
          <span>
            {capabilities?.solver_configured
              ? `COMSOL 就绪 (${capabilities.solver_mode || 'local'})`
              : 'CAD 模式（无 COMSOL）'}
          </span>
        </span>
      </div>

      <button
        type="button"
        onClick={() => onOpenSettings('providers')}
        className="flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-[11px] text-[var(--text-2)] hover:text-[var(--text)]"
      >
        <Cpu className="h-3 w-3 text-[var(--text-3)]" />
        <span className="mono">{activeModelLabel}</span>
      </button>
    </footer>
  );
};
