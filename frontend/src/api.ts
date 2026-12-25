import {
  AgentBoard,
  AgentMessage,
  AgentMessageEvent,
  AgentMetrics,
  AgentMode,
  AgentModels,
  AgentProgressEvent,
  AgentRole,
  AgentTask,
  AuthModeResponse,
  Capabilities,
  DashboardRange,
  DashboardSummary,
  Design,
  LoginCodeResponse,
  ModelConfigInput,
  ModelConfigPublic,
  ModelDiscoveryResult,
  ModelProviderInfo,
  ModelTestResult,
  ProjectSummary,
  RunRecord,
  RunSnapshot,
  SimulationJobResponse,
  StartAgentRunPayload,
  TaskState,
  VersionRecord,
} from './types';
export { computeClientPreview } from './utils/clientPreview';

export interface ComputeNodeInfo {
  id: string;
  hostname: string;
  version?: string | null;
  cpu_count: number;
  last_seen: string;
  owner?: string | null;
}

export interface ComputeTokenResponse {
  token: string;
  created_at: string;
}

export interface MyComputeNodesResponse {
  has_personal_token: boolean;
  client_bundle_ready?: boolean;
  nodes: ComputeNodeInfo[];
}

const TOKEN_STORAGE_KEY = 'fc-auth-token';
const API_BASE_STORAGE_KEY = 'fc-api-base';
export const DEFAULT_LOCAL_AGENT_URL = 'http://127.0.0.1:18765';
let runtimeLocalBackendUrl = DEFAULT_LOCAL_AGENT_URL;
export const LOCAL_EXE_RELEASES_URL = 'https://github.com/JChieve/FlowChip-Studio/releases';
export const LOCAL_EXE_DOWNLOAD_URL =
  ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_LOCAL_AGENT_DOWNLOAD_URL || '').trim() ||
  'https://github.com/JChieve/FlowChip-Studio/releases/latest/download/FlowChipStudio.exe';

export function setDefaultLocalBackendUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  if (clean) {
    runtimeLocalBackendUrl = clean;
  }
}

export function getDefaultLocalBackendUrl(): string {
  return runtimeLocalBackendUrl;
}

export function hasCustomApiBase(): boolean {
  if (typeof localStorage === 'undefined') return false;
  return Boolean((localStorage.getItem(API_BASE_STORAGE_KEY) || '').trim());
}

export function getAuthToken(): string {
  return sessionStorage.getItem(TOKEN_STORAGE_KEY) || localStorage.getItem(TOKEN_STORAGE_KEY) || '';
}

export function setAuthToken(token: string, persist = true): void {
  const clean = token.trim();
  if (!clean) {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    return;
  }
  sessionStorage.setItem(TOKEN_STORAGE_KEY, clean);
  if (persist) {
    localStorage.setItem(TOKEN_STORAGE_KEY, clean);
  }
}

export function getApiBase(): string {
  const stored = (localStorage.getItem(API_BASE_STORAGE_KEY) || '').trim();
  const envBase = ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_API_BASE || '').trim();
  const isFileProtocol =
    typeof window !== 'undefined' && window.location && window.location.protocol === 'file:';
  const fallback = isFileProtocol ? runtimeLocalBackendUrl : '';
  return (stored || envBase || fallback).replace(/\/+$/, '');
}

export function setApiBase(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  if (!clean) {
    localStorage.removeItem(API_BASE_STORAGE_KEY);
  } else {
    localStorage.setItem(API_BASE_STORAGE_KEY, clean);
  }
}

export function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
}

export class ApiError extends Error {
  status: number;
  detail: string;
  constructor(status: number, detail: string) {
    super(detail || `HTTP ${status}`);
    this.status = status;
    this.detail = detail;
  }
}

function buildHeaders(extra?: Record<string, string>, idempotencyKey?: string): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const token = getAuthToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return headers;
}

