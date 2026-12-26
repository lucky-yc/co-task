import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MCP_TOOL_NAMES } from '../src/index.js';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const distCli = resolvePath(packageDir, 'dist', 'cli.js');
const distServer = resolvePath(packageDir, 'dist', 'server.js');
const srcDir = resolvePath(packageDir, 'src');

const VALID_TOKEN = 'test-session-token';
const FORGED_TOKEN = 'forged-token';
const MCP_PROTOCOL_VERSION = '2025-11-25';

interface RecordedRpcRequest {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
  rawBody: string;
}

interface StubReply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
}

type StubHandler = (request: RecordedRpcRequest) => StubReply | Promise<StubReply>;

interface RpcStub {
  url: string;
  requests: RecordedRpcRequest[];
  setHandler: (handler: StubHandler) => void;
  close: () => Promise<void>;
}

const defaultStubHandler: StubHandler = (request) => {
  const tool = typeof request.body.tool === 'string' ? request.body.tool : 'unknown';
  return {
    status: 200,
    body: { ok: true, result: { echoed: { tool, arguments: request.body.arguments } } }
  };
};

async function startRpcStub(initialHandler: StubHandler): Promise<RpcStub> {
  const requests: RecordedRpcRequest[] = [];
  let handler = initialHandler;
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(rawBody) as unknown;
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>;
        }
      } catch {
        // Leave body empty; tests always send JSON.
      }
      const recorded: RecordedRpcRequest = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
        rawBody
      };
      requests.push(recorded);
      void Promise.resolve(handler(recorded)).then(
        (reply) => {
          if (res.writableEnded) return;
          const status = reply.status ?? 200;
          res.writeHead(status, {
            'content-type': 'application/json',
            ...(reply.headers ?? {})
          });
          res.end(reply.rawBody ?? JSON.stringify(reply.body ?? { ok: true, result: null }));
        },
        (error: unknown) => {
          if (res.writableEnded) return;
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: { code: 'stub_error', message: String(error) } }));
        }
      );
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('RPC stub did not bind a TCP port');
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    setHandler: (next) => {
      handler = next;
    },
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  };
}

interface RawRpcResponse {
  jsonrpc?: string;
  id?: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

type PendingWaiter = {
  resolve: (response: RawRpcResponse) => void;
  reject: (error: Error) => void;
};

class BridgeProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly stdoutMessages: unknown[] = [];
  readonly unparsedStdoutLines: string[] = [];
  stderr = '';
  private buffer = '';
  private nextId = 1;
  private exited = false;
  private readonly pending = new Map<number, PendingWaiter>();
  private readonly exitPromise: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  constructor(env: NodeJS.ProcessEnv, args: string[] = [distCli]) {
    this.child = spawn(process.execPath, args, {
      cwd: packageDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      this.onStdout(chunk);
    });
    this.child.stderr.on('data', (chunk: string) => {
      this.stderr += chunk;
    });
    this.child.stdin.on('error', () => undefined);
    this.exitPromise = new Promise((resolve) => {
      this.child.once('close', (code, signal) => {
        this.exited = true;
        const error = new Error(
          `bridge process exited (code=${String(code)}, signal=${String(signal)}): ${this.stderr}`
        );
        for (const waiter of this.pending.values()) {
          waiter.reject(error);
        }
        this.pending.clear();
        resolve({ code, signal });
      });
    });
    this.child.once('error', (error) => {
      const wrapped = new Error(`failed to spawn bridge: ${error.message}`);
      for (const waiter of this.pending.values()) {
        waiter.reject(wrapped);
      }
      this.pending.clear();
    });
  }

