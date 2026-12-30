import { describe, expect, it } from 'vitest';
import {
  AGENT_PERMISSION_MODES,
  AppError,
  DEFAULT_AGENT_PERMISSION_MODE,
  DEFAULT_PROACTIVE_DAILY_LIMIT,
  IPC_BROADCAST_SCHEMAS,
  IPC_CHANNELS,
  IPC_CONTRACTS,
  applyTaskTransition,
  canApplyTaskAction,
  createTaskInputSchema,
  externalAgentDtoSchema,
  externalAgentLoginStateSchema,
  externalAgentProviderIdSchema,
  externalAgentQuotaDtoSchema,
  externalAgentRuntimeSettingsSchema,
  isIpcInvokeChannel,
  parseSessionEventInput,
  reduceSessionEvents,
  taskCreateInputSchema,
  taskTransitionInputSchema,
  taskUpdateInputSchema,
  type SessionEventEnvelope,
  type TaskTransitionState
} from '../src/index.js';

function state(overrides: Partial<TaskTransitionState> = {}): TaskTransitionState {
  return { status: 'todo', blockReason: null, acceptanceMethod: null, ...overrides };
}

function expectConflict(fn: () => unknown): void {
  try {
    fn();
    throw new Error('expected AppError');
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('CONFLICT');
  }
}

