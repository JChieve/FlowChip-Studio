import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Box,
  Check,
  CheckCircle2,
  Eye,
  Loader2,
  Pause,
  Play,
  Workflow,
  ShieldCheck,
  Sliders,
  Sparkles,
  Square,
  Waves,
} from 'lucide-react';
import type {
  AgentModels,
  AgentRole,
  Design,
  ModelConfigPublic,
  ReasoningDepth,
  RunSnapshot,
  RunStatus,
  ScriptParamDef,
  SimulationJobResponse,
  SimulationMetrics,
  ToolProgressItem,
} from '../../types';
import type { AgentBoardEntry } from '../../hooks/useAgentBoard';
import { ClarificationCard, parseClarification } from '../../ClarificationCard';
import { AgentRunCard } from '../AgentRunCard';
import { AgentTraceDialog } from '../AgentTraceDialog';
import { MarkdownMessage } from '../MarkdownMessage';
import { ModelPicker } from './ModelPicker';
import { WelcomeHero } from './WelcomeHero';
import { designToParamRows } from '../../utils/designHelpers';
import type { StandardChipTemplate } from '../../presets/standardChips';

export interface ProjectRunItem {
  id: string;
  message: string;
  answer: string | null;
  status: string;
  version_id?: string | null;
  created_at: string;
}

export interface ChatWorkbenchProps {
  projectId: string | null;
  projectRuns: ProjectRunItem[];
  liveRun: RunSnapshot | null;
  liveRunDesign: Design | null;
  liveParamDefs?: ScriptParamDef[] | null;
  liveJob: SimulationJobResponse | null;
  liveTools: ToolProgressItem[];
  liveUserMessage: string;
  formDesign: Design;
  actionBusy: boolean;
  cancelling: boolean;
  simConverged: boolean;
  liveMetrics?: SimulationMetrics;
  draftText: string;
  onDraftChange: (text: string) => void;
  onSendPrompt: (text: string) => Promise<boolean | void> | boolean | void;
  onCancelRun: () => Promise<void> | void;
  onSignalRun?: (kind: 'steer' | 'pause' | 'resume', message?: string) => Promise<void> | void;
  onCheckoutRevision?: (runId: string, rev: number) => void;
  onLiveDecision: (decision: 'approve' | 'reject') => void;
  onEditParams: () => void;
  modelConfigs: ModelConfigPublic[];
  selectedModelConfigId: string | null;
  onSelectModelConfig: (id: string | null) => void;
  reasoningDepth: ReasoningDepth;
  onSelectReasoningDepth: (depth: ReasoningDepth) => void;
  onOpenModelSettings: () => void;
  supportsMultiAgent: boolean;
  agentModels: AgentModels;
  invalidAgentRoles: AgentRole[];
  onOpenRoleSettings: () => void;
  capabilitiesError: string | null;
  onRetryCapabilities: () => void;
  sseNotice?: { tone: 'reconnecting' | 'error'; message: string } | null;
  loadedTemplate?: StandardChipTemplate | null;
  onSubmitTemplateDesign?: () => void;
  getAgentBoardEntry: (runId: string) => AgentBoardEntry | null;
  onLoadAgentBoard: (runId: string, opts?: { force?: boolean; runStatus?: RunStatus }) => void;
}