  get isAlive(): boolean {
    return !this.exited;
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line.length === 0) continue;
      let message: unknown;
      try {
        message = JSON.parse(line) as unknown;
      } catch {
        this.unparsedStdoutLines.push(line);
        continue;
      }
      this.stdoutMessages.push(message);
      if (typeof message === 'object' && message !== null && 'id' in message) {
        const response = message as RawRpcResponse;
        if (typeof response.id === 'number') {
          const waiter = this.pending.get(response.id);
          if (waiter) {
            this.pending.delete(response.id);
            waiter.resolve(response);
          }
        }
      }
    }
  }

  request(method: string, params?: unknown, timeoutMs = 5000): Promise<RawRpcResponse> {
    if (this.exited) {
      return Promise.reject(new Error(`bridge process already exited: ${this.stderr}`));
    }
    const id = this.nextId++;
    const payload: Record<string, unknown> = { jsonrpc: '2.0', id, method };
    if (params !== undefined) {
      payload.params = params;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timed out waiting for ${method} response; stderr=${this.stderr}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (response) => {
          clearTimeout(timer);
          resolve(response);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      try {
        this.child.stdin.write(`${JSON.stringify(payload)}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  notify(method: string, params?: unknown): void {
    const payload: Record<string, unknown> = { jsonrpc: '2.0', method };
    if (params !== undefined) {
      payload.params = params;
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async initialize(): Promise<RawRpcResponse> {
    const response = await this.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'cotask-mcp-bridge-test', version: '0.0.0' }
    });
    if (response.error !== undefined) {
      throw new Error(`initialize failed: ${JSON.stringify(response.error)}; stderr=${this.stderr}`);
    }
    this.notify('notifications/initialized');
    return response;
  }

  callTool(name: string, args: Record<string, unknown> = {}): Promise<RawRpcResponse> {
    return this.request('tools/call', { name, arguments: args });
  }

  async close(): Promise<void> {
    if (this.exited) return;
    this.child.stdin.end();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.exitPromise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3000);
      })
    ]);
    if (timer !== undefined) clearTimeout(timer);
    if (!this.exited) {
      this.child.kill();
      await this.exitPromise;
    }
  }
}

function cleanEnv(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.COTASK_RPC_URL;
  delete env.COTASK_SESSION_TOKEN;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

interface ToolCallPayload {
  content: Array<{ type?: unknown; text?: unknown }>;
  isError: boolean;
}

function readToolResult(response: RawRpcResponse): ToolCallPayload {
  expect(response.error).toBeUndefined();
  const result = response.result as { content?: unknown; isError?: unknown } | undefined;
  expect(result).toBeDefined();
  expect(Array.isArray(result?.content)).toBe(true);
  return {
    content: (result?.content ?? []) as Array<{ type?: unknown; text?: unknown }>,
    isError: result?.isError === true
  };
}

function parseToolResultJson(payload: ToolCallPayload): unknown {
  const first = payload.content[0];
  expect(first?.type).toBe('text');
  expect(typeof first?.text).toBe('string');
  return JSON.parse(String(first?.text)) as unknown;
}

function readErrorJson(payload: ToolCallPayload): { code: string; message: string } {
  expect(payload.isError).toBe(true);
  const parsed = parseToolResultJson(payload) as { error?: { code?: string; message?: string } };
  expect(parsed.error).toBeDefined();
  return {
    code: parsed.error?.code ?? '',
    message: parsed.error?.message ?? ''
  };
}

function latestMtimeMs(dir: string): number {
  let latest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolvePath(dir, entry.name);
    const mtime = entry.isDirectory() ? latestMtimeMs(full) : statSync(full).mtimeMs;
    if (mtime > latest) latest = mtime;
  }
  return latest;
}

function ensureBuilt(): void {
  const distMtime =
    existsSync(distCli) && existsSync(distServer) ? statSync(distCli).mtimeMs : 0;
  if (distMtime >= latestMtimeMs(srcDir)) {
    return;
  }
  const args = ['pnpm', '--filter', '@cotask/mcp-bridge', 'build'];
  const result =
    process.platform === 'win32'
      ? spawnSync(
          process.env.ComSpec ?? 'cmd.exe',
          ['/d', '/s', '/c', `corepack.cmd ${args.join(' ')}`],
          {
            cwd: repoRoot,
            encoding: 'utf8',
            timeout: 180_000,
            windowsVerbatimArguments: true
          }
        )
      : spawnSync('corepack', args, { cwd: repoRoot, encoding: 'utf8', timeout: 180_000 });
  if (result.status !== 0) {
    throw new Error(
      `failed to build @cotask/mcp-bridge (status=${String(result.status)}): ${
        result.stderr || result.stdout || result.error?.message || 'unknown error'
      }`
    );
  }
}

function spawnBridge(env: NodeJS.ProcessEnv): BridgeProcess {
  const process = new BridgeProcess(env);
  spawned.push(process);
  return process;
}

let stub: RpcStub;
let validClient: BridgeProcess;
const spawned: BridgeProcess[] = [];

beforeAll(async () => {
  ensureBuilt();
  stub = await startRpcStub(defaultStubHandler);
  validClient = spawnBridge(cleanEnv({ COTASK_RPC_URL: stub.url, COTASK_SESSION_TOKEN: VALID_TOKEN }));
  await validClient.initialize();
}, 200_000);

afterAll(async () => {
  await Promise.all(spawned.map((client) => client.close()));
  if (stub !== undefined) {
    await stub.close();
  }
});

beforeEach(() => {
  stub.setHandler(defaultStubHandler);
  stub.requests.length = 0;
});

afterEach(() => {
  expect(validClient.unparsedStdoutLines).toEqual([]);
});

describe('mcp-bridge stdio protocol', () => {
  it('lists the six M0 tools with strict input schemas', async () => {
    const response = await validClient.request('tools/list', {});
    expect(response.error).toBeUndefined();
    const result = response.result as {
      tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
    };
    const tools = result.tools ?? [];
    const names = tools.map((tool) => tool.name);
    expect(names.sort()).toEqual([...MCP_TOOL_NAMES].sort());
    expect(names).not.toContain('schedule_create');
    for (const tool of tools) {
      expect(tool.description, `${tool.name} has a description`).toBeTruthy();
      expect(tool.inputSchema?.type, `${tool.name} input schema`).toBe('object');
      expect(tool.inputSchema?.additionalProperties, `${tool.name} strict schema`).toBe(false);
    }
    expect(validClient.stdoutMessages.length).toBeGreaterThan(0);
  });

  it('relays the default-off policy draft and sends the token only in the RPC header', async () => {
    stub.setHandler(() => ({
      status: 200,
      body: { ok: true, result: { status: 'pending_confirmation', draftId: 'draft-1' } }
    }));

    const response = await validClient.callTool('task_create', { title: 'Prepare release notes' });
    const payload = readToolResult(response);
    expect(payload.isError).toBe(false);
    expect(parseToolResultJson(payload)).toEqual({
      status: 'pending_confirmation',
      draftId: 'draft-1'
    });

    expect(stub.requests).toHaveLength(1);
    const recorded = stub.requests[0];
    if (!recorded) throw new Error('expected one RPC request');
    expect(recorded.method).toBe('POST');
    expect(recorded.url).toBe('/rpc');
    expect(recorded.headers['content-type']).toBe('application/json');
    expect(recorded.headers['x-cotask-session-token']).toBe(VALID_TOKEN);
    expect(recorded.body).toEqual({
      tool: 'task_create',
      arguments: { title: 'Prepare release notes' }
    });
    expect(recorded.rawBody).not.toContain(VALID_TOKEN);
    expect(Object.keys(recorded.body.arguments as Record<string, unknown>)).toEqual(['title']);
  });

  it('relays the enabled policy creation result and all task_create fields', async () => {
    stub.setHandler(() => ({
      status: 200,
      body: { ok: true, result: { status: 'created', task: { id: 'task-1' } } }
    }));
    const args = {
      title: 'Ship M0',
      description: 'Smoke test task',
      source: 'agent',
      sourceRef: 'session-1',
      dedupeKey: 'dedupe-1',
      priority: 'high'
    };

    const response = await validClient.callTool('task_create', args);
    const payload = readToolResult(response);
    expect(payload.isError).toBe(false);
    expect(parseToolResultJson(payload)).toEqual({
      status: 'created',
      task: { id: 'task-1' }
    });

    const recorded = stub.requests[0];
    if (!recorded) throw new Error('expected one RPC request');
    expect(recorded.headers['x-cotask-session-token']).toBe(VALID_TOKEN);
    expect(recorded.body).toEqual({ tool: 'task_create', arguments: args });
  });

  it.each([
    ['task_update', { taskId: 'task-1', status: 'waiting_acceptance', description: 'Ready' }, { taskId: 'task-1', status: 'waiting_acceptance', description: 'Ready' }],
    ['task_list', {}, { limit: 20 }],
    ['task_list', { status: 'in_progress', limit: 5 }, { status: 'in_progress', limit: 5 }],
    ['todo_add', { text: 'Follow up with QA', taskId: 'task-1' }, { text: 'Follow up with QA', taskId: 'task-1' }],
    ['inbox_list', {}, { limit: 20 }],
    ['inbox_list', { source: 'github-issues', limit: 10 }, { source: 'github-issues', limit: 10 }],
    ['inbox_link_task', { inboxItemId: 'inbox-1', taskId: 'task-1' }, { inboxItemId: 'inbox-1', taskId: 'task-1' }]
  ])('forwards %s via local RPC', async (toolName, args, expectedRpcArgs) => {
    const response = await validClient.callTool(toolName, args);
    const payload = readToolResult(response);
    expect(payload.isError).toBe(false);
    expect(parseToolResultJson(payload)).toEqual({
      echoed: { tool: toolName, arguments: expectedRpcArgs }
    });

    expect(stub.requests).toHaveLength(1);
    const recorded = stub.requests[0];
    if (!recorded) throw new Error('expected one RPC request');
    expect(recorded.headers['x-cotask-session-token']).toBe(VALID_TOKEN);
    expect(recorded.body).toEqual({ tool: toolName, arguments: expectedRpcArgs });
    expect(recorded.rawBody).not.toContain(VALID_TOKEN);
  });

  it('rejects forged token fields and invalid arguments at schema validation without calling RPC', async () => {
    const forgedCases: Array<[string, Record<string, unknown>]> = [
      ['task_create', { title: 'x', session_token: 'other' }],
      ['task_create', { title: 'x', sessionToken: 'other' }],
      ['task_list', { session_token: 'other' }],
      ['task_update', { taskId: 'task-1' }],
      ['task_create', { title: '' }],
      ['task_create', { title: 'x', priority: 'urgent' }],
      ['inbox_list', { limit: 101 }]
    ];

    for (const [toolName, args] of forgedCases) {
      stub.requests.length = 0;
      const response = await validClient.callTool(toolName, args);
      expect(response.error, `${toolName} validation surfaces as a tool result`).toBeUndefined();
      const payload = readToolResult(response);
      expect(payload.isError, `${toolName} ${JSON.stringify(args)} is rejected`).toBe(true);
      expect(stub.requests, `${toolName} ${JSON.stringify(args)} must not reach RPC`).toHaveLength(0);
    }

    stub.requests.length = 0;
    const validResponse = await validClient.callTool('task_create', { title: 'Allowed' });
    expect(readToolResult(validResponse).isError).toBe(false);
    expect(stub.requests).toHaveLength(1);
    expect(Object.keys(stub.requests[0]?.body.arguments as Record<string, unknown>)).toEqual(['title']);
  });

  it('maps a forged/unknown session token (HTTP 401) to an unauthorized error', async () => {
    stub.setHandler((request) =>
      request.headers['x-cotask-session-token'] === FORGED_TOKEN
        ? {
            status: 401,
            body: { ok: false, error: { code: 'unauthorized', message: 'unknown session token' } }
          }
        : defaultStubHandler(request)
    );
    const forgedClient = spawnBridge(
      cleanEnv({ COTASK_RPC_URL: stub.url, COTASK_SESSION_TOKEN: FORGED_TOKEN })
    );
    await forgedClient.initialize();

    const response = await forgedClient.callTool('task_create', { title: 'Forged caller' });
    const payload = readToolResult(response);
    expect(readErrorJson(payload)).toEqual({
      code: 'unauthorized',
      message: 'unknown session token'
    });

    const recorded = stub.requests[0];
    if (!recorded) throw new Error('expected one RPC request');
    expect(recorded.headers['x-cotask-session-token']).toBe(FORGED_TOKEN);
    expect(recorded.rawBody).not.toContain(FORGED_TOKEN);
    expect(forgedClient.unparsedStdoutLines).toEqual([]);
  });

  it('relays RPC errors and maps HTTP failures without killing the bridge', async () => {
    stub.setHandler(() => ({
      status: 200,
      body: {
        ok: false,
        error: { code: 'daily_limit_exceeded', message: 'daily proactive task limit reached' }
      }
    }));
    expect(
      readErrorJson(readToolResult(await validClient.callTool('task_create', { title: 'x' })))
    ).toEqual({
      code: 'daily_limit_exceeded',
      message: 'daily proactive task limit reached'
    });

    stub.setHandler(() => ({
      status: 429,
      body: { ok: false, error: { code: 'rate_limited', message: 'per-session rate limit exceeded' } }
    }));
    expect(readErrorJson(readToolResult(await validClient.callTool('task_list', {})))).toEqual({
      code: 'rate_limited',
      message: 'per-session rate limit exceeded'
    });

    stub.setHandler(() => ({ status: 500, rawBody: 'boom', headers: { 'content-type': 'text/plain' } }));
    const httpError = readErrorJson(readToolResult(await validClient.callTool('task_list', {})));
    expect(httpError.code).toBe('http_error');
    expect(httpError.message).toContain('500');

    const listResponse = await validClient.request('tools/list', {});
    expect(listResponse.error).toBeUndefined();
    expect(validClient.isAlive).toBe(true);
  });

  it('returns an MCP error for an unknown tool name without calling RPC', async () => {
    const response = await validClient.callTool('task_delete', { taskId: 'task-1' });
    expect(response.error).toBeDefined();
    expect(response.error?.code).toBe(-32602);
    expect(response.error?.message).toContain('not found');
    expect(stub.requests).toHaveLength(0);
    expect(validClient.isAlive).toBe(true);
  });

  it('accepts a COTASK_RPC_URL with a trailing slash', async () => {
    const client = spawnBridge(
      cleanEnv({ COTASK_RPC_URL: `${stub.url}/`, COTASK_SESSION_TOKEN: VALID_TOKEN })
    );
    await client.initialize();
    const response = await client.callTool('task_list', {});
    expect(readToolResult(response).isError).toBe(false);
    const recorded = stub.requests[0];
    if (!recorded) throw new Error('expected one RPC request');
    expect(recorded.url).toBe('/rpc');
    expect(recorded.body).toEqual({ tool: 'task_list', arguments: { limit: 20 } });
    expect(client.unparsedStdoutLines).toEqual([]);
  });

  it('returns a network error when the RPC endpoint is down and stays alive', async () => {
    const tempStub = await startRpcStub(defaultStubHandler);
    const closedUrl = tempStub.url;
    await tempStub.close();

    const client = spawnBridge(
      cleanEnv({ COTASK_RPC_URL: closedUrl, COTASK_SESSION_TOKEN: VALID_TOKEN })
    );
    await client.initialize();

    const response = await client.callTool('task_create', { title: 'Offline' });
    const payload = readToolResult(response);
    const error = readErrorJson(payload);
    expect(error.code).toBe('network');
    expect(error.message).toContain('RPC request failed');

    const listResponse = await client.request('tools/list', {});
    expect(listResponse.error).toBeUndefined();
    const listResult = listResponse.result as { tools?: Array<{ name: string }> };
    expect(listResult.tools).toHaveLength(MCP_TOOL_NAMES.length);
    expect(client.isAlive).toBe(true);
    expect(client.unparsedStdoutLines).toEqual([]);
  });
});

describe('mcp-bridge CLI environment validation', () => {
  function runCli(env: NodeJS.ProcessEnv): ReturnType<typeof spawnSync> {
    return spawnSync(process.execPath, [distCli], {
      cwd: packageDir,
      env,
      encoding: 'utf8',
      timeout: 10_000
    });
  }

  it('exits 1 with a stderr message when COTASK_RPC_URL is missing', () => {
    const result = runCli(cleanEnv({ COTASK_SESSION_TOKEN: VALID_TOKEN }));
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('COTASK_RPC_URL');
  });

  it('exits 1 with a stderr message when COTASK_SESSION_TOKEN is missing', () => {
    const result = runCli(cleanEnv({ COTASK_RPC_URL: stub.url }));
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('COTASK_SESSION_TOKEN');
  });

  it.each([
    ['not a URL', 'not-a-url', VALID_TOKEN, 'not a valid URL'],
    ['unsupported scheme', 'ftp://127.0.0.1:43123', VALID_TOKEN, 'http or https'],
    ['empty token', 'http://127.0.0.1:43123', '   ', 'COTASK_SESSION_TOKEN']
  ])('exits 1 for invalid configuration (%s)', (_label, rpcUrl, token, expectedStderr) => {
    const result = runCli(cleanEnv({ COTASK_RPC_URL: rpcUrl, COTASK_SESSION_TOKEN: token }));
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain(expectedStderr);
    if (token.trim().length > 0) {
      expect(result.stderr).not.toContain(token);
    }
  });
});
