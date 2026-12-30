import {
  defaultSessionImportState,
  sessionImportStateSchema,
  type AgentDto,
  type AgentHealthStatus,
  type AgentPermissionMode,
  type McpAuditRecord,
  type McpToolName,
  type ProjectDto,
  type SessionDto,
  type SessionEventEnvelope,
  type SessionEventInput,
  type SessionImportStateDto,
  type SessionResumeMode,
  type SessionStatus,
  type TaskDto,
  type TaskStatus
} from '@cotask/core';
import {
  createSession,
  deleteSessionRecord,
  getSession,
  listSessionsByWorkspace,
  updateSessionRecord,
  type SessionRecord
} from '../../db/repos/sessions';
import { appendSessionEvents, listSessionEvents } from '../../db/repos/session-events';
import {
  listSessionParticipants,
  saveSessionParticipant
} from '../../db/repos/session-participants';
import { getLatestSessionTokens } from '../../db/repos/usage';
import {
  buildImportedSessionProjection,
  readReplayEventPrefix
} from '../../db/session-import-projection';
import {
  createTaskRecord,
  getTaskRecord,
  listTaskRecords,
  updateTaskRecord
} from '../../db/repos/tasks';
import {
  getAgentDto,
  getProjectRecord,
  listAgentDtos,
  updateAgentRuntimeRecord
} from '../../db/repos/agents';
import {
  countProactiveCallsSince,
  findMcpCallBySessionToolKey,
  getMcpCall,
  insertMcpCall,
  listMcpCalls,
  listMcpCallsForSession,
  updateMcpCall
} from '../../db/repos/mcp';
import type { AppDatabase } from '../../db/database';
import type {
  ProactiveSession,
  ProactiveStore,
  ProactiveTaskCreateRecord,
  ProactiveTaskEvent,
  ProactiveTaskPatch
} from './proactive';
import type {
  CreateCollabSessionInput,
  SessionManagerStore,
  SessionParticipantRecord,
  SessionStatusPatch,
  SessionTaskPatch
} from './session-manager';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseImportState(raw: unknown): SessionImportStateDto {
  if (!isRecord(raw)) return defaultSessionImportState();
  const errorRaw = isRecord(raw['error']) ? raw['error'] : null;
  const error =
    errorRaw &&
    typeof errorRaw['code'] === 'string' &&
    typeof errorRaw['message'] === 'string'
      ? {
          code: errorRaw['code'],
          message: errorRaw['message'],
          hint: typeof errorRaw['hint'] === 'string' ? errorRaw['hint'] : null
        }
      : null;
  const candidate = {
    truncated: raw['truncated'] === true,
    truncatedLabel:
      typeof raw['truncatedLabel'] === 'string'
        ? raw['truncatedLabel']
        : typeof raw['truncatedMarker'] === 'string'
          ? raw['truncatedMarker']
          : null,
    readOnly: raw['readOnly'] === true,
    outsideWorkspaceRoot: raw['outsideWorkspaceRoot'] === true,
    requiresResumeAuthorization: raw['requiresResumeAuthorization'] === true,
    historyNotReplayed: raw['historyNotReplayed'] === true,
    warnings: Array.isArray(raw['warnings'])
      ? raw['warnings'].filter((item): item is string => typeof item === 'string')
      : [],
    error
  };
  const parsed = sessionImportStateSchema.safeParse(candidate);
  return parsed.success ? parsed.data : defaultSessionImportState();
}

function parseResumeMode(raw: string | null): SessionResumeMode | null {
  return raw === 'load' || raw === 'resume' ? raw : null;
}

function parseSessionModel(raw: Record<string, unknown> | null): string | null {
  const model = raw?.['model'];
  return typeof model === 'string' && model.trim().length > 0 ? model : null;
}

function parseSessionEffort(raw: Record<string, unknown> | null): 'high' | 'max' | 'low' | 'none' | null {
  const effort = raw?.['effort'];
  return effort === 'high' || effort === 'max' || effort === 'low' || effort === 'none' ? effort : null;
}

