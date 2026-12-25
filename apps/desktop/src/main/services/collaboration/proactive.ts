import {
  AppError,
  MCP_TOOL_INPUT_SCHEMAS,
  applyTaskTransition,
  type AgentDto,
  type McpAuditRecord,
  type McpAuditStatus,
  type McpToolName,
  type ProjectDto,
  type SessionEventInput,
  type TaskAction,
  type TaskDto,
  type TaskStatus
} from '@cotast/core';
import { redactRecord, summarizeParams } from './redact';

export class ToolCallError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ToolCallError';
    this.code = code;
  }
}

export interface ProactiveSession {
  id: string;
  workspaceId: string;
  agentId: string | null;
  taskId: string | null;
  projectId: string | null;
}

export interface ProactiveTaskCreateRecord {
  workspaceId: string;
  title: string;
  description?: string | null;
  priority?: 'low' | 'medium' | 'high';
  dueAt?: string | null;
  projectId?: string | null;
  assigneeAgentId?: string | null;
  sessionId?: string | null;
  sourceType?: 'manual' | 'nl' | 'inbox' | 'agent' | 'proactive';
  sourceRef?: Record<string, unknown> | null;
  createdBy?: Record<string, unknown> | null;
  acceptanceCriteria?: string[];
}

export interface ProactiveTaskPatch {
  title?: string;
  description?: string | null;
  status?: TaskStatus;
  blockReason?: 'permission' | 'question' | null;
  acceptanceMethod?: 'manual' | 'acceptance' | null;
  dueAt?: string | null;
}

export interface ProactiveTaskEvent {
  actor: { type: 'user' | 'agent' | 'system'; agentId?: string; sessionId?: string };
  type: string;
  data: Record<string, unknown>;
}

export interface ProactiveStore {
  getAgent(agentId: string): AgentDto | null;
  getSession(sessionId: string): ProactiveSession | null;
  getTask(taskId: string, workspaceId: string): TaskDto | null;
  listTasks(workspaceId: string, filter: { status?: TaskStatus; limit?: number }): TaskDto[];
  getProject(projectId: string, workspaceId: string): ProjectDto | null;
  createTask(input: ProactiveTaskCreateRecord, actor: ProactiveTaskEvent['actor']): TaskDto;
  updateTask(
    taskId: string,
    workspaceId: string,
    patch: ProactiveTaskPatch,
    event?: ProactiveTaskEvent
  ): TaskDto;
  insertCall(input: {
    workspaceId: string;
    agentId: string;
    sessionId?: string | null;
    tool: McpToolName;
    idempotencyKey?: string | null;
    params: Record<string, unknown>;
    paramsSummary: string;
    status: McpAuditStatus;
    autoAllowed: boolean;
    result?: Record<string, unknown> | null;
    taskId?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    decidedAt?: string | null;
  }): McpAuditRecord;
  updateCall(
    id: string,
    patch: {
      status?: McpAuditStatus;
      result?: Record<string, unknown> | null;
      taskId?: string | null;
      errorCode?: string | null;
      errorMessage?: string | null;
    }
  ): McpAuditRecord;
  getCall(id: string): McpAuditRecord | null;
  findCallByKey(sessionId: string, tool: McpToolName, idempotencyKey: string): McpAuditRecord | null;
  countProactiveSince(agentId: string, sinceIso: string): number;
  countSessionCallsSince(sessionId: string, sinceIso: string): number;
  listCalls(workspaceId: string): McpAuditRecord[];
}

export interface ToolScope {
  sessionId: string;
  workspaceId: string;
  agentId: string;
}

export interface ProactivePendingInfo {
  sessionId: string;
  auditId: string;
  tool: 'task_create' | 'task_update' | 'todo_add';
  title: string;
}

export interface ProactiveServiceOptions {
  store: ProactiveStore;
  emitEvent: (sessionId: string, input: SessionEventInput) => void;
  onPendingConfirmation?: (info: ProactivePendingInfo) => void;
  now?: () => Date;
  sessionCallsPerMinute?: number;
}

