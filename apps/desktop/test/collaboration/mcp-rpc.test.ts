import { afterEach, describe, expect, it } from 'vitest';
import { McpRpcServer, SessionTokenRegistry, MCP_RPC_MAX_BODY_BYTES } from '../../src/main/services/collaboration/mcp-rpc';
import { ToolCallError, type ToolScope } from '../../src/main/services/collaboration/proactive';

async function startServer(handler?: (scope: ToolScope, call: unknown) => Promise<unknown>) {
  const registry = new SessionTokenRegistry();
  const scope: ToolScope = { sessionId: 's1', workspaceId: 'ws-1', agentId: 'a1' };
  registry.register('token-1', scope);
  const calls: unknown[] = [];
  const server = new McpRpcServer({
    registry,
    handler: async (receivedScope, call) => {
      calls.push({ scope: receivedScope, call });
      if (handler) return handler(receivedScope, call);
      return { echo: call };
    }
  });
  const url = await server.start();
  return { server, url, registry, calls };
}

const servers: McpRpcServer[] = [];
afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close();
  }
});

describe('McpRpcServer', () => {
  it('requires the session token header and rejects body tokens', async () => {
    const { server, url } = await startServer();
    servers.push(server);
    const noToken = await fetch(`${url}/rpc`, { method: 'POST', body: JSON.stringify({ tool: 'task_list', arguments: {} }) });
    expect(noToken.status).toBe(401);
    expect((await noToken.json()).error.code).toBe('unauthorized');

    const badToken = await fetch(`${url}/rpc`, {
      method: 'POST',
      headers: { 'x-cotast-session-token': 'wrong' },
      body: JSON.stringify({ tool: 'task_list', arguments: {} })
    });
    expect(badToken.status).toBe(401);

    const bodyToken = await fetch(`${url}/rpc`, {
      method: 'POST',
      headers: { 'x-cotast-session-token': 'token-1', 'content-type': 'application/json' },
      body: JSON.stringify({ tool: 'task_list', arguments: { session_token: 'token-1' } })
    });
    expect(bodyToken.status).toBe(400);
    expect((await bodyToken.json()).error.code).toBe('invalid_arguments');
  });

  it('dispatches valid calls with the token scope only', async () => {
    const { server, url, calls } = await startServer();
    servers.push(server);
    const response = await fetch(`${url}/rpc`, {
      method: 'POST',
      headers: { 'x-cotast-session-token': 'token-1', 'content-type': 'application/json' },
      body: JSON.stringify({ tool: 'task_create', arguments: { title: '测试' } })
    });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.ok).toBe(true);
    expect(payload.result.echo.tool).toBe('task_create');
    expect(calls[0]).toMatchObject({ scope: { sessionId: 's1', workspaceId: 'ws-1', agentId: 'a1' } });
  });

  it('maps tool errors to ok:false payloads and enforces method, path and body limits', async () => {
    const { server, url } = await startServer(async () => {
      throw new ToolCallError('daily_limit_exceeded', 'limit');
    });
    servers.push(server);
    const toolError = await fetch(`${url}/rpc`, {
      method: 'POST',
      headers: { 'x-cotast-session-token': 'token-1' },
      body: JSON.stringify({ tool: 'task_create', arguments: { title: 'x' } })
    });
    expect(toolError.status).toBe(200);
    expect(await toolError.json()).toEqual({ ok: false, error: { code: 'daily_limit_exceeded', message: 'limit' } });

    const wrongPath = await fetch(`${url}/other`, { method: 'POST' });
    expect(wrongPath.status).toBe(404);
    const wrongMethod = await fetch(`${url}/rpc`, { method: 'GET' });
    expect(wrongMethod.status).toBe(405);
    const huge = await fetch(`${url}/rpc`, {
      method: 'POST',
      headers: { 'x-cotast-session-token': 'token-1' },
      body: 'x'.repeat(MCP_RPC_MAX_BODY_BYTES + 10)
    });
    expect(huge.status).toBe(413);
    expect((await huge.json()).error.code).toBe('payload_too_large');
  });
});
