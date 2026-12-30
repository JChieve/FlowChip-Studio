import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentModels,
  AgentRole,
  ArtifactItem,
  Capabilities,
  Design,
  ModelConfigPublic,
  ModelProviderInfo,
  PreviewData,
  ProjectSummary,
  ReasoningDepth,
  ReviewLevel,
  RunSnapshot,
  RunStatus,
  SimField3DData,
  SimulationJobResponse,
  ToolProgressItem,
  VersionRecord,
} from './types';
import {
  ApiError,
  buildStartAgentRunBody,
  cancelRun,
  previewRunRevision,
  sendRunSignal,
  checkHealth,
  computeClientPreview,
  createProject,
  createProjectVersion,
  deleteProject,
  exportBackendDxf,
  fetchArtifactBlob,
  fetchArtifactJson,
  fetchCapabilities,
  fetchModelConfigs,
  fetchModelProviders,
  fetchProjectRuns,
  fetchProjectVersions,
  fetchProjects,
  fetchRunSnapshot,
  fetchSimulationJob,
  getApiBase,
  getAuthToken,
  getDefaultLocalBackendUrl,
  hasCustomApiBase,
  logoutSession,
  makeIdempotencyKey,
  openArtifactLocally,
  probeHealthUrl,
  renameProject,
  sanitizeAgentModels,
  setApiBase,
  setAuthToken,
  setDefaultLocalBackendUrl,
  startAgentRun,
  startDesignRun,
  submitDecision,
  subscribeRunEvents,
} from './api';
import { useAgentBoard } from './hooks/useAgentBoard';
import { useDesktopLayout } from './hooks/useDesktopLayout';
import { useModelHealthMonitor } from './hooks/useModelHealthMonitor';
import { parseModelSelection } from './utils/modelSelection';
import { computeAuthScope, findInvalidAgentModelRoles } from './utils/agentBoardState';
import {
  buildDefaultSimulation,
  DEFAULT_DESIGN,
  sanitizeDesignForSubmit,
} from './utils/designHelpers';
import { TitleBar } from './components/desktop/TitleBar';
import { ProjectSidebar } from './components/desktop/ProjectSidebar';
import { ChatWorkbench, type ProjectRunItem } from './components/desktop/ChatWorkbench';
import { ViewportPanel } from './components/desktop/ViewportPanel';
import { deriveViewportBuffers } from './utils/viewportBuffer';
import { TemplatesView } from './components/desktop/TemplatesView';
import type { StandardChipTemplate } from './presets/standardChips';
import { TelemetryView } from './components/desktop/TelemetryView';
import { SettingsDialog } from './components/desktop/SettingsDialog';
import { CommandPalette } from './components/desktop/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';

const ACTIVE_PROJECT_KEY = 'fc-desktop-active-project';
const ACTIVE_RUN_KEY = 'fc-desktop-active-run';

const TERMINAL_RUNS = new Set<RunStatus>([
  'completed',
  'failed',
  'rejected',
  'needs_input',
  'cancelled',
]);

interface SaveBlobResult {
  ok: boolean;
  canceled: boolean;
  error?: string;
}

async function saveBlobToDisk(blob: Blob, filename: string): Promise<SaveBlobResult> {
  if (window.flowchipDesktop) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    const res = await window.flowchipDesktop.saveFile(filename, buf);
    const ok = Boolean(res?.ok ?? res?.saved);
    return {
      ok,
      canceled: Boolean(res?.canceled),
      error: res?.error,
    };
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { ok: true, canceled: false };
}

