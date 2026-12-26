import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { makeChecker, repoRoot, writeEvidence } from './lib/common.mjs';
import { initializeMcpBridge, parseToolResult, startMcpBridge } from '../mock-acp-agent/src/mcp-client.js';

const cli = join(repoRoot, 'packages', 'mcp-bridge', 'dist', 'cli.js');
const checker = makeChecker();
const { check } = checker;

const TOKEN = 'tok-smoke-secret-9f3a';
const ENABLED_TOKEN = 'tok-smoke-enabled-7c21';
const UNKNOWN_TOKEN = 'tok-smoke-unknown-0000';

const SESSIONS = new Map([
  [TOKEN, { sessionId: 'session-a', workspaceId: 'ws-a', agentId: 'agent-a', proactiveTaskCreation: false }],
  [ENABLED_TOKEN, { sessionId: 'session-b', workspaceId: 'ws-b', agentId: 'agent-b', proactiveTaskCreation: true }]
]);
const tasks = new Map();
let taskSeq = 0;
let rpcOverride = null;
const rpcRequests = [];

function handleRpc(record) {
  const token = record.headers['x-cotask-session-token'];
  const session = typeof token === 'string' ? SESSIONS.get(token) : undefined;
  if (!session) {
    return { status: 401, body: { ok: false, error: { code: 'unauthorized', message: 'invalid session token' } } };
  }
  if (rpcOverride) {
    const override = rpcOverride(record, session);
    if (override) return override;
  }
  const tool = record.body.tool;
  const args = record.body.arguments ?? {};
  if (tool === 'task_create') {
    if (!session.proactiveTaskCreation) {
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            status: 'pending_confirmation',
            draftId: `draft-${session.sessionId}`,
            title: args.title,
            session: session.sessionId
          }
        }
      };
    }
    taskSeq += 1;
    const task = {
      id: `task-${taskSeq}`,
      workspaceId: session.workspaceId,
      title: args.title,
      status: 'todo',
      createdBySession: session.sessionId
    };
    tasks.set(task.id, task);
    return {
      status: 200,
      body: { ok: true, result: { status: 'created', task: { id: task.id, title: task.title }, session: session.sessionId } }
    };
  }
  if (tool === 'task_update') {
    const task = tasks.get(args.taskId);
    if (!task || task.workspaceId !== session.workspaceId) {
      return {
        status: 200,
        body: {
          ok: false,
          error: { code: 'scope_denied', message: `Task "${args.taskId}" is outside session workspace ${session.workspaceId}` }
        }
      };
    }
    if (typeof args.status === 'string') task.status = args.status;
    return { status: 200, body: { ok: true, result: { tool, task: { ...task }, session: session.sessionId } } };
  }
  if (tool === 'task_list') {
    const items = [...tasks.values()]
      .filter((task) => task.workspaceId === session.workspaceId)
      .map((task) => ({ ...task }));
    return { status: 200, body: { ok: true, result: { items, limit: args.limit, session: session.sessionId } } };
  }
  return { status: 200, body: { ok: true, result: { tool, arguments: args, session: session.sessionId } } };
}

const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      const parsed = JSON.parse(rawBody);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed;
    } catch {
      body = {};
    }
    const recorded = { method: req.method, url: req.url, headers: req.headers, body, rawBody };
    rpcRequests.push(recorded);
    const reply = handleRpc(recorded);
    res.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...(reply.headers ?? {}) });
    res.end(JSON.stringify(reply.body ?? { ok: true, result: null }));
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const rpcUrl = `http://127.0.0.1:${port}`;

function startBridge(env) {
  return startMcpBridge({
    cliPath: cli,
    cwd: repoRoot,
    env: { ...process.env, COTASK_RPC_URL: rpcUrl, COTASK_SESSION_TOKEN: TOKEN, ...env },
    onMalformedLine: (line) => check('bridge-stdout-json-only', false, { line: line.slice(0, 200) })
  });
}

const startedAt = new Date().toISOString();
let bridge = null;
let enabledBridge = null;
let unknownBridge = null;

