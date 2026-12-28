import type {
  AgentBoard,
  AgentMessage,
  AgentMode,
  AgentProgressEvent,
  AgentRole,
  AgentTask,
  RunStatus,
  TaskState,
} from '../types';

export interface AgentRoleMeta {
  id: AgentRole;
  label: string;
  runningCopy: string;
  shortRunningCopy: string;
  purpose: string;
  teamOnly?: boolean;
}

export const AGENT_ROLE_ORDER: AgentRole[] = [
  'main',
  'cad',
  'cad_vision',
  'simulation',
  'comsol_vision',
  'review',
  'audit',
  'analysis',
];

export const AGENT_ROLE_META: Record<AgentRole, AgentRoleMeta> = {
  main: {
    id: 'main',
    label: '设计总控',
    runningCopy: '正在分析需求',
    shortRunningCopy: '分析需求中',
    purpose: '理解设计需求、拆解意图、在参数缺失或意见冲突时追问并汇总结果',
  },
  cad: {
    id: 'cad',
    label: 'CAD 建模师',
    runningCopy: '正在生成并校验几何方案',
    shortRunningCopy: '生成几何中',
    purpose: '根据设计要求生成或修改微流控几何参数，并校验拓扑与尺寸约束',
  },
  cad_vision: {
    id: 'cad_vision',
    label: '图纸复核',
    runningCopy: '正在复核 2D 工程渲染图',
    shortRunningCopy: '图纸复核中',
    purpose: '独立复核 2D 工程渲染图（检查悬空出口、孔洞粘连、微结构方向），需配置多模态模型，纯文本模型自动跳过',
  },
  simulation: {
    id: 'simulation',
    label: 'COMSOL 仿真师',
    runningCopy: '正在匹配端口与仿真条件',
    shortRunningCopy: '配置仿真中',
    purpose: '匹配几何端口并配置层流仿真边界条件（不包含实际求解执行）',
  },
  comsol_vision: {
    id: 'comsol_vision',
    label: '仿真云图诊断',
    runningCopy: '正在诊断仿真云图与流场分布',
    shortRunningCopy: '云图诊断中',
    purpose: '结合图纸复核关注区审查速度/压力/流线云图（排查壁面短路与死区），需配置多模态模型，纯文本自动跳过',
  },
  review: {
    id: 'review',
    label: '工程审查员',
    runningCopy: '正在核对需求与方案',
    shortRunningCopy: '核对需求中',
    purpose: '对照用户输入与历史版本核查候选方案偏差，必要时退回修正',
  },
  audit: {
    id: 'audit',
    label: '独立复核员',
    runningCopy: '正在独立复核工程约束',
    shortRunningCopy: '核对约束中',
    purpose: '并行独立复核几何、端口与工程合理性',
    teamOnly: true,
  },
  analysis: {
    id: 'analysis',
    label: '仿真解读师',
    runningCopy: '正在解读求解指标',
    shortRunningCopy: '解读结果中',
    purpose: '只读解读 COMSOL 求解指标并生成工程分析说明',
  },
};

export interface AgentModeOption {
  value: AgentMode;
  label: string;
  badgeLabel: string;
  description: string;
}

export const AGENT_MODE_OPTIONS: Record<AgentMode, AgentModeOption> = {
  subagents: {
    value: 'subagents',
    label: '专家模式',
    badgeLabel: '专家协作',
    description: '按需调用专业角色，简单问答由设计总控直接完成',
  },
  team: {
    value: 'team',
    label: '团队模式',
    badgeLabel: '团队协作',
    description: '两名审查员并行核对同一份方案，可能增加模型用量',
  },
};

export const TERMINAL_TASK_STATES = new Set<TaskState>([
  'completed',
  'needs_input',
  'rework',
  'failed',
  'cancelled',
]);

export const TERMINAL_RUN_STATUSES = new Set<RunStatus>([
  'completed',
  'failed',
  'rejected',
  'needs_input',
  'cancelled',
]);

