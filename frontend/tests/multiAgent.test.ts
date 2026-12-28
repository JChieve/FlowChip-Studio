import test from 'node:test';
import { buildTrace, type TraceEvent } from '../src/utils/agentTrace';
import { classifyModel } from '../src/utils/modelSelection';
import {
  evictConfigHealth,
  formatProbeFailureReason,
  formatQuotaExhaustedHint,
  getModelHealthEntry,
  getModelHealthSnapshot,
  healthStorageKey,
  isQuotaExhaustedError,
  isTransientRateLimitError,
  PerConfigProbeScheduler,
  recordModelHealth,
} from '../src/utils/modelHealth';
import assert from 'node:assert/strict';
import {
  ApiError,
  buildStartAgentRunBody,
  cancelRun,
  computeClientPreview,
  fetchRunAgents,
  getApiBase,
  getDefaultLocalBackendUrl,
  hasCustomApiBase,
  normalizeAgentBoard,
  sanitizeAgentModels,
  setApiBase,
  setDefaultLocalBackendUrl,
  startAgentRun,
  submitDecision,
  subscribeRunEvents,
} from '../src/api';
import {
  STANDARD_CHIP_TEMPLATES,
  FLOW_FOCUSING_DROPLET_DESIGN,
  CROSS_CHANNEL_DESIGN,
  PARALLEL_CHANNELS_DESIGN,
  THREE_LANE_OOC_DESIGN,
  SPIRAL_INERTIAL_SORTING_DESIGN,
} from '../src/presets/standardChips';
import { sanitizeDesignForSubmit } from '../src/utils/designHelpers';
import {
  applyAgentProgressEvent,
  clampAgentMode,
  computeAuthScope,
  findInvalidAgentModelRoles,
  formatLocalTime,
  formatTaskDuration,
  getAgentRoleLabel,
  getTaskShortStateLabel,
  getTaskStateLabel,
  isMainArbitrationTask,
  makeBoardCacheKey,
  mergeBoardSnapshot,
  shouldSyncNewTaskMetadata,
  summarizeAgentBoard,
} from '../src/utils/agentBoardState';
import { deriveViewportBuffers } from '../src/utils/viewportBuffer';
import type { AgentBoard, AgentMessageEvent, AgentProgressEvent, RunSnapshot } from '../src/types';

test('buildStartAgentRunBody serializes team mode and nested agent_models', () => {
  const body = buildStartAgentRunBody(
    {
      message: '沿用当前几何和原流量重新配置仿真',
      thread_id: 'aaaa1111bbbb2222cccc3333dddd4444',
      parent_version_id: '11112222333344445555666677778888',
      model_config_id: '99990000111122223333444455556666',
      model: 'gpt-4o',
      agent_mode: 'team',
      agent_models: {
        simulation: '11111111111111111111111111111111',
        audit: '22222222222222222222222222222222',
      },
    },
    { supportsAgentModes: true, supportedRoles: ['main', 'cad', 'simulation', 'review', 'audit', 'analysis'] }
  );

  assert.equal(body.message, '沿用当前几何和原流量重新配置仿真');
  assert.equal(body.agent_mode, 'team');
  assert.deepEqual(body.agent_models, {
    simulation: '11111111111111111111111111111111',
    audit: '22222222222222222222222222222222',
  });
  assert.equal(body.model_config_id, '99990000111122223333444455556666');
  assert.equal(body.model, 'gpt-4o');
});

test('buildStartAgentRunBody omits empty agent_models and preserves valid composite values while stripping malformed or unknown roles', () => {
  const cleaned = sanitizeAgentModels({
    main: 'cfg123::gpt-4o',
    cad_vision: 'cfg123::gemini-2.5-flash',
    cad: '   ',
    review: 'cfg123::',
    audit: '22222222222222222222222222222222',
    ...({ other: '33333333333333333333333333333333' } as Record<string, string>),
  });
  assert.deepEqual(cleaned, {
    main: 'cfg123::gpt-4o',
    cad_vision: 'cfg123::gemini-2.5-flash',
    audit: '22222222222222222222222222222222',
  });

  const emptyBody = buildStartAgentRunBody(
    {
      message: '纯问答',
      agent_mode: 'subagents',
      agent_models: { cad: '' },
    },
    { supportsAgentModes: true }
  );
  assert.equal(emptyBody.agent_mode, 'subagents');
  assert.equal('agent_models' in emptyBody, false);
});

test('buildStartAgentRunBody omits multi-agent fields for legacy servers', () => {
  const legacyBody = buildStartAgentRunBody(
    {
      message: '设计 T 型芯片',
      agent_mode: 'team',
      agent_models: { audit: '22222222222222222222222222222222' },
    },
    { supportsAgentModes: false }
  );
  assert.deepEqual(legacyBody, { message: '设计 T 型芯片' });
});

test('parallel review and audit tasks coexist without overwriting and summarize cleanly', () => {
  let board: AgentBoard = { mode: 'team', tasks: [], messages: [] };
  board = applyAgentProgressEvent(board, { task_id: 't1', agent: 'main', stage: 'completed', attempt: 1 }, 'run1');
  board = applyAgentProgressEvent(board, { task_id: 't2', agent: 'cad', stage: 'completed', attempt: 1 }, 'run1');
  board = applyAgentProgressEvent(board, { task_id: 't3', agent: 'review', stage: 'running', attempt: 1 }, 'run1');
  board = applyAgentProgressEvent(board, { task_id: 't4', agent: 'audit', stage: 'running', attempt: 1 }, 'run1');

  assert.equal(board.tasks.length, 4);
  assert.deepEqual(
    board.tasks.map((t) => [t.id, t.role, t.state]),
    [
      ['t1', 'main', 'completed'],
      ['t2', 'cad', 'completed'],
      ['t3', 'review', 'running'],
      ['t4', 'audit', 'running'],
    ]
  );

  const summary = summarizeAgentBoard(board, 'parsing');
  assert.equal(summary.modeLabel, '团队协作');
  assert.equal(summary.headline, '2 名审查员正在复核');
  assert.equal(summary.runningTasks.length, 2);
});