try {
  // 1) missing env -> exit 1, stdout empty, stderr non-empty
  {
    const env = { ...process.env };
    delete env.COTASK_RPC_URL;
    delete env.COTASK_SESSION_TOKEN;
    const child = spawn(process.execPath, [cli], { cwd: repoRoot, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c) => (stderr += c.toString('utf8')));
    child.stdin.end();
    const code = await new Promise((resolve) => child.on('exit', resolve));
    check('missing-env-exit-1', code === 1 && stdout.trim() === '' && stderr.trim().length > 0, { code, stdout, stderr: stderr.slice(0, 200) });
  }
  // 2) newline in token -> exit 1
  {
    const child = spawn(process.execPath, [cli], {
      cwd: repoRoot,
      env: { ...process.env, COTASK_RPC_URL: rpcUrl, COTASK_SESSION_TOKEN: 'bad\ntoken' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    child.stdout.on('data', (c) => (stdout += c.toString('utf8')));
    child.stdin.end();
    const code = await new Promise((resolve) => child.on('exit', resolve));
    check('invalid-token-exit-1', code === 1 && stdout.trim() === '', { code });
  }

  bridge = startBridge({});
  const init = await initializeMcpBridge(bridge, { name: 'cotask-mock-agent-smoke', version: '0.0.0' });
  check(
    'mcp-initialize',
    init.result?.serverInfo?.name === 'cotask' && typeof init.result?.protocolVersion === 'string' && init.result?.capabilities?.tools !== undefined,
    { protocolVersion: init.result?.protocolVersion, serverInfo: init.result?.serverInfo }
  );

  const list = await bridge.send('tools/list', {});
  const toolNames = (list.result?.tools ?? []).map((tool) => tool.name).sort();
  const expectedTools = ['inbox_link_task', 'inbox_list', 'task_create', 'task_list', 'task_update', 'todo_add'];
  check('tools-list-six-tools', JSON.stringify(toolNames) === JSON.stringify(expectedTools), { toolNames });
  const taskCreateTool = (list.result?.tools ?? []).find((tool) => tool.name === 'task_create');
  check('task-create-input-schema-advertised', Boolean(taskCreateTool?.inputSchema), { inputSchema: taskCreateTool?.inputSchema });

  // 3) server-side policy: token maps to session-a where proactive task creation is off -> pending_confirmation
  let before = rpcRequests.length;
  const pending = await bridge.send('tools/call', { name: 'task_create', arguments: { title: 'M0 冒烟创建任务', priority: 'high' } });
  let parsed = parseToolResult(pending);
  check(
    'task_create-default-off-pending_confirmation',
    parsed.isError === false &&
      parsed.parsed?.status === 'pending_confirmation' &&
      parsed.parsed?.draftId === 'draft-session-a' &&
      parsed.parsed?.session === 'session-a',
    { parsed: parsed.parsed }
  );
  const rpc1 = rpcRequests[rpcRequests.length - 1];
  check(
    'rpc-request-contract',
    rpcRequests.length === before + 1 &&
      rpc1.method === 'POST' &&
      rpc1.url === '/rpc' &&
      rpc1.headers['x-cotask-session-token'] === TOKEN &&
      rpc1.body.tool === 'task_create' &&
      rpc1.body.arguments?.title === 'M0 冒烟创建任务' &&
      !('session_token' in (rpc1.body.arguments ?? {})) &&
      !('sessionToken' in (rpc1.body.arguments ?? {})) &&
      !('workspaceId' in (rpc1.body.arguments ?? {})),
    { method: rpc1.method, url: rpc1.url, tokenHeaderPresent: rpc1.headers['x-cotask-session-token'] === TOKEN, body: rpc1.body }
  );

  // 4) token maps to session-b where proactive task creation is enabled -> created in workspace ws-b
  enabledBridge = startBridge({ COTASK_SESSION_TOKEN: ENABLED_TOKEN });
  await initializeMcpBridge(enabledBridge, { name: 'cotask-mock-agent-enabled', version: '0.0.0' });
  const created = await enabledBridge.send('tools/call', { name: 'task_create', arguments: { title: '已开启自动建任务', source: 'agent' } });
  parsed = parseToolResult(created);
  const enabledTaskId = parsed.parsed?.task?.id;
  check(
    'task_create-enabled-created',
    parsed.isError === false &&
      parsed.parsed?.status === 'created' &&
      typeof enabledTaskId === 'string' &&
      parsed.parsed?.session === 'session-b',
    { parsed: parsed.parsed }
  );

  // 5) forged token/scope fields rejected before RPC
  before = rpcRequests.length;
  const forgedCalls = [
    { title: '伪造令牌', session_token: 'forged' },
    { title: '伪造令牌', sessionToken: 'forged' },
    { title: '伪造作用域', workspaceId: 'ws-a' }
  ];
  let forgedAllRejected = true;
  for (const args of forgedCalls) {
    const response = await bridge.send('tools/call', { name: 'task_create', arguments: args });
    if (parseToolResult(response).isError !== true) forgedAllRejected = false;
  }
  check(
    'forged-session-token-rejected-without-rpc',
    forgedAllRejected && rpcRequests.length === before,
    { rpcCalls: rpcRequests.length - before }
  );

  // 6) schema validation: missing title rejected before RPC
  before = rpcRequests.length;
  const missingTitle = await bridge.send('tools/call', { name: 'task_create', arguments: { priority: 'low' } });
  check('schema-invalid-rejected-without-rpc', parseToolResult(missingTitle).isError === true && rpcRequests.length === before, { rpcCalls: rpcRequests.length - before });

  // 7) other tools accepted in workspace ws-b: todo_add / inbox_list / inbox_link_task / task_update
  const otherFailures = [];
  const otherCalls = [
    ['todo_add', { text: '整理待办', taskId: enabledTaskId }],
    ['inbox_list', { source: 'zentao' }],
    ['inbox_link_task', { inboxItemId: 'item-1', taskId: enabledTaskId }],
    ['task_update', { taskId: enabledTaskId, status: 'in_progress' }]
  ];
  for (const [name, args] of otherCalls) {
    const response = await enabledBridge.send('tools/call', { name, arguments: args });
    const outcome = parseToolResult(response);
    if (outcome.isError !== false || outcome.parsed?.tool !== name || outcome.parsed?.session !== 'session-b') {
      otherFailures.push({ name, outcome });
    }
  }
  check('other-five-tools-roundtrip', otherFailures.length === 0, { otherFailures });

  // 8) task_list applies limit default 20 and only returns tasks in the token's workspace
  const listCall = await enabledBridge.send('tools/call', { name: 'task_list', arguments: {} });
  parsed = parseToolResult(listCall);
  const listRpc = rpcRequests[rpcRequests.length - 1];
  check(
    'task_list-default-limit-forwarded',
    parsed.isError === false &&
      listRpc.body.tool === 'task_list' &&
      listRpc.body.arguments?.limit === 20 &&
      parsed.parsed?.session === 'session-b' &&
      parsed.parsed?.items?.some((task) => task.id === enabledTaskId && task.status === 'in_progress'),
    { arguments: listRpc.body.arguments, items: parsed.parsed?.items }
  );

  // 9) cross-workspace scope: session-a cannot see or update a ws-b task through its own valid token
  const crossUpdate = await bridge.send('tools/call', { name: 'task_update', arguments: { taskId: enabledTaskId, status: 'done' } });
  const crossParsed = parseToolResult(crossUpdate);
  check(
    'cross-workspace-task-update-scope_denied',
    crossParsed.isError === true && crossParsed.parsed?.error?.code === 'scope_denied',
    { parsed: crossParsed.parsed }
  );
  const crossList = await bridge.send('tools/call', { name: 'task_list', arguments: {} });
  const crossListParsed = parseToolResult(crossList);
  const wsBList = await enabledBridge.send('tools/call', { name: 'task_list', arguments: {} });
  const wsBTask = parseToolResult(wsBList).parsed?.items?.find((task) => task.id === enabledTaskId);
  check(
    'cross-workspace-task-list-isolated',
    crossListParsed.isError === false &&
      crossListParsed.parsed?.items?.every((task) => task.workspaceId === 'ws-a') &&
      wsBTask?.status === 'in_progress',
    { wsAItems: crossListParsed.parsed?.items, wsBTask }
  );

  // 10) unknown token -> RPC stub returns 401 -> unauthorized
  unknownBridge = startBridge({ COTASK_SESSION_TOKEN: UNKNOWN_TOKEN });
  await initializeMcpBridge(unknownBridge, { name: 'cotask-mock-agent-unknown', version: '0.0.0' });
  const unknownTokenCall = await unknownBridge.send('tools/call', { name: 'task_create', arguments: { title: '未知令牌' } });
  parsed = parseToolResult(unknownTokenCall);
  const unknownRpc = rpcRequests[rpcRequests.length - 1];
  check(
    'rpc-401-unauthorized',
    parsed.isError === true &&
      parsed.parsed?.error?.code === 'unauthorized' &&
      unknownRpc.headers['x-cotask-session-token'] === UNKNOWN_TOKEN,
    { parsed: parsed.parsed }
  );

  // 11) RPC business error -> isError with error code (explicit stub override for error mapping only)
  rpcOverride = () => ({ status: 200, body: { ok: false, error: { code: 'daily_limit_exceeded', message: '每日上限 50 次' } } });
  const limited = await bridge.send('tools/call', { name: 'task_create', arguments: { title: '超限' } });
  rpcOverride = null;
  parsed = parseToolResult(limited);
  check(
    'rpc-business-error-mapped',
    parsed.isError === true && parsed.parsed?.error?.code === 'daily_limit_exceeded' && parsed.parsed?.error?.message === '每日上限 50 次',
    { parsed: parsed.parsed }
  );

  // 12) RPC 500 non-contract -> http_error
  rpcOverride = () => ({ status: 500, body: { unexpected: true } });
  const httpErr = await bridge.send('tools/call', { name: 'task_create', arguments: { title: '500' } });
  rpcOverride = null;
  parsed = parseToolResult(httpErr);
  check('rpc-500-http_error', parsed.isError === true && parsed.parsed?.error?.code === 'http_error', { parsed: parsed.parsed });

  // 13) unknown tool -> JSON-RPC error / isError, no RPC call
  before = rpcRequests.length;
  const unknownTool = await bridge.send('tools/call', { name: 'task_delete', arguments: { taskId: enabledTaskId } });
  check(
    'unknown-tool-rejected-without-rpc',
    (unknownTool.error !== undefined || parseToolResult(unknownTool).isError === true) && rpcRequests.length === before,
    { error: unknownTool.error ?? parseToolResult(unknownTool).raw }
  );

  // 14) tokens only ever appear in the request header, never in RPC bodies; never logged to bridge stderr
  const tokens = [TOKEN, ENABLED_TOKEN, UNKNOWN_TOKEN];
  const headerOnly = rpcRequests.every(
    (request) =>
      typeof request.headers['x-cotask-session-token'] === 'string' &&
      tokens.every((token) => !request.rawBody.includes(token))
  );
  check('session-token-header-only-not-in-rpc-body', headerOnly, { requests: rpcRequests.length });
  const stderr = `${bridge.stderr}\n${enabledBridge.stderr}\n${unknownBridge.stderr}`;
  check('session-token-not-logged', tokens.every((token) => !stderr.includes(token)), { stderrTail: stderr.slice(-200) });
} catch (error) {
  check('unexpected-error', false, { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined });
} finally {
  if (bridge) await bridge.close();
  if (enabledBridge) await enabledBridge.close();
  if (unknownBridge) await unknownBridge.close();
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

const evidence = {
  passed: checker.passed,
  startedAt,
  finishedAt: new Date().toISOString(),
  bridge: 'packages/mcp-bridge/dist/cli.js (stdio)',
  mcpClient: 'tests/mock-acp-agent/src/mcp-client.js (mock agent MCP stdio client)',
  rpcStub: 'local HTTP stub: validates x-cotask-session-token against session->workspace registry, enforces per-session default-off policy and workspace-scoped task updates',
  notes: [
    'session_token is supplied only via COTASK_SESSION_TOKEN env and sent only as x-cotask-session-token header',
    'default-off policy and workspace scope are enforced server-side from the token identity; explicit stub overrides are used only for business-error/500 mapping checks',
    'real main-process RPC and end-to-end agent-session linkage land in M1/M2; this verifies the mock-agent -> bridge -> RPC contract'
  ],
  checks: checker.checks
};
const file = writeEvidence('mcp-smoke.json', evidence);
console.log(`MCP_SMOKE ${JSON.stringify({ passed: evidence.passed, total: checker.checks.length, failed: checker.failed(), evidence: file })}`);
process.exit(evidence.passed ? 0 : 1);
