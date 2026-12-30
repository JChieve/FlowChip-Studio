import React from 'react';
import { ArrowUpRight } from 'lucide-react';

export interface WelcomeHeroProps {
  disabled?: boolean;
  onSelectPrompt: (prompt: string) => void;
}

interface StarterCard {
  id: 't-junction' | 'y-serpentine' | 'binary-tree' | 'spiral';
  title: string;
  tag: string;
  summary: string;
  prompt: string;
}

const STARTER_CARDS: StarterCard[] = [
  {
    id: 't-junction',
    title: 'T 型液滴生成芯片',
    tag: '液滴生成',
    summary: '水/油两相 100 μm 垂直汇交，出口 150 μm，通道高度 50 μm',
    prompt:
      '设计一个 T 型液滴芯片，水相入口 100 μm，油相入口 100 μm，出口 150 μm，通道高度 50 μm',
  },
  {
    id: 'y-serpentine',
    title: 'Y 型蛇形混合芯片',
    tag: '被动混合',
    summary: '双入口 80 μm 汇合接 4 周期蛇形流道，配 2D 层流仿真',
    prompt:
      '设计一个 Y 型微流控混合器，双入口宽 80 μm，汇合后接 4 周期蛇形混合通道，出口宽 120 μm，通道高度 50 μm，配置 2D 层流仿真，双入口流量 2 μL/min',
  },
  {
    id: 'binary-tree',
    title: '对称二叉树分流阵列',
    tag: '高通量分流',
    summary: '等流阻 1→8 对称分流网络，平滑过渡至平行反应腔室',
    prompt:
      '设计一个对称等流阻 3 级二叉树微流控芯片（1→2→4→8 平行通道，通道高度 50 μm），入口宽 200 μm 逐级缩减至 70 μm，下游对称汇流至出口，四角加对准十字标记',
  },
  {
    id: 'spiral',
    title: '螺旋惯性细胞分选芯片',
    tag: '惯性聚焦',
    summary: '阿基米德螺旋微流道，利用 Dean 涡实现无标记微粒分选',
    prompt:
      '设计一个 3 圈阿基米德螺旋惯性分选微流控芯片，通道宽 120 μm，间距 240 μm，通道高度 50 μm，单入口双出口分叉结构',
  },
];

// Generate a planar, zero-self-intersection Archimedean spiral path (CCW)
// ending at bottom tangent (+x) so it exits cleanly to the right bifurcated outlets.
function buildSpiralPath(cx: number, cy: number, rStart: number, rEnd: number, turns: number): {
  path: string;
  endX: number;
  endY: number;
} {
  const thetaStart = Math.PI * 0.5;
  const thetaEnd = thetaStart + turns * Math.PI * 2; // ends at 3*pi/2 + 2k*pi -> bottom, tangent +x
  const steps = Math.round(turns * 48);
  const pts: string[] = [];
  let endX = cx;
  let endY = cy;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const theta = thetaStart + t * (thetaEnd - thetaStart);
    const r = rStart + t * (rEnd - rStart);
    const x = cx + r * Math.cos(theta);
    const y = cy - r * Math.sin(theta);
    endX = x;
    endY = y;
    pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  return { path: pts.join(' '), endX, endY };
}

const SPIRAL_GEOM = buildSpiralPath(76, 41, 6.5, 31.5, 2.5);

