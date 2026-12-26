import { describe, expect, it } from 'vitest';
import type { TaskDto, TaskDraft } from '@cotast/core';
import { DraftService, type DraftServiceDeps, type DraftTaskCreatePayload, type DraftUsageRecord } from '../../src/main/services/drafts/draft-service';

function completionResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function llmSuccess(content: unknown): Response {
  return completionResponse({
    id: 'chatcmpl-test',
    model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(content) }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 }
  });
}

function makeTask(payload: DraftTaskCreatePayload, id: string): TaskDto {
  const now = '2026-12-25T02:00:00.000Z';
  return {
    id,
    workspaceId: 'ws-1',
    projectId: payload.projectId,
    title: payload.draft.title,
    description: payload.description,
    status: 'todo',
    blockReason: null,
    priority: payload.draft.priority,
    dueAt: payload.draft.dueAt,
    assigneeAgentId: payload.assigneeAgentId,
    sessionId: null,
    sourceType: payload.sourceType,
    sourceRef: payload.sourceRef,
    createdBy: payload.createdBy,
    acceptanceCriteria: payload.draft.acceptanceCriteria,
    acceptanceMethod: null,
    sortOrder: 1,
    createdAt: now,
    updatedAt: now
  };
}

function setup(
  options: {
    configured?: boolean;
    fetchImpl?: DraftServiceDeps['fetchImpl'];
    now?: Date;
    timeoutMs?: number;
  } = {}
) {
  const tasks = new Map<string, TaskDto>();
  const settings = new Map<string, unknown>();
  const usage: DraftUsageRecord[] = [];
  const payloads: DraftTaskCreatePayload[] = [];
  let taskCounter = 0;
  const deps: DraftServiceDeps = {
    workspaceId: 'ws-1',
    llmConfig: options.configured === false
      ? null
      : {
          baseUrl: 'http://127.0.0.1:4310/llm/v1',
          apiKey: 'llm-valid-key',
          model: 'mock-model',
          timeoutMs: options.timeoutMs ?? 4000,
          provider: 'openai-compatible'
        },
    getProjects: () => [
      { id: 'proj_default', name: '默认项目' },
      { id: 'proj_beta', name: 'Beta 发布' }
    ],
    getAgents: () => [{ id: 'agent_mock', name: 'Mock 助手', description: '测试智能体' }],
    getTask: (taskId) => tasks.get(taskId) ?? null,
    createTask: (payload) => {
      taskCounter += 1;
      const task = makeTask(payload, `task-${taskCounter}`);
      tasks.set(task.id, task);
      payloads.push(payload);
      return task;
    },
    getSetting: (key) => settings.get(key),
    setSetting: (key, value) => {
      settings.set(key, value);
    },
    recordUsage: (record) => {
      usage.push(record);
      return `usage-${usage.length}`;
    },
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.now ? { now: () => options.now as Date } : {})
  };
  const service = new DraftService(deps);
  return { service, tasks, payloads, usage, settings };
}

function sampleDraft(overrides: Partial<TaskDraft> = {}): TaskDraft {
  return {
    rawText: '整理评审材料 明天 10:00',
    title: '整理评审材料',
    description: '汇总评审结论',
    priority: 'high',
    dueAt: '2026-12-26T02:00:00.000Z',
    projectId: 'proj_beta',
    suggestedAgentId: 'agent_mock',
    acceptanceCriteria: ['结论明确'],
    subtasks: ['收集材料', '发送通知'],
    confidence: 'high',
    hints: [],
    source: 'llm',
    llm: { status: 'ok', message: null },
    ...overrides
  };
}

