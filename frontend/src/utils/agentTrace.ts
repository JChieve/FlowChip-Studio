import { getAgentRoleLabel, getAgentRoleMeta } from './agentBoardState';

export interface TraceEvent {
  id: number;
  type: string;
  data: Record<string, unknown>;
}

export interface TraceNode {
  id: string;
  role: string;
  label: string;
  parents: string[];
  level: number;
  state: string;
  activity: string;
  attempt: number;
  revision: number;
  started: number;
  ended?: number;
  output: number;
}

export interface TraceSignal {
  id: number;
  kind: string;
  message: string;
  time: number;
}

export interface RoleCgroupUsage {
  calls: number;
  max_calls: number;
  output_tokens: number;
  max_output_tokens: number;
}

export interface TraceRow {
  id: number;
  node: string;
  label: string;
  time: number;
  title: string;
  detail: string;
  tool: boolean;
  tone: string;
}

const actions: Record<string, string> = {
  submit_design_spec: '提交设计规格', ask_clarification: '请求补充信息', propose_design: '校验几何方案',
  propose_cad_script: '校验参数化脚本', patch_blocks: '更新几何组件', configure_simulation: '配置仿真条件',
  submit_review: '提交审查意见', create: '初始化几何脚本', append: '追加组件', read: '读取几何脚本',
  patch: '局部修改', validate: '校验几何', inspect: '检查几何', save: '保存检查点',
  restore: '恢复已验证版本', finalize: '提交几何方案', pass: '审查通过', cad: '要求修改几何',
  simulation: '要求修改仿真', user: '需要用户确认', build_cad: '生成 CAD 图纸', submit_simulation: '运行仿真',
};
export const statuses: Record<string, string> = {
  queued: '排队中', parsing: '规划中', engineering: '工程执行中', awaiting_confirmation: '等待确认',
  completed: '已完成', needs_input: '等待补充', rejected: '未通过', cancelled: '已停止',
  failed: '失败', rework: '退回修正', running: '执行中', truncated: '输出截断', retry: '重试',
  draft: '几何方案已更新', interrupted: '已中断',
};

export function duration(ms: number) {
  if (ms < 1000) return Math.max(0, Math.floor(ms)) + ' ms';
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s';
  return Math.floor(ms / 60000) + ' 分 ' + Math.floor(ms / 1000 % 60) + ' 秒';
}

function modelDetail(d: Record<string, unknown>) {
  const rows = ['输入 ' + d.input_tokens + ' · 输出 ' + d.output_tokens + ' Tokens · ' + duration(Number(d.duration_ms))];
  if (d.outcome === 'truncated' && d.finish_reason) {
    rows.push('结束原因 ' + d.finish_reason + ' · 本次上限 ' + d.limit + ' · 推理 Tokens ' + (d.reasoning_tokens ?? '未提供'));
    rows.push('正文 ' + d.text_chars + ' 字符 · 工具参数约 ' + d.argument_chars + ' 字符 · 重复片段占比 ' +
      (d.repeat_pct == null ? '样本不足' : d.repeat_pct + '%'));
    if (Array.isArray(d.tool_summary)) {
      if (!d.tool_count) rows.push('未收到工具调用');
      if (Number(d.tool_count) > 5) rows.push('仅列出最后 5 个工具调用');
      for (const t of d.tool_summary) {
        rows.push(t.name + (t.invalid ? ' · 参数未解析 · ' : ' · 参数已解析 · 约 ') + t.chars + ' 字符');
      }
    }
    const source = d.tail_source === 'invalid_args' ? '未解析参数' : d.tail_source === 'text' ? '正文' : '重建参数';
    if (d.tail) rows.push(source + '末尾' + (d.tail_masked ? '（已遮盖）' : '') + ' ' + d.tail);
  }
  return rows.join('\n');
}

