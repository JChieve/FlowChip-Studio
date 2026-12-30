import React, { useState, useRef, useLayoutEffect, useEffect } from 'react';
import {
  Crosshair,
  Hand,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Ruler,
} from 'lucide-react';
import { Design, PreviewData, PreviewShape } from '../types';

interface ChipCanvasProps {
  mode: 'preview' | 'simulation';
  design: Design;
  previewData?: PreviewData | null;
  preferServerOutline?: boolean;
  versionLabel: string;
  geometryId?: string | null;
  simConverged?: boolean;
  simStatusText?: string;
  simField?: 'velocity' | 'pressure' | 'streamlines';
  onChangeSimField?: (field: 'velocity' | 'pressure' | 'streamlines') => void;
  simImageUrls?: {
    velocity?: string;
    pressure?: string;
    streamlines?: string;
  };
  onSwitchTo3D?: () => void;
}

function estimateTextWidth(text: string, fontSize = 11): number {
  const scale = fontSize / 11;
  let width = 0;
  for (const ch of Array.from(text)) {
    if (/[\u3000-\u9fff]/.test(ch)) {
      width += 10.6 * scale;
    } else if (/[Ø∅μ×·]/.test(ch)) {
      width += 7.6 * scale;
    } else if (/[A-Z0-9]/.test(ch)) {
      width += 6.6 * scale;
    } else if (ch === ' ') {
      width += 4.0 * scale;
    } else {
      width += 5.8 * scale;
    }
  }
  return width;
}

function ringToPathD(pts: [number, number][]): string {
  if (pts.length < 3) return '';
  let d = `M${pts[0][0].toFixed(2)},${pts[0][1].toFixed(2)}`;
  for (let i = 1; i < pts.length; i++) {
    d += `L${pts[i][0].toFixed(2)},${pts[i][1].toFixed(2)}`;
  }
  return `${d}Z`;
}

function sampleOutlinePoints(pts: [number, number][], stepPx = 9): [number, number][] {
  const samples: [number, number][] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % n];
    const len = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(1, Math.ceil(len / stepPx));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      samples.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]);
    }
  }
  return samples;
}

function distPointToBox(
  qx: number,
  qy: number,
  bx: number,
  by: number,
  hw: number,
  hh: number
): number {
  const dx = Math.max(0, Math.abs(qx - bx) - hw);
  const dy = Math.max(0, Math.abs(qy - by) - hh);
  return Math.hypot(dx, dy);
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const cross = (
    p1x: number,
    p1y: number,
    p2x: number,
    p2y: number,
    p3x: number,
    p3y: number
  ) => (p3y - p1y) * (p2x - p1x) - (p2y - p1y) * (p3x - p1x);
  const d1 = cross(ax, ay, bx, by, cx, cy);
  const d2 = cross(ax, ay, bx, by, dx, dy);
  const d3 = cross(cx, cy, dx, dy, ax, ay);
  const d4 = cross(cx, cy, dx, dy, bx, by);
  return (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  );
}

function normalizePreviewShapes(previewData?: PreviewData | null): PreviewShape[] {
  if (!previewData) return [];
  if (Array.isArray(previewData.shapes) && previewData.shapes.length > 0) {
    return previewData.shapes
      .filter((s) => Array.isArray(s?.exterior) && s.exterior.length >= 3)
      .map((s) => ({
        exterior: s.exterior,
        holes: Array.isArray(s.holes)
          ? s.holes.filter((h) => Array.isArray(h) && h.length >= 3)
          : [],
        layer: s.layer,
        z_bottom: s.z_bottom,
        z_top: s.z_top,
        kind: s.kind,
        color: s.color,
      }));
  }
  if (Array.isArray(previewData.outlines) && previewData.outlines.length > 0) {
    return previewData.outlines
      .filter((poly) => Array.isArray(poly) && poly.length >= 3)
      .map((exterior) => ({ exterior, holes: [] }));
  }
  if (Array.isArray(previewData.outline) && previewData.outline.length >= 3) {
    return [{ exterior: previewData.outline, holes: [] }];
  }
  return [];
}

function splitPatternSuffix(name: string): { base: string; patternSuffix: string } {
  const match = name.match(/(_c\d+_r\d+|_c\d+|_r\d+)$/);
  if (!match) return { base: name, patternSuffix: '' };
  return {
    base: name.slice(0, -match[1].length),
    patternSuffix: match[1],
  };
}

function isOutletPort(name: string): boolean {
  const { base } = splitPatternSuffix(name);
  return /^(?:w_)?(?:outlet|output|out|waste|collect|drain)(?:$|[_-]|\d)/i.test(base);
}

function extractGenericPortToken(base: string, role: 'inlet' | 'outlet'): string | null {
  const re =
    role === 'inlet'
      ? /^(?:w_)?(?:inlet|input|in)(?:$|[_-](.+)|(\d+))$/i
      : /^(?:w_)?(?:outlet|output|out)(?:$|[_-](.+)|(\d+))$/i;
  const match = base.match(re);
  if (!match) return null;
  return match[1] ?? match[2] ?? '';
}

