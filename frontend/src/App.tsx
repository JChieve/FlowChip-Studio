import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { Button } from '@astryxdesign/core/Button';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { Spinner } from '@astryxdesign/core/Spinner';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TabList, Tab } from '@astryxdesign/core/TabList';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent, LayoutFooter } from '@astryxdesign/core/Layout';
import { AuthCapabilitiesModal } from './components/modals/AuthCapabilitiesModal';
import { TemplateLibraryModal } from './components/modals/TemplateLibraryModal';
import {
  BarChart3,
  Folder,
  Home,
  LayoutGrid,
  Sun,
  Moon,
  Menu,
  PanelLeft,
  PanelRight,
  Download,
  ExternalLink,
  Maximize2,
  Minimize2,
  Settings,
  SquarePen,
  Trash2,
  KeyRound,
  X,
  Cpu,
  MessageSquare,
  Layers,
  Play,
  RefreshCw,
  Waves,
  RotateCcw,
  Eye,
  ChevronDown,
} from 'lucide-react';
import {
  ArtifactItem,
  BlockElement,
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
  SimField3DData,
  Simulation,
  SimulationJobResponse,
  ToolProgressItem,
  VersionRecord,
} from './types';
import {
  ApiError,
  DEFAULT_LOCAL_AGENT_URL,
  cancelRun,
  checkHealth,
  computeClientPreview,
  createProject,
  renameProject,
  deleteProject,
  fetchArtifactBlob,
  fetchArtifactJson,
  fetchAuthMode,
  fetchCapabilities,
  fetchModelConfigModels,
  fetchModelConfigs,
  fetchModelProviders,
  fetchMyComputeNodes,
  fetchProjectRuns,
  fetchProjects,
  fetchProjectVersions,
  fetchRunSnapshot,
  fetchSimulationJob,
  getApiBase,
  getAuthToken,
  loginWithCode,
  logoutSession,
  makeIdempotencyKey,
  openArtifactLocally,
  probeHealthUrl,
  setApiBase,
  setAuthToken,
  startAgentRun,
  startDesignRun,
  submitDecision,
  subscribeRunEvents,
  type ComputeNodeInfo,
} from './api';
import { STANDARD_CHIP_TEMPLATES } from './presets/standardChips';
import { ChipCanvas } from './components/ChipCanvas';
import { SettingsModal, type SettingsTab } from './components/SettingsPage';
import {
  PRESET_THEMES,
  applyAppearanceToDOM,
  loadCustomThemes,
  loadSavedAppearance,
  saveCustomThemes,
  type AppearancePrefs,
  type ThemePreset,
} from './themes';
import {
  Composer,
  FileRow,
  LogoMark,
  PipelineStepper,
} from './components/Widgets';
import { FlowChipChatThread } from './components/assistant-ui/FlowChipChatThread';
import { PortalShell, type PortalTab } from './components/PortalShell';
import { LocalAgentGuide } from './components/LocalAgentGuide';
import { DashboardPage } from './components/DashboardPage';

type ExtendedSimulation = Simulation & {
  inlet_port_names?: string[] | null;
  outlet_port_names?: string[] | null;
  single_unit_only?: boolean | null;
  compute_node_id?: string | null;
};

const BLOCKS_INLET_RE = /^(?:w_)?(?:inlet|input|in|feed|sample|sheath)(?:$|[_-]|\d)/i;
const BLOCKS_OUTLET_RE = /^(?:w_)?(?:outlet|output|out|waste|collect|drain)(?:$|[_-]|\d)/i;

const isCadArtifact = (name: string): boolean => /\.(dxf|step|stp|fcstd)$/i.test(name);

const isComsolArtifact = (name: string): boolean => {
  const lower = name.toLowerCase();
  return (
    lower.endsWith('.mph') ||
    lower === 'velocity.png' ||
    lower === 'pressure.png' ||
    lower === 'streamlines.png' ||
    lower === 'sim_field_3d.json' ||
    lower === 'metrics.csv'
  );
};

const formatArtifactLabel = (name: string): string => {
  const map: Record<string, string> = {
    'geometry.dxf': '2D 几何图纸 (DXF)',
    'geometry.step': '3D CAD 模型 (STEP)',
    'geometry.fcstd': 'FreeCAD 工程 (FCStd)',
    'solution.mph': 'COMSOL 求解工程 (MPH)',
    'velocity.png': '速度场云图 (PNG)',
    'pressure.png': '压力场云图 (PNG)',
    'streamlines.png': '流线图 (PNG)',
    'metrics.csv': '仿真关键指标 (CSV)',
  };
  return map[name.toLowerCase()] || name;
};

const formatVerBadge = (versionId?: string | null): string =>
  versionId ? `ver·${versionId.slice(0, 6)}` : '待确认';

const formatInletFlowLabel = (idx: number): string =>
  idx < 26 ? `入口 ${String.fromCharCode(65 + idx)} 流量` : `入口 ${idx + 1} 流量`;

const ChipCanvas3D = React.lazy(() => import('./components/ChipCanvas3D'));
const LazySimCanvas3D = React.lazy(() =>
  import('./components/SimCanvas3D').then((m) => ({ default: m.SimCanvas3D }))
);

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
    inlet_port_diameter: null,
    dispersed_inlet_port_diameter: null,
    outlet_port_diameter: null,
  },
  simulation: null,
};

const DEFAULT_MODULAR_DESIGN: Design = {
  chip_type: 'modular',
  geometry: {
    unit: 'um',
    channel_height: 50,
    continuous_channel_width: 100,
    continuous_channel_length: 400,
    outlet_width: 100,
    outlet_length: 400,
    dispersed_channel_width: null,
    dispersed_channel_length: null,
    inlet_port_diameter: 500,
    dispersed_inlet_port_diameter: null,
    outlet_port_diameter: 600,
    transition_angle_deg: null,
    branch_angle_deg: null,
    segments: [
      { kind: 'straight', length: 400, width: 100 },
      { kind: 'arc', length: 500, width: 100, angle_deg: 90 },
      {
        kind: 'serpentine',
        width: 100,
        cycles: 3,
        amplitude: 250,
        pitch: 400,
        corner_style: 'rounded',
      },
      { kind: 'arc', length: 500, width: 100, angle_deg: -90 },
      { kind: 'straight', length: 400, width: 100 },
    ],
  },
  simulation: null,
};

const SHEATH_FLOW_MODULAR_DESIGN: Design = {
  chip_type: 'modular',
  geometry: {
    unit: 'um',
    channel_height: 50,
    continuous_channel_width: 100,
    continuous_channel_length: 600,
    outlet_width: 100,
    outlet_length: 1000,
    dispersed_channel_width: null,
    dispersed_channel_length: null,
    inlet_port_diameter: 500,
    dispersed_inlet_port_diameter: null,
    outlet_port_diameter: 800,
    transition_angle_deg: null,
    branch_angle_deg: null,
    segments: [
      { kind: 'straight', length: 600, width: 100 },
      {
        kind: 'side_inlet',
        side: 'both',
        width: 100,
        branch_length: 600,
        branch_angle_deg: 120,
        top_port_diameter: 500,
        bottom_port_diameter: 600,
      },
      { kind: 'straight', length: 1000, width: 100 },
    ],
  },
  simulation: null,
};

const DEFAULT_BLOCKS_DESIGN: Design = {
  chip_type: 'blocks',
  geometry: {
    unit: 'um',
    channel_height: 200,
    continuous_channel_width: null,
    continuous_channel_length: null,
    outlet_width: null,
    outlet_length: null,
    dispersed_channel_width: null,
    dispersed_channel_length: null,
    inlet_port_diameter: null,
    dispersed_inlet_port_diameter: null,
    outlet_port_diameter: null,
    transition_angle_deg: null,
    branch_angle_deg: null,
    segments: null,
    elements: [
      {
        kind: 'linear_array',
        prefix: 'well',
        x: 0,
        y: 0,
        template: { kind: 'well', diameter: 6000, is_port: true },
        count_x: 3,
        count_y: 1,
        pitch_x: 9000,
        pitch_y: 9000,
        connect_x_width: 500,
      },
    ],
    pattern: null,
  },
  simulation: null,
};

type SegmentKind = 'straight' | 'taper' | 'arc' | 'serpentine' | 'side_inlet';

function createDefaultSegment(kind: SegmentKind): ModularSegment {
  if (kind === 'taper') {
    return { kind: 'taper', length: 400, width_start: 100, width_end: 50 };
  }
  if (kind === 'arc') {
    return { kind: 'arc', length: 500, width: 100, angle_deg: 90 };
  }
  if (kind === 'serpentine') {
    return {
      kind: 'serpentine',
      width: 100,
      cycles: 3,
      amplitude: 250,
      pitch: 400,
      corner_style: 'rounded',
    };
  }
  if (kind === 'side_inlet') {
    return {
      kind: 'side_inlet',
      side: 'top',
      width: 100,
      branch_length: 500,
      branch_angle_deg: 90,
      port_diameter: null,
    };
  }
  return { kind: 'straight', length: 500, width: 100 };
}

