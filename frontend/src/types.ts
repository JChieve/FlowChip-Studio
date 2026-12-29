export type ChipType = 'straight' | 'T_junction' | 'Y_junction' | 'modular' | 'blocks' | 'script';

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

export interface Waypoint {
  x: number;
  y: number;
}

export interface BlockWell {
  kind: 'well';
  id: string;
  x?: number;
  y?: number;
  anchor_to?: string | null;
  dx?: number;
  dy?: number;
  diameter: number;
  is_port?: boolean;
  depth_um?: number | null;
}

export interface BlockChamber {
  kind: 'chamber';
  id: string;
  x?: number;
  y?: number;
  anchor_to?: string | null;
  dx?: number;
  dy?: number;
  width: number;
  length: number;
  corner_radius?: number;
  angle_deg?: number;
  depth_um?: number | null;
}

export interface BlockNode {
  kind: 'node';
  id: string;
  x?: number;
  y?: number;
  anchor_to?: string | null;
  dx?: number;
  dy?: number;
  is_port?: boolean;
  port_diameter?: number | null;
}

export interface BlockChannel {
  kind: 'channel';
  from_id: string;
  to_id: string;
  width: number;
  style?: 'straight' | 'taper' | 'serpentine';
  width_start?: number | null;
  width_end?: number | null;
  cycles?: number | null;
  amplitude?: number | null;
  pitch?: number | null;
  corner_style?: 'square' | 'rounded' | null;
  waypoints?: Waypoint[] | null;
}

export interface ArrayNodeTemplate {
  kind: 'well' | 'chamber';
  diameter?: number | null;
  width?: number | null;
  length?: number | null;
  corner_radius?: number;
  angle_deg?: number;
  is_port?: boolean;
  depth_um?: number | null;
}

export interface BlockLinearArray {
  kind: 'linear_array';
  prefix: string;
  x?: number;
  y?: number;
  anchor_to?: string | null;
  dx?: number;
  dy?: number;
  template: ArrayNodeTemplate;
  count_x?: number;
  count_y?: number;
  pitch_x?: number;
  pitch_y?: number;
  connect_x_width?: number | null;
  connect_y_width?: number | null;
}

export interface BlockPillarArray {
  kind: 'pillar_array';
  id: string;
  x?: number;
  y?: number;
  anchor_to?: string | null;
  dx?: number;
  dy?: number;
  shape?: 'circle' | 'rect';
  diameter?: number | null;
  pillar_width?: number | null;
  pillar_length?: number | null;
  count_x?: number;
  count_y?: number;
  pitch_x?: number;
  pitch_y?: number;
  stagger_x?: number;
  col_shift_y?: number;
  angle_deg?: number;
}

export interface BlockSpiral {
  kind: 'spiral';
  id: string;
  x?: number;
  y?: number;
  anchor_to?: string | null;
  dx?: number;
  dy?: number;
  width: number;
  inner_radius: number;
  pitch: number;
  turns: number;
  start_angle_deg?: number;
  direction?: 'ccw' | 'cw';
}

export interface BlockBifurcationTree {
  kind: 'bifurcation_tree';
  id: string;
  x?: number;
  y?: number;
  anchor_to?: string | null;
  dx?: number;
  dy?: number;
  levels: number;
  width: number;
  trunk_width?: number | null;
  stage_length?: number;
  leaf_pitch?: number;
  direction?: 'right' | 'left' | 'up' | 'down';
}

export interface BlockGradientTree {
  kind: 'gradient_tree';
  id: string;
  x?: number;
  y?: number;
  anchor_to?: string | null;
  dx?: number;
  dy?: number;
  inlets?: number;
  stages?: number;
  channel_width?: number;
  pitch_y?: number;
  stage_length?: number;
  serpentine_cycles?: number;
  serpentine_amplitude?: number;
  direction?: 'right' | 'left';
}

export type BlockElement =
  | BlockWell
  | BlockChamber
  | BlockNode
  | BlockChannel
  | BlockLinearArray
  | BlockPillarArray
  | BlockSpiral
  | BlockBifurcationTree
  | BlockGradientTree;

export interface BlocksPattern {
  count_x?: number;
  count_y?: number;
  pitch_x?: number;
  pitch_y?: number;
}

export interface Geometry {
  unit: 'um';
  outlet_width?: number | null;
  outlet_length?: number | null;
  channel_height: number;
  continuous_channel_width?: number | null;
  continuous_channel_length?: number | null;
  dispersed_channel_width?: number | null;
  dispersed_channel_length?: number | null;
  inlet_port_diameter?: number | null;
  dispersed_inlet_port_diameter?: number | null;
  outlet_port_diameter?: number | null;
  fillet_radius_um?: number | null;
  transition_angle_deg?: number | null;
  branch_angle_deg?: number | null;
  segments?: ModularSegment[] | null;
  elements?: BlockElement[] | null;
  pattern?: BlocksPattern | null;
  script_code?: string | null;
  script_summary?: string | null;
  key_params?: Record<string, string> | null;
  script_params?: Record<string, number> | null;
}