export const ChipCanvas: React.FC<ChipCanvasProps> = ({
  mode,
  design,
  previewData,
  preferServerOutline = false,
  versionLabel,
  geometryId,
  simConverged = false,
  simStatusText,
  simField = 'velocity',
  onChangeSimField,
  simImageUrls,
  onSwitchTo3D,
}) => {
  const [panMode, setPanMode] = useState<boolean>(false);
  const [zoom, setZoom] = useState<number>(100);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [showDims, setShowDims] = useState<boolean>(true);
  const [dimMenuOpen, setDimMenuOpen] = useState<boolean>(false);
  const [dimOverrides, setDimOverrides] = useState<Record<string, boolean>>({});
  const [measureMode, setMeasureMode] = useState<boolean>(false);
  const [measureStart, setMeasureStart] = useState<{ x: number; y: number } | null>(null);
  const [measureEnd, setMeasureEnd] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setMeasureStart(null);
    setMeasureEnd(null);
    setDimOverrides({});
    setDimMenuOpen(false);
  }, [previewData]);

  const getAnnId = (ann: NonNullable<PreviewData['annotations']>[number], idx: number) =>
    ann.id || `ann-${idx}`;
  const isAnnEnabled = (ann: NonNullable<PreviewData['annotations']>[number], idx: number) => {
    const id = getAnnId(ann, idx);
    if (Object.prototype.hasOwnProperty.call(dimOverrides, id)) {
      return Boolean(dimOverrides[id]);
    }
    return ann.recommended !== false;
  };

  useEffect(() => {
    if (!measureMode && !dimMenuOpen) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (dimMenuOpen) {
          setDimMenuOpen(false);
        } else if (measureStart || measureEnd) {
          setMeasureStart(null);
          setMeasureEnd(null);
        } else {
          setMeasureMode(false);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [measureMode, measureStart, measureEnd, dimMenuOpen]);
  const [hiddenLayers, setHiddenLayers] = useState<Record<string, boolean>>({});
  const [measuredWidths, setMeasuredWidths] = useState<Record<string, number>>({});
  const [cursorUm, setCursorUm] = useState<{ x: number; y: number } | null>(null);
  const [canvasTick, setCanvasTick] = useState(0);
  const measuredWidthsRef = useRef<Record<string, number>>({});
  const canvasContainerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const worldMapRef = useRef<{ cx: number; cy: number; centerX: number; centerY: number; scale: number } | null>(null);
  const textRefs = useRef<Record<string, SVGTextElement | null>>({});
  const dimTextRef = useRef<SVGTextElement | null>(null);
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const chipTypeStr = String(design.chip_type);
  const isModular = chipTypeStr === 'modular';
  const isBlocks = chipTypeStr === 'blocks';
  const isScript = chipTypeStr === 'script';
  const isCustomLayout = isModular || isBlocks || isScript;
  const simDimension = design.simulation?.dimension || '2D';

  const g = design.geometry;
  const cw = g.continuous_channel_width || 100;
  const dw = g.dispersed_channel_width ?? 100;
  const ow = g.outlet_width || 150;
  const cl = g.continuous_channel_length || 1000;
  const dl = g.dispersed_channel_length ?? 800;
  const ol = g.outlet_length || 1000;
  const h = g.channel_height || 50;
  const totalLen = Math.round(cl + ol);
  const safeId = (geometryId || 'default').replace(/[^a-zA-Z0-9_-]/g, '');

  const serverShapes = normalizePreviewShapes(previewData);
  const hasServerShapes = serverShapes.length > 0;
  const allPreviewPorts = previewData?.ports ?? [];
  const hasZeroBasedInlet = allPreviewPorts.some((p) => {
    const { base } = splitPatternSuffix(p.name);
    return extractGenericPortToken(base, 'inlet') === '0';
  });
  const hasZeroBasedOutlet = allPreviewPorts.some((p) => {
    const { base } = splitPatternSuffix(p.name);
    return extractGenericPortToken(base, 'outlet') === '0';
  });

  useLayoutEffect(() => {
    const next: Record<string, number> = {};
    const prev = measuredWidthsRef.current;
    let changed = false;

    for (const [key, el] of Object.entries(textRefs.current)) {
      if (!el) continue;
      try {
        const w = Math.ceil(el.getBBox().width);
        if (w > 0) {
          next[key] = w;
          if (Math.abs((prev[key] ?? 0) - w) > 0.5) {
            changed = true;
          }
        }
      } catch {
        // 不可见时忽略 getBBox 异常
      }
    }

    if (dimTextRef.current) {
      try {
        const dwBox = Math.ceil(dimTextRef.current.getBBox().width);
        if (dwBox > 0) {
          next.__dim__ = dwBox;
          if (Math.abs((prev.__dim__ ?? 0) - dwBox) > 0.5) {
            changed = true;
          }
        }
      } catch {
        // 忽略
      }
    }

    if (changed) {
      measuredWidthsRef.current = next;
      setMeasuredWidths(next);
    }
  }, [previewData, design, showDims, mode]);

  const zoomPanRef = useRef({ zoom, pan });
  zoomPanRef.current = { zoom, pan };
  const annLayoutCacheRef = useRef<{
    previewData: PreviewData | null | undefined;
    key: string;
    elements: React.ReactNode;
  } | null>(null);

  useEffect(() => {
    const el = canvasContainerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (mode === 'simulation') return;
      if ((e.target as HTMLElement | null)?.closest('.canvas-dim-popover')) return;
      e.preventDefault();
      const { zoom: curZoom, pan: curPan } = zoomPanRef.current;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const nextZoom = Math.max(25, Math.min(20000, Math.round(curZoom * factor)));
      if (nextZoom === curZoom) return;
      const rect = el.getBoundingClientRect();
      const dx = e.clientX - (rect.left + rect.width / 2);
      const dy = e.clientY - (rect.top + rect.height / 2);
      const ratio = nextZoom / curZoom;
      const nextPan = {
        x: dx - (dx - curPan.x) * ratio,
        y: dy - (dy - curPan.y) * ratio,
      };
      zoomPanRef.current = { zoom: nextZoom, pan: nextPan };
      setZoom(nextZoom);
      setPan(nextPan);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [mode, simConverged]);

  const screenToWorldUm = (clientX: number, clientY: number, snapToVertex = false): { x: number; y: number } | null => {
    const map = worldMapRef.current;
    const svgEl = svgRef.current;
    if (mode !== 'preview' || !map || !svgEl) return null;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const baseS = Math.min(rect.width / 600, rect.height / 380);
    const { zoom: curZ, pan: curP } = zoomPanRef.current;
    const effS = baseS * Math.max(0.25, curZ / 100);
    if (effS <= 0) return null;
    const vx = 300 + (clientX - (rect.left + rect.width / 2) - curP.x) / effS;
    const vy = 190 + (clientY - (rect.top + rect.height / 2) - curP.y) / effS;
    const xUm = map.cx + (vx - map.centerX) / map.scale;
    const yUm = -(map.cy + (vy - map.centerY) / map.scale);
    if (!Number.isFinite(xUm) || !Number.isFinite(yUm)) return null;
    if (!snapToVertex || serverShapes.length === 0) return { x: xUm, y: yUm };
    // Auto-snap to nearest fluid outline/hole vertex within 10 screen pixels
    const snapUm = 10 / (effS * map.scale);
    let bestD = snapUm;
    let bestPt: { x: number; y: number } | null = null;
    for (const sh of serverShapes) {
      if (sh.layer === 'alignment' || sh.kind === 'alignment') continue;
      for (const ring of [sh.exterior, ...sh.holes]) {
        for (const pt of ring) {
          const d = Math.hypot(pt[0] - xUm, pt[1] - yUm);
          if (d < bestD) {
            bestD = d;
            bestPt = { x: pt[0], y: pt[1] };
          }
        }
      }
    }
    return bestPt ?? { x: xUm, y: yUm };
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (mode === 'simulation') return;
    // Do not hijack clicks on floating toolbar buttons, mode switcher, or badges
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, .canvas-toolbar, .canvas-mode-switch, .canvas-info, .canvas-layer-legend, .canvas-hud-left')) {
      return;
    }
    if (measureMode && e.button === 0) {
      e.preventDefault();
      const pt = screenToWorldUm(e.clientX, e.clientY, true);
      if (pt) {
        if (!measureStart || measureEnd) {
          setMeasureStart(pt);
          setMeasureEnd(null);
        } else {
          setMeasureEnd(pt);
        }
      }
      return;
    }
    // Allow direct left-click pan when zoomed in (>100%) or panMode enabled, plus middle-click anytime
    const allowLeftPan = e.button === 0 && (panMode || zoom > 100);
    if (!allowLeftPan && e.button !== 1) return;
    e.preventDefault();
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  useEffect(() => {
    const el = canvasContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setCanvasTick((t) => t + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, [mode, simConverged]);

  const handleMouseMove = (e: React.MouseEvent) => {
    if (dragRef.current.active) {
      const nextPan = {
        x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
        y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
      };
      zoomPanRef.current = { zoom: zoomPanRef.current.zoom, pan: nextPan };
      setPan(nextPan);
    }
    const map = worldMapRef.current;
    const svgEl = svgRef.current;
    if (mode === 'preview' && map && svgEl) {
      const rect = svgEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const baseS = Math.min(rect.width / 600, rect.height / 380);
        const { zoom: curZ, pan: curP } = zoomPanRef.current;
        const effS = baseS * Math.max(0.25, curZ / 100);
        if (effS > 0) {
          const vx = 300 + (e.clientX - (rect.left + rect.width / 2) - curP.x) / effS;
          const vy = 190 + (e.clientY - (rect.top + rect.height / 2) - curP.y) / effS;
          const xUm = map.cx + (vx - map.centerX) / map.scale;
          const yUm = -(map.cy + (vy - map.centerY) / map.scale);
          if (Number.isFinite(xUm) && Number.isFinite(yUm)) {
            setCursorUm({ x: xUm, y: yUm });
          }
        }
      }
    }
  };

  const handleMouseUp = () => {
    dragRef.current.active = false;
  };

  const handleMouseLeave = () => {
    dragRef.current.active = false;
    setCursorUm(null);
  };

  const resetView = () => {
    zoomPanRef.current = { zoom: 100, pan: { x: 0, y: 0 } };
    setZoom(100);
    setPan({ x: 0, y: 0 });
  };

  const stepZoom = (factor: number) => {
    const { zoom: curZoom, pan: curPan } = zoomPanRef.current;
    const nextZoom = Math.max(25, Math.min(20000, Math.round(curZoom * factor)));
    if (nextZoom === curZoom) return;
    const ratio = nextZoom / curZoom;
    const nextPan = { x: curPan.x * ratio, y: curPan.y * ratio };
    zoomPanRef.current = { zoom: nextZoom, pan: nextPan };
    setZoom(nextZoom);
    setPan(nextPan);
  };

  const getPortLabel = (name: string) => {
    const { base, patternSuffix } = splitPatternSuffix(name);
    const suffixTag = patternSuffix ? ` ${patternSuffix.slice(1)}` : '';

    if (base === 'inlet_1' && design.chip_type === 'T_junction') {
      return `入口 A · 连续相${suffixTag}`;
    }
    if (base === 'inlet_2' && design.chip_type === 'T_junction') {
      return `入口 B · 分散相${suffixTag}`;
    }

    const inToken = extractGenericPortToken(base, 'inlet');
    if (inToken !== null) {
      if (inToken === '') return `入口${suffixTag}`;
      if (/^\d+$/.test(inToken)) {
        const num = Number(inToken) + (hasZeroBasedInlet ? 1 : 0);
        return `入口 ${num}${suffixTag}`;
      }
      if (/^[a-z]$/i.test(inToken)) {
        const num = inToken.toLowerCase().charCodeAt(0) - 96;
        return `入口 ${num}${suffixTag}`;
      }
      return `入口 ${inToken}${suffixTag}`;
    }

    const outToken = extractGenericPortToken(base, 'outlet');
    if (outToken !== null) {
      if (outToken === '') return `出口${suffixTag}`;
      if (/^\d+$/.test(outToken)) {
        const num = Number(outToken) + (hasZeroBasedOutlet ? 1 : 0);
        return `出口 ${num}${suffixTag}`;
      }
      if (/^[a-z]$/i.test(outToken)) {
        const num = outToken.toLowerCase().charCodeAt(0) - 96;
        return `出口 ${num}${suffixTag}`;
      }
      return `出口 ${outToken}${suffixTag}`;
    }

    return name;
  };

  const activeSimImageUrl =
    mode === 'simulation' && simConverged && simImageUrls
      ? simImageUrls[simField]
      : undefined;

  const renderPolygonOutline = () => {
    if (!previewData || !hasServerShapes) return null;

    const ports = previewData.ports ?? [];

    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let totalHoles = 0;

    for (const shape of serverShapes) {
      totalHoles += shape.holes.length;
      for (const [x, yUm] of shape.exterior) {
        const y = -yUm;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;

    const spanX = Math.max(maxX - minX, 100);
    const spanY = Math.max(maxY - minY, 100);

    const targetW = 390;
    const targetH = 178;
    const centerX = 288;
    const centerY = 160;
    const scale = Math.min(targetW / spanX, targetH / spanY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    worldMapRef.current = { cx, cy, centerX, centerY, scale };

    const mapPt = (x: number, yUm: number): [number, number] => {
      const y = -yUm;
      return [centerX + (x - cx) * scale, centerY + (y - cy) * scale];
    };

    const mappedShapes = serverShapes.map((shape) => {
      const exterior = shape.exterior.map(([x, y]) => mapPt(x, y));
      const holes = shape.holes.map((ring) => ring.map(([x, y]) => mapPt(x, y)));
      const d = [ringToPathD(exterior), ...holes.map(ringToPathD)].filter(Boolean).join(' ');
      return {
        exterior,
        holes,
        d,
        layer: shape.layer || 'main',
        kind: shape.kind || 'fluid',
        color: shape.color || null,
      };
    });
    const isMultiLayer = mappedShapes.some((s) => s.layer !== 'main');
    const visibleMappedShapes = isMultiLayer
      ? mappedShapes.filter((s) => !hiddenLayers[s.layer])
      : mappedShapes;

    const fluidShapes = serverShapes.filter((s) => !s.kind || s.kind === 'fluid');
    const alignCount = serverShapes.filter((s) => s.kind === 'alignment').length;
    const bboxSource = fluidShapes.length > 0 ? fluidShapes : serverShapes;
    let fMinX = Number.POSITIVE_INFINITY;
    let fMaxX = Number.NEGATIVE_INFINITY;
    let fMinY = Number.POSITIVE_INFINITY;
    let fMaxY = Number.NEGATIVE_INFINITY;
    let fluidHoles = 0;
    for (const shape of bboxSource) {
      fluidHoles += shape.holes.length;
      for (const [x, yUm] of shape.exterior) {
        const y = -yUm;
        if (x < fMinX) fMinX = x;
        if (x > fMaxX) fMaxX = x;
        if (y < fMinY) fMinY = y;
        if (y > fMaxY) fMaxY = y;
      }
    }
    const fluidWUm = Number.isFinite(fMinX) ? Math.round(fMaxX - fMinX) : Math.round(maxX - minX);
    const fluidHUm = Number.isFinite(fMinY) ? Math.round(fMaxY - fMinY) : Math.round(maxY - minY);
    const [fluidLeftPx] = Number.isFinite(fMinX) ? mapPt(fMinX, 0) : [90];
    const [fluidRightPx] = Number.isFinite(fMaxX) ? mapPt(fMaxX, 0) : [510];
    const [, fluidTopPx] = Number.isFinite(fMinY) ? mapPt(0, -fMinY) : [0, 50];
    const [, fluidBottomPx] = Number.isFinite(fMaxY) ? mapPt(0, -fMaxY) : [0, 290];

    const getSchematicRadius = (port: PreviewData['ports'][number]) => {
      const portWUm = h > 0 && port.area_um2 > 0 ? port.area_um2 / h : cw;
      const halfWPx = (portWUm / 2) * scale;
      return Math.max(7, Math.min(18, Math.max(halfWPx + 2.5, halfWPx * 1.35)));
    };

    const schematicPorts = isBlocks || isScript
      ? []
      : ports
          .filter((p) => !(p.port_diameter_um || (p as { diameter_um?: number }).diameter_um))
          .map((port) => {
            const [px, py] = mapPt(port.center_um[0], port.center_um[1]);
            return { port, px, py, r: getSchematicRadius(port) };
          });
    const hasSchematicPorts = schematicPorts.length > 0;
    const polyStrokeMaskId = `poly-stroke-mask-${safeId}`;
    const portStrokeMaskId = `port-stroke-mask-${safeId}`;
    const fillMaskId = `union-fill-mask-${safeId}`;

    const portCircles = ports.map((port) => {
      const diamUm = port.port_diameter_um || (port as { diameter_um?: number }).diameter_um;
      const hasReal = Boolean(diamUm && (port.reservoir_center_um || isScript));
      const anchor = port.reservoir_center_um || port.center_um;
      const [px, py] = mapPt(anchor[0], anchor[1]);
      const rPx = hasReal && diamUm
        ? (diamUm / 2) * scale
        : isBlocks
        ? 2.2
        : getSchematicRadius(port);
      return { port, hasReal, px, py, rPx };
    });

    const showFullPortLabels = ports.length <= 12;
    const placedLabels = (() => {
      if (!showFullPortLabels) return [];

      const sampleStep = mappedShapes.length > 1 ? 14 : 9;
      const outlineSamples: [number, number][] = [];
      const allEdges: Array<[number, number, number, number]> = [];
      for (const { exterior } of mappedShapes) {
        outlineSamples.push(...sampleOutlinePoints(exterior, sampleStep));
        const n = exterior.length;
        for (let i = 0; i < n; i++) {
          const [e1x, e1y] = exterior[i];
          const [e2x, e2y] = exterior[(i + 1) % n];
          allEdges.push([e1x, e1y, e2x, e2y]);
        }
      }

      const placedBoxes: Array<{ x: number; y: number; hw: number; hh: number }> = [];
      const angleOffsetsDeg = [0, 26, -26, 52, -52, 85, -85, 125, -125, 165, -165];
      const radialPads = [10, 20, 32];

      return portCircles.map(({ port, hasReal, px, py, rPx }) => {
        const baseLabel = getPortLabel(port.name);
        const portDiam = port.port_diameter_um || port.diameter_um;
        const diamStr = portDiam ? `Ø${Math.round(portDiam * 10) / 10}` : '';
        const label = diamStr ? `${baseLabel} ${diamStr} μm` : baseLabel;
        const isOutlet = isOutletPort(port.name);
        const dotOffset = 7.5;
        const textStartOffset = 13.5;

        const measuredW = measuredWidths[port.name];
        const baseEstW = estimateTextWidth(label, 11);
        const edgeRoom = isOutlet ? 594 - (px + rPx + 10) : (px - rPx - 10) - 6;
        const needsCompactFont = (measuredW ?? baseEstW) + textStartOffset + 12 > edgeRoom;
        const lblFontSize = needsCompactFont ? 10 : 11;
        const textW =
          measuredW && !needsCompactFont
            ? measuredW
            : estimateTextWidth(label, lblFontSize);

        const pillW = textStartOffset + textW + 10;
        const pillH = needsCompactFont ? 17 : 18;
        const hw = pillW / 2 + 3;
        const hh = pillH / 2 + 2;

        const nx = port.normal?.[0] ?? 0;
        const ny = port.normal?.[1] ?? 0;
        const nLen = Math.hypot(nx, ny);
        let snx = nLen > 1e-6 ? nx / nLen : isOutlet ? 1 : -1;
        let sny = nLen > 1e-6 ? -ny / nLen : 0;
        if (isOutlet) {
          snx = 1;
          sny = 0;
        }
        const baseAngle = Math.atan2(sny, snx);

        let best = { lx: px + rPx + hw + 10, ly: py, score: Number.POSITIVE_INFINITY };
        const sightStartOffset = hasReal ? rPx + 1.5 : rPx + 0.5;

        for (let tier = 0; tier < radialPads.length; tier++) {
          const pad = radialPads[tier];
          for (const deg of angleOffsetsDeg) {
            const ang = baseAngle + (deg * Math.PI) / 180;
            const ca = Math.cos(ang);
            const sa = Math.sin(ang);
            const lx =
              px +
              ca * (rPx + pad) +
              (ca > 0 ? 1 : ca < 0 ? -1 : 0) * hw * Math.sqrt(Math.abs(ca));
            const ly =
              py +
              sa * (rPx + pad) +
              (sa > 0 ? 1 : sa < 0 ? -1 : 0) * hh * Math.sqrt(Math.abs(sa));

            let score = tier * 24 + (Math.abs(deg) / 180) * 26;

            if (isOutlet && lx - hw < px + rPx + 6) {
              score += 6000;
            }

            if (lx - hw < 10 || lx + hw > 596 || ly - hh < 36 || ly + hh > 298) {
              score += 2000;
            }

            for (let i = 0; i < outlineSamples.length; i++) {
              const [sx, sy] = outlineSamples[i];
              const d = distPointToBox(sx, sy, lx, ly, hw, hh);
              if (d === 0) {
                score += 1200;
              } else if (d < 8) {
                score += (8 - d) * 38;
              }
            }

            const nearX = Math.max(lx - hw, Math.min(lx + hw, px));
            const nearY = Math.max(ly - hh, Math.min(ly + hh, py));
            const sdx = nearX - px;
            const sdy = nearY - py;
            const sDist = Math.hypot(sdx, sdy);
            if (sDist > sightStartOffset + 1) {
              const s1x = px + (sdx / sDist) * sightStartOffset;
              const s1y = py + (sdy / sDist) * sightStartOffset;
              for (let i = 0; i < allEdges.length; i++) {
                const [e1x, e1y, e2x, e2y] = allEdges[i];
                if (segmentsIntersect(s1x, s1y, nearX, nearY, e1x, e1y, e2x, e2y)) {
                  score += 1600;
                }
              }
            }

            for (let i = 0; i < portCircles.length; i++) {
              const c = portCircles[i];
              const d = distPointToBox(c.px, c.py, lx, ly, hw, hh) - c.rPx;
              if (d < 4) {
                score += 3600 + (4 - d) * 200;
              } else if (d < 8) {
                score += (8 - d) * 100;
              }
            }

            for (let i = 0; i < placedBoxes.length; i++) {
              const b = placedBoxes[i];
              if (Math.abs(lx - b.x) < hw + b.hw + 8 && Math.abs(ly - b.y) < hh + b.hh + 8) {
                score += 1800;
              }
            }

            if (score < best.score) {
              best = { lx, ly, score };
            }
          }
        }

        const minAllowedX = isOutlet ? px + rPx + hw + 6 : hw + 10;
        const maxAllowedX = 596 - hw;
        const finalX =
          minAllowedX <= maxAllowedX
            ? Math.max(minAllowedX, Math.min(maxAllowedX, best.lx))
            : Math.max(px + rPx + hw + 4, best.lx);
        const finalY = Math.max(42, Math.min(296, best.ly));
        placedBoxes.push({ x: finalX, y: finalY, hw, hh });

        const gapToCircle = distPointToBox(px, py, finalX, finalY, hw, hh) - rPx;
        let leader: { x1: number; y1: number; x2: number; y2: number } | null = null;
        if (gapToCircle > 6) {
          const nearX = Math.max(finalX - pillW / 2, Math.min(finalX + pillW / 2, px));
          const nearY = Math.max(finalY - pillH / 2, Math.min(finalY + pillH / 2, py));
          const dx = nearX - px;
          const dy = nearY - py;
          const dist = Math.hypot(dx, dy);
          if (dist > rPx + 4) {
            const ux = dx / dist;
            const uy = dy / dist;
            leader = {
              x1: px + ux * (rPx + 2),
              y1: py + uy * (rPx + 2),
              x2: nearX - ux * 1.5,
              y2: nearY - uy * 1.5,
            };
          }
        }

        return {
          port,
          label,
          isOutlet,
          lx: finalX,
          ly: finalY,
          pillW,
          pillH,
          dotOffset,
          textStartOffset,
          lblFontSize,
          leader,
        };
      });
    })();

    const strokeW = totalHoles > 40 ? (zoom < 180 ? 0.65 : 1.0) : totalHoles > 15 ? 0.95 : 1.35;

    return (
      <g>
        {hasSchematicPorts && (
          <defs>
            <mask id={polyStrokeMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="600" height="380">
              <rect x="0" y="0" width="600" height="380" fill="white" />
              {schematicPorts.map(({ port, px, py, r }) => (
                <circle
                  key={`cut-poly-${port.name}`}
                  cx={px}
                  cy={py}
                  r={Math.max(0, r - 0.5)}
                  fill="black"
                />
              ))}
            </mask>

            <mask id={portStrokeMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="600" height="380">
              <rect x="0" y="0" width="600" height="380" fill="white" />
              {mappedShapes.map(({ d }, idx) => (
                <path key={`port-mask-poly-${idx}`} d={d} fillRule="evenodd" fill="black" />
              ))}
            </mask>

            <mask id={fillMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="600" height="380">
              <rect x="0" y="0" width="600" height="380" fill="black" />
              {mappedShapes.map(({ d }, idx) => (
                <path key={`fill-mask-poly-${idx}`} d={d} fillRule="evenodd" fill="white" />
              ))}
              {schematicPorts.map(({ port, px, py, r }) => (
                <circle
                  key={`fill-mask-${port.name}`}
                  cx={px}
                  cy={py}
                  r={r}
                  fill="white"
                />
              ))}
            </mask>
          </defs>
        )}

        <g style={{ pointerEvents: 'none' }}>
          {isMultiLayer ? (
            visibleMappedShapes.map(({ d, kind, color }, idx) => {
              const fillCol = color || 'var(--channel-stroke)';
              const fillOp =
                kind === 'membrane' ? 0.16 : kind === 'via' ? 0.55 : kind === 'alignment' ? 0.3 : 0.22;
              return (
                <path
                  key={`ml-fill-${idx}`}
                  d={d}
                  fillRule="evenodd"
                  fill={fillCol}
                  fillOpacity={fillOp}
                  stroke="none"
                />
              );
            })
          ) : (
            <>
              {schematicPorts.map(({ port, px, py, r }) => (
                <circle
                  key={`bg-${port.name}`}
                  cx={px}
                  cy={py}
                  r={r}
                  fill="var(--surface-2)"
                  stroke="none"
                />
              ))}
              {mappedShapes.map(({ d }, idx) => (
                <path
                  key={`bg-poly-${idx}`}
                  d={d}
                  fillRule="evenodd"
                  fill="var(--surface-2)"
                  stroke="none"
                />
              ))}
              {hasSchematicPorts ? (
                <rect
                  x="0"
                  y="0"
                  width="600"
                  height="380"
                  fill="var(--channel-fill)"
                  stroke="none"
                  mask={`url(#${fillMaskId})`}
                />
              ) : (
                mappedShapes.map(({ d }, idx) => (
                  <path
                    key={`fill-poly-${idx}`}
                    d={d}
                    fillRule="evenodd"
                    fill="var(--channel-fill)"
                    stroke="none"
                  />
                ))
              )}
            </>
          )}
        </g>

        {isMultiLayer
          ? visibleMappedShapes.map(({ d, kind, color }, idx) => (
              <path
                key={`ml-stroke-${idx}`}
                d={d}
                fill="none"
                stroke={color || 'var(--channel-stroke)'}
                strokeWidth={kind === 'via' ? 1.8 : strokeW}
                strokeDasharray={kind === 'membrane' ? '4 2.5' : undefined}
                vectorEffect="non-scaling-stroke"
              />
            ))
          : mappedShapes.map(({ d }, idx) => (
              <path
                key={`stroke-poly-${idx}`}
                d={d}
                fill="none"
                stroke="var(--channel-stroke)"
                strokeWidth={strokeW}
                vectorEffect="non-scaling-stroke"
                mask={hasSchematicPorts ? `url(#${polyStrokeMaskId})` : undefined}
              />
            ))}
        {schematicPorts.map(({ port, px, py, r }) => (
          <circle
            key={`ring-${port.name}`}
            cx={px}
            cy={py}
            r={r}
            fill="none"
            stroke="var(--channel-stroke)"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
            mask={`url(#${portStrokeMaskId})`}
          />
        ))}

        {showDims && (() => {
          const hiddenKey = Object.keys(hiddenLayers).filter((k) => hiddenLayers[k]).sort().join(',');
          const ovKey = Object.entries(dimOverrides)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => `${k}:${v ? 1 : 0}`)
            .join(',');
          const plKey =
            zoom <= 260 && showFullPortLabels
              ? placedLabels.map((p) => `${Math.round(p.lx)},${Math.round(p.ly)},${Math.round(p.pillW)}`).join(';')
              : '';
          const cacheKey = `${zoom}|${canvasTick}|${hiddenKey}|${ovKey}|${plKey}`;
          const cached = annLayoutCacheRef.current;
          if (cached && cached.previewData === previewData && cached.key === cacheKey) {
            return cached.elements;
          }

          const svgRect = svgRef.current?.getBoundingClientRect();
          const baseS =
            svgRect && svgRect.width > 0 && svgRect.height > 0
              ? Math.min(svgRect.width / 600, svgRect.height / 380)
              : 1.5;
          const vbPerPx = 1 / Math.max(0.15, baseS * Math.max(0.25, zoom / 100));
          const estimateWidthVb = (txt: string, fontPx: number) => {
            let w = 0;
            for (const ch of txt) {
              w += ch.charCodeAt(0) > 0x2e7f ? fontPx * 1.02 : fontPx * 0.6;
            }
            return w * vbPerPx;
          };

          // Shared collision registry across ALL dimension layers (port labels + auto-macro + port-lead + cad-annotations)
          const placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
          if (zoom <= 260 && showFullPortLabels) {
            for (const pl of placedLabels) {
              placedBoxes.push({
                x1: pl.lx - pl.pillW / 2,
                y1: pl.ly - pl.pillH / 2,
                x2: pl.lx + pl.pillW / 2,
                y2: pl.ly + pl.pillH / 2,
              });
            }
          }
          const padGap = 3.5 * vbPerPx;
          const overlapsAny = (cx: number, cy: number, pw: number, ph: number) => {
            const x1 = cx - pw / 2 - padGap;
            const y1 = cy - ph / 2 - padGap;
            const x2 = cx + pw / 2 + padGap;
            const y2 = cy + ph / 2 + padGap;
            for (const b of placedBoxes) {
              if (x1 < b.x2 && x2 > b.x1 && y1 < b.y2 && y2 > b.y1) return true;
            }
            return false;
          };

          const anns = Array.isArray(previewData.annotations) ? previewData.annotations : [];

          // 1) Auto macro dims (总长 / 总宽) when CAD annotations don't already cover them
          let autoMacroEl: React.ReactNode = null;
          if (zoom >= 40 && zoom <= 260 && fluidWUm > 0 && fluidHUm > 0) {
            const hasMacroW = anns.some((a, i) => {
              if (!isAnnEnabled(a, i)) return false;
              if (a.kind !== 'linear' && a.kind !== 'dim') return false;
              const dx = Math.abs(a.p2[0] - a.p1[0]);
              const dy = Math.abs(a.p2[1] - a.p1[1]);
              return dx >= dy && dx >= fluidWUm * 0.85;
            });
            const hasMacroH = anns.some((a, i) => {
              if (!isAnnEnabled(a, i)) return false;
              if (a.kind !== 'linear' && a.kind !== 'dim') return false;
              const dx = Math.abs(a.p2[0] - a.p1[0]);
              const dy = Math.abs(a.p2[1] - a.p1[1]);
              return dy > dx && dy >= fluidHUm * 0.85;
            });
            const showW = !hasMacroW && fluidRightPx - fluidLeftPx >= 40;
            const showH = !hasMacroH && fluidBottomPx - fluidTopPx >= 40;
            if (showW || showH) {
              const col = '#64748b';
              const aLen = 5 * vbPerPx;
              const aW = 2.0 * vbPerPx;
              const fSize = 10 * vbPerPx;
              const pH = 18 * vbPerPx;
              const pRx = 4 * vbPerPx;
              const pPadX = 6 * vbPerPx;

              const wLbl = `总长 ${fluidWUm} μm`;
              const wPillW = estimateWidthVb(wLbl, 10) + pPadX * 2;
              let topBlockingY = fluidTopPx;
              for (const pl of placedLabels) {
                if (pl.lx >= fluidLeftPx - 20 && pl.lx <= fluidRightPx + 20 && pl.ly <= fluidTopPx + 14) {
                  topBlockingY = Math.min(topBlockingY, pl.ly - pl.pillH / 2 - 4);
                }
              }
              const topY = Math.max(20, topBlockingY - Math.max(14, pH * 0.75));
              const wMidX = (fluidLeftPx + fluidRightPx) / 2;

              const hLbl = `总宽 ${fluidHUm} μm`;
              const hPillW = estimateWidthVb(hLbl, 10) + pPadX * 2;
              let maxRightEdge = fluidRightPx + 14;
              for (const pl of placedLabels) {
                if (pl.lx > centerX && pl.ly >= fluidTopPx - 12 && pl.ly <= fluidBottomPx + 12) {
                  maxRightEdge = Math.max(maxRightEdge, pl.lx + pl.pillW / 2 + 10);
                }
              }
              const rightLineX = maxRightEdge <= 556 ? maxRightEdge : Math.min(584, fluidRightPx + 14);
              const hPillY = maxRightEdge <= 556 ? (fluidTopPx + fluidBottomPx) / 2 : fluidTopPx + (fluidBottomPx - fluidTopPx) * 0.2;
              const hPillCx = Math.max(fluidRightPx + 8 * vbPerPx, Math.min(592 - hPillW / 2, rightLineX));

              if (showW) {
                placedBoxes.push({
                  x1: wMidX - wPillW / 2,
                  y1: topY - pH / 2,
                  x2: wMidX + wPillW / 2,
                  y2: topY + pH / 2,
                });
              }
              if (showH) {
                placedBoxes.push({
                  x1: hPillCx - hPillW / 2,
                  y1: hPillY - pH / 2,
                  x2: hPillCx + hPillW / 2,
                  y2: hPillY + pH / 2,
                });
              }

              autoMacroEl = (
                <g className="auto-macro-dims" style={{ pointerEvents: 'none' }}>
                  {showW && (
                    <g>
                      <line x1={fluidLeftPx} y1={fluidTopPx} x2={fluidLeftPx} y2={topY} stroke={col} strokeWidth={0.7} strokeDasharray="2.5 2.5" opacity={0.55} vectorEffect="non-scaling-stroke" />
                      <line x1={fluidRightPx} y1={fluidTopPx} x2={fluidRightPx} y2={topY} stroke={col} strokeWidth={0.7} strokeDasharray="2.5 2.5" opacity={0.55} vectorEffect="non-scaling-stroke" />
                      <line x1={fluidLeftPx} y1={topY} x2={fluidRightPx} y2={topY} stroke={col} strokeWidth={0.95} opacity={0.85} vectorEffect="non-scaling-stroke" />
                      <path d={`M ${fluidLeftPx} ${topY} L ${fluidLeftPx + aLen} ${topY - aW} L ${fluidLeftPx + aLen} ${topY + aW} Z`} fill={col} opacity={0.85} />
                      <path d={`M ${fluidRightPx} ${topY} L ${fluidRightPx - aLen} ${topY - aW} L ${fluidRightPx - aLen} ${topY + aW} Z`} fill={col} opacity={0.85} />
                      <rect x={wMidX - wPillW / 2} y={topY - pH / 2} width={wPillW} height={pH} rx={pRx} fill="var(--surface)" fillOpacity={0.94} stroke={col} strokeOpacity={0.45} strokeWidth={0.85} vectorEffect="non-scaling-stroke" />
                      <text x={wMidX} y={topY} textAnchor="middle" dominantBaseline="central" fontSize={fSize} fontWeight={600} fill={col}>
                        {wLbl}
                      </text>
                    </g>
                  )}
                  {showH && (
                    <g>
                      <line x1={fluidRightPx} y1={fluidTopPx} x2={rightLineX} y2={fluidTopPx} stroke={col} strokeWidth={0.7} strokeDasharray="2.5 2.5" opacity={0.55} vectorEffect="non-scaling-stroke" />
                      <line x1={fluidRightPx} y1={fluidBottomPx} x2={rightLineX} y2={fluidBottomPx} stroke={col} strokeWidth={0.7} strokeDasharray="2.5 2.5" opacity={0.55} vectorEffect="non-scaling-stroke" />
                      <line x1={rightLineX} y1={fluidTopPx} x2={rightLineX} y2={fluidBottomPx} stroke={col} strokeWidth={0.95} opacity={0.85} vectorEffect="non-scaling-stroke" />
                      <path d={`M ${rightLineX} ${fluidTopPx} L ${rightLineX - aW} ${fluidTopPx + aLen} L ${rightLineX + aW} ${fluidTopPx + aLen} Z`} fill={col} opacity={0.85} />
                      <path d={`M ${rightLineX} ${fluidBottomPx} L ${rightLineX - aW} ${fluidBottomPx - aLen} L ${rightLineX + aW} ${fluidBottomPx - aLen} Z`} fill={col} opacity={0.85} />
                      <rect x={hPillCx - hPillW / 2} y={hPillY - pH / 2} width={hPillW} height={pH} rx={pRx} fill="var(--surface)" fillOpacity={0.94} stroke={col} strokeOpacity={0.45} strokeWidth={0.85} vectorEffect="non-scaling-stroke" />
                      <text x={hPillCx} y={hPillY} textAnchor="middle" dominantBaseline="central" fontSize={fSize} fontWeight={600} fill={col}>
                        {hLbl}
                      </text>
                    </g>
                  )}
                </g>
              );
            }
          }

          // Pre-compute enabled CAD linear annotation midpoints so port-lead-dims can pick the opposite side cleanly
          const enabledCadLinLines: Array<{ mx: number; my: number; span: number; isVertical: boolean }> = [];
          for (let i = 0; i < anns.length; i++) {
            const a = anns[i];
            if (!isAnnEnabled(a, i) || (a.kind !== 'linear' && a.kind !== 'dim')) continue;
            const [x1, y1] = a.p1;
            const [x2, y2] = a.p2;
            const dx = x2 - x1;
            const dy = y2 - y1;
            const len = Math.hypot(dx, dy) || 1;
            const isV = Math.abs(dy) >= Math.abs(dx);
            const rawOff = a.offset ?? 0;
            const isM = len > 0.25 * Math.max(fluidWUm, fluidHUm);
            let ax1: number, ay1: number, ax2: number, ay2: number;
            if (Math.abs(rawOff) < 1e-3 && isM) {
              const extGap = Math.min(36, Math.max(20 * vbPerPx, 16));
              const [sx1, sy1] = mapPt(x1, y1);
              const [sx2, sy2] = mapPt(x2, y2);
              if (isV) {
                ax1 = fluidRightPx + extGap; ay1 = sy1; ax2 = ax1; ay2 = sy2;
              } else {
                ax1 = sx1; ay1 = Math.max(28, fluidTopPx - extGap); ax2 = sx2; ay2 = ay1;
              }
            } else {
              const maxMicroOff = Math.max(45, len * 1.6);
              const effOff = !isM && Math.abs(rawOff) > maxMicroOff ? Math.sign(rawOff) * maxMicroOff : rawOff;
              const anx = -dy / len;
              const any = dx / len;
              [ax1, ay1] = mapPt(x1 + anx * effOff, y1 + any * effOff);
              [ax2, ay2] = mapPt(x2 + anx * effOff, y2 + any * effOff);
            }
            const sp = Math.hypot(ax2 - ax1, ay2 - ay1);
            if (sp / vbPerPx >= 14) {
              enabledCadLinLines.push({ mx: (ax1 + ax2) / 2, my: (ay1 + ay2) / 2, span: sp, isVertical: isV });
            }
          }

          // 2) Port lead dims (deduplicated for shared straight channels, avoiding CAD annotation side, registered in placedBoxes)
          let portLeadEl: React.ReactNode = null;
          if (ports.length <= 12) {
            const leadFont = 10 * vbPerPx;
            const leadDotR = 2.0 * vbPerPx;
            const leadHalo = 2.6 * vbPerPx;
            const leadH = 14 * vbPerPx;
            const seenLeads: Array<{ midX: number; midY: number; segPx: number; isVertical: boolean }> = [];
            const leadNodes: React.ReactNode[] = [];

            ports.forEach((port, idx) => {
              if (!port.lead_segment_um || !port.lead_width_um || !port.lead_length_um) return;
              const [[x1, y1], [x2, y2]] = port.lead_segment_um;
              const [sx1, sy1] = mapPt(x1, y1);
              const [sx2, sy2] = mapPt(x2, y2);
              const segPx = Math.hypot(sx2 - sx1, sy2 - sy1);
              const screenSegPx = segPx / vbPerPx;
              if (screenSegPx < 22) return;
              const dx = sx2 - sx1;
              const dy = sy2 - sy1;
              const isVertical = Math.abs(dx) < Math.abs(dy) * 0.5;
              const segMidX = (sx1 + sx2) / 2;
              const segMidY = (sy1 + sy2) / 2;
              const halfWPx = (port.lead_width_um / 2) * scale;

              // Deduplicate collinear/shared straight channel leads (e.g. inlet & outlet sharing one straight channel)
              // while keeping distinct parallel multi-inlet channels separate via perpendicular distance check.
              const isDup = seenLeads.some((prev) => {
                if (prev.isVertical !== isVertical) return false;
                const perpDist = isVertical ? Math.abs(segMidX - prev.midX) : Math.abs(segMidY - prev.midY);
                const alongDist = isVertical ? Math.abs(segMidY - prev.midY) : Math.abs(segMidX - prev.midX);
                return (
                  perpDist < Math.max(halfWPx * 1.5, 4 * vbPerPx) &&
                  alongDist < Math.max(segPx, prev.segPx) * 0.25 &&
                  Math.abs(segPx - prev.segPx) < Math.max(segPx, prev.segPx) * 0.25
                );
              });
              if (isDup) return;
              seenLeads.push({ midX: segMidX, midY: segMidY, segPx, isVertical });

              const n1x = -dy / segPx;
              const n1y = dx / segPx;
              const offPx = Math.max(12 * vbPerPx, halfWPx + 8 * vbPerPx);
              const leadLabel = `W${Math.round(port.lead_width_um)} × L${Math.round(port.lead_length_um)}`;
              const leadW = estimateWidthVb(leadLabel, 10) + 6 * vbPerPx;

              const scoreSide = (nx: number, ny: number) => {
                const mx = segMidX + nx * offPx;
                const my = segMidY + ny * offPx;
                const tx = isVertical ? mx + (nx >= 0 ? 6 * vbPerPx + leadW / 2 : -6 * vbPerPx - leadW / 2) : mx;
                const ty = isVertical ? my : ny <= 0 ? my - 7 * vbPerPx : my + 9 * vbPerPx;
                let s = ny > 0.1 ? 2 : 0; // slight preference for above horizontal channels when uncontested
                if (mx < 36 || mx > 564 || my < 18 || my > 300) s += 50;
                if (overlapsAny(tx, ty, leadW, leadH)) s += 80;
                // Avoid placing on the same side as an existing CAD linear annotation along this segment
                for (const cl of enabledCadLinLines) {
                  if (cl.isVertical !== isVertical) continue;
                  const sameSide = (cl.mx - segMidX) * nx + (cl.my - segMidY) * ny >= -2 * vbPerPx;
                  const alongDist = isVertical ? Math.abs(cl.my - segMidY) : Math.abs(cl.mx - segMidX);
                  const crossDist = isVertical ? Math.abs(cl.mx - mx) : Math.abs(cl.my - my);
                  if (sameSide && alongDist < Math.max(segPx, cl.span) * 0.45 && crossDist < 36 * vbPerPx) {
                    s += 45;
                  }
                }
                return s;
              };
              const useNeg = scoreSide(-n1x, -n1y) < scoreSide(n1x, n1y);
              const nx = useNeg ? -n1x : n1x;
              const ny = useNeg ? -n1y : n1y;
              const ax1 = sx1 + nx * offPx;
              const ay1 = sy1 + ny * offPx;
              const ax2 = sx2 + nx * offPx;
              const ay2 = sy2 + ny * offPx;
              const mx = (ax1 + ax2) / 2;
              const my = (ay1 + ay2) / 2;
              const dimCol = isOutletPort(port.name) ? '#c2410c' : '#2563eb';
              const txtX = isVertical ? mx + (nx >= 0 ? 6 * vbPerPx : -6 * vbPerPx) : mx;
              const txtY = isVertical ? my : ny <= 0 ? my - 6 * vbPerPx : my + 12 * vbPerPx;
              const txtAnchor = isVertical ? (nx >= 0 ? 'start' : 'end') : 'middle';
              const boxCx = isVertical ? (nx >= 0 ? txtX + leadW / 2 : txtX - leadW / 2) : txtX;
              const boxCy = isVertical ? txtY : ny <= 0 ? txtY - leadH * 0.35 : txtY - leadH * 0.25;

              // Register both the text box and the dimension line band so cad-annotations never overlap them
              placedBoxes.push({
                x1: boxCx - leadW / 2,
                y1: boxCy - leadH / 2,
                x2: boxCx + leadW / 2,
                y2: boxCy + leadH / 2,
              });
              placedBoxes.push({
                x1: Math.min(ax1, ax2) - 2 * vbPerPx,
                y1: Math.min(ay1, ay2) - 2 * vbPerPx,
                x2: Math.max(ax1, ax2) + 2 * vbPerPx,
                y2: Math.max(ay1, ay2) + 2 * vbPerPx,
              });

              leadNodes.push(
                <g key={`lead-dim-${port.name}-${idx}`}>
                  <line x1={sx1} y1={sy1} x2={ax1} y2={ay1} stroke={dimCol} strokeOpacity={0.5} strokeWidth={0.75} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
                  <line x1={sx2} y1={sy2} x2={ax2} y2={ay2} stroke={dimCol} strokeOpacity={0.5} strokeWidth={0.75} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
                  <line x1={ax1} y1={ay1} x2={ax2} y2={ay2} stroke={dimCol} strokeWidth={1.0} vectorEffect="non-scaling-stroke" />
                  <circle cx={ax1} cy={ay1} r={leadDotR} fill={dimCol} />
                  <circle cx={ax2} cy={ay2} r={leadDotR} fill={dimCol} />
                  <text
                    x={txtX}
                    y={txtY}
                    textAnchor={txtAnchor}
                    dominantBaseline={isVertical ? 'central' : undefined}
                    fontSize={leadFont}
                    fontWeight={600}
                    fill={dimCol}
                    stroke="var(--surface)"
                    strokeWidth={leadHalo}
                    paintOrder="stroke"
                  >
                    {leadLabel}
                  </text>
                </g>
              );
            });
            if (leadNodes.length > 0) {
              portLeadEl = (
                <g className="port-lead-dims" style={{ pointerEvents: 'none' }}>
                  {leadNodes}
                </g>
              );
            }
          }

          // 3) CAD annotations (seeded with placedLabels + auto-macro + port-lead boxes so ZERO cross-layer overlap)
          let cadAnnEl: React.ReactNode = null;
          if (anns.length > 0) {
            const strokeCol = '#d97706';
            const annFont = 9.5 * vbPerPx;
            const annArrowLen = 4.8 * vbPerPx;
            const annArrowW = 1.9 * vbPerPx;
            const pillH = 16.5 * vbPerPx;
            const pillRx = 3.5 * vbPerPx;
            const pillPadX = 5 * vbPerPx;
            const cleanDecimals = (txt: string) =>
              txt.replace(/(\d+\.\d{2,})/g, (m) => {
                const n = Number(m);
                return Number.isFinite(n) ? n.toFixed(1).replace(/\.0$/, '') : m;
              });

            // Exact point-in-fluid check (exterior MINUS holes, with per-ring AABB fast-reject)
            // Crucial for looped 64-channel trees where white corridors between branches are polygon holes!
            const ringBox = (ring: [number, number][]) => {
              let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
              for (const [ex, ey] of ring) {
                if (ex < x1) x1 = ex;
                if (ex > x2) x2 = ex;
                if (ey < y1) y1 = ey;
                if (ey > y2) y2 = ey;
              }
              return { pts: ring, x1, y1, x2, y2 };
            };
            const ptInRing = (px: number, py: number, ring: { pts: [number, number][]; x1: number; y1: number; x2: number; y2: number }) => {
              if (px < ring.x1 || px > ring.x2 || py < ring.y1 || py > ring.y2) return false;
              let inside = false;
              const pts = ring.pts;
              for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
                const [xi, yi] = pts[i];
                const [xj, yj] = pts[j];
                if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi) {
                  inside = !inside;
                }
              }
              return inside;
            };
            const fluidPolys = visibleMappedShapes
              .filter((s) => s.kind !== 'alignment' && s.exterior.length >= 3)
              .map((s) => ({
                ext: ringBox(s.exterior),
                holes: s.holes.filter((hr) => hr.length >= 3).map(ringBox),
              }));
            const isInFluid = (px: number, py: number) => {
              for (const poly of fluidPolys) {
                if (px < poly.ext.x1 || px > poly.ext.x2 || py < poly.ext.y1 || py > poly.ext.y2) continue;
                let inHole = false;
                for (const hole of poly.holes) {
                  if (ptInRing(px, py, hole)) {
                    inHole = true;
                    break;
                  }
                }
                if (inHole) continue;
                if (ptInRing(px, py, poly.ext)) return true;
              }
              return false;
            };
            const fluidOverlapScore = (cx: number, cy: number, pw: number, ph: number) => {
              const hw = pw * 0.42;
              const hh = ph * 0.42;
              let hits = 0;
              if (isInFluid(cx, cy)) hits += 2;
              if (isInFluid(cx - hw, cy - hh)) hits += 1;
              if (isInFluid(cx + hw, cy - hh)) hits += 1;
              if (isInFluid(cx - hw, cy + hh)) hits += 1;
              if (isInFluid(cx + hw, cy + hh)) hits += 1;
              return hits;
            };
            const pickBestWhiteSpacePos = (
              anchorX: number,
              anchorY: number,
              pw: number,
              ph: number,
              cands: Array<[number, number]>
            ): [number, number] => {
              let best: [number, number] | null = null;
              let bestScore = Infinity;
              for (const [cx, cy] of cands) {
                if (overlapsAny(cx, cy, pw, ph)) continue;
                const fHits = fluidOverlapScore(cx, cy, pw, ph);
                const distPx = Math.hypot(cx - anchorX, cy - anchorY) / vbPerPx;
                const score = fHits * 120 + distPx * 0.6;
                if (score < bestScore) {
                  bestScore = score;
                  best = [cx, cy];
                  if (fHits === 0 && distPx < 28) break;
                }
              }
              const chosen = best ?? cands[0];
              placedBoxes.push({
                x1: chosen[0] - pw / 2,
                y1: chosen[1] - ph / 2,
                x2: chosen[0] + pw / 2,
                y2: chosen[1] + ph / 2,
              });
              return chosen;
            };

            const indexedAnns = anns
              .map((ann, idx) => {
                const spanUm =
                  ann.kind === 'angle'
                    ? (ann.radius ?? 25) * 2
                    : Math.hypot(ann.p2[0] - ann.p1[0], ann.p2[1] - ann.p1[1]);
                return { ann, idx, spanUm };
              })
              .filter(({ ann, idx }) => isAnnEnabled(ann, idx));
            indexedAnns.sort((a, b) => b.spanUm - a.spanUm);

            cadAnnEl = (
              <g className="cad-annotations" style={{ pointerEvents: 'none' }}>
                {indexedAnns.map(({ ann, idx }) => {
                  if (ann.kind === 'linear' || ann.kind === 'dim') {
                    const [x1, y1] = ann.p1;
                    const [x2, y2] = ann.p2;
                    const dx = x2 - x1;
                    const dy = y2 - y1;
                    const len = Math.hypot(dx, dy) || 1;
                    const isVertical = Math.abs(dy) >= Math.abs(dx);
                    const nx = -dy / len;
                    const ny = dx / len;
                    const [sx1, sy1] = mapPt(x1, y1);
                    const [sx2, sy2] = mapPt(x2, y2);

                    let ax1: number;
                    let ay1: number;
                    let ax2: number;
                    let ay2: number;
                    const rawOff = ann.offset ?? 0;
                    const isMacro = len > 0.25 * Math.max(fluidWUm, fluidHUm);
                    if (Math.abs(rawOff) < 1e-3 && isMacro) {
                      const extGap = Math.min(36, Math.max(20 * vbPerPx, 16));
                      if (isVertical) {
                        const outX = fluidRightPx + extGap;
                        ax1 = outX;
                        ay1 = sy1;
                        ax2 = outX;
                        ay2 = sy2;
                      } else {
                        const outY = Math.max(28, fluidTopPx - extGap);
                        ax1 = sx1;
                        ay1 = outY;
                        ax2 = sx2;
                        ay2 = outY;
                      }
                    } else {
                      const maxMicroOff = Math.max(45, len * 1.6);
                      const effOff = !isMacro && Math.abs(rawOff) > maxMicroOff ? Math.sign(rawOff) * maxMicroOff : rawOff;
                      [ax1, ay1] = mapPt(x1 + nx * effOff, y1 + ny * effOff);
                      [ax2, ay2] = mapPt(x2 + nx * effOff, y2 + ny * effOff);
                    }

                    const screenSpanPx = Math.hypot(ax2 - ax1, ay2 - ay1) / vbPerPx;
                    if (screenSpanPx < 14) return null;

                    const sdx = ax2 - ax1;
                    const sdy = ay2 - ay1;
                    const slen = Math.hypot(sdx, sdy) || 1;
                    const ux = sdx / slen;
                    const uy = sdy / slen;
                    const px = -uy;
                    const py = ux;
                    const mx = (ax1 + ax2) / 2;
                    const my = (ay1 + ay2) / 2;

                    const distTxt = Math.abs(len - Math.round(len)) < 0.05 ? `${Math.round(len)}` : len.toFixed(1);
                    const rawLbl = cleanDecimals((ann.label || '').trim());
                    const hasUnit = /(?:μm|um|mm|deg|°)/i.test(rawLbl);
                    const displayLbl = rawLbl ? (hasUnit ? rawLbl : `${rawLbl} ${distTxt} μm`) : `${distTxt} μm`;
                    const hasExt = Math.hypot(ax1 - sx1, ay1 - sy1) > 0.5 * vbPerPx || Math.hypot(ax2 - sx2, ay2 - sy2) > 0.5 * vbPerPx;

                    const shortSpan = slen < annArrowLen * 3.0;
                    const dir = shortSpan ? -1 : 1;
                    const arr1 = `M ${ax1} ${ay1} L ${ax1 + dir * ux * annArrowLen + px * annArrowW} ${ay1 + dir * uy * annArrowLen + py * annArrowW} L ${ax1 + dir * ux * annArrowLen - px * annArrowW} ${ay1 + dir * uy * annArrowLen - py * annArrowW} Z`;
                    const arr2 = `M ${ax2} ${ay2} L ${ax2 - dir * ux * annArrowLen + px * annArrowW} ${ay2 - dir * uy * annArrowLen + py * annArrowW} L ${ax2 - dir * ux * annArrowLen - px * annArrowW} ${ay2 - dir * uy * annArrowLen - py * annArrowW} Z`;
                    const tailLen = annArrowLen * 1.5;

                    const pillW = estimateWidthVb(displayLbl, 9.5) + pillPadX * 2;
                    const rowStep = pillH + 5 * vbPerPx;
                    const minY = Math.min(ay1, ay2);
                    const maxY = Math.max(ay1, ay2);
                    const shiftX = pillW * 0.6;
                    const cands: Array<[number, number]> = [];
                    if (isVertical) {
                      for (const dyOff of [14 * vbPerPx, 34 * vbPerPx, 56 * vbPerPx, 80 * vbPerPx]) {
                        cands.push([mx, minY - dyOff]);
                        cands.push([mx, maxY + dyOff]);
                        cands.push([mx - shiftX, minY - dyOff]);
                        cands.push([mx + shiftX, minY - dyOff]);
                        cands.push([mx - shiftX, maxY + dyOff]);
                        cands.push([mx + shiftX, maxY + dyOff]);
                      }
                      cands.push([mx + pillW / 2 + 8 * vbPerPx, my]);
                      cands.push([mx - pillW / 2 - 8 * vbPerPx, my]);
                    } else {
                      for (let r = 0; r < 4; r++) {
                        const dyOff = pillH / 2 + 6 * vbPerPx + r * rowStep;
                        cands.push([mx, my - dyOff]);
                        cands.push([mx, my + dyOff]);
                        cands.push([mx - shiftX, my - dyOff]);
                        cands.push([mx + shiftX, my - dyOff]);
                        cands.push([mx - shiftX, my + dyOff]);
                        cands.push([mx + shiftX, my + dyOff]);
                      }
                    }
                    const [pillCx, pillCy] = pickBestWhiteSpacePos(mx, my, pillW, pillH, cands);
                    const clampedX = Math.max(pillCx - pillW / 2, Math.min(pillCx + pillW / 2, mx));
                    const clampedY = Math.max(pillCy - pillH / 2, Math.min(pillCy + pillH / 2, my));
                    const needLeader = Math.hypot(clampedX - mx, clampedY - my) > 4 * vbPerPx;

                    return (
                      <g key={`ann-lin-${idx}`}>
                        {hasExt && (
                          <>
                            <line x1={sx1} y1={sy1} x2={ax1} y2={ay1} stroke={strokeCol} strokeWidth={0.75} strokeDasharray="2.5 2.5" opacity={0.65} vectorEffect="non-scaling-stroke" />
                            <line x1={sx2} y1={sy2} x2={ax2} y2={ay2} stroke={strokeCol} strokeWidth={0.75} strokeDasharray="2.5 2.5" opacity={0.65} vectorEffect="non-scaling-stroke" />
                          </>
                        )}
                        <line x1={ax1} y1={ay1} x2={ax2} y2={ay2} stroke={strokeCol} strokeWidth={1.05} vectorEffect="non-scaling-stroke" />
                        {shortSpan && (
                          <>
                            <line x1={ax1} y1={ay1} x2={ax1 - ux * tailLen} y2={ay1 - uy * tailLen} stroke={strokeCol} strokeWidth={1.0} vectorEffect="non-scaling-stroke" />
                            <line x1={ax2} y1={ay2} x2={ax2 + ux * tailLen} y2={ay2 + uy * tailLen} stroke={strokeCol} strokeWidth={1.0} vectorEffect="non-scaling-stroke" />
                          </>
                        )}
                        <path d={arr1} fill={strokeCol} />
                        <path d={arr2} fill={strokeCol} />
                        {needLeader && (
                          <line x1={mx} y1={my} x2={clampedX} y2={clampedY} stroke={strokeCol} strokeWidth={0.75} strokeOpacity={0.55} vectorEffect="non-scaling-stroke" />
                        )}
                        <rect
                          x={pillCx - pillW / 2}
                          y={pillCy - pillH / 2}
                          width={pillW}
                          height={pillH}
                          rx={pillRx}
                          fill="var(--surface)"
                          fillOpacity={0.95}
                          stroke={strokeCol}
                          strokeOpacity={0.55}
                          strokeWidth={0.85}
                          vectorEffect="non-scaling-stroke"
                        />
                        <text
                          x={pillCx}
                          y={pillCy}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fontSize={annFont}
                          fontWeight={600}
                          fill={strokeCol}
                        >
                          {displayLbl}
                        </text>
                      </g>
                    );
                  }
                  if (ann.kind === 'angle' && ann.vertex) {
                    const [vx, vy] = ann.vertex;
                    const [svx, svy] = mapPt(vx, vy);
                    const [sp1x, sp1y] = mapPt(ann.p1[0], ann.p1[1]);
                    const [sp2x, sp2y] = mapPt(ann.p2[0], ann.p2[1]);
                    const rawR = (ann.radius ?? 25) * scale;
                    if (rawR / vbPerPx < 10) return null;
                    const rPx = Math.max(10 * vbPerPx, rawR);
                    const a1 = Math.atan2(sp1y - svy, sp1x - svx);
                    const a2 = Math.atan2(sp2y - svy, sp2x - svx);
                    let delta = a2 - a1;
                    while (delta > Math.PI) delta -= Math.PI * 2;
                    while (delta < -Math.PI) delta += Math.PI * 2;
                    const mid = a1 + delta / 2;
                    const arcX1 = svx + Math.cos(a1) * rPx;
                    const arcY1 = svy + Math.sin(a1) * rPx;
                    const arcX2 = svx + Math.cos(a1 + delta) * rPx;
                    const arcY2 = svy + Math.sin(a1 + delta) * rPx;
                    const arcMidX = svx + Math.cos(mid) * rPx;
                    const arcMidY = svy + Math.sin(mid) * rPx;
                    const sweep = delta >= 0 ? 1 : 0;
                    const cleanAngLbl = ann.label ? cleanDecimals(ann.label) : '';
                    const angPillW = cleanAngLbl ? estimateWidthVb(cleanAngLbl, 9.5) + pillPadX * 2 : 0;
                    const angCands: Array<[number, number]> = [];
                    for (const dyOff of [18 * vbPerPx, 38 * vbPerPx, 60 * vbPerPx, 84 * vbPerPx]) {
                      angCands.push([arcMidX, arcMidY + dyOff]);
                      angCands.push([arcMidX, arcMidY - dyOff]);
                      angCands.push([arcMidX + angPillW * 0.55, arcMidY + dyOff]);
                      angCands.push([arcMidX - angPillW * 0.55, arcMidY + dyOff]);
                      angCands.push([arcMidX + angPillW * 0.55, arcMidY - dyOff]);
                      angCands.push([arcMidX - angPillW * 0.55, arcMidY - dyOff]);
                    }
                    const [angCx, angCy] = cleanAngLbl
                      ? pickBestWhiteSpacePos(arcMidX, arcMidY, angPillW, pillH, angCands)
                      : [arcMidX, arcMidY];
                    const angEdgeX = Math.max(angCx - angPillW / 2, Math.min(angCx + angPillW / 2, arcMidX));
                    const angEdgeY = Math.max(angCy - pillH / 2, Math.min(angCy + pillH / 2, arcMidY));
                    const needAngLeader = cleanAngLbl && Math.hypot(angEdgeX - arcMidX, angEdgeY - arcMidY) > 4 * vbPerPx;
                    return (
                      <g key={`ann-ang-${idx}`}>
                        <line x1={svx} y1={svy} x2={sp1x} y2={sp1y} stroke={strokeCol} strokeWidth={0.85} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
                        <line x1={svx} y1={svy} x2={sp2x} y2={sp2y} stroke={strokeCol} strokeWidth={0.85} strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
                        <path
                          d={`M ${arcX1} ${arcY1} A ${rPx} ${rPx} 0 0 ${sweep} ${arcX2} ${arcY2}`}
                          fill="none"
                          stroke={strokeCol}
                          strokeWidth={1.05}
                          vectorEffect="non-scaling-stroke"
                        />
                        {needAngLeader && (
                          <line x1={arcMidX} y1={arcMidY} x2={angEdgeX} y2={angEdgeY} stroke={strokeCol} strokeWidth={0.75} strokeOpacity={0.55} vectorEffect="non-scaling-stroke" />
                        )}
                        {cleanAngLbl && (
                          <>
                            <rect
                              x={angCx - angPillW / 2}
                              y={angCy - pillH / 2}
                              width={angPillW}
                              height={pillH}
                              rx={pillRx}
                              fill="var(--surface)"
                              fillOpacity={0.95}
                              stroke={strokeCol}
                              strokeOpacity={0.55}
                              strokeWidth={0.85}
                              vectorEffect="non-scaling-stroke"
                            />
                            <text
                              x={angCx}
                              y={angCy}
                              textAnchor="middle"
                              dominantBaseline="central"
                              fontSize={annFont}
                              fontWeight={600}
                              fill={strokeCol}
                            >
                              {cleanAngLbl}
                            </text>
                          </>
                        )}
                      </g>
                    );
                  }
                  return null;
                })}
              </g>
            );
          }

          const combined = (
            <g className="unified-dims-layer" style={{ pointerEvents: 'none' }}>
              {autoMacroEl}
              {portLeadEl}
              {cadAnnEl}
            </g>
          );
          annLayoutCacheRef.current = {
            previewData,
            key: cacheKey,
            elements: combined,
          };
          return combined;
        })()}

        {zoom <= 260 && (showFullPortLabels
          ? placedLabels.map(
              ({ port, label, isOutlet, lx, ly, pillW, pillH, dotOffset, textStartOffset, lblFontSize, leader }) => {
                const accent = isOutlet ? 'var(--warning)' : 'var(--accent)';
                const pillLeft = lx - pillW / 2;
                return (
                  <g key={`lbl-${port.name}`} style={{ pointerEvents: 'none' }}>
                    {leader && (
                      <line
                        x1={leader.x1}
                        y1={leader.y1}
                        x2={leader.x2}
                        y2={leader.y2}
                        stroke="var(--border-strong)"
                        strokeWidth={1}
                        strokeDasharray="2.5 2.5"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                    <rect
                      x={pillLeft}
                      y={ly - pillH / 2}
                      width={pillW}
                      height={pillH}
                      rx={pillH / 2}
                      fill="var(--surface)"
                      stroke="var(--border-strong)"
                      strokeWidth={0.9}
                      vectorEffect="non-scaling-stroke"
                    />
                    <circle
                      cx={pillLeft + dotOffset}
                      cy={ly}
                      r={2.2}
                      fill={accent}
                    />
                    <text
                      ref={(node) => {
                        textRefs.current[port.name] = node;
                      }}
                      className="lbl-text"
                      x={pillLeft + textStartOffset}
                      y={ly}
                      textAnchor="start"
                      dominantBaseline="central"
                      style={{ fontSize: lblFontSize, strokeWidth: 0 }}
                    >
                      {label}
                    </text>
                  </g>
                );
              }
            )
          : portCircles.map(({ port, px, py }) => {
              const baseLabel = getPortLabel(port.name);
              const diam = port.port_diameter_um || (port as { diameter_um?: number }).diameter_um;
              const tip = diam ? `${baseLabel} · Ø${diam} μm` : baseLabel;
              const isOutlet = isOutletPort(port.name);
              const accent = isOutlet ? 'var(--warning)' : 'var(--accent)';
              return (
                <circle
                  key={`dot-${port.name}`}
                  cx={px}
                  cy={py}
                  r={2.2}
                  fill={accent}
                  stroke="var(--surface)"
                  strokeWidth={0.9}
                  vectorEffect="non-scaling-stroke"
                >
                  <title>{tip}</title>
                </circle>
              );
            }))}

        {/* Interactive 2-Point CAD Measurement Ruler Overlay */}
        {measureStart && (measureEnd || cursorUm) && (() => {
          const endPt = measureEnd ?? cursorUm!;
          const [mx1, my1] = mapPt(measureStart.x, measureStart.y);
          const [mx2, my2] = mapPt(endPt.x, endPt.y);
          const dUm = Math.hypot(endPt.x - measureStart.x, endPt.y - measureStart.y);
          const dxUm = Math.abs(endPt.x - measureStart.x);
          const dyUm = Math.abs(endPt.y - measureStart.y);
          const svgRect = svgRef.current?.getBoundingClientRect();
          const baseS =
            svgRect && svgRect.width > 0 && svgRect.height > 0
              ? Math.min(svgRect.width / 600, svgRect.height / 380)
              : 1.5;
          const vbPerPx = 1 / Math.max(0.15, baseS * Math.max(0.25, zoom / 100));
          const mFont = 11 * vbPerPx;
          const mRingR = 2.6 * vbPerPx;
          const mCol = '#059669';
          const fmt = (v: number) => (Math.abs(v - Math.round(v)) < 0.05 ? `${Math.round(v)}` : v.toFixed(1));
          const isDiagonal = dxUm >= 1.5 && dyUm >= 1.5;
          const lbl = isDiagonal ? `${fmt(dUm)} μm  (ΔX ${fmt(dxUm)} · ΔY ${fmt(dyUm)})` : `${fmt(dUm)} μm`;
          const pillW = (lbl.length * 6.6 + 14) * vbPerPx;
          const pillH = 20 * vbPerPx;
          const pillRx = 4.5 * vbPerPx;
          const isVert = Math.abs(my2 - my1) >= Math.abs(mx2 - mx1);
          const midX = (mx1 + mx2) / 2;
          const midY = (my1 + my2) / 2;
          const pillCx = isVert ? midX + pillW / 2 + 10 * vbPerPx : midX;
          const pillCy = isVert ? midY : midY - pillH / 2 - 8 * vbPerPx;
          return (
            <g className="cad-measure-overlay" style={{ pointerEvents: 'none' }}>
              <line x1={mx1} y1={my1} x2={mx2} y2={my2} stroke={mCol} strokeWidth={1.3} strokeDasharray={measureEnd ? undefined : '4 3'} vectorEffect="non-scaling-stroke" />
              <circle cx={mx1} cy={my1} r={mRingR} fill="var(--surface)" stroke={mCol} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
              <circle cx={mx2} cy={my2} r={mRingR} fill="var(--surface)" stroke={mCol} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
              {isVert && (
                <line x1={midX} y1={midY} x2={pillCx - pillW / 2} y2={pillCy} stroke={mCol} strokeWidth={0.85} strokeOpacity={0.6} vectorEffect="non-scaling-stroke" />
              )}
              <rect
                x={pillCx - pillW / 2}
                y={pillCy - pillH / 2}
                width={pillW}
                height={pillH}
                rx={pillRx}
                fill="var(--surface)"
                fillOpacity={0.96}
                stroke={mCol}
                strokeWidth={1.0}
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={pillCx}
                y={pillCy}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={mFont}
                fontWeight={600}
                fill={mCol}
                className="mono"
              >
                {lbl}
              </text>
            </g>
          );
        })()}
      </g>
    );
  };

  const renderTJunctionSchematic = () => {
    worldMapRef.current = null;
    const outHalf = Math.max(22, Math.min(42, (ow / 150) * 30));
    const inHalf = Math.max(16, Math.min(34, (cw / 100) * 20));
    const topHalf = Math.max(16, Math.min(34, (dw / 100) * 20));
    const cy = 190;
    const jx = 270;
    const pathD = `M70,${cy - inHalf} H${jx - topHalf} V70 H${jx + topHalf} V${cy - outHalf} H520 V${
      cy + outHalf
    } H${jx + topHalf} V${cy + inHalf} H70 Z`;

    const portsSpec = [
      { key: 'in1', cx: 70, cy, r: 20 },
      { key: 'in2', cx: jx, cy: 70, r: 20 },
      { key: 'out', cx: 520, cy, r: 22 },
    ];
    const tPolyMaskId = `t-poly-mask-${safeId}`;
    const tPortMaskId = `t-port-mask-${safeId}`;
    const tFillMaskId = `t-fill-mask-${safeId}`;

    return (
      <>
        <defs>
          <mask id={tPolyMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="600" height="380">
            <rect x="0" y="0" width="600" height="380" fill="white" />
            {portsSpec.map((p) => (
              <circle key={`t-cut-${p.key}`} cx={p.cx} cy={p.cy} r={Math.max(0, p.r - 0.5)} fill="black" />
            ))}
          </mask>
          <mask id={tPortMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="600" height="380">
            <rect x="0" y="0" width="600" height="380" fill="white" />
            <path d={pathD} fill="black" />
          </mask>
          <mask id={tFillMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="600" height="380">
            <rect x="0" y="0" width="600" height="380" fill="black" />
            <path d={pathD} fill="white" />
            {portsSpec.map((p) => (
              <circle key={`t-fmask-${p.key}`} cx={p.cx} cy={p.cy} r={p.r} fill="white" />
            ))}
          </mask>
        </defs>

        <g style={{ pointerEvents: 'none' }}>
          {portsSpec.map((p) => (
            <circle key={`t-bg-${p.key}`} cx={p.cx} cy={p.cy} r={p.r} fill="var(--surface-2)" stroke="none" />
          ))}
          <path d={pathD} fill="var(--surface-2)" stroke="none" />
          <rect
            x="0"
            y="0"
            width="600"
            height="380"
            fill="var(--channel-fill)"
            stroke="none"
            mask={`url(#${tFillMaskId})`}
          />
        </g>

        <path
          d={pathD}
          fill="none"
          stroke="var(--channel-stroke)"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="miter"
          mask={`url(#${tPolyMaskId})`}
        />
        {portsSpec.map((p) => (
          <circle
            key={`t-ring-${p.key}`}
            cx={p.cx}
            cy={p.cy}
            r={p.r}
            fill="none"
            stroke="var(--channel-stroke)"
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
            mask={`url(#${tPortMaskId})`}
          />
        ))}

        {showDims && (
          <>
            <g className="dim">
              <line className="dim-line" x1={160} y1={cy - inHalf} x2={160} y2={cy + inHalf} />
              <line className="dim-line" x1={155} y1={cy - inHalf} x2={165} y2={cy - inHalf} />
              <line className="dim-line" x1={155} y1={cy + inHalf} x2={165} y2={cy + inHalf} />
              <text className="dim-text" x={160} y={cy + inHalf + 20} textAnchor="middle">
                {cw} μm
              </text>
            </g>
            <g className="dim">
              <line className="dim-line" x1={jx - topHalf} y1={120} x2={jx + topHalf} y2={120} />
              <line className="dim-line" x1={jx - topHalf} y1={115} x2={jx - topHalf} y2={125} />
              <line className="dim-line" x1={jx + topHalf} y1={115} x2={jx + topHalf} y2={125} />
              <text className="dim-text" x={jx - topHalf - 8} y={124} textAnchor="end">
                {dw} μm
              </text>
            </g>
            <g className="dim">
              <line className="dim-line" x1={420} y1={cy - outHalf} x2={420} y2={cy + outHalf} />
              <line className="dim-line" x1={415} y1={cy - outHalf} x2={425} y2={cy - outHalf} />
              <line className="dim-line" x1={415} y1={cy + outHalf} x2={425} y2={cy + outHalf} />
              <text className="dim-text" x={420} y={cy + outHalf + 20} textAnchor="middle">
                {ow} μm
              </text>
            </g>
            <g className="dim">
              <line className="dim-line" x1={70} y1={290} x2={520} y2={290} />
              <line className="dim-line" x1={70} y1={270} x2={70} y2={298} strokeDasharray="2 3" />
              <line className="dim-line" x1={520} y1={270} x2={520} y2={298} strokeDasharray="2 3" />
              <rect x={256} y={281} width={88} height={18} rx={4} fill="var(--surface-2)" />
              <text className="dim-text" x={300} y={294} textAnchor="middle">
                {totalLen} μm (L)
              </text>
            </g>
          </>
        )}

        <text className="lbl-text" x={70} y={236} textAnchor="middle">
          入口 A · 连续相 ({cl} μm)
        </text>
        <text className="lbl-text" x={jx} y={38} textAnchor="middle">
          入口 B · 分散相 ({dl} μm)
        </text>
        <text className="lbl-text" x={520} y={238} textAnchor="middle">
          出口 ({ol} μm)
        </text>
      </>
    );
  };

  if (mode === 'simulation' && !simConverged) {
    return (
      <div
        className="canvas canvas-sim"
        style={{
          minHeight: 148,
          height: 'auto',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: 8,
          padding: '16px 18px',
        }}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="badge badge-warning">
            <span className="dot"></span>
            {simStatusText || '尚未完成求解验证'}
          </span>
          <span className="mono text-[11.5px] text-[var(--text-3)]">
            {simDimension} · {versionLabel}
          </span>
        </div>
        <div className="text-[12.5px] leading-relaxed text-[var(--text-2)]">
          {simStatusText?.includes('SOLVER_TIMEOUT')
            ? '求解超时：请确认本地 COMSOL 计算节点在线；如结构较复杂，建议优先使用 2D 模式或适当降低网格密度后重试。'
            : '当前无已收敛的云图结果；可在下方调整参数并点击「启动 COMSOL 仿真」，或直接在左侧对话提出仿真需求。'}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={canvasContainerRef}
      className={`canvas ${mode === 'simulation' ? 'canvas-sim' : ''} ${measureMode ? 'measuring' : panMode || zoom > 100 ? 'panning' : ''}`}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseLeave}
    >
      {mode !== 'preview' && (
      <div className="canvas-info">
        <>
            <span className="badge badge-success">
              <span className="dot"></span>已收敛
            </span>
            <span className="badge">
              {simField === 'velocity'
                ? simDimension === '2D'
                  ? '速度幅值 · 2D 平面'
                  : `速度幅值 · z = ${Math.round(h / 2)} μm`
                : simField === 'pressure'
                ? `压力分布 (Pa) · ${simDimension}`
                : `流线分布 · ${simDimension}`}
            </span>
            {onChangeSimField && (
              <div style={{ display: 'inline-flex', gap: 4 }}>
                {(['velocity', 'pressure', 'streamlines'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`badge ${simField === f ? 'badge-accent' : ''}`}
                    onClick={() => onChangeSimField(f)}
                  >
                    {f === 'velocity' ? '速度场' : f === 'pressure' ? '压力场' : '流线'}
                  </button>
                ))}
              </div>
            )}
          </>
      </div>
      )}

      {(mode === 'preview' || (mode === 'simulation' && simConverged)) && onSwitchTo3D && (
        <div className="canvas-mode-switch canvas-mode-switch-astryx">
          <button type="button" className="active">
            2D
          </button>
          <button type="button" onClick={onSwitchTo3D}>
            3D
          </button>
        </div>
      )}

      {activeSimImageUrl ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'grid',
            placeItems: 'center',
            padding: '20px 24px',
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})`,
          }}
        >
          <img
            src={activeSimImageUrl}
            alt={simField}
            draggable={false}
            style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 8 }}
          />
        </div>
      ) : (() => {
        void canvasTick;
        const zFactor = Math.max(0.25, zoom / 100);
        const containerEl = canvasContainerRef.current;
        const cwPx = containerEl?.clientWidth || 600;
        const chPx = containerEl?.clientHeight || 380;
        const baseSvgScale = Math.min(cwPx / 600, chPx / 380) || 1;
        const effSvgScale = baseSvgScale * zFactor;
        const vbW = 600 / zFactor;
        const vbH = 380 / zFactor;
        const vbX = 300 - pan.x / effSvgScale - vbW / 2;
        const vbY = 190 - pan.y / effSvgScale - vbH / 2;
        const svgViewBox = `${vbX.toFixed(3)} ${vbY.toFixed(3)} ${vbW.toFixed(3)} ${vbH.toFixed(3)}`;
        const willRenderPolygon =
          mode === 'preview' &&
          (((preferServerOutline || isCustomLayout) && hasServerShapes) ||
            (!isCustomLayout && design.chip_type !== 'T_junction'));
        if (!willRenderPolygon) {
          worldMapRef.current = null;
        }
        return (
          <svg
            ref={svgRef}
            className="chip-svg"
            viewBox={svgViewBox}
            preserveAspectRatio="xMidYMid meet"
            style={{ width: '100%', height: '100%' }}
          >
            {mode === 'preview' ? (
              (preferServerOutline || isCustomLayout) && hasServerShapes ? (
                renderPolygonOutline()
              ) : isCustomLayout ? (
                <g>
                  <text x="300" y="185" textAnchor="middle" className="lbl-text" style={{ fontSize: 13 }}>
                    正在等待服务端生成二维轮廓…
                  </text>
                </g>
              ) : design.chip_type === 'T_junction' ? (
                renderTJunctionSchematic()
              ) : (
                renderPolygonOutline()
              )
            ) : (
              <g>
                <text x="300" y="185" textAnchor="middle" className="lbl-text" style={{ fontSize: 13 }}>
                  仿真图片尚未加载
                </text>
              </g>
            )}
          </svg>
        );
      })()}

      {mode === 'preview' && (() => {
        const rawShapes = previewData?.shapes || [];
        const layerMap = new Map<string, { color: string; kind: string }>();
        for (const s of rawShapes) {
          const ln = s.layer || 'main';
          if (ln !== 'main' && !layerMap.has(ln)) {
            layerMap.set(ln, { color: s.color || '#3b82f6', kind: s.kind || 'fluid' });
          }
        }
        if (layerMap.size === 0) return null;
        return (
          <div
            className="canvas-layer-legend"
            style={{
              zIndex: 6,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 6,
              maxWidth: 'calc(100% - 24px)',
              padding: '5px 8px',
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              background: 'color-mix(in srgb, var(--surface) 92%, transparent)',
              backdropFilter: 'blur(6px)',
            }}
          >
            <span style={{ fontSize: 11, color: 'var(--text-3)', fontWeight: 600 }}>图层</span>
            {Array.from(layerMap.entries()).map(([lname, meta]) => {
              const isHidden = Boolean(hiddenLayers[lname]);
              return (
                <button
                  key={lname}
                  type="button"
                  onClick={() => setHiddenLayers((prev) => ({ ...prev, [lname]: !prev[lname] }))}
                  title={isHidden ? `点击显示图层 ${lname}` : `点击隐藏图层 ${lname}`}
                  className="badge mono whitespace-nowrap"
                  style={{
                    cursor: 'pointer',
                    opacity: isHidden ? 0.4 : 1,
                    borderColor: isHidden ? 'var(--border)' : meta.color,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '2px 7px',
                    fontSize: 11,
                  }}
                >
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: meta.color,
                      display: 'inline-block',
                    }}
                  />
                  <span>{lname}</span>
                </button>
              );
            })}
          </div>
        );
      })()}

      {mode === 'preview' && (() => {
        void canvasTick;
        let scaleBar: { label: string; widthPx: number } | null = null;
        const map = worldMapRef.current;
        const svgEl = svgRef.current;
        if (map && svgEl) {
          const rect = svgEl.getBoundingClientRect();
          const baseS = Math.min(rect.width / 600, rect.height / 380);
          const effS = baseS * Math.max(0.25, zoom / 100);
          const pxPerUm = effS * map.scale;
          if (pxPerUm > 0 && Number.isFinite(pxPerUm)) {
            const targetUm = 74 / pxPerUm;
            const exp = Math.floor(Math.log10(Math.max(targetUm, 1e-6)));
            let bestUm = Math.pow(10, exp);
            let bestDist = Infinity;
            for (const e of [exp - 1, exp, exp + 1]) {
              const base = Math.pow(10, e);
              for (const m of [1, 2, 5]) {
                const cand = m * base;
                const px = cand * pxPerUm;
                if (px >= 32 && px <= 136) {
                  const dist = Math.abs(px - 76);
                  if (dist < bestDist) {
                    bestDist = dist;
                    bestUm = cand;
                  }
                }
              }
            }
            const widthPx = Math.max(24, Math.min(140, Math.round(bestUm * pxPerUm)));
            const fmt = (v: number) => (Math.abs(v - Math.round(v)) < 1e-3 ? `${Math.round(v)}` : v.toFixed(1));
            const label =
              bestUm >= 1000
                ? `${fmt(bestUm / 1000)} mm`
                : bestUm < 1
                ? `${fmt(bestUm * 1000)} nm`
                : `${fmt(bestUm)} μm`;
            scaleBar = { label, widthPx };
          }
        }
        const metaParts: string[] = [];
        if (h > 0) metaParts.push(`H ${h} μm`);
        const alignHudCount = serverShapes.filter((s) => s.kind === 'alignment').length;
        if (alignHudCount > 0) metaParts.push(`对准标记 ×${alignHudCount}`);
        const portHudCount = previewData?.ports?.length ?? 0;
        if (portHudCount > 12) metaParts.push(`${portHudCount} 端口`);
        const metaSummary = metaParts.join(' · ');

        if (!scaleBar && !cursorUm && !metaSummary) return null;
        return (
          <div className="canvas-hud-left">
            {scaleBar && (
              <div className="canvas-scalebar" aria-hidden="true">
                <span className="canvas-scalebar-line" style={{ width: scaleBar.widthPx }} />
                <span className="mono">{scaleBar.label}</span>
              </div>
            )}
            {metaSummary && (
              <div className="canvas-coords mono" aria-hidden="true">
                <span>{metaSummary}</span>
              </div>
            )}
            {cursorUm && (
              <div className="canvas-coords mono" aria-hidden="true">
                <span>X {cursorUm.x.toFixed(1)}</span>
                <span className="opacity-40">·</span>
                <span>Y {cursorUm.y.toFixed(1)} μm</span>
              </div>
            )}
          </div>
        );
      })()}

      {mode === 'preview' && (
        <div className="canvas-toolbar">
          <button
            type="button"
            className={`btn btn-ghost btn-icon btn-sm ${panMode ? 'active' : ''}`}
            title={panMode ? '退出平移模式' : '平移画布'}
            onClick={() => setPanMode((v) => !v)}
          >
            <Hand className="icon icon-sm" />
          </button>
          <span className="sep"></span>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            title="缩小"
            onClick={() => stepZoom(1 / 1.35)}
          >
            <ZoomOut className="icon icon-sm" />
          </button>
          <span className="zoom" title="滚轮可围绕鼠标位置无级缩放（最高 20000%）">{zoom}%</span>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            title="放大"
            onClick={() => stepZoom(1.35)}
          >
            <ZoomIn className="icon icon-sm" />
          </button>
          <span className="sep"></span>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            title="适应窗口"
            onClick={resetView}
          >
            <Maximize2 className="icon icon-sm" />
          </button>
          <button
            type="button"
            className={`btn btn-ghost btn-icon btn-sm ${showDims ? 'active' : ''}`}
            title="显示/隐藏尺寸标注"
            onClick={() => setShowDims((v) => !v)}
          >
            <Ruler className="icon icon-sm" />
          </button>
          {Array.isArray(previewData?.annotations) && previewData.annotations.length > 0 && (() => {
            const totalAnns = previewData.annotations.length;
            const enabledAnns = previewData.annotations.filter((a, i) => isAnnEnabled(a, i)).length;
            return (
              <button
                type="button"
                className={`btn btn-ghost btn-sm ${dimMenuOpen ? 'active' : ''}`}
                style={{ fontSize: 11, padding: '0 7px', height: 26, whiteSpace: 'nowrap' }}
                title="自定义勾选要显示的尺寸标注（默认开启推荐项，可按需开启各级分流宽等更多标注）"
                onClick={(e) => {
                  e.stopPropagation();
                  if (!showDims) setShowDims(true);
                  setDimMenuOpen((v) => !v);
                }}
              >
                标注 {enabledAnns}/{totalAnns}
              </button>
            );
          })()}
          <button
            type="button"
            className={`btn btn-ghost btn-icon btn-sm ${measureMode ? 'active' : ''}`}
            title={measureMode ? '退出测距尺 (Esc)' : '测距尺：点击任意两点测量精确微米尺寸（自动吸附边缘）'}
            onClick={() => {
              setMeasureMode((v) => {
                if (v) {
                  setMeasureStart(null);
                  setMeasureEnd(null);
                } else {
                  setPanMode(false);
                }
                return !v;
              });
            }}
          >
            <Crosshair className="icon icon-sm" />
          </button>
        </div>
      )}

      {mode === 'preview' && dimMenuOpen && Array.isArray(previewData?.annotations) && previewData.annotations.length > 0 && (() => {
        const allAnns = previewData.annotations.map((ann, idx) => ({
          ann,
          idx,
          id: getAnnId(ann, idx),
          enabled: isAnnEnabled(ann, idx),
          recommended: ann.recommended !== false,
        }));
        const recList = allAnns.filter((x) => x.recommended);
        const optList = allAnns.filter((x) => !x.recommended);
        const setPreset = (modeKind: 'recommended' | 'all' | 'none') => {
          if (modeKind === 'recommended') {
            setDimOverrides({});
          } else {
            const next: Record<string, boolean> = {};
            for (const item of allAnns) next[item.id] = modeKind === 'all';
            setDimOverrides(next);
          }
          if (modeKind !== 'none' && !showDims) setShowDims(true);
        };
        const renderGroup = (title: string, items: typeof allAnns) =>
          items.length === 0 ? null : (
            <div style={{ marginTop: 6 }}>
              <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-3)', marginBottom: 4 }}>
                {title}（{items.filter((x) => x.enabled).length}/{items.length}）
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(145px, 1fr))', gap: 4 }}>
                {items.map((item) => (
                  <label
                    key={item.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '3px 6px',
                      borderRadius: 5,
                      cursor: 'pointer',
                      fontSize: 11,
                      background: item.enabled ? 'color-mix(in srgb, var(--accent) 10%, transparent)' : 'transparent',
                      border: `1px solid ${item.enabled ? 'color-mix(in srgb, var(--accent) 40%, transparent)' : 'var(--border)'}`,
                      color: item.enabled ? 'var(--text)' : 'var(--text-2)',
                      userSelect: 'none',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={item.enabled}
                      onChange={() =>
                        setDimOverrides((prev) => ({
                          ...prev,
                          [item.id]: !item.enabled,
                        }))
                      }
                      style={{ margin: 0, accentColor: 'var(--accent)' }}
                    />
                    <span className="truncate" title={item.ann.label}>
                      {item.ann.label}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          );
        return (
          <div
            className="canvas-dim-popover"
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              bottom: 54,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 25,
              width: 360,
              maxWidth: 'calc(100% - 24px)',
              maxHeight: 'min(280px, calc(100% - 68px))',
              overflowY: 'auto',
              padding: '10px 12px',
              borderRadius: 10,
              border: '1px solid var(--border-strong)',
              background: 'color-mix(in srgb, var(--surface) 96%, transparent)',
              backdropFilter: 'blur(10px)',
              boxShadow: '0 8px 28px rgba(0, 0, 0, 0.14)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>
                工程尺寸标注管理
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: 10.5, height: 22, padding: '0 6px' }} onClick={() => setPreset('recommended')}>
                  仅推荐
                </button>
                <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: 10.5, height: 22, padding: '0 6px' }} onClick={() => setPreset('all')}>
                  全选
                </button>
                <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: 10.5, height: 22, padding: '0 6px' }} onClick={() => setPreset('none')}>
                  清空
                </button>
                <button type="button" className="btn btn-ghost btn-sm" style={{ fontSize: 11, height: 22, padding: '0 5px' }} onClick={() => setDimMenuOpen(false)}>
                  ✕
                </button>
              </div>
            </div>
            <div style={{ fontSize: 10.5, color: 'var(--text-3)', marginBottom: 4 }}>
              已选标注随缩放自动渐进显露（小尺寸放大后自动浮现于空白带）
            </div>
            {renderGroup('推荐核心标注', recList)}
            {renderGroup('更多可选标注', optList)}
          </div>
        );
      })()}
    </div>
  );
};