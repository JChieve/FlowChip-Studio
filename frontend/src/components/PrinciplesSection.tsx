import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, Plus, RefreshCw, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import {
  ApiError,
  createPrinciple,
  deletePrinciple,
  fetchPrinciples,
  restoreBuiltinPrinciples,
  updatePrinciple,
} from '../api';
import type { EngineeringPrinciple } from '../types';

const DEFAULT_CATEGORIES = ['几何形态', '流场物理', '端口拓扑', '阵列排布', '加工工艺'];

const SOURCE_META: Record<string, { label: string; color: string }> = {
  builtin: { label: '内置基线', color: 'var(--text-2)' },
  cad_vision: { label: '图纸复核提炼', color: 'var(--accent-text)' },
  comsol_vision: { label: '云图诊断提炼', color: 'var(--success)' },
  user_correction: { label: '用户纠错提炼', color: 'var(--warning)' },
  manual: { label: '手动添加', color: 'var(--text-2)' },
};

export interface PrinciplesSectionProps {
  onToast: (msg: string) => void;
}

export const PrinciplesSection: React.FC<PrinciplesSectionProps> = ({ onToast }) => {
  const [items, setItems] = useState<EngineeringPrinciple[]>([]);
  const [categories, setCategories] = useState<string[]>(DEFAULT_CATEGORIES);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newCategory, setNewCategory] = useState('几何形态');
  const [newTags, setNewTags] = useState('');
  const [newText, setNewText] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  const handleRestoreBuiltins = async () => {
    setRestoring(true);
    try {
      const res = await restoreBuiltinPrinciples();
      setItems(res.items || []);
      onToast(res.restored > 0 ? `已恢复 ${res.restored} 条内置基础原理` : '内置基础原理均已存在');
    } catch (err) {
      onToast(err instanceof ApiError ? `恢复失败：${err.detail}` : '恢复内置原理失败');
    } finally {
      setRestoring(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchPrinciples();
      setItems(res.items || []);
      if (res.categories && res.categories.length > 0) {
        setCategories(res.categories);
      }
    } catch (err) {
      onToast(err instanceof ApiError ? `加载经验原理库失败：${err.detail}` : '加载经验原理库失败');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newText.trim();
    if (clean.length < 6) {
      onToast('请输入至少 6 个字的工程原理描述');
      return;
    }
    const tags = newTags
      .split(/[,，、\s]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 8);
    setAdding(true);
    try {
      const created = await createPrinciple({
        category: newCategory,
        tags,
        principle: clean,
      });
      setItems((prev) => [created, ...prev]);
      setNewText('');
      setNewTags('');
      setShowAddForm(false);
      onToast('已添加第一性原理至本地经验库');
    } catch (err) {
      onToast(err instanceof ApiError ? `添加失败：${err.detail}` : '添加原理失败');
    } finally {
      setAdding(false);
    }
  };

  const handleToggle = async (item: EngineeringPrinciple) => {
    setBusyId(item.id);
    try {
      const updated = await updatePrinciple(item.id, { enabled: !item.enabled });
      setItems((prev) => prev.map((it) => (it.id === item.id ? updated : it)));
    } catch (err) {
      onToast(err instanceof ApiError ? `更新失败：${err.detail}` : '更新状态失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: EngineeringPrinciple) => {
    setBusyId(item.id);
    try {
      await deletePrinciple(item.id);
      setItems((prev) => prev.filter((it) => it.id !== item.id));
      onToast('已删除该条工程原理');
    } catch (err) {
      onToast(err instanceof ApiError ? `删除失败：${err.detail}` : '删除失败');
    } finally {
      setBusyId(null);
    }
  };

  const enabledCount = items.filter((i) => i.enabled).length;

  return (
    <div className="fc-scroll flex flex-1 flex-col gap-4 p-5">
      {/* Intro & Actions */}
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text)]">
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent-text)]" />
            <span>第一性原理经验库（自进化记忆）</span>
            <span className="mono rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10.5px] font-normal text-[var(--text-2)]">
              已启用 {enabledCount} / {items.length}
            </span>
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--text-2)]">
            当图纸复核纠错、仿真云图诊断或您直接纠正图形后，后台会自动提炼跨芯片通用的第一性原理，并经 AI 独立审定通用性与物理严谨性；审定通过（或经 AI 补充边界条件后）自动启用，不合格则自动拦截，您仍可随时编辑、停用或手动录入工艺规范。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRestoreBuiltins()}
            disabled={restoring || loading}
            className="fc-btn fc-btn-ghost"
            title="补全缺失的内置基础第一性原理"
          >
            <RotateCcw className={`h-3.5 w-3.5 ${restoring ? 'fc-spin' : ''}`} />
            <span>恢复内置</span>
          </button>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="fc-btn fc-btn-ghost"
            title="刷新列表"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'fc-spin' : ''}`} />
            <span>刷新</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="fc-btn fc-btn-primary"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{showAddForm ? '收起表单' : '手动添加'}</span>
          </button>
        </div>
      </div>

      {/* Inline Manual Add Form */}
      {showAddForm && (
        <form
          onSubmit={(e) => void handleAdd(e)}
          className="flex flex-col gap-3 rounded-lg border border-[var(--accent)]/40 bg-[var(--surface)] p-3.5"
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--text-2)]">原理分类</span>
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="fc-select w-full"
              >
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--text-2)]">检索关键词（逗号或空格分隔）</span>
              <input
                type="text"
                value={newTags}
                onChange={(e) => setNewTags(e.target.value)}
                placeholder="如：微柱, 间隙, 光刻, 弯道"
                className="fc-input w-full"
              />
            </label>
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[var(--text-2)]">通用第一性原理（建议 20–100 字，说明物理/几何规律）</span>
            <textarea
              rows={2}
              value={newText}
              onChange={(e) => setNewText(e.target.value)}
              placeholder="例如：本实验室 PDMS 软光刻最小可稳定脱模微柱间隙为 25 μm，阵列设计中柱间净距不得小于该阈值。"
              className="fc-input h-auto min-h-[64px] w-full resize-none py-2 leading-relaxed"
            />
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="fc-btn fc-btn-ghost"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={adding || newText.trim().length < 6}
              className="fc-btn fc-btn-primary"
            >
              <span>{adding ? '保存中…' : '保存原理'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Principles List */}
      {loading && items.length === 0 ? (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-6 text-center text-[12px] text-[var(--text-3)]">
          正在加载本地经验原理库…
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-8 text-center">
          <BookOpen className="h-6 w-6 text-[var(--text-3)]" />
          <div className="text-[12.5px] font-medium text-[var(--text)]">暂无沉淀的工程原理</div>
          <div className="max-w-md text-[11.5px] leading-relaxed text-[var(--text-3)]">
            当图纸复核或仿真云图诊断发现并修正缺陷，或您在对话中指出建模问题时，系统会自动提炼第一性原理并出现在这里；您也可以点击上方「手动添加」录入常用工艺规范。
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          {items.map((item) => {
            const src = SOURCE_META[item.source] || { label: item.source, color: 'var(--text-2)' };
            const busy = busyId === item.id;
            return (
              <div
                key={item.id}
                className={`rounded-lg border p-3 transition-opacity ${
                  item.enabled
                    ? 'border-[var(--border)] bg-[var(--surface)]'
                    : 'border-[var(--border)] bg-[var(--surface-2)] opacity-60'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-medium text-[var(--accent-text)]">
                        {item.category}
                      </span>
                      <span
                        className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5"
                        style={{ color: src.color }}
                      >
                        {src.label}
                      </span>
                      {item.hit_count > 0 && (
                        <span className="mono text-[10.5px] text-[var(--text-3)]">
                          已注入 {item.hit_count} 次
                        </span>
                      )}
                      {item.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-3)]"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                    <div className="text-[12.5px] leading-relaxed text-[var(--text)]">
                      {item.principle}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleToggle(item)}
                      className={`cursor-pointer rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                        item.enabled
                          ? 'border-[var(--success)]/40 bg-[var(--success)]/10 text-[var(--success)] hover:bg-[var(--success)]/20'
                          : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text-3)] hover:text-[var(--text)]'
                      }`}
                    >
                      {item.enabled ? '已启用' : '已停用'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDelete(item)}
                      aria-label="删除原理"
                      title="删除原理"
                      className="flex h-7 w-7 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--text-3)] hover:bg-[var(--danger)]/10 hover:text-[var(--danger)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
