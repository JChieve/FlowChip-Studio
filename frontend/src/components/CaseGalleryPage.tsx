import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Cpu,
  Download,
  FileCode2,
  FileSpreadsheet,
  Layers,
  Waves,
} from 'lucide-react';
import { Design, PreviewData, SimField3DData } from '../types';
import { ChipCanvas } from './ChipCanvas';
import { PreviewMap, ShowcaseCaseItem } from './showcaseTypes';
import { ShowcaseThumb } from './ShowcaseThumb';

const ChipCanvas3D = lazy(() =>
  import('./ChipCanvas3D').then((m) => ({ default: m.ChipCanvas3D }))
);
const SimCanvas3D = lazy(() =>
  import('./SimCanvas3D').then((m) => ({ default: m.SimCanvas3D }))
);

interface CaseGalleryPageProps {
  cases: ShowcaseCaseItem[];
  previews: PreviewMap;
  selectedCaseId: string | null;
  onSelectCase: (caseId: string | null) => void;
  onOpenInWorkbench: (design: Design, name: string) => void;
}

type DetailTab = 'sim2d' | 'sim3d' | 'cad2d' | 'cad3d';

export const CaseGalleryPage: React.FC<CaseGalleryPageProps> = ({
  cases,
  previews,
  selectedCaseId,
  onSelectCase,
  onOpenInWorkbench,
}) => {
  const [activeTag, setActiveTag] = useState<string>('全部');
  const [detailTab, setDetailTab] = useState<DetailTab>('sim2d');
  const [simField, setSimField] = useState<'velocity' | 'pressure' | 'streamlines'>('velocity');
  const [sim3DData, setSim3DData] = useState<SimField3DData | null>(null);
  const [sim3DLoading, setSim3DLoading] = useState(false);

  const tags = useMemo(() => {
    const set = new Set<string>(['全部']);
    for (const c of cases) set.add(c.tag);
    return Array.from(set);
  }, [cases]);

  const filteredCases = useMemo(
    () => (activeTag === '全部' ? cases : cases.filter((c) => c.tag === activeTag)),
    [cases, activeTag]
  );

  const activeCase = useMemo(
    () => cases.find((c) => c.id === selectedCaseId) || null,
    [cases, selectedCaseId]
  );

  useEffect(() => {
    setDetailTab('sim2d');
    setSimField('velocity');
    setSim3DData(null);
  }, [selectedCaseId]);

  useEffect(() => {
    if (!activeCase || detailTab !== 'sim3d' || sim3DData) return;
    let cancelled = false;
    setSim3DLoading(true);
    fetch(activeCase.files.sim_field_3d)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: SimField3DData | null) => {
        if (!cancelled && data) setSim3DData(data);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSim3DLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeCase, detailTab, sim3DData]);

  if (activeCase) {
    const activePreview: PreviewData | null = previews[activeCase.id] || null;
    const m = activeCase.metrics;
    const activePngUrl =
      simField === 'velocity'
        ? activeCase.files.velocity_png
        : simField === 'pressure'
        ? activeCase.files.pressure_png
        : activeCase.files.streamlines_png;

    return (
      <div className="portal-page fade-in">
        <div className="portal-detail-top">
          <button
            type="button"
            className="portal-back-btn"
            onClick={() => onSelectCase(null)}
          >
            <ArrowLeft className="h-4 w-4" />
            <span>返回案例库</span>
          </button>
          <div className="portal-detail-actions">
            <a
              className="portal-btn portal-btn-outline portal-btn-sm"
              href={activeCase.files.dxf}
              download={`${activeCase.id}.dxf`}
            >
              <Download className="h-3.5 w-3.5" />
              <span>下载 DXF</span>
            </a>
            <a
              className="portal-btn portal-btn-outline portal-btn-sm"
              href={activeCase.files.parameters}
              download={`${activeCase.id}-parameters.json`}
            >
              <FileCode2 className="h-3.5 w-3.5" />
              <span>参数 JSON</span>
            </a>
            <a
              className="portal-btn portal-btn-outline portal-btn-sm"
              href={activeCase.files.metrics_csv}
              download={`${activeCase.id}-metrics.csv`}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>仿真 CSV</span>
            </a>
            <button
              type="button"
              className="portal-btn portal-btn-dark portal-btn-sm"
              onClick={() => onOpenInWorkbench(activeCase.design, activeCase.name)}
            >
              <Cpu className="h-3.5 w-3.5" />
              <span>在工作台打开</span>
            </button>
          </div>
        </div>

        <div className="portal-detail-header">
          <div>
            <div className="portal-detail-badges">
              <span className="portal-chip-badge">{activeCase.tag}</span>
              <span className="portal-chip-badge portal-chip-badge-ok">CAD + 2D/3D 层流仿真已归档</span>
            </div>
            <h1 className="portal-detail-title">{activeCase.name}</h1>
            <p className="portal-detail-sub">{activeCase.en_name} · {activeCase.summary}</p>
          </div>
        </div>

        <div className="portal-detail-layout">
          {/* Viewer Panel */}
          <div className="portal-viewer-card">
            <div className="portal-viewer-toolbar">
              <div className="portal-seg-tabs">
                <button
                  type="button"
                  className={`portal-seg-tab ${detailTab === 'sim2d' ? 'active' : ''}`}
                  onClick={() => setDetailTab('sim2d')}
                >
                  <Waves className="h-3.5 w-3.5" />
                  <span>2D 仿真云图</span>
                </button>
                <button
                  type="button"
                  className={`portal-seg-tab ${detailTab === 'sim3d' ? 'active' : ''}`}
                  onClick={() => setDetailTab('sim3d')}
                >
                  <Box className="h-3.5 w-3.5" />
                  <span>3D 交互流场</span>
                </button>
                <button
                  type="button"
                  className={`portal-seg-tab ${detailTab === 'cad2d' ? 'active' : ''}`}
                  onClick={() => setDetailTab('cad2d')}
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>2D CAD 轮廓</span>
                </button>
                <button
                  type="button"
                  className={`portal-seg-tab ${detailTab === 'cad3d' ? 'active' : ''}`}
                  onClick={() => setDetailTab('cad3d')}
                >
                  <Box className="h-3.5 w-3.5" />
                  <span>3D CAD 模型</span>
                </button>
              </div>

              {detailTab === 'sim2d' && (
                <div className="portal-field-pills">
                  <button
                    type="button"
                    className={`portal-field-pill ${simField === 'velocity' ? 'active' : ''}`}
                    onClick={() => setSimField('velocity')}
                  >
                    速度场
                  </button>
                  <button
                    type="button"
                    className={`portal-field-pill ${simField === 'pressure' ? 'active' : ''}`}
                    onClick={() => setSimField('pressure')}
                  >
                    压力场
                  </button>
                  <button
                    type="button"
                    className={`portal-field-pill ${simField === 'streamlines' ? 'active' : ''}`}
                    onClick={() => setSimField('streamlines')}
                  >
                    流线图
                  </button>
                </div>
              )}
            </div>

            <div className="portal-viewer-stage">
              {detailTab === 'sim2d' && (
                <div className="portal-sim-img-wrap">
                  <img
                    src={activePngUrl}
                    alt={`${activeCase.name} ${simField}`}
                    className="portal-sim-img"
                  />
                  <div className="portal-sim-caption">
                    <span>
                      {simField === 'velocity'
                        ? `速度幅值云图 · 范围 0 ~ ${(m.max_velocity_m_s * 1000).toFixed(2)} mm/s`
                        : simField === 'pressure'
                        ? `静压分布云图 · 总压降 ΔP = ${m.pressure_drop_pa.toFixed(1)} Pa`
                        : `层流流线分布 · 雷诺数 Re = ${m.reynolds_number.toFixed(3)}`}
                    </span>
                    <span className="mono">H = {m.channel_height_um} μm</span>
                  </div>
                </div>
              )}

              {detailTab === 'sim3d' && (
                <div className="portal-canvas-host">
                  {sim3DLoading || !sim3DData ? (
                    <div className="portal-loading">正在加载 3D 仿真流场网格…</div>
                  ) : (
                    <Suspense fallback={<div className="portal-loading">正在初始化 Three.js 视图…</div>}>
                      <SimCanvas3D
                        fieldData={sim3DData}
                        previewData={activePreview}
                        versionLabel={activeCase.en_name}
                        simField={simField}
                        onChangeSimField={setSimField}
                        onSwitchTo2D={() => setDetailTab('sim2d')}
                      />
                    </Suspense>
                  )}
                </div>
              )}

              {detailTab === 'cad2d' && (
                <div className="portal-canvas-host">
                  <ChipCanvas
                    mode="preview"
                    design={activeCase.design}
                    previewData={activePreview}
                    preferServerOutline
                    versionLabel={`${activeCase.en_name} · H=${m.channel_height_um} μm`}
                    onSwitchTo3D={() => setDetailTab('cad3d')}
                  />
                </div>
              )}

              {detailTab === 'cad3d' && (
                <div className="portal-canvas-host">
                  <Suspense fallback={<div className="portal-loading">正在加载 3D CAD 模型…</div>}>
                    <ChipCanvas3D
                      design={activeCase.design}
                      previewData={activePreview}
                      versionLabel={activeCase.en_name}
                      onSwitchTo2D={() => setDetailTab('cad2d')}
                    />
                  </Suspense>
                </div>
              )}
            </div>
          </div>

          {/* Metrics Sidebar */}
          <aside className="portal-metrics-panel">
            <div className="portal-panel-title">仿真与几何指标</div>
            <div className="portal-kpi-grid">
              <div className="portal-kpi">
                <div className="portal-kpi-label">总压降 ΔP</div>
                <div className="portal-kpi-value mono">{m.pressure_drop_pa.toFixed(1)} Pa</div>
              </div>
              <div className="portal-kpi">
                <div className="portal-kpi-label">峰值流速 u_max</div>
                <div className="portal-kpi-value mono">{(m.max_velocity_m_s * 1000).toFixed(2)} mm/s</div>
              </div>
              <div className="portal-kpi">
                <div className="portal-kpi-label">平均流速 u_mean</div>
                <div className="portal-kpi-value mono">{(m.mean_velocity_m_s * 1000).toFixed(2)} mm/s</div>
              </div>
              <div className="portal-kpi">
                <div className="portal-kpi-label">雷诺数 Re</div>
                <div className="portal-kpi-value mono">{m.reynolds_number.toFixed(3)}</div>
              </div>
            </div>

            <div className="portal-divider" />

            <div className="portal-spec-list">
              <div className="portal-spec-row">
                <span>通道高度 H</span>
                <strong className="mono">{m.channel_height_um} μm</strong>
              </div>
              <div className="portal-spec-row">
                <span>包围盒尺寸</span>
                <strong className="mono">
                  {Math.round(m.bbox_width_um).toLocaleString()} × {Math.round(m.bbox_height_um).toLocaleString()} μm
                </strong>
              </div>
              <div className="portal-spec-row">
                <span>流体端口数</span>
                <strong className="mono">{m.port_count} 个</strong>
              </div>
              <div className="portal-spec-row">
                <span>内部孔洞 / 微柱数</span>
                <strong className="mono">{m.hole_count} 个</strong>
              </div>
              <div className="portal-spec-row">
                <span>求解网格单元</span>
                <strong className="mono">{m.grid_cells.toLocaleString()} cells</strong>
              </div>
              <div className="portal-spec-row">
                <span>质量守恒误差</span>
                <strong className="mono">{(m.mass_balance_error_fraction * 100).toFixed(2)}%</strong>
              </div>
            </div>

            <div className="portal-divider" />

            <div className="portal-spec-tags">
              {activeCase.specs.map((sp) => (
                <span key={sp} className="portal-spec-tag">{sp}</span>
              ))}
            </div>
          </aside>
        </div>
      </div>
    );
  }

  return (
    <div className="portal-page fade-in">
      <div className="portal-section-head portal-gallery-head">
        <div>
          <div className="portal-eyebrow">案例库</div>
          <h1 className="portal-page-title">芯片案例</h1>
          <p className="portal-page-desc">
            精选 {cases.length} 个复杂微流控芯片模板，所有几何均由 FlowChip 几何引擎生成 DXF 与轮廓归档，并附带 2D/3D 层流求解指标、速度/压力/流线云图及交互式三维流场。
          </p>
        </div>
        <span className="portal-count-pill">{filteredCases.length} 个案例</span>
      </div>

      <div className="portal-filter-bar">
        {tags.map((tag) => (
          <button
            key={tag}
            type="button"
            className={`portal-filter-pill ${activeTag === tag ? 'active' : ''}`}
            onClick={() => setActiveTag(tag)}
          >
            {tag}
          </button>
        ))}
      </div>

      <div className="portal-case-grid">
        {filteredCases.map((item) => (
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
              <p className="portal-case-meta">{item.specs.join(' · ')}</p>
              <div className="portal-case-metrics">
                <span>ΔP {item.metrics.pressure_drop_pa.toFixed(0)} Pa</span>
                <span>u_max {(item.metrics.max_velocity_m_s * 1000).toFixed(1)} mm/s</span>
                <span>Re {item.metrics.reynolds_number.toFixed(2)}</span>
              </div>
              <span className="portal-case-link">
                查看案例 <ArrowRight className="h-3.5 w-3.5" />
              </span>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
};