export function getAgentRoleLabel(role: string): string {
  if (role === 'principle_distiller') return '经验提炼';
  if (role === 'user') return '用户';
  const meta = AGENT_ROLE_META[role as AgentRole];
  return meta ? meta.label : '协作角色';
}

export function getAgentRoleMeta(role: string): AgentRoleMeta | null {
  return AGENT_ROLE_META[role as AgentRole] ?? null;
}

export function isMainArbitrationTask(
  tasks: readonly Pick<AgentTask, 'id' | 'role'>[],
  task: Pick<AgentTask, 'id' | 'role'>
): boolean {
  if (task.role !== 'main') return false;
  for (const t of tasks) {
    if (t.id === task.id) break;
    if (t.role === 'cad' || t.role === 'cad_vision' || t.role === 'main') {
      return true;
    }
  }
  return false;
}

export function getTaskStateLabel(
  task: Pick<AgentTask, 'role' | 'state' | 'stage'>,
  opts?: { isArbitration?: boolean }
): string {
  const meta = getAgentRoleMeta(task.role);
  if (task.state === 'completed') {
    return task.role === 'simulation' ? '参数已配置' : '已完成';
  }
  if (task.state === 'needs_input') return '需要补充信息';
  if (task.state === 'rework') {
    if (task.role === 'cad_vision' || task.role === 'comsol_vision' || task.role === 'audit') {
      return '提出修改建议';
    }
    return '已退回修正';
  }
  if (task.state === 'failed') return '执行失败';
  if (task.state === 'cancelled') return '已停止';

  // state === 'running'
  if (task.stage === 'retry') {
    switch (task.role) {
      case 'cad':
        return '正在修正几何';
      case 'main':
        return '正在调整方案';
      case 'simulation':
        return '正在修正仿真参数';
      case 'review':
      case 'audit':
        return '正在重试复核';
      case 'analysis':
        return '正在重试解读';
      default:
        return '正在修正输出';
    }
  }
  if (task.stage === 'draft') {
    return task.role === 'cad' ? '正在编辑几何草稿' : meta ? meta.runningCopy : '处理中';
  }
  if (!task.stage || task.stage === 'running') {
    if (opts?.isArbitration && task.role === 'main') return '正在审核修改意见';
    if (task.role === 'principle_distiller') return '正在提炼经验';
    return meta ? meta.runningCopy : '处理中';
  }
  return '处理中';
}

export function getTaskShortStateLabel(
  task: Pick<AgentTask, 'role' | 'state' | 'stage'>,
  opts?: { isArbitration?: boolean }
): string {
  const meta = getAgentRoleMeta(task.role);
  if (task.state === 'completed') {
    return task.role === 'simulation' ? '参数已配置' : '已完成';
  }
  if (task.state === 'needs_input') return '需要补充信息';
  if (task.state === 'rework') {
    if (task.role === 'cad_vision' || task.role === 'comsol_vision' || task.role === 'audit') {
      return '建议修改';
    }
    return '已退回修正';
  }
  if (task.state === 'failed') return '执行失败';
  if (task.state === 'cancelled') return '已停止';
  if (task.stage === 'retry') {
    switch (task.role) {
      case 'cad':
        return '修正几何中';
      case 'main':
        return '调整方案中';
      case 'simulation':
        return '修正参数中';
      case 'review':
      case 'audit':
        return '重试复核中';
      case 'analysis':
        return '重试解读中';
      default:
        return '修正输出中';
    }
  }
  if (task.stage === 'draft') {
    return task.role === 'cad' ? '编辑草稿中' : meta ? meta.shortRunningCopy : '处理中';
  }
  if (!task.stage || task.stage === 'running') {
    if (opts?.isArbitration && task.role === 'main') return '审核意见中';
    if (task.role === 'principle_distiller') return '提炼经验中';
    return meta ? meta.shortRunningCopy : '处理中';
  }
  return '处理中';
}

export function mapStageToTaskState(stage: string): TaskState {
  if (
    stage === 'completed' ||
    stage === 'needs_input' ||
    stage === 'rework' ||
    stage === 'failed' ||
    stage === 'cancelled'
  ) {
    return stage;
  }
  return 'running';
}

