import type {
  AgentDto,
  McpAuditRecord,
  McpToolName,
  ProjectDto,
  TaskDto,
  TaskStatus
} from '@cotast/core';
import type {
  ProactiveSession,
  ProactiveStore,
  ProactiveTaskCreateRecord,
  ProactiveTaskEvent,
  ProactiveTaskPatch
} from '../../src/main/services/collaboration/proactive';

export class FakeProactiveStore implements ProactiveStore {
  readonly agents = new Map<string, AgentDto>();
  readonly sessions = new Map<string, ProactiveSession>();
  readonly projects = new Map<string, ProjectDto>();
  readonly tasks = new Map<string, TaskDto>();
  readonly calls: McpAuditRecord[] = [];
  readonly taskEvents: Array<{ taskId: string; event: ProactiveTaskEvent }> = [];
  private counter = 0;
  private now: () => Date;

  constructor(now: () => Date = () => new Date('2026-12-25T10:00:00.000Z')) {
    this.now = now;
  }

  addAgent(agent: AgentDto): void {
    this.agents.set(agent.id, agent);
  }

  addSession(session: ProactiveSession): void {
    this.sessions.set(session.id, session);
  }

  addProject(project: ProjectDto): void {
    this.projects.set(project.id, project);
  }

  getAgent(agentId: string): AgentDto | null {
    return this.agents.get(agentId) ?? null;
  }

  getSession(sessionId: string): ProactiveSession | null {
    return this.sessions.get(sessionId) ?? null;
  }

  getTask(taskId: string, workspaceId: string): TaskDto | null {
    const task = this.tasks.get(taskId);
    return task && task.workspaceId === workspaceId ? task : null;
  }

  listTasks(workspaceId: string, filter: { status?: TaskStatus; limit?: number }): TaskDto[] {
    return [...this.tasks.values()]
      .filter((task) => task.workspaceId === workspaceId)
      .filter((task) => (filter.status ? task.status === filter.status : true))
      .slice(0, filter.limit ?? 100);
  }

  getProject(projectId: string, workspaceId: string): ProjectDto | null {
    const project = this.projects.get(projectId);
    return project && project.workspaceId === workspaceId ? project : null;
  }

  createTask(input: ProactiveTaskCreateRecord, actor: ProactiveTaskEvent['actor']): TaskDto {
    this.counter += 1;
    const iso = this.now().toISOString();
    const task: TaskDto = {
      id: `task-${this.counter}`,
      workspaceId: input.workspaceId,
      projectId: input.projectId ?? null,
      title: input.title,
      description: input.description ?? null,
      status: 'todo',
      blockReason: null,
      priority: input.priority ?? 'medium',
      dueAt: input.dueAt ?? null,
      assigneeAgentId: input.assigneeAgentId ?? null,
      sessionId: input.sessionId ?? null,
      sourceType: input.sourceType ?? 'manual',
      sourceRef: input.sourceRef ?? null,
      createdBy: input.createdBy ?? null,
      acceptanceCriteria: input.acceptanceCriteria ?? [],
      acceptanceMethod: null,
      sortOrder: this.counter,
      createdAt: iso,
      updatedAt: iso
    };
    this.tasks.set(task.id, task);
    this.taskEvents.push({ taskId: task.id, event: { actor, type: 'created', data: { title: task.title } } });
    return task;
  }

  updateTask(
    taskId: string,
    workspaceId: string,
    patch: ProactiveTaskPatch,
    event?: ProactiveTaskEvent
  ): TaskDto {
    const existing = this.getTask(taskId, workspaceId);
    if (!existing) throw new Error('task not found');
    const next: TaskDto = {
      ...existing,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.blockReason !== undefined ? { blockReason: patch.blockReason } : {}),
      ...(patch.acceptanceMethod !== undefined ? { acceptanceMethod: patch.acceptanceMethod } : {}),
      ...(patch.dueAt !== undefined ? { dueAt: patch.dueAt } : {}),
      updatedAt: this.now().toISOString()
    };
    this.tasks.set(taskId, next);
    if (event) this.taskEvents.push({ taskId, event });
    return next;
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
    this.counter += 1;
    const record: McpAuditRecord = {
      id: `aud-${this.counter}`,
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      agentName: this.agents.get(input.agentId)?.name ?? null,
      sessionId: input.sessionId ?? null,
      tool: input.tool,
      paramsSummary: input.paramsSummary,
      params: input.params,
      status: input.status,
      autoAllowed: input.autoAllowed,
      result: input.result ?? null,
      taskId: input.taskId ?? null,
      errorCode: input.errorCode ?? null,
      errorMessage: input.errorMessage ?? null,
      createdAt: this.now().toISOString(),
      decidedAt: input.decidedAt ?? null
    };
    this.calls.push(record);
    return record;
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
    const index = this.calls.findIndex((call) => call.id === id);
    if (index < 0) throw new Error('call not found');
    const existing = this.calls[index]!;
    const next: McpAuditRecord = {
      ...existing,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.result !== undefined ? { result: patch.result } : {}),
      ...(patch.taskId !== undefined ? { taskId: patch.taskId } : {}),
      ...(patch.errorCode !== undefined ? { errorCode: patch.errorCode } : {}),
      ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
      decidedAt: this.now().toISOString()
    };
    this.calls[index] = next;
    return next;
  }

  getCall(id: string): McpAuditRecord | null {
    return this.calls.find((call) => call.id === id) ?? null;
  }

  findCallByKey(sessionId: string, tool: McpToolName, idempotencyKey: string): McpAuditRecord | null {
    return (
      this.calls.find(
        (call) =>
          call.sessionId === sessionId &&
          call.tool === tool &&
          call.params['idempotency_key'] === idempotencyKey
      ) ?? null
    );
  }

  countProactiveSince(agentId: string, sinceIso: string): number {
    return this.calls.filter(
      (call) =>
        call.agentId === agentId &&
        (call.tool === 'task_create' || call.tool === 'todo_add') &&
        (call.status === 'auto_created' || call.status === 'confirmed') &&
        call.createdAt >= sinceIso
    ).length;
  }

  countSessionCallsSince(sessionId: string, sinceIso: string): number {
    return this.calls.filter((call) => call.sessionId === sessionId && call.createdAt >= sinceIso).length;
  }

  listCalls(workspaceId: string): McpAuditRecord[] {
    return this.calls.filter((call) => call.workspaceId === workspaceId).reverse();
  }
}

export function makeAgent(overrides: Partial<AgentDto> = {}): AgentDto {
  return {
    id: 'agent-1',
    workspaceId: 'ws-1',
    name: '测试智能体',
    avatarSeed: null,
    command: 'node',
    args: [],
    envRefs: [],
    capabilitiesSnapshot: null,
    health: 'stopped',
    enabled: true,
    permission: {
      mode: 'ask',
      canCreateTasks: false,
      allowedRoots: [],
      proactiveDailyLimit: 50
    },
    createdAt: '2026-12-25T00:00:00.000Z',
    updatedAt: '2026-12-25T00:00:00.000Z',
    ...overrides
  };
}
