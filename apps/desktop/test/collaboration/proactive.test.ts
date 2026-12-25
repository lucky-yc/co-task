import { describe, expect, it } from 'vitest';
import type { SessionEventInput } from '@cotast/core';
import { ProactiveService, ToolCallError, type ToolScope } from '../../src/main/services/collaboration/proactive';
import { FakeProactiveStore, makeAgent } from './fake-store';

function setup(options: { canCreateTasks?: boolean; dailyLimit?: number; mode?: 'ask' | 'read_only' } = {}) {
  const now = new Date('2026-12-25T10:00:00.000Z');
  const store = new FakeProactiveStore(() => now);
  store.addAgent(
    makeAgent({
      permission: {
        mode: options.mode ?? 'ask',
        canCreateTasks: options.canCreateTasks ?? false,
        allowedRoots: [],
        proactiveDailyLimit: options.dailyLimit ?? 50
      }
    })
  );
  store.addSession({ id: 's1', workspaceId: 'ws-1', agentId: 'agent-1', taskId: null, projectId: 'proj-1' });
  store.addProject({
    id: 'proj-1',
    workspaceId: 'ws-1',
    name: '默认项目',
    rootPath: null,
    color: 'jade',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString()
  });
  const events: Array<{ sessionId: string; input: SessionEventInput }> = [];
  const service = new ProactiveService({
    store,
    emitEvent: (sessionId, input) => events.push({ sessionId, input }),
    now: () => now
  });
  const scope: ToolScope = { sessionId: 's1', workspaceId: 'ws-1', agentId: 'agent-1' };
  return { store, service, events, scope };
}

async function expectToolError(promise: Promise<unknown>, code: string): Promise<ToolCallError> {
  try {
    await promise;
    throw new Error('expected ToolCallError');
  } catch (error) {
    expect(error).toBeInstanceOf(ToolCallError);
    expect((error as ToolCallError).code).toBe(code);
    return error as ToolCallError;
  }
}

