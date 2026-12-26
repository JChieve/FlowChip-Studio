import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Eye, Layers, Loader2, Search, X } from 'lucide-react';
import { STANDARD_CHIP_TEMPLATES, type StandardChipTemplate } from '../../presets/standardChips';
import { computeClientPreview } from '../../utils/clientPreview';
import { ChipCanvas } from '../ChipCanvas';
import { ErrorBoundary } from '../ErrorBoundary';

const ChipCanvas3D = React.lazy(() => import('../ChipCanvas3D'));

export interface TemplatesViewProps {
  onApplyTemplate: (template: StandardChipTemplate) => void;
}

export const TemplatesView: React.FC<TemplatesViewProps> = ({ onApplyTemplate }) => {
  const [query, setQuery] = useState('');
  const [tagFilter, setTagFilter] = useState<string>('ALL');
  const [previewTemplate, setPreviewTemplate] = useState<StandardChipTemplate | null>(null);
  const [previewMode, setPreviewMode] = useState<'2d' | '3d'>('2d');

  useEffect(() => {
    if (!previewTemplate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPreviewTemplate(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewTemplate]);

  const tags = useMemo(
    () => ['ALL', ...Array.from(new Set(STANDARD_CHIP_TEMPLATES.map((t) => t.tag)))],
    []
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return STANDARD_CHIP_TEMPLATES.filter((t) => {
      if (tagFilter !== 'ALL' && t.tag !== tagFilter) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.desc.toLowerCase().includes(q) ||
        t.tag.toLowerCase().includes(q) ||
        t.specs.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [query, tagFilter]);

  const modalPreviewData = useMemo(
    () => (previewTemplate ? computeClientPreview(previewTemplate.design) : null),
    [previewTemplate]
  );

  return (
    <div className="fc-scroll relative flex h-full flex-1 flex-col bg-[var(--bg)] p-5">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
          <div>
            <h1 className="m-0 text-[16px] font-semibold text-[var(--text)]">标准微流控芯片模板库</h1>
            <p className="mt-1 mb-0 text-[12px] text-[var(--text-2)]">
              可先预览任意模板的 2D/3D 几何结构，点击「载入到工作台」将新建对话并支持按需定制参数。
            </p>
          </div>
          <div className="relative flex w-[240px] items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-3)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索模板或参数…"
              className="fc-input w-full pl-8"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => setTagFilter(tag)}
              className={`fc-btn h-6 px-2.5 text-[11.5px] ${
                tagFilter === tag ? 'fc-btn-primary' : 'fc-btn-secondary'
              }`}
            >
              {tag === 'ALL' ? `全部 (${STANDARD_CHIP_TEMPLATES.length})` : tag}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((tpl: StandardChipTemplate) => (
            <div
              key={tpl.name}
              className="flex flex-col justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5 transition-colors hover:border-[var(--accent)]"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                    <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--accent-text)]" />
                    <span>{tpl.name}</span>
                  </span>
                  <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--accent-text)]">
                    {tpl.tag}
                  </span>
                </div>
                <p className="mt-1.5 mb-2.5 text-[12px] leading-relaxed text-[var(--text-2)]">
                  {tpl.desc}
                </p>
                <div className="flex flex-wrap gap-1">
                  {tpl.specs.map((s) => (
                    <span
                      key={s}
                      className="mono rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-2)]"
                    >
                      {s}
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPreviewMode('2d');
                    setPreviewTemplate(tpl);
                  }}
                  className="fc-btn fc-btn-secondary shrink-0 px-3"
                  title="预览该模板的 2D/3D 几何"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>预览</span>
                </button>
                <button
                  type="button"
                  onClick={() => onApplyTemplate(tpl)}
                  className="fc-btn fc-btn-primary flex-1 justify-between"
                >
                  <span>载入到工作台</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Template Geometry Preview Modal */}
      {previewTemplate && modalPreviewData && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
          onClick={() => setPreviewTemplate(null)}
        >
          <div
            className="flex h-[min(640px,86vh)] w-full max-w-[820px] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-[var(--shadow-lg)]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--bg-rail)] px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
                  <h2 className="m-0 truncate text-[14px] font-semibold text-[var(--text)]">
                    {previewTemplate.name}
                  </h2>
                  <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--accent-text)]">
                    {previewTemplate.tag}
                  </span>
                </div>
                <p className="mt-1 mb-0 truncate text-[12px] text-[var(--text-2)]">
                  {previewTemplate.desc}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <div className="flex rounded-md border border-[var(--border)] bg-[var(--surface)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPreviewMode('2d')}
                    className={`cursor-pointer rounded border-0 px-2 py-0.5 font-medium ${
                      previewMode === '2d'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'bg-transparent text-[var(--text-3)]'
                    }`}
                  >
                    2D
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode('3d')}
                    className={`cursor-pointer rounded border-0 px-2 py-0.5 font-medium ${
                      previewMode === '3d'
                        ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'bg-transparent text-[var(--text-3)]'
                    }`}
                  >
                    3D
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewTemplate(null)}
                  className="fc-btn fc-btn-ghost h-7 w-7 p-0"
                  aria-label="关闭预览"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Interactive Canvas */}
            <div className="relative min-h-0 flex-1 bg-[var(--bg-sidebar)]">
              {previewMode === '2d' ? (
                <ChipCanvas
                  mode="preview"
                  design={previewTemplate.design}
                  previewData={modalPreviewData}
                  preferServerOutline={false}
                  versionLabel="模板预览"
                />
              ) : (
                <ErrorBoundary
                  title="3D 模板预览渲染失败"
                  description="可切换回 2D 视图查看该模板几何。"
                  resetKey={previewTemplate.name}
                  actionLabel="切换回 2D"
                  onFallbackAction={() => setPreviewMode('2d')}
                >
                  <Suspense
                    fallback={
                      <div className="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--text-2)]">
                        <Loader2 className="fc-spin h-4 w-4" />
                        <span>加载 3D 视图…</span>
                      </div>
                    }
                  >
                    <ChipCanvas3D
                      design={previewTemplate.design}
                      previewData={modalPreviewData}
                      versionLabel="模板预览"
                    />
                  </Suspense>
                </ErrorBoundary>
              )}
            </div>

            {/* Footer */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--bg-rail)] px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mono rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--text-2)]">
                  H={previewTemplate.design.geometry.channel_height} μm
                </span>
                <span className="mono rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--text-2)]">
                  {modalPreviewData.ports.length} 端口
                </span>
                {previewTemplate.specs.map((s) => (
                  <span
                    key={s}
                    className="mono rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--text-2)]"
                  >
                    {s}
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewTemplate(null)}
                  className="fc-btn fc-btn-secondary"
                >
                  关闭
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const chosen = previewTemplate;
                    setPreviewTemplate(null);
                    onApplyTemplate(chosen);
                  }}
                  className="fc-btn fc-btn-primary"
                >
                  <span>载入到工作台并新建对话</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
