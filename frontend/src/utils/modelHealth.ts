import type { ModelTestResult } from '../types';

export type ModelHealthStatus = 'ok' | 'timeout' | 'error';

export interface ModelHealthEntry {
  status: ModelHealthStatus;
  latencyMs?: number;
  error?: string;
  detail?: string;
  vision?: boolean;
  checkedAt: number;
}

export type ModelHealthMap = Record<string, ModelHealthEntry>;

const HEALTH_STORAGE_KEY = 'flowchip_model_health_v1';
const INTERVAL_STORAGE_KEY = 'flowchip_model_health_interval_min';
const MAX_ENTRIES = 200;

export const ALLOWED_HEALTH_INTERVALS = [0, 15, 30, 60] as const;

let cachedMap: ModelHealthMap | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

function loadMap(): ModelHealthMap {
  if (cachedMap) return cachedMap;
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(HEALTH_STORAGE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        cachedMap = parsed as ModelHealthMap;
        return cachedMap;
      }
    }
  } catch {
    // ignore corrupted storage
  }
  cachedMap = {};
  return cachedMap;
}

function saveMap(map: ModelHealthMap): void {
  const entries = Object.entries(map);
  if (entries.length > MAX_ENTRIES) {
    entries.sort((a, b) => (b[1]?.checkedAt || 0) - (a[1]?.checkedAt || 0));
    map = Object.fromEntries(entries.slice(0, MAX_ENTRIES));
  }
  cachedMap = map;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(HEALTH_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage quota errors
  }
  notify();
}

export function isTimeoutError(error?: string, detail?: string): boolean {
  const combined = `${error || ''} ${detail || ''}`.toLowerCase();
  return (
    combined.includes('model_timeout') ||
    combined.includes('timeout') ||
    combined.includes('timed out') ||
    combined.includes('超时') ||
    combined.includes('524') ||
    combined.includes('504')
  );
}

export function isQuotaExhaustedError(error?: string, detail?: string): boolean {
  const combined = `${error || ''} ${detail || ''}`.toLowerCase();
  return (
    error === 'MODEL_INSUFFICIENT_BALANCE' ||
    combined.includes('model_insufficient_balance') ||
    combined.includes('weekly usage limit') ||
    combined.includes('monthly usage limit') ||
    combined.includes('daily usage limit') ||
    combined.includes('usage limit for your plan') ||
    combined.includes('insufficient_quota') ||
    combined.includes('exceeded your current quota') ||
    combined.includes('quota exceeded') ||
    combined.includes('credit balance') ||
    combined.includes('balance is insufficient') ||
    combined.includes('额度已用尽') ||
    combined.includes('余额不足')
  );
}

export function isAnthropicProtocolMismatchError(error?: string, detail?: string): boolean {
  const combined = `${error || ''} ${detail || ''}`.toLowerCase();
  return (
    combined.includes('anthropic messages') ||
    combined.includes('/provider/v1/messages') ||
    combined.includes('must be called via') && combined.includes('/messages')
  );
}

export function isNotInPlanError(error?: string, detail?: string): boolean {
  const combined = `${error || ''} ${detail || ''}`.toLowerCase();
  return combined.includes('model_not_in_plan') || combined.includes('not in plan');
}

export function isTransientRateLimitError(error?: string, detail?: string): boolean {
  if (isQuotaExhaustedError(error, detail)) return false;
  const combined = `${error || ''} ${detail || ''}`.toLowerCase();
  return (
    error === 'MODEL_RATE_LIMITED' ||
    combined.includes('model_rate_limited') ||
    combined.includes('rate limit') ||
    combined.includes('too many requests') ||
    combined.includes('error code: 429')
  );
}

