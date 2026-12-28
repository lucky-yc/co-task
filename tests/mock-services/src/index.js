#!/usr/bin/env node
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { handleFeishuRecordSearch, handleFeishuTenantToken } from './feishu.js';
import { handleGithubIssues } from './github.js';
import {
  bodyErrorResponse,
  methodNotAllowed,
  readBody,
  readJsonBody,
  safeDecode,
  sendJson
} from './http.js';
import { handleLlmChatCompletions } from './llm.js';
import { MUTATION_SOURCES, createInitialState, mutateState, resetState } from './state.js';
import { handleZentaoTasks, handleZentaoTokens, handleZentaoUser } from './zentao.js';

const HOST = '127.0.0.1';

const FEISHU_SEARCH_PATTERN =
  /^\/feishu\/bitable\/v1\/apps\/([^/]+)\/tables\/([^/]+)\/records\/search$/;
const GITHUB_ISSUES_PATTERN = /^\/github\/repos\/([^/]+)\/([^/]+)\/issues$/;
const ZENTAO_TASKS_PATTERN = /^\/zentao\/api.php\/v1\/executions\/([^/]+)\/tasks$/;

function logLine(message) {
  process.stderr.write(`[mock-services] ${message}\n`);
}

function normalizePathname(rawPathname) {
  if (rawPathname.length > 1 && rawPathname.endsWith('/')) {
    return rawPathname.replace(/\/+$/, '') || '/';
  }
  return rawPathname;
}

async function handleControlMutate(req, res, state) {
  if (req.method !== 'POST') {
    return methodNotAllowed(res, 'POST');
  }
  let body;
  try {
    body = await readJsonBody(req, { allowEmpty: true });
  } catch (error) {
    return bodyErrorResponse(res, error);
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return sendJson(res, 400, { error: 'invalid_body' });
  }
  const { source } = body;
  if (source !== undefined && !MUTATION_SOURCES.includes(source)) {
    return sendJson(res, 400, { error: 'invalid_source', allowed: [...MUTATION_SOURCES] });
  }
  const effectiveSource = source === undefined || source === 'all' ? null : source;
  const result = mutateState(state, effectiveSource);
  return sendJson(res, 200, { ok: true, ...result });
}

async function handleControlReset(req, res, state) {
  if (req.method !== 'POST') {
    return methodNotAllowed(res, 'POST');
  }
  try {
    await readBody(req);
  } catch {
    // Body is ignored for reset; errors here must not block the reset itself.
  }
  resetState(state);
  return sendJson(res, 200, { ok: true, reset: true });
}

async function handleRequest(req, res, state, { log }) {
  const method = req.method ?? 'GET';
  let url;
  try {
    url = new URL(req.url ?? '/', `http://${HOST}`);
  } catch {
    return sendJson(res, 400, { error: 'bad_request' });
  }
  const pathname = normalizePathname(url.pathname);

  if (pathname === '/__control/reset') {
    return handleControlReset(req, res, state);
  }
  if (pathname === '/__control/mutate') {
    return handleControlMutate(req, res, state);
  }
  if (pathname === '/__control/zentao-audit') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    return sendJson(res, 200, { requests: state.zentaoAudit });
  }
  if (pathname.startsWith('/zentao/')) {
    state.zentaoAudit.push({ method, path: pathname });
  }
  if (pathname === '/zentao/api.php/v1/tokens') {
    return handleZentaoTokens(req, res);
  }
  if (pathname === '/zentao/api.php/v1/user') {
    return handleZentaoUser(req, res);
  }
  if (pathname === '/zentao/api.php/v1/tasks') {
    return handleZentaoTasks(req, res, url, state, undefined);
  }
  const zentaoMatch = ZENTAO_TASKS_PATTERN.exec(pathname);
  if (zentaoMatch) {
    return handleZentaoTasks(req, res, url, state, safeDecode(zentaoMatch[1]));
  }
  if (pathname.startsWith('/zentao/api.php/v1/')) {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    return sendJson(res, 404, { error: 'not_found', method, path: pathname });
  }
  if (pathname === '/feishu/auth/v3/tenant_access_token/internal') {
    return handleFeishuTenantToken(req, res);
  }
  const feishuMatch = FEISHU_SEARCH_PATTERN.exec(pathname);
  if (feishuMatch) {
    return handleFeishuRecordSearch(req, res, url, state, {
      appToken: safeDecode(feishuMatch[1]),
      tableId: safeDecode(feishuMatch[2])
    });
  }
  const githubMatch = GITHUB_ISSUES_PATTERN.exec(pathname);
  if (githubMatch) {
    const localPort = req.socket?.localPort ?? '';
    return handleGithubIssues(req, res, url, state, {
      owner: safeDecode(githubMatch[1]),
      repo: safeDecode(githubMatch[2]),
      base: `http://${HOST}:${localPort}`
    });
  }
  if (pathname === '/llm/v1/chat/completions') {
    return handleLlmChatCompletions(req, res);
  }

  const status = 404;
  if (log) {
    logLine(`${method} ${url.pathname} -> ${status}`);
  }
  return sendJson(res, status, { error: 'not_found', method, path: url.pathname });
}

