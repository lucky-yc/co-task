import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import {
  FORBIDDEN_MCP_ARGUMENT_KEYS,
  mcpToolCallInputSchema,
  type McpToolName
} from '@cotast/core';
import { ToolCallError, type ToolScope } from './proactive';

export const MCP_RPC_MAX_BODY_BYTES = 64 * 1024;
export const MCP_RPC_PATH = '/rpc';

export class SessionTokenRegistry {
  private readonly tokens = new Map<string, ToolScope>();

  static generateToken(): string {
    return randomBytes(32).toString('hex');
  }

  register(token: string, scope: ToolScope): void {
    this.tokens.set(token, scope);
  }

  unregister(token: string): void {
    this.tokens.delete(token);
  }

  unregisterSession(sessionId: string): void {
    for (const [token, scope] of this.tokens) {
      if (scope.sessionId === sessionId) this.tokens.delete(token);
    }
  }

  resolve(token: string | undefined): ToolScope | null {
    if (!token) return null;
    return this.tokens.get(token) ?? null;
  }

  size(): number {
    return this.tokens.size;
  }
}

export type McpRpcHandler = (
  scope: ToolScope,
  call: { tool: McpToolName; arguments: Record<string, unknown> }
) => Promise<unknown>;

export interface McpRpcServerOptions {
  registry: SessionTokenRegistry;
  handler: McpRpcHandler;
  host?: string;
  port?: number;
  maxBodyBytes?: number;
  onLog?: (message: string) => void;
}

interface RpcErrorBody {
  ok: false;
  error: { code: string; message: string };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store'
  });
  res.end(payload);
}

function fail(res: ServerResponse, status: number, code: string, message: string): void {
  const body: RpcErrorBody = { ok: false, error: { code, message } };
  sendJson(res, status, body);
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false; code: string; message: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        settled = true;
        chunks.length = 0;
        resolve({ ok: false, code: 'payload_too_large', message: `Request body exceeds ${maxBytes} bytes` });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, text: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, code: 'bad_request', message: 'Failed to read request body' });
    });
  });
}

/**
 * Local HTTP RPC endpoint used by the stdio MCP bridge. Binds to loopback,
 * accepts only POST /rpc with a registered session token header, and never
 * accepts session identity from request bodies or tool arguments.
 */
export class McpRpcServer {
  private readonly registry: SessionTokenRegistry;
  private readonly handler: McpRpcHandler;
  private readonly host: string;
  private readonly port: number;
  private readonly maxBodyBytes: number;
  private readonly onLog?: (message: string) => void;
  private server: Server | null = null;
  private urlValue: string | null = null;

  constructor(options: McpRpcServerOptions) {
    this.registry = options.registry;
    this.handler = options.handler;
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 0;
    this.maxBodyBytes = options.maxBodyBytes ?? MCP_RPC_MAX_BODY_BYTES;
    if (options.onLog) this.onLog = options.onLog;
  }

  get url(): string | null {
    return this.urlValue;
  }

  async start(): Promise<string> {
    if (this.server && this.urlValue) return this.urlValue;
    const server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => resolve());
    });
    this.server = server;
    const address = server.address();
    if (!address || typeof address === 'string') {
      server.close();
      this.server = null;
      throw new Error('MCP RPC server did not bind to a TCP port');
    }
    this.urlValue = `http://${this.host}:${address.port}`;
    return this.urlValue;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.urlValue = null;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      if (pathname !== MCP_RPC_PATH) {
        fail(res, 404, 'not_found', 'Unknown RPC path');
        return;
      }
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST');
        fail(res, 405, 'method_not_allowed', 'Only POST is supported');
        return;
      }
      const headerValue = req.headers['x-cotast-session-token'];
      const token = Array.isArray(headerValue) ? headerValue[0] : headerValue;
      const scope = this.registry.resolve(token);
      if (!scope) {
        fail(res, 401, 'unauthorized', 'Missing or invalid session token');
        return;
      }
      const body = await readBody(req, this.maxBodyBytes);
      if (!body.ok) {
        if (body.code === 'payload_too_large') {
          res.setHeader('connection', 'close');
          fail(res, 413, body.code, body.message);
        } else {
          fail(res, 400, body.code, body.message);
        }
        return;
      }
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(body.text);
      } catch {
        fail(res, 400, 'invalid_json', 'Request body must be valid JSON');
        return;
      }
      const parsed = mcpToolCallInputSchema.safeParse(parsedJson);
      if (!parsed.success) {
        fail(res, 400, 'invalid_request', 'Request must be { tool, arguments } with a known tool');
        return;
      }
      const args = parsed.data.arguments;
      const forbidden = Object.keys(args).find((key) =>
        (FORBIDDEN_MCP_ARGUMENT_KEYS as readonly string[]).includes(key)
      );
      if (forbidden) {
        fail(res, 400, 'invalid_arguments', `Argument "${forbidden}" is not allowed`);
        return;
      }
      try {
        const result = await this.handler(scope, { tool: parsed.data.tool, arguments: args });
        sendJson(res, 200, { ok: true, result: result ?? null });
      } catch (error) {
        if (error instanceof ToolCallError) {
          fail(res, 200, error.code, error.message);
        } else {
          this.onLog?.('mcp rpc handler failed');
          fail(res, 500, 'internal_error', 'Internal RPC error');
        }
      }
    } catch {
      if (!res.headersSent) {
        fail(res, 500, 'internal_error', 'Internal RPC error');
      } else {
        res.end();
      }
    }
  }
}