export const ChatWorkbench: React.FC<ChatWorkbenchProps> = ({
  projectId,
  projectRuns,
  liveRun,
  liveRunDesign,
  liveParamDefs,
  liveJob,
  liveTools,
  liveUserMessage,
  formDesign,
  actionBusy,
  cancelling,
  simConverged,
  liveMetrics,
  draftText,
  onDraftChange,
  onSendPrompt,
  onCancelRun,
  onSignalRun,
  onCheckoutRevision,
  onLiveDecision,
  onEditParams,
  modelConfigs,
  selectedModelConfigId,
  onSelectModelConfig,
  reasoningDepth,
  onSelectReasoningDepth,
  onOpenModelSettings,
  supportsMultiAgent,
  agentModels,
  invalidAgentRoles,
  onOpenRoleSettings,
  capabilitiesError,
  onRetryCapabilities,
  sseNotice,
  loadedTemplate = null,
  onSubmitTemplateDesign,
  getAgentBoardEntry,
  onLoadAgentBoard,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isNearBottomRef = useRef(true);
  const lastAutoScrollRunIdRef = useRef<string | null>(null);

  const [showAllHistory, setShowAllHistory] = useState(false);
  const [visionNudgeDismissed, setVisionNudgeDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('fc_vision_nudge_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [liveExpandedByRunId, setLiveExpandedByRunId] = useState<Record<string, boolean>>({});
  const [historyExpandedByRunId, setHistoryExpandedByRunId] = useState<Record<string, boolean>>({});
  const prevLiveStatusRef = useRef<{ runId: string | null; status: RunStatus | null }>({
    runId: null,
    status: null,
  });

  useEffect(() => {
    setHistoryExpandedByRunId({});
    setShowAllHistory(false);
    isNearBottomRef.current = true;
  }, [projectId]);

  useEffect(() => {
    const runId = liveRun?.id ?? null;
    const status = liveRun?.status ?? null;
    const prev = prevLiveStatusRef.current;
    if (
      runId &&
      status === 'awaiting_confirmation' &&
      (prev.runId !== runId || prev.status !== 'awaiting_confirmation')
    ) {
      setLiveExpandedByRunId((map) => ({ ...map, [runId]: false }));
    }
    prevLiveStatusRef.current = { runId, status };
  }, [liveRun?.id, liveRun?.status]);

  const isRunning = Boolean(
    actionBusy ||
      (liveRun &&
        (liveRun.status === 'queued' ||
          liveRun.status === 'parsing' ||
          liveRun.status === 'engineering'))
  );

  const canCancel = Boolean(
    liveRun &&
      !cancelling &&
      (liveRun.status === 'queued' ||
        liveRun.status === 'parsing' ||
        liveRun.status === 'engineering')
  );

  const isLiveRunExpanded = useCallback(
    (runId: string) => {
      if (Object.prototype.hasOwnProperty.call(liveExpandedByRunId, runId)) {
        return Boolean(liveExpandedByRunId[runId]);
      }
      return Boolean(
        liveRun &&
          liveRun.id === runId &&
          (liveRun.status === 'queued' || liveRun.status === 'parsing')
      );
    },
    [liveExpandedByRunId, liveRun]
  );

  const toggleLiveRunExpanded = useCallback(
    (runId: string) => {
      setLiveExpandedByRunId((prev) => {
        const cur = Object.prototype.hasOwnProperty.call(prev, runId)
          ? Boolean(prev[runId])
          : Boolean(
              liveRun &&
                liveRun.id === runId &&
                (liveRun.status === 'queued' || liveRun.status === 'parsing')
            );
        return { ...prev, [runId]: !cur };
      });
    },
    [liveRun]
  );

  const toggleHistoryExpanded = useCallback(
    (runId: string, runStatus?: RunStatus) => {
      const next = !historyExpandedByRunId[runId];
      setHistoryExpandedByRunId((prev) => ({ ...prev, [runId]: next }));
      if (next) {
        onLoadAgentBoard(runId, { force: false, runStatus });
      }
    },
    [historyExpandedByRunId, onLoadAgentBoard]
  );

  // Auto-resize composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draftText]);

  // Build ordered timeline (historical runs + active liveRun)
  const { timeline, hiddenHistoryCount } = useMemo(() => {
    const allHistory = projectRuns.filter((r) => !liveRun || r.id !== liveRun.id);
    const limit = showAllHistory ? allHistory.length : 12;
    const visible = allHistory.slice(0, limit).reverse();
    return {
      timeline: visible,
      hiddenHistoryCount: Math.max(0, allHistory.length - visible.length),
    };
  }, [projectRuns, liveRun, showAllHistory]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  // Auto-scroll to bottom on new activity only when user is near bottom or a new live run starts
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const isNewLiveRun = Boolean(liveRun?.id && liveRun.id !== lastAutoScrollRunIdRef.current);
    if (liveRun?.id) {
      lastAutoScrollRunIdRef.current = liveRun.id;
    }
    if (isNewLiveRun || isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [timeline.length, liveRun?.id, liveRun?.status, liveRun?.answer, liveTools.length, liveJob?.state]);

  const activeUserText = useMemo(() => {
    if (!liveRun) return liveUserMessage;
    return (
      projectRuns.find((r) => r.id === liveRun.id)?.message ||
      liveUserMessage ||
      '参数化建模请求'
    );
  }, [liveRun, projectRuns, liveUserMessage]);

  const parsedLiveReply = useMemo(() => {
    if (!liveRun) return { cleanText: '', questions: null };
    const raw =
      liveRun.answer ||
      (liveRun.status === 'queued' || liveRun.status === 'parsing'
        ? liveRun.agentProgress || '正在分析设计需求并校验微流控约束…'
        : liveRun.status === 'cancelled'
        ? '已停止当前任务。'
        : liveRun.status === 'rejected'
        ? '该方案已拒绝，可修改需求后重新发送。'
        : liveRun.pending
        ? '已生成候选设计参数，请核对后确认：'
        : '正在同步状态…');
    return parseClarification(raw);
  }, [liveRun]);

  const [traceRun, setTraceRun] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  useEffect(() => setTraceRun(null), [projectId]);
  useEffect(() => {
    if (!isRunning) setPaused(false);
  }, [isRunning, liveRun?.id]);
  const canHotSteer = Boolean(isRunning && liveRun?.status === 'parsing' && onSignalRun);
  const handleSubmit = () => {
    const clean = draftText.trim();
    if (!clean) return;
    if (canHotSteer) {
      onDraftChange('');
      setPaused(false);
      void onSignalRun!('steer', clean);
      return;
    }
    if (isRunning) return;
    onDraftChange('');
    void onSendPrompt(clean);
  };

  const isEmpty =
    timeline.length === 0 && !liveRun && !(liveUserMessage && actionBusy) && !loadedTemplate;
  const cardDesign = liveRun?.pending?.parameters || liveRunDesign || formDesign;
  const isCancelled = Boolean(
    liveRun && (liveRun.status === 'cancelled' || liveRun.error === 'USER_CANCELLED')
  );
  const isJobFailed = Boolean(
    liveRun && ((liveRun.error && !isCancelled) || liveJob?.state === 'failed')
  );

  return (
    <section className="flex min-w-0 flex-1 flex-col bg-[var(--bg)]">
      {traceRun && <AgentTraceDialog key={traceRun} runId={traceRun} onClose={() => setTraceRun(null)} />}
      {supportsMultiAgent && liveRun && (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2 text-xs">
          <span className="truncate text-[var(--text-2)]">{isRunning && liveRun.agentProgress || '当前任务'}</span>
          <button type="button" className="fc-btn fc-btn-secondary shrink-0 h-7 px-2.5 text-xs"
            onClick={() => setTraceRun(liveRun.id)}>
            <Workflow size={14} /> Agent 执行流程
          </button>
        </div>
      )}
      {/* Message Stream */}
      <div ref={scrollRef} onScroll={handleScroll} className="fc-scroll flex-1 px-4 py-4">
        {isEmpty ? (
          <WelcomeHero
            disabled={isRunning}
            onSelectPrompt={(prompt) => void onSendPrompt(prompt)}
          />
        ) : (
          <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5">
            {/* Loaded Template Opening Assistant Inquiry */}
            {loadedTemplate && (
              <div className="flex flex-col gap-2.5 pl-1">
                <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--surface)] p-3.5 shadow-[var(--shadow-sm)]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)]">
                        <Sparkles className="h-3.5 w-3.5" />
                      </span>
                      <span className="text-[12.5px] font-semibold text-[var(--text)]">
                        已新建对话并载入模板：{loadedTemplate.name}
                      </span>
                    </div>
                    <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--accent-text)]">
                      {loadedTemplate.tag}
                    </span>
                  </div>

                  <p className="mt-2 mb-0 text-[12.5px] leading-relaxed text-[var(--text-2)]">
                    {loadedTemplate.desc}。右侧已同步展示 2D/3D 预览，
                    <strong className="font-medium text-[var(--text)]">
                      请说明基于该模板的修改需求：
                    </strong>
                    （可直接输入尺寸、通道数量、圆角半径或层流仿真条件）
                  </p>

                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {loadedTemplate.specs.map((spec) => (
                      <span
                        key={spec}
                        className="mono rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-2)]"
                      >
                        {spec}
                      </span>
                    ))}
                  </div>

                  {timeline.length === 0 && !liveRun && !(liveUserMessage && actionBusy) && (
                    <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--border)] pt-2.5">
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => {
                          onDraftChange('在当前模板基础上，将通道高度调整为 100 μm，并');
                          textareaRef.current?.focus();
                        }}
                        className="fc-btn fc-btn-secondary h-7 px-2.5 text-[11.5px]"
                      >
                        修改通道尺寸…
                      </button>
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() =>
                          void onSendPrompt('在当前模板基础上，给通道交汇处和腔室四角加上平滑圆角过渡，其余尺寸不变。')
                        }
                        className="fc-btn fc-btn-secondary h-7 px-2.5 text-[11.5px]"
                      >
                        添加平滑圆角过渡
                      </button>
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() =>
                          void onSendPrompt('保持当前模板几何不变，配置常温水 2D 层流仿真，每个入口流量设为 10 μL/min，出口常压。')
                        }
                        className="fc-btn fc-btn-secondary h-7 px-2.5 text-[11.5px]"
                      >
                        配置常温水层流仿真
                      </button>
                      {onSubmitTemplateDesign && (
                        <button
                          type="button"
                          disabled={isRunning}
                          onClick={onSubmitTemplateDesign}
                          className="fc-btn fc-btn-primary h-7 px-2.5 text-[11.5px]"
                        >
                          暂不修改，直接生成 CAD
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Historical Runs */}
            {hiddenHistoryCount > 0 && (
              <div className="flex justify-center">
                <button
                  type="button"
                  onClick={() => setShowAllHistory(true)}
                  className="fc-btn fc-btn-secondary h-7 px-3 text-[11.5px]"
                >
                  显示更早的 {hiddenHistoryCount} 条历史记录
                </button>
              </div>
            )}
            {timeline.map((run) => {
              const isManual =
                run.message.startsWith('参数化建模') ||
                run.message.startsWith('手动提交设计参数') ||
                run.message.startsWith('COMSOL ');
              const boardEntry = supportsMultiAgent ? getAgentBoardEntry(run.id) : null;
              const cleanAnswer = run.answer ? parseClarification(run.answer).cleanText : null;
              const fallbackStatusText = !cleanAnswer
                ? run.status === 'cancelled'
                  ? '已停止当前任务。'
                  : run.status === 'rejected'
                  ? '该参数方案已拒绝。'
                  : run.status === 'failed'
                  ? '该轮任务执行异常结束，可展开协作记录查看详情。'
                  : run.status === 'awaiting_confirmation'
                  ? '该轮参数方案未确认。'
                  : null
                : null;
              const showHistoryCard =
                supportsMultiAgent && (!isManual || (boardEntry?.board?.tasks.length ?? 0) > 0);

              return (
                <div key={run.id} className="flex flex-col gap-2.5">
                  <div className="flex justify-end">
                    <div className="selectable max-w-[85%] rounded-xl rounded-br-sm border border-[var(--border-strong)] bg-[var(--surface-2)] px-3.5 py-2 text-[13px] leading-relaxed text-[var(--text)]">
                      {run.message}
                    </div>
                  </div>
                  {(showHistoryCard || cleanAnswer || fallbackStatusText) && (
                    <div className="flex flex-col gap-1.5 pl-1">
                      {showHistoryCard && (
                        <button type="button" className="fc-btn fc-btn-ghost self-start text-xs"
                          onClick={() => setTraceRun(run.id)}>
                          <Workflow size={14} /> 查看执行流程
                        </button>
                      )}
                      {showHistoryCard && (
                        <AgentRunCard
                          runId={run.id}
                          board={boardEntry?.board ?? null}
                          loading={Boolean(boardEntry?.loading)}
                          error={boardEntry?.error ?? null}
                          loaded={Boolean(boardEntry?.loaded)}
                          isLive={false}
                          runStatus={run.status as RunStatus}
                          hasEngineeringPhase={Boolean(run.version_id)}
                          expanded={Boolean(historyExpandedByRunId[run.id])}
                          onToggleExpand={() =>
                            toggleHistoryExpanded(run.id, run.status as RunStatus)
                          }
                          onRetryLoad={() =>
                            onLoadAgentBoard(run.id, {
                              force: true,
                              runStatus: run.status as RunStatus,
                            })
                          }
                          onCheckoutRevision={onCheckoutRevision}
                        />
                      )}
                      {cleanAnswer ? (
                        <MarkdownMessage content={cleanAnswer} className="md-prose" />
                      ) : fallbackStatusText ? (
                        <div className="text-[12px] text-[var(--text-3)]">{fallbackStatusText}</div>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Pending optimistic send before snapshot arrives */}
            {!liveRun && liveUserMessage && actionBusy && (
              <div className="flex flex-col gap-2.5">
                <div className="flex justify-end">
                  <div className="selectable max-w-[85%] rounded-xl rounded-br-sm border border-[var(--border-strong)] bg-[var(--surface-2)] px-3.5 py-2 text-[13px] text-[var(--text)]">
                    {liveUserMessage}
                  </div>
                </div>
                <div className="flex items-center gap-2 pl-1 text-[12.5px] text-[var(--text-2)]">
                  <Loader2 className="fc-spin h-3.5 w-3.5 text-[var(--accent-text)]" />
                  <span>正在创建运行并调度 Agent…</span>
                </div>
              </div>
            )}

            {/* Active Live Run */}
            {liveRun && (
              <div className="flex flex-col gap-2.5">
                <div className="flex justify-end">
                  <div className="selectable max-w-[85%] rounded-xl rounded-br-sm border border-[var(--border-strong)] bg-[var(--surface-2)] px-3.5 py-2 text-[13px] leading-relaxed text-[var(--text)]">
                    {activeUserText}
                  </div>
                </div>

                <div className="flex flex-col gap-2.5 pl-1">
                  {supportsMultiAgent && (
                    <AgentRunCard
                      key={liveRun.id}
                      runId={liveRun.id}
                      board={getAgentBoardEntry(liveRun.id)?.board ?? null}
                      loading={Boolean(getAgentBoardEntry(liveRun.id)?.loading)}
                      error={getAgentBoardEntry(liveRun.id)?.error ?? null}
                      loaded={Boolean(getAgentBoardEntry(liveRun.id)?.loaded)}
                      isLive
                      runStatus={liveRun.status}
                      hasEngineeringPhase={Boolean(liveRun.version_id)}
                      expanded={isLiveRunExpanded(liveRun.id)}
                      onToggleExpand={() => toggleLiveRunExpanded(liveRun.id)}
                      onRetryLoad={() =>
                        onLoadAgentBoard(liveRun.id, {
                          force: true,
                          runStatus: liveRun.status,
                        })
                      }
                      onCheckoutRevision={onCheckoutRevision}
                    />
                  )}

                  {parsedLiveReply.cleanText && (
                    <MarkdownMessage content={parsedLiveReply.cleanText} className="md-prose" />
                  )}

                  {liveRun.can_resume_cad && (
                    <button type="button" className="fc-btn fc-btn-secondary self-start text-xs"
                      disabled={isRunning || actionBusy}
                      onClick={() => void onSendPrompt('继续草稿')}>
                      继续草稿
                    </button>
                  )}

                  {parsedLiveReply.questions && (
                    <ClarificationCard
                      key={liveRun.id}
                      questions={parsedLiveReply.questions}
                      disabled={isRunning}
                      onSubmit={(text) => onSendPrompt(text)}
                    />
                  )}

                  {liveRun.status === 'needs_input' &&
                    !liveRun.can_resume_cad &&
                    !liveRun.pending &&
                    !/(入口流量|动力黏度|仿真.*边界|参数校验|校验失败|未通过约束|没有可恢复)/.test(
                      parsedLiveReply.cleanText
                    ) && (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <button
                          type="button"
                          disabled={isRunning || actionBusy}
                          onClick={() =>
                            void onSendPrompt(
                              parsedLiveReply.questions
                                ? '确认出图，直接按原尺寸开始绘制 CAD'
                                : '确认出图，按当前讨论方案开始绘制 CAD'
                            )
                          }
                          className={`fc-btn h-7 text-[11.5px] ${
                            parsedLiveReply.questions ? 'fc-btn-secondary' : 'fc-btn-primary'
                          }`}
                        >
                          <Play className="h-3 w-3" />
                          <span>{parsedLiveReply.questions ? '直接按原方案开始绘图' : '开始绘图'}</span>
                        </button>
                      </div>
                    )}

                  {/* Parameter Confirmation Card */}
                  {(liveRun.pending || liveRun.version_id) && (
                    <div className="overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--surface)]">
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2">
                        <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text)]">
                          <Sliders className="h-3.5 w-3.5 text-[var(--text-2)]" />
                          <span>结构参数方案</span>
                        </span>
                        <span
                          className="mono rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                          style={{
                            color:
                              liveRun.status === 'awaiting_confirmation'
                                ? 'var(--warning)'
                                : liveRun.status === 'rejected' || liveRun.status === 'cancelled'
                                ? 'var(--text-3)'
                                : 'var(--success)',
                            background:
                              liveRun.status === 'awaiting_confirmation'
                                ? 'var(--warning-soft)'
                                : liveRun.status === 'rejected' || liveRun.status === 'cancelled'
                                ? 'var(--surface-2)'
                                : 'var(--success-soft)',
                          }}
                        >
                          {liveRun.status === 'awaiting_confirmation'
                            ? '待确认'
                            : liveRun.status === 'cancelled'
                            ? '已停止'
                            : liveRun.status === 'rejected'
                            ? '已拒绝'
                            : liveRun.version_id
                            ? `已确认 · ${liveRun.version_id.slice(0, 6)}`
                            : '已确认'}
                        </span>
                      </div>

                      <div className="divide-y divide-[var(--border)] px-3">
                        {designToParamRows(
                          cardDesign,
                          liveRun.pending?.preview?.param_defs ?? liveParamDefs
                        ).map((row, idx) => (
                          <div
                            key={`${row.label}-${idx}`}
                            className="flex items-start justify-between gap-3 py-1.5 text-[12px]"
                          >
                            <span className="shrink-0 whitespace-nowrap text-[var(--text-2)]">{row.label}</span>
                            <span className="mono text-right break-words text-[var(--text)]">{row.value}</span>
                          </div>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] bg-[var(--surface-2)] px-3 py-2">
                        <span className="flex items-center gap-1 text-[11px] text-[var(--text-3)]">
                          <ShieldCheck className="h-3.5 w-3.5 text-[var(--success)]" />
                          <span>拓扑与端口约束已校验</span>
                        </span>
                        {liveRun.status === 'awaiting_confirmation' ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => onLiveDecision('reject')}
                              className="fc-btn fc-btn-ghost"
                            >
                              拒绝
                            </button>
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={onEditParams}
                              className="fc-btn fc-btn-secondary"
                            >
                              编辑参数
                            </button>
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() => onLiveDecision('approve')}
                              className="fc-btn fc-btn-primary"
                            >
                              <Check className="h-3.5 w-3.5" />
                              <span>确认并生成</span>
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11.5px] text-[var(--text-2)]">
                            {liveRun.status === 'cancelled'
                              ? '任务已停止'
                              : liveRun.status === 'rejected'
                              ? '已拒绝该方案'
                              : '已提交工程执行'}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Engineering Job Progress (CAD / COMSOL) */}
                  {liveTools.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                      {liveTools.map((tool) => {
                        const isSim = tool.tool === 'submit_simulation';
                        const isToolRun = tool.state === 'running' || tool.state === 'queued';
                        return (
                          <div
                            key={tool.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px]"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[var(--surface-2)] text-[var(--text-2)]">
                                {isSim ? <Waves className="h-3.5 w-3.5" /> : <Box className="h-3.5 w-3.5" />}
                              </span>
                              <div className="min-w-0">
                                <div className="font-medium text-[var(--text)]">{tool.title}</div>
                                <div className="mono truncate text-[11px] text-[var(--text-3)]">
                                  {tool.meta}
                                </div>
                              </div>
                            </div>
                            <span
                              className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-medium"
                              style={{
                                color:
                                  tool.state === 'completed'
                                    ? 'var(--success)'
                                    : tool.state === 'failed'
                                    ? 'var(--danger)'
                                    : isToolRun
                                    ? 'var(--accent-text)'
                                    : 'var(--text-3)',
                              }}
                            >
                              {isToolRun ? (
                                <Loader2 className="fc-spin h-3.5 w-3.5" />
                              ) : tool.state === 'completed' ? (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              ) : tool.state === 'failed' ? (
                                <AlertCircle className="h-3.5 w-3.5" />
                              ) : (
                                <Square className="h-3 w-3 fill-current" />
                              )}
                              <span>
                                {tool.state === 'completed'
                                  ? '已完成'
                                  : tool.state === 'failed'
                                  ? tool.error || '失败'
                                  : tool.state === 'cancelled'
                                  ? '已停止'
                                  : tool.state === 'running'
                                  ? '运行中'
                                  : '排队中'}
                              </span>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Error / Pause Banner */}
                  {liveRun.error && !isCancelled && (() => {
                    const code = liveRun.error;
                    const canResume = Boolean(liveRun.can_resume_cad);
                    const isPauseTone = code === 'AGENT_BUDGET' && canResume;
                    let title = `运行异常（${code}）`;
                    let detail = '请查看上方说明详情，或调整需求后重试。';
                    if (code === 'AGENT_BUDGET') {
                      title = '已达本轮步数保护上限（已自动暂停）';
                      detail = canResume
                        ? '当前 CAD 草稿已保存，点击上方「继续草稿」即可接着完成出图（并非 API 欠费）。'
                        : '已触发单轮步数保护（默认 30 步，并非 API 欠费），可分步提交或调低思考深度后重试。';
                    } else if (code === 'MODEL_MAX_TOKENS') {
                      title = '模型单次输出达到长度上限';
                      detail = '建议将左下角「思考深度」调低为「低思考 / 关闭思考」，或在「设置 → 模型连接」调大最大输出量后重试。';
                    } else if (code === 'MODEL_TIMEOUT') {
                      title = '模型接口响应超时';
                      detail = '上游模型响应过慢或网络波动，请稍后重试，或切换响应更快的模型。';
                    } else if (code === 'MODEL_INSUFFICIENT_BALANCE') {
                      title = '模型接口余额不足或欠费 (402)';
                      detail = '当前模型接口账户余额不足，请充值后重试，或在「设置 → 模型」切换其他可用接口。';
                    } else if (code === 'MODEL_RATE_LIMITED') {
                      title = '模型接口限流或套餐额度受限';
                      detail = '请稍候重试、检查接口余额/套餐额度，或在「设置 → 模型连接」切换其他可用接口。';
                    } else if (code === 'MODEL_AUTH_FAILED') {
                      title = '模型接口鉴权失败或无权限';
                      detail = '请检查「设置 → 模型连接」中的 API Key，以及当前 Key 是否已开通所选模型权限。';
                    } else if (code === 'MODEL_NOT_CONFIGURED') {
                      title = '尚未配置可用模型连接';
                      detail = '请先在「设置 → 模型连接」添加并测试至少一个可用接口。';
                    } else if (code === 'MODEL_CONNECTION_ERROR' || code === 'MODEL_UPSTREAM_ERROR' || code === 'MODEL_REQUEST_FAILED') {
                      title = '模型服务通信异常';
                      detail = '上游接口返回临时错误或流式连接中断，可直接重试或切换备用接口。';
                    } else if (code === 'SOLVER_NOT_CONFIGURED') {
                      title = '未检测到 COMSOL 求解器';
                      detail = '暂不展示仿真数值；CAD 文件已生成，可在右侧「文件」标签页下载。';
                    } else if (code === 'SOLVER_TIMEOUT' || code === 'CAD_TIMEOUT') {
                      title = '本地几何或仿真计算超时';
                      detail = '结构较复杂导致本地计算超时，可适当简化规模或降低网格密度后重试。';
                    }
                    const borderColor = isPauseTone ? 'var(--warning)' : 'var(--danger)';
                    const bgColor = isPauseTone ? 'var(--warning-soft)' : 'var(--danger-soft)';
                    return (
                      <div
                        className="flex items-start gap-2 rounded-lg border px-3 py-2 text-[12px] text-[var(--text)]"
                        style={{ borderColor, background: bgColor }}
                      >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: borderColor }} />
                        <div>
                          <div className="font-semibold">{title}</div>
                          <div className="mt-0.5 text-[11.5px] text-[var(--text-2)]">{detail}</div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Simulation Metrics Strip */}
                  {simConverged && liveMetrics && (
                    <div className="grid grid-cols-3 gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
                      <div>
                        <div className="text-[11px] text-[var(--text-3)]">最大流速</div>
                        <div className="mono text-[14px] font-semibold text-[var(--text)]">
                          {(liveMetrics.max_velocity_m_s * 1000).toFixed(2)}{' '}
                          <span className="text-[11px] font-normal text-[var(--text-3)]">mm/s</span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[var(--text-3)]">入口-出口压降</div>
                        <div className="mono text-[14px] font-semibold text-[var(--text)]">
                          {liveMetrics.pressure_drop_pa.toFixed(1)}{' '}
                          <span className="text-[11px] font-normal text-[var(--text-3)]">Pa</span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[var(--text-3)]">质量守恒误差</div>
                        <div className="mono text-[14px] font-semibold text-[var(--text)]">
                          {(liveMetrics.mass_balance_error_fraction * 100).toFixed(2)}%
                        </div>
                      </div>
                    </div>
                  )}

                  {/* AI Analysis / Failure Diagnosis */}
                  {liveJob?.output?.analysis && (
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
                      <div className="mb-1.5 flex items-center justify-between">
                        <span className="text-[12px] font-semibold text-[var(--text)]">
                          {isJobFailed ? 'AI 排障诊断' : 'AI 结果解读'}
                        </span>
                        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--accent-text)]">
                          {isJobFailed ? '诊断建议' : '只读分析'}
                        </span>
                      </div>
                      <MarkdownMessage content={liveJob.output.analysis} className="md-prose" />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* SSE Reconnection / Connection Error Notice */}
      {sseNotice && (
        <div
          role="status"
          aria-live="polite"
          className="shrink-0 border-t border-[var(--border)] px-4 py-1.5"
          style={{
            background: sseNotice.tone === 'error' ? 'var(--danger-soft)' : 'var(--warning-soft)',
          }}
        >
          <div className="mx-auto flex w-full max-w-[760px] items-center gap-2 text-[11.5px] text-[var(--text)]">
            {sseNotice.tone === 'reconnecting' ? (
              <Loader2 className="fc-spin h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]" />
            )}
            <span>{sseNotice.message}</span>
          </div>
        </div>
      )}

      {/* First-use / Unconfigured Vision Supervisor Nudge */}
      {supportsMultiAgent &&
        modelConfigs.length > 0 &&
        !agentModels.cad_vision &&
        !agentModels.comsol_vision &&
        !visionNudgeDismissed && (
          <div className="shrink-0 px-4 pb-1.5">
            <div className="mx-auto flex w-full max-w-[760px] flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-3 py-1.5 text-[11.5px] text-[var(--warning)]">
              <div className="flex min-w-0 items-center gap-1.5">
                <Eye className="h-3.5 w-3.5 shrink-0" />
                <span className="leading-snug">
                  尚未配置图纸复核模型：若主模型为纯文本（如 DeepSeek），图纸复核与仿真云图诊断将自动跳过。
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={onOpenRoleSettings}
                  className="cursor-pointer rounded border border-[var(--warning)]/50 bg-[var(--surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--warning)] hover:bg-[var(--surface-hover)]"
                >
                  立即配置
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVisionNudgeDismissed(true);
                    try {
                      localStorage.setItem('fc_vision_nudge_dismissed', '1');
                    } catch {
                      // ignore
                    }
                  }}
                  className="cursor-pointer border-0 bg-transparent px-1 py-0.5 text-[11px] text-[var(--text-3)] hover:text-[var(--text)]"
                >
                  不再提示
                </button>
              </div>
            </div>
          </div>
        )}

      {/* Floating Desktop Command Composer */}
      <div className="shrink-0 bg-[var(--bg)] px-4 pt-2 pb-3.5">
        <div className="fc-composer-shell mx-auto w-full max-w-[760px]">
          <textarea
            ref={textareaRef}
            rows={2}
            value={draftText}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={
              canHotSteer
                ? '运行中可随时补充要求（Enter 立即生效，无需停止重跑）…'
                : '描述微流控芯片拓扑、微米尺寸或仿真目标（Enter 发送，Shift+Enter 换行）…'
            }
            className="block max-h-[160px] min-h-[54px] w-full resize-none border-0 bg-transparent px-4 pt-3 pb-1.5 text-[13px] leading-relaxed text-[var(--text)] outline-none placeholder:text-[var(--text-3)]"
          />

          <div className="flex items-end justify-between gap-2 px-3 pt-1 pb-2.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <ModelPicker
                modelConfigs={modelConfigs}
                value={selectedModelConfigId}
                onChange={onSelectModelConfig}
                disabled={isRunning}
                onOpenModelSettings={onOpenModelSettings}
              />

              <select
                aria-label="模型思考深度"
                title="控制单个大模型自身的思维链长度（与设置中的「Agent 审查强度」相互独立）"
                value={reasoningDepth}
                disabled={isRunning}
                onChange={(e) => onSelectReasoningDepth(e.target.value as ReasoningDepth)}
                className="h-7 cursor-pointer rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 text-[11px] font-medium text-[var(--text-2)] outline-none transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] disabled:opacity-50"
              >
                <option value="auto">模型思考:自动</option>
                <option value="off">模型思考:关</option>
                <option value="low">模型思考:低</option>
                <option value="medium">模型思考:中</option>
                <option value="high">模型思考:高</option>
              </select>

              {supportsMultiAgent && (() => {
                const hasVisionOverride = Boolean(agentModels.cad_vision || agentModels.comsol_vision);
                return (
                  <button
                    type="button"
                    onClick={onOpenRoleSettings}
                    title={
                      hasVisionOverride
                        ? '已为图纸复核与仿真云图诊断配置独立多模态模型（点击管理智能体配置）'
                        : '尚未配置图纸复核模型：若主模型为纯文本（如 DeepSeek），将自动跳过图纸复核；点击配置多模态模型'
                    }
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors"
                    style={
                      hasVisionOverride
                        ? {
                            borderColor: 'color-mix(in srgb, var(--success) 45%, transparent)',
                            background: 'var(--success-soft)',
                            color: 'var(--success)',
                          }
                        : {
                            borderColor: 'var(--border)',
                            background: 'var(--surface-2)',
                            color: 'var(--text-2)',
                          }
                    }
                  >
                    <Eye className="h-3 w-3 shrink-0" />
                    <span>{hasVisionOverride ? '复核就绪' : '图纸复核'}</span>
                  </button>
                );
              })()}

              {capabilitiesError && (
                <button
                  type="button"
                  onClick={onRetryCapabilities}
                  className="agent-cap-retry"
                  title={capabilitiesError}
                >
                  <span>能力重试</span>
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {isRunning ? (
                <>
                  {canHotSteer && draftText.trim() && (
                    <button
                      type="button"
                      onClick={handleSubmit}
                      aria-label="发送补充要求"
                      title="运行中即时补充要求 (Enter)"
                      className="fc-brand-cta flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11px] font-medium"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                      <span>插话</span>
                    </button>
                  )}
                  {canHotSteer && (
                    <button
                      type="button"
                      onClick={() => {
                        const next = !paused;
                        setPaused(next);
                        void onSignalRun!(next ? 'pause' : 'resume');
                      }}
                      aria-label={paused ? '继续执行' : '暂停进程'}
                      title={paused ? '继续当前多 Agent 进程 (SIGCONT)' : '暂停当前多 Agent 进程 (SIGSTOP)'}
                      className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] text-[var(--text)] transition-colors hover:bg-[var(--surface-hover)]"
                    >
                      {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!canCancel}
                    onClick={() => void onCancelRun()}
                    aria-label="停止当前任务"
                    title={cancelling ? '正在停止…' : '停止整轮任务'}
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border-0 bg-[var(--danger)] text-white shadow-xs transition-opacity hover:opacity-90 disabled:opacity-40"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={!draftText.trim()}
                  onClick={handleSubmit}
                  aria-label="发送"
                  title="发送 (Enter)"
                  className="fc-brand-cta flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
