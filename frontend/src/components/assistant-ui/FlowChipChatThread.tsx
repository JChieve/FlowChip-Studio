import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  AuiIf,
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type AppendMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Cpu,
  Sliders,
  Sparkles,
  Square,
} from 'lucide-react';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import {
  Design,
  ModelConfigPublic,
  ParamRow,
  RunSnapshot,
  SimulationJobResponse,
  SimulationMetrics,
  ToolProgressItem,
} from '../../types';
import { ClarificationCard, parseClarification, type ClarificationItem } from '../../ClarificationCard';
import { MarkdownMessage } from '../MarkdownMessage';
import { LogoMark, ParamTableCard, ToolCallList } from '../Widgets';
import { MarkdownText } from './MarkdownText';

export interface ProjectRunSummary {
  id: string;
  message: string;
  answer: string | null;
  status: string;
  version_id?: string | null;
  created_at: string;
}

export interface FlowChipChatThreadProps {
  draftKey: string;
  getDraft: (key: string) => string;
  onDraftChange: (key: string, text: string) => void;
  projectRuns: ProjectRunSummary[];
  liveRun: RunSnapshot | null;
  liveRunDesign?: Design | null;
  liveJob: SimulationJobResponse | null;
  liveTools: ToolProgressItem[];
  liveUserMessage: string;
  formDesign: Design;
  actionBusy: boolean;
  cancelling?: boolean;
  simConverged: boolean;
  liveMetrics?: SimulationMetrics;
  designToParamRows: (design: Design, isAiProposal?: boolean) => ParamRow[];
  onSendPrompt: (promptText: string) => Promise<void> | void;
  onCancelRun?: () => Promise<void> | void;
  onLiveDecision: (decision: 'approve' | 'reject') => void;
  onEditParams: () => void;
  onOpenManualDesign: () => void;
  modelConfigs: ModelConfigPublic[];
  selectedModelConfigId: string | null;
  onSelectModelConfig: (id: string | null) => void;
  onOpenModelSettings: () => void;
}

interface FlowChipMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  isLive?: boolean;
  createdAt?: Date;
  status?: ThreadMessageLike['status'];
}

interface LiveExtrasContextValue {
  liveRun: RunSnapshot | null;
  liveRunDesign: Design | null;
  liveJob: SimulationJobResponse | null;
  liveTools: ToolProgressItem[];
  formDesign: Design;
  actionBusy: boolean;
  cancelling: boolean;
  isRunning: boolean;
  simConverged: boolean;
  liveMetrics?: SimulationMetrics;
  clarificationQuestions: ClarificationItem[] | null;
  designToParamRows: (design: Design, isAiProposal?: boolean) => ParamRow[];
  onSendPrompt: (promptText: string) => Promise<void> | void;
  onCancelRun?: () => Promise<void> | void;
  onLiveDecision: (decision: 'approve' | 'reject') => void;
  onEditParams: () => void;
  onOpenManualDesign: () => void;
  modelConfigs: ModelConfigPublic[];
  selectedModelConfigId: string | null;
  onSelectModelConfig: (id: string | null) => void;
  onOpenModelSettings: () => void;
}

const LiveExtrasContext = createContext<LiveExtrasContextValue | null>(null);

const formatVerBadge = (versionId?: string | null): string =>
  versionId ? `ver·${versionId.slice(0, 6)}` : '待确认';

const convertMessage = (msg: FlowChipMessage): ThreadMessageLike => ({
  id: msg.id,
  role: msg.role,
  content: [{ type: 'text', text: msg.text }],
  createdAt: msg.createdAt,
  status: msg.status,
  metadata: {
    custom: {
      isLive: Boolean(msg.isLive),
    },
  },
});

const UserMessage: React.FC = () => {
  return (
    <MessagePrimitive.Root className="flex w-full justify-end py-2">
      <div className="max-w-[85%] rounded-2xl rounded-br-sm border border-[var(--border)] bg-[var(--surface-2)] px-4 py-2.5 text-[14px] leading-relaxed text-[var(--text)] shadow-xs">
        <MessagePrimitive.Parts />
      </div>
    </MessagePrimitive.Root>
  );
};