async function requestJson<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    idempotencyKey?: string;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const method = options.method || 'GET';
  const headers = buildHeaders(
    options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    method === 'POST' ? options.idempotencyKey || makeIdempotencyKey() : undefined
  );
  const res = await transport(`${getApiBase()}${path}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === 'string') {
        detail = errBody.detail;
      } else if (Array.isArray(errBody?.detail)) {
        const msgs = errBody.detail
          .map((item: { msg?: string; loc?: unknown[] }) => {
            const loc = Array.isArray(item?.loc) ? item.loc.slice(1).join('.') : '';
            const msg = typeof item?.msg === 'string' ? item.msg : '';
            return loc && msg ? `${loc}: ${msg}` : msg || loc;
          })
          .filter(Boolean);
        detail = msgs.length > 0 ? msgs.slice(0, 2).join('；') : `参数校验失败 (${res.status})`;
      } else {
        detail = JSON.stringify(errBody?.detail || errBody).slice(0, 220);
      }
    } catch {
      try {
        detail = (await res.text()) || detail;
      } catch {
        // ignore
      }
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

export interface HealthCheckResponse {
  status: string;
  local_mode?: boolean;
  data_dir?: string;
}

async function transport(url: string, init: RequestInit = {}): Promise<Response> {
  const local = typeof window !== 'undefined' && window.flowchipDesktop?.local;
  const relative = url.startsWith('/') && !url.startsWith('//');
  if (!local || !(relative || url.startsWith(runtimeLocalBackendUrl + '/'))) return fetch(url, init);
  const path = relative ? url : url.slice(runtimeLocalBackendUrl.length);
  const signal = init.signal;
  signal?.throwIfAborted();
  const headers: Record<string,string> = {};
  new Headers(init.headers).forEach((value, name) => {
    if (name === 'last-event-id' || name === 'idempotency-key') headers[name] = value;
  });
  const head = await local({ op:'start', method:init.method || 'GET', path, headers, body:init.body });
  if (head.error) throw Error(head.error);
  const id = head.id;
  const cancel = () => { void local({op:'cancel',id}).catch(() => {}); };
  if (signal?.aborted) { cancel(); signal.throwIfAborted(); }
  let detach: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      signal?.addEventListener('abort', abort, {once:true});
      function abort() { cancel(); controller.error(signal?.reason); }
      detach = () => signal?.removeEventListener('abort', abort);
    },
    async pull(controller) {
      try {
        const data = await local({op:'pull',id});
        if (signal?.aborted) return;
        if (data.error) throw Error(data.error);
        if (data.done) { detach(); controller.close(); }
        else if (data.chunk) controller.enqueue(new Uint8Array(data.chunk));
      } catch (error) { detach(); controller.error(error); }
    },
    cancel() { detach(); cancel(); },
  });
  return new Response(stream, {status:head.status, headers:head.headers});
}

export async function probeHealthUrl(baseUrl: string): Promise<HealthCheckResponse> {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  const res = await transport(`${clean}/healthz`);
  if (!res.ok) throw new ApiError(res.status, 'Health check failed');
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    throw new ApiError(502, 'Invalid health response');
  }
  return res.json() as Promise<HealthCheckResponse>;
}

export async function checkHealth(): Promise<HealthCheckResponse> {
  return probeHealthUrl(getApiBase());
}

export async function fetchAuthMode(): Promise<AuthModeResponse> {
  const res = await transport(`${getApiBase()}/api/auth/mode`);
  if (!res.ok) throw new ApiError(res.status, 'Auth mode check failed');
  return res.json();
}

export async function loginWithCode(code: string): Promise<LoginCodeResponse> {
  const res = await transport(`${getApiBase()}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim() }),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === 'string') {
        detail = errBody.detail;
      } else if (Array.isArray(errBody?.detail)) {
        const msgs = errBody.detail
          .map((item: { msg?: string; loc?: unknown[] }) => {
            const loc = Array.isArray(item?.loc) ? item.loc.slice(1).join('.') : '';
            const msg = typeof item?.msg === 'string' ? item.msg : '';
            return loc && msg ? `${loc}: ${msg}` : msg || loc;
          })
          .filter(Boolean);
        detail = msgs.length > 0 ? msgs.slice(0, 2).join('；') : `参数校验失败 (${res.status})`;
      } else {
        detail = JSON.stringify(errBody?.detail || errBody).slice(0, 220);
      }
    } catch {
      // ignore
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as LoginCodeResponse;
}

