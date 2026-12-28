import { recommendRoleModels, testModelConfig } from '../api';
import type { AgentRole, ModelConfigPublic, ModelTestResult } from '../types';
import {
  evictConfigHealth,
  formatProbeFailureReason,
  formatQuotaExhaustedHint,
  getModelHealthEntry,
  getModelHealthSnapshot,
  healthStorageKey,
  PerConfigProbeScheduler,
  recordModelHealth,
} from './modelHealth';
import { classifyModel, type ModelProfile } from './modelSelection';

export interface SmartAssignSummary {
  ok: boolean;
  text: string;
}

export interface SmartAssignState {
  running: boolean;
  progress: string;
  summary: SmartAssignSummary | null;
  roleResults: Partial<Record<AgentRole, ModelTestResult & { selection: string }>>;
}

export interface BatchProbeState {
  running: boolean;
  progress: string;
  summary: SmartAssignSummary | null;
}

type Candidate = {
  value: string;
  configId: string;
  provider: string;
  modelOverride?: string;
  modelId: string;
  profile: ModelProfile;
  isDefaultCfg: boolean;
};

const deletedConfigIds = new Set<string>();
const smartListeners = new Set<() => void>();
let smartController: AbortController | null = null;
let smartState: SmartAssignState = {
  running: false,
  progress: '',
  summary: null,
  roleResults: {},
};

