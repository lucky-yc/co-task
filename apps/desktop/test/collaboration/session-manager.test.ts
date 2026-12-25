import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  reduceSessionEvents,
  type AgentPermissionMode,
  type SessionEventEnvelope,
  type TaskDto,
  type WorkspaceChangeScope
} from '@cotast/core';
import { SessionManager, type SessionNotice } from '../../src/main/services/collaboration/session-manager';
import { McpRpcServer, SessionTokenRegistry } from '../../src/main/services/collaboration/mcp-rpc';
import { ProactiveService, type ProactivePendingInfo } from '../../src/main/services/collaboration/proactive';
import { makeAgent } from './fake-store';
import { FakeRuntimeStore } from './runtime-store';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const MOCK_AGENT_PATH = path.join(REPO_ROOT, 'tests', 'mock-acp-agent', 'src', 'index.js');
const BRIDGE_CLI_PATH = path.join(REPO_ROOT, 'packages', 'mcp-bridge', 'dist', 'cli.js');
const WORKSPACE_ID = 'ws-1';
const PROJECT_ID = 'proj-1';

interface HarnessOptions {
  mode?: AgentPermissionMode;
  canCreateTasks?: boolean;
  dailyLimit?: number;
  allowedRoots?: (tempRoot: string) => string[];
  cancelGraceMs?: number;
}

interface Harness {
  manager: SessionManager;
  store: FakeRuntimeStore;
  registry: SessionTokenRegistry;
  proactive: ProactiveService;
  events: SessionEventEnvelope[];
  notices: SessionNotice[];
  pendingConfirmations: ProactivePendingInfo[];
  changes: WorkspaceChangeScope[][];
  agentId: string;
  taskId: string;
  tempRoot: string;
  workspaceRoot: string;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (!cleanup) continue;
    try {
      await cleanup();
    } catch {
      // Best effort teardown.
    }
  }
});

async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'cotast-runtime-'));
  const workspaceRoot = path.join(tempRoot, 'agent-workspace');
  mkdirSync(workspaceRoot, { recursive: true });
  const store = new FakeRuntimeStore();
  store.proactive.addProject({
    id: PROJECT_ID,
    workspaceId: WORKSPACE_ID,
    name: '默认项目',
    rootPath: null,
    color: 'jade',
    createdAt: '2026-12-25T00:00:00.000Z',
    updatedAt: '2026-12-25T00:00:00.000Z'
  });
  const agentId = 'agent-1';
  store.proactive.addAgent(
    makeAgent({
      id: agentId,
      command: process.execPath,
      args: [MOCK_AGENT_PATH],
      permission: {
        mode: options.mode ?? 'ask',
        canCreateTasks: options.canCreateTasks ?? false,
        allowedRoots: options.allowedRoots ? options.allowedRoots(tempRoot) : [],
        proactiveDailyLimit: options.dailyLimit ?? 50
      }
    })
  );
  const task = store.proactive.createTask(
    { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '整理会议纪要', assigneeAgentId: agentId },
    { type: 'user' }
  );
  const registry = new SessionTokenRegistry();
  const pendingConfirmations: ProactivePendingInfo[] = [];
  const proactive = new ProactiveService({
    store: store.proactive,
    emitEvent: (sessionId, input) => manager.appendExternalEvent(sessionId, input),
    onPendingConfirmation: (info) => pendingConfirmations.push(info)
  });
  const rpc = new McpRpcServer({
    registry,
    handler: (scope, call) => proactive.call(scope, call.tool, call.arguments)
  });
  const rpcUrl = await rpc.start();
  const events: SessionEventEnvelope[] = [];
  const notices: SessionNotice[] = [];
  const changes: WorkspaceChangeScope[][] = [];
  const manager = new SessionManager({
    store,
    workspaceId: WORKSPACE_ID,
    rpcUrl,
    bridgeCliPath: BRIDGE_CLI_PATH,
    registry,
    workspaceRootForAgent: () => workspaceRoot,
    onSessionEvent: (envelope) => events.push(envelope),
    onWorkspaceChanged: (scopes) => changes.push(scopes),
    onNotice: (notice) => notices.push(notice),
    ...(options.cancelGraceMs !== undefined ? { cancelGraceMs: options.cancelGraceMs } : {})
  });
  cleanups.push(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });
  cleanups.push(async () => {
    await manager.shutdown();
    await rpc.close();
  });
  return {
    manager,
    store,
    registry,
    proactive,
    events,
    notices,
    pendingConfirmations,
    changes,
    agentId,
    taskId: task.id,
    tempRoot,
    workspaceRoot
  };
}

async function startSession(h: Harness): Promise<Awaited<ReturnType<SessionManager['startSession']>>> {
  const session = await h.manager.startSession({ taskId: h.taskId });
  h.store.proactive.addSession({
    id: session.id,
    workspaceId: WORKSPACE_ID,
    agentId: h.agentId,
    taskId: h.taskId,
    projectId: PROJECT_ID
  });
  return session;
}

