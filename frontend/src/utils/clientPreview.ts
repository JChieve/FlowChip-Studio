import type {
  BlockChamber,
  BlockElement,
  BlockLinearArray,
  BlockPillarArray,
  Design,
  ModularSegment,
  PortInfo,
  PreviewData,
  PreviewShape,
} from '../types';

type Pt = [number, number];

function makeCirclePoly(cx: number, cy: number, radius: number, segments = 24): Pt[] {
  const r = Math.max(radius, 1);
  const pts: Pt[] = [];
  for (let i = 0; i < segments; i += 1) {
    const a = (2 * Math.PI * i) / segments;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

function makeRotatedRect(
  cx: number,
  cy: number,
  lengthX: number,
  widthY: number,
  angleDeg = 0
): Pt[] {
  const hl = Math.max(lengthX, 1) / 2;
  const hw = Math.max(widthY, 1) / 2;
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const corners: Pt[] = [
    [-hl, -hw],
    [hl, -hw],
    [hl, hw],
    [-hl, hw],
  ];
  return corners.map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}

function makeSegmentRibbon(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  wStart: number,
  wEnd = wStart
): Pt[] | null {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) return null;
  const nx = -dy / len;
  const ny = dx / len;
  const hs = Math.max(wStart, 1) / 2;
  const he = Math.max(wEnd, 1) / 2;
  return [
    [x1 + nx * hs, y1 + ny * hs],
    [x2 + nx * he, y2 + ny * he],
    [x2 - nx * he, y2 - ny * he],
    [x1 - nx * hs, y1 - ny * hs],
  ];
}

function makePolylineRibbonShapes(pts: Pt[], width: number): PreviewShape[] {
  if (pts.length < 2) return [];
  const shapes: PreviewShape[] = [];
  const w = Math.max(width, 1);
  for (let i = 0; i < pts.length - 1; i += 1) {
    const seg = makeSegmentRibbon(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, w);
    if (seg) shapes.push({ exterior: seg, holes: [] });
    if (i > 0 && i < pts.length - 1) {
      // Smooth corner join disc
      shapes.push({ exterior: makeCirclePoly(pts[i][0], pts[i][1], w / 2, 12), holes: [] });
    }
  }
  return shapes;
}

function buildSerpentinePoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  cycles: number,
  amplitude: number
): Pt[] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3 || cycles <= 0) {
    return [
      [x1, y1],
      [x2, y2],
    ];
  }
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const n = Math.max(1, Math.min(30, Math.round(cycles)));
  const halfStep = len / (n * 2);
  const amp = Math.max(amplitude, 10);

  const pts: Pt[] = [[x1, y1]];
  for (let i = 0; i < n; i += 1) {
    const sign = i % 2 === 0 ? 1 : -1;
    const t0 = i * 2 * halfStep;
    const t1 = t0 + halfStep;
    const t2 = t0 + 2 * halfStep;
    pts.push([x1 + ux * t0 + nx * sign * amp, y1 + uy * t0 + ny * sign * amp]);
    pts.push([x1 + ux * t1 + nx * sign * amp, y1 + uy * t1 + ny * sign * amp]);
    pts.push([x1 + ux * t1 - nx * sign * amp, y1 + uy * t1 - ny * sign * amp]);
    pts.push([x1 + ux * t2 - nx * sign * amp, y1 + uy * t2 - ny * sign * amp]);
  }
  pts.push([x2, y2]);
  return pts;
}

function translateShape(shape: PreviewShape, dx: number, dy: number): PreviewShape {
  return {
    exterior: shape.exterior.map(([x, y]) => [x + dx, y + dy]),
    holes: shape.holes.map((hole) => hole.map(([x, y]) => [x + dx, y + dy])),
  };
}

function pointInBox(px: number, py: number, box: { minX: number; maxX: number; minY: number; maxY: number }): boolean {
  return px >= box.minX && px <= box.maxX && py >= box.minY && py <= box.maxY;
}

