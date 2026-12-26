import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import {
  FORBIDDEN_MCP_ARGUMENT_KEYS,
  MCP_DEFAULT_LIST_LIMIT,
  MCP_MAX_LIST_LIMIT,
  MCP_TOOL_NAMES,
  inboxLinkTaskInputSchema,
  inboxListInputSchema,
  taskCreateInputSchema,
  taskListInputSchema,
  taskUpdateInputSchema,
  todoAddInputSchema,
  type McpToolName
} from '@cotask/core';

export {
  inboxLinkTaskInputSchema,
  inboxListInputSchema,
  MCP_TOOL_NAMES,
  taskCreateInputSchema,
  taskListInputSchema,
  taskUpdateInputSchema,
  todoAddInputSchema
};
export type { McpToolName };

export const MCP_SERVER_NAME = 'cotask' as const;
export const MCP_SERVER_VERSION = '0.0.0' as const;
export const DEFAULT_RPC_TIMEOUT_MS = 10_000;
export const DEFAULT_LIST_LIMIT = MCP_DEFAULT_LIST_LIMIT;
export const MAX_LIST_LIMIT = MCP_MAX_LIST_LIMIT;
export const RPC_PATH = '/rpc';
export const SESSION_TOKEN_HEADER = 'x-cotask-session-token';

export interface BridgeConfig {
  rpcUrl: string;
  sessionToken: string;
}

export interface CreateCotaskMcpServerOptions {
  rpcUrl: string;
  sessionToken: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface RpcRequest {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}

export interface RpcErrorPayload {
  code: string;
  message: string;
}

export class BridgeConfigError extends Error {
  override readonly name = 'BridgeConfigError';

  constructor(message: string) {
    super(message);
  }
}

class RpcTimeoutError extends Error {
  override readonly name = 'RpcTimeoutError';

