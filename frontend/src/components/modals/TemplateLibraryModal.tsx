import React, { useMemo, useState } from 'react';
import { ArrowRight, Layers, Search } from 'lucide-react';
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

type CategoryId = 'all' | 'basic' | 'mixing' | 'droplet' | 'bio' | 'sorting';

const CATEGORIES: Array<{ id: CategoryId; label: string; tags: string[] }> = [
  { id: 'all', label: '全部', tags: [] },
  { id: 'basic', label: '基础与分离', tags: ['基础流道', '电泳 / 聚焦', '连续分离', '高通量对照'] },
  { id: 'mixing', label: '混合与梯度', tags: ['微流控混合', '被动混合', '浓度梯度', '模块化曲线'] },
  { id: 'droplet', label: '液滴与鞘流', tags: ['液滴微流控', '液滴生成', '鞘流聚焦'] },
  { id: 'bio', label: '器官与细胞', tags: ['器官芯片', '细胞培养'] },
  { id: 'sorting', label: '分选与多孔', tags: ['细胞分选', '颗粒分选', '多孔介质'] },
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
  const [category, setCategory] = useState<CategoryId>('all');
  const [keyword, setKeyword] = useState('');

  const allTemplates = useMemo(
    () => [...CHIP_TEMPLATES, ...extraTemplates],
    [extraTemplates]
  );

  const filteredTemplates = useMemo(() => {
    const activeCat = CATEGORIES.find((c) => c.id === category);
    const q = keyword.trim().toLowerCase();
    return allTemplates.filter((tpl) => {
      if (activeCat && activeCat.id !== 'all' && !activeCat.tags.includes(tpl.tag)) {
        return false;
      }
      if (!q) return true;
      return (
        tpl.name.toLowerCase().includes(q) ||
        tpl.tag.toLowerCase().includes(q) ||
        tpl.desc.toLowerCase().includes(q) ||
        tpl.specs.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [allTemplates, category, keyword]);

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      width={820}
      maxHeight="85dvh"
      purpose="info"
    >
      <Layout
        header={
          <DialogHeader
            title="微流控结构模板库"
            subtitle={`共 ${allTemplates.length} 个标准几何模板，选择后立即参数化建模并支持继续对话微调`}
            onOpenChange={onOpenChange}
            hasDivider
          />
        }
        content={
          <LayoutContent>
            <div className="flex flex-col gap-3 py-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {CATEGORIES.map((cat) => {
                    const count =
                      cat.id === 'all'
                        ? allTemplates.length
                        : allTemplates.filter((t) => cat.tags.includes(t.tag)).length;
                    if (cat.id !== 'all' && count === 0) return null;
                    const active = category === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setCategory(cat.id)}
                        className={`cursor-pointer rounded-lg border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-2)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
                        }`}
                      >
                        {cat.label}
                        <span className="mono ml-1 opacity-70">{count}</span>
                      </button>
                    );
                  })}
                </div>

                <label className="input" style={{ minWidth: 190, maxWidth: 240 }}>
                  <Search className="h-3.5 w-3.5 text-[var(--text-3)]" />
                  <input
                    type="text"
                    placeholder="搜索模板或关键词…"
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                  />
                </label>
              </div>

              {filteredTemplates.length > 0 ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {filteredTemplates.map((tpl) => (
                    <button
                      key={tpl.name}
                      type="button"
                      onClick={() => {
                        onOpenChange(false);
                        onSelectTemplate(tpl.design);
                      }}
                      className="group flex w-full cursor-pointer flex-col justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 text-left transition-all hover:border-[var(--accent)] hover:bg-[var(--surface-hover)] hover:shadow-sm"
                    >
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                              <Layers className="h-3.5 w-3.5" />
                            </span>
                            <span className="text-[13.5px] font-semibold leading-snug text-[var(--text)]">
                              {tpl.name}
                            </span>
                          </div>
                          <Badge variant="neutral" label={tpl.tag} />
                        </div>

                        <p className="m-0 text-[12px] leading-relaxed text-[var(--text-2)]">
                          {tpl.desc}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <div className="flex flex-wrap gap-1">
                          {tpl.specs.map((spec) => (
                            <span
                              key={spec}
                              className="mono rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-2)]"
                            >
                              {spec}
                            </span>
                          ))}
                        </div>
                        <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-medium text-[var(--accent-text)] opacity-80 transition-transform group-hover:translate-x-0.5 group-hover:opacity-100">
                          使用
                          <ArrowRight className="h-3.5 w-3.5" />
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="py-10 text-center text-[13px] text-[var(--text-3)]">
                  未找到匹配的模板，请更换关键词或切换分类。
                </div>
              )}
            </div>
          </LayoutContent>
        }
      />
    </Dialog>
  );
};