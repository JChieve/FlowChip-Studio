import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchModelHealth, testModelConfig } from '../api';
import type { AgentModels, ModelConfigPublic } from '../types';
import { parseModelSelection } from '../utils/modelSelection';
import {
  getHealthIntervalMin,
  mergeModelHealthSnapshot,
  PerConfigProbeScheduler,
  recordModelHealth,
  subscribeModelHealth,
} from '../utils/modelHealth';

export interface UseModelHealthMonitorOptions {
  enabled: boolean;
  isBusy: boolean;
  modelConfigs: ModelConfigPublic[];
  agentModels: AgentModels;
}

type SweepTarget = {
  selection: string;
  configId: string;
  modelOverride?: string;
  vision: boolean;
};

function collectActiveTargets(
  modelConfigs: ModelConfigPublic[],
  agentModels: AgentModels
): SweepTarget[] {
  const validIds = new Set(modelConfigs.map((c) => c.id));
  const seen = new Set<string>();
  const targets: SweepTarget[] = [];

  const addTarget = (sel: string, vision: boolean) => {
    const { configId, modelOverride } = parseModelSelection(sel);
    if (!configId || !validIds.has(configId)) return;
    const dedupeKey = `${sel}|${vision ? 'v' : 't'}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    targets.push({ selection: sel, configId, modelOverride, vision });
  };

  const defaultCfg = modelConfigs.find((c) => c.is_default) || modelConfigs[0];
  if (defaultCfg) {
    const primary = (defaultCfg.model || '').trim();
    const defaultSel = primary
      ? defaultCfg.id
      : defaultCfg.available_models?.[0]
      ? `${defaultCfg.id}::${defaultCfg.available_models[0]}`
      : '';
    if (defaultSel) addTarget(defaultSel, false);
  }

  for (const [role, sel] of Object.entries(agentModels || {})) {
    if (typeof sel === 'string' && sel.trim()) {
      addTarget(sel.trim(), role === 'cad_vision' || role === 'comsol_vision');
    }
  }

  return targets;
}

export function useModelHealthMonitor({
  enabled,
  isBusy,
  modelConfigs,
  agentModels,
}: UseModelHealthMonitorOptions) {
  const [intervalMin, setIntervalMinState] = useState<number>(() => getHealthIntervalMin());
  const [isSweeping, setIsSweeping] = useState(false);
  const [lastSweepAt, setLastSweepAt] = useState<number | null>(null);
  const sweepingRef = useRef(false);
  const isBusyRef = useRef(isBusy);
  const configsRef = useRef(modelConfigs);
  const agentModelsRef = useRef(agentModels);

  isBusyRef.current = isBusy;
  configsRef.current = modelConfigs;
  agentModelsRef.current = agentModels;

  useEffect(() => {
    return subscribeModelHealth(() => {
      setIntervalMinState(getHealthIntervalMin());
    });
  }, []);

  const runSweep = useCallback(async (force = false) => {
    if (sweepingRef.current) return;
    if (!force && isBusyRef.current) return;
    const targets = collectActiveTargets(configsRef.current, agentModelsRef.current);
    if (targets.length === 0) return;

    sweepingRef.current = true;
    setIsSweeping(true);
    try {
      // Group active targets by configId: distinct configs sweep in parallel,
      // while targets sharing one configId run serially with spacing & quota circuit-breaking.
      const scheduler = new PerConfigProbeScheduler({ defaultSpacingMs: 300, retryBackoffMs: 1200 });
      await Promise.all(
        targets.map(async (target) => {
          if (!force && isBusyRef.current) return;
          if (scheduler.getExhaustedDetail(target.configId) !== undefined) return;
          const res = await scheduler.run(
            target.configId,
            async () => {
              if (!force && isBusyRef.current) {
                return { ok: false, error: 'ABORTED' };
              }
              try {
                return await testModelConfig(target.configId, {
                  model: target.modelOverride,
                  vision: target.vision,
                  timeout: 8,
                });
              } catch (err) {
                return {
                  ok: false,
                  error: err instanceof Error ? err.message : 'MODEL_TIMEOUT',
                };
              }
            },
            undefined,
            target.modelOverride
          );
          if (res.ok || res.error !== 'ABORTED') {
            recordModelHealth(target.selection, res, target.vision);
          }
        })
      );
      setLastSweepAt(Date.now());
    } finally {
      sweepingRef.current = false;
      setIsSweeping(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void fetchModelHealth()
      .then((serverMap) => mergeModelHealthSnapshot(serverMap))
      .catch(() => {});
  }, [enabled]);

  useEffect(() => {
    if (!enabled || intervalMin <= 0 || modelConfigs.length === 0) return;
    const ms = intervalMin * 60 * 1000;
    const timer = window.setInterval(() => {
      void runSweep(false);
    }, ms);
    return () => window.clearInterval(timer);
  }, [enabled, intervalMin, modelConfigs.length, runSweep]);

  return { isSweeping, lastSweepAt, runSweep };
}