function computeModularPreview(design: Design): PreviewData {
  const g = design.geometry;
  const h = g.channel_height || 50;
  const segments: ModularSegment[] =
    Array.isArray(g.segments) && g.segments.length > 0
      ? g.segments
      : [{ kind: 'straight', length: 600, width: 100 }];

  const shapes: PreviewShape[] = [];
  const ports: PortInfo[] = [];

  let cx = 0;
  let cy = 0;
  let angleRad = 0;
  let sideInletIndex = 2;

  const firstSeg = segments[0];
  const firstW = firstSeg?.width || firstSeg?.width_start || g.continuous_channel_width || 100;
  if (g.inlet_port_diameter && g.inlet_port_diameter > 0) {
    shapes.push({
      exterior: makeCirclePoly(0, 0, g.inlet_port_diameter / 2),
      holes: [],
    });
  }
  ports.push({
    name: 'inlet_1',
    center_um: [0, 0, h / 2],
    normal: [-1, 0, 0],
    area_um2: firstW * h,
    port_diameter_um: g.inlet_port_diameter ?? null,
    reservoir_center_um: g.inlet_port_diameter ? [0, 0, h / 2] : null,
  });

  let lastW = firstW;

  for (const seg of segments) {
    const kind = seg.kind || seg.type || 'straight';
    const ux = Math.cos(angleRad);
    const uy = Math.sin(angleRad);
    const nx = -uy;
    const ny = ux;

    if (kind === 'taper') {
      const len = seg.length || 400;
      const ws = seg.width_start || lastW;
      const we = seg.width_end || 50;
      const nx2 = cx + ux * len;
      const ny2 = cy + uy * len;
      const poly = makeSegmentRibbon(cx, cy, nx2, ny2, ws, we);
      if (poly) shapes.push({ exterior: poly, holes: [] });
      cx = nx2;
      cy = ny2;
      lastW = we;
    } else if (kind === 'serpentine') {
      const w = seg.width || lastW;
      const cycles = Math.max(1, Math.min(30, Math.round(seg.cycles || 3)));
      const amp = seg.amplitude || 250;
      const pitch = seg.pitch || 400;
      const totalLen = cycles * pitch;
      const nx2 = cx + ux * totalLen;
      const ny2 = cy + uy * totalLen;
      const pts = buildSerpentinePoints(cx, cy, nx2, ny2, cycles, amp);
      shapes.push(...makePolylineRibbonShapes(pts, w));
      cx = nx2;
      cy = ny2;
      lastW = w;
    } else if (kind === 'arc') {
      const len = seg.length || 500;
      const w = seg.width || lastW;
      const deg = seg.angle_deg ?? 90;
      const rad = (deg * Math.PI) / 180;
      if (Math.abs(rad) < 0.01) {
        const nx2 = cx + ux * len;
        const ny2 = cy + uy * len;
        const poly = makeSegmentRibbon(cx, cy, nx2, ny2, w, w);
        if (poly) shapes.push({ exterior: poly, holes: [] });
        cx = nx2;
        cy = ny2;
      } else {
        const radius = len / Math.abs(rad);
        const turnSign = rad >= 0 ? 1 : -1;
        const centerX = cx + nx * turnSign * radius;
        const centerY = cy + ny * turnSign * radius;
        const startTheta = Math.atan2(cy - centerY, cx - centerX);
        const steps = Math.max(8, Math.ceil(Math.abs(deg) / 10));
        const arcPts: Pt[] = [];
        for (let i = 0; i <= steps; i += 1) {
          const theta = startTheta + (rad * i) / steps;
          arcPts.push([centerX + Math.cos(theta) * radius, centerY + Math.sin(theta) * radius]);
        }
        shapes.push(...makePolylineRibbonShapes(arcPts, w));
        const endPt = arcPts[arcPts.length - 1];
        cx = endPt[0];
        cy = endPt[1];
        angleRad += rad;
      }
      lastW = w;
    } else if (kind === 'side_inlet') {
      const side = seg.side === 'bottom' || seg.side === 'both' ? seg.side : 'top';
      const bw = seg.width || lastW;
      const bl = seg.branch_length || 500;
      const bDeg = seg.branch_angle_deg ?? 90;
      const sides: Array<'top' | 'bottom'> = side === 'both' ? ['top', 'bottom'] : [side];

      // Small junction span along main axis so side branch connects cleanly
      const jSpan = Math.max(bw, lastW);
      const midX = cx + ux * (jSpan / 2);
      const midY = cy + uy * (jSpan / 2);
      const jEndX = cx + ux * jSpan;
      const jEndY = cy + uy * jSpan;
      const jPoly = makeSegmentRibbon(cx, cy, jEndX, jEndY, lastW, lastW);
      if (jPoly) shapes.push({ exterior: jPoly, holes: [] });

      for (const s of sides) {
        const sign = s === 'top' ? 1 : -1;
        const branchAngle = angleRad + sign * (((180 - bDeg) * Math.PI) / 180);
        const bx = midX + Math.cos(branchAngle) * bl;
        const by = midY + Math.sin(branchAngle) * bl;
        const bPoly = makeSegmentRibbon(midX, midY, bx, by, bw, bw);
        if (bPoly) shapes.push({ exterior: bPoly, holes: [] });
        const portDiam =
          s === 'top'
            ? seg.top_port_diameter ?? seg.port_diameter ?? null
            : seg.bottom_port_diameter ?? seg.port_diameter ?? null;
        if (portDiam && portDiam > 0) {
          shapes.push({ exterior: makeCirclePoly(bx, by, portDiam / 2), holes: [] });
        }
        ports.push({
          name: `inlet_${sideInletIndex}`,
          center_um: [bx, by, h / 2],
          normal: [Math.cos(branchAngle), Math.sin(branchAngle), 0],
          area_um2: bw * h,
          port_diameter_um: portDiam,
          reservoir_center_um: portDiam ? [bx, by, h / 2] : null,
        });
        sideInletIndex += 1;
      }

      cx = jEndX;
      cy = jEndY;
    } else {
      const len = seg.length || 500;
      const w = seg.width || lastW;
      const nx2 = cx + ux * len;
      const ny2 = cy + uy * len;
      const poly = makeSegmentRibbon(cx, cy, nx2, ny2, w, w);
      if (poly) shapes.push({ exterior: poly, holes: [] });
      cx = nx2;
      cy = ny2;
      lastW = w;
    }
  }

  if (g.outlet_port_diameter && g.outlet_port_diameter > 0) {
    shapes.push({
      exterior: makeCirclePoly(cx, cy, g.outlet_port_diameter / 2),
      holes: [],
    });
  }
  ports.push({
    name: 'outlet',
    center_um: [cx, cy, h / 2],
    normal: [Math.cos(angleRad), Math.sin(angleRad), 0],
    area_um2: lastW * h,
    port_diameter_um: g.outlet_port_diameter ?? null,
    reservoir_center_um: g.outlet_port_diameter ? [cx, cy, h / 2] : null,
  });

  const outline = shapes[0]?.exterior ?? [
    [0, -50],
    [600, -50],
    [600, 50],
    [0, 50],
  ];
  return {
    unit: 'um',
    outline,
    outlines: shapes.map((s) => s.exterior),
    shapes,
    ports,
  };
}