describe('core: task state machine', () => {
  it('supports the full happy path with acceptance method recorded', () => {
    let current = state();
    const started = applyTaskTransition(current, 'start');
    expect(started.status).toBe('in_progress');
    expect(canApplyTaskAction('in_progress', 'submit_acceptance')).toBe(true);

    current = state({ status: started.status, blockReason: started.blockReason, acceptanceMethod: started.acceptanceMethod });
    const blocked = applyTaskTransition(current, 'block', { blockReason: 'permission' });
    expect(blocked.status).toBe('waiting_user');
    expect(blocked.blockReason).toBe('permission');

    current = state({ status: blocked.status, blockReason: blocked.blockReason, acceptanceMethod: blocked.acceptanceMethod });
    const unblocked = applyTaskTransition(current, 'unblock');
    expect(unblocked.status).toBe('in_progress');
    expect(unblocked.blockReason).toBeNull();

    current = state({ status: unblocked.status, blockReason: unblocked.blockReason, acceptanceMethod: unblocked.acceptanceMethod });
    const submitted = applyTaskTransition(current, 'submit_acceptance');
    expect(submitted.status).toBe('waiting_acceptance');

    current = state({ status: submitted.status, blockReason: submitted.blockReason, acceptanceMethod: submitted.acceptanceMethod });
    const rejected = applyTaskTransition(current, 'reject_acceptance', { reason: '缺少证据' });
    expect(rejected.status).toBe('in_progress');
    expect(rejected.acceptanceMethod).toBeNull();
    expect(rejected.eventData['reason']).toBe('缺少证据');

    current = state({ status: rejected.status, blockReason: rejected.blockReason, acceptanceMethod: rejected.acceptanceMethod });
    const resubmitted = applyTaskTransition(current, 'submit_acceptance');
    expect(resubmitted.status).toBe('waiting_acceptance');
    current = state({ status: resubmitted.status, blockReason: resubmitted.blockReason, acceptanceMethod: resubmitted.acceptanceMethod });
    const accepted = applyTaskTransition(current, 'accept');
    expect(accepted.status).toBe('done');
    expect(accepted.acceptanceMethod).toBe('acceptance');
    expect(accepted.eventData['acceptanceMethod']).toBe('acceptance');
    expect(accepted.eventData['from']).toBe('waiting_acceptance');
    expect(accepted.eventData['to']).toBe('done');
  });

  it('allows manual completion only from todo and records manual method', () => {
    const done = applyTaskTransition(state(), 'complete_manually');
    expect(done.status).toBe('done');
    expect(done.acceptanceMethod).toBe('manual');
    expectConflict(() => applyTaskTransition(state({ status: 'in_progress' }), 'complete_manually'));
    expectConflict(() => applyTaskTransition(state({ status: 'waiting_acceptance' }), 'complete_manually'));
  });

  it('allows cancel from todo, in_progress, waiting_user and waiting_acceptance', () => {
    for (const status of ['todo', 'in_progress', 'waiting_user', 'waiting_acceptance'] as const) {
      const canceled = applyTaskTransition(
        state({ status, blockReason: status === 'waiting_user' ? 'question' : null }),
        'cancel',
        { reason: '用户取消' }
      );
      expect(canceled.status).toBe('canceled');
      expect(canceled.blockReason).toBeNull();
      expect(canceled.acceptanceMethod).toBeNull();
    }
    expectConflict(() => applyTaskTransition(state({ status: 'done' }), 'cancel'));
    expectConflict(() => applyTaskTransition(state({ status: 'canceled' }), 'cancel'));
  });

  it('allows reopen from done or canceled and clears acceptance/block state', () => {
    for (const status of ['done', 'canceled'] as const) {
      const reopened = applyTaskTransition(
        state({ status, blockReason: status === 'canceled' ? 'question' : null, acceptanceMethod: status === 'done' ? 'manual' : null }),
        'reopen'
      );
      expect(reopened.status).toBe('todo');
      expect(reopened.blockReason).toBeNull();
      expect(reopened.acceptanceMethod).toBeNull();
      expect(reopened.eventData).toMatchObject({ action: 'reopen', from: status, to: 'todo' });
    }
    expectConflict(() => applyTaskTransition(state(), 'reopen'));
    expectConflict(() => applyTaskTransition(state({ status: 'in_progress' }), 'reopen'));
  });

  it('rejects illegal transitions and terminal state changes', () => {
    expectConflict(() => applyTaskTransition(state(), 'accept'));
    expectConflict(() => applyTaskTransition(state(), 'submit_acceptance'));
    expectConflict(() => applyTaskTransition(state({ status: 'waiting_user' }), 'submit_acceptance'));
    expectConflict(() => applyTaskTransition(state({ status: 'done' }), 'start'));
    expectConflict(() => applyTaskTransition(state({ status: 'canceled' }), 'reject_acceptance'));
    expectConflict(() => applyTaskTransition(state({ status: 'waiting_acceptance' }), 'block', { blockReason: 'question' }));

    try {
      applyTaskTransition(state({ status: 'in_progress' }), 'block');
      throw new Error('expected validation error');
    } catch (error) {
      expect((error as AppError).code).toBe('VALIDATION_FAILED');
    }
    expect(taskTransitionInputSchema.safeParse({ taskId: 't1', action: 'block' }).success).toBe(false);
    expect(taskTransitionInputSchema.safeParse({ taskId: 't1', action: 'block', blockReason: 'question' }).success).toBe(true);
    expect(taskTransitionInputSchema.safeParse({ taskId: 't1', action: 'start', extra: true }).success).toBe(false);
  });

  it('validates task creation input strictly', () => {
    expect(createTaskInputSchema.safeParse({ title: '  ' }).success).toBe(false);
    expect(createTaskInputSchema.safeParse({ title: 'ok', extra: 1 }).success).toBe(false);
    expect(createTaskInputSchema.safeParse({ title: 'ok', dueAt: 'not-a-date' }).success).toBe(false);
    expect(
      createTaskInputSchema.parse({
        title: ' 做周报 ',
        priority: 'high',
        acceptanceCriteria: ['包含风险项'],
        dueAt: '2026-12-26T10:00:00.000Z'
      })
    ).toEqual({
      title: '做周报',
      priority: 'high',
      acceptanceCriteria: ['包含风险项'],
      dueAt: '2026-12-26T10:00:00.000Z'
    });
  });
});