const BlueprintThumb: React.FC<{ id: StarterCard['id'] }> = ({ id }) => {
  // Two-pass CAD silhouette rendering:
  // Pass 1 renders outer channel walls + outer port circles in stroke color;
  // Pass 2 renders inner fluid core + inner port fills on top -> seamless boolean union with zero interior seams.
  if (id === 't-junction') {
    return (
      <svg viewBox="0 0 220 84" className="fc-thumb-svg" aria-hidden="true">
        {/* Pass 1: Unified outer wall */}
        <g className="fc-thumb-wall">
          <path d="M 28 48 L 96 48" strokeWidth="8.4" strokeLinecap="round" />
          <path d="M 96 17 L 96 48" strokeWidth="8.4" strokeLinecap="round" />
          <path d="M 96 48 L 192 48" strokeWidth="11" strokeLinecap="round" />
          <circle cx="28" cy="48" r="8.2" />
          <circle cx="96" cy="17" r="8.2" />
          <circle cx="192" cy="48" r="9" />
        </g>
        {/* Pass 2: Seamless inner fluid domain */}
        <g className="fc-thumb-fluid">
          <path d="M 28 48 L 96 48" strokeWidth="5.6" strokeLinecap="round" />
          <path d="M 96 17 L 96 48" strokeWidth="5.6" strokeLinecap="round" />
          <path d="M 96 48 L 192 48" strokeWidth="8.2" strokeLinecap="round" />
          <circle cx="28" cy="48" r="6.8" />
          <circle cx="96" cy="17" r="6.8" />
          <circle cx="192" cy="48" r="7.6" />
        </g>
        {/* Droplets generated downstream */}
        <circle cx="122" cy="48" r="2.2" className="fc-thumb-droplet" />
        <circle cx="144" cy="48" r="2.2" className="fc-thumb-droplet" />
        <circle cx="166" cy="48" r="2.2" className="fc-thumb-droplet" />
      </svg>
    );
  }
  if (id === 'y-serpentine') {
    // 2 angled inlets -> Y junction -> true 4-period rounded serpentine -> outlet
    const yPath =
      'M 22 22 L 46 42 M 22 62 L 46 42 L 58 42 ' +
      'L 58 23 A 6.5 6.5 0 0 1 71 23 L 71 61 A 6.5 6.5 0 0 0 84 61 ' +
      'L 84 23 A 6.5 6.5 0 0 1 97 23 L 97 61 A 6.5 6.5 0 0 0 110 61 ' +
      'L 110 23 A 6.5 6.5 0 0 1 123 23 L 123 61 A 6.5 6.5 0 0 0 136 61 ' +
      'L 136 23 A 6.5 6.5 0 0 1 149 23 L 149 61 A 6.5 6.5 0 0 0 162 61 ' +
      'L 162 42 L 196 42';
    return (
      <svg viewBox="0 0 220 84" className="fc-thumb-svg" aria-hidden="true">
        <g className="fc-thumb-wall">
          <path d={yPath} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="22" cy="22" r="7.2" />
          <circle cx="22" cy="62" r="7.2" />
          <circle cx="196" cy="42" r="7.8" />
        </g>
        <g className="fc-thumb-fluid">
          <path d={yPath} strokeWidth="4.4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="22" cy="22" r="5.8" />
          <circle cx="22" cy="62" r="5.8" />
          <circle cx="196" cy="42" r="6.4" />
        </g>
      </svg>
    );
  }
  if (id === 'binary-tree') {
    // True 1 -> 2 -> 4 -> 8 symmetric equal-resistance bifurcation tree + 8 parallel reaction chambers -> 4 -> 2 -> 1
    const y8 = [8, 17.7, 27.4, 37.1, 46.9, 56.6, 66.3, 76];
    const y4 = [12.85, 32.25, 51.75, 71.15];
    const y2 = [22.55, 61.45];
    const trunkPath = 'M 18 42 L 34 42 M 186 42 L 202 42';
    const stage1Path =
      `M 34 ${y2[0]} L 34 ${y2[1]} M 34 ${y2[0]} L 50 ${y2[0]} M 34 ${y2[1]} L 50 ${y2[1]} ` +
      `M 186 ${y2[0]} L 186 ${y2[1]} M 170 ${y2[0]} L 186 ${y2[0]} M 170 ${y2[1]} L 186 ${y2[1]}`;
    const stage2Path =
      `M 50 ${y4[0]} L 50 ${y4[1]} M 50 ${y4[2]} L 50 ${y4[3]} ` +
      y4.map((y) => `M 50 ${y} L 66 ${y}`).join(' ') + ' ' +
      `M 170 ${y4[0]} L 170 ${y4[1]} M 170 ${y4[2]} L 170 ${y4[3]} ` +
      y4.map((y) => `M 154 ${y} L 170 ${y}`).join(' ');
    const stage3Path =
      `M 66 ${y8[0]} L 66 ${y8[1]} M 66 ${y8[2]} L 66 ${y8[3]} M 66 ${y8[4]} L 66 ${y8[5]} M 66 ${y8[6]} L 66 ${y8[7]} ` +
      `M 154 ${y8[0]} L 154 ${y8[1]} M 154 ${y8[2]} L 154 ${y8[3]} M 154 ${y8[4]} L 154 ${y8[5]} M 154 ${y8[6]} L 154 ${y8[7]} ` +
      y8.map((y) => `M 66 ${y} L 154 ${y}`).join(' ');
    const chambersPath = y8.map((y) => `M 94 ${y} L 126 ${y}`).join(' ');

    return (
      <svg viewBox="0 0 220 84" className="fc-thumb-svg" aria-hidden="true">
        {/* Corner alignment crosses */}
        <g className="fc-thumb-align">
          <path d="M 16 11 H 22 M 19 8 V 14 M 198 11 H 204 M 201 8 V 14 M 16 73 H 22 M 19 70 V 76 M 198 73 H 204 M 201 70 V 76" />
        </g>
        <g className="fc-thumb-wall">
          <path d={trunkPath} strokeWidth="6.4" strokeLinecap="round" />
          <path d={stage1Path} strokeWidth="5.2" strokeLinecap="round" strokeLinejoin="round" />
          <path d={stage2Path} strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
          <path d={stage3Path} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
          <path d={chambersPath} strokeWidth="4.8" strokeLinecap="round" />
          <circle cx="18" cy="42" r="7.2" />
          <circle cx="202" cy="42" r="7.2" />
        </g>
        <g className="fc-thumb-fluid">
          <path d={trunkPath} strokeWidth="4.2" strokeLinecap="round" />
          <path d={stage1Path} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
          <path d={stage2Path} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          <path d={stage3Path} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          <path d={chambersPath} strokeWidth="3.0" strokeLinecap="round" />
          <circle cx="18" cy="42" r="5.8" />
          <circle cx="202" cy="42" r="5.8" />
        </g>
      </svg>
    );
  }
  // Planar Archimedean spiral: center inlet -> 2.5 smooth non-crossing turns -> tangential exit -> dual-outlet bifurcation
  const exitPath =
    `${SPIRAL_GEOM.path} L 122 ${SPIRAL_GEOM.endY.toFixed(1)} ` +
    `C 138 ${SPIRAL_GEOM.endY.toFixed(1)}, 142 42, 158 42 ` +
    `L 164 42 M 164 42 L 188 26 M 164 42 L 188 58`;
  return (
    <svg viewBox="0 0 220 84" className="fc-thumb-svg" aria-hidden="true">
      <g className="fc-thumb-wall">
        <path d={exitPath} strokeWidth="6.0" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="76" cy="34.5" r="5.6" />
        <circle cx="188" cy="26" r="6.8" />
        <circle cx="188" cy="58" r="6.8" />
      </g>
      <g className="fc-thumb-fluid">
        <path d={exitPath} strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="76" cy="34.5" r="4.3" />
        <circle cx="188" cy="26" r="5.5" />
        <circle cx="188" cy="58" r="5.5" />
      </g>
    </svg>
  );
};