test('retry updates attempt in place, rework keeps old task and appends new task', () => {
  let board: AgentBoard = { mode: 'subagents', tasks: [], messages: [] };
  board = applyAgentProgressEvent(board, { task_id: 'cad-1', agent: 'cad', stage: 'running', attempt: 1 }, 'run1');
  board = applyAgentProgressEvent(board, { task_id: 'cad-1', agent: 'cad', stage: 'retry', attempt: 2 }, 'run1');
  assert.equal(board.tasks.length, 1);
  assert.equal(board.tasks[0].state, 'running');
  assert.equal(board.tasks[0].stage, 'retry');
  assert.equal(board.tasks[0].attempt, 2);
  assert.equal(getTaskStateLabel(board.tasks[0]), '正在修正几何');

  board = applyAgentProgressEvent(board, { task_id: 'cad-1', agent: 'cad', stage: 'rework', attempt: 2 }, 'run1');
  board = applyAgentProgressEvent(board, { task_id: 'cad-2', agent: 'cad', stage: 'completed', attempt: 1 }, 'run1');
  board = applyAgentProgressEvent(board, { task_id: 'sim-1', agent: 'simulation', stage: 'completed', attempt: 1 }, 'run1');

  assert.equal(board.tasks.length, 3);
  assert.equal(board.tasks[0].state, 'rework');
  assert.equal(board.tasks[1].id, 'cad-2');
  assert.equal(board.tasks[1].state, 'completed');
  assert.equal(board.tasks[1].attempt, 1);
  assert.equal(getTaskStateLabel(board.tasks[2]), '参数已配置');
});

test('out-of-order and duplicate running events never overwrite terminal tasks', () => {
  const snapshot: AgentBoard = {
    mode: 'team',
    tasks: [
      {
        id: 't1',
        run_id: 'r1',
        role: 'review',
        state: 'completed',
        attempt: 2,
        skills: ['ports'],
        created_at: '2026-12-15T02:00:00Z',
        finished_at: '2026-12-15T02:00:03Z',
      },
      {
        id: 't2',
        run_id: 'r1',
        role: 'audit',
        state: 'cancelled',
        attempt: 1,
        skills: [],
        created_at: '2026-12-15T02:00:00Z',
        finished_at: '2026-12-15T02:00:02Z',
      },
    ],
    messages: [
      { id: 2, run_id: 'r1', sender: 'audit', recipient: 'main', body: 'msg 2', created_at: '2026-12-15T02:00:02Z' },
      { id: 1, run_id: 'r1', sender: 'review', recipient: 'main', body: 'msg 1', created_at: '2026-12-15T02:00:01Z' },
      { id: 2, run_id: 'r1', sender: 'audit', recipient: 'main', body: 'msg 2', created_at: '2026-12-15T02:00:02Z' },
    ],
  };

  const merged = mergeBoardSnapshot(
    snapshot,
    [
      { eventId: 12, event: { task_id: 't1', agent: 'review', stage: 'running', attempt: 1 } },
      { eventId: 11, event: { task_id: 't2', agent: 'audit', stage: 'retry', attempt: 1 } },
      { eventId: 13, event: { task_id: 't3', agent: 'cad', stage: 'running', attempt: 1 } },
    ],
    'r1',
    'cancelled'
  );

  assert.equal(merged.tasks.length, 2);
  assert.equal(merged.tasks[0].state, 'completed');
  assert.equal(merged.tasks[0].attempt, 2);
  assert.deepEqual(merged.tasks[0].skills, ['ports']);
  assert.equal(merged.tasks[1].state, 'cancelled');
  assert.deepEqual(
    merged.messages.map((m) => m.id),
    [1, 2]
  );
});

test('unknown role and stage fall back safely and missing timestamps stay blank', () => {
  assert.equal(getAgentRoleLabel('custom_agent'), '协作角色');
  assert.equal(getAgentRoleLabel('user'), '用户');
  assert.equal(
    getTaskStateLabel({ role: 'custom_agent', state: 'running', stage: 'mystery_stage' }),
    '处理中'
  );
  assert.equal(formatLocalTime(''), '');
  assert.equal(formatLocalTime(null), '');
  assert.equal(formatTaskDuration('', '2026-12-15T02:00:02Z'), '');
  assert.equal(formatTaskDuration('2026-12-15T02:00:00Z', '2026-12-15T02:00:02.5Z'), '2.5s');
});

test('vision rework vs chief engineer arbitration labels stay distinct', () => {
  const tasks = [
    { id: 't1', role: 'main' as const },
    { id: 't2', role: 'cad' as const },
    { id: 't3', role: 'cad_vision' as const },
    { id: 't4', role: 'main' as const },
  ];
  assert.equal(isMainArbitrationTask(tasks, tasks[0]), false);
  assert.equal(isMainArbitrationTask(tasks, tasks[3]), true);

  assert.equal(
    getTaskShortStateLabel({ role: 'cad_vision', state: 'rework', stage: 'rework' }),
    '建议修改'
  );
  assert.equal(
    getTaskStateLabel({ role: 'cad_vision', state: 'rework', stage: 'rework' }),
    '提出修改建议'
  );
  assert.equal(
    getTaskShortStateLabel({ role: 'main', state: 'rework', stage: 'rework' }, { isArbitration: true }),
    '已退回修正'
  );
  assert.equal(
    getTaskShortStateLabel({ role: 'main', state: 'running', stage: 'running' }, { isArbitration: true }),
    '审核意见中'
  );
  assert.equal(
    getTaskStateLabel({ role: 'main', state: 'running', stage: 'running' }, { isArbitration: true }),
    '正在审核修改意见'
  );
  // Role-specific retry copy
  assert.equal(getTaskStateLabel({ role: 'main', state: 'running', stage: 'retry' }), '正在调整方案');
  assert.equal(getTaskShortStateLabel({ role: 'main', state: 'running', stage: 'retry' }), '调整方案中');
  assert.equal(getTaskStateLabel({ role: 'cad', state: 'running', stage: 'retry' }), '正在修正几何');
  assert.equal(getTaskShortStateLabel({ role: 'cad', state: 'running', stage: 'retry' }), '修正几何中');
  assert.equal(getTaskStateLabel({ role: 'simulation', state: 'running', stage: 'retry' }), '正在修正仿真参数');
  assert.equal(getTaskStateLabel({ role: 'review', state: 'running', stage: 'retry' }), '正在重试复核');
  assert.equal(getTaskStateLabel({ role: 'audit', state: 'rework', stage: 'rework' }), '提出修改建议');
  assert.equal(getTaskShortStateLabel({ role: 'audit', state: 'rework', stage: 'rework' }), '建议修改');
  assert.equal(getTaskStateLabel({ role: 'analysis', state: 'running', stage: 'retry' }), '正在重试解读');
  assert.equal(getTaskStateLabel({ role: 'principle_distiller', state: 'running', stage: 'running' }), '正在提炼经验');

  // Stale in-progress retry note clears when task completes without a final note
  let b: AgentBoard = { mode: 'subagents', tasks: [], messages: [] };
  b = applyAgentProgressEvent(b, { task_id: 'm1', agent: 'main', stage: 'retry', attempt: 2, note: '方案校验未通过，正在调整' }, 'r1');
  assert.equal(b.tasks[0].note, '方案校验未通过，正在调整');
  b = applyAgentProgressEvent(b, { task_id: 'm1', agent: 'main', stage: 'completed', attempt: 2 }, 'r1');
  assert.equal(b.tasks[0].note, undefined);

  // Vision rework + main arbitration rework counts as 1 rework round, not 2
  const summary = summarizeAgentBoard(
    {
      mode: 'subagents',
      tasks: [
        { id: 't1', run_id: 'r1', role: 'main', state: 'completed', attempt: 1, skills: [], created_at: 't', finished_at: 't2' },
        { id: 't2', run_id: 'r1', role: 'cad', state: 'completed', attempt: 1, skills: [], created_at: 't', finished_at: 't2' },
        { id: 't3', run_id: 'r1', role: 'cad_vision', state: 'rework', attempt: 1, skills: [], created_at: 't', finished_at: 't2' },
        { id: 't4', run_id: 'r1', role: 'main', state: 'rework', attempt: 1, skills: [], created_at: 't', finished_at: 't2' },
        { id: 't5', run_id: 'r1', role: 'cad', state: 'completed', attempt: 1, skills: [], created_at: 't', finished_at: 't2' },
      ],
      messages: [],
    },
    'awaiting_confirmation'
  );
  assert.equal(summary.headline, '方案已核对就绪（含 1 次返工）· 待确认');
});