export function formatQuotaExhaustedHint(detail?: string): string {
  const text = detail || '';
  const isoMatch = text.match(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\b/);
  if (isoMatch) {
    const dt = new Date(isoMatch[1]);
    if (!Number.isNaN(dt.getTime())) {
      const pad = (n: number) => String(n).padStart(2, '0');
      const localStr = `${dt.getFullYear()}/${pad(dt.getMonth() + 1)}/${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
      return `当前接口套餐额度已用尽（将于 ${localStr} 重置），请等待重置、升级套餐或切换其他接口`;
    }
  }
  return '当前接口套餐额度已用尽，请升级套餐、开启按量计费或切换其他可用接口';
}

export function formatProbeFailureReason(error?: string, detail?: string): string {
  if (error === 'MODEL_INSUFFICIENT_BALANCE') {
    return '模型接口余额不足或欠费 (402)';
  }
  if (isQuotaExhaustedError(error, detail)) {
    return formatQuotaExhaustedHint(detail);
  }
  const combined = `${error || ''} ${detail || ''}`.toLowerCase();
  if (combined.includes('model_not_in_plan') || combined.includes('not in plan')) {
    return '部分模型不在当前套餐权限内 (403)';
  }
  if (combined.includes('anthropic messages') || combined.includes('/messages')) {
    return '部分模型（如 Claude）需使用 Anthropic 接口协议 (400)';
  }
  if (isTransientRateLimitError(error, detail)) {
    return '触发接口并发限流 (429)';
  }
  if (isTimeoutError(error, detail)) {
    return '请求超时';
  }
  if (combined.includes('connection error') || error === 'MODEL_CONNECTION_ERROR') {
    return '网络连接失败';
  }
  if (error === 'MODEL_AUTH_FAILED') {
    return '接口鉴权失败或无权访问 (401/403)';
  }
  return detail || error || '请求异常';
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Per-config probe scheduler:
 * - Different configIds run in parallel (independent rate-limit buckets).
 * - Same configId runs serially with spacing to avoid 429 bursts.
 * - Transient 429 auto-retries once with backoff and widens spacing for that configId.
 * - Account-level quota exhaustion immediately trips a per-config circuit breaker so
 *   remaining models on the same exhausted config short-circuit without wasted calls.
 */
export class PerConfigProbeScheduler {
  private readonly activeCount = new Map<string, number>();
  private readonly waiters = new Map<string, Array<() => void>>();
  private readonly maxConcurrency = new Map<string, number>();
  private readonly lastEndAt = new Map<string, number>();
  private readonly spacingMs = new Map<string, number>();
  private readonly exhaustedConfigs = new Map<string, string>();
  private readonly anthropicMismatchConfigs = new Map<string, string>();
  private readonly defaultSpacingMs: number;
  private readonly retryBackoffMs: number;
  private readonly defaultMaxConcurrency: number;

  constructor(options?: {
    defaultSpacingMs?: number;
    retryBackoffMs?: number;
    maxConcurrencyPerConfig?: number;
  }) {
    this.defaultSpacingMs = options?.defaultSpacingMs ?? 250;
    this.retryBackoffMs = options?.retryBackoffMs ?? 1200;
    this.defaultMaxConcurrency = Math.max(1, options?.maxConcurrencyPerConfig ?? 1);
  }

  private async acquireSlot(configId: string): Promise<void> {
    const limit = this.maxConcurrency.get(configId) ?? this.defaultMaxConcurrency;
    const active = this.activeCount.get(configId) ?? 0;
    if (active < limit) {
      this.activeCount.set(configId, active + 1);
      return;
    }
    await new Promise<void>((resolve) => {
      const q = this.waiters.get(configId) ?? [];
      q.push(resolve);
      this.waiters.set(configId, q);
    });
    this.activeCount.set(configId, (this.activeCount.get(configId) ?? 0) + 1);
  }

  private releaseSlot(configId: string): void {
    const nextActive = Math.max(0, (this.activeCount.get(configId) ?? 1) - 1);
    this.activeCount.set(configId, nextActive);
    const limit = this.maxConcurrency.get(configId) ?? this.defaultMaxConcurrency;
    if (nextActive < limit) {
      const q = this.waiters.get(configId);
      const next = q?.shift();
      if (next) next();
    }
  }

  getExhaustedDetail(configId: string): string | undefined {
    return this.exhaustedConfigs.get(configId);
  }

  getAllExhaustedDetails(): string[] {
    return Array.from(new Set(this.exhaustedConfigs.values()));
  }

  hasAnthropicMismatch(configId: string): boolean {
    return this.anthropicMismatchConfigs.has(configId);
  }

  async run(
    configId: string,
    fn: () => Promise<ModelTestResult>,
    signal?: AbortSignal,
    modelId?: string
  ): Promise<ModelTestResult> {
    const isClaudeModel = Boolean(modelId && /claude/i.test(modelId));
    const priorExhausted = this.exhaustedConfigs.get(configId);
    if (priorExhausted !== undefined) {
      return {
        ok: false,
        error: 'MODEL_RATE_LIMITED',
        detail: priorExhausted,
      };
    }
    if (isClaudeModel) {
      const mismatchDetail = this.anthropicMismatchConfigs.get(configId);
      if (mismatchDetail !== undefined) {
        return {
          ok: false,
          error: 'MODEL_BAD_REQUEST',
          detail: mismatchDetail,
        };
      }
    }

    await this.acquireSlot(configId);
    try {
      if (signal?.aborted) {
        return { ok: false, error: 'ABORTED' };
      }
      const exhaustedNow = this.exhaustedConfigs.get(configId);
      if (exhaustedNow !== undefined) {
        return {
          ok: false,
          error: 'MODEL_RATE_LIMITED',
          detail: exhaustedNow,
        };
      }
      if (isClaudeModel) {
        const mismatchNow = this.anthropicMismatchConfigs.get(configId);
        if (mismatchNow !== undefined) {
          return {
            ok: false,
            error: 'MODEL_BAD_REQUEST',
            detail: mismatchNow,
          };
        }
      }

      const lastEnd = this.lastEndAt.get(configId);
      const spacing = this.spacingMs.get(configId) ?? this.defaultSpacingMs;
      if (lastEnd !== undefined) {
        const waitMs = spacing - (Date.now() - lastEnd);
        if (waitMs > 0) {
          await sleepAbortable(waitMs, signal);
          if (signal?.aborted) return { ok: false, error: 'ABORTED' };
        }
      }

      let res = await fn();
      this.lastEndAt.set(configId, Date.now());

      if (!res.ok && isQuotaExhaustedError(res.error, res.detail)) {
        this.exhaustedConfigs.set(configId, res.detail || res.error || 'Quota exhausted');
        return res;
      }
      if (!res.ok && isClaudeModel && isAnthropicProtocolMismatchError(res.error, res.detail)) {
        this.anthropicMismatchConfigs.set(
          configId,
          res.detail || 'Claude models require Anthropic Messages API (/messages)'
        );
        return res;
      }

      if (!res.ok && isTransientRateLimitError(res.error, res.detail) && !signal?.aborted) {
        // Auto-throttle this config down to serial + wider spacing on transient 429.
        this.maxConcurrency.set(configId, 1);
        this.spacingMs.set(configId, Math.max(spacing * 2, 800));
        await sleepAbortable(this.retryBackoffMs, signal);
        if (signal?.aborted) return { ok: false, error: 'ABORTED' };
        res = await fn();
        this.lastEndAt.set(configId, Date.now());
        if (!res.ok && isQuotaExhaustedError(res.error, res.detail)) {
          this.exhaustedConfigs.set(configId, res.detail || res.error || 'Quota exhausted');
        }
      }

      return res;
    } finally {
      this.releaseSlot(configId);
    }
  }
}

export function healthStorageKey(selectionKey: string, vision = false): string {
  if (!selectionKey) return '';
  return vision && !selectionKey.endsWith('::vision') ? `${selectionKey}::vision` : selectionKey;
}

export function getModelHealthEntry(
  map: ModelHealthMap,
  selectionKey?: string | null,
  vision = false
): ModelHealthEntry | undefined {
  if (!selectionKey) return undefined;
  if (vision) {
    return map[healthStorageKey(selectionKey, true)] ?? map[selectionKey];
  }
  return map[selectionKey];
}

export function evictConfigHealth(configId: string): void {
  if (!configId) return;
  const current = loadMap();
  let changed = false;
  const next: ModelHealthMap = {};
  const prefix = `${configId}::`;
  for (const [k, v] of Object.entries(current)) {
    if (k === configId || k.startsWith(prefix)) {
      changed = true;
      continue;
    }
    next[k] = v;
  }
  if (changed) {
    saveMap(next);
  }
}

export function recordModelHealth(
  selectionKey: string,
  result: ModelTestResult,
  vision = false
): ModelHealthEntry {
  const entry: ModelHealthEntry = result.ok
    ? {
        status: 'ok',
        latencyMs: result.latency_ms,
        vision,
        checkedAt: Date.now(),
      }
    : {
        status: isTimeoutError(result.error, result.detail) ? 'timeout' : 'error',
        error: result.error,
        detail: result.detail,
        vision,
        checkedAt: Date.now(),
      };
  // Never poison persistent health cache with transient HTTP 429 rate-limit bursts.
  if (!result.ok && isTransientRateLimitError(result.error, result.detail)) {
    return entry;
  }
  const storageKey = healthStorageKey(selectionKey, vision);
  const next = { ...loadMap(), [storageKey]: entry };
  saveMap(next);
  return entry;
}

export function getModelHealthSnapshot(): ModelHealthMap {
  return loadMap();
}

export function mergeModelHealthSnapshot(incoming: ModelHealthMap): void {
  if (!incoming || typeof incoming !== 'object') return;
  const current = loadMap();
  let changed = false;
  const next: ModelHealthMap = { ...current };
  for (const [key, entry] of Object.entries(incoming)) {
    if (!entry || !entry.status) continue;
    const prev = next[key];
    if (!prev || (entry.checkedAt || 0) > (prev.checkedAt || 0)) {
      next[key] = entry;
      changed = true;
    }
  }
  if (changed) {
    saveMap(next);
  }
}

export function getHealthIntervalMin(): number {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(INTERVAL_STORAGE_KEY) : null;
    if (raw !== null) {
      const n = Number(raw);
      if ((ALLOWED_HEALTH_INTERVALS as readonly number[]).includes(n)) return n;
    }
  } catch {
    // ignore
  }
  return 30;
}

export function setHealthIntervalMin(minutes: number): void {
  const valid = (ALLOWED_HEALTH_INTERVALS as readonly number[]).includes(minutes) ? minutes : 30;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(INTERVAL_STORAGE_KEY, String(valid));
    }
  } catch {
    // ignore
  }
  notify();
}

export function subscribeModelHealth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function formatHealthOptionTag(entry?: ModelHealthEntry): string {
  if (!entry) return '';
  if (entry.status === 'ok') {
    const sec = typeof entry.latencyMs === 'number' ? `${(entry.latencyMs / 1000).toFixed(1)}s` : '';
    return sec ? ` · ✅${sec}` : ' · ✅正常';
  }
  if (entry.status === 'timeout') return ' · ⏱超时';
  if (isNotInPlanError(entry.error, entry.detail)) return ' · 🚫无权限';
  if (isAnthropicProtocolMismatchError(entry.error, entry.detail)) return ' · ⚠协议不匹配';
  if (isQuotaExhaustedError(entry.error, entry.detail)) return ' · ⚠额度耗尽';
  return ' · ❌异常';
}

export function formatRelativeTime(ts?: number): string {
  if (!ts) return '尚未检测';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  return `${hrs} 小时前`;
}