export async function logoutSession(): Promise<void> {
  const token = getAuthToken();
  if (!token) return;
  try {
    await transport(`${getApiBase()}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // best-effort logout
  }
}

export async function fetchCapabilities(): Promise<Capabilities> {
  return requestJson<Capabilities>('/api/capabilities');
}

export async function fetchProjects(limit = 50, offset = 0): Promise<ProjectSummary[]> {
  return requestJson<ProjectSummary[]>(`/api/projects?limit=${limit}&offset=${offset}`);
}

export async function createProject(name: string, idempotencyKey?: string): Promise<ProjectSummary> {
  return requestJson<ProjectSummary>('/api/projects', {
    method: 'POST',
    body: { name },
    idempotencyKey,
  });
}

export async function renameProject(projectId: string, name: string): Promise<ProjectSummary> {
  return requestJson<ProjectSummary>(`/api/projects/${projectId}`, {
    method: 'PUT',
    body: { name },
  });
}

export async function deleteProject(projectId: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/api/projects/${projectId}`, {
    method: 'DELETE',
  });
}

export async function fetchProjectVersions(projectId: string, limit = 50, offset = 0): Promise<VersionRecord[]> {
  return requestJson<VersionRecord[]>(`/api/projects/${projectId}/versions?limit=${limit}&offset=${offset}`);
}

export async function createProjectVersion(projectId: string, design: Design): Promise<VersionRecord> {
  return requestJson<VersionRecord>(`/api/projects/${projectId}/versions`, {
    method: 'POST',
    body: design,
  });
}

export async function fetchProjectRuns(projectId: string, limit = 50, offset = 0): Promise<RunRecord[]> {
  return requestJson<RunRecord[]>(`/api/projects/${projectId}/runs?limit=${limit}&offset=${offset}`);
}

const VALID_AGENT_ROLES = new Set<string>([
  'main',
  'cad',
  'cad_vision',
  'simulation',
  'comsol_vision',
  'review',
  'audit',
  'analysis',
]);

const VALID_TASK_STATES = new Set<string>([
  'running',
  'completed',
  'needs_input',
  'rework',
  'failed',
  'cancelled',
]);

export interface BuildAgentRunBodyOptions {
  supportsAgentModes?: boolean;
  supportedRoles?: readonly string[];
}

export function sanitizeAgentModels(
  agentModels?: AgentModels | null,
  supportedRoles?: readonly string[]
): AgentModels {
  if (!agentModels || typeof agentModels !== 'object') return {};
  const allowed =
    supportedRoles && supportedRoles.length > 0 ? new Set<string>(supportedRoles) : VALID_AGENT_ROLES;
  const clean: AgentModels = {};
  for (const [role, rawId] of Object.entries(agentModels)) {
    if (!allowed.has(role)) continue;
    if (typeof rawId !== 'string') continue;
    const trimmed = rawId.trim();
    if (!trimmed) continue;
    if (trimmed.includes('::')) {
      const idx = trimmed.indexOf('::');
      const cid = trimmed.slice(0, idx).trim();
      const mname = trimmed.slice(idx + 2).trim();
      if (!cid || !mname) continue;
      clean[role as AgentRole] = `${cid}::${mname}`;
    } else {
      clean[role as AgentRole] = trimmed;
    }
  }
  return clean;
}

export function buildStartAgentRunBody(
  payload: StartAgentRunPayload,
  options: BuildAgentRunBodyOptions = {}
): Record<string, unknown> {
  const cleanPayload: Record<string, unknown> = { message: payload.message };
  if (payload.thread_id) cleanPayload.thread_id = payload.thread_id;
  if (payload.parent_version_id) cleanPayload.parent_version_id = payload.parent_version_id;
  if (payload.model_config_id) cleanPayload.model_config_id = payload.model_config_id;
  if (payload.model) cleanPayload.model = payload.model;

  if (options.supportsAgentModes !== false) {
    if (payload.agent_mode === 'subagents' || payload.agent_mode === 'team') {
      cleanPayload.agent_mode = payload.agent_mode;
    }
    const cleanAgentModels = sanitizeAgentModels(payload.agent_models, options.supportedRoles);
    if (Object.keys(cleanAgentModels).length > 0) {
      cleanPayload.agent_models = cleanAgentModels;
    }
  }
  return cleanPayload;
}

export async function startAgentRun(
  projectId: string,
  payload: StartAgentRunPayload,
  idempotencyKey?: string,
  options?: BuildAgentRunBodyOptions
): Promise<RunSnapshot> {
  const cleanPayload = buildStartAgentRunBody(payload, options);
  return requestJson<RunSnapshot>(`/api/projects/${projectId}/agent-runs`, {
    method: 'POST',
    body: cleanPayload,
    idempotencyKey,
  });
}

function normalizeTaskState(raw: unknown): TaskState {
  if (typeof raw === 'string' && VALID_TASK_STATES.has(raw)) {
    return raw as TaskState;
  }
  return 'running';
}

export function normalizeAgentBoard(raw: unknown): AgentBoard {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const mode: AgentMode = obj.mode === 'team' ? 'team' : 'subagents';
  const rawTasks = Array.isArray(obj.tasks) ? obj.tasks : [];
  const rawMessages = Array.isArray(obj.messages) ? obj.messages : [];

  const tasks: AgentTask[] = rawTasks
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : '',
      run_id: typeof item.run_id === 'string' ? item.run_id : '',
      role: typeof item.role === 'string' && item.role ? item.role : 'unknown',
      metrics: parseMetrics(item.metrics),
      note: typeof item.note === 'string' ? item.note : undefined,
      state: normalizeTaskState(item.state),
      attempt:
        typeof item.attempt === 'number' && Number.isFinite(item.attempt)
          ? Math.max(0, Math.floor(item.attempt))
          : 0,
      skills: Array.isArray(item.skills)
        ? item.skills.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        : [],
      created_at: typeof item.created_at === 'string' ? item.created_at : '',
      finished_at: typeof item.finished_at === 'string' ? item.finished_at : null,
    }))
    .filter((task) => Boolean(task.id));

  const seenMsgIds = new Set<number>();
  const messages: AgentMessage[] = [];
  for (const item of rawMessages) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = Number(rec.id);
    if (!Number.isFinite(id) || seenMsgIds.has(id)) continue;
    seenMsgIds.add(id);
    messages.push({
      id,
      run_id: typeof rec.run_id === 'string' ? rec.run_id : '',
      sender: typeof rec.sender === 'string' ? rec.sender : 'unknown',
      recipient: typeof rec.recipient === 'string' ? rec.recipient : 'unknown',
      body: typeof rec.body === 'string' ? rec.body : '',
      created_at: typeof rec.created_at === 'string' ? rec.created_at : '',
    });
  }
  messages.sort((a, b) => a.id - b.id);

  return { mode, tasks, messages };
}