describe('core: agents and sessions contracts', () => {
  it('freezes permission modes and safe defaults', () => {
    expect(AGENT_PERMISSION_MODES).toEqual(['read_only', 'ask', 'auto_edit', 'full_access']);
    expect(DEFAULT_AGENT_PERMISSION_MODE).toBe('ask');
    expect(DEFAULT_PROACTIVE_DAILY_LIMIT).toBe(50);
  });

  it('exposes collaboration IPC channels and broadcast schemas', () => {
    for (const channel of [
      'tasks:list',
      'tasks:get',
      'tasks:create',
      'tasks:transition',
      'projects:list',
      'agents:list',
      'agents:models',
      'agents:update',
      'agents:probe',
      'sessions:list',
      'sessions:get',
      'sessions:start',
      'sessions:update',
      'sessions:send',
      'sessions:cancel',
      'sessions:recover',
      'sessions:respond-permission',
      'proactive:list',
      'proactive:confirm',
      'proactive:reject',
      'proactive:undo'
    ]) {
      expect(isIpcInvokeChannel(channel), channel).toBe(true);
    }
    expect(isIpcInvokeChannel(IPC_CHANNELS.sessionEvent)).toBe(false);
    expect(isIpcInvokeChannel(IPC_CHANNELS.workspaceChanged)).toBe(false);
    expect(IPC_BROADCAST_SCHEMAS['workspace:changed'].parse({ scopes: ['tasks'] })).toEqual({
      scopes: ['tasks']
    });
    expect(IPC_BROADCAST_SCHEMAS['workspace:changed'].safeParse({ scopes: [] }).success).toBe(false);
    for (const channel of [
      IPC_CHANNELS.externalAgentsCheckLogin,
      IPC_CHANNELS.externalAgentsStartLogin,
      IPC_CHANNELS.externalAgentsCancelLogin,
      IPC_CHANNELS.externalAgentsGetLoginState,
      IPC_CHANNELS.externalAgentsLogout,
      IPC_CHANNELS.externalAgentsOpenLoginUrl
    ]) {
      expect(isIpcInvokeChannel(channel), channel).toBe(true);
      expect(IPC_CONTRACTS[channel].input.safeParse({ providerId: 'qoder-cn' }).success).toBe(true);
      expect(IPC_CONTRACTS[channel].input.safeParse({ providerId: 'other' }).success).toBe(false);
    }
    expect(
      IPC_BROADCAST_SCHEMAS[IPC_CHANNELS.externalAgentsLoginEvent].parse({
        providerId: 'qoder-cn',
        state: 'waiting',
        loginUrl: 'https://qoder.com.cn/device/selectAccounts?code=abc',
        message: '请在浏览器中打开登录链接完成登录'
      })
    ).toMatchObject({ state: 'waiting' });
    expect(
      IPC_BROADCAST_SCHEMAS[IPC_CHANNELS.externalAgentsLoginEvent].safeParse({
        providerId: 'qoder-cn',
        state: 'waiting',
        loginUrl: 'http://qoder.com.cn/device/selectAccounts',
        message: null
      }).success
    ).toBe(false);
    expect(
      IPC_BROADCAST_SCHEMAS[IPC_CHANNELS.externalAgentsLoginEvent].safeParse({
        providerId: 'qoder-cn',
        state: 'idle',
        loginUrl: null,
        message: null,
        extra: true
      }).success
    ).toBe(false);
    for (const providerId of ['qoder-cn', 'workbuddy', 'doubao'] as const) {
      expect(externalAgentProviderIdSchema.parse(providerId)).toBe(providerId);
      for (const channel of [
        IPC_CHANNELS.externalAgentsCheckLogin,
        IPC_CHANNELS.externalAgentsStartLogin,
        IPC_CHANNELS.externalAgentsCancelLogin,
        IPC_CHANNELS.externalAgentsGetLoginState,
        IPC_CHANNELS.externalAgentsLogout,
        IPC_CHANNELS.externalAgentsOpenLoginUrl
      ]) {
        expect(IPC_CONTRACTS[channel].input.safeParse({ providerId }).success).toBe(true);
      }
      expect(externalAgentRuntimeSettingsSchema.parse({
        providerId,
        defaultModel: null,
        effort: 'high',
        startupTimeoutSeconds: null
      }).providerId).toBe(providerId);
    }
    expect(externalAgentProviderIdSchema.safeParse('other').success).toBe(false);
    expect(
      IPC_BROADCAST_SCHEMAS[IPC_CHANNELS.externalAgentsLoginEvent].parse({
        providerId: 'workbuddy',
        state: 'waiting',
        loginUrl: 'https://www.codebuddy.cn/login?state=abc',
        message: '请在浏览器中打开登录链接完成登录'
      })
    ).toMatchObject({ providerId: 'workbuddy', state: 'waiting' });
    expect(
      externalAgentLoginStateSchema.safeParse({
        providerId: 'doubao',
        state: 'idle',
        loginUrl: null,
        message: null
      }).success
    ).toBe(true);
    const dtoBase = {
      providerId: 'workbuddy',
      name: 'WorkBuddy',
      description: 'fixture',
      status: 'ready',
      enabled: true,
      executablePath: null,
      configuredPath: null,
      launchCommand: null,
      launchArgs: [],
      launcherKind: null,
      version: null,
      installChannel: 'unknown',
      loggedIn: true,
      accountLabel: null,
      latestVersion: null,
      updateStatus: 'unknown',
      updateCheckedAt: null,
      updateMessage: null,
      updateCommand: 'codebuddy update',
      detectedAt: null,
      lastVerifiedAt: null,
      acpReady: null,
      lastError: null,
      acpSupported: true,
      loginMode: 'browser',
      loginCommand: null,
      logoutMode: 'cli',
      logoutCommand: null,
      installInstructions: {
        windowsCommand: 'npm install -g @tencent-ai/codebuddy-code',
        macosLinuxCommand: 'npm install -g @tencent-ai/codebuddy-code',
        npmCommand: 'npm install -g @tencent-ai/codebuddy-code',
        docsUrl: 'https://cnb.cool/codebuddy/codebuddy-code',
        acpDocsUrl: 'https://cnb.cool/codebuddy/codebuddy-code/-/blob/main/docs'
      },
      updatedAt: '2026-12-28T00:00:00.000Z'
    };
    expect(externalAgentDtoSchema.parse(dtoBase)).toMatchObject({
      providerId: 'workbuddy',
      loginMode: 'browser',
      loginCommand: null,
      logoutMode: 'cli',
      logoutCommand: null
    });
    expect(externalAgentDtoSchema.safeParse({ ...dtoBase, loginMode: 'unknown' }).success).toBe(false);
    expect(
      externalAgentDtoSchema.safeParse({ ...dtoBase, loginCommand: '' }).success
    ).toBe(false);
    expect(externalAgentDtoSchema.safeParse({ ...dtoBase, accountEmail: 'x' }).success).toBe(false);
    expect(IPC_CONTRACTS['tasks:list'].input.safeParse(undefined).success).toBe(true);
    expect(IPC_CONTRACTS['tasks:list'].input.safeParse({ workspaceId: 'other' }).success).toBe(false);
    expect(IPC_CONTRACTS['sessions:respond-permission'].input.safeParse({
      sessionId: 's1',
      requestId: 'r1',
      decision: 'allow_session'
    }).success).toBe(true);
    expect(IPC_CONTRACTS['sessions:respond-permission'].input.safeParse({
      sessionId: 's1',
      requestId: 'r1',
      decision: 'always'
    }).success).toBe(false);
    expect(IPC_CONTRACTS['sessions:start'].input.safeParse({ taskId: 't1' }).success).toBe(true);
    expect(IPC_CONTRACTS['sessions:start'].input.safeParse({ taskId: 't1', cwd: null }).success).toBe(true);
    expect(IPC_CONTRACTS['sessions:start'].input.safeParse({ taskId: 't1', cwd: 'D:\\Code\\co-task' }).success).toBe(true);
    expect(IPC_CONTRACTS['sessions:start'].input.safeParse({ taskId: 't1', cwd: '   ' }).success).toBe(false);
    expect(
      IPC_CONTRACTS['sessions:start'].input.safeParse({
        taskId: 't1',
        permissionMode: 'read_only',
        model: 'qmodel_latest',
        effort: 'max'
      }).success
    ).toBe(true);
    expect(
      IPC_CONTRACTS['sessions:start'].input.safeParse({ taskId: 't1', permissionMode: 'always' }).success
    ).toBe(false);
    expect(IPC_CONTRACTS['sessions:start'].input.safeParse({ taskId: 't1', model: '  ' }).success).toBe(false);
    expect(IPC_CONTRACTS['sessions:start'].input.safeParse({ taskId: 't1', effort: 'medium' }).success).toBe(false);

    expect(IPC_CONTRACTS['agents:models'].input.safeParse({ agentId: 'a1' }).success).toBe(true);
    expect(IPC_CONTRACTS['agents:models'].input.safeParse({ agentId: '' }).success).toBe(false);
    expect(
      IPC_CONTRACTS['agents:models'].output.parse({
        agentId: 'a1',
        models: [{ modelId: 'auto', name: 'Auto', description: null }],
        currentModelId: 'auto'
      })
    ).toEqual({
      agentId: 'a1',
      models: [{ modelId: 'auto', name: 'Auto', description: null }],
      currentModelId: 'auto'
    });
    expect(
      IPC_CONTRACTS['agents:models'].output.safeParse({
        agentId: 'a1',
        models: [{ modelId: 'auto', name: 'Auto', description: null, extra: true }],
        currentModelId: null
      }).success
    ).toBe(false);

    expect(
      IPC_CONTRACTS['sessions:update'].input.parse({
        sessionId: 's1',
        permissionMode: 'auto_edit',
        model: '  qmodel_latest  '
      })
    ).toEqual({ sessionId: 's1', permissionMode: 'auto_edit', model: 'qmodel_latest' });
    expect(IPC_CONTRACTS['sessions:update'].input.parse({ sessionId: 's1', model: 'auto' })).toEqual({
      sessionId: 's1',
      model: 'auto'
    });
    expect(IPC_CONTRACTS['sessions:update'].input.parse({ sessionId: 's1', effort: 'max' })).toEqual({
      sessionId: 's1',
      effort: 'max'
    });
    expect(IPC_CONTRACTS['sessions:update'].input.safeParse({ sessionId: 's1' }).success).toBe(false);
    expect(
      IPC_CONTRACTS['sessions:update'].input.safeParse({ sessionId: 's1', permissionMode: 'always' }).success
    ).toBe(false);
    expect(
      IPC_CONTRACTS['sessions:update'].input.safeParse({ sessionId: 's1', effort: 'medium' }).success
    ).toBe(false);
    expect(
      IPC_CONTRACTS['sessions:update'].input.safeParse({ sessionId: 's1', model: '   ' }).success
    ).toBe(false);
    expect(
      IPC_CONTRACTS['sessions:update'].input.safeParse({ sessionId: 's1', model: 'auto', extra: 1 }).success
    ).toBe(false);
  });
});