export interface BufferedProgressEvent {
  eventId: number;
  event: AgentProgressEvent;
}

export function applyAgentProgressEvent(
  board: AgentBoard,
  event: AgentProgressEvent,
  runId = '',
  runStatus?: RunStatus
): AgentBoard {
  if (!event.task_id) return board;

  const nextState = mapStageToTaskState(event.stage);
  const incomingAttempt =
    typeof event.attempt === 'number' && Number.isFinite(event.attempt)
      ? Math.max(0, Math.floor(event.attempt))
      : 0;

  // Ignore late running/retry events once the run itself is already in a terminal state.
  if (runStatus && TERMINAL_RUN_STATUSES.has(runStatus) && nextState === 'running') {
    return board;
  }

  const existingIdx = board.tasks.findIndex((t) => t.id === event.task_id);
  if (existingIdx >= 0) {
    const existing = board.tasks[existingIdx];
    // Never let an older/late non-terminal event overwrite a finished task.
    if (TERMINAL_TASK_STATES.has(existing.state)) {
      if (nextState === 'running') {
        return board;
      }
      if (incomingAttempt > 0 && existing.attempt > 0 && incomingAttempt < existing.attempt) {
        return board;
      }
    }

    const updatedAttempt = Math.max(existing.attempt, incomingAttempt);
    if (
      existing.state === nextState &&
      existing.stage === event.stage &&
      existing.attempt === updatedAttempt && !event.metrics && !event.note
    ) {
      return board;
    }

    const nextTasks = board.tasks.slice();
    const isTransientNote =
      existing.stage === 'retry' ||
      Boolean(existing.note && /正在|重试|继续生成|耗时过长|长度上限/.test(existing.note));
    const resolvedNote = event.note
      ? event.note
      : (nextState === 'completed' || nextState === 'cancelled') && isTransientNote
        ? undefined
        : existing.note;
    nextTasks[existingIdx] = {
      ...existing,
      metrics: event.metrics ?? existing.metrics,
      note: resolvedNote,
      role: existing.role || event.agent,
      state: nextState,
      stage: nextState === 'running' ? event.stage : undefined,
      attempt: updatedAttempt,
    };
    return { ...board, tasks: nextTasks };
  }

  const newTask: AgentTask = {
    metrics: event.metrics,
    note: event.note,
    id: event.task_id,
    run_id: runId || board.tasks[0]?.run_id || '',
    role: event.agent || 'unknown',
    state: nextState,
    stage: nextState === 'running' ? event.stage : undefined,
    attempt: incomingAttempt,
    skills: [],
    created_at: '',
    finished_at: null,
  };
  return {
    ...board,
    tasks: [...board.tasks, newTask],
  };
}

export function mergeBoardSnapshot(
  snapshot: AgentBoard,
  bufferedEvents: BufferedProgressEvent[] = [],
  runId = '',
  runStatus?: RunStatus,
  previousBoard?: AgentBoard | null
): AgentBoard {
  const prevStageByTaskId = new Map<string, string>();
  if (previousBoard) {
    for (const prevTask of previousBoard.tasks) {
      if (prevTask.state === 'running' && prevTask.stage) {
        prevStageByTaskId.set(prevTask.id, prevTask.stage);
      }
    }
  }

  const seenTaskIds = new Set<string>();
  const tasks: AgentTask[] = [];
  for (const task of snapshot.tasks) {
    if (!task.id || seenTaskIds.has(task.id)) continue;
    seenTaskIds.add(task.id);
    const preservedStage =
      task.state === 'running' ? task.stage || prevStageByTaskId.get(task.id) : undefined;
    tasks.push({
      ...task,
      skills: [...task.skills],
      ...(preservedStage ? { stage: preservedStage } : {}),
    });
  }

  const seenMsgIds = new Set<number>();
  const messages: AgentMessage[] = [];
  for (const msg of snapshot.messages) {
    if (!Number.isFinite(msg.id) || seenMsgIds.has(msg.id)) continue;
    seenMsgIds.add(msg.id);
    messages.push({ ...msg });
  }
  messages.sort((a, b) => a.id - b.id);

  let merged: AgentBoard = {
    mode: snapshot.mode === 'team' ? 'team' : 'subagents',
    tasks,
    messages,
  };

  if (bufferedEvents.length > 0) {
    const ordered = [...bufferedEvents].sort((a, b) => a.eventId - b.eventId);
    const seenEventIds = new Set<number>();
    for (const item of ordered) {
      if (seenEventIds.has(item.eventId)) continue;
      seenEventIds.add(item.eventId);
      merged = applyAgentProgressEvent(merged, item.event, runId, runStatus);
    }
  }

  return merged;
}