const TASK_STATUS_ACTIONS: Partial<Record<TaskStatus, TaskAction>> = {
  in_progress: 'start',
  waiting_acceptance: 'submit_acceptance',
  canceled: 'cancel'
};

function startOfLocalDayIso(now: Date): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
}

function definedPayload(record: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

export class ProactiveService {
  private readonly store: ProactiveStore;
  private readonly emitEvent: (sessionId: string, input: SessionEventInput) => void;
  private readonly onPendingConfirmation: ((info: ProactivePendingInfo) => void) | undefined;
  private readonly now: () => Date;
  private readonly sessionCallsPerMinute: number;

  constructor(options: ProactiveServiceOptions) {
    this.store = options.store;
    this.emitEvent = options.emitEvent;
    this.onPendingConfirmation = options.onPendingConfirmation;
    this.now = options.now ?? ((): Date => new Date());
    this.sessionCallsPerMinute = options.sessionCallsPerMinute ?? 60;
  }

  private emitProactive(
    sessionId: string | null,
    payload: {
      auditId: string;
      tool: 'task_create' | 'task_update' | 'todo_add';
      status:
        | 'auto_created'
        | 'updated'
        | 'pending_confirmation'
        | 'confirmed'
        | 'rejected'
        | 'undone'
        | 'denied'
        | 'error';
      title: string;
      description?: string | null;
      priority?: string | null;
      taskId?: string | null;
      autoAllowed?: boolean;
      errorCode?: string | null;
    }
  ): void {
    if (!sessionId) return;
    try {
      this.emitEvent(sessionId, {
        origin: 'acp_live',
        type: 'proactive.task',
        payload: definedPayload(payload)
      });
    } catch {
      // The session may already be gone; audit records remain authoritative.
    }
    if (payload.status === 'pending_confirmation' && this.onPendingConfirmation) {
      try {
        this.onPendingConfirmation({
          sessionId,
          auditId: payload.auditId,
          tool: payload.tool,
          title: payload.title
        });
      } catch {
        // Notification failure must not block MCP tool responses.
      }
    }
  }

  private recordError(
    scope: ToolScope,
    tool: McpToolName,
    params: Record<string, unknown>,
    code: string,
    message: string,
    titleHint?: string,
    errorCodeForEvent?: string
  ): ToolCallError {
    const redacted = redactRecord(params);
    const record = this.store.insertCall({
      workspaceId: scope.workspaceId,
      agentId: scope.agentId,
      sessionId: scope.sessionId,
      tool,
      idempotencyKey: typeof params['idempotency_key'] === 'string' ? (params['idempotency_key'] as string) : null,
      params: redacted,
      paramsSummary: summarizeParams(tool, params),
      status: 'error',
      autoAllowed: false,
      errorCode: code,
      errorMessage: message
    });
    if (tool === 'task_create' || tool === 'task_update' || tool === 'todo_add') {
      this.emitProactive(scope.sessionId, {
        auditId: record.id,
        tool,
        status: 'error',
        title: titleHint ?? tool,
        errorCode: errorCodeForEvent ?? code
      });
    }
    return new ToolCallError(code, message);
  }

  async call(scope: ToolScope, tool: McpToolName, rawArgs: Record<string, unknown>): Promise<unknown> {
    const now = this.now();
    if (this.sessionCallsPerMinute > 0) {
      const sinceIso = new Date(now.getTime() - 60_000).toISOString();
      if (this.store.countSessionCallsSince(scope.sessionId, sinceIso) >= this.sessionCallsPerMinute) {
        throw this.recordError(scope, tool, rawArgs, 'rate_limited', '每个会话每分钟工具调用次数已达上限');
      }
    }
    const parsed = MCP_TOOL_INPUT_SCHEMAS[tool].safeParse(rawArgs);
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((issue) => `${issue.path.map(String).join('.') || 'arguments'}: ${issue.message}`)
        .join('; ');
      throw this.recordError(scope, tool, rawArgs, 'invalid_arguments', `工具参数校验失败：${message}`);
    }
    const args = parsed.data as Record<string, unknown>;
    switch (tool) {
      case 'task_create':
        return this.handleTaskCreate(scope, args, now);
      case 'todo_add':
        return this.handleTodoAdd(scope, args, now);
      case 'task_update':
        return this.handleTaskUpdate(scope, args);
      case 'task_list':
        return this.handleTaskList(scope, args);
      case 'inbox_list':
        throw this.recordError(scope, tool, args, 'not_implemented', '收件箱工具将在收件箱阶段提供');
      case 'inbox_link_task':
        throw this.recordError(scope, tool, args, 'not_implemented', '收件箱工具将在收件箱阶段提供');
    }
  }

  private requireAgent(scope: ToolScope): AgentDto {
    const agent = this.store.getAgent(scope.agentId);
    if (!agent || agent.workspaceId !== scope.workspaceId) {
      throw new ToolCallError('not_found', '智能体不存在或不属于当前工作区');
    }
    return agent;
  }

  private checkIdempotency(
    scope: ToolScope,
    tool: 'task_create' | 'todo_add',
    args: Record<string, unknown>
  ): { key: string | null; existing: McpAuditRecord | null } {
    const key = typeof args['idempotency_key'] === 'string' ? (args['idempotency_key'] as string) : null;
    if (!key) return { key: null, existing: null };
    return { key, existing: this.store.findCallByKey(scope.sessionId, tool, key) };
  }

  private buildTaskCreateInput(
    scope: ToolScope,
    agent: AgentDto,
    args: Record<string, unknown>,
    extra: { title: string; session: ProactiveSession | null; auditId: string; tool: 'task_create' | 'todo_add' }
  ): ProactiveTaskCreateRecord {
    const projectIdInput = typeof args['project_id'] === 'string' ? args['project_id'] : null;
    let projectId: string | null;
    if (projectIdInput) {
      const project = this.store.getProject(projectIdInput, scope.workspaceId);
      if (!project) {
        throw new ToolCallError('invalid_arguments', 'project_id 不属于当前工作区');
      }
      projectId = project.id;
    } else {
      projectId = extra.session?.projectId ?? null;
    }
    const subtasks = Array.isArray(args['subtasks'])
      ? (args['subtasks'] as unknown[]).filter((item): item is string => typeof item === 'string')
      : [];
    const baseDescription = typeof args['description'] === 'string' ? args['description'] : null;
    const description =
      subtasks.length > 0
        ? `${baseDescription ? `${baseDescription}\n\n` : ''}子任务：\n${subtasks.map((item) => `- ${item}`).join('\n')}`
        : baseDescription;
    return {
      workspaceId: scope.workspaceId,
      title: extra.title,
      description,
      priority: typeof args['priority'] === 'string' ? (args['priority'] as 'low' | 'medium' | 'high') : 'medium',
      dueAt: typeof args['due_at'] === 'string' ? args['due_at'] : null,
      projectId,
      assigneeAgentId: agent.id,
      sessionId: extra.session?.id ?? null,
      sourceType: 'agent',
      sourceRef: { via: 'mcp', tool: extra.tool, agentId: agent.id, sessionId: scope.sessionId, auditId: extra.auditId },
      createdBy: { agentId: agent.id, sessionId: scope.sessionId, via: 'mcp' },
      acceptanceCriteria: Array.isArray(args['acceptance_criteria'])
        ? (args['acceptance_criteria'] as string[])
        : undefined
    };
  }

  private handleTaskCreate(scope: ToolScope, args: Record<string, unknown>, now: Date): unknown {
    const agent = this.requireAgent(scope);
    const title = String(args['title']);
    const { key, existing } = this.checkIdempotency(scope, 'task_create', args);
    if (existing) {
      return existing.result ?? {
        status: existing.status,
        auditId: existing.id,
        taskId: existing.taskId,
        idempotent: true
      };
    }
    const params = redactRecord(args);
    const summary = summarizeParams('task_create', args);
    const session = this.store.getSession(scope.sessionId);
    if (!agent.permission.canCreateTasks) {
      const record = this.store.insertCall({
        workspaceId: scope.workspaceId,
        agentId: agent.id,
        sessionId: scope.sessionId,
        tool: 'task_create',
        idempotencyKey: key,
        params,
        paramsSummary: summary,
        status: 'pending_confirmation',
        autoAllowed: false
      });
      this.store.updateCall(record.id, {
        result: { status: 'pending_confirmation', auditId: record.id, taskId: null }
      });
      this.emitProactive(scope.sessionId, {
        auditId: record.id,
        tool: 'task_create',
        status: 'pending_confirmation',
        title,
        description: typeof args['description'] === 'string' ? args['description'] : null,
        priority: typeof args['priority'] === 'string' ? args['priority'] : 'medium',
        autoAllowed: false
      });
      return { status: 'pending_confirmation', auditId: record.id, taskId: null };
    }
    if (!this.checkDailyCap(scope, agent, args, title, now)) {
      throw new ToolCallError('daily_limit_exceeded', '已达到每日主动创建上限');
    }
    try {
      const record = this.store.insertCall({
        workspaceId: scope.workspaceId,
        agentId: agent.id,
        sessionId: scope.sessionId,
        tool: 'task_create',
        idempotencyKey: key,
        params,
        paramsSummary: summary,
        status: 'auto_created',
        autoAllowed: true
      });
      const input = this.buildTaskCreateInput(scope, agent, args, {
        title,
        session,
        auditId: record.id,
        tool: 'task_create'
      });
      const task = this.store.createTask(input, { type: 'agent', agentId: agent.id, sessionId: scope.sessionId });
      const result = { status: 'auto_created', auditId: record.id, taskId: task.id };
      const updated = this.store.updateCall(record.id, { status: 'auto_created', taskId: task.id, result });
      this.emitProactive(scope.sessionId, {
        auditId: updated.id,
        tool: 'task_create',
        status: 'auto_created',
        title: task.title,
        description: task.description,
        priority: task.priority,
        taskId: task.id,
        autoAllowed: true
      });
      return result;
    } catch (error) {
      if (error instanceof ToolCallError) {
        throw this.recordError(scope, 'task_create', args, error.code, error.message, title);
      }
      throw error;
    }
  }

  private checkDailyCap(
    scope: ToolScope,
    agent: AgentDto,
    args: Record<string, unknown>,
    title: string,
    now: Date
  ): boolean {
    const limit = agent.permission.proactiveDailyLimit;
    const used = this.store.countProactiveSince(agent.id, startOfLocalDayIso(now));
    if (used < limit) return true;
    const message = `已达到每日主动创建上限（${limit}）`;
    const record = this.store.insertCall({
      workspaceId: scope.workspaceId,
      agentId: agent.id,
      sessionId: scope.sessionId,
      tool: 'task_create',
      idempotencyKey: typeof args['idempotency_key'] === 'string' ? (args['idempotency_key'] as string) : null,
      params: redactRecord(args),
      paramsSummary: summarizeParams('task_create', args),
      status: 'error',
      autoAllowed: false,
      errorCode: 'daily_limit_exceeded',
      errorMessage: message
    });
    this.emitProactive(scope.sessionId, {
      auditId: record.id,
      tool: 'task_create',
      status: 'error',
      title,
      errorCode: 'daily_limit_exceeded'
    });
    return false;
  }

  private handleTodoAdd(scope: ToolScope, args: Record<string, unknown>, now: Date): unknown {
    const agent = this.requireAgent(scope);
    const text = String(args['text']);
    const { key, existing } = this.checkIdempotency(scope, 'todo_add', args);
    if (existing) {
      return existing.result ?? { status: existing.status, auditId: existing.id, taskId: existing.taskId };
    }
    let linkedTaskId: string | null = null;
    if (typeof args['taskId'] === 'string') {
      const linked = this.store.getTask(args['taskId'], scope.workspaceId);
      if (!linked) {
        throw this.recordError(scope, 'todo_add', args, 'not_found', '关联的任务不存在', text);
      }
      linkedTaskId = linked.id;
    }
    const params = redactRecord(args);
    const summary = summarizeParams('todo_add', args);
    if (!agent.permission.canCreateTasks) {
      const record = this.store.insertCall({
        workspaceId: scope.workspaceId,
        agentId: agent.id,
        sessionId: scope.sessionId,
        tool: 'todo_add',
        idempotencyKey: key,
        params,
        paramsSummary: summary,
        status: 'pending_confirmation',
        autoAllowed: false
      });
      this.store.updateCall(record.id, {
        result: { status: 'pending_confirmation', auditId: record.id, taskId: null }
      });
      this.emitProactive(scope.sessionId, {
        auditId: record.id,
        tool: 'todo_add',
        status: 'pending_confirmation',
        title: text,
        priority: 'low',
        autoAllowed: false
      });
      return { status: 'pending_confirmation', auditId: record.id, taskId: null };
    }
    if (!this.checkDailyCap(scope, agent, args, text, now)) {
      throw new ToolCallError('daily_limit_exceeded', '已达到每日主动创建上限');
    }
    const record = this.store.insertCall({
      workspaceId: scope.workspaceId,
      agentId: agent.id,
      sessionId: scope.sessionId,
      tool: 'todo_add',
      idempotencyKey: key,
      params,
      paramsSummary: summary,
      status: 'auto_created',
      autoAllowed: true
    });
    const task = this.store.createTask(
      {
        workspaceId: scope.workspaceId,
        title: text,
        description: null,
        priority: 'low',
        dueAt: null,
        projectId: linkedTaskId ? null : null,
        assigneeAgentId: agent.id,
        sessionId: scope.sessionId,
        sourceType: 'agent',
        sourceRef: { via: 'mcp', tool: 'todo_add', linkedTaskId, agentId: agent.id, sessionId: scope.sessionId, auditId: record.id },
        createdBy: { agentId: agent.id, sessionId: scope.sessionId, via: 'mcp' }
      },
      { type: 'agent', agentId: agent.id, sessionId: scope.sessionId }
    );
    const result = { status: 'auto_created', auditId: record.id, taskId: task.id };
    const updated = this.store.updateCall(record.id, { status: 'auto_created', taskId: task.id, result });
    this.emitProactive(scope.sessionId, {
      auditId: updated.id,
      tool: 'todo_add',
      status: 'auto_created',
      title: text,
      priority: 'low',
      taskId: task.id,
      autoAllowed: true
    });
    return result;
  }

  private handleTaskList(scope: ToolScope, args: Record<string, unknown>): unknown {
    const status = typeof args['status'] === 'string' ? (args['status'] as TaskStatus) : undefined;
    const limit = typeof args['limit'] === 'number' ? args['limit'] : 20;
    const tasks = this.store.listTasks(scope.workspaceId, { ...(status ? { status } : {}), limit });
    const record = this.store.insertCall({
      workspaceId: scope.workspaceId,
      agentId: scope.agentId,
      sessionId: scope.sessionId,
      tool: 'task_list',
      params: redactRecord(args),
      paramsSummary: summarizeParams('task_list', args),
      status: 'auto_created',
      autoAllowed: true,
      result: { count: tasks.length }
    });
    return {
      auditId: record.id,
      tasks: tasks.map((task) => ({
        id: task.id,
        projectId: task.projectId,
        title: task.title,
        description: task.description,
        status: task.status,
        priority: task.priority,
        dueAt: task.dueAt,
        assigneeAgentId: task.assigneeAgentId
      }))
    };
  }

  private handleTaskUpdate(scope: ToolScope, args: Record<string, unknown>): unknown {
    const agent = this.requireAgent(scope);
    const taskId = String(args['taskId']);
    const task = this.store.getTask(taskId, scope.workspaceId);
    if (!task) {
      throw this.recordError(scope, 'task_update', args, 'not_found', '任务不存在', taskId);
    }
    const createdByAgentId =
      task.createdBy && typeof task.createdBy === 'object' && typeof (task.createdBy as Record<string, unknown>)['agentId'] === 'string'
        ? ((task.createdBy as Record<string, unknown>)['agentId'] as string)
        : null;
    if (task.assigneeAgentId !== agent.id && createdByAgentId !== agent.id) {
      const record = this.store.insertCall({
        workspaceId: scope.workspaceId,
        agentId: agent.id,
        sessionId: scope.sessionId,
        tool: 'task_update',
        params: redactRecord(args),
        paramsSummary: summarizeParams('task_update', args),
        status: 'denied',
        autoAllowed: false,
        taskId: task.id,
        errorCode: 'forbidden',
        errorMessage: '智能体只能更新自己创建或被指派的任务'
      });
      this.emitProactive(scope.sessionId, {
        auditId: record.id,
        tool: 'task_update',
        status: 'denied',
        title: task.title,
        taskId: task.id,
        errorCode: 'forbidden'
      });
      throw new ToolCallError('forbidden', '智能体只能更新自己创建或被指派的任务');
    }
    const hasTitle = typeof args['title'] === 'string';
    const hasDue = typeof args['due_at'] === 'string';
    const params = redactRecord(args);
    const summary = summarizeParams('task_update', args);
    if (hasTitle || hasDue) {
      const record = this.store.insertCall({
        workspaceId: scope.workspaceId,
        agentId: agent.id,
        sessionId: scope.sessionId,
        tool: 'task_update',
        params,
        paramsSummary: summary,
        status: 'pending_confirmation',
        autoAllowed: false,
        taskId: task.id
      });
      this.store.updateCall(record.id, {
        result: { status: 'pending_confirmation', auditId: record.id, taskId: task.id }
      });
      this.emitProactive(scope.sessionId, {
        auditId: record.id,
        tool: 'task_update',
        status: 'pending_confirmation',
        title: hasTitle ? String(args['title']) : task.title,
        taskId: task.id,
        autoAllowed: false
      });
      return { status: 'pending_confirmation', auditId: record.id, taskId: task.id };
    }
    const record = this.store.insertCall({
      workspaceId: scope.workspaceId,
      agentId: agent.id,
      sessionId: scope.sessionId,
      tool: 'task_update',
      params,
      paramsSummary: summary,
      status: 'updated',
      autoAllowed: true,
      taskId: task.id
    });
    try {
      const patch: ProactiveTaskPatch = {};
      let transitionEvent: ProactiveTaskEvent | undefined;
      if (typeof args['description'] === 'string') {
        patch.description = args['description'];
      }
      if (typeof args['status'] === 'string') {
        const target = args['status'] as TaskStatus;
        if (target !== task.status) {
          const action = this.actionForStatus(task, target);
          const transition = applyTaskTransition(
            {
              status: task.status,
              blockReason: task.blockReason,
              acceptanceMethod: task.acceptanceMethod
            },
            action,
            action === 'block' ? { blockReason: 'question' } : {}
          );
          patch.status = transition.status;
          patch.blockReason = transition.blockReason;
          patch.acceptanceMethod = transition.acceptanceMethod;
          transitionEvent = {
            actor: { type: 'agent', agentId: agent.id, sessionId: scope.sessionId },
            type: 'transitioned',
            data: transition.eventData
          };
        }
      }
      if (Object.keys(patch).length === 0) {
        throw new ToolCallError('invalid_arguments', '没有可应用的更新');
      }
      const event =
        transitionEvent ??
        {
          actor: { type: 'agent', agentId: agent.id, sessionId: scope.sessionId },
          type: 'updated',
          data: { fields: Object.keys(patch), via: 'mcp' }
        };
      const updatedTask = this.store.updateTask(task.id, scope.workspaceId, patch, event);
      const result = { status: 'updated', auditId: record.id, taskId: updatedTask.id };
      this.store.updateCall(record.id, { status: 'updated', taskId: updatedTask.id, result });
      this.emitProactive(scope.sessionId, {
        auditId: record.id,
        tool: 'task_update',
        status: 'updated',
        title: updatedTask.title,
        taskId: updatedTask.id,
        autoAllowed: true
      });
      return result;
    } catch (error) {
      if (error instanceof ToolCallError) {
        this.store.updateCall(record.id, {
          status: 'error',
          errorCode: error.code,
          errorMessage: error.message
        });
        this.emitProactive(scope.sessionId, {
          auditId: record.id,
          tool: 'task_update',
          status: 'error',
          title: task.title,
          taskId: task.id,
          errorCode: error.code
        });
        throw error;
      }
      if (error instanceof AppError) {
        this.store.updateCall(record.id, {
          status: 'error',
          errorCode: error.code.toLowerCase(),
          errorMessage: error.message
        });
        this.emitProactive(scope.sessionId, {
          auditId: record.id,
          tool: 'task_update',
          status: 'error',
          title: task.title,
          taskId: task.id,
          errorCode: error.code.toLowerCase()
        });
        throw new ToolCallError(error.code.toLowerCase(), error.message);
      }
      throw error;
    }
  }

  private actionForStatus(task: TaskDto, target: TaskStatus): TaskAction {
    if (target === 'waiting_user') return 'block';
    if (target === 'done') {
      return task.status === 'waiting_acceptance' ? 'accept' : 'complete_manually';
    }
    if (target === 'in_progress' && task.status === 'waiting_user') return 'unblock';
    const action = TASK_STATUS_ACTIONS[target];
    if (!action) {
      throw new ToolCallError('conflict', `不支持将任务更新为 ${target}`);
    }
    return action;
  }

  confirm(auditId: string, workspaceId: string): { record: McpAuditRecord; task: TaskDto | null } {
    const record = this.requireCall(auditId, workspaceId);
    if (record.status !== 'pending_confirmation') {
      throw new AppError('CONFLICT', '该草稿已处理，无法再次确认');
    }
    const agent = this.store.getAgent(record.agentId);
    if (!agent || agent.workspaceId !== workspaceId) {
      throw new AppError('NOT_FOUND', '草稿对应的智能体不存在');
    }
    const scope: ToolScope = {
      sessionId: record.sessionId ?? '',
      workspaceId,
      agentId: record.agentId
    };
    const params = record.params;
    const task = this.applyConfirmedDraft(record, agent, params, scope, workspaceId);
    const result = { status: 'confirmed', auditId: record.id, taskId: task?.id ?? null };
    const updated = this.store.updateCall(record.id, {
      status: 'confirmed',
      taskId: task?.id ?? null,
      result
    });
    if (record.tool === 'task_create' || record.tool === 'todo_add' || record.tool === 'task_update') {
      this.emitProactive(record.sessionId, {
        auditId: updated.id,
        tool: record.tool,
        status: 'confirmed',
        title: task?.title ?? String(params['title'] ?? params['text'] ?? record.tool),
        taskId: task?.id ?? null,
        autoAllowed: record.autoAllowed
      });
    }
    return { record: updated, task };
  }

  private applyConfirmedDraft(
    record: McpAuditRecord,
    agent: AgentDto,
    params: Record<string, unknown>,
    scope: ToolScope,
    workspaceId: string
  ): TaskDto | null {
    try {
      if (record.tool === 'task_create') {
        const session = record.sessionId ? this.store.getSession(record.sessionId) : null;
        const input = this.buildTaskCreateInput(scope, agent, params, {
          title: String(params['title'] ?? '未命名任务'),
          session,
          auditId: record.id,
          tool: 'task_create'
        });
        return this.store.createTask(input, { type: 'user' });
      }
      if (record.tool === 'todo_add') {
        return this.store.createTask(
          {
            workspaceId,
            title: String(params['text'] ?? '未命名待办'),
            description: null,
            priority: 'low',
            projectId: null,
            assigneeAgentId: agent.id,
            sessionId: record.sessionId,
            sourceType: 'agent',
            sourceRef: { via: 'mcp', tool: 'todo_add', agentId: agent.id, sessionId: record.sessionId, auditId: record.id },
            createdBy: { agentId: agent.id, sessionId: record.sessionId, via: 'mcp' }
          },
          { type: 'user' }
        );
      }
      if (record.tool === 'task_update') {
        const taskId = String(params['taskId'] ?? '');
        const existing = this.store.getTask(taskId, workspaceId);
        if (!existing) throw new AppError('NOT_FOUND', '任务不存在');
        const patch: ProactiveTaskPatch = {};
        if (typeof params['title'] === 'string') patch.title = params['title'];
        if (typeof params['due_at'] === 'string') patch.dueAt = params['due_at'];
        if (typeof params['description'] === 'string') patch.description = params['description'];
        if (typeof params['status'] === 'string' && params['status'] !== existing.status) {
          const action = this.actionForStatus(existing, params['status'] as TaskStatus);
          const transition = applyTaskTransition(
            {
              status: existing.status,
              blockReason: existing.blockReason,
              acceptanceMethod: existing.acceptanceMethod
            },
            action,
            action === 'block' ? { blockReason: 'question' } : {}
          );
          patch.status = transition.status;
          patch.blockReason = transition.blockReason;
          patch.acceptanceMethod = transition.acceptanceMethod;
        }
        return this.store.updateTask(taskId, workspaceId, patch, {
          actor: { type: 'user' },
          type: 'updated',
          data: { fields: Object.keys(patch), via: 'proactive_confirm' }
        });
      }
      throw new AppError('CONFLICT', '该调用类型不支持确认');
    } catch (error) {
      if (error instanceof ToolCallError) {
        throw new AppError('VALIDATION_FAILED', error.message);
      }
      throw error;
    }
  }

  reject(auditId: string, workspaceId: string): { record: McpAuditRecord } {
    const record = this.requireCall(auditId, workspaceId);
    if (record.status !== 'pending_confirmation') {
      throw new AppError('CONFLICT', '该草稿已处理，无法拒绝');
    }
    const updated = this.store.updateCall(record.id, {
      status: 'rejected',
      result: { status: 'rejected', auditId: record.id, taskId: record.taskId }
    });
    if (record.tool === 'task_create' || record.tool === 'todo_add' || record.tool === 'task_update') {
      this.emitProactive(record.sessionId, {
        auditId: updated.id,
        tool: record.tool,
        status: 'rejected',
        title: String(record.params['title'] ?? record.params['text'] ?? record.tool),
        taskId: record.taskId,
        autoAllowed: record.autoAllowed
      });
    }
    return { record: updated };
  }

  undo(auditId: string, workspaceId: string): { record: McpAuditRecord } {
    const record = this.requireCall(auditId, workspaceId);
    if (record.tool !== 'task_create' && record.tool !== 'todo_add') {
      throw new AppError('CONFLICT', '只有创建任务的调用可以撤销');
    }
    if (record.status === 'undone') {
      return { record };
    }
    if (record.status !== 'auto_created' && record.status !== 'confirmed') {
      throw new AppError('CONFLICT', '只有已创建的任务可以撤销');
    }
    if (!record.taskId) {
      throw new AppError('CONFLICT', '该调用没有关联任务');
    }
    const task = this.store.getTask(record.taskId, workspaceId);
    if (!task) {
      throw new AppError('NOT_FOUND', '关联任务不存在');
    }
    if (task.status !== 'todo' && task.status !== 'canceled') {
      throw new AppError('CONFLICT', '任务已开始，无法撤销');
    }
    if (task.status === 'todo') {
      const transition = applyTaskTransition(
        { status: task.status, blockReason: task.blockReason, acceptanceMethod: task.acceptanceMethod },
        'cancel',
        { reason: '撤销智能体主动创建' }
      );
      this.store.updateTask(
        task.id,
        workspaceId,
        {
          status: transition.status,
          blockReason: transition.blockReason,
          acceptanceMethod: transition.acceptanceMethod
        },
        {
          actor: { type: 'user' },
          type: 'transitioned',
          data: transition.eventData
        }
      );
    }
    const updated = this.store.updateCall(record.id, {
      status: 'undone',
      result: { status: 'undone', auditId: record.id, taskId: task.id }
    });
    if (record.tool === 'task_create' || record.tool === 'todo_add' || record.tool === 'task_update') {
      this.emitProactive(record.sessionId, {
        auditId: updated.id,
        tool: record.tool,
        status: 'undone',
        title: task.title,
        taskId: task.id,
        autoAllowed: record.autoAllowed
      });
    }
    return { record: updated };
  }

  listRecords(workspaceId: string): McpAuditRecord[] {
    return this.store.listCalls(workspaceId);
  }

  private requireCall(auditId: string, workspaceId: string): McpAuditRecord {
    const record = this.store.getCall(auditId);
    if (!record || record.workspaceId !== workspaceId) {
      throw new AppError('NOT_FOUND', '智能体调用记录不存在');
    }
    return record;
  }
}