export const WelcomeHero: React.FC<WelcomeHeroProps> = ({ disabled = false, onSelectPrompt }) => {
  return (
    <div className="mx-auto flex min-h-full w-full max-w-[620px] flex-col items-center justify-center px-2 py-5 text-center">
      {/* Brand Emblem + Title */}
      <div className="fc-welcome-emblem mb-3.5">
        <svg
          width="26"
          height="26"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3.5" y="3.5" width="17" height="17" rx="3.5" opacity="0.55" />
          <path d="M7.5 12h9" />
          <path d="M12 7.5v9" />
          <circle cx="7.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="16.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="12" cy="7.5" r="1.6" fill="currentColor" stroke="none" />
          <circle cx="12" cy="16.5" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      </div>

      <h2 className="m-0 text-[18px] font-semibold tracking-tight text-[var(--text)]">
        FlowChip Studio
      </h2>
      <p className="mt-1.5 mb-3 max-w-[440px] text-[12.5px] leading-relaxed text-[var(--text-2)]">
        描述流道拓扑、微米尺寸或层流仿真目标，多 Agent 协作完成 CAD 建模、图纸复核与 COMSOL 求解。
      </p>

      {/* Capability Pills */}
      <div className="mb-5 flex flex-wrap items-center justify-center gap-1.5">
        {['DXF / STEP · 零冗余点', '20000% 矢量视口', '多 Agent 图纸复核'].map((cap) => (
          <span
            key={cap}
            className="mono rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[10.5px] text-[var(--text-2)]"
          >
            {cap}
          </span>
        ))}
      </div>

      {/* 2x2 Visual Microfluidic Blueprint Gallery */}
      <div className="grid w-full grid-cols-[repeat(auto-fit,minmax(215px,1fr))] gap-2.5 text-left">
        {STARTER_CARDS.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={disabled}
            onClick={() => onSelectPrompt(item.prompt)}
            className="fc-welcome-card group cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
          >
            <div className="fc-welcome-thumb">
              <BlueprintThumb id={item.id} />
              <span className="fc-welcome-tag mono">{item.tag}</span>
            </div>
            <div className="flex flex-col gap-1 px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[var(--text)] group-hover:text-[var(--accent-text)]">
                  {item.title}
                </span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--accent-text)]" />
              </div>
              <span className="line-clamp-2 text-[11.5px] leading-snug text-[var(--text-2)]">
                {item.summary}
              </span>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};