export interface AgentBoardSummary {
  modeLabel: string;
  headline: string;
  tone: 'running' | 'completed' | 'warning' | 'error' | 'cancelled';
  runningTasks: AgentTask[];
}

export interface SummarizeAgentBoardOptions {
  /** Whether this run has already entered the post-approval engineering phase (e.g. has a version_id). */
  hasEngineeringPhase?: boolean;
}

/**
 * Count distinct rework rounds without double-counting advisory roles
 * (e.g. cad_vision suggesting a fix followed by main approving rework = 1 round).
 */
export function countReworkRounds(tasks: readonly Pick<AgentTask, 'id' | 'role' | 'state'>[]): number {
  let count = 0;
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (t.state !== 'rework') continue;
    // Post-solve comsol_vision is advisory only and never triggers a rework loop.
    if (t.role === 'comsol_vision') continue;
    // When cad_vision is followed by a chief-engineer arbitration task, let main's state decide.
    if (t.role === 'cad_vision') {
      const next = tasks[i + 1];
      if (next && next.role === 'main') {
        continue;
      }
    }
    count += 1;
  }
  return count;
}

export function summarizeAgentBoard(
  board: AgentBoard,
  runStatus?: RunStatus,
  options?: SummarizeAgentBoardOptions
): AgentBoardSummary {
  const modeLabel =
    board.mode === 'team' ? AGENT_MODE_OPTIONS.team.badgeLabel : AGENT_MODE_OPTIONS.subagents.badgeLabel;
  const tasks = board.tasks;
  const runningTasks = tasks.filter((t) => t.state === 'running');
  const hasEngineeringPhase = Boolean(options?.hasEngineeringPhase);

  if (runningTasks.length > 0) {
    if (runningTasks.length === 2) {
      const roles = new Set(runningTasks.map((t) => t.role));
      if (roles.has('review') && roles.has('audit')) {
        return {
          modeLabel,
          headline: '2 名审查员正在复核',
          tone: 'running',
          runningTasks,
        };
      }
    }
    if (runningTasks.length > 1) {
      const names = runningTasks.map((t) => getAgentRoleLabel(t.role)).join('、');
      return {
        modeLabel,
        headline: `${names} 并行处理中`,
        tone: 'running',
        runningTasks,
      };
    }
    const active = runningTasks[0];
    const attemptSuffix = active.attempt > 1 ? `（第 ${active.attempt} 次）` : '';
    const isArb = isMainArbitrationTask(tasks, active);
    return {
      modeLabel,
      headline: `${getAgentRoleLabel(active.role)} · ${getTaskStateLabel(active, { isArbitration: isArb })}${attemptSuffix}`,
      tone: 'running',
      runningTasks,
    };
  }

  if (tasks.some((t) => t.state === 'failed')) {
    return {
      modeLabel,
      headline: '协作执行异常',
      tone: 'error',
      runningTasks: [],
    };
  }

  if (tasks.some((t) => t.state === 'cancelled')) {
    return {
      modeLabel,
      headline: '协作已停止',
      tone: 'cancelled',
      runningTasks: [],
    };
  }

  if (tasks.some((t) => t.state === 'needs_input')) {
    return {
      modeLabel,
      headline: '需要补充信息',
      tone: 'warning',
      runningTasks: [],
    };
  }

  if (!hasEngineeringPhase && runStatus === 'cancelled') {
    return {
      modeLabel,
      headline: '协作已停止',
      tone: 'cancelled',
      runningTasks: [],
    };
  }

  if (!hasEngineeringPhase && runStatus === 'failed') {
    return {
      modeLabel,
      headline: '协作执行异常',
      tone: 'error',
      runningTasks: [],
    };
  }

  if (!hasEngineeringPhase && runStatus === 'needs_input') {
    return {
      modeLabel,
      headline: '需要补充信息',
      tone: 'warning',
      runningTasks: [],
    };
  }

  if (runStatus === 'awaiting_confirmation') {
    const reworkCount = countReworkRounds(tasks);
    const headline =
      reworkCount > 0
        ? `方案已核对就绪（含 ${reworkCount} 次返工）· 待确认`
        : `方案已核对就绪（${tasks.length} 步）· 待确认`;
    return {
      modeLabel,
      headline,
      tone: 'completed',
      runningTasks: [],
    };
  }

  if (tasks.length > 0) {
    const reworkCount = countReworkRounds(tasks);
    const headline =
      reworkCount > 0
        ? `${tasks.length} 步已完成（含 ${reworkCount} 次返工）`
        : `${tasks.length} 步已完成`;
    return {
      modeLabel,
      headline,
      tone: 'completed',
      runningTasks: [],
    };
  }

  return {
    modeLabel,
    headline: '暂无协作任务',
    tone: 'completed',
    runningTasks: [],
  };
}

