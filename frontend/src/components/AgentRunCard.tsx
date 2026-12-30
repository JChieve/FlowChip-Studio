import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Eye,
  FileSearch,
  History,
  ListChecks,
  Loader2,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Users,
  Waves,
  X,
} from 'lucide-react';
import type { AgentBoard, AgentMessage, AgentTask, RunStatus } from '../types';
import {
  formatLocalDateTime,
  formatLocalTime,
  formatTaskDuration,
  getAgentRoleLabel,
  getTaskShortStateLabel,
  getTaskStateLabel,
  isMainArbitrationTask,
  summarizeAgentBoard,
} from '../utils/agentBoardState';
import { formatTokenCount } from '../utils/modelSelection';
import { fetchRunRevisions, type RunRevisionSummary } from '../api';

export interface AgentRunCardProps {
  runId: string;
  board: AgentBoard | null;
  loading?: boolean;
  error?: string | null;
  loaded?: boolean;
  isLive?: boolean;
  runStatus?: RunStatus;
  hasEngineeringPhase?: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onRetryLoad?: () => void;
  onCheckoutRevision?: (runId: string, rev: number) => void;
}

type DetailPanel = 'none' | 'messages' | 'details' | 'revisions';

function useIsMobileViewport(breakpoint = 768): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= breakpoint : false
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(`(max-width: ${breakpoint}px)`);
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [breakpoint]);

  return isMobile;
}

function renderRoleIcon(role: string) {
  switch (role) {
    case 'main':
      return <Bot className="h-3.5 w-3.5" aria-hidden="true" />;
    case 'cad':
      return <Cpu className="h-3.5 w-3.5" aria-hidden="true" />;
    case 'cad_vision':
    case 'comsol_vision':
      return <Eye className="h-3.5 w-3.5" aria-hidden="true" />;
    case 'simulation':
      return <Waves className="h-3.5 w-3.5" aria-hidden="true" />;
    case 'review':
      return <FileSearch className="h-3.5 w-3.5" aria-hidden="true" />;
    case 'analysis':
      return <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />;
    case 'principle_distiller':
      return <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />;
    default:
      return <Users className="h-3.5 w-3.5" aria-hidden="true" />;
  }
}

function renderStateIcon(task: AgentTask) {
  if (task.state === 'running') {
    return <Loader2 className="fc-spin h-3.5 w-3.5" aria-hidden="true" />;
  }
  if (task.state === 'completed') {
    return <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />;
  }
  if (task.state === 'rework') {
    return <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />;
  }
  if (task.state === 'needs_input') {
    return <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />;
  }
  if (task.state === 'failed') {
    return <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />;
  }
  return <Square className="h-3 w-3 fill-current" aria-hidden="true" />;
}

const MessageList: React.FC<{ messages: AgentMessage[] }> = ({ messages }) => {
  if (messages.length === 0) {
    return <div className="agent-subpanel-empty">暂无执行消息</div>;
  }
  return (
    <div className="agent-msg-list">
      {messages.map((msg) => {
        const timeStr = formatLocalTime(msg.created_at);
        return (
          <div key={msg.id} className="agent-msg-item">
            <div className="agent-msg-head">
              <span className="agent-msg-route">
                <strong>{getAgentRoleLabel(msg.sender)}</strong>
                <ArrowRight className="h-3 w-3 text-[var(--text-3)]" aria-hidden="true" />
                <strong>{getAgentRoleLabel(msg.recipient)}</strong>
              </span>
              {timeStr && <span className="agent-msg-time mono">{timeStr}</span>}
            </div>
            <div className="agent-msg-body">{msg.body}</div>
          </div>
        );
      })}
    </div>
  );
};

