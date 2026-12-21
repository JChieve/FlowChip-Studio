import React from 'react';
import type {
  BlockElement,
  Design,
  ModularSegment,
  ParamRow,
  Simulation,
} from '../types';

export type ExtendedSimulation = Simulation & {
  inlet_port_names?: string[] | null;
  outlet_port_names?: string[] | null;
  single_unit_only?: boolean | null;
  compute_node_id?: string | null;
};

export const BLOCKS_INLET_RE = /^(?:w_)?(?:inlet|input|in|feed|sample|sheath)(?:$|[_-]|\d)/i;
export const BLOCKS_OUTLET_RE = /^(?:w_)?(?:outlet|output|out|waste|collect|drain)(?:$|[_-]|\d)/i;

export const isCadArtifact = (name: string): boolean => /\.(dxf|step|stp|fcstd)$/i.test(name);

export const isComsolArtifact = (name: string): boolean => {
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

export const formatArtifactLabel = (name: string): string => {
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

export const formatVerBadge = (versionId?: string | null): string =>
  versionId ? `ver·${versionId.slice(0, 6)}` : '待确认';

export const formatInletFlowLabel = (idx: number): string =>
  idx < 26 ? `入口 ${String.fromCharCode(65 + idx)} 流量` : `入口 ${idx + 1} 流量`;

export const ChipCanvas3D = React.lazy(() => import('../components/ChipCanvas3D'));
export const LazySimCanvas3D = React.lazy(() =>
  import('../components/SimCanvas3D').then((m) => ({ default: m.SimCanvas3D }))
);

export const ACTIVE_RUN_STORAGE_KEY = 'fc-active-run-id';
export const ACTIVE_PROJECT_STORAGE_KEY = 'fc-active-project-id';

export const DEFAULT_DESIGN: Design = {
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

export const DEFAULT_MODULAR_DESIGN: Design = {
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

export const SHEATH_FLOW_MODULAR_DESIGN: Design = {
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

export const DEFAULT_BLOCKS_DESIGN: Design = {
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

export type SegmentKind = 'straight' | 'taper' | 'arc' | 'serpentine' | 'side_inlet';

export function createDefaultSegment(kind: SegmentKind): ModularSegment {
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

export function finiteOr(val: number | null | undefined, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

export function positiveOrNull(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

export function parseOptionalNumber(raw: string): number | null {
  if (raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function extractBlocksUnitPortNames(design: Design): string[] {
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

export function resolveBlocksPortPlan(design: Design): {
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

export function countBlocksPorts(design: Design): number {
  const unitCount = extractBlocksUnitPortNames(design).length;
  const pat = design.geometry.pattern;
  const repeat = pat ? (pat.count_x ?? 1) * (pat.count_y ?? 1) : 1;
  return unitCount * repeat;
}

export function countDesignPorts(design: Design): { inlets: number; outlets: number } {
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

export function formatBlockElement(el: BlockElement): { name: string; detail: string } {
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

export function cleanSegmentForSchema(seg: ModularSegment): ModularSegment {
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

export function sanitizeSimulationForDesign(design: Design): Simulation | null {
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

export function sanitizeDesignForSubmit(design: Design): Design {
  if (design.chip_type === 'script') {
    const g = design.geometry;
    return {
      chip_type: 'script',
      geometry: {
        unit: 'um',
        channel_height: finiteOr(g.channel_height, 100),
        fillet_radius_um: positiveOrNull(g.fillet_radius_um),
        script_code: g.script_code ?? '',
        script_summary: g.script_summary ?? null,
      },
      simulation: sanitizeSimulationForDesign(design),
    };
  }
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

export function formatModularSegment(seg: ModularSegment): { name: string; detail: string } {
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

export function appendSimulationParamRows(rows: ParamRow[], s: Simulation | null, isAiProposal: boolean) {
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

export function designToParamRows(design: Design, isAiProposal = true): ParamRow[] {
  const g = design.geometry;
  const s = design.simulation;
  if (design.chip_type === 'script') {
    const rows: ParamRow[] = [
      { label: '建模模式', value: '参数化脚本 (MicrofluidicsKernel)', source: 'Code-as-CAD' },
      { label: '通道高度', value: `${g.channel_height} μm`, source: '单层统一高度' },
    ];
    if (g.fillet_radius_um != null) {
      rows.push({ label: '拐角倒角半径', value: `R ${g.fillet_radius_um} μm`, source: '消除尖角奇点' });
    }
    if (g.script_summary) {
      rows.push({ label: '结构摘要', value: g.script_summary, source: 'Agent 编排' });
    }
    appendSimulationParamRows(rows, s, isAiProposal);
    return rows;
  }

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