function emitSmart() {
  for (const fn of smartListeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getSmartAssignState(): SmartAssignState {
  return smartState;
}

export function subscribeSmartAssign(listener: () => void): () => void {
  smartListeners.add(listener);
  return () => {
    smartListeners.delete(listener);
  };
}

export function clearSmartRoleResult(role: AgentRole): void {
  if (!smartState.roleResults[role]) return;
  const next = { ...smartState.roleResults };
  delete next[role];
  smartState = { ...smartState, roleResults: next };
  emitSmart();
}

export function cancelSmartAssign(): void {
  smartController?.abort();
  smartController = null;
  smartState = {
    ...smartState,
    running: false,
    progress: '',
    summary: { ok: false, text: '已取消智能推荐实测。' },
  };
  emitSmart();
}

const NON_ENGINEERING_MODEL_RE =
  /(?:^|[-_/.:])(legal|law|medical|finance|roleplay|translate|translation|tts|asr|whisper|embed|embedding|rerank|moderation|guard)(?:$|[-_/.:\d])/i;

export async function startBackgroundSmartAssign(params: {
  orderedRoles: AgentRole[];
  modelConfigs: ModelConfigPublic[];
  onChangeRoleModel: (role: AgentRole, configId: string | null) => void;
  onToast?: (msg: string) => void;
}): Promise<void> {
  const { orderedRoles, modelConfigs, onChangeRoleModel, onToast } = params;
  if (smartState.running) return;

  const allCandidates: Candidate[] = modelConfigs.flatMap((cfg) => {
    const items: Candidate[] = [];
    const primary = (cfg.model || '').trim();
    if (primary && !NON_ENGINEERING_MODEL_RE.test(primary)) {
      items.push({
        value: cfg.id,
        configId: cfg.id,
        provider: cfg.provider,
        modelId: primary,
        profile: classifyModel(primary),
        isDefaultCfg: cfg.is_default,
      });
    }
    for (const mid of cfg.available_models || []) {
      if (mid && mid !== primary && !NON_ENGINEERING_MODEL_RE.test(mid)) {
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
  if (allCandidates.length === 0) return;

  smartController?.abort();
  const controller = new AbortController();
  smartController = controller;
  smartState = {
    ...smartState,
    running: true,
    progress: '正在分析所有已配置接口的可用模型…',
    summary: null,
  };
  emitSmart();

  const healthMap = getModelHealthSnapshot();
  const byValue = new Map(allCandidates.map((c) => [c.value, c]));
  let aiReason = '';
  let aiFast: Candidate[] = [];
  let aiStrong: Candidate[] = [];
  let aiVision: Candidate[] = [];

  // Build a balanced candidate slice (<= 80) for the AI advisor:
  // 1) All known-healthy models across ALL configs come first;
  // 2) Remaining slots are filled round-robin across configs (skipping recently failed/rate-limited)
  //    so one large exhausted relay (e.g. 100+ models) can never crowd out other configs.
  const buildAdvisorCandidates = (limit = 80): Candidate[] => {
    const picked: Candidate[] = [];
    const seen = new Set<string>();
    const nowMs = Date.now();
    const pushIfNew = (c: Candidate) => {
      if (picked.length >= limit || seen.has(c.value)) return;
      seen.add(c.value);
      picked.push(c);
    };
    // Tier 1: known-healthy across all configs (fastest first)
    const healthy = allCandidates
      .filter((c) => getModelHealthEntry(healthMap, c.value, false)?.status === 'ok')
      .sort((a, b) => {
        const la = getModelHealthEntry(healthMap, a.value, false)?.latencyMs ?? 99999;
        const lb = getModelHealthEntry(healthMap, b.value, false)?.latencyMs ?? 99999;
        return la - lb;
      });
    for (const c of healthy) pushIfNew(c);

    // Tier 2: round-robin unknown/untested candidates across configs
    const bucketsByCfg = new Map<string, Candidate[]>();
    for (const c of allCandidates) {
      if (seen.has(c.value)) continue;
      const h = getModelHealthEntry(healthMap, c.value, false);
      if (h && h.status !== 'ok' && nowMs - h.checkedAt < 10 * 60 * 1000) continue;
      const arr = bucketsByCfg.get(c.configId) || [];
      arr.push(c);
      bucketsByCfg.set(c.configId, arr);
    }
    const buckets = Array.from(bucketsByCfg.values());
    let roundIdx = 0;
    while (picked.length < limit && buckets.length > 0) {
      let progressed = false;
      for (const b of buckets) {
        if (roundIdx < b.length) {
          pushIfNew(b[roundIdx]);
          progressed = true;
          if (picked.length >= limit) break;
        }
      }
      if (!progressed) break;
      roundIdx += 1;
    }
    // Tier 3: fallback to remaining candidates if still under limit
    for (const c of allCandidates) {
      if (picked.length >= limit) break;
      pushIfNew(c);
    }
    return picked;
  };

  try {
    const advisorSlice = buildAdvisorCandidates(80);
    const rec = await recommendRoleModels(
      {
        roles: orderedRoles,
        candidates: advisorSlice.map((c) => {
          const h = getModelHealthEntry(healthMap, c.value, false);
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

  smartState = { ...smartState, progress: '正在跨接口实测候选模型连通性与响应速度…' };
  emitSmart();

  // Dedupe with strict health tiering + per-config fairness cap so an exhausted/broken
  // config can never monopolize the queue ahead of known-healthy or untested configs.
  const dedupe = (list: Candidate[], vision = false, limit = 8): Candidate[] => {
    const seen = new Set<string>();
    const knownHealthy: Candidate[] = [];
    const textHealthyForVision: Candidate[] = [];
    const unknown: Candidate[] = [];
    const recentlyRateLimited: Candidate[] = [];
    const recentlyBad: Candidate[] = [];
    const nowMs = Date.now();
    for (const c of list) {
      if (seen.has(c.value)) continue;
      seen.add(c.value);
      const hExact = vision ? healthMap[healthStorageKey(c.value, true)] : healthMap[c.value];
      const hText = vision ? healthMap[c.value] : hExact;
      if (hExact?.status === 'ok') {
        knownHealthy.push(c);
      } else if (vision && !hExact && hText?.status === 'ok') {
        // Vision not probed yet, but text endpoint is already proven healthy
        textHealthyForVision.push(c);
      } else if (hExact && nowMs - hExact.checkedAt < 10 * 60 * 1000) {
        if (hExact.error === 'MODEL_RATE_LIMITED') {
          recentlyRateLimited.push(c);
        } else {
          recentlyBad.push(c);
        }
      } else {
        unknown.push(c);
      }
    }
    const result: Candidate[] = [];
    const perCfgCount = new Map<string, number>();
    const maxPerCfg = modelConfigs.length > 1 ? Math.max(3, Math.ceil(limit / 2)) : limit;
    const appendFair = (bucket: Candidate[], enforceCap: boolean) => {
      for (const c of bucket) {
        if (result.length >= limit) break;
        const used = perCfgCount.get(c.configId) || 0;
        if (enforceCap && used >= maxPerCfg) continue;
        result.push(c);
        perCfgCount.set(c.configId, used + 1);
      }
    };
    appendFair(knownHealthy, true);
    appendFair(textHealthyForVision, true);
    appendFair(unknown, true);
    appendFair(recentlyRateLimited, true);
    appendFair(recentlyBad, true);
    // Second pass without per-config cap if we still have open slots
    if (result.length < limit) {
      const inResult = new Set(result.map((c) => c.value));
      for (const c of [...knownHealthy, ...textHealthyForVision, ...unknown, ...recentlyRateLimited, ...recentlyBad]) {
        if (result.length >= limit) break;
        if (!inResult.has(c.value)) {
          result.push(c);
          inResult.add(c.value);
        }
      }
    }
    return result;
  };

  const fastRoles = orderedRoles.filter((r) => r === 'review' || r === 'audit' || r === 'analysis');
  const strongRoles = orderedRoles.filter((r) => r === 'main' || r === 'cad' || r === 'simulation');
  const visionRoles = orderedRoles.filter((r) => r === 'cad_vision' || r === 'comsol_vision');

  const fastQueue = fastRoles.length > 0
    ? dedupe([
        ...aiFast.filter((c) => !c.profile.isExpensive),
        ...allCandidates.filter((c) => c.profile.isFast && !c.profile.isExpensive && c.isDefaultCfg),
        ...allCandidates.filter((c) => c.profile.isFast && !c.profile.isExpensive && !c.isDefaultCfg),
        ...allCandidates.filter((c) => !c.profile.isExpensive && !c.profile.isStrong),
        ...allCandidates.filter((c) => !c.profile.isExpensive),
        ...aiFast,
        ...allCandidates,
      ], false, 8)
    : [];

  // Cost-first for strong roles: prefer affordable strong/workhorse models (flash/plus/turbo/non-expensive)
  // over high-cost flagship or heavy-thinking models; keep expensive models strictly as last-resort fallback.
  const strongQueue = strongRoles.length > 0
    ? dedupe([
        ...aiStrong.filter((c) => !c.profile.isExpensive),
        ...allCandidates.filter((c) => c.profile.isStrong && !c.profile.isExpensive && c.isDefaultCfg),
        ...allCandidates.filter((c) => c.profile.isStrong && !c.profile.isExpensive && !c.isDefaultCfg),
        ...allCandidates.filter((c) => c.profile.isFast && !c.profile.isExpensive && c.isDefaultCfg),
        ...allCandidates.filter((c) => c.profile.isFast && !c.profile.isExpensive && !c.isDefaultCfg),
        ...allCandidates.filter((c) => !c.profile.isExpensive),
        ...aiStrong,
        ...allCandidates.filter((c) => c.profile.isStrong && !c.profile.isHeavyThinking),
        ...allCandidates,
      ], false, 8)
    : [];

  const visionQueue = visionRoles.length > 0
    ? dedupe([
        ...aiVision.filter((c) => !c.profile.isExpensive),
        ...allCandidates.filter((c) => c.profile.isVision && c.profile.isFast && !c.profile.isExpensive && c.isDefaultCfg),
        ...allCandidates.filter((c) => c.profile.isVision && c.profile.isFast && !c.profile.isExpensive),
        ...allCandidates.filter((c) => c.profile.isVision && !c.profile.isExpensive),
        ...aiVision,
        ...allCandidates.filter((c) => c.profile.isVision),
      ], true, 8)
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
    const cachedHealth = getModelHealthEntry(healthMap, c.value, vision);
    if (
      cachedHealth &&
      cachedHealth.status === 'ok' &&
      (!vision || Boolean(cachedHealth.vision)) &&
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
        smartState = {
          ...smartState,
          progress: `正在实测 ${c.modelId}${vision ? '（视觉）' : ''}（已测 ${testedCount} 项）…`,
        };
        emitSmart();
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
      if (scheduler.getExhaustedDetail(c.configId) !== undefined) {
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
      if (lat <= fastEnoughMs) {
        const bestLat = best ? (best.result.latency_ms ?? 99999) : 99999;
        const bestWasSlow = best !== null && bestLat > fastEnoughMs;
        if (!best || bestWasSlow || (preferQualityOrder ? idx < best.rank : lat < bestLat)) {
          best = { candidate: c, result: res, rank: idx };
        }
        break;
      }
      if (!best || lat < (best.result.latency_ms ?? 99999)) {
        best = { candidate: c, result: res, rank: idx };
      }
      if (idx >= 2) break;
    }
    return best ? { candidate: best.candidate, result: best.result } : null;
  };

  try {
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
      if (fastWin && !deletedConfigIds.has(fastWin.candidate.configId)) {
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
      if (strongWin && !deletedConfigIds.has(strongWin.candidate.configId)) {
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
      if (visionWin && !deletedConfigIds.has(visionWin.candidate.configId)) {
        for (const role of visionRoles) {
          onChangeRoleModel(role, visionWin.candidate.value);
          nextResults[role] = { ...visionWin.result, selection: visionWin.candidate.value };
        }
        assigned.push(`视觉角色 → ${visionWin.candidate.modelId} (${visionWin.result.latency_ms}ms)`);
      } else {
        missing.push('视觉角色');
      }
    }

    const parts: string[] = [];
    const exhaustedDetails = scheduler.getAllExhaustedDetails();
    if (assigned.length > 0) parts.push(`已实测并分配：${assigned.join('；')}`);
    if (aiReason) parts.push(`推荐说明：${aiReason}`);
    if (exhaustedDetails.length > 0) parts.push(formatQuotaExhaustedHint(exhaustedDetails[0]));
    if (missing.length > 0) parts.push(`${missing.join('、')}未找到通过测试的可用模型（已保持原设置）`);
    if (missing.length > 0 && exhaustedDetails.length === 0 && failureReasons.size > 0) {
      parts.push(`失败原因：${Array.from(failureReasons).slice(0, 3).join('；')}`);
    }
    if (skippedKeys.size > 0) parts.push(`已跳过 ${skippedKeys.size} 个不可用或额度受限的候选`);
    const cleaned = parts.map((p) => p.replace(/[。]+$/g, '').trim()).filter(Boolean);
    const summary: SmartAssignSummary = {
      ok: assigned.length > 0 && missing.length === 0,
      text: cleaned.length > 0 ? `${cleaned.join('。')}。` : '没有可测试的候选模型。',
    };
    smartState = {
      running: false,
      progress: '',
      summary,
      roleResults: { ...smartState.roleResults, ...nextResults },
    };
    emitSmart();
    if (onToast) {
      onToast(assigned.length > 0 ? `一键智能推荐已完成（${assigned.length} 类角色已更新）` : '一键智能推荐完成：暂未找到可用模型');
    }
  } finally {
    if (smartController === controller) {
      smartController = null;
      if (smartState.running) {
        smartState = { ...smartState, running: false, progress: '' };
        emitSmart();
      }
    }
  }
}

/* ---------- Per-config Background Batch Model Probe ---------- */

const batchListeners = new Set<() => void>();
const batchControllers = new Map<string, AbortController>();
const batchStates = new Map<string, BatchProbeState>();

const IDLE_BATCH: BatchProbeState = { running: false, progress: '', summary: null };

function emitBatch() {
  for (const fn of batchListeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function getBatchProbeState(configId?: string | null): BatchProbeState {
  if (!configId) return IDLE_BATCH;
  return batchStates.get(configId) ?? IDLE_BATCH;
}

export function subscribeBatchProbe(listener: () => void): () => void {
  batchListeners.add(listener);
  return () => {
    batchListeners.delete(listener);
  };
}

export function cancelBatchProbe(configId: string): void {
  batchControllers.get(configId)?.abort();
  batchControllers.delete(configId);
  batchStates.set(configId, {
    running: false,
    progress: '',
    summary: { ok: false, text: '已停止批量检测。' },
  });
  emitBatch();
}

export function evictBatchProbe(configId: string): void {
  if (!configId) return;
  deletedConfigIds.add(configId);
  batchControllers.get(configId)?.abort();
  batchControllers.delete(configId);
  batchStates.delete(configId);
  evictConfigHealth(configId);
  emitBatch();
}

export async function startBackgroundBatchProbe(params: {
  configId: string;
  configName: string;
  models: string[];
  onToast?: (msg: string) => void;
}): Promise<void> {
  const { configId, configName, models, onToast } = params;
  if (!configId || models.length === 0) return;
  if (batchStates.get(configId)?.running) return;

  batchControllers.get(configId)?.abort();
  const controller = new AbortController();
  batchControllers.set(configId, controller);
  batchStates.set(configId, {
    running: true,
    progress: `正在准备检测 ${models.length} 个模型…`,
    summary: null,
  });
  emitBatch();

  const scheduler = new PerConfigProbeScheduler({
    defaultSpacingMs: 180,
    retryBackoffMs: 1000,
    maxConcurrencyPerConfig: 2,
  });
  let done = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  try {
    await Promise.all(
      models.map(async (mid) => {
        if (controller.signal.aborted) return;
        if (scheduler.getExhaustedDetail(configId) !== undefined) {
          skipped += 1;
          return;
        }
        const selKey = `${configId}::${mid}`;
        const res = await scheduler.run(
          configId,
          async () => {
            batchStates.set(configId, {
              running: true,
              progress: `正在检测 ${mid} (${done + 1}/${models.length} · 可用 ${passed})…`,
              summary: null,
            });
            emitBatch();
            try {
              return await testModelConfig(configId, {
                model: mid,
                vision: false,
                timeout: 8,
                signal: controller.signal,
              });
            } catch (err) {
              return {
                ok: false,
                error: err instanceof Error ? err.message : 'MODEL_TIMEOUT',
              };
            }
          },
          controller.signal,
          mid
        );
        if (controller.signal.aborted) return;
        recordModelHealth(selKey, res, false);
        done += 1;
        if (res.ok) passed += 1;
        else failed += 1;
        batchStates.set(configId, {
          running: true,
          progress: `已检测 ${done}/${models.length} · 可用 ${passed}…`,
          summary: null,
        });
        emitBatch();
      })
    );
    if (!controller.signal.aborted) {
      const exhausted = scheduler.getExhaustedDetail(configId);
      const parts = [`检测完成：已测 ${done}/${models.length} 项，${passed} 个可用，${failed} 个不可用`];
      if (skipped > 0) parts.push(`因接口额度耗尽，已跳过剩余 ${skipped} 项`);
      if (exhausted) parts.push(formatQuotaExhaustedHint(exhausted));
      else if (scheduler.hasAnthropicMismatch(configId)) {
        parts.push('已自动跳过同接口不兼容 OpenAI 协议的 Claude 模型');
      }
      const cleaned = parts.map((p) => p.replace(/[。]+$/g, '').trim()).filter(Boolean);
      batchStates.set(configId, {
        running: false,
        progress: '',
        summary: { ok: passed > 0 && !exhausted, text: `${cleaned.join('。')}。` },
      });
      emitBatch();
      onToast?.(`「${configName}」批量检测完成：${passed}/${models.length} 个模型可用`);
    }
  } finally {
    if (batchControllers.get(configId) === controller) {
      batchControllers.delete(configId);
      const cur = batchStates.get(configId);
      if (cur?.running) {
        batchStates.set(configId, { ...cur, running: false, progress: '' });
        emitBatch();
      }
    }
  }
}
