import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { McpRpcServer, SessionTokenRegistry } from '../../../apps/desktop/src/main/services/collaboration/mcp-rpc';
import { ProactiveService, type ToolScope } from '../../../apps/desktop/src/main/services/collaboration/proactive';
import { REDACTED } from '../../../apps/desktop/src/main/services/collaboration/redact';
import { FakeProactiveStore, makeAgent } from '../../../apps/desktop/test/collaboration/fake-store';

const servers: McpRpcServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close();
  }
});

function setup() {
  const now = new Date('2026-12-25T10:00:00.000Z');
  const store = new FakeProactiveStore(() => now);
  store.addAgent(
    makeAgent({
      id: 'agent-1',
      permission: { mode: 'ask', canCreateTasks: false, allowedRoots: [], proactiveDailyLimit: 50 }
    })
  );
  store.addAgent(
    makeAgent({
      id: 'agent-2',
      workspaceId: 'ws-2',
      permission: { mode: 'ask', canCreateTasks: true, allowedRoots: [], proactiveDailyLimit: 50 }
    })
  );
  store.addAgent(
    makeAgent({
      id: 'agent-auto',
      permission: { mode: 'ask', canCreateTasks: true, allowedRoots: [], proactiveDailyLimit: 50 }
    })
  );
  store.addSession({ id: 's1', workspaceId: 'ws-1', agentId: 'agent-1', taskId: null, projectId: 'proj-1' });
  store.addSession({ id: 's2', workspaceId: 'ws-2', agentId: 'agent-2', taskId: null, projectId: null });
  store.addSession({ id: 's-auto', workspaceId: 'ws-1', agentId: 'agent-auto', taskId: null, projectId: 'proj-1' });
  store.addProject({
    id: 'proj-1',
    workspaceId: 'ws-1',
    name: '默认项目',
    rootPath: null,
    color: 'jade',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString()
  });
  const service = new ProactiveService({ store, emitEvent: () => undefined, now: () => now });
  const registry = new SessionTokenRegistry();
  registry.register('token-ws1', { sessionId: 's1', workspaceId: 'ws-1', agentId: 'agent-1' });
  registry.register('token-ws2', { sessionId: 's2', workspaceId: 'ws-2', agentId: 'agent-2' });
  registry.register('token-auto', { sessionId: 's-auto', workspaceId: 'ws-1', agentId: 'agent-auto' });
  const server = new McpRpcServer({
    registry,
    handler: (scope: ToolScope, call) => service.call(scope, call.tool, call.arguments)
  });
  return { store, service, server, now };
}

async function start(setupResult: ReturnType<typeof setup>): Promise<string> {
  const url = await setupResult.server.start();
  servers.push(setupResult.server);
  return url;
}

async function callTool(
  baseUrl: string,
  token: string | null,
  tool: string,
  args: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token !== null) headers['x-cotast-session-token'] = token;
  const response = await fetch(`${baseUrl}/rpc`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ tool, arguments: args })
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function rawRpcWithHost(baseUrl: string, hostHeader: string, token: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const url = new URL(`${baseUrl}/rpc`);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        hostname: url.hostname,
        port: Number(url.port),
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          host: hostHeader,
          'content-type': 'application/json',
          'x-cotast-session-token': token
        }
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
          });
        });
      }
    );
    request.on('error', reject);
    request.end(JSON.stringify({ tool: 'task_list', arguments: {} }));
  });
}