const LiveRunExtras: React.FC = () => {
  const ctx = useContext(LiveExtrasContext);
  if (!ctx || !ctx.liveRun) return null;

  const {
    liveRun,
    liveRunDesign,
    liveJob,
    liveTools,
    formDesign,
    actionBusy,
    isRunning,
    simConverged,
    liveMetrics,
    clarificationQuestions,
    designToParamRows,
    onSendPrompt,
    onLiveDecision,
    onEditParams,
  } = ctx;

  const isCancelled =
    liveRun.status === 'cancelled' || liveRun.error === 'USER_CANCELLED';
  const isJobFailed = Boolean((liveRun.error && !isCancelled) || liveJob?.state === 'failed');
  const errorCategory = (
    liveJob?.output as { error_category?: string } | null | undefined
  )?.error_category;
  const hasFailureAdvice = isJobFailed && Boolean(liveJob?.output?.analysis);
  const cardDesign = liveRun.pending?.parameters || liveRunDesign || formDesign;

  const bannerDescription =
    liveRun.error === 'SOLVER_NOT_CONFIGURED'
      ? '当前服务器未配置 COMSOL 求解器可执行文件，因此不显示模拟流场数值；但 CAD 几何文件已就绪并可在右侧“文件”面板下载。'
      : hasFailureAdvice
      ? errorCategory === 'environment'
        ? '本次失败属于算力节点或系统环境异常（非芯片参数问题），请查看下方 AI 诊断说明。'
        : 'AI 已结合后台求解日志生成原因分析与修改建议，请查看下方诊断卡片。'
      : liveRun.error === 'SOLVER_TIMEOUT'
      ? '求解耗时超过上限，可能是算力节点繁忙或模型网格过密，请稍后重试或先切换为 2D 仿真验证。'
      : '请检查参数约束或稍后重试。';

  return (
    <div className="mt-3 flex flex-col gap-3">
      {clarificationQuestions && (
        <ClarificationCard
          key={liveRun.id}
          questions={clarificationQuestions}
          disabled={isRunning}
          onSubmit={(text) => void onSendPrompt(text)}
        />
      )}

      {(liveRun.pending || liveRun.version_id) && (
        <ParamTableCard
          title="结构参数表"
          versionBadge={formatVerBadge(liveRun.version_id)}
          status={
            liveRun.status === 'awaiting_confirmation'
              ? 'awaiting'
              : liveRun.status === 'rejected' || liveRun.status === 'cancelled'
              ? 'rejected'
              : 'confirmed'
          }
          rows={designToParamRows(cardDesign, false)}
          decidedText={
            liveRun.status === 'cancelled'
              ? '任务已手动停止'
              : liveRun.status === 'rejected'
              ? '已拒绝该方案'
              : '已确认并进入工程队列'
          }
          busy={actionBusy}
          onApprove={() => onLiveDecision('approve')}
          onReject={() => onLiveDecision('reject')}
          onEditParams={onEditParams}
        />
      )}

      <ToolCallList items={liveTools} />

      {liveRun.error && !isCancelled && (
        <Banner
          status="error"
          container="card"
          title={`运行状态：${liveRun.error}`}
          description={bannerDescription}
        />
      )}

      {simConverged && liveMetrics && (
        <>
          <p className="m-0 text-[14px] text-[var(--text)]">
            仿真已完成并通过流量守恒检查（误差{' '}
            {(liveMetrics.mass_balance_error_fraction * 100).toFixed(2)}%）。关键结果：
          </p>
          <div className="inline-metrics">
            <div>
              <div className="im-k">最大流速</div>
              <div className="im-v">
                {(liveMetrics.max_velocity_m_s * 1000).toFixed(2)}
                <small>mm/s</small>
              </div>
            </div>
            <div>
              <div className="im-k">入口-出口压降</div>
              <div className="im-v">
                {liveMetrics.pressure_drop_pa.toFixed(1)}
                <small>Pa</small>
              </div>
            </div>
            <div>
              <div className="im-k">网格加密误差</div>
              <div className="im-v">
                {(liveMetrics.mesh_refinement_delta_fraction * 100).toFixed(2)}
                <small>%</small>
              </div>
            </div>
          </div>
        </>
      )}

      {liveJob?.output?.analysis && (
        <Card elevation="low" padding={4} className="rounded-xl">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-[var(--text)]">
              {isJobFailed ? 'AI 排障诊断与建议' : 'AI 仿真结果解读'}
            </span>
            <Badge
              variant="info"
              label={
                isJobFailed
                  ? errorCategory === 'environment'
                    ? '环境诊断'
                    : '排障建议'
                  : 'COMSOL 报告'
              }
            />
          </div>
          <MarkdownMessage content={liveJob.output.analysis} className="md-analysis" />
        </Card>
      )}
    </div>
  );
};

