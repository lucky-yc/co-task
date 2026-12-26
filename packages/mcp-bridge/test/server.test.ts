import { InMemoryTransport } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import {
  BridgeConfigError,
  createCotaskMcpServer,
  type CreateCotaskMcpServerOptions
} from '../src/index.js';

type TransportMessage = Parameters<InMemoryTransport['send']>[0];

interface RawRpcResponse {
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
}

interface ToolCallPayload {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

class InMemoryRpcPeer {
  private nextId = 1;
  private readonly waiters = new Map<number, (response: RawRpcResponse) => void>();

  constructor(private readonly transport: InMemoryTransport) {
    transport.onmessage = (message) => {
      const raw = message as unknown as RawRpcResponse;
      if (typeof raw.id === 'number') {
        const waiter = this.waiters.get(raw.id);
        if (waiter) {
          this.waiters.delete(raw.id);
          waiter(raw);
        }
      }
    };
  }

  request(method: string, params?: unknown, timeoutMs = 2000): Promise<RawRpcResponse> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeoutMs);
      this.waiters.set(id, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      const message = {
        jsonrpc: '2.0',
        id,
        method,
        ...(params === undefined ? {} : { params })
      } as unknown as TransportMessage;
      void this.transport.send(message).catch((error: unknown) => {
        clearTimeout(timer);
        this.waiters.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  async notify(method: string, params?: unknown): Promise<void> {
    const message = {
      jsonrpc: '2.0',
      method,
      ...(params === undefined ? {} : { params })
    } as unknown as TransportMessage;
    await this.transport.send(message);
  }
}

interface ConnectedServer {
  close: () => Promise<void>;
  callTool: (name: string, args?: Record<string, unknown>) => Promise<RawRpcResponse>;
  listTools: () => Promise<RawRpcResponse>;
}

async function connectServer(overrides: Partial<CreateCotaskMcpServerOptions> = {}): Promise<ConnectedServer> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createCotaskMcpServer({
    rpcUrl: 'http://127.0.0.1:43123',
    sessionToken: 'unit-session-token',
    ...overrides
  });
  const peer = new InMemoryRpcPeer(clientTransport);
  await server.connect(serverTransport);
  const init = await peer.request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'cotask-mcp-bridge-unit', version: '0.0.0' }
  });
  expect(init.error).toBeUndefined();
  await peer.notify('notifications/initialized');
  return {
    close: () => server.close(),
    callTool: (name, args = {}) => peer.request('tools/call', { name, arguments: args }),
    listTools: () => peer.request('tools/list', {})
  };
}

function readToolResult(response: RawRpcResponse): ToolCallPayload {
  expect(response.error).toBeUndefined();
  const result = response.result as ToolCallPayload | undefined;
  expect(result).toBeDefined();
  expect(Array.isArray(result?.content)).toBe(true);
  return result as ToolCallPayload;
}

function readErrorPayload(payload: ToolCallPayload): { code: string; message: string } {
  expect(payload.isError).toBe(true);
  const text = payload.content[0]?.text ?? '';
  const parsed = JSON.parse(text) as { error?: { code?: string; message?: string } };
  expect(parsed.error).toBeDefined();
  return {
    code: parsed.error?.code ?? '',
    message: parsed.error?.message ?? ''
  };
}