export const App: React.FC = () => {
  // Theme & desktop chrome (extracted to useDesktopLayout)
  const {
    theme,
    setTheme,
    activeNav,
    setActiveNav,
    sidebarOpen,
    setSidebarOpen,
    viewportOpen,
    setViewportOpen,
    viewportPct,
    setViewportPct,
    resizing,
    setResizing,
    viewportTab,
    setViewportTab,
    canvasViewMode,
    setCanvasViewMode,
    inspectorOpen,
    setInspectorOpen,
    inspectorTab,
    setInspectorTab,
    commandOpen,
    setCommandOpen,
    settingsOpen,
    setSettingsOpen,
    settingsTab,
    setSettingsTab,
    toast,
    showToast,
    workbenchRef,
    resizeCleanupRef,
  } = useDesktopLayout();
  const [exportingDxf, setExportingDxf] = useState(false);
  const initialApiPromptShownRef = useRef(false);

  // Backend & capabilities
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);
  const [localMode, setLocalMode] = useState(false);
  const localModeRef = useRef(false);
  const [apiBaseUrl, setApiBaseUrl] = useState(() => getApiBase());
  const [authRevision, setAuthRevision] = useState(0);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState<string | null>(null);
  const [modelProviders, setModelProviders] = useState<ModelProviderInfo[]>([]);
  const [modelConfigs, setModelConfigs] = useState<ModelConfigPublic[]>([]);
  const [modelConfigsLoaded, setModelConfigsLoaded] = useState(false);
  const [modelConfigsLoading, setModelConfigsLoading] = useState(false);
  const [sseNotice, setSseNotice] = useState<{
    tone: 'reconnecting' | 'error';
    message: string;
  } | null>(null);

  // Multi-agent session preferences
  const [reviewLevel, setReviewLevel] = useState<ReviewLevel>(() => {
    try {
      const saved = localStorage.getItem('fc_review_level');
      if (saved === 'fast' || saved === 'standard' || saved === 'strict') return saved;
    } catch {
      // ignore
    }
    return 'standard';
  });
  const handleSelectReviewLevel = useCallback((level: ReviewLevel) => {
    setReviewLevel(level);
    try {
      localStorage.setItem('fc_review_level', level);
    } catch {
      // ignore
    }
  }, []);
  const [agentModels, setAgentModels] = useState<AgentModels>(() => {
    try {
      const raw = localStorage.getItem('fc_agent_models');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const clean: AgentModels = {};
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string' && v.trim()) {
              clean[k as AgentRole] = v.trim();
            }
          }
          return clean;
        }
      }
    } catch {
      // ignore storage errors
    }
    return {};
  });
  const [selectedModelConfigId, setSelectedModelConfigId] = useState<string | null>(() => {
    try {
      const saved = localStorage.getItem('fc_selected_model');
      return saved && saved.trim() ? saved.trim() : null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      if (Object.keys(agentModels).length > 0) {
        localStorage.setItem('fc_agent_models', JSON.stringify(agentModels));
      } else {
        localStorage.removeItem('fc_agent_models');
      }
    } catch {
      // ignore
    }
  }, [agentModels]);
  useEffect(() => {
    try {
      if (selectedModelConfigId) {
        localStorage.setItem('fc_selected_model', selectedModelConfigId);
      } else {
        localStorage.removeItem('fc_selected_model');
      }
    } catch {
      // ignore
    }
  }, [selectedModelConfigId]);
  const [reasoningDepth, setReasoningDepth] = useState<ReasoningDepth>(() => {
    try {
      const saved = window.localStorage.getItem('flowchip.reasoning_depth');
      if (saved === 'auto' || saved === 'off' || saved === 'low' || saved === 'medium' || saved === 'high') {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return 'auto';
  });
  const handleSelectReasoningDepth = useCallback((depth: ReasoningDepth) => {
    setReasoningDepth(depth);
    try {
      window.localStorage.setItem('flowchip.reasoning_depth', depth);
    } catch {
      // ignore
    }
  }, []);

  const handleSelectComposerModel = useCallback((val: string | null) => {
    setSelectedModelConfigId(val);
    if (val === null) {
      // Explicitly clicking "默认" in ModelPicker clears any `main` role override so it actually reverts to default
      setAgentModels((prev) => {
        if (!prev.main) return prev;
        const next = { ...prev };
        delete next.main;
        return next;
      });
    }
  }, []);
  const availableAgentRoles = useMemo<AgentRole[]>(
    () => capabilities?.agent_roles || [],
    [capabilities?.agent_roles]
  );
  const supportsMultiAgent = Boolean(capabilities?.agent_modes && capabilities.agent_modes.length > 0);
  const supportsMultiAgentRef = useRef(supportsMultiAgent);
  supportsMultiAgentRef.current = supportsMultiAgent;

  // Clear deleted selectedModelConfigId & stale agentModels so persisted choices never point to deleted configs
  useEffect(() => {
    if (!modelConfigsLoaded) return;
    const validIds = new Set(modelConfigs.map((c) => c.id));
    if (selectedModelConfigId) {
      const { configId: cfgId } = parseModelSelection(selectedModelConfigId);
      if (!validIds.has(cfgId)) {
        setSelectedModelConfigId(null);
      }
    }
    setAgentModels((prev) => {
      let changed = false;
      const next: AgentModels = {};
      for (const [role, val] of Object.entries(prev)) {
        if (!val) continue;
        const { configId: cfgId } = parseModelSelection(val);
        if (validIds.has(cfgId)) {
          next[role as AgentRole] = val;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [modelConfigs, modelConfigsLoaded, selectedModelConfigId]);

  // When user hasn't manually overridden the composer model, follow the assigned `main` role model
  // (e.g. set by Smart Assign) instead of staying stuck on an older `is_default` connection.
  const effectiveSelectedModelConfigId = useMemo(() => {
    if (selectedModelConfigId) return selectedModelConfigId;
    const mainOverride = (agentModels.main || '').trim();
    if (mainOverride) {
      const { configId } = parseModelSelection(mainOverride);
      if (modelConfigs.some((c) => c.id === configId)) {
        return mainOverride;
      }
    }
    return null;
  }, [selectedModelConfigId, agentModels.main, modelConfigs]);

  const authScope = useMemo(
    () => computeAuthScope(localMode, getAuthToken()),
    [localMode, authRevision]
  );

  const agentBoard = useAgentBoard({
    apiBase: apiBaseUrl,
    authScope,
    enabled: supportsMultiAgent,
  });

  const invalidAgentRoles = useMemo(() => {
    if (!supportsMultiAgent) return [] as AgentRole[];
    return findInvalidAgentModelRoles(
      agentModels,
      new Set(modelConfigs.map((c) => c.id))
    );
  }, [supportsMultiAgent, agentModels, modelConfigs]);

  // Workspace state
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() =>
    localStorage.getItem(ACTIVE_PROJECT_KEY)
  );
  const [activeProjectName, setActiveProjectName] = useState('新建设计');
  const [projectRuns, setProjectRuns] = useState<ProjectRunItem[]>([]);
  const [projectVersions, setProjectVersions] = useState<VersionRecord[]>([]);
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [liveRun, setLiveRun] = useState<RunSnapshot | null>(null);
  const [liveJob, setLiveJob] = useState<SimulationJobResponse | null>(null);
  const [liveTools, setLiveTools] = useState<ToolProgressItem[]>([]);
  const [liveArtifacts, setLiveArtifacts] = useState<ArtifactItem[]>([]);
  const [serverPreview, setServerPreview] = useState<PreviewData | null>(null);
  const [preferFormPreview, setPreferFormPreview] = useState(false);
  const [simImageUrls, setSimImageUrls] = useState<{
    velocity?: string;
    pressure?: string;
    streamlines?: string;
  }>({});
  const simImageUrlsRef = useRef<{
    velocity?: string;
    pressure?: string;
    streamlines?: string;
  }>({});
  const [simField3D, setSimField3D] = useState<SimField3DData | null>(null);
  const [sim3DLoading, setSim3DLoading] = useState(false);
  const [loadedTemplate, setLoadedTemplate] = useState<StandardChipTemplate | null>(null);
  const [formDesign, setFormDesign] = useState<Design>(DEFAULT_DESIGN);
  const [liveUserMessage, setLiveUserMessage] = useState('');
  const [draftsByProject, setDraftsByProject] = useState<Record<string, string>>({});
  const [actionBusy, setActionBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const activeProjectIdRef = useRef<string | null>(activeProjectId);
  activeProjectIdRef.current = activeProjectId;
  const activeRunIdRef = useRef<string | null>(liveRun?.id ?? null);
  activeRunIdRef.current = liveRun?.id ?? null;
  const liveRunStatusRef = useRef<RunStatus | undefined>(liveRun?.status);
  liveRunStatusRef.current = liveRun?.status;
  const selectedVersionIdRef = useRef<string | null>(selectedVersionId);
  selectedVersionIdRef.current = selectedVersionId;
  const preferFormPreviewRef = useRef<boolean>(preferFormPreview);
  preferFormPreviewRef.current = preferFormPreview;

  useModelHealthMonitor({
    enabled: apiHealthy === true && modelConfigs.length > 0,
    isBusy: Boolean(
      liveRun?.status &&
        !['completed', 'failed', 'cancelled', 'awaiting_confirmation', 'needs_input'].includes(
          liveRun.status
        )
    ),
    modelConfigs,
    agentModels,
  });
  const sseCleanupRef = useRef<(() => void) | null>(null);
  const submitIdemRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const decisionIdemRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const revokeSimUrlMap = useCallback(
    (urls: { velocity?: string; pressure?: string; streamlines?: string }) => {
      for (const u of Object.values(urls)) {
        if (u && u.startsWith('blob:')) {
          URL.revokeObjectURL(u);
        }
      }
    },
    []
  );

  const clearSimImages = useCallback(() => {
    revokeSimUrlMap(simImageUrlsRef.current);
    simImageUrlsRef.current = {};
    setSimImageUrls({});
  }, [revokeSimUrlMap]);

  const mergeSimImages = useCallback(
    (patch: { velocity?: string; pressure?: string; streamlines?: string }) => {
      const prev = simImageUrlsRef.current;
      const next = { ...prev, ...patch };
      for (const key of ['velocity', 'pressure', 'streamlines'] as const) {
        if (patch[key] && prev[key] && prev[key] !== patch[key] && prev[key]!.startsWith('blob:')) {
          URL.revokeObjectURL(prev[key]!);
        }
      }
      simImageUrlsRef.current = next;
      setSimImageUrls(next);
    },
    []
  );

  useEffect(() => {
    return () => {
      revokeSimUrlMap(simImageUrlsRef.current);
      simImageUrlsRef.current = {};
    };
  }, [revokeSimUrlMap]);

  const draftKey = activeProjectId ?? '__new__';
  const currentDraft = draftsByProject[draftKey] ?? '';
  const setCurrentDraft = useCallback(
    (text: string) => {
      setDraftsByProject((prev) => ({ ...prev, [draftKey]: text }));
    },
    [draftKey]
  );

  const hasBackendAuth = useCallback(
    () => localModeRef.current || Boolean(getAuthToken()),
    []
  );

  const resetSessionPreferences = useCallback(() => {
    setAgentModels({});
    setSelectedModelConfigId(null);
    submitIdemRef.current = null;
    agentBoard.clearAllCaches();
  }, [agentBoard.clearAllCaches]);

  const clearWorkspace = useCallback(() => {
    sseCleanupRef.current?.();
    sseCleanupRef.current = null;
    agentBoard.abortAllRequests();
    clearSimImages();
    setSseNotice(null);
    setLiveRun(null);
    setLiveJob(null);
    setLiveTools([]);
    setLiveArtifacts([]);
    setServerPreview(null);
    setPreferFormPreview(false);
    setSimField3D(null);
    setProjectRuns([]);
    setProjectVersions([]);
    setSelectedVersionId(null);
    setLiveUserMessage('');
    setLoadedTemplate(null);
    setFormDesign(DEFAULT_DESIGN);
    setCancelling(false);
    decisionIdemRef.current = null;
    localStorage.removeItem(ACTIVE_RUN_KEY);
  }, [agentBoard.abortAllRequests, clearSimImages]);

  const handleChangeRoleModel = useCallback((role: AgentRole, configId: string | null) => {
    setAgentModels((prev) => {
      const next: AgentModels = { ...prev };
      const clean = (configId || '').trim();
      if (!clean) delete next[role];
      else next[role] = clean;
      return next;
    });
    if (role === 'main') {
      // Clear any previous composer-level override so updating `main` (manually or via Smart Assign)
      // immediately reflects in the composer pill and next run.
      setSelectedModelConfigId(null);
    }
  }, []);

  const loadJobMedia = useCallback(async (arts: ArtifactItem[], expectedPid: string | null) => {
    const previewArt = arts.find((a) => a.name === 'preview.json');
    if (previewArt) {
      try {
        const pData = await fetchArtifactJson<PreviewData>(previewArt.id);
        if (expectedPid && activeProjectIdRef.current !== expectedPid) return;
        if (pData && Array.isArray(pData.outline)) setServerPreview(pData);
      } catch {
        // ignore
      }
    }
    const pngs = arts.filter(
      (a) => a.name === 'velocity.png' || a.name === 'pressure.png' || a.name === 'streamlines.png'
    );
    if (pngs.length > 0) {
      const results = await Promise.all(
        pngs.map(async (a) => {
          try {
            const blob = await fetchArtifactBlob(a.id);
            return [a.name, URL.createObjectURL(blob)] as const;
          } catch {
            return null;
          }
        })
      );
      if (expectedPid && activeProjectIdRef.current !== expectedPid) {
        for (const entry of results) {
          if (entry && entry[1].startsWith('blob:')) {
            URL.revokeObjectURL(entry[1]);
          }
        }
        return;
      }
      const nextImgs: { velocity?: string; pressure?: string; streamlines?: string } = {};
      for (const entry of results) {
        if (!entry) continue;
        if (entry[0] === 'velocity.png') nextImgs.velocity = entry[1];
        if (entry[0] === 'pressure.png') nextImgs.pressure = entry[1];
        if (entry[0] === 'streamlines.png') nextImgs.streamlines = entry[1];
      }
      if (Object.keys(nextImgs).length > 0) {
        mergeSimImages(nextImgs);
      }
    }
  }, [mergeSimImages]);

  const syncJobAndProject = useCallback(
    async (jobId: string | null, projectId: string | null) => {
      if (jobId) {
        try {
          const job = await fetchSimulationJob(jobId);
          if (projectId && activeProjectIdRef.current !== projectId) return;
          setLiveJob(job);
          if (job.artifacts?.length) {
            setLiveArtifacts(job.artifacts);
            void loadJobMedia(job.artifacts, projectId);
          }
        } catch {
          // ignore
        }
      }
      if (projectId && activeProjectIdRef.current === projectId) {
        try {
          const [projs, vers, runsList] = await Promise.all([
            fetchProjects(),
            fetchProjectVersions(projectId),
            fetchProjectRuns(projectId),
          ]);
          setProjects(projs);
          const matched = projs.find((p) => p.id === projectId);
          if (matched) setActiveProjectName(matched.name);
          if (activeProjectIdRef.current !== projectId) return;
          setProjectVersions(vers);
          setProjectRuns(runsList);
          if (
            vers.length > 0 &&
            liveRunStatusRef.current !== 'awaiting_confirmation' &&
            !preferFormPreviewRef.current &&
            (!selectedVersionIdRef.current || selectedVersionIdRef.current === vers[0].id)
          ) {
            setFormDesign(vers[0].parameters);
          }
        } catch {
          // ignore
        }
      }
    },
    [loadJobMedia]
  );

  const attachRunSSE = useCallback(
    (snapshot: RunSnapshot) => {
      if (snapshot.project_id !== activeProjectIdRef.current) return;
      sseCleanupRef.current?.();
      sseCleanupRef.current = null;
      setSseNotice(null);
      activeRunIdRef.current = snapshot.id;
      setLiveRun(snapshot);
      localStorage.setItem(ACTIVE_RUN_KEY, snapshot.id);
      if (snapshot.pending?.parameters) {
        setFormDesign(snapshot.pending.parameters);
        setPreferFormPreview(false);
      }
      void syncJobAndProject(snapshot.job_id ?? null, snapshot.project_id);

      if (TERMINAL_RUNS.has(snapshot.status)) {
        if (supportsMultiAgentRef.current) {
          void agentBoard.loadBoard(snapshot.project_id, snapshot.id, {
            force: true,
            runStatus: snapshot.status,
            fallbackMode: 'subagents',
          });
        }
        return;
      }

      const unsubscribe = subscribeRunEvents(snapshot.id, snapshot.last_event_id, {
        onStatus: (status) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          setLiveRun((prev) => (prev ? { ...prev, status } : prev));
          if (supportsMultiAgentRef.current) {
            agentBoard.handleRunStatusSync(snapshot.project_id, snapshot.id, status);
          }
          if (status === 'awaiting_confirmation') {
            window.flowchipDesktop?.notify('FlowChip Studio', '设计方案已生成，请核对参数后确认。');
          } else if (status === 'completed') {
            window.flowchipDesktop?.notify('FlowChip Studio', 'CAD / 仿真任务已完成。');
          }
          if (TERMINAL_RUNS.has(status)) {
            void fetchRunSnapshot(snapshot.id)
              .then((fresh) => {
                if (fresh.project_id !== activeProjectIdRef.current || activeRunIdRef.current !== snapshot.id) return;
                setLiveRun(fresh);
                void syncJobAndProject(fresh.job_id, fresh.project_id);
              })
              .catch(() => {
                // ignore transient final snapshot fetch error
              });
          }
        },
        onAssistantMessage: (text) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          setLiveRun((prev) => (prev && prev.id === snapshot.id ? { ...prev, answer: text } : prev));
        },
        onDecisionRequired: (pending) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          setLiveRun((prev) => (prev ? { ...prev, status: 'awaiting_confirmation', pending } : prev));
          if (pending?.parameters) {
            setFormDesign(pending.parameters);
            setPreferFormPreview(false);
          }
          if (supportsMultiAgentRef.current) {
            agentBoard.handleRunStatusSync(snapshot.project_id, snapshot.id, 'awaiting_confirmation');
          }
        },
        onAgentProgress: (agentProgress) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          setLiveRun((prev) => (prev?.id === snapshot.id ? { ...prev, agentProgress } : prev));
        },
        onAgentProgressEvent: (ev, eventId) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          agentBoard.handleAgentProgressEvent(
            snapshot.project_id,
            snapshot.id,
            ev,
            eventId,
            'subagents'
          );
        },
        onAgentMessageEvent: (ev, eventId) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          agentBoard.handleAgentMessageEvent(snapshot.project_id, snapshot.id, ev, eventId);
        },
        onToolProgress: (ev) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          setLiveTools((prev) => {
            const title = ev.tool === 'build_cad' ? '生成 CAD 工程图纸' : 'COMSOL 层流仿真';
            const meta = `${ev.tool}${ev.job_id ? ` · ${ev.job_id.slice(0, 8)}` : ''}`;
            const nextItem: ToolProgressItem = {
              id: `${ev.tool}-${ev.job_id || 'job'}`,
              tool: ev.tool,
              title,
              meta,
              state: ev.state,
              job_id: ev.job_id,
              error: ev.error,
            };
            const idx = prev.findIndex((t) => t.tool === ev.tool);
            if (idx >= 0) {
              const copy = [...prev];
              copy[idx] = nextItem;
              return copy;
            }
            return [...prev, nextItem];
          });
          if (ev.job_id && (ev.state === 'completed' || ev.state === 'failed' || ev.state === 'cancelled')) {
            void syncJobAndProject(ev.job_id, snapshot.project_id);
          }
        },
        onArtifactReady: (art) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          setLiveArtifacts((prev) => (prev.some((a) => a.id === art.id) ? prev : [...prev, art]));
          if (art.name === 'preview.json') {
            void fetchArtifactJson<PreviewData>(art.id)
              .then((pData) => {
                if (snapshot.project_id === activeProjectIdRef.current && Array.isArray(pData.outline)) {
                  setServerPreview(pData);
                  setPreferFormPreview(false);
                }
              })
              .catch(() => {});
          } else if (
            art.name === 'velocity.png' ||
            art.name === 'pressure.png' ||
            art.name === 'streamlines.png'
          ) {
            void fetchArtifactBlob(art.id)
              .then((blob) => {
                const url = URL.createObjectURL(blob);
                if (snapshot.project_id !== activeProjectIdRef.current) {
                  URL.revokeObjectURL(url);
                  return;
                }
                if (art.name === 'velocity.png') mergeSimImages({ velocity: url });
                else if (art.name === 'pressure.png') mergeSimImages({ pressure: url });
                else if (art.name === 'streamlines.png') mergeSimImages({ streamlines: url });
              })
              .catch(() => {});
          }
        },
        onRunError: (code) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          setLiveRun((prev) => (prev ? { ...prev, status: 'failed', error: code } : prev));
          if (supportsMultiAgentRef.current) {
            agentBoard.handleRunStatusSync(snapshot.project_id, snapshot.id, 'failed');
          }
          showToast(`运行异常: ${code}`);
        },
        onSnapshotRefresh: (fresh) => {
          if (fresh.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          setLiveRun(fresh);
          if (supportsMultiAgentRef.current) {
            void agentBoard.loadBoard(fresh.project_id, fresh.id, {
              force: true,
              runStatus: fresh.status,
              fallbackMode: 'subagents',
            });
          }
          void syncJobAndProject(fresh.job_id, fresh.project_id);
        },
        onReconnect: () => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setSseNotice(null);
          if (supportsMultiAgentRef.current) {
            void agentBoard.loadBoard(snapshot.project_id, snapshot.id, {
              force: true,
              runStatus: liveRunStatusRef.current,
              fallbackMode: 'subagents',
            });
          }
        },
        onConnectionError: (err) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404 || err.status === 409)) {
            setSseNotice({
              tone: 'error',
              message:
                err.status === 401 || err.status === 403
                  ? '服务连接鉴权已失效，请在设置中重新验证连接'
                  : err.status === 404
                  ? '当前任务记录不存在或已失效，已停止状态同步'
                  : err.detail || '任务状态同步冲突，请刷新后重试',
            });
          } else {
            setSseNotice({
              tone: 'reconnecting',
              message: '实时连接已中断，正在自动重连并同步最新状态…',
            });
          }
        },
      });

      sseCleanupRef.current = unsubscribe;

      // Subscribe SSE first with snapshot.last_event_id, then fetch agent board
      if (supportsMultiAgentRef.current) {
        void agentBoard.loadBoard(snapshot.project_id, snapshot.id, {
          force: true,
          runStatus: snapshot.status,
          fallbackMode: 'subagents',
        });
      }
    },
    [
      syncJobAndProject,
      mergeSimImages,
      showToast,
      agentBoard.loadBoard,
      agentBoard.handleAgentProgressEvent,
      agentBoard.handleAgentMessageEvent,
      agentBoard.handleRunStatusSync,
    ]
  );

  const refreshModelsAndCaps = useCallback(async () => {
    if (!apiHealthy || !hasBackendAuth()) return;
    setModelConfigsLoading(true);
    try {
      const [providersList, configsList, caps] = await Promise.all([
        fetchModelProviders(),
        fetchModelConfigs(),
        fetchCapabilities(),
      ]);
      setModelProviders(providersList);
      setModelConfigs(configsList);
      setModelConfigsLoaded(true);
      supportsMultiAgentRef.current = Boolean(caps.agent_modes && caps.agent_modes.length > 0);
      setCapabilities(caps);
      setCapabilitiesError(null);
      if (!initialApiPromptShownRef.current && !caps.model_configured && configsList.length === 0) {
        initialApiPromptShownRef.current = true;
        setSettingsTab('providers');
        setSettingsOpen(true);
        showToast('欢迎使用 FlowChip Studio！请先配置至少一个 AI 模型 API Key。');
      }
    } catch (err) {
      setCapabilitiesError(err instanceof Error ? err.message : '能力刷新失败');
    } finally {
      setModelConfigsLoading(false);
    }
  }, [apiHealthy, hasBackendAuth, showToast]);

  const probeBackend = useCallback(
    async (overrideUrl?: string): Promise<boolean> => {
      if (window.flowchipDesktop?.getBackendUrl) {
        try {
          const desktopUrl = await window.flowchipDesktop.getBackendUrl();
          if (desktopUrl) {
            setDefaultLocalBackendUrl(desktopUrl);
          }
        } catch {
          // ignore IPC read failure
        }
      }

      const prevBase = getApiBase();
      let healthRes: { status: string; local_mode?: boolean } | null = null;
      try {
        if (overrideUrl !== undefined) {
          const cleanNext = overrideUrl.trim().replace(/\/+$/, '');
          if (cleanNext !== prevBase) {
            clearWorkspace();
            activeProjectIdRef.current = null;
            setActiveProjectId(null);
            setActiveProjectName('新建设计');
            setDraftsByProject({});
            localStorage.removeItem(ACTIVE_PROJECT_KEY);
            resetSessionPreferences();
          }
          setApiBase(overrideUrl);
          setApiBaseUrl(getApiBase());
          healthRes = await probeHealthUrl(overrideUrl);
        } else {
          try {
            healthRes = await checkHealth();
            setApiBaseUrl(getApiBase());
          } catch (primaryErr) {
            // Only auto-fallback to local default backend when user has not explicitly configured a custom remote URL.
            if (hasCustomApiBase()) {
              throw primaryErr;
            }
            const localFallback = getDefaultLocalBackendUrl();
            healthRes = await probeHealthUrl(localFallback);
            setApiBase(localFallback);
            setApiBaseUrl(getApiBase());
          }
        }
        setApiHealthy(true);
        const isLocal = Boolean(healthRes?.local_mode);
        localModeRef.current = isLocal;
        setLocalMode(isLocal);
      } catch {
        setApiHealthy(false);
        localModeRef.current = false;
        setLocalMode(false);
        return false;
      }

      if (!localModeRef.current && !getAuthToken()) {
        setCapabilities(null);
        return false;
      }

      try {
        const caps = await fetchCapabilities();
        supportsMultiAgentRef.current = Boolean(caps.agent_modes && caps.agent_modes.length > 0);
        setCapabilities(caps);
        setCapabilitiesError(null);

        const [projs, providersList, configsList] = await Promise.all([
          fetchProjects(),
          fetchModelProviders().catch(() => [] as ModelProviderInfo[]),
          fetchModelConfigs().catch(() => [] as ModelConfigPublic[]),
        ]);
        setProjects(projs);
        if (providersList.length > 0) setModelProviders(providersList);
        setModelConfigs(configsList);
        setModelConfigsLoaded(true);

        const savedRunId = localStorage.getItem(ACTIVE_RUN_KEY);
        const savedPid = localStorage.getItem(ACTIVE_PROJECT_KEY);
        if (savedRunId) {
          try {
            const snap = await fetchRunSnapshot(savedRunId);
            activeProjectIdRef.current = snap.project_id;
            setActiveProjectId(snap.project_id);
            const fp = projs.find((p) => p.id === snap.project_id);
            if (fp) setActiveProjectName(fp.name);
            attachRunSSE(snap);
            return true;
          } catch {
            localStorage.removeItem(ACTIVE_RUN_KEY);
          }
        }
        if (savedPid && projs.some((p) => p.id === savedPid)) {
          activeProjectIdRef.current = savedPid;
          setActiveProjectId(savedPid);
          setActiveProjectName(projs.find((p) => p.id === savedPid)?.name || '设计项目');
          const runs = await fetchProjectRuns(savedPid);
          if (runs.length > 0) {
            const snap = await fetchRunSnapshot(runs[0].id);
            if (activeProjectIdRef.current === savedPid) attachRunSSE(snap);
          } else {
            void syncJobAndProject(null, savedPid);
          }
        }
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setCapabilities(null);
          setCapabilitiesError(null);
          return false;
        }
        setCapabilitiesError(err instanceof Error ? err.message : '能力查询失败');
        return true;
      }
    },
    [attachRunSSE, clearWorkspace, resetSessionPreferences, syncJobAndProject]
  );

  useEffect(() => {
    void probeBackend();
    return () => {
      sseCleanupRef.current?.();
    };
  }, [probeBackend]);

  // Retry health automatically when engine starts up
  useEffect(() => {
    if (apiHealthy !== false) return;
    const timer = window.setInterval(() => {
      void probeBackend();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [apiHealthy, probeBackend]);

  const startNewDesign = useCallback(() => {
    if (actionBusy) return;
    activeProjectIdRef.current = null;
    clearWorkspace();
    setActiveProjectId(null);
    setActiveProjectName('新建设计');
    localStorage.removeItem(ACTIVE_PROJECT_KEY);
    setActiveNav('workbench');
  }, [actionBusy, clearWorkspace]);

  // Global desktop keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        if (settingsOpen || commandOpen) return;
        const activeEl = document.activeElement as HTMLElement | null;
        if (
          activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT' ||
            activeEl.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        startNewDesign();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [startNewDesign, settingsOpen, commandOpen]);

  const handleSelectProject = useCallback(
    async (proj: ProjectSummary) => {
      clearWorkspace();
      activeProjectIdRef.current = proj.id;
      setActiveProjectId(proj.id);
      setActiveProjectName(proj.name);
      localStorage.setItem(ACTIVE_PROJECT_KEY, proj.id);
      setActiveNav('workbench');
      try {
        const runs = await fetchProjectRuns(proj.id);
        if (activeProjectIdRef.current !== proj.id) return;
        setProjectRuns(runs);
        if (runs.length > 0) {
          const snap = await fetchRunSnapshot(runs[0].id);
          if (activeProjectIdRef.current === proj.id) attachRunSSE(snap);
        } else {
          void syncJobAndProject(null, proj.id);
        }
      } catch {
        showToast('加载项目记录失败');
      }
    },
    [attachRunSSE, clearWorkspace, showToast, syncJobAndProject]
  );

  const ensureProject = async (preferredName = '微流控芯片'): Promise<string> => {
    if (activeProjectId && projects.some((p) => p.id === activeProjectId)) {
      return activeProjectId;
    }
    const created = await createProject(preferredName.slice(0, 60));
    activeProjectIdRef.current = created.id;
    setProjects((prev) => [created, ...prev]);
    setActiveProjectId(created.id);
    setActiveProjectName(created.name);
    localStorage.setItem(ACTIVE_PROJECT_KEY, created.id);
    return created.id;
  };

  const handleSendPrompt = async (text: string): Promise<boolean> => {
    const clean = text.trim();
    if (!clean) return false;

    const restoreDraft = () => {
      const k = activeProjectIdRef.current ?? '__new__';
      setDraftsByProject((prev) => ({ ...prev, [k]: clean }));
    };

    if (!apiHealthy || !hasBackendAuth()) {
      restoreDraft();
      setSettingsTab('engine');
      setSettingsOpen(true);
      showToast('请先连接本地引擎或配置访问令牌');
      return false;
    }

    if (capabilities && !capabilities.model_configured) {
      restoreDraft();
      setSettingsTab('providers');
      setSettingsOpen(true);
      showToast('尚未配置大模型连接，请先在设置中填写 API Key');
      return false;
    }

    const sanitizedRoleModels = supportsMultiAgent
      ? sanitizeAgentModels(agentModels, availableAgentRoles)
      : {};
    if (supportsMultiAgent && Object.keys(sanitizedRoleModels).length > 0) {
      const validIds = new Set(modelConfigs.map((c) => c.id));
      const invalid = findInvalidAgentModelRoles(sanitizedRoleModels, validIds);
      if (invalid.length > 0) {
        restoreDraft();
        setSettingsTab('agents');
        setSettingsOpen(true);
        void refreshModelsAndCaps();
        showToast('部分角色模型连接已失效，请重新选择或恢复继承');
        return false;
      }
    }

    setActionBusy(true);
    try {
      setLiveUserMessage(clean);
      const pid = await ensureProject(clean.slice(0, 24) || '微流控芯片');
      const isSameProject = activeProjectId === pid;

      const activeModelSel = effectiveSelectedModelConfigId;
      const sep = activeModelSel ? activeModelSel.indexOf('::') : -1;
      const modelConfigId = activeModelSel
        ? sep >= 0
          ? activeModelSel.slice(0, sep)
          : activeModelSel
        : undefined;
      const modelName =
        activeModelSel && sep >= 0
          ? activeModelSel.slice(sep + 2) || undefined
          : undefined;

      const parentVersionId = clean === '继续草稿' && liveRun?.can_resume_cad
        ? liveRun.parent_version_id ?? undefined
        : selectedVersionId || liveRun?.version_id || projectVersions[0]?.id || undefined;
      const effectiveMessage =
        clean !== '继续草稿' && !parentVersionId && loadedTemplate
          ? `基于标准模板「${loadedTemplate.name}」（${loadedTemplate.desc}；${loadedTemplate.specs.join('，')}；通道高度 ${loadedTemplate.design.geometry.channel_height} μm）：${clean}`
          : clean;

      const effectiveRoleModels = selectedModelConfigId
        ? (() => {
            const next = { ...sanitizedRoleModels };
            delete next.main;
            return next;
          })()
        : sanitizedRoleModels;

      const runPayload = {
        message: effectiveMessage,
        thread_id:
          isSameProject &&
          liveRun &&
          liveRun.project_id === pid &&
          (liveRun.status === 'needs_input' || liveRun.status === 'cancelled' ||
            (liveRun.status === 'failed' && clean === '继续草稿'))
            ? liveRun.thread_id
            : undefined,
        parent_version_id: isSameProject ? parentVersionId : undefined,
        model_config_id: modelConfigId,
        model: modelName,
        reasoning_effort: reasoningDepth,
        review_level: reviewLevel,
        agent_models:
          supportsMultiAgent && Object.keys(effectiveRoleModels).length > 0
            ? effectiveRoleModels
            : undefined,
      };
      const reqOpts = {
        supportsAgentModes: supportsMultiAgent,
        supportedRoles: availableAgentRoles,
      };
      const fp = JSON.stringify({ pid, body: buildStartAgentRunBody(runPayload, reqOpts) });
      const idemKey =
        submitIdemRef.current && submitIdemRef.current.fingerprint === fp
          ? submitIdemRef.current.key
          : makeIdempotencyKey();
      submitIdemRef.current = { fingerprint: fp, key: idemKey };

      const snap = await startAgentRun(pid, runPayload, idemKey, reqOpts);
      submitIdemRef.current = null;
      if (activeProjectIdRef.current !== pid) {
        return true;
      }
      // Only clear previous run's artifacts/job visuals after the new run is accepted by backend.
      setLiveTools([]);
      setLiveArtifacts([]);
      setLiveJob(null);
      clearSimImages();
      setSimField3D(null);
      setProjectRuns((prev) => [
        {
          id: snap.id,
          message: clean,
          answer: snap.answer,
          status: snap.status,
          version_id: snap.version_id,
          created_at: snap.created_at,
        },
        ...prev.filter((r) => r.id !== snap.id),
      ]);
      attachRunSSE(snap);
      return true;
    } catch (err) {
      restoreDraft();
      if (err instanceof ApiError && err.detail.includes('MODEL_CONFIG_NOT_FOUND')) {
        submitIdemRef.current = null;
        await refreshModelsAndCaps();
        setSettingsTab('agents');
        setSettingsOpen(true);
        showToast('所选模型或角色连接已失效，已刷新列表，请重新选择或恢复继承');
      } else {
        showToast(err instanceof Error ? err.message : '发送请求失败');
      }
      return false;
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancelRun = useCallback(async () => {
    if (!liveRun || cancelling) return;
    const targetRunId = liveRun.id;
    const targetProjectId = liveRun.project_id;
    setCancelling(true);
    try {
      const snap = await cancelRun(targetRunId);
      if (activeProjectIdRef.current !== targetProjectId || activeRunIdRef.current !== targetRunId) {
        return;
      }
      sseCleanupRef.current?.();
      setLiveRun(snap);
      setLiveTools((prev) =>
        prev.map((t) =>
          t.state === 'queued' || t.state === 'running' ? { ...t, state: 'cancelled' } : t
        )
      );
      if (supportsMultiAgentRef.current) {
        agentBoard.handleRunStatusSync(snap.project_id, snap.id, snap.status);
      }
      void syncJobAndProject(snap.job_id, snap.project_id);
      showToast('已停止当前任务');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '停止任务失败');
    } finally {
      setCancelling(false);
    }
  }, [liveRun, cancelling, agentBoard.handleRunStatusSync, syncJobAndProject, showToast]);

  const handleLiveDecision = async (decision: 'approve' | 'reject', overrideDesign?: Design) => {
    if (!liveRun || !liveRun.pending) return;
    setActionBusy(true);
    try {
      const sanitizedParams =
        decision === 'approve' && overrideDesign ? sanitizeDesignForSubmit(overrideDesign) : undefined;
      const fp = JSON.stringify({
        runId: liveRun.id,
        decisionId: liveRun.pending.decision_id,
        decision,
        parameters: sanitizedParams ?? null,
      });
      if (!decisionIdemRef.current || decisionIdemRef.current.fingerprint !== fp) {
        decisionIdemRef.current = {
          fingerprint: fp,
          key: makeIdempotencyKey(),
        };
      }
      const snap = await submitDecision(
        liveRun.id,
        {
          decision_id: liveRun.pending.decision_id,
          decision,
          parameters: sanitizedParams,
        },
        decisionIdemRef.current.key
      );
      decisionIdemRef.current = null;
      if (decision === 'approve') {
        setLiveTools([]);
        setLiveArtifacts([]);
        setLiveJob(null);
        clearSimImages();
        setSimField3D(null);
        setPreferFormPreview(false);
        pendingAutoOpenJobIdRef.current = snap.job_id || '__pending_next_job__';
      }
      attachRunSSE(snap);
      showToast(decision === 'approve' ? '已批准并进入 CAD / 仿真工程队列' : '已拒绝该参数方案');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '操作失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSubmitDesignRun = async (design: Design) => {
    if (!apiHealthy || !hasBackendAuth()) {
      setSettingsTab('engine');
      setSettingsOpen(true);
      return;
    }
    setActionBusy(true);
    try {
      const clean = sanitizeDesignForSubmit(design);
      const pid = await ensureProject(`${clean.chip_type} 芯片`);
      const parentRef = selectedVersionId || liveRun?.version_id || projectVersions[0]?.id || null;
      setLiveUserMessage(`参数化建模：${clean.chip_type}`);
      const snap = await startDesignRun(pid, clean, undefined, parentRef);
      if (activeProjectIdRef.current !== pid) return;
      setLiveTools([]);
      setLiveArtifacts([]);
      setLiveJob(null);
      clearSimImages();
      setSimField3D(null);
      const syncedClean: Design =
        clean.chip_type === 'script' && snap.pending?.preview?.param_defs?.length
          ? {
              ...clean,
              geometry: {
                ...clean.geometry,
                script_params: Object.fromEntries(
                  snap.pending.preview.param_defs.map((d) => [d.key, d.value])
                ),
              },
            }
          : clean;
      const syncedSnap: RunSnapshot =
        snap.pending && syncedClean !== clean
          ? { ...snap, pending: { ...snap.pending, parameters: syncedClean } }
          : snap;
      setFormDesign(syncedClean);
      if (snap.pending?.preview) {
        setServerPreview(snap.pending.preview);
      }
      setPreferFormPreview(false);
      setProjectRuns((prev) => [
        {
          id: snap.id,
          message: `参数化建模：${clean.chip_type}`,
          answer: snap.answer,
          status: snap.status,
          version_id: snap.version_id,
          created_at: snap.created_at,
        },
        ...prev.filter((r) => r.id !== snap.id),
      ]);
      attachRunSSE(syncedSnap);
      setViewportTab('preview');
      showToast('参数已提交，请在左侧确认卡片点击「确认并生成」');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '提交设计参数失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRunSimulation = async (design: Design) => {
    if (!capabilities?.solver_configured) {
      showToast('当前未检测到 COMSOL 求解器');
      return;
    }
    const withSim = sanitizeDesignForSubmit({
      ...design,
      simulation: design.simulation || buildDefaultSimulation(design, effectivePreview.data?.ports),
    });
    setFormDesign(withSim);
    setActionBusy(true);
    try {
      const pid = await ensureProject(`${withSim.chip_type} 仿真`);
      const parentRef = selectedVersionId || liveRun?.version_id || projectVersions[0]?.id || null;
      const snap = await startDesignRun(pid, withSim, makeIdempotencyKey(), parentRef);
      const approved =
        snap.status === 'awaiting_confirmation' && snap.pending?.decision_id
          ? await submitDecision(
              snap.id,
              {
                decision_id: snap.pending.decision_id,
                decision: 'approve',
              },
              makeIdempotencyKey()
            )
          : snap;
      if (activeProjectIdRef.current !== pid) return;
      setLiveTools([]);
      setLiveArtifacts([]);
      setLiveJob(null);
      clearSimImages();
      setSimField3D(null);
      if (snap.pending?.preview) {
        setServerPreview(snap.pending.preview);
      }
      setPreferFormPreview(false);
      pendingAutoOpenJobIdRef.current = approved.job_id || '__pending_next_job__';
      setLiveUserMessage(`COMSOL 层流仿真：${withSim.chip_type}`);
      setProjectRuns((prev) => [
        {
          id: approved.id,
          message: `COMSOL 层流仿真：${withSim.chip_type}`,
          answer: approved.answer,
          status: approved.status,
          version_id: approved.version_id,
          created_at: approved.created_at,
        },
        ...prev.filter((r) => r.id !== approved.id),
      ]);
      setCanvasViewMode('sim');
      setViewportTab('sim');
      attachRunSSE(approved);
      showToast('已启动 COMSOL 层流仿真');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '启动仿真失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleApplyTemplate = async (template: StandardChipTemplate) => {
    const cleanDesign = sanitizeDesignForSubmit(template.design);
    clearWorkspace();
    activeProjectIdRef.current = null;
    setActiveProjectId(null);
    setActiveProjectName(template.name);
    localStorage.removeItem(ACTIVE_PROJECT_KEY);
    setFormDesign(cleanDesign);
    setServerPreview(null);
    setPreferFormPreview(true);
    setLoadedTemplate(template);
    setViewportOpen(true);
    setViewportTab('preview');
    setActiveNav('workbench');

    if (hasBackendAuth()) {
      try {
        const created = await createProject(template.name.slice(0, 60));
        if (activeProjectIdRef.current !== null) return;
        activeProjectIdRef.current = created.id;
        setProjects((prev) => [created, ...prev]);
        setActiveProjectId(created.id);
        setActiveProjectName(created.name);
        localStorage.setItem(ACTIVE_PROJECT_KEY, created.id);
        try {
          const seeded = await createProjectVersion(created.id, cleanDesign);
          if (activeProjectIdRef.current === created.id) {
            setProjectVersions([seeded]);
            setSelectedVersionId(seeded.id);
          }
        } catch {
          // Legacy or remote server without POST /versions still works via template prompt fallback.
        }
      } catch {
        // Offline / unauthenticated mode still opens the template draft in a fresh conversation.
      }
    }
    showToast(`已新建对话并载入模板「${template.name}」`);
  };

  // Drag-resize viewport width
  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const container = workbenchRef.current;
    if (!container) return;
    resizeCleanupRef.current?.();
    setResizing(true);
    const rect = container.getBoundingClientRect();
    document.body.style.cursor = 'col-resize';
    const onMove = (ev: MouseEvent) => {
      const rightPx = rect.right - ev.clientX;
      setViewportPct(Math.max(28, Math.min(70, (rightPx / rect.width) * 100)));
    };
    const cleanup = () => {
      setResizing(false);
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', cleanup);
      if (resizeCleanupRef.current === cleanup) {
        resizeCleanupRef.current = null;
      }
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', cleanup);
  }, []);

  const effectivePreview = useMemo(() => {
    if (!preferFormPreview && liveRun?.pending?.preview) {
      return { data: liveRun.pending.preview, isServer: true };
    }
    if (!preferFormPreview && serverPreview) {
      return { data: serverPreview, isServer: true };
    }
    return { data: computeClientPreview(formDesign), isServer: false };
  }, [preferFormPreview, liveRun?.pending?.preview, serverPreview, formDesign]);

  const simConverged = Boolean(
    liveJob?.output?.simulation_status === 'succeeded' && liveJob.output.result?.converged
  );
  const liveMetrics = simConverged ? liveJob?.output?.result?.metrics : undefined;

  const liveRunDesign = useMemo(() => {
    if (liveRun?.pending?.parameters) return liveRun.pending.parameters;
    if (liveRun?.version_id) {
      return projectVersions.find((v) => v.id === liveRun.version_id)?.parameters || null;
    }
    return null;
  }, [liveRun, projectVersions]);

  const isRunActive = Boolean(
    actionBusy ||
      (liveRun &&
        (liveRun.status === 'queued' ||
          liveRun.status === 'parsing' ||
          liveRun.status === 'engineering'))
  );

  const liveRunBoard = liveRun
    ? agentBoard.getBoardEntry(liveRun.project_id || activeProjectId, liveRun.id)?.board ?? null
    : null;
  const viewportBuffers = useMemo(
    () =>
      deriveViewportBuffers({
        actionBusy,
        liveRun,
        liveBoard: liveRunBoard,
        liveJob,
        liveTools,
        hasSimulationRequested: Boolean(liveRunDesign?.simulation ?? formDesign.simulation),
      }),
    [actionBusy, liveRun, liveRunBoard, liveJob, liveTools, liveRunDesign, formDesign.simulation]
  );

  const handleLoadSim3D = async () => {
    const art = liveArtifacts.find((a) => a.name === 'sim_field_3d.json');
    if (!art || simField3D) return;
    const expectedPid = activeProjectIdRef.current;
    setSim3DLoading(true);
    try {
      const data = await fetchArtifactJson<SimField3DData>(art.id);
      if (activeProjectIdRef.current !== expectedPid) return;
      setSimField3D(data);
    } catch {
      if (activeProjectIdRef.current === expectedPid) {
        showToast('加载 3D 流场数据失败');
      }
    } finally {
      setSim3DLoading(false);
    }
  };

  const prevLiveJobStateRef = useRef<{ id: string | null; state: string | null }>({ id: null, state: null });
  const pendingAutoOpenJobIdRef = useRef<string | null>(null);

  useEffect(() => {
    pendingAutoOpenJobIdRef.current = null;
    prevLiveJobStateRef.current = { id: null, state: null };
  }, [activeProjectId]);

  useEffect(() => {
    const curId = liveJob?.id ?? null;
    const curState = liveJob?.state ?? null;
    const prev = prevLiveJobStateRef.current;
    if (curId !== null && pendingAutoOpenJobIdRef.current === '__pending_next_job__') {
      pendingAutoOpenJobIdRef.current = curId;
    }
    if (
      curId !== null &&
      curState === 'succeeded' &&
      prev.id === curId &&
      (prev.state === 'queued' || prev.state === 'running')
    ) {
      pendingAutoOpenJobIdRef.current = curId;
    }
    prevLiveJobStateRef.current = { id: curId, state: curState };

    if (
      curId !== null &&
      curState === 'succeeded' &&
      liveArtifacts.length > 0 &&
      pendingAutoOpenJobIdRef.current === curId
    ) {
      pendingAutoOpenJobIdRef.current = null;
      setViewportOpen(true);
      setInspectorOpen(true);
      setInspectorTab('files');
    }
  }, [liveJob?.id, liveJob?.state, liveArtifacts.length, setViewportOpen]);

  useEffect(() => {
    if (viewportTab === 'sim') {
      setCanvasViewMode('sim');
    } else if (viewportTab === 'preview') {
      setCanvasViewMode((prev) => (prev === 'sim' ? '2d' : prev));
    } else if (viewportTab === 'params' || viewportTab === 'files' || viewportTab === 'versions') {
      setInspectorOpen(true);
      setInspectorTab(viewportTab);
      setViewportTab('preview');
    }
  }, [viewportTab]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      {/* 1. Single Minimalist Top Command Bar */}
      <TitleBar
        projectName={activeProjectName}
        runStatus={liveRun?.status ?? null}
        activeNav={activeNav}
        onSelectNav={(nav) => {
          setSettingsOpen(false);
          setActiveNav(nav);
        }}
        sidebarOpen={sidebarOpen}
        viewportOpen={viewportOpen}
        settingsOpen={settingsOpen}
        apiHealthy={apiHealthy}
        apiBaseUrl={apiBaseUrl}
        settingsAlert={
          invalidAgentRoles.length > 0 ||
          Boolean(capabilities && !capabilities.model_configured) ||
          apiHealthy === false
        }
        theme={theme}
        onToggleSidebar={() => {
          if (settingsOpen || activeNav !== 'workbench') {
            setSettingsOpen(false);
            setActiveNav('workbench');
            setSidebarOpen(true);
            return;
          }
          setSidebarOpen((v) => !v);
        }}
        onToggleViewport={() => {
          if (settingsOpen || activeNav !== 'workbench') {
            setSettingsOpen(false);
            setActiveNav('workbench');
            setViewportOpen(true);
            return;
          }
          setViewportOpen((v) => !v);
        }}
        onOpenSettings={(tab) => {
          if (!tab && settingsOpen) {
            setSettingsOpen(false);
            return;
          }
          setSettingsTab(tab ?? (invalidAgentRoles.length > 0 ? 'agents' : 'providers'));
          setSettingsOpen(true);
          void refreshModelsAndCaps();
        }}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onOpenCommandPalette={() => setCommandOpen(true)}
      />

      {/* 2. Main Frameless Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">

        {activeNav === 'workbench' && (
          <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
            {sidebarOpen && (
              <ProjectSidebar
                projects={projects}
                activeProjectId={activeProjectId}
                busy={actionBusy}
                settingsOpen={settingsOpen}
                settingsAlert={
                  invalidAgentRoles.length > 0 ||
                  Boolean(capabilities && !capabilities.model_configured) ||
                  apiHealthy === false
                }
                onNewProject={startNewDesign}
                onSelectProject={(p) => void handleSelectProject(p)}
                onOpenSettings={() => {
                  setSettingsTab(invalidAgentRoles.length > 0 ? 'agents' : 'providers');
                  setSettingsOpen(true);
                  void refreshModelsAndCaps();
                }}
                onRenameProject={async (proj, nextName) => {
                  try {
                    const updated = await renameProject(proj.id, nextName);
                    setProjects((prev) => prev.map((p) => (p.id === proj.id ? updated : p)));
                    if (activeProjectId === proj.id) setActiveProjectName(updated.name);
                  } catch {
                    showToast('重命名失败');
                  }
                }}
                onDeleteProject={async (proj) => {
                  try {
                    await deleteProject(proj.id);
                    setProjects((prev) => prev.filter((p) => p.id !== proj.id));
                    if (activeProjectId === proj.id) startNewDesign();
                    showToast(`已删除「${proj.name}」`);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : '删除失败');
                  }
                }}
              />
            )}

            <div ref={workbenchRef} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
              <ChatWorkbench
                projectId={activeProjectId}
                projectRuns={projectRuns}
                liveRun={liveRun}
                liveRunDesign={liveRunDesign}
                liveParamDefs={effectivePreview.data?.param_defs ?? null}
                liveJob={liveJob}
                liveTools={liveTools}
                liveUserMessage={liveUserMessage}
                formDesign={formDesign}
                actionBusy={actionBusy}
                cancelling={cancelling}
                simConverged={simConverged}
                liveMetrics={liveMetrics}
                draftText={currentDraft}
                onDraftChange={setCurrentDraft}
                onSendPrompt={handleSendPrompt}
                onCancelRun={handleCancelRun}
                onSignalRun={async (kind, message) => {
                  if (!liveRun?.id) return;
                  try {
                    await sendRunSignal(liveRun.id, kind, message || '');
                    showToast(
                      kind === 'steer'
                        ? '已注入热插话引导，将在下一步自动生效'
                        : kind === 'pause'
                          ? '已发送暂停信号，当前步骤完成后暂停'
                          : '已恢复进程执行'
                    );
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : '发送进程信号失败');
                  }
                }}
                onCheckoutRevision={async (runId, rev) => {
                  const expectedPid = activeProjectIdRef.current;
                  try {
                    const res = await previewRunRevision(runId, rev);
                    if (activeProjectIdRef.current !== expectedPid) return;
                    setFormDesign(res.design);
                    setServerPreview(res.preview);
                    setPreferFormPreview(false);
                    setViewportOpen(true);
                    setViewportTab('preview');
                    showToast(`已切换到修订 #${rev} 预览（0 Token）`);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : `切换修订 #${rev} 失败`);
                  }
                }}
                onLiveDecision={(d) => void handleLiveDecision(d)}
                onEditParams={() => {
                  setViewportOpen(true);
                  setInspectorOpen(true);
                  setInspectorTab('params');
                }}
                modelConfigs={modelConfigs}
                selectedModelConfigId={effectiveSelectedModelConfigId}
                onSelectModelConfig={handleSelectComposerModel}
                reasoningDepth={reasoningDepth}
                onSelectReasoningDepth={handleSelectReasoningDepth}
                onOpenModelSettings={() => {
                  setSettingsTab('providers');
                  setSettingsOpen(true);
                  void refreshModelsAndCaps();
                }}
                supportsMultiAgent={supportsMultiAgent}
                agentModels={agentModels}
                invalidAgentRoles={invalidAgentRoles}
                onOpenRoleSettings={() => {
                  setSettingsTab('agents');
                  setSettingsOpen(true);
                  void refreshModelsAndCaps();
                }}
                capabilitiesError={capabilitiesError}
                onRetryCapabilities={() => void refreshModelsAndCaps()}
                sseNotice={sseNotice}
                loadedTemplate={loadedTemplate}
                onSubmitTemplateDesign={() => void handleSubmitDesignRun(formDesign)}
                getAgentBoardEntry={(runId) => agentBoard.getBoardEntry(activeProjectId, runId)}
                onLoadAgentBoard={(runId, opts) => {
                  if (activeProjectId) {
                    void agentBoard.loadBoard(activeProjectId, runId, opts);
                  }
                }}
              />

              {viewportOpen && (
                <>
                  <div
                    className={`fc-resizer ${resizing ? 'dragging' : ''}`}
                    onMouseDown={startResize}
                    title="拖动调整工作台分栏宽度"
                  />
                  <div
                    style={{ width: `${viewportPct}%` }}
                    className="flex min-h-0 shrink-0 overflow-hidden"
                  >
                    <ErrorBoundary
                      title="右侧视口渲染异常"
                      description="CAD 或 3D 视图渲染发生错误，可点击重试或切换回 2D 视图。"
                      resetKey={`${activeProjectId ?? 'new'}-${viewportTab}`}
                      actionLabel="返回参数面板"
                      onFallbackAction={() => {
                        setCanvasViewMode('2d');
                        setInspectorOpen(true);
                        setInspectorTab('params');
                      }}
                    >
                      <ViewportPanel
                        canvasViewMode={canvasViewMode}
                        onChangeCanvasViewMode={(mode) => {
                          setCanvasViewMode(mode);
                          setViewportTab(mode === 'sim' ? 'sim' : 'preview');
                        }}
                        inspectorOpen={inspectorOpen}
                        inspectorTab={inspectorTab}
                        onChangeInspectorTab={setInspectorTab}
                        onOpenInspector={() => setInspectorOpen(true)}
                        onCloseInspector={() => setInspectorOpen(false)}
                        hasDesign={Boolean(
                          liveRunDesign ||
                            serverPreview ||
                            preferFormPreview ||
                            loadedTemplate ||
                            selectedVersionId ||
                            projectVersions.length > 0
                        )}
                        design={formDesign}
                        onChangeDesign={(next) => {
                          setFormDesign(next);
                          if (next.chip_type !== 'script') {
                            setServerPreview(null);
                            setPreferFormPreview(true);
                          }
                        }}
                        previewData={effectivePreview.data}
                        isServerPreview={effectivePreview.isServer}
                        simConverged={simConverged}
                        liveJob={liveJob}
                        liveMetrics={liveMetrics}
                        simImageUrls={simImageUrls}
                        simField3D={simField3D}
                        sim3DLoading={sim3DLoading}
                        onLoadSimField3D={() => void handleLoadSim3D()}
                        artifacts={liveArtifacts}
                        versions={projectVersions}
                        selectedVersionId={selectedVersionId}
                        onSelectVersion={(ver) => {
                          setSelectedVersionId(ver.id);
                          setFormDesign(ver.parameters);
                          if (ver.parameters.chip_type !== 'script') {
                            setServerPreview(null);
                            setPreferFormPreview(true);
                          } else {
                            setPreferFormPreview(false);
                          }
                          setViewportTab('preview');
                        }}
                        localMode={localMode}
                        solverConfigured={Boolean(capabilities?.solver_configured)}
                        hasPendingConfirmation={liveRun?.status === 'awaiting_confirmation'}
                        busy={actionBusy}
                        exportingDxf={exportingDxf}
                        cadBuffer={viewportBuffers.cad}
                        simBuffer={viewportBuffers.sim}
                        onDownloadArtifact={async (art) => {
                          try {
                            const blob = await fetchArtifactBlob(art.id);
                            const res = await saveBlobToDisk(blob, art.name);
                            if (res.canceled) return;
                            if (!res.ok) {
                              showToast(res.error ? `保存失败：${res.error}` : '保存文件失败');
                              return;
                            }
                            showToast(`已保存 ${art.name}`);
                          } catch {
                            showToast('下载文件失败');
                          }
                        }}
                        onOpenArtifactLocal={async (art) => {
                          try {
                            await openArtifactLocally(art.id);
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : '本机打开失败');
                          }
                        }}
                        onExportCurrentDxf={async () => {
                          if (exportingDxf) return;
                          setExportingDxf(true);
                          try {
                            const blob = await exportBackendDxf(sanitizeDesignForSubmit(formDesign));
                            const res = await saveBlobToDisk(blob, `${formDesign.chip_type}.dxf`);
                            if (res.canceled) return;
                            if (!res.ok) {
                              showToast(res.error ? `导出 DXF 失败：${res.error}` : '导出 DXF 失败');
                              return;
                            }
                            showToast('已导出标准 DXF');
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : '导出 DXF 失败');
                          } finally {
                            setExportingDxf(false);
                          }
                        }}
                        onSubmitDesignRun={(d) => void handleSubmitDesignRun(d)}
                        onApproveEditedPending={(d) => void handleLiveDecision('approve', d)}
                        onRunSimulation={(d) => void handleRunSimulation(d)}
                        onRequestScriptParamUpdate={(prompt) => void handleSendPrompt(prompt)}
                      />
                    </ErrorBoundary>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {activeNav === 'templates' && (
          <TemplatesView
            onApplyTemplate={(template) => {
              void handleApplyTemplate(template);
            }}
          />
        )}

        {activeNav === 'telemetry' && (
          <TelemetryView
            apiHealthy={apiHealthy}
            onOpenProjectById={(pid) => {
              const found = projects.find((p) => p.id === pid);
              if (found) void handleSelectProject(found);
            }}
          />
        )}
      </div>

      {/* 3. Settings Dialog */}
      <SettingsDialog
        isOpen={settingsOpen}
        suppressEscape={commandOpen}
        needsApiSetup={Boolean(
          modelConfigsLoaded && !capabilities?.model_configured && modelConfigs.length === 0
        )}
        activeTab={settingsTab}
        onChangeTab={(tab) => {
          setSettingsTab(tab);
          if (tab === 'providers' || tab === 'agents') void refreshModelsAndCaps();
        }}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        onChangeTheme={setTheme}
        providers={modelProviders}
        modelConfigs={modelConfigs}
        modelConfigsLoading={modelConfigsLoading}
        onRefreshModels={refreshModelsAndCaps}
        capabilities={capabilities}
        reviewLevel={reviewLevel}
        onSelectReviewLevel={handleSelectReviewLevel}
        agentModels={agentModels}
        invalidAgentRoles={invalidAgentRoles}
        onChangeRoleModel={handleChangeRoleModel}
        onResetAllRoleModels={() => setAgentModels({})}
        apiHealthy={apiHealthy}
        localMode={localMode}
        apiBaseUrl={apiBaseUrl}
        authToken={getAuthToken()}
        onConnectServer={async (url, tok) => {
          resetSessionPreferences();
          setAuthToken(tok);
          setAuthRevision((r) => r + 1);
          const ok = await probeBackend(url);
          if (ok) {
            showToast('已连接并刷新服务');
          } else {
            showToast('连接服务失败，请检查地址或访问令牌');
          }
        }}
        onLogout={async () => {
          await logoutSession();
          clearWorkspace();
          activeProjectIdRef.current = null;
          setActiveProjectId(null);
          setActiveProjectName('新建设计');
          setDraftsByProject({});
          localStorage.removeItem(ACTIVE_PROJECT_KEY);
          localStorage.removeItem(ACTIVE_RUN_KEY);
          resetSessionPreferences();
          setAuthToken('');
          setAuthRevision((r) => r + 1);
          setCapabilities(null);
          setProjects([]);
          setModelConfigs([]);
          setModelConfigsLoaded(false);
          showToast('已清除本地凭证与协作缓存');
        }}
        onToast={showToast}
      />

      {/* 5. Ctrl+K Command Palette */}
      <CommandPalette
        isOpen={commandOpen}
        onClose={() => setCommandOpen(false)}
        projects={projects}
        theme={theme}
        onNewProject={() => {
          setSettingsOpen(false);
          startNewDesign();
        }}
        onSelectProject={(p) => {
          setSettingsOpen(false);
          void handleSelectProject(p);
        }}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onNavigate={(nav) => {
          setSettingsOpen(false);
          setActiveNav(nav);
        }}
        onOpenSettings={(tab) => {
          setSettingsTab(tab);
          setSettingsOpen(true);
          if (tab === 'providers' || tab === 'agents') void refreshModelsAndCaps();
        }}
      />

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 bottom-4 z-60 max-w-[min(460px,calc(100vw-32px))] break-words rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 py-2 text-[12px] leading-relaxed text-[var(--text)] shadow-[var(--shadow-lg)]"
        >
          {toast}
        </div>
      )}
    </div>
  );
};

export default App;