function toSessionDto(appDb: AppDatabase, row: SessionRecord): SessionDto {
  const events = listSessionEvents(appDb, row.id);
  const projection = buildImportedSessionProjection(row.id, events, readReplayEventPrefix(row.importStateJson));
  const usage = projection.sessionUsage;
  const tokens = getLatestSessionTokens(appDb, row.id);
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    agentId: row.agentId,
    taskId: row.taskId,
    title: row.title,
    cwd: row.cwd,
    acpSessionId: row.acpSessionId,
    origin: row.origin === 'acp_imported' ? 'acp_imported' : 'local',
    resumeMode: parseResumeMode(row.resumeMode),
    lastImportedAt: row.lastImportedAt,
    lastReplayAt: row.lastReplayAt,
    sourceUpdatedAt: row.sourceUpdatedAt,
    importState: parseImportState(row.importStateJson),
    status: row.status as SessionStatus,
    permissionMode: (row.permissionMode as AgentPermissionMode | null) ?? null,
    model: parseSessionModel(row.modelModeJson),
    effort: parseSessionEffort(row.modelModeJson),
    archived: row.archivedAt !== null,
    summary: row.summary,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    usage: {
      contextUsed: usage?.contextUsed ?? null,
      contextSize: usage?.contextSize ?? null,
      costAmount: usage?.costAmount ?? null,
      costCurrency: usage?.costCurrency ?? null,
      model: usage?.model ?? null,
      lastTurn: usage?.lastTurn ?? null,
      updatedAt: usage?.updatedAt && usage.updatedAt.length > 0 ? usage.updatedAt : null,
      tokens: tokens?.tokens ?? null,
      tokensModel: tokens?.model ?? null,
      tokensReportedAt: tokens?.reportedAt ?? null
    }
  };
}

/**
 * Database-backed adapter used by `SessionManager` for agents, tasks,
 * sessions and session events. Keeps SQLite access out of the runtime logic so
 * the manager can be unit-tested against fake stores.
 */
export class DbCollabStore implements SessionManagerStore {
  private readonly appDb: AppDatabase;

  constructor(appDb: AppDatabase) {
    this.appDb = appDb;
  }

  getAgent(agentId: string): AgentDto | null {
    return getAgentDto(this.appDb, agentId);
  }

  listAgents(workspaceId: string): AgentDto[] {
    return listAgentDtos(this.appDb, workspaceId);
  }

  updateAgentRuntime(
    agentId: string,
    patch: { health?: AgentHealthStatus; capabilitiesSnapshot?: Record<string, unknown> | null }
  ): AgentDto {
    return updateAgentRuntimeRecord(this.appDb, agentId, patch);
  }

  getTask(taskId: string, workspaceId: string): TaskDto | null {
    return getTaskRecord(this.appDb, taskId, workspaceId);
  }

  updateTask(
    taskId: string,
    workspaceId: string,
    patch: SessionTaskPatch,
    event?: ProactiveTaskEvent
  ): TaskDto {
    return updateTaskRecord(this.appDb, taskId, workspaceId, patch, event);
  }

  createSession(input: CreateCollabSessionInput): SessionDto {
    const row = createSession(this.appDb, {
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      agentId: input.agentId,
      taskId: input.taskId,
      title: input.title,
      cwd: input.cwd,
      status: input.status,
      permissionMode: input.permissionMode,
      modelModeJson: input.modelModeJson
    });
    return toSessionDto(this.appDb, row);
  }

  getSession(sessionId: string): SessionDto | null {
    const row = getSession(this.appDb, sessionId);
    return row ? toSessionDto(this.appDb, row) : null;
  }

  listSessions(workspaceId: string): SessionDto[] {
    return listSessionsByWorkspace(this.appDb, workspaceId).map((row) => toSessionDto(this.appDb, row));
  }

  updateSession(sessionId: string, patch: SessionStatusPatch): SessionDto {
    const { archived, ...rest } = patch;
    const row = updateSessionRecord(this.appDb, sessionId, {
      ...rest,
      ...(archived !== undefined ? { archivedAt: archived ? new Date().toISOString() : null } : {})
    });
    return toSessionDto(this.appDb, row);
  }

  deleteSession(sessionId: string): boolean {
    return deleteSessionRecord(this.appDb, sessionId);
  }

  listOpenSessions(workspaceId: string): SessionDto[] {
    const rows = listSessionsByWorkspace(this.appDb, workspaceId);
    const open: SessionDto[] = [];
    for (const row of rows) {
      if (row.status === 'error' || row.status === 'closed') continue;
      open.push(toSessionDto(this.appDb, row));
    }
    return open;
  }