describe('ProactiveService task_create and todo_add', () => {
  it('turns task_create into a pending draft when proactive creation is off (default)', async () => {
    const { store, service, events, scope } = setup();
    const result = (await service.call(scope, 'task_create', { title: '跟进客户', description: '同步进度', priority: 'high' })) as {
      status: string;
      auditId: string;
    };
    expect(result.status).toBe('pending_confirmation');
    expect(store.tasks.size).toBe(0);
    expect(store.calls[0]!.status).toBe('pending_confirmation');
    expect(store.calls[0]!.autoAllowed).toBe(false);
    expect(events[0]!.input.type).toBe('proactive.task');
    expect(events[0]!.input.payload).toMatchObject({ status: 'pending_confirmation', title: '跟进客户' });

    const confirmed = service.confirm(result.auditId, 'ws-1');
    expect(confirmed.record.status).toBe('confirmed');
    expect(confirmed.task?.title).toBe('跟进客户');
    expect(confirmed.task?.sourceType).toBe('agent');
    expect(confirmed.task?.createdBy).toMatchObject({ agentId: 'agent-1', sessionId: 's1', via: 'mcp' });
    expect(confirmed.task?.projectId).toBe('proj-1');
    expect(events[events.length - 1]!.input.payload).toMatchObject({ status: 'confirmed', taskId: confirmed.task?.id });
    expect(() => service.confirm(result.auditId, 'ws-1')).toThrowError(/已处理/);
  });

  it('auto-creates tasks when enabled, records audit and supports undo while todo', async () => {
    const { store, service, events, scope } = setup({ canCreateTasks: true });
    const result = (await service.call(scope, 'task_create', {
      title: '自动任务',
      acceptance_criteria: ['有结论'],
      subtasks: ['查资料'],
      due_at: '2026-12-26T10:00:00.000Z',
      idempotency_key: 'k1'
    })) as { status: string; auditId: string; taskId: string };
    expect(result.status).toBe('auto_created');
    expect(store.tasks.size).toBe(1);
    const task = store.tasks.get(result.taskId)!;
    expect(task.status).toBe('todo');
    expect(task.assigneeAgentId).toBe('agent-1');
    expect(task.acceptanceCriteria).toEqual(['有结论']);
    expect(task.description).toContain('- 查资料');
    expect(task.dueAt).toBe('2026-12-26T10:00:00.000Z');
    expect(store.calls[0]!.autoAllowed).toBe(true);
    expect(events[0]!.input.payload).toMatchObject({ status: 'auto_created', taskId: result.taskId });

    const again = (await service.call(scope, 'task_create', { title: '自动任务', idempotency_key: 'k1' })) as {
      taskId: string;
    };
    expect(again.taskId).toBe(result.taskId);
    expect(store.tasks.size).toBe(1);
    expect(store.calls).toHaveLength(1);

    const undone = service.undo(result.auditId, 'ws-1');
    expect(undone.record.status).toBe('undone');
    expect(store.tasks.get(result.taskId)!.status).toBe('canceled');
    expect(service.undo(result.auditId, 'ws-1').record.status).toBe('undone');
  });

  it('rejects undo once the created task has started', async () => {
    const { store, service, scope } = setup({ canCreateTasks: true });
    const result = (await service.call(scope, 'task_create', { title: '进行中任务' })) as {
      auditId: string;
      taskId: string;
    };
    store.tasks.set(result.taskId, { ...store.tasks.get(result.taskId)!, status: 'in_progress' });
    expect(() => service.undo(result.auditId, 'ws-1')).toThrowError(/无法撤销/);
  });

  it('enforces the daily proactive limit', async () => {
    const { store, service, events, scope } = setup({ canCreateTasks: true, dailyLimit: 2 });
    await service.call(scope, 'task_create', { title: '一' });
    await service.call(scope, 'todo_add', { text: '二' });
    await expectToolError(service.call(scope, 'task_create', { title: '三' }), 'daily_limit_exceeded');
    expect(store.tasks.size).toBe(2);
    expect(store.calls[store.calls.length - 1]!.status).toBe('error');
    expect(store.calls[store.calls.length - 1]!.errorCode).toBe('daily_limit_exceeded');
    expect(events[events.length - 1]!.input.payload).toMatchObject({ status: 'error', errorCode: 'daily_limit_exceeded' });
  });

  it('rejects confirm/reject across workspaces and allows reject', async () => {
    const { service, scope } = setup();
    const result = (await service.call(scope, 'todo_add', { text: '提醒我' })) as { auditId: string };
    expect(() => service.confirm(result.auditId, 'other-ws')).toThrowError(/不存在/);
    const rejected = service.reject(result.auditId, 'ws-1');
    expect(rejected.record.status).toBe('rejected');
    expect(() => service.reject(result.auditId, 'ws-1')).toThrowError(/已处理/);
  });
});

