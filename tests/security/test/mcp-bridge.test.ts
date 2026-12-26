import { describe, expect, it } from 'vitest';
import {
  buildRpcRequest,
  inboxLinkTaskInputSchema,
  inboxListInputSchema,
  resolveBridgeConfig,
  SESSION_TOKEN_HEADER,
  taskCreateInputSchema,
  taskListInputSchema,
  taskUpdateInputSchema,
  todoAddInputSchema
} from '@cotask/mcp-bridge';

describe('security: MCP bridge config validation', () => {
  it('rejects empty, multi-line and credential-bearing configuration', () => {
    expect(() => resolveBridgeConfig({ rpcUrl: 'http://127.0.0.1:3000', sessionToken: '' })).toThrow();
    expect(() => resolveBridgeConfig({ rpcUrl: 'http://127.0.0.1:3000', sessionToken: 'bad\ntoken' })).toThrow();
    expect(() => resolveBridgeConfig({ rpcUrl: 'http://127.0.0.1:3000', sessionToken: 'bad\rtoken' })).toThrow();
    expect(() => resolveBridgeConfig({ rpcUrl: 'ftp://127.0.0.1:3000', sessionToken: 'tok' })).toThrow();
    expect(() => resolveBridgeConfig({ rpcUrl: 'http://user:pass@127.0.0.1:3000', sessionToken: 'tok' })).toThrow();
    expect(() => resolveBridgeConfig({ rpcUrl: 'http://127.0.0.1:3000/?a=1', sessionToken: 'tok' })).toThrow();
    expect(() => resolveBridgeConfig({ rpcUrl: 'http://127.0.0.1:3000/#frag', sessionToken: 'tok' })).toThrow();
    expect(resolveBridgeConfig({ rpcUrl: 'http://127.0.0.1:3000/', sessionToken: 'tok' })).toEqual({
      rpcUrl: 'http://127.0.0.1:3000',
      sessionToken: 'tok'
    });
  });
});

describe('security: MCP tool schemas reject forged identity/scope fields', () => {
  const forgedKeys = ['session_token', 'sessionToken', 'session-token', 'x-cotask-session-token', 'workspaceId', 'workspace_id'];
  const schemas = [
    taskCreateInputSchema,
    taskUpdateInputSchema,
    taskListInputSchema,
    todoAddInputSchema,
    inboxListInputSchema,
    inboxLinkTaskInputSchema
  ];

  it('rejects every token/workspace field on every tool', () => {
    const validInputs: Array<Record<string, unknown>> = [
      { title: 'task' },
      { taskId: 't1', status: 'todo' },
      { limit: 10 },
      { text: 'todo' },
      { source: 'zentao' },
      { inboxItemId: 'i1', taskId: 't1' }
    ];
    schemas.forEach((schema, index) => {
      const base = validInputs[index] ?? {};
      expect(schema.safeParse(base).success).toBe(true);
      for (const key of forgedKeys) {
        expect(schema.safeParse({ ...base, [key]: 'forged' }).success).toBe(false);
      }
    });
  });

  it('defaults task_list limit to 20 and caps it at 100', () => {
    expect(taskListInputSchema.parse({})).toEqual({ limit: 20 });
    expect(taskListInputSchema.safeParse({ limit: 100 }).success).toBe(true);
    expect(taskListInputSchema.safeParse({ limit: 101 }).success).toBe(false);
  });
});

describe('security: session token is header-only', () => {
  it('never serializes the session token into the RPC body', () => {
    const token = 'tok-security-test-0123456789';
    const config = resolveBridgeConfig({ rpcUrl: 'http://127.0.0.1:4321', sessionToken: token });
    const request = buildRpcRequest(config, 'task_create', { title: 'hello' });
    expect(request.url).toBe('http://127.0.0.1:4321/rpc');
    expect(request.method).toBe('POST');
    expect(request.headers[SESSION_TOKEN_HEADER]).toBe(token);
    expect(request.headers['content-type']).toContain('application/json');
    expect(request.body).not.toContain(token);
    expect(request.body).not.toContain('session_token');
    expect(JSON.parse(request.body)).toEqual({
      tool: 'task_create',
      arguments: { title: 'hello' }
    });
  });
});
