import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Folder, Pencil, Plus, Search, Settings, Trash2, X } from 'lucide-react';
import type { ProjectSummary } from '../../types';

export interface ProjectSidebarProps {
  projects: ProjectSummary[];
  activeProjectId: string | null;
  busy?: boolean;
  settingsOpen?: boolean;
  settingsAlert?: boolean;
  onNewProject: () => void;
  onSelectProject: (proj: ProjectSummary) => void;
  onRenameProject: (proj: ProjectSummary, newName: string) => Promise<void> | void;
  onDeleteProject: (proj: ProjectSummary) => Promise<void> | void;
  onOpenSettings: () => void;
}

function formatShortDate(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(
    d.getHours()
  ).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const ProjectSidebar: React.FC<ProjectSidebarProps> = ({
  projects,
  activeProjectId,
  busy = false,
  settingsOpen = false,
  settingsAlert = false,
  onNewProject,
  onSelectProject,
  onRenameProject,
  onDeleteProject,
  onOpenSettings,
}) => {
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const committingRef = useRef(false);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfirmDeleteId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmDeleteId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => p.name.toLowerCase().includes(q));
  }, [projects, query]);

  const commitRename = async (proj: ProjectSummary) => {
    if (committingRef.current) return;
    committingRef.current = true;
    const clean = editValue.trim();
    setEditingId(null);
    try {
      if (!clean || clean === proj.name) return;
      await onRenameProject(proj, clean);
    } finally {
      committingRef.current = false;
    }
  };

  return (
    <aside className="flex w-[240px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--bg-sidebar)]">
      <div className="flex flex-col gap-2 border-b border-[var(--border)] p-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={onNewProject}
          className="fc-brand-cta flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-medium"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>新建芯片设计</span>
        </button>
        <div className="relative flex items-center">
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--text-3)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选项目…"
            className="fc-input w-full pl-8"
          />
        </div>
      </div>

      <div className="flex items-center justify-between px-3 py-1.5 text-[11px] font-medium text-[var(--text-3)]">
        <span>本地项目</span>
        <span className="mono">{projects.length}</span>
      </div>

      <div className="fc-scroll flex-1 px-1.5 pb-2">
        {filtered.length === 0 ? (
          <div className="px-3 py-8 text-center text-[12px] text-[var(--text-3)]">
            {projects.length === 0 ? '暂无项目，点击上方按钮或直接对话创建' : '无匹配项目'}
          </div>
        ) : (
          <div className="flex flex-col gap-0.5">
            {filtered.map((proj) => {
              const active = proj.id === activeProjectId;
              const isEditing = editingId === proj.id;
              const isConfirmingDelete = confirmDeleteId === proj.id;

              return (
                <div
                  key={proj.id}
                  role="button"
                  tabIndex={0}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    if (!isEditing && !isConfirmingDelete) onSelectProject(proj);
                  }}
                  onKeyDown={(e) => {
                    if (isEditing || isConfirmingDelete) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectProject(proj);
                    }
                  }}
                  className={`group relative flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 outline-none transition-all focus-visible:ring-1 focus-visible:ring-[var(--accent)] ${
                    active
                      ? 'bg-[var(--surface-active)] text-[var(--text)] shadow-xs'
                      : 'text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                  }`}
                >
                  {active && (
                    <span
                      className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r bg-[var(--accent)]"
                      style={{ boxShadow: '0 0 8px var(--accent-glow)' }}
                    />
                  )}
                  <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--text-3)]" />

                  {isEditing ? (
                    <div
                      className="flex min-w-0 flex-1 items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        autoFocus
                        type="text"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        onBlur={() => void commitRename(proj)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void commitRename(proj);
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        className="fc-input h-6 min-w-0 flex-1 px-1.5 text-[12px]"
                      />
                      <button
                        type="button"
                        aria-label="保存重命名"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => void commitRename(proj)}
                        className="flex h-5 w-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--success)] hover:bg-[var(--surface-hover)]"
                      >
                        <Check className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label="取消重命名"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setEditingId(null)}
                        className="flex h-5 w-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--text-3)] hover:bg-[var(--surface-hover)]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ) : isConfirmingDelete ? (
                    <div
                      className="flex min-w-0 flex-1 items-center justify-between gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span className="truncate text-[11.5px] font-medium text-[var(--danger)]">
                        确认删除？
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={async () => {
                            setConfirmDeleteId(null);
                            await onDeleteProject(proj);
                          }}
                          className="fc-btn fc-btn-danger h-6 px-1.5 text-[11px]"
                        >
                          删除
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="fc-btn fc-btn-ghost h-6 px-1.5 text-[11px]"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12.5px] font-medium">{proj.name}</div>
                        <div className="mono text-[10.5px] text-[var(--text-3)]">
                          {formatShortDate(proj.created_at)}
                        </div>
                      </div>
                      <div
                        className="hidden shrink-0 items-center gap-0.5 group-hover:flex group-focus-within:flex"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          title="重命名"
                          aria-label={`重命名 ${proj.name}`}
                          onClick={() => {
                            setConfirmDeleteId(null);
                            setEditingId(proj.id);
                            setEditValue(proj.name);
                          }}
                          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--text-3)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          title="删除项目"
                          aria-label={`删除 ${proj.name}`}
                          onClick={() => {
                            setEditingId(null);
                            setConfirmDeleteId(proj.id);
                          }}
                          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[var(--text-3)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom-Left Settings Footer (Antigravity / VS Code / Linear style) */}
      <div className="shrink-0 border-t border-[var(--border)] p-2">
        <button
          type="button"
          onClick={onOpenSettings}
          title={settingsAlert ? '设置（有模型或角色配置待处理）' : '设置 (模型 / Agent / 第一性原理 / 引擎)'}
          className={`relative flex h-8 w-full cursor-pointer items-center justify-between rounded-lg border-0 px-2.5 text-[12.5px] font-medium transition-colors ${
            settingsOpen
              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
              : 'bg-transparent text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
          }`}
        >
          <span className="flex items-center gap-2">
            <Settings className={`h-4 w-4 ${settingsOpen ? 'text-[var(--accent-text)]' : 'text-[var(--text-3)]'}`} />
            <span>设置</span>
          </span>
          {settingsAlert && (
            <span className="h-2 w-2 rounded-full bg-[var(--warning)]" />
          )}
        </button>
      </div>
    </aside>
  );
};
