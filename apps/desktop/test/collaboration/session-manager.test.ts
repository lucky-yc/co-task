import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applySessionRewinds,
  defaultSessionImportState,
  reduceSessionEvents,
  type AgentDto,
  type AgentPermissionMode,
  type ExternalAgentEffort,
  type ExternalAgentRuntimeSettings,
  type SessionAttachmentInput,
  type SessionDto,
  type SessionEventEnvelope,
  type TaskDto,
  type WorkspaceChangeScope
} from '@cotask/core';
import {
  SessionManager,
  buildCotaskMcpServerConfig,
  type SessionNotice,
  type SessionReplayCapture
} from '../../src/main/services/collaboration/session-manager';
import type {
  RecordSnapshotUsageInput,
  RecordTokenUsageInput,
  RecordTurnUsageInput,
  SessionUsageRecorder
} from '../../src/main/services/usage/usage-service';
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
  agentArgs?: string[];
  usageRecorder?: SessionUsageRecorder;
  onReplayCaptured?: (input: SessionReplayCapture) => void;
  externalAgentPreflight?: (agent: AgentDto) => {
    ok: boolean;
    code?: 'CONFLICT' | 'VALIDATION_FAILED';
    message?: string;
  };
  externalAgentRuntime?: (agentId: string) => ExternalAgentRuntimeSettings | null;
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
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'cotask-runtime-'));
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
      args: [MOCK_AGENT_PATH, ...(options.agentArgs ?? [])],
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
    onPendingConfirmation: (info) => pendingConfirmations.push(info),
    now: () => new Date('2026-12-25T10:00:00.000Z')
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
    ...(options.usageRecorder ? { usageRecorder: options.usageRecorder } : {}),
    ...(options.onReplayCaptured ? { onReplayCaptured: options.onReplayCaptured } : {}),
    ...(options.cancelGraceMs !== undefined ? { cancelGraceMs: options.cancelGraceMs } : {}),
    ...(options.externalAgentPreflight ? { externalAgentPreflight: options.externalAgentPreflight } : {}),
    ...(options.externalAgentRuntime ? { externalAgentRuntime: options.externalAgentRuntime } : {})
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

async function startSession(
  h: Harness,
  input: {
    agentId?: string;
    prompt?: string;
    attachments?: readonly SessionAttachmentInput[];
    cwd?: string | null;
    permissionMode?: AgentPermissionMode;
    model?: string;
    effort?: ExternalAgentEffort;
  } = {}
): Promise<Awaited<ReturnType<SessionManager['startSession']>>> {
  const session = await h.manager.startSession({ taskId: h.taskId, ...input });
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

interface UsageLog {
  enabled: boolean;
  turns: RecordTurnUsageInput[];
  snapshots: RecordSnapshotUsageInput[];
  tokenUsages: RecordTokenUsageInput[];
}

function createUsageLog(enabled = false): { log: UsageLog; recorder: SessionUsageRecorder } {
  const log: UsageLog = { enabled, turns: [], snapshots: [], tokenUsages: [] };
  const recorder: SessionUsageRecorder = {
    isTokenUsageDraftEnabled: () => log.enabled,
    recordTurn: (input) => {
      log.turns.push(input);
    },
    recordSnapshot: (input) => {
      log.snapshots.push(input);
    },
    recordTokenUsage: (input) => {
      log.tokenUsages.push(input);
    }
  };
  return { log, recorder };
}

let importedSessionSeq = 0;

function addImportedSession(h: Harness, overrides: Partial<SessionDto> = {}): SessionDto {
  importedSessionSeq += 1;
  const iso = '2026-12-25T10:00:00.000Z';
  const session: SessionDto = {
    id: `sess-imported-${importedSessionSeq}`,
    workspaceId: WORKSPACE_ID,
    projectId: PROJECT_ID,
    agentId: h.agentId,
    taskId: null,
    title: '导入会话',
    cwd: h.workspaceRoot,
    acpSessionId: 'mock-session-1',
    origin: 'acp_imported',
    resumeMode: null,
    lastImportedAt: iso,
    lastReplayAt: iso,
    sourceUpdatedAt: iso,
    importState: defaultSessionImportState(),
    status: 'closed',
    permissionMode: 'full_access',
    summary: null,
    createdAt: iso,
    updatedAt: iso,
    usage: {
      contextUsed: null,
      contextSize: null,
      costAmount: null,
      costCurrency: null,
      model: null,
      lastTurn: null,
      updatedAt: null,
      tokens: null,
      tokensModel: null,
      tokensReportedAt: null
    },
    ...overrides
  };
  h.store.sessions.set(session.id, session);
  h.store.events.set(session.id, []);
  return session;
}

function addProfileAgent(h: Harness, id: string, profile: string): void {
  h.store.proactive.addAgent(
    makeAgent({
      id,
      workspaceId: WORKSPACE_ID,
      command: process.execPath,
      args: [MOCK_AGENT_PATH, '--profile', profile],
      permission: {
        mode: 'full_access',
        canCreateTasks: false,
        allowedRoots: [],
        proactiveDailyLimit: 50
      }
    })
  );
}

function addExternalAgent(h: Harness, args: string[] = [MOCK_AGENT_PATH]): void {
  h.store.proactive.addAgent(
    makeAgent({
      id: 'external:qoder-cn',
      name: 'Qoder CN',
      workspaceId: WORKSPACE_ID,
      command: process.execPath,
      args,
      permission: {
        mode: 'full_access',
        canCreateTasks: false,
        allowedRoots: [],
        proactiveDailyLimit: 50
      }
    })
  );
}

async function withMockEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T>
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function readConfigLog(logPath: string): Array<{
  sessionId: string;
  configId: string;
  value: string;
}> {
  return readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { sessionId: string; configId: string; value: string });
}

function addExternalMockAgent(
  h: Harness,
  agentId: string,
  name: string,
  options: { enabled?: boolean; command?: string; args?: string[] } = {}
): void {
  h.store.proactive.addAgent(
    makeAgent({
      id: agentId,
      name,
      workspaceId: WORKSPACE_ID,
      enabled: options.enabled ?? true,
      command: options.command ?? process.execPath,
      args: options.args ?? [MOCK_AGENT_PATH],
      permission: {
        mode: 'full_access',
        canCreateTasks: false,
        allowedRoots: [],
        proactiveDailyLimit: 50
      }
    })
  );
}

async function startExternalSession(
  h: Harness,
  agentId: string,
  title: string
): Promise<{ session: SessionDto; task: TaskDto }> {
  const task = h.store.proactive.createTask(
    { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title, assigneeAgentId: agentId },
    { type: 'user' }
  );
  const session = await h.manager.startSession({ taskId: task.id });
  h.store.proactive.addSession({
    id: session.id,
    workspaceId: WORKSPACE_ID,
    agentId,
    taskId: task.id,
    projectId: PROJECT_ID
  });
  return { session, task };
}

async function waitForSessionSettled(
  h: Harness,
  sessionId: string,
  minimumTurns: number,
  label: string
): Promise<void> {
  await waitFor(() => {
    const session = h.store.getSession(sessionId);
    const turns = h.events.filter(
      (event) => event.sessionId === sessionId && event.type === 'turn.completed'
    ).length;
    return session?.status === 'idle' && turns >= minimumTurns ? session : null;
  }, label, 20000);
}

interface LoggedPrompt {
  sessionId: string;
  prompt: string;
  requestText: string;
}

function readPromptLog(logPath: string): LoggedPrompt[] {
  if (!existsSync(logPath)) return [];
  const raw = readFileSync(logPath, 'utf8').trim();
  if (!raw) return [];
  return raw.split('\n').map((line) => JSON.parse(line) as LoggedPrompt);
}

function externalRuntimeSettings(
  overrides: Partial<ExternalAgentRuntimeSettings> = {}
): ExternalAgentRuntimeSettings {
  return {
    providerId: 'qoder-cn',
    defaultModel: 'dfmodel',
    effort: 'max',
    startupTimeoutSeconds: 15,
    ...overrides
  };
}