const AssistantMessage: React.FC = () => {
  const isLive = useAuiState(
    (s) => Boolean((s.message.metadata?.custom as { isLive?: boolean } | undefined)?.isLive)
  );

  return (
    <MessagePrimitive.Root className="group flex w-full gap-3 py-2.5">
      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xs">
        <LogoMark />
      </div>
      <div className="min-w-0 flex-1">
        <MessagePrimitive.Parts components={{ Text: MarkdownText }} />
        {isLive && <LiveRunExtras />}

        <ActionBarPrimitive.Root
          hideWhenRunning
          autohide="not-last"
          className="mt-1.5 flex items-center gap-1 text-[var(--text-3)] opacity-0 transition-opacity group-hover:opacity-100 data-[floating]:opacity-100"
        >
          <ActionBarPrimitive.Copy asChild>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--text-2)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
              title="复制回复"
            >
              <AuiIf condition={(s) => s.message.isCopied}>
                <Check className="h-3.5 w-3.5 text-[var(--success)]" />
                <span>已复制</span>
              </AuiIf>
              <AuiIf condition={(s) => !s.message.isCopied}>
                <Copy className="h-3.5 w-3.5" />
                <span>复制</span>
              </AuiIf>
            </button>
          </ActionBarPrimitive.Copy>
        </ActionBarPrimitive.Root>
      </div>
    </MessagePrimitive.Root>
  );
};

const QUICK_SUGGESTIONS = [
  {
    title: 'T 型液滴发生器',
    prompt: '设计一个 T 型液滴芯片，水相入口 100 μm，油相入口 100 μm，出口 150 μm，通道高度 50 μm',
  },
  {
    title: 'Y 型微流控混合器',
    prompt: '设计一个 Y 型微流控混合器，双入口宽 80 μm，支路夹角 60 度，出口宽 120 μm，通道高度 50 μm',
  },
  {
    title: '蛇形模块化芯片',
    prompt: '设计一个模块化芯片：直通道入口接 4 周期蛇形混合通道，通道宽 100 μm，高度 50 μm',
  },
];

const ThreadWelcome: React.FC = () => {
  return (
    <div className="mx-auto flex w-full max-w-[var(--chat-max)] flex-1 flex-col items-center justify-center px-4 py-12 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-sm">
        <Sparkles className="h-5 w-5 text-[var(--accent)]" />
      </div>
      <h2 className="m-0 text-lg font-semibold text-[var(--text)]">开始微流控芯片设计</h2>
      <p className="mt-1.5 mb-6 max-w-md text-[13px] leading-relaxed text-[var(--text-2)]">
        用自然语言描述结构与流动目标，或直接点击下方示例快速开始参数提取、CAD 建模与仿真分析。
      </p>
      <div className="grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-3">
        {QUICK_SUGGESTIONS.map((item) => (
          <ThreadPrimitive.Suggestion
            key={item.title}
            prompt={item.prompt}
            method="replace"
            autoSend
            asChild
          >
            <button
              type="button"
              className="flex cursor-pointer flex-col items-start rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left transition-all hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]"
            >
              <span className="text-[13px] font-medium text-[var(--text)]">{item.title}</span>
              <span className="mt-1 line-clamp-2 text-[12px] leading-snug text-[var(--text-2)]">
                {item.prompt}
              </span>
            </button>
          </ThreadPrimitive.Suggestion>
        ))}
      </div>
    </div>
  );
};