function parseMetrics(raw: unknown): AgentMetrics | undefined {
  if (!raw || typeof raw !== 'object') return;
  const m = raw as AgentMetrics;
  if (![m.steps, m.max_steps, m.used, m.budget, m.revision].every(n => Number.isSafeInteger(n) && n >= 0)) return;
  return { steps: m.steps, max_steps: m.max_steps, used: m.used, budget: m.budget, revision: m.revision };
}

export async function fetchRunAgents(runId: string, signal?: AbortSignal): Promise<AgentBoard> {
  const raw = await requestJson<unknown>(`/api/runs/${runId}/agents`, { signal });
  return normalizeAgentBoard(raw);
}

export async function startDesignRun(
  projectId: string,
  design: Design,
  idempotencyKey?: string,
  parentVersionId?: string | null
): Promise<RunSnapshot> {
  const query = parentVersionId ? `?parent_version_id=${encodeURIComponent(parentVersionId)}` : '';
  return requestJson<RunSnapshot>(`/api/projects/${projectId}/design-runs${query}`, {
    method: 'POST',
    body: design,
    idempotencyKey,
  });
}

export async function fetchRunSnapshot(runId: string, signal?: AbortSignal): Promise<RunSnapshot> {
  return requestJson<RunSnapshot>(`/api/runs/${runId}`, { signal });
}

export async function cancelRun(runId: string): Promise<RunSnapshot> {
  return requestJson<RunSnapshot>(`/api/runs/${runId}/cancel`, {
    method: 'POST',
  });
}