export function buildTrace(events: TraceEvent[]) {
  const nodes = new Map<string, TraceNode>();
  const rows: TraceRow[] = [];
  const signals: TraceSignal[] = [];
  const roleUsage: Record<string, RoleCgroupUsage> = {};
  let status = '', steps = 0, used = 0, budget = 0, tools = 0, startedCalls = 0;
  let legacy = false;
  let paused = false;
  const leaves = new Set<string>();
  const seen = new Set<number>();
  const text = (v: unknown) => typeof v === 'string' ? v : '';
  for (const { id, type, data: d } of events) {
    if (seen.has(id)) continue;
    seen.add(id);
    const time = Date.parse(text(d.timestamp));
    if (type === 'agent.signal') {
      const kind = text(d.kind) || 'steer';
      const msg = text(d.message);
      if (kind === 'pause') paused = true;
      else if (kind === 'resume' || kind === 'steer') paused = false;
      signals.push({ id, kind, message: msg, time });
      const sigTitle =
        kind === 'pause' ? '进程已暂停 (SIGSTOP)' : kind === 'resume' ? '进程已恢复 (SIGCONT)' : '用户热插话引导 (SIGUSR1)';
      rows.push({ id, node: '', label: '系统信号', time, title: sigTitle, detail: msg, tone: kind === 'pause' ? 'needs_input' : 'running', tool: false });
      continue;
    }
    const tool = text(d.tool);
    const engineering = type === 'tool.progress';
    const key = engineering ? 'job-' + tool : text(d.task_id);
    const role = engineering ? tool : text(d.agent);
    const phase = text(d.phase);
    const stage = text(d.stage);
    const attempt = Number(d.attempt) || 0;
    const log = (title: string, detail = '', tone = '', isTool = false) => {
      rows.push({ id, node: key, label: nodes.get(key)?.label || '任务', time, title, detail, tone, tool: isTool });
    };
    if (type === 'run.status' || type === 'run.error') {
      status = type === 'run.error' ? 'failed' : text(d.status);
      if (['failed', 'cancelled', 'needs_input', 'completed', 'rejected'].includes(status)) {
        for (const n of nodes.values()) {
          if (!n.ended && n.state === 'running') {
            n.state = status === 'completed' ? 'interrupted' : status;
            n.ended = time;
            n.activity = statuses[n.state];
          }
        }
      }
      log(statuses[status] || status, text(d.code), status);
      continue;
    }
    if (!key || !role) continue;
    let n = nodes.get(key);
    if (!n) {
      const explicit = Array.isArray(d.parents);
      if (!explicit && !engineering) legacy = true;
      const parents = explicit ? (d.parents as unknown[]).map(text).filter(k => nodes.has(k)) : [...leaves];
      // Engineering events and post-solver analysis follow the last workflow frontier.
      if (['analysis','comsol_vision'].includes(role) && !parents.length && nodes.has('job-submit_simulation')) parents.push('job-submit_simulation');
      n = { id: key, role, parents, level: Math.max(-1, ...parents.map(p => nodes.get(p)!.level)) + 1,
        label: engineering ? actions[tool] || tool : role === 'principle_distiller' ? '经验提炼' : getAgentRoleLabel(role),
        state: 'running', activity: '准备中', attempt: 0, revision: 0, started: time, output: 0 };
      nodes.set(key, n);
      parents.forEach(p => leaves.delete(p));
      leaves.add(key);
    }
    n.attempt = Math.max(n.attempt, attempt);
    n.revision = Math.max(n.revision, Number(d.revision) || 0);
    if (engineering) {
      const state = text(d.state);
      if (state === 'running' && n.attempt === 0) {
        tools++;
        n.attempt = 1;
      }
      n.state = state === 'queued' ? 'running' : state;
      n.activity = statuses[state] || state;
      if (n.state !== 'running') n.ended = time;
      log(n.activity, tool + (d.error ? ' · ' + text(d.error) : ''), state, true);
    } else if (type === 'agent.progress') {
      if (typeof d.budget === 'number') {
        steps = Math.max(steps, Number(d.steps));
        used = Number(d.used);
        budget = Number(d.budget);
      }
      if (d.role_usage && typeof d.role_usage === 'object') {
        for (const [rKey, rVal] of Object.entries(d.role_usage as Record<string, Record<string, unknown>>)) {
          if (rVal && typeof rVal === 'object') {
            roleUsage[rKey] = {
              calls: Number(rVal.calls) || 0,
              max_calls: Number(rVal.max_calls) || 0,
              output_tokens: Number(rVal.output_tokens) || 0,
              max_output_tokens: Number(rVal.max_output_tokens) || 0,
            };
          }
        }
      }
      const note = text(d.note);
      if (stage === 'running') {
        if (!legacy || n.activity !== '准备中') continue;
        n.activity = getAgentRoleMeta(role)?.runningCopy || '执行中';
      } else if (stage === 'retry' || stage === 'draft') {
        n.activity = note || statuses[stage];
      } else {
        n.state = stage;
        n.ended = time;
        n.activity = note || statuses[stage] || stage;
      }
      log(n.activity, n.revision ? '修订 #' + n.revision : '', stage);
    } else if (phase === 'vision_skipped') {
      log('图纸复核已跳过', '当前模型不支持图像输入', 'needs_input');
    } else if (phase === 'start') {
      log('开始执行', Array.isArray(d.skills) ? d.skills.join(' · ') : '');
    } else if (phase === 'model_start') {
      startedCalls++;
      steps = Math.max(steps, startedCalls);
      n.activity = getAgentRoleMeta(role)?.runningCopy || '请求模型';
      log(n.activity, '第 ' + attempt + ' 次调用 · 输出上限 ' + d.limit, 'running');
    } else if (phase === 'model_end') {
      const result = text(d.outcome);
      n.output += Number(d.output_tokens) || 0;
      n.activity = result === 'completed' ? '收到模型响应' : '模型' + statuses[result];
      log(n.activity, modelDetail(d), result);
    } else if (phase === 'tool_start' || phase === 'tool_end') {
      const action = text(d.action);
      const start = phase === 'tool_start';
      if (start) tools++;
      const result = start ? 'running' : text(d.outcome);
      const name = actions[action] || actions[tool] || tool;
      n.activity = name + ' · ' + (statuses[result] || result);
      log(n.activity, tool + (action ? '.' + action : '') + (start ? '' : ' · ' + duration(Number(d.duration_ms))), result, true);
    }
  }
  const levels: TraceNode[][] = [];
  for (const n of nodes.values()) (levels[n.level] ??= []).push(n);
  return { levels, nodes, rows, signals, roleUsage, paused, status, steps, used, budget, tools, legacy };
}
