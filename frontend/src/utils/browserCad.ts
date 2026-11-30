import { Design, PortInfo, PreviewData, PreviewShape } from '../types';

export type BrowserCadKind =
  | 'straight'
  | 'T_junction'
  | 'Y_junction'
  | 'cross_focusing'
  | 'serpentine';

export interface BrowserCadParams {
  kind: BrowserCadKind;
  channel_height: number;
  inlet_width: number;
  inlet_length: number;
  branch_width: number;
  branch_length: number;
  outlet_width: number;
  outlet_length: number;
  branch_angle_deg: number;
  nozzle_width: number;
  serpentine_cycles: number;
  serpentine_amplitude: number;
  serpentine_pitch: number;
  port_diameter: number;
}

export const DEFAULT_BROWSER_CAD_PARAMS: Record<BrowserCadKind, BrowserCadParams> = {
  straight: {
    kind: 'straight',
    channel_height: 50,
    inlet_width: 120,
    inlet_length: 1200,
    branch_width: 120,
    branch_length: 800,
    outlet_width: 120,
    outlet_length: 2000,
    branch_angle_deg: 60,
    nozzle_width: 60,
    serpentine_cycles: 4,
    serpentine_amplitude: 400,
    serpentine_pitch: 360,
    port_diameter: 260,
  },
  T_junction: {
    kind: 'T_junction',
    channel_height: 50,
    inlet_width: 100,
    inlet_length: 1500,
    branch_width: 120,
    branch_length: 800,
    outlet_width: 150,
    outlet_length: 2500,
    branch_angle_deg: 90,
    nozzle_width: 60,
    serpentine_cycles: 4,
    serpentine_amplitude: 400,
    serpentine_pitch: 360,
    port_diameter: 280,
  },
  Y_junction: {
    kind: 'Y_junction',
    channel_height: 50,
    inlet_width: 120,
    inlet_length: 1400,
    branch_width: 120,
    branch_length: 1400,
    outlet_width: 180,
    outlet_length: 2400,
    branch_angle_deg: 60,
    nozzle_width: 60,
    serpentine_cycles: 4,
    serpentine_amplitude: 400,
    serpentine_pitch: 360,
    port_diameter: 280,
  },
  cross_focusing: {
    kind: 'cross_focusing',
    channel_height: 50,
    inlet_width: 100,
    inlet_length: 1200,
    branch_width: 100,
    branch_length: 1000,
    outlet_width: 180,
    outlet_length: 2200,
    branch_angle_deg: 90,
    nozzle_width: 45,
    serpentine_cycles: 4,
    serpentine_amplitude: 400,
    serpentine_pitch: 360,
    port_diameter: 260,
  },
  serpentine: {
    kind: 'serpentine',
    channel_height: 50,
    inlet_width: 120,
    inlet_length: 800,
    branch_width: 120,
    branch_length: 800,
    outlet_width: 120,
    outlet_length: 1000,
    branch_angle_deg: 60,
    nozzle_width: 60,
    serpentine_cycles: 5,
    serpentine_amplitude: 420,
    serpentine_pitch: 340,
    port_diameter: 260,
  },
};

export interface BrowserCadResult {
  preview: PreviewData;
  design: Design;
  bboxWidth: number;
  bboxHeight: number;
  areaUm2: number;
  volumeNl: number;
}

function arcPoints(
  cx: number,
  cy: number,
  radius: number,
  startRad: number,
  endRad: number,
  steps = 16
): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = startRad + (endRad - startRad) * t;
    pts.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
  }
  return pts;
}

function polygonArea(pts: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) * 0.5;
}