test('cache keys isolate by server, identity, project, and run without leaking tokens', () => {
  const secretA = 'super-secret-token-aaaaaaaaaaaaaaaaaaaaaaaa';
  const secretB = 'super-secret-token-bbbbbbbbbbbbbbbbbbbbbbbb';
  const scopeA = computeAuthScope(false, secretA);
  const scopeB = computeAuthScope(false, secretB);
  assert.notEqual(scopeA, scopeB);
  assert.equal(scopeA.includes('super-secret'), false);

  const key1 = makeBoardCacheKey('https://a.example', scopeA, 'p1', 'r1');
  const key2 = makeBoardCacheKey('https://b.example', scopeA, 'p1', 'r1');
  const key3 = makeBoardCacheKey('https://a.example', scopeB, 'p1', 'r1');
  const key4 = makeBoardCacheKey('https://a.example', scopeA, 'p2', 'r1');
  assert.equal(new Set([key1, key2, key3, key4]).size, 4);
});

test('findInvalidAgentModelRoles flags deleted model configs', () => {
  const invalid = findInvalidAgentModelRoles(
    {
      main: 'cfg-valid',
      audit: 'cfg-deleted',
      simulation: 'cfg-also-deleted',
    },
    new Set(['cfg-valid'])
  );
  assert.deepEqual(invalid, ['simulation', 'audit']);
});

test('normalizeAgentBoard handles malformed inputs safely', () => {
  const board = normalizeAgentBoard({
    mode: 'team',
    tasks: [
      { id: 't1', run_id: 'r1', role: 'audit', state: 'completed', attempt: 1, skills: ['pressure'], created_at: 't', finished_at: 't2' },
      { id: '', run_id: 'r1', role: 'bad' },
    ],
    messages: [
      { id: 5, run_id: 'r1', sender: 'audit', recipient: 'main', body: 'line1\nline2', created_at: 't' },
      { id: 5, run_id: 'r1', sender: 'audit', recipient: 'main', body: 'dup', created_at: 't' },
    ],
  });
  assert.equal(board.mode, 'team');
  assert.equal(board.tasks.length, 1);
  assert.equal(board.messages.length, 1);
  assert.equal(board.messages[0].body, 'line1\nline2');
});

