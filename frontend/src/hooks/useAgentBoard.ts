import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchRunAgents } from '../api';
import type {
  AgentBoard,
  AgentMessageEvent,
  AgentMode,
  AgentProgressEvent,
  RunStatus,
} from '../types';
import {
  applyAgentProgressEvent,
  makeBoardCacheKey,
  mergeBoardSnapshot,
  shouldSyncNewTaskMetadata,
  type BufferedProgressEvent,
} from '../utils/agentBoardState';

export interface AgentBoardEntry {
  board: AgentBoard | null;
  loading: boolean;
  error: string | null;
  loaded: boolean;
}

interface InFlightRequest {
  controller: AbortController;
  promise: Promise<AgentBoard | null>;
  projectId: string;
  runId: string;
}

interface UseAgentBoardOptions {
  apiBase: string;
  authScope: string;
  enabled: boolean;
}

export function useAgentBoard({ apiBase, authScope, enabled }: UseAgentBoardOptions) {
  const [entries, setEntries] = useState<Record<string, AgentBoardEntry>>({});
  const entriesRef = useRef<Record<string, AgentBoardEntry>>({});
  entriesRef.current = entries;

  const scopeRef = useRef({ apiBase, authScope, enabled });
  scopeRef.current = { apiBase, authScope, enabled };

  const inFlightRef = useRef<Map<string, InFlightRequest>>(new Map());
  const bufferedEventsRef = useRef<Map<string, BufferedProgressEvent[]>>(new Map());
  const queuedRefetchRef = useRef<Map<string, { projectId: string; runId: string; runStatus?: RunStatus }>>(
    new Map()
  );
  const coalesceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const runStatusByKeyRef = useRef<Map<string, RunStatus>>(new Map());

  const getKey = useCallback(
    (projectId: string, runId: string) =>
      makeBoardCacheKey(scopeRef.current.apiBase, scopeRef.current.authScope, projectId, runId),
    []
  );

  const abortAllRequests = useCallback(() => {
    const abortedKeys = Array.from(inFlightRef.current.keys());
    for (const req of inFlightRef.current.values()) {
      req.controller.abort();
    }
    inFlightRef.current.clear();
    bufferedEventsRef.current.clear();
    queuedRefetchRef.current.clear();
    for (const timer of coalesceTimersRef.current.values()) {
      clearTimeout(timer);
    }
    coalesceTimersRef.current.clear();

    if (abortedKeys.length > 0) {
      setEntries((prev) => {
        let changed = false;
        const next: Record<string, AgentBoardEntry> = { ...prev };
        for (const key of abortedKeys) {
          const entry = next[key];
          if (entry && entry.loading) {
            next[key] = { ...entry, loading: false };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, []);

  const clearAllCaches = useCallback(() => {
    abortAllRequests();
    runStatusByKeyRef.current.clear();
    entriesRef.current = {};
    setEntries({});
  }, [abortAllRequests]);

  // Clear caches automatically whenever API base or auth identity changes.
  const prevIdentityKeyRef = useRef(`${apiBase}|${authScope}`);
  useEffect(() => {
    const nextIdentityKey = `${apiBase}|${authScope}`;
    if (prevIdentityKeyRef.current !== nextIdentityKey) {
      prevIdentityKeyRef.current = nextIdentityKey;
      clearAllCaches();
    }
  }, [apiBase, authScope, clearAllCaches]);

  useEffect(() => {
    return () => {
      abortAllRequests();
    };
  }, [abortAllRequests]);

  const loadBoard = useCallback(
    (
      projectId: string,
      runId: string,
      options?: { force?: boolean; runStatus?: RunStatus; fallbackMode?: AgentMode }
    ): Promise<AgentBoard | null> => {
      if (!scopeRef.current.enabled || !projectId || !runId) {
        return Promise.resolve(null);
      }

      const key = getKey(projectId, runId);
      if (options?.runStatus) {
        runStatusByKeyRef.current.set(key, options.runStatus);
      }

      const existingEntry = entriesRef.current[key];
      if (!options?.force && existingEntry?.loaded && !existingEntry.error) {
        return Promise.resolve(existingEntry.board);
      }

      const existingInFlight = inFlightRef.current.get(key);
      if (existingInFlight) {
        if (options?.force) {
          queuedRefetchRef.current.set(key, {
            projectId,
            runId,
            runStatus: options.runStatus ?? runStatusByKeyRef.current.get(key),
          });
        }
        return existingInFlight.promise;
      }

      const pendingTimer = coalesceTimersRef.current.get(key);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        coalesceTimersRef.current.delete(key);
      }

      const controller = new AbortController();
      bufferedEventsRef.current.set(key, []);

      setEntries((prev) => ({
        ...prev,
        [key]: {
          board: prev[key]?.board ?? null,
          loading: true,
          error: null,
          loaded: prev[key]?.loaded ?? false,
        },
      }));

      const promise = (async (): Promise<AgentBoard | null> => {
        try {
          const snapshot = await fetchRunAgents(runId, controller.signal);
          if (controller.signal.aborted) return null;

          const buffered = bufferedEventsRef.current.get(key) || [];
          bufferedEventsRef.current.delete(key);
          const effectiveStatus = options?.runStatus ?? runStatusByKeyRef.current.get(key);
          const previousBoard = entriesRef.current[key]?.board ?? null;
          const merged = mergeBoardSnapshot(snapshot, buffered, runId, effectiveStatus, previousBoard);

          setEntries((prev) => ({
            ...prev,
            [key]: {
              board: merged,
              loading: false,
              error: null,
              loaded: true,
            },
          }));
          return merged;
        } catch (err) {
          if (controller.signal.aborted) return null;
          // Legacy server returning 404 for /agents should degrade gracefully to empty board.
          if (err instanceof ApiError && err.status === 404) {
            setEntries((prev) => ({
              ...prev,
              [key]: {
                board: prev[key]?.board ?? {
                  mode: options?.fallbackMode ?? 'subagents',
                  tasks: [],
                  messages: [],
                },
                loading: false,
                error: null,
                loaded: true,
              },
            }));
            return null;
          }
          const msg = err instanceof Error ? err.message : '加载协作任务板失败';
          setEntries((prev) => ({
            ...prev,
            [key]: {
              board: prev[key]?.board ?? null,
              loading: false,
              error: msg,
              loaded: prev[key]?.loaded ?? false,
            },
          }));
          return null;
        } finally {
          if (inFlightRef.current.get(key)?.controller === controller) {
            inFlightRef.current.delete(key);
          }
          bufferedEventsRef.current.delete(key);
          const queued = queuedRefetchRef.current.get(key);
          if (queued) {
            queuedRefetchRef.current.delete(key);
            if (!controller.signal.aborted) {
              void loadBoard(queued.projectId, queued.runId, {
                force: true,
                runStatus: queued.runStatus,
              });
            }
          }
        }
      })();

      inFlightRef.current.set(key, { controller, promise, projectId, runId });
      return promise;
    },
    [getKey]
  );

  const scheduleCoalescedRefresh = useCallback(
    (projectId: string, runId: string, delayMs = 260) => {
      if (!scopeRef.current.enabled || !projectId || !runId) return;
      const key = getKey(projectId, runId);
      if (coalesceTimersRef.current.has(key)) return;
      const timer = setTimeout(() => {
        coalesceTimersRef.current.delete(key);
        void loadBoard(projectId, runId, {
          force: true,
          runStatus: runStatusByKeyRef.current.get(key),
        });
      }, delayMs);
      coalesceTimersRef.current.set(key, timer);
    },
    [getKey, loadBoard]
  );

  const handleAgentProgressEvent = useCallback(
    (
      projectId: string,
      runId: string,
      ev: AgentProgressEvent,
      eventId: number,
      fallbackMode: AgentMode = 'subagents'
    ) => {
      if (!projectId || !runId) return;
      const key = getKey(projectId, runId);

      // Buffer events while a board snapshot fetch is in flight so they can be replayed in order.
      if (inFlightRef.current.has(key)) {
        const list = bufferedEventsRef.current.get(key) || [];
        list.push({ eventId, event: ev });
        bufferedEventsRef.current.set(key, list);
      }

      const runStatus = runStatusByKeyRef.current.get(key);
      const currentEntry = entriesRef.current[key];
      const needsMetadataSync = shouldSyncNewTaskMetadata(currentEntry?.board, ev, runStatus);

      setEntries((prev) => {
        const existing = prev[key];
        const baseBoard: AgentBoard = existing?.board ?? {
          mode: fallbackMode,
          tasks: [],
          messages: [],
        };
        const nextBoard = applyAgentProgressEvent(baseBoard, ev, runId, runStatus);
        if (existing && nextBoard === existing.board) {
          return prev;
        }
        return {
          ...prev,
          [key]: {
            board: nextBoard,
            loading: existing?.loading ?? false,
            error: existing?.error ?? null,
            loaded: existing?.loaded ?? false,
          },
        };
      });

      if (needsMetadataSync) {
        scheduleCoalescedRefresh(projectId, runId, 320);
      }
    },
    [getKey, scheduleCoalescedRefresh]
  );

  const handleAgentMessageEvent = useCallback(
    (projectId: string, runId: string, _ev: AgentMessageEvent, _eventId: number) => {
      if (!projectId || !runId) return;
      // SSE agent.message carries only sender/recipient/message_id; coalesce board refreshes to load body.
      scheduleCoalescedRefresh(projectId, runId, 240);
    },
    [scheduleCoalescedRefresh]
  );

  const handleRunStatusSync = useCallback(
    (projectId: string, runId: string, status: RunStatus) => {
      if (!projectId || !runId) return;
      const key = getKey(projectId, runId);
      runStatusByKeyRef.current.set(key, status);
      if (
        status === 'awaiting_confirmation' ||
        status === 'completed' ||
        status === 'failed' ||
        status === 'rejected' ||
        status === 'needs_input' ||
        status === 'cancelled'
      ) {
        void loadBoard(projectId, runId, { force: true, runStatus: status });
      }
    },
    [getKey, loadBoard]
  );

  const getBoardEntry = useCallback(
    (projectId: string | null, runId: string | null): AgentBoardEntry | null => {
      if (!projectId || !runId) return null;
      const key = makeBoardCacheKey(apiBase, authScope, projectId, runId);
      return entries[key] ?? null;
    },
    [apiBase, authScope, entries]
  );

  return {
    getBoardEntry,
    loadBoard,
    handleAgentProgressEvent,
    handleAgentMessageEvent,
    handleRunStatusSync,
    abortAllRequests,
    clearAllCaches,
  };
}
