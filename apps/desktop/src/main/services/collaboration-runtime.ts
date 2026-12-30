import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  AppError,
  IPC_CHANNELS,
  applyTaskTransition,
  type AgentDto,
  type ExternalAgentLoginState,
  type ExternalAgentProviderId,
  type ExternalAgentRuntimeSettings,
  type McpAuditRecord,
  type ProjectDto,
  type SessionDto,
  type SessionEventEnvelope,
  type TaskDto,
  type TaskListFilter,
  type TaskSourceType,
  type WorkspaceChangeScope
} from '@cotask/core';
import {
  createAgentRecord,
  getAgentDto,
  listAgentDtos,
  listProjectDtos,
  updateAgentPermissionRecord
} from '../db/repos/agents';
import { parseAgentCommandLine } from './agents/command-line';
import { createSettingsRepo } from '../db/repos/settings';
import { insertUsageRecord } from '../db/repos/usage';
import { listSessionEvents } from '../db/repos/session-events';
import {
  createTaskRecord,
  deleteUnlinkedTaskRecord,
  getTaskRecord,
  listTaskEventRecords,
  listTaskRecords,
  updateTaskRecord
} from '../db/repos/tasks';
import { ensureCollaborationSeed } from '../db/seed';
import type { AppDatabase } from '../db/database';
import type { IpcHandlers } from '../ipc/router';
import { DbCollabStore, DbProactiveStore } from './collaboration/collab-store';
import { McpRpcServer, SessionTokenRegistry } from './collaboration/mcp-rpc';
import { ProactiveService } from './collaboration/proactive';
import { SessionManager } from './collaboration/session-manager';
import { SessionSyncService } from './collaboration/session-sync-service';
import { agentWorkspaceDirName } from './collaboration/agent-workspace';
import { ContextPackService, deriveContextPackTaskTitle } from './collaboration/context-pack';
import { listWorkspaceFiles } from './collaboration/files-service';
import { UsageService } from './usage/usage-service';
import { DraftService } from './drafts/draft-service';
import { readLlmConfigFromEnv } from './drafts/llm-client';
import { sessionNoticeToNotification, type NotificationInput } from './notifications/notification-service';
import { createPluginHostService } from './plugin-host-service';
import { createDbSecretStore, type SecretCipher } from './inbox/secret-store';
import { convertInboxItemToTask } from './inbox/convert';
import { ensureDefaultSources, InboxSourceService } from './inbox/sources-service';
import { loginZentaoWithPassword } from './inbox/zentao-auth';
import { ExternalAgentService } from './external-agents/service';
import { getExternalAgentRecord } from '../db/repos/external-agents';
import { preflightExternalAgent } from './external-agents/preflight';

export const MOCK_AGENT_ID = 'agent_mock';

const E2E_UPDATE_URL_ENV: Readonly<Record<ExternalAgentProviderId, string>> = {
  'qoder-cn': 'COTASK_QODERCN_UPDATE_URL',
  workbuddy: 'COTASK_WORKBUDDY_UPDATE_URL',
  doubao: 'COTASK_DOUBAO_UPDATE_URL'
};

function resolveE2eUpdateUrlOverrides(
  env: NodeJS.ProcessEnv
): Partial<Record<ExternalAgentProviderId, string>> {
  if (env['COTASK_E2E'] !== '1') return {};
  const urls: Partial<Record<ExternalAgentProviderId, string>> = {};
  for (const [providerId, envName] of Object.entries(E2E_UPDATE_URL_ENV) as Array<
    [ExternalAgentProviderId, string]
  >) {
    const raw = env[envName]?.trim();
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      if (
        parsed.protocol !== 'http:' ||
        parsed.username !== '' ||
        parsed.password !== '' ||
        !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname)
      ) {
        continue;
      }
      urls[providerId] = parsed.toString();
    } catch {
      // Ignore invalid local override URLs.
    }
  }
  return urls;
}

