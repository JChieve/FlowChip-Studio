import type { Design, ModularSegment, ParamRow, Simulation } from '../types';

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

export const CHIP_TYPE_LABELS: Record<Design['chip_type'], string> = {
  straight: '直通道',
  T_junction: 'T 型液滴',
  Y_junction: 'Y 型混合',
  modular: '模块化拼接',
  blocks: '自由组合布局',
  script: '参数化 CAD 脚本',
};

const BLOCKS_INLET_RE = /^(?:w_)?(?:inlet|input|in|feed|sample|sheath)(?:$|[_-]|\d)/i;
const BLOCKS_OUTLET_RE = /^(?:w_)?(?:outlet|output|out|waste|collect|drain)(?:$|[_-]|\d)/i;

function finiteOr(val: number | null | undefined, fallback: number): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function positiveOrNull(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

export function countDesignPorts(design: Design): { inlets: number; outlets: number } {
  if (design.chip_type === 'blocks') {
    const els = design.geometry.elements || [];
    const ports: string[] = [];
    for (const el of els) {
      if (el.kind === 'well' && el.is_port) ports.push(el.id);
      else if (el.kind === 'node' && (el.is_port || el.port_diameter != null)) ports.push(el.id);
      else if (el.kind === 'linear_array' && el.template.kind === 'well' && el.template.is_port) {
        const cx = el.count_x ?? 1;
        const cy = el.count_y ?? 1;
        for (let ix = 0; ix < cx; ix += 1) {
          for (let iy = 0; iy < cy; iy += 1) {
            ports.push(`${el.prefix}_${ix}_${iy}`);
          }
        }
      }
    }
    if (design.simulation?.inlet_port_names?.length) {
      return {
        inlets: design.simulation.inlet_port_names.length,
        outlets: design.simulation.outlet_port_names?.length ?? 1,
      };
    }
    const outlets = ports.filter((p) => BLOCKS_OUTLET_RE.test(p));
    const inlets = ports.filter((p) => BLOCKS_INLET_RE.test(p) && !BLOCKS_OUTLET_RE.test(p));
    if (inlets.length > 0 && outlets.length > 0) {
      return { inlets: inlets.length, outlets: outlets.length };
    }
    return {
      inlets: Math.max(1, ports.length > 1 ? ports.length - 1 : ports.length),
      outlets: ports.length > 1 ? 1 : 0,
    };
  }
  if (design.chip_type === 'straight') return { inlets: 1, outlets: 1 };
  if (design.chip_type === 'T_junction' || design.chip_type === 'Y_junction') {
    return { inlets: 2, outlets: 1 };
  }
  let inlets = 1;
  for (const seg of design.geometry.segments || []) {
    if ((seg.kind || seg.type) === 'side_inlet') {
      inlets += seg.side === 'both' ? 2 : 1;
    }
  }
  return { inlets, outlets: 1 };
}

export function buildDefaultSimulation(design: Design): Simulation {
  const { inlets } = countDesignPorts(design);
  const count = Math.max(1, Math.min(16, inlets));
  return {
    physics: 'laminar_flow',
    study_type: 'stationary',
    dimension: '2D',
    density_kg_m3: 998,
    dynamic_viscosity_pa_s: 0.001,
    inlet_flow_ul_min: Array.from({ length: count }, (_, idx) => (idx === 0 ? 2 : 4)),
    outlet_pressure_pa: 0,
  };
}

function cleanSegment(seg: ModularSegment): ModularSegment {
  const kind = seg.kind || seg.type || 'straight';
  if (kind === 'taper') {
    return {
      kind: 'taper',
      length: finiteOr(seg.length, 400),
      width_start: finiteOr(seg.width_start, 100),
      width_end: finiteOr(seg.width_end, 50),
    };
  }
  if (kind === 'arc') {
    const deg = finiteOr(seg.angle_deg, 90);
    return {
      kind: 'arc',
      length: finiteOr(seg.length, 500),
      width: finiteOr(seg.width, 100),
      angle_deg: Math.abs(deg) < 1 ? 90 : deg,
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
    return {
      kind: 'side_inlet',
      side,
      width: finiteOr(seg.width, 100),
      branch_length: finiteOr(seg.branch_length, 500),
      branch_angle_deg:
        typeof seg.branch_angle_deg === 'number' ? Math.max(30, Math.min(150, seg.branch_angle_deg)) : null,
      ...(side === 'both'
        ? {
            top_port_diameter: positiveOrNull(seg.top_port_diameter ?? seg.port_diameter),
            bottom_port_diameter: positiveOrNull(seg.bottom_port_diameter ?? seg.port_diameter),
          }
        : {
            port_diameter: positiveOrNull(seg.port_diameter ?? seg.top_port_diameter ?? seg.bottom_port_diameter),
          }),
    };
  }
  return {
    kind: 'straight',
    length: finiteOr(seg.length, 500),
    width: finiteOr(seg.width, 100),
  };
}

export function sanitizeDesignForSubmit(design: Design): Design {
  const g = design.geometry;
  const sim = design.simulation
    ? {
        ...design.simulation,
        physics: 'laminar_flow' as const,
        study_type: 'stationary' as const,
        dimension: design.simulation.dimension || ('2D' as const),
        density_kg_m3: finiteOr(design.simulation.density_kg_m3, 998),
        dynamic_viscosity_pa_s: finiteOr(design.simulation.dynamic_viscosity_pa_s, 0.001),
        outlet_pressure_pa: finiteOr(design.simulation.outlet_pressure_pa, 0),
        inlet_flow_ul_min:
          design.simulation.inlet_flow_ul_min && design.simulation.inlet_flow_ul_min.length > 0
            ? design.simulation.inlet_flow_ul_min.map((v) => (Number.isFinite(v) && v > 0 ? v : 2))
            : [2],
      }
    : null;

  if (design.chip_type === 'script') {
    const cleanScriptParams =
      g.script_params && typeof g.script_params === 'object'
        ? Object.fromEntries(
            Object.entries(g.script_params).filter(
              ([k, v]) => k.trim().length > 0 && typeof v === 'number' && Number.isFinite(v)
            )
          )
        : null;
    return {
      chip_type: 'script',
      geometry: {
        unit: 'um',
        channel_height: finiteOr(g.channel_height, 50),
        fillet_radius_um: positiveOrNull(g.fillet_radius_um),
        script_code: g.script_code ?? '',
        script_summary: g.script_summary ?? null,
        key_params: g.key_params ?? null,
        ...(cleanScriptParams && Object.keys(cleanScriptParams).length > 0
          ? { script_params: cleanScriptParams }
          : {}),
      },
      simulation: sim,
    };
  }

  if (design.chip_type === 'blocks') {
    return {
      chip_type: 'blocks',
      geometry: {
        unit: 'um',
        channel_height: finiteOr(g.channel_height, 100),
        fillet_radius_um: positiveOrNull(g.fillet_radius_um),
        elements: g.elements || [],
        pattern: g.pattern ?? null,
      },
      simulation: sim,
    };
  }

  if (design.chip_type === 'modular') {
    const segs = (g.segments && g.segments.length > 0 ? g.segments : [{ kind: 'straight', length: 600, width: 100 }]).map(
      cleanSegment
    );
    return {
      chip_type: 'modular',
      geometry: {
        unit: 'um',
        channel_height: finiteOr(g.channel_height, 50),
        fillet_radius_um: positiveOrNull(g.fillet_radius_um),
        inlet_port_diameter: positiveOrNull(g.inlet_port_diameter),
        outlet_port_diameter: positiveOrNull(g.outlet_port_diameter),
        segments: segs,
      },
      simulation: sim,
    };
  }

  const isBranch = design.chip_type === 'T_junction' || design.chip_type === 'Y_junction';
  const cw = finiteOr(g.continuous_channel_width, 100);
  const cl = finiteOr(g.continuous_channel_length, 800);
  const ow = finiteOr(g.outlet_width, 120);
  const ol = finiteOr(g.outlet_length, 800);
  const dw = isBranch ? finiteOr(g.dispersed_channel_width, 100) : null;
  const dl = isBranch ? finiteOr(g.dispersed_channel_length, 600) : null;

  const expectedInlets = isBranch ? 2 : 1;
  const normalizedSim = sim
    ? {
        ...sim,
        inlet_flow_ul_min: Array.from({ length: expectedInlets }, (_, i) => sim.inlet_flow_ul_min[i] || (i === 0 ? 2 : 4)),
      }
    : null;

  return {
    chip_type: design.chip_type,
    geometry: {
      unit: 'um',
      channel_height: finiteOr(g.channel_height, 50),
      continuous_channel_width: cw,
      continuous_channel_length: cl,
      outlet_width: ow,
      outlet_length: ol,
      dispersed_channel_width: dw,
      dispersed_channel_length: dl,
      inlet_port_diameter: positiveOrNull(g.inlet_port_diameter),
      dispersed_inlet_port_diameter: isBranch ? positiveOrNull(g.dispersed_inlet_port_diameter) : null,
      outlet_port_diameter: positiveOrNull(g.outlet_port_diameter),
      fillet_radius_um: positiveOrNull(g.fillet_radius_um),
      transition_angle_deg:
        Math.abs(cw - ow) > 1e-6 && design.chip_type !== 'Y_junction'
          ? finiteOr(g.transition_angle_deg, 45)
          : null,
      branch_angle_deg: design.chip_type === 'T_junction' ? positiveOrNull(g.branch_angle_deg) : null,
    },
    simulation: normalizedSim,
  };
}

export function designToParamRows(design: Design): ParamRow[] {
  const g = design.geometry;
  const rows: ParamRow[] = [
    { label: '芯片拓扑', value: CHIP_TYPE_LABELS[design.chip_type] || design.chip_type, source: '拓扑' },
    { label: '通道高度', value: `${g.channel_height} μm`, source: '几何' },
  ];

  if (design.chip_type === 'blocks') {
    const count = g.elements?.length ?? 0;
    rows.push({ label: '几何图元', value: `${count} 个原语`, source: 'blocks' });
    if (g.pattern) {
      rows.push({
        label: '整组阵列',
        value: `${g.pattern.count_x ?? 1} × ${g.pattern.count_y ?? 1}`,
        source: 'pattern',
      });
    }
  } else if (design.chip_type === 'modular') {
    const segs = g.segments || [];
    rows.push({ label: '拼接段数', value: `${segs.length} 段`, source: 'modular' });
    if (g.inlet_port_diameter) rows.push({ label: '入口圆孔', value: `Ø ${g.inlet_port_diameter} μm`, source: '端口' });
    if (g.outlet_port_diameter) rows.push({ label: '出口圆孔', value: `Ø ${g.outlet_port_diameter} μm`, source: '端口' });
  } else if (design.chip_type === 'script') {
    const kp = g.key_params;
    if (kp && typeof kp === 'object' && Object.keys(kp).length > 0) {
      for (const [label, val] of Object.entries(kp).slice(0, 12)) {
        const cleanLabel = label.trim();
        if (
          cleanLabel &&
          cleanLabel !== '通道高度' &&
          cleanLabel !== '芯片拓扑' &&
          val !== undefined &&
          val !== null &&
          String(val).trim()
        ) {
          rows.push({ label: cleanLabel, value: String(val).trim(), source: 'AI 提取' });
        }
      }
    } else if (g.script_summary) {
      rows.push({ label: '结构摘要', value: g.script_summary, source: 'script' });
    }
    if (g.fillet_radius_um && g.fillet_radius_um > 0) {
      rows.push({ label: '圆角半径', value: `${g.fillet_radius_um} μm`, source: '几何' });
    }
    const code = g.script_code || '';
    const hasLoop = /\bfor\s+/.test(code);
    if (!hasLoop) {
      const inletCount = (code.match(/mark_inlet\s*\(/g) || []).length;
      const outletCount = (code.match(/mark_outlet\s*\(/g) || []).length;
      if (inletCount > 0 || outletCount > 0) {
        rows.push({ label: '端口配置', value: `${inletCount} 进 ${outletCount} 出`, source: '端口' });
      }
    }
  } else {
    rows.push({
      label: '连续相/主入口',
      value: `${g.continuous_channel_width ?? '-'} × ${g.continuous_channel_length ?? '-'} μm`,
      source: '几何',
    });
    if (design.chip_type !== 'straight') {
      rows.push({
        label: '分散相/支路入口',
        value: `${g.dispersed_channel_width ?? '-'} × ${g.dispersed_channel_length ?? '-'} μm`,
        source: '几何',
      });
    }
    rows.push({
      label: '出口通道',
      value: `${g.outlet_width ?? '-'} × ${g.outlet_length ?? '-'} μm`,
      source: '几何',
    });
  }

  if (design.simulation) {
    const s = design.simulation;
    rows.push({
      label: '层流仿真',
      value: `${s.dimension || '2D'} · ρ=${s.density_kg_m3} kg/m³ · μ=${s.dynamic_viscosity_pa_s} Pa·s`,
      source: '仿真',
    });
    rows.push({
      label: '入口流量',
      value: s.inlet_flow_ul_min.map((q) => `${q} μL/min`).join(' / '),
      source: '边界',
    });
    rows.push({
      label: '出口参考压',
      value: `${s.outlet_pressure_pa} Pa`,
      source: '边界',
    });
  } else {
    rows.push({ label: '层流仿真', value: '仅生成 CAD（未启用仿真）', source: '模式' });
  }

  return rows;
}

export function formatArtifactLabel(name: string): string {
  const map: Record<string, string> = {
    'geometry.dxf': '2D 几何图纸 (DXF)',
    'geometry.step': '3D CAD 模型 (STEP)',
    'geometry.fcstd': 'FreeCAD 工程 (FCStd)',
    'solution.mph': 'COMSOL 求解工程 (MPH)',
    'velocity.png': '速度场云图 (PNG)',
    'pressure.png': '压力场云图 (PNG)',
    'streamlines.png': '流线图 (PNG)',
    'metrics.csv': '仿真关键指标 (CSV)',
    'preview.json': '几何预览数据 (JSON)',
    'sim_field_3d.json': '3D 流场网格 (JSON)',
  };
  return map[name.toLowerCase()] || name;
}
