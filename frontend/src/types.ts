export type ChipType = 'straight' | 'T_junction' | 'Y_junction' | 'modular';

export interface ModularSegment {
  type?: 'straight' | 'taper' | 'serpentine' | 'side_inlet' | 'arc' | string;
  kind?: 'straight' | 'taper' | 'serpentine' | 'side_inlet' | 'arc' | string;
  length?: number;
  width?: number;
  width_start?: number;
  width_end?: number;
  cycles?: number;
  amplitude?: number;
  pitch?: number;
  corner_style?: 'square' | 'rounded';
  side?: 'top' | 'bottom' | 'both' | string;
  branch_length?: number;
  branch_angle_deg?: number | null;
  port_diameter?: number | null;
  top_port_diameter?: number | null;
  bottom_port_diameter?: number | null;
  angle_deg?: number;
}

export interface Geometry {
  unit: 'um';
  outlet_width: number;
  outlet_length: number;
  channel_height: number;
  continuous_channel_width: number;
  continuous_channel_length: number;
  dispersed_channel_width?: number | null;
  dispersed_channel_length?: number | null;
  inlet_port_diameter?: number | null;
  dispersed_inlet_port_diameter?: number | null;
  outlet_port_diameter?: number | null;
  transition_angle_deg?: number | null;
  branch_angle_deg?: number | null;
  segments?: ModularSegment[] | null;
}

export interface Simulation {
  physics: 'laminar_flow';
  study_type: 'stationary';
  density_kg_m3: number;
  dynamic_viscosity_pa_s: number;
  inlet_flow_ul_min: number[];
  outlet_pressure_pa: number;
}

export interface Design {
  chip_type: ChipType;
  geometry: Geometry;
  simulation: Simulation | null;
}

export interface PortInfo {
  name: string;
  center_um: [number, number, number];
  normal: [number, number, number];
  area_um2: number;
  port_diameter_um?: number | null;
  reservoir_center_um?: [number, number, number] | null;
}

export interface PreviewData {
  unit: 'um';
  outline: [number, number][];
  ports: PortInfo[];
}

export interface PendingDecision {
  decision_id: string;
  parameters: Design;
  preview: PreviewData;
}

export type RunStatus =
  | 'queued'
  | 'parsing'
  | 'awaiting_confirmation'
  | 'engineering'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'needs_input';

export interface RunSnapshot {
  id: string;
  project_id: string;
  thread_id: string;
  status: RunStatus;
  answer: string | null;
  error: string | null;
  version_id: string | null;
  parent_version_id: string | null;
  pending: PendingDecision | null;
  job_id: string | null;
  last_event_id: number;
  created_at: string;
}

export interface ProjectSummary {
  id: string;
  owner?: string;
  name: string;
  created_at: string;
}

export interface VersionRecord {
  id: string;
  project_id: string;
  parent_id: string | null;
  parameters: Design;
  created_at: string;
}

export interface RunRecord {
  id: string;
  thread_id: string;
  parent_id: string | null;
  parent_version_id: string | null;
  version_id: string | null;
  message: string;
  answer: string | null;
  status: RunStatus;
  created_at: string;
}

export interface ArtifactItem {
  id: string;
  name: string;
  media_type: string;
  size?: number;
  sha256?: string;
  job_id?: string;
}

export interface SimulationMetrics {
  pressure_drop_pa: number;
  max_velocity_m_s: number;
  mass_balance_error_fraction: number;
  mesh_refinement_delta_fraction: number;
}

export interface SimulationResultManifest {
  converged: boolean;
  template_version: string;
  solver_version: string;
  metrics: SimulationMetrics;
}

export type SimulationStatus = 'not_requested' | 'unavailable' | 'failed' | 'succeeded';

export interface SimulationJobOutput {
  geometry_id: string | null;
  simulation_status: SimulationStatus;
  result?: SimulationResultManifest;
  analysis?: string;
}

export interface SimulationJobResponse {
  id: string;
  project_id: string;
  run_id: string;
  version_id: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed';
  stage: string | null;
  output: SimulationJobOutput | null;
  error: string | null;
  template_version: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  artifacts: ArtifactItem[];
}

export interface ActiveModelSummary {
  name: string;
  provider: string;
  model: string;
  source: 'user' | 'env';
}

export interface Capabilities {
  model_configured: boolean;
  active_model?: ActiveModelSummary | null;
  templates: ChipType[];
  cad_formats: string[];
  solver_configured: boolean;
}

export interface AuthModeResponse {
  login_code_enabled: boolean;
}

export interface LoginCodeResponse {
  token: string;
  identity: string;
  capabilities: Capabilities;
}

export interface ToolProgressItem {
  id: string;
  tool: 'build_cad' | 'submit_simulation' | string;
  title: string;
  meta: string;
  state: 'queued' | 'running' | 'completed' | 'failed';
  durationText?: string;
  progressPct?: number;
  job_id?: string;
  error?: string;
}

export interface ParamRow {
  label: string;
  value: string;
  source: string;
  isAi?: boolean;
  isMissingOrDefault?: boolean;
}

export interface ModelProviderInfo {
  id: string;
  name: string;
  protocol: 'openai' | 'anthropic';
  base_url: string | null;
}

export interface ModelConfigPublic {
  id: string;
  name: string;
  provider: string;
  model: string;
  base_url: string;
  temperature: number | null;
  max_tokens: number;
  timeout: number;
  max_retries: number;
  is_default: boolean;
  has_api_key: boolean;
  created_at: string;
}

export interface ModelConfigInput {
  name: string;
  provider: string;
  model: string;
  base_url?: string | null;
  api_key?: string | null;
  temperature?: number | null;
  max_tokens?: number;
  timeout?: number;
  max_retries?: number;
}

export type ModelTestResult =
  | {
      ok: true;
      model: string;
      tool_calling: boolean;
      latency_ms: number;
    }
  | {
      ok: false;
      error: string;
    };

export interface ModelDiscoveryResult {
  models: Array<{ id: string }>;
  has_more: boolean;
}
