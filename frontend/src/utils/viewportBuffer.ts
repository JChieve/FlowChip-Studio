import type {
  AgentBoard,
  RunSnapshot,
  SimulationJobResponse,
  ToolProgressItem,
} from '../types';
import { getAgentRoleLabel, getTaskStateLabel, isMainArbitrationTask } from './agentBoardState';

export type BufferStepStatus = 'done' | 'active' | 'pending';

export interface BufferStep {
  id: string;
  label: string;
  status: BufferStepStatus;
}

export interface ViewportBufferState {
  kind: 'cad' | 'sim';
  badge: string;
  title: string;
  detail: string;
  steps: BufferStep[];
  startedAt?: string | null;
}

export interface DeriveViewportBuffersInput {
  actionBusy: boolean;
  liveRun: RunSnapshot | null;
  liveBoard: AgentBoard | null;
  liveJob: SimulationJobResponse | null;
  liveTools: ToolProgressItem[];
  hasSimulationRequested: boolean;
}

export interface ViewportBuffers {
  cad: ViewportBufferState | null;
  sim: ViewportBufferState | null;
}

function getActiveRoleHint(
  liveBoard: AgentBoard | null,
  agentProgress?: string | null
): { role: string | null; detail: string | null } {
  const running = liveBoard?.tasks.filter((t) => t.state === 'running') ?? [];
  if (running.length > 0) {
    const active = running[running.length - 1];
    const attemptSuffix = active.attempt > 1 ? `（第 ${active.attempt} 次）` : '';
    const isArb = isMainArbitrationTask(liveBoard?.tasks ?? [], active);
    return {
      role: active.role,
      detail: `${getAgentRoleLabel(active.role)}：${getTaskStateLabel(active, { isArbitration: isArb })}${attemptSuffix}`,
    };
  }
  if (agentProgress?.trim()) {
    return {
      role: null,
      detail: agentProgress.trim(),
    };
  }
  return { role: null, detail: null };
}

function countRoleTasks(liveBoard: AgentBoard | null, roles: string[]): number {
  if (!liveBoard) return 0;
  return liveBoard.tasks.filter((t) => roles.includes(t.role)).length;
}

function latestRoleState(liveBoard: AgentBoard | null, roles: string[]): string | null {
  if (!liveBoard) return null;
  for (let i = liveBoard.tasks.length - 1; i >= 0; i--) {
    if (roles.includes(liveBoard.tasks[i].role)) {
      return liveBoard.tasks[i].state;
    }
  }
  return null;
}

function hasCompletedRole(liveBoard: AgentBoard | null, roles: string[]): boolean {
  if (!liveBoard) return false;
  return liveBoard.tasks.some((t) => roles.includes(t.role) && t.state === 'completed');
}

function hasRunningRole(liveBoard: AgentBoard | null, roles: string[]): boolean {
  if (!liveBoard) return false;
  return liveBoard.tasks.some((t) => roles.includes(t.role) && t.state === 'running');
}

const TERMINAL_RUN_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
  'rejected',
  'needs_input',
]);

