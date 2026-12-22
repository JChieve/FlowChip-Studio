import React from 'react';
import { AlertTriangle, RotateCcw, Users } from 'lucide-react';
import type { AgentModels, AgentRole, ModelConfigPublic } from '../types';
import { AGENT_ROLE_META, AGENT_ROLE_ORDER } from '../utils/agentBoardState';

export interface AgentRoleModelSectionProps {
  agentRoles: AgentRole[];
  modelConfigs: ModelConfigPublic[];
  agentModels: AgentModels;
  invalidRoles?: AgentRole[];
  onChangeRoleModel: (role: AgentRole, configId: string | null) => void;
  onResetAllRoles?: () => void;
  highlightSection?: boolean;
}

export const AgentRoleModelSection: React.FC<AgentRoleModelSectionProps> = ({
  agentRoles,
  modelConfigs,
  agentModels,
  invalidRoles = [],
  onChangeRoleModel,
  onResetAllRoles,
  highlightSection = false,
}) => {
  const orderedRoles: AgentRole[] =
    agentRoles.length > 0
      ? AGENT_ROLE_ORDER.filter((r) => agentRoles.includes(r))
      : [];

  if (orderedRoles.length === 0) return null;

  const validConfigIds = new Set(modelConfigs.map((c) => c.id));
  const extractConfigId = (sel: string) => (sel.includes('::') ? sel.slice(0, sel.indexOf('::')) : sel);
  const invalidSet = new Set<AgentRole>(invalidRoles);
  for (const role of orderedRoles) {
    const selectedId = agentModels[role];
    if (selectedId && !validConfigIds.has(extractConfigId(selectedId))) {
      invalidSet.add(role);
    }
  }

  const hasOverrides = orderedRoles.some((role) => Boolean(agentModels[role]));
  const hasAnyInvalid = invalidSet.size > 0;

  return (
    <div
      id="settings-role-models-section"
      className={`role-models-section ${highlightSection ? 'is-highlighted' : ''}`}
    >
      <div className="role-models-head">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-[var(--accent-text)]" aria-hidden="true" />
          <span>角色模型</span>
        </div>
        {hasOverrides && onResetAllRoles && (
          <button
            type="button"
            onClick={onResetAllRoles}
            className="fc-btn fc-btn-ghost h-6 px-2 text-[11.5px]"
          >
            <RotateCcw className="h-3 w-3" />
            <span>全部恢复继承</span>
          </button>
        )}
      </div>

      <p className="role-models-desc">
        为不同协作角色指定独立的模型连接，默认继承本轮所选模型。设置仅作用于后续请求，选择“继承本轮模型”即可清除覆盖。
      </p>

      {hasAnyInvalid && (
        <div className="mb-2.5 flex items-start gap-2 rounded-md border border-[var(--warning)] bg-[var(--warning-soft)] px-2.5 py-2 text-[11.5px]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
          <span>部分角色的已保存连接已失效，请重新选择可用连接或恢复继承本轮模型。</span>
        </div>
      )}

      <div className="role-models-list">
        {orderedRoles.map((role) => {
          const meta = AGENT_ROLE_META[role];
          const selectedId = agentModels[role] || '';
          const isInvalid =
            Boolean(selectedId && !validConfigIds.has(extractConfigId(selectedId))) || invalidSet.has(role);

          return (
            <div key={role} className={`role-model-row ${isInvalid ? 'is-invalid' : ''}`}>
              <div className="role-model-info">
                <div className="role-model-title">
                  <strong>{meta.label}</strong>
                  {meta.teamOnly && (
                    <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-text)]">
                      仅团队模式生效
                    </span>
                  )}
                  {isInvalid && (
                    <span className="rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning)]">
                      连接已失效
                    </span>
                  )}
                </div>
                <div className="role-model-purpose">{meta.purpose}</div>
              </div>

              <div className="role-model-control">
                <select
                  aria-label={`${meta.label} 模型连接`}
                  className={`fc-select role-model-select ${isInvalid ? 'is-invalid' : ''}`}
                  value={selectedId}
                  onChange={(e) => onChangeRoleModel(role, e.target.value || null)}
                >
                  <option value="">继承本轮模型</option>
                  {isInvalid && selectedId && (
                    <option value={selectedId} disabled>
                      已失效连接（请重新选择或恢复继承）
                    </option>
                  )}
                  {modelConfigs.map((cfg) => {
                    const extras = (cfg.available_models || []).filter((m) => m && m !== cfg.model);
                    if (extras.length === 0) {
                      return (
                        <option key={cfg.id} value={cfg.id}>
                          {cfg.name} ({cfg.model})
                        </option>
                      );
                    }
                    return (
                      <optgroup key={cfg.id} label={cfg.name}>
                        <option value={cfg.id}>
                          {cfg.model}（默认）
                        </option>
                        {extras.slice(0, 80).map((mid) => (
                          <option key={`${cfg.id}::${mid}`} value={`${cfg.id}::${mid}`}>
                            {mid}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </select>

                {isInvalid && (
                  <button
                    type="button"
                    onClick={() => onChangeRoleModel(role, null)}
                    className="fc-btn fc-btn-secondary h-7 px-2 text-[11px]"
                  >
                    恢复继承
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
