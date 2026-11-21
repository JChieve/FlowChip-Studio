import React from 'react';
import { ArrowRight, Layers } from 'lucide-react';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Badge } from '@astryxdesign/core/Badge';
import type { Design } from '../../types';

export interface TemplatePreset {
  name: string;
  tag: string;
  desc: string;
  specs: string[];
  ready: boolean;
  design: Design;
}

export const CHIP_TEMPLATES: TemplatePreset[] = [
  {
    name: '直通道结构 (straight)',
    tag: '基础流道',
    desc: '单入口单出口直通道 · 已接入 MCP 自动 CAD 建模',
    specs: ['宽 100 μm', '总长 2000 μm', '高 50 μm'],
    ready: true,
    design: {
      chip_type: 'straight',
      geometry: {
        unit: 'um',
        continuous_channel_width: 100,
        continuous_channel_length: 1000,
        outlet_width: 100,
        outlet_length: 1000,
        channel_height: 50,
      },
      simulation: null,
    },
  },
  {
    name: 'T 型液滴发生器 (T_junction)',
    tag: '液滴微流控',
    desc: '正交汇流结构，适用于单分散液滴生成 · 已接入 MCP 自动 CAD',
    specs: ['连续相 100 μm', '分散相 120 μm', '出口 150 μm'],
    ready: true,
    design: {
      chip_type: 'T_junction',
      geometry: {
        unit: 'um',
        continuous_channel_width: 100,
        continuous_channel_length: 1500,
        dispersed_channel_width: 120,
        dispersed_channel_length: 800,
        outlet_width: 150,
        outlet_length: 2500,
        channel_height: 50,
      },
      simulation: null,
    },
  },
  {
    name: 'Y 型混合器 (Y_junction)',
    tag: '微流控混合',
    desc: '双入口 60° 对称汇流，适用于层流扩散混合 · 已接入 MCP 自动 CAD',
    specs: ['双入口 120 μm', '出口 160 μm', '高 50 μm'],
    ready: true,
    design: {
      chip_type: 'Y_junction',
      geometry: {
        unit: 'um',
        continuous_channel_width: 120,
        continuous_channel_length: 1200,
        dispersed_channel_width: 120,
        dispersed_channel_length: 1200,
        outlet_width: 160,
        outlet_length: 2000,
        channel_height: 50,
      },
      simulation: null,
    },
  },
];

export interface TemplateLibraryModalProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectTemplate: (design: Design) => void;
  extraTemplates?: TemplatePreset[];
}

export const TemplateLibraryModal: React.FC<TemplateLibraryModalProps> = ({
  isOpen,
  onOpenChange,
  onSelectTemplate,
  extraTemplates = [],
}) => {
  const allTemplates = [...CHIP_TEMPLATES, ...extraTemplates];
  return (
    <Dialog isOpen={isOpen} onOpenChange={onOpenChange} width={560} purpose="info">
      <Layout
        header={
          <DialogHeader
            title="微流控结构模板库"
            subtitle="选择一个标准几何模板，立即发起参数化建模与 2D/3D 预览"
            onOpenChange={onOpenChange}
            hasDivider
          />
        }
        content={
          <LayoutContent>
            <div className="flex flex-col gap-3 py-1">
              {allTemplates.map((tpl) => (
                <button
                  key={tpl.name}
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    onSelectTemplate(tpl.design);
                  }}
                  className="group flex w-full cursor-pointer flex-col gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition-all hover:border-[var(--accent)] hover:bg-[var(--surface-hover)] hover:shadow-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Layers className="h-3.5 w-3.5" />
                      </span>
                      <span className="text-[14px] font-semibold text-[var(--text)]">
                        {tpl.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge variant="neutral" label={tpl.tag} />
                      <Badge
                        variant={tpl.ready ? 'success' : 'neutral'}
                        label={tpl.ready ? '已启用' : '规划中'}
                      />
                    </div>
                  </div>

                  <p className="m-0 text-[12.5px] leading-relaxed text-[var(--text-2)]">
                    {tpl.desc}
                  </p>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap gap-1.5">
                      {tpl.specs.map((spec) => (
                        <span
                          key={spec}
                          className="mono rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--text-2)]"
                        >
                          {spec}
                        </span>
                      ))}
                    </div>
                    <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--accent-text)] opacity-80 transition-transform group-hover:translate-x-0.5 group-hover:opacity-100">
                      使用模板
                      <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </LayoutContent>
        }
      />
    </Dialog>
  );
};