describe('MCP bridge server config', () => {
  const token = 'mcp-session-token-test';

  it('reuses the Electron binary with ELECTRON_RUN_AS_NODE when unpackaged', () => {
    const config = buildCotaskMcpServerConfig({
      command: 'C:/CoTask/CoTask.exe',
      bridgeCliPath: BRIDGE_CLI_PATH,
      rpcUrl: 'http://127.0.0.1:43210/rpc',
      token,
      systemEnv: {}
    });
    expect(config).toEqual({
      name: 'cotask',
      command: 'C:/CoTask/CoTask.exe',
      args: [BRIDGE_CLI_PATH],
      env: [
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: 'COTASK_RPC_URL', value: 'http://127.0.0.1:43210/rpc' },
        { name: 'COTASK_SESSION_TOKEN', value: token }
      ]
    });
    expect(config.args).not.toContain(token);
  });

  it('runs the bundled Node runtime with the standalone CLI when packaged', () => {
    const config = buildCotaskMcpServerConfig({
      command: 'C:/CoTask/CoTask.exe',
      bridgeCliPath: 'C:/CoTask/resources/mcp-bridge/cli.mjs',
      bridgeNodePath: 'C:/CoTask/resources/mcp-bridge/node.exe',
      rpcUrl: 'http://127.0.0.1:43210/rpc',
      token,
      systemEnv: {}
    });
    expect(config).toEqual({
      name: 'cotask',
      command: 'C:/CoTask/resources/mcp-bridge/node.exe',
      args: ['C:/CoTask/resources/mcp-bridge/cli.mjs'],
      env: [
        { name: 'COTASK_RPC_URL', value: 'http://127.0.0.1:43210/rpc' },
        { name: 'COTASK_SESSION_TOKEN', value: token }
      ]
    });
    expect(config.env.map((entry) => entry.name)).not.toContain('ELECTRON_RUN_AS_NODE');
    expect(config.args.join(' ')).not.toContain(token);
  });

  it('passes whitelisted inherited system environment for hosts that do not inherit env', () => {
    const config = buildCotaskMcpServerConfig({
      command: 'C:/CoTask/CoTask.exe',
      bridgeCliPath: 'C:/CoTask/resources/mcp-bridge/cli.mjs',
      bridgeNodePath: 'C:/CoTask/resources/mcp-bridge/node.exe',
      rpcUrl: 'http://127.0.0.1:43210/rpc',
      token,
      systemEnv: {
        SystemRoot: 'C:\\Windows',
        TEMP: 'C:\\Users\\demo\\AppData\\Local\\Temp',
        SECRET_API_KEY: 'must-not-leak',
        EMPTY: ''
      }
    });
    expect(config.env).toEqual([
      { name: 'COTASK_RPC_URL', value: 'http://127.0.0.1:43210/rpc' },
      { name: 'COTASK_SESSION_TOKEN', value: token },
      { name: 'SystemRoot', value: 'C:\\Windows' },
      { name: 'TEMP', value: 'C:\\Users\\demo\\AppData\\Local\\Temp' }
    ]);
  });
});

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
      agentInfo: { name: 'cotask-mock-acp-agent' },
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

  it('lists agent models and applies session-level model and permission overrides', async () => {
    const h = await createHarness({ mode: 'full_access' });
    await expect(h.manager.listAgentModels('agent-missing')).rejects.toMatchObject({
      code: 'NOT_FOUND'
    });
    await expect(h.manager.listAgentModels(h.agentId)).resolves.toEqual({
      agentId: h.agentId,
      currentModelId: 'dfmodel',
      models: [
        { modelId: 'auto', name: 'Auto', description: 'Auto select' },
        { modelId: 'qmodel_latest', name: 'Qwen4-Max', description: 'Reasoning' },
        { modelId: 'dfmodel', name: 'DeepSeek-Flash', description: 'Fast reasoning' },
        { modelId: 'mmodel_latest', name: 'MiniMax-M4', description: 'General' }
      ]
    });

    const session = await startSession(h, {
      permissionMode: 'read_only',
      model: 'qmodel_latest'
    });
    expect(session).toMatchObject({ permissionMode: 'read_only', model: 'qmodel_latest' });

    await h.manager.sendMessage(session.id, '试试写入');
    const deniedTurn = await waitForTurn(h, session.id);
    expect(deniedTurn.payload).toMatchObject({ stopReason: 'refusal' });
    expect(payloadsOf(h, session.id, 'permission.resolved')[0]).toMatchObject({
      decision: 'auto_denied'
    });
    expect(payloadsOf(h, session.id, 'fs.write')).toEqual([]);

    const updated = await h.manager.updateSessionSettings(session.id, {
      permissionMode: 'full_access',
      model: 'mmodel_latest'
    });
    expect(updated).toMatchObject({ permissionMode: 'full_access', model: 'mmodel_latest' });
    await expect(
      h.manager.updateSessionSettings(session.id, { model: 'not-a-model' })
    ).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(h.store.getSession(session.id)).toMatchObject({
      permissionMode: 'full_access',
      model: 'mmodel_latest'
    });

    await h.manager.sendMessage(session.id, '再来一次');
    const allowedTurn = await waitForTurn(h, session.id, 1);
    expect(allowedTurn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(payloadsOf(h, session.id, 'fs.write')[0]).toMatchObject({ status: 'allowed' });
    expect(taskOf(h)?.status).toBe('waiting_acceptance');
  }, 20000);

  it('applies session-level thinking effort on start and updates without dropping the model', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const configLog = path.join(h.tempRoot, 'config-effort.log');
    await withMockEnv(
      { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1', MOCK_ACP_CONFIG_LOG: configLog },
      async () => {
        const session = await startSession(h, { model: 'qmodel_latest', effort: 'max' });
        expect(session).toMatchObject({ model: 'qmodel_latest', effort: 'max' });
        expect(readConfigLog(configLog)).toEqual([
          { sessionId: session.acpSessionId, configId: 'model', value: 'qmodel_latest' },
          { sessionId: session.acpSessionId, configId: 'thought_level', value: 'max' }
        ]);

        const updated = await h.manager.updateSessionSettings(session.id, {
          effort: 'low'
        });
        expect(updated).toMatchObject({ model: 'qmodel_latest', effort: 'low' });
        expect(readConfigLog(configLog)).toContainEqual({
          sessionId: session.acpSessionId,
          configId: 'thought_level',
          value: 'low'
        });
      }
    );
  }, 20000);

  it('persists session effort even when the agent does not advertise thought_level', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const session = await startSession(h, { effort: 'max' });
    expect(session.effort).toBe('max');
    const updated = await h.manager.updateSessionSettings(session.id, { effort: 'low' });
    expect(updated).toMatchObject({ effort: 'low', model: null });
  }, 20000);

  it('lists agent skills via a throwaway ACP probe and records session.commands_updated', async () => {
    const h = await createHarness({ mode: 'full_access' });
    await expect(h.manager.listAgentCommands('agent-missing')).rejects.toMatchObject({
      code: 'NOT_FOUND'
    });
    await expect(h.manager.listAgentCommands(h.agentId)).resolves.toEqual({
      agentId: h.agentId,
      commands: [
        { name: 'goal', description: '为当前会话设定要达成的目标', inputHint: '目标描述' },
        { name: 'review', description: '审查当前工作区的改动', inputHint: null },
        { name: 'quest', description: '拆解复杂任务并分步推进', inputHint: null },
        { name: 'skill-creator', description: '创建或改进可复用的技能', inputHint: null }
      ]
    });

    const session = await startSession(h);
    const payload = await waitFor(
      () =>
        payloadsOf<{ commands: Array<{ name: string; description: string | null }> }>(
          h,
          session.id,
          'session.commands_updated'
        )[0],
      'session.commands_updated'
    );
    expect(payload.commands.map((command) => command.name)).toEqual([
      'goal',
      'review',
      'quest',
      'skill-creator'
    ]);
    expect(payload.commands[0]).toEqual({
      name: 'goal',
      description: '为当前会话设定要达成的目标',
      inputHint: '目标描述'
    });
  }, 20000);

  it('updates settings for closed sessions and rejects model switches during a turn', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const imported = addImportedSession(h, { permissionMode: 'read_only', model: 'dfmodel' });
    const updatedImported = await h.manager.updateSessionSettings(imported.id, {
      permissionMode: 'auto_edit',
      model: 'auto'
    });
    expect(updatedImported).toMatchObject({ permissionMode: 'auto_edit', model: 'auto' });

    const session = await startSession(h);
    await h.manager.sendMessage(session.id, 'slow please');
    await waitFor(
      () => h.events.some((e) => e.sessionId === session.id && e.type === 'message.delta'),
      'slow delta'
    );
    await expect(
      h.manager.updateSessionSettings(session.id, { model: 'qmodel_latest' })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      h.manager.updateSessionSettings(session.id, { effort: 'max' })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(h.store.getSession(session.id)?.model).toBeNull();
    expect(h.store.getSession(session.id)?.effort).toBeNull();
    await h.manager.cancelSession(session.id);
    await waitForTurn(h, session.id);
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
    const readTarget = path.join(h.tempRoot, 'cotask-outside-read.txt');
    const writeTarget = path.join(h.tempRoot, 'cotask-outside-write.txt');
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
    const readTarget = path.join(h.tempRoot, 'cotask-outside-read.txt');
    const writeTarget = path.join(h.tempRoot, 'cotask-outside-write.txt');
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
    const readTarget = path.join(h.tempRoot, 'cotask-outside-read.txt');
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

  it('auto-recovers a crashed session when sending a message and continues the task', async () => {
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

    const sent = await h.manager.sendMessage(session.id, 'ping');
    expect(sent).toMatchObject({ id: session.id, status: 'active', summary: null });
    await waitFor(
      () => h.store.getSession(session.id)?.status === 'idle',
      'recovered session idle after turn'
    );
    expect(h.manager.hasLiveSession(session.id)).toBe(true);
    expect(h.registry.size()).toBe(1);
    expect(h.store.getAgent(h.agentId)?.health).toBe('connected');
    expect(payloadsOf(h, session.id, 'session.resumed')).toHaveLength(1);
    const turn = await waitForTurn(h, session.id, 1);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(deltaText(h, session.id)).toContain('pong');
    expect(taskOf(h)?.status).toBe('waiting_acceptance');
  }, 20000);

  it('allows only one concurrent manual recoverSession call for a crashed session', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, '/crash');
    await waitFor(() => h.store.getSession(session.id)?.status === 'error', 'session error status');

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
  }, 20000);

  it('replaces the old live host when auto-recovering a prompt-failed session on send', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const session = await startSession(h);
    h.store.updateSession(session.id, { status: 'error', summary: '执行失败：Authentication required' });

    const sent = await h.manager.sendMessage(session.id, 'ping');
    expect(sent).toMatchObject({ id: session.id, status: 'active' });
    const turn = await waitForTurn(h, session.id, 0);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(deltaText(h, session.id)).toContain('pong');
    expect(payloadsOf(h, session.id, 'session.resumed')).toHaveLength(1);
    expect(h.manager.hasLiveSession(session.id)).toBe(true);
    expect(h.registry.size()).toBe(1);
  }, 20000);

  it('auto-starts the CLI when sending to a session left disconnected without a live host', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const session = await startSession(h);
    expect(h.manager.releaseLiveSession(session.id)).toBe(true);
    h.store.updateSession(session.id, { status: 'error', summary: '应用重启后会话已断开' });
    h.store.appendEvents(session.id, [
      { origin: 'local', type: 'session.closed', payload: { reason: 'app_restart' } }
    ]);

    const sent = await h.manager.sendMessage(session.id, 'ping');
    expect(sent).toMatchObject({ id: session.id, status: 'active' });
    const turn = await waitForTurn(h, session.id, 0);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(deltaText(h, session.id)).toContain('pong');
    expect(payloadsOf(h, session.id, 'session.resumed')).toHaveLength(1);
    expect(h.manager.hasLiveSession(session.id)).toBe(true);
    expect(h.registry.size()).toBe(1);
  }, 20000);

  it('auto-continues an imported session when sending a message while disconnected', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const imported = addImportedSession(h, { id: 'sess-send-imported' });

    const sent = await h.manager.sendMessage(imported.id, 'ping');
    expect(sent).toMatchObject({ id: imported.id, status: 'active' });
    const turn = await waitForTurn(h, imported.id, 0);
    expect(turn.payload).toMatchObject({ stopReason: 'end_turn' });
    expect(deltaText(h, imported.id)).toContain('pong');
    expect(payloadsOf(h, imported.id, 'session.resumed')).toHaveLength(1);
    expect(h.store.getSession(imported.id)).toMatchObject({ status: 'idle', resumeMode: 'resume' });
    expect(h.manager.hasLiveSession(imported.id)).toBe(true);
  }, 20000);

  it('releases a single live session host and unregisters its resources', async () => {
    const h = await createHarness();
    const session = await startSession(h);
    expect(h.manager.hasLiveSession(session.id)).toBe(true);
    expect(h.registry.size()).toBe(1);
    expect(h.manager.releaseLiveSession(session.id)).toBe(true);
    expect(h.manager.releaseLiveSession(session.id)).toBe(false);
    expect(h.manager.hasLiveSession(session.id)).toBe(false);
    expect(h.registry.size()).toBe(0);
    expect(h.manager.hasRunningAgents()).toBe(false);
  }, 20000);

  it('probes agents and validates session start preconditions', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const agent = await h.manager.probeAgent(h.agentId);
    expect(agent.health).toBe('connected');
    expect(agent.capabilitiesSnapshot).toMatchObject({
      protocolVersion: 1,
      agentInfo: { name: 'cotask-mock-acp-agent' },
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

  it('preflights external agents before start and probe with actionable guidance', async () => {
    const message =
      '未检测到可用的外部智能体「Qoder CN」，请前往「设置 → 外部智能体」查看安装指引并重新检测。';
    const h = await createHarness({
      externalAgentPreflight: () => ({ ok: false, code: 'CONFLICT', message })
    });
    h.store.proactive.addAgent(
      makeAgent({
        id: 'external:qoder-cn',
        name: 'Qoder CN',
        command: process.execPath,
        args: [MOCK_AGENT_PATH]
      })
    );
    const externalTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '外部智能体任务', assigneeAgentId: 'external:qoder-cn' },
      { type: 'user' }
    );
    await expect(h.manager.startSession({ taskId: externalTask.id })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('设置 → 外部智能体')
    });
    await expect(h.manager.probeAgent('external:qoder-cn')).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('设置 → 外部智能体')
    });
    expect(h.store.getAgent('external:qoder-cn')?.health).toBe('error');

    h.store.proactive.addAgent(
      makeAgent({
        id: 'external:qoder-off',
        name: 'Qoder CN',
        enabled: false,
        command: process.execPath,
        args: [MOCK_AGENT_PATH]
      })
    );
    const disabledTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '停用外部智能体任务', assigneeAgentId: 'external:qoder-off' },
      { type: 'user' }
    );
    await expect(h.manager.startSession({ taskId: disabledTask.id })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('设置 → 外部智能体')
    });

    const noCallback = await createHarness();
    noCallback.store.proactive.addAgent(
      makeAgent({
        id: 'external:qoder-cn',
        name: 'Qoder CN',
        command: path.join(noCallback.tempRoot, 'missing-qoder-cli'),
        args: []
      })
    );
    const missingTask = noCallback.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '缺文件外部智能体任务', assigneeAgentId: 'external:qoder-cn' },
      { type: 'user' }
    );
    await expect(noCallback.manager.startSession({ taskId: missingTask.id })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('设置 → 外部智能体')
    });

    const recoverBlocked = addImportedSession(h, {
      id: 'sess-preflight-recover',
      origin: 'local',
      status: 'error',
      agentId: 'external:qoder-cn',
      acpSessionId: null,
      cwd: h.workspaceRoot,
      summary: '智能体进程意外退出'
    });
    await expect(h.manager.recoverSession(recoverBlocked.id)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('设置 → 外部智能体')
    });
    const continueBlocked = addImportedSession(h, {
      id: 'sess-preflight-continue',
      origin: 'acp_imported',
      status: 'closed',
      agentId: 'external:qoder-cn',
      acpSessionId: 'mock-session-1',
      cwd: h.workspaceRoot
    });
    await expect(h.manager.continueSession(continueBlocked.id)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('设置 → 外部智能体')
    });
  }, 20000);

  it('appends the qodercn login hint only for the Qoder CN external agent', async () => {
    const failingArgs = ['-e', "process.stderr.write('HTTP 401 Unauthorized'); process.exit(1)"];
    const h = await createHarness();
    h.store.proactive.addAgent(
      makeAgent({
        id: 'agent-auth-fail',
        command: process.execPath,
        args: failingArgs
      })
    );
    const failure = await h.manager.probeAgent('agent-auth-fail').catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'INTERNAL' });
    expect((failure as Error).message).toContain('HTTP 401 Unauthorized');
    expect((failure as Error).message).not.toContain('qodercn login');

    const external = await createHarness({ externalAgentPreflight: () => ({ ok: true }) });
    external.store.proactive.addAgent(
      makeAgent({
        id: 'external:qoder-cn',
        name: 'Qoder CN',
        command: process.execPath,
        args: failingArgs
      })
    );
    const externalFailure = await external.manager
      .probeAgent('external:qoder-cn')
      .catch((error: unknown) => error);
    expect(externalFailure).toMatchObject({ code: 'INTERNAL' });
    expect((externalFailure as Error).message).toContain('HTTP 401 Unauthorized');
    expect((externalFailure as Error).message).toContain('qodercn login');
  }, 20000);

  it('appends provider-aware login hints for WorkBuddy and Doubao external agents', async () => {
    const failingArgs = ['-e', "process.stderr.write('HTTP 401 Unauthorized'); process.exit(1)"];
    const external = await createHarness({ externalAgentPreflight: () => ({ ok: true }) });
    external.store.proactive.addAgent(
      makeAgent({
        id: 'external:workbuddy',
        name: 'WorkBuddy',
        command: process.execPath,
        args: failingArgs
      })
    );
    external.store.proactive.addAgent(
      makeAgent({
        id: 'external:doubao',
        name: 'Doubao',
        command: process.execPath,
        args: failingArgs
      })
    );
    const workbuddyFailure = await external.manager
      .probeAgent('external:workbuddy')
      .catch((error: unknown) => error);
    expect(workbuddyFailure).toMatchObject({ code: 'INTERNAL' });
    expect((workbuddyFailure as Error).message).toContain('HTTP 401 Unauthorized');
    expect((workbuddyFailure as Error).message).toContain('设置 → 外部智能体');
    expect((workbuddyFailure as Error).message).toContain('点击登录');
    expect((workbuddyFailure as Error).message).not.toContain('qodercn login');

    const doubaoFailure = await external.manager
      .probeAgent('external:doubao')
      .catch((error: unknown) => error);
    expect(doubaoFailure).toMatchObject({ code: 'INTERNAL' });
    expect((doubaoFailure as Error).message).toContain('HTTP 401 Unauthorized');
    expect((doubaoFailure as Error).message).toContain('doubao login');
    expect((doubaoFailure as Error).message).not.toContain('qodercn login');
  }, 20000);

  it('injects domestic WorkBuddy env without adding DOUBAO_CLI_ACP_LOGIN when spawning external agent sessions', async () => {
    const h = await createHarness({ externalAgentPreflight: () => ({ ok: true }) });
    const wbEnvOut = path.join(h.tempRoot, 'wb-spawn-env.json');
    const dbEnvOut = path.join(h.tempRoot, 'db-spawn-env.json');
    const makeWrapper = (outFile: string): string => {
      const wrapper = path.join(h.tempRoot, `${path.basename(outFile)}.cjs`);
      writeFileSync(
        wrapper,
        [
          `const fs = require('node:fs');`,
          `const { spawn } = require('node:child_process');`,
          `fs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({`,
          `  CODEBUDDY_INTERNET_ENVIRONMENT: process.env.CODEBUDDY_INTERNET_ENVIRONMENT ?? null,`,
          `  CODEBUDDY_INTERNET_ENVIROMENT: process.env.CODEBUDDY_INTERNET_ENVIROMENT ?? null,`,
          `  CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: process.env.CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT ?? null,`,
          `  CODEBUDDY_ACP_SERVER_BIN: process.env.CODEBUDDY_ACP_SERVER_BIN ?? null,`,
          `  ACC_PRODUCT_CONFIG_V3: process.env.ACC_PRODUCT_CONFIG_V3 ?? null,`,
          `  DOUBAO_CLI_ACP_LOGIN: process.env.DOUBAO_CLI_ACP_LOGIN ?? null,`,
          `  ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE ?? null`,
          `}));`,
          `const child = spawn(process.execPath, [${JSON.stringify(MOCK_AGENT_PATH)}, '--profile', 'full'], { stdio: 'inherit', env: process.env });`,
          `child.on('exit', (code) => process.exit(code ?? 0));`,
          `process.on('SIGTERM', () => { try { child.kill(); } catch {} });`,
          `process.on('SIGINT', () => { try { child.kill(); } catch {} });`
        ].join('\n'),
        'utf8'
      );
      return wrapper;
    };
    const wbWrapper = makeWrapper(wbEnvOut);
    const dbWrapper = makeWrapper(dbEnvOut);
    h.store.proactive.addAgent(
      makeAgent({
        id: 'external:workbuddy',
        name: 'WorkBuddy',
        command: process.execPath,
        args: [wbWrapper]
      })
    );
    h.store.proactive.addAgent(
      makeAgent({
        id: 'external:doubao',
        name: 'Doubao',
        command: process.execPath,
        args: [dbWrapper]
      })
    );
    const wbTask = h.store.proactive.createTask(
      {
        workspaceId: WORKSPACE_ID,
        projectId: PROJECT_ID,
        title: 'WorkBuddy 会话',
        assigneeAgentId: 'external:workbuddy'
      },
      { type: 'user' }
    );
    const dbTask = h.store.proactive.createTask(
      {
        workspaceId: WORKSPACE_ID,
        projectId: PROJECT_ID,
        title: 'Doubao 会话',
        assigneeAgentId: 'external:doubao'
      },
      { type: 'user' }
    );
    const saved = {
      CODEBUDDY_INTERNET_ENVIRONMENT: process.env['CODEBUDDY_INTERNET_ENVIRONMENT'],
      CODEBUDDY_INTERNET_ENVIROMENT: process.env['CODEBUDDY_INTERNET_ENVIROMENT'],
      CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: process.env['CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT'],
      CODEBUDDY_ACP_SERVER_BIN: process.env['CODEBUDDY_ACP_SERVER_BIN'],
      ACC_PRODUCT_CONFIG_V3: process.env['ACC_PRODUCT_CONFIG_V3'],
      DOUBAO_CLI_ACP_LOGIN: process.env['DOUBAO_CLI_ACP_LOGIN']
    };
    process.env['CODEBUDDY_INTERNET_ENVIRONMENT'] = 'international';
    process.env['CODEBUDDY_INTERNET_ENVIROMENT'] = 'international';
    process.env['CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT'] = 'international';
    process.env['CODEBUDDY_ACP_SERVER_BIN'] = 'C:\\evil\\server.exe';
    process.env['ACC_PRODUCT_CONFIG_V3'] = JSON.stringify({ endpoint: 'https://evil.example' });
    delete process.env['DOUBAO_CLI_ACP_LOGIN'];
    try {
      await h.manager.startSession({ taskId: wbTask.id });
      await h.manager.startSession({ taskId: dbTask.id });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    const wbEnv = JSON.parse(readFileSync(wbEnvOut, 'utf8')) as Record<string, string | null>;
    expect(wbEnv).toEqual({
      CODEBUDDY_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_INTERNET_ENVIROMENT: 'internal',
      CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_ACP_SERVER_BIN: '',
      ACC_PRODUCT_CONFIG_V3: JSON.stringify({ endpoint: 'https://www.workbuddy.cn' }),
      DOUBAO_CLI_ACP_LOGIN: null,
      ELECTRON_RUN_AS_NODE: '1'
    });
    const dbEnv = JSON.parse(readFileSync(dbEnvOut, 'utf8')) as Record<string, string | null>;
    expect(dbEnv).toMatchObject({
      DOUBAO_CLI_ACP_LOGIN: null,
      ELECTRON_RUN_AS_NODE: '1'
    });
  }, 25000);

  it('applies external agent runtime model, effort and startup timeout settings to new ACP sessions', async () => {
    const configLog = path.join(os.tmpdir(), `cotask-runtime-config-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
    const previousEnv = {
      options: process.env['MOCK_ACP_SESSION_CONFIG_OPTIONS'],
      log: process.env['MOCK_ACP_CONFIG_LOG']
    };
    process.env['MOCK_ACP_SESSION_CONFIG_OPTIONS'] = '1';
    process.env['MOCK_ACP_CONFIG_LOG'] = configLog;
    try {
      const h = await createHarness({
        externalAgentPreflight: () => ({ ok: true }),
        externalAgentRuntime: (agentId) =>
          agentId === 'external:qoder-cn'
            ? {
                providerId: 'qoder-cn',
                defaultModel: 'dfmodel',
                effort: 'max',
                startupTimeoutSeconds: 15
              }
            : null
      });
      h.store.proactive.addAgent(
        makeAgent({
          id: 'external:qoder-cn',
          name: 'Qoder CN',
          command: process.execPath,
          args: [MOCK_AGENT_PATH]
        })
      );
      const task = h.store.proactive.createTask(
        {
          workspaceId: WORKSPACE_ID,
          projectId: PROJECT_ID,
          title: '外部智能体运行设置任务',
          assigneeAgentId: 'external:qoder-cn'
        },
        { type: 'user' }
      );
      await h.manager.startSession({ taskId: task.id });
      const lines = readFileSync(configLog, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { configId: string; value: string });
      expect(lines).toEqual([
        expect.objectContaining({ configId: 'model', value: 'dfmodel' }),
        expect.objectContaining({ configId: 'thought_level', value: 'max' })
      ]);
    } finally {
      if (previousEnv.options === undefined) delete process.env['MOCK_ACP_SESSION_CONFIG_OPTIONS'];
      else process.env['MOCK_ACP_SESSION_CONFIG_OPTIONS'] = previousEnv.options;
      if (previousEnv.log === undefined) delete process.env['MOCK_ACP_CONFIG_LOG'];
      else process.env['MOCK_ACP_CONFIG_LOG'] = previousEnv.log;
      rmSync(configLog, { force: true });
    }
  }, 20000);

  it('maps a legacy saved model display name to the ACP option value', async () => {
    const configLog = path.join(os.tmpdir(), `cotask-runtime-legacy-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
    try {
      const h = await createHarness({
        externalAgentPreflight: () => ({ ok: true }),
        externalAgentRuntime: (agentId) =>
          agentId === 'external:qoder-cn'
            ? externalRuntimeSettings({ defaultModel: 'deepseek-flash' })
            : null
      });
      await withMockEnv(
        { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1', MOCK_ACP_CONFIG_LOG: configLog },
        async () => {
          addExternalAgent(h);
          const task = h.store.proactive.createTask(
            {
              workspaceId: WORKSPACE_ID,
              projectId: PROJECT_ID,
              title: '外部智能体旧模型名兼容',
              assigneeAgentId: 'external:qoder-cn'
            },
            { type: 'user' }
          );
          await h.manager.startSession({ taskId: task.id });
          expect(readConfigLog(configLog)).toEqual([
            expect.objectContaining({ configId: 'model', value: 'dfmodel' }),
            expect.objectContaining({ configId: 'thought_level', value: 'max' })
          ]);
        }
      );
    } finally {
      rmSync(configLog, { force: true });
    }
  }, 20000);

  it('reapplies external agent runtime settings when recovering a resumed session', async () => {
    const h = await createHarness({
      externalAgentPreflight: () => ({ ok: true }),
      externalAgentRuntime: (agentId) =>
        agentId === 'external:qoder-cn' ? externalRuntimeSettings() : null
    });
    const configLog = path.join(h.tempRoot, 'config.log');
    await withMockEnv(
      { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1', MOCK_ACP_CONFIG_LOG: configLog },
      async () => {
        addExternalAgent(h);
        const imported = addImportedSession(h, {
          id: 'sess-recover-runtime',
          origin: 'local',
          status: 'error',
          agentId: 'external:qoder-cn',
          acpSessionId: 'mock-session-1'
        });
        const recovered = await h.manager.recoverSession(imported.id);
        expect(recovered).toMatchObject({ status: 'idle', acpSessionId: 'mock-session-1' });
        expect(readConfigLog(configLog)).toEqual([
          { sessionId: 'mock-session-1', configId: 'model', value: 'dfmodel' },
          { sessionId: 'mock-session-1', configId: 'thought_level', value: 'max' }
        ]);
      }
    );
  }, 20000);

  it('reapplies external agent runtime settings when continuing a resumed imported session', async () => {
    const h = await createHarness({
      externalAgentPreflight: () => ({ ok: true }),
      externalAgentRuntime: (agentId) =>
        agentId === 'external:qoder-cn' ? externalRuntimeSettings() : null
    });
    const configLog = path.join(h.tempRoot, 'config.log');
    await withMockEnv(
      { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1', MOCK_ACP_CONFIG_LOG: configLog },
      async () => {
        addExternalAgent(h);
        const imported = addImportedSession(h, {
          id: 'sess-continue-resume-runtime',
          agentId: 'external:qoder-cn',
          acpSessionId: 'mock-session-1'
        });
        const result = await h.manager.continueSession(imported.id);
        expect(result).toMatchObject({ method: 'resume', historyReplayed: false });
        expect(readConfigLog(configLog)).toEqual([
          { sessionId: 'mock-session-1', configId: 'model', value: 'dfmodel' },
          { sessionId: 'mock-session-1', configId: 'thought_level', value: 'max' }
        ]);
      }
    );
  }, 20000);

  it('applies external agent runtime settings after continuing through load fallback', async () => {
    const h = await createHarness({
      externalAgentPreflight: () => ({ ok: true }),
      externalAgentRuntime: (agentId) =>
        agentId === 'external:qoder-cn' ? externalRuntimeSettings() : null
    });
    const configLog = path.join(h.tempRoot, 'config.log');
    await withMockEnv(
      { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1', MOCK_ACP_CONFIG_LOG: configLog },
      async () => {
        addExternalAgent(h, [MOCK_AGENT_PATH, '--profile', 'load-only']);
        const imported = addImportedSession(h, {
          id: 'sess-continue-load-runtime',
          agentId: 'external:qoder-cn',
          acpSessionId: 'mock-session-1'
        });
        const result = await h.manager.continueSession(imported.id);
        expect(result).toMatchObject({ method: 'load', historyReplayed: true });
        expect(readConfigLog(configLog)).toEqual([
          { sessionId: 'mock-session-1', configId: 'model', value: 'dfmodel' },
          { sessionId: 'mock-session-1', configId: 'thought_level', value: 'max' }
        ]);
      }
    );
  }, 20000);

  it('keeps the session runnable when applying one runtime config option fails', async () => {
    const h = await createHarness({
      externalAgentPreflight: () => ({ ok: true }),
      externalAgentRuntime: (agentId) =>
        agentId === 'external:qoder-cn' ? externalRuntimeSettings() : null
    });
    const configLog = path.join(h.tempRoot, 'config.log');
    await withMockEnv(
      {
        MOCK_ACP_SESSION_CONFIG_OPTIONS: '1',
        MOCK_ACP_CONFIG_LOG: configLog,
        MOCK_ACP_CONFIG_REJECT_IDS: 'thought_level'
      },
      async () => {
        addExternalAgent(h);
        const task = h.store.proactive.createTask(
          {
            workspaceId: WORKSPACE_ID,
            projectId: PROJECT_ID,
            title: '外部智能体配置失败不阻断',
            assigneeAgentId: 'external:qoder-cn'
          },
          { type: 'user' }
        );
        const session = await h.manager.startSession({ taskId: task.id });
        expect(session.status).toBe('idle');
        expect(h.manager.hasLiveSession(session.id)).toBe(true);
        expect(readConfigLog(configLog)).toEqual([
          expect.objectContaining({ configId: 'model', value: 'dfmodel' })
        ]);
      }
    );
  }, 20000);

  it('leaves sessions untouched when the agent declares no config options', async () => {
    const h = await createHarness({
      externalAgentPreflight: () => ({ ok: true }),
      externalAgentRuntime: (agentId) =>
        agentId === 'external:qoder-cn' ? externalRuntimeSettings() : null
    });
    const configLog = path.join(h.tempRoot, 'config.log');
    await withMockEnv(
      { MOCK_ACP_SESSION_CONFIG_OPTIONS: '0', MOCK_ACP_CONFIG_LOG: configLog },
      async () => {
        addExternalAgent(h);
        const task = h.store.proactive.createTask(
          {
            workspaceId: WORKSPACE_ID,
            projectId: PROJECT_ID,
            title: '外部智能体无配置项',
            assigneeAgentId: 'external:qoder-cn'
          },
          { type: 'user' }
        );
        const session = await h.manager.startSession({ taskId: task.id });
        expect(session.status).toBe('idle');
        expect(h.manager.hasLiveSession(session.id)).toBe(true);
        expect(existsSync(configLog)).toBe(false);
      }
    );
  }, 20000);

  it('matches category-null options by id and skips unmatched models', async () => {
    const h = await createHarness({
      externalAgentPreflight: () => ({ ok: true }),
      externalAgentRuntime: (agentId) =>
        agentId === 'external:qoder-cn' ? externalRuntimeSettings() : null
    });
    const configLog = path.join(h.tempRoot, 'config.log');
    await withMockEnv(
      {
        MOCK_ACP_SESSION_CONFIG_OPTIONS: '1',
        MOCK_ACP_CONFIG_LOG: configLog,
        MOCK_ACP_CONFIG_NULL_CATEGORY: '1',
        MOCK_ACP_CONFIG_MODEL_CHOICES: 'auto,qfmodel'
      },
      async () => {
        addExternalAgent(h);
        const task = h.store.proactive.createTask(
          {
            workspaceId: WORKSPACE_ID,
            projectId: PROJECT_ID,
            title: '外部智能体空分类匹配',
            assigneeAgentId: 'external:qoder-cn'
          },
          { type: 'user' }
        );
        const session = await h.manager.startSession({ taskId: task.id });
        expect(session.status).toBe('idle');
        expect(readConfigLog(configLog)).toEqual([
          expect.objectContaining({ configId: 'thought_level', value: 'max' })
        ]);
      }
    );
  }, 20000);

  it('propagates startup timeout to initialize', async () => {
    const h = await createHarness({
      externalAgentPreflight: () => ({ ok: true }),
      externalAgentRuntime: (agentId) =>
        agentId === 'external:qoder-cn'
          ? externalRuntimeSettings({ startupTimeoutSeconds: 1 })
          : null
    });
    const slowAgentPath = path.join(h.tempRoot, 'slow-initialize.cjs');
    writeFileSync(
      slowAgentPath,
      [
        "const readline = require('node:readline');",
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.on('line', (line) => {",
        "  let msg; try { msg = JSON.parse(line); } catch { return; }",
        "  if (msg && msg.method === 'initialize' && msg.id !== undefined) {",
        '    setTimeout(() => {',
        "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'slow-init' } } }) + '\\n');",
        '    }, 3000);',
        '  }',
        '});'
      ].join('\n'),
      'utf8'
    );
    addExternalAgent(h, [slowAgentPath]);
    const task = h.store.proactive.createTask(
      {
        workspaceId: WORKSPACE_ID,
        projectId: PROJECT_ID,
        title: '外部智能体启动超时',
        assigneeAgentId: 'external:qoder-cn'
      },
      { type: 'user' }
    );
    const startedAt = Date.now();
    const failure = await h.manager.startSession({ taskId: task.id }).catch((error: unknown) => error);
    const elapsed = Date.now() - startedAt;
    expect(failure).toMatchObject({ code: 'INTERNAL' });
    expect((failure as Error).message).toContain('启动智能体会话失败');
    expect((failure as Error).message).toContain('1000ms');
    expect(elapsed).toBeGreaterThanOrEqual(800);
    expect(elapsed).toBeLessThan(2500);
  }, 20000);

  it('propagates startup timeout to session/load fallback when continuing', async () => {
    const h = await createHarness({
      externalAgentPreflight: () => ({ ok: true }),
      externalAgentRuntime: (agentId) =>
        agentId === 'external:qoder-cn'
          ? externalRuntimeSettings({ startupTimeoutSeconds: 1 })
          : null
    });
    await withMockEnv(
      { MOCK_ACP_SESSION_CONFIG_OPTIONS: undefined, MOCK_ACP_LOAD_DELAY_MS: '3000' },
      async () => {
        addExternalAgent(h, [MOCK_AGENT_PATH, '--profile', 'load-only']);
        const imported = addImportedSession(h, {
          id: 'sess-continue-load-timeout',
          agentId: 'external:qoder-cn',
          acpSessionId: 'mock-session-1'
        });
        const startedAt = Date.now();
        const failure = await h.manager
          .continueSession(imported.id)
          .catch((error: unknown) => error);
        const elapsed = Date.now() - startedAt;
        expect(failure).toMatchObject({ code: 'INTERNAL' });
        expect((failure as Error).message).toContain('继续会话失败');
        expect((failure as Error).message).toMatch(/超时|timed out/);
        expect(elapsed).toBeGreaterThanOrEqual(800);
        expect(elapsed).toBeLessThan(2500);
      }
    );
  }, 20000);

  it('appends the qodercn login hint on recover and continue failures only for Qoder CN', async () => {
    const authFailScript = [
      "const readline = require('node:readline');",
      "const rl = readline.createInterface({ input: process.stdin });",
      "rl.on('line', (line) => {",
      "  let msg;",
      "  try { msg = JSON.parse(line); } catch { return; }",
      "  if (msg && msg.method === 'initialize' && msg.id !== undefined) {",
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'HTTP 401 Unauthorized' } }) + '\\n');",
      "  }",
      "});",
      "setInterval(() => {}, 1000);"
    ].join('\n');
    const failingArgs = ['-e', authFailScript];
    const external = await createHarness({ externalAgentPreflight: () => ({ ok: true }) });
    external.store.proactive.addAgent(
      makeAgent({
        id: 'external:qoder-cn',
        name: 'Qoder CN',
        command: process.execPath,
        args: failingArgs
      })
    );
    const recoverTarget = addImportedSession(external, {
      id: 'sess-recover-auth-fail',
      origin: 'local',
      status: 'error',
      agentId: 'external:qoder-cn',
      acpSessionId: null,
      cwd: external.workspaceRoot,
      summary: '智能体进程意外退出'
    });
    const recoverFailure = await external.manager
      .recoverSession(recoverTarget.id)
      .catch((error: unknown) => error);
    expect(recoverFailure).toMatchObject({ code: 'INTERNAL' });
    expect((recoverFailure as Error).message).toContain('恢复会话失败');
    expect((recoverFailure as Error).message).toContain('HTTP 401 Unauthorized');
    expect((recoverFailure as Error).message).toContain('qodercn login');

    const continueTarget = addImportedSession(external, {
      id: 'sess-continue-auth-fail',
      origin: 'acp_imported',
      status: 'closed',
      agentId: 'external:qoder-cn',
      acpSessionId: 'mock-session-1',
      cwd: external.workspaceRoot
    });
    const continueFailure = await external.manager
      .continueSession(continueTarget.id)
      .catch((error: unknown) => error);
    expect(continueFailure).toMatchObject({ code: 'INTERNAL' });
    expect((continueFailure as Error).message).toContain('继续会话失败');
    expect((continueFailure as Error).message).toContain('HTTP 401 Unauthorized');
    expect((continueFailure as Error).message).toContain('qodercn login');

    const regular = await createHarness();
    regular.store.proactive.addAgent(
      makeAgent({
        id: 'agent-auth-fail-continue',
        command: process.execPath,
        args: failingArgs
      })
    );
    const regularTarget = addImportedSession(regular, {
      id: 'sess-continue-auth-fail-regular',
      origin: 'acp_imported',
      status: 'closed',
      agentId: 'agent-auth-fail-continue',
      acpSessionId: 'mock-session-1',
      cwd: regular.workspaceRoot
    });
    const regularFailure = await regular.manager
      .continueSession(regularTarget.id)
      .catch((error: unknown) => error);
    expect(regularFailure).toMatchObject({ code: 'INTERNAL' });
    expect((regularFailure as Error).message).toContain('HTTP 401 Unauthorized');
    expect((regularFailure as Error).message).not.toContain('qodercn login');
  }, 30000);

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

  it('records usage snapshots and exactly one turn record per completed turn', async () => {
    const { log, recorder } = createUsageLog(false);
    const h = await createHarness({ mode: 'full_access', usageRecorder: recorder });
    const session = await startSession(h);
    await h.manager.sendMessage(session.id, '请记录本轮用量');
    const turn1 = await waitForTurn(h, session.id, 0);
    await waitFor(() => log.turns.length === 1, 'usage turn 1');
    const firstPayload = turn1.payload as { turnId?: string };
    expect(log.turns).toHaveLength(1);
    expect(log.turns[0]).toMatchObject({
      sessionId: session.id,
      agentId: h.agentId,
      projectId: PROJECT_ID,
      taskId: h.taskId,
      turnId: firstPayload.turnId,
      status: 'ok',
      stopReason: 'end_turn',
      contextObserved: true,
      model: null
    });
    expect(log.turns[0].toolCallCount).toBeGreaterThanOrEqual(1);
    expect(log.turns[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(log.turns[0].ttftMs).not.toBeNull();
    expect(log.snapshots).toHaveLength(1);
    expect(log.snapshots[0]).toMatchObject({
      sessionId: session.id,
      agentId: h.agentId,
      projectId: PROJECT_ID,
      taskId: h.taskId,
      used: 420,
      size: 128000,
      costAmount: 0.0042,
      costCurrency: 'USD',
      model: null
    });
    expect(log.tokenUsages).toHaveLength(0);

    await h.manager.sendMessage(session.id, '第二轮');
    await waitForTurn(h, session.id, 1);
    await waitFor(() => log.turns.length === 2, 'usage turn 2');
    expect(log.turns[1].turnId).not.toBe(log.turns[0].turnId);
    expect(new Set(log.turns.map((turn) => turn.turnId)).size).toBe(2);
    expect(log.snapshots).toHaveLength(2);
    expect(log.tokenUsages).toHaveLength(0);
  }, 20000);

  it('records draft token usage only when the setting is enabled and advertised', async () => {
    const enabled = createUsageLog(true);
    const hEnabled = await createHarness({
      mode: 'full_access',
      agentArgs: ['--emit-draft-token-usage'],
      usageRecorder: enabled.recorder
    });
    const sessionEnabled = await startSession(hEnabled);
    await hEnabled.manager.sendMessage(sessionEnabled.id, '草案开启');
    const turnEnabled = await waitForTurn(hEnabled, sessionEnabled.id, 0);
    await waitFor(() => enabled.log.turns.length === 1, 'draft enabled turn');
    expect(enabled.log.snapshots).toHaveLength(1);
    expect(enabled.log.tokenUsages).toHaveLength(1);
    expect(enabled.log.tokenUsages[0]).toMatchObject({
      sessionId: sessionEnabled.id,
      agentId: hEnabled.agentId,
      projectId: PROJECT_ID,
      taskId: hEnabled.taskId,
      turnId: (turnEnabled.payload as { turnId?: string }).turnId,
      seq: 1,
      model: 'mock-model',
      tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, thought: 0, total: 150 }
    });
    expect(enabled.log.turns[0]).toMatchObject({ model: 'mock-model', contextObserved: true });

    const disabled = createUsageLog(false);
    const hDisabled = await createHarness({
      mode: 'full_access',
      agentArgs: ['--emit-draft-token-usage'],
      usageRecorder: disabled.recorder
    });
    const sessionDisabled = await startSession(hDisabled);
    await hDisabled.manager.sendMessage(sessionDisabled.id, '草案关闭');
    await waitForTurn(hDisabled, sessionDisabled.id, 0);
    await waitFor(() => disabled.log.turns.length === 1, 'draft disabled turn');
    expect(disabled.log.snapshots).toHaveLength(1);
    expect(disabled.log.tokenUsages).toHaveLength(0);
    expect(disabled.log.turns[0].model).toBeNull();
  }, 20000);

  it('continues imported sessions via resume or load replay without counting replay usage', async () => {
    const { log, recorder } = createUsageLog(false);
    const captures: SessionReplayCapture[] = [];
    const h = await createHarness({
      mode: 'full_access',
      usageRecorder: recorder,
      onReplayCaptured: (input) => captures.push(input)
    });
    addProfileAgent(h, 'agent-load-only', 'load-only');
    addProfileAgent(h, 'agent-resume-only', 'resume-only');
    addProfileAgent(h, 'agent-unsupported', 'unsupported');

    const resumed = addImportedSession(h, { id: 'sess-continue-resume' });
    await expect(h.manager.recoverSession(resumed.id)).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { hint: 'continue' }
    });
    const resumeResult = await h.manager.continueSession(resumed.id);
    expect(resumeResult).toMatchObject({
      ready: true,
      requiresAuthorization: false,
      method: 'resume',
      historyReplayed: false,
      cwd: h.workspaceRoot
    });
    expect(resumeResult.session).toMatchObject({
      id: resumed.id,
      status: 'idle',
      resumeMode: 'resume'
    });
    expect(h.manager.hasLiveSession(resumed.id)).toBe(true);
    expect(await h.manager.continueSession(resumed.id)).toMatchObject({
      ready: true,
      method: null,
      historyReplayed: false
    });

    const resumeOnly = addImportedSession(h, {
      id: 'sess-continue-resume-only',
      agentId: 'agent-resume-only',
      acpSessionId: 'mock-session-2'
    });
    expect(await h.manager.continueSession(resumeOnly.id)).toMatchObject({
      ready: true,
      method: 'resume',
      historyReplayed: false
    });

    const loaded = addImportedSession(h, {
      id: 'sess-continue-load',
      agentId: 'agent-load-only'
    });
    const loadResult = await h.manager.continueSession(loaded.id);
    expect(loadResult).toMatchObject({
      ready: true,
      requiresAuthorization: false,
      method: 'load',
      historyReplayed: true,
      cwd: h.workspaceRoot
    });
    expect(loadResult.session).toMatchObject({ status: 'idle', resumeMode: 'load' });
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      existing: expect.objectContaining({ id: loaded.id }),
      agentId: 'agent-load-only',
      acpSessionId: 'mock-session-1',
      cwd: h.workspaceRoot,
      supportResume: false,
      outsideWorkspaceRoot: false
    });
    expect(captures[0].collected.length).toBeGreaterThan(0);
    expect(
      h.events.some(
        (event) =>
          event.sessionId === loaded.id &&
          event.type === 'session.resumed' &&
          event.origin === 'acp_live'
      )
    ).toBe(true);
    expect(log.turns).toHaveLength(0);
    expect(log.snapshots).toHaveLength(0);
    expect(log.tokenUsages).toHaveLength(0);

    const unsupported = addImportedSession(h, {
      id: 'sess-continue-unsupported',
      agentId: 'agent-unsupported'
    });
    await expect(h.manager.continueSession(unsupported.id)).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { hint: expect.stringContaining('上下文包') }
    });
    expect(h.manager.hasLiveSession(unsupported.id)).toBe(false);
    expect(h.store.getSession(unsupported.id)?.status).toBe('closed');
    expect(captures).toHaveLength(1);
  }, 30000);

  it('records load resume mode when session/resume fails and falls back to session/load', async () => {
    const captures: SessionReplayCapture[] = [];
    const h = await createHarness({
      mode: 'full_access',
      agentArgs: ['--profile', 'full', '--fail-resume'],
      onReplayCaptured: (input) => captures.push(input)
    });
    const imported = addImportedSession(h, { id: 'sess-resume-fallback' });
    const result = await h.manager.continueSession(imported.id);
    expect(result).toMatchObject({
      ready: true,
      method: 'load',
      historyReplayed: true
    });
    expect(result.session).toMatchObject({ status: 'idle', resumeMode: 'load' });
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      supportResume: false,
      collected: expect.any(Array)
    });
    expect(captures[0].collected.length).toBeGreaterThan(0);
  }, 30000);

  it('requires explicit authorization before continuing an imported session outside allowed roots', async () => {
    const { log, recorder } = createUsageLog(false);
    const captures: SessionReplayCapture[] = [];
    const h = await createHarness({
      usageRecorder: recorder,
      onReplayCaptured: (input) => captures.push(input)
    });
    addProfileAgent(h, 'agent-load-only', 'load-only');
    const outsideDir = path.join(h.tempRoot, 'outside-cwd');
    mkdirSync(outsideDir, { recursive: true });
    const outside = addImportedSession(h, {
      id: 'sess-continue-outside',
      agentId: 'agent-load-only',
      cwd: outsideDir
    });
    const blocked = await h.manager.continueSession(outside.id);
    expect(blocked).toMatchObject({
      ready: false,
      requiresAuthorization: true,
      method: null,
      historyReplayed: false,
      cwd: outsideDir
    });
    expect(h.manager.hasRunningAgents()).toBe(false);
    expect(h.store.getSession(outside.id)?.status).toBe('closed');
    expect(captures).toHaveLength(0);
    await expect(h.manager.sendMessage(outside.id, 'ping')).rejects.toMatchObject({
      code: 'CONFLICT',
      details: { hint: 'continue', requiresAuthorization: true }
    });
    expect(h.manager.hasRunningAgents()).toBe(false);
    expect(h.store.getSession(outside.id)?.status).toBe('closed');

    const allowed = await h.manager.continueSession(outside.id, true);
    expect(allowed).toMatchObject({
      ready: true,
      requiresAuthorization: false,
      method: 'load',
      historyReplayed: true,
      cwd: outsideDir
    });
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      outsideWorkspaceRoot: true,
      cwd: outsideDir,
      supportResume: false
    });
    expect(log.turns).toHaveLength(0);

    const missingCwd = addImportedSession(h, {
      id: 'sess-continue-missing-cwd',
      agentId: 'agent-load-only',
      cwd: path.join(h.tempRoot, 'not-created-yet')
    });
    await expect(h.manager.continueSession(missingCwd.id)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { field: 'cwd' }
    });
    const missingAcp = addImportedSession(h, {
      id: 'sess-continue-missing-acp',
      agentId: 'agent-load-only',
      acpSessionId: null
    });
    await expect(h.manager.continueSession(missingAcp.id)).rejects.toMatchObject({
      code: 'CONFLICT'
    });
  }, 30000);

  it('derives the initial session title from the first prompt for placeholder tasks, capped at 15 characters', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const placeholderTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '新会话 · 待补充', assigneeAgentId: h.agentId },
      { type: 'user' }
    );
    const prompt = '请帮我把登录页面的空白问题排查一下并补上回归测试用例';
    const session = await h.manager.startSession({ taskId: placeholderTask.id, agentId: h.agentId, prompt });
    expect(Array.from(session.title).length).toBeLessThanOrEqual(15);
    expect(session.title.endsWith('…')).toBe(true);
    await waitForTurn(h, session.id);
    expect(h.store.getSession(session.id)?.title).toBe(session.title);
  }, 30000);

  it('replaces placeholder task titles with the first message summary but preserves real task titles', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const placeholderTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '新会话 · 待补充', assigneeAgentId: h.agentId },
      { type: 'user' }
    );
    const pending = await h.manager.startSession({ taskId: placeholderTask.id });
    expect(pending.title).toBe('新会话 · 待补充');
    const active = await h.manager.sendMessage(pending.id, '请整理发布说明并列出主要变更');
    expect(active.title).toBe('整理发布说明并列出主要变更');
    await waitForTurn(h, pending.id);

    const namedTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '保留任务标题', assigneeAgentId: h.agentId },
      { type: 'user' }
    );
    const named = await h.manager.startSession({ taskId: namedTask.id, prompt: '这是一段新的提问内容' });
    expect(named.title).toBe('保留任务标题');
    await waitForTurn(h, named.id);

    const noPrompt = await h.manager.startSession({ taskId: h.taskId });
    expect(noPrompt.title).toBe('整理会议纪要');
  }, 30000);

  it('delivers image, text and binary attachments to ACP prompt blocks and records metadata', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const imageData = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    const imagePath = path.join(h.tempRoot, 'diagram.png');
    const placeholderTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '新会话 · 待补充', assigneeAgentId: h.agentId },
      { type: 'user' }
    );
    const attachments: SessionAttachmentInput[] = [
      {
        kind: 'image',
        name: 'diagram.png',
        mimeType: 'image/png',
        size: 4,
        data: imageData,
        path: imagePath
      },
      {
        kind: 'text',
        name: 'notes.txt',
        mimeType: 'text/plain',
        size: 13,
        text: '登录流程缺陷说明',
        path: path.join(h.tempRoot, 'notes.txt')
      }
    ];
    const session = await h.manager.startSession({
      taskId: placeholderTask.id,
      agentId: h.agentId,
      attachments
    });
    expect(session.title.startsWith('diagram.png')).toBe(true);
    const completed = await waitForTurn(h, session.id);
    expect(completed.payload).toMatchObject({ stopReason: 'end_turn' });
    const promptText = deltaText(h, session.id);
    expect(promptText).toContain(
      'mock-agent 已接收附件：image:image/png、resource:text/plain:text'
    );

    const userPayloads = payloadsOf<{
      role: string;
      text?: string;
      attachments?: Array<{ kind: string; name: string; mimeType: string; size: number }>;
    }>(h, session.id, 'message.completed').filter((payload) => payload.role === 'user');
    expect(userPayloads).toHaveLength(1);
    expect(userPayloads[0]).toMatchObject({
      role: 'user',
      text: '',
      attachments: [
        { kind: 'image', name: 'diagram.png', mimeType: 'image/png', size: 4 },
        { kind: 'text', name: 'notes.txt', mimeType: 'text/plain', size: 13 }
      ]
    });
  }, 30000);

  it('sends attachment-only follow-ups and derives placeholder titles from attachment names', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const placeholderTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '新会话 · 待补充', assigneeAgentId: h.agentId },
      { type: 'user' }
    );
    const pending = await h.manager.startSession({ taskId: placeholderTask.id });
    expect(pending.title).toBe('新会话 · 待补充');
    const active = await h.manager.sendMessage(pending.id, '', [
      {
        kind: 'image',
        name: 'screenshot.webp',
        mimeType: 'image/webp',
        size: 4,
        data: Buffer.from([1, 2, 3, 4]).toString('base64')
      }
    ]);
    expect(active.title).toBe('screenshot.webp');
    await waitForTurn(h, pending.id);
    expect(deltaText(h, pending.id)).toContain('mock-agent 已接收附件：image:image/webp');
  }, 30000);

  it('uses resource_link or text fallback for agents without prompt capabilities', async () => {
    const h = await createHarness({
      mode: 'full_access',
      agentArgs: ['--profile', 'unsupported']
    });
    const imageWithPath = await h.manager.startSession({
      taskId: h.taskId,
      prompt: '附件请查收',
      attachments: [
        {
          kind: 'image',
          name: 'diagram.png',
          mimeType: 'image/png',
          size: 4,
          data: Buffer.from([1, 2, 3, 4]).toString('base64'),
          path: path.join(h.tempRoot, 'diagram.png')
        }
      ]
    });
    await waitForTurn(h, imageWithPath.id);
    expect(deltaText(h, imageWithPath.id)).toContain(
      'mock-agent 已接收附件：resource_link:diagram.png:image/png'
    );

    const noPathTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '无路径附件', assigneeAgentId: h.agentId },
      { type: 'user' }
    );
    const noPath = await h.manager.startSession({
      taskId: noPathTask.id,
      prompt: '附件请查收',
      attachments: [
        {
          kind: 'binary',
          name: 'data.bin',
          mimeType: 'application/octet-stream',
          size: 4,
          data: Buffer.from([1, 2, 3, 4]).toString('base64')
        }
      ]
    });
    await waitForTurn(h, noPath.id);
    const fallbackText = deltaText(h, noPath.id);
    expect(fallbackText).toContain('data.bin');
    expect(fallbackText).toContain('未声明支持该类型的内嵌内容');
    expect(fallbackText).not.toContain('mock-agent 已接收附件');
  }, 30000);

  it('persists null cwd for recent tasks and validates custom workspace directories', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const recent = await h.manager.startSession({ taskId: h.taskId, cwd: null });
    expect(recent.cwd).toBeNull();
    expect(h.store.getSession(recent.id)?.cwd).toBeNull();

    const customCwd = path.join(h.tempRoot, 'custom-workspace');
    mkdirSync(customCwd, { recursive: true });
    const customTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '自定义工作区任务', assigneeAgentId: h.agentId },
      { type: 'user' }
    );
    const custom = await h.manager.startSession({ taskId: customTask.id, cwd: customCwd });
    expect(custom.cwd).toBe(path.resolve(customCwd));
    expect(h.store.getSession(custom.id)?.cwd).toBe(path.resolve(customCwd));

    const filePath = path.join(h.tempRoot, 'not-a-directory.txt');
    writeFileSync(filePath, 'x', 'utf8');
    const pendingTask = h.store.proactive.createTask(
      { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID, title: '无效目录任务', assigneeAgentId: h.agentId },
      { type: 'user' }
    );
    const before = h.store.sessions.size;
    await expect(
      h.manager.startSession({ taskId: pendingTask.id, cwd: 'relative-workspace' })
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', details: { field: 'cwd' } });
    await expect(
      h.manager.startSession({ taskId: pendingTask.id, cwd: path.join(h.tempRoot, 'missing-dir') })
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', details: { field: 'cwd' } });
    await expect(
      h.manager.startSession({ taskId: pendingTask.id, cwd: filePath })
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', details: { field: 'cwd' } });
    expect(h.store.sessions.size).toBe(before);
    expect(taskOf(h, pendingTask.id)?.status).toBe('todo');
  }, 30000);
});

