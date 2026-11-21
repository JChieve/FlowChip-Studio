import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Folder,
  LayoutGrid,
  Sun,
  Moon,
  Menu,
  PanelLeft,
  PanelRight,
  Download,
  Maximize2,
  SquarePen,
  Trash2,
  KeyRound,
  Check,
  AlertTriangle,
  X,
  Cpu,
  MessageSquare,
  Layers,
} from 'lucide-react';
import {
  ArtifactItem,
  Capabilities,
  ChipType,
  Design,
  ModelConfigPublic,
  ModelProviderInfo,
  ModularSegment,
  ParamRow,
  PreviewData,
  ProjectSummary,
  RunSnapshot,
  SimulationJobResponse,
  ToolProgressItem,
  VersionRecord,
} from './types';
import {
  ApiError,
  checkHealth,
  computeClientPreview,
  createProject,
  renameProject,
  deleteProject,
  fetchArtifactBlob,
  fetchArtifactJson,
  fetchCapabilities,
  fetchModelConfigs,
  fetchModelProviders,
  fetchProjectRuns,
  fetchProjects,
  fetchProjectVersions,
  fetchRunSnapshot,
  fetchSimulationJob,
  getAuthToken,
  makeIdempotencyKey,
  setAuthToken,
  startAgentRun,
  startDesignRun,
  submitDecision,
  subscribeRunEvents,
} from './api';
import { ChipCanvas } from './components/ChipCanvas';
import { MarkdownMessage } from './components/MarkdownMessage';
import { ModelSettingsPage } from './components/ModelSettingsPage';
import {
  Composer,
  FileRow,
  LogoMark,
  ParamTableCard,
  PipelineStepper,
  ToolCallList,
} from './components/Widgets';
import { ClarificationCard, parseClarification } from './ClarificationCard';

const ChipCanvas3D = React.lazy(() => import('./components/ChipCanvas3D'));

const ACTIVE_RUN_STORAGE_KEY = 'fc-active-run-id';
const ACTIVE_PROJECT_STORAGE_KEY = 'fc-active-project-id';

const DEFAULT_DESIGN: Design = {
  chip_type: 'T_junction',
  geometry: {
    unit: 'um',
    continuous_channel_width: 100,
    continuous_channel_length: 625,
    dispersed_channel_width: 100,
    dispersed_channel_length: 500,
    outlet_width: 150,
    outlet_length: 500,
    channel_height: 50,
  },
  simulation: null,
};

function formatModularSegment(seg: ModularSegment): { name: string; detail: string } {
  const segType = seg.type || seg.kind || 'segment';
  if (segType === 'straight') {
    return {
      name: '直通道 (straight)',
      detail: `长 ${seg.length ?? '-'} μm · 宽 ${seg.width ?? '-'} μm`,
    };
  }
  if (segType === 'taper') {
    return {
      name: '渐缩/渐扩段 (taper)',
      detail: `长 ${seg.length ?? '-'} μm · 宽 ${seg.width_start ?? '-'} → ${seg.width_end ?? '-'} μm`,
    };
  }
  if (segType === 'serpentine') {
    return {
      name: '蛇形通道 (serpentine)',
      detail: `${seg.cycles ?? '-'} 周期 · 振幅 ${seg.amplitude ?? '-'} μm · 节距 ${seg.pitch ?? '-'} μm · 宽 ${seg.width ?? '-'} μm`,
    };
  }
  if (segType === 'side_inlet') {
    const sideMap: Record<string, string> = { top: '上方', bottom: '下方', both: '上下双侧' };
    const sideLabel = sideMap[String(seg.side || '')] || String(seg.side || '-');
    const angle = seg.angle_deg ?? seg.branch_angle_deg;
    return {
      name: '侧向入口 (side_inlet)',
      detail: `${sideLabel} · 宽 ${seg.width ?? '-'} μm · 支路长 ${seg.branch_length ?? '-'} μm${
        angle != null ? ` · 夹角 ${angle}°` : ''
      }`,
    };
  }
  return { name: String(segType), detail: JSON.stringify(seg) };
}

function designToParamRows(design: Design, isAiProposal = true): ParamRow[] {
  const g = design.geometry;
  const s = design.simulation;

  if (design.chip_type === 'modular') {
    const rows: ParamRow[] = [
      {
        label: '芯片类型',
        value: '模块化组合结构 (modular)',
        source: isAiProposal ? 'AI 识别' : '工程 DSL',
        isAi: isAiProposal,
      },
      { label: '通道高度', value: `${g.channel_height} μm`, source: '设计参数' },
    ];
    (g.segments || []).forEach((seg, idx) => {
      const { name, detail } = formatModularSegment(seg);
      rows.push({
        label: `第 ${idx + 1} 段 · ${name}`,
        value: detail,
        source: isAiProposal ? 'AI 生成' : '工程 DSL',
        isAi: isAiProposal,
      });
    });
    rows.push({
      label: '仿真类型',
      value: '仅生成 CAD（模块化结构）',
      source: '系统限制',
    });
    return rows;
  }

  const chipLabel =
    design.chip_type === 'T_junction'
      ? 'T 型液滴发生器 (T_junction)'
      : design.chip_type === 'Y_junction'
      ? 'Y 型混合器 (Y_junction)'
      : '直通道结构 (straight)';
  const rows: ParamRow[] = [
    { label: '芯片类型', value: chipLabel, source: isAiProposal ? 'AI 识别' : '手动设定', isAi: isAiProposal },
    {
      label: design.chip_type === 'T_junction' ? '水相/连续相入口宽度' : '入口 1 宽度',
      value: `${g.continuous_channel_width} μm`,
      source: '用户输入',
    },
    {
      label: design.chip_type === 'T_junction' ? '连续相入口长度' : '入口 1 长度',
      value: `${g.continuous_channel_length} μm`,
      source: '用户输入',
    },
  ];
  if (design.chip_type !== 'straight') {
    rows.push(
      {
        label: design.chip_type === 'T_junction' ? '油相/分散相入口宽度' : '入口 2 宽度',
        value: `${g.dispersed_channel_width ?? 100} μm`,
        source: '用户输入',
      },
      {
        label: design.chip_type === 'T_junction' ? '分散相入口长度' : '入口 2 长度',
        value: `${g.dispersed_channel_length ?? 800} μm`,
        source: '用户输入',
      }
    );
  }
  rows.push(
    { label: '出口宽度', value: `${g.outlet_width} μm`, source: '用户输入' },
    { label: '出口长度', value: `${g.outlet_length} μm`, source: '用户输入' },
    { label: '通道高度', value: `${g.channel_height} μm`, source: '用户输入' }
  );
  if (g.transition_angle_deg != null) {
    rows.push({ label: '变宽过渡角', value: `${g.transition_angle_deg}°`, source: '设计参数' });
  }
  if (g.branch_angle_deg != null) {
    rows.push({ label: '支路夹角', value: `${g.branch_angle_deg}°`, source: '设计参数' });
  }
  if (s) {
    rows.push(
      {
        label: '入口流量',
        value: `${s.inlet_flow_ul_min.join(' / ')} μL/min`,
        source: '设计参数',
      },
      {
        label: '流体物性 (ρ / μ)',
        value: `${s.density_kg_m3} kg/m³ · ${s.dynamic_viscosity_pa_s} Pa·s`,
        source: '设计参数',
      },
      {
        label: '仿真类型',
        value: '单相层流 · 稳态',
        source: isAiProposal ? 'AI 提议' : '手动设定',
        isAi: isAiProposal,
      }
    );
  } else {
    rows.push({
      label: '仿真类型',
      value: '仅生成 CAD（不运行求解器）',
      source: '用户选择',
    });
  }
  return rows;
}

