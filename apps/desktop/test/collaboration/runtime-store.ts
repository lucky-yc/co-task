import { randomUUID } from 'node:crypto';
import {
  defaultSessionImportState,
  parseSessionEventInput,
  type AgentDto,
  type AgentHealthStatus,
  type SessionDto,
  type SessionEventEnvelope,
  type SessionEventInput,
  type TaskDto
} from '@cotask/core';
import type {
  CreateCollabSessionInput,
  SessionManagerStore,
  SessionParticipantRecord,
  SessionStatusPatch,
  SessionTaskPatch
} from '../../src/main/services/collaboration/session-manager';
import type { ProactiveTaskEvent } from '../../src/main/services/collaboration/proactive';
import { FakeProactiveStore } from './fake-store';

function parseSessionEffort(
  raw: Record<string, unknown> | null | undefined
): SessionDto['effort'] {
  const effort = raw?.['effort'];
  return effort === 'high' || effort === 'max' || effort === 'low' || effort === 'none'
    ? effort
    : null;
}

export class FakeRuntimeStore implements SessionManagerStore {
  readonly proactive: FakeProactiveStore;
  readonly sessions = new Map<string, SessionDto>();
  readonly events = new Map<string, SessionEventEnvelope[]>();
  readonly participants = new Map<string, Map<string, SessionParticipantRecord>>();
  private readonly now: () => Date;
  private sessionCounter = 0;

  constructor(now: () => Date = () => new Date('2026-12-25T10:00:00.000Z')) {
    this.now = now;
    this.proactive = new FakeProactiveStore(now);
  }

  getAgent(agentId: string): AgentDto | null {
    return this.proactive.getAgent(agentId);
  }

  listAgents(workspaceId: string): AgentDto[] {
    return [...this.proactive.agents.values()].filter((agent) => agent.workspaceId === workspaceId);
  }

  updateAgentRuntime(
    agentId: string,
    patch: { health?: AgentHealthStatus; capabilitiesSnapshot?: Record<string, unknown> | null }
  ): AgentDto {
    const existing = this.proactive.getAgent(agentId);
    if (!existing) throw new Error(`agent not found: ${agentId}`);
    const next: AgentDto = {
      ...existing,
      ...(patch.health !== undefined ? { health: patch.health } : {}),
      ...(patch.capabilitiesSnapshot !== undefined
        ? { capabilitiesSnapshot: patch.capabilitiesSnapshot }
        : {}),
      updatedAt: this.now().toISOString()
    };
    this.proactive.addAgent(next);
    return next;
  }

  getTask(taskId: string, workspaceId: string): TaskDto | null {
    return this.proactive.getTask(taskId, workspaceId);
  }

  updateTask(
    taskId: string,
    workspaceId: string,
    patch: SessionTaskPatch,
    event?: ProactiveTaskEvent
  ): TaskDto {
    const { sessionId, ...rest } = patch;
    const existing = this.getTask(taskId, workspaceId);
    if (!existing) throw new Error(`task not found: ${taskId}`);
    if (sessionId !== undefined) {
      const next: TaskDto = { ...existing, sessionId, updatedAt: this.now().toISOString() };
      this.proactive.tasks.set(taskId, next);
      if (event) this.proactive.taskEvents.push({ taskId, event });
    }
    if (Object.keys(rest).length === 0) {
      const current = this.getTask(taskId, workspaceId);
      if (!current) throw new Error(`task not found: ${taskId}`);
      return current;
    }
    return this.proactive.updateTask(taskId, workspaceId, rest, event);
  }

