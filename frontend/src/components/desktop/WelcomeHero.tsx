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

const BlueprintThumb: React.FC<{ id: StarterCard['id'] }> = ({ id }) => {
  if (id === 't-junction') {
    return (
      <svg viewBox="0 0 180 76" className="fc-thumb-svg" aria-hidden="true">
        <path
          d="M 24 44 L 156 44 M 90 14 L 90 44"
          className="fc-thumb-channel"
          strokeWidth="10"
          strokeLinecap="round"
        />
        <path
          d="M 24 44 L 156 44 M 90 14 L 90 44"
          className="fc-thumb-core"
          strokeWidth="6.5"
          strokeLinecap="round"
        />
        <circle cx="24" cy="44" r="7.5" className="fc-thumb-port" />
        <circle cx="90" cy="14" r="7" className="fc-thumb-port" />
        <circle cx="156" cy="44" r="7.5" className="fc-thumb-port-out" />
        <circle cx="114" cy="44" r="2.2" className="fc-thumb-droplet" />
        <circle cx="129" cy="44" r="2.2" className="fc-thumb-droplet" />
        <circle cx="142" cy="44" r="2.2" className="fc-thumb-droplet" />
      </svg>
    );
  }
  if (id === 'y-serpentine') {
    return (
      <svg viewBox="0 0 180 76" className="fc-thumb-svg" aria-hidden="true">
        <path
          d="M 22 20 L 48 38 M 22 56 L 48 38 L 62 38 L 62 20 L 78 20 L 78 56 L 94 56 L 94 20 L 110 20 L 110 56 L 126 56 L 126 38 L 158 38"
          className="fc-thumb-channel"
          strokeWidth="8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 22 20 L 48 38 M 22 56 L 48 38 L 62 38 L 62 20 L 78 20 L 78 56 L 94 56 L 94 20 L 110 20 L 110 56 L 126 56 L 126 38 L 158 38"
          className="fc-thumb-core"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="22" cy="20" r="6.5" className="fc-thumb-port" />
        <circle cx="22" cy="56" r="6.5" className="fc-thumb-port" />
        <circle cx="158" cy="38" r="7" className="fc-thumb-port-out" />
      </svg>
    );
  }
  if (id === 'binary-tree') {
    return (
      <svg viewBox="0 0 180 76" className="fc-thumb-svg" aria-hidden="true">
        <path
          d="M 20 38 L 36 38 M 36 38 L 54 20 L 70 20 M 36 38 L 54 56 L 70 56 M 70 20 L 84 12 L 104 12 M 70 20 L 84 28 L 104 28 M 70 56 L 84 48 L 104 48 M 70 56 L 84 64 L 104 64 M 104 12 L 118 20 L 134 20 M 104 28 L 118 20 M 104 48 L 118 56 L 134 56 M 104 64 L 118 56 M 134 20 L 150 38 L 162 38 M 134 56 L 150 38"
          className="fc-thumb-channel"
          strokeWidth="5.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M 20 38 L 36 38 M 36 38 L 54 20 L 70 20 M 36 38 L 54 56 L 70 56 M 70 20 L 84 12 L 104 12 M 70 20 L 84 28 L 104 28 M 70 56 L 84 48 L 104 48 M 70 56 L 84 64 L 104 64 M 104 12 L 118 20 L 134 20 M 104 28 L 118 20 M 104 48 L 118 56 L 134 56 M 104 64 L 118 56 M 134 20 L 150 38 L 162 38 M 134 56 L 150 38"
          className="fc-thumb-core"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="20" cy="38" r="6.5" className="fc-thumb-port" />
        <circle cx="162" cy="38" r="6.5" className="fc-thumb-port-out" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 180 76" className="fc-thumb-svg" aria-hidden="true">
      <path
        d="M 88 38 C 88 31, 98 31, 98 38 C 98 48, 80 48, 80 38 C 80 23, 107 23, 107 38 C 107 56, 71 56, 71 38 C 71 15, 116 15, 116 38 C 116 62, 62 64, 52 50 L 36 50 M 116 38 L 146 30 M 116 38 L 146 48"
        className="fc-thumb-channel"
        strokeWidth="6.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 88 38 C 88 31, 98 31, 98 38 C 98 48, 80 48, 80 38 C 80 23, 107 23, 107 38 C 107 56, 71 56, 71 38 C 71 15, 116 15, 116 38 C 116 62, 62 64, 52 50 L 36 50 M 116 38 L 146 30 M 116 38 L 146 48"
        className="fc-thumb-core"
        strokeWidth="3.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="36" cy="50" r="6" className="fc-thumb-port" />
      <circle cx="146" cy="30" r="5.5" className="fc-thumb-port-out" />
      <circle cx="146" cy="48" r="5.5" className="fc-thumb-port-out" />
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
        {['DXF / STEP · 零冗余点', '5000% 矢量视口', '多 Agent 图纸复核'].map((cap) => (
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