function resolveE2eWorkBuddyQuotaBaseUrl(
  env: NodeJS.ProcessEnv
): string | null | undefined {
  if (env['COTASK_E2E'] !== '1') return undefined;
  const raw = env['COTASK_WORKBUDDY_QUOTA_URL']?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol !== 'http:' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname)
    ) {
      return null;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export interface CollaborationRuntimeOptions {
  appDb: AppDatabase;
  dataDir: string;
  isPackaged: boolean;
  mainDir: string;
  smokeBridge?: { outPath: string };
  broadcastSessionEvent: (envelope: SessionEventEnvelope) => void;
  broadcastWorkspaceChanged: (scopes: WorkspaceChangeScope[]) => void;
  broadcastExternalAgentLoginEvent?: (state: ExternalAgentLoginState) => void;
  openExternalUrl?: (url: string) => Promise<void> | void;
  notify?: (input: NotificationInput) => void;
  secretCipher?: SecretCipher;
  log?: (message: string) => void;
}

export interface CollaborationRuntime {
  workspaceId: string;
  handlers: IpcHandlers;
  hasRunningAgents(): boolean;
  dispose(): Promise<void>;
}

function resolveUnpackagedPath(mainDir: string, relative: string): string {
  return resolve(mainDir, relative);
}

function writeBridgeSmokeProbe(outPath: string, payload: Record<string, unknown>): void {
  mkdirSync(dirname(outPath), { recursive: true });
  const tempPath = `${outPath}.${process.pid}.tmp`;
  try {
    writeFileSync(tempPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
    renameSync(tempPath, outPath);
  } finally {
    rmSync(tempPath, { force: true });
  }
}

export async function createCollaborationRuntime(
  options: CollaborationRuntimeOptions
): Promise<CollaborationRuntime> {
  const { appDb } = options;
  const log = options.log ?? ((message: string): void => console.warn(`[cotask] ${message}`));
  const ready = appDb.status === 'ready';

  const mockAgentPath = options.isPackaged
    ? null
    : resolveUnpackagedPath(options.mainDir, '../../../../tests/mock-acp-agent/src/index.js');
  let workspaceId = '';
  let projectId: string | null = null;
  if (ready) {
    const seed = ensureCollaborationSeed(appDb, {
      mockAgent:
        mockAgentPath && existsSync(mockAgentPath)
          ? {
              id: MOCK_AGENT_ID,
              name: '本地 Mock ACP 智能体',
              command: process.execPath,
              args: [mockAgentPath]
            }
          : null
    });
    workspaceId = seed.workspaceId;
    projectId = seed.projectId.length > 0 ? seed.projectId : null;
  }

  const bridgeCliPath = options.isPackaged
    ? join(process.resourcesPath, 'mcp-bridge', 'cli.mjs')
    : resolveUnpackagedPath(options.mainDir, '../../../../packages/mcp-bridge/dist/cli.js');
  const bridgeNodePath = options.isPackaged
    ? join(process.resourcesPath, 'mcp-bridge', process.platform === 'win32' ? 'node.exe' : 'node')
    : undefined;
  const bridgeMissing = !existsSync(bridgeCliPath) || (bridgeNodePath !== undefined && !existsSync(bridgeNodePath));
  if (bridgeMissing) {
    log(
      `MCP bridge runtime missing (cli=${bridgeCliPath}, node=${bridgeNodePath ?? 'electron'}); proactive tool calls will fail`
    );
  }

  const registry = new SessionTokenRegistry();
  const collabStore = new DbCollabStore(appDb);
  const proactiveStore = new DbProactiveStore(appDb);
  let manager: SessionManager | null = null;
  const notify = (input: NotificationInput): void => {
    try {
      options.notify?.(input);
    } catch (error) {
      log(`notification dispatch failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const proactive = new ProactiveService({
    store: proactiveStore,
    emitEvent: (sessionId, input) => manager?.appendExternalEvent(sessionId, input),
    onPendingConfirmation: (info) => {
      const label =
        info.tool === 'task_create'
          ? '智能体请求创建任务'
          : info.tool === 'todo_add'
            ? '智能体请求添加待办'
            : '智能体请求更新任务';
      notify({
        type: 'proactive',
        title: label,
        body: `待你确认：「${info.title}」`,
        targetRoute: '/agents'
      });
    }
  });
  const rpc = new McpRpcServer({
    registry,
    handler: (scope, call) => proactive.call(scope, call.tool, call.arguments),
    onLog: (message) => log(`mcp rpc: ${message}`)
  });
  const rpcUrl = await rpc.start();
  const workspaceRootForAgent = (agentId: string): string =>
    join(options.dataDir, 'agents', agentWorkspaceDirName(agentId));
  if (options.smokeBridge) {
    const outPath = options.smokeBridge.outPath;
    try {
      if (!ready || workspaceId.length === 0) {
        writeBridgeSmokeProbe(outPath, { ok: false, error: 'collaboration store unavailable' });
      } else {
        const smokeAgentId = 'agent_smoke_bridge';
        const smokeAgent =
          getAgentDto(appDb, smokeAgentId) ??
          createAgentRecord(appDb, {
            id: smokeAgentId,
            workspaceId,
            name: 'MCP Bridge Smoke Agent',
            command: 'node',
            args: []
          });
        const smokeTask = createTaskRecord(
          appDb,
          {
            workspaceId,
            title: 'MCP bridge loopback smoke',
            sourceType: 'manual',
            createdBy: { type: 'user' }
          },
          { type: 'user' }
        );
        const smokeWorkspaceRoot = workspaceRootForAgent(smokeAgent.id);
        mkdirSync(smokeWorkspaceRoot, { recursive: true });
        const smokeSession = collabStore.createSession({
          workspaceId,
          projectId: null,
          agentId: smokeAgent.id,
          taskId: smokeTask.id,
          title: 'MCP bridge loopback smoke',
          cwd: smokeWorkspaceRoot,
          status: 'idle',
          permissionMode: null
        });
        const sessionToken = SessionTokenRegistry.generateToken();
        registry.register(sessionToken, {
          sessionId: smokeSession.id,
          workspaceId,
          agentId: smokeAgent.id
        });
        writeBridgeSmokeProbe(outPath, {
          ok: true,
          rpcUrl,
          sessionToken,
          workspaceId,
          agentId: smokeAgent.id,
          sessionId: smokeSession.id
        });
      }
    } catch (error) {
      log(`bridge smoke probe failed: ${error instanceof Error ? error.message : String(error)}`);
      try {
        writeBridgeSmokeProbe(outPath, {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        });
      } catch {
        // probe failure is surfaced through the smoke timeout when the sentinel cannot be written
      }
    }
  }
  const usageService = new UsageService({ appDb, workspaceId, onLog: log });
  let sessionSyncService: SessionSyncService | null = null;
  let externalAgentRuntimeLookup:
    | ((providerId: ExternalAgentProviderId) => ExternalAgentRuntimeSettings | null)
    | null = null;
  const sessionManager = new SessionManager({
    store: collabStore,
    workspaceId,
    rpcUrl,
    bridgeCliPath,
    ...(bridgeNodePath ? { bridgeNodePath } : {}),
    registry,
    workspaceRootForAgent,
    ...(ready ? { usageRecorder: usageService } : {}),
    onReplayCaptured: (input) => sessionSyncService?.commitContinueReplay(input),
    onSessionEvent: (envelope) => options.broadcastSessionEvent(envelope),
    onWorkspaceChanged: (scopes) => options.broadcastWorkspaceChanged(scopes),
    onNotice: (notice) => notify(sessionNoticeToNotification(notice)),
    externalAgentPreflight: (agent) => {
      if (appDb.status !== 'ready' || !agent.id.startsWith('external:')) return { ok: true };
      return preflightExternalAgent(
        agent,
        getExternalAgentRecord(appDb, agent.id.slice('external:'.length))
      );
    },
    externalAgentRuntime: (agentId) => {
      if (!appDb.db || !agentId.startsWith('external:')) return null;
      return externalAgentRuntimeLookup?.(agentId.slice('external:'.length) as ExternalAgentProviderId) ?? null;
    },
    onLog: log
  });
  manager = sessionManager;
  sessionSyncService = new SessionSyncService({
    appDb,
    workspaceId,
    projectId,
    workspaceRootForAgent,
    getSessionDto: (sessionId) => {
      const session = collabStore.getSession(sessionId);
      return session && session.workspaceId === workspaceId ? session : null;
    },
    isSessionLive: (sessionId) => sessionManager.hasLiveSession(sessionId),
    isSessionRecovering: (sessionId) => sessionManager.isSessionRecovering(sessionId),
    releaseLiveSession: (sessionId) => {
      sessionManager.releaseLiveSession(sessionId);
    },
    onWorkspaceChanged: (scopes) => options.broadcastWorkspaceChanged(scopes),
    onLog: log
  });
  const activeSyncService = sessionSyncService;
  const contextPackService = new ContextPackService({ appDb, workspaceId });

  if (ready) {
    usageService.pruneExpired();
  }

  if (ready) {
    try {
      sessionManager.reconcileStaleSessions();
    } catch (error) {
      log(`reconcile stale sessions failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const broadcast = (scopes: WorkspaceChangeScope[]): void => {
    options.broadcastWorkspaceChanged(scopes);
  };

  const pluginHost = createPluginHostService({
    workerPath: join(options.mainDir, 'workers', 'plugin-host.js'),
    log: (message) => log(message)
  });
  const unavailableCipher: SecretCipher = {
    isEncryptionAvailable: async () => false,
    encryptString: async () => {
      throw new AppError('INTERNAL', '系统安全存储不可用，无法保存凭据');
    },
    decryptString: async () => {
      throw new Error('encryption unavailable');
    }
  };
  const secretStore = createDbSecretStore(appDb, options.secretCipher ?? unavailableCipher);
  const inboxService = new InboxSourceService({
    appDb,
    workspaceId,
    pluginHost,
    secretStore,
    broadcast,
    notify: (input) => notify(input),
    log
  });
  if (ready) {
    ensureDefaultSources(appDb, workspaceId, new Date());
    inboxService.startScheduler();
  }
  const externalAgentUpdateUrls = resolveE2eUpdateUrlOverrides(process.env);
  const workBuddyQuotaBaseUrl = resolveE2eWorkBuddyQuotaBaseUrl(process.env);
  const externalAgentService = new ExternalAgentService({
    appDb,
    workspaceId,
    probeAgent: (agentId) => sessionManager.probeAgent(agentId),
    broadcast,
    cacheDir: join(options.dataDir, 'cache', 'external-agents'),
    ...(options.broadcastExternalAgentLoginEvent
      ? { emitLoginEvent: options.broadcastExternalAgentLoginEvent }
      : {}),
    ...(Object.keys(externalAgentUpdateUrls).length > 0
      ? { latestVersionUrls: externalAgentUpdateUrls }
      : {}),
    ...(workBuddyQuotaBaseUrl !== undefined ? { workBuddyQuotaBaseUrl } : {}),
    ...(process.env['COTASK_LOG_LEVEL'] === 'silent' ? {} : { log })
  });
  externalAgentRuntimeLookup = (providerId) =>
    externalAgentService.getStoredRuntimeSettings(providerId);
  if (ready && process.env['COTASK_DISABLE_EXTERNAL_AGENTS_STARTUP'] !== '1') {
    externalAgentService.scheduleStartupTasks();
  }

  const requireTask = (taskId: string): TaskDto => {
    const task = getTaskRecord(appDb, taskId, workspaceId);
    if (!task) {
      throw new AppError('NOT_FOUND', '任务不存在');
    }
    return task;
  };

  const requireSession = (sessionId: string): SessionDto => {
    const session = collabStore.getSession(sessionId);
    if (!session || session.workspaceId !== workspaceId) {
      throw new AppError('NOT_FOUND', '会话不存在');
    }
    return session;
  };

  const deleteSessionsForTask = (taskId: string): void => {
    let linked: SessionDto[];
    try {
      linked = collabStore.listSessions(workspaceId).filter((session) => session.taskId === taskId);
    } catch (error) {
      log(`list linked sessions failed: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    for (const session of linked) {
      try {
        sessionManager.deleteSession(session.id);
      } catch (error) {
        log(`delete linked session failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };

  const listProjects = (): ProjectDto[] => listProjectDtos(appDb, workspaceId);

  const settingsRepo = createSettingsRepo(appDb);
  const draftService = new DraftService({
    workspaceId,
    llmConfig: readLlmConfigFromEnv(),
    getProjects: () => listProjects().map((project) => ({ id: project.id, name: project.name })),
    getAgents: () =>
      listAgentDtos(appDb, workspaceId).map((agent) => {
        const description = agent.capabilitiesSnapshot?.['description'];
        return {
          id: agent.id,
          name: agent.name,
          description: typeof description === 'string' ? description : null
        };
      }),
    getTask: (taskId) => getTaskRecord(appDb, taskId, workspaceId),
    createTask: (payload) =>
      createTaskRecord(
        appDb,
        {
          workspaceId,
          title: payload.draft.title,
          ...(payload.description !== null ? { description: payload.description } : {}),
          priority: payload.draft.priority,
          ...(payload.projectId !== null
            ? { projectId: payload.projectId }
            : projectId !== null
              ? { projectId }
              : {}),
          ...(payload.assigneeAgentId !== null ? { assigneeAgentId: payload.assigneeAgentId } : {}),
          ...(payload.draft.dueAt !== null ? { dueAt: payload.draft.dueAt } : {}),
          ...(payload.draft.acceptanceCriteria.length > 0
            ? { acceptanceCriteria: payload.draft.acceptanceCriteria }
            : {}),
          sourceType: payload.sourceType,
          sourceRef: payload.sourceRef,
          createdBy: payload.createdBy
        },
        { type: 'user' }
      ),
    getSetting: (key) => settingsRepo.get(key),
    setSetting: (key, value) => settingsRepo.set(key, value),
    recordUsage: (record) => {
      if (!ready || workspaceId.length === 0) return null;
      return insertUsageRecord(appDb, {
        workspaceId,
        source: 'app_llm',
        kind: 'llm_call',
        purpose: 'task_draft',
        provider: record.provider,
        model: record.model,
        inputTokens: record.inputTokens,
        outputTokens: record.outputTokens,
        totalTokens: record.totalTokens,
        costSource: 'none',
        durationMs: record.durationMs,
        stopReason: record.stopReason,
        status: record.status,
        rawJson: record.raw
      });
    }
  });

  const handlers: IpcHandlers = {
    [IPC_CHANNELS.tasksList]: (input) => {
      const filter: TaskListFilter = {};
      const source = input ?? {};
      if (source.status !== undefined) filter.status = source.status;
      if (source.projectId !== undefined) filter.projectId = source.projectId;
      if (source.assigneeAgentId !== undefined) filter.assigneeAgentId = source.assigneeAgentId;
      return { tasks: listTaskRecords(appDb, workspaceId, filter) };
    },
    [IPC_CHANNELS.tasksGet]: (input) => {
      const task = requireTask(input.taskId);
      return { task, events: listTaskEventRecords(appDb, task.id) };
    },
    [IPC_CHANNELS.tasksCreate]: (input) => {
      const task = createTaskRecord(
        appDb,
        {
          workspaceId,
          title: input.title,
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.projectId !== undefined
            ? { projectId: input.projectId }
            : projectId !== null
              ? { projectId }
              : {}),
          ...(input.assigneeAgentId !== undefined ? { assigneeAgentId: input.assigneeAgentId } : {}),
          ...(input.workspaceCwd !== undefined ? { workspaceCwd: input.workspaceCwd } : {}),
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.dueAt !== undefined ? { dueAt: input.dueAt } : {}),
          ...(input.acceptanceCriteria !== undefined
            ? { acceptanceCriteria: input.acceptanceCriteria }
            : {}),
          sourceType: (input.sourceType ?? 'manual') as TaskSourceType,
          ...(input.sourceRef !== undefined ? { sourceRef: input.sourceRef } : {}),
          ...(input.createdBy !== undefined ? { createdBy: input.createdBy } : {})
        },
        { type: 'user' }
      );
      broadcast(['tasks']);
      return { task };
    },
    [IPC_CHANNELS.tasksTransition]: (input) => {
      const task = requireTask(input.taskId);
      const result = applyTaskTransition(
        { status: task.status, blockReason: task.blockReason, acceptanceMethod: task.acceptanceMethod },
        input.action,
        {
          ...(input.blockReason !== undefined ? { blockReason: input.blockReason } : {}),
          ...(input.reason !== undefined ? { reason: input.reason } : {})
        }
      );
      const updated = updateTaskRecord(
        appDb,
        task.id,
        workspaceId,
        {
          status: result.status,
          blockReason: result.blockReason,
          acceptanceMethod: result.acceptanceMethod
        },
        {
          actor: { type: 'user' },
          type: 'transitioned',
          data: result.eventData
        }
      );
      if (result.status === 'done' && task.status !== 'done') {
        deleteSessionsForTask(task.id);
      }
      broadcast(['tasks']);
      return { task: updated };
    },
    [IPC_CHANNELS.tasksUpdate]: (input) => {
      const task = requireTask(input.taskId);
      if (input.assigneeAgentId !== undefined && input.assigneeAgentId !== null) {
        const agent = getAgentDto(appDb, input.assigneeAgentId);
        if (!agent || agent.workspaceId !== workspaceId) {
          throw new AppError('VALIDATION_FAILED', '智能体不存在或不属于当前工作区');
        }
      }
      if (input.projectId !== undefined && input.projectId !== null) {
        const project = listProjects().find((item) => item.id === input.projectId);
        if (!project) throw new AppError('VALIDATION_FAILED', '项目不存在或不属于当前工作区');
      }
      const updated = updateTaskRecord(
        appDb,
        task.id,
        workspaceId,
        {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.assigneeAgentId !== undefined ? { assigneeAgentId: input.assigneeAgentId } : {}),
          ...(input.workspaceCwd !== undefined ? { workspaceCwd: input.workspaceCwd } : {}),
          ...(input.model !== undefined ? { model: input.model } : {}),
          ...(input.dueAt !== undefined ? { dueAt: input.dueAt } : {})
        },
        { actor: { type: 'user' }, type: 'updated', data: { fields: Object.keys(input).filter((key) => key !== 'taskId') } }
      );
      broadcast(['tasks']);
      return { task: updated };
    },
    [IPC_CHANNELS.projectsList]: () => ({ projects: listProjects() }),
    [IPC_CHANNELS.agentsList]: () => ({ agents: listAgentDtos(appDb, workspaceId) }),
    [IPC_CHANNELS.agentsCreate]: (input) => {
      const existing = listAgentDtos(appDb, workspaceId);
      if (existing.length >= 50) {
        throw new AppError('VALIDATION_FAILED', '智能体数量已达上限');
      }
      const parsed = parseAgentCommandLine(input.command);
      const agent: AgentDto = createAgentRecord(appDb, {
        workspaceId,
        name: input.name,
        command: parsed.command,
        args: parsed.args
      });
      broadcast(['agents']);
      return { agent };
    },
    [IPC_CHANNELS.agentsUpdate]: (input) => {
      const existing = getAgentDto(appDb, input.agentId);
      if (!existing || existing.workspaceId !== workspaceId) {
        throw new AppError('NOT_FOUND', '智能体不存在');
      }
      const agent: AgentDto = updateAgentPermissionRecord(appDb, input);
      broadcast(['agents']);
      return { agent };
    },
    [IPC_CHANNELS.agentsProbe]: async (input) => ({ agent: await sessionManager.probeAgent(input.agentId) }),
    [IPC_CHANNELS.agentsModels]: (input) => sessionManager.listAgentModels(input.agentId),
    [IPC_CHANNELS.agentsCommands]: (input) => sessionManager.listAgentCommands(input.agentId),
    [IPC_CHANNELS.filesListWorkspace]: (input) => listWorkspaceFiles(input),
    [IPC_CHANNELS.externalAgentsList]: () => externalAgentService.list(),
    [IPC_CHANNELS.externalAgentsDetect]: async (input) => ({
      agent: await externalAgentService.detect(input.providerId, { force: true })
    }),
    [IPC_CHANNELS.externalAgentsCheckUpdates]: async (input) => ({
      agent: await externalAgentService.checkUpdates(input.providerId)
    }),
    [IPC_CHANNELS.externalAgentsSetEnabled]: async (input) => ({
      agent: await externalAgentService.setEnabled(input.providerId, input.enabled)
    }),
    [IPC_CHANNELS.externalAgentsSetExecutablePath]: async (input) => ({
      agent: await externalAgentService.setExecutablePath(input.providerId, input.executablePath)
    }),
    [IPC_CHANNELS.externalAgentsResetExecutablePath]: async (input) => ({
      agent: await externalAgentService.setExecutablePath(input.providerId, null)
    }),
    [IPC_CHANNELS.externalAgentsVerify]: async (input) => ({
      agent: await externalAgentService.verify(input.providerId)
    }),
    [IPC_CHANNELS.externalAgentsListModels]: (input) =>
      externalAgentService.listModels(input.providerId),
    [IPC_CHANNELS.externalAgentsGetQuotas]: () => externalAgentService.getQuotas(),
    [IPC_CHANNELS.externalAgentsGetRuntimeSettings]: (input) => ({
      settings: externalAgentService.getRuntimeSettings(input.providerId)
    }),
    [IPC_CHANNELS.externalAgentsSetRuntimeSettings]: (input) => ({
      settings: externalAgentService.setRuntimeSettings(input)
    }),
    [IPC_CHANNELS.externalAgentsCheckLogin]: async (input) => ({
      agent: await externalAgentService.checkLogin(input.providerId)
    }),
    [IPC_CHANNELS.externalAgentsStartLogin]: (input) =>
      externalAgentService.startLogin(input.providerId),
    [IPC_CHANNELS.externalAgentsCancelLogin]: (input) =>
      externalAgentService.cancelLogin(input.providerId),
    [IPC_CHANNELS.externalAgentsGetLoginState]: (input) => ({
      login: externalAgentService.getLoginState(input.providerId)
    }),
    [IPC_CHANNELS.externalAgentsLogout]: async (input) => ({
      agent: await externalAgentService.logout(input.providerId)
    }),
    [IPC_CHANNELS.externalAgentsOpenLoginUrl]: async (input) => {
      const url = externalAgentService.getActiveLoginUrl(input.providerId);
      if (!url) {
        throw new AppError('CONFLICT', '当前没有可打开的登录链接');
      }
      if (!options.openExternalUrl) {
        throw new AppError('INTERNAL', '当前环境无法打开浏览器');
      }
      await options.openExternalUrl(url);
      return { opened: true as const };
    },
    [IPC_CHANNELS.sessionsList]: () => ({ sessions: collabStore.listSessions(workspaceId) }),
    [IPC_CHANNELS.sessionsGet]: (input) => {
      const session = requireSession(input.sessionId);
      return { session, events: listSessionEvents(appDb, session.id) };
    },
    [IPC_CHANNELS.sessionsStart]: async (input) => ({ session: await sessionManager.startSession(input) }),
    [IPC_CHANNELS.sessionsUpdate]: async (input) => ({
      session: await sessionManager.updateSessionSettings(input.sessionId, {
        ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.effort !== undefined ? { effort: input.effort } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.archived !== undefined ? { archived: input.archived } : {})
      })
    }),
    [IPC_CHANNELS.sessionsDelete]: (input) => ({
      deleted: sessionManager.deleteSession(input.sessionId) as true
    }),
    [IPC_CHANNELS.sessionsSend]: async (input) => ({
      session: await sessionManager.sendMessage(input.sessionId, input.text, input.attachments)
    }),
    [IPC_CHANNELS.sessionsEditResend]: async (input) => ({
      session: await sessionManager.editResendMessage(input.sessionId, input)
    }),
    [IPC_CHANNELS.sessionsCancel]: async (input) => ({
      session: await sessionManager.cancelSession(input.sessionId)
    }),
    [IPC_CHANNELS.sessionsRecover]: async (input) => ({
      session: await sessionManager.recoverSession(input.sessionId)
    }),
    [IPC_CHANNELS.sessionsRespondPermission]: (input) => ({
      session: sessionManager.respondPermission(input.sessionId, input.requestId, input.decision)
    }),
    [IPC_CHANNELS.sessionsDiscover]: async (input) => activeSyncService.discoverSessions(input),
    [IPC_CHANNELS.sessionsImport]: async (input) => activeSyncService.importSelected(input),
    [IPC_CHANNELS.sessionsImportRuns]: (input) => activeSyncService.listImportRuns(input),
    [IPC_CHANNELS.sessionsCancelImport]: (input) => activeSyncService.cancelImport(input),
    [IPC_CHANNELS.sessionsRemoveImported]: (input) =>
      activeSyncService.removeImportedSession(input.sessionId),
    [IPC_CHANNELS.sessionsContinue]: async (input) =>
      sessionManager.continueSession(input.sessionId, input.authorizeCwd === true),
    [IPC_CHANNELS.sessionsManualImport]: async (input) => activeSyncService.manualImportSession(input),
    [IPC_CHANNELS.sessionsGenerateContextPack]: (input) => ({
      pack: contextPackService.generate(input)
    }),
    [IPC_CHANNELS.sessionsStartWithContextPack]: async (input) => {
      const agent = getAgentDto(appDb, input.agentId);
      if (!agent || agent.workspaceId !== workspaceId) {
        throw new AppError('NOT_FOUND', '智能体不存在');
      }
      if (!agent.enabled) {
        throw new AppError('CONFLICT', '智能体已停用');
      }
      const task = createTaskRecord(
        appDb,
        {
          workspaceId,
          ...(projectId !== null ? { projectId } : {}),
          title: input.title ?? deriveContextPackTaskTitle(input.text),
          description: input.description ?? input.text,
          status: 'todo',
          priority: 'medium',
          assigneeAgentId: input.agentId,
          sourceType: 'manual',
          sourceRef: { kind: 'context_pack' },
          createdBy: { type: 'user' }
        },
        { type: 'user' }
      );
      broadcast(['tasks']);
      try {
        const session = await sessionManager.startSession({
          taskId: task.id,
          agentId: input.agentId,
          prompt: input.text,
          ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
          ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.effort ? { effort: input.effort } : {})
        });
        return { session };
      } catch (error) {
        let removed: boolean;
        try {
          removed = deleteUnlinkedTaskRecord(appDb, task.id, workspaceId);
        } catch {
          removed = false;
        }
        if (removed) {
          broadcast(['tasks']);
        }
        throw error;
      }
    },
    [IPC_CHANNELS.proactiveList]: () => ({ records: proactive.listRecords(workspaceId) }),
    [IPC_CHANNELS.proactiveConfirm]: (input) => {
      const result: { record: McpAuditRecord; task: TaskDto | null } = proactive.confirm(input.auditId, workspaceId);
      if (result.task?.status === 'done') {
        deleteSessionsForTask(result.task.id);
      }
      broadcast(['proactive', 'tasks']);
      return result;
    },
    [IPC_CHANNELS.proactiveReject]: (input) => {
      const result = proactive.reject(input.auditId, workspaceId);
      broadcast(['proactive']);
      return result;
    },
    [IPC_CHANNELS.proactiveUndo]: (input) => {
      const result = proactive.undo(input.auditId, workspaceId);
      broadcast(['proactive', 'tasks']);
      return result;
    },
    [IPC_CHANNELS.sourcesList]: () => inboxService.listSources(),
    [IPC_CHANNELS.sourcesUpsert]: async (input) => inboxService.upsertSource(input),
    [IPC_CHANNELS.sourcesTest]: async (input) => inboxService.testSource(input.sourceId),
    [IPC_CHANNELS.sourcesZentaoLogin]: (input) => loginZentaoWithPassword(inboxService, input),
    [IPC_CHANNELS.sourcesSync]: async (input) => inboxService.syncSource(input.sourceId, input.mode),
    [IPC_CHANNELS.sourcesPause]: (input) => inboxService.pauseSource(input.sourceId),
    [IPC_CHANNELS.sourcesResume]: (input) => inboxService.resumeSource(input.sourceId),
    [IPC_CHANNELS.sourcesUpdateFieldMapping]: (input) =>
      inboxService.updateFieldMapping(input.sourceId, input.fieldMapping),
    [IPC_CHANNELS.inboxList]: (input) => inboxService.listItems(input),
    [IPC_CHANNELS.inboxConvert]: (input) => {
      const result = convertInboxItemToTask(
        { appDb, workspaceId, defaultProjectId: projectId, now: () => new Date() },
        input
      );
      const item = inboxService.getItemDto(input.itemId);
      if (result.created) {
        broadcast(['tasks', 'inbox']);
      }
      return { task: result.task, item, created: result.created };
    },
    [IPC_CHANNELS.inboxIgnore]: (input) => inboxService.ignoreItem(input.itemId),
    [IPC_CHANNELS.inboxRestore]: (input) => inboxService.restoreItem(input.itemId),
    [IPC_CHANNELS.draftParse]: async (input) => draftService.parse(input),
    [IPC_CHANNELS.draftCreateTask]: (input) => {
      const result = draftService.createTask(input);
      if (result.created) {
        broadcast(['tasks']);
      }
      return result;
    },
    [IPC_CHANNELS.llmGetStatus]: () => draftService.getStatus(),
    [IPC_CHANNELS.usageGetSummary]: (input) => usageService.getSummary(input),
    [IPC_CHANNELS.usageExportCsv]: (input) => usageService.exportCsv(input),
    [IPC_CHANNELS.usagePricesList]: () => usageService.listPrices(),
    [IPC_CHANNELS.usagePricesUpsert]: (input) => usageService.upsertPrice(input),
    [IPC_CHANNELS.usagePricesRemove]: (input) => usageService.removePrice(input.id),
    [IPC_CHANNELS.usagePricesAddSamples]: () => usageService.addSamplePrices(),
    [IPC_CHANNELS.usagePricesExport]: () => usageService.exportPrices(),
    [IPC_CHANNELS.usagePricesImport]: (input) => usageService.importPrices(input),
    [IPC_CHANNELS.usageClear]: (input) => {
      if (input.confirm !== true) {
        throw new AppError('VALIDATION_FAILED', '清空统计需要确认');
      }
      return usageService.clearUsage();
    },
    [IPC_CHANNELS.usageGetSettings]: () => ({ settings: usageService.getSettings() }),
    [IPC_CHANNELS.usageUpdateSettings]: (input) => usageService.updateSettings(input)
  };

  let disposed = false;
  return {
    workspaceId,
    handlers,
    hasRunningAgents: () => sessionManager.hasRunningAgents(),
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      externalAgentService.dispose();
      activeSyncService.dispose();
      inboxService.dispose();
      pluginHost.dispose();
      await sessionManager.shutdown();
      await rpc.close();
      if (options.smokeBridge) {
        try {
          rmSync(options.smokeBridge.outPath, { force: true });
        } catch {
          // probe cleanup is best-effort during quit
        }
      }
    }
  };
}