  appendEvents(sessionId: string, inputs: readonly SessionEventInput[]): SessionEventEnvelope[] {
    return appendSessionEvents(this.appDb, sessionId, inputs);
  }

  listSessionEvents(sessionId: string): SessionEventEnvelope[] {
    return listSessionEvents(this.appDb, sessionId);
  }

  listSessionParticipants(sessionId: string): SessionParticipantRecord[] {
    return listSessionParticipants(this.appDb, sessionId).map((row) => ({
      sessionId: row.sessionId,
      agentId: row.agentId,
      acpSessionId: row.acpSessionId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt
    }));
  }

  saveSessionParticipant(sessionId: string, agentId: string, acpSessionId: string | null): void {
    saveSessionParticipant(this.appDb, sessionId, agentId, acpSessionId);
  }
}

/**
 * Database-backed adapter for `ProactiveService` (MCP tool calls, drafts,
 * task creation/update and audit records).
 */
export class DbProactiveStore implements ProactiveStore {
  private readonly appDb: AppDatabase;

  constructor(appDb: AppDatabase) {
    this.appDb = appDb;
  }

  getAgent(agentId: string): AgentDto | null {
    return getAgentDto(this.appDb, agentId);
  }

  getSession(sessionId: string): ProactiveSession | null {
    const row = getSession(this.appDb, sessionId);
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      taskId: row.taskId,
      projectId: row.projectId
    };
  }

  getTask(taskId: string, workspaceId: string): TaskDto | null {
    return getTaskRecord(this.appDb, taskId, workspaceId);
  }

  listTasks(workspaceId: string, filter: { status?: TaskStatus; limit?: number }): TaskDto[] {
    const tasks = listTaskRecords(this.appDb, workspaceId, {
      ...(filter.status ? { status: filter.status } : {})
    });
    return filter.limit !== undefined ? tasks.slice(0, filter.limit) : tasks;
  }

  getProject(projectId: string, workspaceId: string): ProjectDto | null {
    return getProjectRecord(this.appDb, projectId, workspaceId);
  }

  createTask(input: ProactiveTaskCreateRecord, actor: ProactiveTaskEvent['actor']): TaskDto {
    return createTaskRecord(this.appDb, input, actor);
  }

  updateTask(
    taskId: string,
    workspaceId: string,
    patch: ProactiveTaskPatch,
    event?: ProactiveTaskEvent
  ): TaskDto {
    return updateTaskRecord(this.appDb, taskId, workspaceId, patch, event);
  }

  insertCall(input: {
    workspaceId: string;
    agentId: string;
    sessionId?: string | null;
    tool: McpToolName;
    idempotencyKey?: string | null;
    params: Record<string, unknown>;
    paramsSummary: string;
    status: McpAuditRecord['status'];
    autoAllowed: boolean;
    result?: Record<string, unknown> | null;
    taskId?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    decidedAt?: string | null;
  }): McpAuditRecord {
    return insertMcpCall(this.appDb, input);
  }

  updateCall(
    id: string,
    patch: {
      status?: McpAuditRecord['status'];
      result?: Record<string, unknown> | null;
      taskId?: string | null;
      errorCode?: string | null;
      errorMessage?: string | null;
    }
  ): McpAuditRecord {
    return updateMcpCall(this.appDb, id, patch);
  }

  getCall(id: string): McpAuditRecord | null {
    return getMcpCall(this.appDb, id);
  }

  findCallByKey(sessionId: string, tool: McpToolName, idempotencyKey: string): McpAuditRecord | null {
    return findMcpCallBySessionToolKey(this.appDb, sessionId, tool, idempotencyKey);
  }

  countProactiveSince(agentId: string, sinceIso: string): number {
    return countProactiveCallsSince(this.appDb, agentId, sinceIso);
  }

  countSessionCallsSince(sessionId: string, sinceIso: string): number {
    return listMcpCallsForSession(this.appDb, sessionId).filter((record) => record.createdAt >= sinceIso).length;
  }

  listCalls(workspaceId: string): McpAuditRecord[] {
    return listMcpCalls(this.appDb, workspaceId, 200);
  }
}
