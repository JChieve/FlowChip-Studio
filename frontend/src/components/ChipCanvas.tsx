import React, { useState, useRef } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import {
  Hand,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Ruler,
} from 'lucide-react';
import { Design, PreviewData } from '../types';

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
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  const isModular = String(design.chip_type) === 'modular';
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

  const handleMouseDown = (e: React.MouseEvent) => {
    if (!panMode && e.button !== 1) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragRef.current.active) return;
    setPan({
      x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
      y: dragRef.current.origY + (e.clientY - dragRef.current.startY),
    });
  };

  const handleMouseUp = () => {
    dragRef.current.active = false;
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 10 : -10;
    setZoom((z) => Math.max(50, Math.min(250, z + delta)));
  };

  const resetView = () => {
    setZoom(100);
    setPan({ x: 0, y: 0 });
  };

  const getPortLabel = (name: string) => {
    if (name === 'inlet_1') {
      return design.chip_type === 'T_junction' ? '入口 A · 连续相' : '入口 1';
    }
    if (name === 'inlet_2') {
      return design.chip_type === 'T_junction' ? '入口 B · 分散相' : '入口 2';
    }
    if (name.startsWith('inlet_')) {
      return `入口 ${name.slice('inlet_'.length)}`;
    }
    if (name.startsWith('inlet')) {
      return '入口';
    }
    if (name === 'outlet') {
      return '出口';
    }
    if (name.startsWith('outlet_')) {
      return `出口 ${name.slice('outlet_'.length)}`;
    }
    return name;
  };

  const activeSimImageUrl =
    mode === 'simulation' && simConverged && simImageUrls
      ? simImageUrls[simField]
      : undefined;

  const renderPolygonOutline = () => {
    if (!previewData || !previewData.outline || previewData.outline.length < 3) return null;

    const pts = previewData.outline;
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => -p[1]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const spanX = Math.max(maxX - minX, 100);
    const spanY = Math.max(maxY - minY, 100);

    const targetW = 440;
    const targetH = 220;
    const scale = Math.min(targetW / spanX, targetH / spanY);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    const mapPt = (x: number, yUm: number): [number, number] => {
      const y = -yUm;
      return [300 + (x - cx) * scale, 185 + (y - cy) * scale];
    };

    const pointsAttr = pts
      .map(([x, y]) => {
        const [sx, sy] = mapPt(x, y);
        return `${sx.toFixed(1)},${sy.toFixed(1)}`;
      })
      .join(' ');

    const dimText = isModular
      ? `总尺寸 ${Math.round(maxX - minX)} × ${Math.round(maxY - minY)} μm`
      : `${totalLen} μm · W=${cw}/${ow} μm`;

    const reservoirR = 20;
    // 仅对后端未合并真实圆形储液池的端口绘制前端示意圆
    const schematicPorts = previewData.ports.filter((p) => !p.port_diameter_um);
    const hasSchematicPorts = schematicPorts.length > 0;
    const polyStrokeMaskId = `poly-stroke-mask-${safeId}`;
    const portStrokeMaskId = `port-stroke-mask-${safeId}`;
    const fillMaskId = `union-fill-mask-${safeId}`;

    return (
      <g>
        {hasSchematicPorts && (
          <defs>
            {/* 1. 通道描边遮罩：抠除示意圆内部，隐藏穿圆而过的端口端边 */}
            <mask id={polyStrokeMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="600" height="380">
              <rect x="0" y="0" width="600" height="380" fill="white" />
              {schematicPorts.map((port) => {
                const [px, py] = mapPt(port.center_um[0], port.center_um[1]);
                return (
                  <circle
                    key={`cut-poly-${port.name}`}
                    cx={px}
                    cy={py}
                    r={Math.max(0, reservoirR - 0.5)}
                    fill="black"
                  />
                );
              })}
            </mask>

            {/* 2. 示意圆描边遮罩：抠除通道多边形内部，在交界处留出缺口 */}
            <mask id={portStrokeMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="600" height="380">
              <rect x="0" y="0" width="600" height="380" fill="white" />
              <polygon points={pointsAttr} fill="black" />
            </mask>

            {/* 3. 并集填充遮罩：通道与示意圆只叠一层半透明填充，避免重叠区域变深 */}
            <mask id={fillMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="600" height="380">
              <rect x="0" y="0" width="600" height="380" fill="black" />
              <polygon points={pointsAttr} fill="white" />
              {schematicPorts.map((port) => {
                const [px, py] = mapPt(port.center_um[0], port.center_um[1]);
                return (
                  <circle
                    key={`fill-mask-${port.name}`}
                    cx={px}
                    cy={py}
                    r={reservoirR}
                    fill="white"
                  />
                );
              })}
            </mask>
          </defs>
        )}

        {/* 1. 填充层 */}
        <g style={{ pointerEvents: 'none' }}>
          {schematicPorts.map((port) => {
            const [px, py] = mapPt(port.center_um[0], port.center_um[1]);
            return (
              <circle
                key={`bg-${port.name}`}
                cx={px}
                cy={py}
                r={reservoirR}
                fill="var(--surface-2)"
                stroke="none"
              />
            );
          })}
          <polygon points={pointsAttr} fill="var(--surface-2)" stroke="none" />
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
            <polygon points={pointsAttr} fill="var(--channel-fill)" stroke="none" />
          )}
        </g>

        {/* 2. 描边层 */}
        <polygon
          points={pointsAttr}
          fill="none"
          stroke="var(--channel-stroke)"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
          mask={hasSchematicPorts ? `url(#${polyStrokeMaskId})` : undefined}
        />
        {schematicPorts.map((port) => {
          const [px, py] = mapPt(port.center_um[0], port.center_um[1]);
          return (
            <circle
              key={`ring-${port.name}`}
              cx={px}
              cy={py}
              r={reservoirR}
              fill="none"
              stroke="var(--channel-stroke)"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
              mask={`url(#${portStrokeMaskId})`}
            />
          );
        })}

        {/* 3. 顶层端口标签 */}
        {previewData.ports.map((port) => {
          const hasRealReservoir = Boolean(port.port_diameter_um && port.reservoir_center_um);
          const anchor = hasRealReservoir ? port.reservoir_center_um! : port.center_um;
          const [px, py] = mapPt(anchor[0], anchor[1]);
          const baseLabel = getPortLabel(port.name);
          const label = port.port_diameter_um
            ? `${baseLabel} (Ø${port.port_diameter_um} μm)`
            : baseLabel;
          const rPx = hasRealReservoir ? (port.port_diameter_um! / 2) * scale : reservoirR;
          const offsetY = port.normal[1] > 0.3 ? -(rPx + 8) : rPx + 14;
          return (
            <text
              key={`lbl-${port.name}`}
              className="lbl-text"
              x={px}
              y={Math.max(16, Math.min(368, py + offsetY))}
              textAnchor="middle"
            >
              {label}
            </text>
          );
        })}

        {showDims && (
          <g className="dim">
            <line className="dim-line" x1={80} y1={315} x2={520} y2={315} />
            <rect x={210} y={305} width={180} height={18} rx={4} fill="var(--surface-2)" />
            <text className="dim-text" x={300} y={318} textAnchor="middle">
              {dimText}
            </text>
          </g>
        )}
      </g>
    );
  };

  const renderTJunctionSchematic = () => {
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

  return (
    <div
      className={`canvas ${panMode ? 'panning' : ''}`}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onWheel={handleWheel}
    >
      <div className="canvas-info">
        {mode === 'preview' ? (
          <>
            <span className="badge mono">
              {versionLabel}
              {geometryId ? ` · ${geometryId.slice(0, 8)}` : ''}
            </span>
            <span className="badge mono">H = {h} μm</span>
            <span className="badge mono">{design.chip_type}</span>
          </>
        ) : (
          <>
            {simConverged ? (
              <span className="badge badge-success">
                <span className="dot"></span>已收敛
              </span>
            ) : (
              <span className="badge badge-warning">
                <span className="dot"></span>
                {simStatusText || '未收敛 / 待验证'}
              </span>
            )}
            <span className="badge">
              {simField === 'velocity'
                ? `速度幅值 · z = ${Math.round(h / 2)} μm`
                : simField === 'pressure'
                ? '压力分布 (Pa)'
                : '流线分布'}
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
        )}
      </div>

      {mode === 'preview' && onSwitchTo3D && (
        <div className="canvas-mode-switch-astryx">
          <SegmentedControl
            value="2d"
            onChange={(val) => {
              if (val === '3d') onSwitchTo3D();
            }}
            label="预览维度切换"
            size="sm"
          >
            <SegmentedControlItem value="2d" label="2D" />
            <SegmentedControlItem value="3d" label="3D" />
          </SegmentedControl>
        </div>
      )}

      {activeSimImageUrl ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'grid',
            placeItems: 'center',
            padding: 32,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})`,
          }}
        >
          <img
            src={activeSimImageUrl}
            alt={simField}
            style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 8 }}
          />
        </div>
      ) : (
        <svg
          className="chip-svg"
          viewBox="0 0 600 380"
          preserveAspectRatio="xMidYMid meet"
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom / 100})`,
            transformOrigin: 'center center',
          }}
        >
          {mode === 'preview' ? (
            preferServerOutline && previewData && previewData.outline.length >= 3 ? (
              renderPolygonOutline()
            ) : isModular ? (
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
                {simConverged ? '仿真图片尚未加载' : simStatusText || '尚未运行仿真'}
              </text>
            </g>
          )}
        </svg>
      )}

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
            onClick={() => setZoom((z) => Math.max(50, z - 15))}
          >
            <ZoomOut className="icon icon-sm" />
          </button>
          <span className="zoom">{zoom}%</span>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            title="放大"
            onClick={() => setZoom((z) => Math.min(250, z + 15))}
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
        </div>
      )}
    </div>
  );
};