describe('ProactiveService task_update and task_list', () => {
  async function setupWithTask(canCreate = true) {
    const ctx = setup({ canCreateTasks: canCreate });
    const created = (await ctx.service.call(ctx.scope, 'task_create', { title: '原任务', description: '旧说明' })) as {
      auditId: string;
      taskId: string;
    };
    return { ...ctx, taskId: created.taskId };
  }

  it('auto-applies description and status updates to own tasks', async () => {
    const { store, service, scope, taskId } = await setupWithTask();
    const auditCount = store.calls.length;
    const direct = (await service.call(scope, 'task_update', { taskId, description: '新说明' })) as {
      auditId: string;
    };
    expect(store.tasks.get(taskId)!.description).toBe('新说明');
    expect(store.calls.slice(auditCount).find((call) => call.id === direct.auditId)?.status).toBe('updated');
    const started = (await service.call(scope, 'task_update', { taskId, status: 'in_progress' })) as { status: string };
    expect(started.status).toBe('updated');
    expect(store.tasks.get(taskId)!.status).toBe('in_progress');
    await expectToolError(service.call(scope, 'task_update', { taskId, status: 'done' }), 'conflict');
  });

  it('does not allow undo to cancel a task that was only updated by the agent', async () => {
    const { store, service, scope, taskId } = await setupWithTask();
    const updated = (await service.call(scope, 'task_update', { taskId, description: '新说明' })) as {
      auditId: string;
    };
    expect(store.calls.find((call) => call.id === updated.auditId)?.status).toBe('updated');
    expect(() => service.undo(updated.auditId, 'ws-1')).toThrowError(/只有创建任务的调用可以撤销/);
    expect(store.tasks.get(taskId)?.status).toBe('todo');

    const draft = (await service.call(scope, 'task_update', { taskId, title: '新标题' })) as { auditId: string };
    service.confirm(draft.auditId, 'ws-1');
    expect(() => service.undo(draft.auditId, 'ws-1')).toThrowError(/只有创建任务的调用可以撤销/);
    expect(store.tasks.get(taskId)).toMatchObject({ title: '新标题', status: 'todo' });
  });

  it('requires confirmation for title and due date changes and applies them on confirm', async () => {
    const { store, service, scope, taskId } = await setupWithTask();
    const draft = (await service.call(scope, 'task_update', {
      taskId,
      title: '新标题',
      due_at: '2026-12-30T00:00:00.000Z'
    })) as { status: string; auditId: string };
    expect(draft.status).toBe('pending_confirmation');
    expect(store.tasks.get(taskId)!.title).toBe('原任务');
    const confirmed = service.confirm(draft.auditId, 'ws-1');
    expect(confirmed.task?.title).toBe('新标题');
    expect(confirmed.task?.dueAt).toBe('2026-12-30T00:00:00.000Z');
  });

  it('denies updates to tasks owned by other agents and enforces workspace scope', async () => {
    const { store, service, taskId } = await setupWithTask();
    store.addAgent(
      makeAgent({
        id: 'agent-2',
        permission: { mode: 'ask', canCreateTasks: true, allowedRoots: [], proactiveDailyLimit: 50 }
      })
    );
    store.addSession({ id: 's2', workspaceId: 'ws-1', agentId: 'agent-2', taskId: null, projectId: 'proj-1' });
    const otherScope: ToolScope = { sessionId: 's2', workspaceId: 'ws-1', agentId: 'agent-2' };
    await expectToolError(service.call(otherScope, 'task_update', { taskId, description: '越权' }), 'forbidden');
    expect(store.tasks.get(taskId)!.description).toBe('旧说明');
    expect(store.calls[store.calls.length - 1]!.status).toBe('denied');

    const crossScope: ToolScope = { sessionId: 's2', workspaceId: 'ws-2', agentId: 'agent-2' };
    await expectToolError(service.call(crossScope, 'task_update', { taskId, description: '跨区' }), 'not_found');
  });

  it('lists only tasks from the scoped workspace and audits read-only calls', async () => {
    const { store, service, scope } = setup();
    store.createTask({ workspaceId: 'ws-1', title: 'A' }, { type: 'user' });
    store.createTask({ workspaceId: 'ws-2', title: 'B' }, { type: 'user' });
    const result = (await service.call(scope, 'task_list', { limit: 10 })) as { tasks: Array<{ title: string }> };
    expect(result.tasks.map((task) => task.title)).toEqual(['A']);
    expect(store.calls[store.calls.length - 1]!.paramsSummary).toContain('task_list');
  });

  it('returns not_implemented for inbox tools and validates arguments', async () => {
    const { store, service, scope } = setup();
    await expectToolError(service.call(scope, 'inbox_list', {}), 'not_implemented');
    await expectToolError(service.call(scope, 'task_list', { limit: 1000 }), 'invalid_arguments');
    expect(store.calls[store.calls.length - 1]!.status).toBe('error');
  });

  it('rate limits calls per session', async () => {
    const { service, scope } = setup({ canCreateTasks: true });
    for (let index = 0; index < 60; index += 1) {
      await service.call(scope, 'task_list', { limit: 1 });
    }
    await expectToolError(service.call(scope, 'task_list', {}), 'rate_limited');
  });
});