describe('security: collaboration MCP RPC boundary', () => {
  it('binds loopback only and rejects forged Host headers (DNS rebinding)', async () => {
    expect(
      () =>
        new McpRpcServer({
          registry: new SessionTokenRegistry(),
          handler: async () => null,
          host: '0.0.0.0'
        })
    ).toThrowError(/loopback/);
    expect(
      () =>
        new McpRpcServer({
          registry: new SessionTokenRegistry(),
          handler: async () => null,
          host: '192.168.1.20'
        })
    ).toThrowError(/loopback/);

    const ctx = setup();
    const url = await start(ctx);
    const port = new URL(url).port;
    const allowedHost = new URL(url).host;
    const ok = await rawRpcWithHost(url, allowedHost, 'token-ws1');
    expect(ok.status).toBe(200);

    const forged = await rawRpcWithHost(url, `evil.test:${port}`, 'token-ws1');
    expect(forged.status).toBe(403);
    expect(forged.body['error']).toMatchObject({ code: 'forbidden_host' });
  });

  it('stores hashed session tokens with timing-safe lookup and lifecycle cleanup', () => {
    const registry = new SessionTokenRegistry();
    const scopeA: ToolScope = { sessionId: 's1', workspaceId: 'ws-1', agentId: 'agent-1' };
    const scopeB: ToolScope = { sessionId: 's2', workspaceId: 'ws-2', agentId: 'agent-2' };
    expect(() => registry.register('   ', scopeA)).toThrowError(/token/);
    expect(() => registry.register('', scopeA)).toThrowError(/token/);
    expect(registry.resolve('token-a')).toBeNull();

    registry.register('token-a', scopeA);
    expect(registry.size()).toBe(1);
    expect(registry.resolve('token-a')).toEqual(scopeA);
    expect(registry.resolve('token-a ')).toBeNull();
    expect(JSON.stringify(registry)).not.toContain('token-a');

    registry.register('token-b', scopeB);
    registry.register('token-a', scopeB);
    expect(registry.size()).toBe(2);
    expect(registry.resolve('token-a')).toEqual(scopeB);

    registry.register('token-session-a', { ...scopeA, sessionId: 'session-a' });
    registry.unregisterSession('session-a');
    expect(registry.resolve('token-session-a')).toBeNull();
    expect(registry.size()).toBe(2);

    registry.unregister('token-a');
    expect(registry.resolve('token-a')).toBeNull();
    expect(registry.resolve('token-b')).toEqual(scopeB);
    expect(registry.size()).toBe(1);
  });

  it('rejects missing, wrong and body-carried tokens and never echoes tokens back', async () => {
    const ctx = setup();
    const url = await start(ctx);
    const missing = await callTool(url, null, 'task_list', {});
    expect(missing.status).toBe(401);
    expect(missing.body['error']).toMatchObject({ code: 'unauthorized' });

    const wrong = await callTool(url, 'token-forged', 'task_list', {});
    expect(wrong.status).toBe(401);

    const bodyToken = await callTool(url, 'token-ws1', 'task_list', { session_token: 'token-ws1' });
    expect(bodyToken.status).toBe(400);
    expect(bodyToken.body['error']).toMatchObject({ code: 'invalid_arguments' });

    const ok = await callTool(url, 'token-ws1', 'task_list', { limit: 5 });
    expect(ok.status).toBe(200);
    const serialized = JSON.stringify(ok.body);
    expect(serialized).not.toContain('token-ws1');
    expect(serialized).not.toContain('token-ws2');
  });

  it('rejects forged scope fields and isolates workspaces by token scope', async () => {
    const ctx = setup();
    const url = await start(ctx);
    for (const forged of ['workspaceId', 'workspace_id', 'agentId', 'sessionId']) {
      const response = await callTool(url, 'token-ws1', 'task_list', { [forged]: 'ws-2' });
      expect(response.body['ok'], forged).toBe(false);
      expect((response.body['error'] as { code: string }).code, forged).toBe('invalid_arguments');
    }

    const ownTask = ctx.store.createTask(
      { workspaceId: 'ws-1', title: '区域一任务', assigneeAgentId: 'agent-1' },
      { type: 'user' }
    );
    const foreignTask = ctx.store.createTask({ workspaceId: 'ws-2', title: '区域二机密任务' }, { type: 'user' });

    const listed = await callTool(url, 'token-ws1', 'task_list', { limit: 50 });
    expect(listed.status).toBe(200);
    const titles = ((listed.body['result'] as { tasks: Array<{ title: string }> }).tasks ?? []).map(
      (task) => task.title
    );
    expect(titles).toEqual(['区域一任务']);
    expect(JSON.stringify(listed.body)).not.toContain('区域二机密任务');

    const crossUpdate = await callTool(url, 'token-ws1', 'task_update', {
      taskId: foreignTask.id,
      description: '越权修改'
    });
    expect(crossUpdate.body['ok']).toBe(false);
    expect((crossUpdate.body['error'] as { code: string }).code).toBe('not_found');
    expect(ctx.store.tasks.get(foreignTask.id)!.description).toBeNull();

    const sameWorkspaceOther = await callTool(url, 'token-ws1', 'task_update', {
      taskId: ownTask.id,
      description: '正常更新'
    });
    expect(sameWorkspaceOther.body['ok']).toBe(true);
    expect(ctx.store.tasks.get(ownTask.id)!.description).toBe('正常更新');
  });

  it('keeps proactive creation off by default and requires same-workspace confirmation', async () => {
    const ctx = setup();
    const url = await start(ctx);
    const draft = await callTool(url, 'token-ws1', 'task_create', {
      title: 'Agent 建议任务',
      description: '需要用户确认'
    });
    expect(draft.status).toBe(200);
    expect(draft.body['ok']).toBe(true);
    const result = draft.body['result'] as { status: string; auditId: string };
    expect(result.status).toBe('pending_confirmation');
    expect(ctx.store.tasks.size).toBe(0);
    expect(ctx.store.calls[0]).toMatchObject({ status: 'pending_confirmation', autoAllowed: false });

    expect(() => ctx.service.confirm(result.auditId, 'ws-2')).toThrowError(/不存在/);
    expect(ctx.store.tasks.size).toBe(0);

    const confirmed = ctx.service.confirm(result.auditId, 'ws-1');
    expect(confirmed.record.status).toBe('confirmed');
    expect(confirmed.task?.sourceType).toBe('agent');
    expect(ctx.store.tasks.size).toBe(1);
  });

  it('enforces the default daily proactive limit of 50 confirmed/auto-created tasks', async () => {
    const ctx = setup();
    const url = await start(ctx);
    for (let index = 0; index < 50; index += 1) {
      const response = await callTool(url, 'token-auto', 'task_create', {
        title: `自动任务 ${index + 1}`,
        idempotency_key: `auto-limit-${index + 1}`
      });
      expect(response.body['ok'], `call ${index + 1}`).toBe(true);
    }
    expect(ctx.store.tasks.size).toBe(50);
    const limited = await callTool(url, 'token-auto', 'task_create', {
      title: '第 51 个任务',
      idempotency_key: 'auto-limit-51'
    });
    expect(limited.body['ok']).toBe(false);
    expect((limited.body['error'] as { code: string }).code).toBe('daily_limit_exceeded');
    expect(ctx.store.tasks.size).toBe(50);
  });

  it('deduplicates idempotency keys per session and redacts secrets from audit params', async () => {
    const ctx = setup();
    const url = await start(ctx);
    const secret = 'sk-super-secret-value-123456';
    const first = await callTool(url, 'token-ws1', 'task_create', {
      title: '含密钥描述',
      description: `api_key=${secret} Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig`,
      idempotency_key: 'idem-1'
    });
    expect(first.body['ok']).toBe(true);
    const firstAudit = first.body['result'] as { auditId: string };
    const repeated = await callTool(url, 'token-ws1', 'task_create', {
      title: '重复调用',
      idempotency_key: 'idem-1'
    });
    const repeatedAudit = repeated.body['result'] as { auditId: string };
    expect(repeatedAudit.auditId).toBe(firstAudit.auditId);
    expect(ctx.store.calls).toHaveLength(1);

    const sameKeyOtherSession = await callTool(url, 'token-ws2', 'task_create', {
      title: '另一会话同名键',
      idempotency_key: 'idem-1'
    });
    expect(sameKeyOtherSession.body['ok']).toBe(true);
    expect((sameKeyOtherSession.body['result'] as { auditId: string }).auditId).not.toBe(firstAudit.auditId);
    expect(ctx.store.calls).toHaveLength(2);

    const record = ctx.store.calls[0]!;
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(JSON.stringify(record.params)).toContain(REDACTED);
    expect(record.paramsSummary).not.toContain(secret);
  });
});