function computeBlocksPreview(design: Design): PreviewData {
  const g = design.geometry;
  const h = g.channel_height || 100;
  const elements: BlockElement[] = Array.isArray(g.elements) ? g.elements : [];

  const anchors = new Map<string, Pt>();
  const baseShapes: PreviewShape[] = [];
  const basePorts: PortInfo[] = [];
  const chamberRefs: Array<{
    shapeIdx: number;
    box: { minX: number; maxX: number; minY: number; maxY: number };
  }> = [];
  const pillarArrays: BlockPillarArray[] = [];

  const resolvePos = (el: { x?: number; y?: number; anchor_to?: string | null; dx?: number; dy?: number }): Pt => {
    if (el.anchor_to && anchors.has(el.anchor_to)) {
      const [ax, ay] = anchors.get(el.anchor_to)!;
      return [ax + (el.dx || 0), ay + (el.dy || 0)];
    }
    return [(el.x || 0) + (el.dx || 0), (el.y || 0) + (el.dy || 0)];
  };

  // Pass 1: Non-channel, non-pillar elements (register anchors & shapes)
  for (const el of elements) {
    if (el.kind === 'channel') continue;
    if (el.kind === 'pillar_array') {
      pillarArrays.push(el);
      continue;
    }

    const [px, py] = resolvePos(el);

    if (el.kind === 'well') {
      anchors.set(el.id, [px, py]);
      const d = Math.max(el.diameter || 400, 10);
      baseShapes.push({ exterior: makeCirclePoly(px, py, d / 2), holes: [] });
      if (el.is_port) {
        basePorts.push({
          name: el.id,
          center_um: [px, py, h / 2],
          normal: [0, 0, 1],
          area_um2: Math.PI * (d / 2) * (d / 2),
          port_diameter_um: d,
          reservoir_center_um: [px, py, h / 2],
        });
      }
    } else if (el.kind === 'node') {
      anchors.set(el.id, [px, py]);
      const d = el.port_diameter && el.port_diameter > 0 ? el.port_diameter : null;
      if (d) {
        baseShapes.push({ exterior: makeCirclePoly(px, py, d / 2), holes: [] });
      }
      if (el.is_port || d !== null) {
        basePorts.push({
          name: el.id,
          center_um: [px, py, h / 2],
          normal: [0, 0, 1],
          area_um2: d ? Math.PI * (d / 2) * (d / 2) : 100 * h,
          port_diameter_um: d,
          reservoir_center_um: d ? [px, py, h / 2] : null,
        });
      }
    } else if (el.kind === 'chamber') {
      const ch = el as BlockChamber;
      const lenX = Math.max(ch.length || 1000, 10);
      const widY = Math.max(ch.width || 600, 10);
      const deg = ch.angle_deg || 0;
      const rad = (deg * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      anchors.set(ch.id, [px, py]);
      anchors.set(`${ch.id}_left`, [px - (lenX / 2) * c, py - (lenX / 2) * s]);
      anchors.set(`${ch.id}_right`, [px + (lenX / 2) * c, py + (lenX / 2) * s]);
      anchors.set(`${ch.id}_top`, [px - (widY / 2) * s, py + (widY / 2) * c]);
      anchors.set(`${ch.id}_bottom`, [px + (widY / 2) * s, py - (widY / 2) * c]);

      const shapeIdx = baseShapes.length;
      baseShapes.push({
        exterior: makeRotatedRect(px, py, lenX, widY, deg),
        holes: [],
      });
      chamberRefs.push({
        shapeIdx,
        box: {
          minX: px - lenX / 2,
          maxX: px + lenX / 2,
          minY: py - widY / 2,
          maxY: py + widY / 2,
        },
      });
    } else if (el.kind === 'linear_array') {
      const arr = el as BlockLinearArray;
      const cxCount = Math.max(1, Math.round(arr.count_x ?? 1));
      const cyCount = Math.max(1, Math.round(arr.count_y ?? 1));
      const pitchX = arr.pitch_x ?? 1000;
      const pitchY = arr.pitch_y ?? 1000;
      const ox = px - ((cxCount - 1) * pitchX) / 2;
      const oy = py - ((cyCount - 1) * pitchY) / 2;

      for (let ix = 0; ix < cxCount; ix += 1) {
        for (let iy = 0; iy < cyCount; iy += 1) {
          const nx = ox + ix * pitchX;
          const ny = oy + iy * pitchY;
          const id = `${arr.prefix}_${ix}_${iy}`;
          anchors.set(id, [nx, ny]);

          if (arr.template.kind === 'chamber') {
            const len = arr.template.length || 600;
            const wid = arr.template.width || 400;
            baseShapes.push({
              exterior: makeRotatedRect(nx, ny, len, wid, arr.template.angle_deg || 0),
              holes: [],
            });
          } else {
            const diam = arr.template.diameter || 600;
            baseShapes.push({ exterior: makeCirclePoly(nx, ny, diam / 2), holes: [] });
            if (arr.template.is_port) {
              basePorts.push({
                name: id,
                center_um: [nx, ny, h / 2],
                normal: [0, 0, 1],
                area_um2: Math.PI * (diam / 2) * (diam / 2),
                port_diameter_um: diam,
                reservoir_center_um: [nx, ny, h / 2],
              });
            }
          }

          if (arr.connect_x_width && arr.connect_x_width > 0 && ix > 0) {
            const prevX = ox + (ix - 1) * pitchX;
            const poly = makeSegmentRibbon(prevX, ny, nx, ny, arr.connect_x_width);
            if (poly) baseShapes.push({ exterior: poly, holes: [] });
          }
          if (arr.connect_y_width && arr.connect_y_width > 0 && iy > 0) {
            const prevY = oy + (iy - 1) * pitchY;
            const poly = makeSegmentRibbon(nx, prevY, nx, ny, arr.connect_y_width);
            if (poly) baseShapes.push({ exterior: poly, holes: [] });
          }
        }
      }
    } else if (el.kind === 'spiral') {
      const turns = Math.max(0.25, el.turns || 2);
      const r0 = Math.max(el.inner_radius || 1000, 100);
      const pitch = Math.max(el.pitch || 500, 50);
      const w = Math.max(el.width || 200, 10);
      const dir = el.direction === 'cw' ? -1 : 1;
      const startRad = ((el.start_angle_deg || 0) * Math.PI) / 180;
      const totalSteps = Math.max(24, Math.ceil(turns * 36));
      const pts: Pt[] = [];
      for (let i = 0; i <= totalSteps; i += 1) {
        const frac = i / totalSteps;
        const theta = startRad + dir * frac * turns * 2 * Math.PI;
        const r = r0 + frac * turns * pitch;
        pts.push([px + Math.cos(theta) * r, py + Math.sin(theta) * r]);
      }
      baseShapes.push(...makePolylineRibbonShapes(pts, w));
      const firstPt = pts[0];
      const lastPt = pts[pts.length - 1];
      anchors.set(el.id, [px, py]);
      anchors.set(`${el.id}_in`, firstPt);
      anchors.set(`${el.id}_start`, firstPt);
      anchors.set(`${el.id}_out`, lastPt);
      anchors.set(`${el.id}_end`, lastPt);
    } else if (el.kind === 'bifurcation_tree') {
      const levels = Math.max(1, Math.min(5, Math.round(el.levels || 2)));
      const w = Math.max(el.width || 100, 10);
      const stageLen = el.stage_length || 800;
      const leafPitch = el.leaf_pitch || 400;
      const dir = el.direction || 'right';
      const dxSign = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
      const dySign = dir === 'down' ? -1 : dir === 'up' ? 1 : 0;
      const isHoriz = dxSign !== 0;

      anchors.set(el.id, [px, py]);
      anchors.set(`${el.id}_in`, [px, py]);

      let frontier: Pt[] = [[px, py]];
      for (let lv = 0; lv < levels; lv += 1) {
        const nextFrontier: Pt[] = [];
        const spread = leafPitch * Math.pow(2, levels - lv - 2);
        for (const [fx, fy] of frontier) {
          const midX = fx + (isHoriz ? dxSign * stageLen * 0.45 : 0);
          const midY = fy + (!isHoriz ? dySign * stageLen * 0.45 : 0);
          const trunkPoly = makeSegmentRibbon(fx, fy, midX, midY, lv === 0 && el.trunk_width ? el.trunk_width : w);
          if (trunkPoly) baseShapes.push({ exterior: trunkPoly, holes: [] });

          for (const branchSign of [-1, 1]) {
            const bx = isHoriz ? fx + dxSign * stageLen : fx + branchSign * spread;
            const by = isHoriz ? fy + branchSign * spread : fy + dySign * stageLen;
            const bPoly = makeSegmentRibbon(midX, midY, bx, by, w);
            if (bPoly) baseShapes.push({ exterior: bPoly, holes: [] });
            nextFrontier.push([bx, by]);
          }
        }
        frontier = nextFrontier;
      }
      frontier.forEach((pt, idx) => {
        anchors.set(`${el.id}_leaf_${idx}`, pt);
      });
    } else if (el.kind === 'gradient_tree') {
      const inlets = Math.max(2, Math.min(6, Math.round(el.inlets || 2)));
      const stages = Math.max(1, Math.min(5, Math.round(el.stages || 2)));
      const w = Math.max(el.channel_width || 100, 10);
      const pitchY = el.pitch_y || 600;
      const stageLen = el.stage_length || 1000;
      const dirSign = el.direction === 'left' ? -1 : 1;
      anchors.set(el.id, [px, py]);

      let prevNodes: Pt[] = Array.from({ length: inlets }, (_, i) => [
        px,
        py + (i - (inlets - 1) / 2) * pitchY,
      ]);
      prevNodes.forEach((pt, i) => anchors.set(`${el.id}_in_${i}`, pt));

      for (let st = 1; st <= stages; st += 1) {
        const count = inlets + st;
        const x = px + dirSign * st * stageLen;
        const curNodes: Pt[] = Array.from({ length: count }, (_, i) => [
          x,
          py + (i - (count - 1) / 2) * pitchY,
        ]);
        for (let i = 0; i < prevNodes.length; i += 1) {
          const p0 = prevNodes[i];
          const c0 = curNodes[i];
          const c1 = curNodes[i + 1];
          const r0 = makeSegmentRibbon(p0[0], p0[1], c0[0], c0[1], w);
          const r1 = makeSegmentRibbon(p0[0], p0[1], c1[0], c1[1], w);
          if (r0) baseShapes.push({ exterior: r0, holes: [] });
          if (r1) baseShapes.push({ exterior: r1, holes: [] });
        }
        prevNodes = curNodes;
      }
      prevNodes.forEach((pt, i) => anchors.set(`${el.id}_out_${i}`, pt));
    }
  }

  // Pass 2: Pillar arrays -> punch holes into enclosing chamber if found, otherwise draw pillar shapes
  for (const pa of pillarArrays) {
    const [px, py] = resolvePos(pa);
    const cxCount = Math.max(1, Math.min(40, Math.round(pa.count_x ?? 1)));
    const cyCount = Math.max(1, Math.min(40, Math.round(pa.count_y ?? 1)));
    const pitchX = pa.pitch_x ?? 200;
    const pitchY = pa.pitch_y ?? 200;
    const staggerX = pa.stagger_x ?? 0;
    const colShiftY = pa.col_shift_y ?? 0;
    const ox = px - ((cxCount - 1) * pitchX) / 2;
    const oy = py - ((cyCount - 1) * pitchY) / 2;

    const ownerChamber = chamberRefs.find((ref) => pointInBox(px, py, ref.box));

    for (let ix = 0; ix < cxCount; ix += 1) {
      for (let iy = 0; iy < cyCount; iy += 1) {
        const sx = ox + ix * pitchX + (iy % 2 === 1 ? staggerX : 0);
        const sy = oy + iy * pitchY + ix * colShiftY;
        const poly =
          pa.shape === 'rect'
            ? makeRotatedRect(
                sx,
                sy,
                pa.pillar_length || pa.diameter || 100,
                pa.pillar_width || pa.diameter || 100,
                pa.angle_deg || 0
              )
            : makeCirclePoly(sx, sy, (pa.diameter || 80) / 2, 12);

        if (ownerChamber && pointInBox(sx, sy, ownerChamber.box)) {
          baseShapes[ownerChamber.shapeIdx].holes.push(poly);
        } else {
          baseShapes.push({ exterior: poly, holes: [] });
        }
      }
    }
  }

  // Pass 3: Channels
  for (const el of elements) {
    if (el.kind !== 'channel') continue;
    const fromPt = anchors.get(el.from_id);
    const toPt = anchors.get(el.to_id);
    if (!fromPt || !toPt) continue;

    const w = Math.max(el.width || 100, 10);
    const wps: Pt[] = (el.waypoints || []).map((wp) => [wp.x, wp.y]);
    const pathPts: Pt[] = [fromPt, ...wps, toPt];

    if (el.style === 'taper' && pathPts.length === 2) {
      const poly = makeSegmentRibbon(
        fromPt[0],
        fromPt[1],
        toPt[0],
        toPt[1],
        el.width_start || w,
        el.width_end || w
      );
      if (poly) baseShapes.push({ exterior: poly, holes: [] });
    } else if (el.style === 'serpentine' && pathPts.length === 2) {
      const serpPts = buildSerpentinePoints(
        fromPt[0],
        fromPt[1],
        toPt[0],
        toPt[1],
        el.cycles || 3,
        el.amplitude || 200
      );
      baseShapes.push(...makePolylineRibbonShapes(serpPts, w));
    } else {
      baseShapes.push(...makePolylineRibbonShapes(pathPts, w));
    }
  }

  // Pattern replication
  const pat = g.pattern;
  const patX = Math.max(1, Math.round(pat?.count_x ?? 1));
  const patY = Math.max(1, Math.round(pat?.count_y ?? 1));
  const patPitchX = pat?.pitch_x ?? 1000;
  const patPitchY = pat?.pitch_y ?? 1000;

  const finalShapes: PreviewShape[] = [];
  const finalPorts: PortInfo[] = [];

  if (patX === 1 && patY === 1) {
    finalShapes.push(...baseShapes);
    finalPorts.push(...basePorts);
  } else {
    const ox = -((patX - 1) * patPitchX) / 2;
    const oy = -((patY - 1) * patPitchY) / 2;
    for (let ix = 0; ix < patX; ix += 1) {
      for (let iy = 0; iy < patY; iy += 1) {
        const dx = ox + ix * patPitchX;
        const dy = oy + iy * patPitchY;
        const suffix =
          patX > 1 && patY > 1
            ? `_c${ix}_r${iy}`
            : patX > 1
            ? `_c${ix}`
            : `_r${iy}`;
        for (const s of baseShapes) {
          finalShapes.push(translateShape(s, dx, dy));
        }
        for (const p of basePorts) {
          finalPorts.push({
            ...p,
            name: `${p.name}${suffix}`,
            center_um: [p.center_um[0] + dx, p.center_um[1] + dy, p.center_um[2]],
            reservoir_center_um: p.reservoir_center_um
              ? [
                  p.reservoir_center_um[0] + dx,
                  p.reservoir_center_um[1] + dy,
                  p.reservoir_center_um[2],
                ]
              : null,
          });
        }
      }
    }
  }

  const outline = finalShapes[0]?.exterior ?? [
    [-500, -50],
    [500, -50],
    [500, 50],
    [-500, 50],
  ];

  return {
    unit: 'um',
    outline,
    outlines: finalShapes.map((s) => s.exterior),
    shapes: finalShapes,
    ports: finalPorts,
  };
}

export function computeClientPreview(design: Design): PreviewData {
  if (design.chip_type === 'modular') {
    return computeModularPreview(design);
  }
  if (design.chip_type === 'blocks') {
    return computeBlocksPreview(design);
  }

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
    const outline: Pt[] = [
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
    const pts: Pt[] = [
      [-cl, -halfCw],
      [-cl, halfCw],
    ];
    if (topRightY > halfCw) {
      pts.push([-overlap, halfCw], [-overlap, topRightY]);
    }
    pts.push([-halfDw, topRightY], [-halfDw, dl], [halfDw, dl], [halfDw, topRightY]);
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

  const outline: Pt[] = [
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
