import React, { useMemo } from 'react';
import { PreviewData, PreviewShape } from '../types';

interface ShowcaseThumbProps {
  preview?: PreviewData | null;
  className?: string;
}

function ringToD(pts: [number, number][]): string {
  if (pts.length < 3) return '';
  let d = `M${pts[0][0].toFixed(1)},${(-pts[0][1]).toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) {
    d += `L${pts[i][0].toFixed(1)},${(-pts[i][1]).toFixed(1)}`;
  }
  return `${d}Z`;
}

export const ShowcaseThumb: React.FC<ShowcaseThumbProps> = ({ preview, className }) => {
  const geom = useMemo(() => {
    if (!preview) return null;
    const shapes: PreviewShape[] =
      preview.shapes && preview.shapes.length > 0
        ? preview.shapes
        : preview.outline && preview.outline.length >= 3
        ? [{ exterior: preview.outline, holes: [] }]
        : [];
    if (shapes.length === 0) return null;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const paths: string[] = [];
    for (const s of shapes) {
      if (!s.exterior || s.exterior.length < 3) continue;
      let d = ringToD(s.exterior);
      for (const [x, y] of s.exterior) {
        const sy = -y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (sy < minY) minY = sy;
        if (sy > maxY) maxY = sy;
      }
      for (const h of s.holes || []) {
        if (h.length >= 3) {
          d += ' ' + ringToD(h);
        }
      }
      paths.push(d);
    }

    if (!Number.isFinite(minX)) return null;
    const w = Math.max(maxX - minX, 1);
    const h = Math.max(maxY - minY, 1);
    const padX = w * 0.1;
    const padY = Math.max(h * 0.16, w * 0.08);
    const vbX = minX - padX;
    const vbY = minY - padY;
    const vbW = w + padX * 2;
    const vbH = h + padY * 2;
    const strokeW = Math.max(vbW, vbH) * 0.0055;

    return {
      paths,
      viewBox: `${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}`,
      strokeW,
      ports: preview.ports || [],
    };
  }, [preview]);

  if (!geom) {
    return (
      <div className={`portal-thumb-empty ${className || ''}`}>
        <span>加载几何预览…</span>
      </div>
    );
  }

  return (
    <svg
      className={`portal-thumb-svg ${className || ''}`}
      viewBox={geom.viewBox}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label="微流控芯片 CAD 轮廓预览"
    >
      {geom.paths.map((d, idx) => (
        <path
          key={idx}
          d={d}
          fill="rgba(37, 99, 235, 0.10)"
          fillRule="evenodd"
          stroke="#2563eb"
          strokeWidth={geom.strokeW}
          strokeLinejoin="round"
        />
      ))}
      {geom.ports.map((port, idx) => {
        const cx = port.center_um?.[0];
        const cy = port.center_um?.[1];
        if (cx == null || cy == null) return null;
        const isOut = /out|waste|collect|drain/i.test(port.name || '');
        const r = geom.strokeW * 2.1;
        return (
          <circle
            key={idx}
            cx={cx}
            cy={-cy}
            r={r}
            fill={isOut ? '#2563eb' : '#ffffff'}
            stroke="#2563eb"
            strokeWidth={geom.strokeW * 0.9}
          />
        );
      })}
    </svg>
  );
};
