import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Loader2, RefreshCw, RotateCcw, Sparkles, Users, X, XCircle, Zap } from 'lucide-react';
import { testModelConfig } from '../api';
import type { AgentModels, AgentRole, ModelConfigPublic, ModelTestResult } from '../types';
import { AGENT_ROLE_META, AGENT_ROLE_ORDER } from '../utils/agentBoardState';
import {
  cancelSmartAssign,
  clearSmartRoleResult,
  getSmartAssignState,
  startBackgroundSmartAssign,
  subscribeSmartAssign,
  type SmartAssignState,
} from '../utils/backgroundProbes';
import {
  formatHealthOptionTag,
  formatProbeFailureReason,
  formatRelativeTime,
  getHealthIntervalMin,
  getModelHealthEntry,
  getModelHealthSnapshot,
  isTimeoutError,
  PerConfigProbeScheduler,
  recordModelHealth,
  setHealthIntervalMin,
  subscribeModelHealth,
  type ModelHealthMap,
} from '../utils/modelHealth';
import { classifyModel, parseModelSelection } from '../utils/modelSelection';

export interface AgentRoleModelSectionProps {
  agentRoles: AgentRole[];
  modelConfigs: ModelConfigPublic[];
  agentModels: AgentModels;
  invalidRoles?: AgentRole[];
  onChangeRoleModel: (role: AgentRole, configId: string | null) => void;
  onResetAllRoles?: () => void;
  onToast?: (msg: string) => void;
  highlightSection?: boolean;
}