function ribbonOutline(centerline: [number, number][], width: number): [number, number][] {
  const half = width / 2;
  const left: [number, number][] = [];
  const right: [number, number][] = [];

  for (let i = 0; i < centerline.length; i++) {
    const prev = centerline[Math.max(0, i - 1)];
    const curr = centerline[i];
    const next = centerline[Math.min(centerline.length - 1, i + 1)];

    let tx = next[0] - prev[0];
    let ty = next[1] - prev[1];
    const len = Math.hypot(tx, ty) || 1;
    tx /= len;
    ty /= len;

    // Normal vector
    let nx = -ty;
    let ny = tx;

    // Miter adjustment at interior corners
    let miter = 1;
    if (i > 0 && i < centerline.length - 1) {
      let ax = curr[0] - prev[0];
      let ay = curr[1] - prev[1];
      const al = Math.hypot(ax, ay) || 1;
      ax /= al;
      ay /= al;

      let bx = next[0] - curr[0];
      let by = next[1] - curr[1];
      const bl = Math.hypot(bx, by) || 1;
      bx /= bl;
      by /= bl;

      const n1x = -ay;
      const n1y = ax;
      const n2x = -by;
      const n2y = bx;
      let mx = n1x + n2x;
      let my = n1y + n2y;
      const ml = Math.hypot(mx, my);
      if (ml > 1e-4) {
        mx /= ml;
        my /= ml;
        const dot = mx * n1x + my * n1y;
        miter = Math.min(2.0, 1 / Math.max(0.4, dot));
        nx = mx;
        ny = my;
      }
    }

    left.push([curr[0] + nx * half * miter, curr[1] + ny * half * miter]);
    right.push([curr[0] - nx * half * miter, curr[1] - ny * half * miter]);
  }

  return [...left, ...right.reverse()];
}