  createSession(input: CreateCollabSessionInput): SessionDto {
    this.sessionCounter += 1;
    const iso = this.now().toISOString();
    const session: SessionDto = {
      id: `sess-${this.sessionCounter}`,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      agentId: input.agentId,
      taskId: input.taskId,
      title: input.title,
      cwd: input.cwd,
      acpSessionId: null,
      origin: 'local',
      resumeMode: null,
      lastImportedAt: null,
      lastReplayAt: null,
      sourceUpdatedAt: null,
      importState: defaultSessionImportState(),
      status: input.status,
      permissionMode: input.permissionMode,
      model:
        typeof input.modelModeJson?.['model'] === 'string'
          ? input.modelModeJson['model']
          : null,
      effort: parseSessionEffort(input.modelModeJson),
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
      }
    };
    this.sessions.set(session.id, session);
    this.events.set(session.id, []);
    return session;
  }

  getSession(sessionId: string): SessionDto | null {
    return this.sessions.get(sessionId) ?? null;
  }

  updateSession(sessionId: string, patch: SessionStatusPatch): SessionDto {
    const existing = this.sessions.get(sessionId);
    if (!existing) throw new Error(`session not found: ${sessionId}`);
    const next: SessionDto = {
      ...existing,
      ...(patch.importStateJson !== undefined
        ? {
            importState: patch.importStateJson === null
              ? defaultSessionImportState()
              : {
                  truncated: patch.importStateJson['truncated'] === true,
                  truncatedLabel:
                    typeof patch.importStateJson['truncatedLabel'] === 'string'
                      ? patch.importStateJson['truncatedLabel']
                      : typeof patch.importStateJson['truncatedMarker'] === 'string'
                        ? patch.importStateJson['truncatedMarker']
                        : null,
                  readOnly: patch.importStateJson['readOnly'] === true,
                  outsideWorkspaceRoot: patch.importStateJson['outsideWorkspaceRoot'] === true,
                  requiresResumeAuthorization: patch.importStateJson['requiresResumeAuthorization'] === true,
                  historyNotReplayed: patch.importStateJson['historyNotReplayed'] === true,
                  warnings: Array.isArray(patch.importStateJson['warnings'])
                    ? patch.importStateJson['warnings'].filter((item): item is string => typeof item === 'string')
                    : [],
                  error: null
                }
          }
        : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.acpSessionId !== undefined ? { acpSessionId: patch.acpSessionId } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.permissionMode !== undefined ? { permissionMode: patch.permissionMode } : {}),
      ...(patch.modelModeJson !== undefined
        ? {
            model:
              typeof patch.modelModeJson?.['model'] === 'string'
                ? patch.modelModeJson['model']
                : null,
            effort: parseSessionEffort(patch.modelModeJson)
          }
        : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
      ...(patch.taskId !== undefined ? { taskId: patch.taskId } : {}),
      ...(patch.cwd !== undefined ? { cwd: patch.cwd } : {}),
      ...(patch.resumeMode !== undefined ? { resumeMode: patch.resumeMode } : {}),
      ...(patch.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: patch.sourceUpdatedAt } : {}),
      ...(patch.lastImportedAt !== undefined ? { lastImportedAt: patch.lastImportedAt } : {}),
      ...(patch.lastReplayAt !== undefined ? { lastReplayAt: patch.lastReplayAt } : {}),
      updatedAt: this.now().toISOString()
    };
    this.sessions.set(sessionId, next);
    return next;
  }

  listOpenSessions(workspaceId: string): SessionDto[] {
    return [...this.sessions.values()].filter(
      (session) =>
        session.workspaceId === workspaceId &&
        session.status !== 'error' &&
        session.status !== 'closed'
    );
  }

  appendEvents(sessionId: string, inputs: readonly SessionEventInput[]): SessionEventEnvelope[] {
    if (!this.sessions.has(sessionId)) throw new Error(`session not found: ${sessionId}`);
    const list = this.events.get(sessionId) ?? [];
    const envelopes: SessionEventEnvelope[] = [];
    for (const raw of inputs) {
      const input = parseSessionEventInput(raw);
      const envelope: SessionEventEnvelope = {
        sessionId,
        seq: list.length + 1,
        eventId: input.eventId ?? randomUUID(),
        origin: input.origin,
        type: input.type,
        payload: input.payload,
        schemaVersion: 1,
        createdAt: input.createdAt ?? this.now().toISOString()
      };
      list.push(envelope);
      envelopes.push(envelope);
    }
    this.events.set(sessionId, list);
    return envelopes;
  }

  eventsOf(sessionId: string): SessionEventEnvelope[] {
    return this.events.get(sessionId) ?? [];
  }

  listSessionEvents(sessionId: string): SessionEventEnvelope[] {
    return [...this.eventsOf(sessionId)];
  }

  listSessionParticipants(sessionId: string): SessionParticipantRecord[] {
    return [...(this.participants.get(sessionId)?.values() ?? [])];
  }

  saveSessionParticipant(sessionId: string, agentId: string, acpSessionId: string | null): void {
    if (!this.sessions.has(sessionId)) throw new Error(`session not found: ${sessionId}`);
    const map = this.participants.get(sessionId) ?? new Map<string, SessionParticipantRecord>();
    const iso = this.now().toISOString();
    const existing = map.get(agentId);
    map.set(agentId, {
      sessionId,
      agentId,
      acpSessionId: acpSessionId ?? existing?.acpSessionId ?? null,
      createdAt: existing?.createdAt ?? iso,
      updatedAt: iso
    });
    this.participants.set(sessionId, map);
  }
}
