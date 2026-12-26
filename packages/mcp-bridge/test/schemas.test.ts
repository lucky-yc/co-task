import { describe, expect, it } from 'vitest';
import {
  BridgeConfigError,
  DEFAULT_LIST_LIMIT,
  MCP_SERVER_NAME,
  MCP_TOOL_NAMES,
  SESSION_TOKEN_HEADER,
  buildRpcEndpoint,
  buildRpcRequest,
  inboxLinkTaskInputSchema,
  inboxListInputSchema,
  normalizeRpcUrl,
  normalizeSessionToken,
  taskCreateInputSchema,
  taskListInputSchema,
  taskUpdateInputSchema,
  todoAddInputSchema,
  type BridgeConfig
} from '../src/index.js';

const VALID_CONFIG: BridgeConfig = {
  rpcUrl: 'http://127.0.0.1:43123',
  sessionToken: 'session-token-abc'
};

describe('MCP bridge constants', () => {
  it('exposes the six M0 tools and never schedule_create', () => {
    expect(MCP_SERVER_NAME).toBe('cotask');
    expect([...MCP_TOOL_NAMES]).toEqual([
      'task_create',
      'task_update',
      'task_list',
      'todo_add',
      'inbox_list',
      'inbox_link_task'
    ]);
    expect(MCP_TOOL_NAMES).not.toContain('schedule_create');
  });
});

describe('buildRpcRequest', () => {
  it('posts { tool, arguments } to /rpc with the session token only in headers', () => {
    const request = buildRpcRequest(VALID_CONFIG, 'task_create', { title: 'Write tests' });

    expect(request.url).toBe('http://127.0.0.1:43123/rpc');
    expect(request.method).toBe('POST');
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers[SESSION_TOKEN_HEADER]).toBe('session-token-abc');
    expect(JSON.parse(request.body)).toEqual({
      tool: 'task_create',
      arguments: { title: 'Write tests' }
    });
    expect(request.body).not.toContain('session-token-abc');
  });

  it('normalizes trailing slashes on the base URL', () => {
    expect(buildRpcEndpoint('http://127.0.0.1:43123')).toBe('http://127.0.0.1:43123/rpc');
    expect(buildRpcEndpoint('http://127.0.0.1:43123/')).toBe('http://127.0.0.1:43123/rpc');
    expect(buildRpcEndpoint('http://127.0.0.1:43123///')).toBe('http://127.0.0.1:43123/rpc');
    expect(buildRpcEndpoint('http://127.0.0.1:43123/api/')).toBe('http://127.0.0.1:43123/api/rpc');
  });
});

describe('RPC config validation', () => {
  it('accepts loopback http(s) base URLs and strips trailing slashes', () => {
    expect(normalizeRpcUrl('http://127.0.0.1:43123')).toBe('http://127.0.0.1:43123');
    expect(normalizeRpcUrl('http://127.0.0.1:43123/')).toBe('http://127.0.0.1:43123');
    expect(normalizeRpcUrl('  http://localhost:8080/base/  ')).toBe('http://localhost:8080/base');
    expect(normalizeRpcUrl('https://127.0.0.1:43123')).toBe('https://127.0.0.1:43123');
  });

  it.each([
    ['empty', ''],
    ['not a URL', 'not-a-url'],
    ['unsupported scheme', 'ftp://127.0.0.1:43123'],
    ['credentials', 'http://user:pass@127.0.0.1:43123'],
    ['query string', 'http://127.0.0.1:43123/?x=1'],
    ['fragment', 'http://127.0.0.1:43123/#frag']
  ])('rejects invalid COTASK_RPC_URL (%s)', (_label, rawUrl) => {
    expect(() => normalizeRpcUrl(rawUrl)).toThrow(BridgeConfigError);
  });

  it.each([
    ['empty', ''],
    ['whitespace only', '   '],
    ['line break', 'token\nvalue'],
    ['carriage return', 'token\rvalue']
  ])('rejects invalid COTASK_SESSION_TOKEN (%s)', (_label, rawToken) => {
    expect(() => normalizeSessionToken(rawToken)).toThrow(BridgeConfigError);
  });

  it('accepts a non-empty token and trims surrounding whitespace', () => {
    expect(normalizeSessionToken('  token-123  ')).toBe('token-123');
  });
});