export function deriveViewportBuffers(input: DeriveViewportBuffersInput): ViewportBuffers {
  const { actionBusy, liveRun, liveBoard, liveJob, liveTools, hasSimulationRequested } = input;

  const runStatus = liveRun?.status;
  const isTerminalRun = Boolean(runStatus && TERMINAL_RUN_STATUSES.has(runStatus));
  const comsolVisionRunning = hasRunningRole(liveBoard, ['comsol_vision']);
  const analysisRunning = hasRunningRole(liveBoard, ['analysis']);
  const postSolveRunning = comsolVisionRunning || analysisRunning;

  // Terminal run with no new submission in flight: never let stale tool/job states trap the overlay.
  // Only allow postSolveRunning to keep the overlay open when the run itself is completed (not failed/cancelled).
  const activePostSolve = postSolveRunning && (runStatus === 'engineering' || runStatus === 'completed');
  if (isTerminalRun && !actionBusy && !activePostSolve) {
    return { cad: null, sim: null };
  }

  const isRunPlanning =
    runStatus === 'queued' ||
    runStatus === 'parsing' ||
    (actionBusy && (!liveRun || isTerminalRun));
  const isRunEngineering =
    runStatus === 'engineering' ||
    (actionBusy && runStatus === 'awaiting_confirmation');

  const cadTool = isTerminalRun ? undefined : liveTools.find((t) => t.tool === 'build_cad');
  const simTool = isTerminalRun ? undefined : liveTools.find((t) => t.tool === 'submit_simulation');

  const isJobRunning =
    !isTerminalRun && (liveJob?.state === 'queued' || liveJob?.state === 'running');
  const isSimStage =
    !isTerminalRun &&
    (liveJob?.stage === 'submit_simulation' ||
      simTool?.state === 'queued' ||
      simTool?.state === 'running');
  const isCadToolCompleted = cadTool?.state === 'completed' || isSimStage;
  const isCadToolRunning =
    cadTool?.state === 'queued' ||
    cadTool?.state === 'running' ||
    (isJobRunning && liveJob?.stage === 'build_cad');

  const { role: activeRole, detail: activeRoleDetail } = isTerminalRun
    ? { role: null, detail: null }
    : getActiveRoleHint(liveBoard, liveRun?.agentProgress);

  // 1. CAD Viewport Buffer
  let cad: ViewportBufferState | null = null;

  if (isRunPlanning) {
    const activeBoard = isTerminalRun ? null : liveBoard;
    const mainDone = hasCompletedRole(activeBoard, ['main']);
    const cadLatest = latestRoleState(activeBoard, ['cad']);
    const cadDone = cadLatest === 'completed';
    const cadRunning = hasRunningRole(activeBoard, ['cad']) || activeRole === 'cad';
    const visionLatest = latestRoleState(activeBoard, ['cad_vision']);
    const visionDone = visionLatest === 'completed';
    const visionRunning = hasRunningRole(activeBoard, ['cad_vision']) || activeRole === 'cad_vision';
    const simConfigLatest = latestRoleState(activeBoard, ['simulation']);
    const simConfigDone = simConfigLatest === 'completed';
    const simConfigRunning = hasRunningRole(activeBoard, ['simulation']) || activeRole === 'simulation';
    const reviewLatest = latestRoleState(activeBoard, ['review']);
    const reviewDone = reviewLatest === 'completed';
    const reviewRunning =
      hasRunningRole(activeBoard, ['review']) ||
      activeRole === 'review';

    const isCadRework = cadRunning && countRoleTasks(activeBoard, ['cad']) >= 2;
    const isVisionRework = visionRunning && countRoleTasks(activeBoard, ['cad_vision']) >= 2;
    const isReviewRework = reviewRunning && countRoleTasks(activeBoard, ['review']) >= 2;
    const mainArbitrating = Boolean(
      activeBoard?.tasks.some(
        (t) => t.state === 'running' && isMainArbitrationTask(activeBoard.tasks, t)
      )
    );
    const lastTask = activeBoard?.tasks[activeBoard.tasks.length - 1];
    const awaitingMainReview =
      !cadRunning && !visionRunning && !mainArbitrating && lastTask?.role === 'cad_vision' && lastTask.state === 'rework';
    const awaitingCadRework =
      !cadRunning &&
      !visionRunning &&
      !mainArbitrating &&
      lastTask?.state === 'rework' &&
      (lastTask.role === 'main' || lastTask.role === 'review');
    const visionOverruled = Boolean(
      activeBoard &&
        visionLatest === 'rework' &&
        lastTask &&
        lastTask.role === 'main' &&
        lastTask.state === 'completed' &&
        isMainArbitrationTask(activeBoard.tasks, lastTask)
    );

    const steps: BufferStep[] = [
      {
        id: 'parse',
        label: '需求解析',
        status: mainDone || cadRunning || cadDone || visionRunning || mainArbitrating || awaitingMainReview || awaitingCadRework || visionOverruled || simConfigRunning || reviewRunning ? 'done' : 'active',
      },
      {
        id: 'cad',
        label: isCadRework
          ? 'CAD 几何建模（返工重绘）'
          : awaitingCadRework
            ? 'CAD 几何建模（准备返工）'
            : 'CAD 几何建模',
        status: cadRunning || awaitingCadRework ? 'active' : cadDone ? 'done' : mainDone && cadLatest !== 'failed' ? 'active' : 'pending',
      },
      {
        id: 'vision',
        label: mainArbitrating
          ? '图纸复核（总控审核中）'
          : awaitingMainReview
            ? '图纸复核（等待总控审核）'
            : isVisionRework
              ? '图纸复核（复检）'
              : '图纸复核',
        status: cadRunning || awaitingCadRework
          ? 'pending'
          : visionRunning || mainArbitrating || awaitingMainReview
            ? 'active'
            : visionDone || visionOverruled || simConfigRunning || simConfigDone || reviewRunning || reviewDone
              ? 'done'
              : 'pending',
      },
      ...(hasSimulationRequested || simConfigRunning || simConfigDone
        ? [{
            id: 'sim_config',
            label: 'COMSOL 仿真配置',
            status: (cadRunning || awaitingCadRework || visionRunning || mainArbitrating || awaitingMainReview
              ? 'pending'
              : simConfigRunning
                ? 'active'
                : simConfigDone || reviewRunning || reviewDone
                  ? 'done'
                  : 'pending') as BufferStep['status'],
          }]
        : []),
      ...(hasSimulationRequested || simConfigRunning || simConfigDone || reviewRunning || reviewDone
        ? [{
            id: 'review',
            label: isReviewRework ? '工程审查（复审）' : '工程审查',
            status: (cadRunning || awaitingCadRework || visionRunning || mainArbitrating || awaitingMainReview || simConfigRunning
              ? 'pending'
              : reviewRunning
                ? 'active'
                : reviewDone
                  ? 'done'
                  : 'pending') as BufferStep['status'],
          }]
        : []),
    ];

    cad = {
      kind: 'cad',
      badge: 'CAD 生成中',
      title: '正在构建微流控芯片 CAD 预览',
      detail: activeRoleDetail || '正在解析微流控结构参数并生成 2D/3D 几何预览…',
      steps,
      startedAt: isTerminalRun ? null : liveRun?.created_at ?? null,
    };
  } else if (isCadToolRunning || (isRunEngineering && !isCadToolCompleted)) {
    cad = {
      kind: 'cad',
      badge: 'CAD 构建中',
      title: '正在生成标准 CAD 工程图纸',
      detail: '后台几何引擎正在编译精确轮廓、端口拓扑与 DXF / STEP 文件…',
      steps: [
        { id: 'confirm', label: '方案已确认', status: 'done' },
        { id: 'build', label: '几何与端口构建', status: 'active' },
        { id: 'export', label: 'DXF / STEP 输出', status: 'pending' },
      ],
      startedAt: liveJob?.started_at ?? liveJob?.created_at ?? liveRun?.created_at ?? null,
    };
  }

  // 2. Simulation Viewport Buffer
  let sim: ViewportBufferState | null = null;

  if (isRunPlanning) {
    const activeBoard = isTerminalRun ? null : liveBoard;
    const cadRunning = hasRunningRole(activeBoard, ['cad']) || activeRole === 'cad';
    const cadDone = !cadRunning && latestRoleState(activeBoard, ['cad']) === 'completed';
    const simDone = !cadRunning && latestRoleState(activeBoard, ['simulation']) === 'completed';
    const simRunning = !cadRunning && (hasRunningRole(activeBoard, ['simulation']) || activeRole === 'simulation');
    const reviewLatest = latestRoleState(activeBoard, ['review']);
    const reviewDone = !cadRunning && reviewLatest === 'completed';
    const reviewRunning =
      !cadRunning &&
      (hasRunningRole(activeBoard, ['review']) ||
        activeRole === 'review');

    sim = {
      kind: 'sim',
      badge: '仿真准备中',
      title: '正在准备层流仿真参数与边界条件',
      detail:
        activeRole === 'simulation'
          ? activeRoleDetail || 'COMSOL 仿真师正在匹配入口流量与流体物性…'
          : activeRole === 'cad'
            ? '等待 CAD 几何编译完成以提取进出口端口…'
            : activeRoleDetail || '正在同步几何端口并配置层流求解条件…',
      steps: [
        {
          id: 'ports',
          label: '几何与端口提取',
          status: cadDone || simRunning || simDone ? 'done' : 'active',
        },
        {
          id: 'config',
          label: '边界条件配置',
          status: simDone ? 'done' : simRunning || cadDone ? 'active' : 'pending',
        },
        {
          id: 'verify',
          label: '工程审查',
          status: reviewRunning ? 'active' : reviewDone ? 'done' : 'pending',
        },
      ],
      startedAt: isTerminalRun ? null : liveRun?.created_at ?? null,
    };
  } else if (
    isSimStage ||
    postSolveRunning ||
    ((isRunEngineering || isJobRunning) && hasSimulationRequested)
  ) {
    const cadDone = isCadToolCompleted || postSolveRunning;
    const solveDone = postSolveRunning || simTool?.state === 'completed';
    const cvState = latestRoleState(liveBoard, ['comsol_vision']);
    const analysisDone =
      !analysisRunning && latestRoleState(liveBoard, ['analysis']) === 'completed';
    const comsolVisionDone =
      !comsolVisionRunning &&
      (cvState === 'completed' || cvState === 'rework' || analysisRunning || analysisDone);
    const awaitingPostSolve = solveDone && !postSolveRunning && !analysisDone && !isTerminalRun;

    sim = {
      kind: 'sim',
      badge: comsolVisionRunning
        ? '云图审查中'
        : analysisRunning
          ? '结果解读中'
          : awaitingPostSolve
            ? '云图审查准备中'
            : isSimStage
              ? 'COMSOL 求解中'
              : '等待求解',
      title: comsolVisionRunning
        ? '正在审查仿真云图与流场分布'
        : analysisRunning
          ? '正在整理仿真指标与流场分析'
          : awaitingPostSolve
            ? 'COMSOL 求解已收敛，正在启动云图审查'
            : isSimStage
              ? 'COMSOL 层流求解执行中'
              : '等待 CAD 构建完成后启动层流求解',
      detail: comsolVisionRunning
        ? '求解已收敛，正在检查速度/压力/流线云图中的死区与短路异常…'
        : analysisRunning
          ? '求解已收敛，正在生成速度场 / 压力场云图与工程解读…'
          : awaitingPostSolve
            ? '正在加载速度/压力/流线云图并准备多模态复核…'
            : isSimStage
              ? '正在进行网格划分、稳态层流求解与质量守恒校验，请耐心等待…'
              : '正在生成精确 CAD 几何与仿真端口，完成后将自动提交 COMSOL 求解…',
      steps: [
        {
          id: 'cad',
          label: 'CAD 几何与端口',
          status: cadDone ? 'done' : 'active',
        },
        {
          id: 'solve',
          label: 'COMSOL 层流求解',
          status: solveDone ? 'done' : cadDone ? 'active' : 'pending',
        },
        {
          id: 'comsol_vision',
          label: '仿真云图审查',
          status: comsolVisionRunning || awaitingPostSolve ? 'active' : comsolVisionDone ? 'done' : 'pending',
        },
        {
          id: 'analysis',
          label: '仿真结果解读',
          status: analysisRunning ? 'active' : analysisDone ? 'done' : 'pending',
        },
      ],
      startedAt: liveJob?.started_at ?? liveJob?.created_at ?? liveRun?.created_at ?? null,
    };
  }

  return { cad, sim };
}
