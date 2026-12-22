import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RotateCcw, Users, XCircle, Zap } from 'lucide-react';
import { testModelConfig } from '../api';
import type { AgentModels, AgentRole, ModelConfigPublic, ModelTestResult } from '../types';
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

  const [testingRole, setTestingRole] = useState<AgentRole | null>(null);
  const [roleTestResults, setRoleTestResults] = useState<Partial<Record<AgentRole, ModelTestResult>>>({});

  const validConfigIds = new Set(modelConfigs.map((c) => c.id));
  const extractConfigId = (sel: string) => (sel.includes('::') ? sel.slice(0, sel.indexOf('::')) : sel);
  const extractModelOverride = (sel: string) => (sel.includes('::') ? sel.slice(sel.indexOf('::') + 2) : undefined);

  const handleTestRole = async (role: AgentRole, selectedVal: string) => {
    const cid = extractConfigId(selectedVal);
    if (!cid || !validConfigIds.has(cid)) return;
    const modelOverride = extractModelOverride(selectedVal);
    const isVision = role === 'cad_vision' || role === 'comsol_vision';
    setTestingRole(role);
    try {
      const res = await testModelConfig(cid, { model: modelOverride, vision: isVision });
      setRoleTestResults((prev) => ({ ...prev, [role]: res }));
    } catch (err) {
      setRoleTestResults((prev) => ({
        ...prev,
        [role]: { ok: false, error: err instanceof Error ? err.message : '测试请求失败' },
      }));
    } finally {
      setTestingRole((cur) => (cur === role ? null : cur));
    }
  };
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

          const isVisionRole = role === 'cad_vision' || role === 'comsol_vision';
          const res = roleTestResults[role];
          const isUnsupportedVision =
            Boolean(
              res &&
                !res.ok &&
                isVisionRole &&
                /content\[1\]|image|vision|multimodal|MODEL_BAD_REQUEST/i.test(
                  `${res.error || ''} ${res.detail || ''}`
                )
            );

          return (
            <div key={role} className={`role-model-row ${isInvalid ? 'is-invalid' : ''}`}>
              <div className="role-model-main">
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
                    onChange={(e) => {
                      setRoleTestResults((prev) => {
                        const next = { ...prev };
                        delete next[role];
                        return next;
                      });
                      onChangeRoleModel(role, e.target.value || null);
                    }}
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

                  {selectedId && !isInvalid && (
                    <button
                      type="button"
                      disabled={testingRole === role}
                      onClick={() => void handleTestRole(role, selectedId)}
                      title={
                        isVisionRole
                          ? '发送测试图片验证该模型是否支持视觉输入且已授权'
                          : '测试该角色所选模型的连通性与工具调用'
                      }
                      className="fc-btn fc-btn-secondary h-7 shrink-0 px-2 text-[11px]"
                    >
                      {testingRole === role ? (
                        <Loader2 className="fc-spin h-3 w-3" />
                      ) : (
                        <Zap className="h-3 w-3" />
                      )}
                      <span>{testingRole === role ? '测试中…' : '测试'}</span>
                    </button>
                  )}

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

              {res && (
                <div
                  className="flex w-full items-start gap-1.5 rounded px-2.5 py-1.5 text-[11.5px] leading-relaxed"
                  style={{
                    background: res.ok ? 'var(--success-soft)' : 'var(--danger-soft)',
                    color: res.ok ? 'var(--success)' : 'var(--danger)',
                  }}
                >
                  {res.ok ? (
                    <>
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        {isVisionRole ? '视觉测试通过' : '连通测试通过'}
                        （{res.model} · {res.latency_ms}ms）
                      </span>
                    </>
                  ) : (
                    <>
                      <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="break-words">
                        {isUnsupportedVision
                          ? '该模型不支持图片/视觉输入，请更换支持视觉的多模态模型（如 Gemini、GPT-4o、Claude、Qwen-VL）。'
                          : `测试失败：${res.error}${res.detail ? ` — ${res.detail}` : ''}`}
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