const ThreadComposer: React.FC = () => {
  const ctx = useContext(LiveExtrasContext);
  if (!ctx) return null;

  const {
    liveRun,
    isRunning,
    cancelling,
    onCancelRun,
    onOpenManualDesign,
    modelConfigs,
    selectedModelConfigId,
    onSelectModelConfig,
    onOpenModelSettings,
  } = ctx;

  const isLiveRunCancellable = Boolean(
    liveRun &&
      (liveRun.status === 'queued' ||
        liveRun.status === 'parsing' ||
        liveRun.status === 'engineering')
  );
  const canStop = Boolean(onCancelRun && isLiveRunCancellable && !cancelling);

  return (
    <ComposerPrimitive.Root className="mx-auto w-full max-w-[var(--chat-max)] rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-[var(--shadow-md)] transition-colors focus-within:border-[var(--accent)]">
      <ComposerPrimitive.Input
        rows={1}
        placeholder="继续描述修改需求，或输入新的微流控芯片设计目标…"
        className="block max-h-48 min-h-[44px] w-full resize-none border-0 bg-transparent px-4 pt-3 pb-1.5 text-[14px] leading-relaxed text-[var(--text)] outline-none placeholder:text-[var(--text-3)]"
      />
      <div className="flex flex-wrap items-center gap-1.5 px-2.5 pt-1 pb-2.5">
        <Button
          variant="ghost"
          size="sm"
          icon={<Sliders className="h-3.5 w-3.5" />}
          label="参数化建模"
          onClick={onOpenManualDesign}
          tooltip="使用结构化参数直接发起设计运行 (/design-runs)"
        />

        {modelConfigs.length > 0 ? (
          <label className="chip composer-model-select" title="选择本次对话使用的 LLM 模型">
            <Cpu className="icon" />
            <select
              value={selectedModelConfigId || ''}
              onChange={(e) => onSelectModelConfig(e.target.value || null)}
            >
              <option value="">
                默认 ({modelConfigs.find((c) => c.is_default)?.model || modelConfigs[0].model})
              </option>
              {modelConfigs.map((cfg) => {
                const models = Array.from(
                  new Set([cfg.model, ...(cfg.available_models || [])].filter(Boolean))
                );
                if (models.length <= 1) {
                  return (
                    <option key={cfg.id} value={`${cfg.id}::${cfg.model}`}>
                      {cfg.name} ({cfg.model})
                    </option>
                  );
                }
                return (
                  <optgroup key={cfg.id} label={`${cfg.name} (${models.length})`}>
                    {models.map((modelId) => (
                      <option key={`${cfg.id}::${modelId}`} value={`${cfg.id}::${modelId}`}>
                        {modelId}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </select>
          </label>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            icon={<Cpu className="h-3.5 w-3.5" />}
            label="配置模型 API"
            onClick={onOpenModelSettings}
            tooltip="配置通用大模型 API 接入"
          />
        )}

        <div className="ml-auto flex items-center">
          {isRunning ? (
            <button
              type="button"
              disabled={!canStop}
              onClick={() => {
                if (canStop) void onCancelRun?.();
              }}
              aria-label={cancelling ? '正在停止任务' : '停止当前任务'}
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 bg-[var(--primary)] text-[var(--text-inverse)] transition-opacity hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-45"
              title={cancelling ? '正在停止…' : '停止当前任务'}
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <ComposerPrimitive.Send asChild>
              <button
                type="submit"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border-0 bg-[var(--primary)] text-[var(--text-inverse)] transition-opacity hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-35"
                title="发送 (Enter)"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            </ComposerPrimitive.Send>
          )}
        </div>
      </div>
    </ComposerPrimitive.Root>
  );
};

export const FlowChipChatThread: React.FC<FlowChipChatThreadProps> = (props) => {
  const {
    draftKey,
    getDraft,
    onDraftChange,
    projectRuns,
    liveRun,
    liveRunDesign = null,
    liveJob,
    liveTools,
    liveUserMessage,
    formDesign,
    actionBusy,
    cancelling = false,
    simConverged,
    liveMetrics,
    designToParamRows,
    onSendPrompt,
    onCancelRun,
    onLiveDecision,
    onEditParams,
    onOpenManualDesign,
    modelConfigs,
    selectedModelConfigId,
    onSelectModelConfig,
    onOpenModelSettings,
  } = props;

  const { messages, clarificationQuestions, isRunning } = useMemo(() => {
    const list: FlowChipMessage[] = [];
    let questions: ClarificationItem[] | null = null;

    if (liveRun) {
      type TimelineEntry =
        | { kind: 'history'; run: ProjectRunSummary; ts: number; order: number }
        | { kind: 'live'; ts: number; order: number };

      const history = projectRuns
        .filter((r) => r.id !== liveRun.id)
        .slice(0, 5)
        .reverse();

      const entries: TimelineEntry[] = history.map((run, idx) => ({
        kind: 'history',
        run,
        ts: run.created_at ? Date.parse(run.created_at) : Number.NaN,
        order: idx,
      }));
      entries.push({
        kind: 'live',
        ts: liveRun.created_at ? Date.parse(liveRun.created_at) : Number.NaN,
        order: entries.length,
      });
      entries.sort((a, b) => {
        const aValid = Number.isFinite(a.ts);
        const bValid = Number.isFinite(b.ts);
        if (aValid && bValid && a.ts !== b.ts) return a.ts - b.ts;
        return a.order - b.order;
      });

      const activeUserText =
        projectRuns.find((r) => r.id === liveRun.id)?.message ||
        liveUserMessage ||
        '参数化建模请求';

      const rawAnswer =
        liveRun.answer ||
        (liveRun.status === 'queued' || liveRun.status === 'parsing'
          ? '正在解析设计需求并校验拓扑约束…'
          : liveRun.status === 'cancelled'
          ? '已停止当前任务，可在下方继续修改需求或重新发送。'
          : liveRun.status === 'rejected'
          ? '该参数方案已被拒绝，可在下方重新描述需求。'
          : liveRun.pending
          ? '已整理出结构化设计参数，请核对后确认：'
          : '正在同步任务状态…');

      const parsed = parseClarification(rawAnswer);
      questions = parsed.questions;

      const running =
        liveRun.status === 'queued' ||
        liveRun.status === 'parsing' ||
        liveRun.status === 'engineering';

      for (const entry of entries) {
        if (entry.kind === 'history') {
          const r = entry.run;
          const createdAt = r.created_at ? new Date(r.created_at) : undefined;
          list.push({
            id: `run-${r.id}-user`,
            role: 'user',
            text: r.message,
            createdAt,
          });
          if (r.answer) {
            list.push({
              id: `run-${r.id}-assistant`,
              role: 'assistant',
              text: parseClarification(r.answer).cleanText,
              createdAt,
              status: { type: 'complete', reason: 'stop' },
            });
          } else if (r.status === 'cancelled') {
            list.push({
              id: `run-${r.id}-assistant`,
              role: 'assistant',
              text: '已停止当前任务。',
              createdAt,
              status: { type: 'complete', reason: 'stop' },
            });
          }
        } else {
          const liveCreatedAt = liveRun.created_at ? new Date(liveRun.created_at) : undefined;
          list.push({
            id: `live-${liveRun.id}-user`,
            role: 'user',
            text: activeUserText,
            createdAt: liveCreatedAt,
          });
          list.push({
            id: `live-${liveRun.id}-assistant`,
            role: 'assistant',
            text: parsed.cleanText,
            isLive: true,
            createdAt: liveCreatedAt,
            status: running ? { type: 'running' } : { type: 'complete', reason: 'stop' },
          });
        }
      }

      return {
        messages: list,
        clarificationQuestions: questions,
        isRunning: actionBusy || running,
      };
    }

    if (liveUserMessage && actionBusy) {
      list.push({
        id: 'pending-user',
        role: 'user',
        text: liveUserMessage,
      });
      list.push({
        id: 'pending-assistant',
        role: 'assistant',
        text: '正在解析设计需求并校验拓扑约束…',
        status: { type: 'running' },
      });
      return { messages: list, clarificationQuestions: null, isRunning: true };
    }

    return { messages: list, clarificationQuestions: null, isRunning: actionBusy };
  }, [projectRuns, liveRun, liveUserMessage, actionBusy]);

  const onNew = async (message: AppendMessage) => {
    if (isRunning) return;
    const text = message.content
      .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
      .map((part) => part.text)
      .join('\n')
      .trim();
    if (!text) return;
    await onSendPrompt(text);
  };

  const runtime = useExternalStoreRuntime({
    isRunning,
    messages,
    convertMessage,
    onNew,
    onCancel: async () => {
      if (onCancelRun) {
        await onCancelRun();
      }
    },
  });

  const activeDraftKeyRef = useRef(draftKey);
  const isSyncingDraftRef = useRef(false);
  const getDraftRef = useRef(getDraft);
  const onDraftChangeRef = useRef(onDraftChange);
  getDraftRef.current = getDraft;
  onDraftChangeRef.current = onDraftChange;

  useLayoutEffect(() => {
    isSyncingDraftRef.current = true;
    activeDraftKeyRef.current = draftKey;
    try {
      const saved = getDraftRef.current(draftKey);
      if (runtime.thread.composer.getState().text !== saved) {
        runtime.thread.composer.setText(saved);
      }
    } finally {
      isSyncingDraftRef.current = false;
    }
  }, [draftKey, runtime]);

  useEffect(() => {
    return runtime.thread.composer.subscribe(() => {
      if (isSyncingDraftRef.current) return;
      const text = runtime.thread.composer.getState().text;
      onDraftChangeRef.current(activeDraftKeyRef.current, text);
    });
  }, [runtime]);

  const extrasValue = useMemo<LiveExtrasContextValue>(
    () => ({
      liveRun,
      liveRunDesign,
      liveJob,
      liveTools,
      formDesign,
      actionBusy,
      cancelling,
      isRunning,
      simConverged,
      liveMetrics,
      clarificationQuestions,
      designToParamRows,
      onSendPrompt,
      onCancelRun,
      onLiveDecision,
      onEditParams,
      onOpenManualDesign,
      modelConfigs,
      selectedModelConfigId,
      onSelectModelConfig,
      onOpenModelSettings,
    }),
    [
      liveRun,
      liveRunDesign,
      liveJob,
      liveTools,
      formDesign,
      actionBusy,
      cancelling,
      isRunning,
      simConverged,
      liveMetrics,
      clarificationQuestions,
      designToParamRows,
      onSendPrompt,
      onCancelRun,
      onLiveDecision,
      onEditParams,
      onOpenManualDesign,
      modelConfigs,
      selectedModelConfigId,
      onSelectModelConfig,
      onOpenModelSettings,
    ]
  );

  return (
    <LiveExtrasContext.Provider value={extrasValue}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="aui-root chat relative flex h-full min-h-0 min-w-0 flex-col bg-[var(--bg)]">
          <ThreadPrimitive.Viewport className="scroll relative flex flex-1 flex-col overflow-y-auto px-4 pt-6 pb-4 sm:px-6">
            <ThreadPrimitive.Empty>
              <ThreadWelcome />
            </ThreadPrimitive.Empty>

            <div className="mx-auto flex w-full max-w-[var(--chat-max)] flex-col gap-2">
              <ThreadPrimitive.Messages
                components={{
                  UserMessage,
                  AssistantMessage,
                }}
              />
            </div>

            <div className="min-h-6 flex-1" />

            <ThreadPrimitive.ScrollToBottom asChild>
              <button
                type="button"
                className="sticky bottom-3 mx-auto flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text-2)] shadow-md transition-all hover:bg-[var(--surface-hover)] hover:text-[var(--text)] disabled:pointer-events-none disabled:opacity-0"
                title="滚动到底部"
              >
                <ArrowDown className="h-4 w-4" />
              </button>
            </ThreadPrimitive.ScrollToBottom>
          </ThreadPrimitive.Viewport>

          <div className="shrink-0 px-4 pt-1 pb-3.5 sm:px-6">
            <ThreadComposer />
            <div className="disclaimer">
              AI 建议须经仿真验证。物理参数来源可在“参数”面板中追溯。
            </div>
          </div>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </LiveExtrasContext.Provider>
  );
};