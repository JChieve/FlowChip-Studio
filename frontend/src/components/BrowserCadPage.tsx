import React, { useMemo, useState } from 'react';
import {
  Cpu,
  Download,
  FileCode2,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { exportBackendDxf } from '../api';
import { Design } from '../types';
import { ChipCanvas } from './ChipCanvas';
import {
  BrowserCadKind,
  BrowserCadParams,
  DEFAULT_BROWSER_CAD_PARAMS,
  buildDxfFromPreview,
  generateBrowserCad,
  triggerTextDownload,
} from '../utils/browserCad';

interface BrowserCadPageProps {
  onOpenInWorkbench: (design: Design, name: string) => void;
}

interface ParamFieldDef {
  key: keyof BrowserCadParams;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number;
}

const KIND_OPTIONS: Array<{ id: BrowserCadKind; label: string; displayName: string }> = [
  { id: 'straight', label: '直通道', displayName: '直通道微流控芯片' },
  { id: 'T_junction', label: 'T 型汇流', displayName: 'T 型汇流液滴芯片' },
  { id: 'Y_junction', label: 'Y 型汇流', displayName: 'Y 型微流控混合器' },
  { id: 'cross_focusing', label: '十字聚焦', displayName: '十字流动聚焦芯片' },
  { id: 'serpentine', label: '蛇形混合', displayName: '蛇形通道微混合器' },
];

function getFieldsForKind(kind: BrowserCadKind): ParamFieldDef[] {
  const base: ParamFieldDef[] = [
    { key: 'channel_height', label: '通道高度', unit: 'μm', min: 10, max: 400, step: 5 },
    {
      key: 'inlet_width',
      label: kind === 'straight' ? '通道宽度' : '入口 / 连续相道宽',
      unit: 'μm',
      min: 20,
      max: 600,
      step: 10,
    },
    {
      key: 'inlet_length',
      label: kind === 'straight' ? '入口段长度' : '入口 / 连续相道长',
      unit: 'μm',
      min: 200,
      max: 5000,
      step: 50,
    },
  ];

  if (kind === 'T_junction' || kind === 'Y_junction' || kind === 'cross_focusing') {
    base.push(
      { key: 'branch_width', label: kind === 'cross_focusing' ? '双侧鞘流道宽' : '分散相道宽', unit: 'μm', min: 20, max: 600, step: 10 },
      { key: 'branch_length', label: kind === 'cross_focusing' ? '双侧鞘流道长' : '分散相道长', unit: 'μm', min: 200, max: 4000, step: 50 },
      { key: 'outlet_width', label: '出口道宽', unit: 'μm', min: 20, max: 600, step: 10 },
      { key: 'outlet_length', label: '出口道长度', unit: 'μm', min: 400, max: 6000, step: 50 }
    );
  }

  if (kind === 'straight') {
    base.push({ key: 'outlet_length', label: '出口段长度', unit: 'μm', min: 200, max: 6000, step: 50 });
  }

  if (kind === 'Y_junction') {
    base.push({ key: 'branch_angle_deg', label: '入口分支夹角', unit: '°', min: 25, max: 130, step: 5 });
  }

  if (kind === 'cross_focusing') {
    base.push({ key: 'nozzle_width', label: '缩颈喷嘴宽', unit: 'μm', min: 20, max: 200, step: 5 });
  }

  if (kind === 'serpentine') {
    base.push(
      { key: 'serpentine_cycles', label: '蛇形周期数', unit: '圈', min: 1, max: 10, step: 1 },
      { key: 'serpentine_amplitude', label: '蛇形单侧振幅', unit: 'μm', min: 160, max: 1200, step: 20 },
      { key: 'serpentine_pitch', label: '蛇形节距', unit: 'μm', min: 240, max: 1000, step: 20 },
      { key: 'outlet_length', label: '出口段长度', unit: 'μm', min: 200, max: 4000, step: 50 }
    );
  }

  base.push({ key: 'port_diameter', label: '端口圆弧直径', unit: 'μm', min: 120, max: 1200, step: 20 });
  return base;
}

export const BrowserCadPage: React.FC<BrowserCadPageProps> = ({ onOpenInWorkbench }) => {
  const [kind, setKind] = useState<BrowserCadKind>('T_junction');
  const [params, setParams] = useState<BrowserCadParams>({ ...DEFAULT_BROWSER_CAD_PARAMS.T_junction });
  const [dxfEngine, setDxfEngine] = useState<'backend' | 'browser'>('backend');
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const handleKindChange = (next: BrowserCadKind) => {
    setKind(next);
    setParams({ ...DEFAULT_BROWSER_CAD_PARAMS[next] });
    setExportNotice(null);
  };

  const handleParamChange = (key: keyof BrowserCadParams, rawVal: number) => {
    if (!Number.isFinite(rawVal)) return;
    setParams((prev) => ({ ...prev, [key]: rawVal }));
  };

  const handleReset = () => {
    setParams({ ...DEFAULT_BROWSER_CAD_PARAMS[kind] });
    setExportNotice(null);
  };

  const cadResult = useMemo(() => generateBrowserCad(params), [params]);
  const fields = useMemo(() => getFieldsForKind(kind), [kind]);
  const kindMeta = KIND_OPTIONS.find((o) => o.id === kind) || KIND_OPTIONS[0];

  const handleExportDxf = async () => {
    setExportNotice(null);
    if (dxfEngine === 'backend') {
      try {
        const blob = await exportBackendDxf(cadResult.design);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `flowchip-${kind}.dxf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        setExportNotice('已通过本地后端 ezdxf 导出标准 R2000 DXF');
        return;
      } catch {
        setExportNotice('本地后端未连接，已自动回退为浏览器离线轻量 DXF 导出');
      }
    }
    const dxf = buildDxfFromPreview(cadResult.preview);
    triggerTextDownload(`flowchip-${kind}.dxf`, dxf, 'application/dxf;charset=utf-8');
  };

  const handleExportJson = () => {
    const payload = JSON.stringify(
      {
        generator: 'FlowChip Studio Browser CAD',
        kind,
        params,
        design: cadResult.design,
        summary: {
          bbox_width_um: Math.round(cadResult.bboxWidth),
          bbox_height_um: Math.round(cadResult.bboxHeight),
          area_um2: Math.round(cadResult.areaUm2),
          volume_nl: Number(cadResult.volumeNl.toFixed(3)),
        },
      },
      null,
      2
    );
    triggerTextDownload(`flowchip-${kind}-parameters.json`, payload, 'application/json;charset=utf-8');
  };

  return (
    <div className="portal-page fade-in">
      <div className="portal-cad-header">
        <div className="portal-eyebrow">参数化 CAD</div>
        <h1 className="portal-page-title">在浏览器里生成芯片轮廓</h1>
        <p className="portal-page-desc">
          调整通道尺寸实时预览流体域轮廓，支持调用本地后端导出标准 DXF 或离线导出轻量 DXF 与参数 JSON。
        </p>
      </div>

      <div className="portal-cad-layout">
        {/* Left: Preview Card */}
        <section className="portal-cad-preview-card">
          <div className="portal-cad-card-head">
            <span className="portal-cad-card-title">流体域预览</span>
            <span className="portal-cad-bbox mono">
              {Math.round(cadResult.bboxWidth).toLocaleString()} × {Math.round(cadResult.bboxHeight).toLocaleString()} μm 包围盒
            </span>
          </div>

          <div className="portal-cad-canvas-box">
            <ChipCanvas
              mode="preview"
              design={cadResult.design}
              previewData={cadResult.preview}
              preferServerOutline
              versionLabel={`${kind} · ${params.inlet_width} μm`}
            />
          </div>

          <div className="portal-cad-metrics-bar">
            <span>
              流体域面积 <strong className="mono">{(cadResult.areaUm2 / 1e6).toFixed(3)} mm²</strong>
            </span>
            <span>
              估算容积 <strong className="mono">{cadResult.volumeNl.toFixed(2)} nL</strong>
            </span>
            <span>
              端口数 <strong className="mono">{cadResult.preview.ports.length}</strong>
            </span>
          </div>

          <div className="portal-cad-export-row">
            <select
              aria-label="DXF 导出引擎"
              value={dxfEngine}
              onChange={(e) => setDxfEngine(e.target.value as 'backend' | 'browser')}
              className="portal-btn portal-btn-outline"
            >
              <option value="backend">本地后端标准 DXF (ezdxf)</option>
              <option value="browser">浏览器离线轻量 DXF</option>
            </select>
            <button type="button" className="portal-btn portal-btn-dark" onClick={() => void handleExportDxf()}>
              <Download className="h-4 w-4" />
              <span>导出 DXF</span>
            </button>
            <button type="button" className="portal-btn portal-btn-outline" onClick={handleExportJson}>
              <FileCode2 className="h-4 w-4" />
              <span>导出参数 JSON</span>
            </button>
            <button
              type="button"
              className="portal-btn portal-btn-accent"
              onClick={() => onOpenInWorkbench(cadResult.design, kindMeta.displayName)}
            >
              <Cpu className="h-4 w-4" />
              <span>发送到工作台</span>
            </button>
          </div>
          {exportNotice && (
            <div className="subtle" style={{ fontSize: 12, marginTop: 8 }}>
              {exportNotice}
            </div>
          )}
        </section>

        {/* Right: Parameters Panel */}
        <aside className="portal-cad-controls-card">
          <div className="portal-cad-ctrl-section">
            <div className="portal-cad-card-head">
              <span className="portal-cad-card-title">结构类型</span>
              <span className="portal-cad-tag-subtle">2D 轮廓</span>
            </div>
            <div className="portal-kind-grid">
              {KIND_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`portal-kind-btn ${kind === opt.id ? 'active' : ''}`}
                  onClick={() => handleKindChange(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="portal-divider" />

          <div className="portal-cad-ctrl-section">
            <div className="portal-cad-card-head">
              <span className="portal-cad-card-title">几何参数</span>
              <div className="portal-cad-ctrl-meta">
                <span className="portal-cad-live-pill">
                  <SlidersHorizontal className="h-3 w-3" />
                  <span>实时更新</span>
                </span>
                <button
                  type="button"
                  className="portal-reset-btn"
                  onClick={handleReset}
                  title="恢复默认参数"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="portal-sliders-list">
              {fields.map((f) => {
                const val = Number(params[f.key]);
                return (
                  <div key={f.key} className="portal-slider-row">
                    <div className="portal-slider-top">
                      <label htmlFor={`cad-${f.key}`}>{f.label}</label>
                      <span className="portal-slider-unit">{f.unit}</span>
                    </div>
                    <div className="portal-slider-inputs">
                      <input
                        id={`cad-${f.key}`}
                        type="range"
                        min={f.min}
                        max={f.max}
                        step={f.step}
                        value={val}
                        onChange={(e) => handleParamChange(f.key, Number(e.target.value))}
                        className="portal-range"
                      />
                      <input
                        type="number"
                        min={f.min}
                        max={f.max}
                        step={f.step}
                        value={val}
                        onChange={(e) => handleParamChange(f.key, Number(e.target.value))}
                        className="portal-num-input mono"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};