export async function submitDecision(
  runId: string,
  payload: {
    decision_id: string;
    decision: 'approve' | 'reject';
    parameters?: Design;
  },
  idempotencyKey?: string
): Promise<RunSnapshot> {
  return requestJson<RunSnapshot>(`/api/runs/${runId}/decisions`, {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

export async function fetchSimulationJob(jobId: string): Promise<SimulationJobResponse> {
  return requestJson<SimulationJobResponse>(`/api/simulations/${jobId}`);
}

export async function fetchArtifactBlob(artifactId: string): Promise<Blob> {
  const res = await transport(`${getApiBase()}/api/artifacts/${artifactId}`, {
    method: 'GET',
    headers: buildHeaders(),
  });
  if (!res.ok) {
    let detail = `无法下载文件 (${res.status})`;
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === 'string' && errBody.detail) {
        detail = `${errBody.detail} (${res.status})`;
      }
    } catch {
      // ignore
    }
    throw new ApiError(res.status, detail);
  }
  return res.blob();
}

export async function fetchArtifactJson<T>(artifactId: string): Promise<T> {
  const blob = await fetchArtifactBlob(artifactId);
  const text = await blob.text();
  return JSON.parse(text) as T;
}

export interface RunSSEHandlers {
  onTrace?: (id: number, type: string, payload: Record<string, unknown>) => void;
  onAgentProgress?: (text: string, eventId: number) => void;
  onAgentProgressEvent?: (data: AgentProgressEvent, eventId: number) => void;
  onAgentMessageEvent?: (data: AgentMessageEvent, eventId: number) => void;
  onStatus?: (status: RunSnapshot['status'], eventId: number) => void;
  onAssistantMessage?: (text: string, eventId: number) => void;
  onDecisionRequired?: (pending: NonNullable<RunSnapshot['pending']>, eventId: number) => void;
  onToolProgress?: (
    data: {
      tool: string;
      state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
      job_id?: string;
      version_id?: string;
      error?: string;
    },
    eventId: number
  ) => void;
  onArtifactReady?: (
    data: { id: string; name: string; media_type: string; job_id: string },
    eventId: number
  ) => void;
  onRunError?: (
    code: string,
    eventId: number,
    meta?: { category?: string; analysis?: string | null }
  ) => void;
  onSnapshotRefresh?: (snapshot: RunSnapshot) => void;
  onReconnect?: () => void;
  onConnectionError?: (err: unknown) => void;
}

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'rejected', 'needs_input', 'cancelled']);
const PERMANENT_SSE_ERRORS = new Set([401, 403, 404]);
const MAX_CONSECUTIVE_409 = 5;

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function subscribeRunEvents(
  runId: string,
  initialLastEventId: number,
  handlers: RunSSEHandlers
): () => void {
  let aborted = false;
  let controller = new AbortController();
  let cursor = initialLastEventId;
  const processedIds = new Set<number>();
  let terminalReached = false;

  const dispatchFrame = (idStr: string, eventType: string, dataStr: string) => {
    if (aborted) return;
    const id = Number(idStr);
    if (!Number.isFinite(id) || processedIds.has(id)) return;
    processedIds.add(id);
    if (id > cursor) cursor = id;

    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(dataStr);
    } catch {
      return;
    }

    if (['agent.trace', 'agent.progress', 'tool.progress', 'run.status', 'run.error'].includes(eventType)) {
      handlers.onTrace?.(id, eventType, payload);
    }
    switch (eventType) {
      case 'run.status': {
        const status = payload.status as RunSnapshot['status'];
        if (status) {
          handlers.onStatus?.(status, id);
          if (TERMINAL_STATUSES.has(status)) {
            terminalReached = true;
          }
        }
        break;
      }
      case 'assistant.message': {
        if (typeof payload.text === 'string') {
          handlers.onAssistantMessage?.(payload.text, id);
        }
        break;
      }
      case 'decision.required': {
        handlers.onDecisionRequired?.(payload as unknown as NonNullable<RunSnapshot['pending']>, id);
        break;
      }
      case 'agent.progress': {
        const roles: Record<string, [string, string]> = {
          main: ['设计总控', '正在分析需求'],
          cad: ['CAD 建模师', '正在生成并校验几何草稿'],
          cad_vision: ['CAD 视觉质检', '正在看图审查 2D 几何渲染图'],
          simulation: ['COMSOL 仿真师', '正在匹配端口与仿真条件'],
          comsol_vision: ['流场视觉诊断', '正在看图诊断仿真云图与流场'],
          review: ['工程审查员', '正在核对需求与方案'],
          audit: ['独立复核员', '正在独立复核工程约束'],
          analysis: ['仿真解读师', '正在解读求解指标'],
        };
        const agent = typeof payload.agent === 'string' && payload.agent.trim() ? payload.agent.trim() : 'unknown';
        const taskId = typeof payload.task_id === 'string' ? payload.task_id : '';
        const stage = typeof payload.stage === 'string' && payload.stage.trim() ? payload.stage.trim() : 'running';
        const rawAttempt = Number(payload.attempt);
        const attempt = Number.isInteger(rawAttempt) && rawAttempt >= 0 ? rawAttempt : 0;

        if (taskId) {
          handlers.onAgentProgressEvent?.({ task_id: taskId, agent, stage, attempt,
            metrics: parseMetrics(payload), note: typeof payload.note === 'string' ? payload.note : undefined }, id);
        }

        const [roleLabel, runningCopy] = roles[agent] ?? ['协作角色', '处理中'];
        const suffix = attempt > 1 ? `（第 ${attempt} 次）` : '';
        const activity =
          stage === 'retry'
            ? '正在修正参数'
            : stage === 'needs_input'
            ? '需要补充信息'
            : stage === 'rework'
            ? '已退回修正'
            : stage === 'failed'
            ? '执行失败'
            : stage === 'cancelled'
            ? '已停止'
            : stage === 'completed'
            ? agent === 'simulation'
              ? '参数已配置'
              : '已完成'
            : stage === 'running'
            ? runningCopy
            : '处理中';
        handlers.onAgentProgress?.(`${roleLabel} · ${payload.note || activity}${suffix}`, id);
        break;
      }
      case 'agent.message': {
        const sender = typeof payload.sender === 'string' ? payload.sender : 'unknown';
        const recipient = typeof payload.recipient === 'string' ? payload.recipient : 'unknown';
        const messageId = Number(payload.message_id);
        if (Number.isFinite(messageId)) {
          handlers.onAgentMessageEvent?.({ sender, recipient, message_id: messageId }, id);
        }
        break;
      }
      case 'tool.progress': {
        handlers.onToolProgress?.(
          payload as {
            tool: string;
            state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
            job_id?: string;
            version_id?: string;
            error?: string;
          },
          id
        );
        break;
      }
      case 'artifact.ready': {
        handlers.onArtifactReady?.(
          payload as { id: string; name: string; media_type: string; job_id: string },
          id
        );
        break;
      }
      case 'run.error': {
        if (typeof payload.code === 'string') {
          handlers.onRunError?.(payload.code, id, {
            category: typeof payload.category === 'string' ? payload.category : undefined,
            analysis: typeof payload.analysis === 'string' ? payload.analysis : null,
          });
        }
        break;
      }
    }
  };

  const parseAndDispatchBlock = (block: string) => {
    const lines = block.split(/\r?\n/);
    let frameId = '';
    let frameEvent = 'message';
    const dataLines: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.replace(/\r$/, '');
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('id:')) {
        frameId = line.slice(3).trim();
      } else if (line.startsWith('event:')) {
        frameEvent = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        const rawData = line.startsWith('data: ') ? line.slice(6) : line.slice(5);
        dataLines.push(rawData);
      }
    }

    if (frameId && dataLines.length > 0) {
      dispatchFrame(frameId, frameEvent, dataLines.join('\n'));
    }
  };

  let reconnectCount = 0;
  let errorStreak = 0;
  let consecutive409 = 0;

  const connectLoop = async () => {
    while (!aborted && !terminalReached) {
      controller = new AbortController();
      try {
        const traceQuery = handlers.onTrace ? '&trace_only=true' : '';
        const res = await transport(`${getApiBase()}/api/runs/${runId}/events?after=${cursor}${traceQuery}`, {
          method: 'GET',
          headers: buildHeaders({
            Accept: 'text/event-stream',
            'Last-Event-ID': String(cursor),
          }),
          signal: controller.signal,
        });

        if (aborted) return;

        if (res.status === 409) {
          consecutive409 += 1;
          const snap = await fetchRunSnapshot(runId, controller.signal);
          if (aborted) return;
          cursor = snap.last_event_id;
          handlers.onSnapshotRefresh?.(snap);
          handlers.onReconnect?.();
          if (TERMINAL_STATUSES.has(snap.status)) {
            terminalReached = true;
            return;
          }
          if (consecutive409 >= MAX_CONSECUTIVE_409) {
            handlers.onConnectionError?.(new ApiError(409, 'SSE 游标持续冲突，已停止自动重连'));
            return;
          }
          const delay409 = Math.min(400 * 2 ** (consecutive409 - 1), 6000);
          await sleepAbortable(delay409, controller.signal);
          continue;
        }

        if (PERMANENT_SSE_ERRORS.has(res.status)) {
          handlers.onConnectionError?.(new ApiError(res.status, `SSE status ${res.status}`));
          return;
        }

        if (!res.ok || !res.body) {
          throw new ApiError(res.status, `SSE status ${res.status}`);
        }

        consecutive409 = 0;
        errorStreak = 0;

        if (reconnectCount > 0) {
          handlers.onReconnect?.();
        }
        reconnectCount += 1;

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (!aborted) {
          const { value, done } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split(/\r?\n\r?\n/);
          buffer = blocks.pop() ?? '';

          for (const block of blocks) {
            if (block.trim()) {
              parseAndDispatchBlock(block);
            }
          }
        }

        // Flush any trailing complete frame that lacked a terminating blank line at EOF
        if (!aborted && buffer.trim()) {
          parseAndDispatchBlock(buffer);
          buffer = '';
        }

        if (!aborted && !terminalReached) {
          try {
            const snap = await fetchRunSnapshot(runId, controller.signal);
            if (aborted) return;
            // On normal EOF/disconnect, keep `cursor` at the last actually processed SSE ID
            // so reconnect replays any unconsumed agent/tool/artifact events without skipping.
            if (TERMINAL_STATUSES.has(snap.status)) {
              terminalReached = true;
              handlers.onSnapshotRefresh?.(snap);
              return;
            }
          } catch {
            if (aborted) return;
            // ignore transient snapshot poll failure and retry SSE with existing cursor
          }
          await sleepAbortable(400, controller.signal);
          continue;
        }
      } catch (err) {
        if (aborted) return;
        if (err instanceof ApiError && PERMANENT_SSE_ERRORS.has(err.status)) {
          handlers.onConnectionError?.(err);
          return;
        }
        errorStreak += 1;
        handlers.onConnectionError?.(err);
      }

      if (!aborted && !terminalReached) {
        const delayMs = Math.min(1000 * 2 ** Math.min(errorStreak - 1, 4), 15000);
        await sleepAbortable(delayMs, controller.signal);
      }
    }
  };

  void connectLoop();

  return () => {
    aborted = true;
    controller.abort();
  };
}

