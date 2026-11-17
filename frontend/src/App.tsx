import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Search,
  Folder,
  LayoutGrid,
  Activity,
  FlaskConical,
  Sun,
  Moon,
  PanelLeft,
  PanelRight,
  Share2,
  Download,
  Maximize2,
  Copy,
  RefreshCw,
  ThumbsUp,
  SquarePen,
  KeyRound,
  Check,
  AlertTriangle,
  Sliders,
  X,
} from 'lucide-react';
import {
  ArtifactItem,
  Capabilities,
  ChipType,
  Design,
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
  fetchArtifactBlob,
  fetchArtifactJson,
  fetchCapabilities,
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
import {
  ApprovalCard,
  Composer,
  FileRow,
  LogoMark,
  ParamTableCard,
  PipelineStepper,
  Reasoning,
  ToolCallList,
} from './components/Widgets';

const ACTIVE_RUN_STORAGE_KEY = 'fc-active-run-id';
const ACTIVE_PROJECT_STORAGE_KEY = 'fc-active-project-id';

const INITIAL_DEMO_DESIGN_V1: Design = {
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
  simulation: {
    physics: 'laminar_flow',
    study_type: 'stationary',
    density_kg_m3: 998,
    dynamic_viscosity_pa_s: 0.001,
    inlet_flow_ul_min: [2, 4],
    outlet_pressure_pa: 0,
  },
};

const DEMO_HISTORY_ITEMS = [
  'T 型液滴发生器 · 两相流',
  'Y 型混合器混合效率优化',
  '蛇形通道 6 回折 压降分析',
  '1 分 8 分叉结构流量均匀性',
  '带圆柱障碍物的微流道',
  '收缩-扩张通道 剪切应力',
  '多入口汇流 浓度梯度生成',
];

function designToParamRows(design: Design, isAiProposal = true): ParamRow[] {
  const g = design.geometry;
  const s = design.simulation;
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
  if (s) {
    rows.push(
      {
        label: '入口流量',
        value: `${s.inlet_flow_ul_min.join(' / ')} μL/min`,
        source: '推荐默认值',
        isMissingOrDefault: true,
      },
      {
        label: '流体物性 (ρ / μ)',
        value: `${s.density_kg_m3} kg/m³ · ${s.dynamic_viscosity_pa_s} Pa·s`,
        source: '材料库 · 20 °C',
      },
      {
        label: '仿真类型',
        value: '单相层流 · 稳态',
        source: isAiProposal ? 'AI 回退' : '手动设定',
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
  const [view, setView] = useState<'home' | 'workspace'>(() =>
    window.location.hash === '#home' ? 'home' : 'workspace'
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [panelHidden, setPanelHidden] = useState(false);
  const [panelFullscreen, setPanelFullscreen] = useState(false);
  const [activeTab, setActiveTab] = useState<'preview' | 'sim' | 'params' | 'files' | 'versions'>('preview');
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

  // Live backend project / run / job / version state
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() =>
    localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY)
  );
  const [activeProjectName, setActiveProjectName] = useState<string>('T 型液滴发生器');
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
  const decisionKeyRef = useRef<{ runId: string; decision: string; key: string } | null>(null);
  const sseCleanupRef = useRef<(() => void) | null>(null);

  // Composer inputs
  const [homeInput, setHomeInput] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [simEnabled, setSimEnabled] = useState(true);

  // Prototype interactive state (for the built-in showcase & offline mode)
  const [demoHistoryIdx, setDemoHistoryIdx] = useState(0);
  const [v2Decision, setV2Decision] = useState<'pending' | 'approved' | 'rejected'>('pending');
  const [v2Tools, setV2Tools] = useState<ToolProgressItem[]>([]);
  const [activeDemoVersion, setActiveDemoVersion] = useState<'v1' | 'v2'>('v1');
  const [filletRadiusUm, setFilletRadiusUm] = useState<number>(0);

  // Editable Design Parameters in "参数" tab & Manual Design modal
  const [formDesign, setFormDesign] = useState<Design>(INITIAL_DEMO_DESIGN_V1);
  const [formFillet, setFormFillet] = useState<number>(20);
  const [changedFields, setChangedFields] = useState<Set<string>>(
    () => new Set(['outlet_width', 'fillet'])
  );

  const threadRef = useRef<HTMLDivElement | null>(null);

  // Keyboard shortcut: Ctrl/Cmd + K -> Home
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setView('home');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Load authenticated image blobs and preview.json when artifacts arrive
  const loadSimImages = useCallback(async (arts: ArtifactItem[]) => {
    const previewArt = arts.find((a) => a.name === 'preview.json');
    if (previewArt) {
      try {
        const pData = await fetchArtifactJson<PreviewData>(previewArt.id);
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
          const url = URL.createObjectURL(blob);
          if (a.name === 'velocity.png') map.velocity = url;
          if (a.name === 'pressure.png') map.pressure = url;
          if (a.name === 'streamlines.png') map.streamlines = url;
        } catch {
          // ignore
        }
      }
    }
    if (Object.keys(map).length > 0) {
      setSimImageUrls((prev) => ({ ...prev, ...map }));
    }
  }, []);

  // Refresh job details and project versions
  const syncJobAndProject = useCallback(
    async (jobId: string | null, projectId: string | null) => {
      if (jobId) {
        try {
          const job = await fetchSimulationJob(jobId);
          setLiveJob(job);
          if (job.artifacts?.length) {
            setLiveArtifacts(job.artifacts);
            void loadSimImages(job.artifacts);
          }
        } catch {
          // ignore
        }
      }
      if (projectId) {
        try {
          const [vers, runsList] = await Promise.all([
            fetchProjectVersions(projectId),
            fetchProjectRuns(projectId),
          ]);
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
    [loadSimImages]
  );

  // Connect SSE to a live run
  const attachRunSSE = useCallback(
    (snapshot: RunSnapshot) => {
      sseCleanupRef.current?.();
      setLiveRun(snapshot);
      localStorage.setItem(ACTIVE_RUN_STORAGE_KEY, snapshot.id);
      if (snapshot.pending?.parameters) {
        setFormDesign(snapshot.pending.parameters);
      }
      if (snapshot.job_id) {
        void syncJobAndProject(snapshot.job_id, snapshot.project_id);
      }

      const terminal = new Set(['completed', 'failed', 'rejected', 'needs_input']);
      if (terminal.has(snapshot.status)) {
        return;
      }

      const unsubscribe = subscribeRunEvents(snapshot.id, snapshot.last_event_id, {
        onStatus: (status) => {
          setLiveRun((prev) => (prev ? { ...prev, status } : prev));
          if (terminal.has(status)) {
            void fetchRunSnapshot(snapshot.id).then((fresh) => {
              setLiveRun(fresh);
              void syncJobAndProject(fresh.job_id, fresh.project_id);
            });
          }
        },
        onAssistantMessage: (text) => {
          setLiveRun((prev) => (prev ? { ...prev, answer: text } : prev));
        },
        onDecisionRequired: (pending) => {
          setLiveRun((prev) =>
            prev ? { ...prev, status: 'awaiting_confirmation', pending } : prev
          );
          if (pending?.parameters) {
            setFormDesign(pending.parameters);
          }
        },
        onToolProgress: (ev) => {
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
          setLiveArtifacts((prev) => {
            if (prev.some((a) => a.id === art.id)) return prev;
            return [...prev, art];
          });
          if (art.name === 'preview.json') {
            void fetchArtifactJson<PreviewData>(art.id)
              .then((pData) => {
                if (pData && Array.isArray(pData.outline)) {
                  setServerPreview(pData);
                }
              })
              .catch(() => {});
          }
        },
        onRunError: (code) => {
          setLiveRun((prev) => (prev ? { ...prev, status: 'failed', error: code } : prev));
          showToast(`运行异常: ${code}`);
        },
        onSnapshotRefresh: (fresh) => {
          setLiveRun(fresh);
          void syncJobAndProject(fresh.job_id, fresh.project_id);
        },
      });

      sseCleanupRef.current = unsubscribe;
    },
    [syncJobAndProject, showToast]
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
      const projs = await fetchProjects();
      setProjects(projs);

      // Restore active project and active run across page refresh
      const savedRunId = localStorage.getItem(ACTIVE_RUN_STORAGE_KEY);
      if (savedRunId) {
        try {
          const snap = await fetchRunSnapshot(savedRunId);
          setActiveProjectId(snap.project_id);
          const foundProj = projs.find((p) => p.id === snap.project_id);
          if (foundProj) setActiveProjectName(foundProj.name);
          setView('workspace');
          attachRunSSE(snap);
        } catch {
          localStorage.removeItem(ACTIVE_RUN_STORAGE_KEY);
        }
      } else if (projs.length > 0) {
        const pid = activeProjectId && projs.some((p) => p.id === activeProjectId)
          ? activeProjectId
          : projs[0].id;
        setActiveProjectId(pid);
        setActiveProjectName(projs.find((p) => p.id === pid)?.name || projs[0].name);
        void syncJobAndProject(null, pid);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setCapabilities(null);
      }
    }
  }, [activeProjectId, attachRunSSE, syncJobAndProject]);

  useEffect(() => {
    void probeBackend();
    return () => {
      sseCleanupRef.current?.();
    };
  }, [probeBackend]);

  // Ensure a backend project exists before starting a run
  const ensureBackendProject = async (preferredName?: string): Promise<string> => {
    if (activeProjectId && projects.some((p) => p.id === activeProjectId)) {
      return activeProjectId;
    }
    const name = preferredName?.slice(0, 60) || '微流控芯片设计项目';
    const created = await createProject(name);
    setProjects((prev) => [created, ...prev]);
    setActiveProjectId(created.id);
    setActiveProjectName(created.name);
    localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, created.id);
    return created.id;
  };

  // Start a natural language Agent run (or fallback if model not configured)
  const handleSendPrompt = async (promptText: string) => {
    const clean = promptText.trim();
    if (!clean) return;
    setView('workspace');
    setHomeInput('');
    setChatInput('');

    // If connected to backend with valid token
    if (apiHealthy && getAuthToken()) {
      if (capabilities && !capabilities.model_configured) {
        showToast('后端未配置大模型凭证 (MODEL_NOT_CONFIGURED)，已为你打开手动参数化建模');
        setShowManualModal(true);
        return;
      }
      setActionBusy(true);
      try {
        const pid = await ensureBackendProject(clean.slice(0, 28));
        setLiveTools([]);
        setLiveArtifacts([]);
        setLiveJob(null);
        const snap = await startAgentRun(pid, {
          message: clean,
          thread_id:
            liveRun && liveRun.project_id === pid && liveRun.status === 'needs_input'
              ? liveRun.thread_id
              : undefined,
          parent_version_id:
            liveRun?.version_id || projectVersions[0]?.id || undefined,
        });
        attachRunSSE(snap);
      } catch (err) {
        if (err instanceof ApiError && err.detail.includes('MODEL_NOT_CONFIGURED')) {
          showToast('模型未配置 (MODEL_NOT_CONFIGURED)，请使用参数化建模直接提交');
          setShowManualModal(true);
        } else {
          showToast(err instanceof Error ? err.message : '请求失败');
        }
      } finally {
        setActionBusy(false);
      }
      return;
    }

    // Offline / Prototype demonstration mode
    showToast('已解析需求并更新结构参数预览');
  };

  // Start a manual structured Design run (POST /api/projects/{id}/design-runs)
  const handleStartDesignRun = async (designToSubmit: Design) => {
    setView('workspace');
    setShowManualModal(false);

    if (apiHealthy && getAuthToken()) {
      setActionBusy(true);
      try {
        const pid = await ensureBackendProject(`${designToSubmit.chip_type} 参数化设计`);
        setLiveTools([]);
        setLiveArtifacts([]);
        setLiveJob(null);
        const snap = await startDesignRun(pid, designToSubmit);
        attachRunSSE(snap);
        showToast('参数已提交，请核对参数确认卡并点击“确认并生成”');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '提交设计参数失败');
      } finally {
        setActionBusy(false);
      }
      return;
    }

    // Offline mode: update local preview immediately
    setFormDesign(designToSubmit);
    setChangedFields(new Set());
    setActiveTab('preview');
    showToast('已更新本地二维流道几何预览（配置后端令牌后可调用真实 MCP 出图）');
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
      attachRunSSE(snap);
      showToast(decision === 'approve' ? '已批准并启动 CAD / 仿真工程任务' : '已拒绝该参数方案');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '操作失败');
    } finally {
      setActionBusy(false);
    }
  };

  // Prototype v2 approval animation (matches design/prototype/app.js)
  const handleDemoApproveV2 = () => {
    setV2Decision('approved');
    setActiveDemoVersion('v2');
    setFilletRadiusUm(20);
    setFormDesign((prev) => ({
      ...prev,
      geometry: {
        ...prev.geometry,
        outlet_width: 120,
      },
    }));
    setV2Tools([
      {
        id: 't-cad-v2',
        tool: 'build_cad',
        title: '生成 CAD 几何 · v2',
        meta: 'build_cad → 正在绘制流道轮廓',
        state: 'running',
      },
    ]);

    setTimeout(() => {
      setV2Tools([
        {
          id: 't-cad-v2',
          tool: 'build_cad',
          title: '生成 CAD 几何 · v2',
          meta: 'build_cad → geo_8c21 · DXF / DWG / STEP',
          state: 'completed',
          durationText: '1.9 s',
        },
        {
          id: 't-sim-v2',
          tool: 'submit_simulation',
          title: 'COMSOL 层流仿真 · v2',
          meta: 'job_0193 · 网格划分',
          state: 'running',
          progressPct: 8,
        },
      ]);

      let p = 8;
      const phases: [number, string][] = [
        [30, '网格划分'],
        [70, '求解中 · 迭代 12/40'],
        [95, '求解中 · 残差 1e-6'],
        [100, '导出结果'],
      ];
      const timer = setInterval(() => {
        p = Math.min(100, p + 8);
        const ph = phases.find(([lim]) => p <= lim) || phases[phases.length - 1];
        setV2Tools((curr) =>
          curr.map((item) =>
            item.id === 't-sim-v2'
              ? p >= 100
                ? {
                    ...item,
                    meta: 'job_0193 · 192,410 单元 · 已收敛',
                    state: 'completed',
                    durationText: '1 分 42 秒',
                    progressPct: 100,
                  }
                : {
                    ...item,
                    meta: `job_0193 · ${ph[1]}`,
                    progressPct: p,
                  }
              : item
          )
        );
        if (p >= 100) clearInterval(timer);
      }, 180);
    }, 900);

    setTimeout(() => {
      threadRef.current?.scrollTo({ top: 1e6, behavior: 'smooth' });
    }, 100);
  };

  // Handle artifact download (authenticated Blob download for real backend, or generated file in demo)
  const handleDownloadArtifact = async (art: ArtifactItem) => {
    if (liveRun && art.id && !art.id.startsWith('demo-')) {
      try {
        const blob = await fetchArtifactBlob(art.id);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = art.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast(`已下载 ${art.name}`);
        return;
      } catch (err) {
        showToast(err instanceof Error ? err.message : '下载失败');
        return;
      }
    }

    // Generate valid local file for demo download
    const preview = computeClientPreview(formDesign);
    let content = '';
    let mime = 'text/plain;charset=utf-8';
    if (art.name.endsWith('.dxf')) {
      const dxfLines = [
        '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015',
        '9', '$INSUNITS', '70', '13', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES',
        '0', 'LWPOLYLINE', '100', 'AcDbEntity', '8', '0', '100', 'AcDbPolyline',
        '90', String(preview.outline.length), '70', '1',
      ];
      for (const [x, y] of preview.outline) {
        dxfLines.push('10', x.toFixed(6), '20', y.toFixed(6));
      }
      dxfLines.push('0', 'ENDSEC', '0', 'EOF');
      content = dxfLines.join('\n') + '\n';
      mime = 'application/dxf';
    } else if (art.name.endsWith('.csv')) {
      content = 'x_um,y_um,z_um,velocity_mm_s,pressure_pa\n0,0,25,12.4,386\n250,0,25,10.8,210\n500,0,25,8.2,0\n';
      mime = 'text/csv';
    } else {
      content = JSON.stringify(
        {
          project: activeProjectName,
          version: activeDemoVersion,
          design: formDesign,
          preview,
        },
        null,
        2
      );
      mime = 'application/json';
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = art.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${art.name}`);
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
          const isSimStage = liveJob?.stage === 'submit_simulation' || liveTools.some((t) => t.tool === 'submit_simulation');
          return { index: isSimStage ? 3 : 2, hasError: false };
        }
        case 'completed':
          return { index: 4, hasError: false };
        case 'failed':
          return { index: liveRun.version_id ? 3 : 0, hasError: true };
      }
    }
    if (v2Decision === 'approved') {
      const simRunning = v2Tools.some((t) => t.id === 't-sim-v2' && t.state === 'running');
      const cadRunning = v2Tools.some((t) => t.id === 't-cad-v2' && t.state === 'running');
      if (cadRunning) return { index: 2, hasError: false };
      if (simRunning) return { index: 3, hasError: false };
    }
    return { index: 4, hasError: false };
  };

  const pipelineState = computePipelineStage();

  // Active preview data (prioritize server pending.preview or preview.json artifact)
  const hasServerPreview = Boolean(liveRun?.pending?.preview || serverPreview);
  const activePreviewData: PreviewData =
    liveRun?.pending?.preview || serverPreview || computeClientPreview(formDesign);

  // Determine simulation convergence state strictly per Design Spec 5.2 & Contract Rule 5
  const isLiveMode = Boolean(liveRun);
  const liveSimStatus = liveJob?.output?.simulation_status;
  const simConverged = isLiveMode
    ? liveSimStatus === 'succeeded' && liveJob?.output?.result?.converged === true
    : true;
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
    : undefined;

  const liveMetrics = liveJob?.output?.result?.metrics;
  const displayMaxVelMmS = liveMetrics
    ? Number((liveMetrics.max_velocity_m_s * 1000).toFixed(2))
    : activeDemoVersion === 'v2'
    ? 14.8
    : 12.4;
  const displayPressureDropPa = liveMetrics
    ? Number(liveMetrics.pressure_drop_pa.toFixed(1))
    : activeDemoVersion === 'v2'
    ? 455
    : 386;
  const displayMassErrPct = liveMetrics
    ? Number((liveMetrics.mass_balance_error_fraction * 100).toFixed(3))
    : 0.12;

  return (
    <div className={`app ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      {/* ================= Sidebar ================= */}
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="brand">
            <div className="brand-name" onClick={() => setView('home')}>
              <span className="brand-mark">
                <LogoMark />
              </span>
              FlowChip Studio
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={() => setSidebarCollapsed(true)}
              title="收起侧栏"
            >
              <PanelLeft className="icon" />
            </button>
          </div>
          <button
            type="button"
            className="new-chat"
            onClick={() => {
              setLiveRun(null);
              localStorage.removeItem(ACTIVE_RUN_STORAGE_KEY);
              setView('home');
            }}
          >
            <SquarePen className="icon" />
            新建设计
            <span className="kbd">Ctrl K</span>
          </button>
        </div>

        <nav className="nav">
          <button
            type="button"
            className="nav-item"
            onClick={() => setShowTemplateModal(true)}
          >
            <Search className="icon" />
            搜索与快速建模
          </button>
          <button
            type="button"
            className={`nav-item ${view === 'workspace' ? 'active' : ''}`}
            onClick={() => setView('workspace')}
          >
            <Folder className="icon" />
            我的项目
            <span className="count">{projects.length || 12}</span>
          </button>
          <button
            type="button"
            className="nav-item"
            onClick={() => setShowTemplateModal(true)}
          >
            <LayoutGrid className="icon" />
            结构模板库
            <span className="count">3 已就绪</span>
          </button>
          <button
            type="button"
            className="nav-item"
            onClick={() => {
              setView('workspace');
              setActiveTab('sim');
            }}
          >
            <Activity className="icon" />
            仿真任务
            <span className="count">
              <span
                className="dot dot-pulse"
                style={{ color: 'var(--accent)', display: 'inline-block' }}
              ></span>
            </span>
          </button>
          <button
            type="button"
            className="nav-item"
            onClick={() => setShowManualModal(true)}
          >
            <FlaskConical className="icon" />
            手动参数联调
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
                <button
                  key={proj.id}
                  type="button"
                  className={`history-item ${activeProjectId === proj.id ? 'active' : ''}`}
                  onClick={() => {
                    setActiveProjectId(proj.id);
                    setActiveProjectName(proj.name);
                    localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, proj.id);
                    setView('workspace');
                    void syncJobAndProject(null, proj.id);
                  }}
                >
                  <span>{proj.name}</span>
                </button>
              ))
            : DEMO_HISTORY_ITEMS.map((item, idx) => (
                <button
                  key={item}
                  type="button"
                  className={`history-item ${demoHistoryIdx === idx ? 'active' : ''}`}
                  onClick={() => {
                    setDemoHistoryIdx(idx);
                    setActiveProjectName(item.split(' · ')[0]);
                    setView('workspace');
                    if (idx === 1) {
                      setFormDesign({
                        ...INITIAL_DEMO_DESIGN_V1,
                        chip_type: 'Y_junction',
                      });
                    } else if (idx === 2) {
                      setFormDesign({
                        ...INITIAL_DEMO_DESIGN_V1,
                        chip_type: 'straight',
                        geometry: {
                          ...INITIAL_DEMO_DESIGN_V1.geometry,
                          continuous_channel_width: 150,
                          outlet_width: 150,
                        },
                        simulation: {
                          ...INITIAL_DEMO_DESIGN_V1.simulation!,
                          inlet_flow_ul_min: [4],
                        },
                      });
                    } else {
                      setFormDesign(INITIAL_DEMO_DESIGN_V1);
                    }
                  }}
                >
                  <span>{item}</span>
                </button>
              ))}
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
            <span className="avatar">林</span>
            <div className="user-meta">
              <div className="user-name">林知远</div>
              <div className="user-plan">
                微流控实验室 · {apiHealthy ? '后端已连接' : '本地演示模式'}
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
          {sidebarCollapsed && (
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={() => setSidebarCollapsed(false)}
              title="展开侧栏"
            >
              <PanelLeft className="icon" />
            </button>
          )}

          {view === 'workspace' && (
            <div className="crumbs">
              <span>我的项目</span>
              <span className="sep">/</span>
              <strong>{activeProjectName}</strong>
              <span className="badge" style={{ marginLeft: 6 }}>
                {liveRun?.version_id
                  ? `ver_${liveRun.version_id.slice(0, 6)}`
                  : activeDemoVersion}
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
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShowManualModal(true)}
              title="直接提交结构化参数到 /api/projects/{id}/design-runs"
            >
              <Sliders className="icon icon-sm" />
              参数直连
            </button>
            {view === 'workspace' && (
              <>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    navigator.clipboard?.writeText(window.location.href);
                    showToast('项目链接已复制到剪贴板');
                  }}
                >
                  <Share2 className="icon" />
                  分享
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() =>
                    handleDownloadArtifact({
                      id: 'demo-report',
                      name: `设计与仿真报告_${activeDemoVersion}.json`,
                      media_type: 'application/json',
                    })
                  }
                >
                  <Download className="icon" />
                  导出报告
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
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
                单相层流自动仿真已上线 · COMSOL 6.4
                {capabilities && !capabilities.model_configured && (
                  <span className="badge badge-warning" style={{ marginLeft: 4 }}>
                    LLM 未配置 · 可用参数化建模
                  </span>
                )}
              </div>
              <h1>今天想设计什么芯片？</h1>
              <p className="lead">
                用自然语言描述结构与目标，我会完成参数提取、CAD 绘图、COMSOL 仿真与优化建议。
              </p>

              <Composer
                value={homeInput}
                onChange={setHomeInput}
                onSend={() => handleSendPrompt(homeInput)}
                rows={2}
                simEnabled={simEnabled}
                onToggleSimEnabled={() => setSimEnabled((v) => !v)}
                onOpenManualDesign={() => setShowManualModal(true)}
                autoFocus
                placeholder="例如：设计一个 T 型液滴芯片，水相入口 100 μm，油相入口 100 μm，出口 150 μm，通道高度 50 μm…"
              />

              <div className="templates">
                <button
                  type="button"
                  className="tpl"
                  onClick={() =>
                    setHomeInput(
                      '帮我设计一个 T 型液滴微流控芯片，水相入口宽度 100 μm，油相入口宽度 100 μm，出口宽度 150 μm，通道高度 50 μm。'
                    )
                  }
                >
                  <div className="tpl-thumb">
                    <svg viewBox="0 0 80 40">
                      <path
                        d="M4 20h70M38 4v16"
                        stroke="currentColor"
                        strokeWidth="4"
                        strokeLinecap="round"
                        fill="none"
                      />
                    </svg>
                  </div>
                  <div className="tpl-name">T 型液滴发生器</div>
                  <div className="tpl-desc">两相流 · 液滴生成</div>
                </button>

                <button
                  type="button"
                  className="tpl"
                  onClick={() =>
                    setHomeInput(
                      '设计一个 Y 型混合器，两个入口夹角 60°，宽度 200 μm，评估出口混合均匀度。'
                    )
                  }
                >
                  <div className="tpl-thumb">
                    <svg viewBox="0 0 80 40">
                      <path
                        d="M6 6l28 14M6 34l28-14M34 20h40"
                        stroke="currentColor"
                        strokeWidth="4"
                        strokeLinecap="round"
                        fill="none"
                      />
                    </svg>
                  </div>
                  <div className="tpl-name">Y 型混合器</div>
                  <div className="tpl-desc">层流 · 扩散混合</div>
                </button>

                <button
                  type="button"
                  className="tpl"
                  onClick={() =>
                    setHomeInput(
                      '只生成CAD。直通道总长2000微米，宽100微米，高50微米，入口和出口各一段且等长。'
                    )
                  }
                >
                  <div className="tpl-thumb">
                    <svg viewBox="0 0 80 40">
                      <path
                        d="M4 8h14v24h14V8h14v24h14V8h14"
                        stroke="currentColor"
                        strokeWidth="3.5"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        fill="none"
                      />
                    </svg>
                  </div>
                  <div className="tpl-name">蛇形 / 直通道</div>
                  <div className="tpl-desc">压降 · 停留时间</div>
                </button>

                <button
                  type="button"
                  className="tpl"
                  onClick={() =>
                    setHomeInput(
                      '设计一个 1 分 4 的二级分叉结构，评估各出口流量分配均匀性。'
                    )
                  }
                >
                  <div className="tpl-thumb">
                    <svg viewBox="0 0 80 40">
                      <path
                        d="M4 20h18M22 20l14-10M22 20l14 10M36 10h8l12-5M44 10l12 5M36 30h8l12-5M44 30l12 5"
                        stroke="currentColor"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        fill="none"
                      />
                    </svg>
                  </div>
                  <div className="tpl-name">分叉结构</div>
                  <div className="tpl-desc">流量分配均匀性</div>
                </button>
              </div>

              <div className="home-foot">
                所有物理结果均经 COMSOL 实际求解验证，AI 不会将未收敛结果标记为有效。
              </div>
            </div>
          </section>
        ) : (
          /* ================= Workspace (Chat + Artifact Panel) ================= */
          <section
            className={`workspace ${panelHidden ? 'panel-hidden' : ''} ${
              panelFullscreen ? 'panel-fullscreen' : ''
            }`}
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
                                  <p>{r.answer}</p>
                                </div>
                              </div>
                            )}
                          </React.Fragment>
                        ))}

                      <div className="msg-user">
                        {projectRuns.find((r) => r.id === liveRun.id)?.message ||
                          '提交微流控芯片设计参数'}
                      </div>

                      <div className="msg-agent">
                        <div className="agent-avatar">
                          <LogoMark />
                        </div>
                        <div className="msg-body">
                          <p>
                            {liveRun.answer ||
                              (liveRun.status === 'queued' || liveRun.status === 'parsing'
                                ? '正在解析设计需求并校验拓扑约束…'
                                : '已整理出结构化设计参数，请核对后确认：')}
                          </p>

                          {(liveRun.pending || formDesign) && (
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
                              onEditParams={() => setActiveTab('params')}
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
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--danger)', fontWeight: 500 }}>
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
                              <p style={{ fontSize: 13, color: 'var(--text-2)' }}>
                                {liveJob.output.analysis}
                              </p>
                            </div>
                          )}
                        </div>
                      </div>
                    </>
                  ) : (
                    /* ---------- Prototype Showcase Thread ---------- */
                    <>
                      <div className="msg-user">
                        帮我设计一个 T 型液滴微流控芯片，水相入口宽度为 100 μm，油相入口宽度为 100 μm，出口宽度为 150 μm，通道高度为 50 μm，要求能够进行两相流仿真。
                      </div>

                      {/* Agent: 解析 + 参数确认 */}
                      <div className="msg-agent">
                        <div className="agent-avatar">
                          <LogoMark />
                        </div>
                        <div className="msg-body">
                          <Reasoning
                            summary="已解析需求 · 用时 3.2 秒"
                            steps={[
                              <>
                                识别芯片类型：T 型液滴发生器（模板{' '}
                                <span className="mono">T_junction@1.3</span>）
                              </>,
                              <>提取 4 个几何参数，单位统一为 μm</>,
                              <>识别仿真目标：两相流 —— 当前阶段尚未开放，回退为单相层流</>,
                              <>检查必填项：缺少入口流量，已使用推荐默认值并标注</>,
                            ]}
                          />

                          <p>
                            我已整理出结构参数。两相流仿真将在第二阶段开放，本次先用
                            <strong>单相层流</strong>
                            验证流道的流量分配与压降。请确认以下参数：
                          </p>

                          <ParamTableCard
                            title="结构参数表"
                            versionBadge="v1"
                            status="confirmed"
                            decidedText="你于 16:02 确认"
                            rows={[
                              { label: '芯片类型', value: 'T 型液滴发生器', source: 'AI 识别', isAi: true },
                              { label: '水相入口宽度', value: '100 μm', source: '用户输入' },
                              { label: '油相入口宽度', value: '100 μm', source: '用户输入' },
                              { label: '出口宽度', value: '150 μm', source: '用户输入' },
                              { label: '通道高度', value: '50 μm', source: '用户输入' },
                              {
                                label: '入口流量（A / B）',
                                value: '2 / 4 μL/min',
                                source: '推荐默认值',
                                isMissingOrDefault: true,
                              },
                              {
                                label: '仿真类型',
                                value: '单相层流 · 稳态',
                                source: 'AI 回退',
                                isAi: true,
                              },
                            ]}
                          />
                        </div>
                      </div>

                      {/* Agent: 工具执行 + 结果 + v2 优化建议审批卡 */}
                      <div className="msg-agent">
                        <div className="agent-avatar">
                          <LogoMark />
                        </div>
                        <div className="msg-body">
                          <ToolCallList
                            items={[
                              {
                                id: 't-cad-v1',
                                tool: 'build_cad',
                                title: '生成 CAD 几何',
                                meta: 'build_cad → geo_7f3a · DXF / DWG / STEP',
                                state: 'completed',
                                durationText: '2.1 s',
                              },
                              {
                                id: 't-sim-v1',
                                tool: 'submit_simulation',
                                title: 'COMSOL 层流仿真',
                                meta: 'job_0192 · 184,326 单元 · 已收敛',
                                state: 'completed',
                                durationText: '1 分 48 秒',
                              },
                            ]}
                          />

                          <p>仿真已完成并通过流量守恒检查（误差 0.12%）。关键结果：</p>

                          <div className="inline-metrics">
                            <div>
                              <div className="im-k">最大流速</div>
                              <div className="im-v">
                                12.4<small>mm/s</small>
                              </div>
                            </div>
                            <div>
                              <div className="im-k">入口-出口压降</div>
                              <div className="im-v">
                                386<small>Pa</small>
                              </div>
                            </div>
                            <div>
                              <div className="im-k">雷诺数</div>
                              <div className="im-v">0.82</div>
                            </div>
                          </div>

                          <p>
                            交汇处下游约 120 μm 范围内存在低速回流区，可能影响后续液滴断裂的稳定性。如需在两相流阶段获得更规则的液滴，建议收窄出口以提高剪切：
                          </p>

                          <ApprovalCard
                            title="优化建议 · 生成 v2"
                            status={v2Decision}
                            diffs={[
                              { key: '出口宽度', from: '150 μm', to: '120 μm' },
                              { key: '交汇圆角', from: '0 μm', to: '20 μm' },
                              {
                                key: '预计影响',
                                note: '压降约 +18%，回流区缩小，结果需仿真验证',
                              },
                            ]}
                            onApprove={handleDemoApproveV2}
                            onReject={() => setV2Decision('rejected')}
                            onEdit={() => setActiveTab('params')}
                          />

                          <ToolCallList items={v2Tools} />

                          <div className="msg-actions">
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon btn-sm"
                              title="复制"
                              onClick={() => showToast('已复制回复内容')}
                            >
                              <Copy className="icon icon-sm" />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon btn-sm"
                              title="重新生成"
                              onClick={() => showToast('已触发重新推理')}
                            >
                              <RefreshCw className="icon icon-sm" />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon btn-sm"
                              title="有帮助"
                              onClick={() => showToast('感谢反馈')}
                            >
                              <ThumbsUp className="icon icon-sm" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>

              <div className="chat-foot">
                <div
                  className="suggestions"
                  style={{ maxWidth: 'var(--chat-max)', margin: '0 auto 10px' }}
                >
                  <button
                    type="button"
                    className="chip"
                    onClick={() => {
                      setActiveTab('sim');
                      showToast('已切换到仿真结果视图');
                    }}
                  >
                    对比 v1 与 v2 的速度场
                  </button>
                  <button
                    type="button"
                    className="chip"
                    onClick={() => setChatInput('希望提高两个入口流体的混合均匀程度，保持总压降不超过 500 Pa。')}
                  >
                    提高两相混合均匀度
                  </button>
                  <button
                    type="button"
                    className="chip"
                    onClick={() => setShowManualModal(true)}
                  >
                    使用结构化参数直接出图
                  </button>
                </div>
                <Composer
                  value={chatInput}
                  onChange={setChatInput}
                  onSend={() => handleSendPrompt(chatInput)}
                  rows={1}
                  disabled={actionBusy}
                  simEnabled={simEnabled}
                  onToggleSimEnabled={() => setSimEnabled((v) => !v)}
                  onOpenManualDesign={() => setShowManualModal(true)}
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
                    二维预览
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
                    onClick={() => {
                      const dxfArt = liveArtifacts.find((a) => a.name.endsWith('.dxf')) || {
                        id: 'demo-dxf',
                        name: `t_junction_${activeDemoVersion}.dxf`,
                        media_type: 'application/dxf',
                      };
                      void handleDownloadArtifact(dxfArt);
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
                {/* 1. 二维预览 Tab */}
                {activeTab === 'preview' && (
                  <div className="pane">
                    <ChipCanvas
                      mode="preview"
                      design={formDesign}
                      previewData={activePreviewData}
                      preferServerOutline={hasServerPreview}
                      versionLabel={
                        liveRun?.version_id
                          ? `ver_${liveRun.version_id.slice(0, 6)}`
                          : `${activeDemoVersion} · ${
                              activeDemoVersion === 'v2' ? 'geo_8c21' : 'geo_7f3a'
                            }`
                      }
                      geometryId={liveJob?.output?.geometry_id}
                      filletRadiusUm={filletRadiusUm}
                    />
                  </div>
                )}

                {/* 2. 仿真结果 Tab */}
                {activeTab === 'sim' && (
                  <div className="pane">
                    <ChipCanvas
                      mode="simulation"
                      design={formDesign}
                      previewData={activePreviewData}
                      versionLabel={activeDemoVersion}
                      filletRadiusUm={filletRadiusUm}
                      simConverged={simConverged}
                      simStatusText={simStatusText}
                      simField={simField}
                      onChangeSimField={setSimField}
                      simImageUrls={simImageUrls}
                      maxVelocityMmS={displayMaxVelMmS}
                      pressureDropPa={displayPressureDropPa}
                    />
                    <div className="pane-section">
                      <div className="pane-section-title">
                        <span>关键指标</span>
                        <span className="mono subtle">
                          {liveJob?.id ? `job_${liveJob.id.slice(0, 8)}` : activeDemoVersion === 'v2' ? 'job_0193' : 'job_0192'}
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
                            <div className="im-k">最大壁面剪切</div>
                            <div className="im-v">
                              {activeDemoVersion === 'v2' ? '2.14' : '1.86'}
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
                          <div className="metric">
                            <div className="im-k">网格单元</div>
                            <div className="im-v">
                              {activeDemoVersion === 'v2' ? '192k' : '184k'}
                            </div>
                          </div>
                          <div className="metric">
                            <div className="im-k">求解耗时</div>
                            <div className="im-v">
                              {activeDemoVersion === 'v2' ? '1:42' : '1:48'}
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
                            <span className="src-tag ai">AI 建议 · v2</span>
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

                        <div className="field">
                          <div className="field-label">
                            交汇圆角
                            <span className="src-tag ai">AI 建议 · v2</span>
                          </div>
                          <label className={`input ${changedFields.has('fillet') ? 'changed' : ''}`}>
                            <input
                              type="number"
                              value={formFillet}
                              onChange={(e) => {
                                const val = Number(e.target.value) || 0;
                                setChangedFields((s) => new Set(s).add('fillet'));
                                setFormFillet(val);
                                setFilletRadiusUm(val);
                              }}
                            />
                            <span className="unit">μm</span>
                          </label>
                        </div>
                      </div>

                      <div>
                        <div className="form-group-title">流体与边界</div>
                        <div className="field">
                          <div className="field-label">
                            流体
                            <span className="src-tag">材料库 · 20 °C</span>
                          </div>
                          <label className="input">
                            <select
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
                              value={formDesign.simulation?.inlet_flow_ul_min?.[0] ?? 2}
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
                                value={formDesign.simulation?.inlet_flow_ul_min?.[1] ?? 4}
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
                              value={formDesign.simulation?.outlet_pressure_pa ?? 0}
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
                      </div>

                      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => {
                            setFormDesign(INITIAL_DEMO_DESIGN_V1);
                            setFormFillet(0);
                            setFilletRadiusUm(0);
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
                          <div className="pane-section-title" style={{ padding: '8px 10px 0' }}>
                            {activeDemoVersion} · 6 个文件
                          </div>
                          {[
                            {
                              id: 'demo-dxf',
                              name: `t_junction_${activeDemoVersion}.dxf`,
                              media_type: 'application/dxf',
                              desc: '二维闭合轮廓 · 48 KB',
                              extLabel: 'DXF',
                              category: 'cad' as const,
                            },
                            {
                              id: 'demo-dwg',
                              name: `t_junction_${activeDemoVersion}.dwg`,
                              media_type: 'application/acad',
                              desc: '含图层与标注 · 112 KB',
                              extLabel: 'DWG',
                              category: 'cad' as const,
                            },
                            {
                              id: 'demo-step',
                              name: `fluid_domain_${activeDemoVersion}.step`,
                              media_type: 'application/step',
                              desc: '三维流体域 · 236 KB',
                              extLabel: 'STEP',
                              category: 'cad' as const,
                            },
                            {
                              id: 'demo-mph',
                              name: `${activeDemoVersion === 'v2' ? 'job_0193' : 'job_0192'}.mph`,
                              media_type: 'application/octet-stream',
                              desc: 'COMSOL 模型 · 18.4 MB',
                              extLabel: 'MPH',
                              category: 'sim' as const,
                            },
                            {
                              id: 'demo-csv',
                              name: 'velocity_pressure.csv',
                              media_type: 'text/csv',
                              desc: '截面数据 · 1.2 MB',
                              extLabel: 'CSV',
                              category: 'sim' as const,
                            },
                            {
                              id: 'demo-pdf',
                              name: `设计与仿真报告_${activeDemoVersion}.pdf`,
                              media_type: 'application/pdf',
                              desc: '自动生成 · 2.6 MB',
                              extLabel: 'PDF',
                              category: 'doc' as const,
                            },
                          ].map((f) => (
                            <FileRow
                              key={f.id}
                              artifact={f}
                              onDownload={handleDownloadArtifact}
                            />
                          ))}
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
                                <span className="badge">
                                  入口 {ver.parameters.geometry.continuous_channel_width} μm
                                </span>
                                <span className="badge">
                                  出口 {ver.parameters.geometry.outlet_width} μm
                                </span>
                                <span className="badge">
                                  高度 {ver.parameters.geometry.channel_height} μm
                                </span>
                              </div>
                            </div>
                          </div>
                        ))
                      ) : (
                        <>
                          <div
                            className={`tl-item ${activeDemoVersion === 'v2' ? 'current' : ''}`}
                            onClick={() => {
                              setActiveDemoVersion('v2');
                              setFilletRadiusUm(20);
                              setFormDesign((prev) => ({
                                ...prev,
                                geometry: { ...prev.geometry, outlet_width: 120 },
                              }));
                            }}
                          >
                            <span className="tl-node">2</span>
                            <div>
                              <div className="tl-title">
                                v2 · 收窄出口{' '}
                                {v2Decision === 'approved' ? (
                                  <span className="badge badge-success">已仿真</span>
                                ) : (
                                  <span className="badge badge-warning">待审批</span>
                                )}
                              </div>
                              <div className="tl-meta">AI 建议 · 刚刚</div>
                              <div className="tl-chips">
                                <span className="badge">出口 150 → 120 μm</span>
                                <span className="badge">圆角 0 → 20 μm</span>
                              </div>
                            </div>
                          </div>
                          <div
                            className={`tl-item ${activeDemoVersion === 'v1' ? 'current' : ''}`}
                            onClick={() => {
                              setActiveDemoVersion('v1');
                              setFilletRadiusUm(0);
                              setFormDesign(INITIAL_DEMO_DESIGN_V1);
                            }}
                          >
                            <span className="tl-node">1</span>
                            <div>
                              <div className="tl-title">
                                v1 · 初始设计 <span className="badge badge-success">已仿真</span>
                              </div>
                              <div className="tl-meta">你确认 · 今天 16:02 · job_0192</div>
                              <div className="tl-chips">
                                <span className="badge">压降 386 Pa</span>
                                <span className="badge">最大流速 12.4 mm/s</span>
                              </div>
                            </div>
                          </div>
                          <div className="tl-item">
                            <span className="tl-node" style={{ borderStyle: 'dashed' }}>
                              ·
                            </span>
                            <div>
                              <div className="tl-title">原始需求</div>
                              <div className="tl-meta">今天 16:01 · 自然语言输入</div>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </aside>
          </section>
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

      {/* ================= Modal: Manual Design Run (/design-runs) ================= */}
      {showManualModal && (
        <div className="modal-backdrop" onClick={() => setShowManualModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <span>参数化建模直连 (POST /api/projects/&#123;id&#125;/design-runs)</span>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                onClick={() => setShowManualModal(false)}
              >
                <X className="icon icon-sm" />
              </button>
            </div>
            <div className="modal-body">
              <div style={{ fontSize: 13, color: 'var(--text-2)' }}>
                无需调用大模型，直接向后端提交结构化 <span className="mono">Design</span> 参数并生成闭合 DXF 流道轮廓、端口元数据与二维预览。
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setFormDesign({
                      chip_type: 'straight',
                      geometry: {
                        unit: 'um',
                        continuous_channel_width: 100,
                        continuous_channel_length: 1000,
                        outlet_width: 100,
                        outlet_length: 1000,
                        channel_height: 50,
                      },
                      simulation: null,
                    })
                  }
                >
                  载入契约示例：直通道 (仅 CAD)
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setFormDesign({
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
                      simulation: null,
                    })
                  }
                >
                  载入 T 型芯片 (仅 CAD)
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setFormDesign({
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
                      simulation: null,
                    })
                  }
                >
                  载入 Y 型混合器
                </button>
              </div>

              <div className="field">
                <div className="field-label">芯片拓扑 (chip_type)</div>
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
                      }));
                    }}
                  >
                    <option value="straight">straight (直通道)</option>
                    <option value="T_junction">T_junction (T 型通道)</option>
                    <option value="Y_junction">Y_junction (Y 型通道)</option>
                  </select>
                </label>
              </div>

              <div className="field">
                <div className="field-label">连续相宽度 / 长度</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <label className="input" style={{ flex: 1 }}>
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
                    <span className="unit">W</span>
                  </label>
                  <label className="input" style={{ flex: 1 }}>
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
                    <span className="unit">L</span>
                  </label>
                </div>
              </div>

              {formDesign.chip_type !== 'straight' && (
                <div className="field">
                  <div className="field-label">分散相宽度 / 长度</div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <label className="input" style={{ flex: 1 }}>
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
                      <span className="unit">W</span>
                    </label>
                    <label className="input" style={{ flex: 1 }}>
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
                      <span className="unit">L</span>
                    </label>
                  </div>
                </div>
              )}

              <div className="field">
                <div className="field-label">出口宽度 / 长度</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <label className="input" style={{ flex: 1 }}>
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
                    <span className="unit">W</span>
                  </label>
                  <label className="input" style={{ flex: 1 }}>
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
                    <span className="unit">L</span>
                  </label>
                </div>
              </div>

              <div className="field">
                <div className="field-label">通道高度 (channel_height)</div>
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
                提交参数并生成待确认快照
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
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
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
                  {
                    name: '蛇形混合通道',
                    desc: '多回折被动混合与压降分析 · 二期模板',
                    ready: false,
                    design: INITIAL_DEMO_DESIGN_V1,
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
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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