async function waitFor<T>(
  probe: () => T | null | undefined | false,
  label: string,
  timeoutMs = 10000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

interface PermissionRequestPayload {
  requestId: string;
  title: string;
  risk: string;
  tool: string;
  target: string;
  description: string;
  scopeNote: string | null;
  options: Array<{ optionId: string; name: string; kind: string | null }>;
}

function payloadsOf<T = Record<string, unknown>>(
  h: Harness,
  sessionId: string,
  type: string
): T[] {
  return h.events
    .filter((event) => event.sessionId === sessionId && event.type === type)
    .map((event) => event.payload as T);
}

function permissionRequests(h: Harness, sessionId: string): PermissionRequestPayload[] {
  return payloadsOf<PermissionRequestPayload>(h, sessionId, 'permission.requested');
}

async function waitForPermission(
  h: Harness,
  sessionId: string,
  index: number
): Promise<PermissionRequestPayload> {
  return waitFor(() => permissionRequests(h, sessionId)[index], `permission.requested[${index}]`);
}

async function waitForTurn(
  h: Harness,
  sessionId: string,
  index = 0
): Promise<SessionEventEnvelope> {
  return waitFor(
    () => h.events.filter((e) => e.sessionId === sessionId && e.type === 'turn.completed')[index],
    `turn.completed[${index}]`
  );
}

function deltaText(h: Harness, sessionId: string): string {
  return payloadsOf<{ delta: string }>(h, sessionId, 'message.delta')
    .map((payload) => payload.delta)
    .join('');
}

function taskOf(h: Harness, taskId = h.taskId): TaskDto | null {
  return h.store.getTask(taskId, WORKSPACE_ID);
}

function parseMcpResult(h: Harness, sessionId: string): unknown {
  const prefix = 'MCP_RESULT ';
  const chunk = payloadsOf<{ delta: string }>(h, sessionId, 'message.delta')
    .map((payload) => payload.delta)
    .find((delta) => delta.startsWith(prefix));
  if (!chunk) {
    throw new Error(`No MCP_RESULT chunk found in deltas: ${deltaText(h, sessionId)}`);
  }
  return JSON.parse(chunk.slice(prefix.length));
}

describe('SessionManager with the mock ACP agent', () => {
  it('runs a full-access turn through permission, fs and terminal then submits for acceptance', async () => {
    const h = await createHarness({ mode: 'full_access' });
    writeFileSync(path.join(h.workspaceRoot, 'mock-agent-readme.txt'), 'readme-content', 'utf8');
    const session = await startSession(h);
    expect(session.status).toBe('idle');
    expect(h.manager.hasRunningAgents()).toBe(true);
    expect(session.acpSessionId).toMatch(/^mock-session-\d+$/);
    expect(session.cwd).toBe(h.workspaceRoot);
    expect(session.permissionMode).toBe('full_access');
    expect(session.origin).toBe('local');
    expect(taskOf(h)).toMatchObject({ status: 'in_progress', sessionId: session.id, blockReason: null });
    const agent = h.store.getAgent(h.agentId);
    expect(agent?.health).toBe('connected');
    expect(agent?.capabilitiesSnapshot).toMatchObject({
      protocolVersion: 1,
      agentInfo: { name: 'cotast-mock-acp-agent' },
      sessionCapabilities: { resume: {} }
    });
    expect(agent?.capabilitiesSnapshot).not.toHaveProperty('raw');
    expect(agent?.capabilitiesSnapshot).not.toHaveProperty('_meta');

    const active = await h.manager.sendMessage(session.id, '你好，请处理');
    expect(active.status).toBe('active');
    const turn = await waitForTurn(h, session.id);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(h.store.getSession(session.id)?.status).toBe('idle');
    expect(taskOf(h)?.status).toBe('waiting_acceptance');
    expect(h.notices).toContainEqual(
      expect.objectContaining({ kind: 'acceptance', sessionId: session.id, taskId: h.taskId })
    );
    expect(h.notices.some((notice) => notice.kind === 'permission')).toBe(false);

    const types = h.events.filter((e) => e.sessionId === session.id).map((e) => e.type);
    for (const expected of [
      'message.delta',
      'tool_call.upsert',
      'plan.updated',
      'usage.updated',
      'permission.requested',
      'permission.resolved',
      'fs.read',
      'fs.write',
      'terminal.created',
      'terminal.output',
      'terminal.exited',
      'turn.completed'
    ]) {
      expect(types).toContain(expected);
    }
    const perms = permissionRequests(h, session.id);
    expect(perms).toHaveLength(1);
    expect(perms[0]).toMatchObject({
      tool: 'mock_write',
      risk: 'write',
      title: '写入 mock-agent-output.txt',
      scopeNote: null
    });
    expect(perms[0]!.options.map((option) => option.kind)).toEqual([
      'allow_once',
      'allow_always',
      'reject_once'
    ]);
    expect(payloadsOf(h, session.id, 'permission.resolved')[0]).toMatchObject({
      requestId: perms[0]!.requestId,
      decision: 'auto_allowed'
    });
    const readPath = path.join(h.workspaceRoot, 'mock-agent-readme.txt');
    expect(payloadsOf(h, session.id, 'fs.read')[0]).toMatchObject({
      status: 'allowed',
      path: readPath,
      bytes: Buffer.byteLength('readme-content')
    });
    expect(payloadsOf(h, session.id, 'fs.write')[0]).toMatchObject({
      status: 'allowed',
      path: path.join(h.workspaceRoot, 'mock-agent-output.txt'),
      bytes: Buffer.byteLength('mock write ok')
    });
    expect(payloadsOf(h, session.id, 'terminal.created')[0]).toMatchObject({
      status: 'allowed',
      command: process.execPath
    });
    expect(String(payloadsOf(h, session.id, 'terminal.output')[0]!.output)).toContain('mock-terminal-ok');
    expect(payloadsOf(h, session.id, 'terminal.exited')[0]).toMatchObject({ exitCode: 0 });
    expect(readFileSync(path.join(h.workspaceRoot, 'mock-agent-output.txt'), 'utf8')).toBe('mock write ok');
    const projection = reduceSessionEvents(session.id, h.store.eventsOf(session.id));
    expect(projection.sessionUsage?.contextUsed).toBe(420);
    expect(h.changes.some((scopes) => scopes.includes('tasks'))).toBe(true);
  }, 20000);

  it('prompts in ask mode, honors allow_once/allow_session and reuses the session grant', async () => {
    const h = await createHarness({ mode: 'ask' });
    writeFileSync(path.join(h.workspaceRoot, 'mock-agent-readme.txt'), 'abc', 'utf8');
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, '请处理');
    const first = await waitForPermission(h, session.id, 0);
    expect(first).toMatchObject({
      tool: 'mock_write',
      risk: 'write',
      title: '写入 mock-agent-output.txt',
      description: '智能体请求写入：写入 mock-agent-output.txt'
    });
    expect(first.scopeNote).toContain('本会话');
    expect(first.options.map((option) => option.kind)).toEqual([
      'allow_once',
      'allow_always',
      'reject_once'
    ]);
    await waitFor(() => h.store.getSession(session.id)?.status === 'waiting_user', 'waiting_user');
    expect(taskOf(h)).toMatchObject({ status: 'waiting_user', blockReason: 'permission' });
    expect(h.notices).toContainEqual(
      expect.objectContaining({ kind: 'permission', sessionId: session.id, taskId: h.taskId })
    );

    h.manager.respondPermission(session.id, first.requestId, 'allow_once');
    const second = await waitForPermission(h, session.id, 1);
    expect(second).toMatchObject({ tool: 'fs_write', risk: 'write' });
    expect(second.title).toBe(`写入 ${path.join(h.workspaceRoot, 'mock-agent-output.txt')}`);
    h.manager.respondPermission(session.id, second.requestId, 'allow_session');

    const third = await waitForPermission(h, session.id, 2);
    expect(third).toMatchObject({ tool: 'terminal', risk: 'terminal' });
    expect(third.title).toBe(`运行命令 ${process.execPath}`);
    h.manager.respondPermission(session.id, third.requestId, 'allow_once');

    const turn = await waitForTurn(h, session.id);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(h.store.getSession(session.id)?.status).toBe('idle');
    expect(taskOf(h)?.status).toBe('waiting_acceptance');
    expect(payloadsOf(h, session.id, 'permission.resolved').map((p) => p.decision)).toEqual([
      'allow_once',
      'allow_session',
      'allow_once'
    ]);
    expect(payloadsOf(h, session.id, 'fs.write')[0]).toMatchObject({ status: 'allowed' });
    expect(payloadsOf(h, session.id, 'terminal.created')[0]).toMatchObject({ status: 'allowed' });

    // Second turn: the write scope is granted for this session, the terminal scope is not.
    await h.manager.sendMessage(session.id, '再来一次');
    const autoWrite = await waitForPermission(h, session.id, 3);
    expect(autoWrite.tool).toBe('mock_write');
    await waitFor(
      () => payloadsOf(h, session.id, 'permission.resolved').length >= 4,
      'auto_allowed resolution'
    );
    expect(payloadsOf(h, session.id, 'permission.resolved')[3]).toMatchObject({
      requestId: autoWrite.requestId,
      decision: 'auto_allowed'
    });
    await waitFor(
      () =>
        payloadsOf(h, session.id, 'fs.write').filter((payload) => payload.status === 'allowed')
          .length >= 2,
      'second fs.write allowed'
    );

    const terminalPrompt = await waitForPermission(h, session.id, 4);
    expect(terminalPrompt.tool).toBe('terminal');
    expect(terminalPrompt.requestId).not.toBe(autoWrite.requestId);
    h.manager.respondPermission(session.id, terminalPrompt.requestId, 'reject');

    const turn2 = await waitForTurn(h, session.id, 1);
    expect(turn2.payload).toMatchObject({ stopReason: 'end_turn' });
    const deniedTerminal = payloadsOf(h, session.id, 'terminal.created').at(-1);
    expect(deniedTerminal).toMatchObject({ status: 'denied', reason: 'reject' });
    expect(taskOf(h)?.status).toBe('waiting_acceptance');
    expect(permissionRequests(h, session.id)).toHaveLength(5);
  }, 20000);

  it('treats a rejected permission as a refusal and allows a follow-up turn', async () => {
    const h = await createHarness({ mode: 'ask' });
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, '第一次');
    const first = await waitForPermission(h, session.id, 0);
    h.manager.respondPermission(session.id, first.requestId, 'reject');
    const turn = await waitForTurn(h, session.id);
    expect(turn.payload).toMatchObject({ stopReason: 'refusal' });
    expect(h.store.getSession(session.id)).toMatchObject({
      status: 'waiting_user',
      summary: '智能体拒绝了请求，请补充说明后重试'
    });
    expect(taskOf(h)).toMatchObject({ status: 'waiting_user', blockReason: 'question' });
    expect(h.notices).toContainEqual(
      expect.objectContaining({
        kind: 'waiting_user',
        sessionId: session.id,
        detail: '智能体拒绝了请求，请补充说明后重试'
      })
    );
    expect(() => h.manager.respondPermission(session.id, 'perm_missing', 'allow_once')).toThrowError(
      /权限请求不存在/
    );
    expect(payloadsOf(h, session.id, 'fs.write')).toEqual([]);

    await h.manager.sendMessage(session.id, '第二次');
    const second = await waitForPermission(h, session.id, 1);
    expect(second.tool).toBe('mock_write');
    h.manager.respondPermission(session.id, second.requestId, 'allow_session');
    const third = await waitForPermission(h, session.id, 2);
    expect(third.tool).toBe('terminal');
    h.manager.respondPermission(session.id, third.requestId, 'allow_once');
    const turn2 = await waitForTurn(h, session.id, 1);
    expect(turn2.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(taskOf(h)?.status).toBe('waiting_acceptance');
    expect(h.store.getSession(session.id)?.status).toBe('idle');
  }, 20000);

  it('auto-denies permission requests in read_only mode without prompting', async () => {
    const h = await createHarness({ mode: 'read_only' });
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, '试试写入');
    const turn = await waitForTurn(h, session.id);
    expect(turn.payload).toMatchObject({ stopReason: 'refusal' });
    const perms = permissionRequests(h, session.id);
    expect(perms).toHaveLength(1);
    expect(perms[0]).toMatchObject({ tool: 'mock_write', risk: 'write' });
    expect(payloadsOf(h, session.id, 'permission.resolved')[0]).toMatchObject({
      requestId: perms[0]!.requestId,
      decision: 'auto_denied'
    });
    expect(payloadsOf(h, session.id, 'fs.read')).toEqual([]);
    expect(payloadsOf(h, session.id, 'fs.write')).toEqual([]);
    expect(payloadsOf(h, session.id, 'terminal.created')).toEqual([]);
    expect(h.store.getSession(session.id)?.status).toBe('waiting_user');
    expect(taskOf(h)).toMatchObject({ status: 'waiting_user', blockReason: 'question' });
  }, 20000);

  it('does not carry session grants over to a new session', async () => {
    const h = await createHarness({ mode: 'ask' });
    const firstSession = await startSession(h);
    await h.manager.sendMessage(firstSession.id, 'hi');
    // allow_session on the write prompt also covers the following fs write.
    for (const index of [0, 1]) {
      const prompt = await waitForPermission(h, firstSession.id, index);
      h.manager.respondPermission(firstSession.id, prompt.requestId, 'allow_session');
    }
    const firstTurn = await waitForTurn(h, firstSession.id);
    expect(firstTurn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(payloadsOf(h, firstSession.id, 'permission.resolved').map((p) => p.decision)).toEqual([
      'allow_session',
      'allow_session'
    ]);

    const secondTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '第二个任务', assigneeAgentId: h.agentId },
      { type: 'user' }
    );
    const secondSession = await h.manager.startSession({ taskId: secondTask.id });
    await h.manager.sendMessage(secondSession.id, 'hi');
    const prompt = await waitForPermission(h, secondSession.id, 0);
    expect(prompt.tool).toBe('mock_write');
    expect(payloadsOf(h, secondSession.id, 'permission.resolved')).toEqual([]);
    h.manager.respondPermission(secondSession.id, prompt.requestId, 'reject');
    const turn = await waitForTurn(h, secondSession.id);
    expect(turn.payload).toMatchObject({ stopReason: 'refusal' });
  }, 20000);

  it('confirms outside-workspace access, keeps allow_once one-shot and allow_session session-scoped', async () => {
    const h = await createHarness({ mode: 'ask' });
    const readTarget = path.join(h.tempRoot, 'cotast-outside-read.txt');
    const writeTarget = path.join(h.tempRoot, 'cotast-outside-write.txt');
    writeFileSync(readTarget, 'outside-content', 'utf8');
    const session = await startSession(h);

    // Turn 1: reject the read, allow the write only once.
    await h.manager.sendMessage(session.id, '/outside');
    const readPrompt = await waitForPermission(h, session.id, 0);
    expect(readPrompt).toMatchObject({
      tool: 'fs_read',
      risk: 'outside',
      title: `读取 ${readTarget}`,
      target: readTarget
    });
    h.manager.respondPermission(session.id, readPrompt.requestId, 'reject');
    const writePrompt = await waitForPermission(h, session.id, 1);
    expect(writePrompt).toMatchObject({
      tool: 'fs_write',
      risk: 'outside',
      title: `写入 ${writeTarget}`,
      target: writeTarget
    });
    h.manager.respondPermission(session.id, writePrompt.requestId, 'allow_once');
    const turn1 = await waitForTurn(h, session.id);
    expect(turn1.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(readFileSync(writeTarget, 'utf8')).toBe('outside write ok');
    expect(deltaText(h, session.id)).toContain('OUTSIDE_READ_FAILED');
    expect(deltaText(h, session.id)).toContain('OUTSIDE_WRITE_OK');
    expect(payloadsOf(h, session.id, 'fs.read')[0]).toMatchObject({ status: 'denied', reason: 'reject' });
    expect(payloadsOf(h, session.id, 'fs.write')[0]).toMatchObject({ status: 'allowed' });

    // Turn 2: allow_session for both scopes adds the directory for this session only.
    await h.manager.sendMessage(session.id, '/outside');
    const readPrompt2 = await waitForPermission(h, session.id, 2);
    h.manager.respondPermission(session.id, readPrompt2.requestId, 'allow_session');
    const writePrompt2 = await waitForPermission(h, session.id, 3);
    h.manager.respondPermission(session.id, writePrompt2.requestId, 'allow_session');
    await waitForTurn(h, session.id, 1);
    expect(payloadsOf(h, session.id, 'fs.read')[1]).toMatchObject({
      status: 'allowed',
      bytes: Buffer.byteLength('outside-content')
    });
    expect(payloadsOf(h, session.id, 'fs.write')[1]).toMatchObject({ status: 'allowed' });

    // Turn 3: both scopes are granted in this session, so no further prompts appear.
    await h.manager.sendMessage(session.id, '/outside');
    const turn3 = await waitForTurn(h, session.id, 2);
    expect(turn3.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(permissionRequests(h, session.id)).toHaveLength(4);
    expect(payloadsOf(h, session.id, 'fs.read')[2]).toMatchObject({ status: 'allowed' });
    expect(payloadsOf(h, session.id, 'fs.write')[2]).toMatchObject({ status: 'allowed' });
    const lastDeltas = deltaText(h, session.id);
    expect(lastDeltas.match(/OUTSIDE_READ_OK outside-content/g)?.length).toBe(2);
    expect(lastDeltas.match(/OUTSIDE_WRITE_OK/g)?.length).toBe(3);

    // A new session starts without the previous session's approvals.
    const secondTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '独立任务', assigneeAgentId: h.agentId },
      { type: 'user' }
    );
    const secondSession = await h.manager.startSession({ taskId: secondTask.id });
    await h.manager.sendMessage(secondSession.id, '/outside');
    const freshRead = await waitForPermission(h, secondSession.id, 0);
    expect(freshRead).toMatchObject({ tool: 'fs_read', risk: 'outside' });
    h.manager.respondPermission(secondSession.id, freshRead.requestId, 'reject');
    const freshWrite = await waitForPermission(h, secondSession.id, 1);
    expect(freshWrite).toMatchObject({ tool: 'fs_write', risk: 'outside' });
    h.manager.respondPermission(secondSession.id, freshWrite.requestId, 'reject');
    await waitForTurn(h, secondSession.id);
    expect(permissionRequests(h, secondSession.id)).toHaveLength(2);
  }, 30000);

  it('requires confirmation for writes under allowedRoots without flagging them as outside', async () => {
    const h = await createHarness({ mode: 'ask', allowedRoots: (tempRoot) => [tempRoot] });
    const readTarget = path.join(h.tempRoot, 'cotast-outside-read.txt');
    const writeTarget = path.join(h.tempRoot, 'cotast-outside-write.txt');
    writeFileSync(readTarget, 'root-content', 'utf8');
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, '/outside');
    const writePrompt = await waitForPermission(h, session.id, 0);
    expect(writePrompt).toMatchObject({
      tool: 'fs_write',
      risk: 'write',
      title: `写入 ${writeTarget}`
    });
    h.manager.respondPermission(session.id, writePrompt.requestId, 'allow_once');
    await waitForTurn(h, session.id);
    expect(permissionRequests(h, session.id)).toHaveLength(1);
    expect(payloadsOf(h, session.id, 'fs.read')[0]).toMatchObject({ status: 'allowed' });
    expect(payloadsOf(h, session.id, 'fs.write')[0]).toMatchObject({ status: 'allowed' });
    expect(deltaText(h, session.id)).toContain('OUTSIDE_READ_OK root-content');
    expect(readFileSync(writeTarget, 'utf8')).toBe('outside write ok');
  }, 20000);

  it('auto-denies outside access in read_only mode without prompting', async () => {
    const h = await createHarness({ mode: 'read_only' });
    const readTarget = path.join(h.tempRoot, 'cotast-outside-read.txt');
    writeFileSync(readTarget, 'secret', 'utf8');
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, '/outside');
    const turn = await waitForTurn(h, session.id);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(permissionRequests(h, session.id)).toEqual([]);
    expect(payloadsOf(h, session.id, 'fs.read')[0]).toMatchObject({ status: 'denied', reason: 'policy' });
    expect(payloadsOf(h, session.id, 'fs.write')[0]).toMatchObject({ status: 'denied', reason: 'policy' });
    expect(deltaText(h, session.id)).toContain('OUTSIDE_READ_FAILED');
    expect(deltaText(h, session.id)).toContain('OUTSIDE_WRITE_FAILED');
  }, 20000);

  it('runs MCP task_create through the bridge as a draft, then confirms and undoes it', async () => {
    const h = await createHarness({ mode: 'ask', canCreateTasks: false });
    const session = await startSession(h);
    await h.manager.sendMessage(
      session.id,
      'mcp:task_create {"title":"整理周报","description":"汇总本周进展","priority":"high","idempotency_key":"draft-1"}'
    );
    const turn = await waitForTurn(h, session.id);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    const result = parseMcpResult(h, session.id) as { status: string; auditId: string; taskId: string | null };
    expect(result).toMatchObject({ status: 'pending_confirmation', taskId: null });
    const calls = h.store.proactive.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      id: result.auditId,
      tool: 'task_create',
      status: 'pending_confirmation',
      autoAllowed: false,
      sessionId: session.id
    });
    expect(calls[0]!.params).toMatchObject({ title: '整理周报' });
    expect(h.store.proactive.tasks.size).toBe(1);
    expect(h.pendingConfirmations).toEqual([
      { sessionId: session.id, auditId: result.auditId, tool: 'task_create', title: '整理周报' }
    ]);
    expect(payloadsOf(h, session.id, 'proactive.task')).toMatchObject([
      {
        auditId: result.auditId,
        tool: 'task_create',
        status: 'pending_confirmation',
        title: '整理周报',
        priority: 'high',
        autoAllowed: false
      }
    ]);

    const confirmed = h.proactive.confirm(result.auditId, WORKSPACE_ID);
    expect(confirmed.record.status).toBe('confirmed');
    expect(confirmed.task).toMatchObject({
      title: '整理周报',
      status: 'todo',
      projectId: PROJECT_ID,
      assigneeAgentId: h.agentId,
      sourceType: 'agent',
      createdBy: { agentId: h.agentId, sessionId: session.id, via: 'mcp' }
    });
    expect(payloadsOf(h, session.id, 'proactive.task').at(-1)).toMatchObject({
      auditId: result.auditId,
      status: 'confirmed',
      taskId: confirmed.task?.id
    });

    const undone = h.proactive.undo(result.auditId, WORKSPACE_ID);
    expect(undone.record.status).toBe('undone');
    expect(taskOf(h, confirmed.task!.id)).toMatchObject({ status: 'canceled' });
    expect(payloadsOf(h, session.id, 'proactive.task').at(-1)).toMatchObject({
      auditId: result.auditId,
      status: 'undone',
      taskId: confirmed.task?.id
    });
  }, 20000);

  it('rejects a proactive draft and deduplicates repeated idempotency keys', async () => {
    const h = await createHarness({ mode: 'ask', canCreateTasks: false });
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, 'mcp:task_create {"title":"草稿二","idempotency_key":"same-key"}');
    await waitForTurn(h, session.id);
    const first = parseMcpResult(h, session.id) as { status: string; auditId: string };
    expect(first.status).toBe('pending_confirmation');
    await h.manager.sendMessage(session.id, 'mcp:task_create {"title":"草稿二重试","idempotency_key":"same-key"}');
    await waitForTurn(h, session.id, 1);
    const second = parseMcpResult(h, session.id) as { status: string; auditId: string };
    expect(second.auditId).toBe(first.auditId);
    expect(h.store.proactive.calls).toHaveLength(1);

    const rejected = h.proactive.reject(first.auditId, WORKSPACE_ID);
    expect(rejected.record.status).toBe('rejected');
    expect(h.store.proactive.tasks.size).toBe(1);
    expect(payloadsOf(h, session.id, 'proactive.task').at(-1)).toMatchObject({
      auditId: first.auditId,
      status: 'rejected'
    });
    expect(() => h.proactive.undo(first.auditId, WORKSPACE_ID)).toThrowError(/只有已创建的任务可以撤销/);
  }, 20000);

  it('auto-creates tasks when enabled, enforces idempotency and the daily proactive cap', async () => {
    const h = await createHarness({ mode: 'ask', canCreateTasks: true, dailyLimit: 1 });
    const session = await startSession(h);
    await h.manager.sendMessage(
      session.id,
      'mcp:task_create {"title":"自动任务","acceptance_criteria":["有结论"],"idempotency_key":"auto-1"}'
    );
    const turn = await waitForTurn(h, session.id);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    const created = parseMcpResult(h, session.id) as { status: string; auditId: string; taskId: string };
    expect(created.status).toBe('auto_created');
    const calls = h.store.proactive.calls;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ status: 'auto_created', autoAllowed: true, taskId: created.taskId });
    expect(taskOf(h, created.taskId)).toMatchObject({
      title: '自动任务',
      status: 'todo',
      sourceType: 'agent',
      assigneeAgentId: h.agentId,
      acceptanceCriteria: ['有结论']
    });
    expect(payloadsOf(h, session.id, 'proactive.task')).toMatchObject([
      {
        auditId: created.auditId,
        status: 'auto_created',
        title: '自动任务',
        taskId: created.taskId,
        autoAllowed: true
      }
    ]);

    // Same idempotency key returns the original result without a second call.
    await h.manager.sendMessage(
      session.id,
      'mcp:task_create {"title":"自动任务重复","idempotency_key":"auto-1"}'
    );
    await waitForTurn(h, session.id, 1);
    const duplicate = parseMcpResult(h, session.id) as { status: string; auditId: string; taskId: string };
    expect(duplicate).toMatchObject({ auditId: created.auditId, taskId: created.taskId });
    expect(h.store.proactive.calls).toHaveLength(1);

    // The daily cap (1) rejects a second proactive creation.
    await h.manager.sendMessage(session.id, 'mcp:task_create {"title":"超限任务","idempotency_key":"auto-2"}');
    await waitForTurn(h, session.id, 2);
    expect(deltaText(h, session.id)).toContain('MCP_ERROR');
    expect(deltaText(h, session.id)).toContain('daily_limit_exceeded');
    const callsAfter = h.store.proactive.calls;
    expect(callsAfter).toHaveLength(2);
    expect(callsAfter[1]).toMatchObject({ status: 'error', errorCode: 'daily_limit_exceeded' });
    expect([...h.store.proactive.tasks.values()].filter((t) => t.sourceType === 'agent')).toHaveLength(1);

    const undone = h.proactive.undo(created.auditId, WORKSPACE_ID);
    expect(undone.record.status).toBe('undone');
    expect(taskOf(h, created.taskId)).toMatchObject({ status: 'canceled' });
  }, 30000);

  it('reports bridge failures back to the agent as MCP_ERROR and keeps the MCP token out of arguments', async () => {
    const h = await createHarness({ mode: 'ask', canCreateTasks: false });
    const session = await startSession(h);
    expect(h.registry.size()).toBe(1);
    await h.manager.sendMessage(session.id, 'mcp:task_create {not-json');
    await waitForTurn(h, session.id);
    expect(deltaText(h, session.id)).toContain('MCP_ERROR');
    expect(deltaText(h, session.id)).toContain('invalid_json_arguments');
    expect(h.store.proactive.calls).toHaveLength(0);

    await h.manager.sendMessage(session.id, 'mcp:task_create {"session_token":"forged"}');
    await waitForTurn(h, session.id, 1);
    // The bridge's own tool schema rejects the forbidden key before any RPC is sent.
    expect(deltaText(h, session.id)).toContain('MCP_ERROR');
    expect(deltaText(h, session.id)).toContain('session_token');
    expect(h.store.proactive.calls).toHaveLength(0);
  }, 20000);

  it('cancels a slow turn, rejects concurrent messages and finishes a ping follow-up', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, 'slow please');
    await waitFor(
      () => h.events.some((e) => e.sessionId === session.id && e.type === 'message.delta'),
      'slow delta'
    );
    expect(h.store.getSession(session.id)?.status).toBe('active');
    await expect(h.manager.sendMessage(session.id, 'again')).rejects.toMatchObject({ code: 'CONFLICT' });
    await h.manager.cancelSession(session.id);
    const turn = await waitForTurn(h, session.id);
    expect(turn.payload).toMatchObject({ stopReason: 'cancelled' });
    expect(h.store.getSession(session.id)?.status).toBe('idle');
    expect(taskOf(h)?.status).toBe('in_progress');

    await h.manager.sendMessage(session.id, 'ping');
    const turn2 = await waitForTurn(h, session.id, 1);
    expect(turn2.payload).toMatchObject({ stopReason: 'end_turn' });
    const deltas = payloadsOf<{ delta: string; messageId: string }>(h, session.id, 'message.delta');
    expect(deltas.some((delta) => delta.delta === 'pong' && delta.messageId.includes('-ping'))).toBe(true);
    expect(h.store.getSession(session.id)?.status).toBe('idle');
    expect(taskOf(h)?.status).toBe('waiting_acceptance');
  }, 20000);

  it('force-terminates an unresponsive agent after the cancel grace period and recovers', async () => {
    const h = await createHarness({ mode: 'full_access', cancelGraceMs: 150 });
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, '/stubborn');
    await waitFor(
      () => h.events.some((e) => e.sessionId === session.id && e.type === 'message.delta'),
      'stubborn delta'
    );
    expect(h.store.getSession(session.id)?.status).toBe('active');
    const started = Date.now();
    const cancelled = await h.manager.cancelSession(session.id);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(cancelled).toMatchObject({ id: session.id, status: 'error' });
    expect(cancelled.summary).toContain('强制终止');
    expect(h.manager.hasLiveSession(session.id)).toBe(false);
    expect(h.registry.size()).toBe(0);
    expect(h.store.getAgent(h.agentId)?.health).toBe('error');
    expect(taskOf(h)).toMatchObject({ status: 'waiting_user', blockReason: 'question' });
    const closed = h.events.find((e) => e.sessionId === session.id && e.type === 'session.closed');
    expect(closed?.payload).toMatchObject({ reason: 'cancel_forced' });
    expect(payloadsOf(h, session.id, 'turn.completed')).toMatchObject([{ stopReason: 'cancelled' }]);
    expect(h.notices).toContainEqual(
      expect.objectContaining({ kind: 'error', sessionId: session.id })
    );
    expect(h.manager.hasRunningAgents()).toBe(false);

    const recovered = await h.manager.recoverSession(session.id);
    expect(recovered.status).toBe('idle');
    expect(h.manager.hasRunningAgents()).toBe(true);
    await h.manager.sendMessage(session.id, 'ping');
    const turn = await waitForTurn(h, session.id, 1);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(taskOf(h)?.status).toBe('waiting_acceptance');
  }, 20000);

  it('recovers a crashed session with a fresh ACP session and continues the task', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, '/crash');
    const closed = await waitFor(
      () => h.events.find((e) => e.sessionId === session.id && e.type === 'session.closed'),
      'session.closed'
    );
    expect(closed.payload).toMatchObject({ reason: 'agent_crashed' });
    await waitFor(() => h.store.getSession(session.id)?.status === 'error', 'session error status');
    const crashed = h.store.getSession(session.id);
    expect(crashed?.summary).toContain('智能体进程意外退出');
    expect(crashed?.summary).toContain('code=1');
    expect(taskOf(h)).toMatchObject({ status: 'waiting_user', blockReason: 'question' });
    expect(h.store.getAgent(h.agentId)?.health).toBe('error');
    expect(h.manager.hasLiveSession(session.id)).toBe(false);
    expect(h.registry.size()).toBe(0);
    expect(payloadsOf(h, session.id, 'turn.completed')).toMatchObject([{ stopReason: 'crashed' }]);
    expect(h.notices).toContainEqual(
      expect.objectContaining({ kind: 'error', sessionId: session.id, taskId: h.taskId })
    );
    expect(h.manager.hasRunningAgents()).toBe(false);
    await expect(h.manager.sendMessage(session.id, 'ping')).rejects.toMatchObject({ code: 'CONFLICT' });

    const attempts = await Promise.allSettled([
      h.manager.recoverSession(session.id),
      h.manager.recoverSession(session.id)
    ]);
    const fulfilled = attempts.filter((attempt) => attempt.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);
    expect(attempts.find((attempt) => attempt.status === 'rejected')).toMatchObject({
      reason: { code: 'CONFLICT' }
    });
    const recovered = fulfilled[0]?.status === 'fulfilled' ? fulfilled[0].value : null;
    expect(recovered).not.toBeNull();
    expect(recovered?.status).toBe('idle');
    expect(recovered?.summary).toBeNull();
    expect(typeof recovered?.acpSessionId).toBe('string');
    expect(h.store.getTask(h.taskId, WORKSPACE_ID)?.status).toBe('in_progress');
    expect(h.manager.hasLiveSession(session.id)).toBe(true);
    expect(h.registry.size()).toBe(1);
    expect(h.store.getAgent(h.agentId)?.health).toBe('connected');
    expect(payloadsOf(h, session.id, 'session.resumed')).toHaveLength(1);

    await h.manager.sendMessage(session.id, 'ping');
    const turn = await waitForTurn(h, session.id, 1);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(deltaText(h, session.id)).toContain('pong');
    expect(taskOf(h)?.status).toBe('waiting_acceptance');
  }, 20000);

  it('probes agents and validates session start preconditions', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const agent = await h.manager.probeAgent(h.agentId);
    expect(agent.health).toBe('connected');
    expect(agent.capabilitiesSnapshot).toMatchObject({
      protocolVersion: 1,
      agentInfo: { name: 'cotast-mock-acp-agent' },
      sessionCapabilities: { resume: {} }
    });
    expect(agent.capabilitiesSnapshot).not.toHaveProperty('raw');
    const bad = makeAgent({
      id: 'agent-bad',
      workspaceId: WORKSPACE_ID,
      command: path.join(h.tempRoot, 'missing-executable'),
      args: []
    });
    h.store.proactive.addAgent(bad);
    await expect(h.manager.probeAgent('agent-bad')).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(h.store.getAgent('agent-bad')?.health).toBe('error');
    await expect(h.manager.probeAgent('agent-missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(h.manager.startSession({ taskId: 'task-missing' })).rejects.toMatchObject({
      code: 'NOT_FOUND'
    });
    const disabled = makeAgent({
      id: 'agent-off',
      workspaceId: WORKSPACE_ID,
      enabled: false,
      command: process.execPath,
      args: [MOCK_AGENT_PATH]
    });
    h.store.proactive.addAgent(disabled);
    const taskForDisabled = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '停用智能体任务', assigneeAgentId: 'agent-off' },
      { type: 'user' }
    );
    await expect(h.manager.startSession({ taskId: taskForDisabled.id })).rejects.toMatchObject({
      code: 'CONFLICT'
    });

    const session = await startSession(h);
    await expect(h.manager.startSession({ taskId: h.taskId })).rejects.toMatchObject({
      code: 'CONFLICT'
    });
    await expect(h.manager.sendMessage(session.id, '   ')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED'
    });
    await expect(h.manager.sendMessage('sess-missing', 'hi')).rejects.toMatchObject({
      code: 'NOT_FOUND'
    });
    await expect(h.manager.recoverSession(session.id)).resolves.toMatchObject({ id: session.id });
    await expect(h.manager.recoverSession('sess-missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }, 20000);

  it('reconciles sessions left open by a previous run and shuts down cleanly', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const session = await startSession(h);
    expect(h.registry.size()).toBe(1);
    expect(h.manager.hasLiveSession(session.id)).toBe(true);

    const events2: SessionEventEnvelope[] = [];
    const manager2 = new SessionManager({
      store: h.store,
      workspaceId: WORKSPACE_ID,
      rpcUrl: 'http://127.0.0.1:1',
      bridgeCliPath: BRIDGE_CLI_PATH,
      registry: new SessionTokenRegistry(),
      workspaceRootForAgent: () => h.workspaceRoot,
      onSessionEvent: (envelope) => events2.push(envelope)
    });
    expect(manager2.reconcileStaleSessions()).toBe(1);
    expect(h.store.getSession(session.id)).toMatchObject({
      status: 'error',
      summary: '应用重启后会话已断开'
    });
    expect(events2).toMatchObject([
      {
        sessionId: session.id,
        type: 'session.closed',
        origin: 'local',
        payload: { reason: 'app_restart' }
      }
    ]);
    expect(taskOf(h)).toMatchObject({ status: 'waiting_user', blockReason: 'question' });
    expect(manager2.reconcileStaleSessions()).toBe(0);
    await manager2.shutdown();

    await h.manager.shutdown();
    expect(h.manager.hasLiveSession(session.id)).toBe(false);
    expect(h.manager.hasRunningAgents()).toBe(false);
    expect(h.registry.size()).toBe(0);
    await expect(h.manager.sendMessage(session.id, 'ping')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  }, 20000);
});