describe('core: MCP tool schemas', () => {
  it('extends task_create and task_update but keeps strictness', () => {
    expect(
      taskCreateInputSchema.safeParse({
        title: 'x',
        idempotency_key: 'k1',
        acceptance_criteria: ['a'],
        due_at: '2026-12-26T10:00:00.000Z',
        project_id: 'p1',
        subtasks: ['s1']
      }).success
    ).toBe(true);
    expect(taskCreateInputSchema.safeParse({ title: 'x', session_token: 't' }).success).toBe(false);
    expect(taskCreateInputSchema.safeParse({ title: 'x', workspace_id: 'w' }).success).toBe(false);
    expect(taskUpdateInputSchema.safeParse({ taskId: 't1', due_at: '2026-12-26T10:00:00.000Z' }).success).toBe(true);
    expect(taskUpdateInputSchema.safeParse({ taskId: 't1' }).success).toBe(false);
    expect(taskUpdateInputSchema.safeParse({ taskId: 't1', delete: true }).success).toBe(false);
  });
});

describe('core: extended session events reducer', () => {
  const base = {
    sessionId: 's1',
    origin: 'acp_live' as const,
    schemaVersion: 1
  };
  function envelope(seq: number, type: string, payload: unknown): SessionEventEnvelope {
    return {
      ...base,
      seq,
      eventId: `evt-${seq}`,
      type,
      payload,
      createdAt: `2026-12-25T00:00:0${seq}.000Z`
    };
  }

  it('parses new event payloads and rejects malformed ones', () => {
    expect(parseSessionEventInput({ origin: 'acp_live', type: 'fs.read', payload: { requestId: 'r1', path: 'a.txt', status: 'allowed' } }).type).toBe('fs.read');
    expect(parseSessionEventInput({ origin: 'acp_live', type: 'fs.write', payload: { requestId: 'r1', path: 'a.txt', bytes: 3, status: 'denied', reason: 'rejected' } }).type).toBe('fs.write');
    expect(parseSessionEventInput({ origin: 'acp_live', type: 'terminal.created', payload: { terminalId: 't1', command: 'node', args: ['-v'], cwd: '/w', status: 'allowed' } }).type).toBe('terminal.created');
    expect(parseSessionEventInput({ origin: 'acp_live', type: 'terminal.output', payload: { terminalId: 't1', output: 'ok', truncated: false } }).type).toBe('terminal.output');
    expect(parseSessionEventInput({ origin: 'acp_live', type: 'terminal.exited', payload: { terminalId: 't1', exitCode: 0, signal: null } }).type).toBe('terminal.exited');
    expect(parseSessionEventInput({ origin: 'acp_live', type: 'proactive.task', payload: { auditId: 'a1', tool: 'task_create', status: 'pending_confirmation', title: 'T' } }).type).toBe('proactive.task');
    expect(() => parseSessionEventInput({ origin: 'acp_live', type: 'fs.write', payload: { requestId: 'r1', path: 'a.txt', bytes: -1, status: 'allowed' } })).toThrowError(AppError);
    expect(() => parseSessionEventInput({ origin: 'acp_live', type: 'proactive.task', payload: { auditId: 'a1', tool: 'task_create', status: 'unknown', title: 'T' } })).toThrowError(AppError);
    expect(() => parseSessionEventInput({ origin: 'acp_live', type: 'fs.read', payload: { requestId: 'r1', path: 'a.txt', status: 'allowed', extra: 1 } })).toThrowError(AppError);
  });

  it('reduces fs, terminal and proactive events into transcript projections', () => {
    const events: SessionEventEnvelope[] = [
      envelope(1, 'fs.read', { requestId: 'r1', path: 'a.txt', status: 'allowed', bytes: 12 }),
      envelope(2, 'fs.write', { requestId: 'r2', path: 'b.txt', bytes: 4, status: 'denied', reason: 'rejected' }),
      envelope(3, 'terminal.created', { terminalId: 't1', command: 'node', args: ['-v'], cwd: '/w', status: 'allowed' }),
      envelope(4, 'terminal.output', { terminalId: 't1', output: 'v24\n', truncated: false }),
      envelope(5, 'terminal.exited', { terminalId: 't1', exitCode: 0, signal: null }),
      envelope(6, 'proactive.task', { auditId: 'a1', tool: 'task_create', status: 'pending_confirmation', title: '跟进客户', autoAllowed: false }),
      envelope(7, 'proactive.task', { auditId: 'a1', tool: 'task_create', status: 'confirmed', title: '跟进客户', taskId: 'task-1', autoAllowed: false }),
      envelope(8, 'message.delta', { role: 'agent', messageId: 'm1', delta: 'hi' }),
      envelope(9, 'unknown.future', { anything: true })
    ];
    const projection = reduceSessionEvents('s1', events);
    expect(projection.skippedEvents).toBe(1);

    const fsRead = projection.transcriptItems.find((item) => item.refId === 'fs-read:r1');
    expect(fsRead?.kind).toBe('tool_call');
    expect(fsRead?.text).toBe('读取 a.txt');
    expect(fsRead?.data['category']).toBe('fs_read');
    expect(fsRead?.data['status']).toBe('allowed');

    const fsWrite = projection.transcriptItems.find((item) => item.refId === 'fs-write:r2');
    expect(fsWrite?.data['reason']).toBe('rejected');

    const terminal = projection.transcriptItems.find((item) => item.refId === 'terminal:t1');
    expect(terminal?.data['category']).toBe('terminal');
    expect(terminal?.data['output']).toBe('v24\n');
    expect(terminal?.data['exitCode']).toBe(0);

    const proactive = projection.transcriptItems.find((item) => item.kind === 'proactive_task');
    expect(proactive?.refId).toBe('a1');
    expect(proactive?.text).toBe('跟进客户');
    expect(proactive?.data['status']).toBe('confirmed');
    expect(proactive?.data['taskId']).toBe('task-1');
    expect(projection.transcriptItems.some((item) => item.kind === 'agent_message' && item.text === 'hi')).toBe(true);
  });

  it('keeps extended permission.requested metadata in the projection', () => {
    const events: SessionEventEnvelope[] = [
      envelope(1, 'permission.requested', {
        requestId: 'p1',
        title: '写入 b.txt',
        toolCallId: 'tc1',
        risk: 'write',
        description: '智能体请求写入文件',
        target: 'b.txt',
        scopeNote: '仅本次会话',
        options: [{ optionId: 'allow-once', name: '允许一次', kind: 'allow_once' }]
      }),
      envelope(2, 'permission.resolved', { requestId: 'p1', decision: 'allow_once', resolvedAt: '2026-12-25T00:00:03.000Z' })
    ];
    const projection = reduceSessionEvents('s1', events);
    expect(projection.permissionRequests).toHaveLength(1);
    const [request] = projection.permissionRequests;
    expect(request?.title).toBe('写入 b.txt');
    expect(request?.status).toBe('allow_once');
    expect(request?.rawInput).toBeNull();
  });
});

