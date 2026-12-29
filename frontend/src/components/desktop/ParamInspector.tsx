import React, { useEffect, useState } from 'react';
import { Check, Play, RefreshCw, RotateCcw, Send, Sparkles } from 'lucide-react';
import { ScriptCodeInspector } from '../ScriptCodeInspector';
import type { ChipType, Design, PreviewData } from '../../types';
import {
  buildDefaultSimulation,
  CHIP_TYPE_LABELS,
  sanitizeDesignForSubmit,
} from '../../utils/designHelpers';

export interface ParamInspectorProps {
  design: Design;
  previewData?: PreviewData | null;
  onChange: (next: Design) => void;
  hasPendingConfirmation: boolean;
  solverConfigured: boolean;
  busy: boolean;
  onSubmitDesignRun: (design: Design) => void;
  onApproveEditedPending: (design: Design) => void;
  onRunSimulation: (design: Design) => void;
  onRequestScriptParamUpdate?: (prompt: string) => void;
}

const NumField: React.FC<{
  label: string;
  unit?: string;
  value: number | null | undefined;
  placeholder?: string;
  step?: number;
  allowEmpty?: boolean;
  onChange: (val: number | null) => void;
}> = ({ label, unit = 'μm', value, placeholder = '自动', step = 10, allowEmpty = true, onChange }) => {
  const [text, setText] = useState<string>(() => (value != null ? String(value) : ''));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setText(value != null ? String(value) : '');
    }
  }, [value, focused]);

  return (
    <label className="flex flex-col gap-1">
      <span className="flex items-center justify-between text-[11px] text-[var(--text-2)]">
        <span>{label}</span>
        {unit && <span className="mono text-[10px] text-[var(--text-3)]">{unit}</span>}
      </span>
      <input
        type="text"
        inputMode="decimal"
        data-step={step}
        value={text}
        placeholder={placeholder}
        onFocus={() => setFocused(true)}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          const trimmed = raw.trim();
          if (!trimmed) {
            if (allowEmpty) onChange(null);
            return;
          }
          // Allow intermediate typing states like "0.", "-", "."
          if (trimmed === '-' || trimmed === '.' || trimmed === '-.' || trimmed.endsWith('.')) {
            return;
          }
          const n = Number(trimmed);
          if (Number.isFinite(n)) onChange(n);
        }}
        onBlur={() => {
          setFocused(false);
          const trimmed = text.trim();
          if (!trimmed) {
            if (allowEmpty) {
              onChange(null);
              setText('');
            } else {
              setText(value != null ? String(value) : '');
            }
            return;
          }
          const n = Number(trimmed);
          if (Number.isFinite(n)) {
            onChange(n);
            setText(String(n));
          } else {
            setText(value != null ? String(value) : '');
          }
        }}
        className="fc-input mono w-full"
      />
    </label>
  );
};