export const AgentRoleModelSection: React.FC<AgentRoleModelSectionProps> = ({
  agentRoles,
  modelConfigs,
  agentModels,
  invalidRoles = [],
  onChangeRoleModel,
  onResetAllRoles,
  onToast,
  highlightSection = false,
}) => {
  const orderedRoles: AgentRole[] =
    agentRoles.length > 0
      ? AGENT_ROLE_ORDER.filter((r) => agentRoles.includes(r))
      : [];

  const [testingRole, setTestingRole] = useState<AgentRole | null>(null);
  const [manualRoleResults, setManualRoleResults] = useState<
    Partial<Record<AgentRole, ModelTestResult & { selection: string }>>
  >({});
  const [smartState, setSmartState] = useState<SmartAssignState>(() => getSmartAssignState());
  const [healthMap, setHealthMap] = useState<ModelHealthMap>(() => getModelHealthSnapshot());
  const [autoCheckMin, setAutoCheckMin] = useState<number>(() => getHealthIntervalMin());
  const [manualSweeping, setManualSweeping] = useState(false);

  const smartAssigning = smartState.running;
  const smartProgress = smartState.progress;
  const smartSummary = smartState.summary;
  const roleTestResults = { ...smartState.roleResults, ...manualRoleResults };

  useEffect(() => {
    const unsubHealth = subscribeModelHealth(() => {
      setHealthMap(getModelHealthSnapshot());
      setAutoCheckMin(getHealthIntervalMin());
    });
    const unsubSmart = subscribeSmartAssign(() => {
      setSmartState(getSmartAssignState());
    });
    return () => {
      unsubHealth();
      unsubSmart();
    };
  }, []);

  if (orderedRoles.length === 0) return null;
  const validConfigIds = new Set(modelConfigs.map((c) => c.id));
  const extractConfigId = (sel: string) => parseModelSelection(sel).configId;
  const extractModelOverride = (sel: string) => parseModelSelection(sel).modelOverride;

  const handleTestRole = async (role: AgentRole, selectedVal: string) => {
    const cid = extractConfigId(selectedVal);
    if (!cid || !validConfigIds.has(cid)) return;
    const modelOverride = extractModelOverride(selectedVal);
    const isVision = role === 'cad_vision' || role === 'comsol_vision';
    setTestingRole(role);
    try {
      const res = await testModelConfig(cid, { model: modelOverride, vision: isVision, timeout: 15 });
      recordModelHealth(selectedVal, res, isVision);
      setManualRoleResults((prev) => ({ ...prev, [role]: { ...res, selection: selectedVal } }));
    } catch (err) {
      const failRes: ModelTestResult = {
        ok: false,
        error: err instanceof Error ? err.message : '测试请求失败',
      };
      recordModelHealth(selectedVal, failRes, isVision);
      setManualRoleResults((prev) => ({
        ...prev,
        [role]: { selection: selectedVal, ...failRes },
      }));
    } finally {
      setTestingRole((cur) => (cur === role ? null : cur));
    }
  };

  const handleManualSweep = async () => {
    if (manualSweeping || smartAssigning || modelConfigs.length === 0) return;
    setManualSweeping(true);
    try {
      const targets: Array<{ sel: string; cid: string; model?: string; vision: boolean }> = [];
      const seen = new Set<string>();
      const pushTarget = (sel: string, vision: boolean) => {
        const cid = extractConfigId(sel);
        if (!cid || !validConfigIds.has(cid)) return;
        const key = `${sel}|${vision ? 'v' : 't'}`;
        if (seen.has(key)) return;
        seen.add(key);
        targets.push({ sel, cid, model: extractModelOverride(sel), vision });
      };
      const defaultCfg = modelConfigs.find((c) => c.is_default) || modelConfigs[0];
      if (defaultCfg) {
        const primary = (defaultCfg.model || '').trim();
        const defaultSel = primary
          ? defaultCfg.id
          : defaultCfg.available_models?.[0]
          ? `${defaultCfg.id}::${defaultCfg.available_models[0]}`
          : '';
        if (defaultSel) pushTarget(defaultSel, false);
      }
      for (const role of orderedRoles) {
        const sel = agentModels[role];
        if (sel) pushTarget(sel, role === 'cad_vision' || role === 'comsol_vision');
      }
      const sweepScheduler = new PerConfigProbeScheduler({ defaultSpacingMs: 200, retryBackoffMs: 1000 });
      await Promise.all(
        targets.map(async (t) => {
          const res = await sweepScheduler.run(
            t.cid,
            async () => {
              try {
                return await testModelConfig(t.cid, { model: t.model, vision: t.vision, timeout: 8 });
              } catch (err) {
                return { ok: false, error: err instanceof Error ? err.message : 'MODEL_TIMEOUT' };
              }
            },
            undefined,
            t.model
          );
          recordModelHealth(t.sel, res, t.vision);
        })
      );
    } finally {
      setManualSweeping(false);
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

  const hasCandidates = modelConfigs.some(
    (cfg) => Boolean((cfg.model || '').trim()) || (cfg.available_models || []).length > 0
  );

  const handleCancelSmartAssign = () => {
    cancelSmartAssign();
  };

  const handleSmartAssign = () => {
    if (!hasCandidates || smartAssigning) return;
    void startBackgroundSmartAssign({
      orderedRoles,
      modelConfigs,
      onChangeRoleModel,
      onToast,
    });
  };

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
        <div className="flex items-center gap-1.5">
          {hasCandidates && !smartAssigning && (
            <button
              type="button"
              onClick={() => void handleSmartAssign()}
              title="按接口分组并行实测候选模型连通性与多模态能力（6 秒超时，同接口自动防限流）"
              className="fc-btn fc-btn-secondary h-6 px-2 text-[11.5px]"
            >
              <Sparkles className="h-3 w-3" />
              <span>一键智能推荐</span>
            </button>
          )}
          {smartAssigning && (
            <button
              type="button"
              onClick={handleCancelSmartAssign}
              className="fc-btn fc-btn-secondary h-6 px-2 text-[11.5px]"
            >
              <X className="h-3 w-3" />
              <span>取消实测</span>
            </button>
          )}
          {hasOverrides && onResetAllRoles && !smartAssigning && (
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
      </div>

      <p className="role-models-desc">
        为不同协作角色指定独立的模型连接，默认继承本轮所选模型（总控与审查角色会自动启用低思考加速模式）。点击「一键智能推荐」会先实测候选模型连通性与视觉支持，仅分配测试通过的模型，并对超时节点自动打上「⏱超时」标记。
      </p>

      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11.5px]">
        <div className="flex items-center gap-1.5 text-[var(--text-2)]">
          <Clock className="h-3.5 w-3.5 text-[var(--text-3)]" />
          <span>后台自动巡检</span>
          <select
            aria-label="后台自动巡检周期"
            className="fc-select h-6 py-0 text-[11px]"
            value={autoCheckMin}
            onChange={(e) => setHealthIntervalMin(Number(e.target.value))}
          >
            <option value={0}>关闭</option>
            <option value={15}>每 15 分钟</option>
            <option value={30}>每 30 分钟</option>
            <option value={60}>每 60 分钟</option>
          </select>
        </div>
        <button
          type="button"
          disabled={manualSweeping || smartAssigning}
          onClick={() => void handleManualSweep()}
          title="立即测试默认模型及已分配的角色模型，并更新超时/正常标记"
          className="fc-btn fc-btn-ghost h-6 px-2 text-[11px]"
        >
          <RefreshCw className={`h-3 w-3 ${manualSweeping ? 'fc-spin' : ''}`} />
          <span>{manualSweeping ? '巡检中…' : '立即巡检'}</span>
        </button>
      </div>

      {smartAssigning && (
        <div className="mb-2.5 flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--accent-soft)] px-2.5 py-2 text-[11.5px] text-[var(--accent-text)]">
          <Loader2 className="fc-spin h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{smartProgress || '正在实测候选模型…'}</span>
        </div>
      )}

      {!smartAssigning && smartSummary && (
        <div
          className="mb-2.5 flex items-start gap-2 rounded-md px-2.5 py-2 text-[11.5px] leading-relaxed"
          style={{
            background: smartSummary.ok ? 'var(--success-soft)' : 'var(--warning-soft)',
            color: smartSummary.ok ? 'var(--success)' : 'var(--warning)',
          }}
        >
          {smartSummary.ok ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span className="break-words">{smartSummary.text}</span>
        </div>
      )}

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
          const res = roleTestResults[role]?.selection === selectedId ? roleTestResults[role] : undefined;
          const healthEntry = selectedId ? getModelHealthEntry(healthMap, selectedId, isVisionRole) : undefined;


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
                    {!isInvalid && healthEntry && healthEntry.status === 'timeout' && (
                      <span
                        title={`上次检测超时（${formatRelativeTime(healthEntry.checkedAt)}）${healthEntry.error ? '：' + healthEntry.error : ''}`}
                        className="rounded bg-[var(--danger-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--danger)]"
                      >
                        ⏱ 超时 · {formatRelativeTime(healthEntry.checkedAt)}
                      </span>
                    )}
                    {!isInvalid && healthEntry && healthEntry.status === 'error' && (
                      <span
                        title={`上次检测失败（${formatRelativeTime(healthEntry.checkedAt)}）${healthEntry.error ? '：' + healthEntry.error : ''}`}
                        className="rounded bg-[var(--danger-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--danger)]"
                      >
                        ❌ 异常 · {formatRelativeTime(healthEntry.checkedAt)}
                      </span>
                    )}
                    {!isInvalid && healthEntry && healthEntry.status === 'ok' && (
                      <span
                        title={`上次检测正常（${formatRelativeTime(healthEntry.checkedAt)}）`}
                        className="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--success)]"
                      >
                        ✅ {typeof healthEntry.latencyMs === 'number' ? `${(healthEntry.latencyMs / 1000).toFixed(1)}s` : '正常'}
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
                      setManualRoleResults((prev) => {
                        const next = { ...prev };
                        delete next[role];
                        return next;
                      });
                      clearSmartRoleResult(role);
                      const nextVal = e.target.value || null;
                      onChangeRoleModel(role, nextVal);
                      if (nextVal && onToast) {
                        const { configId, modelOverride } = parseModelSelection(nextVal);
                        const cfg = modelConfigs.find((c) => c.id === configId);
                        const mid = modelOverride || cfg?.model || '';
                        if (mid && classifyModel(mid).isExpensive) {
                          onToast(`提醒：「${mid}」属于高消耗/深度思考模型，多轮协作费用上升较快；日常画草图建议优先选 Flash / Plus 等高性价比模型`);
                        }
                      }
                    }}
                  >
                    <option value="">继承本轮模型</option>
                    {isInvalid && selectedId && (
                      <option value={selectedId} disabled>
                        已失效连接（请重新选择或恢复继承）
                      </option>
                    )}
                    {modelConfigs.map((cfg) => {
                      const primary = (cfg.model || '').trim();
                      const extras = (cfg.available_models || []).filter((m) => m && m !== primary);
                      const parsedSel = selectedId ? parseModelSelection(selectedId) : null;
                      const visibleExtras = extras.slice(0, 80);
                      if (
                        parsedSel &&
                        parsedSel.configId === cfg.id &&
                        parsedSel.modelOverride &&
                        parsedSel.modelOverride !== primary &&
                        !visibleExtras.includes(parsedSel.modelOverride)
                      ) {
                        visibleExtras.push(parsedSel.modelOverride);
                      }
                      if (extras.length === 0 && primary) {
                        return (
                          <option key={cfg.id} value={cfg.id}>
                            {cfg.name} ({primary}){classifyModel(primary).badge}{formatHealthOptionTag(getModelHealthEntry(healthMap, cfg.id, isVisionRole))}
                          </option>
                        );
                      }
                      return (
                        <optgroup key={cfg.id} label={cfg.name}>
                          {primary && (
                            <option value={cfg.id}>
                              {primary}{classifyModel(primary).badge}{formatHealthOptionTag(getModelHealthEntry(healthMap, cfg.id, isVisionRole))}
                            </option>
                          )}
                          {visibleExtras.map((mid) => {
                            const optKey = `${cfg.id}::${mid}`;
                            return (
                              <option key={optKey} value={optKey}>
                                {mid}{classifyModel(mid).badge}{formatHealthOptionTag(getModelHealthEntry(healthMap, optKey, isVisionRole))}
                              </option>
                            );
                          })}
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
                        {isTimeoutError(res.error, res.detail)
                          ? '⏱ 节点超时'
                          : isVisionRole
                          ? '视觉测试未通过'
                          : '测试失败'}
                        ：{formatProbeFailureReason(res.error, res.detail)}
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