  constructor(timeoutMs: number) {
    super(`RPC request timed out after ${timeoutMs}ms`);
  }
}

/**
 * Validates and normalizes `COTASK_RPC_URL`. Trailing slashes are stripped so
 * both `http://127.0.0.1:1234` and `http://127.0.0.1:1234/` are accepted.
 */
export function normalizeRpcUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new BridgeConfigError(
      'COTASK_RPC_URL is required (expected an http://127.0.0.1:<port> base URL)'
    );
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new BridgeConfigError(`COTASK_RPC_URL is not a valid URL: ${JSON.stringify(trimmed)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BridgeConfigError(
      `COTASK_RPC_URL must use http or https: ${JSON.stringify(trimmed)}`
    );
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new BridgeConfigError('COTASK_RPC_URL must not include credentials');
  }
  if (url.search.length > 0 || url.hash.length > 0) {
    throw new BridgeConfigError('COTASK_RPC_URL must not include a query string or fragment');
  }
  const pathname = url.pathname.replace(/\/+$/u, '');
  return `${url.origin}${pathname}`;
}

/** Validates `COTASK_SESSION_TOKEN`; the token is sent only in the RPC header, never in tool arguments. */
export function normalizeSessionToken(raw: string): string {
  const token = raw.trim();
  if (token.length === 0) {
    throw new BridgeConfigError('COTASK_SESSION_TOKEN is required and must not be empty');
  }
  if (/[\r\n]/u.test(token)) {
    throw new BridgeConfigError('COTASK_SESSION_TOKEN must not contain line breaks');
  }
  return token;
}

export function resolveBridgeConfig(options: {
  rpcUrl: string;
  sessionToken: string;
}): BridgeConfig {
  return {
    rpcUrl: normalizeRpcUrl(options.rpcUrl),
    sessionToken: normalizeSessionToken(options.sessionToken)
  };
}

export function buildRpcEndpoint(rpcUrl: string): string {
  return `${rpcUrl.replace(/\/+$/u, '')}${RPC_PATH}`;
}

/**
 * Builds the local RPC request for one tool call. The session token is carried
 * only in the `x-cotask-session-token` header; the JSON body is `{ tool, arguments }`.
 */
export function buildRpcRequest(
  config: BridgeConfig,
  tool: McpToolName,
  args: Record<string, unknown>
): RpcRequest {
  return {
    url: buildRpcEndpoint(config.rpcUrl),
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [SESSION_TOKEN_HEADER]: config.sessionToken
    },
    body: JSON.stringify({ tool, arguments: args })
  };
}

type RpcOutcome = { ok: true; result: unknown } | { ok: false; error: RpcErrorPayload };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRpcErrorPayload(value: unknown): value is RpcErrorPayload {
  return (
    isRecord(value) &&
    typeof value.code === 'string' &&
    value.code.length > 0 &&
    typeof value.message === 'string'
  );
}

function tryParseJson(text: string): unknown {
  if (text.trim().length === 0) {
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function errorMessageFromBody(parsed: unknown): string | undefined {
  if (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.message === 'string') {
    return parsed.error.message;
  }
  return undefined;
}

function toTimeoutError(timeoutMs: number): RpcErrorPayload {
  return { code: 'timeout', message: `RPC request timed out after ${timeoutMs}ms` };
}

function classifyRequestError(error: unknown, timedOut: boolean, timeoutMs: number): RpcErrorPayload {
  if (timedOut || (error instanceof Error && error.name === 'TimeoutError')) {
    return toTimeoutError(timeoutMs);
  }
  const detail = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : undefined;
  return {
    code: 'network',
    message: cause ? `RPC request failed: ${detail} (${cause})` : `RPC request failed: ${detail}`
  };
}

function parseRpcOutcome(status: number, statusText: string, parsed: unknown): RpcOutcome {
  if (status === 401) {
    return {
      ok: false,
      error: {
        code: 'unauthorized',
        message:
          errorMessageFromBody(parsed) ?? 'RPC endpoint rejected the session token (HTTP 401)'
      }
    };
  }
  if (status < 200 || status >= 300) {
    if (isRecord(parsed) && parsed.ok === false && isRpcErrorPayload(parsed.error)) {
      return { ok: false, error: { code: parsed.error.code, message: parsed.error.message } };
    }
    const suffix = statusText.length > 0 ? ` ${statusText}` : '';
    return {
      ok: false,
      error: { code: 'http_error', message: `RPC endpoint returned HTTP ${status}${suffix}` }
    };
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      error: {
        code: 'invalid_response',
        message: 'RPC endpoint returned a response that is not a JSON object'
      }
    };
  }
  if (parsed.ok === true) {
    return { ok: true, result: parsed.result };
  }
  if (parsed.ok === false && isRpcErrorPayload(parsed.error)) {
    return { ok: false, error: { code: parsed.error.code, message: parsed.error.message } };
  }
  return {
    ok: false,
    error: {
      code: 'invalid_response',
      message: 'RPC endpoint returned an unexpected response shape'
    }
  };
}

async function postRpc(
  request: RpcRequest,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<RpcOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new RpcTimeoutError(timeoutMs));
    }, timeoutMs);
  });
  // The timeout promise may reject after the race has already settled.
  timeoutPromise.catch(() => undefined);

  const run = async (): Promise<RpcOutcome> => {
    let response: Response;
    try {
      response = await fetchImpl(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        signal: controller.signal
      });
    } catch (error) {
      return { ok: false, error: classifyRequestError(error, timedOut, timeoutMs) };
    }

    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      return { ok: false, error: classifyRequestError(error, timedOut, timeoutMs) };
    }

    return parseRpcOutcome(response.status, response.statusText, tryParseJson(text));
  };

  const runPromise = run();
  // If the timeout wins the race, a late rejection from `run` must not be unhandled.
  runPromise.catch(() => undefined);

  try {
    return await Promise.race([runPromise, timeoutPromise]);
  } catch (error) {
    if (timedOut || error instanceof RpcTimeoutError) {
      return { ok: false, error: toTimeoutError(timeoutMs) };
    }
    return {
      ok: false,
      error: {
        code: 'unknown',
        message: error instanceof Error ? error.message : String(error)
      }
    };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function toSuccessResult(result: unknown): CallToolResult {
  const text = result === undefined ? 'null' : JSON.stringify(result);
  return { content: [{ type: 'text', text }] };
}

function toErrorResult(error: RpcErrorPayload): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: { code: error.code, message: error.message } }) }],
    isError: true
  };
}

function findForbiddenArgumentKey(args: Record<string, unknown>): string | undefined {
  return Object.keys(args).find((key) =>
    (FORBIDDEN_MCP_ARGUMENT_KEYS as readonly string[]).includes(key)
  );
}

type RpcCaller = (tool: McpToolName, args: Record<string, unknown>) => Promise<CallToolResult>;

function createRpcCaller(config: BridgeConfig, fetchImpl: typeof fetch, timeoutMs: number): RpcCaller {
  return async (tool, args) => {
    try {
      const forbiddenKey = findForbiddenArgumentKey(args);
      if (forbiddenKey !== undefined) {
        return toErrorResult({
          code: 'invalid_arguments',
          message: `Tool argument "${forbiddenKey}" is not allowed; session scope comes from the bridge environment`
        });
      }
      const request = buildRpcRequest(config, tool, args);
      const outcome = await postRpc(request, fetchImpl, timeoutMs);
      return outcome.ok ? toSuccessResult(outcome.result) : toErrorResult(outcome.error);
    } catch (error) {
      return toErrorResult({
        code: 'unknown',
        message: error instanceof Error ? error.message : String(error)
      });
    }
  };
}

/**
 * Creates the CoTask MCP server with the M0 tool set registered. The bridge is
 * policy-neutral: it relays validated tool calls to the CoTask local RPC, which
 * owns session scoping, default-off proactive task creation, audit and limits.
 */
export function createCotaskMcpServer(options: CreateCotaskMcpServerOptions): McpServer {
  const config = resolveBridgeConfig(options);
  const timeoutMs = options.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive finite number');
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const callRpc = createRpcCaller(config, fetchImpl, timeoutMs);

  const server = new McpServer({ name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION });

  server.registerTool(
    'task_create',
    {
      title: 'Create task',
      description:
        'Create a task in the current CoTask workspace. CoTask policy decides whether the task is created or returned as a pending_confirmation draft.',
      inputSchema: taskCreateInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
    },
    async (args) => callRpc('task_create', { ...args })
  );

  server.registerTool(
    'task_update',
    {
      title: 'Update task',
      description:
        'Update the title, description, status, or due date of a task in the current CoTask workspace. Provide at least one change.',
      inputSchema: taskUpdateInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
    },
    async (args) => callRpc('task_update', { ...args })
  );

  server.registerTool(
    'task_list',
    {
      title: 'List tasks',
      description: 'List tasks in the current CoTask workspace, optionally filtered by status.',
      inputSchema: taskListInputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
    },
    async (args) => callRpc('task_list', { ...args })
  );

  server.registerTool(
    'todo_add',
    {
      title: 'Add todo',
      description:
        'Add a personal todo to the current CoTask workspace; optionally link it to an existing task.',
      inputSchema: todoAddInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
    },
    async (args) => callRpc('todo_add', { ...args })
  );

  server.registerTool(
    'inbox_list',
    {
      title: 'List inbox items',
      description:
        'List synced external inbox items (summaries only) in the current CoTask workspace.',
      inputSchema: inboxListInputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true }
    },
    async (args) => callRpc('inbox_list', { ...args })
  );

  server.registerTool(
    'inbox_link_task',
    {
      title: 'Link inbox item to task',
      description:
        'Link a synced inbox item to a task in the current CoTask workspace. This only writes the local association and never writes back to the external system.',
      inputSchema: inboxLinkTaskInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
    },
    async (args) => callRpc('inbox_link_task', { ...args })
  );

  return server;
}