const TaskDetailsPanel: React.FC<{ board: AgentBoard }> = ({ board }) => {
  return (
    <div className="agent-details-stack">
      <div className="agent-details-section">
        <div className="agent-details-heading">任务执行详情</div>
        {board.tasks.length === 0 ? (
          <div className="agent-subpanel-empty">暂无任务记录</div>
        ) : (
          <div className="agent-details-list">
            {board.tasks.map((task) => {
              const startText = formatLocalDateTime(task.created_at);
              const endText = formatLocalDateTime(task.finished_at);
              const durText = formatTaskDuration(task.created_at, task.finished_at);
              return (
                <div key={task.id} className="agent-detail-card">
                  <div className="agent-detail-card-head">
                    <span className="agent-detail-role">
                      {renderRoleIcon(task.role)}
                      <strong>{getAgentRoleLabel(task.role)}</strong>
                      {task.attempt > 1 && (
                        <span className="agent-attempt-pill">第 {task.attempt} 次尝试</span>
                      )}
                    </span>
                    <span className={`agent-state-chip state-${task.state}`}>
                      {renderStateIcon(task)}
                      <span>
                        {getTaskStateLabel(task, {
                          isArbitration: isMainArbitrationTask(board.tasks, task),
                        })}
                      </span>
                    </span>
                  </div>
                  <div className="agent-detail-meta-grid">
                    <div>
                      <span className="agent-detail-k">开始时间</span>
                      <span className="agent-detail-v mono">{startText}</span>
                    </div>
                    <div>
                      <span className="agent-detail-k">结束时间</span>
                      <span className="agent-detail-v mono">{endText}</span>
                    </div>
                    <div>
                      <span className="agent-detail-k">总耗时</span>
                      <span className="agent-detail-v mono">{durText}</span>
                    </div>
                    <div>
                      <span className="agent-detail-k">尝试次数</span>
                      <span className="agent-detail-v mono">{task.attempt > 0 ? task.attempt : ''}</span>
                    </div>
                  </div>
                  {task.skills.length > 0 && (
                    <div className="agent-detail-skills">
                      <span className="agent-detail-k">已加载技能</span>
                      <div className="agent-skill-tags">
                        {task.skills.map((skill) => (
                          <span key={skill} className="agent-skill-tag mono">
                            {skill}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {board.messages.length > 0 && (
        <div className="agent-details-section">
          <div className="agent-details-heading">本轮执行消息 ({board.messages.length})</div>
          <MessageList messages={board.messages} />
        </div>
      )}
    </div>
  );
};

export const AgentRunCard: React.FC<AgentRunCardProps> = ({
  runId,
  board,
  loading = false,
  error = null,
  loaded = false,
  isLive = false,
  runStatus,
  hasEngineeringPhase = false,
  expanded,
  onToggleExpand,
  onRetryLoad,
  onCheckoutRevision,
}) => {
  const [activePanel, setActivePanel] = useState<DetailPanel>('none');
  const [revisions, setRevisions] = useState<RunRevisionSummary[] | null>(null);
  const [revisionsLoading, setRevisionsLoading] = useState(false);
  const runIdRef = useRef(runId);
  runIdRef.current = runId;
  const isMobile = useIsMobileViewport();

  // Reset panel & cached revision list whenever runId changes
  useEffect(() => {
    setActivePanel('none');
    setRevisions(null);
    setRevisionsLoading(false);
  }, [runId]);

  // Close mobile drawer on Escape
  useEffect(() => {
    if (!isMobile || activePanel === 'none') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setActivePanel('none');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isMobile, activePanel]);

  const summary = useMemo(
    () => (board ? summarizeAgentBoard(board, runStatus, { hasEngineeringPhase }) : null),
    [board, runStatus, hasEngineeringPhase]
  );

  // Historical run not yet loaded: render compact on-demand trigger button.
  if (!isLive && !loaded && !board && !loading && !error) {
    return (
      <div className="agent-history-trigger-wrap">
        <button
          type="button"
          className="agent-history-trigger"
          aria-expanded={false}
          onClick={onToggleExpand}
        >
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          <Users className="h-3.5 w-3.5" aria-hidden="true" />
          <span>查看执行记录</span>
        </button>
      </div>
    );
  }

  // Empty board: do not render placeholder roles.
  const hasTasks = Boolean(board && board.tasks.length > 0);
  const hasMessages = Boolean(board && board.messages.length > 0);
  if (!loading && !error && loaded && !hasTasks && !hasMessages) {
    return null;
  }

  // While live run is still queued with no tasks yet and no error, wait until first task appears.
  if (isLive && !hasTasks && !hasMessages && !error) {
    return null;
  }

  // Error without any cached board data: show non-blocking inline error + retry.
  if (!board && error) {
    return (
      <div className="agent-run-card agent-run-card-error" data-run-id={runId}>
        <div className="agent-card-error-row">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
          <span className="truncate">执行详情加载失败：{error}</span>
          {onRetryLoad && (
            <button type="button" className="agent-inline-retry" onClick={onRetryLoad}>
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              <span>重试</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  // Historical loading state before first snapshot returns
  if (!board && loading) {
    return (
      <div className="agent-run-card" data-run-id={runId}>
        <div className="agent-card-loading-row">
          <Loader2 className="fc-spin h-3.5 w-3.5" aria-hidden="true" />
          <span>正在加载执行记录…</span>
        </div>
      </div>
    );
  }

  if (!board || !summary) return null;
  const usage = board.tasks.map(t => t.metrics).filter(m => !!m)
    .sort((a, b) => b.steps - a.steps || (b.total_used ?? b.used) - (a.total_used ?? a.used) || b.used - a.used)[0];

  const togglePanel = (panel: DetailPanel) => {
    setActivePanel((prev) => (prev === panel ? 'none' : panel));
  };

  const renderSummaryIcon = () => {
    if (summary.tone === 'running') {
      return <Loader2 className="fc-spin h-3.5 w-3.5 text-[var(--accent-text)]" aria-hidden="true" />;
    }
    if (summary.tone === 'error') {
      return <AlertCircle className="h-3.5 w-3.5 text-[var(--danger)]" aria-hidden="true" />;
    }
    if (summary.tone === 'warning') {
      return <AlertTriangle className="h-3.5 w-3.5 text-[var(--warning)]" aria-hidden="true" />;
    }
    if (summary.tone === 'cancelled') {
      return <Square className="h-3 w-3 fill-current text-[var(--text-3)]" aria-hidden="true" />;
    }
    return <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />;
  };

  return (
    <div
      className={`agent-run-card tone-${summary.tone} ${expanded ? 'is-expanded' : ''}`}
      data-run-id={runId}
    >
      <button
        type="button"
        className="agent-card-header"
        aria-expanded={expanded}
        onClick={onToggleExpand}
      >
        <span className="agent-card-chevron" aria-hidden="true">
          {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </span>
        <span className={`agent-mode-pill mode-${board.mode}`}>{summary.modeLabel}</span>
        <span className="agent-card-sep" aria-hidden="true">·</span>
        <span className="agent-card-status-icon">{renderSummaryIcon()}</span>
        <span className="agent-card-headline" aria-live="polite">
          {summary.headline}
        </span>
        <span className="agent-card-meta-right">
          {loading && <Loader2 className="fc-spin h-3 w-3 text-[var(--text-3)]" aria-hidden="true" />}
          {board.messages.length > 0 && (
            <span className="agent-meta-pill" title={`${board.messages.length} 条执行消息`}>
              <MessageSquareText className="h-3 w-3" aria-hidden="true" />
              <span>{board.messages.length}</span>
            </span>
          )}
        </span>
      </button>

      {expanded && (
        <div className="agent-card-body">
          {error && (
            <div className="agent-card-error-row">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
              <span className="truncate">同步执行记录失败：{error}</span>
              {onRetryLoad && (
                <button type="button" className="agent-inline-retry" onClick={onRetryLoad}>
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>重试</span>
                </button>
              )}
            </div>
          )}

          {usage && (() => {
            const inputTok = usage.input_used ?? 0;
            const outputTok = usage.used ?? 0;
            const totalTok = usage.total_used ?? (inputTok + outputTok);
            const highUsageWarn = totalTok >= 150_000;
            return (
              <div className="px-2 py-1 text-[11px] text-[var(--text-2)] tabular-nums">
                <div className="flex flex-wrap justify-between gap-1">
                  <span>模型调用 {usage.steps} / {usage.max_steps}</span>
                  <span title="本轮所有 Agent 累计消耗的输入与输出 Token 总量">
                    {inputTok > 0 ? (
                      <>
                        累计 <strong>{formatTokenCount(totalTok)}</strong> Tokens（入 {formatTokenCount(inputTok)} · 出 {formatTokenCount(outputTok)}）
                      </>
                    ) : (
                      <>
                        任务累计输出 {outputTok.toLocaleString()}{usage.budget > 0 ? ' / ' + usage.budget.toLocaleString() : ''} Tokens{usage.budget === 0 && '（不限累计）'}
                      </>
                    )}
                  </span>
                </div>
                {usage.budget > 0 && (
                  <progress
                    aria-label="本轮输出额度使用量"
                    className="w-full h-1 accent-[var(--accent)]"
                    value={usage.used}
                    max={usage.budget}
                  />
                )}
                {highUsageWarn && (
                  <div className="mt-1.5 flex items-center gap-1.5 rounded border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-2 py-1 text-[11px] text-[var(--warning)]">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      本轮累计已消耗 {formatTokenCount(totalTok)} Tokens，建议确认是否需要继续迭代；画草图阶段可切换「关闭/低思考」与轻量模型以节省额度。
                    </span>
                  </div>
                )}
              </div>
            );
          })()}
          {board.tasks.length > 0 && (
            <ul className="agent-task-list" aria-label="执行任务列表">
              {board.tasks.map((task) => {
                const durText = formatTaskDuration(task.created_at, task.finished_at);
                return (
                  <li key={task.id} className={`agent-task-row state-${task.state}`}>
                    <span className="agent-task-role">
                      <span className="agent-task-role-icon">{renderRoleIcon(task.role)}</span>
                      <span className="agent-task-role-name">{getAgentRoleLabel(task.role)}
                        {!!task.metrics?.revision && <small> · 修订 #{task.metrics.revision}</small>}
                        {task.note && <small className="block text-[var(--text-2)] whitespace-normal">{task.note}</small>}
                      </span>
                    </span>

                    <span className="agent-task-status">
                      <span className={`agent-state-chip state-${task.state}`}>
                        {renderStateIcon(task)}
                        <span>
                          {getTaskShortStateLabel(task, {
                            isArbitration: isMainArbitrationTask(board.tasks, task),
                          })}
                        </span>
                      </span>
                      {task.attempt > 1 && (
                        <span className="agent-attempt-pill">第 {task.attempt} 次</span>
                      )}
                      {task.skills.length > 0 && (
                        <span className="agent-task-skills-inline" title={`技能: ${task.skills.join(', ')}`}>
                          {task.skills.slice(0, 2).map((s) => (
                            <span key={s} className="agent-skill-tag mono">
                              {s}
                            </span>
                          ))}
                          {task.skills.length > 2 && (
                            <span className="agent-skill-tag mono">+{task.skills.length - 2}</span>
                          )}
                        </span>
                      )}
                      {durText && (
                        <span className="agent-task-dur mono" title="任务耗时">
                          <Clock className="h-3 w-3" aria-hidden="true" />
                          {durText}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="agent-card-actions">
            {board.messages.length > 0 && (
              <button
                type="button"
                className={`agent-action-btn ${activePanel === 'messages' ? 'active' : ''}`}
                aria-expanded={activePanel === 'messages'}
                onClick={() => togglePanel('messages')}
              >
                <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
                <span>执行消息 ({board.messages.length})</span>
              </button>
            )}
            <button
              type="button"
              className={`agent-action-btn ${activePanel === 'details' ? 'active' : ''}`}
              aria-expanded={activePanel === 'details'}
              onClick={() => togglePanel('details')}
            >
              <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
              <span>任务详情</span>
            </button>
            {onCheckoutRevision &&
              board.tasks.some((t) => (t.metrics?.revision ?? 0) >= 2) && (
                <button
                  type="button"
                  className={`agent-action-btn ${activePanel === 'revisions' ? 'active' : ''}`}
                  aria-expanded={activePanel === 'revisions'}
                  onClick={() => {
                    const next = activePanel === 'revisions' ? 'none' : 'revisions';
                    setActivePanel(next);
                    if (next === 'revisions') {
                      const targetRunId = runId;
                      setRevisionsLoading(true);
                      void fetchRunRevisions(targetRunId)
                        .then((res) => {
                          if (runIdRef.current === targetRunId) setRevisions(res.revisions || []);
                        })
                        .catch(() => {
                          if (runIdRef.current === targetRunId) setRevisions([]);
                        })
                        .finally(() => {
                          if (runIdRef.current === targetRunId) setRevisionsLoading(false);
                        });
                    }
                  }}
                >
                  <History className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>修订快照</span>
                </button>
              )}
          </div>

          {!isMobile && activePanel === 'messages' && (
            <div className="agent-inline-panel">
              <MessageList messages={board.messages} />
            </div>
          )}

          {!isMobile && activePanel === 'details' && (
            <div className="agent-inline-panel">
              <TaskDetailsPanel board={board} />
            </div>
          )}

          {!isMobile && activePanel === 'revisions' && (
            <div className="agent-inline-panel">
              {revisionsLoading ? (
                <div className="px-2 py-2 text-[11.5px] text-[var(--text-3)]">正在加载修订快照…</div>
              ) : !revisions || revisions.length === 0 ? (
                <div className="px-2 py-2 text-[11.5px] text-[var(--text-3)]">暂无可回滚的草稿修订快照</div>
              ) : (
                <div className="flex flex-col gap-1.5 p-1">
                  {revisions.map((item) => (
                    <div
                      key={item.revision}
                      className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11.5px]"
                    >
                      <div className="min-w-0">
                        <span className="mono font-semibold text-[var(--text)]">修订 #{item.revision}</span>
                        <span className="ml-2 text-[11px] text-[var(--text-3)]">
                          {item.lines} 行{item.channel_height ? ` · H=${item.channel_height} μm` : ''}
                        </span>
                        {item.summary && (
                          <div className="truncate text-[11px] text-[var(--text-2)]">{item.summary}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => onCheckoutRevision?.(runId, item.revision)}
                        className="fc-btn fc-btn-secondary h-6 shrink-0 px-2 text-[11px]"
                      >
                        切换预览
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {isMobile && activePanel !== 'none' && (
        <div
          className="agent-drawer-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setActivePanel('none');
          }}
        >
          <div
            className="agent-drawer-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={activePanel === 'messages' ? '执行消息' : activePanel === 'revisions' ? '修订快照' : '任务详情'}
          >
            <div className="agent-drawer-head">
              <div className="agent-drawer-title">
                <span className={`agent-mode-pill mode-${board.mode}`}>{summary.modeLabel}</span>
                <strong>{activePanel === 'messages' ? '执行消息' : activePanel === 'revisions' ? '修订快照' : '任务详情'}</strong>
              </div>
              <button
                type="button"
                className="fc-btn fc-btn-ghost h-7 w-7 p-0"
                onClick={() => setActivePanel('none')}
                aria-label="关闭详情抽屉"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="agent-drawer-body fc-scroll">
              {activePanel === 'messages' ? (
                <MessageList messages={board.messages} />
              ) : activePanel === 'revisions' ? (
                revisionsLoading ? (
                  <div className="px-2 py-2 text-[11.5px] text-[var(--text-3)]">正在加载修订快照…</div>
                ) : !revisions || revisions.length === 0 ? (
                  <div className="px-2 py-2 text-[11.5px] text-[var(--text-3)]">暂无可回滚的草稿修订快照</div>
                ) : (
                  <div className="flex flex-col gap-1.5 p-1">
                    {revisions.map((item) => (
                      <div
                        key={item.revision}
                        className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11.5px]"
                      >
                        <div className="min-w-0">
                          <span className="mono font-semibold text-[var(--text)]">修订 #{item.revision}</span>
                          <span className="ml-2 text-[11px] text-[var(--text-3)]">
                            {item.lines} 行{item.channel_height ? ` · H=${item.channel_height} μm` : ''}
                          </span>
                          {item.summary && (
                            <div className="truncate text-[11px] text-[var(--text-2)]">{item.summary}</div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            onCheckoutRevision?.(runId, item.revision);
                            setActivePanel('none');
                          }}
                          className="fc-btn fc-btn-secondary h-6 shrink-0 px-2 text-[11px]"
                        >
                          切换预览
                        </button>
                      </div>
                    ))}
                  </div>
                )
              ) : (
                <TaskDetailsPanel board={board} />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
