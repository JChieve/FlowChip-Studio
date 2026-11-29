import { Design, PreviewData } from '../types';

export interface ShowcaseCaseMetrics {
  pressure_drop_pa: number;
  max_velocity_m_s: number;
  mean_velocity_m_s: number;
  reynolds_number: number;
  mass_balance_error_fraction: number;
  mesh_refinement_delta_fraction: number;
  grid_cells: number;
  channel_height_um: number;
  bbox_width_um: number;
  bbox_height_um: number;
  port_count: number;
  hole_count: number;
}

export interface ShowcaseCaseFiles {
  preview: string;
  dxf: string;
  parameters: string;
  metrics_csv: string;
  velocity_png: string;
  pressure_png: string;
  streamlines_png: string;
  sim_field_3d: string;
}

export interface ShowcaseCaseItem {
  id: string;
  name: string;
  en_name: string;
  tag: string;
  summary: string;
  specs: string[];
  design: Design;
  metrics: ShowcaseCaseMetrics;
  files: ShowcaseCaseFiles;
}

export interface ShowcaseManifest {
  generated_at: string;
  solver_label: string;
  case_count: number;
  cases: ShowcaseCaseItem[];
}

export type PreviewMap = Record<string, PreviewData | null>;