describe('createCotaskMcpServer (in-memory transport)', () => {
  it('rejects invalid bridge configuration', () => {
    expect(() => createCotaskMcpServer({ rpcUrl: '', sessionToken: 'token' })).toThrow(BridgeConfigError);
    expect(() =>
      createCotaskMcpServer({ rpcUrl: 'http://127.0.0.1:43123', sessionToken: '   ' })
    ).toThrow(BridgeConfigError);
    expect(() =>
      createCotaskMcpServer({ rpcUrl: 'http://127.0.0.1:43123', sessionToken: 'token', timeoutMs: 0 })
    ).toThrow(RangeError);
  });

  it('forwards validated arguments through fetchImpl and relays the RPC result', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(
        JSON.stringify({ ok: true, result: { status: 'created', task: { id: 'task-1' } } }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };
    const connection = await connectServer({ fetchImpl });
    try {
      const response = await connection.callTool('task_create', {
        title: 'Unit task',
        priority: 'medium'
      });
      const toolResult = readToolResult(response);
      expect(toolResult.isError).toBeUndefined();
      expect(JSON.parse(toolResult.content[0]?.text ?? '')).toEqual({
        status: 'created',
        task: { id: 'task-1' }
      });

      expect(calls).toHaveLength(1);
      const call = calls[0];
      if (!call) throw new Error('expected one fetch call');
      expect(call.url).toBe('http://127.0.0.1:43123/rpc');
      expect(call.init?.method).toBe('POST');
      const headers = call.init?.headers as Record<string, string>;
      expect(headers['content-type']).toBe('application/json');
      expect(headers['x-cotask-session-token']).toBe('unit-session-token');
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
      expect(JSON.parse(String(call.init?.body))).toEqual({
        tool: 'task_create',
        arguments: { title: 'Unit task', priority: 'medium' }
      });
    } finally {
      await connection.close();
    }
  });

  it('rejects session token arguments before fetchImpl is called', async () => {
    let fetchCalls = 0;
    const fetchImpl: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify({ ok: true, result: { ok: true } }), { status: 200 });
    };
    const connection = await connectServer({ fetchImpl });
    try {
      for (const args of [
        { title: 'x', session_token: 'other' },
        { title: 'x', sessionToken: 'other' }
      ]) {
        const response = await connection.callTool('task_create', args);
        const toolResult = readToolResult(response);
        expect(toolResult.isError).toBe(true);
      }
      expect(fetchCalls).toBe(0);

      const okResponse = await connection.callTool('task_create', { title: 'x' });
      expect(readToolResult(okResponse).isError).toBeUndefined();
      expect(fetchCalls).toBe(1);
    } finally {
      await connection.close();
    }
  });

  it('times out (and aborts the signal) when fetchImpl never settles', async () => {
    let observedSignal: AbortSignal | undefined;
    const fetchImpl: typeof fetch = (_input, init) => {
      observedSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => {
        // Deliberately ignore the abort signal to prove the bridge timeout does not depend on it.
      });
    };
    const connection = await connectServer({ fetchImpl, timeoutMs: 30 });
    try {
      const response = await connection.callTool('task_create', { title: 'Slow task' });
      const payload = readErrorPayload(readToolResult(response));
      expect(payload.code).toBe('timeout');
      expect(payload.message).toContain('timed out after 30ms');
      expect(observedSignal?.aborted).toBe(true);

      const listResponse = await connection.listTools();
      expect(listResponse.error).toBeUndefined();
    } finally {
      await connection.close();
    }
  });

  it('maps a fetch rejection to a network error and keeps serving', async () => {
    const fetchImpl: typeof fetch = () => {
      throw new Error('socket exploded');
    };
    const connection = await connectServer({ fetchImpl });
    try {
      const response = await connection.callTool('todo_add', { text: 'Follow up' });
      const payload = readErrorPayload(readToolResult(response));
      expect(payload.code).toBe('network');
      expect(payload.message).toContain('socket exploded');

      const listResponse = await connection.listTools();
      expect(listResponse.error).toBeUndefined();
      const result = listResponse.result as { tools?: Array<{ name: string }> };
      expect(result.tools?.map((tool) => tool.name).sort()).toEqual(
        ['inbox_link_task', 'inbox_list', 'task_create', 'task_list', 'task_update', 'todo_add'].sort()
      );
    } finally {
      await connection.close();
    }
  });

  it('maps RPC errors, HTTP errors and malformed responses to JSON tool errors', async () => {
    let nextFetch: () => Promise<Response> = async () =>
      new Response(JSON.stringify({ ok: true, result: null }), { status: 200 });
    const fetchImpl: typeof fetch = () => nextFetch();
    const connection = await connectServer({ fetchImpl });
    try {
      nextFetch = async () =>
        new Response(
          JSON.stringify({
            ok: false,
            error: { code: 'daily_limit_exceeded', message: 'daily proactive task limit reached' }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      expect(readErrorPayload(readToolResult(await connection.callTool('task_list', {})))).toEqual({
        code: 'daily_limit_exceeded',
        message: 'daily proactive task limit reached'
      });

      nextFetch = async () => new Response('no token', { status: 401 });
      expect(readErrorPayload(readToolResult(await connection.callTool('task_list', {})))).toEqual({
        code: 'unauthorized',
        message: 'RPC endpoint rejected the session token (HTTP 401)'
      });

      nextFetch = async () => new Response('boom', { status: 500 });
      const httpError = readErrorPayload(readToolResult(await connection.callTool('task_list', {})));
      expect(httpError.code).toBe('http_error');
      expect(httpError.message).toContain('500');

      nextFetch = async () => new Response('not json', { status: 200 });
      const invalid = readErrorPayload(readToolResult(await connection.callTool('task_list', {})));
      expect(invalid.code).toBe('invalid_response');

      nextFetch = async () => new Response(JSON.stringify({ ok: true, result: null }), { status: 200 });
      const ok = readToolResult(await connection.callTool('task_list', {}));
      expect(ok.isError).toBeUndefined();
      expect(JSON.parse(ok.content[0]?.text ?? '')).toBeNull();
    } finally {
      await connection.close();
    }
  });
});