describe('tool input schemas', () => {
  it('rejects token-like arguments on every tool (strict objects)', () => {
    const cases: Array<{ name: string; schema: { safeParse: (value: unknown) => { success: boolean } }; valid: Record<string, unknown> }> = [
      { name: 'task_create', schema: taskCreateInputSchema, valid: { title: 'x' } },
      { name: 'task_update', schema: taskUpdateInputSchema, valid: { taskId: 't1', status: 'done' } },
      { name: 'task_list', schema: taskListInputSchema, valid: { status: 'todo' } },
      { name: 'todo_add', schema: todoAddInputSchema, valid: { text: 'todo' } },
      { name: 'inbox_list', schema: inboxListInputSchema, valid: { source: 'zentao' } },
      {
        name: 'inbox_link_task',
        schema: inboxLinkTaskInputSchema,
        valid: { inboxItemId: 'i1', taskId: 't1' }
      }
    ];

    for (const { name, schema, valid } of cases) {
      expect(schema.safeParse(valid).success, `${name} accepts valid arguments`).toBe(true);
      for (const tokenKey of ['session_token', 'sessionToken']) {
        const result = schema.safeParse({ ...valid, [tokenKey]: 'other' });
        expect(result.success, `${name} rejects ${tokenKey}`).toBe(false);
      }
      expect(schema.safeParse({ ...valid, workspace_id: 'other-workspace' }).success).toBe(false);
    }
  });

  it('validates task_create fields', () => {
    expect(taskCreateInputSchema.safeParse({ title: 'a'.repeat(200) }).success).toBe(true);
    expect(taskCreateInputSchema.safeParse({ title: '' }).success).toBe(false);
    expect(taskCreateInputSchema.safeParse({ title: 'a'.repeat(201) }).success).toBe(false);
    expect(taskCreateInputSchema.safeParse({ title: 'ok', priority: 'urgent' }).success).toBe(false);
    expect(taskCreateInputSchema.safeParse({ title: 'ok', source: 'email' }).success).toBe(false);

    const parsed = taskCreateInputSchema.parse({
      title: 'Task',
      description: 'Details',
      source: 'agent',
      sourceRef: 'session-1',
      dedupeKey: 'dedupe-1',
      priority: 'high'
    });
    expect(parsed).toEqual({
      title: 'Task',
      description: 'Details',
      source: 'agent',
      sourceRef: 'session-1',
      dedupeKey: 'dedupe-1',
      priority: 'high'
    });
  });

  it('accepts extended task_create fields and due_at on task_update', () => {
    const parsed = taskCreateInputSchema.parse({
      title: 'Extended',
      idempotency_key: 'turn-1-task_create',
      acceptance_criteria: ['结果可复查'],
      due_at: '2026-12-26T10:00:00.000Z',
      project_id: 'proj_default',
      subtasks: ['步骤一']
    });
    expect(parsed.idempotency_key).toBe('turn-1-task_create');
    expect(parsed.acceptance_criteria).toEqual(['结果可复查']);
    expect(taskCreateInputSchema.safeParse({ title: 'x', idempotency_key: 'bad\nkey' }).success).toBe(false);
    expect(taskCreateInputSchema.safeParse({ title: 'x', due_at: 'not-a-date' }).success).toBe(false);
    expect(taskUpdateInputSchema.safeParse({ taskId: 't1', due_at: '2026-12-26T10:00:00.000Z' }).success).toBe(true);
    expect(taskUpdateInputSchema.safeParse({ taskId: 't1', due_at: 'nope' }).success).toBe(false);
  });

  it('requires task_update to change at least one field', () => {
    expect(taskUpdateInputSchema.safeParse({ taskId: 't1' }).success).toBe(false);
    expect(taskUpdateInputSchema.safeParse({ taskId: 't1', title: 'New' }).success).toBe(true);
    expect(taskUpdateInputSchema.safeParse({ taskId: 't1', description: 'Note' }).success).toBe(true);
    expect(taskUpdateInputSchema.safeParse({ taskId: 't1', status: 'canceled' }).success).toBe(true);
    expect(taskUpdateInputSchema.safeParse({ taskId: 't1', status: 'archived' }).success).toBe(false);
    expect(taskUpdateInputSchema.safeParse({ taskId: '', status: 'done' }).success).toBe(false);
  });

  it('applies the default limit of 20 and enforces the 1..100 bound', () => {
    expect(DEFAULT_LIST_LIMIT).toBe(20);
    expect(taskListInputSchema.parse({})).toEqual({ limit: 20 });
    expect(inboxListInputSchema.parse({ source: 'github-issues' })).toEqual({
      source: 'github-issues',
      limit: 20
    });
    expect(taskListInputSchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(taskListInputSchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(taskListInputSchema.safeParse({ limit: 1.5 }).success).toBe(false);
    expect(taskListInputSchema.safeParse({ status: 'blocked' }).success).toBe(false);
    expect(inboxListInputSchema.safeParse({ source: 'jira' }).success).toBe(false);
  });

  it('validates todo_add and inbox_link_task fields', () => {
    expect(todoAddInputSchema.safeParse({ text: '' }).success).toBe(false);
    expect(todoAddInputSchema.safeParse({ text: 'Call QA', taskId: 't1' }).success).toBe(true);
    expect(inboxLinkTaskInputSchema.safeParse({ inboxItemId: 'i1', taskId: '' }).success).toBe(false);
    expect(inboxLinkTaskInputSchema.safeParse({ inboxItemId: 'i1', taskId: 't1' }).success).toBe(true);
  });
});
