import {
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
  StorageCleanupResult,
  StorageStats,
  VersionRecord,
  PreviewData,
  PortInfo,
} from './types';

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
export const LOCAL_EXE_RELEASES_URL = 'https://github.com/JChieve/FlowChip-Studio/releases';
export const LOCAL_EXE_DOWNLOAD_URL =
  ((import.meta as unknown as { env?: Record<string, string> }).env?.VITE_LOCAL_AGENT_DOWNLOAD_URL || '').trim() ||
  'https://github.com/JChieve/FlowChip-Studio/releases/latest/download/FlowChipStudio.exe';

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
  return (stored || envBase).replace(/\/+$/, '');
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
    method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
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
  const res = await fetch(`${getApiBase()}${path}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errBody = await res.json();
      detail = typeof errBody?.detail === 'string' ? errBody.detail : JSON.stringify(errBody?.detail || errBody);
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

export async function probeHealthUrl(baseUrl: string): Promise<HealthCheckResponse> {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  const res = await fetch(`${clean}/healthz`);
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
  const res = await fetch(`${getApiBase()}/api/auth/mode`);
  if (!res.ok) throw new ApiError(res.status, 'Auth mode check failed');
  return res.json();
}

export async function loginWithCode(code: string): Promise<LoginCodeResponse> {
  const res = await fetch(`${getApiBase()}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim() }),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const errBody = await res.json();
      detail = typeof errBody?.detail === 'string' ? errBody.detail : JSON.stringify(errBody?.detail || errBody);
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
    await fetch(`${getApiBase()}/api/auth/logout`, {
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

export async function fetchProjectRuns(projectId: string, limit = 50, offset = 0): Promise<RunRecord[]> {
  return requestJson<RunRecord[]>(`/api/projects/${projectId}/runs?limit=${limit}&offset=${offset}`);
}

export async function startAgentRun(
  projectId: string,
  payload: {
    message: string;
    thread_id?: string | null;
    parent_version_id?: string | null;
    model_config_id?: string | null;
    model?: string | null;
  },
  idempotencyKey?: string
): Promise<RunSnapshot> {
  const cleanPayload: Record<string, string> = { message: payload.message };
  if (payload.thread_id) cleanPayload.thread_id = payload.thread_id;
  if (payload.parent_version_id) cleanPayload.parent_version_id = payload.parent_version_id;
  if (payload.model_config_id) cleanPayload.model_config_id = payload.model_config_id;
  if (payload.model) cleanPayload.model = payload.model;
  return requestJson<RunSnapshot>(`/api/projects/${projectId}/agent-runs`, {
    method: 'POST',
    body: cleanPayload,
    idempotencyKey,
  });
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

export async function fetchRunSnapshot(runId: string): Promise<RunSnapshot> {
  return requestJson<RunSnapshot>(`/api/runs/${runId}`);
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
  const res = await fetch(`${getApiBase()}/api/artifacts/${artifactId}`, {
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
  onAssistantDelta?: (delta: string, eventId: number) => void;
  onSnapshotRefresh?: (snapshot: RunSnapshot) => void;
  onConnectionError?: (err: unknown) => void;
}

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'rejected', 'needs_input', 'cancelled']);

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
      case 'assistant.delta': {
        if (typeof payload.delta === 'string' && payload.delta) {
          handlers.onAssistantDelta?.(payload.delta, id);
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

  const connectLoop = async () => {
    while (!aborted && !terminalReached) {
      controller = new AbortController();
      try {
        const res = await fetch(`${getApiBase()}/api/runs/${runId}/events?after=${cursor}`, {
          method: 'GET',
          headers: buildHeaders({
            Accept: 'text/event-stream',
            'Last-Event-ID': String(cursor),
          }),
          signal: controller.signal,
        });

        if (res.status === 409) {
          const snap = await fetchRunSnapshot(runId);
          cursor = snap.last_event_id;
          handlers.onSnapshotRefresh?.(snap);
          if (TERMINAL_STATUSES.has(snap.status)) {
            terminalReached = true;
            return;
          }
          continue;
        }

        if (!res.ok || !res.body) {
          throw new ApiError(res.status, `SSE status ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (!aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';

          for (const block of blocks) {
            const lines = block.split('\n');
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
                dataLines.push(line.slice(5).trim());
              }
            }

            if (frameId && dataLines.length > 0) {
              dispatchFrame(frameId, frameEvent, dataLines.join('\n'));
            }
          }
        }

        if (!aborted && !terminalReached) {
          try {
            const snap = await fetchRunSnapshot(runId);
            if (snap.last_event_id > cursor) {
              cursor = snap.last_event_id;
              handlers.onSnapshotRefresh?.(snap);
            }
            if (TERMINAL_STATUSES.has(snap.status)) {
              terminalReached = true;
              return;
            }
          } catch {
            // ignore transient snapshot poll failure and retry SSE
          }
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
      } catch (err) {
        if (aborted) return;
        handlers.onConnectionError?.(err);
      }

      if (!aborted && !terminalReached) {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
  };

  void connectLoop();

  return () => {
    aborted = true;
    controller.abort();
  };
}

export function computeClientPreview(design: Design): PreviewData {
  const g = design.geometry;
  const cw = g.continuous_channel_width || 100;
  const cl = g.continuous_channel_length || 1000;
  const ow = g.outlet_width || 100;
  const ol = g.outlet_length || 1000;
  const dw = g.dispersed_channel_width || 100;
  const dl = g.dispersed_channel_length || 800;
  const h = g.channel_height || 50;

  if (design.chip_type === 'straight') {
    const halfW = cw / 2;
    const outline: [number, number][] = [
      [-cl, -halfW],
      [ol, -halfW],
      [ol, halfW],
      [-cl, halfW],
    ];
    const ports: PortInfo[] = [
      { name: 'inlet_1', center_um: [-cl, 0, h / 2], normal: [-1, 0, 0], area_um2: cw * h },
      { name: 'outlet', center_um: [ol, 0, h / 2], normal: [1, 0, 0], area_um2: ow * h },
    ];
    return { unit: 'um', outline, ports };
  }

  if (design.chip_type === 'T_junction') {
    const halfCw = cw / 2;
    const halfOw = ow / 2;
    const halfDw = dw / 2;
    const overlap = Math.max(cw, dw, ow) / 2;
    const topRightY = Math.max(halfCw, halfOw);
    const botY = -Math.max(halfCw, halfOw, overlap);
    const pts: [number, number][] = [
      [-cl, -halfCw],
      [-cl, halfCw],
    ];
    if (topRightY > halfCw) {
      pts.push([-overlap, halfCw], [-overlap, topRightY]);
    }
    pts.push(
      [-halfDw, topRightY],
      [-halfDw, dl],
      [halfDw, dl],
      [halfDw, topRightY]
    );
    if (topRightY > halfOw) {
      pts.push([overlap, topRightY], [overlap, halfOw]);
    }
    pts.push([ol, halfOw], [ol, -halfOw]);
    if (botY < -halfOw) {
      pts.push([overlap, -halfOw], [overlap, botY]);
    }
    pts.push([halfDw, botY], [-halfDw, botY], [-overlap, botY]);
    if (botY < -halfCw) {
      pts.push([-overlap, -halfCw]);
    }
    const ports: PortInfo[] = [
      { name: 'inlet_1', center_um: [-cl, 0, h / 2], normal: [-1, 0, 0], area_um2: cw * h },
      { name: 'inlet_2', center_um: [0, dl, h / 2], normal: [0, 1, 0], area_um2: dw * h },
      { name: 'outlet', center_um: [ol, 0, h / 2], normal: [1, 0, 0], area_um2: ow * h },
    ];
    return { unit: 'um', outline: pts, ports };
  }

  const cos30 = 0.866025403784;
  const sin30 = 0.5;
  const p1x = -cos30 * cl;
  const p1y = -sin30 * cl;
  const p2x = -cos30 * dl;
  const p2y = sin30 * dl;
  const hw1 = cw / 2;
  const hw2 = dw / 2;
  const hwo = ow / 2;

  const outline: [number, number][] = [
    [p1x + sin30 * hw1, p1y - cos30 * hw1],
    [0, -hwo],
    [ol, -hwo],
    [ol, hwo],
    [0, hwo],
    [p2x + sin30 * hw2, p2y + cos30 * hw2],
    [p2x - sin30 * hw2, p2y - cos30 * hw2],
    [-hw1 * 0.6, 0],
    [p1x - sin30 * hw1, p1y + cos30 * hw1],
  ];
  const ports: PortInfo[] = [
    { name: 'inlet_1', center_um: [p1x, p1y, h / 2], normal: [-cos30, -sin30, 0], area_um2: cw * h },
    { name: 'inlet_2', center_um: [p2x, p2y, h / 2], normal: [-cos30, sin30, 0], area_um2: dw * h },
    { name: 'outlet', center_um: [ol, 0, h / 2], normal: [1, 0, 0], area_um2: ow * h },
  ];
  return { unit: 'um', outline, ports };
}

/* ---------- Universal Model API Config ---------- */

export async function fetchModelProviders(): Promise<ModelProviderInfo[]> {
  return requestJson<ModelProviderInfo[]>('/api/model-providers');
}

export async function fetchModelConfigs(): Promise<ModelConfigPublic[]> {
  return requestJson<ModelConfigPublic[]>('/api/model-configs');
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

export async function toggleFastModelConfig(configId: string): Promise<ModelConfigPublic> {
  return requestJson<ModelConfigPublic>(`/api/model-configs/${configId}/fast`, {
    method: 'POST',
  });
}

export async function deleteModelConfig(configId: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/api/model-configs/${configId}`, {
    method: 'DELETE',
  });
}

export async function testModelConfig(configId: string): Promise<ModelTestResult> {
  return requestJson<ModelTestResult>(`/api/model-configs/${configId}/test`, {
    method: 'POST',
  });
}

export async function fetchModelConfigModels(configId: string): Promise<ModelDiscoveryResult> {
  return requestJson<ModelDiscoveryResult>(`/api/model-configs/${configId}/models`);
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
  const res = await fetch(`${getApiBase()}/api/compute/client-bundle`, {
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
  projectId?: string | null
): Promise<DashboardSummary> {
  const params = new URLSearchParams({ range });
  if (projectId) params.set('project_id', projectId);
  return requestJson<DashboardSummary>(`/api/dashboard/summary?${params.toString()}`);
}

/* ---------- Backend Standard DXF Export & Local Open ---------- */

export async function exportBackendDxf(design: Design): Promise<Blob> {
  const res = await fetch(`${getApiBase()}/api/cad/export-dxf`, {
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

export async function fetchStorageStats(): Promise<StorageStats> {
  return requestJson<StorageStats>('/api/storage/stats');
}

export async function cleanupStorageCache(
  keepLatestJobs = 3
): Promise<StorageCleanupResult> {
  return requestJson<StorageCleanupResult>(
    `/api/storage/cleanup?keep_latest_jobs=${encodeURIComponent(String(keepLatestJobs))}`,
    { method: 'POST' }
  );
}