export const App: React.FC = () => {
  // Theme state: follows system by default, persisted in localStorage
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('fc-theme');
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.body.dataset.theme = theme;
    localStorage.setItem('fc-theme', theme);
  }, [theme]);

  // Layout & View states
  const [view, setView] = useState<'home' | 'workspace' | 'models'>(() =>
    window.location.hash === '#workspace'
      ? 'workspace'
      : window.location.hash === '#models'
      ? 'models'
      : 'home'
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<'chat' | 'panel'>('chat');
  const [panelHidden, setPanelHidden] = useState(false);
  const [panelFullscreen, setPanelFullscreen] = useState(false);
  const [activeTab, setActiveTab] = useState<'preview' | 'sim' | 'params' | 'files' | 'versions'>('preview');
  const [previewMode, setPreviewMode] = useState<'2d' | '3d'>('2d');
  const [simField, setSimField] = useState<'velocity' | 'pressure' | 'streamlines'>('velocity');

  // Toast message
  const [toast, setToast] = useState<string | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  // Backend Connection & Capabilities state
  const [tokenInput, setTokenInput] = useState<string>(() => getAuthToken());
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showManualModal, setShowManualModal] = useState(false);
  const [showTemplateModal, setShowTemplateModal] = useState(false);

  // Universal LLM API Config state
  const [modelProviders, setModelProviders] = useState<ModelProviderInfo[]>([]);
  const [modelConfigs, setModelConfigs] = useState<ModelConfigPublic[]>([]);
  const [modelConfigsLoading, setModelConfigsLoading] = useState(false);
  const [selectedModelConfigId, setSelectedModelConfigId] = useState<string | null>(null);

  // Live backend project / run / job / version state
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() =>
    localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY)
  );
  const [activeProjectName, setActiveProjectName] = useState<string>('新项目');
  const [projectVersions, setProjectVersions] = useState<VersionRecord[]>([]);
  const [projectRuns, setProjectRuns] = useState<
    { id: string; message: string; answer: string | null; status: string; created_at: string }[]
  >([]);
  const [liveRun, setLiveRun] = useState<RunSnapshot | null>(null);
  const [liveJob, setLiveJob] = useState<SimulationJobResponse | null>(null);
  const [liveTools, setLiveTools] = useState<ToolProgressItem[]>([]);
  const [liveArtifacts, setLiveArtifacts] = useState<ArtifactItem[]>([]);
  const [serverPreview, setServerPreview] = useState<PreviewData | null>(null);
  const [simImageUrls, setSimImageUrls] = useState<{
    velocity?: string;
    pressure?: string;
    streamlines?: string;
  }>({});
  const [actionBusy, setActionBusy] = useState(false);
  const [liveUserMessage, setLiveUserMessage] = useState<string>('');
  const [projectSwitching, setProjectSwitching] = useState(false);
  const projectSwitchSeqRef = useRef(0);
  const decisionKeyRef = useRef<{ runId: string; decision: string; key: string } | null>(null);
  const sseCleanupRef = useRef<(() => void) | null>(null);
  const activeProjectIdRef = useRef<string | null>(activeProjectId);

  useEffect(() => {
    activeProjectIdRef.current = activeProjectId;
  }, [activeProjectId]);

  // Composer inputs
  const [homeInput, setHomeInput] = useState('');
  const [chatInput, setChatInput] = useState('');

  // Editable Design Parameters in "参数" tab & Manual Design modal
  const [formDesign, setFormDesign] = useState<Design>(DEFAULT_DESIGN);
  const [changedFields, setChangedFields] = useState<Set<string>>(() => new Set());

  const threadRef = useRef<HTMLDivElement | null>(null);

  const clearWorkspace = useCallback(() => {
    projectSwitchSeqRef.current += 1;
    setProjectSwitching(false);
    sseCleanupRef.current?.();
    setLiveRun(null);
    setLiveJob(null);
    setLiveTools([]);
    setLiveArtifacts([]);
    setServerPreview(null);
    setSimImageUrls({});
    setProjectVersions([]);
    setProjectRuns([]);
    setLiveUserMessage('');
    setFormDesign(DEFAULT_DESIGN);
    setChangedFields(new Set());
    localStorage.removeItem(ACTIVE_RUN_STORAGE_KEY);
  }, []);

  // Immediately create a new backend project and switch into a clean workspace
  const startNewDesign = useCallback(async () => {
    if (actionBusy) return;
    if (!apiHealthy || !getAuthToken()) {
      setShowAuthModal(true);
      showToast('请先连接后端并配置访问令牌');
      return;
    }

    setActionBusy(true);
    try {
      const timeLabel = new Date().toLocaleTimeString('zh-CN', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      const created = await createProject(`新建设计 ${timeLabel}`);
      activeProjectIdRef.current = created.id;
      clearWorkspace();
      setProjects((prev) => [created, ...prev]);
      setActiveProjectId(created.id);
      setActiveProjectName(created.name);
      localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, created.id);
      setMobileSidebarOpen(false);
      setMobilePane('chat');
      setView('workspace');
      showToast(`已新建项目：${created.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '新建项目失败');
    } finally {
      setActionBusy(false);
    }
  }, [actionBusy, apiHealthy, clearWorkspace, showToast]);

  // Keyboard shortcut: Ctrl/Cmd + K -> Create new design project immediately
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        void startNewDesign();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [startNewDesign]);

  // Load authenticated image blobs and preview.json when artifacts arrive
  const loadSimImages = useCallback(
    async (arts: ArtifactItem[], expectedProjectId?: string | null) => {
      const previewArt = arts.find((a) => a.name === 'preview.json');
      if (previewArt) {
        try {
          const pData = await fetchArtifactJson<PreviewData>(previewArt.id);
          if (expectedProjectId && activeProjectIdRef.current !== expectedProjectId) return;
          if (pData && Array.isArray(pData.outline)) {
            setServerPreview(pData);
          }
        } catch {
          // ignore
        }
      }
      const map: { velocity?: string; pressure?: string; streamlines?: string } = {};
      for (const a of arts) {
        if (a.name === 'velocity.png' || a.name === 'pressure.png' || a.name === 'streamlines.png') {
          try {
            const blob = await fetchArtifactBlob(a.id);
            if (expectedProjectId && activeProjectIdRef.current !== expectedProjectId) return;
            const url = URL.createObjectURL(blob);
            if (a.name === 'velocity.png') map.velocity = url;
            if (a.name === 'pressure.png') map.pressure = url;
            if (a.name === 'streamlines.png') map.streamlines = url;
          } catch {
            // ignore
          }
        }
      }
      if (expectedProjectId && activeProjectIdRef.current !== expectedProjectId) return;
      if (Object.keys(map).length > 0) {
        setSimImageUrls((prev) => ({ ...prev, ...map }));
      }
    },
    []
  );

  // Refresh job details and project versions
  const refreshProjectsAndTitle = useCallback(async (targetProjectId?: string | null) => {
    try {
      const projs = await fetchProjects();
      setProjects(projs);
      if (targetProjectId && localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY) === targetProjectId) {
        const matched = projs.find((p) => p.id === targetProjectId);
        if (matched) {
          setActiveProjectName(matched.name);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  // Refresh job details and project versions
  const syncJobAndProject = useCallback(
    async (jobId: string | null, projectId: string | null, refreshProject = true) => {
      if (jobId) {
        try {
          const job = await fetchSimulationJob(jobId);
          if (projectId && activeProjectIdRef.current !== projectId) return;
          setLiveJob(job);
          if (job.artifacts?.length) {
            setLiveArtifacts(job.artifacts);
            await loadSimImages(job.artifacts, projectId);
          }
        } catch {
          // ignore
        }
      }
      if (projectId && refreshProject && activeProjectIdRef.current === projectId) {
        void refreshProjectsAndTitle(projectId);
        try {
          const [vers, runsList] = await Promise.all([
            fetchProjectVersions(projectId),
            fetchProjectRuns(projectId),
          ]);
          if (activeProjectIdRef.current !== projectId) return;
          setProjectVersions(vers);
          setProjectRuns(runsList);
          if (vers.length > 0) {
            setFormDesign(vers[0].parameters);
          }
        } catch {
          // ignore
        }
      }
    },
    [loadSimImages, refreshProjectsAndTitle]
  );

  // Connect SSE to a live run
  const attachRunSSE = useCallback(
    (snapshot: RunSnapshot) => {
      if (snapshot.project_id !== activeProjectIdRef.current) {
        return;
      }
      sseCleanupRef.current?.();
      setLiveRun(snapshot);
      localStorage.setItem(ACTIVE_RUN_STORAGE_KEY, snapshot.id);
      if (snapshot.pending?.parameters) {
        setFormDesign(snapshot.pending.parameters);
      }
      if (snapshot.project_id) {
        void syncJobAndProject(snapshot.job_id ?? null, snapshot.project_id ?? null);
      }

      const terminal = new Set(['completed', 'failed', 'rejected', 'needs_input']);
      if (terminal.has(snapshot.status)) {
        return;
      }

      const unsubscribe = subscribeRunEvents(snapshot.id, snapshot.last_event_id, {
        onStatus: (status) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setLiveRun((prev) => (prev ? { ...prev, status } : prev));
          if (status === 'awaiting_confirmation' || terminal.has(status)) {
            void refreshProjectsAndTitle(snapshot.project_id);
          }
          if (terminal.has(status)) {
            void fetchRunSnapshot(snapshot.id).then((fresh) => {
              if (fresh.project_id !== activeProjectIdRef.current) return;
              setLiveRun(fresh);
              void syncJobAndProject(fresh.job_id, fresh.project_id);
            });
          }
        },
        onAssistantMessage: (text) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setLiveRun((prev) => (prev ? { ...prev, answer: text } : prev));
        },
        onDecisionRequired: (pending) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setLiveRun((prev) =>
            prev ? { ...prev, status: 'awaiting_confirmation', pending } : prev
          );
          if (pending?.parameters) {
            setFormDesign(pending.parameters);
          }
          void refreshProjectsAndTitle(snapshot.project_id);
        },
        onToolProgress: (ev) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setLiveTools((prev) => {
            const title =
              ev.tool === 'build_cad' ? '生成 CAD 几何 (MCP)' : 'COMSOL 层流仿真';
            const meta = `${ev.tool} → ${ev.job_id ? ev.job_id.slice(0, 8) : ''} · ${
              ev.state === 'completed'
                ? '已完成'
                : ev.state === 'failed'
                ? ev.error || '失败'
                : ev.state === 'running'
                ? '运行中'
                : '排队中'
            }`;
            const existingIdx = prev.findIndex((t) => t.tool === ev.tool);
            const item: ToolProgressItem = {
              id: `${ev.tool}-${ev.job_id || 'job'}`,
              tool: ev.tool,
              title,
              meta,
              state: ev.state,
              job_id: ev.job_id,
              error: ev.error,
            };
            if (existingIdx >= 0) {
              const copy = [...prev];
              copy[existingIdx] = item;
              return copy;
            }
            return [...prev, item];
          });
          if (ev.job_id) {
            void syncJobAndProject(ev.job_id, snapshot.project_id);
          }
        },
        onArtifactReady: (art) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setLiveArtifacts((prev) => {
            if (prev.some((a) => a.id === art.id)) return prev;
            return [...prev, art];
          });
          if (art.name === 'preview.json') {
            void fetchArtifactJson<PreviewData>(art.id)
              .then((pData) => {
                if (snapshot.project_id !== activeProjectIdRef.current) return;
                if (pData && Array.isArray(pData.outline)) {
                  setServerPreview(pData);
                }
              })
              .catch(() => {});
          }
        },
        onRunError: (code) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setLiveRun((prev) => (prev ? { ...prev, status: 'failed', error: code } : prev));
          showToast(`运行异常: ${code}`);
        },
        onSnapshotRefresh: (fresh) => {
          if (fresh.project_id !== activeProjectIdRef.current) return;
          setLiveRun(fresh);
          void syncJobAndProject(fresh.job_id, fresh.project_id);
        },
      });

      sseCleanupRef.current = unsubscribe;
    },
    [syncJobAndProject, refreshProjectsAndTitle, showToast]
  );

  // Probe backend health & capabilities on startup or token change
  const probeBackend = useCallback(async () => {
    try {
      await checkHealth();
      setApiHealthy(true);
    } catch {
      setApiHealthy(false);
      return;
    }

    if (!getAuthToken()) {
      setCapabilities(null);
      return;
    }

    try {
      const caps = await fetchCapabilities();
      setCapabilities(caps);
      const [projs, providersList, configsList] = await Promise.all([
        fetchProjects(),
        fetchModelProviders().catch(() => [] as ModelProviderInfo[]),
        fetchModelConfigs().catch(() => [] as ModelConfigPublic[]),
      ]);
      setProjects(projs);

      const savedProjectId = localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY);
      if (savedProjectId && !projs.some((item) => item.id === savedProjectId)) {
        activeProjectIdRef.current = null;
        clearWorkspace();
        setActiveProjectId(null);
        setActiveProjectName('新项目');
        localStorage.removeItem(ACTIVE_PROJECT_STORAGE_KEY);
      }
      if (providersList.length > 0) setModelProviders(providersList);
      setModelConfigs(configsList);

      // Restore active project and active run across page refresh
      const savedRunId = localStorage.getItem(ACTIVE_RUN_STORAGE_KEY);
      if (savedRunId) {
        try {
          const snap = await fetchRunSnapshot(savedRunId);
          activeProjectIdRef.current = snap.project_id;
          setActiveProjectId(snap.project_id);
          const foundProj = projs.find((p) => p.id === snap.project_id);
          if (foundProj) setActiveProjectName(foundProj.name);
          setView('workspace');

          attachRunSSE(snap);
        } catch {
          localStorage.removeItem(ACTIVE_RUN_STORAGE_KEY);
          clearWorkspace();
        }
      } else if (savedProjectId && projs.some((p) => p.id === savedProjectId)) {
        activeProjectIdRef.current = savedProjectId;
        setActiveProjectId(savedProjectId);
        setActiveProjectName(projs.find((p) => p.id === savedProjectId)?.name || '新项目');
        setView('workspace');
        const runs = await fetchProjectRuns(savedProjectId);
        if (activeProjectIdRef.current !== savedProjectId) return;
        if (runs.length > 0) {
          const snap = await fetchRunSnapshot(runs[0].id);
          if (activeProjectIdRef.current === savedProjectId) attachRunSSE(snap);
        } else {
          void syncJobAndProject(null, savedProjectId);
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setCapabilities(null);
      }
    }
  }, [attachRunSSE, syncJobAndProject, clearWorkspace]);

  const refreshModelConfigs = useCallback(async () => {
    if (!apiHealthy || !getAuthToken()) return;
    setModelConfigsLoading(true);
    try {
      const [providersList, configsList, caps] = await Promise.all([
        fetchModelProviders(),
        fetchModelConfigs(),
        fetchCapabilities(),
      ]);
      setModelProviders(providersList);
      setModelConfigs(configsList);
      setCapabilities(caps);
      setSelectedModelConfigId((prev) =>
        prev && !configsList.some((c) => c.id === prev) ? null : prev
      );
    } catch {
      // ignore
    } finally {
      setModelConfigsLoading(false);
    }
  }, [apiHealthy]);

  useEffect(() => {
    void probeBackend();
    return () => {
      sseCleanupRef.current?.();
    };
  }, [probeBackend]);

  // Ensure a backend project exists before starting a run
  const ensureBackendProject = async (
    preferredName?: string,
    forceNew = false
  ): Promise<string> => {
    if (!forceNew && activeProjectId && projects.some((p) => p.id === activeProjectId)) {
      return activeProjectId;
    }
    const name = preferredName?.slice(0, 60) || '微流控芯片设计项目';
    const created = await createProject(name);
    activeProjectIdRef.current = created.id;
    setProjects((prev) => [created, ...prev]);
    setActiveProjectId(created.id);
    setActiveProjectName(created.name);
    localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, created.id);
    return created.id;
  };

  // Switch to a cloud project cleanly with loading state & stale-response guard
  const handleSelectProject = async (proj: ProjectSummary) => {
    clearWorkspace();
    const seq = projectSwitchSeqRef.current;
    setProjectSwitching(true);
    activeProjectIdRef.current = proj.id;
    setActiveProjectId(proj.id);
    setActiveProjectName(proj.name);
    localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, proj.id);
    setMobileSidebarOpen(false);
    setMobilePane('chat');
    setView('workspace');

    try {
      const [vers, runsList] = await Promise.all([
        fetchProjectVersions(proj.id),
        fetchProjectRuns(proj.id),
      ]);
      if (seq !== projectSwitchSeqRef.current) return;
      setProjectVersions(vers);
      setProjectRuns(runsList);
      if (vers.length > 0) {
        setFormDesign(vers[0].parameters);
      }
      if (runsList.length > 0) {
        const snap = await fetchRunSnapshot(runsList[0].id);
        if (seq !== projectSwitchSeqRef.current) return;
        if (snap.job_id) {
          await syncJobAndProject(snap.job_id, proj.id, false);
          if (seq !== projectSwitchSeqRef.current) return;
        }
        attachRunSSE(snap);
      }
    } catch {
      if (seq === projectSwitchSeqRef.current) {
        showToast('加载项目记录失败');
      }
    } finally {
      if (seq === projectSwitchSeqRef.current) {
        setProjectSwitching(false);
      }
    }
  };

  // Delete a backend project
  const handleDeleteProject = async (proj: ProjectSummary) => {
    if (!window.confirm(`确定要删除项目「${proj.name}」吗？相关设计与产物记录将被永久移除。`)) {
      return;
    }
    try {
      await deleteProject(proj.id);
      setProjects((prev) => prev.filter((p) => p.id !== proj.id));
      if (activeProjectIdRef.current === proj.id) {
        activeProjectIdRef.current = null;
        clearWorkspace();
        setActiveProjectId(null);
        setActiveProjectName('新项目');
        localStorage.removeItem(ACTIVE_PROJECT_STORAGE_KEY);
        setView('home');
      }
      showToast(`已删除项目「${proj.name}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除项目失败');
    }
  };

  // Start a natural language Agent run (or fallback if model not configured)
  const handleSendPrompt = async (promptText: string, forceNewProject = false) => {
    const clean = promptText.trim();
    if (!clean) return;
    setView('workspace');
    setHomeInput('');
    setChatInput('');

    // If connected to backend with valid token
    if (apiHealthy && getAuthToken()) {
      if (capabilities && !capabilities.model_configured) {
        showToast('尚未配置大模型 API，请先在「模型与 API 接入」中配置或使用参数化建模');
        setView('models');
        return;
      }
      setActionBusy(true);
      try {
        if (forceNewProject) {
          activeProjectIdRef.current = null;
          clearWorkspace();
        }
        setLiveUserMessage(clean);
        const pid = await ensureBackendProject('未命名芯片设计', forceNewProject);
        const isSameProject = !forceNewProject && activeProjectId === pid;
        setLiveTools([]);
        setLiveArtifacts([]);
        setLiveJob(null);
        setSimImageUrls({});
        const snap = await startAgentRun(pid, {
          message: clean,
          thread_id:
            isSameProject && liveRun && liveRun.project_id === pid && liveRun.status === 'needs_input'
              ? liveRun.thread_id
              : undefined,
          parent_version_id: isSameProject
            ? liveRun?.version_id || projectVersions[0]?.id || undefined
            : undefined,
          model_config_id: selectedModelConfigId || undefined,
        });
        setProjectRuns((prev) => [
          {
            id: snap.id,
            message: clean,
            answer: snap.answer,
            status: snap.status,
            created_at: snap.created_at,
          },
          ...prev.filter((r) => r.id !== snap.id),
        ]);
        attachRunSSE(snap);
      } catch (err) {
        if (err instanceof ApiError && err.detail.includes('MODEL_NOT_CONFIGURED')) {
          showToast('模型未配置 (MODEL_NOT_CONFIGURED)，请先配置大模型 API');
          setView('models');
        } else {
          showToast(err instanceof Error ? err.message : '请求失败');
        }
      } finally {
        setActionBusy(false);
      }
      return;
    }

    setShowAuthModal(true);
    showToast('请先连接后端并配置访问令牌');
  };

  // Start a manual structured Design run (POST /api/projects/{id}/design-runs)
  const handleStartDesignRun = async (designToSubmit: Design) => {
    setView('workspace');
    setShowManualModal(false);

    if (apiHealthy && getAuthToken()) {
      setActionBusy(true);
      const manualLabel = `参数化建模：${designToSubmit.chip_type}`;
      setLiveUserMessage(manualLabel);
      try {
        const pid = await ensureBackendProject(`${designToSubmit.chip_type} 参数化设计`);
        activeProjectIdRef.current = pid;
        setLiveTools([]);
        setLiveArtifacts([]);
        setLiveJob(null);
        setServerPreview(null);
        setLiveRun(null);
        setFormDesign(designToSubmit);
        setSimImageUrls({});
        const snap = await startDesignRun(pid, designToSubmit);
        setProjectRuns((prev) => [
          {
            id: snap.id,
            message: manualLabel,
            answer: snap.answer,
            status: snap.status,
            created_at: snap.created_at,
          },
          ...prev.filter((r) => r.id !== snap.id),
        ]);
        attachRunSSE(snap);
        showToast('参数已提交，请核对参数确认卡并点击“确认并生成”');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '提交设计参数失败');
      } finally {
        setActionBusy(false);
      }
      return;
    }

    setShowAuthModal(true);
    showToast('请先连接后端并配置访问令牌');
  };

  // Approve or reject a pending backend run decision
  const handleLiveDecision = async (
    decision: 'approve' | 'reject',
    overrideDesign?: Design
  ) => {
    if (!liveRun || !liveRun.pending) return;
    setActionBusy(true);
    try {
      // Reuse idempotency key for identical retry on the same run decision
      if (
        !decisionKeyRef.current ||
        decisionKeyRef.current.runId !== liveRun.id ||
        decisionKeyRef.current.decision !== decision
      ) {
        decisionKeyRef.current = {
          runId: liveRun.id,
          decision,
          key: makeIdempotencyKey(),
        };
      }
      const snap = await submitDecision(
        liveRun.id,
        {
          decision_id: liveRun.pending.decision_id,
          decision,
          parameters: decision === 'approve' ? overrideDesign : undefined,
        },
        decisionKeyRef.current.key
      );
      if (decision === 'approve') {
        setServerPreview(null);
      }
      attachRunSSE(snap);
      showToast(decision === 'approve' ? '已批准并启动 CAD / 仿真工程任务' : '已拒绝该参数方案');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '操作失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRenameProject = async (proj: ProjectSummary) => {
    const nextName = window.prompt('请输入新的项目名称', proj.name)?.trim();
    if (!nextName || nextName === proj.name) return;
    try {
      const updated = await renameProject(proj.id, nextName);
      setProjects((prev) =>
        prev.map((p) => (p.id === proj.id ? { ...p, name: updated.name } : p))
      );
      if (activeProjectIdRef.current === proj.id) {
        setActiveProjectName(updated.name);
      }
      showToast(`已重命名为：${updated.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重命名失败');
    }
  };
  // Download only artifacts registered by the backend.
  const handleDownloadArtifact = async (art: ArtifactItem) => {
    try {
      const blob = await fetchArtifactBlob(art.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = art.name;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '下载失败');
    }
  };

  // Compute PipelineStepper stage (0..4)
  const computePipelineStage = (): { index: number; hasError: boolean } => {
    if (liveRun) {
      switch (liveRun.status) {
        case 'queued':
        case 'parsing':
        case 'needs_input':
          return { index: 0, hasError: false };
        case 'awaiting_confirmation':
        case 'rejected':
          return { index: 1, hasError: false };
        case 'engineering': {
          const isSimStage =
            liveJob?.stage === 'submit_simulation' ||
            liveTools.some((t) => t.tool === 'submit_simulation');
          return { index: isSimStage ? 3 : 2, hasError: false };
        }
        case 'completed':
          return { index: 4, hasError: false };
        case 'failed':
          return { index: liveRun.version_id ? 3 : 0, hasError: true };
      }
    }
    return { index: 0, hasError: false };
  };

  const pipelineState = computePipelineStage();

  // Active preview data (only render after user confirmation; never preemptively preview pending proposals)
  const hasServerPreview = Boolean(serverPreview);
  const previewDesign: Design =
    liveRun?.status === 'awaiting_confirmation' && projectVersions.length > 0
      ? projectVersions[0].parameters
      : formDesign;
  const activePreviewData: PreviewData =
    serverPreview || computeClientPreview(previewDesign);

  // Determine simulation convergence state strictly per Design Spec 5.2 & Contract Rule 5
  const isLiveMode = Boolean(liveRun);
  const liveSimStatus = liveJob?.output?.simulation_status;
  const simConverged = isLiveMode
    ? liveSimStatus === 'succeeded' && liveJob?.output?.result?.converged === true
    : false;
  const simStatusText = isLiveMode
    ? liveSimStatus === 'not_requested'
      ? '仅生成 CAD（未请求仿真）'
      : liveSimStatus === 'unavailable' || liveJob?.error === 'SOLVER_NOT_CONFIGURED'
      ? '求解器未配置 (SOLVER_NOT_CONFIGURED) · 不显示模拟数值'
      : liveSimStatus === 'failed'
      ? `求解失败 (${liveJob?.error || 'SOLVER_FAILED'})`
      : liveRun?.status === 'engineering'
      ? '工程任务运行中…'
      : '尚未完成求解验证'
    : '尚未运行仿真';

  const liveMetrics = liveJob?.output?.result?.metrics;
  const displayMaxVelMmS = liveMetrics ? Number((liveMetrics.max_velocity_m_s * 1000).toFixed(2)) : 0;
  const displayPressureDropPa = liveMetrics ? Number(liveMetrics.pressure_drop_pa.toFixed(1)) : 0;
  const displayMassErrPct = liveMetrics ? Number((liveMetrics.mass_balance_error_fraction * 100).toFixed(3)) : 0;
  const hasDesign = Boolean(liveRun?.version_id || projectVersions.length || serverPreview);
  const versionLabel = liveRun?.version_id ? `ver_${liveRun.version_id.slice(0, 6)}` : '待确认';

  return (
    <div className={`app ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      {mobileSidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileSidebarOpen(false)}
        />
      )}
      {/* ================= Sidebar ================= */}
      <aside className={`sidebar ${mobileSidebarOpen ? 'mobile-open' : ''}`}>
        <div className="sidebar-top">
          <div className="brand">
            <div
              className="brand-name"
              onClick={() => {
                setMobileSidebarOpen(false);
                setView('home');
              }}
            >
              <span className="brand-mark">
                <LogoMark />
              </span>
              FlowChip Studio
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon sidebar-collapse-btn"
              onClick={() => setSidebarCollapsed(true)}
              title="收起侧栏"
            >
              <PanelLeft className="icon" />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon sidebar-mobile-close"
              onClick={() => setMobileSidebarOpen(false)}
              title="关闭菜单"
            >
              <X className="icon" />
            </button>
          </div>
          <button
            type="button"
            className="new-chat"
            disabled={actionBusy}
            onClick={() => void startNewDesign()}
          >
            <SquarePen className="icon" />
            新建设计
            <span className="kbd">Ctrl K</span>
          </button>
        </div>

        <nav className="nav">
          <button
            type="button"
            className={`nav-item ${view === 'workspace' ? 'active' : ''}`}
            onClick={() => {
              setMobileSidebarOpen(false);
              setView('workspace');
            }}
          >
            <Folder className="icon" />
            我的项目
            <span className="count">{projects.length}</span>
          </button>
          <button
            type="button"
            className="nav-item"
            onClick={() => {
              setMobileSidebarOpen(false);
              setShowTemplateModal(true);
            }}
          >
            <LayoutGrid className="icon" />
            结构模板库
            <span className="count">3 已就绪</span>
          </button>
          <button
            type="button"
            className={`nav-item ${view === 'models' ? 'active' : ''}`}
            onClick={() => {
              setMobileSidebarOpen(false);
              setView('models');
              void refreshModelConfigs();
            }}
          >
            <Cpu className="icon" />
            模型与 API 接入
            <span className="count">
              {modelConfigs.length > 0
                ? `${modelConfigs.length} 个`
                : capabilities?.model_configured
                ? '环境变量'
                : '未配置'}
            </span>
          </button>
        </nav>

        <div className="section-label">
          <span>{projects.length > 0 ? '云端项目' : '最近'}</span>
          {apiHealthy && (
            <span className="badge badge-success" style={{ height: 18, fontSize: 10 }}>
              API 在线
            </span>
          )}
        </div>
        <div className="history scroll">
          {projects.length > 0
            ? projects.map((proj) => (
                <div
                  key={proj.id}
                  className={`history-row ${activeProjectId === proj.id ? 'active' : ''}`}
                >
                  <button
                    type="button"
                    className={`history-item ${activeProjectId === proj.id ? 'active' : ''}`}
                    onClick={() => void handleSelectProject(proj)}
                  >
                    <span>{proj.name}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    title="重命名项目"
                    aria-label={`重命名项目 ${proj.name}`}
                    onClick={() => void handleRenameProject(proj)}
                  >
                    <SquarePen className="icon icon-sm" />
                  </button>
                  <button
                    type="button"
                    className="history-del"
                    title="删除项目"
                    aria-label={`删除项目 ${proj.name}`}
                    onClick={() => void handleDeleteProject(proj)}
                  >
                    <Trash2 className="icon icon-sm" />
                  </button>
                </div>
              ))
            : <div className="subtle" style={{ padding: 16 }}>暂无项目</div>}
        </div>

        <div className="sidebar-foot">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ width: '100%', justifyContent: 'space-between' }}
            onClick={() => setShowAuthModal(true)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <KeyRound className="icon icon-sm" />
              {getAuthToken() ? '已配置访问令牌' : '配置 API 访问令牌'}
            </span>
            <span
              className="dot"
              style={{
                color:
                  apiHealthy && getAuthToken()
                    ? 'var(--success)'
                    : apiHealthy
                    ? 'var(--warning)'
                    : 'var(--text-3)',
              }}
            />
          </button>
          <div className="user">
            <span className="avatar">用</span>
            <div className="user-meta">
              <div className="user-name">当前用户</div>
              <div className="user-plan">
                {apiHealthy && getAuthToken() ? '已配置后端访问' : '等待连接后端'}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              title="切换浅色/深色主题"
            >
              {theme === 'dark' ? <Sun className="icon" /> : <Moon className="icon" />}
            </button>
          </div>
        </div>
      </aside>

      {/* ================= Main ================= */}
      <main className="main">
        <header className={`topbar ${view === 'workspace' ? 'bordered' : ''}`}>
          <button
            type="button"
            className="btn btn-ghost btn-icon mobile-menu-btn"
            onClick={() => setMobileSidebarOpen(true)}
            title="打开侧边栏菜单"
          >
            <Menu className="icon" />
          </button>

          {sidebarCollapsed && (
            <button
              type="button"
              className="btn btn-ghost btn-icon desktop-expand-btn"
              onClick={() => setSidebarCollapsed(false)}
              title="展开侧栏"
            >
              <PanelLeft className="icon" />
            </button>
          )}

          {view === 'workspace' && (
            <div className="crumbs">
              <span className="crumbs-prefix">我的项目</span>
              <span className="sep crumbs-prefix">/</span>
              <strong>{activeProjectName}</strong>
              <span className="badge crumbs-ver" style={{ marginLeft: 6 }}>
                {liveRun?.version_id
                  ? `ver_${liveRun.version_id.slice(0, 6)}`
                  : '尚未生成版本'}
              </span>
            </div>
          )}

          {view === 'workspace' && (
            <PipelineStepper
              activeStageIndex={pipelineState.index}
              hasError={pipelineState.hasError}
            />
          )}

          <div className="topbar-right">
            {view === 'workspace' && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={!liveArtifacts.some((art) => art.name === 'report.md')}
                  onClick={() => {
                    const report = liveArtifacts.find((art) => art.name === 'report.md');
                    if (report) void handleDownloadArtifact(report);
                  }}
                >
                  <Download className="icon" />
                  导出报告
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon desktop-panel-toggle"
                  onClick={() => setPanelHidden((h) => !h)}
                  title="显示/隐藏产物面板"
                >
                  <PanelRight className="icon" />
                </button>
              </>
            )}
          </div>
        </header>

        {/* ================= Home / Empty State ================= */}
        {view === 'home' ? (
          <section className="home">
            <div className="home-inner fade-in">
              <div className="home-eyebrow">
                <span className="badge badge-accent">新</span>
                {capabilities?.solver_configured ? '求解器已配置' : 'CAD 结构设计'}
                {capabilities && !capabilities.model_configured && (
                  <button
                    type="button"
                    className="badge badge-warning"
                    style={{ marginLeft: 4, cursor: 'pointer', border: 'none' }}
                    onClick={() => setView('models')}
                    title="点击前往配置大模型 API"
                  >
                    LLM 未配置 · 点击接入
                  </button>
                )}
              </div>
              <h1>今天想设计什么芯片？</h1>
              <p className="lead">
                用自然语言描述结构与目标，我会完成参数提取、CAD 绘图、COMSOL 仿真与优化建议。
              </p>

              <Composer
                value={homeInput}
                onChange={setHomeInput}
                onSend={() => handleSendPrompt(homeInput, true)}
                rows={2}
                onOpenManualDesign={() => setShowManualModal(true)}
                modelConfigs={modelConfigs}
                selectedModelConfigId={selectedModelConfigId}
                onSelectModelConfig={setSelectedModelConfigId}
                onOpenModelSettings={() => setView('models')}
                autoFocus
                placeholder="例如：设计一个 T 型液滴芯片，水相入口 100 μm，油相入口 100 μm，出口 150 μm，通道高度 50 μm…"
              />

              <div className="home-foot">仿真需要已配置的求解器，结果通过验证后显示。</div>
            </div>
          </section>
        ) : view === 'models' ? (
          <ModelSettingsPage
            providers={modelProviders}
            configs={modelConfigs}
            loading={modelConfigsLoading}
            apiHealthy={apiHealthy}
            hasAuthToken={Boolean(getAuthToken())}
            onRefresh={refreshModelConfigs}
            onOpenAuthModal={() => setShowAuthModal(true)}
            onShowToast={showToast}
          />
        ) : (
          /* ================= Workspace (Chat + Artifact Panel) ================= */
          <>
            <div className="mobile-pane-bar">
              <button
                type="button"
                className={`mobile-pane-tab ${mobilePane === 'chat' ? 'active' : ''}`}
                onClick={() => setMobilePane('chat')}
              >
                <MessageSquare className="icon icon-sm" />
                对话
              </button>
              <button
                type="button"
                className={`mobile-pane-tab ${mobilePane === 'panel' ? 'active' : ''}`}
                onClick={() => setMobilePane('panel')}
              >
                <Layers className="icon icon-sm" />
                预览与产物
                {liveArtifacts.length > 0 && (
                  <span className="badge badge-accent" style={{ height: 18, padding: '0 6px' }}>
                    {liveArtifacts.length}
                  </span>
                )}
              </button>
            </div>
            <section
              className={`workspace ${panelHidden ? 'panel-hidden' : ''} ${
                panelFullscreen ? 'panel-fullscreen' : ''
              } mobile-show-${mobilePane}`}
            >
            {/* ---------- Chat Column ---------- */}
            <div className="chat">
              <div className="thread scroll" ref={threadRef}>
                <div className="thread-inner">
                  {liveRun ? (
                    /* ---------- Live Backend Run Thread ---------- */
                    <>
                      {projectRuns
                        .filter((r) => r.id !== liveRun.id)
                        .slice(0, 5)
                        .reverse()
                        .map((r) => (
                          <React.Fragment key={r.id}>
                            <div className="msg-user">{r.message}</div>
                            {r.answer && (
                              <div className="msg-agent">
                                <div className="agent-avatar">
                                  <LogoMark />
                                </div>
                                <div className="msg-body">
                                  <MarkdownMessage content={parseClarification(r.answer).cleanText} />
                                </div>
                              </div>
                            )}
                          </React.Fragment>
                        ))}

                      <div className="msg-user">
                        {projectRuns.find((r) => r.id === liveRun.id)?.message ||
                          liveUserMessage ||
                          '参数化建模请求'}
                      </div>

                      <div className="msg-agent">
                        <div className="agent-avatar">
                          <LogoMark />
                        </div>
                        <div className="msg-body">
                          {(() => {
                            const rawAnswer =
                              liveRun.answer ||
                              (liveRun.status === 'queued' || liveRun.status === 'parsing'
                                ? '正在解析设计需求并校验拓扑约束…'
                                : liveRun.status === 'rejected'
                                ? '该参数方案已被拒绝，可在下方重新描述需求。'
                                : liveRun.pending
                                ? '已整理出结构化设计参数，请核对后确认：'
                                : '正在同步任务状态…');
                            const { cleanText, questions } = parseClarification(rawAnswer);
                            return (
                              <>
                                <MarkdownMessage content={cleanText} />
                                {questions && (
                                  <ClarificationCard
                                    key={liveRun.id}
                                    questions={questions}
                                    disabled={actionBusy}
                                    onSubmit={(text) => void handleSendPrompt(text)}
                                  />
                                )}
                              </>
                            );
                          })()}

                          {(liveRun.pending || liveRun.version_id) && (
                            <ParamTableCard
                              title="结构参数表"
                              versionBadge={
                                liveRun.version_id
                                  ? `ver_${liveRun.version_id.slice(0, 6)}`
                                  : '待确认'
                              }
                              status={
                                liveRun.status === 'awaiting_confirmation'
                                  ? 'awaiting'
                                  : liveRun.status === 'rejected'
                                  ? 'rejected'
                                  : 'confirmed'
                              }
                              rows={designToParamRows(
                                liveRun.pending?.parameters || formDesign,
                                false
                              )}
                              decidedText={
                                liveRun.status === 'rejected' ? '已拒绝该方案' : '已确认并进入工程队列'
                              }
                              busy={actionBusy}
                              onApprove={() => handleLiveDecision('approve')}
                              onReject={() => handleLiveDecision('reject')}
                              onEditParams={() => {
                                setActiveTab('params');
                                setMobilePane('panel');
                              }}
                            />
                          )}

                          <ToolCallList items={liveTools} />

                          {liveRun.error && (
                            <div
                              className="card"
                              style={{
                                padding: '12px 16px',
                                borderColor: 'var(--danger)',
                                background: 'var(--danger-soft)',
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 8,
                                  color: 'var(--danger)',
                                  fontWeight: 500,
                                }}
                              >
                                <AlertTriangle className="icon icon-sm" />
                                运行状态：{liveRun.error}
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4 }}>
                                {liveRun.error === 'SOLVER_NOT_CONFIGURED'
                                  ? '当前服务器未配置 COMSOL 求解器可执行文件，因此不显示模拟流场数值；但 MCP 生成的 CAD (geometry.dxf) 已就绪并可在右侧“文件”面板下载。'
                                  : '请检查参数约束或稍后重试。'}
                              </div>
                            </div>
                          )}

                          {simConverged && liveMetrics && (
                            <>
                              <p>
                                仿真已完成并通过流量守恒检查（误差{' '}
                                {(liveMetrics.mass_balance_error_fraction * 100).toFixed(2)}%）。关键结果：
                              </p>
                              <div className="inline-metrics">
                                <div>
                                  <div className="im-k">最大流速</div>
                                  <div className="im-v">
                                    {(liveMetrics.max_velocity_m_s * 1000).toFixed(2)}
                                    <small>mm/s</small>
                                  </div>
                                </div>
                                <div>
                                  <div className="im-k">入口-出口压降</div>
                                  <div className="im-v">
                                    {liveMetrics.pressure_drop_pa.toFixed(1)}
                                    <small>Pa</small>
                                  </div>
                                </div>
                                <div>
                                  <div className="im-k">网格加密误差</div>
                                  <div className="im-v">
                                    {(liveMetrics.mesh_refinement_delta_fraction * 100).toFixed(2)}
                                    <small>%</small>
                                  </div>
                                </div>
                              </div>
                            </>
                          )}

                          {liveJob?.output?.analysis && (
                            <div className="card" style={{ padding: '12px 16px' }}>
                              <div className="card-title" style={{ marginBottom: 6 }}>
                                AI 仿真结果解读（待复算验证）
                              </div>
                              <MarkdownMessage
                                content={liveJob.output.analysis}
                                className="md-analysis"
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    </>
                  ) : liveUserMessage && actionBusy ? (
                    <>
                      <div className="msg-user">{liveUserMessage}</div>
                      <div className="msg-agent">
                        <div className="agent-avatar"><LogoMark /></div>
                        <div className="msg-body">
                          <p>正在解析设计需求并校验拓扑约束…</p>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="msg-agent">
                      <div className="agent-avatar">
                        <LogoMark />
                      </div>
                      <div className="msg-body">
                        <p>暂无设计记录。输入芯片需求，或提交结构参数开始设计。</p>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="chat-foot">
                <Composer
                  value={chatInput}
                  onChange={setChatInput}
                  onSend={() => handleSendPrompt(chatInput)}
                  rows={1}
                  disabled={actionBusy}
                  onOpenManualDesign={() => setShowManualModal(true)}
                  modelConfigs={modelConfigs}
                  selectedModelConfigId={selectedModelConfigId}
                  onSelectModelConfig={setSelectedModelConfigId}
                  onOpenModelSettings={() => setView('models')}
                />
                <div className="disclaimer">
                  AI 建议须经仿真验证。物理参数来源可在“参数”面板中追溯。
                </div>
              </div>
            </div>

            {/* ---------- Artifact Panel ---------- */}
            <aside className="panel">
              <div className="panel-head">
                <div className="tabs">
                  <button
                    type="button"
                    className={`tab ${activeTab === 'preview' ? 'active' : ''}`}
                    onClick={() => setActiveTab('preview')}
                  >
                    芯片预览
                  </button>
                  <button
                    type="button"
                    className={`tab ${activeTab === 'sim' ? 'active' : ''}`}
                    onClick={() => setActiveTab('sim')}
                  >
                    仿真结果
                  </button>
                  <button
                    type="button"
                    className={`tab ${activeTab === 'params' ? 'active' : ''}`}
                    onClick={() => setActiveTab('params')}
                  >
                    参数
                  </button>
                  <button
                    type="button"
                    className={`tab ${activeTab === 'files' ? 'active' : ''}`}
                    onClick={() => setActiveTab('files')}
                  >
                    文件
                    {liveArtifacts.length > 0 && (
                      <span className="badge badge-accent" style={{ height: 18, padding: '0 6px' }}>
                        {liveArtifacts.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`tab ${activeTab === 'versions' ? 'active' : ''}`}
                    onClick={() => setActiveTab('versions')}
                  >
                    版本
                  </button>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    title="下载 DXF 几何文件"
                    disabled={!liveArtifacts.some((art) => art.name.endsWith('.dxf'))}
                    onClick={() => {
                      const dxfArt = liveArtifacts.find((art) => art.name.endsWith('.dxf'));
                      if (dxfArt) void handleDownloadArtifact(dxfArt);
                    }}
                  >
                    <Download className="icon" />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    title="全屏/还原产物面板"
                    onClick={() => setPanelFullscreen((f) => !f)}
                  >
                    <Maximize2 className="icon" />
                  </button>
                </div>
              </div>

              <div className="panel-body">
                {/* 1. 芯片预览 Tab (2D / 3D) */}
                {activeTab === 'preview' && (
                  <div className="pane">
                    {projectSwitching ? (
                      <div className={`canvas canvas-loading ${previewMode === '3d' ? 'canvas-3d' : ''}`}>
                        <div className="canvas-loading-card">
                          <div className="canvas-loading-ring" />
                          <div className="canvas-loading-title">正在加载芯片预览…</div>
                          <div className="canvas-loading-sub">{activeProjectName}</div>
                        </div>
                      </div>
                    ) : hasDesign ? (
                      previewMode === '3d' ? (
                        <React.Suspense
                          fallback={
                            <div className="canvas canvas-loading canvas-3d">
                              <div className="canvas-loading-card">
                                <div className="canvas-loading-ring" />
                                <div className="canvas-loading-title">正在加载 3D 光学引擎…</div>
                              </div>
                            </div>
                          }
                        >
                          <ChipCanvas3D
                            design={previewDesign}
                            previewData={activePreviewData}
                            versionLabel={versionLabel}
                            geometryId={liveJob?.output?.geometry_id}
                            onSwitchTo2D={() => setPreviewMode('2d')}
                          />
                        </React.Suspense>
                      ) : (
                        <ChipCanvas
                          mode="preview"
                          design={previewDesign}
                          previewData={activePreviewData}
                          preferServerOutline={hasServerPreview}
                          versionLabel={versionLabel}
                          geometryId={liveJob?.output?.geometry_id}
                          onSwitchTo3D={() => setPreviewMode('3d')}
                        />
                      )
                    ) : (
                      <div className="pane-section subtle">
                        {liveRun?.status === 'awaiting_confirmation'
                          ? '请在左侧核对参数并点击「确认并生成」后查看 2D / 3D 预览。'
                          : '提交并确认设计参数后显示 2D / 3D 预览。'}
                      </div>
                    )}
                  </div>
                )}

                {/* 2. 仿真结果 Tab */}
                {activeTab === 'sim' && (
                  <div className="pane">
                    {projectSwitching ? (
                      <div className="canvas canvas-loading">
                        <div className="canvas-loading-card">
                          <div className="canvas-loading-ring" />
                          <div className="canvas-loading-title">正在加载仿真结果…</div>
                          <div className="canvas-loading-sub">{activeProjectName}</div>
                        </div>
                      </div>
                    ) : (
                    <ChipCanvas
                      mode="simulation"
                      design={formDesign}
                      previewData={activePreviewData}
                      versionLabel={versionLabel}
                      simConverged={simConverged}
                      simStatusText={simStatusText}
                      simField={simField}
                      onChangeSimField={setSimField}
                      simImageUrls={simImageUrls}
                    />
                    )}
                    <div className="pane-section">
                      <div className="pane-section-title">
                        <span>关键指标</span>
                        <span className="mono subtle">
                          {liveJob?.id ? `job_${liveJob.id.slice(0, 8)}` : '暂无任务'}
                        </span>
                      </div>
                      {simConverged ? (
                        <div className="metrics">
                          <div className="metric">
                            <div className="im-k">最大流速</div>
                            <div className="im-v">
                              {displayMaxVelMmS}
                              <small>mm/s</small>
                            </div>
                          </div>
                          <div className="metric">
                            <div className="im-k">压降</div>
                            <div className="im-v">
                              {displayPressureDropPa}
                              <small>Pa</small>
                            </div>
                          </div>
                          <div className="metric">
                            <div className="im-k">流量守恒误差</div>
                            <div className="im-v">
                              {displayMassErrPct}
                              <small>%</small>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div
                          className="card"
                          style={{
                            padding: '14px 16px',
                            background: 'var(--surface-2)',
                            fontSize: 13,
                            color: 'var(--text-2)',
                          }}
                        >
                          {simStatusText ||
                            '当前作业未执行或未完成 COMSOL 实际求解验证，严格遵循需求 5.2 不展示未验证的模拟数值。'}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* 3. 参数 Tab */}
                {activeTab === 'params' && (
                  <div className="pane scroll">
                    <div className="form">
                      <div>
                        <div className="form-group-title">
                          <span>几何拓扑与尺寸</span>
                          <span className="mono">{formDesign.chip_type}</span>
                        </div>

                        <div className="field">
                          <div className="field-label">
                            结构类型
                            <span className="src-tag ai">模板库</span>
                          </div>
                          <label className="input">
                            <select
                              value={formDesign.chip_type}
                              onChange={(e) => {
                                const ct = e.target.value as ChipType;
                                setFormDesign((prev) => ({
                                  ...prev,
                                  chip_type: ct,
                                  geometry: {
                                    ...prev.geometry,
                                    outlet_width:
                                      ct === 'straight'
                                        ? prev.geometry.continuous_channel_width
                                        : prev.geometry.outlet_width,
                                    dispersed_channel_width:
                                      ct === 'straight' ? null : prev.geometry.dispersed_channel_width || 100,
                                    dispersed_channel_length:
                                      ct === 'straight' ? null : prev.geometry.dispersed_channel_length || 800,
                                  },
                                  simulation: prev.simulation
                                    ? {
                                        ...prev.simulation,
                                        inlet_flow_ul_min:
                                          ct === 'straight' ? [prev.simulation.inlet_flow_ul_min[0] || 2] : [2, 4],
                                      }
                                    : null,
                                }));
                              }}
                            >
                              <option value="T_junction">T 型结构 (T_junction)</option>
                              <option value="Y_junction">Y 型结构 (Y_junction)</option>
                              <option value="straight">直通道结构 (straight)</option>
                            </select>
                          </label>
                        </div>

                        <div className="field">
                          <div className="field-label">
                            水相/连续相入口宽度
                            <span className="src-tag">用户输入</span>
                          </div>
                          <label
                            className={`input ${
                              changedFields.has('continuous_channel_width') ? 'changed' : ''
                            }`}
                          >
                            <input
                              type="number"
                              value={formDesign.geometry.continuous_channel_width}
                              onChange={(e) => {
                                const val = Number(e.target.value) || 100;
                                setChangedFields((s) => new Set(s).add('continuous_channel_width'));
                                setFormDesign((prev) => ({
                                  ...prev,
                                  geometry: {
                                    ...prev.geometry,
                                    continuous_channel_width: val,
                                    outlet_width:
                                      prev.chip_type === 'straight' ? val : prev.geometry.outlet_width,
                                  },
                                }));
                              }}
                            />
                            <span className="unit">μm</span>
                          </label>
                        </div>

                        {formDesign.chip_type !== 'straight' && (
                          <div className="field">
                            <div className="field-label">
                              油相/分散相入口宽度
                              <span className="src-tag">用户输入</span>
                            </div>
                            <label
                              className={`input ${
                                changedFields.has('dispersed_channel_width') ? 'changed' : ''
                              }`}
                            >
                              <input
                                type="number"
                                value={formDesign.geometry.dispersed_channel_width ?? 100}
                                onChange={(e) => {
                                  const val = Number(e.target.value) || 100;
                                  setChangedFields((s) => new Set(s).add('dispersed_channel_width'));
                                  setFormDesign((prev) => ({
                                    ...prev,
                                    geometry: { ...prev.geometry, dispersed_channel_width: val },
                                  }));
                                }}
                              />
                              <span className="unit">μm</span>
                            </label>
                          </div>
                        )}

                        <div className="field">
                          <div className="field-label">
                            出口宽度
                            <span className="src-tag">用户输入</span>
                          </div>
                          <label
                            className={`input ${
                              changedFields.has('outlet_width') ? 'changed' : ''
                            }`}
                          >
                            <input
                              type="number"
                              value={formDesign.geometry.outlet_width}
                              onChange={(e) => {
                                const val = Number(e.target.value) || 100;
                                setChangedFields((s) => new Set(s).add('outlet_width'));
                                setFormDesign((prev) => ({
                                  ...prev,
                                  geometry: {
                                    ...prev.geometry,
                                    outlet_width: val,
                                    continuous_channel_width:
                                      prev.chip_type === 'straight'
                                        ? val
                                        : prev.geometry.continuous_channel_width,
                                  },
                                }));
                              }}
                            />
                            <span className="unit">μm</span>
                          </label>
                        </div>

                        <div className="field">
                          <div className="field-label">
                            通道高度
                            <span className="src-tag">用户输入</span>
                          </div>
                          <label
                            className={`input ${
                              changedFields.has('channel_height') ? 'changed' : ''
                            }`}
                          >
                            <input
                              type="number"
                              value={formDesign.geometry.channel_height}
                              onChange={(e) => {
                                const val = Number(e.target.value) || 50;
                                setChangedFields((s) => new Set(s).add('channel_height'));
                                setFormDesign((prev) => ({
                                  ...prev,
                                  geometry: { ...prev.geometry, channel_height: val },
                                }));
                              }}
                            />
                            <span className="unit">μm</span>
                          </label>
                        </div>
                      </div>

                      <div>
                        <div className="form-group-title">
                          <span>流体与边界</span>
                          <label
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              cursor: 'pointer',
                              fontSize: 12,
                              fontWeight: 500,
                              color: 'var(--text-2)',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(formDesign.simulation)}
                              onChange={(e) => {
                                const enabled = e.target.checked;
                                setFormDesign((prev) => ({
                                  ...prev,
                                  simulation: enabled
                                    ? prev.simulation || {
                                        physics: 'laminar_flow',
                                        study_type: 'stationary',
                                        density_kg_m3: 998,
                                        dynamic_viscosity_pa_s: 0.001,
                                        inlet_flow_ul_min:
                                          prev.chip_type === 'straight' ? [2] : [2, 4],
                                        outlet_pressure_pa: 0,
                                      }
                                    : null,
                                }));
                              }}
                            />
                            启用 COMSOL 仿真
                          </label>
                        </div>

                        {formDesign.simulation ? (
                          <>
                            <div className="field">
                              <div className="field-label">
                                流体
                                <span className="src-tag">材料库 · 20 °C</span>
                              </div>
                              <label className="input">
                                <select
                                  value={
                                    formDesign.simulation.density_kg_m3 === 840 ? 'oil' : 'water'
                                  }
                                  onChange={(e) => {
                                    const isOil = e.target.value === 'oil';
                                    setFormDesign((prev) => ({
                                      ...prev,
                                      simulation: prev.simulation
                                        ? {
                                            ...prev.simulation,
                                            density_kg_m3: isOil ? 840 : 998,
                                            dynamic_viscosity_pa_s: isOil ? 0.024 : 0.001,
                                          }
                                        : null,
                                    }));
                                  }}
                                >
                                  <option value="water">水 (Water · 998 kg/m³)</option>
                                  <option value="oil">矿物油 (Mineral Oil · 840 kg/m³)</option>
                                </select>
                              </label>
                            </div>

                            <div className="field">
                              <div className="field-label">
                                入口 A 流量
                                <span className="src-tag">推荐默认值</span>
                              </div>
                              <label className="input">
                                <input
                                  type="number"
                                  value={formDesign.simulation.inlet_flow_ul_min?.[0] ?? 2}
                                  onChange={(e) => {
                                    const v = Number(e.target.value) || 2;
                                    setFormDesign((prev) => ({
                                      ...prev,
                                      simulation: prev.simulation
                                        ? {
                                            ...prev.simulation,
                                            inlet_flow_ul_min:
                                              prev.chip_type === 'straight'
                                                ? [v]
                                                : [v, prev.simulation.inlet_flow_ul_min[1] ?? 4],
                                          }
                                        : null,
                                    }));
                                  }}
                                />
                                <span className="unit">μL/min</span>
                              </label>
                            </div>

                            {formDesign.chip_type !== 'straight' && (
                              <div className="field">
                                <div className="field-label">
                                  入口 B 流量
                                  <span className="src-tag">推荐默认值</span>
                                </div>
                                <label className="input">
                                  <input
                                    type="number"
                                    value={formDesign.simulation.inlet_flow_ul_min?.[1] ?? 4}
                                    onChange={(e) => {
                                      const v = Number(e.target.value) || 4;
                                      setFormDesign((prev) => ({
                                        ...prev,
                                        simulation: prev.simulation
                                          ? {
                                              ...prev.simulation,
                                              inlet_flow_ul_min: [
                                                prev.simulation.inlet_flow_ul_min[0] ?? 2,
                                                v,
                                              ],
                                            }
                                          : null,
                                      }));
                                    }}
                                  />
                                  <span className="unit">μL/min</span>
                                </label>
                              </div>
                            )}

                            <div className="field">
                              <div className="field-label">
                                出口压力
                                <span className="src-tag">默认值</span>
                              </div>
                              <label className="input">
                                <input
                                  type="number"
                                  value={formDesign.simulation.outlet_pressure_pa ?? 0}
                                  onChange={(e) => {
                                    const v = Number(e.target.value) || 0;
                                    setFormDesign((prev) => ({
                                      ...prev,
                                      simulation: prev.simulation
                                        ? { ...prev.simulation, outlet_pressure_pa: v }
                                        : null,
                                    }));
                                  }}
                                />
                                <span className="unit">Pa</span>
                              </label>
                            </div>
                          </>
                        ) : (
                          <div className="subtle" style={{ fontSize: 12, padding: '6px 0' }}>
                            当前仅生成 CAD 几何；勾选上方「启用 COMSOL 仿真」可配置流体物性与入口流量。
                          </div>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => {
                            setFormDesign(DEFAULT_DESIGN);
                            setChangedFields(new Set());
                            showToast('已恢复初始参数');
                          }}
                        >
                          撤销修改
                        </button>
                        {liveRun?.status === 'awaiting_confirmation' ? (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={actionBusy}
                            onClick={() => handleLiveDecision('approve', formDesign)}
                          >
                            批准修改并运行
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={actionBusy}
                            onClick={() => handleStartDesignRun(formDesign)}
                          >
                            保存为新版本
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* 4. 文件 Tab */}
                {activeTab === 'files' && (
                  <div className="pane scroll">
                    <div className="files">
                      {liveArtifacts.length > 0 ? (
                        <>
                          <div className="pane-section-title" style={{ padding: '8px 10px 0' }}>
                            当前工程作业产物 · {liveArtifacts.length} 个文件
                          </div>
                          {liveArtifacts.map((art) => (
                            <FileRow
                              key={art.id}
                              artifact={art}
                              onDownload={handleDownloadArtifact}
                            />
                          ))}
                        </>
                      ) : (
                        <>
                          <div className="subtle" style={{ padding: 16 }}>
                            暂无生成文件
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {/* 5. 版本 Tab */}
                {activeTab === 'versions' && (
                  <div className="pane scroll">
                    <div className="timeline">
                      {projectVersions.length > 0 ? (
                        projectVersions.map((ver, idx) => (
                          <div
                            key={ver.id}
                            className={`tl-item ${idx === 0 ? 'current' : ''}`}
                            onClick={() => {
                              setFormDesign(ver.parameters);
                              setActiveTab('preview');
                              showToast(`已切换至版本 ${ver.id.slice(0, 8)}`);
                            }}
                          >
                            <span className="tl-node">{projectVersions.length - idx}</span>
                            <div>
                              <div className="tl-title">
                                v{projectVersions.length - idx} · {ver.parameters.chip_type}
                                <span className="badge badge-success">已确认</span>
                              </div>
                              <div className="tl-meta">
                                {new Date(ver.created_at).toLocaleString()} · ID: {ver.id.slice(0, 8)}
                              </div>
                              <div className="tl-chips">
                                {ver.parameters.chip_type === 'modular' ? (
                                  <>
                                    <span className="badge">
                                      共 {ver.parameters.geometry.segments?.length ?? 0} 段结构
                                    </span>
                                    <span className="badge">
                                      高度 {ver.parameters.geometry.channel_height} μm
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <span className="badge">
                                      入口 {ver.parameters.geometry.continuous_channel_width} μm
                                    </span>
                                    <span className="badge">
                                      出口 {ver.parameters.geometry.outlet_width} μm
                                    </span>
                                    <span className="badge">
                                      高度 {ver.parameters.geometry.channel_height} μm
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="subtle" style={{ padding: 16 }}>
                          暂无设计版本
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </aside>
          </section>
          </>
        )}
      </main>

      {/* ================= Modal: API Token & Backend Capabilities ================= */}
      {showAuthModal && (
        <div className="modal-backdrop" onClick={() => setShowAuthModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span>后端联调与访问令牌配置</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setShowAuthModal(false)}
              >
                <X className="icon icon-sm" />
              </button>
            </div>
            <div className="modal-body">
              <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
                按照《前后端联调契约》，所有 <span className="mono">/api/*</span> 接口均需携带{' '}
                <span className="mono">Authorization: Bearer &lt;Token&gt;</span>。令牌仅保存在当前浏览器本地存储中，不会写入代码或构建产物。
              </div>

              <div>
                <div className="form-group-title">服务访问令牌 (Bearer Token)</div>
                <label className="input" style={{ height: 36 }}>
                  <input
                    type="password"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="输入至少 24 字符的 FLOWCHIP_TOKENS 访问令牌…"
                  />
                </label>
              </div>

              <div className="card" style={{ padding: 12, background: 'var(--surface-2)' }}>
                <div className="form-group-title" style={{ marginBottom: 8 }}>
                  当前服务状态 (/healthz &amp; /api/capabilities)
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <span className={`badge ${apiHealthy ? 'badge-success' : 'badge-warning'}`}>
                    Healthz: {apiHealthy ? 'OK' : '未连接'}
                  </span>
                  <span
                    className={`badge ${
                      capabilities?.model_configured ? 'badge-success' : 'badge-warning'
                    }`}
                  >
                    LLM 模型: {capabilities?.model_configured ? '已配置' : '未配置 (手动参数可用)'}
                  </span>
                  <span
                    className={`badge ${
                      capabilities?.solver_configured ? 'badge-success' : 'badge'
                    }`}
                  >
                    COMSOL 求解器: {capabilities?.solver_configured ? '已配置' : '未配置 (仅出 CAD)'}
                  </span>
                </div>
                <div style={{ marginTop: 10 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setShowAuthModal(false);
                      setView('models');
                    }}
                  >
                    <Cpu className="icon icon-sm" />
                    前往配置通用大模型 API →
                  </button>
                </div>
              </div>
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setTokenInput('');
                  setAuthToken('');
                  setCapabilities(null);
                  showToast('已清除本地访问令牌');
                }}
              >
                清除令牌
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={async () => {
                  setAuthToken(tokenInput);
                  setShowAuthModal(false);
                  await probeBackend();
                  showToast('令牌已保存并刷新后端能力状态');
                }}
              >
                <Check className="icon icon-sm" />
                保存并检测连接
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================= Modal: Manual Design Run ================= */}
      {showManualModal && (
        <div className="modal-backdrop" onClick={() => setShowManualModal(false)}>
          <div className="modal modal-manual" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <div>参数化建模</div>
                <div style={{ fontSize: 12, fontWeight: 400, color: 'var(--text-3)', marginTop: 2 }}>
                  直接按微流控几何尺寸生成闭合 DXF 轮廓与二维预览
                </div>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setShowManualModal(false)}
              >
                <X className="icon icon-sm" />
              </button>
            </div>
            <div className="modal-body">
              <div>
                <div className="form-group-title">快速预设</div>
                <div className="preset-bar">
                  <button
                    type="button"
                    className={`preset-btn ${formDesign.chip_type === 'straight' ? 'active' : ''}`}
                    onClick={() =>
                      setFormDesign((prev) => ({
                        chip_type: 'straight',
                        geometry: {
                          unit: 'um',
                          continuous_channel_width: 100,
                          continuous_channel_length: 1000,
                          outlet_width: 100,
                          outlet_length: 1000,
                          channel_height: 50,
                        },
                        simulation: prev.simulation
                          ? { ...prev.simulation, inlet_flow_ul_min: [2] }
                          : null,
                      }))
                    }
                  >
                    <strong>直通道</strong>
                    <span>单入口 · 100×2000 μm</span>
                  </button>
                  <button
                    type="button"
                    className={`preset-btn ${formDesign.chip_type === 'T_junction' ? 'active' : ''}`}
                    onClick={() =>
                      setFormDesign((prev) => ({
                        chip_type: 'T_junction',
                        geometry: {
                          unit: 'um',
                          continuous_channel_width: 100,
                          continuous_channel_length: 1500,
                          dispersed_channel_width: 120,
                          dispersed_channel_length: 800,
                          outlet_width: 150,
                          outlet_length: 2500,
                          channel_height: 50,
                        },
                        simulation: prev.simulation
                          ? { ...prev.simulation, inlet_flow_ul_min: [2, 4] }
                          : null,
                      }))
                    }
                  >
                    <strong>T 型液滴芯片</strong>
                    <span>正交汇流 · 100/120/150 μm</span>
                  </button>
                  <button
                    type="button"
                    className={`preset-btn ${formDesign.chip_type === 'Y_junction' ? 'active' : ''}`}
                    onClick={() =>
                      setFormDesign((prev) => ({
                        chip_type: 'Y_junction',
                        geometry: {
                          unit: 'um',
                          continuous_channel_width: 120,
                          continuous_channel_length: 1200,
                          dispersed_channel_width: 120,
                          dispersed_channel_length: 1200,
                          outlet_width: 160,
                          outlet_length: 2000,
                          channel_height: 50,
                        },
                        simulation: prev.simulation
                          ? { ...prev.simulation, inlet_flow_ul_min: [2, 4] }
                          : null,
                      }))
                    }
                  >
                    <strong>Y 型混合器</strong>
                    <span>60° 汇流 · 120/120/160 μm</span>
                  </button>
                </div>
              </div>

              <div className="manual-section">
                <div className="form-group-title">
                  <span>几何尺寸</span>
                  <span className="mono">单位: μm</span>
                </div>

                <div className="manual-grid">
                  <div className="form-field">
                    <label>芯片拓扑</label>
                    <label className="input">
                      <select
                        value={formDesign.chip_type}
                        onChange={(e) => {
                          const ct = e.target.value as ChipType;
                          setFormDesign((prev) => ({
                            ...prev,
                            chip_type: ct,
                            geometry: {
                              ...prev.geometry,
                              outlet_width:
                                ct === 'straight'
                                  ? prev.geometry.continuous_channel_width
                                  : prev.geometry.outlet_width,
                              dispersed_channel_width:
                                ct === 'straight' ? null : prev.geometry.dispersed_channel_width || 100,
                              dispersed_channel_length:
                                ct === 'straight' ? null : prev.geometry.dispersed_channel_length || 800,
                            },
                            simulation: prev.simulation
                              ? {
                                  ...prev.simulation,
                                  inlet_flow_ul_min:
                                    ct === 'straight'
                                      ? [prev.simulation.inlet_flow_ul_min[0] || 2]
                                      : [
                                          prev.simulation.inlet_flow_ul_min[0] || 2,
                                          prev.simulation.inlet_flow_ul_min[1] || 4,
                                        ],
                                }
                              : null,
                          }));
                        }}
                      >
                        <option value="straight">直通道 (straight)</option>
                        <option value="T_junction">T 型通道 (T_junction)</option>
                        <option value="Y_junction">Y 型通道 (Y_junction)</option>
                      </select>
                    </label>
                  </div>

                  <div className="form-field">
                    <label>通道高度</label>
                    <label className="input">
                      <input
                        type="number"
                        value={formDesign.geometry.channel_height}
                        onChange={(e) =>
                          setFormDesign((prev) => ({
                            ...prev,
                            geometry: {
                              ...prev.geometry,
                              channel_height: Number(e.target.value) || 50,
                            },
                          }))
                        }
                      />
                      <span className="unit">μm</span>
                    </label>
                  </div>

                  <div className="form-field">
                    <label>{formDesign.chip_type === 'T_junction' ? '连续相入口宽度' : '入口 1 宽度'}</label>
                    <label className="input">
                      <input
                        type="number"
                        value={formDesign.geometry.continuous_channel_width}
                        onChange={(e) => {
                          const w = Number(e.target.value) || 100;
                          setFormDesign((prev) => ({
                            ...prev,
                            geometry: {
                              ...prev.geometry,
                              continuous_channel_width: w,
                              outlet_width:
                                prev.chip_type === 'straight' ? w : prev.geometry.outlet_width,
                            },
                          }));
                        }}
                      />
                      <span className="unit">μm</span>
                    </label>
                  </div>

                  <div className="form-field">
                    <label>{formDesign.chip_type === 'T_junction' ? '连续相入口长度' : '入口 1 长度'}</label>
                    <label className="input">
                      <input
                        type="number"
                        value={formDesign.geometry.continuous_channel_length}
                        onChange={(e) =>
                          setFormDesign((prev) => ({
                            ...prev,
                            geometry: {
                              ...prev.geometry,
                              continuous_channel_length: Number(e.target.value) || 1000,
                            },
                          }))
                        }
                      />
                      <span className="unit">μm</span>
                    </label>
                  </div>

                  {formDesign.chip_type !== 'straight' && (
                    <>
                      <div className="form-field">
                        <label>{formDesign.chip_type === 'T_junction' ? '分散相入口宽度' : '入口 2 宽度'}</label>
                        <label className="input">
                          <input
                            type="number"
                            value={formDesign.geometry.dispersed_channel_width ?? 100}
                            onChange={(e) =>
                              setFormDesign((prev) => ({
                                ...prev,
                                geometry: {
                                  ...prev.geometry,
                                  dispersed_channel_width: Number(e.target.value) || 100,
                                },
                              }))
                            }
                          />
                          <span className="unit">μm</span>
                        </label>
                      </div>

                      <div className="form-field">
                        <label>{formDesign.chip_type === 'T_junction' ? '分散相入口长度' : '入口 2 长度'}</label>
                        <label className="input">
                          <input
                            type="number"
                            value={formDesign.geometry.dispersed_channel_length ?? 800}
                            onChange={(e) =>
                              setFormDesign((prev) => ({
                                ...prev,
                                geometry: {
                                  ...prev.geometry,
                                  dispersed_channel_length: Number(e.target.value) || 800,
                                },
                              }))
                            }
                          />
                          <span className="unit">μm</span>
                        </label>
                      </div>
                    </>
                  )}

                  <div className="form-field">
                    <label>出口宽度</label>
                    <label className="input">
                      <input
                        type="number"
                        value={formDesign.geometry.outlet_width}
                        onChange={(e) => {
                          const w = Number(e.target.value) || 100;
                          setFormDesign((prev) => ({
                            ...prev,
                            geometry: {
                              ...prev.geometry,
                              outlet_width: w,
                              continuous_channel_width:
                                prev.chip_type === 'straight'
                                  ? w
                                  : prev.geometry.continuous_channel_width,
                            },
                          }));
                        }}
                      />
                      <span className="unit">μm</span>
                    </label>
                  </div>

                  <div className="form-field">
                    <label>出口长度</label>
                    <label className="input">
                      <input
                        type="number"
                        value={formDesign.geometry.outlet_length}
                        onChange={(e) =>
                          setFormDesign((prev) => ({
                            ...prev,
                            geometry: {
                              ...prev.geometry,
                              outlet_length: Number(e.target.value) || 1000,
                            },
                          }))
                        }
                      />
                      <span className="unit">μm</span>
                    </label>
                  </div>
                </div>
              </div>

              <label className="manual-sim-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(formDesign.simulation)}
                  onChange={(e) => {
                    const enabled = e.target.checked;
                    setFormDesign((prev) => ({
                      ...prev,
                      simulation: enabled
                        ? prev.simulation || {
                            physics: 'laminar_flow',
                            study_type: 'stationary',
                            density_kg_m3: 998,
                            dynamic_viscosity_pa_s: 0.001,
                            inlet_flow_ul_min: prev.chip_type === 'straight' ? [2] : [2, 4],
                            outlet_pressure_pa: 0,
                          }
                        : null,
                    }));
                  }}
                />
                <span>同时提交 COMSOL 单相层流仿真（需后端已配置求解器）</span>
              </label>
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setShowManualModal(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={actionBusy}
                onClick={() => handleStartDesignRun(formDesign)}
              >
                开始建模
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================= Modal: Structure Template Library ================= */}
      {showTemplateModal && (
        <div className="modal-backdrop" onClick={() => setShowTemplateModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span>微流控结构模板库</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setShowTemplateModal(false)}
              >
                <X className="icon icon-sm" />
              </button>
            </div>
            <div className="modal-body">
              <div className="template-grid">
                {[
                  {
                    name: '直通道结构 (straight)',
                    desc: '单入口单出口直通道 · 已接入 MCP 自动 CAD',
                    ready: true,
                    design: {
                      chip_type: 'straight' as const,
                      geometry: {
                        unit: 'um' as const,
                        continuous_channel_width: 100,
                        continuous_channel_length: 1000,
                        outlet_width: 100,
                        outlet_length: 1000,
                        channel_height: 50,
                      },
                      simulation: null,
                    },
                  },
                  {
                    name: 'T 型液滴发生器 (T_junction)',
                    desc: '正交汇流结构 · 已接入 MCP 自动 CAD',
                    ready: true,
                    design: {
                      chip_type: 'T_junction' as const,
                      geometry: {
                        unit: 'um' as const,
                        continuous_channel_width: 100,
                        continuous_channel_length: 1500,
                        dispersed_channel_width: 120,
                        dispersed_channel_length: 800,
                        outlet_width: 150,
                        outlet_length: 2500,
                        channel_height: 50,
                      },
                      simulation: null,
                    },
                  },
                  {
                    name: 'Y 型混合器 (Y_junction)',
                    desc: '双入口 60° 汇流 · 已接入 MCP 自动 CAD',
                    ready: true,
                    design: {
                      chip_type: 'Y_junction' as const,
                      geometry: {
                        unit: 'um' as const,
                        continuous_channel_width: 120,
                        continuous_channel_length: 1200,
                        dispersed_channel_width: 120,
                        dispersed_channel_length: 1200,
                        outlet_width: 160,
                        outlet_length: 2000,
                        channel_height: 50,
                      },
                      simulation: null,
                    },
                  },
                ].map((tpl) => (
                  <div
                    key={tpl.name}
                    className="card"
                    style={{ padding: 12, cursor: 'pointer' }}
                    onClick={() => {
                      setShowTemplateModal(false);
                      void handleStartDesignRun(tpl.design);
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <strong style={{ fontSize: 13 }}>{tpl.name}</strong>
                      <span className={`badge ${tpl.ready ? 'badge-success' : ''}`}>
                        {tpl.ready ? '已启用' : '规划中'}
                      </span>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 6 }}>
                      {tpl.desc}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast fade-in">{toast}</div>}
    </div>
  );
};

export default App;