export interface StorageStats {
  data_dir: string;
  db_size_mb: number;
  jobs_size_mb: number;
  heavy_cache_mb: number;
  heavy_file_count: number;
  job_count: number;
}

export interface StorageCleanupResult {
  removed_files: number;
  freed_mb: number;
}

export interface Simulation {
  physics: 'laminar_flow';
  study_type: 'stationary';
  dimension?: '2D' | '3D';
  density_kg_m3: number;
  dynamic_viscosity_pa_s: number;
  inlet_flow_ul_min: number[];
  outlet_pressure_pa: number;
  inlet_port_names?: string[] | null;
  outlet_port_names?: string[] | null;
  single_unit_only?: boolean | null;
  mesh_level?: number | null;
  inlet_mode?: 'flow_rate' | 'pressure';
  inlet_pressure_pa?: number[] | null;
  shallow_channel?: boolean;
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
  diameter_um?: number | null;
  port_diameter_um?: number | null;
  reservoir_center_um?: [number, number, number] | null;
  lead_width_um?: number | null;
  lead_length_um?: number | null;
  lead_segment_um?: [[number, number], [number, number]] | null;
  layer?: string;
}

export interface ScriptParamDef {
  key: string;
  label: string;
  value: number;
  default: number;
  unit: string;
  min?: number | null;
  max?: number | null;
}

export interface PreviewShape {
  exterior: [number, number][];
  holes: [number, number][][];
  layer?: string;
  z_bottom?: number;
  z_top?: number;
  kind?: 'fluid' | 'membrane' | 'via' | 'alignment' | string;
  color?: string;
  from_layer?: string;
  to_layer?: string;
}

export interface PreviewAnnotation {
  id?: string;
  kind: 'linear' | 'angle' | 'dim';
  p1: [number, number];
  p2: [number, number];
  vertex?: [number, number];
  offset?: number;
  radius?: number;
  value_um?: number;
  length_um?: number;
  value_deg?: number;
  label: string;
  auto?: boolean;
  recommended?: boolean;
  category?: 'manual' | 'macro' | 'stage' | 'feature' | 'angle' | string;
}