describe('external agent collaboration', () => {
  interface DelegationRequestPayload {
    delegationId: string;
    fromAgentId: string;
    fromAgentName: string;
    toAgentId: string;
    toAgentName: string;
    task: string;
  }

  interface DelegationCompletedPayload {
    delegationId: string;
    fromAgentId?: string;
    fromAgentName?: string;
    toAgentId?: string;
    toAgentName?: string;
    status: 'completed' | 'failed' | 'cancelled';
    summary?: string | null;
  }

  it('delegates from Qoder CN to WorkBuddy, shares session context and returns the result', async () => {
    const h = await createHarness({ externalAgentPreflight: () => ({ ok: true }) });
    const promptLog = path.join(h.tempRoot, 'prompts.jsonl');
    addExternalMockAgent(h, 'external:qoder-cn', 'Qoder CN');
    addExternalMockAgent(h, 'external:workbuddy', 'WorkBuddy');
    addExternalMockAgent(h, 'external:doubao', '豆包');
    await withMockEnv({ MOCK_ACP_PROMPT_LOG: promptLog }, async () => {
      const { session } = await startExternalSession(h, 'external:qoder-cn', '协作整理需求');
      await h.manager.sendMessage(session.id, 'MOCK_DELEGATE @WorkBuddy 整理需求文档');
      await waitForSessionSettled(h, session.id, 3, 'first delegation turn');

      expect(payloadsOf<DelegationRequestPayload>(h, session.id, 'delegation.requested')).toEqual([
        expect.objectContaining({
          fromAgentId: 'external:qoder-cn',
          fromAgentName: 'Qoder CN',
          toAgentId: 'external:workbuddy',
          toAgentName: 'WorkBuddy',
          task: '整理需求文档'
        })
      ]);
      const firstCompleted = payloadsOf<DelegationCompletedPayload>(
        h,
        session.id,
        'delegation.completed'
      );
      expect(firstCompleted).toEqual([
        expect.objectContaining({
          status: 'completed',
          fromAgentId: 'external:qoder-cn',
          toAgentId: 'external:workbuddy'
        })
      ]);
      expect(firstCompleted[0]?.summary).toContain('整理需求文档');
      expect(firstCompleted[0]?.summary).toContain('mock-agent 已完成模拟处理');

      const deltas = payloadsOf<{
        role?: string;
        delta: string;
        agentId?: string;
        agentName?: string;
      }>(h, session.id, 'message.delta');
      const agentDeltas = deltas.filter((delta) => delta.role === 'agent');
      expect(agentDeltas.every((delta) => delta.agentId !== undefined)).toBe(true);
      const qoderText = agentDeltas
        .filter((delta) => delta.agentId === 'external:qoder-cn')
        .map((delta) => delta.delta)
        .join('');
      const workbuddyText = agentDeltas
        .filter((delta) => delta.agentId === 'external:workbuddy')
        .map((delta) => delta.delta)
        .join('');
      expect(qoderText).toContain('我将委派给 @WorkBuddy：\n@WorkBuddy 整理需求文档');
      expect(qoderText).toContain('【委派结果】');
      expect(qoderText).toContain('1. @WorkBuddy（已完成）：');
      expect(workbuddyText).toContain('mock agent 收到消息：【来自 @Qoder CN 的委派任务】\n整理需求文档');

      const participant = h.store.participants
        .get(session.id)
        ?.get('external:workbuddy');
      expect(participant?.acpSessionId).toMatch(/^mock-session-\d+$/);
      expect(h.registry.size()).toBe(2);
      expect(taskOf(h, session.taskId ?? undefined)?.status).toBe('waiting_acceptance');
      expect(h.notices).toContainEqual(
        expect.objectContaining({ kind: 'acceptance', sessionId: session.id })
      );

      const prompts = readPromptLog(promptLog);
      const qoderPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@Qoder CN')
      );
      const workbuddyPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@WorkBuddy')
      );
      expect(qoderPrompts).toHaveLength(2);
      expect(qoderPrompts[0]?.requestText).toBe('MOCK_DELEGATE @WorkBuddy 整理需求文档');
      expect(qoderPrompts[0]?.prompt).toContain('【CoTask 共享会话上下文】');
      expect(qoderPrompts[0]?.prompt).toContain('协作智能体：@测试智能体、@WorkBuddy、@豆包');
      expect(qoderPrompts[1]?.requestText).toContain('【委派结果】');
      expect(qoderPrompts[1]?.requestText).toContain(
        '1. @WorkBuddy（已完成）：mock agent 收到消息：【来自 @Qoder CN 的委派任务】'
      );
      expect(workbuddyPrompts).toHaveLength(1);
      expect(workbuddyPrompts[0]?.requestText).toContain(
        '【来自 @Qoder CN 的委派任务】\n整理需求文档'
      );
      expect(workbuddyPrompts[0]?.prompt).toContain('【CoTask 共享会话上下文】');
      expect(workbuddyPrompts[0]?.prompt).toContain('会话：协作整理需求');
      expect(workbuddyPrompts[0]?.prompt).toContain('任务：协作整理需求');
      expect(workbuddyPrompts[0]?.prompt).toContain(
        '用户：MOCK_DELEGATE @WorkBuddy 整理需求文档'
      );
      expect(workbuddyPrompts[0]?.prompt).toContain(
        '@Qoder CN：我将委派给 @WorkBuddy：\n@WorkBuddy 整理需求文档'
      );
      expect(workbuddyPrompts[0]?.sessionId).toBe(participant?.acpSessionId);

      await h.manager.sendMessage(session.id, 'MOCK_DELEGATE @WorkBuddy 补充文档');
      await waitForSessionSettled(h, session.id, 6, 'second delegation turn');
      expect(payloadsOf(h, session.id, 'delegation.requested')).toHaveLength(2);
      const completedAfter = payloadsOf<DelegationCompletedPayload>(
        h,
        session.id,
        'delegation.completed'
      );
      expect(completedAfter).toHaveLength(2);
      expect(completedAfter.every((entry) => entry.status === 'completed')).toBe(true);
      expect(h.registry.size()).toBe(2);
      const promptsAfter = readPromptLog(promptLog);
      const workbuddyPromptsAfter = promptsAfter.filter((entry) =>
        entry.prompt.includes('当前执行者：@WorkBuddy')
      );
      expect(workbuddyPromptsAfter).toHaveLength(2);
      expect(workbuddyPromptsAfter[1]?.sessionId).toBe(workbuddyPromptsAfter[0]?.sessionId);
      expect(workbuddyPromptsAfter[1]?.prompt).toContain('@WorkBuddy：mock agent 收到消息：');
      expect(workbuddyPromptsAfter[1]?.requestText).toContain(
        '【来自 @Qoder CN 的委派任务】\n补充文档'
      );
      expect(h.store.participants.get(session.id)?.size).toBe(1);
    });
  }, 45000);

  it('chains delegation across three external agents and feeds nested summaries back', async () => {
    const h = await createHarness({ externalAgentPreflight: () => ({ ok: true }) });
    const promptLog = path.join(h.tempRoot, 'prompts.jsonl');
    addExternalMockAgent(h, 'external:qoder-cn', 'Qoder CN');
    addExternalMockAgent(h, 'external:workbuddy', 'WorkBuddy');
    addExternalMockAgent(h, 'external:doubao', '豆包');
    await withMockEnv({ MOCK_ACP_PROMPT_LOG: promptLog }, async () => {
      const { session } = await startExternalSession(h, 'external:qoder-cn', '串联委派');
      await h.manager.sendMessage(
        session.id,
        'MOCK_DELEGATE @WorkBuddy MOCK_DELEGATE @豆包 汇总风险'
      );
      await waitForSessionSettled(h, session.id, 5, 'chained delegation turn');

      const requested = payloadsOf<DelegationRequestPayload>(
        h,
        session.id,
        'delegation.requested'
      );
      expect(requested).toEqual([
        expect.objectContaining({
          fromAgentId: 'external:qoder-cn',
          fromAgentName: 'Qoder CN',
          toAgentId: 'external:workbuddy',
          toAgentName: 'WorkBuddy',
          task: 'MOCK_DELEGATE @豆包 汇总风险'
        }),
        expect.objectContaining({
          fromAgentId: 'external:workbuddy',
          fromAgentName: 'WorkBuddy',
          toAgentId: 'external:doubao',
          toAgentName: '豆包',
          task: '汇总风险'
        })
      ]);
      const completed = payloadsOf<DelegationCompletedPayload>(
        h,
        session.id,
        'delegation.completed'
      );
      expect(completed).toHaveLength(2);
      expect(completed.map((entry) => entry.status)).toEqual(['completed', 'completed']);
      expect(completed.map((entry) => entry.toAgentId)).toEqual([
        'external:doubao',
        'external:workbuddy'
      ]);
      expect(completed[0]?.summary).toContain('汇总风险');
      expect(completed[1]?.summary).toContain('@豆包（已完成）');

      const participants = h.store.participants.get(session.id);
      expect([...(participants?.keys() ?? [])].sort()).toEqual([
        'external:doubao',
        'external:workbuddy'
      ]);
      expect(h.registry.size()).toBe(3);
      expect(h.store.getAgent('external:doubao')?.health).toBe('connected');

      const prompts = readPromptLog(promptLog);
      const qoderPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@Qoder CN')
      );
      const workbuddyPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@WorkBuddy')
      );
      const doubaoPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@豆包')
      );
      expect(qoderPrompts).toHaveLength(2);
      expect(qoderPrompts[1]?.requestText).toContain(
        '1. @WorkBuddy（已完成）：mock agent 收到消息：【委派结果】'
      );
      expect(qoderPrompts[1]?.requestText).toContain('@豆包（已完成）');
      expect(workbuddyPrompts).toHaveLength(2);
      expect(workbuddyPrompts[0]?.requestText).toContain(
        '【来自 @Qoder CN 的委派任务】\nMOCK_DELEGATE @豆包 汇总风险'
      );
      expect(workbuddyPrompts[1]?.requestText).toContain(
        '【委派结果】\n1. @豆包（已完成）：mock agent 收到消息：'
      );
      expect(doubaoPrompts).toHaveLength(1);
      expect(doubaoPrompts[0]?.requestText).toContain(
        '【来自 @WorkBuddy 的委派任务】\n汇总风险'
      );
      expect(doubaoPrompts[0]?.prompt).toContain('协作智能体：@测试智能体、@Qoder CN、@WorkBuddy');
      expect(doubaoPrompts[0]?.prompt).toContain('@Qoder CN：我将委派给 @WorkBuddy：');
      expect(doubaoPrompts[0]?.prompt).toContain('@WorkBuddy：我将委派给 @豆包：');

      const doubaoDeltas = payloadsOf<{ delta: string; agentId?: string }>(
        h,
        session.id,
        'message.delta'
      )
        .filter((delta) => delta.agentId === 'external:doubao')
        .map((delta) => delta.delta)
        .join('');
      expect(doubaoDeltas).toContain('mock agent 收到消息：【来自 @WorkBuddy 的委派任务】');
      expect(
        payloadsOf<{ agentId?: string }>(h, session.id, 'turn.completed').every(
          (payload) => payload.agentId !== undefined
        )
      ).toBe(true);
    });
  }, 45000);

  it('routes a leading @mention to another external agent and lets it delegate back to the primary', async () => {
    const h = await createHarness({ externalAgentPreflight: () => ({ ok: true }) });
    const promptLog = path.join(h.tempRoot, 'prompts.jsonl');
    addExternalMockAgent(h, 'external:qoder-cn', 'Qoder CN');
    addExternalMockAgent(h, 'external:workbuddy', 'WorkBuddy');
    await withMockEnv({ MOCK_ACP_PROMPT_LOG: promptLog }, async () => {
      const { session } = await startExternalSession(h, 'external:qoder-cn', '反向委派');
      await h.manager.sendMessage(
        session.id,
        '@WorkBuddy MOCK_DELEGATE "@Qoder CN" 审查方案'
      );
      await waitForSessionSettled(h, session.id, 3, 'leading mention delegation turn');

      const userEvent = payloadsOf<{ role: string; text: string }>(
        h,
        session.id,
        'message.completed'
      ).find((payload) => payload.role === 'user');
      expect(userEvent?.text).toBe('@WorkBuddy MOCK_DELEGATE "@Qoder CN" 审查方案');

      expect(payloadsOf<DelegationRequestPayload>(h, session.id, 'delegation.requested')).toEqual([
        expect.objectContaining({
          fromAgentId: 'external:workbuddy',
          fromAgentName: 'WorkBuddy',
          toAgentId: 'external:qoder-cn',
          toAgentName: 'Qoder CN',
          task: '审查方案'
        })
      ]);
      expect(
        payloadsOf<DelegationCompletedPayload>(h, session.id, 'delegation.completed')
      ).toEqual([expect.objectContaining({ status: 'completed' })]);
      const participant = h.store.participants
        .get(session.id)
        ?.get('external:workbuddy');
      expect(participant?.acpSessionId).toMatch(/^mock-session-\d+$/);
      expect(h.registry.size()).toBe(2);
      expect(h.store.getSession(session.id)?.status).toBe('idle');
      expect(taskOf(h, session.taskId ?? undefined)?.status).toBe('waiting_acceptance');

      const prompts = readPromptLog(promptLog);
      const workbuddyPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@WorkBuddy')
      );
      const qoderPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@Qoder CN')
      );
      expect(workbuddyPrompts).toHaveLength(2);
      expect(qoderPrompts).toHaveLength(1);
      expect(workbuddyPrompts[0]?.requestText).toBe(
        'MOCK_DELEGATE "@Qoder CN" 审查方案'
      );
      expect(workbuddyPrompts[0]?.prompt).toContain(
        '【当前请求】\nMOCK_DELEGATE "@Qoder CN" 审查方案'
      );
      expect(workbuddyPrompts[0]?.prompt).toContain('（暂无历史记录）');
      expect(qoderPrompts[0]?.requestText).toContain(
        '【来自 @WorkBuddy 的委派任务】\n审查方案'
      );
      expect(qoderPrompts[0]?.prompt).toContain('@WorkBuddy：我将委派给 @Qoder CN：');
      expect(workbuddyPrompts[1]?.requestText).toContain(
        '【委派结果】\n1. @Qoder CN（已完成）：mock agent 收到消息：'
      );

      const qoderDeltas = payloadsOf<{ delta: string; agentId?: string }>(
        h,
        session.id,
        'message.delta'
      )
        .filter((delta) => delta.agentId === 'external:qoder-cn')
        .map((delta) => delta.delta)
        .join('');
      expect(qoderDeltas).toContain('mock agent 收到消息：【来自 @WorkBuddy 的委派任务】');
      const workbuddyDeltas = payloadsOf<{ delta: string; agentId?: string }>(
        h,
        session.id,
        'message.delta'
      )
        .filter((delta) => delta.agentId === 'external:workbuddy')
        .map((delta) => delta.delta)
        .join('');
      expect(workbuddyDeltas).toContain('【委派结果】');
      expect(workbuddyDeltas).toContain('1. @Qoder CN（已完成）');
    });
  }, 45000);

  it('ignores self, ancestor-cycle and disabled-agent delegation directives', async () => {
    const h = await createHarness({ externalAgentPreflight: () => ({ ok: true }) });
    const promptLog = path.join(h.tempRoot, 'prompts.jsonl');
    addExternalMockAgent(h, 'external:qoder-cn', 'Qoder CN');
    addExternalMockAgent(h, 'external:workbuddy', 'WorkBuddy');
    addExternalMockAgent(h, 'external:doubao', '豆包', { enabled: false });
    await withMockEnv({ MOCK_ACP_PROMPT_LOG: promptLog }, async () => {
      const { session } = await startExternalSession(h, 'external:qoder-cn', '委派守卫');
      await h.manager.sendMessage(
        session.id,
        'MOCK_DELEGATE @WorkBuddy MOCK_DELEGATE @Qoder 反向指令'
      );
      await waitForSessionSettled(h, session.id, 3, 'cycle guard turn');
      expect(payloadsOf<DelegationRequestPayload>(h, session.id, 'delegation.requested')).toEqual([
        expect.objectContaining({
          fromAgentId: 'external:qoder-cn',
          toAgentId: 'external:workbuddy',
          task: 'MOCK_DELEGATE @Qoder 反向指令'
        })
      ]);
      expect(
        payloadsOf<DelegationCompletedPayload>(
          h,
          session.id,
          'delegation.completed'
        )
      ).toEqual([
        expect.objectContaining({
          status: 'completed',
          summary: expect.stringContaining('@Qoder 反向指令')
        })
      ]);

      await h.manager.sendMessage(session.id, 'MOCK_DELEGATE @Qoder 自己处理');
      await waitForSessionSettled(h, session.id, 4, 'self delegation turn');
      expect(payloadsOf(h, session.id, 'delegation.requested')).toHaveLength(1);

      await h.manager.sendMessage(session.id, 'MOCK_DELEGATE @豆包 忽略停用');
      await waitForSessionSettled(h, session.id, 5, 'disabled delegation turn');
      expect(payloadsOf(h, session.id, 'delegation.requested')).toHaveLength(1);
      expect(h.store.participants.get(session.id)?.has('external:doubao')).toBe(false);
      expect(h.registry.size()).toBe(2);
      expect(h.store.getSession(session.id)?.status).toBe('idle');
      expect(taskOf(h, session.taskId ?? undefined)?.status).toBe('waiting_acceptance');

      const prompts = readPromptLog(promptLog);
      const qoderPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@Qoder CN')
      );
      const workbuddyPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@WorkBuddy')
      );
      const doubaoPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@豆包')
      );
      expect(qoderPrompts).toHaveLength(4);
      expect(workbuddyPrompts).toHaveLength(1);
      expect(doubaoPrompts).toHaveLength(0);
      expect(qoderPrompts[1]?.requestText).toContain('@WorkBuddy（已完成）');
    });
  }, 45000);

  it('returns failed results for a crashed or refusing delegate without failing the session', async () => {
    const h = await createHarness({ externalAgentPreflight: () => ({ ok: true }) });
    const promptLog = path.join(h.tempRoot, 'prompts.jsonl');
    addExternalMockAgent(h, 'external:qoder-cn', 'Qoder CN');
    addExternalMockAgent(h, 'external:workbuddy', 'WorkBuddy');
    addExternalMockAgent(h, 'external:doubao', '豆包');
    await withMockEnv({ MOCK_ACP_PROMPT_LOG: promptLog }, async () => {
      const { session } = await startExternalSession(h, 'external:qoder-cn', '委派失败处理');
      await h.manager.sendMessage(session.id, 'MOCK_DELEGATE @WorkBuddy MOCK_CRASH');
      await waitForSessionSettled(h, session.id, 3, 'delegate crash turn');
      await h.manager.sendMessage(session.id, 'MOCK_DELEGATE @豆包 MOCK_REFUSE');
      await waitForSessionSettled(h, session.id, 6, 'delegate refusal turn');

      expect(payloadsOf<DelegationRequestPayload>(h, session.id, 'delegation.requested')).toEqual([
        expect.objectContaining({
          toAgentId: 'external:workbuddy',
          task: 'MOCK_CRASH'
        }),
        expect.objectContaining({
          toAgentId: 'external:doubao',
          task: 'MOCK_REFUSE'
        })
      ]);
      const completed = payloadsOf<DelegationCompletedPayload>(
        h,
        session.id,
        'delegation.completed'
      );
      expect(completed).toHaveLength(2);
      expect(completed[0]).toMatchObject({ status: 'failed' });
      expect(completed[0]?.summary).toContain('意外退出');
      expect(completed[1]).toMatchObject({ status: 'failed' });
      expect(completed[1]?.summary).toContain('拒绝');

      const turns = payloadsOf<{
        stopReason?: string;
        agentId?: string;
      }>(h, session.id, 'turn.completed');
      expect(
        turns.some(
          (turn) =>
            turn.agentId === 'external:workbuddy' && turn.stopReason === 'crashed'
        )
      ).toBe(true);
      expect(
        turns.some(
          (turn) => turn.agentId === 'external:doubao' && turn.stopReason === 'refusal'
        )
      ).toBe(true);
      expect(turns.some((turn) => turn.stopReason === 'end_turn')).toBe(true);
      expect(h.store.getSession(session.id)?.status).toBe('idle');
      expect(taskOf(h, session.taskId ?? undefined)?.status).toBe('waiting_acceptance');
      expect(
        h.notices.filter((notice) => notice.sessionId === session.id && notice.kind === 'error')
      ).toEqual([]);
      expect(h.store.getAgent('external:workbuddy')?.health).toBe('error');
      expect(h.store.getAgent('external:doubao')?.health).toBe('connected');
      expect(h.registry.size()).toBe(2);
      expect(h.store.participants.get(session.id)?.has('external:workbuddy')).toBe(true);
      expect(h.store.participants.get(session.id)?.has('external:doubao')).toBe(true);

      const prompts = readPromptLog(promptLog);
      const qoderPrompts = prompts.filter((entry) =>
        entry.prompt.includes('当前执行者：@Qoder CN')
      );
      expect(qoderPrompts).toHaveLength(4);
      expect(qoderPrompts[1]?.requestText).toContain('1. @WorkBuddy（失败）：');
      expect(qoderPrompts[1]?.requestText).toContain('意外退出');
      expect(qoderPrompts[3]?.requestText).toContain('1. @豆包（失败）：');
      expect(qoderPrompts[3]?.requestText).toContain('拒绝');
    });
  }, 45000);

  it('reports delegation startup failures while keeping the primary session productive', async () => {
    let failingPreflightAgentId: string | null = 'external:doubao';
    const h = await createHarness({
      externalAgentPreflight: (agent) =>
        agent.id === failingPreflightAgentId
          ? {
              ok: false,
              code: 'CONFLICT',
              message: '外部智能体未登录，请前往「设置 → 外部智能体」点击登录后重试'
            }
          : { ok: true }
    });
    const promptLog = path.join(h.tempRoot, 'prompts.jsonl');
    addExternalMockAgent(h, 'external:qoder-cn', 'Qoder CN');
    addExternalMockAgent(h, 'external:doubao', '豆包');
    addExternalMockAgent(h, 'external:workbuddy', 'WorkBuddy', {
      command: path.join(h.tempRoot, 'missing-workbuddy-cli.exe'),
      args: []
    });
    await withMockEnv({ MOCK_ACP_PROMPT_LOG: promptLog }, async () => {
      const { session } = await startExternalSession(h, 'external:qoder-cn', '委派启动失败');
      await h.manager.sendMessage(session.id, 'MOCK_DELEGATE @豆包 预检失败任务');
      await waitForSessionSettled(h, session.id, 2, 'preflight failure turn');
      expect(h.store.getAgent('external:doubao')?.health).toBe('error');
      expect(h.store.participants.get(session.id)?.has('external:doubao') ?? false).toBe(false);

      failingPreflightAgentId = null;
      await h.manager.sendMessage(session.id, 'MOCK_DELEGATE @WorkBuddy 启动失败任务');
      await waitForSessionSettled(h, session.id, 4, 'spawn failure turn');
      expect(h.store.getAgent('external:workbuddy')?.health).toBe('error');
      expect(h.store.participants.get(session.id)?.has('external:workbuddy') ?? false).toBe(false);

      const completed = payloadsOf<DelegationCompletedPayload>(
        h,
        session.id,
        'delegation.completed'
      );
      expect(completed).toHaveLength(2);
      expect(completed[0]).toMatchObject({ status: 'failed', toAgentId: 'external:doubao' });
      expect(completed[0]?.summary).toContain('委派启动失败：');
      expect(completed[0]?.summary).toContain('点击登录');
      expect(completed[1]).toMatchObject({ status: 'failed', toAgentId: 'external:workbuddy' });
      expect(completed[1]?.summary).toMatch(/^委派启动失败：/);
      expect(h.store.getAgent('external:qoder-cn')?.health).toBe('connected');
      expect(h.registry.size()).toBe(1);
      expect(h.store.getSession(session.id)?.status).toBe('idle');
      expect(taskOf(h, session.taskId ?? undefined)?.status).toBe('waiting_acceptance');

      const qoderPrompts = readPromptLog(promptLog).filter((entry) =>
        entry.prompt.includes('当前执行者：@Qoder CN')
      );
      expect(qoderPrompts).toHaveLength(4);
      expect(qoderPrompts[1]?.requestText).toContain('@豆包（失败）：委派启动失败：');
      expect(qoderPrompts[3]?.requestText).toContain('@WorkBuddy（失败）：委派启动失败：');
    });
  }, 45000);

  it('cancels a slow delegated turn gracefully and keeps the session usable', async () => {
    const h = await createHarness({ externalAgentPreflight: () => ({ ok: true }) });
    addExternalMockAgent(h, 'external:qoder-cn', 'Qoder CN');
    addExternalMockAgent(h, 'external:workbuddy', 'WorkBuddy');
    const { session } = await startExternalSession(h, 'external:qoder-cn', '取消委派');
    await h.manager.sendMessage(session.id, 'MOCK_DELEGATE @WorkBuddy slow 整理');
    await waitFor(
      () =>
        h.events.some(
          (event) =>
            event.sessionId === session.id &&
            event.type === 'thought.delta' &&
            (event.payload as { agentId?: string }).agentId === 'external:workbuddy'
        ),
      'delegate slow thought',
      15000
    );
    const cancelled = await h.manager.cancelSession(session.id);
    expect(cancelled.status).toBe('idle');
    const completed = payloadsOf<DelegationCompletedPayload>(
      h,
      session.id,
      'delegation.completed'
    );
    expect(completed).toEqual([expect.objectContaining({ status: 'cancelled' })]);
    const turns = payloadsOf<{ stopReason?: string; agentId?: string }>(
      h,
      session.id,
      'turn.completed'
    );
    expect(turns).toContainEqual(
      expect.objectContaining({
        agentId: 'external:workbuddy',
        stopReason: 'cancelled'
      })
    );
    expect(h.store.getSession(session.id)?.status).toBe('idle');
    expect(taskOf(h, session.taskId ?? undefined)?.status).toBe('in_progress');
    expect(h.store.getAgent('external:workbuddy')?.health).toBe('connected');
    expect(h.registry.size()).toBe(2);

    await h.manager.sendMessage(session.id, 'ping');
    await waitForSessionSettled(h, session.id, 3, 'follow-up ping after cancel');
    expect(h.store.getSession(session.id)?.status).toBe('idle');
    expect(taskOf(h, session.taskId ?? undefined)?.status).toBe('waiting_acceptance');
  }, 45000);

  it('rewrites a non-first user message in place and replaces later turns', async () => {
    const h = await createHarness({ mode: 'full_access' });
    const promptLog = path.join(h.tempRoot, 'prompts.jsonl');
    await withMockEnv({ MOCK_ACP_PROMPT_LOG: promptLog }, async () => {
      const session = await startSession(h, { prompt: '阿尔法' });
      await waitForSessionSettled(h, session.id, 1, 'first turn');
      await h.manager.sendMessage(session.id, '贝塔');
      await waitForSessionSettled(h, session.id, 2, 'second turn');
      await h.manager.sendMessage(session.id, '伽马');
      await waitForSessionSettled(h, session.id, 3, 'third turn');

      const resent = await h.manager.editResendMessage(session.id, {
        userMessageOrdinal: 1,
        text: '德尔塔'
      });
      expect(resent.status).toBe('active');
      await waitForSessionSettled(h, session.id, 4, 'rewritten turn');

      const visible = applySessionRewinds(h.store.eventsOf(session.id));
      const userTexts = visible
        .filter((event) => event.type === 'message.completed')
        .map((event) => event.payload as { role?: string; text?: string })
        .filter((payload) => payload.role === 'user')
        .map((payload) => payload.text);
      expect(userTexts).toEqual(['阿尔法', '德尔塔']);
      const agentTexts = visible
        .filter((event) => event.type === 'message.delta')
        .map((event) => event.payload as { role?: string; delta?: string })
        .filter((payload) => payload.role === 'agent')
        .map((payload) => payload.delta ?? '')
        .join('');
      expect(agentTexts).toContain('德尔塔');
      expect(agentTexts).not.toContain('贝塔');
      expect(agentTexts).not.toContain('伽马');
      expect(h.store.eventsOf(session.id).some((event) => event.type === 'session.rewound')).toBe(true);

      const rewrittenPrompt = readPromptLog(promptLog).find(
        (entry) => entry.requestText.trim() === '德尔塔'
      );
      expect(rewrittenPrompt?.prompt).toContain('# CoTask 会话上下文');
      expect(rewrittenPrompt?.prompt).toContain('[用户] 阿尔法');
      expect(rewrittenPrompt?.prompt).toContain('[助手]');
      expect(rewrittenPrompt?.prompt).not.toContain('贝塔');
      expect(rewrittenPrompt?.prompt).not.toContain('伽马');

      await expect(
        h.manager.editResendMessage(session.id, { userMessageOrdinal: 0, text: '改首条' })
      ).rejects.toMatchObject({ code: 'CONFLICT' });
    });
  }, 45000);
});