/* ---------- Universal Model API Config ---------- */

export async function fetchModelProviders(): Promise<ModelProviderInfo[]> {
  return requestJson<ModelProviderInfo[]>('/api/model-providers');
}

export async function fetchModelConfigs(): Promise<ModelConfigPublic[]> {
  return requestJson<ModelConfigPublic[]>('/api/model-configs');
}

export async function fetchModelHealth(): Promise<
  Record<
    string,
    {
      status: 'ok' | 'timeout' | 'error';
      latencyMs?: number;
      error?: string;
      detail?: string;
      vision?: boolean;
      checkedAt: number;
    }
  >
> {
  return requestJson('/api/model-configs/health');
}

export async function createModelConfig(payload: ModelConfigInput): Promise<ModelConfigPublic> {
  return requestJson<ModelConfigPublic>('/api/model-configs', {
    method: 'POST',
    body: payload,
  });
}

export async function updateModelConfig(
  configId: string,
  payload: ModelConfigInput
): Promise<ModelConfigPublic> {
  return requestJson<ModelConfigPublic>(`/api/model-configs/${configId}`, {
    method: 'PUT',
    body: payload,
  });
}

export async function setDefaultModelConfig(configId: string): Promise<ModelConfigPublic> {
  return requestJson<ModelConfigPublic>(`/api/model-configs/${configId}/default`, {
    method: 'POST',
  });
}