export interface PreviewData {
  unit: 'um';
  outline: [number, number][];
  outlines?: [number, number][][];
  shapes?: PreviewShape[];
  ports: PortInfo[];
  annotations?: PreviewAnnotation[];
  param_defs?: ScriptParamDef[];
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
  | 'needs_input'
  | 'cancelled';

export interface RunSnapshot {
  can_resume_cad?: boolean;
  /** Transient status from the live SSE stream. */
  agentProgress?: string;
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

export interface SimField3DData {
  version: number;
  dimension: '2D' | '3D';
  unit: 'um';
  channel_height_um: number;
  bounds_um: {
    min: [number, number, number];
    max: [number, number, number];
  };
  velocity_range_m_s: [number, number];
  pressure_range_pa: [number, number];
  mesh: {
    positions: number[];
    indices: number[];
    velocity: number[];
    pressure: number[];
  };
  streamlines: number[][][];
}

export interface SimulationResultManifest {
  converged: boolean;
  dimension?: '2D' | '3D';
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
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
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

export type AgentMode = 'subagents';

export type AgentRole = 'main' | 'cad' | 'cad_vision' | 'simulation' | 'comsol_vision' | 'review' | 'analysis';

export type ReasoningDepth = 'auto' | 'off' | 'low' | 'medium' | 'high';
export type ReviewLevel = 'fast' | 'standard' | 'strict';

export type AgentModels = Partial<Record<AgentRole, string>>;

export type TaskState = 'running' | 'completed' | 'needs_input' | 'rework' | 'failed' | 'cancelled';

export interface AgentMetrics {
  steps: number;
  max_steps: number;
  used: number;
  budget: number;
  revision: number;
  input_used?: number;
  total_used?: number;
}

export interface AgentTask {
  metrics?: AgentMetrics;
  note?: string;
  id: string;
  run_id: string;
  role: AgentRole | (string & {});
  state: TaskState;
  /** Transient live stage from SSE (e.g. 'retry' while board state remains 'running'). */
  stage?: string;
  attempt: number;
  skills: string[];
  created_at: string;
  finished_at: string | null;
}

export interface AgentMessage {
  id: number;
  run_id: string;
  sender: string;
  recipient: string;
  body: string;
  created_at: string;
}

export interface AgentBoard {
  mode: AgentMode;
  review_level?: ReviewLevel;
  tasks: AgentTask[];
  messages: AgentMessage[];
}

export interface AgentProgressEvent {
  metrics?: AgentMetrics;
  note?: string;
  task_id: string;
  agent: string;
  stage: string;
  attempt: number;
}

export interface AgentMessageEvent {
  sender: string;
  recipient: string;
  message_id: number;
}

export interface StartAgentRunPayload {
  message: string;
  thread_id?: string | null;
  parent_version_id?: string | null;
  model_config_id?: string | null;
  model?: string | null;
  agent_models?: AgentModels | null;
  reasoning_effort?: ReasoningDepth | null;
  review_level?: ReviewLevel | null;
}

export interface Capabilities {
  model_configured: boolean;
  active_model?: ActiveModelSummary | null;
  agent_runtime?: string;
  agent_modes?: AgentMode[];
  agent_roles?: AgentRole[];
  templates: ChipType[];
  cad_formats: string[];
  solver_configured: boolean;
  solver_mode?: 'mcp_http' | 'relay' | 'mcp_local' | 'executable' | null;
  compute_nodes_online?: number;
}

export interface AuthModeResponse {
  login_code_enabled: boolean;
  local_mode?: boolean;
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
  state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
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
  available_models?: string[];
  temperature: number | null;
  max_tokens: number;
  timeout: number;
  max_retries: number;
  is_default: boolean;
  tier?: 'main' | 'fast';
  has_api_key: boolean;
  created_at: string;
}

export interface ModelConfigInput {
  name: string;
  provider: string;
  model: string;
  base_url?: string | null;
  api_key?: string | null;
  available_models?: string[];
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
      detail?: string;
    };

export interface ModelDiscoveryResult {
  models: Array<{ id: string }>;
  has_more: boolean;
}

export type DashboardRange = '7d' | '30d' | 'all';

export interface DashboardKpis {
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  llm_calls: number;
  avg_latency_ms: number;
  projects_count: number;
  versions_count: number;
  runs_count: number;
  jobs_total: number;
  jobs_succeeded: number;
  jobs_failed: number;
  job_success_rate: number | null;
  simulations_succeeded: number;
  simulations_converged: number;
  convergence_rate: number | null;
  artifacts_count: number;
  artifacts_bytes: number;
  compute_nodes_online: number;
  solver_configured: boolean;
}

export interface DashboardDailyTokenPoint {
  date: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  calls: number;
}

export interface DashboardModelUsageItem {
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  calls: number;
  avg_latency_ms: number;
}

export interface DashboardStageUsageItem {
  stage: string;
  label: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  calls: number;
  avg_latency_ms: number;
}

export interface DashboardChipTypeItem {
  chip_type: string;
  label: string;
  count: number;
}

export interface DashboardBlockItem {
  kind: string;
  label: string;
  count: number;
}

export interface DashboardRunStatusItem {
  status: string;
  label: string;
  count: number;
}

export interface DashboardRecentSimItem {
  project_id: string;
  project_name: string;
  job_id: string;
  chip_type: string;
  dimension: string;
  converged: boolean;
  pressure_drop_pa: number | null;
  max_velocity_m_s: number | null;
  finished_at: string;
}

export interface DashboardProjectRow {
  id: string;
  name: string;
  chip_type: string | null;
  versions_count: number;
  runs_count: number;
  last_status: string;
  total_tokens: number;
  updated_at: string;
}

export interface DashboardSummary {
  range: DashboardRange;
  project_id: string | null;
  kpis: DashboardKpis;
  daily_tokens: DashboardDailyTokenPoint[];
  by_model: DashboardModelUsageItem[];
  by_stage: DashboardStageUsageItem[];
  chip_types: DashboardChipTypeItem[];
  top_blocks: DashboardBlockItem[];
  run_statuses: DashboardRunStatusItem[];
  sim_performance: {
    avg_cad_seconds: number | null;
    avg_sim_seconds: number | null;
    total_sim_runs: number;
    recent_sims: DashboardRecentSimItem[];
  };
  recent_projects: DashboardProjectRow[];
}

export interface EngineeringPrinciple {
  id: string;
  category: string;
  tags: string[];
  principle: string;
  source: 'builtin' | 'cad_vision' | 'comsol_vision' | 'user_correction' | 'manual' | string;
  enabled: boolean;
  hit_count: number;
  created_at: string;
}

export interface PrinciplesResponse {
  items: EngineeringPrinciple[];
  categories: string[];
}