describe('DraftService.parse', () => {
  it('falls back to local rules when LLM is not configured and records skipped usage', async () => {
    const { service, usage } = setup({ configured: false, now: new Date(2026, 11, 25, 9, 0) });
    expect(service.getStatus().configured).toBe(false);
    const output = await service.parse({ text: '明天 10:00 写周报 !高 @Beta' });
    expect(output.usageId).toBe('usage-1');
    expect(output.draft.source).toBe('fallback');
    expect(output.draft.llm.status).toBe('skipped');
    expect(output.draft.title).toBe('写周报');
    expect(output.draft.priority).toBe('high');
    expect(output.draft.projectId).toBe('proj_beta');
    expect(output.draft.dueAt).toBe(new Date(2026, 11, 26, 10, 0).toISOString());
    expect(output.draft.hints).toContain('未配置模型，已使用本地规则草稿');

    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      status: 'skipped',
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      durationMs: 0
    });
    expect(usage[0]!.raw).toMatchObject({ purpose: 'task_draft', reason: 'not_configured' });
    expect(JSON.stringify(usage[0]!.raw)).not.toContain('写周报');
  });

  it('merges a successful LLM draft and records tokens/model/duration usage', async () => {
    const { service, usage } = setup({
      now: new Date(2026, 11, 25, 9, 30),
      fetchImpl: async () =>
        llmSuccess({
          title: '整理本周评审待办',
          description: '由 mock LLM 生成的草稿',
          priority: 'medium',
          dueAt: '2026-12-26T02:00:00.000Z',
          projectId: 'proj_beta',
          suggestedAgentId: 'agent_mock',
          acceptanceCriteria: ['有结论'],
          subtasks: ['列清单'],
          confidence: 'high',
          hints: ['由模型建议']
        })
    });
    const output = await service.parse({ text: '明天整理评审待办 @Beta' });
    expect(output.draft.source).toBe('llm');
    expect(output.draft.llm).toEqual({ status: 'ok', message: null });
    expect(output.draft.title).toBe('整理本周评审待办');
    expect(output.draft.projectId).toBe('proj_beta');
    expect(output.draft.suggestedAgentId).toBe('agent_mock');
    expect(output.draft.acceptanceCriteria).toEqual(['有结论']);
    expect(output.draft.subtasks).toEqual(['列清单']);
    expect(output.draft.hints).toContain('由模型建议');
    expect(output.usageId).toBe('usage-1');
    expect(usage[0]).toMatchObject({
      status: 'ok',
      provider: 'openai-compatible',
      model: 'mock-model',
      inputTokens: 42,
      outputTokens: 18,
      totalTokens: 60,
      stopReason: 'stop'
    });
    expect(usage[0]!.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('falls back and records failed usage on HTTP failure or timeout', async () => {
    const { service, usage } = setup({
      fetchImpl: async () => completionResponse({ error: 'unauthorized' }, 401)
    });
    const output = await service.parse({ text: '明天 10:00 写周报' });
    expect(output.draft.source).toBe('fallback');
    expect(output.draft.llm.status).toBe('failed');
    expect(output.draft.title).toBe('写周报');
    expect(output.draft.hints.join('')).toContain('HTTP 401');
    expect(usage[0]).toMatchObject({ status: 'failed', totalTokens: null });

    const slow = setup({
      timeoutMs: 100,
      fetchImpl: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        })
    });
    const slowResult = await slow.service.parse({ text: '慢任务' });
    expect(slowResult.draft.source).toBe('fallback');
    expect(slowResult.draft.llm.status).toBe('failed');
    expect(slowResult.draft.llm.message).toContain('模型请求超时');
    expect(slow.usage[0]).toMatchObject({ status: 'failed' });
  });

  it('skips the LLM in local mode without calling fetch', async () => {
    let called = false;
    const { service, usage } = setup({
      fetchImpl: async () => {
        called = true;
        return llmSuccess({ title: '不应使用' });
      }
    });
    const output = await service.parse({ text: '本地任务', mode: 'local' });
    expect(called).toBe(false);
    expect(output.draft.source).toBe('fallback');
    expect(output.draft.llm).toEqual({ status: 'skipped', message: '已使用本地规则草稿' });
    expect(usage[0]!.raw).toMatchObject({ purpose: 'task_draft', reason: 'local_mode' });
  });
});

describe('DraftService.createTask', () => {
  it('creates a task with capture metadata, subtasks and idempotency', () => {
    const { service, payloads, settings } = setup();
    const draft = sampleDraft();
    const first = service.createTask({ draft, idempotencyKey: 'draft-key-1' });
    expect(first.created).toBe(true);
    expect(first.task.sourceType).toBe('nl');
    expect(first.task.createdBy).toEqual({ type: 'user', captureMethod: 'nl' });
    expect(first.task.sourceRef).toMatchObject({
      captureMethod: 'nl',
      llmSource: 'llm',
      subtasks: ['收集材料', '发送通知']
    });
    expect(typeof first.task.sourceRef?.['draftId']).toBe('string');
    expect(first.task.description).toBe('汇总评审结论\n\n子任务：\n- 收集材料\n- 发送通知');
    expect(first.task.projectId).toBe('proj_beta');
    expect(first.task.assigneeAgentId).toBe('agent_mock');
    expect(payloads).toHaveLength(1);
    expect(settings.get('draft.create.ws-1.draft-key-1')).toEqual({ taskId: first.task.id });

    const second = service.createTask({ draft, idempotencyKey: 'draft-key-1' });
    expect(second.created).toBe(false);
    expect(second.task.id).toBe(first.task.id);
    expect(payloads).toHaveLength(1);
  });

  it('discards unauthorized project and agent ids and supports widget capture method', () => {
    const { service, payloads, tasks } = setup();
    const result = service.createTask({
      draft: sampleDraft({ projectId: 'proj_other', suggestedAgentId: 'agent_other', description: null, subtasks: [] }),
      idempotencyKey: 'k2',
      captureMethod: 'widget'
    });
    expect(result.created).toBe(true);
    expect(result.task.projectId).toBeNull();
    expect(result.task.assigneeAgentId).toBeNull();
    expect(result.task.createdBy).toEqual({ type: 'user', captureMethod: 'widget' });
    expect(result.task.sourceRef).toEqual({
      captureMethod: 'widget',
      draftId: expect.any(String),
      llmSource: 'llm'
    });
    expect(result.task.description).toBeNull();
    expect(payloads[0]!.sourceType).toBe('nl');
    expect(tasks.size).toBe(1);

    const manual = service.createTask({
      draft: sampleDraft(),
      idempotencyKey: 'k3',
      captureMethod: 'manual'
    });
    expect(manual.task.sourceType).toBe('manual');
    expect(manual.task.createdBy).toEqual({ type: 'user', captureMethod: 'manual' });
  });

  it('creates a new task when a stored idempotency mapping points to a missing task', () => {
    const { service, settings, payloads } = setup();
    settings.set('draft.create.ws-1.stale', { taskId: 'missing-task' });
    const result = service.createTask({ draft: sampleDraft(), idempotencyKey: 'stale' });
    expect(result.created).toBe(true);
    expect(payloads).toHaveLength(1);
    expect(settings.get('draft.create.ws-1.stale')).toEqual({ taskId: result.task.id });
  });
});