describe('core: external agent quota contracts', () => {
  it('exposes the quota channel and validates quota snapshots strictly', () => {
    expect(IPC_CHANNELS.externalAgentsGetQuotas).toBe('external-agents:get-quotas');
    expect(isIpcInvokeChannel(IPC_CHANNELS.externalAgentsGetQuotas)).toBe(true);
    expect(IPC_CONTRACTS[IPC_CHANNELS.externalAgentsGetQuotas].input.safeParse(undefined).success).toBe(
      true
    );
    expect(IPC_CONTRACTS[IPC_CHANNELS.externalAgentsGetQuotas].input.safeParse({}).success).toBe(
      false
    );
    const quota = {
      providerId: 'qoder-cn',
      unit: 'Credits',
      total: 950,
      remaining: 475.5,
      remainingPercent: 50.05,
      status: 'available',
      reason: null,
      updatedAt: '2026-12-30T05:00:00.000Z'
    };
    expect(externalAgentQuotaDtoSchema.parse(quota)).toEqual(quota);
    expect(
      externalAgentQuotaDtoSchema.parse({
        ...quota,
        providerId: 'doubao',
        unit: '积分',
        total: null,
        remaining: null,
        remainingPercent: null,
        status: 'unavailable',
        reason: '豆包 CLI 暂未提供额度查询接口'
      }).status
    ).toBe('unavailable');
    expect(
      externalAgentQuotaDtoSchema.safeParse({ ...quota, remainingPercent: 101 }).success
    ).toBe(false);
    expect(externalAgentQuotaDtoSchema.safeParse({ ...quota, total: -1 }).success).toBe(false);
    expect(externalAgentQuotaDtoSchema.safeParse({ ...quota, extra: true }).success).toBe(false);
    expect(
      externalAgentQuotaDtoSchema.safeParse({ ...quota, status: 'unknown' }).success
    ).toBe(false);
  });
});