/**
 * Starts the mock HTTP services on 127.0.0.1.
 *
 * @param {{ port?: number, log?: boolean }} [options]
 * @returns {Promise<{ port: number, url: string, close: () => Promise<void> }>}
 */
export async function startMockServices({ port = 0, log = false } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`Invalid port: ${String(port)}`);
  }
  const state = createInitialState();

  const server = http.createServer((req, res) => {
    if (log) {
      res.on('finish', () => {
        logLine(`${req.method ?? 'GET'} ${req.url ?? '/'} -> ${res.statusCode}`);
      });
    }
    handleRequest(req, res, state, { log }).catch((error) => {
      logLine(`internal error handling ${req.method ?? 'GET'} ${req.url ?? '/'}: ${error?.stack ?? error}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal_error' });
      } else {
        res.end();
      }
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });

  const address = server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : port;
  const url = `http://${HOST}:${boundPort}`;

  let closed = false;
  const close = async () => {
    if (closed) {
      return;
    }
    closed = true;
    await new Promise((resolve) => {
      server.close(() => resolve());
      // Undici/fetch keeps connections alive; destroy them so close() settles.
      server.closeAllConnections?.();
    });
  };

  return { port: boundPort, url, close };
}

// -----------------------------------------------------------------------------
// CLI: node tests/mock-services/src/index.js --port 0
// -----------------------------------------------------------------------------

const USAGE = [
  'Usage: node tests/mock-services/src/index.js [--port <0-65535>]',
  '',
  'Starts the mock services on 127.0.0.1 and prints exactly one stdout line:',
  '  MOCK_SERVICES_READY {"port":<n>,"url":"http://127.0.0.1:<n>"}',
  'Logs go to stderr. Stops on SIGINT/SIGTERM/SIGBREAK.',
  ''
].join('\n');

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    const entryUrl = pathToFileURL(path.resolve(entry)).href;
    if (import.meta.url === entryUrl) {
      return true;
    }
    return process.platform === 'win32' && import.meta.url.toLowerCase() === entryUrl.toLowerCase();
  } catch {
    return false;
  }
}

function parsePortArg(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new Error(`Invalid --port value: ${String(value)}`);
  }
  const port = Number.parseInt(value, 10);
  if (port < 0 || port > 65535) {
    throw new Error(`Invalid --port value: ${value}`);
  }
  return port;
}

function parseCliArgs(argv) {
  let port = 0;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--port') {
      port = parsePortArg(argv[index + 1]);
      index += 1;
    } else if (arg.startsWith('--port=')) {
      port = parsePortArg(arg.slice('--port='.length));
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { port, help };
}

async function runCli() {
  let args;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[mock-services] ${error.message}\n${USAGE}`);
    process.exit(2);
  }
  if (args.help) {
    process.stderr.write(USAGE);
    process.exit(0);
  }

  const service = await startMockServices({ port: args.port, log: true });
  process.stderr.write(`[mock-services] listening on ${service.url}\n`);
  process.stdout.write(`MOCK_SERVICES_READY ${JSON.stringify({ port: service.port, url: service.url })}\n`);

  let stopping = false;
  const stop = async (signal) => {
    if (stopping) {
      return;
    }
    stopping = true;
    process.stderr.write(`[mock-services] ${signal} received, shutting down\n`);
    try {
      await service.close();
    } catch {
      // ignore close errors during shutdown
    }
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void stop('SIGINT');
  });
  process.on('SIGTERM', () => {
    void stop('SIGTERM');
  });
  process.on('SIGBREAK', () => {
    void stop('SIGBREAK');
  });
}

if (isDirectRun()) {
  runCli().catch((error) => {
    process.stderr.write(`[mock-services] fatal: ${error?.stack ?? error}\n`);
    process.exit(1);
  });
}