export const ParamInspector: React.FC<ParamInspectorProps> = ({
  design,
  previewData,
  onChange,
  hasPendingConfirmation,
  solverConfigured,
  busy,
  onSubmitDesignRun,
  onApproveEditedPending,
  onRunSimulation,
  onRequestScriptParamUpdate,
}) => {
  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [editedKeyParams, setEditedKeyParams] = useState<Record<string, string>>({});
  const [baseScriptGeom, setBaseScriptGeom] = useState<{ height: number; fillet: number | null }>({
    height: design.geometry.channel_height,
    fillet: design.geometry.fillet_radius_um ?? null,
  });
  const isComplex =
    design.chip_type === 'modular' || design.chip_type === 'blocks' || design.chip_type === 'script';

  useEffect(() => {
    setBaseScriptGeom({
      height: design.geometry.channel_height,
      fillet: design.geometry.fillet_radius_um ?? null,
    });
    // Sync baseline whenever a new server preview arrives or script version changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewData, design.geometry.script_code]);

  useEffect(() => {
    if (design.chip_type === 'modular' || design.chip_type === 'blocks') {
      setJsonText(JSON.stringify(design.geometry, null, 2));
      setJsonError(null);
    }
    setEditedKeyParams({ ...(design.geometry.key_params || {}) });
  }, [design]);

  const patchGeometry = (patch: Partial<Design['geometry']>) => {
    onChange({
      ...design,
      geometry: { ...design.geometry, ...patch },
    });
  };

  const handleChipTypeChange = (nextType: ChipType) => {
    if (nextType === design.chip_type) return;
    if (nextType === 'straight') {
      onChange({
        chip_type: 'straight',
        geometry: {
          unit: 'um',
          channel_height: design.geometry.channel_height || 50,
          continuous_channel_width: design.geometry.continuous_channel_width || 100,
          continuous_channel_length: design.geometry.continuous_channel_length || 1000,
          outlet_width: design.geometry.outlet_width || 100,
          outlet_length: design.geometry.outlet_length || 1000,
          dispersed_channel_width: null,
          dispersed_channel_length: null,
        },
        simulation: design.simulation
          ? {
              ...design.simulation,
              inlet_flow_ul_min: [2],
              ...(design.simulation.inlet_mode === 'pressure'
                ? { inlet_pressure_pa: [design.simulation.inlet_pressure_pa?.[0] ?? 10000] }
                : {}),
            }
          : null,
      });
      return;
    }
    if (nextType === 'T_junction' || nextType === 'Y_junction') {
      onChange({
        chip_type: nextType,
        geometry: {
          unit: 'um',
          channel_height: design.geometry.channel_height || 50,
          continuous_channel_width: design.geometry.continuous_channel_width || 100,
          continuous_channel_length: design.geometry.continuous_channel_length || 625,
          dispersed_channel_width: design.geometry.dispersed_channel_width || 100,
          dispersed_channel_length: design.geometry.dispersed_channel_length || 500,
          outlet_width: design.geometry.outlet_width || 150,
          outlet_length: design.geometry.outlet_length || 500,
        },
        simulation: design.simulation
          ? {
              ...design.simulation,
              inlet_flow_ul_min: [2, 4],
              ...(design.simulation.inlet_mode === 'pressure'
                ? {
                    inlet_pressure_pa: [
                      design.simulation.inlet_pressure_pa?.[0] ?? 10000,
                      design.simulation.inlet_pressure_pa?.[1] ?? 10000,
                    ],
                  }
                : {}),
            }
          : null,
      });
      return;
    }
    if (nextType === 'modular') {
      onChange({
        chip_type: 'modular',
        geometry: {
          unit: 'um',
          channel_height: design.geometry.channel_height || 50,
          inlet_port_diameter: 500,
          outlet_port_diameter: 600,
          segments: [
            { kind: 'straight', length: 400, width: 100 },
            { kind: 'serpentine', width: 100, cycles: 3, amplitude: 250, pitch: 400, corner_style: 'rounded' },
            { kind: 'straight', length: 400, width: 100 },
          ],
        },
        simulation: null,
      });
      return;
    }
    if (nextType === 'script') {
      onChange({
        chip_type: 'script',
        geometry: {
          unit: 'um',
          channel_height: design.geometry.channel_height || 50,
          script_summary: design.geometry.script_summary || '参数化 Python 微流控脚本',
          script_code:
            design.geometry.script_code ||
            'def build(chip: ChipBuilder):\n    chip.set_height(50)\n    w1 = chip.well(500, (-1000, 0))\n    w2 = chip.well(500, (1000, 0))\n    chip.channel((-1000, 0), (1000, 0), 100)\n    chip.mark_inlet("inlet_1", w1)\n    chip.mark_outlet("outlet_1", w2)\n',
        },
        simulation: null,
      });
      return;
    }
    onChange({
      chip_type: 'blocks',
      geometry: {
        unit: 'um',
        channel_height: 100,
        elements: [
          { kind: 'well', id: 'inlet_1', x: 0, y: 0, diameter: 800, is_port: true },
          { kind: 'chamber', id: 'mix', x: 2400, y: 0, width: 600, length: 1200, corner_radius: 150 },
          { kind: 'well', id: 'outlet', x: 4800, y: 0, diameter: 800, is_port: true },
          { kind: 'channel', from_id: 'inlet_1', to_id: 'mix_left', width: 120, style: 'straight' },
          { kind: 'channel', from_id: 'mix_right', to_id: 'outlet', width: 120, style: 'straight' },
        ],
      },
      simulation: null,
    });
  };

  const applyComplexJson = () => {
    try {
      const parsed = JSON.parse(jsonText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setJsonError('几何 JSON 必须是一个有效的非空对象');
        return;
      }
      onChange({ ...design, geometry: parsed });
      setJsonError(null);
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'JSON 格式错误');
    }
  };

  const g = design.geometry;
  const sim = design.simulation;

  return (
    <div className="fc-scroll flex h-full flex-col gap-4 p-3.5">
      {/* Topology / Engine */}
      <section className="flex flex-col gap-2">
        <div className="text-[11px] font-semibold tracking-wider text-[var(--text-3)]">
          {design.chip_type === 'script' ? '建模引擎' : '芯片拓扑'}
        </div>
        {design.chip_type === 'script' ? (
          <div className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 text-[12px] text-[var(--text)]">
            <span className="font-medium">参数化 Python CAD</span>
            <span className="mono rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--accent-text)]">
              script
            </span>
          </div>
        ) : (
          <select
            value={design.chip_type}
            onChange={(e) => handleChipTypeChange(e.target.value as ChipType)}
            className="fc-select w-full"
          >
            {(
              (design.chip_type === 'modular'
                ? ['script', 'blocks', 'straight', 'T_junction', 'Y_junction', 'modular']
                : ['script', 'blocks', 'straight', 'T_junction', 'Y_junction']) as ChipType[]
            ).map((t) => (
              <option key={t} value={t}>
                {CHIP_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        )}
      </section>

      {/* Geometry Params */}
      <section className="flex flex-col gap-2.5">
        <div className="text-[11px] font-semibold tracking-wider text-[var(--text-3)]">
          几何尺寸 (μm)
        </div>
        <div className="grid grid-cols-2 gap-2">
          <NumField
            label="通道高度 (Z)"
            allowEmpty={false}
            value={g.channel_height}
            onChange={(v) => patchGeometry({ channel_height: v && v > 0 ? v : 50 })}
          />
          <NumField
            label="圆角半径"
            value={g.fillet_radius_um}
            onChange={(v) => patchGeometry({ fillet_radius_um: v })}
          />
        </div>

        {!isComplex ? (
          <>
            <div className="grid grid-cols-2 gap-2">
              <NumField
                label="连续相入口宽"
                value={g.continuous_channel_width}
                onChange={(v) => patchGeometry({ continuous_channel_width: v })}
              />
              <NumField
                label="连续相入口长"
                value={g.continuous_channel_length}
                onChange={(v) => patchGeometry({ continuous_channel_length: v })}
              />
            </div>
            {design.chip_type !== 'straight' && (
              <div className="grid grid-cols-2 gap-2">
                <NumField
                  label="分散相支路宽"
                  value={g.dispersed_channel_width}
                  onChange={(v) => patchGeometry({ dispersed_channel_width: v })}
                />
                <NumField
                  label="分散相支路长"
                  value={g.dispersed_channel_length}
                  onChange={(v) => patchGeometry({ dispersed_channel_length: v })}
                />
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <NumField
                label="出口通道宽"
                value={g.outlet_width}
                onChange={(v) => patchGeometry({ outlet_width: v })}
              />
              <NumField
                label="出口通道长"
                value={g.outlet_length}
                onChange={(v) => patchGeometry({ outlet_length: v })}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <NumField
                label="入口打孔直径"
                value={g.inlet_port_diameter}
                onChange={(v) => patchGeometry({ inlet_port_diameter: v })}
              />
              <NumField
                label="出口打孔直径"
                value={g.outlet_port_diameter}
                onChange={(v) => patchGeometry({ outlet_port_diameter: v })}
              />
            </div>
          </>
        ) : design.chip_type === 'script' ? (
          <div className="flex flex-col gap-2.5">
            {previewData?.param_defs && previewData.param_defs.length > 0 && (() => {
              const defs = previewData.param_defs!;
              const overrides = g.script_params || {};
              const paramDirty = defs.filter((d) => {
                const cur = overrides[d.key];
                return cur !== undefined && Math.abs(cur - d.value) > 1e-6;
              }).length;
              const heightDirty = Math.abs(g.channel_height - baseScriptGeom.height) > 1e-6;
              const filletDirty = (g.fillet_radius_um ?? null) !== baseScriptGeom.fillet;
              const dirtyCount = paramDirty + (heightDirty ? 1 : 0) + (filletDirty ? 1 : 0);
              return (
                <div className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-2.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[var(--text-2)]">
                      参数化尺寸（本地秒级重绘 · 0 Token）
                    </span>
                    {dirtyCount > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          patchGeometry({
                            channel_height: baseScriptGeom.height,
                            fillet_radius_um: baseScriptGeom.fillet,
                            script_params: Object.fromEntries(defs.map((d) => [d.key, d.value])),
                          })
                        }
                        className="flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[10.5px] text-[var(--text-3)] hover:text-[var(--text)]"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>重置</span>
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {defs.map((d) => {
                      const curVal = overrides[d.key] ?? d.value;
                      return (
                        <NumField
                          key={d.key}
                          label={d.label}
                          unit={d.unit || 'μm'}
                          allowEmpty={false}
                          value={curVal}
                          onChange={(val) => {
                            if (val === null) return;
                            let clamped = val;
                            if (d.min != null && clamped < d.min) clamped = d.min;
                            if (d.max != null && clamped > d.max) clamped = d.max;
                            const nextOverrides = { ...(g.script_params || {}), [d.key]: clamped };
                            patchGeometry({ script_params: nextOverrides });
                          }}
                        />
                      );
                    })}
                  </div>
                  {dirtyCount > 0 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onSubmitDesignRun(sanitizeDesignForSubmit(design))}
                      className="fc-btn fc-btn-primary mt-2.5 h-8 w-full justify-center text-[12px]"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>应用并本地重绘 CAD（已改 {dirtyCount} 项）</span>
                    </button>
                  )}
                </div>
              );
            })()}

            {previewData?.ports && previewData.ports.length > 0 && previewData.ports.length <= 12 && (() => {
              const portRows = previewData.ports.filter(
                (p) =>
                  (p.diameter_um || p.port_diameter_um) ||
                  (p.lead_width_um && p.lead_length_um)
              );
              if (portRows.length === 0) return null;
              return (
                <div className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-2.5">
                  <div className="mb-1.5 text-[11px] font-medium text-[var(--text-2)]">
                    实测端口与主流道尺寸
                  </div>
                  <div className="flex flex-col gap-1 text-[11px]">
                    {portRows.map((p) => {
                      const diam = p.port_diameter_um || p.diameter_um;
                      const parts: string[] = [];
                      if (diam) parts.push(`Ø${Math.round(diam * 10) / 10} μm`);
                      if (p.lead_width_um && p.lead_length_um) {
                        parts.push(`引出 W${Math.round(p.lead_width_um)} × L${Math.round(p.lead_length_um)} μm`);
                      }
                      return (
                        <div key={p.name} className="flex items-center justify-between gap-2 text-[var(--text-2)]">
                          <span className="truncate font-medium text-[var(--text)]">{p.name}</span>
                          <span className="mono shrink-0 text-[10.5px] text-[var(--text-2)]">
                            {parts.join(' · ')}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {(!previewData?.param_defs || previewData.param_defs.length === 0) &&
              g.key_params &&
              Object.keys(g.key_params).length > 0 && (() => {
              const orig = g.key_params!;
              const changed = Object.entries(editedKeyParams).filter(
                ([k, v]) => v.trim() !== '' && v.trim() !== String(orig[k] ?? '').trim()
              );
              return (
                <div className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-2.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[var(--text-2)]">
                      项目核心尺寸（修改后可重新生成 CAD）
                    </span>
                    {changed.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setEditedKeyParams({ ...orig })}
                        className="flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[10.5px] text-[var(--text-3)] hover:text-[var(--text)]"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>重置</span>
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {Object.entries(orig).map(([k, origVal]) => {
                      const curVal = editedKeyParams[k] ?? origVal;
                      const dirty = curVal.trim() !== String(origVal ?? '').trim();
                      return (
                        <label key={k} className="flex flex-col gap-1">
                          <span className="truncate text-[11px] text-[var(--text-2)]" title={k}>
                            {k}
                          </span>
                          <input
                            type="text"
                            value={curVal}
                            onChange={(e) =>
                              setEditedKeyParams((prev) => ({ ...prev, [k]: e.target.value }))
                            }
                            className={`fc-input mono w-full ${
                              dirty ? 'border-[var(--accent)]' : ''
                            }`}
                          />
                        </label>
                      );
                    })}
                  </div>
                  {changed.length > 0 && onRequestScriptParamUpdate && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const summary = changed.map(([k, v]) => `${k}改为 ${v.trim()}`).join('，');
                        onRequestScriptParamUpdate(
                          `请保持当前芯片整体构型不变，仅将以下核心几何参数调整：${summary}，并重新生成 CAD。`
                        );
                      }}
                      className="fc-btn fc-btn-primary mt-2.5 h-8 w-full justify-center text-[12px]"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>按新参数重新生成 CAD（已修改 {changed.length} 项）</span>
                    </button>
                  )}
                </div>
              );
            })()}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-2)]">
              <span>高级几何定义 (JSON)</span>
              <button type="button" onClick={applyComplexJson} className="fc-btn fc-btn-secondary h-6 px-2 text-[11px]">
                应用 JSON
              </button>
            </div>
            <textarea
              rows={9}
              value={jsonText}
              onChange={(e) => setJsonText(e.target.value)}
              className="fc-input mono h-auto w-full py-2 text-[11.5px] leading-relaxed"
            />
            {jsonError && <div className="text-[11px] text-[var(--danger)]">{jsonError}</div>}
          </div>
        )}
      </section>

      {/* Simulation Toggle & Fields */}
      <section className="flex flex-col gap-2.5 border-t border-[var(--border)] pt-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold tracking-wider text-[var(--text-3)] uppercase">
            层流仿真边界
          </span>
          <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[var(--text-2)]">
            <input
              type="checkbox"
              checked={Boolean(sim)}
              onChange={(e) =>
                onChange({
                  ...design,
                  simulation: e.target.checked ? buildDefaultSimulation(design, previewData?.ports) : null,
                })
              }
            />
            <span>启用 COMSOL 仿真</span>
          </label>
        </div>

        {sim && (
          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-2)]">求解维度</span>
                <select
                  value={sim.dimension || '2D'}
                  onChange={(e) => {
                    const nextDim = e.target.value as '2D' | '3D';
                    onChange({
                      ...design,
                      simulation: {
                        ...sim,
                        dimension: nextDim,
                        shallow_channel: nextDim === '2D' ? Boolean(sim.shallow_channel) : false,
                      },
                    });
                  }}
                  className="fc-select w-full"
                >
                  <option value="2D">2D 平面层流</option>
                  <option value="3D">3D 全三维层流</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-2)]">网格精细度</span>
                <select
                  value={sim.mesh_level ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value;
                    onChange({
                      ...design,
                      simulation: { ...sim, mesh_level: raw ? Number(raw) : null },
                    });
                  }}
                  className="fc-select w-full"
                >
                  <option value="">自动（默认）</option>
                  {sim.mesh_level != null && (sim.mesh_level < 3 || sim.mesh_level > 7) && (
                    <option value={sim.mesh_level}>自定义 (L{sim.mesh_level})</option>
                  )}
                  <option value="3">极细（窄缝推荐）</option>
                  <option value="4">较细</option>
                  <option value="5">常规</option>
                  <option value="6">较粗（快速）</option>
                  <option value="7">粗</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-2)]">入口驱动方式</span>
                <select
                  value={sim.inlet_mode || 'flow_rate'}
                  onChange={(e) => {
                    const nextMode = e.target.value as 'flow_rate' | 'pressure';
                    const nInlets = Math.max(1, sim.inlet_flow_ul_min.length);
                    onChange({
                      ...design,
                      simulation: {
                        ...sim,
                        inlet_mode: nextMode,
                        inlet_pressure_pa:
                          nextMode === 'pressure'
                            ? sim.inlet_pressure_pa && sim.inlet_pressure_pa.length === nInlets
                              ? sim.inlet_pressure_pa
                              : Array.from({ length: nInlets }, () => 10000)
                            : null,
                      },
                    });
                  }}
                  className="fc-select w-full"
                >
                  <option value="flow_rate">恒定流量（注射泵）</option>
                  <option value="pressure">恒定压力（气压泵）</option>
                </select>
              </label>
              <NumField
                label="出口参考压力"
                unit="Pa"
                step={1}
                allowEmpty={false}
                value={sim.outlet_pressure_pa}
                onChange={(v) =>
                  onChange({ ...design, simulation: { ...sim, outlet_pressure_pa: v ?? 0 } })
                }
              />
              <NumField
                label="流体密度"
                unit="kg/m³"
                step={10}
                allowEmpty={false}
                value={sim.density_kg_m3}
                onChange={(v) =>
                  onChange({ ...design, simulation: { ...sim, density_kg_m3: v && v > 0 ? v : 998 } })
                }
              />
              <NumField
                label="动力粘度"
                unit="Pa·s"
                step={0.0001}
                allowEmpty={false}
                value={sim.dynamic_viscosity_pa_s}
                onChange={(v) =>
                  onChange({
                    ...design,
                    simulation: { ...sim, dynamic_viscosity_pa_s: v && v > 0 ? v : 0.001 },
                  })
                }
              />
              {sim.inlet_mode === 'pressure'
                ? (sim.inlet_pressure_pa || sim.inlet_flow_ul_min.map(() => 10000)).map((p, idx) => (
                    <NumField
                      key={`p-${idx}`}
                      label={`入口 ${idx + 1} 压力`}
                      unit="Pa"
                      step={500}
                      allowEmpty={false}
                      value={p}
                      onChange={(v) => {
                        const base = sim.inlet_pressure_pa || sim.inlet_flow_ul_min.map(() => 10000);
                        const nextP = [...base];
                        nextP[idx] = v ?? 0;
                        onChange({ ...design, simulation: { ...sim, inlet_pressure_pa: nextP } });
                      }}
                    />
                  ))
                : sim.inlet_flow_ul_min.map((flow, idx) => (
                    <NumField
                      key={`q-${idx}`}
                      label={`入口 ${idx + 1} 流量`}
                      unit="μL/min"
                      step={0.5}
                      allowEmpty={false}
                      value={flow}
                      onChange={(v) => {
                        const nextFlows = [...sim.inlet_flow_ul_min];
                        nextFlows[idx] = v && v > 0 ? v : 1;
                        onChange({ ...design, simulation: { ...sim, inlet_flow_ul_min: nextFlows } });
                      }}
                    />
                  ))}
            </div>
            {(sim.dimension || '2D') === '2D' && (
              <label
                className="flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11px] text-[var(--text-2)]"
                title="开启后 COMSOL 将计入上下壁面粘性阻力（dz = 通道高度），适合宽高比 > 5 的扁平微流控芯片"
              >
                <input
                  type="checkbox"
                  checked={Boolean(sim.shallow_channel)}
                  onChange={(e) =>
                    onChange({
                      ...design,
                      simulation: { ...sim, shallow_channel: e.target.checked },
                    })
                  }
                />
                <span>2D 浅通道近似（计入高度 {design.geometry.channel_height} μm 上下壁面阻力）</span>
              </label>
            )}
          </div>
        )}
      </section>

      {/* Collapsible Underlying Modeling Script (for advanced users) */}
      {design.chip_type === 'script' && <ScriptCodeInspector design={design} />}

      {/* Action Footer */}
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
        {hasPendingConfirmation && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onApproveEditedPending(sanitizeDesignForSubmit(design))}
            className="fc-btn fc-btn-primary flex-1"
          >
            <Check className="h-3.5 w-3.5" />
            <span>以当前参数批准</span>
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => onSubmitDesignRun(sanitizeDesignForSubmit(design))}
          className={`fc-btn ${hasPendingConfirmation ? 'fc-btn-secondary' : 'fc-btn-primary'} flex-1`}
        >
          <Send className="h-3.5 w-3.5" />
          <span>提交参数确认</span>
        </button>
        {solverConfigured && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onRunSimulation(sanitizeDesignForSubmit(design))}
            className="fc-btn fc-btn-secondary w-full"
          >
            <Play className="h-3.5 w-3.5" />
            <span>直接启动 COMSOL 仿真</span>
          </button>
        )}
      </div>
    </div>
  );
};