export async function deleteModelConfig(configId: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/api/model-configs/${configId}`, {
    method: 'DELETE',
  });
}

export async function testModelConfig(
  configId: string,
  options?: { model?: string; vision?: boolean; timeout?: number; signal?: AbortSignal }
): Promise<ModelTestResult> {
  const bodyPayload: { model?: string; vision?: boolean; timeout?: number } = {};
  if (options?.model) bodyPayload.model = options.model;
  if (options?.vision) bodyPayload.vision = options.vision;
  if (typeof options?.timeout === 'number') bodyPayload.timeout = options.timeout;
  return requestJson<ModelTestResult>(`/api/model-configs/${configId}/test`, {
    method: 'POST',
    body: Object.keys(bodyPayload).length > 0 ? bodyPayload : undefined,
    signal: options?.signal,
  });
}

export interface RoleRecommendResponse {
  ok: boolean;
  fallback?: boolean;
  advisor_model?: string;
  fast?: string[];
  strong?: string[];
  vision?: string[];
  reason?: string;
}

export async function recommendRoleModels(
  payload: {
    roles: string[];
    candidates: Array<{
      value: string;
      model_id: string;
      provider: string;
      is_default: boolean;
      health_status?: string;
      latency_ms?: number;
    }>;
  },
  signal?: AbortSignal
): Promise<RoleRecommendResponse> {
  return requestJson<RoleRecommendResponse>('/api/model-configs/recommend-roles', {
    method: 'POST',
    body: payload,
    signal,
  });
}

export async function fetchModelConfigModels(configId: string): Promise<ModelDiscoveryResult> {
  return requestJson<ModelDiscoveryResult>(`/api/model-configs/${configId}/models`);
}

export async function discoverModelsDraft(payload: {
  provider: string;
  base_url: string;
  api_key?: string | null;
  config_id?: string | null;
}): Promise<ModelDiscoveryResult> {
  return requestJson<ModelDiscoveryResult>('/api/model-configs/discover', {
    method: 'POST',
    body: payload,
  });
}

/* ---------- Personal COMSOL Compute Relay ---------- */

export async function fetchMyComputeNodes(): Promise<MyComputeNodesResponse> {
  return requestJson<MyComputeNodesResponse>('/api/compute/my-nodes');
}

export async function rotateComputeToken(): Promise<ComputeTokenResponse> {
  return requestJson<ComputeTokenResponse>('/api/compute/token', {
    method: 'POST',
  });
}

export async function revokeComputeToken(): Promise<{ revoked: boolean }> {
  return requestJson<{ revoked: boolean }>('/api/compute/token', {
    method: 'DELETE',
  });
}

export async function downloadComputeClientBundle(payload: {
  server_url?: string;
  token?: string | null;
  work_dir?: string;
} = {}): Promise<{ blob: Blob; filename: string; tokenRotated: boolean }> {
  const res = await transport(`${getApiBase()}/api/compute/client-bundle`, {
    method: 'POST',
    headers: buildHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `无法下载客户端 (${res.status})`;
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === 'string' && errBody.detail) {
        detail = errBody.detail;
      }
    } catch {
      // ignore
    }
    throw new ApiError(res.status, detail);
  }
  const blob = await res.blob();
  const tokenRotated = res.headers.get('X-FlowChip-Token-Rotated') === '1';
  return { blob, filename: 'FlowChip-COMSOL-Client.zip', tokenRotated };
}

/* ---------- Local Agent PyInstaller Packaging ---------- */

export interface LocalExeBuildStatus {
  supported: boolean;
  state: 'idle' | 'running' | 'succeeded' | 'failed';
  exe_exists: boolean;
  exe_path: string;
  exe_size_mb: number | null;
  log_tail: string;
  error: string | null;
}

export async function fetchLocalExeBuildStatus(): Promise<LocalExeBuildStatus> {
  return requestJson<LocalExeBuildStatus>('/api/local/build-exe/status');
}

export async function startLocalExeBuild(skipFrontend = false): Promise<LocalExeBuildStatus> {
  const qs = skipFrontend ? '?skip_frontend=true' : '';
  return requestJson<LocalExeBuildStatus>(`/api/local/build-exe${qs}`, {
    method: 'POST',
  });
}

export function getLocalExeDownloadUrl(): string {
  return `${getApiBase()}/api/local/build-exe/download`;
}

export async function fetchDashboardSummary(
  range: DashboardRange = '30d',
  projectId?: string | null,
  signal?: AbortSignal
): Promise<DashboardSummary> {
  const params = new URLSearchParams({ range });
  if (projectId) params.set('project_id', projectId);
  return requestJson<DashboardSummary>(`/api/dashboard/summary?${params.toString()}`, { signal });
}

/* ---------- Backend Standard DXF Export & Local Open ---------- */

export async function exportBackendDxf(design: Design): Promise<Blob> {
  const res = await transport(`${getApiBase()}/api/cad/export-dxf`, {
    method: 'POST',
    headers: buildHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(design),
  });
  if (!res.ok) {
    let detail = `导出标准 DXF 失败 (${res.status})`;
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === 'string' && errBody.detail) {
        detail = errBody.detail;
      }
    } catch {
      // ignore
    }
    throw new ApiError(res.status, detail);
  }
  return res.blob();
}

export async function openArtifactLocally(
  artifactId: string
): Promise<{ opened: boolean; path?: string }> {
  return requestJson<{ opened: boolean; path?: string }>(
    `/api/artifacts/${artifactId}/open-local`,
    { method: 'POST' }
  );
}


/* ---------- v2.0 Local Storage Stats & Cache Cleanup ---------- */

export async function fetchStorageStats(): Promise<import('./types').StorageStats> {
  return requestJson<import('./types').StorageStats>('/api/storage/stats');
}

export async function cleanupStorageCache(
  keepLatestJobs = 3
): Promise<import('./types').StorageCleanupResult> {
  return requestJson<import('./types').StorageCleanupResult>(
    `/api/storage/cleanup?keep_latest_jobs=${encodeURIComponent(String(keepLatestJobs))}`,
    { method: 'POST' }
  );
}

/* ---------- v2.2 Self-Evolving Engineering Principles Library ---------- */

export async function fetchPrinciples(): Promise<import('./types').PrinciplesResponse> {
  return requestJson<import('./types').PrinciplesResponse>('/api/principles');
}

export async function createPrinciple(payload: {
  category: string;
  tags: string[];
  principle: string;
}): Promise<import('./types').EngineeringPrinciple> {
  return requestJson<import('./types').EngineeringPrinciple>('/api/principles', {
    method: 'POST',
    body: payload,
  });
}

export async function updatePrinciple(
  principleId: string,
  payload: {
    enabled?: boolean;
    category?: string;
    tags?: string[];
    principle?: string;
  }
): Promise<import('./types').EngineeringPrinciple> {
  return requestJson<import('./types').EngineeringPrinciple>(
    `/api/principles/${encodeURIComponent(principleId)}`,
    {
      method: 'PATCH',
      body: payload,
    }
  );
}

export async function deletePrinciple(
  principleId: string
): Promise<{ deleted: boolean; id: string }> {
  return requestJson<{ deleted: boolean; id: string }>(
    `/api/principles/${encodeURIComponent(principleId)}`,
    {
      method: 'DELETE',
    }
  );
}

export async function restoreBuiltinPrinciples(): Promise<{
  restored: number;
  items: import('./types').EngineeringPrinciple[];
}> {
  return requestJson<{
    restored: number;
    items: import('./types').EngineeringPrinciple[];
  }>('/api/principles/restore-builtins', {
    method: 'POST',
  });
}
