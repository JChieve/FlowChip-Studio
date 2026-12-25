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
  if (!result.ok && result.error === 'MODEL_RATE_LIMITED') {
    return entry;
  }
  const next = { ...loadMap(), [selectionKey]: entry };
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