test('startAgentRun, fetchRunAgents and subscribeRunEvents handle SSE deduplication and reconnect', async () => {
  const storageMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
  };
  (globalThis as Record<string, unknown>).localStorage = mockStorage;
  (globalThis as Record<string, unknown>).sessionStorage = mockStorage;

  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | null = null;
  let capturedIdempotencyKey: string | null = null;
  let sseCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/projects/p1/agent-runs')) {
      capturedBody = JSON.parse(String(init?.body || '{}'));
      capturedIdempotencyKey = (init?.headers as Record<string, string>)['Idempotency-Key'] ?? null;
      return new Response(
        JSON.stringify({
          id: 'run1',
          project_id: 'p1',
          thread_id: 'run1',
          status: 'queued',
          answer: null,
          error: null,
          version_id: null,
          parent_version_id: null,
          pending: null,
          job_id: null,
          last_event_id: 0,
          created_at: '2026-12-15T02:00:00Z',
        }),
        { status: 202, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/api/runs/run1/agents')) {
      return new Response(
        JSON.stringify({
          mode: 'team',
          tasks: [
            {
              id: 't1',
              run_id: 'run1',
              role: 'audit',
              state: 'completed',
              attempt: 1,
              skills: ['ports'],
              created_at: '2026-12-15T02:00:00Z',
              finished_at: '2026-12-15T02:00:01Z',
            },
          ],
          messages: [
            {
              id: 1,
              run_id: 'run1',
              sender: 'audit',
              recipient: 'main',
              body: '端口匹配正常',
              created_at: '2026-12-15T02:00:01Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/api/runs/run1/events')) {
      sseCalls += 1;
      if (sseCalls === 1) {
        return new Response(null, { status: 409 });
      }
      const ssePayload = [
        'id: 2\nevent: agent.progress\ndata: {"task_id":"t1","agent":"audit","stage":"running","attempt":1}\n\n',
        'id: 2\nevent: agent.progress\ndata: {"task_id":"t1","agent":"audit","stage":"running","attempt":1}\n\n',
        'id: 3\nevent: agent.message\ndata: {"sender":"audit","recipient":"main","message_id":1}\n\n',
        'id: 4\nevent: run.status\ndata: {"status":"completed"}\n\n',
      ].join('');
      return new Response(ssePayload, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    if (url.endsWith('/api/runs/run1')) {
      return new Response(
        JSON.stringify({
          id: 'run1',
          project_id: 'p1',
          thread_id: 'run1',
          status: 'parsing',
          answer: null,
          error: null,
          version_id: null,
          parent_version_id: null,
          pending: null,
          job_id: null,
          last_event_id: 1,
          created_at: '2026-12-15T02:00:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  try {
    await startAgentRun(
      'p1',
      {
        message: '核对芯片',
        agent_mode: 'team',
        agent_models: { audit: '22222222222222222222222222222222' },
      },
      'idem-key-12345678',
      { supportsAgentModes: true }
    );
    assert.equal(capturedIdempotencyKey, 'idem-key-12345678');
    assert.deepEqual(capturedBody, {
      message: '核对芯片',
      agent_mode: 'team',
      agent_models: { audit: '22222222222222222222222222222222' },
    });

    const board = await fetchRunAgents('run1');
    assert.equal(board.mode, 'team');
    assert.equal(board.tasks[0].role, 'audit');
    assert.equal(board.messages[0].body, '端口匹配正常');

    const progressEvents: AgentProgressEvent[] = [];
    const messageEvents: AgentMessageEvent[] = [];
    let reconnects = 0;
    let completedStatus = '';

    await new Promise<void>((resolve) => {
      const stop = subscribeRunEvents('run1', 0, {
        onAgentProgressEvent: (ev) => progressEvents.push(ev),
        onAgentMessageEvent: (ev) => messageEvents.push(ev),
        onReconnect: () => {
          reconnects += 1;
        },
        onStatus: (status) => {
          completedStatus = status;
          if (status === 'completed') {
            stop();
            resolve();
          }
        },
      });
    });

    assert.equal(progressEvents.length, 1); // duplicate SSE id=2 ignored
    assert.equal(progressEvents[0].agent, 'audit');
    assert.equal(messageEvents.length, 1);
    assert.equal(messageEvents[0].message_id, 1);
    assert.ok(reconnects >= 1);
    assert.equal(completedStatus, 'completed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('cancelRun, submitDecision, and MODEL_CONFIG_NOT_FOUND preserve API contracts', async () => {
  const storageMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => storageMap.set(k, v),
    removeItem: (k: string) => storageMap.delete(k),
  };
  (globalThis as Record<string, unknown>).localStorage = mockStorage;
  (globalThis as Record<string, unknown>).sessionStorage = mockStorage;

  const originalFetch = globalThis.fetch;
  const decisionKeys: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/projects/p1/agent-runs')) {
      return new Response(JSON.stringify({ detail: 'MODEL_CONFIG_NOT_FOUND' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/api/runs/run-cancel/cancel')) {
      return new Response(
        JSON.stringify({
          id: 'run-cancel',
          project_id: 'p1',
          thread_id: 'run-cancel',
          status: 'cancelled',
          answer: null,
          error: 'USER_CANCELLED',
          version_id: null,
          parent_version_id: null,
          pending: null,
          job_id: null,
          last_event_id: 5,
          created_at: '2026-12-15T02:00:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/api/runs/run-dec/decisions')) {
      const hdrs = init?.headers as Record<string, string>;
      decisionKeys.push(hdrs['Idempotency-Key']);
      return new Response(
        JSON.stringify({
          id: 'run-dec',
          project_id: 'p1',
          thread_id: 'run-dec',
          status: 'engineering',
          answer: null,
          error: null,
          version_id: 'ver1',
          parent_version_id: null,
          pending: null,
          job_id: 'job1',
          last_event_id: 6,
          created_at: '2026-12-15T02:00:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  try {
    await assert.rejects(
      () =>
        startAgentRun(
          'p1',
          { message: 'test', agent_mode: 'team', agent_models: { audit: 'deadbeefdeadbeefdeadbeefdeadbeef' } },
          undefined,
          { supportsAgentModes: true }
        ),
      (err: unknown) => err instanceof ApiError && err.status === 404 && err.detail === 'MODEL_CONFIG_NOT_FOUND'
    );

    const cancelled = await cancelRun('run-cancel');
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.error, 'USER_CANCELLED');

    const decided = await submitDecision(
      'run-dec',
      { decision_id: 'dec-1', decision: 'approve' },
      'same-decision-key-1234'
    );
    assert.equal(decided.status, 'engineering');
    assert.deepEqual(decisionKeys, ['same-decision-key-1234']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('summarizeAgentBoard reflects board.mode accurately for history and awaiting_confirmation', () => {
  const teamBoard: AgentBoard = {
    mode: 'team',
    tasks: [
      { id: 't1', run_id: 'r1', role: 'main', state: 'completed', attempt: 1, skills: [], created_at: '', finished_at: null },
      { id: 't2', run_id: 'r1', role: 'cad', state: 'rework', attempt: 1, skills: [], created_at: '', finished_at: null },
      { id: 't3', run_id: 'r1', role: 'cad', state: 'completed', attempt: 1, skills: [], created_at: '', finished_at: null },
    ],
    messages: [],
  };
  const awaiting = summarizeAgentBoard(teamBoard, 'awaiting_confirmation');
  assert.equal(awaiting.modeLabel, '团队协作');
  assert.match(awaiting.headline, /含 1 次返工/);

  const expertBoard: AgentBoard = {
    mode: 'subagents',
    tasks: [
      { id: 't4', run_id: 'r2', role: 'main', state: 'needs_input', attempt: 1, skills: [], created_at: '', finished_at: null },
    ],
    messages: [],
  };
  const conflict = summarizeAgentBoard(expertBoard, 'needs_input');
  assert.equal(conflict.modeLabel, '专家协作');
  assert.equal(conflict.tone, 'warning');
  assert.equal(conflict.headline, '需要补充信息');
});

test('SSE normal EOF preserves cursor (does not skip events with snap.last_event_id) and supports CRLF + trailing frame', async () => {
  const storageMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
  };
  (globalThis as Record<string, unknown>).localStorage = mockStorage;
  (globalThis as Record<string, unknown>).sessionStorage = mockStorage;

  const originalFetch = globalThis.fetch;
  const seenAfterParams: string[] = [];
  let sseAttempt = 0;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/runs/run-eof/events')) {
      sseAttempt += 1;
      const match = url.match(/after=(\d+)/);
      if (match) seenAfterParams.push(match[1]);

      if (sseAttempt === 1) {
        // Send CRLF frame id=1 then end stream prematurely before terminal status
        return new Response(
          'id: 1\r\nevent: agent.progress\r\ndata: {"task_id":"t1","agent":"cad","stage":"running","attempt":1}\r\n\r\n',
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
        );
      }
      // Second connection must resume with after=1 (not after=3 from snapshot),
      // and includes a trailing frame without final blank line
      const secondPayload =
        'id: 2\r\nevent: tool.progress\r\ndata: {"tool":"build_cad","state":"completed","job_id":"job-1"}\r\n\r\n' +
        'id: 3\r\nevent: run.status\r\ndata: {"status":"completed"}';
      return new Response(secondPayload, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    if (url.endsWith('/api/runs/run-eof')) {
      // Snapshot already moved ahead to last_event_id=3 while run is still non-terminal
      return new Response(
        JSON.stringify({
          id: 'run-eof',
          project_id: 'p1',
          thread_id: 'run-eof',
          status: 'engineering',
          answer: null,
          error: null,
          version_id: 'v1',
          parent_version_id: null,
          pending: null,
          job_id: 'job-1',
          last_event_id: 3,
          created_at: '2026-12-15T02:00:00Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  try {
    const tools: string[] = [];
    const progressIds: number[] = [];
    let finalStatus = '';

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('SSE EOF test timed out')), 3000);
      const stop = subscribeRunEvents('run-eof', 0, {
        onAgentProgressEvent: (_ev, id) => progressIds.push(id),
        onToolProgress: (ev) => tools.push(`${ev.tool}:${ev.state}`),
        onStatus: (status) => {
          finalStatus = status;
          if (status === 'completed') {
            clearTimeout(timeout);
            stop();
            resolve();
          }
        },
      });
    });

    assert.deepEqual(seenAfterParams, ['0', '1']);
    assert.deepEqual(progressIds, [1]);
    assert.deepEqual(tools, ['build_cad:completed']);
    assert.equal(finalStatus, 'completed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SSE stops retrying immediately on permanent 401/403/404 errors', async () => {
  const storageMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
  };
  (globalThis as Record<string, unknown>).localStorage = mockStorage;
  (globalThis as Record<string, unknown>).sessionStorage = mockStorage;

  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = (async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ detail: 'Unauthorized' }), { status: 401 });
  }) as typeof fetch;

  try {
    const errors: unknown[] = [];
    await new Promise<void>((resolve) => {
      subscribeRunEvents('run-401', 0, {
        onConnectionError: (err) => {
          errors.push(err);
          setTimeout(resolve, 60);
        },
      });
    });

    assert.equal(fetchCount, 1);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof ApiError && errors[0].status === 401);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('truncated trace distinguishes missing reasoning usage and malformed arguments', () => {
  const trace = buildTrace(['start','model_end'].map((phase, id) => ({
    id, type: 'agent.trace', data: { phase, task_id: 'a', agent: 'cad', outcome:'truncated',
      finish_reason:'length', limit:8192, input_tokens:100, output_tokens:8192, duration_ms:1000,
      text_chars:0, argument_chars:42, tool_count:1, tool_summary:[{name:'cad_workspace',invalid:true,chars:42}] },
  })));
  const detail = trace.rows[1].detail;
  assert.match(detail, /推理 Tokens 未提供/);
  assert.match(detail, /cad_workspace · 参数未解析 · 42 字符/);
});

test('execution trace preserves parallel review, rework, live steps and cancellation', () => {
  const records: TraceEvent[] = [];
  const push = (data: Record<string, unknown>, type = 'agent.trace') =>
    records.push({ id: records.length + 1, type, data: { timestamp: new Date().toISOString(), ...data } });
  for (const [id, role, parents] of [
    ['a','main',[]], ['b','cad',['a']], ['c','review',['b']], ['d','audit',['b']], ['e','cad',['c','d']],
  ]) push({ task_id: id, agent: role, parents, phase: 'start' });
  const cad = { task_id: 'e', agent: 'cad', tool: 'cad_workspace', action: 'patch', attempt: 2 };
  push({...cad, phase:'tool_start'});
  const live = buildTrace([...records, records[5]]);
  assert.deepEqual(live.levels.map(group => group.length), [1,1,2,1]);
  assert.equal(live.tools, 1);
  assert.match(live.nodes.get('e')!.activity, /局部修改/);
  push({...cad, phase:'tool_end', duration_ms: 23, outcome:'rejected'});
  push({status:'cancelled'}, 'run.status');
  const final = buildTrace(records);
  assert.equal(final.nodes.get('e')!.state, 'cancelled');
  assert.match(final.rows.filter(r => r.tool)[1].detail, /23 ms/);
});

test('unlimited output still reports usage after reload and in live trace', () => {
  const metrics = { used: 81920, budget: 0, steps: 10, max_steps: 20, revision: 2 };
  const board = normalizeAgentBoard({ tasks: [{ id: 'c', role: 'cad', metrics }] });
  assert.deepEqual(board.tasks[0].metrics, metrics);
  const trace = buildTrace([{ id: 1, type: 'agent.progress',
    data: { task_id: 'c', agent: 'cad', stage: 'completed', ...metrics } }]);
  assert.equal(trace.used, 81920);
  assert.equal(trace.steps, 10);
});

test('board keeps draft revision and latest output usage across events and reload', () => {
  const metrics = { used: 2031, budget: 65536, steps: 3, max_steps: 20, revision: 2 };
  const board = normalizeAgentBoard({ tasks: [{ id: 'c', role: 'cad', metrics, note: '已局部修改' }] });
  assert.deepEqual(board.tasks[0].metrics, metrics);
  const next = applyAgentProgressEvent(board, {
    task_id: 'c', agent: 'cad', stage: 'completed', attempt: 3, metrics: { ...metrics, used: 2210 },
  });
  assert.equal(next.tasks[0].note, '已局部修改');
  assert.equal(next.tasks[0].metrics?.used, 2210);
});

test('computeClientPreview supports all 15 modular and blocks standard templates with accurate ports and holes', () => {
  for (const tpl of STANDARD_CHIP_TEMPLATES) {
    const preview = computeClientPreview(tpl.design);
    assert.equal(preview.unit, 'um', `template ${tpl.name} unit`);
    assert.ok(Array.isArray(preview.shapes) && preview.shapes.length > 0, `template ${tpl.name} shapes`);
    assert.ok(preview.outline.length >= 3, `template ${tpl.name} outline`);
    assert.ok(preview.ports.length >= 2, `template ${tpl.name} ports >= 2`);
    for (const shape of preview.shapes) {
      assert.ok(shape.exterior.length >= 3, `template ${tpl.name} exterior ring`);
      for (const [x, y] of shape.exterior) {
        assert.ok(Number.isFinite(x) && Number.isFinite(y), `template ${tpl.name} finite coords`);
      }
    }
  }

  const ff = computeClientPreview(FLOW_FOCUSING_DROPLET_DESIGN);
  assert.equal(ff.ports.length, 4); // inlet_1 + top + bottom + outlet

  const cross = computeClientPreview(CROSS_CHANNEL_DESIGN);
  assert.equal(cross.ports.length, 4);

  const parallel = computeClientPreview(PARALLEL_CHANNELS_DESIGN);
  assert.equal(parallel.ports.length, 8); // 2 ports * 4 replicated lanes

  const ooc = computeClientPreview(THREE_LANE_OOC_DESIGN);
  assert.equal(ooc.ports.length, 6);
  const totalHoles = (ooc.shapes || []).reduce((sum, s) => sum + s.holes.length, 0);
  assert.equal(totalHoles, 22); // 11 top + 11 bottom pillars punched as holes

  const spiral = computeClientPreview(SPIRAL_INERTIAL_SORTING_DESIGN);
  assert.equal(spiral.ports.length, 3);
  assert.ok((spiral.shapes || []).length > 20);
});

test('custom local backend URL and custom apiBase detection do not overwrite explicit remote config', () => {
  const storageMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storageMap.set(k, v);
    },
    removeItem: (k: string) => {
      storageMap.delete(k);
    },
  };
  (globalThis as Record<string, unknown>).localStorage = mockStorage;
  (globalThis as Record<string, unknown>).sessionStorage = mockStorage;

  setDefaultLocalBackendUrl('http://127.0.0.1:19876/');
  assert.equal(getDefaultLocalBackendUrl(), 'http://127.0.0.1:19876');
  assert.equal(hasCustomApiBase(), false);

  setApiBase('https://remote.flowchip.example/');
  assert.equal(hasCustomApiBase(), true);
  assert.equal(getApiBase(), 'https://remote.flowchip.example');

  setApiBase('');
  assert.equal(hasCustomApiBase(), false);
});

test('decision idempotency fingerprint changes when edited parameters or decision_id change', () => {
  const baseDesign = sanitizeDesignForSubmit({
    chip_type: 'straight',
    geometry: {
      unit: 'um',
      channel_height: 50,
      continuous_channel_width: 100,
      continuous_channel_length: 1000,
      outlet_width: 100,
      outlet_length: 1000,
    },
    simulation: null,
  });
  const editedDesign = sanitizeDesignForSubmit({
    ...baseDesign,
    geometry: { ...baseDesign.geometry, continuous_channel_width: 150 },
  });

  const fp1 = JSON.stringify({ runId: 'r1', decisionId: 'd1', decision: 'approve', parameters: baseDesign });
  const fp2 = JSON.stringify({ runId: 'r1', decisionId: 'd1', decision: 'approve', parameters: editedDesign });
  const fp3 = JSON.stringify({ runId: 'r1', decisionId: 'd2', decision: 'approve', parameters: baseDesign });

  assert.notEqual(fp1, fp2);
  assert.notEqual(fp1, fp3);
});

test('shouldSyncNewTaskMetadata detects new tasks synchronously outside React state updaters and ignores late terminal events', () => {
  assert.equal(
    shouldSyncNewTaskMetadata(null, { task_id: 't1', agent: 'cad', stage: 'running', attempt: 1 }, 'parsing'),
    true
  );
  const existingBoard: AgentBoard = {
    mode: 'team',
    tasks: [
      {
        id: 't1',
        run_id: 'r1',
        role: 'cad',
        state: 'running',
        attempt: 1,
        skills: [],
        created_at: '',
        finished_at: null,
      },
    ],
    messages: [],
  };
  // Already tracked task does not need duplicate metadata sync
  assert.equal(
    shouldSyncNewTaskMetadata(existingBoard, { task_id: 't1', agent: 'cad', stage: 'retry', attempt: 2 }, 'parsing'),
    false
  );
  // Brand new parallel audit task triggers metadata sync
  assert.equal(
    shouldSyncNewTaskMetadata(existingBoard, { task_id: 't2', agent: 'audit', stage: 'running', attempt: 1 }, 'parsing'),
    true
  );
  // Late running event after run is cancelled is ignored
  assert.equal(
    shouldSyncNewTaskMetadata(existingBoard, { task_id: 't3', agent: 'review', stage: 'running', attempt: 1 }, 'cancelled'),
    false
  );
});

test('clampAgentMode aligns mode to server-supported agent_modes', () => {
  assert.equal(clampAgentMode('subagents', ['team']), 'team');
  assert.equal(clampAgentMode('team', ['subagents']), 'subagents');
  assert.equal(clampAgentMode('team', ['subagents', 'team']), 'team');
  assert.equal(clampAgentMode('subagents', []), 'subagents');
});

test('summarizeAgentBoard does not mark completed collaboration as failed when post-approval engineering fails', () => {
  const completedBoard: AgentBoard = {
    mode: 'team',
    tasks: [
      { id: 't1', run_id: 'r1', role: 'main', state: 'completed', attempt: 1, skills: [], created_at: '', finished_at: '' },
      { id: 't2', run_id: 'r1', role: 'cad', state: 'completed', attempt: 1, skills: [], created_at: '', finished_at: '' },
      { id: 't3', run_id: 'r1', role: 'simulation', state: 'completed', attempt: 1, skills: ['ports'], created_at: '', finished_at: '' },
      { id: 't4', run_id: 'r1', role: 'review', state: 'completed', attempt: 1, skills: ['ports'], created_at: '', finished_at: '' },
      { id: 't5', run_id: 'r1', role: 'audit', state: 'completed', attempt: 1, skills: ['ports'], created_at: '', finished_at: '' },
    ],
    messages: [],
  };

  // Engineering failed (e.g. SOLVER_NOT_CONFIGURED) after collaboration finished
  const afterEngineeringFail = summarizeAgentBoard(completedBoard, 'failed', { hasEngineeringPhase: true });
  assert.equal(afterEngineeringFail.tone, 'completed');
  assert.equal(afterEngineeringFail.headline, '5 步已完成');

  // Pre-approval failure without a failed task still surfaces as collaboration error
  const beforeApprovalFail = summarizeAgentBoard(completedBoard, 'failed', { hasEngineeringPhase: false });
  assert.equal(beforeApprovalFail.tone, 'error');
  assert.equal(beforeApprovalFail.headline, '协作执行异常');

  // If an agent task itself (e.g. post-solve analysis) failed, still report error
  const failedTaskBoard: AgentBoard = {
    ...completedBoard,
    tasks: [
      ...completedBoard.tasks,
      { id: 't6', run_id: 'r1', role: 'analysis', state: 'failed', attempt: 1, skills: [], created_at: '', finished_at: '' },
    ],
  };
  const taskFailed = summarizeAgentBoard(failedTaskBoard, 'failed', { hasEngineeringPhase: true });
  assert.equal(taskFailed.tone, 'error');
  assert.equal(taskFailed.headline, '协作执行异常');
});

test('deriveViewportBuffers shows CAD and simulation buffers during planning/engineering and clears on completion or failure', () => {
  const baseRun: RunSnapshot = {
    id: 'run1',
    project_id: 'p1',
    thread_id: 'th1',
    parent_version_id: null,
    version_id: null,
    answer: null,
    status: 'parsing',
    error: null,
    pending: null,
    job_id: null,
    last_event_id: 1,
    created_at: '2026-12-15T10:00:00Z',
  };

  // 1. During AI planning (CAD compiling)
  const planningBoard: AgentBoard = {
    mode: 'team',
    tasks: [
      { id: 't1', run_id: 'run1', role: 'main', state: 'completed', attempt: 1, skills: [], created_at: '', finished_at: '' },
      { id: 't2', run_id: 'run1', role: 'cad', state: 'running', attempt: 1, skills: [], created_at: '', finished_at: null },
    ],
    messages: [],
  };
  const planning = deriveViewportBuffers({
    actionBusy: false,
    liveRun: baseRun,
    liveBoard: planningBoard,
    liveJob: null,
    liveTools: [],
    hasSimulationRequested: true,
  });
  assert.ok(planning.cad);
  assert.ok(planning.sim);
  assert.equal(planning.cad.badge, 'CAD 生成中');
  assert.equal(planning.cad.steps[0].status, 'done');
  assert.equal(planning.cad.steps[1].status, 'active');

  // 2. Awaiting user confirmation -> both buffers clear so user can inspect preview
  const awaiting = deriveViewportBuffers({
    actionBusy: false,
    liveRun: { ...baseRun, status: 'awaiting_confirmation' },
    liveBoard: planningBoard,
    liveJob: null,
    liveTools: [],
    hasSimulationRequested: true,
  });
  assert.equal(awaiting.cad, null);
  assert.equal(awaiting.sim, null);

  // 3. Engineering: build_cad running -> both CAD and Simulation show buffers
  const cadBuilding = deriveViewportBuffers({
    actionBusy: false,
    liveRun: { ...baseRun, status: 'engineering', version_id: 'v1' },
    liveBoard: null,
    liveJob: null,
    liveTools: [{ id: 'cad', tool: 'build_cad', title: 'CAD', meta: '', state: 'running' }],
    hasSimulationRequested: true,
  });
  assert.ok(cadBuilding.cad);
  assert.ok(cadBuilding.sim);
  assert.equal(cadBuilding.cad.badge, 'CAD 构建中');
  assert.equal(cadBuilding.sim.badge, '等待求解');

  // 4. Engineering: build_cad finished, COMSOL solving -> CAD clears, Simulation stays buffered
  const simSolving = deriveViewportBuffers({
    actionBusy: false,
    liveRun: { ...baseRun, status: 'engineering', version_id: 'v1' },
    liveBoard: null,
    liveJob: null,
    liveTools: [
      { id: 'cad', tool: 'build_cad', title: 'CAD', meta: '', state: 'completed' },
      { id: 'sim', tool: 'submit_simulation', title: 'COMSOL', meta: '', state: 'running' },
    ],
    hasSimulationRequested: true,
  });
  assert.equal(simSolving.cad, null);
  assert.ok(simSolving.sim);
  assert.equal(simSolving.sim.badge, 'COMSOL 求解中');
  assert.equal(simSolving.sim.steps[0].status, 'done');
  assert.equal(simSolving.sim.steps[1].status, 'active');

  // 5. Terminal failure -> stale running tools never trap buffers
  const failed = deriveViewportBuffers({
    actionBusy: false,
    liveRun: { ...baseRun, status: 'failed', version_id: 'v1', error: 'SOLVER_NOT_CONFIGURED' },
    liveBoard: null,
    liveJob: null,
    liveTools: [{ id: 'sim', tool: 'submit_simulation', title: 'COMSOL', meta: '', state: 'running' }],
    hasSimulationRequested: true,
  });
  assert.equal(failed.cad, null);
  assert.equal(failed.sim, null);
});

test('modelHealth distinguishes weekly quota exhaustion from transient 429 and formats hints', () => {
  const quotaDetail =
    "Error code: 429 - You've reached your weekly usage limit for your plan. Your limit resets at 2026-12-28T16:13:32.859Z.";
  assert.equal(isQuotaExhaustedError('MODEL_RATE_LIMITED', quotaDetail), true);
  assert.equal(isTransientRateLimitError('MODEL_RATE_LIMITED', quotaDetail), false);

  assert.equal(isQuotaExhaustedError('MODEL_RATE_LIMITED', 'Error code: 429 - Too many requests'), false);
  assert.equal(isTransientRateLimitError('MODEL_RATE_LIMITED', 'Error code: 429 - Too many requests'), true);

  const hint = formatQuotaExhaustedHint(quotaDetail);
  assert.ok(hint.includes('当前接口套餐额度已用尽') && hint.includes('重置'));
  assert.ok(
    formatProbeFailureReason(
      'MODEL_BAD_REQUEST',
      'Model "claude-sonnet-5-6" must be called via /provider/v1/messages (Anthropic Messages shape).'
    ).includes('Anthropic')
  );
  assert.ok(formatProbeFailureReason('MODEL_AUTH_FAILED', 'Error code: 403 - MODEL_NOT_IN_PLAN').includes('套餐权限'));
});

test('PerConfigProbeScheduler parallelizes across configs, serializes same config, retries transient 429, and trips quota breaker', async () => {
  const scheduler = new PerConfigProbeScheduler({ defaultSpacingMs: 0, retryBackoffMs: 10 });
  let activeA = 0;
  let maxActiveA = 0;
  let activeTotal = 0;
  let maxActiveTotal = 0;

  const makeJob = (cfg: string, delayMs: number) =>
    scheduler.run(cfg, async () => {
      activeTotal += 1;
      maxActiveTotal = Math.max(maxActiveTotal, activeTotal);
      if (cfg === 'cfgA') {
        activeA += 1;
        maxActiveA = Math.max(maxActiveA, activeA);
      }
      await new Promise((r) => setTimeout(r, delayMs));
      if (cfg === 'cfgA') activeA -= 1;
      activeTotal -= 1;
      return { ok: true, model: 'm', tool_calling: true, latency_ms: delayMs };
    });

  await Promise.all([makeJob('cfgA', 25), makeJob('cfgA', 25), makeJob('cfgB', 25)]);
  assert.equal(maxActiveA, 1);
  assert.equal(maxActiveTotal, 2);

  // Transient 429 auto-retries once
  let calls = 0;
  const retryRes = await scheduler.run('cfgRetry', async () => {
    calls += 1;
    if (calls === 1) {
      return { ok: false, error: 'MODEL_RATE_LIMITED', detail: 'Too many requests' };
    }
    return { ok: true, model: 'fast', tool_calling: true, latency_ms: 100 };
  });
  assert.equal(retryRes.ok, true);
  assert.equal(calls, 2);

  // Hard quota exhaustion trips per-config breaker immediately
  let callsExhausted1 = 0;
  let callsExhausted2 = 0;
  const [r1, r2] = await Promise.all([
    scheduler.run('cfgQuota', async () => {
      callsExhausted1 += 1;
      return {
        ok: false,
        error: 'MODEL_RATE_LIMITED',
        detail: "Error code: 429 - You've reached your weekly usage limit for your plan.",
      };
    }),
    scheduler.run('cfgQuota', async () => {
      callsExhausted2 += 1;
      return { ok: true, model: 'm2', tool_calling: true, latency_ms: 50 };
    }),
  ]);
  assert.equal(r1.ok, false);
  assert.equal(r2.ok, false);
  assert.equal(callsExhausted1, 1);
  assert.equal(callsExhausted2, 0);
  assert.ok((scheduler.getExhaustedDetail('cfgQuota') || '').includes('weekly usage limit'));

  // Claude Anthropic protocol mismatch short-circuits remaining claude-* models on the same configId
  let claudeCalls = 0;
  let gptCalls = 0;
  const [c1, c2, g1] = await Promise.all([
    scheduler.run(
      'cfgOpenAI',
      async () => {
        claudeCalls += 1;
        return {
          ok: false,
          error: 'MODEL_BAD_REQUEST',
          detail: 'Model "claude-sonnet-5-6" must be called via /provider/v1/messages (Anthropic Messages shape).',
        };
      },
      undefined,
      'claude-sonnet-5-6'
    ),
    scheduler.run(
      'cfgOpenAI',
      async () => {
        claudeCalls += 1;
        return { ok: true, model: 'claude-opus-5', tool_calling: true, latency_ms: 80 };
      },
      undefined,
      'claude-opus-5'
    ),
    scheduler.run(
      'cfgOpenAI',
      async () => {
        gptCalls += 1;
        return { ok: true, model: 'gpt-4o-mini', tool_calling: true, latency_ms: 80 };
      },
      undefined,
      'gpt-4o-mini'
    ),
  ]);
  assert.equal(c1.ok, false);
  assert.equal(c2.ok, false);
  assert.equal(g1.ok, true);
  assert.equal(claudeCalls, 1);
  assert.equal(gptCalls, 1);
  assert.equal(scheduler.hasAnthropicMismatch('cfgOpenAI'), true);
});

test('modelHealth separates vision vs text keys and evicts deleted config entries', () => {
  const key = 'cfg-sep-test::gpt-4o';
  assert.equal(healthStorageKey(key, false), key);
  assert.equal(healthStorageKey(key, true), `${key}::vision`);

  recordModelHealth(key, { ok: true, model: 'gpt-4o', tool_calling: true, latency_ms: 120 }, false);
  recordModelHealth(key, { ok: false, error: 'VISION_UNSUPPORTED', detail: 'no image' }, true);

  const snap = getModelHealthSnapshot();
  const textEntry = getModelHealthEntry(snap, key, false);
  const visionEntry = getModelHealthEntry(snap, key, true);
  assert.equal(textEntry?.status, 'ok');
  assert.equal(visionEntry?.status, 'error');

  evictConfigHealth('cfg-sep-test');
  const snapAfter = getModelHealthSnapshot();
  assert.equal(getModelHealthEntry(snapAfter, key, false), undefined);
  assert.equal(getModelHealthEntry(snapAfter, key, true), undefined);
});

test('classifyModel does not misclassify gemini or minimax as fast mini models', () => {
  const gemPro = classifyModel('gemini-2.5-pro');
  assert.equal(gemPro.isFast, false);
  assert.equal(gemPro.isStrong, true);
  assert.equal(gemPro.isExpensive, true);

  const mm4 = classifyModel('minimax-m4');
  assert.equal(mm4.isFast, false);
  assert.equal(mm4.isStrong, true);
  assert.equal(mm4.isExpensive, false);

  const gptMini = classifyModel('gpt-4o-mini');
  assert.equal(gptMini.isFast, true);
  assert.equal(gptMini.isExpensive, false);

  const dsPro = classifyModel('deepseek-v4-pro-0813');
  assert.equal(dsPro.isFast, false);
  assert.equal(dsPro.isStrong, true);
  assert.equal(dsPro.isExpensive, false);
});

test('deriveViewportBuffers marks CAD as active (rework) and downstream steps pending after vision rejects draft', () => {
  const buffers = deriveViewportBuffers({
    actionBusy: false,
    liveRun: {
      id: 'r-rework',
      project_id: 'p1',
      thread_id: 't1',
      status: 'parsing',
      answer: null,
      error: null,
      version_id: null,
      parent_version_id: null,
      pending: null,
      job_id: null,
      last_event_id: 10,
      created_at: '2026-12-26T05:00:00Z',
    },
    liveBoard: {
      mode: 'subagents',
      tasks: [
        { id: 't1', run_id: 'r-rework', role: 'main', state: 'completed', attempt: 1, skills: [], created_at: '2026-12-26T05:00:00Z', finished_at: '2026-12-26T05:00:05Z' },
        { id: 't2', run_id: 'r-rework', role: 'cad', state: 'completed', attempt: 1, skills: [], created_at: '2026-12-26T05:00:05Z', finished_at: '2026-12-26T05:01:00Z' },
        { id: 't3', run_id: 'r-rework', role: 'cad_vision', state: 'rework', attempt: 1, skills: [], created_at: '2026-12-26T05:01:00Z', finished_at: '2026-12-26T05:01:10Z' },
        { id: 't4', run_id: 'r-rework', role: 'cad', state: 'running', attempt: 1, skills: [], created_at: '2026-12-26T05:01:10Z', finished_at: null },
      ],
      messages: [],
    },
    liveJob: null,
    liveTools: [],
    hasSimulationRequested: false,
  });
  assert.ok(buffers.cad);
  const cadStep = buffers.cad.steps.find((s) => s.id === 'cad');
  const visionStep = buffers.cad.steps.find((s) => s.id === 'vision');
  const reviewStep = buffers.cad.steps.find((s) => s.id === 'review');
  assert.equal(cadStep?.status, 'active');
  assert.ok(cadStep?.label.includes('返工重绘'));
  assert.equal(visionStep?.status, 'pending');
  assert.equal(reviewStep?.status, 'pending');

  // Round 2 vision re-check after Round 1 vision exited with 'rework' and Round 1 sim completed
  const buffers2 = deriveViewportBuffers({
    actionBusy: false,
    liveRun: {
      id: 'r-rework',
      project_id: 'p1',
      thread_id: 't1',
      status: 'parsing',
      answer: null,
      error: null,
      version_id: null,
      parent_version_id: null,
      pending: null,
      job_id: null,
      last_event_id: 12,
      created_at: '2026-12-26T05:00:00Z',
    },
    liveBoard: {
      mode: 'subagents',
      tasks: [
        { id: 't1', run_id: 'r-rework', role: 'main', state: 'completed', attempt: 1, skills: [], created_at: '2026-12-26T05:00:00Z', finished_at: '2026-12-26T05:00:05Z' },
        { id: 't2', run_id: 'r-rework', role: 'cad', state: 'completed', attempt: 1, skills: [], created_at: '2026-12-26T05:00:05Z', finished_at: '2026-12-26T05:01:00Z' },
        { id: 't3', run_id: 'r-rework', role: 'cad_vision', state: 'rework', attempt: 1, skills: [], created_at: '2026-12-26T05:01:00Z', finished_at: '2026-12-26T05:01:10Z' },
        { id: 't3s', run_id: 'r-rework', role: 'simulation', state: 'completed', attempt: 1, skills: [], created_at: '2026-12-26T05:01:05Z', finished_at: '2026-12-26T05:01:08Z' },
        { id: 't4', run_id: 'r-rework', role: 'cad', state: 'completed', attempt: 1, skills: [], created_at: '2026-12-26T05:01:10Z', finished_at: '2026-12-26T05:02:00Z' },
        { id: 't5', run_id: 'r-rework', role: 'cad_vision', state: 'running', attempt: 1, skills: [], created_at: '2026-12-26T05:02:00Z', finished_at: null },
      ],
      messages: [],
    },
    liveJob: null,
    liveTools: [],
    hasSimulationRequested: true,
  });
  assert.ok(buffers2.cad);
  const v2 = buffers2.cad.steps.find((s) => s.id === 'vision');
  const sim2 = buffers2.cad.steps.find((s) => s.id === 'sim_config');
  assert.equal(v2?.status, 'active');
  assert.ok(v2?.label.includes('复检'));
  assert.equal(sim2?.status, 'pending');
});