function finiteOr(val: number | null | undefined, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function positiveOrNull(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

function parseOptionalNumber(raw: string): number | null {
  if (raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function extractBlocksUnitPortNames(design: Design): string[] {
  const els = design.geometry.elements || [];
  const names: string[] = [];
  for (const el of els) {
    if (el.kind === 'well' && el.is_port) {
      names.push(el.id);
    } else if (el.kind === 'node' && (el.is_port || el.port_diameter != null)) {
      names.push(el.id);
    } else if (el.kind === 'linear_array' && el.template.kind === 'well' && el.template.is_port) {
      const cx = el.count_x ?? 1;
      const cy = el.count_y ?? 1;
      for (let ix = 0; ix < cx; ix++) {
        for (let iy = 0; iy < cy; iy++) {
          names.push(`${el.prefix}_${ix}_${iy}`);
        }
      }
    }
  }
  return names;
}

function resolveBlocksPortPlan(design: Design): {
  unitPorts: string[];
  inletNames: string[];
  outletNames: string[];
  inletCount: number;
  outletCount: number;
  hasPattern: boolean;
} {
  const unitPorts = extractBlocksUnitPortNames(design);
  const pat = design.geometry.pattern;
  const hasPattern = Boolean(pat && ((pat.count_x ?? 1) > 1 || (pat.count_y ?? 1) > 1));

  const matchedOutlets = unitPorts.filter((name) => BLOCKS_OUTLET_RE.test(name));
  const matchedInlets = unitPorts.filter(
    (name) => BLOCKS_INLET_RE.test(name) && !BLOCKS_OUTLET_RE.test(name)
  );

  if (matchedInlets.length > 0 && matchedOutlets.length > 0) {
    return {
      unitPorts,
      inletNames: matchedInlets,
      outletNames: matchedOutlets,
      inletCount: matchedInlets.length,
      outletCount: matchedOutlets.length,
      hasPattern,
    };
  }
  if (matchedOutlets.length > 0) {
    const restInlets = unitPorts.filter((name) => !matchedOutlets.includes(name));
    return {
      unitPorts,
      inletNames: restInlets,
      outletNames: matchedOutlets,
      inletCount: Math.max(1, restInlets.length),
      outletCount: matchedOutlets.length,
      hasPattern,
    };
  }
  if (matchedInlets.length > 0) {
    const restOutlets = unitPorts.filter((name) => !matchedInlets.includes(name));
    return {
      unitPorts,
      inletNames: matchedInlets,
      outletNames: restOutlets,
      inletCount: matchedInlets.length,
      outletCount: restOutlets.length,
      hasPattern,
    };
  }

  return {
    unitPorts,
    inletNames: [],
    outletNames: [],
    inletCount: Math.max(1, unitPorts.length > 1 ? unitPorts.length - 1 : unitPorts.length),
    outletCount: unitPorts.length > 1 ? 1 : 0,
    hasPattern,
  };
}

function countBlocksPorts(design: Design): number {
  const unitCount = extractBlocksUnitPortNames(design).length;
  const pat = design.geometry.pattern;
  const repeat = pat ? (pat.count_x ?? 1) * (pat.count_y ?? 1) : 1;
  return unitCount * repeat;
}

function countDesignPorts(design: Design): { inlets: number; outlets: number } {
  if (design.chip_type === 'blocks') {
    const simExt = design.simulation as ExtendedSimulation | null;
    const plan = resolveBlocksPortPlan(design);
    if (simExt?.inlet_port_names?.length) {
      return {
        inlets: simExt.inlet_port_names.length,
        outlets: simExt.outlet_port_names?.length ?? plan.outletCount,
      };
    }
    return { inlets: plan.inletCount, outlets: plan.outletCount };
  }
  if (design.chip_type === 'straight') {
    return { inlets: 1, outlets: 1 };
  }
  if (design.chip_type === 'T_junction' || design.chip_type === 'Y_junction') {
    return { inlets: 2, outlets: 1 };
  }
  const segs = design.geometry.segments || [];
  let inlets = 1;
  for (const seg of segs) {
    const k = seg.kind || seg.type;
    if (k === 'side_inlet') {
      inlets += seg.side === 'both' ? 2 : 1;
    }
  }
  return { inlets, outlets: 1 };
}

function formatBlockElement(el: BlockElement): { name: string; detail: string } {
  const anchorSuffix =
    'anchor_to' in el && el.anchor_to
      ? ` · 相对 ${el.anchor_to} (${el.dx ?? 0}, ${el.dy ?? 0})`
      : '';

  if (el.kind === 'well') {
    return {
      name: `圆孔 (${el.id})`,
      detail: `Ø ${el.diameter} μm · (${el.x ?? 0}, ${el.y ?? 0})${anchorSuffix}${
        el.is_port ? ' · 开放端口' : ''
      }${el.depth_um != null ? ` · 深标注 ${el.depth_um} μm` : ''}`,
    };
  }
  if (el.kind === 'chamber') {
    return {
      name: `腔室 (${el.id})`,
      detail: `${el.length} × ${el.width} μm · (${el.x ?? 0}, ${el.y ?? 0})${anchorSuffix}${
        el.corner_radius ? ` · R${el.corner_radius} μm` : ''
      }${el.angle_deg ? ` · ${el.angle_deg}°` : ''}`,
    };
  }
  if (el.kind === 'node') {
    return {
      name: `接点/端头 (${el.id})`,
      detail: `(${el.x ?? 0}, ${el.y ?? 0})${anchorSuffix}${
        el.port_diameter != null ? ` · 圆孔 Ø${el.port_diameter} μm` : el.is_port ? ' · 开放端口' : ''
      }`,
    };
  }
  if (el.kind === 'channel') {
    const styleLabel =
      el.style === 'taper'
        ? `渐缩/扩 ${el.width_start ?? '-'}→${el.width_end ?? '-'} μm`
        : el.style === 'serpentine'
        ? `蛇形 ${el.cycles ?? '-'} 周期 · 宽 ${el.width} μm`
        : `直连 · 宽 ${el.width} μm`;
    return {
      name: `通道 (${el.from_id} → ${el.to_id})`,
      detail: `${styleLabel}${el.waypoints?.length ? ` · ${el.waypoints.length} 折点` : ''}`,
    };
  }
  if (el.kind === 'pillar_array') {
    const dimDesc =
      el.shape === 'rect'
        ? `矩形 ${el.pillar_length ?? '-'}×${el.pillar_width ?? '-'} μm`
        : `圆微柱 Ø${el.diameter ?? '-'} μm`;
    const offsetDesc = el.col_shift_y
      ? ` · 列偏 ${el.col_shift_y} μm`
      : el.stagger_x
      ? ` · 交错 ${el.stagger_x} μm`
      : '';
    return {
      name: `微柱阵 (${el.id})`,
      detail: `${el.count_x ?? 1}×${el.count_y ?? 1} · ${dimDesc} · 间距 ${el.pitch_x ?? 100}/${
        el.pitch_y ?? 100
      } μm${offsetDesc}${anchorSuffix}`,
    };
  }
  if (el.kind === 'spiral') {
    return {
      name: `螺旋道 (${el.id})`,
      detail: `${el.turns} 圈 · 宽 ${el.width} μm · 内半径 ${el.inner_radius} μm · 螺距 ${el.pitch} μm${anchorSuffix}`,
    };
  }
  if (el.kind === 'bifurcation_tree') {
    const leaves = 1 << el.levels;
    return {
      name: `二叉分流树 (${el.id})`,
      detail: `1 分 ${leaves} (${el.levels} 级) · 支路宽 ${el.width} μm · 叶距 ${
        el.leaf_pitch ?? 400
      } μm${anchorSuffix}`,
    };
  }
  if (el.kind === 'gradient_tree') {
    const outCount = (el.inlets ?? 2) + (el.stages ?? 3);
    return {
      name: `浓度梯度树 (${el.id})`,
      detail: `${el.inlets ?? 2} 进 ${outCount} 出 (${el.stages ?? 3} 级) · 宽 ${
        el.channel_width ?? 120
      } μm${anchorSuffix}`,
    };
  }
  const t = el.template;
  const tplDesc =
    t.kind === 'well'
      ? `圆孔 Ø${t.diameter ?? '-'} μm${t.is_port ? ' (开放)' : ''}`
      : `腔室 ${t.length ?? '-'}×${t.width ?? '-'} μm`;
  const connParts: string[] = [];
  if (el.connect_x_width != null) connParts.push(`X 连通道宽 ${el.connect_x_width} μm`);
  if (el.connect_y_width != null) connParts.push(`Y 连通道宽 ${el.connect_y_width} μm`);
  return {
    name: `阵列 (${el.prefix})`,
    detail: `${el.count_x ?? 1}×${el.count_y ?? 1} · ${tplDesc} · 间距 ${el.pitch_x ?? 1000}/${
      el.pitch_y ?? 1000
    } μm${connParts.length ? ` · ${connParts.join(' / ')}` : ''}${anchorSuffix}`,
  };
}

function cleanSegmentForSchema(seg: ModularSegment): ModularSegment {
  const kind = (seg.kind || seg.type || 'straight') as SegmentKind;
  if (kind === 'taper') {
    return {
      kind: 'taper',
      length: finiteOr(seg.length, 400),
      width_start: finiteOr(seg.width_start, 100),
      width_end: finiteOr(seg.width_end, 50),
    };
  }
  if (kind === 'arc') {
    const rawDeg = finiteOr(seg.angle_deg, 90);
    return {
      kind: 'arc',
      length: finiteOr(seg.length, 500),
      width: finiteOr(seg.width, 100),
      angle_deg: Math.abs(rawDeg) < 1 ? 90 : rawDeg,
    };
  }
  if (kind === 'serpentine') {
    return {
      kind: 'serpentine',
      width: finiteOr(seg.width, 100),
      cycles: Math.max(1, Math.min(30, Math.round(finiteOr(seg.cycles, 3)))),
      amplitude: finiteOr(seg.amplitude, 250),
      pitch: finiteOr(seg.pitch, 400),
      corner_style: seg.corner_style === 'rounded' ? 'rounded' : 'square',
    };
  }
  if (kind === 'side_inlet') {
    const side = seg.side === 'bottom' || seg.side === 'both' ? seg.side : 'top';
    const rawAngle = seg.branch_angle_deg;
    const branchAngle =
      typeof rawAngle === 'number' && Number.isFinite(rawAngle)
        ? Math.max(30, Math.min(150, rawAngle))
        : null;

    if (side === 'both') {
      return {
        kind: 'side_inlet',
        side,
        width: finiteOr(seg.width, 100),
        branch_length: finiteOr(seg.branch_length, 500),
        branch_angle_deg: branchAngle,
        top_port_diameter: positiveOrNull(seg.top_port_diameter ?? seg.port_diameter),
        bottom_port_diameter: positiveOrNull(seg.bottom_port_diameter ?? seg.port_diameter),
      };
    }
    const singleDiameter =
      side === 'top'
        ? positiveOrNull(seg.port_diameter ?? seg.top_port_diameter)
        : positiveOrNull(seg.port_diameter ?? seg.bottom_port_diameter);
    return {
      kind: 'side_inlet',
      side,
      width: finiteOr(seg.width, 100),
      branch_length: finiteOr(seg.branch_length, 500),
      branch_angle_deg: branchAngle,
      port_diameter: singleDiameter,
    };
  }
  return {
    kind: 'straight',
    length: finiteOr(seg.length, 500),
    width: finiteOr(seg.width, 100),
  };
}

function sanitizeSimulationForDesign(design: Design): Simulation | null {
  const rawSim = design.simulation as ExtendedSimulation | null;
  if (!rawSim) return null;

  const baseSim: ExtendedSimulation = {
    physics: 'laminar_flow',
    study_type: 'stationary',
    dimension: rawSim.dimension || '2D',
    density_kg_m3: finiteOr(rawSim.density_kg_m3, 998),
    dynamic_viscosity_pa_s: finiteOr(rawSim.dynamic_viscosity_pa_s, 0.001),
    inlet_flow_ul_min: rawSim.inlet_flow_ul_min || [2],
    outlet_pressure_pa: finiteOr(rawSim.outlet_pressure_pa, 0),
    ...(rawSim.mesh_level != null ? { mesh_level: rawSim.mesh_level } : {}),
    ...(rawSim.compute_node_id && rawSim.compute_node_id !== 'auto'
      ? { compute_node_id: rawSim.compute_node_id }
      : {}),
  };

  if (design.chip_type === 'blocks') {
    const plan = resolveBlocksPortPlan(design);
    const unitPortSet = new Set(plan.unitPorts);
    const validExistingInlets =
      rawSim.inlet_port_names &&
      rawSim.inlet_port_names.length > 0 &&
      rawSim.inlet_port_names.length <= 16 &&
      rawSim.inlet_port_names.every((n) => unitPortSet.has(n));
    const validExistingOutlets =
      rawSim.outlet_port_names &&
      rawSim.outlet_port_names.length > 0 &&
      rawSim.outlet_port_names.length <= 16 &&
      rawSim.outlet_port_names.every((n) => unitPortSet.has(n));

    let inletNames: string[] | undefined;
    let outletNames: string[] | undefined;

    if (validExistingInlets) {
      inletNames = rawSim.inlet_port_names!;
      if (validExistingOutlets) {
        outletNames = rawSim.outlet_port_names!;
      } else if (!plan.hasPattern && plan.outletNames.length > 0 && plan.outletNames.length <= 16) {
        outletNames = plan.outletNames;
      }
    } else if (
      !plan.hasPattern &&
      plan.inletNames.length > 0 &&
      plan.inletNames.length <= 16 &&
      plan.outletNames.length > 0 &&
      plan.outletNames.length <= 16
    ) {
      inletNames = plan.inletNames;
      outletNames = plan.outletNames;
    }

    const expectedInlets = Math.max(1, Math.min(16, inletNames?.length ?? plan.inletCount));
    baseSim.inlet_flow_ul_min = Array.from({ length: expectedInlets }, (_, idx) => {
      const val = rawSim.inlet_flow_ul_min?.[idx];
      return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : idx === 0 ? 2 : 4;
    });
    if (inletNames) baseSim.inlet_port_names = inletNames;
    if (outletNames) baseSim.outlet_port_names = outletNames;
    if (plan.hasPattern) {
      baseSim.single_unit_only = rawSim.single_unit_only ?? true;
    }
    return baseSim;
  }

  const expectedInlets = Math.max(1, Math.min(16, countDesignPorts(design).inlets));
  baseSim.inlet_flow_ul_min = Array.from({ length: expectedInlets }, (_, idx) => {
    const val = rawSim.inlet_flow_ul_min?.[idx];
    return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : idx === 0 ? 2 : 4;
  });
  return baseSim;
}

function sanitizeDesignForSubmit(design: Design): Design {
  if (design.chip_type === 'blocks') {
    const elements =
      design.geometry.elements && design.geometry.elements.length > 0
        ? design.geometry.elements
        : DEFAULT_BLOCKS_DESIGN.geometry.elements!;
    const rawPat = design.geometry.pattern;
    const hasPattern =
      Boolean(rawPat) && ((rawPat?.count_x ?? 1) > 1 || (rawPat?.count_y ?? 1) > 1);
    const normalized: Design = {
      chip_type: 'blocks',
      geometry: {
        unit: 'um',
        channel_height: finiteOr(design.geometry.channel_height, 200),
        fillet_radius_um: positiveOrNull(design.geometry.fillet_radius_um),
        continuous_channel_width: null,
        continuous_channel_length: null,
        outlet_width: null,
        outlet_length: null,
        dispersed_channel_width: null,
        dispersed_channel_length: null,
        inlet_port_diameter: null,
        dispersed_inlet_port_diameter: null,
        outlet_port_diameter: null,
        transition_angle_deg: null,
        branch_angle_deg: null,
        segments: null,
        elements,
        pattern: hasPattern
          ? {
              count_x: Math.max(1, Math.min(50, Math.round(finiteOr(rawPat?.count_x, 1)))),
              count_y: Math.max(1, Math.min(50, Math.round(finiteOr(rawPat?.count_y, 1)))),
              pitch_x: finiteOr(rawPat?.pitch_x, 1000),
              pitch_y: finiteOr(rawPat?.pitch_y, 1000),
            }
          : null,
      },
      simulation: design.simulation ?? null,
    };
    return {
      ...normalized,
      simulation: sanitizeSimulationForDesign(normalized),
    };
  }

  if (design.chip_type === 'modular') {
    const rawSegs =
      design.geometry.segments && design.geometry.segments.length > 0
        ? design.geometry.segments
        : DEFAULT_MODULAR_DESIGN.geometry.segments!;
    const segments = rawSegs.map(cleanSegmentForSchema);
    const first = segments[0];
    const last = segments[segments.length - 1];
    const firstW = first.kind === 'taper' ? first.width_start ?? 100 : first.width ?? 100;
    const lastW = last.kind === 'taper' ? last.width_end ?? 100 : last.width ?? 100;
    const firstL = Math.min(
      200_000,
      Math.max(
        1,
        first.length ??
          (first.kind === 'serpentine' ? (first.cycles ?? 3) * (first.pitch ?? 400) : firstW)
      )
    );
    const lastL = Math.min(
      200_000,
      Math.max(
        1,
        last.length ??
          (last.kind === 'serpentine' ? (last.cycles ?? 3) * (last.pitch ?? 400) : lastW)
      )
    );

    const normalized: Design = {
      chip_type: 'modular',
      geometry: {
        unit: 'um',
        channel_height: finiteOr(design.geometry.channel_height, 50),
        fillet_radius_um: positiveOrNull(design.geometry.fillet_radius_um),
        continuous_channel_width: firstW,
        continuous_channel_length: firstL,
        outlet_width: lastW,
        outlet_length: lastL,
        dispersed_channel_width: null,
        dispersed_channel_length: null,
        inlet_port_diameter: positiveOrNull(design.geometry.inlet_port_diameter),
        dispersed_inlet_port_diameter: null,
        outlet_port_diameter: positiveOrNull(design.geometry.outlet_port_diameter),
        transition_angle_deg: null,
        branch_angle_deg: null,
        segments,
        elements: null,
        pattern: null,
      },
      simulation: design.simulation ?? null,
    };
    return {
      ...normalized,
      simulation: sanitizeSimulationForDesign(normalized),
    };
  }

  const isStraight = design.chip_type === 'straight';
  const normalized: Design = {
    ...design,
    geometry: {
      ...design.geometry,
      unit: 'um',
      channel_height: finiteOr(design.geometry.channel_height, 50),
      fillet_radius_um: positiveOrNull(design.geometry.fillet_radius_um),
      continuous_channel_width: finiteOr(design.geometry.continuous_channel_width, 100),
      continuous_channel_length: finiteOr(design.geometry.continuous_channel_length, 1000),
      outlet_width: finiteOr(design.geometry.outlet_width, 100),
      outlet_length: finiteOr(design.geometry.outlet_length, 1000),
      dispersed_channel_width: isStraight
        ? null
        : finiteOr(design.geometry.dispersed_channel_width, 100),
      dispersed_channel_length: isStraight
        ? null
        : finiteOr(design.geometry.dispersed_channel_length, 800),
      inlet_port_diameter: positiveOrNull(design.geometry.inlet_port_diameter),
      dispersed_inlet_port_diameter: isStraight
        ? null
        : positiveOrNull(design.geometry.dispersed_inlet_port_diameter),
      outlet_port_diameter: positiveOrNull(design.geometry.outlet_port_diameter),
      branch_angle_deg:
        design.chip_type === 'T_junction' ? design.geometry.branch_angle_deg ?? null : null,
      segments: null,
      elements: null,
      pattern: null,
    },
  };
  return {
    ...normalized,
    simulation: sanitizeSimulationForDesign(normalized),
  };
}

function formatModularSegment(seg: ModularSegment): { name: string; detail: string } {
  const segType = seg.kind || seg.type || 'segment';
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
  if (segType === 'arc') {
    const deg = seg.angle_deg;
    const dir = deg != null ? (deg > 0 ? '左转' : deg < 0 ? '右转' : '') : '';
    return {
      name: '圆弧通道 (arc)',
      detail: `弧长 ${seg.length ?? '-'} μm · 宽 ${seg.width ?? '-'} μm · ${dir}${
        deg != null ? ` ${Math.abs(deg)}° (${deg > 0 ? '+' : ''}${deg}°)` : '-'
      }`,
    };
  }
  if (segType === 'serpentine') {
    const styleLabel = seg.corner_style === 'rounded' ? '平滑圆弧' : '直角方角';
    return {
      name: '蛇形通道 (serpentine)',
      detail: `${seg.cycles ?? '-'} 周期 · 振幅 ${seg.amplitude ?? '-'} μm · 节距 ${seg.pitch ?? '-'} μm · 宽 ${seg.width ?? '-'} μm · ${styleLabel}`,
    };
  }
  if (segType === 'side_inlet') {
    const sideMap: Record<string, string> = { top: '上方', bottom: '下方', both: '上下双侧' };
    const sideLabel = sideMap[String(seg.side || '')] || String(seg.side || '-');
    const angle = seg.branch_angle_deg ?? seg.angle_deg;
    const portParts: string[] = [];
    if (seg.side === 'both') {
      if (seg.top_port_diameter != null) portParts.push(`上圆 Ø${seg.top_port_diameter} μm`);
      if (seg.bottom_port_diameter != null) portParts.push(`下圆 Ø${seg.bottom_port_diameter} μm`);
      if (portParts.length === 0 && seg.port_diameter != null) {
        portParts.push(`圆孔 Ø${seg.port_diameter} μm`);
      }
    } else {
      const d = seg.port_diameter ?? seg.top_port_diameter ?? seg.bottom_port_diameter;
      if (d != null) portParts.push(`圆孔 Ø${d} μm`);
    }
    return {
      name: '侧向入口 (side_inlet)',
      detail: `${sideLabel} · 宽 ${seg.width ?? '-'} μm · 支路长 ${seg.branch_length ?? '-'} μm${
        angle != null ? ` · 夹角 ${angle}°` : ''
      }${portParts.length > 0 ? ` · ${portParts.join(' / ')}` : ''}`,
    };
  }
  return { name: String(segType), detail: JSON.stringify(seg) };
}

function appendSimulationParamRows(rows: ParamRow[], s: Simulation | null, isAiProposal: boolean) {
  if (s) {
    const dim = s.dimension || '2D';
    rows.push(
      {
        label: '是否运行仿真',
        value: `启用（COMSOL ${dim} 单相层流 · 稳态）`,
        source: isAiProposal ? 'COMSOL Agent' : '已配置',
        isAi: isAiProposal,
      },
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
        label: '出口参考压力',
        value: `${s.outlet_pressure_pa} Pa`,
        source: '边界条件',
      }
    );
  } else {
    rows.push({
      label: '是否运行仿真',
      value: '否（仅生成 CAD 几何，不运行求解器）',
      source: '当前配置',
      isMissingOrDefault: true,
    });
  }
}

function designToParamRows(design: Design, isAiProposal = true): ParamRow[] {
  const g = design.geometry;
  const s = design.simulation;

  if (design.chip_type === 'blocks') {
    const els = g.elements || [];
    const pat = g.pattern;
    const totalPorts = countBlocksPorts(design);
    const rows: ParamRow[] = [
      {
        label: '芯片类型',
        value: '通用几何积木 / 多孔阵列 (blocks)',
        source: isAiProposal ? 'AI 识别' : '积木 DSL',
        isAi: isAiProposal,
      },
      {
        label: '通道高度',
        value: `${g.channel_height} μm`,
        source: '设计参数',
      },
      {
        label: '单元积木与端口',
        value: `${els.length} 个元素 · ${totalPorts} 个开放端口`,
        source: '拓扑统计',
      },
    ];
    if (g.fillet_radius_um != null) {
      rows.push({
        label: '拐角倒角半径',
        value: `R ${g.fillet_radius_um} μm`,
        source: '消除尖角奇点',
      });
    }
    if (pat && ((pat.count_x ?? 1) > 1 || (pat.count_y ?? 1) > 1)) {
      rows.push({
        label: '整组阵列复制 (pattern)',
        value: `${pat.count_x ?? 1} 列 × ${pat.count_y ?? 1} 排 · 步距 X=${pat.pitch_x ?? 1000} / Y=${
          pat.pitch_y ?? 1000
        } μm`,
        source: isAiProposal ? 'AI 生成' : '阵列配置',
        isAi: isAiProposal,
      });
    }
    els.forEach((el, idx) => {
      const { name, detail } = formatBlockElement(el);
      rows.push({
        label: `积木 #${idx + 1} · ${name}`,
        value: detail,
        source: isAiProposal ? 'AI 生成' : '积木 DSL',
        isAi: isAiProposal,
      });
    });
    appendSimulationParamRows(rows, s, isAiProposal);
    return rows;
  }

  const portCount = countDesignPorts(design);

  if (design.chip_type === 'modular') {
    const rows: ParamRow[] = [
      {
        label: '芯片类型',
        value: '模块化组合结构 (modular)',
        source: isAiProposal ? 'AI 识别' : '工程 DSL',
        isAi: isAiProposal,
      },
      {
        label: '出入口数量',
        value: `${portCount.inlets} 入口 · ${portCount.outlets} 出口`,
        source: '拓扑统计',
      },
      { label: '通道高度', value: `${g.channel_height} μm`, source: '设计参数' },
    ];
    if (g.fillet_radius_um != null) {
      rows.push({
        label: '拐角倒角半径',
        value: `R ${g.fillet_radius_um} μm`,
        source: '消除尖角奇点',
      });
    }
    if (g.inlet_port_diameter != null) {
      rows.push({
        label: '主入口圆孔直径',
        value: `Ø ${g.inlet_port_diameter} μm`,
        source: '导出至 DXF',
      });
    }
    if (g.outlet_port_diameter != null) {
      rows.push({
        label: '出口圆孔直径',
        value: `Ø ${g.outlet_port_diameter} μm`,
        source: '导出至 DXF',
      });
    }
    (g.segments || []).forEach((seg, idx) => {
      const { name, detail } = formatModularSegment(seg);
      rows.push({
        label: `第 ${idx + 1} 段 · ${name}`,
        value: detail,
        source: isAiProposal ? 'AI 生成' : '工程 DSL',
        isAi: isAiProposal,
      });
    });
    appendSimulationParamRows(rows, s, isAiProposal);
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
      label: '出入口数量',
      value: `${portCount.inlets} 入口 · ${portCount.outlets} 出口`,
      source: '拓扑统计',
    },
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
  if (g.inlet_port_diameter != null) {
    rows.push({
      label: design.chip_type === 'T_junction' ? '连续相入口圆孔直径' : '入口 1 圆孔直径',
      value: `Ø ${g.inlet_port_diameter} μm`,
      source: '导出至 DXF',
    });
  }
  if (design.chip_type !== 'straight' && g.dispersed_inlet_port_diameter != null) {
    rows.push({
      label: design.chip_type === 'T_junction' ? '分散相入口圆孔直径' : '入口 2 圆孔直径',
      value: `Ø ${g.dispersed_inlet_port_diameter} μm`,
      source: '导出至 DXF',
    });
  }
  if (g.outlet_port_diameter != null) {
    rows.push({
      label: '出口圆孔直径',
      value: `Ø ${g.outlet_port_diameter} μm`,
      source: '导出至 DXF',
    });
  }
  if (g.transition_angle_deg != null) {
    rows.push({ label: '变宽过渡角', value: `${g.transition_angle_deg}°`, source: '设计参数' });
  }
  if (g.branch_angle_deg != null) {
    rows.push({ label: '支路夹角', value: `${g.branch_angle_deg}°`, source: '设计参数' });
  }
  if (g.fillet_radius_um != null) {
      rows.push({
        label: '拐角倒角半径',
        value: `R ${g.fillet_radius_um} μm`,
        source: '消除尖角奇点',
      });
    }
  appendSimulationParamRows(rows, s, isAiProposal);
  return rows;
}

export const App: React.FC = () => {
  const [appearance, setAppearance] = useState<AppearancePrefs>(() => loadSavedAppearance());
  const [customThemes, setCustomThemes] = useState<ThemePreset[]>(() => loadCustomThemes());
  const allThemes = React.useMemo(() => [...PRESET_THEMES, ...customThemes], [customThemes]);
  const [systemTheme, setSystemTheme] = useState<'light' | 'dark'>(() =>
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemTheme(e.matches ? 'dark' : 'light');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const theme: 'light' | 'dark' =
    appearance.colorScheme === 'system' ? systemTheme : appearance.colorScheme;

  useEffect(() => {
    applyAppearanceToDOM(appearance, theme, allThemes);
    localStorage.setItem('fc-appearance-v2', JSON.stringify(appearance));
    localStorage.setItem('fc-theme', theme);
  }, [appearance, theme, allThemes]);

  const updateAppearance = useCallback((patch: Partial<AppearancePrefs>) => {
    setAppearance((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleAddCustomTheme = useCallback((created: ThemePreset) => {
    setCustomThemes((prev) => {
      const next = [...prev, created];
      saveCustomThemes(next);
      return next;
    });
  }, []);

  const handleDeleteCustomTheme = useCallback((themeId: string) => {
    setCustomThemes((prev) => {
      const next = prev.filter((t) => t.id !== themeId);
      saveCustomThemes(next);
      return next;
    });
    setAppearance((prev) => (prev.themeId === themeId ? { ...prev, themeId: 'studio' } : prev));
  }, []);

  const parseRouteFromHash = useCallback((): {
    sitePage: 'portal' | 'workbench';
    portalTab: PortalTab;
    caseId: string | null;
  } => {
    const h = window.location.hash || '';
    if (
      h === '#/workbench' ||
      h.startsWith('#/workbench/') ||
      h === '#workspace' ||
      h === '#models' ||
      h === '#settings'
    ) {
      return { sitePage: 'workbench', portalTab: 'overview', caseId: null };
    }
    if (h.startsWith('#/cases/')) {
      const id = decodeURIComponent(h.slice('#/cases/'.length)).trim() || null;
      return { sitePage: 'portal', portalTab: 'cases', caseId: id };
    }
    if (h === '#/cases') {
      return { sitePage: 'portal', portalTab: 'cases', caseId: null };
    }
    if (h === '#/cad') {
      return { sitePage: 'portal', portalTab: 'cad', caseId: null };
    }
    return { sitePage: 'portal', portalTab: 'overview', caseId: null };
  }, []);

  const initialRoute = React.useMemo(() => parseRouteFromHash(), [parseRouteFromHash]);
  const [sitePage, setSitePage] = useState<'portal' | 'workbench'>(initialRoute.sitePage);
  const [portalTab, setPortalTab] = useState<PortalTab>(initialRoute.portalTab);
  const [selectedShowcaseCaseId, setSelectedShowcaseCaseId] = useState<string | null>(
    initialRoute.caseId
  );

  useEffect(() => {
    const onHashChange = () => {
      const next = parseRouteFromHash();
      setSitePage(next.sitePage);
      setPortalTab(next.portalTab);
      setSelectedShowcaseCaseId(next.caseId);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [parseRouteFromHash]);

  const navigateToPortal = useCallback((tab: PortalTab = 'overview', caseId: string | null = null) => {
    setSitePage('portal');
    setPortalTab(tab);
    setSelectedShowcaseCaseId(caseId);
    const nextHash =
      tab === 'overview'
        ? '#/'
        : tab === 'cad'
        ? '#/cad'
        : caseId
        ? `#/cases/${encodeURIComponent(caseId)}`
        : '#/cases';
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }, []);

  const [view, setView] = useState<'home' | 'workspace' | 'dashboard'>(() =>
    window.location.hash === '#workspace'
      ? 'workspace'
      : window.location.hash === '#/workbench/dashboard'
        ? 'dashboard'
        : 'home'
  );
  const [showSettingsModal, setShowSettingsModal] = useState<boolean>(
    () => window.location.hash === '#models' || window.location.hash === '#settings'
  );
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(() =>
    window.location.hash === '#models' ? 'models' : 'appearance'
  );
  const openSettings = useCallback((tab: SettingsTab = 'appearance') => {
    setSettingsTab(tab);
    setShowSettingsModal(true);
  }, []);
  const [panelWidthPct, setPanelWidthPct] = useState<number>(() => {
    const v = Number(localStorage.getItem('fc-panel-width-pct'));
    return Number.isFinite(v) && v >= 26 && v <= 76 ? v : 46;
  });
  const [simCanvasHeight, setSimCanvasHeight] = useState<number>(() => {
    const v = Number(localStorage.getItem('fc-sim-canvas-h'));
    return Number.isFinite(v) && v >= 200 && v <= 760 ? v : 340;
  });
  const [resizingWorkspace, setResizingWorkspace] = useState(false);
  const [resizingSim, setResizingSim] = useState(false);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const projectChatCacheRef = useRef<
    Record<
      string,
      {
        runs: { id: string; message: string; answer: string | null; status: string; version_id?: string | null; created_at: string }[];
        snap: RunSnapshot | null;
        versions: VersionRecord[];
      }
    >
  >({});

  const startWorkspaceResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const el = workspaceRef.current;
    if (!el) return;
    setResizingWorkspace(true);
    const rect = el.getBoundingClientRect();
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    const onMove = (ev: MouseEvent) => {
      const rightPx = rect.right - ev.clientX;
      const pct = Math.max(26, Math.min(76, (rightPx / rect.width) * 100));
      setPanelWidthPct(pct);
      localStorage.setItem('fc-panel-width-pct', String(Math.round(pct)));
    };
    const onUp = () => {
      setResizingWorkspace(false);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  const startSimVerticalResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      setResizingSim(true);
      const startY = e.clientY;
      const startH = simCanvasHeight;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'row-resize';
      const onMove = (ev: MouseEvent) => {
        const nextH = Math.max(200, Math.min(760, startH + (ev.clientY - startY)));
        setSimCanvasHeight(nextH);
        localStorage.setItem('fc-sim-canvas-h', String(Math.round(nextH)));
      };
      const onUp = () => {
        setResizingSim(false);
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [simCanvasHeight]
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<'chat' | 'panel'>('chat');
  const [panelHidden, setPanelHidden] = useState(false);
  const [panelFullscreen, setPanelFullscreen] = useState(false);
  const [activeTab, setActiveTab] = useState<'preview' | 'sim' | 'params' | 'files' | 'versions'>('preview');
  const [previewMode, setPreviewMode] = useState<'2d' | '3d'>('2d');
  const [simViewMode, setSimViewMode] = useState<'2d' | '3d'>('2d');
  const [simField, setSimField] = useState<'velocity' | 'pressure' | 'streamlines'>('velocity');

  const [toast, setToast] = useState<string | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  const [tokenInput, setTokenInput] = useState<string>(() => getAuthToken());
  const [loginCodeInput, setLoginCodeInput] = useState<string>('');
  const [loginCodeEnabled, setLoginCodeEnabled] = useState<boolean | null>(null);
  const [localMode, setLocalMode] = useState<boolean>(false);
  const localModeRef = useRef<boolean>(false);
  const [probingLocalAgent, setProbingLocalAgent] = useState<boolean>(false);
  const hasBackendAuth = useCallback(
    () => localModeRef.current || Boolean(getAuthToken()),
    []
  );
  const [authModeTab, setAuthModeTab] = useState<'code' | 'token'>('code');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [capabilitiesRefreshing, setCapabilitiesRefreshing] = useState(false);
  const [computeNodes, setComputeNodes] = useState<ComputeNodeInfo[]>([]);
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [rollingBackVersionId, setRollingBackVersionId] = useState<string | null>(null);
  const downloadMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!downloadMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (downloadMenuRef.current && !downloadMenuRef.current.contains(e.target as Node)) {
        setDownloadMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [downloadMenuOpen]);

  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showManualModal, setShowManualModal] = useState(false);
  const [showTemplateModal, setShowTemplateModal] = useState(false);

  const [modelProviders, setModelProviders] = useState<ModelProviderInfo[]>([]);
  const [modelConfigs, setModelConfigs] = useState<ModelConfigPublic[]>([]);
  const [modelConfigsLoading, setModelConfigsLoading] = useState(false);
  const [selectedModelConfigId, setSelectedModelConfigId] = useState<string | null>(null);
  const autoDiscoveredConfigIdsRef = useRef<Set<string>>(new Set());

  const autoDiscoverMissingModels = useCallback((configsList: ModelConfigPublic[]) => {
    const missing = configsList.filter(
      (c) =>
        (c.has_api_key || c.provider === 'ollama') &&
        (!c.available_models || c.available_models.length === 0) &&
        !autoDiscoveredConfigIdsRef.current.has(c.id)
    );
    if (missing.length === 0) return;
    missing.forEach((c) => autoDiscoveredConfigIdsRef.current.add(c.id));
    void Promise.allSettled(missing.map((c) => fetchModelConfigModels(c.id))).then(
      async (results) => {
        const hasAny = results.some(
          (r) => r.status === 'fulfilled' && r.value.models.length > 0
        );
        if (!hasAny) return;
        try {
          const updated = await fetchModelConfigs();
          setModelConfigs(updated);
        } catch {
          // ignore
        }
      }
    );
  }, []);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() =>
    localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY)
  );
  const [activeProjectName, setActiveProjectName] = useState<string>('新项目');
  const [projectVersions, setProjectVersions] = useState<VersionRecord[]>([]);
  const [projectRuns, setProjectRuns] = useState<
    { id: string; message: string; answer: string | null; status: string; version_id?: string | null; created_at: string }[]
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
  const [simField3D, setSimField3D] = useState<SimField3DData | null>(null);
  const [sim3DLoading, setSim3DLoading] = useState(false);
  const previewCacheRef = useRef<Record<string, PreviewData>>({});
  const simField3DCacheRef = useRef<Record<string, SimField3DData>>({});
  const [actionBusy, setActionBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [liveUserMessage, setLiveUserMessage] = useState<string>('');
  const [projectSwitching, setProjectSwitching] = useState(false);
  const projectSwitchSeqRef = useRef(0);
  const decisionKeyRef = useRef<{ runId: string; decision: string; key: string } | null>(null);
  const sseCleanupRef = useRef<(() => void) | null>(null);
  const activeProjectIdRef = useRef<string | null>(activeProjectId);

  useEffect(() => {
    activeProjectIdRef.current = activeProjectId;
  }, [activeProjectId]);

  const [homeInput, setHomeInput] = useState('');
  const chatDraftsRef = useRef<Record<string, string>>({});
  const getChatDraft = useCallback((key: string) => chatDraftsRef.current[key] ?? '', []);
  const setChatDraft = useCallback((key: string, text: string) => {
    if (text) {
      chatDraftsRef.current[key] = text;
    } else {
      delete chatDraftsRef.current[key];
    }
  }, []);
  const [formDesign, setFormDesign] = useState<Design>(DEFAULT_DESIGN);
  const [changedFields, setChangedFields] = useState<Set<string>>(() => new Set());
  const changedFieldsRef = useRef<Set<string>>(changedFields);
  useEffect(() => {
    changedFieldsRef.current = changedFields;
  }, [changedFields]);

  const liveRunStatusRef = useRef<RunSnapshot['status'] | undefined>(liveRun?.status);
  useEffect(() => {
    liveRunStatusRef.current = liveRun?.status;
  }, [liveRun?.status]);

  const clearWorkspace = useCallback(() => {
    projectSwitchSeqRef.current += 1;
    setProjectSwitching(false);
    setCancelling(false);
    sseCleanupRef.current?.();
    setLiveRun(null);
    setLiveJob(null);
    setLiveTools([]);
    setLiveArtifacts([]);
    setServerPreview(null);
    setSimImageUrls({});
    setSimField3D(null);
    setSimViewMode('2d');
    setProjectVersions([]);
    setProjectRuns([]);
    setSelectedVersionId(null);
    setLiveUserMessage('');
    setFormDesign(DEFAULT_DESIGN);
    setChangedFields(new Set());
    localStorage.removeItem(ACTIVE_RUN_STORAGE_KEY);
  }, []);

  const startNewDesign = useCallback(() => {
    if (actionBusy) return;
    activeProjectIdRef.current = null;
    clearWorkspace();
    setActiveProjectId(null);
    setActiveProjectName('新建设计');
    localStorage.removeItem(ACTIVE_PROJECT_STORAGE_KEY);
    setMobileSidebarOpen(false);
    setMobilePane('chat');
    setView('workspace');
  }, [actionBusy, clearWorkspace]);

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

  const loadSimImages = useCallback(
    async (arts: ArtifactItem[], expectedProjectId?: string | null) => {
      // 1. Fast path: load lightweight preview.json first (with in-memory cache) so Chip Preview shows immediately
      const previewArt = arts.find((a) => a.name === 'preview.json');
      if (previewArt) {
        const cachedPreview = previewCacheRef.current[previewArt.id];
        if (cachedPreview) {
          setServerPreview(cachedPreview);
        } else {
          try {
            const pData = await fetchArtifactJson<PreviewData>(previewArt.id);
            if (expectedProjectId && activeProjectIdRef.current !== expectedProjectId) return;
            if (pData && Array.isArray(pData.outline)) {
              previewCacheRef.current[previewArt.id] = pData;
              setServerPreview(pData);
            }
          } catch {
            // ignore
          }
        }
      }

      // 2. Fast parallel path: load 2D simulation PNGs in parallel in the background (never blocks preview)
      const imgArts = arts.filter(
        (a) => a.name === 'velocity.png' || a.name === 'pressure.png' || a.name === 'streamlines.png'
      );
      if (imgArts.length > 0) {
        void Promise.all(
          imgArts.map(async (a) => {
            try {
              const blob = await fetchArtifactBlob(a.id);
              return [a.name, URL.createObjectURL(blob)] as const;
            } catch {
              return null;
            }
          })
        ).then((entries) => {
          if (expectedProjectId && activeProjectIdRef.current !== expectedProjectId) return;
          const map: { velocity?: string; pressure?: string; streamlines?: string } = {};
          for (const entry of entries) {
            if (!entry) continue;
            if (entry[0] === 'velocity.png') map.velocity = entry[1];
            if (entry[0] === 'pressure.png') map.pressure = entry[1];
            if (entry[0] === 'streamlines.png') map.streamlines = entry[1];
          }
          if (Object.keys(map).length > 0) {
            setSimImageUrls((prev) => ({ ...prev, ...map }));
          }
        });
      }

      // 3. Heavy artifact (sim_field_3d.json) is NOT downloaded eagerly here — only loaded on demand when clicking 3D
      const field3dArt = arts.find((a) => a.name === 'sim_field_3d.json');
      if (field3dArt && simField3DCacheRef.current[field3dArt.id]) {
        setSimField3D(simField3DCacheRef.current[field3dArt.id]);
      }
    },
    []
  );

  const ensureSimField3DLoaded = useCallback(async () => {
    const field3dArt = liveArtifacts.find((a) => a.name === 'sim_field_3d.json');
    if (!field3dArt) return;
    const cached = simField3DCacheRef.current[field3dArt.id];
    if (cached) {
      setSimField3D(cached);
      return;
    }
    const targetPid = activeProjectIdRef.current;
    setSim3DLoading(true);
    try {
      const fData = await fetchArtifactJson<SimField3DData>(field3dArt.id);
      if (targetPid && activeProjectIdRef.current !== targetPid) return;
      if (fData && fData.mesh && Array.isArray(fData.mesh.positions)) {
        simField3DCacheRef.current[field3dArt.id] = fData;
        setSimField3D(fData);
      }
    } catch {
      showToast('加载 3D 流场数据失败');
    } finally {
      if (!targetPid || activeProjectIdRef.current === targetPid) {
        setSim3DLoading(false);
      }
    }
  }, [liveArtifacts, showToast]);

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

  const mapJobStateToToolState = (
    state: string | undefined
  ): ToolProgressItem['state'] => {
    if (state === 'succeeded' || state === 'completed') return 'completed';
    if (state === 'failed') return 'failed';
    if (state === 'cancelled') return 'cancelled';
    if (state === 'running') return 'running';
    return 'queued';
  };

  const buildToolProgressItem = (
    tool: string,
    state: ToolProgressItem['state'],
    jobId?: string | null,
    error?: string | null
  ): ToolProgressItem => {
    const title = tool === 'build_cad' ? '生成 CAD 几何 (MCP)' : 'COMSOL 层流仿真';
    const meta = `${tool} → ${jobId ? jobId.slice(0, 8) : ''} · ${
      state === 'completed'
        ? '已完成'
        : state === 'cancelled'
        ? '已停止'
        : state === 'failed'
        ? error || '失败'
        : state === 'running'
        ? '运行中'
        : '排队中'
    }`;
    return {
      id: `${tool}-${jobId || 'job'}`,
      tool,
      title,
      meta,
      state,
      job_id: jobId || undefined,
      error: error || undefined,
    };
  };

  const restoreToolsFromJob = (job: SimulationJobResponse): ToolProgressItem[] => {
    if (job.state !== 'queued' && job.state !== 'running') {
      return [];
    }
    const activeState = mapJobStateToToolState(job.state);
    if (job.stage === 'submit_simulation') {
      return [
        buildToolProgressItem('build_cad', 'completed', job.id),
        buildToolProgressItem('submit_simulation', activeState, job.id, job.error),
      ];
    }
    return [buildToolProgressItem('build_cad', activeState, job.id, job.error)];
  };

  const syncJobAndProject = useCallback(
    async (jobId: string | null, projectId: string | null, refreshProject = true) => {
      if (jobId) {
        try {
          const job = await fetchSimulationJob(jobId);
          if (projectId && activeProjectIdRef.current !== projectId) return;
          setLiveJob(job);
          const restoredTools = restoreToolsFromJob(job);
          if (restoredTools.length > 0) {
            setLiveTools((prev) => (prev.length > 0 ? prev : restoredTools));
          }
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
          if (
            vers.length > 0 &&
            liveRunStatusRef.current !== 'awaiting_confirmation' &&
            changedFieldsRef.current.size === 0
          ) {
            setFormDesign(vers[0].parameters);
          }
        } catch {
          // ignore
        }
      }
    },
    [loadSimImages, refreshProjectsAndTitle]
  );

  const attachRunSSE = useCallback(
    (snapshot: RunSnapshot) => {
      if (snapshot.project_id !== activeProjectIdRef.current) {
        return;
      }
      sseCleanupRef.current?.();
      setLiveRun(snapshot);
      localStorage.setItem(ACTIVE_RUN_STORAGE_KEY, snapshot.id);
      if (snapshot.version_id) {
        setSelectedVersionId(null);
      }
      if (snapshot.pending?.parameters) {
        setFormDesign(snapshot.pending.parameters);
        setChangedFields(new Set());
      }
      if (snapshot.project_id) {
        void syncJobAndProject(snapshot.job_id ?? null, snapshot.project_id ?? null);
      }

      const terminal = new Set(['completed', 'failed', 'rejected', 'needs_input', 'cancelled']);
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
              if (fresh.version_id) {
                setSelectedVersionId(null);
              }
              void syncJobAndProject(fresh.job_id, fresh.project_id);
            });
          }
        },
        onAssistantMessage: (text) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          // 工程执行阶段（已生成 version_id / engineering）的排障建议由下方诊断卡片展示，不覆盖原设计提案气泡
          setLiveRun((prev) =>
            prev && prev.status !== 'engineering' && !prev.version_id
              ? { ...prev, answer: text }
              : prev
          );
        },
        onDecisionRequired: (pending) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setLiveRun((prev) =>
            prev ? { ...prev, status: 'awaiting_confirmation', pending } : prev
          );
          if (pending?.parameters) {
            setFormDesign(pending.parameters);
            setChangedFields(new Set());
          }
          void refreshProjectsAndTitle(snapshot.project_id);
        },
        onAgentProgress: (agentProgress) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setLiveRun((prev) => prev?.id === snapshot.id ? { ...prev, agentProgress } : prev);
        },
        onToolProgress: (ev) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setLiveTools((prev) => {
            const title =
              ev.tool === 'build_cad' ? '生成 CAD 几何 (MCP)' : 'COMSOL 层流仿真';
            const meta = `${ev.tool} → ${ev.job_id ? ev.job_id.slice(0, 8) : ''} · ${
              ev.state === 'completed'
                ? '已完成'
                : ev.state === 'cancelled'
                ? '已停止'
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
        onRunError: (code, _eventId, meta) => {
          if (snapshot.project_id !== activeProjectIdRef.current) return;
          setLiveRun((prev) => (prev ? { ...prev, status: 'failed', error: code } : prev));
          if (meta?.analysis) {
            setLiveJob((prev) => {
              if (!prev) return prev;
              const nextOutput = {
                ...(prev.output || {}),
                analysis: meta.analysis,
                ...(meta.category ? { error_category: meta.category } : {}),
              } as SimulationJobResponse['output'];
              return {
                ...prev,
                state: 'failed',
                error: code,
                output: nextOutput,
              };
            });
          }
          showToast(
            meta?.analysis ? `运行异常 (${code})，AI 已生成排障建议` : `运行异常: ${code}`
          );
        },
        onSnapshotRefresh: (fresh) => {
          if (fresh.project_id !== activeProjectIdRef.current) return;
          setLiveRun(fresh);
          if (fresh.version_id) {
            setSelectedVersionId(null);
          }
          void syncJobAndProject(fresh.job_id, fresh.project_id);
        },
      });

      sseCleanupRef.current = unsubscribe;
    },
    [syncJobAndProject, refreshProjectsAndTitle, showToast]
  );

  const handleCancelRun = useCallback(async () => {
    if (!liveRun || cancelling) return;
    setCancelling(true);
    try {
      const snap = await cancelRun(liveRun.id);
      sseCleanupRef.current?.();
      setLiveRun(snap);
      setProjectRuns((prev) =>
        prev.map((r) => (r.id === snap.id ? { ...r, status: snap.status } : r))
      );
      setLiveTools((prev) =>
        prev.map((t) =>
          t.state === 'queued' || t.state === 'running'
            ? {
                ...t,
                state: 'cancelled',
                meta: `${t.tool}${t.job_id ? ` → ${t.job_id.slice(0, 8)}` : ''} · 已停止`,
                error: 'USER_CANCELLED',
              }
            : t
        )
      );
      void syncJobAndProject(snap.job_id, snap.project_id);
      showToast('已停止当前任务');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '停止任务失败');
    } finally {
      setCancelling(false);
    }
  }, [liveRun, cancelling, syncJobAndProject, showToast]);

  const probeBackend = useCallback(async (overrideUrl?: string) => {
    setProbingLocalAgent(true);
    let healthRes: { status: string; local_mode?: boolean } | null = null;
    try {
      if (overrideUrl !== undefined) {
        setApiBase(overrideUrl);
        healthRes = await probeHealthUrl(overrideUrl);
      } else {
        try {
          healthRes = await checkHealth();
        } catch {
          // On static sites (e.g. Qoder), auto-probe default local agent on 127.0.0.1:18765
          if (getApiBase() !== DEFAULT_LOCAL_AGENT_URL) {
            healthRes = await probeHealthUrl(DEFAULT_LOCAL_AGENT_URL);
            setApiBase(DEFAULT_LOCAL_AGENT_URL);
          } else {
            throw new Error('Local agent unavailable');
          }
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
      setProbingLocalAgent(false);
      return;
    } finally {
      setProbingLocalAgent(false);
    }

    fetchAuthMode()
      .then((res) => {
        setLoginCodeEnabled(res.login_code_enabled);
        if (typeof res.local_mode === 'boolean') {
          localModeRef.current = res.local_mode;
          setLocalMode(res.local_mode);
        }
      })
      .catch(() => setLoginCodeEnabled(null));

    if (!localModeRef.current && !getAuthToken()) {
      setCapabilities(null);
      return;
    }

    try {
      const caps = await fetchCapabilities();
      setCapabilities(caps);
      fetchMyComputeNodes()
        .then((res) => setComputeNodes(res.nodes || []))
        .catch(() => setComputeNodes([]));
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
      autoDiscoverMissingModels(configsList);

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

  // Auto-detect local FlowChipStudio.exe when user is on the offline Workbench or Local Agent settings tab
  useEffect(() => {
    const waitingForLocal =
      apiHealthy === false &&
      (sitePage === 'workbench' || (showSettingsModal && settingsTab === 'local'));
    if (!waitingForLocal) return;
    const timer = window.setInterval(() => {
      void probeBackend();
    }, 3500);
    return () => window.clearInterval(timer);
  }, [apiHealthy, sitePage, showSettingsModal, settingsTab, probeBackend]);

  const refreshModelConfigs = useCallback(async () => {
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
      autoDiscoverMissingModels(configsList);
      setCapabilities(caps);
      setSelectedModelConfigId((prev) => {
        if (!prev) return null;
        const cfgId = prev.includes('::') ? prev.slice(0, prev.indexOf('::')) : prev;
        return configsList.some((c) => c.id === cfgId) ? prev : null;
      });
    } catch {
      // ignore
    } finally {
      setModelConfigsLoading(false);
    }
  }, [apiHealthy]);

  const handleLoginWithCode = useCallback(async () => {
    const code = loginCodeInput.trim();
    if (!code) {
      setAuthError('请输入后端设置的登录码');
      return;
    }
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await loginWithCode(code);
      setAuthToken(res.token);
      setTokenInput(res.token);
      setLoginCodeInput('');
      setCapabilities(res.capabilities);
      setShowAuthModal(false);
      await probeBackend();
      if (res.capabilities.model_configured) {
        const modelLabel = res.capabilities.active_model?.model
          ? ` (${res.capabilities.active_model.model})`
          : '';
        showToast(`登录成功，已直连后端和大模型${modelLabel}`);
      } else {
        showToast('登录成功，已连接后端（后端未配置默认大模型，可在模型设置中配置）');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.detail === 'INVALID_LOGIN_CODE' || err.status === 401) {
          setAuthError('登录码错误，请核对后端 FLOWCHIP_LOGIN_CODE 配置');
        } else if (err.detail === 'LOGIN_CODE_NOT_ENABLED' || err.status === 404) {
          setAuthError('后端尚未设置 FLOWCHIP_LOGIN_CODE 登录码，请先在后端环境变量中配置或使用 Bearer Token');
        } else if (err.detail === 'TOO_MANY_LOGIN_ATTEMPTS' || err.status === 429) {
          setAuthError('尝试次数过多，请稍后再试');
        } else {
          setAuthError(`登录失败：${err.detail}`);
        }
      } else {
        setAuthError('无法连接后端服务，请检查服务是否已启动');
      }
    } finally {
      setAuthBusy(false);
    }
  }, [loginCodeInput, probeBackend, showToast]);

  useEffect(() => {
    void probeBackend();
    return () => {
      sseCleanupRef.current?.();
    };
  }, [probeBackend]);

  const ensureBackendProject = async (
    preferredName?: string,
    forceNew = false
  ): Promise<string> => {
    if (!forceNew && activeProjectId && projects.some((p) => p.id === activeProjectId)) {
      return activeProjectId;
    }
    const name = preferredName?.slice(0, 60) || '微流控芯片项目';
    const created = await createProject(name);
    activeProjectIdRef.current = created.id;
    setProjects((prev) => [created, ...prev]);
    setActiveProjectId(created.id);
    setActiveProjectName(created.name);
    localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, created.id);
    return created.id;
  };

  const handleSelectProject = async (proj: ProjectSummary) => {
    clearWorkspace();
    const seq = projectSwitchSeqRef.current;
    activeProjectIdRef.current = proj.id;
    setActiveProjectId(proj.id);
    setActiveProjectName(proj.name);
    localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, proj.id);
    setMobileSidebarOpen(false);
    setMobilePane('chat');
    setView('workspace');

    // Immediately restore cached chat if available for zero-latency switch
    const cached = projectChatCacheRef.current[proj.id];
    if (cached) {
      setProjectRuns(cached.runs);
      setProjectVersions(cached.versions);
      if (cached.versions.length > 0) setFormDesign(cached.versions[0].parameters);
      if (cached.snap) setLiveRun(cached.snap);
    }

    // Decouple right-panel loading from chat loading
    setProjectSwitching(true);

    // 1. Load chat conversation first so the chat pane switches immediately
    let latestSnap: RunSnapshot | null = null;
    let runsList: { id: string; message: string; answer: string | null; status: string; version_id?: string | null; created_at: string }[] = [];
    try {
      runsList = await fetchProjectRuns(proj.id);
      if (seq !== projectSwitchSeqRef.current) return;
      setProjectRuns(runsList);
      if (runsList.length > 0) {
        latestSnap = await fetchRunSnapshot(runsList[0].id);
        if (seq !== projectSwitchSeqRef.current) return;
        // Render chat immediately without waiting for heavy right-panel artifacts
        attachRunSSE(latestSnap);
      }
    } catch {
      if (seq === projectSwitchSeqRef.current) {
        showToast('加载对话记录失败');
      }
    }

    // 2. Load right-panel versions & job preview in parallel in the background
    void (async () => {
      try {
        const [vers] = await Promise.all([
          fetchProjectVersions(proj.id),
          latestSnap?.job_id ? syncJobAndProject(latestSnap.job_id, proj.id, false) : Promise.resolve(),
        ]);
        if (seq !== projectSwitchSeqRef.current) return;
        setProjectVersions(vers);
        if (vers.length > 0) {
          setFormDesign(vers[0].parameters);
        }
        projectChatCacheRef.current[proj.id] = {
          runs: runsList,
          snap: latestSnap,
          versions: vers,
        };
      } catch {
        // non-fatal background panel load
      } finally {
        if (seq === projectSwitchSeqRef.current) {
          setProjectSwitching(false);
        }
      }
    })();
  };

  const handleDeleteProject = async (proj: ProjectSummary) => {
    if (!window.confirm(`确定要删除项目「${proj.name}」吗？相关设计与产物记录将被永久移除。`)) {
      return;
    }
    try {
      await deleteProject(proj.id);
      delete chatDraftsRef.current[proj.id];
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

  const currentContextVersionId =
    selectedVersionId || liveRun?.version_id || projectVersions[0]?.id || null;

  const handleSendPrompt = async (promptText: string, forceNewProject = false) => {
    const clean = promptText.trim();
    if (!clean) return;
    setView('workspace');
    setHomeInput('');

    if (apiHealthy && hasBackendAuth()) {
      if (capabilities && !capabilities.model_configured) {
        showToast('尚未配置大模型 API，请先在「模型与 API 接入」中配置或使用参数化建模');
        setSettingsTab('models');
        setShowSettingsModal(true);
        return;
      }
      setActionBusy(true);
      try {
        if (forceNewProject) {
          activeProjectIdRef.current = null;
          clearWorkspace();
        }
        setLiveUserMessage(clean);
        const pid = await ensureBackendProject('微流控芯片', forceNewProject);
        const isSameProject = !forceNewProject && activeProjectId === pid;
        setLiveTools([]);
        setLiveArtifacts([]);
        setLiveJob(null);
        setSimImageUrls({});
        const selectedModelSep = selectedModelConfigId ? selectedModelConfigId.indexOf('::') : -1;
        const resolvedModelConfigId = selectedModelConfigId
          ? selectedModelSep >= 0
            ? selectedModelConfigId.slice(0, selectedModelSep)
            : selectedModelConfigId
          : undefined;
        const resolvedModelName =
          selectedModelConfigId && selectedModelSep >= 0
            ? selectedModelConfigId.slice(selectedModelSep + 2) || undefined
            : undefined;
        const snap = await startAgentRun(pid, {
          message: clean,
          thread_id:
            isSameProject &&
            liveRun &&
            liveRun.project_id === pid &&
            (liveRun.status === 'needs_input' || liveRun.status === 'cancelled')
              ? liveRun.thread_id
              : undefined,
          parent_version_id: isSameProject
            ? currentContextVersionId || undefined
            : undefined,
          model_config_id: resolvedModelConfigId,
          model: resolvedModelName,
        });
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
      } catch (err) {
        if (err instanceof ApiError && err.detail.includes('MODEL_NOT_CONFIGURED')) {
          showToast('模型未配置 (MODEL_NOT_CONFIGURED)，请先配置大模型 API');
          setSettingsTab('models');
          setShowSettingsModal(true);
        } else {
          showToast(err instanceof Error ? err.message : '请求失败');
        }
      } finally {
        setActionBusy(false);
      }
      return;
    }

    setShowAuthModal(true);
    showToast('请先输入登录码或配置访问令牌连接后端');
  };

  const handleStartDesignRun = async (rawDesign: Design) => {
    const designToSubmit = sanitizeDesignForSubmit(rawDesign);
    setView('workspace');
    setShowManualModal(false);

    if (apiHealthy && hasBackendAuth()) {
      setActionBusy(true);
      const manualLabel = `参数化建模：${designToSubmit.chip_type}`;
      setLiveUserMessage(manualLabel);
      try {
        const pid = await ensureBackendProject(`${designToSubmit.chip_type} 芯片`);
        const parentRef = activeProjectId === pid ? currentContextVersionId : null;
        activeProjectIdRef.current = pid;
        setLiveTools([]);
        setLiveArtifacts([]);
        setLiveJob(null);
        setServerPreview(null);
        setLiveRun(null);
        setSelectedVersionId(null);
        setFormDesign(designToSubmit);
        setChangedFields(new Set());
        setSimImageUrls({});
        const snap = await startDesignRun(pid, designToSubmit, undefined, parentRef);
        setProjectRuns((prev) => [
          {
            id: snap.id,
            message: manualLabel,
            answer: snap.answer,
            status: snap.status,
            version_id: snap.version_id,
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
    showToast('请先输入登录码或配置访问令牌连接后端');
  };

  const handleLiveDecision = async (
    decision: 'approve' | 'reject',
    overrideDesign?: Design
  ) => {
    if (!liveRun || !liveRun.pending) return;
    setActionBusy(true);
    try {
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
          parameters:
            decision === 'approve' && overrideDesign
              ? sanitizeDesignForSubmit(overrideDesign)
              : undefined,
        },
        decisionKeyRef.current.key
      );
      if (decision === 'approve') {
        setServerPreview(null);
        setChangedFields(new Set());
      }
      attachRunSSE(snap);
      showToast(decision === 'approve' ? '已批准并启动 CAD / 仿真工程任务' : '已拒绝该参数方案');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '操作失败');
    } finally {
      setActionBusy(false);
    }
  };

  const refreshCapabilities = useCallback(async (silent = true) => {
    if (!hasBackendAuth()) return;
    setCapabilitiesRefreshing(true);
    try {
      const [caps, myNodes] = await Promise.all([
        fetchCapabilities(),
        fetchMyComputeNodes().catch(() => null),
      ]);
      setCapabilities(caps);
      if (myNodes) {
        setComputeNodes(myNodes.nodes || []);
      }
      if (!silent) {
        if (!caps.solver_configured) {
          showToast('后端尚未配置 COMSOL 求解器');
        } else if (caps.solver_mode === 'relay') {
          showToast(
            (caps.compute_nodes_online ?? 0) > 0
              ? `COMSOL 算力中继在线（${caps.compute_nodes_online} 个节点）`
              : 'COMSOL 算力中继已启用，等待算力机上线'
          );
        } else {
          showToast(`COMSOL 求解器已就绪（${caps.solver_mode}）`);
        }
      }
    } catch {
      if (!silent) showToast('刷新求解器状态失败');
    } finally {
      setCapabilitiesRefreshing(false);
    }
  }, [showToast]);

  const buildDefaultSimForDesign = (target: Design): Simulation => {
    const inlets = Math.max(1, Math.min(16, countDesignPorts(target).inlets));
    const sim: ExtendedSimulation = {
      physics: 'laminar_flow',
      study_type: 'stationary',
      dimension: '2D',
      density_kg_m3: 998,
      dynamic_viscosity_pa_s: 0.001,
      inlet_flow_ul_min: Array.from({ length: inlets }, (_, idx) => (idx === 0 ? 2 : 4)),
      outlet_pressure_pa: 0,
    };
    if (target.chip_type === 'blocks') {
      const plan = resolveBlocksPortPlan(target);
      if (
        !plan.hasPattern &&
        plan.inletNames.length > 0 &&
        plan.inletNames.length <= 16 &&
        plan.outletNames.length > 0 &&
        plan.outletNames.length <= 16
      ) {
        sim.inlet_port_names = plan.inletNames;
        sim.outlet_port_names = plan.outletNames;
        sim.inlet_flow_ul_min = Array.from({ length: plan.inletNames.length }, (_, idx) =>
          idx === 0 ? 2 : 4
        );
      }
      if (plan.hasPattern) {
        sim.single_unit_only = true;
      }
    }
    return sim;
  };

  const handleStartSimulation = async () => {
    if (!apiHealthy || !hasBackendAuth()) {
      setShowAuthModal(true);
      showToast('请先输入登录码或配置访问令牌连接后端');
      return;
    }
    if (!capabilities?.solver_configured) {
      showToast('后端尚未启用 COMSOL 求解器，请检查服务器环境变量配置');
      return;
    }

    const baseSim = formDesign.simulation || buildDefaultSimForDesign(formDesign);
    const designToSubmit = sanitizeDesignForSubmit({
      ...formDesign,
      simulation: baseSim,
    });

    setView('workspace');
    setActiveTab('sim');
    setActionBusy(true);
    const simDim = designToSubmit.simulation?.dimension || '2D';
    const simLabel = `COMSOL ${simDim} 仿真：${designToSubmit.chip_type}`;
    setLiveUserMessage(simLabel);
    try {
      const pid = await ensureBackendProject(`${designToSubmit.chip_type} 芯片`);
      const parentRef = activeProjectId === pid ? currentContextVersionId : null;
      activeProjectIdRef.current = pid;
      setLiveTools([]);
      setLiveJob(null);
      setSelectedVersionId(null);
      setFormDesign(designToSubmit);
      setChangedFields(new Set());
      setSimImageUrls({});

      const snap = await startDesignRun(pid, designToSubmit, undefined, parentRef);
      let activeSnap = snap;
      if (snap.status === 'awaiting_confirmation' && snap.pending?.decision_id) {
        activeSnap = await submitDecision(
          snap.id,
          {
            decision_id: snap.pending.decision_id,
            decision: 'approve',
          },
          makeIdempotencyKey()
        );
      }

      setProjectRuns((prev) => [
        {
          id: activeSnap.id,
          message: simLabel,
          answer: activeSnap.answer,
          status: activeSnap.status,
          version_id: activeSnap.version_id,
          created_at: activeSnap.created_at,
        },
        ...prev.filter((r) => r.id !== activeSnap.id),
      ]);
      attachRunSSE(activeSnap);
      if (capabilities.solver_mode === 'relay' && (capabilities.compute_nodes_online ?? 0) === 0) {
        showToast('仿真任务已提交排队，等待 COMSOL 算力机启动 Relay 后自动接单');
      } else {
        showToast(`已提交 COMSOL ${simDim} 仿真任务（若已有相同几何将复用 CAD 产物）`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '启动 COMSOL 仿真失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleInspectVersion = async (ver: VersionRecord, versionNumber: number) => {
    setSelectedVersionId(ver.id);
    setFormDesign(ver.parameters);
    setChangedFields(new Set());
    setServerPreview(null);
    setSimImageUrls({});
    setSimField3D(null);
    setSimViewMode('2d');
    const matchedRun = projectRuns.find((r) => r.version_id === ver.id);
    if (matchedRun && apiHealthy && hasBackendAuth()) {
      try {
        const snap = await fetchRunSnapshot(matchedRun.id);
        setLiveRun(snap);
        if (snap.job_id) {
          const job = await fetchSimulationJob(snap.job_id);
          setLiveJob(job);
          const arts = job.artifacts || [];
          setLiveArtifacts(arts);
          await loadSimImages(arts, activeProjectIdRef.current);
        } else {
          setLiveJob(null);
          setLiveArtifacts([]);
        }
      } catch {
        // Fallback to parameter-only preview
      }
    }
    setActiveTab('preview');
    showToast(`已切换查看 v${versionNumber} (${formatVerBadge(ver.id)})`);
  };

  const handleRollbackVersion = async (ver: VersionRecord, versionNumber: number) => {
    if (!apiHealthy || !hasBackendAuth()) {
      setShowAuthModal(true);
      showToast('请先输入登录码或配置访问令牌连接后端');
      return;
    }
    const designToSubmit = sanitizeDesignForSubmit(ver.parameters);
    setRollingBackVersionId(ver.id);
    setActionBusy(true);
    const rollbackLabel = `回退至 v${versionNumber}（${designToSubmit.chip_type}）`;
    setLiveUserMessage(rollbackLabel);
    try {
      const pid = await ensureBackendProject(`${designToSubmit.chip_type} 芯片`);
      const parentRef = activeProjectId === pid ? ver.id : null;
      activeProjectIdRef.current = pid;
      setLiveTools([]);
      setLiveArtifacts([]);
      setLiveJob(null);
      setServerPreview(null);
      setLiveRun(null);
      setFormDesign(designToSubmit);
      setChangedFields(new Set());
      setSimImageUrls({});
      setSelectedVersionId(null);

      const snap = await startDesignRun(pid, designToSubmit, undefined, parentRef);
      let activeSnap = snap;
      if (snap.status === 'awaiting_confirmation' && snap.pending?.decision_id) {
        activeSnap = await submitDecision(
          snap.id,
          {
            decision_id: snap.pending.decision_id,
            decision: 'approve',
          },
          makeIdempotencyKey()
        );
      }

      setProjectRuns((prev) => [
        {
          id: activeSnap.id,
          message: rollbackLabel,
          answer: activeSnap.answer,
          status: activeSnap.status,
          version_id: activeSnap.version_id,
          created_at: activeSnap.created_at,
        },
        ...prev.filter((r) => r.id !== activeSnap.id),
      ]);
      attachRunSSE(activeSnap);
      setActiveTab(designToSubmit.simulation ? 'sim' : 'preview');
      showToast(`已回退至 v${versionNumber} 并重新生成工程产物`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '版本回退失败');
    } finally {
      setRollingBackVersionId(null);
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

  const handleOpenArtifactLocally = async (art: ArtifactItem) => {
    try {
      await openArtifactLocally(art.id);
      showToast(`已调用本机默认软件打开 ${art.name}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '本机打开失败');
    }
  };

  const handleChipTypeChange = (ct: ChipType) => {
    if (ct === 'blocks') {
      setFormDesign((prev) => {
        const nextDesign: Design = {
          ...DEFAULT_BLOCKS_DESIGN,
          geometry: {
            ...DEFAULT_BLOCKS_DESIGN.geometry,
            channel_height: prev.geometry.channel_height || 200,
            fillet_radius_um: prev.geometry.fillet_radius_um ?? null,
            elements:
              prev.geometry.elements && prev.geometry.elements.length > 0
                ? prev.geometry.elements
                : DEFAULT_BLOCKS_DESIGN.geometry.elements,
            pattern: prev.geometry.pattern ?? null,
          },
          simulation: prev.simulation
            ? {
                physics: 'laminar_flow',
                study_type: 'stationary',
                dimension: prev.simulation.dimension || '2D',
                density_kg_m3: prev.simulation.density_kg_m3,
                dynamic_viscosity_pa_s: prev.simulation.dynamic_viscosity_pa_s,
                inlet_flow_ul_min: prev.simulation.inlet_flow_ul_min,
                outlet_pressure_pa: prev.simulation.outlet_pressure_pa,
                ...(prev.simulation.mesh_level != null ? { mesh_level: prev.simulation.mesh_level } : {}),
              }
            : null,
        };
        return {
          ...nextDesign,
          simulation: sanitizeSimulationForDesign(nextDesign),
        };
      });
      return;
    }
    if (ct === 'modular') {
      setFormDesign((prev) => {
        const nextDesign: Design = {
          ...DEFAULT_MODULAR_DESIGN,
          geometry: {
            ...DEFAULT_MODULAR_DESIGN.geometry,
            channel_height: prev.geometry.channel_height || 50,
            fillet_radius_um: prev.geometry.fillet_radius_um ?? null,
            inlet_port_diameter:
              prev.geometry.inlet_port_diameter ?? DEFAULT_MODULAR_DESIGN.geometry.inlet_port_diameter,
            outlet_port_diameter:
              prev.geometry.outlet_port_diameter ?? DEFAULT_MODULAR_DESIGN.geometry.outlet_port_diameter,
            segments:
              prev.geometry.segments && prev.geometry.segments.length > 0
                ? prev.geometry.segments
                : DEFAULT_MODULAR_DESIGN.geometry.segments,
            elements: null,
            pattern: null,
          },
          simulation: prev.simulation
            ? {
                physics: 'laminar_flow',
                study_type: 'stationary',
                dimension: prev.simulation.dimension || '2D',
                density_kg_m3: prev.simulation.density_kg_m3,
                dynamic_viscosity_pa_s: prev.simulation.dynamic_viscosity_pa_s,
                inlet_flow_ul_min: prev.simulation.inlet_flow_ul_min,
                outlet_pressure_pa: prev.simulation.outlet_pressure_pa,
              }
            : null,
        };
        return {
          ...nextDesign,
          simulation: sanitizeSimulationForDesign(nextDesign),
        };
      });
      return;
    }
    setFormDesign((prev) => {
      const nextDesign: Design = {
        ...prev,
        chip_type: ct,
        geometry: {
          ...prev.geometry,
          continuous_channel_width: prev.geometry.continuous_channel_width || 100,
          continuous_channel_length: prev.geometry.continuous_channel_length || 1000,
          outlet_width:
            ct === 'straight'
              ? prev.geometry.continuous_channel_width || 100
              : prev.geometry.outlet_width || 150,
          outlet_length: prev.geometry.outlet_length || 1000,
          dispersed_channel_width:
            ct === 'straight' ? null : prev.geometry.dispersed_channel_width || 100,
          dispersed_channel_length:
            ct === 'straight' ? null : prev.geometry.dispersed_channel_length || 800,
          dispersed_inlet_port_diameter:
            ct === 'straight' ? null : prev.geometry.dispersed_inlet_port_diameter ?? null,
          branch_angle_deg: ct === 'T_junction' ? prev.geometry.branch_angle_deg ?? null : null,
          segments: null,
          elements: null,
          pattern: null,
        },
        simulation: prev.simulation
          ? {
              physics: 'laminar_flow',
              study_type: 'stationary',
              dimension: prev.simulation.dimension || '2D',
              density_kg_m3: prev.simulation.density_kg_m3,
              dynamic_viscosity_pa_s: prev.simulation.dynamic_viscosity_pa_s,
              inlet_flow_ul_min:
                ct === 'straight'
                  ? [prev.simulation.inlet_flow_ul_min[0] || 2]
                  : [
                      prev.simulation.inlet_flow_ul_min[0] || 2,
                      prev.simulation.inlet_flow_ul_min[1] || 4,
                    ],
              outlet_pressure_pa: prev.simulation.outlet_pressure_pa,
            }
          : null,
      };
      return {
        ...nextDesign,
        simulation: sanitizeSimulationForDesign(nextDesign),
      };
    });
  };

  const updateModularSegments = (updater: (prev: ModularSegment[]) => ModularSegment[]) => {
    setFormDesign((prev) => {
      const current =
        prev.geometry.segments && prev.geometry.segments.length > 0
          ? prev.geometry.segments
          : DEFAULT_MODULAR_DESIGN.geometry.segments!;
      return {
        ...prev,
        chip_type: 'modular',
        geometry: {
          ...prev.geometry,
          segments: updater(current),
        },
      };
    });
  };

  const renderPortDiametersEditor = () => {
    const g = formDesign.geometry;
    const portsSummary = countDesignPorts(formDesign);
    const segs =
      formDesign.chip_type === 'modular' && g.segments && g.segments.length > 0
        ? g.segments
        : [];
    const firstSeg = segs[0];
    const lastSeg = segs[segs.length - 1];

    const firstWidth =
      formDesign.chip_type === 'modular'
        ? firstSeg?.kind === 'taper'
          ? firstSeg.width_start ?? 100
          : firstSeg?.width ?? 100
        : g.continuous_channel_width || 100;
    const dispWidth = g.dispersed_channel_width ?? 100;
    const lastWidth =
      formDesign.chip_type === 'modular'
        ? lastSeg?.kind === 'taper'
          ? lastSeg.width_end ?? 100
          : lastSeg?.width ?? 100
        : g.outlet_width || 100;

    const inletTooSmall =
      g.inlet_port_diameter != null && g.inlet_port_diameter < firstWidth;
    const dispTooSmall =
      (formDesign.chip_type === 'T_junction' || formDesign.chip_type === 'Y_junction') &&
      g.dispersed_inlet_port_diameter != null &&
      g.dispersed_inlet_port_diameter < dispWidth;
    const outletTooSmall =
      g.outlet_port_diameter != null && g.outlet_port_diameter < lastWidth;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="form-group-title" style={{ marginBottom: 0 }}>
          <span>出入口圆形储液池（写入 DXF）</span>
          <span className="badge mono">
            {portsSummary.inlets} 入口 · {portsSummary.outlets} 出口
          </span>
        </div>

        <div className="manual-grid">
          <div className="form-field">
            <label>
              {formDesign.chip_type === 'T_junction'
                ? '连续相入口圆直径'
                : formDesign.chip_type === 'modular'
                ? '主入口圆直径（侧路默认）'
                : '入口 1 圆直径'}
            </label>
            <label className="input">
              <input
                type="number"
                min={1}
                placeholder="留空不导出圆"
                value={g.inlet_port_diameter ?? ''}
                onChange={(e) => {
                  const val = parseOptionalNumber(e.target.value);
                  setFormDesign((prev) => ({
                    ...prev,
                    geometry: { ...prev.geometry, inlet_port_diameter: val },
                  }));
                }}
              />
              <span className="unit">μm</span>
            </label>
          </div>

          {(formDesign.chip_type === 'T_junction' || formDesign.chip_type === 'Y_junction') && (
            <div className="form-field">
              <label>
                {formDesign.chip_type === 'T_junction' ? '分散相入口圆直径' : '入口 2 圆直径'}
              </label>
              <label className="input">
                <input
                  type="number"
                  min={1}
                  placeholder="留空同入口 1"
                  value={g.dispersed_inlet_port_diameter ?? ''}
                  onChange={(e) => {
                    const val = parseOptionalNumber(e.target.value);
                    setFormDesign((prev) => ({
                      ...prev,
                      geometry: { ...prev.geometry, dispersed_inlet_port_diameter: val },
                    }));
                  }}
                />
                <span className="unit">μm</span>
              </label>
            </div>
          )}

          <div className="form-field">
            <label>出口圆直径</label>
            <label className="input">
              <input
                type="number"
                min={1}
                placeholder="留空不导出圆"
                value={g.outlet_port_diameter ?? ''}
                onChange={(e) => {
                  const val = parseOptionalNumber(e.target.value);
                  setFormDesign((prev) => ({
                    ...prev,
                    geometry: { ...prev.geometry, outlet_port_diameter: val },
                  }));
                }}
              />
              <span className="unit">μm</span>
            </label>
          </div>
        </div>

        {(inletTooSmall || dispTooSmall || outletTooSmall) ? (
          <div style={{ fontSize: 11, color: 'var(--danger, #ef4444)' }}>
            圆孔直径必须 ≥ 所连接通道宽度（当前：入口 ≥ {firstWidth} μm
            {formDesign.chip_type === 'T_junction' || formDesign.chip_type === 'Y_junction'
              ? `，入口 2 ≥ ${dispWidth} μm`
              : ''}
            ，出口 ≥ {lastWidth} μm）。
          </div>
        ) : (
          <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
            {formDesign.chip_type === 'modular'
              ? '填写后将与通道布尔合并为单一闭合 DXF 轮廓；需增加更多入口请添加下方「侧向入口」段，各支路可单独覆写圆孔直径。'
              : '填写后将与通道布尔合并为单一闭合 DXF 轮廓（带精准缺口）；留空则仅保留纯通道轮廓。'}
          </div>
        )}
      </div>
    );
  };

  const renderModularSegmentsEditor = () => {
    const segs =
      formDesign.geometry.segments && formDesign.geometry.segments.length > 0
        ? formDesign.geometry.segments
        : DEFAULT_MODULAR_DESIGN.geometry.segments!;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="form-group-title" style={{ marginBottom: 0 }}>
          <span>分段流道序列 ({segs.length} / 30)</span>
          <span className="mono">支持圆弧 · 曲线蛇形 · 多侧路入口</span>
        </div>

        {segs.map((seg, idx) => {
          const kind = (seg.kind || seg.type || 'straight') as SegmentKind;

          const arcDegAbs = Math.abs(seg.angle_deg ?? 0);
          const arcLen = seg.length ?? 0;
          const arcRadius =
            kind === 'arc' && arcDegAbs >= 1 && arcLen > 0
              ? (180 * arcLen) / (Math.PI * arcDegAbs)
              : null;
          const arcMinRadius = kind === 'arc' ? 0.6 * (seg.width ?? 100) : 0;
          const arcTooTight = arcRadius !== null && arcRadius < arcMinRadius;

          const serpW = seg.width ?? 100;
          const serpInvalid =
            kind === 'serpentine' &&
            ((seg.pitch ?? 0) < 2.5 * serpW || (seg.amplitude ?? 0) < 1.5 * serpW);

          const sideW = seg.width ?? 100;
          const sidePortTooSmall =
            kind === 'side_inlet' &&
            ((seg.side === 'both' &&
              ((seg.top_port_diameter != null && seg.top_port_diameter < sideW) ||
                (seg.bottom_port_diameter != null && seg.bottom_port_diameter < sideW))) ||
              (seg.side !== 'both' &&
                seg.port_diameter != null &&
                seg.port_diameter < sideW));

          return (
            <div
              key={idx}
              className="card"
              style={{
                padding: 10,
                background: 'var(--surface-2)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span className="badge mono">#{idx + 1}</span>
                <label className="input" style={{ flex: 1 }}>
                  <select
                    value={kind}
                    onChange={(e) => {
                      const nextKind = e.target.value as SegmentKind;
                      updateModularSegments((list) =>
                        list.map((item, i) => (i === idx ? createDefaultSegment(nextKind) : item))
                      );
                    }}
                  >
                    <option value="straight">直通道 (straight)</option>
                    <option value="arc">圆弧通道 (arc)</option>
                    <option value="serpentine">蛇形通道 (serpentine)</option>
                    <option value="taper">渐缩/渐扩段 (taper)</option>
                    <option value="side_inlet">侧向入口 (side_inlet)</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-sm"
                  title="删除此段"
                  disabled={segs.length <= 1}
                  onClick={() =>
                    updateModularSegments((list) => list.filter((_, i) => i !== idx))
                  }
                >
                  <Trash2 className="icon icon-sm" />
                </button>
              </div>

              {kind === 'straight' && (
                <div className="manual-grid">
                  <div className="form-field">
                    <label>长度</label>
                    <label className="input">
                      <input
                        type="number"
                        value={seg.length ?? ''}
                        onChange={(e) => {
                          const v = e.target.value === '' ? undefined : Number(e.target.value);
                          updateModularSegments((list) =>
                            list.map((it, i) =>
                              i === idx ? { ...it, kind: 'straight', length: v } : it
                            )
                          );
                        }}
                      />
                      <span className="unit">μm</span>
                    </label>
                  </div>
                  <div className="form-field">
                    <label>宽度</label>
                    <label className="input">
                      <input
                        type="number"
                        value={seg.width ?? ''}
                        onChange={(e) => {
                          const v = e.target.value === '' ? undefined : Number(e.target.value);
                          updateModularSegments((list) =>
                            list.map((it, i) =>
                              i === idx ? { ...it, kind: 'straight', width: v } : it
                            )
                          );
                        }}
                      />
                      <span className="unit">μm</span>
                    </label>
                  </div>
                </div>
              )}

              {kind === 'taper' && (
                <div className="manual-grid">
                  <div className="form-field">
                    <label>长度</label>
                    <label className="input">
                      <input
                        type="number"
                        value={seg.length ?? ''}
                        onChange={(e) => {
                          const v = e.target.value === '' ? undefined : Number(e.target.value);
                          updateModularSegments((list) =>
                            list.map((it, i) =>
                              i === idx ? { ...it, kind: 'taper', length: v } : it
                            )
                          );
                        }}
                      />
                      <span className="unit">μm</span>
                    </label>
                  </div>
                  <div className="form-field">
                    <label>起始宽度</label>
                    <label className="input">
                      <input
                        type="number"
                        value={seg.width_start ?? ''}
                        onChange={(e) => {
                          const v = e.target.value === '' ? undefined : Number(e.target.value);
                          updateModularSegments((list) =>
                            list.map((it, i) =>
                              i === idx ? { ...it, kind: 'taper', width_start: v } : it
                            )
                          );
                        }}
                      />
                      <span className="unit">μm</span>
                    </label>
                  </div>
                  <div className="form-field">
                    <label>末端宽度</label>
                    <label className="input">
                      <input
                        type="number"
                        value={seg.width_end ?? ''}
                        onChange={(e) => {
                          const v = e.target.value === '' ? undefined : Number(e.target.value);
                          updateModularSegments((list) =>
                            list.map((it, i) =>
                              i === idx ? { ...it, kind: 'taper', width_end: v } : it
                            )
                          );
                        }}
                      />
                      <span className="unit">μm</span>
                    </label>
                  </div>
                </div>
              )}

              {kind === 'arc' && (
                <>
                  <div className="manual-grid">
                    <div className="form-field">
                      <label>中心线弧长</label>
                      <label className="input">
                        <input
                          type="number"
                          value={seg.length ?? ''}
                          onChange={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx ? { ...it, kind: 'arc', length: v } : it
                              )
                            );
                          }}
                        />
                        <span className="unit">μm</span>
                      </label>
                    </div>
                    <div className="form-field">
                      <label>通道宽度</label>
                      <label className="input">
                        <input
                          type="number"
                          value={seg.width ?? ''}
                          onChange={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx ? { ...it, kind: 'arc', width: v } : it
                              )
                            );
                          }}
                        />
                        <span className="unit">μm</span>
                      </label>
                    </div>
                    <div className="form-field">
                      <label>转角（+左转 / -右转）</label>
                      <label className="input">
                        <input
                          type="number"
                          min={-270}
                          max={270}
                          step={5}
                          value={seg.angle_deg ?? ''}
                          onChange={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx ? { ...it, kind: 'arc', angle_deg: v } : it
                              )
                            );
                          }}
                        />
                        <span className="unit">°</span>
                      </label>
                    </div>
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      color: arcTooTight ? 'var(--danger, #ef4444)' : 'var(--text-3)',
                    }}
                  >
                    {arcRadius !== null
                      ? arcTooTight
                        ? `曲率半径 R ≈ ${arcRadius.toFixed(1)} μm 过小（需 ≥ ${arcMinRadius.toFixed(1)} μm），请增大弧长或减小转角`
                        : `当前曲率半径 R ≈ ${arcRadius.toFixed(1)} μm（满足防自交约束）`
                      : '请输入非零转角（±1° ~ ±270°）和正弧长'}
                  </div>
                </>
              )}

              {kind === 'serpentine' && (
                <>
                  <div className="manual-grid">
                    <div className="form-field">
                      <label>拐角样式</label>
                      <label className="input">
                        <select
                          value={seg.corner_style || 'square'}
                          onChange={(e) => {
                            const style = e.target.value as 'square' | 'rounded';
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx
                                  ? { ...it, kind: 'serpentine', corner_style: style }
                                  : it
                              )
                            );
                          }}
                        >
                          <option value="rounded">平滑圆弧 (rounded)</option>
                          <option value="square">直角方角 (square)</option>
                        </select>
                      </label>
                    </div>
                    <div className="form-field">
                      <label>通道宽度</label>
                      <label className="input">
                        <input
                          type="number"
                          value={seg.width ?? ''}
                          onChange={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx ? { ...it, kind: 'serpentine', width: v } : it
                              )
                            );
                          }}
                        />
                        <span className="unit">μm</span>
                      </label>
                    </div>
                    <div className="form-field">
                      <label>周期数</label>
                      <label className="input">
                        <input
                          type="number"
                          min={1}
                          max={30}
                          value={seg.cycles ?? ''}
                          onChange={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx ? { ...it, kind: 'serpentine', cycles: v } : it
                              )
                            );
                          }}
                        />
                        <span className="unit">次</span>
                      </label>
                    </div>
                    <div className="form-field">
                      <label>振幅 (≥1.5W)</label>
                      <label className="input">
                        <input
                          type="number"
                          value={seg.amplitude ?? ''}
                          onChange={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx ? { ...it, kind: 'serpentine', amplitude: v } : it
                              )
                            );
                          }}
                        />
                        <span className="unit">μm</span>
                      </label>
                    </div>
                    <div className="form-field">
                      <label>节距 (≥2.5W)</label>
                      <label className="input">
                        <input
                          type="number"
                          value={seg.pitch ?? ''}
                          onChange={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx ? { ...it, kind: 'serpentine', pitch: v } : it
                              )
                            );
                          }}
                        />
                        <span className="unit">μm</span>
                      </label>
                    </div>
                  </div>
                  {serpInvalid && (
                    <div style={{ fontSize: 11, color: 'var(--danger, #ef4444)' }}>
                      需满足节距 ≥ {(2.5 * serpW).toFixed(0)} μm 且振幅 ≥ {(1.5 * serpW).toFixed(0)} μm
                    </div>
                  )}
                </>
              )}

              {kind === 'side_inlet' && (
                <>
                  <div className="manual-grid">
                    <div className="form-field">
                      <label>侧路方向（决定新增入口数）</label>
                      <label className="input">
                        <select
                          value={seg.side || 'top'}
                          onChange={(e) => {
                            const side = e.target.value as 'top' | 'bottom' | 'both';
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx
                                  ? {
                                      ...it,
                                      kind: 'side_inlet',
                                      side,
                                      top_port_diameter:
                                        side === 'both'
                                          ? it.top_port_diameter ?? it.port_diameter ?? null
                                          : null,
                                      bottom_port_diameter:
                                        side === 'both'
                                          ? it.bottom_port_diameter ?? it.port_diameter ?? null
                                          : null,
                                      port_diameter:
                                        side === 'both'
                                          ? null
                                          : it.port_diameter ??
                                            (side === 'top'
                                              ? it.top_port_diameter
                                              : it.bottom_port_diameter) ??
                                            null,
                                    }
                                  : it
                              )
                            );
                          }}
                        >
                          <option value="top">上方 · +1 入口 (top)</option>
                          <option value="bottom">下方 · +1 入口 (bottom)</option>
                          <option value="both">上下双侧 · +2 入口 (both)</option>
                        </select>
                      </label>
                    </div>
                    <div className="form-field">
                      <label>支路宽度</label>
                      <label className="input">
                        <input
                          type="number"
                          value={seg.width ?? ''}
                          onChange={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx ? { ...it, kind: 'side_inlet', width: v } : it
                              )
                            );
                          }}
                        />
                        <span className="unit">μm</span>
                      </label>
                    </div>
                    <div className="form-field">
                      <label>支路长度</label>
                      <label className="input">
                        <input
                          type="number"
                          value={seg.branch_length ?? ''}
                          onChange={(e) => {
                            const v = e.target.value === '' ? undefined : Number(e.target.value);
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx ? { ...it, kind: 'side_inlet', branch_length: v } : it
                              )
                            );
                          }}
                        />
                        <span className="unit">μm</span>
                      </label>
                    </div>
                    <div className="form-field">
                      <label>汇流夹角 (30°~150°)</label>
                      <label className="input">
                        <input
                          type="number"
                          min={30}
                          max={150}
                          step={5}
                          placeholder="90"
                          value={seg.branch_angle_deg ?? ''}
                          onChange={(e) => {
                            const v = parseOptionalNumber(e.target.value);
                            updateModularSegments((list) =>
                              list.map((it, i) =>
                                i === idx ? { ...it, kind: 'side_inlet', branch_angle_deg: v } : it
                              )
                            );
                          }}
                        />
                        <span className="unit">°</span>
                      </label>
                    </div>

                    {seg.side === 'both' ? (
                      <>
                        <div className="form-field">
                          <label>上方入口圆直径</label>
                          <label className="input">
                            <input
                              type="number"
                              min={1}
                              placeholder="留空同主入口"
                              value={seg.top_port_diameter ?? ''}
                              onChange={(e) => {
                                const v = parseOptionalNumber(e.target.value);
                                updateModularSegments((list) =>
                                  list.map((it, i) =>
                                    i === idx
                                      ? { ...it, kind: 'side_inlet', top_port_diameter: v }
                                      : it
                                  )
                                );
                              }}
                            />
                            <span className="unit">μm</span>
                          </label>
                        </div>
                        <div className="form-field">
                          <label>下方入口圆直径</label>
                          <label className="input">
                            <input
                              type="number"
                              min={1}
                              placeholder="留空同主入口"
                              value={seg.bottom_port_diameter ?? ''}
                              onChange={(e) => {
                                const v = parseOptionalNumber(e.target.value);
                                updateModularSegments((list) =>
                                  list.map((it, i) =>
                                    i === idx
                                      ? { ...it, kind: 'side_inlet', bottom_port_diameter: v }
                                      : it
                                  )
                                );
                              }}
                            />
                            <span className="unit">μm</span>
                          </label>
                        </div>
                      </>
                    ) : (
                      <div className="form-field">
                        <label>支路入口圆直径</label>
                        <label className="input">
                          <input
                            type="number"
                            min={1}
                            placeholder="留空同主入口"
                            value={seg.port_diameter ?? ''}
                            onChange={(e) => {
                              const v = parseOptionalNumber(e.target.value);
                              updateModularSegments((list) =>
                                list.map((it, i) =>
                                  i === idx ? { ...it, kind: 'side_inlet', port_diameter: v } : it
                                )
                              );
                            }}
                          />
                          <span className="unit">μm</span>
                        </label>
                      </div>
                    )}
                  </div>
                  {sidePortTooSmall ? (
                    <div style={{ fontSize: 11, color: 'var(--danger, #ef4444)' }}>
                      支路圆孔直径必须 ≥ 支路宽度 ({sideW} μm)
                    </div>
                  ) : (
                    <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      夹角 90° 为正交垂直；&gt;90°（如 120°）向上游倾斜，适合鞘流聚焦。
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {(
            [
              ['straight', '+ 直通道'],
              ['arc', '+ 圆弧'],
              ['serpentine', '+ 曲线蛇形'],
              ['taper', '+ 渐缩/扩'],
              ['side_inlet', '+ 侧向入口'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={segs.length >= 30}
              onClick={() => updateModularSegments((list) => [...list, createDefaultSegment(k)])}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    );
  };

  const renderBlocksEditor = () => {
    const els =
      formDesign.geometry.elements && formDesign.geometry.elements.length > 0
        ? formDesign.geometry.elements
        : DEFAULT_BLOCKS_DESIGN.geometry.elements!;
    const pat = formDesign.geometry.pattern;
    const patEnabled = Boolean(pat);

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="form-group-title" style={{ marginBottom: 0 }}>
          <span>通用几何积木 ({els.length} 个元素)</span>
          <span className="badge mono">{countBlocksPorts(formDesign)} 开放端口</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {els.map((el, idx) => {
            const { name, detail } = formatBlockElement(el);
            return (
              <div
                key={idx}
                className="card"
                style={{
                  padding: '8px 10px',
                  background: 'var(--surface-2)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600 }}>
                  <span className="badge mono">#{idx + 1}</span>
                  <span>{name}</span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{detail}</div>
              </div>
            );
          })}
        </div>

        <div className="form-group-title" style={{ marginBottom: 0, marginTop: 4 }}>
          <span>整组阵列复制 (pattern)</span>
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
              checked={patEnabled}
              onChange={(e) => {
                const enabled = e.target.checked;
                setFormDesign((prev) => ({
                  ...prev,
                  chip_type: 'blocks',
                  geometry: {
                    ...prev.geometry,
                    pattern: enabled
                      ? prev.geometry.pattern || { count_x: 1, count_y: 2, pitch_x: 9000, pitch_y: 18000 }
                      : null,
                  },
                }));
              }}
            />
            启用多组并行阵列
          </label>
        </div>

        {patEnabled && pat && (
          <div className="manual-grid">
            <div className="form-field">
              <label>X 方向组数</label>
              <label className="input">
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={pat.count_x ?? 1}
                  onChange={(e) => {
                    const v = Math.max(1, Number(e.target.value) || 1);
                    setFormDesign((prev) => ({
                      ...prev,
                      geometry: {
                        ...prev.geometry,
                        pattern: { ...(prev.geometry.pattern || {}), count_x: v },
                      },
                    }));
                  }}
                />
                <span className="unit">列</span>
              </label>
            </div>
            <div className="form-field">
              <label>Y 方向组数</label>
              <label className="input">
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={pat.count_y ?? 1}
                  onChange={(e) => {
                    const v = Math.max(1, Number(e.target.value) || 1);
                    setFormDesign((prev) => ({
                      ...prev,
                      geometry: {
                        ...prev.geometry,
                        pattern: { ...(prev.geometry.pattern || {}), count_y: v },
                      },
                    }));
                  }}
                />
                <span className="unit">排</span>
              </label>
            </div>
            <div className="form-field">
              <label>X 步距</label>
              <label className="input">
                <input
                  type="number"
                  min={1}
                  value={pat.pitch_x ?? 9000}
                  onChange={(e) => {
                    const v = Number(e.target.value) || 9000;
                    setFormDesign((prev) => ({
                      ...prev,
                      geometry: {
                        ...prev.geometry,
                        pattern: { ...(prev.geometry.pattern || {}), pitch_x: v },
                      },
                    }));
                  }}
                />
                <span className="unit">μm</span>
              </label>
            </div>
            <div className="form-field">
              <label>Y 步距</label>
              <label className="input">
                <input
                  type="number"
                  min={1}
                  value={pat.pitch_y ?? 18000}
                  onChange={(e) => {
                    const v = Number(e.target.value) || 18000;
                    setFormDesign((prev) => ({
                      ...prev,
                      geometry: {
                        ...prev.geometry,
                        pattern: { ...(prev.geometry.pattern || {}), pitch_y: v },
                      },
                    }));
                  }}
                />
                <span className="unit">μm</span>
              </label>
            </div>
          </div>
        )}

        <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
          复杂多孔/汇流拓扑建议直接在左侧对话框描述修改；此处可直接调整通道高度与整组阵列排布。
        </div>
      </div>
    );
  };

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
          return { index: 5, hasError: false };
        case 'cancelled':
          return { index: liveRun.version_id ? 2 : 0, hasError: false };
        case 'failed':
          return { index: liveRun.version_id ? 3 : 0, hasError: true };
      }
    }
    return { index: 0, hasError: false };
  };

  const pipelineState = computePipelineStage();

  const hasServerPreview = Boolean(serverPreview);
  const previewDesign: Design =
    liveRun?.status === 'awaiting_confirmation'
      ? liveRun.pending?.parameters || formDesign
      : formDesign;
  const activePreviewData: PreviewData =
    serverPreview ||
    (previewDesign.chip_type === 'blocks'
      ? liveRun?.pending?.preview || { unit: 'um', outline: [], outlines: [], ports: [] }
      : computeClientPreview(previewDesign));

  const isLiveMode = Boolean(liveRun);
  const liveSimStatus = liveJob?.output?.simulation_status;
  const liveRunVersion = liveRun?.version_id
    ? projectVersions.find((v) => v.id === liveRun.version_id)
    : undefined;
  const activeRunDesign = liveRun?.pending?.parameters || liveRunVersion?.parameters || null;
  const isSimStageActive =
    liveJob?.stage === 'submit_simulation' ||
    liveTools.some((t) => t.tool === 'submit_simulation');
  const hasActiveRunSim =
    isSimStageActive ||
    (liveSimStatus != null && liveSimStatus !== 'not_requested') ||
    Boolean(activeRunDesign?.simulation);
  const isEngineeringBusy = actionBusy || liveRun?.status === 'engineering';
  const simConverged = isLiveMode
    ? liveSimStatus === 'succeeded' && liveJob?.output?.result?.converged === true
    : false;
  const simStatusText = isLiveMode
    ? liveRun?.status === 'cancelled'
      ? '任务已手动停止'
      : liveSimStatus === 'not_requested' || (!hasActiveRunSim && liveRun?.status === 'completed')
      ? '仅生成 CAD（未启用仿真）'
      : liveSimStatus === 'unavailable' || liveJob?.error === 'SOLVER_NOT_CONFIGURED'
      ? '求解器未配置 (SOLVER_NOT_CONFIGURED) · 不显示模拟数值'
      : liveSimStatus === 'failed'
      ? liveJob?.output?.analysis
        ? `求解失败 (${liveJob?.error || 'SOLVER_FAILED'}) · 请查看左侧 AI 排障诊断与建议`
        : `求解失败 (${liveJob?.error || 'SOLVER_FAILED'})`
      : liveRun?.status === 'engineering'
      ? isSimStageActive
        ? '仿真运行中…'
        : '正在生成 CAD 几何…'
      : '尚未完成求解验证'
    : '尚未运行仿真';

  const liveMetrics = liveJob?.output?.result?.metrics;
  const displayMaxVelMmS = liveMetrics ? Number((liveMetrics.max_velocity_m_s * 1000).toFixed(2)) : 0;
  const displayPressureDropPa = liveMetrics ? Number(liveMetrics.pressure_drop_pa.toFixed(1)) : 0;
  const displayMassErrPct = liveMetrics ? Number((liveMetrics.mass_balance_error_fraction * 100).toFixed(3)) : 0;
  const hasDesign = Boolean(liveRun?.version_id || projectVersions.length || serverPreview);
  const activeVersionId = selectedVersionId || liveRun?.version_id || projectVersions[0]?.id || null;
  const versionLabel = formatVerBadge(activeVersionId);
  const cadArtifacts = liveArtifacts.filter((art) => isCadArtifact(art.name));
  const comsolArtifacts = liveArtifacts.filter((art) => isComsolArtifact(art.name));
  const filteredArtifacts = [...cadArtifacts, ...comsolArtifacts];
  const formInletCount = Math.max(1, Math.min(16, countDesignPorts(formDesign).inlets));

  if (sitePage === 'portal') {
    return (
      <Theme theme={neutralTheme} mode={theme}>
        <PortalShell
          activeTab={portalTab}
          selectedCaseId={selectedShowcaseCaseId}
          darkMode={theme === 'dark'}
          onToggleTheme={() =>
            updateAppearance({ colorScheme: theme === 'dark' ? 'light' : 'dark' })
          }
          onChangeTab={(tab) => navigateToPortal(tab, tab === 'cases' ? selectedShowcaseCaseId : null)}
          onSelectCase={(caseId) => navigateToPortal('cases', caseId)}
          onOpenWorkbench={(initialDesign) => {
            setSitePage('workbench');
            if (window.location.hash !== '#/workbench') {
              window.location.hash = '#/workbench';
            }
            if (initialDesign) {
              setFormDesign(initialDesign.design);
              void handleStartDesignRun(initialDesign.design);
            }
          }}
        />
      </Theme>
    );
  }

  return (
    <Theme theme={neutralTheme} mode={theme}>
    <div className={`app ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      {mobileSidebarOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileSidebarOpen(false)}
        />
      )}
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
            className="nav-item"
            onClick={() => {
              setMobileSidebarOpen(false);
              navigateToPortal('overview');
            }}
          >
            <Home className="icon" />
            返回首页
          </button>
          <button
            type="button"
            className={`nav-item ${view === 'dashboard' ? 'active' : ''}`}
            onClick={() => {
              setMobileSidebarOpen(false);
              setView('dashboard');
            }}
          >
            <BarChart3 className="icon" />
            数据看板
          </button>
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
            <span className="count">{5 + STANDARD_CHIP_TEMPLATES.length}</span>
          </button>
        </nav>

        <div className="section-label">
          <span>{projects.length > 0 ? '项目列表' : '最近'}</span>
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
            className={`sidebar-settings-btn ${showSettingsModal ? 'active' : ''}`}
            onClick={() => {
              setMobileSidebarOpen(false);
              openSettings('appearance');
              void refreshModelConfigs();
            }}
          >
            <Settings className="icon" />
            <span>设置</span>
          </button>
        </div>
      </aside>

      <main className="main">
        <header className={`topbar ${view === 'workspace' || view === 'dashboard' ? 'bordered' : ''}`}>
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

          {view === 'dashboard' && (
            <div className="crumbs">
              <span className="crumbs-prefix">工作台</span>
              <span className="sep crumbs-prefix">/</span>
              <strong>数据看板</strong>
            </div>
          )}

          {view === 'workspace' && (
            <div className="crumbs">
              <span className="crumbs-prefix">我的项目</span>
              <span className="sep crumbs-prefix">/</span>
              <strong>{activeProjectName}</strong>
              <Badge
                variant={activeVersionId ? 'info' : 'neutral'}
                label={activeVersionId ? formatVerBadge(activeVersionId) : '尚未生成版本'}
                className="crumbs-ver ml-1.5"
              />
            </div>
          )}

          {view === 'workspace' && (
            <PipelineStepper
              activeStageIndex={pipelineState.index}
              hasError={pipelineState.hasError}
            />
          )}

          <div className="topbar-right">
            {localMode && <Badge variant="success" label="本地 Agent" />}
            <Button
              variant="ghost"
              size="sm"
              icon={<Home className="h-3.5 w-3.5" />}
              label="返回首页"
              onClick={() => navigateToPortal('overview')}
            />
            {view === 'workspace' && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Download className="h-3.5 w-3.5" />}
                  label="导出报告"
                  isDisabled={!liveArtifacts.some((art) => art.name === 'report.md')}
                  onClick={() => {
                    const report = liveArtifacts.find((art) => art.name === 'report.md');
                    if (report) void handleDownloadArtifact(report);
                  }}
                />
                <IconButton
                  variant="ghost"
                  size="sm"
                  label="显示/隐藏产物面板"
                  icon={<PanelRight className="h-4 w-4" />}
                  className="desktop-panel-toggle"
                  onClick={() => setPanelHidden((h) => !h)}
                />
              </>
            )}
          </div>
        </header>

        {apiHealthy === false ? (
          <LocalAgentGuide
            probing={probingLocalAgent}
            onRetryConnect={(url) => void probeBackend(url)}
            onGoCases={() => navigateToPortal('cases')}
            onGoCad={() => navigateToPortal('cad')}
          />
        ) : view === 'dashboard' ? (
          <DashboardPage
            projects={projects}
            onOpenProject={(projId) => {
              const target = projects.find((p) => p.id === projId);
              if (target) {
                void handleSelectProject(target);
              } else {
                setView('workspace');
              }
            }}
            onStartNewDesign={() => void startNewDesign()}
          />
        ) : view === 'home' ? (
          <section className="home">
            <div className="home-inner fade-in">
              <div className="home-eyebrow">
                <Badge variant="info" label="FlowChip Studio" />
                <span>{capabilities?.solver_configured ? 'CAD + COMSOL 求解器已就绪' : 'AI 驱动微流控 CAD 工作台'}</span>
                {capabilities && !capabilities.model_configured && (
                  <button
                    type="button"
                    className="cursor-pointer border-0 bg-transparent p-0"
                    onClick={() => {
                      setSettingsTab('models');
                      setShowSettingsModal(true);
                    }}
                    title="点击前往配置大模型 API"
                  >
                    <Badge variant="warning" label="LLM 未配置 · 点击接入" />
                  </button>
                )}
                {capabilities?.solver_configured &&
                  capabilities.solver_mode === 'relay' &&
                  (capabilities.compute_nodes_online ?? 0) === 0 && (
                    <button
                      type="button"
                      className="cursor-pointer border-0 bg-transparent p-0"
                      onClick={() => openSettings('local')}
                      title="点击前往本地 Agent 与 COMSOL 设置"
                    >
                      <Badge variant="warning" label="COMSOL 算力离线 · 下载客户端" />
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
                onOpenModelSettings={() => {
                  setSettingsTab('models');
                  setShowSettingsModal(true);
                }}
                autoFocus
                placeholder="例如：设计一个 3 入口鞘流聚焦芯片，通道宽 100 μm、高 50 μm，主入口圆孔 500 μm，出口圆孔 800 μm…"
              />

              <div className="mt-5 grid w-full grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
                {[
                  {
                    title: 'T 型液滴发生器',
                    tag: 'T_junction',
                    prompt:
                      '设计一个 T 型液滴芯片，水相入口 100 μm，油相入口 100 μm，出口 150 μm，通道高度 50 μm',
                  },
                  {
                    title: 'Y 型微流控混合器',
                    tag: 'Y_junction',
                    prompt:
                      '设计一个 Y 型微流控混合器，双入口宽 80 μm，支路夹角 60 度，出口宽 120 μm，通道高度 50 μm',
                  },
                  {
                    title: '蛇形模块化芯片',
                    tag: 'modular',
                    prompt:
                      '设计一个模块化芯片：直通道入口接 4 周期蛇形混合通道，通道宽 100 μm，高度 50 μm',
                  },
                ].map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => void handleSendPrompt(item.prompt, true)}
                    className="group flex cursor-pointer flex-col gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-left transition-all hover:-translate-y-0.5 hover:border-[var(--border-strong)] hover:shadow-[var(--shadow-md)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-[var(--text)] group-hover:text-[var(--accent-text)]">
                        {item.title}
                      </span>
                      <span className="mono rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-3)]">
                        {item.tag}
                      </span>
                    </div>
                    <span className="line-clamp-2 text-[12px] leading-relaxed text-[var(--text-2)]">
                      {item.prompt}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </section>
        ) : (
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
              ref={workspaceRef}
              style={{ '--panel-w': `${panelWidthPct}%` } as React.CSSProperties}
              className={`workspace ${panelHidden ? 'panel-hidden' : ''} ${
                panelFullscreen ? 'panel-fullscreen' : ''
              } mobile-show-${mobilePane}`}
            >
            <FlowChipChatThread
              draftKey={activeProjectId ?? '__new_design__'}
              getDraft={getChatDraft}
              onDraftChange={setChatDraft}
              projectRuns={projectRuns}
              liveRun={liveRun}
              liveRunDesign={activeRunDesign}
              liveJob={liveJob}
              liveTools={liveTools}
              liveUserMessage={liveUserMessage}
              formDesign={formDesign}
              actionBusy={actionBusy}
              cancelling={cancelling}
              simConverged={Boolean(simConverged)}
              liveMetrics={liveMetrics}
              designToParamRows={designToParamRows}
              onSendPrompt={(text: string) => handleSendPrompt(text)}
              onCancelRun={handleCancelRun}
              onLiveDecision={handleLiveDecision}
              onEditParams={() => {
                setActiveTab('params');
                setMobilePane('panel');
              }}
              onOpenManualDesign={() => setShowManualModal(true)}
              modelConfigs={modelConfigs}
              selectedModelConfigId={selectedModelConfigId}
              onSelectModelConfig={setSelectedModelConfigId}
              onOpenModelSettings={() => {
                setSettingsTab('models');
                setShowSettingsModal(true);
                void refreshModelConfigs();
              }}
            />

            <div
              className={`workspace-resizer ${resizingWorkspace ? 'dragging' : ''}`}
              onMouseDown={startWorkspaceResize}
              title="拖动调整对话与工作台宽度"
            />

            <aside className="panel">
              <div className="panel-head">
                <TabList
                  value={activeTab}
                  onChange={(v) => {
                    const nextTab = v as 'preview' | 'sim' | 'params' | 'files' | 'versions';
                    setActiveTab(nextTab);
                    if (nextTab === 'sim') {
                      void refreshCapabilities(true);
                    }
                  }}
                  size="sm"
                  role="tablist"
                >
                  <Tab value="preview" label="芯片预览" />
                  <Tab value="sim" label="仿真结果" />
                  <Tab value="params" label="参数" />
                  <Tab
                    value="files"
                    label="文件"
                    endContent={
                      filteredArtifacts.length > 0 ? (
                        <Badge variant="info" label={filteredArtifacts.length} />
                      ) : undefined
                    }
                  />
                  <Tab
                    value="versions"
                    label="版本"
                    endContent={
                      projectVersions.length > 0 ? (
                        <Badge variant="neutral" label={projectVersions.length} />
                      ) : undefined
                    }
                  />
                </TabList>
                <div className="actions">
                  <div className="download-menu-wrap" ref={downloadMenuRef}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm download-trigger"
                      disabled={filteredArtifacts.length === 0}
                      title="下载 CAD 或 COMSOL 仿真文件"
                      onClick={() => setDownloadMenuOpen((open) => !open)}
                    >
                      <Download className="h-4 w-4" />
                      <ChevronDown className="h-3 w-3 opacity-70" />
                    </button>
                    {downloadMenuOpen && filteredArtifacts.length > 0 && (
                      <div className="download-menu">
                        {cadArtifacts.length > 0 && (
                          <div className="download-menu-group">
                            <div className="download-menu-title">CAD 几何文件</div>
                            {cadArtifacts.map((art) => (
                              <button
                                key={art.id}
                                type="button"
                                className="download-menu-item"
                                onClick={() => {
                                  setDownloadMenuOpen(false);
                                  void handleDownloadArtifact(art);
                                }}
                              >
                                <span className="download-menu-name">{formatArtifactLabel(art.name)}</span>
                                <span className="download-menu-ext">{art.name.split('.').pop()?.toUpperCase()}</span>
                              </button>
                            ))}
                          </div>
                        )}
                        {comsolArtifacts.length > 0 && (
                          <div className="download-menu-group">
                            <div className="download-menu-title">COMSOL 仿真文件</div>
                            {comsolArtifacts.map((art) => (
                              <button
                                key={art.id}
                                type="button"
                                className="download-menu-item"
                                onClick={() => {
                                  setDownloadMenuOpen(false);
                                  void handleDownloadArtifact(art);
                                }}
                              >
                                <span className="download-menu-name">{formatArtifactLabel(art.name)}</span>
                                <span className="download-menu-ext">{art.name.split('.').pop()?.toUpperCase()}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <IconButton
                    variant="ghost"
                    size="sm"
                    label={panelFullscreen ? '还原工作台' : '全屏展开工作台'}
                    icon={panelFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                    onClick={() => setPanelFullscreen((f) => !f)}
                  />
                </div>
              </div>

              <div className="panel-body">
                {activeTab === 'preview' && (
                  <div className="pane">
                    {projectSwitching ? (
                      <div className={`canvas canvas-loading ${previewMode === '3d' ? 'canvas-3d' : ''}`}>
                        <div className="canvas-loading-card">
                          <Spinner size="lg" />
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
                                <Spinner size="lg" />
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

                {activeTab === 'sim' && (
                  <div className="pane">
                    <div className="sim-canvas-wrap" style={{ height: simCanvasHeight }}>
                    {projectSwitching ? (
                      <div className="canvas canvas-loading">
                        <div className="canvas-loading-card">
                          <div className="canvas-loading-ring" />
                          <div className="canvas-loading-title">正在加载仿真结果…</div>
                          <div className="canvas-loading-sub">{activeProjectName}</div>
                        </div>
                      </div>
                    ) : simViewMode === '3d' && simConverged ? (
                      simField3D ? (
                        <React.Suspense
                          fallback={
                            <div className="canvas canvas-loading canvas-3d">
                              <div className="canvas-loading-card">
                                <div className="canvas-loading-ring" />
                                <div className="canvas-loading-title">正在初始化 Three.js 3D 流场…</div>
                              </div>
                            </div>
                          }
                        >
                          <LazySimCanvas3D
                            fieldData={simField3D}
                            previewData={activePreviewData}
                            versionLabel={versionLabel}
                            simField={simField}
                            onChangeSimField={setSimField}
                            onSwitchTo2D={() => setSimViewMode('2d')}
                          />
                        </React.Suspense>
                      ) : (
                        <div className="canvas canvas-loading canvas-3d">
                          <div className="canvas-mode-switch dark">
                            <button type="button" onClick={() => setSimViewMode('2d')}>2D</button>
                            <button type="button" className="active">3D</button>
                          </div>
                          <div className="canvas-loading-card">
                            <div className="canvas-loading-ring" />
                            <div className="canvas-loading-title">
                              {sim3DLoading ? '正在加载 3D 流场数据…' : '暂无 3D 流场数据'}
                            </div>
                          </div>
                        </div>
                      )
                    ) : (
                      <ChipCanvas
                        mode="simulation"
                        design={activeRunDesign || formDesign}
                        previewData={activePreviewData}
                        versionLabel={versionLabel}
                        simConverged={simConverged}
                        simStatusText={simStatusText}
                        simField={simField}
                        onChangeSimField={setSimField}
                        simImageUrls={simImageUrls}
                        onSwitchTo3D={
                          liveArtifacts.some((a) => a.name === 'sim_field_3d.json')
                            ? () => {
                                setSimViewMode('3d');
                                void ensureSimField3DLoaded();
                              }
                            : undefined
                        }
                      />
                    )}
                    </div>

                    <div
                      className={`sim-v-resizer ${resizingSim ? 'dragging' : ''}`}
                      onMouseDown={startSimVerticalResize}
                      title="拖动调整仿真画布与下方选项高度"
                    />

                    <div className="sim-bottom-scroll scroll">

                    <div className="pane-section">
                      <div className="pane-section-title">
                        <span>关键指标 · {versionLabel}</span>
                        <span className="mono subtle">
                          {liveJob?.id ? `任务 ${liveJob.id.slice(0, 8)}` : '暂无任务'}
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
                        <Card variant="muted" padding={3} className="rounded-xl text-[13px] text-[var(--text-2)]">
                          {simStatusText ||
                            '当前作业未执行或未完成 COMSOL 实际求解验证，严格遵循需求 5.2 不展示未验证的模拟数值。'}
                        </Card>
                      )}
                    </div>

                    <div className="pane-section">
                      <div className="pane-section-title">
                        <span className="inline-flex items-center gap-1.5">
                          <Waves className="h-3.5 w-3.5" />
                          COMSOL 仿真控制
                        </span>
                        <div className="inline-flex items-center gap-1.5">
                          <Badge
                            variant={
                              !capabilities?.solver_configured
                                ? 'neutral'
                                : capabilities.solver_mode === 'relay' &&
                                  (capabilities.compute_nodes_online ?? 0) === 0
                                ? 'warning'
                                : 'success'
                            }
                            label={
                              !capabilities?.solver_configured
                                ? '求解器未配置'
                                : capabilities.solver_mode === 'relay'
                                ? (capabilities.compute_nodes_online ?? 0) > 0
                                  ? `算力节点在线 (${capabilities.compute_nodes_online})`
                                  : '等待算力节点上线'
                                : `已就绪 (${capabilities.solver_mode || 'local'})`
                            }
                          />
                          <IconButton
                            variant="ghost"
                            size="sm"
                            label="刷新算力节点状态"
                            icon={
                              <RefreshCw
                                className={`h-3.5 w-3.5 ${capabilitiesRefreshing ? 'animate-spin' : ''}`}
                              />
                            }
                            onClick={() => void refreshCapabilities(false)}
                          />
                        </div>
                      </div>

                      {apiHealthy &&
                        hasBackendAuth() &&
                        capabilities?.solver_configured &&
                        capabilities.solver_mode === 'relay' &&
                        (capabilities.compute_nodes_online ?? 0) === 0 && (
                          <div style={{ marginBottom: 10 }}>
                            <Banner
                              status="warning"
                              container="card"
                              title="尚未连接本地 COMSOL 算力节点"
                              description="仿真求解需要连接装有 COMSOL 的本地电脑（免 Python 环境，下载压缩包解压双击 start.bat 即可上线）。"
                              endContent={
                                <Button
                                  variant="primary"
                                  size="sm"
                                  icon={<Download className="h-3.5 w-3.5" />}
                                  label="本地 Agent 设置"
                                  onClick={() => openSettings('local')}
                                />
                              }
                            />
                          </div>
                        )}

                      <div className="sim-control-card">
                        <div className="sim-control-grid">
                          <div className="sim-field">
                            <span className="sim-field-label">仿真维度</span>
                            <label className="input">
                              <select
                                value={formDesign.simulation?.dimension || '2D'}
                                onChange={(e) => {
                                  const dim = e.target.value as '2D' | '3D';
                                  setFormDesign((prev) => ({
                                    ...prev,
                                    simulation: {
                                      ...(prev.simulation || buildDefaultSimForDesign(prev)),
                                      dimension: dim,
                                    },
                                  }));
                                }}
                              >
                                <option value="2D">2D 快速仿真（默认）</option>
                                <option value="3D">3D 精细仿真</option>
                              </select>
                            </label>
                          </div>

                          <div className="sim-field">
                            <span className="sim-field-label">流体介质</span>
                            <label className="input">
                              <select
                                value={
                                  formDesign.simulation?.density_kg_m3 === 840 ? 'oil' : 'water'
                                }
                                onChange={(e) => {
                                  const isOil = e.target.value === 'oil';
                                  setFormDesign((prev) => ({
                                    ...prev,
                                    simulation: {
                                      ...(prev.simulation || buildDefaultSimForDesign(prev)),
                                      density_kg_m3: isOil ? 840 : 998,
                                      dynamic_viscosity_pa_s: isOil ? 0.024 : 0.001,
                                    },
                                  }));
                                }}
                              >
                                <option value="water">水 (Water · 20 °C)</option>
                                <option value="oil">矿物油 (Mineral Oil)</option>
                              </select>
                            </label>
                          </div>

                          {Array.from({ length: formInletCount }, (_, idx) => (
                            <div className="sim-field" key={`sim-inlet-${idx}`}>
                              <span className="sim-field-label">{formatInletFlowLabel(idx)}</span>
                              <label className="input">
                                <input
                                  type="number"
                                  min={0.01}
                                  step={0.5}
                                  value={
                                    formDesign.simulation?.inlet_flow_ul_min?.[idx] ??
                                    (idx === 0 ? 2 : 4)
                                  }
                                  onChange={(e) => {
                                    const v = Number(e.target.value) || (idx === 0 ? 2 : 4);
                                    setFormDesign((prev) => {
                                      const base = prev.simulation || buildDefaultSimForDesign(prev);
                                      const targetCount = Math.max(
                                        1,
                                        Math.min(16, countDesignPorts(prev).inlets)
                                      );
                                      const nextFlows = Array.from({ length: targetCount }, (_, i) =>
                                        i === idx
                                          ? v
                                          : base.inlet_flow_ul_min?.[i] ?? (i === 0 ? 2 : 4)
                                      );
                                      return {
                                        ...prev,
                                        simulation: {
                                          ...base,
                                          inlet_flow_ul_min: nextFlows,
                                        },
                                      };
                                    });
                                  }}
                                />
                                <span className="unit">μL/min</span>
                              </label>
                            </div>
                          ))}

                          <div className="sim-field">
                            <span className="sim-field-label">出口压力</span>
                            <label className="input">
                              <input
                                type="number"
                                step={10}
                                value={formDesign.simulation?.outlet_pressure_pa ?? 0}
                              />
                              <span className="unit">Pa</span>
                            </label>
                          </div>

                          {capabilities?.solver_mode === 'relay' && (
                            <div className="sim-field" style={{ gridColumn: '1 / -1' }}>
                              <span className="sim-field-label">运行算力节点</span>
                              <label className="input">
                                <select
                                  value={
                                    (formDesign.simulation as ExtendedSimulation | null)
                                      ?.compute_node_id || 'auto'
                                  }
                                  onChange={(e) => {
                                    const nodeVal = e.target.value;
                                    setFormDesign((prev) => {
                                      const base = (prev.simulation ||
                                        buildDefaultSimForDesign(prev)) as ExtendedSimulation;
                                      return {
                                        ...prev,
                                        simulation: {
                                          ...base,
                                          compute_node_id: nodeVal === 'auto' ? null : nodeVal,
                                        } as Simulation,
                                      };
                                    });
                                  }}
                                >
                                  <option value="auto">自动分配（优先我的个人节点）</option>
                                  <option value="personal">仅我的个人节点（不走公共节点）</option>
                                  <option value="public">仅公共节点</option>
                                  {computeNodes.length > 0 && (
                                    <optgroup label="指定在线机器">
                                      {computeNodes.map((node) => (
                                        <option key={node.id} value={node.id}>
                                          {node.hostname}（
                                          {node.owner ? '个人节点' : '公共节点'} · {node.cpu_count}{' '}
                                          核）
                                        </option>
                                      ))}
                                    </optgroup>
                                  )}
                                </select>
                              </label>
                            </div>
                          )}
                        </div>

                        <div className="sim-control-foot">
                          <span className="sim-control-hint">
                            {liveRun?.status === 'engineering'
                              ? isSimStageActive
                                ? `正在执行 COMSOL ${
                                    activeRunDesign?.simulation?.dimension ||
                                    formDesign.simulation?.dimension ||
                                    '2D'
                                  } 求解…`
                                : '正在生成 CAD 几何…'
                              : capabilities?.solver_mode === 'relay' &&
                                (capabilities.compute_nodes_online ?? 0) === 0
                              ? '无在线算力节点，提交后将排队等待接单'
                              : ''}
                          </span>
                          <Button
                            variant="primary"
                            size="sm"
                            icon={<Play className="h-3.5 w-3.5" />}
                            isLoading={isEngineeringBusy}
                            isDisabled={!capabilities?.solver_configured || isEngineeringBusy}
                            label={
                              liveRun?.status === 'engineering'
                                ? isSimStageActive
                                  ? '仿真运行中…'
                                  : '生成 CAD 中…'
                                : actionBusy
                                ? '提交中…'
                                : simConverged
                                ? '重新运行 COMSOL 仿真'
                                : '启动 COMSOL 仿真'
                            }
                            onClick={() => void handleStartSimulation()}
                          />
                        </div>
                      </div>
                    </div>
                    </div>
                  </div>
                )}

                {activeTab === 'params' && (
                  <div className="pane scroll">
                    <div className="form">
                      <div>
                        <div className="form-group-title">
                          <span>几何拓扑与尺寸 · {versionLabel}</span>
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
                              onChange={(e) => handleChipTypeChange(e.target.value as ChipType)}
                            >
                              <option value="T_junction">T 型结构 (T_junction)</option>
                              <option value="Y_junction">Y 型结构 (Y_junction)</option>
                              <option value="straight">直通道结构 (straight)</option>
                              <option value="modular">模块化组合/曲线/多入口 (modular)</option>
                              <option value="blocks">通用几何积木 / 多孔阵列 (blocks)</option>
                            </select>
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
                            拐角倒角半径
                            <span className="src-tag">可选 · 防奇点</span>
                          </div>
                          <label
                            className={`input ${
                              changedFields.has('fillet_radius_um') ? 'changed' : ''
                            }`}
                          >
                            <input
                              type="number"
                              min={0}
                              max={5000}
                              step={5}
                              placeholder="留空不倒角"
                              value={formDesign.geometry.fillet_radius_um ?? ''}
                              onChange={(e) => {
                                const val = parseOptionalNumber(e.target.value);
                                setChangedFields((s) => new Set(s).add('fillet_radius_um'));
                                setFormDesign((prev) => ({
                                  ...prev,
                                  geometry: {
                                    ...prev.geometry,
                                    fillet_radius_um: positiveOrNull(val),
                                  },
                                }));
                              }}
                            />
                            <span className="unit">μm</span>
                          </label>
                          <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                            {[
                              { label: '不倒角', value: null },
                              { label: '10 μm', value: 10 },
                              { label: '20 μm', value: 20 },
                              { label: '50 μm', value: 50 },
                            ].map((opt) => (
                              <button
                                key={opt.label}
                                type="button"
                                className={`btn btn-sm ${
                                  (formDesign.geometry.fillet_radius_um ?? null) === opt.value
                                    ? 'btn-primary'
                                    : 'btn-secondary'
                                }`}
                                onClick={() => {
                                  setChangedFields((s) => new Set(s).add('fillet_radius_um'));
                                  setFormDesign((prev) => ({
                                    ...prev,
                                    geometry: {
                                      ...prev.geometry,
                                      fillet_radius_um: opt.value,
                                    },
                                  }));
                                }}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {formDesign.chip_type !== 'modular' && formDesign.chip_type !== 'blocks' && (
                          <>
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
                                  value={formDesign.geometry.continuous_channel_width ?? ''}
                                  onChange={(e) => {
                                    const val = Number(e.target.value) || 100;
                                    setChangedFields((s) =>
                                      new Set(s).add('continuous_channel_width')
                                    );
                                    setFormDesign((prev) => ({
                                      ...prev,
                                      geometry: {
                                        ...prev.geometry,
                                        continuous_channel_width: val,
                                        outlet_width:
                                          prev.chip_type === 'straight'
                                            ? val
                                            : prev.geometry.outlet_width,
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
                                      setChangedFields((s) =>
                                        new Set(s).add('dispersed_channel_width')
                                      );
                                      setFormDesign((prev) => ({
                                        ...prev,
                                        geometry: {
                                          ...prev.geometry,
                                          dispersed_channel_width: val,
                                        },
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
                                  value={formDesign.geometry.outlet_width ?? ''}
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
                          </>
                        )}
                      </div>

                      {formDesign.chip_type !== 'blocks' && (
                        <div>{renderPortDiametersEditor()}</div>
                      )}

                      {formDesign.chip_type === 'modular' && (
                        <div>{renderModularSegmentsEditor()}</div>
                      )}

                      {formDesign.chip_type === 'blocks' && (
                        <div>{renderBlocksEditor()}</div>
                      )}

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
                                    ? prev.simulation || buildDefaultSimForDesign(prev)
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
                                仿真维度
                                <span className="src-tag">默认 2D</span>
                              </div>
                              <label className="input">
                                <select
                                  value={formDesign.simulation.dimension || '2D'}
                                  onChange={(e) => {
                                    const dim = e.target.value as '2D' | '3D';
                                    setFormDesign((prev) => ({
                                      ...prev,
                                      simulation: prev.simulation
                                        ? { ...prev.simulation, dimension: dim }
                                        : null,
                                    }));
                                  }}
                                >
                                  <option value="2D">2D 快速仿真（默认）</option>
                                  <option value="3D">3D 精细仿真</option>
                                </select>
                              </label>
                            </div>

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

                            {Array.from({ length: formInletCount }, (_, idx) => (
                              <div className="field" key={`param-inlet-${idx}`}>
                                <div className="field-label">
                                  {formatInletFlowLabel(idx)}
                                  <span className="src-tag">推荐默认值</span>
                                </div>
                                <label className="input">
                                  <input
                                    type="number"
                                    value={
                                      formDesign.simulation?.inlet_flow_ul_min?.[idx] ??
                                      (idx === 0 ? 2 : 4)
                                    }
                                    onChange={(e) => {
                                      const v = Number(e.target.value) || (idx === 0 ? 2 : 4);
                                      setFormDesign((prev) => {
                                        if (!prev.simulation) return prev;
                                        const targetCount = Math.max(
                                          1,
                                          Math.min(16, countDesignPorts(prev).inlets)
                                        );
                                        const nextFlows = Array.from({ length: targetCount }, (_, i) =>
                                          i === idx
                                            ? v
                                            : prev.simulation?.inlet_flow_ul_min?.[i] ??
                                              (i === 0 ? 2 : 4)
                                        );
                                        return {
                                          ...prev,
                                          simulation: {
                                            ...prev.simulation,
                                            inlet_flow_ul_min: nextFlows,
                                          },
                                        };
                                      });
                                    }}
                                  />
                                  <span className="unit">μL/min</span>
                                </label>
                              </div>
                            ))}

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

                {activeTab === 'files' && (
                  <div className="pane scroll">
                    <div className="files">
                      {filteredArtifacts.length > 0 ? (
                        <>
                          {cadArtifacts.length > 0 && (
                            <div className="files-group">
                              <div className="pane-section-title" style={{ padding: '8px 10px 4px' }}>
                                <span>CAD 几何文件</span>
                                <span className="mono">{cadArtifacts.length}</span>
                              </div>
                              {cadArtifacts.map((art) => (
                                <div key={art.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <FileRow
                                      artifact={art}
                                      onDownload={handleDownloadArtifact}
                                    />
                                  </div>
                                  {localMode && (
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      title="用本机默认软件（AutoCAD / SolidWorks 等）打开"
                                      onClick={() => void handleOpenArtifactLocally(art)}
                                    >
                                      <ExternalLink className="h-3.5 w-3.5" />
                                      <span>本机打开</span>
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                          {comsolArtifacts.length > 0 && (
                            <div className="files-group">
                              <div className="pane-section-title" style={{ padding: '12px 10px 4px' }}>
                                <span>COMSOL 仿真文件</span>
                                <span className="mono">{comsolArtifacts.length}</span>
                              </div>
                              {comsolArtifacts.map((art) => (
                                <FileRow
                                  key={art.id}
                                  artifact={art}
                                  onDownload={handleDownloadArtifact}
                                />
                              ))}
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="subtle" style={{ padding: 16 }}>
                          暂无 CAD 或 COMSOL 仿真文件
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {activeTab === 'versions' && (
                  <div className="pane scroll">
                    <div className="timeline">
                      {projectVersions.length > 0 ? (
                        projectVersions.map((ver, idx) => {
                          const versionNumber = projectVersions.length - idx;
                          const isLatest = idx === 0;
                          const isViewing = activeVersionId === ver.id;
                          const hasSim = Boolean(ver.parameters.simulation);
                          return (
                            <div
                              key={ver.id}
                              className={`tl-item ${isViewing ? 'current' : ''}`}
                              onClick={() => void handleInspectVersion(ver, versionNumber)}
                            >
                              <span className="tl-node">{versionNumber}</span>
                              <div className="min-w-0 flex-1">
                                <div className="tl-title">
                                  <span>v{versionNumber} · {ver.parameters.chip_type}</span>
                                  {isLatest && <span className="badge badge-success">当前最新</span>}
                                  {isViewing && !isLatest && <span className="badge badge-info">正在查看</span>}
                                  <span className="badge">
                                    {hasSim
                                      ? `含 COMSOL ${ver.parameters.simulation?.dimension || '2D'} 仿真`
                                      : '仅 CAD'}
                                  </span>
                                </div>
                                <div className="tl-meta">
                                  {new Date(ver.created_at).toLocaleString()} · {formatVerBadge(ver.id)}
                                </div>
                                <div className="tl-chips">
                                  {ver.parameters.chip_type === 'blocks' ? (
                                    <>
                                      <span className="badge">
                                        共 {ver.parameters.geometry.elements?.length ?? 0} 个积木
                                      </span>
                                      {ver.parameters.geometry.pattern && (
                                        <span className="badge">
                                          {ver.parameters.geometry.pattern.count_x ?? 1}×
                                          {ver.parameters.geometry.pattern.count_y ?? 1} 阵列
                                        </span>
                                      )}
                                      <span className="badge">
                                        高度 {ver.parameters.geometry.channel_height} μm
                                      </span>
                                    </>
                                  ) : ver.parameters.chip_type === 'modular' ? (
                                    <>
                                      <span className="badge">
                                        {countDesignPorts(ver.parameters).inlets} 入口 · 1 出口
                                      </span>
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
                                  {ver.parameters.geometry.fillet_radius_um != null && (
                                    <span className="badge">
                                      倒角 R{ver.parameters.geometry.fillet_radius_um} μm
                                    </span>
                                  )}
                                </div>
                                <div className="tl-actions" onClick={(e) => e.stopPropagation()}>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    icon={<Eye className="h-3.5 w-3.5" />}
                                    label="查看"
                                    onClick={() => void handleInspectVersion(ver, versionNumber)}
                                  />
                                  {!isLatest && (
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      icon={<RotateCcw className="h-3.5 w-3.5" />}
                                      isLoading={rollingBackVersionId === ver.id}
                                      isDisabled={actionBusy && rollingBackVersionId !== ver.id}
                                      label="回退到此版本"
                                      onClick={() => void handleRollbackVersion(ver, versionNumber)}
                                    />
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })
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

      <AuthCapabilitiesModal
        isOpen={showAuthModal}
        onOpenChange={setShowAuthModal}
        authModeTab={authModeTab}
        onChangeAuthModeTab={(tab) => {
          setAuthModeTab(tab);
          setAuthError(null);
        }}
        loginCodeEnabled={loginCodeEnabled}
        loginCodeInput={loginCodeInput}
        onChangeLoginCodeInput={(v) => {
          setLoginCodeInput(v);
          if (authError) setAuthError(null);
        }}
        tokenInput={tokenInput}
        onChangeTokenInput={setTokenInput}
        authBusy={authBusy}
        authError={authError}
        apiHealthy={apiHealthy}
        capabilities={capabilities}
        onLoginWithCode={() => void handleLoginWithCode()}
        onSaveToken={async () => {
          setAuthToken(tokenInput);
          setShowAuthModal(false);
          await probeBackend();
          showToast('令牌已保存并刷新后端能力状态');
        }}
        onLogout={async () => {
          await logoutSession();
          setTokenInput('');
          setLoginCodeInput('');
          setAuthToken('');
          setCapabilities(null);
          setComputeNodes([]);
          setProjects([]);
          setModelConfigs([]);
          setAuthError(null);
          showToast('已退出登录并清除本地凭证');
        }}
        onOpenModels={() => {
          setShowAuthModal(false);
          setSettingsTab('models');
          setShowSettingsModal(true);
        }}
      />

      <Dialog
        isOpen={showManualModal}
        onOpenChange={setShowManualModal}
        width={680}
        maxHeight="85dvh"
        purpose="form"
      >
        <Layout
          header={
            <DialogHeader
              title="参数化建模"
              subtitle="直接按微流控几何尺寸生成闭合 DXF 轮廓与二维预览"
              onOpenChange={setShowManualModal}
              hasDivider
            />
          }
          content={
            <LayoutContent>
              <div className="modal-body" style={{ padding: 0 }}>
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
                            inlet_port_diameter: null,
                            dispersed_inlet_port_diameter: null,
                            outlet_port_diameter: null,
                            segments: null,
                            elements: null,
                            pattern: null,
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
                            inlet_port_diameter: null,
                            dispersed_inlet_port_diameter: null,
                            outlet_port_diameter: null,
                            segments: null,
                            elements: null,
                            pattern: null,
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
                            inlet_port_diameter: null,
                            dispersed_inlet_port_diameter: null,
                            outlet_port_diameter: null,
                            segments: null,
                            elements: null,
                            pattern: null,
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
                    <button
                      type="button"
                      className={`preset-btn ${
                        formDesign.chip_type === 'modular' &&
                        !formDesign.geometry.segments?.some((s) => s.kind === 'side_inlet')
                          ? 'active'
                          : ''
                      }`}
                      onClick={() => setFormDesign(DEFAULT_MODULAR_DESIGN)}
                    >
                      <strong>圆弧 / 曲线蛇形</strong>
                      <span>可调转角弧长 · 独立圆孔</span>
                    </button>
                    <button
                      type="button"
                      className={`preset-btn ${
                        formDesign.chip_type === 'modular' &&
                        formDesign.geometry.segments?.some((s) => s.kind === 'side_inlet')
                          ? 'active'
                          : ''
                      }`}
                      onClick={() => setFormDesign(SHEATH_FLOW_MODULAR_DESIGN)}
                    >
                      <strong>3 入口鞘流聚焦</strong>
                      <span>120° 斜侧路 · 各自不同圆孔</span>
                    </button>
                    <button
                      type="button"
                      className={`preset-btn ${formDesign.chip_type === 'blocks' ? 'active' : ''}`}
                      onClick={() => setFormDesign(DEFAULT_BLOCKS_DESIGN)}
                    >
                      <strong>96 孔板三联芯片</strong>
                      <span>Ø6000 μm · 9 mm 间距 · 支持多排阵列</span>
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
                          onChange={(e) => handleChipTypeChange(e.target.value as ChipType)}
                        >
                          <option value="straight">直通道 (straight)</option>
                          <option value="T_junction">T 型通道 (T_junction)</option>
                          <option value="Y_junction">Y 型通道 (Y_junction)</option>
                          <option value="modular">模块化组合/曲线/多入口 (modular)</option>
                          <option value="blocks">通用几何积木 / 多孔阵列 (blocks)</option>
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
                      <label>拐角倒角半径（可选）</label>
                      <label className="input">
                        <input
                          type="number"
                          min={0}
                          max={5000}
                          step={5}
                          placeholder="留空不倒角"
                          value={formDesign.geometry.fillet_radius_um ?? ''}
                          onChange={(e) => {
                            const val = parseOptionalNumber(e.target.value);
                            setFormDesign((prev) => ({
                              ...prev,
                              geometry: {
                                ...prev.geometry,
                                fillet_radius_um: positiveOrNull(val),
                              },
                            }));
                          }}
                        />
                        <span className="unit">μm</span>
                      </label>
                    </div>

                    {formDesign.chip_type !== 'modular' && formDesign.chip_type !== 'blocks' && (
                      <>
                        <div className="form-field">
                          <label>
                            {formDesign.chip_type === 'T_junction' ? '连续相入口宽度' : '入口 1 宽度'}
                          </label>
                          <label className="input">
                            <input
                              type="number"
                              value={formDesign.geometry.continuous_channel_width ?? ''}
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
                          <label>
                            {formDesign.chip_type === 'T_junction' ? '连续相入口长度' : '入口 1 长度'}
                          </label>
                          <label className="input">
                            <input
                              type="number"
                              value={formDesign.geometry.continuous_channel_length ?? ''}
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
                              <label>
                                {formDesign.chip_type === 'T_junction'
                                  ? '分散相入口宽度'
                                  : '入口 2 宽度'}
                              </label>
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
                              <label>
                                {formDesign.chip_type === 'T_junction'
                                  ? '分散相入口长度'
                                  : '入口 2 长度'}
                              </label>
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
                              value={formDesign.geometry.outlet_width ?? ''}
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
                              value={formDesign.geometry.outlet_length ?? ''}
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
                      </>
                    )}
                  </div>

                  {formDesign.chip_type !== 'blocks' && (
                    <div style={{ marginTop: 14 }}>{renderPortDiametersEditor()}</div>
                  )}

                  {formDesign.chip_type === 'modular' && (
                    <div style={{ marginTop: 14 }}>{renderModularSegmentsEditor()}</div>
                  )}

                  {formDesign.chip_type === 'blocks' && (
                    <div style={{ marginTop: 14 }}>{renderBlocksEditor()}</div>
                  )}
                </div>

                {formDesign.chip_type !== 'modular' && formDesign.chip_type !== 'blocks' ? (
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
                                dimension: '2D',
                                density_kg_m3: 998,
                                dynamic_viscosity_pa_s: 0.001,
                                inlet_flow_ul_min: prev.chip_type === 'straight' ? [2] : [2, 4],
                                outlet_pressure_pa: 0,
                              }
                            : null,
                        }));
                      }}
                    />
                    <span>同时提交 COMSOL 2D 单相层流仿真（需后端已配置求解器）</span>
                  </label>
                ) : (
                  <div className="subtle" style={{ fontSize: 12 }}>
                    模块化/通用积木结构支持通过左侧对话框或「参数」面板配置 COMSOL 2D/3D 层流仿真。
                  </div>
                )}
              </div>
            </LayoutContent>
          }
          footer={
            <LayoutFooter hasDivider>
              <div className="flex w-full items-center justify-end gap-2">
                <Button
                  variant="ghost"
                  size="md"
                  label="取消"
                  onClick={() => setShowManualModal(false)}
                />
                <Button
                  variant="primary"
                  size="md"
                  isLoading={actionBusy}
                  label="开始建模"
                  onClick={() => handleStartDesignRun(formDesign)}
                />
              </div>
            </LayoutFooter>
          }
        />
      </Dialog>

      <TemplateLibraryModal
        isOpen={showTemplateModal}
        onOpenChange={setShowTemplateModal}
        onSelectTemplate={(design) => void handleStartDesignRun(design)}
        extraTemplates={[
          {
            name: '圆弧 / 曲线蛇形组合 (modular)',
            tag: '模块化曲线',
            desc: '支持自定义圆弧转角与弧长、曲线/直角蛇形与独立圆孔 · 闭合 DXF 导出',
            specs: ['圆弧段', '曲线蛇形', '独立圆孔'],
            ready: true,
            design: DEFAULT_MODULAR_DESIGN,
          },
          {
            name: '3 入口斜角鞘流聚焦 (modular)',
            tag: '鞘流聚焦',
            desc: '120° 上下斜侧路 + 独立入口/出口圆孔直径（Ø500/Ø600/Ø800 μm）',
            specs: ['120° 斜侧路', 'Ø500/600/800 μm'],
            ready: true,
            design: SHEATH_FLOW_MODULAR_DESIGN,
          },
          ...STANDARD_CHIP_TEMPLATES,
        ]}
      />

      <SettingsModal
        isOpen={showSettingsModal}
        onClose={() => {
          setShowSettingsModal(false);
          if (apiHealthy && hasBackendAuth()) {
            void refreshCapabilities(true);
          }
        }}
        activeTab={settingsTab}
        onChangeTab={(tab) => {
          setSettingsTab(tab);
          if (tab === 'models') void refreshModelConfigs();
        }}
        appearance={appearance}
        resolvedTheme={theme}
        allThemes={allThemes}
        onUpdateAppearance={updateAppearance}
        onAddCustomTheme={handleAddCustomTheme}
        onDeleteCustomTheme={handleDeleteCustomTheme}
        modelProviders={modelProviders}
        modelConfigs={modelConfigs}
        modelConfigsLoading={modelConfigsLoading}
        onRefreshModels={refreshModelConfigs}
        onShowToast={showToast}
        apiHealthy={apiHealthy}
        hasAuthToken={hasBackendAuth()}
        localMode={localMode}
        probingLocalAgent={probingLocalAgent}
        capabilities={capabilities}
        onConnectLocalAgent={(url) => void probeBackend(url)}
      />

      {toast && <div className="toast fade-in">{toast}</div>}
    </div>
    </Theme>
  );
};

export default App;
