import React from 'react';
import {
  ArrowRight,
  Box,
  Cpu,
  Layers,
  PenTool,
  Sparkles,
  Waves,
} from 'lucide-react';
import { STANDARD_CHIP_TEMPLATES } from '../presets/standardChips';
import { PreviewMap, ShowcaseCaseItem } from './showcaseTypes';
import { ShowcaseThumb } from './ShowcaseThumb';

interface OverviewPageProps {
  cases: ShowcaseCaseItem[];
  previews: PreviewMap;
  onNavigateCases: () => void;
  onSelectCase: (caseId: string) => void;
  onNavigateCad: () => void;
  onOpenWorkbench: () => void;
}

export const OverviewPage: React.FC<OverviewPageProps> = ({
  cases,
  previews,
  onNavigateCases,
  onSelectCase,
  onNavigateCad,
  onOpenWorkbench,
}) => {
  const featured = cases.slice(0, 6);

  return (
    <div className="portal-page fade-in">
      {/* Hero */}
      <section className="portal-hero">
        <div className="portal-pill">
          <Sparkles className="h-3.5 w-3.5" />
          <span>FlowChip Studio · AI 驱动微流控芯片设计平台</span>
        </div>
        <h1 className="portal-hero-title">从设计需求到可制造微流控芯片</h1>
        <p className="portal-hero-sub">
          AI 参数化建模 · CAD 轮廓生成 · 2D / 3D 层流仿真 · 复杂模板归档
        </p>
        <p className="portal-hero-desc">
          FlowChip Studio 将自然语言需求与积木式参数化建模引擎结合，一键生成可直接加工的 DXF / STEP
          流体域几何，并对接 COMSOL / 层流求解器完成速度场、压力降与三维流线验证。你可以直接浏览下方复杂芯片归档案例、在浏览器中实时生成
          CAD 轮廓，或进入工作台体验完整 AI 协作设计流程。
        </p>
        <div className="portal-hero-actions">
          <button type="button" className="portal-btn portal-btn-dark" onClick={onNavigateCases}>
            <span>浏览案例</span>
            <ArrowRight className="h-4 w-4" />
          </button>
          <button type="button" className="portal-btn portal-btn-outline" onClick={onNavigateCad}>
            <PenTool className="h-4 w-4" />
            <span>生成 CAD 轮廓</span>
          </button>
          <button type="button" className="portal-btn portal-btn-accent" onClick={onOpenWorkbench}>
            <Cpu className="h-4 w-4" />
            <span>进入 AI 工作台</span>
          </button>
        </div>
      </section>

      {/* Metrics Strip */}
      <section className="portal-stats-card">
        <div className="portal-stat">
          <div className="portal-stat-val">{cases.length || 6}</div>
          <div className="portal-stat-label">复杂归档案例</div>
        </div>
        <div className="portal-stat">
          <div className="portal-stat-val">{STANDARD_CHIP_TEMPLATES.length}</div>
          <div className="portal-stat-label">标准积木模板</div>
        </div>
        <div className="portal-stat">
          <div className="portal-stat-val">{cases.length || 6}</div>
          <div className="portal-stat-label">2D/3D 层流仿真结果</div>
        </div>
        <div className="portal-stat">
          <div className="portal-stat-val">2D / 3D</div>
          <div className="portal-stat-label">CAD 与流场交互预览</div>
        </div>
      </section>

      {/* Core Capabilities */}
      <section className="portal-section">
        <div className="portal-section-head">
          <div>
            <div className="portal-eyebrow">核心能力</div>
            <h2 className="portal-section-title">覆盖微流控研发全链路</h2>
          </div>
        </div>
        <div className="portal-features-grid">
          <div className="portal-feature-card">
            <div className="portal-feature-icon">
              <Layers className="h-4 w-4" />
            </div>
            <h3>积木式参数化 CAD 引擎</h3>
            <p>
              支持直道、T/Y 型、流动聚焦、蛇形混合、阿基米德螺旋、微柱阵列、浓度梯度树与器官芯片腔体，自动布尔合并并导出标准
              DXF。
            </p>
          </div>
          <div className="portal-feature-card">
            <div className="portal-feature-icon">
              <Waves className="h-4 w-4" />
            </div>
            <h3>2D / 3D 层流多物理场验证</h3>
            <p>
              对接 COMSOL Multiphysics 与内置层流求解器，输出速度场、压力场、流线云图与三维交互流场，量化压降 ΔP、峰值流速与雷诺数。
            </p>
          </div>
          <div className="portal-feature-card">
            <div className="portal-feature-icon">
              <Box className="h-4 w-4" />
            </div>
            <h3>浏览器即时建模与 AI 工作台</h3>
            <p>
              无需后端即可在浏览器参数化调节通道尺寸并导出 DXF / JSON；连接工作台后可通过 AI
              对话完成多轮迭代、版本对比与远程算力求解。
            </p>
          </div>
        </div>
      </section>

      {/* Featured Cases */}
      <section className="portal-section">
        <div className="portal-section-head">
          <div>
            <div className="portal-eyebrow">案例库</div>
            <h2 className="portal-section-title">真实运行归档的复杂芯片结构</h2>
          </div>
          <button type="button" className="portal-link-btn" onClick={onNavigateCases}>
            <span>查看全部</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>

        <div className="portal-case-grid">
          {featured.map((item) => (
            <article
              key={item.id}
              className="portal-case-card"
              onClick={() => onSelectCase(item.id)}
            >
              <div className="portal-case-thumb">
                <div className="portal-case-badges">
                  <span className="portal-chip-badge">CAD + 仿真归档</span>
                  <span className="portal-chip-badge portal-chip-badge-soft">{item.tag}</span>
                </div>
                <ShowcaseThumb preview={previews[item.id]} />
              </div>
              <div className="portal-case-body">
                <h3 className="portal-case-name">{item.name}</h3>
                <p className="portal-case-meta">{item.specs.slice(0, 3).join(' · ')}</p>
                <div className="portal-case-metrics">
                  <span>ΔP {item.metrics.pressure_drop_pa.toFixed(0)} Pa</span>
                  <span>u_max {(item.metrics.max_velocity_m_s * 1000).toFixed(1)} mm/s</span>
                  <span>Re {item.metrics.reynolds_number.toFixed(2)}</span>
                </div>
                <span className="portal-case-link">
                  查看案例与仿真 <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
};