export function formatLocalTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatLocalDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return d.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatTaskDuration(
  createdAt: string | null | undefined,
  finishedAt: string | null | undefined
): string {
  if (!createdAt || !finishedAt) return '';
  const start = Date.parse(createdAt);
  const end = Date.parse(finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
  const diffMs = end - start;
  if (diffMs < 1000) return '<1s';
  const totalSec = diffMs / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const mins = Math.floor(totalSec / 60);
  const remSec = Math.round(totalSec % 60);
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

export function computeAuthScope(localMode: boolean, token: string): string {
  if (localMode && !token) return 'local';
  if (!token) return 'anon';
  // Fast non-cryptographic fingerprint to avoid keeping raw tokens in cache keys.
  let h = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `tok_${(h >>> 0).toString(16)}`;
}

export function makeBoardCacheKey(
  apiBase: string,
  authScope: string,
  projectId: string,
  runId: string
): string {
  return `${apiBase || 'same-origin'}|${authScope}|${projectId}|${runId}`;
}

export function findInvalidAgentModelRoles(
  agentModels: Partial<Record<AgentRole, string>>,
  validConfigIds: ReadonlySet<string>
): AgentRole[] {
  const invalid: AgentRole[] = [];
  for (const role of AGENT_ROLE_ORDER) {
    const raw = agentModels[role];
    const cid = raw && raw.includes('::') ? raw.slice(0, raw.indexOf('::')) : raw;
    if (cid && !validConfigIds.has(cid)) {
      invalid.push(role);
    }
  }
  return invalid;
}

export function shouldSyncNewTaskMetadata(
  board: AgentBoard | null | undefined,
  event: AgentProgressEvent,
  runStatus?: RunStatus
): boolean {
  if (!event.task_id) return false;
  const hadTask = Boolean(board?.tasks.some((t) => t.id === event.task_id));
  if (hadTask) return false;
  const nextState = mapStageToTaskState(event.stage);
  if (runStatus && TERMINAL_RUN_STATUSES.has(runStatus) && nextState === 'running') {
    return false;
  }
  return true;
}

export function clampAgentMode(
  current: AgentMode,
  availableModes: readonly AgentMode[]
): AgentMode {
  const valid = availableModes.filter((m): m is AgentMode => m === 'subagents' || m === 'team');
  if (valid.length === 0) return current;
  return valid.includes(current) ? current : valid[0];
}
