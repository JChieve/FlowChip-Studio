import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Loader2, RefreshCw, RotateCcw, Sparkles, Users, X, XCircle, Zap } from 'lucide-react';
import { recommendRoleModels, testModelConfig } from '../api';
import type { AgentModels, AgentRole, ModelConfigPublic, ModelTestResult } from '../types';
import { AGENT_ROLE_META, AGENT_ROLE_ORDER } from '../utils/agentBoardState';
import {
  formatHealthOptionTag,
  formatProbeFailureReason,
  formatQuotaExhaustedHint,
  formatRelativeTime,
  getHealthIntervalMin,
  getModelHealthSnapshot,
  isTimeoutError,
  PerConfigProbeScheduler,
  recordModelHealth,
  setHealthIntervalMin,
  subscribeModelHealth,
  type ModelHealthMap,
} from '../utils/modelHealth';

import { classifyModel, parseModelSelection, type ModelProfile } from '../utils/modelSelection';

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


  const [testingRole, setTestingRole] = useState<AgentRole | null>(null);
  const [roleTestResults, setRoleTestResults] = useState<Partial<Record<AgentRole, ModelTestResult & { selection: string }>>>({});
  const [smartAssigning, setSmartAssigning] = useState(false);
  const [smartProgress, setSmartProgress] = useState<string>('');
  const [smartSummary, setSmartSummary] = useState<{ ok: boolean; text: string } | null>(null);
  const [healthMap, setHealthMap] = useState<ModelHealthMap>(() => getModelHealthSnapshot());
  const [autoCheckMin, setAutoCheckMin] = useState<number>(() => getHealthIntervalMin());
  const [manualSweeping, setManualSweeping] = useState(false);
  const smartAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const unsub = subscribeModelHealth(() => {
      setHealthMap(getModelHealthSnapshot());
      setAutoCheckMin(getHealthIntervalMin());
    });
    return () => {
      unsub();
      smartAbortRef.current?.abort();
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
      setRoleTestResults((prev) => ({ ...prev, [role]: { ...res, selection: selectedVal } }));
    } catch (err) {
      const failRes: ModelTestResult = {
        ok: false,
        error: err instanceof Error ? err.message : '测试请求失败',
      };
      recordModelHealth(selectedVal, failRes, isVision);
      setRoleTestResults((prev) => ({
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

  type Candidate = { value: string; configId: string; provider: string; modelOverride?: string; modelId: string; profile: ModelProfile; isDefaultCfg: boolean };

  const allCandidates: Candidate[] = modelConfigs.flatMap((cfg) => {
    const items: Candidate[] = [];
    const primary = (cfg.model || '').trim();
    if (primary) {
      items.push({ value: cfg.id, configId: cfg.id, provider: cfg.provider, modelId: primary, profile: classifyModel(primary), isDefaultCfg: cfg.is_default });
    }
    for (const mid of cfg.available_models || []) {
      if (mid && mid !== primary) {
        items.push({
          value: `${cfg.id}::${mid}`,
          configId: cfg.id,
          provider: cfg.provider,
          modelOverride: mid,
          modelId: mid,
          profile: classifyModel(mid),
          isDefaultCfg: cfg.is_default,
        });
      }
    }
    return items;
  });

  const handleCancelSmartAssign = () => {
    smartAbortRef.current?.abort();
    smartAbortRef.current = null;
    setSmartAssigning(false);
    setSmartProgress('');
    setSmartSummary({ ok: false, text: '已取消智能推荐实测。' });
  };

  const handleSmartAssign = async () => {
    if (allCandidates.length === 0 || smartAssigning) return;
    smartAbortRef.current?.abort();
    const controller = new AbortController();
    smartAbortRef.current = controller;
    setSmartAssigning(true);
    setSmartSummary(null);
    setSmartProgress('正在分析可用模型并匹配最优角色方案…');

    const byValue = new Map(allCandidates.map((c) => [c.value, c]));
    let aiReason = '';
    let aiFast: Candidate[] = [];
    let aiStrong: Candidate[] = [];
    let aiVision: Candidate[] = [];
    try {
      const rec = await recommendRoleModels(
        {
          roles: orderedRoles,
          candidates: allCandidates.slice(0, 80).map((c) => {
            const h = healthMap[c.value];
            return {
              value: c.value,
              model_id: c.modelId,
              provider: c.provider,
              is_default: c.isDefaultCfg,
              health_status: h?.status,
              latency_ms: h?.latencyMs,
            };
          }),
        },
        controller.signal
      );
      if (rec.ok) {
        aiReason = rec.reason || '';
        aiFast = (rec.fast || []).map((v) => byValue.get(v)).filter((x): x is Candidate => Boolean(x));
        aiStrong = (rec.strong || []).map((v) => byValue.get(v)).filter((x): x is Candidate => Boolean(x));
        aiVision = (rec.vision || []).map((v) => byValue.get(v)).filter((x): x is Candidate => Boolean(x));
      }
    } catch {
      // Graceful fallback to local heuristic ordering
    }
    if (controller.signal.aborted) return;
    setSmartProgress('正在实测候选模型连通性与响应速度…');

    const dedupe = (list: Candidate[], limit = 4): Candidate[] => {
      const seen = new Set<string>();
      const healthyOrUnknown: Candidate[] = [];
      const recentlyBad: Candidate[] = [];
      const nowMs = Date.now();
      for (const c of list) {
        if (!seen.has(c.value)) {
          seen.add(c.value);
          const h = healthMap[c.value];
          const isRateLimit = h?.error === 'MODEL_RATE_LIMITED';
          if (h && h.status !== 'ok' && !isRateLimit && nowMs - h.checkedAt < 10 * 60 * 1000) {
            recentlyBad.push(c);
          } else {
            healthyOrUnknown.push(c);
          }
        }
      }
      return [...healthyOrUnknown, ...recentlyBad].slice(0, limit);
    };

    const fastRoles = orderedRoles.filter((r) => r === 'main' || r === 'review' || r === 'audit' || r === 'analysis');
    const strongRoles = orderedRoles.filter((r) => r === 'cad' || r === 'simulation');
    const visionRoles = orderedRoles.filter((r) => r === 'cad_vision' || r === 'comsol_vision');

    const fastQueue = fastRoles.length > 0
      ? dedupe([
          ...aiFast,
          ...allCandidates.filter((c) => c.profile.isFast && c.isDefaultCfg),
          ...allCandidates.filter((c) => c.profile.isFast && !c.isDefaultCfg),
          ...allCandidates.filter((c) => c.isDefaultCfg && !c.modelOverride),
          ...allCandidates.filter((c) => !c.profile.isStrong),
          ...allCandidates,
        ])
      : [];

    const strongQueue = strongRoles.length > 0
      ? dedupe([
          ...aiStrong,
          ...allCandidates.filter((c) => c.profile.isStrong && !c.profile.isHeavyThinking && c.isDefaultCfg),
          ...allCandidates.filter((c) => c.profile.isStrong && !c.profile.isHeavyThinking && !c.isDefaultCfg),
          ...allCandidates.filter((c) => c.profile.isHeavyThinking && c.isDefaultCfg),
          ...allCandidates.filter((c) => c.profile.isHeavyThinking && !c.isDefaultCfg),
          ...allCandidates.filter((c) => c.isDefaultCfg && !c.modelOverride),
          ...allCandidates,
        ])
      : [];

    const visionQueue = visionRoles.length > 0
      ? dedupe([
          ...aiVision,
          ...allCandidates.filter((c) => c.profile.isVision && c.profile.isFast && c.isDefaultCfg),
          ...allCandidates.filter((c) => c.profile.isVision && c.profile.isFast),
          ...allCandidates.filter((c) => c.profile.isVision && c.isDefaultCfg),
          ...allCandidates.filter((c) => c.profile.isVision),
        ])
      : [];

    const scheduler = new PerConfigProbeScheduler({
      defaultSpacingMs: 120,
      retryBackoffMs: 1000,
      maxConcurrencyPerConfig: 2,
    });
    const probeCache = new Map<string, Promise<ModelTestResult>>();
    const skippedKeys = new Set<string>();
    const failureReasons = new Set<string>();
    let testedCount = 0;
    const FRESH_OK_TTL_MS = 3 * 60 * 1000;

    const probeCandidate = (c: Candidate, vision: boolean): Promise<ModelTestResult> => {
      const key = `${c.value}|${vision ? 'v' : 't'}`;
      const existing = probeCache.get(key);
      if (existing) return existing;
      // Reuse very recent healthy probe (<= 3 min) with matching vision capability for instant assignment.
      const cachedHealth = healthMap[c.value];
      if (
        cachedHealth &&
        cachedHealth.status === 'ok' &&
        Boolean(cachedHealth.vision) === vision &&
        Date.now() - cachedHealth.checkedAt < FRESH_OK_TTL_MS
      ) {
        const reused: ModelTestResult = {
          ok: true,
          model: c.modelId,
          tool_calling: true,
          latency_ms: cachedHealth.latencyMs ?? 1000,
        };
        const p = Promise.resolve(reused);
        probeCache.set(key, p);
        return p;
      }
      const p = scheduler.run(
        c.configId,
        async (): Promise<ModelTestResult> => {
          testedCount += 1;
          setSmartProgress(`正在实测 ${c.modelId}${vision ? '（视觉）' : ''}（已测 ${testedCount} 项）…`);
          try {
            const res = await testModelConfig(c.configId, {
              model: c.modelOverride,
              vision,
              timeout: 6,
              signal: controller.signal,
            });
            recordModelHealth(c.value, res, vision);
            return res;
          } catch (err) {
            const failRes: ModelTestResult = {
              ok: false,
              error: err instanceof Error ? err.message : '请求失败或超时',
            };
            if (!controller.signal.aborted) {
              recordModelHealth(c.value, failRes, vision);
            }
            return failRes;
          }
        },
        controller.signal,
        c.modelId
      );
      probeCache.set(key, p);
      return p;
    };

    const pickBestPassing = async (
      queue: Candidate[],
      vision: boolean,
      preferQualityOrder: boolean
    ): Promise<{ candidate: Candidate; result: Extract<ModelTestResult, { ok: true }> } | null> => {
      if (queue.length === 0) return null;
      const fastEnoughMs = preferQualityOrder ? 5500 : 3000;
      let best: { candidate: Candidate; result: Extract<ModelTestResult, { ok: true }>; rank: number } | null = null;

      for (let idx = 0; idx < queue.length; idx++) {
        if (controller.signal.aborted) return null;
        const c = queue[idx];
        // Short-circuit immediately if this config already hit an account-level quota limit.
        const exhaustedDetail = scheduler.getExhaustedDetail(c.configId);
        if (exhaustedDetail !== undefined) {
          skippedKeys.add(`${c.value}|${vision ? 'v' : 't'}`);
          continue;
        }
        const res = await probeCandidate(c, vision);
        if (controller.signal.aborted) return null;
        if (!res.ok) {
          skippedKeys.add(`${c.value}|${vision ? 'v' : 't'}`);
          if (res.error !== 'ABORTED') {
            failureReasons.add(formatProbeFailureReason(res.error, res.detail));
          }
          continue;
        }
        const lat = typeof res.latency_ms === 'number' ? res.latency_ms : 5000;
        // Early stop: if our top-ranked candidate is responsive, accept immediately without blasting extra probes.
        if (lat <= fastEnoughMs) {
          if (!best || (preferQualityOrder ? idx < best.rank : lat < (best.result.latency_ms ?? 99999))) {
            best = { candidate: c, result: res, rank: idx };
          }
          break;
        }
        // Passed, but slow (> fastEnoughMs): keep as fallback and check at most 1-2 more candidates.
        if (!best || lat < (best.result.latency_ms ?? 99999)) {
          best = { candidate: c, result: res, rank: idx };
        }
        if (idx >= 2) break;
      }
      return best ? { candidate: best.candidate, result: best.result } : null;
    };

    try {
      // Probe categories in parallel across distinct configs; PerConfigProbeScheduler automatically
      // serializes requests sharing the same configId (with spacing + 429 retry + quota circuit breaker).
      const [fastWin, strongWin, visionWin] = await Promise.all([
        pickBestPassing(fastQueue, false, false),
        pickBestPassing(strongQueue, false, true),
        pickBestPassing(visionQueue, true, true),
      ]);

      if (controller.signal.aborted) return;

      const assigned: string[] = [];
      const missing: string[] = [];
      const nextResults: Partial<Record<AgentRole, ModelTestResult & { selection: string }>> = {};

      if (fastRoles.length > 0) {
        if (fastWin) {
          for (const role of fastRoles) {
            onChangeRoleModel(role, fastWin.candidate.value);
            nextResults[role] = { ...fastWin.result, selection: fastWin.candidate.value };
          }
          assigned.push(`快速角色 → ${fastWin.candidate.modelId} (${fastWin.result.latency_ms}ms)`);
        } else {
          missing.push('快速角色');
        }
      }

      if (strongRoles.length > 0) {
        if (strongWin) {
          for (const role of strongRoles) {
            onChangeRoleModel(role, strongWin.candidate.value);
            nextResults[role] = { ...strongWin.result, selection: strongWin.candidate.value };
          }
          assigned.push(`建模角色 → ${strongWin.candidate.modelId} (${strongWin.result.latency_ms}ms)`);
        } else {
          missing.push('建模角色');
        }
      }

      if (visionRoles.length > 0) {
        if (visionWin) {
          for (const role of visionRoles) {
            onChangeRoleModel(role, visionWin.candidate.value);
            nextResults[role] = { ...visionWin.result, selection: visionWin.candidate.value };
          }
          assigned.push(`视觉角色 → ${visionWin.candidate.modelId} (${visionWin.result.latency_ms}ms)`);
        } else {
          missing.push('视觉角色');
        }
      }

      if (Object.keys(nextResults).length > 0) {
        setRoleTestResults((prev) => ({ ...prev, ...nextResults }));
      }

      const parts: string[] = [];
      const exhaustedDetails = scheduler.getAllExhaustedDetails();
      if (assigned.length > 0) parts.push(`已实测并分配：${assigned.join('；')}`);
      if (aiReason) parts.push(`推荐说明：${aiReason}`);
      if (exhaustedDetails.length > 0) {
        parts.push(formatQuotaExhaustedHint(exhaustedDetails[0]));
      }
      if (missing.length > 0) parts.push(`${missing.join('、')}未找到通过测试的可用模型（已保持原设置）`);
      if (missing.length > 0 && exhaustedDetails.length === 0 && failureReasons.size > 0) {
        parts.push(`失败原因：${Array.from(failureReasons).slice(0, 3).join('；')}`);
      }
      if (skippedKeys.size > 0) parts.push(`已跳过 ${skippedKeys.size} 个不可用或额度受限的候选`);
      const cleaned = parts.map((p) => p.replace(/[。]+$/g, '').trim()).filter(Boolean);
      setSmartSummary({
        ok: assigned.length > 0 && missing.length === 0,
        text: cleaned.length > 0 ? `${cleaned.join('。')}。` : '没有可测试的候选模型。',
      });
    } finally {
      if (smartAbortRef.current === controller) {
        smartAbortRef.current = null;
      }
      setSmartAssigning(false);
      setSmartProgress('');
    }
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
          {allCandidates.length > 0 && !smartAssigning && (
            <button
              type="button"
              onClick={() => void handleSmartAssign()}
              title="按接口分组并行实测候选模型连通性与视觉能力（12 秒超时，同接口自动防限流）"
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
          const healthEntry = selectedId ? healthMap[selectedId] : undefined;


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
                      const primary = (cfg.model || '').trim();
                      const extras = (cfg.available_models || []).filter((m) => m && m !== primary);
                      if (extras.length === 0 && primary) {
                        return (
                          <option key={cfg.id} value={cfg.id}>
                            {cfg.name} ({primary}){classifyModel(primary).badge}{formatHealthOptionTag(healthMap[cfg.id])}
                          </option>
                        );
                      }
                      return (
                        <optgroup key={cfg.id} label={cfg.name}>
                          {primary && (
                            <option value={cfg.id}>
                              {primary}{classifyModel(primary).badge}{formatHealthOptionTag(healthMap[cfg.id])}
                            </option>
                          )}
                          {extras.slice(0, 80).map((mid) => {
                            const optKey = `${cfg.id}::${mid}`;
                            return (
                              <option key={optKey} value={optKey}>
                                {mid}{classifyModel(mid).badge}{formatHealthOptionTag(healthMap[optKey])}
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