export function generateBrowserCad(params: BrowserCadParams): BrowserCadResult {
  const h = params.channel_height;
  const cw = params.inlet_width;
  const cl = params.inlet_length;
  const dw = params.branch_width;
  const dl = params.branch_length;
  const ow = params.outlet_width;
  const ol = params.outlet_length;
  const portR = Math.max(params.port_diameter / 2, Math.max(cw, ow) * 0.55);
  const safeInletPort = Math.max(params.port_diameter, cw);
  const safeBranchPort = Math.max(params.port_diameter, dw);
  const safeOutletPort = Math.max(params.port_diameter, ow);

  let outline: [number, number][] = [];
  let ports: PortInfo[] = [];
  let design: Design;

  if (params.kind === 'straight') {
    const hw = cw / 2;
    const capR = Math.max(hw, Math.min(portR, hw * 1.6));
    outline = [
      ...arcPoints(-cl, 0, capR, Math.PI / 2, (3 * Math.PI) / 2, 14),
      [-cl, -hw],
      [ol, -hw],
      ...arcPoints(ol, 0, capR, -Math.PI / 2, Math.PI / 2, 14),
      [ol, hw],
      [-cl, hw],
    ];
    ports = [
      { name: 'inlet_1', center_um: [-cl, 0, h / 2], normal: [-1, 0, 0], area_um2: cw * h },
      { name: 'outlet', center_um: [ol, 0, h / 2], normal: [1, 0, 0], area_um2: cw * h },
    ];
    design = {
      chip_type: 'straight',
      geometry: {
        unit: 'um',
        channel_height: h,
        continuous_channel_width: cw,
        continuous_channel_length: cl,
        outlet_width: cw,
        outlet_length: ol,
        dispersed_channel_width: null,
        dispersed_channel_length: null,
        inlet_port_diameter: safeInletPort,
        dispersed_inlet_port_diameter: null,
        outlet_port_diameter: safeInletPort,
        transition_angle_deg: null,
        branch_angle_deg: null,
        segments: null,
        elements: null,
        pattern: null,
      },
      simulation: null,
    };
  } else if (params.kind === 'T_junction') {
    const hcw = cw / 2;
    const how = ow / 2;
    const hdw = dw / 2;
    const jTop = Math.max(hcw, how);
    const jBot = -Math.max(hcw, how);
    const capIn = Math.max(hcw, Math.min(portR, hcw * 1.45));
    const capBr = Math.max(hdw, Math.min(portR, hdw * 1.45));
    const capOut = Math.max(how, Math.min(portR, how * 1.45));

    outline = [
      ...arcPoints(-cl, 0, capIn, Math.PI / 2, (3 * Math.PI) / 2, 14),
      [-cl, -hcw],
      [-hdw, -hcw],
      [-hdw, jBot],
      [hdw, jBot],
      [hdw, -how],
      [ol, -how],
      ...arcPoints(ol, 0, capOut, -Math.PI / 2, Math.PI / 2, 14),
      [ol, how],
      [hdw, how],
      [hdw, jTop],
      [hdw, dl],
      ...arcPoints(0, dl, capBr, 0, Math.PI, 14),
      [-hdw, dl],
      [-hdw, jTop],
      [-hdw, hcw],
      [-cl, hcw],
    ];
    ports = [
      { name: 'inlet_1', center_um: [-cl, 0, h / 2], normal: [-1, 0, 0], area_um2: cw * h },
      { name: 'inlet_2', center_um: [0, dl, h / 2], normal: [0, 1, 0], area_um2: dw * h },
      { name: 'outlet', center_um: [ol, 0, h / 2], normal: [1, 0, 0], area_um2: ow * h },
    ];
    design = {
      chip_type: 'T_junction',
      geometry: {
        unit: 'um',
        channel_height: h,
        continuous_channel_width: cw,
        continuous_channel_length: cl,
        dispersed_channel_width: dw,
        dispersed_channel_length: dl,
        outlet_width: ow,
        outlet_length: ol,
        inlet_port_diameter: safeInletPort,
        dispersed_inlet_port_diameter: safeBranchPort,
        outlet_port_diameter: safeOutletPort,
        transition_angle_deg: null,
        branch_angle_deg: 90,
        segments: null,
        elements: null,
        pattern: null,
      },
      simulation: null,
    };
  } else if (params.kind === 'Y_junction') {
    const halfAngle = (Math.max(20, Math.min(140, params.branch_angle_deg)) * Math.PI) / 360;
    const cosA = Math.cos(halfAngle);
    const sinA = Math.sin(halfAngle);
    const hw1 = cw / 2;
    const hw2 = dw / 2;
    const hwo = ow / 2;

    const p1x = -cosA * cl;
    const p1y = -sinA * cl;
    const p2x = -cosA * dl;
    const p2y = sinA * dl;

    const capOut = Math.max(hwo, Math.min(portR, hwo * 1.4));
    const cap1 = Math.max(hw1, Math.min(portR, hw1 * 1.4));
    const cap2 = Math.max(hw2, Math.min(portR, hw2 * 1.4));

    const a1 = Math.atan2(p1y, p1x);
    const a2 = Math.atan2(p2y, p2x);

    outline = [
      [0, -hwo],
      [ol, -hwo],
      ...arcPoints(ol, 0, capOut, -Math.PI / 2, Math.PI / 2, 14),
      [ol, hwo],
      [0, hwo],
      [p2x - sinA * hw2, p2y + cosA * hw2],
      ...arcPoints(p2x, p2y, cap2, a2 - Math.PI / 2, a2 + Math.PI / 2, 12),
      [p2x + sinA * hw2, p2y - cosA * hw2],
      [-Math.max(hw1, hw2) / Math.max(sinA, 0.35), 0],
      [p1x + sinA * hw1, p1y + cosA * hw1],
      ...arcPoints(p1x, p1y, cap1, a1 - Math.PI / 2, a1 + Math.PI / 2, 12),
      [p1x - sinA * hw1, p1y - cosA * hw1],
    ];
    ports = [
      { name: 'inlet_1', center_um: [p1x, p1y, h / 2], normal: [-cosA, -sinA, 0], area_um2: cw * h },
      { name: 'inlet_2', center_um: [p2x, p2y, h / 2], normal: [-cosA, sinA, 0], area_um2: dw * h },
      { name: 'outlet', center_um: [ol, 0, h / 2], normal: [1, 0, 0], area_um2: ow * h },
    ];
    design = {
      chip_type: 'Y_junction',
      geometry: {
        unit: 'um',
        channel_height: h,
        continuous_channel_width: cw,
        continuous_channel_length: cl,
        dispersed_channel_width: dw,
        dispersed_channel_length: dl,
        outlet_width: ow,
        outlet_length: ol,
        inlet_port_diameter: safeInletPort,
        dispersed_inlet_port_diameter: safeBranchPort,
        outlet_port_diameter: safeOutletPort,
        transition_angle_deg: null,
        branch_angle_deg: params.branch_angle_deg,
        segments: null,
        elements: null,
        pattern: null,
      },
      simulation: null,
    };
  } else if (params.kind === 'cross_focusing') {
    const hcw = cw / 2;
    const hdw = dw / 2;
    const how = ow / 2;
    const hnz = Math.max(20, params.nozzle_width) / 2;
    const taperIn = 220;
    const throatLen = 160;
    const taperOut = 280;
    const capIn = Math.max(hcw, Math.min(portR, hcw * 1.4));
    const capBr = Math.max(hdw, Math.min(portR, hdw * 1.4));
    const capOut = Math.max(how, Math.min(portR, how * 1.4));

    const x1 = hdw + taperIn;
    const x2 = x1 + throatLen;
    const x3 = x2 + taperOut;
    const xOut = Math.max(x3 + 400, ol);

    outline = [
      ...arcPoints(-cl, 0, capIn, Math.PI / 2, (3 * Math.PI) / 2, 12),
      [-cl, -hcw],
      [-hdw, -hcw],
      [-hdw, -dl],
      ...arcPoints(0, -dl, capBr, Math.PI, 2 * Math.PI, 12),
      [hdw, -dl],
      [hdw, -hcw],
      [x1, -hnz],
      [x2, -hnz],
      [x3, -how],
      [xOut, -how],
      ...arcPoints(xOut, 0, capOut, -Math.PI / 2, Math.PI / 2, 12),
      [xOut, how],
      [x3, how],
      [x2, hnz],
      [x1, hnz],
      [hdw, hcw],
      [hdw, dl],
      ...arcPoints(0, dl, capBr, 0, Math.PI, 12),
      [-hdw, dl],
      [-hdw, hcw],
      [-cl, hcw],
    ];
    ports = [
      { name: 'inlet_sample', center_um: [-cl, 0, h / 2], normal: [-1, 0, 0], area_um2: cw * h },
      { name: 'inlet_top', center_um: [0, dl, h / 2], normal: [0, 1, 0], area_um2: dw * h },
      { name: 'inlet_bottom', center_um: [0, -dl, h / 2], normal: [0, -1, 0], area_um2: dw * h },
      { name: 'outlet', center_um: [xOut, 0, h / 2], normal: [1, 0, 0], area_um2: ow * h },
    ];
    design = {
      chip_type: 'modular',
      geometry: {
        unit: 'um',
        channel_height: h,
        continuous_channel_width: cw,
        continuous_channel_length: cl,
        dispersed_channel_width: dw,
        dispersed_channel_length: dl,
        outlet_width: ow,
        outlet_length: ol,
        inlet_port_diameter: safeInletPort,
        dispersed_inlet_port_diameter: safeBranchPort,
        outlet_port_diameter: safeOutletPort,
        transition_angle_deg: null,
        branch_angle_deg: 90,
        segments: [
          { kind: 'straight', length: cl, width: cw },
          {
            kind: 'side_inlet',
            side: 'both',
            width: dw,
            branch_length: dl,
            branch_angle_deg: 90,
            top_port_diameter: safeBranchPort,
            bottom_port_diameter: safeBranchPort,
          },
          { kind: 'taper', length: taperIn, width_start: cw, width_end: params.nozzle_width },
          { kind: 'straight', length: throatLen, width: params.nozzle_width },
          { kind: 'taper', length: taperOut, width_start: params.nozzle_width, width_end: ow },
          { kind: 'straight', length: Math.max(400, xOut - x3), width: ow },
        ],
        elements: null,
        pattern: null,
      },
      simulation: null,
    };
  } else {
    // Serpentine mixer
    const cycles = Math.max(1, Math.min(12, Math.round(params.serpentine_cycles)));
    const amp = Math.max(cw * 1.5, params.serpentine_amplitude);
    const pitch = Math.max(cw * 2.5, params.serpentine_pitch);
    const halfPitch = pitch / 2;

    const centerline: [number, number][] = [[-cl, 0], [0, 0]];
    let cx = 0;
    for (let i = 0; i < cycles; i++) {
      centerline.push([cx, amp]);
      cx += halfPitch;
      centerline.push([cx, amp]);
      centerline.push([cx, -amp]);
      cx += halfPitch;
      centerline.push([cx, -amp]);
    }
    centerline.push([cx, 0]);
    const endX = cx + ol;
    centerline.push([endX, 0]);

    outline = ribbonOutline(centerline, cw);
    ports = [
      { name: 'inlet_1', center_um: [-cl, 0, h / 2], normal: [-1, 0, 0], area_um2: cw * h },
      { name: 'outlet', center_um: [endX, 0, h / 2], normal: [1, 0, 0], area_um2: cw * h },
    ];
    design = {
      chip_type: 'modular',
      geometry: {
        unit: 'um',
        channel_height: h,
        continuous_channel_width: cw,
        continuous_channel_length: cl,
        dispersed_channel_width: null,
        dispersed_channel_length: null,
        outlet_width: cw,
        outlet_length: ol,
        inlet_port_diameter: safeInletPort,
        dispersed_inlet_port_diameter: null,
        outlet_port_diameter: safeInletPort,
        transition_angle_deg: null,
        branch_angle_deg: null,
        segments: [
          { kind: 'straight', length: cl, width: cw },
          {
            kind: 'serpentine',
            cycles,
            amplitude: amp,
            pitch,
            width: cw,
            corner_style: 'square',
          },
          { kind: 'straight', length: ol, width: cw },
        ],
        elements: null,
        pattern: null,
      },
      simulation: null,
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of outline) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const bboxWidth = Math.max(0, maxX - minX);
  const bboxHeight = Math.max(0, maxY - minY);
  const areaUm2 = polygonArea(outline);
  // 1 nL = 10^6 um^3
  const volumeNl = (areaUm2 * h) / 1e6;

  const shape: PreviewShape = { exterior: outline, holes: [] };
  const preview: PreviewData = {
    unit: 'um',
    outline,
    outlines: [outline],
    shapes: [shape],
    ports,
  };

  return {
    preview,
    design,
    bboxWidth,
    bboxHeight,
    areaUm2,
    volumeNl,
  };
}

/**
 * Generate a standards-compliant AutoCAD R12/R2000 ASCII DXF directly in the browser.
 * Units: micrometers ($INSUNITS = 13).
 */
export function buildDxfFromPreview(preview: PreviewData): string {
  const shapes: PreviewShape[] =
    preview.shapes && preview.shapes.length > 0
      ? preview.shapes
      : preview.outline && preview.outline.length >= 3
      ? [{ exterior: preview.outline, holes: [] }]
      : [];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of shapes) {
    for (const [x, y] of s.exterior) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0; maxX = 1000; minY = 0; maxY = 1000;
  }

  const lines: string[] = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1015',
    '9', '$INSUNITS', '70', '13',
    '9', '$EXTMIN', '10', minX.toFixed(4), '20', minY.toFixed(4), '30', '0.0',
    '9', '$EXTMAX', '10', maxX.toFixed(4), '20', maxY.toFixed(4), '30', '0.0',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
  ];

  const emitLoop = (pts: [number, number][], layer: string) => {
    if (pts.length < 3) return;
    lines.push(
      '0', 'LWPOLYLINE',
      '8', layer,
      '90', String(pts.length),
      '70', '1' // closed
    );
    for (const [x, y] of pts) {
      lines.push('10', x.toFixed(4), '20', y.toFixed(4));
    }
  };

  for (const shape of shapes) {
    emitLoop(shape.exterior, 'FLUID');
    for (const hole of shape.holes || []) {
      emitLoop(hole, 'HOLES');
    }
  }

  lines.push('0', 'ENDSEC', '0', 'EOF', '');
  return lines.join('\r\n');
}

export function triggerTextDownload(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}