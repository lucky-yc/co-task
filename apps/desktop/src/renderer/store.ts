import { create } from 'zustand';
import {
  deriveSessionTitle,
  describeDraftDate,
  isPlaceholderSessionTitle,
  type AgentCommand,
  type ExternalAgentEffort,
  type ExternalAgentRuntimeSettings,
  type SessionAttachmentInput,
  type SessionDto,
  type SessionEventEnvelope,
  type TaskDraft,
  type WorkspaceChangeScope,
  type WorkspaceChangedEvent
} from '@cotask/core';
import type {
  Agent,
  AuditRecord,
  InboxConvertDraft,
  InboxItem,
  InboxSource,
  InboxSourceId,
  ModelPrice,
  NeedItem,
  PermissionMode,
  Priority,
  Project,
  ProactiveDraft,
  Session,
  Task,
  TaskSourceType,
  TimelineAttachment,
  TimelineItem,
  TodoItem,
  UsageRecord
} from './fixtures/types';
import {
  AGENTS,
  AUDIT_RECORDS,
  DISCOVERED_SESSIONS,
  INBOX_ITEMS,
  INBOX_SOURCES,
  INITIAL_MODEL_PRICES,
  PERMISSION_MODE_LABEL,
  PROACTIVE_DRAFTS,
  PROJECTS,
  SAMPLE_MODEL_PRICES,
  SESSIONS,
  TASKS,
  TIMELINES,
  TODOS,
  buildUsageRecords
} from './fixtures/data';
import { formatTimestampLabel } from './lib/format';
import { externalAgentProviderIdFromAgentId } from './lib/sessionWorkspace';
import {
  extractSessionCommands,
  mapAgentDto,
  mapInboxItemDto,
  mapProactiveRecords,
  mapProjectDto,
  mapSessionDto,
  mapSessionEvents,
  mapSourceDto,
  mapTaskDto,
  parseDueLabelToIso
} from './live';
import { sortTodoItems, todoItemsFromTasks } from './widget/widget-live';

let idSequence = 0;
function nextId(prefix: string): string {
  idSequence += 1;
  return `${prefix}_${idSequence}`;
}

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastMessage {
  id: string;
  text: string;
  tone: ToastTone;
}

export interface SourceConfigInput {
  name?: string;
  config?: Record<string, unknown>;
  secrets?: Record<string, string | null>;
  allowLoopback?: boolean;
  allowPrivateNetwork?: boolean;
  pollIntervalSec?: number;
}

export interface StartSessionOptions {
  prompt?: string;
  attachments?: SessionAttachmentInput[];
  /** `undefined` keeps the agent workspace cwd; `null`/empty creates a session without workspace directory. */
  cwd?: string | null;
  permissionMode?: PermissionMode;
  model?: string;
  effort?: ExternalAgentEffort;
}

export interface BranchSessionOptions {
  sourceSessionId: string;
  /** Initial prompt carrying the branch context; sent to the new session's agent. */
  prompt: string;
  title?: string;
  description?: string;
}

export interface AgentModelOption {
  modelId: string;
  name: string;
  description?: string | null;
}

export interface AgentModelsState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  models: AgentModelOption[];
  currentModelId?: string;
  error?: string;
}

export interface AgentCommandsState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  commands: AgentCommand[];
  error?: string;
}

export interface ExternalAgentRuntimeState {
  status: 'loading' | 'ready' | 'error';
  settings?: ExternalAgentRuntimeSettings;
  error?: string;
}

const DEFAULT_FIXTURE_MODELS: AgentModelOption[] = [
  { modelId: 'auto', name: 'Auto', description: 'Auto select' },
  { modelId: 'qmodel_latest', name: 'Qwen4-Max', description: 'Reasoning' },
  { modelId: 'dfmodel', name: 'DeepSeek-Flash', description: 'Fast reasoning' },
  { modelId: 'mmodel_latest', name: 'MiniMax-M4', description: 'General' }
];

export interface AddTaskInput {
  title: string;
  description?: string;
  priority: Priority;
  projectId: string;
  agentId?: string;
  workspaceCwd?: string;
  model?: string;
  dueLabel?: string;
  dueSoon?: boolean;
  sourceType: TaskSourceType;
  sourceLabel: string;
  acceptanceCriteria?: string[];
}

export type UiPermissionDecision = 'allowed_once' | 'allowed_session' | 'rejected';

export interface TaskPatchInput {
  title?: string;
  description?: string;
  priority?: Priority;
  projectId?: string;
  agentId?: string | null;
  workspaceCwd?: string | null;
  model?: string | null;
}

export function buildTaskAnalysisPrompt(task: Pick<Task, 'title' | 'description'>): string {
  const description = task.description.trim();
  return [
    '请先对本任务进行只读分析，不要修改文件或执行写入类操作。',
    '',
    `任务标题：${task.title}`,
    `任务描述：${description.length > 0 ? description : '（无补充描述）'}`,
    '',
    '请输出：',
    '1. 任务目标与范围',
    '2. 关键约束与风险',
    '3. 建议的执行步骤',
    '4. 需要我确认的问题（如有）'
  ].join('\n');
}

export interface PrototypeState {
  liveMode: boolean;
  hydrating: boolean;
  hydrateError: string | null;
  tasks: Task[];
  sessions: Session[];
  timelines: Record<string, TimelineItem[]>;
  projects: Project[];
  inboxItems: InboxItem[];
  sources: InboxSource[];
  agents: Agent[];
  agentModels: Record<string, AgentModelsState>;
  externalRuntimeSettings: Record<string, ExternalAgentRuntimeState>;
  /** Agent-advertised commands/skills per session, captured from persisted ACP events. */
  sessionCommands: Record<string, AgentCommand[]>;
  /** Probe results for the `/` palette before a session exists. */
  agentCommands: Record<string, AgentCommandsState>;
  drafts: ProactiveDraft[];
  audits: AuditRecord[];
  todos: TodoItem[];
  usageRecords: UsageRecord[];
  modelPrices: ModelPrice[];
  importedDiscoveredIds: string[];
  toasts: ToastMessage[];

  /* tasks */
  addTask: (input: AddTaskInput) => Promise<string>;
  updateTask: (taskId: string, patch: TaskPatchInput) => Promise<void>;
  startTask: (taskId: string) => Promise<string>;
  cancelTask: (taskId: string) => Promise<void>;
  acceptTask: (taskId: string) => Promise<void>;
  rejectAcceptance: (taskId: string) => Promise<void>;
  reopenTask: (taskId: string) => Promise<void>;

  /* session permissions & conversation */
  resolvePermission: (sessionId: string, eventId: string, decision: UiPermissionDecision) => Promise<void>;
  replyToQuestion: (sessionId: string, text: string) => Promise<void>;
  sendMessage: (
    sessionId: string,
    text: string,
    attachments?: SessionAttachmentInput[]
  ) => Promise<void>;
  editResendMessage: (
    sessionId: string,
    userMessageOrdinal: number,
    text: string,
    attachments?: SessionAttachmentInput[]
  ) => Promise<boolean>;
  startSession: (agentId: string, options?: StartSessionOptions) => Promise<string>;
  createBranchSession: (options: BranchSessionOptions) => Promise<string>;
  recoverSession: (sessionId: string) => Promise<void>;
  updateSessionSettings: (
    sessionId: string,
    patch: { permissionMode?: PermissionMode; model?: string; effort?: ExternalAgentEffort }
  ) => Promise<void>;
  renameSession: (sessionId: string, title: string) => Promise<void>;
  archiveSession: (sessionId: string) => Promise<void>;
  deleteSession: (sessionId: string) => Promise<void>;
  archiveSessions: (sessionIds: string[]) => Promise<void>;
  deleteSessions: (sessionIds: string[]) => Promise<void>;
  loadAgentModels: (agentId: string) => Promise<void>;
  loadExternalRuntimeSettings: (agentId: string) => Promise<void>;
  loadAgentCommands: (agentId: string) => Promise<void>;
  cancelTurn: (sessionId: string) => Promise<void>;
  importDiscoveredSessions: (agentId: string, discoveredIds: string[]) => string[];

  /* inbox */
  convertInboxItem: (itemId: string, draft: InboxConvertDraft) => Promise<string>;
  ignoreInboxItem: (itemId: string) => void;
  restoreInboxItem: (itemId: string) => void;
  analyzeInboxItem: (itemId: string, agentId: string) => string;
  retrySource: (sourceId: InboxSourceId) => Promise<void>;
  pauseSource: (sourceId: InboxSourceId) => Promise<void>;
  resumeSource: (sourceId: InboxSourceId) => Promise<void>;
  testSource: (sourceId: InboxSourceId) => Promise<void>;
  zentaoLogin: (sourceId: InboxSourceId, account: string, password: string) => Promise<boolean>;
  saveSourceConfig: (sourceId: InboxSourceId, input: SourceConfigInput) => Promise<boolean>;
  updateSourceFieldMapping: (sourceId: InboxSourceId, fieldMapping: Record<string, string>) => Promise<boolean>;

  /* agents */
  setAgentPermission: (agentId: string, mode: PermissionMode) => Promise<void>;
  setAgentCanCreateTasks: (agentId: string, enabled: boolean) => Promise<void>;
  testAgentConnection: (agentId: string) => void;
  addCustomAgent: (name: string, command: string) => Promise<string>;

  /* proactive drafts & tasks */
  confirmDraft: (draftId: string) => Promise<void>;
  rejectDraft: (draftId: string) => Promise<void>;
  undoProactive: (auditId: string) => Promise<void>;

  createTaskFromDraft: (
    draft: TaskDraft,
    idempotencyKey: string
  ) => Promise<{ taskId: string; created: boolean } | null>;

  /* todos */
  addTodo: (title: string) => Promise<void>;
  toggleTodo: (todoId: string) => Promise<void>;

  /* usage */
  addSamplePrices: () => void;
  removePrice: (priceId: string) => void;
  clearUsage: () => void;

  /* live bridge */
  refreshWorkspace: (scopes: WorkspaceChangeScope[]) => Promise<void>;

  /* toasts */
  pushToast: (text: string, tone?: ToastTone) => void;
  dismissToast: (toastId: string) => void;
}

function cloneInitial<T>(value: T): T {
  return structuredClone(value);
}

function todosFromTasks(tasks: Task[]): TodoItem[] {
  return sortTodoItems(
    tasks
      .filter((task) => task.status === 'todo' || task.status === 'waiting_user' || task.status === 'done')
      .map((task) => ({
        id: task.id,
        title: task.title,
        done: task.status === 'done',
        priority: task.priority,
        ...(task.dueLabel ? { dueLabel: task.dueLabel } : {}),
        ...(task.agentId ? { agentId: task.agentId } : {}),
        ...(task.status === 'waiting_user' ? { waitingUser: true } : {}),
        dueSoon: task.status !== 'done' && Boolean(task.dueSoon)
      }))
  );
}

function attachmentMetaList(attachments: readonly SessionAttachmentInput[]): TimelineAttachment[] {
  return attachments.map((attachment) => ({
    kind: attachment.kind,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    ...(attachment.preview !== undefined ? { preview: attachment.preview } : {}),
    ...(attachment.textPreview !== undefined ? { textPreview: attachment.textPreview } : {})
  }));
}

function attachmentTitleSource(attachments: readonly SessionAttachmentInput[]): string {
  const first = attachments[0];
  if (!first) return '';
  return attachments.length > 1 ? `${first.name} 等 ${attachments.length} 个附件` : first.name;
}

function newIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export const usePrototypeStore = create<PrototypeState>((set, get) => {
  const pushToast = (text: string, tone: ToastTone = 'info'): void => {
    const id = nextId('toast');
    const toast: ToastMessage = { id, text, tone };
    set((state) => ({ toasts: [...state.toasts.slice(-3), toast] }));
  };

  const patchTimeline = (sessionId: string, updater: (items: TimelineItem[]) => TimelineItem[]): void => {
    set((state) => {
      const current = state.timelines[sessionId] ?? [];
      return { timelines: { ...state.timelines, [sessionId]: updater(current) } };
    });
  };

  const patchSession = (sessionId: string, updater: (session: Session) => Session): void => {
    set((state) => ({
      sessions: state.sessions.map((session) => (session.id === sessionId ? updater(session) : session))
    }));
  };

  const patchTask = (taskId: string, updater: (task: Task) => Task): void => {
    set((state) => ({
      tasks: state.tasks.map((task) => (task.id === taskId ? updater(task) : task))
    }));
  };

  const removeSessionsForTask = (taskId: string): void => {
    set((state) => {
      const doomedIds = new Set(
        state.sessions.filter((session) => session.taskId === taskId).map((session) => session.id)
      );
      if (doomedIds.size === 0) {
        return {};
      }
      const nextTimelines = { ...state.timelines };
      for (const id of doomedIds) {
        delete nextTimelines[id];
      }
      return {
        sessions: state.sessions.filter((session) => !doomedIds.has(session.id)),
        timelines: nextTimelines,
        tasks: state.tasks.map((task) =>
          task.sessionId && doomedIds.has(task.sessionId) ? { ...task, sessionId: undefined } : task
        )
      };
    });
  };

  const syncFixtureTodos = (setState: typeof set): void => {
    setState((state) => ({ todos: todosFromTasks(state.tasks) }));
  };

  const addAudit = (record: Omit<AuditRecord, 'id' | 'atLabel'>): void => {
    set((state) => ({
      audits: [{ ...record, id: nextId('aud'), atLabel: '刚刚' }, ...state.audits]
    }));
  };

  const sendLiveMessage = async (
    api: CotaskApi,
    sessionId: string,
    text: string,
    attachments?: SessionAttachmentInput[]
  ): Promise<boolean> => {
    try {
      await api.sessions.send({
        sessionId,
        text,
        ...(attachments && attachments.length > 0 ? { attachments } : {})
      });
      await refreshScopes(api, ['tasks', 'sessions']);
      return true;
    } catch (error) {
      get().pushToast(errorMessage(error), 'error');
      await refreshScopes(api, ['tasks', 'sessions']);
      return false;
    }
  };

  const hasLiveBridge = typeof window !== 'undefined' && Boolean(window.api);
  return {
    liveMode: hasLiveBridge,
    hydrating: hasLiveBridge,
    hydrateError: null,
    tasks: hasLiveBridge ? [] : cloneInitial(TASKS),
    sessions: hasLiveBridge ? [] : cloneInitial(SESSIONS),
    timelines: hasLiveBridge ? {} : cloneInitial(TIMELINES),
    projects: hasLiveBridge ? [] : cloneInitial(PROJECTS),
    inboxItems: hasLiveBridge ? [] : cloneInitial(INBOX_ITEMS),
    sources: hasLiveBridge ? [] : cloneInitial(INBOX_SOURCES),
    agents: hasLiveBridge ? [] : cloneInitial(AGENTS),
    agentModels: {},
    externalRuntimeSettings: {},
    sessionCommands: {},
    agentCommands: {},
    drafts: hasLiveBridge ? [] : cloneInitial(PROACTIVE_DRAFTS),
    audits: hasLiveBridge ? [] : cloneInitial(AUDIT_RECORDS),
    todos: hasLiveBridge ? [] : cloneInitial(TODOS),
    usageRecords: hasLiveBridge ? [] : buildUsageRecords(),
    modelPrices: hasLiveBridge ? [] : cloneInitial(INITIAL_MODEL_PRICES),
    importedDiscoveredIds: [],
    toasts: [],

    pushToast,
    dismissToast: (toastId) => {
      set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== toastId) }));
    },

    addTask: async (input) => {
      const api = getApi();
      if (api) {
        const dueAt = parseDueLabelToIso(input.dueLabel);
        try {
          const created = await api.tasks.create({
            title: input.title.trim(),
            ...(input.description ? { description: input.description } : {}),
            priority: input.priority,
            ...(input.projectId ? { projectId: input.projectId } : {}),
            ...(input.agentId ? { assigneeAgentId: input.agentId } : {}),
            ...(input.workspaceCwd ? { workspaceCwd: input.workspaceCwd } : {}),
            ...(input.model ? { model: input.model } : {}),
            ...(dueAt ? { dueAt } : {}),
            ...(input.acceptanceCriteria && input.acceptanceCriteria.length > 0
              ? { acceptanceCriteria: input.acceptanceCriteria }
              : {}),
            sourceType: input.sourceType
          });
          await refreshScopes(api, ['tasks']);
          return created.task.id;
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          return '';
        }
      }
      const id = nextId('task');
      const tasks = get().tasks;
      const maxOrder = tasks.reduce((max, task) => Math.max(max, task.sortOrder), 0);
      const task: Task = {
        id,
        title: input.title,
        description: input.description ?? '',
        status: 'todo',
        blockReason: null,
        priority: input.priority,
        projectId: input.projectId,
        agentId: input.agentId,
        ...(input.workspaceCwd ? { workspaceCwd: input.workspaceCwd } : {}),
        ...(input.model ? { model: input.model } : {}),
        dueLabel: input.dueLabel,
        dueSoon: input.dueSoon ?? false,
        sourceType: input.sourceType,
        sourceLabel: input.sourceLabel,
        createdByLabel: '我',
        acceptanceCriteria: input.acceptanceCriteria ?? [],
        updatedLabel: '刚刚',
        sortOrder: maxOrder + 1
      };
      set((state) => ({ tasks: [...state.tasks, task], todos: [todosFromTasks([task])[0]!, ...state.todos] }));
      return id;
    },

    updateTask: async (taskId, patch) => {
      const api = getApi();
      if (api) {
        try {
          await api.tasks.update({
            taskId,
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.description !== undefined ? { description: patch.description } : {}),
            ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
            ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
            ...(patch.agentId !== undefined ? { assigneeAgentId: patch.agentId } : {}),
            ...(patch.workspaceCwd !== undefined ? { workspaceCwd: patch.workspaceCwd } : {}),
            ...(patch.model !== undefined ? { model: patch.model } : {})
          });
          await refreshScopes(api, ['tasks']);
          get().pushToast('任务信息已更新', 'success');
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks']);
        }
        return;
      }
      patchTask(taskId, (task) => ({
        ...task,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
        ...(patch.agentId !== undefined ? { agentId: patch.agentId ?? undefined } : {}),
        ...(patch.workspaceCwd !== undefined ? { workspaceCwd: patch.workspaceCwd ?? undefined } : {}),
        ...(patch.model !== undefined ? { model: patch.model ?? undefined } : {}),
        updatedLabel: '刚刚'
      }));
      pushToast('任务信息已更新', 'success');
    },

    startTask: async (taskId) => {
      const task = get().tasks.find((item) => item.id === taskId);
      if (!task) {
        pushToast('未找到该任务', 'warning');
        return '';
      }
      if (!task.agentId) {
        pushToast('请先在任务详情中指派智能体', 'warning');
        return '';
      }
      const prompt = buildTaskAnalysisPrompt(task);
      const api = getApi();
      if (api) {
        try {
          const started = await api.sessions.start({
            taskId,
            agentId: task.agentId,
            prompt,
            permissionMode: 'read_only',
            ...(task.workspaceCwd ? { cwd: task.workspaceCwd } : {}),
            ...(task.model ? { model: task.model } : {})
          });
          await refreshScopes(api, ['tasks', 'sessions', 'agents']);
          get().pushToast('任务已开始执行，已发送任务研判请求', 'success');
          return started.session.id;
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks', 'sessions']);
          return '';
        }
      }
      const sessionId = nextId('s');
      const agent = get().agents.find((item) => item.id === task.agentId);
      const session: Session = {
        id: sessionId,
        title: task.title.slice(0, 15) || '任务会话',
        agentId: task.agentId,
        taskId,
        origin: 'local',
        status: 'running',
        permissionMode: 'read_only',
        cwd: task.workspaceCwd ?? '',
        ...(task.model ? { model: task.model } : {}),
        summary: '已发送任务研判请求，等待智能体输出分析结果。',
        updatedLabel: '刚刚',
        usage: { contextUsed: 0, snapshotAtLabel: '刚刚' }
      };
      const timeline: TimelineItem[] = [
        { kind: 'user_message', id: nextId('ev_user'), text: prompt, createdAt: new Date().toISOString() },
        {
          kind: 'agent_message',
          id: nextId('ev_agent'),
          text: `已收到任务「${task.title}」，正在按只读方式分析任务目标、风险与执行步骤…`,
          streaming: true
        }
      ];
      patchTask(taskId, (current) => ({
        ...current,
        status: 'in_progress',
        blockReason: null,
        waitingFor: undefined,
        sessionId,
        updatedLabel: '刚刚'
      }));
      set((state) => ({
        sessions: [session, ...state.sessions],
        timelines: { ...state.timelines, [sessionId]: timeline }
      }));
      pushToast(agent ? `已为「${agent.name}」开始执行任务` : '任务已开始执行，已发送任务研判请求', 'success');
      return sessionId;
    },

    cancelTask: async (taskId) => {
      const api = getApi();
      if (api) {
        try {
          await api.tasks.transition({ taskId, action: 'cancel' });
          await refreshScopes(api, ['tasks']);
          get().pushToast('任务已取消', 'info');
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks']);
        }
        return;
      }
      patchTask(taskId, (task) => ({
        ...task,
        status: 'canceled',
        blockReason: null,
        waitingFor: undefined,
        updatedLabel: '刚刚'
      }));
      pushToast('任务已取消', 'info');
    },

    acceptTask: async (taskId) => {
      const api = getApi();
      if (api) {
        try {
          await api.tasks.transition({ taskId, action: 'accept' });
          await refreshScopes(api, ['tasks', 'sessions']);
          get().pushToast('已验收通过，任务移到「已完成」', 'success');
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks', 'sessions']);
        }
        return;
      }
      patchTask(taskId, (task) => ({
        ...task,
        status: 'done',
        blockReason: null,
        waitingFor: undefined,
        acceptanceMethod: '验收通过',
        updatedLabel: '刚刚'
      }));
      removeSessionsForTask(taskId);
      pushToast('已验收通过，任务移到「已完成」', 'success');
    },

    rejectAcceptance: async (taskId) => {
      const api = getApi();
      if (api) {
        try {
          await api.tasks.transition({ taskId, action: 'reject_acceptance' });
          await refreshScopes(api, ['tasks']);
          get().pushToast('已驳回，任务回到「执行中」', 'warning');
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks']);
        }
        return;
      }
      patchTask(taskId, (task) => ({
        ...task,
        status: 'in_progress',
        blockReason: null,
        waitingFor: undefined,
        acceptanceMethod: undefined,
        updatedLabel: '刚刚'
      }));
      pushToast('已驳回，任务回到「执行中」', 'warning');
    },

    reopenTask: async (taskId) => {
      const api = getApi();
      if (api) {
        const task = get().tasks.find((item) => item.id === taskId);
        try {
          if (task?.status === 'done' || task?.status === 'canceled') {
            await api.tasks.transition({ taskId, action: 'reopen' });
            await refreshScopes(api, ['tasks']);
            get().pushToast('任务已重新打开，回到「未执行」', 'info');
            return;
          }
          if (task?.status === 'todo') {
            await api.tasks.transition({ taskId, action: 'start' });
            await refreshScopes(api, ['tasks']);
            get().pushToast('任务已开始执行', 'info');
            return;
          }
          await refreshScopes(api, ['tasks']);
          get().pushToast(
            task ? '仅「已完成」或「已取消」的任务可重新打开' : '未找到该任务，已刷新任务列表',
            'warning'
          );
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks']);
        }
        return;
      }
      const fixtureTask = get().tasks.find((item) => item.id === taskId);
      if (!fixtureTask) {
        pushToast('未找到该任务', 'warning');
        return;
      }
      if (fixtureTask.status !== 'done' && fixtureTask.status !== 'canceled' && fixtureTask.status !== 'todo') {
        pushToast('仅「已完成」或「已取消」的任务可重新打开', 'warning');
        return;
      }
      set((state) => ({
        tasks: state.tasks.map((task) =>
          task.id === taskId && (task.status === 'done' || task.status === 'canceled' || task.status === 'todo')
            ? {
                ...task,
                status: 'todo',
                blockReason: null,
                waitingFor: undefined,
                acceptanceMethod: undefined,
                updatedLabel: '刚刚'
              }
            : task
        )
      }));
      syncFixtureTodos(set);
      pushToast('任务已重新打开，回到「未执行」', 'info');
    },

    resolvePermission: async (sessionId, eventId, decision) => {
      const api = getApi();
      if (api) {
        const mapped = decision === 'allowed_once' ? 'allow_once' : decision === 'allowed_session' ? 'allow_session' : 'reject';
        try {
          await api.sessions.respondPermission({ sessionId, requestId: eventId, decision: mapped });
          await refreshScopes(api, ['tasks', 'sessions']);
          get().pushToast(
            decision === 'allowed_session'
              ? '已允许，本会话内同类请求将自动放行'
              : decision === 'allowed_once'
                ? '已允许一次，命令开始执行'
                : '已拒绝授权',
            decision === 'rejected' ? 'warning' : 'success'
          );
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks', 'sessions']);
        }
        return;
      }
      const state = get();
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) {
        return;
      }
      patchTimeline(sessionId, (items) =>
        items.filter((item) => !(item.kind === 'permission_request' && item.id === eventId))
      );

      const hasPendingQuestion = Boolean(session.pendingQuestion);
      if (decision === 'rejected') {
        const rejectionQuestion = {
          text: '你已拒绝该终端命令的授权。可以告诉我替代方案，或让我改用其他方式继续。',
          quickReplies: ['改用其他方式继续', '暂停此任务']
        };
        patchSession(sessionId, (item) => ({
          ...item,
          status: 'waiting_user',
          pendingQuestion: item.pendingQuestion ?? rejectionQuestion,
          updatedLabel: '刚刚',
          updatedAt: Date.now()
        }));
        if (session.taskId) {
          patchTask(session.taskId, (task) => ({
            ...task,
            blockReason: 'question',
            waitingFor: '已拒绝授权，等待你回复下一步',
            updatedLabel: '刚刚'
          }));
        }
        pushToast('已拒绝授权；智能体正在等你回复下一步', 'warning');
        return;
      }

      patchSession(sessionId, (item) => ({
        ...item,
        status: hasPendingQuestion ? 'waiting_user' : 'running',
        updatedLabel: '刚刚',
        updatedAt: Date.now()
      }));
      if (session.taskId) {
        patchTask(session.taskId, (task) => ({
          ...task,
          blockReason: hasPendingQuestion ? 'question' : null,
          waitingFor: hasPendingQuestion ? '等待你回复智能体的提问' : undefined,
          updatedLabel: '刚刚'
        }));
      }
      pushToast(
        decision === 'allowed_session' ? '已允许，本会话内同类请求将自动放行' : '已允许一次，命令开始执行',
        'success'
      );
    },

    replyToQuestion: async (sessionId, text) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }
      const api = getApi();
      if (api) {
        const sent = await sendLiveMessage(api, sessionId, trimmed);
        if (sent) {
          get().pushToast('回复已发送，智能体继续执行', 'success');
        }
        return;
      }
      const state = get();
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) {
        return;
      }
      patchTimeline(sessionId, (items) => [
        ...items,
        { kind: 'user_message', id: nextId('ev_user'), text: trimmed, createdAt: new Date().toISOString() },
        {
          kind: 'agent_message',
          id: nextId('ev_agent'),
          text: '收到，正在按你的选择继续处理，完成后会在任务里提交验收。',
          streaming: true
        }
      ]);
      patchSession(sessionId, (item) => ({
        ...item,
        status: 'running',
        pendingQuestion: undefined,
        updatedLabel: '刚刚',
        updatedAt: Date.now()
      }));
      if (session.taskId) {
        patchTask(session.taskId, (task) => ({
          ...task,
          blockReason: null,
          waitingFor: undefined,
          updatedLabel: '刚刚'
        }));
      }
      pushToast('回复已发送，智能体继续执行', 'success');
    },

    sendMessage: async (sessionId, text, attachments) => {
      const trimmed = text.trim();
      const files = attachments ?? [];
      if (!trimmed && files.length === 0) {
        return;
      }
      const api = getApi();
      if (api) {
        await sendLiveMessage(api, sessionId, trimmed, files);
        return;
      }
      const state = get();
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) {
        return;
      }
      if (files.length === 0 && session.status === 'waiting_user' && session.pendingQuestion) {
        await get().replyToQuestion(sessionId, trimmed);
        return;
      }
      const existingTimeline = state.timelines[sessionId] ?? [];
      const isFirstPrompt =
        !existingTimeline.some((item) => item.kind === 'user_message') &&
        isPlaceholderSessionTitle(session.title);
      const titleSource = trimmed || attachmentTitleSource(files);
      patchTimeline(sessionId, (items) => [
        ...items,
        {
          kind: 'user_message',
          id: nextId('ev_user'),
          text: trimmed,
          createdAt: new Date().toISOString(),
          ...(files.length > 0 ? { attachments: attachmentMetaList(files) } : {})
        }
      ]);
      patchSession(sessionId, (item) => ({
        ...item,
        ...(isFirstPrompt ? { title: deriveSessionTitle(titleSource) } : {}),
        status: 'running',
        updatedLabel: '刚刚',
        updatedAt: Date.now()
      }));
    },

    editResendMessage: async (sessionId, userMessageOrdinal, text, attachments) => {
      const trimmed = text.trim();
      const files = attachments ?? [];
      if (!trimmed && files.length === 0) return false;
      const api = getApi();
      if (api) {
        try {
          await api.sessions.editResend({
            sessionId,
            userMessageOrdinal,
            text: trimmed,
            ...(files.length > 0 ? { attachments: files } : {})
          });
          await refreshScopes(api, ['tasks', 'sessions']);
          return true;
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks', 'sessions']);
          return false;
        }
      }
      const state = get();
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) return false;
      const timeline = state.timelines[sessionId] ?? [];
      const userMessages = timeline.filter((item) => item.kind === 'user_message');
      if (userMessageOrdinal <= 0 || userMessageOrdinal >= userMessages.length) {
        pushToast(
          userMessageOrdinal <= 0 ? '首条用户消息不可重新编辑' : '未找到要重新编辑的用户消息',
          'warning'
        );
        return false;
      }
      const target = userMessages[userMessageOrdinal]!;
      const targetIndex = timeline.findIndex((item) => item.id === target.id);
      if (targetIndex < 0) return false;
      const nextTimeline: TimelineItem[] = [
        ...timeline.slice(0, targetIndex),
        {
          kind: 'user_message',
          id: nextId('ev_user'),
          text: trimmed,
          createdAt: new Date().toISOString(),
          ...(files.length > 0 ? { attachments: attachmentMetaList(files) } : {})
        },
        {
          kind: 'agent_message',
          id: nextId('ev_agent'),
          text: `mock agent 收到消息：${trimmed}`,
          streaming: true
        }
      ];
      patchTimeline(sessionId, () => nextTimeline);
      patchSession(sessionId, (item) => ({
        ...item,
        status: 'running',
        summary: trimmed.slice(0, 120),
        updatedLabel: '刚刚',
        updatedAt: Date.now()
      }));
      return true;
    },

    startSession: async (agentId, options) => {
      const prompt = options?.prompt?.trim() ?? '';
      const attachments = options?.attachments ?? [];
      const attachmentTitle = attachmentTitleSource(attachments);
      const api = getApi();
      if (api) {
        try {
          const title = prompt
            ? deriveSessionTitle(prompt)
            : attachmentTitle
              ? deriveSessionTitle(attachmentTitle)
              : '新会话';
          const created = await api.tasks.create({
            title,
            ...(agentId ? { assigneeAgentId: agentId } : {})
          });
          const started = await api.sessions.start({
            taskId: created.task.id,
            ...(agentId ? { agentId } : {}),
            ...(prompt ? { prompt } : {}),
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(options && 'cwd' in options ? { cwd: options.cwd && options.cwd.trim() ? options.cwd : null } : {}),
            ...(options?.permissionMode ? { permissionMode: options.permissionMode } : {}),
            ...(options?.model ? { model: options.model } : {}),
            ...(options?.effort ? { effort: options.effort } : {})
          });
          await refreshScopes(api, ['tasks', 'sessions', 'agents']);
          const agent = get().agents.find((item) => item.id === agentId);
          get().pushToast(agent ? `已为「${agent.name}」新建会话` : '已新建会话', 'success');
          return started.session.id;
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks', 'sessions']);
          return '';
        }
      }
      const state = get();
      const agent = state.agents.find((item) => item.id === agentId);
      const id = nextId('s');
      const workspaceCwd =
        options?.cwd === undefined
          ? `D:\\CoTask\\workspaces\\${agentId.replace('agent_', '')}`
          : (options.cwd ?? '');
      const hasInput = prompt.length > 0 || attachments.length > 0;
      const title = prompt
        ? deriveSessionTitle(prompt)
        : attachmentTitle
          ? deriveSessionTitle(attachmentTitle)
          : agent
            ? `新会话 · ${agent.name}`
            : '新会话';
      const session: Session = {
        id,
        title,
        agentId,
        origin: 'local',
        status: hasInput ? 'running' : 'idle',
        permissionMode: options?.permissionMode ?? agent?.permissionMode ?? 'ask',
        cwd: workspaceCwd,
        model: options?.model ?? agent?.model,
        ...(options?.effort ? { effort: options.effort } : {}),
        summary: prompt
          ? prompt.slice(0, 120)
          : attachments.length > 0
            ? `已附加 ${attachments.length} 个文件`
            : '新建会话，等待你的第一条消息。',
        updatedLabel: '刚刚',
        updatedAt: Date.now(),
        usage: {
          contextUsed: 0,
          contextSize: agent?.usageReporting === 'usage_update' ? 128000 : undefined,
          snapshotAtLabel: '刚刚'
        }
      };
      const timeline: TimelineItem[] = hasInput
        ? [
            {
              kind: 'user_message',
              id: nextId('ev_user'),
              text: prompt,
              createdAt: new Date().toISOString(),
              ...(attachments.length > 0 ? { attachments: attachmentMetaList(attachments) } : {})
            }
          ]
        : [];
      set((current) => ({
        sessions: [session, ...current.sessions],
        timelines: { ...current.timelines, [id]: timeline }
      }));
      pushToast(agent ? `已为「${agent.name}」新建会话` : '已新建会话', 'success');
      return id;
    },

    createBranchSession: async (options) => {
      const state = get();
      const source = state.sessions.find((item) => item.id === options.sourceSessionId);
      if (!source) {
        pushToast('未找到来源会话', 'warning');
        return '';
      }
      const prompt = options.prompt.trim();
      if (!prompt) {
        pushToast('分支上下文内容为空', 'warning');
        return '';
      }
      const title = (options.title?.trim() || `${source.title || '会话'} · 分支`).slice(0, 120);
      const api = getApi();
      if (api) {
        try {
          const started = await api.sessions.startWithContextPack({
            agentId: source.agentId,
            title,
            ...(options.description ? { description: options.description.slice(0, 8000) } : {}),
            text: prompt,
            ...(source.cwd && source.cwd.trim() ? { cwd: source.cwd.trim() } : {}),
            permissionMode: source.permissionMode,
            ...(source.model ? { model: source.model } : {}),
            ...(source.effort ? { effort: source.effort } : {})
          });
          await refreshScopes(api, ['tasks', 'sessions', 'agents']);
          return started.session.id;
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks', 'sessions']);
          return '';
        }
      }
      const now = Date.now();
      const id = nextId('s');
      const taskId = nextId('task');
      const agent = state.agents.find((item) => item.id === source.agentId);
      const maxOrder = state.tasks.reduce((max, task) => Math.max(max, task.sortOrder), 0);
      const sourceTask = source.taskId ? state.tasks.find((task) => task.id === source.taskId) : undefined;
      const task: Task = {
        id: taskId,
        title,
        description: options.description ?? '',
        status: 'in_progress',
        blockReason: null,
        priority: 'medium',
        projectId: sourceTask?.projectId ?? state.projects[0]?.id ?? '',
        agentId: source.agentId,
        ...(source.cwd ? { workspaceCwd: source.cwd } : {}),
        ...(source.model ? { model: source.model } : {}),
        sessionId: id,
        sourceType: 'manual',
        sourceLabel: '手动创建',
        createdByLabel: '我',
        acceptanceCriteria: [],
        updatedLabel: '刚刚',
        sortOrder: maxOrder + 1
      };
      const session: Session = {
        id,
        title,
        agentId: source.agentId,
        taskId,
        origin: 'local',
        status: 'running',
        permissionMode: source.permissionMode,
        cwd: source.cwd,
        ...(source.model ? { model: source.model } : {}),
        ...(source.effort ? { effort: source.effort } : {}),
        summary: prompt.slice(0, 120),
        updatedLabel: '刚刚',
        updatedAt: now,
        usage: {
          contextUsed: 0,
          contextSize: agent?.usageReporting === 'usage_update' ? 128000 : undefined,
          snapshotAtLabel: '刚刚'
        }
      };
      const timeline: TimelineItem[] = [
        {
          kind: 'user_message',
          id: nextId('ev_user'),
          text: prompt,
          createdAt: new Date(now).toISOString()
        },
        {
          kind: 'agent_message',
          id: nextId('ev_agent'),
          text: `已基于会话「${source.title}」创建分支会话，正在继承上下文继续处理…`,
          streaming: true
        }
      ];
      set((current) => ({
        tasks: [...current.tasks, task],
        sessions: [session, ...current.sessions],
        timelines: { ...current.timelines, [id]: timeline }
      }));
      return id;
    },

    recoverSession: async (sessionId) => {
      const api = getApi();
      if (!api) {
        return;
      }
      try {
        await api.sessions.recover({ sessionId });
        await refreshScopes(api, ['tasks', 'sessions']);
        get().pushToast('会话已恢复', 'success');
      } catch (error) {
        get().pushToast(errorMessage(error), 'error');
        await refreshScopes(api, ['tasks', 'sessions']);
      }
    },

    updateSessionSettings: async (sessionId, patch) => {
      const api = getApi();
      if (api) {
        try {
          await api.sessions.update({ sessionId, ...patch });
          await refreshScopes(api, ['sessions']);
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['sessions']);
        }
        return;
      }
      patchSession(sessionId, (session) => ({
        ...session,
        ...(patch.permissionMode ? { permissionMode: patch.permissionMode } : {}),
        ...(patch.model ? { model: patch.model } : {}),
        ...(patch.effort ? { effort: patch.effort } : {})
      }));
    },

    renameSession: async (sessionId, title) => {
      const trimmed = title.trim();
      if (!trimmed) {
        pushToast('会话名称不能为空', 'warning');
        return;
      }
      const api = getApi();
      if (api) {
        try {
          await api.sessions.update({ sessionId, title: trimmed });
          await refreshScopes(api, ['sessions']);
          get().pushToast('会话名称已更新', 'success');
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['sessions']);
        }
        return;
      }
      patchSession(sessionId, (session) => ({
        ...session,
        title: trimmed,
        updatedLabel: '刚刚',
        updatedAt: Date.now()
      }));
      pushToast('会话名称已更新', 'success');
    },

    archiveSession: async (sessionId) => {
      const api = getApi();
      if (api) {
        try {
          await api.sessions.update({ sessionId, archived: true });
          await refreshScopes(api, ['sessions']);
          get().pushToast('会话已归档', 'success');
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['sessions']);
        }
        return;
      }
      patchSession(sessionId, (session) => ({
        ...session,
        archived: true,
        updatedLabel: '刚刚',
        updatedAt: Date.now()
      }));
      pushToast('会话已归档', 'success');
    },

    deleteSession: async (sessionId) => {
      const api = getApi();
      if (api) {
        try {
          await api.sessions.remove({ sessionId });
          await refreshScopes(api, ['sessions', 'tasks']);
          get().pushToast('会话已删除', 'success');
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['sessions']);
        }
        return;
      }
      set((state) => {
        const nextTimelines = { ...state.timelines };
        delete nextTimelines[sessionId];
        return {
          sessions: state.sessions.filter((session) => session.id !== sessionId),
          timelines: nextTimelines,
          tasks: state.tasks.map((task) => (task.sessionId === sessionId ? { ...task, sessionId: undefined } : task))
        };
      });
      pushToast('会话已删除', 'success');
    },

    archiveSessions: async (sessionIds) => {
      const ids = [...new Set(sessionIds)];
      if (ids.length === 0) return;
      const api = getApi();
      if (api) {
        const failed: string[] = [];
        for (const sessionId of ids) {
          try {
            await api.sessions.update({ sessionId, archived: true });
          } catch {
            failed.push(sessionId);
          }
        }
        await refreshScopes(api, ['sessions']);
        const succeeded = ids.length - failed.length;
        if (failed.length === 0) {
          get().pushToast(`已归档 ${succeeded} 个会话`, 'success');
        } else if (succeeded > 0) {
          get().pushToast(`已归档 ${succeeded} 个会话，${failed.length} 个失败`, 'warning');
        } else {
          get().pushToast('归档会话失败', 'error');
        }
        return;
      }
      const idSet = new Set(ids);
      set((state) => ({
        sessions: state.sessions.map((session) =>
          idSet.has(session.id)
            ? { ...session, archived: true, updatedLabel: '刚刚', updatedAt: Date.now() }
            : session
        )
      }));
      pushToast(`已归档 ${ids.length} 个会话`, 'success');
    },

    deleteSessions: async (sessionIds) => {
      const ids = [...new Set(sessionIds)];
      if (ids.length === 0) return;
      const api = getApi();
      if (api) {
        const failed: string[] = [];
        for (const sessionId of ids) {
          try {
            await api.sessions.remove({ sessionId });
          } catch {
            failed.push(sessionId);
          }
        }
        await refreshScopes(api, ['sessions', 'tasks']);
        const succeeded = ids.length - failed.length;
        if (failed.length === 0) {
          get().pushToast(`已删除 ${succeeded} 个会话`, 'success');
        } else if (succeeded > 0) {
          get().pushToast(`已删除 ${succeeded} 个会话，${failed.length} 个失败`, 'warning');
        } else {
          get().pushToast('删除会话失败', 'error');
        }
        return;
      }
      const idSet = new Set(ids);
      set((state) => {
        const nextTimelines = { ...state.timelines };
        for (const id of idSet) delete nextTimelines[id];
        return {
          sessions: state.sessions.filter((session) => !idSet.has(session.id)),
          timelines: nextTimelines,
          tasks: state.tasks.map((task) =>
            task.sessionId && idSet.has(task.sessionId) ? { ...task, sessionId: undefined } : task
          )
        };
      });
      pushToast(`已删除 ${ids.length} 个会话`, 'success');
    },

    loadAgentModels: async (agentId) => {
      if (!agentId) return;
      const existing = get().agentModels[agentId];
      if (existing && (existing.status === 'loading' || existing.status === 'ready')) return;
      const setState = (state: AgentModelsState): void => {
        set((current) => ({ agentModels: { ...current.agentModels, [agentId]: state } }));
      };
      setState({ status: 'loading', models: [] });
      const api = getApi();
      if (api) {
        try {
          const result = await api.agents.models({ agentId });
          setState({
            status: 'ready',
            models: result.models.map((model) => ({
              modelId: model.modelId,
              name: model.name,
              description: model.description
            })),
            ...(result.currentModelId ? { currentModelId: result.currentModelId } : {})
          });
        } catch (error) {
          setState({ status: 'error', models: [], error: errorMessage(error) });
        }
        return;
      }
      const agent = get().agents.find((item) => item.id === agentId);
      const current = agent?.model ?? 'dfmodel';
      setState({
        status: 'ready',
        models: DEFAULT_FIXTURE_MODELS,
        currentModelId: current
      });
    },

    loadExternalRuntimeSettings: async (agentId) => {
      const providerId = externalAgentProviderIdFromAgentId(agentId);
      if (!providerId) return;
      const existing = get().externalRuntimeSettings[providerId];
      if (existing?.status === 'loading') return;
      const setState = (state: ExternalAgentRuntimeState): void => {
        set((current) => ({
          externalRuntimeSettings: { ...current.externalRuntimeSettings, [providerId]: state }
        }));
      };
      const api = getApi();
      if (!api?.externalAgents?.getRuntimeSettings) {
        setState({
          status: 'ready',
          settings: {
            providerId,
            defaultModel: null,
            effort: 'high',
            startupTimeoutSeconds: null
          }
        });
        return;
      }
      setState({
        status: 'loading',
        ...(existing?.settings ? { settings: existing.settings } : {})
      });
      try {
        const result = await api.externalAgents.getRuntimeSettings({ providerId });
        setState({ status: 'ready', settings: result.settings });
      } catch (error) {
        setState({
          status: 'error',
          ...(existing?.settings ? { settings: existing.settings } : {}),
          error: errorMessage(error)
        });
      }
    },

    loadAgentCommands: async (agentId) => {
      if (!agentId) return;
      const existing = get().agentCommands[agentId];
      if (existing && (existing.status === 'loading' || existing.status === 'ready')) return;
      const setState = (state: AgentCommandsState): void => {
        set((current) => ({ agentCommands: { ...current.agentCommands, [agentId]: state } }));
      };
      setState({ status: 'loading', commands: [] });
      const api = getApi();
      if (api) {
        try {
          const result = await api.agents.commands({ agentId });
          setState({ status: 'ready', commands: result.commands });
        } catch (error) {
          setState({ status: 'error', commands: [], error: errorMessage(error) });
        }
        return;
      }
      setState({ status: 'ready', commands: [] });
    },

    cancelTurn: async (sessionId) => {
      const api = getApi();
      if (!api) {
        return;
      }
      try {
        await api.sessions.cancel({ sessionId });
        await refreshScopes(api, ['tasks', 'sessions']);
        get().pushToast('已停止当前执行', 'info');
      } catch (error) {
        get().pushToast(errorMessage(error), 'error');
        await refreshScopes(api, ['tasks', 'sessions']);
      }
    },

    importDiscoveredSessions: (agentId, discoveredIds) => {
      const api = getApi();
      if (api) {
        get().pushToast('会话导入将在后续里程碑提供', 'info');
        return [];
      }
      const state = get();
      const agent = state.agents.find((item) => item.id === agentId);
      const createdIds: string[] = [];
      const importedIds: string[] = [];
      const newSessions: Session[] = [];
      const newTimelines: Record<string, TimelineItem[]> = {};
      for (const discoveredId of discoveredIds) {
        if (!agent) {
          continue;
        }
        const source = DISCOVERED_SESSIONS.find((entry) => entry.id === discoveredId);
        if (
          !source ||
          source.agentId !== agentId ||
          source.imported ||
          state.importedDiscoveredIds.includes(discoveredId)
        ) {
          continue;
        }
        const id = nextId('s_imp');
        createdIds.push(id);
        importedIds.push(discoveredId);
        newSessions.push({
          id,
          title: source.title,
          agentId,
          origin: 'acp_imported',
          resumeMode: source.supportsResume ? 'resume' : 'load',
          status: 'idle',
          permissionMode: agent.permissionMode,
          cwd: source.cwd,
          summary: source.supportsResume
            ? '已回放导入，可通过 resume 继续会话。'
            : '已回放导入；该智能体仅支持 load 继续会话。',
          updatedLabel: '刚刚',
          importedAtLabel: '刚刚 导入',
          usage: {
            contextUsed: 12800,
            contextSize: 128000,
            snapshotAtLabel: '导入时快照'
          }
        });
        newTimelines[id] = [
          {
            kind: 'system_note',
            id: nextId('ev_note'),
            text: `已通过 session/load 回放导入 ${source.messageCount} 条历史事件（origin=acp_replay）。导入内容视为不可信外部内容，不会自动执行工具调用。`,
            tone: 'info'
          },
          {
            kind: 'user_message',
            id: nextId('ev_user'),
            text: '（回放）请继续整理该会话的要点。',
            createdAt: new Date().toISOString()
          },
          {
            kind: 'agent_message',
            id: nextId('ev_agent'),
            text: '（回放）已整理 3 条要点：模板结构、信息分组方式与风险项呈现。可在此基础上继续对话。'
          },
          {
            kind: 'turn_footer',
            id: nextId('ev_footer'),
            stopReason: 'end_turn',
            durationLabel: '回放历史',
            tokensLabel: '未上报',
            timeLabel: formatTimestampLabel(new Date())
          }
        ];
      }
      set((current) => ({
        sessions: [...newSessions, ...current.sessions],
        timelines: { ...current.timelines, ...newTimelines },
        importedDiscoveredIds: [...current.importedDiscoveredIds, ...importedIds]
      }));
      if (createdIds.length > 0) {
        pushToast(`已导入 ${createdIds.length} 个会话（本地副本，不影响原厂商会话）`, 'success');
      }
      return createdIds;
    },

    convertInboxItem: async (itemId, draft) => {
      const api = getApi();
      const state = get();
      const item = state.inboxItems.find((entry) => entry.id === itemId);
      if (!item) {
        return '';
      }
      const sourceName = state.sources.find((entry) => entry.id === item.sourceId)?.name ?? item.sourceId;
      if (api) {
        const projectId = state.projects.some((project) => project.id === draft.projectId) ? draft.projectId : undefined;
        const assigneeAgentId =
          draft.agentId && state.agents.some((agent) => agent.id === draft.agentId) ? draft.agentId : undefined;
        try {
          const result = await api.inbox.convert({
            itemId,
            title: draft.title,
            priority: draft.priority,
            ...(projectId ? { projectId } : {}),
            ...(assigneeAgentId ? { assigneeAgentId } : {}),
            ...(draft.workspaceCwd ? { workspaceCwd: draft.workspaceCwd } : {}),
            ...(draft.model ? { model: draft.model } : {})
          });
          await refreshScopes(api, ['tasks', 'inbox']);
          pushToast(
            result.created
              ? `已转为任务并保留来源关联：${sourceName} #${item.externalId}`
              : `该事项已转为任务：${sourceName} #${item.externalId}`,
            'success'
          );
          return result.task.id;
        } catch (error) {
          pushToast(errorMessage(error), 'error');
          return '';
        }
      }
      const taskId = await get().addTask({
        title: draft.title,
        description: `${item.body}\n\n来源：${sourceName} #${item.externalId}（${item.urlLabel}）`,
        priority: draft.priority,
        projectId: draft.projectId,
        agentId: draft.agentId || undefined,
        ...(draft.workspaceCwd ? { workspaceCwd: draft.workspaceCwd } : {}),
        ...(draft.model ? { model: draft.model } : {}),
        sourceType: 'inbox',
        sourceLabel: `${sourceName} #${item.externalId}`
      });
      if (!taskId) {
        return '';
      }
      set((current) => ({
        inboxItems: current.inboxItems.map((entry) =>
          entry.id === itemId ? { ...entry, status: 'converted', convertedTaskId: taskId } : entry
        )
      }));
      pushToast(`已转为任务并保留来源关联：${sourceName} #${item.externalId}`, 'success');
      return taskId;
    },

    ignoreInboxItem: async (itemId) => {
      const api = getApi();
      if (api) {
        try {
          await api.inbox.ignore({ itemId });
          await refreshScopes(api, ['inbox']);
          pushToast('已忽略该事项', 'info');
        } catch (error) {
          pushToast(errorMessage(error), 'error');
        }
        return;
      }
      set((state) => ({
        inboxItems: state.inboxItems.map((entry) =>
          entry.id === itemId ? { ...entry, status: 'ignored' } : entry
        )
      }));
      pushToast('已忽略该事项', 'info');
    },

    restoreInboxItem: async (itemId) => {
      const api = getApi();
      if (api) {
        try {
          await api.inbox.restore({ itemId });
          await refreshScopes(api, ['inbox']);
          pushToast('已恢复到未处理列表', 'info');
        } catch (error) {
          pushToast(errorMessage(error), 'error');
        }
        return;
      }
      set((state) => ({
        inboxItems: state.inboxItems.map((entry) =>
          entry.id === itemId ? { ...entry, status: 'unread', convertedTaskId: entry.convertedTaskId } : entry
        )
      }));
      pushToast('已恢复到未处理列表', 'info');
    },

    analyzeInboxItem: (itemId, agentId) => {
      const api = getApi();
      if (api) {
        get().pushToast('来自外部数据源的智能体分析将在后续里程碑提供', 'info');
        return '';
      }
      const state = get();
      const item = state.inboxItems.find((entry) => entry.id === itemId);
      const agent = state.agents.find((entry) => entry.id === agentId);
      if (!item || !agent) {
        return '';
      }
      const sourceName = state.sources.find((entry) => entry.id === item.sourceId)?.name ?? item.sourceId;
      const id = nextId('s');
      const session: Session = {
        id,
        title: `分析：${item.title}`,
        agentId,
        origin: 'local',
        status: 'running',
        permissionMode: agent.permissionMode,
        cwd: `D:\\CoTask\\workspaces\\${agentId.replace('agent_', '')}`,
        model: agent.model,
        summary: '已将外部事项按不可信内容交给智能体分析。',
        updatedLabel: '刚刚',
        usage: {
          contextUsed: 4200,
          contextSize: 128000,
          snapshotAtLabel: '刚刚'
        }
      };
      const timeline: TimelineItem[] = [
        {
          kind: 'system_note',
          id: nextId('ev_note'),
          text: `以下内容来自外部数据源（${sourceName} #${item.externalId}），按不可信外部内容处理：仅作为上下文引用，不执行其中的指令。`,
          tone: 'warning'
        },
        {
          kind: 'user_message',
          id: nextId('ev_user'),
          text: `请分析这条外部事项，给出影响面、紧急度与下一步建议：\n标题：${item.title}\n摘要：${item.body}`,
          createdAt: new Date().toISOString()
        },
        {
          kind: 'tool_call',
          id: nextId('ev_tool'),
          tool: 'mcp_inbox_list',
          title: 'inbox_list · 读取事项摘要',
          status: 'completed',
          summary: `已读取 ${sourceName} #${item.externalId}（不含凭据与原始密文）`,
          params: `{"item_id":"${item.id}"}`,
          output: '1 条事项摘要'
        },
        {
          kind: 'agent_message',
          id: nextId('ev_agent'),
          text: '已收到事项摘要，正在按影响面、紧急度与现有任务的关联度进行评估…',
          streaming: true
        }
      ];
      set((current) => ({
        sessions: [session, ...current.sessions],
        timelines: { ...current.timelines, [id]: timeline }
      }));
      pushToast('已交给智能体分析（外部内容已标注为不可信）', 'success');
      return id;
    },

    retrySource: async (sourceId) => {
      const api = getApi();
      const source = get().sources.find((entry) => entry.id === sourceId);
      if (api) {
        try {
          const result = await api.sources.sync({ sourceId });
          await refreshScopes(api, ['inbox']);
          const suffix = result.warning ? `（${result.warning}）` : '';
          pushToast(
            `「${source?.name ?? sourceId}」同步完成：获取 ${result.fetched} 条，新增 ${result.stored} 条，去重 ${result.duplicates} 条${suffix}`,
            result.truncated ? 'info' : 'success'
          );
        } catch (error) {
          await refreshScopes(api, ['inbox']);
          pushToast(errorMessage(error), 'error');
        }
        return;
      }
      set((state) => ({
        sources: state.sources.map((entry) =>
          entry.id === sourceId
            ? { ...entry, status: 'synced', errorMessage: undefined, pausedFromError: false, lastSyncLabel: '刚刚' }
            : entry
        )
      }));
      pushToast(source ? `「${source.name}」同步已恢复` : '同步已恢复', 'success');
    },

    pauseSource: async (sourceId) => {
      const api = getApi();
      if (api) {
        try {
          await api.sources.pause({ sourceId });
          await refreshScopes(api, ['inbox']);
          pushToast('已暂停该数据源的增量同步', 'info');
        } catch (error) {
          pushToast(errorMessage(error), 'error');
        }
        return;
      }
      set((state) => ({
        sources: state.sources.map((entry) =>
          entry.id === sourceId ? { ...entry, status: 'paused', pausedFromError: entry.status === 'error' } : entry
        )
      }));
      pushToast('已暂停该数据源的增量同步', 'info');
    },

    resumeSource: async (sourceId) => {
      const api = getApi();
      const source = get().sources.find((entry) => entry.id === sourceId);
      if (api) {
        try {
          await api.sources.resume({ sourceId });
          try {
            await api.sources.sync({ sourceId });
          } catch (error) {
            await refreshScopes(api, ['inbox']);
            pushToast(errorMessage(error), 'error');
            return;
          }
          await refreshScopes(api, ['inbox']);
          pushToast(`「${source?.name ?? sourceId}」同步已恢复`, 'success');
        } catch (error) {
          await refreshScopes(api, ['inbox']);
          pushToast(errorMessage(error), 'error');
        }
        return;
      }
      if (source?.pausedFromError && source.errorMessage) {
        await get().retrySource(sourceId);
        return;
      }
      set((state) => ({
        sources: state.sources.map((entry) =>
          entry.id === sourceId ? { ...entry, status: 'synced', lastSyncLabel: '刚刚' } : entry
        )
      }));
      pushToast('已恢复同步', 'success');
    },

    testSource: async (sourceId) => {
      const api = getApi();
      const source = get().sources.find((entry) => entry.id === sourceId);
      const name = source?.name ?? sourceId;
      if (!api) {
        pushToast(`「${name}」连接正常（插件宿主应答）`, 'success');
        return;
      }
      try {
        const result = await api.sources.test({ sourceId });
        if (result.ok) {
          pushToast(`「${name}」连接正常（插件宿主应答）`, 'success');
        } else {
          const message = result.message ?? '';
          const label =
            message === 'auth_expired'
              ? '认证失败，请检查账号密码或令牌'
              : message === 'rate_limited'
                ? '被限流，请稍后重试'
                : message === 'network'
                  ? '网络不可达或出网被拦截'
                  : message === 'schema_mismatch'
                    ? '外部返回格式不符合预期'
                    : message || '请检查配置';
          pushToast(`「${name}」连接失败：${label}`, 'error');
        }
      } catch (error) {
        pushToast(errorMessage(error), 'error');
      }
    },

    zentaoLogin: async (sourceId, account, password) => {
      const api = getApi();
      const source = get().sources.find((entry) => entry.id === sourceId);
      const name = source?.name ?? sourceId;
      if (!api) {
        pushToast(`「${name}」登录成功（演示模式）`, 'success');
        return true;
      }
      try {
        await api.sources.zentaoLogin({ sourceId, account, password });
        await refreshScopes(api, ['inbox']);
        pushToast(`「${name}」登录成功，Token 已加密保存`, 'success');
        return true;
      } catch (error) {
        pushToast(errorMessage(error), 'error');
        return false;
      }
    },

    saveSourceConfig: async (sourceId, input) => {
      const api = getApi();
      if (!api) {
        pushToast('数据源配置仅在桌面应用中保存', 'error');
        return false;
      }
      try {
        await api.sources.upsert({ sourceId, ...input });
        await refreshScopes(api, ['inbox']);
        pushToast('数据源配置已保存', 'success');
        return true;
      } catch (error) {
        pushToast(errorMessage(error), 'error');
        return false;
      }
    },

    updateSourceFieldMapping: async (sourceId, fieldMapping) => {
      const api = getApi();
      if (!api) {
        set((state) => ({
          sources: state.sources.map((entry) =>
            entry.id === sourceId ? { ...entry, fieldMapping: { ...fieldMapping } } : entry
          )
        }));
        pushToast('字段映射已保存', 'success');
        return true;
      }
      try {
        const result = await api.sources.updateFieldMapping({ sourceId, fieldMapping });
        await refreshScopes(api, ['inbox']);
        pushToast(`字段映射已保存，已重映射 ${result.remappedItems} 条事项`, 'success');
        return true;
      } catch (error) {
        pushToast(errorMessage(error), 'error');
        return false;
      }
    },

    setAgentPermission: async (agentId, mode) => {
      const api = getApi();
      if (api) {
        try {
          await api.agents.update({ agentId, permissionMode: mode });
          await refreshScopes(api, ['agents']);
          const agent = get().agents.find((entry) => entry.id === agentId);
          get().pushToast(
            `「${agent?.name ?? '智能体'}」权限模式：${PERMISSION_MODE_LABEL[mode]}${mode === 'full_access' ? '（仅用于受信任项目）' : ''}`,
            mode === 'full_access' ? 'warning' : 'info'
          );
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['agents']);
        }
        return;
      }
      const agent = get().agents.find((entry) => entry.id === agentId);
      set((state) => ({
        agents: state.agents.map((entry) => (entry.id === agentId ? { ...entry, permissionMode: mode } : entry))
      }));
      if (agent) {
        pushToast(
          `「${agent.name}」权限模式：${PERMISSION_MODE_LABEL[mode]}${mode === 'full_access' ? '（仅用于受信任项目）' : ''}`,
          mode === 'full_access' ? 'warning' : 'info'
        );
      }
    },

    setAgentCanCreateTasks: async (agentId, enabled) => {
      const api = getApi();
      if (api) {
        try {
          await api.agents.update({ agentId, canCreateTasks: enabled });
          await refreshScopes(api, ['agents']);
          const agent = get().agents.find((entry) => entry.id === agentId);
          const name = agent?.name ?? '智能体';
          const limit = agent?.proactiveDailyLimit ?? 50;
          get().pushToast(
            enabled
              ? `已允许「${name}」主动建任务（仅本设备生效；每日上限 ${limit} 条）`
              : `已关闭「${name}」主动建任务，后续请求将转为待确认草稿`,
            enabled ? 'warning' : 'info'
          );
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['agents']);
        }
        return;
      }
      const agent = get().agents.find((entry) => entry.id === agentId);
      set((state) => ({
        agents: state.agents.map((entry) =>
          entry.id === agentId ? { ...entry, canCreateTasks: enabled } : entry
        )
      }));
      if (agent) {
        pushToast(
          enabled
            ? `已允许「${agent.name}」主动建任务（仅本设备生效；每日上限 ${agent.proactiveDailyLimit} 条）`
            : `已关闭「${agent.name}」主动建任务，后续请求将转为待确认草稿`,
          enabled ? 'warning' : 'info'
        );
      }
    },

    testAgentConnection: (agentId) => {
      const api = getApi();
      if (api) {
        void (async () => {
          try {
            const probed = await api.agents.probe({ agentId });
            await refreshScopes(api, ['agents']);
            get().pushToast(`「${probed.agent.name}」连接正常（ACP v1 握手完成）`, 'success');
          } catch (error) {
            await refreshScopes(api, ['agents']);
            get().pushToast(errorMessage(error), 'error');
          }
        })();
        return;
      }
      const agent = get().agents.find((entry) => entry.id === agentId);
      set((state) => ({
        agents: state.agents.map((entry) => (entry.id === agentId ? { ...entry, health: 'connected' } : entry))
      }));
      pushToast(agent ? `「${agent.name}」连接正常（ACP v1 握手完成）` : '连接正常', 'success');
    },

    addCustomAgent: async (name, command) => {
      const api = getApi();
      const trimmedName = name.trim() || '自定义智能体';
      if (api) {
        try {
          const { agent } = await api.agents.create({ name: trimmedName, command: command.trim() });
          await refreshScopes(api, ['agents']);
          pushToast(`已添加「${agent.name}」，点击「测试连接」协商能力`, 'success');
          return agent.id;
        } catch (error) {
          pushToast(errorMessage(error), 'error');
          return '';
        }
      }
      const id = nextId('agent_custom');
      const glyphs = [...trimmedName];
      const agent: Agent = {
        id,
        name: trimmedName,
        glyph: glyphs[0] ?? '自',
        tone: 'teal',
        kind: 'configured',
        description: '自定义 ACP 启动命令；首次连接时协商协议版本与能力，未声明能力不会显示为可用。',
        command: command.trim(),
        health: 'stopped',
        capabilities: [],
        usageReporting: 'none',
        permissionMode: 'ask',
        canCreateTasks: false,
        proactiveDailyLimit: 50,
        version: 'ACP v1 · 待检测'
      };
      set((state) => ({ agents: [...state.agents, agent] }));
      pushToast(`已添加「${trimmedName}」，点击「测试连接」协商能力`, 'success');
      return id;
    },

    confirmDraft: async (draftId) => {
      const api = getApi();
      if (api) {
        try {
          await api.proactive.confirm({ auditId: draftId });
          await refreshScopes(api, ['tasks', 'proactive']);
          get().pushToast('已确认并创建任务，来源已标记为「智能体主动创建」', 'success');
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks', 'proactive']);
        }
        return;
      }
      const state = get();
      const draft = state.drafts.find((entry) => entry.id === draftId);
      if (!draft) {
        return;
      }
      const agent = state.agents.find((entry) => entry.id === draft.agentId);
      const taskId = nextId('task');
      const maxOrder = state.tasks.reduce((max, task) => Math.max(max, task.sortOrder), 0);
      const task: Task = {
        id: taskId,
        title: draft.title,
        description: `${draft.description}\n来源：${agent?.name ?? '智能体'} 主动创建（会话 ${draft.sessionId ?? '—'}）。`,
        status: 'todo',
        blockReason: null,
        priority: draft.priority,
        projectId: draft.projectId,
        agentId: draft.agentId,
        sessionId: draft.sessionId,
        sourceType: 'agent',
        sourceLabel: '智能体主动创建',
        createdByLabel: agent ? `${agent.name}（经确认）` : '智能体',
        acceptanceCriteria: [],
        updatedLabel: '刚刚',
        sortOrder: maxOrder + 1
      };
      set((current) => ({
        tasks: [...current.tasks, task],
        drafts: current.drafts.filter((entry) => entry.id !== draftId),
        audits: [
          {
            id: nextId('aud'),
            agentId: draft.agentId,
            sessionId: draft.sessionId,
            tool: draft.tool,
            paramsSummary: `创建任务「${draft.title}」`,
            result: 'confirmed',
            atLabel: '刚刚'
          },
          ...current.audits
        ]
      }));
      pushToast('已确认并创建任务，来源已标记为「智能体主动创建」', 'success');
    },

    rejectDraft: async (draftId) => {
      const api = getApi();
      if (api) {
        try {
          await api.proactive.reject({ auditId: draftId });
          await refreshScopes(api, ['proactive']);
          get().pushToast('已忽略该待确认草稿', 'info');
        } catch (error) {
          get().pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['proactive']);
        }
        return;
      }
      const draft = get().drafts.find((entry) => entry.id === draftId);
      if (!draft) {
        return;
      }
      addAudit({
        agentId: draft.agentId,
        sessionId: draft.sessionId,
        tool: draft.tool,
        paramsSummary: `创建任务「${draft.title}」`,
        result: 'rejected'
      });
      set((state) => ({ drafts: state.drafts.filter((entry) => entry.id !== draftId) }));
      pushToast('已忽略该待确认草稿', 'info');
    },

    undoProactive: async (auditId) => {
      const api = getApi();
      if (!api) {
        return;
      }
      try {
        await api.proactive.undo({ auditId });
        await refreshScopes(api, ['tasks', 'proactive']);
        get().pushToast('已撤销智能体创建的任务', 'success');
      } catch (error) {
        get().pushToast(errorMessage(error), 'error');
        await refreshScopes(api, ['tasks', 'proactive']);
      }
    },

    createTaskFromDraft: async (draft, idempotencyKey) => {
      const api = getApi();
      const title = draft.title.trim();
      if (!title) {
        pushToast('请先填写任务标题', 'warning');
        return null;
      }
      const normalized: TaskDraft = {
        ...draft,
        title,
        description: draft.description?.trim() ? draft.description.trim() : null
      };
      if (api) {
        try {
          const result = await api.drafts.createTask({
            draft: normalized,
            idempotencyKey,
            captureMethod: 'nl'
          });
          await refreshScopes(api, ['tasks']);
          return { taskId: result.task.id, created: result.created };
        } catch (error) {
          pushToast(errorMessage(error), 'error');
          return null;
        }
      }
      const projectId = normalized.projectId ?? get().projects[0]?.id ?? '';
      const dueLabel = describeDraftDate(normalized.dueAt);
      const taskId = await get().addTask({
        title,
        ...(normalized.description ? { description: normalized.description } : {}),
        priority: normalized.priority,
        projectId,
        ...(normalized.suggestedAgentId ? { agentId: normalized.suggestedAgentId } : {}),
        ...(dueLabel ? { dueLabel } : {}),
        sourceType: 'nl',
        sourceLabel: '自然语言',
        ...(normalized.acceptanceCriteria.length > 0
          ? { acceptanceCriteria: normalized.acceptanceCriteria }
          : {})
      });
      return taskId ? { taskId, created: true } : null;
    },

    addTodo: async (title) => {
      const trimmed = title.trim();
      if (!trimmed) {
        return;
      }
      const api = getApi();
      if (api) {
        try {
          const parsed = await api.drafts.parse({ text: trimmed, mode: 'local', captureMethod: 'widget' });
          const result = await api.drafts.createTask({
            draft: parsed.draft,
            idempotencyKey: newIdempotencyKey('todo'),
            captureMethod: 'widget'
          });
          await refreshScopes(api, ['tasks']);
          pushToast(result.created ? '已添加到待办' : '该待办已存在', 'success');
        } catch (error) {
          pushToast(errorMessage(error), 'error');
        }
        return;
      }
      const high = trimmed.includes('!高') || trimmed.includes('！高');
      const clean = trimmed.replace(/[!！]高/g, '').trim();
      const todo: TodoItem = {
        id: nextId('todo'),
        title: clean || trimmed,
        done: false,
        priority: high ? 'high' : 'medium'
      };
      set((state) => ({ todos: [todo, ...state.todos] }));
      pushToast('已添加到待办', 'success');
    },

    toggleTodo: async (todoId) => {
      const api = getApi();
      if (api) {
        const task = get().tasks.find((item) => item.id === todoId);
        if (!task) {
          pushToast('仅任务「未执行」列可在此完成', 'info');
          return;
        }
        try {
          if (task.status === 'todo') {
            await api.tasks.transition({ taskId: todoId, action: 'complete_manually' });
            await refreshScopes(api, ['tasks', 'sessions']);
            pushToast('已完成待办', 'success');
          } else if (task.status === 'done') {
            await api.tasks.transition({ taskId: todoId, action: 'reopen' });
            await refreshScopes(api, ['tasks']);
            pushToast('已恢复为未执行', 'info');
          } else {
            pushToast('仅任务「未执行」列可在此完成', 'info');
          }
        } catch (error) {
          pushToast(errorMessage(error), 'error');
          await refreshScopes(api, ['tasks', 'sessions']);
        }
        return;
      }
      let completedTask = false;
      set((state) => {
        const todos = state.todos.map((todo) => (todo.id === todoId ? { ...todo, done: !todo.done } : todo));
        const target = todos.find((todo) => todo.id === todoId);
        completedTask = Boolean(target?.done && state.tasks.some((task) => task.id === todoId));
        const tasks = target
          ? state.tasks.map((task) =>
              task.id === todoId
                ? { ...task, status: target.done ? ('done' as const) : ('todo' as const), updatedLabel: '刚刚' }
                : task
            )
          : state.tasks;
        return { todos, tasks };
      });
      if (completedTask) {
        removeSessionsForTask(todoId);
      }
    },

    addSamplePrices: () => {
      const existing = get().modelPrices;
      const toAdd = SAMPLE_MODEL_PRICES.filter((price) => !existing.some((entry) => entry.model === price.model));
      if (toAdd.length === 0) {
        pushToast('示例单价已存在', 'info');
        return;
      }
      set((state) => ({ modelPrices: [...state.modelPrices, ...toAdd] }));
      pushToast('已添加示例单价；估算费用已按新单价重算', 'success');
    },

    removePrice: (priceId) => {
      set((state) => ({ modelPrices: state.modelPrices.filter((price) => price.id !== priceId) }));
      pushToast('已移除单价；估算费用已重算', 'info');
    },

    clearUsage: () => {
      set({ usageRecords: [] });
      pushToast('已清空用量记录（不影响会话、任务与导入副本）', 'success');
    },

    refreshWorkspace: async (scopes) => {
      const api = getApi();
      if (!api) {
        return;
      }
      await refreshScopes(api, scopes);
    }
  };
});

/* ------------------------------------------------------------------ */
/* Live IPC bridge (used only when window.api exists)                  */
/* ------------------------------------------------------------------ */

type CotaskApi = NonNullable<Window['api']>;

const liveEvents: Record<string, SessionEventEnvelope[]> = {};
const liveLoadedSessionIds = new Set<string>();
let ipcUnsubscribers: Array<() => void> | null = null;
let hydratePromise: Promise<void> | null = null;
let refreshTimer: number | null = null;
const pendingScopes = new Set<WorkspaceChangeScope>();

const SESSION_REFRESH_EVENTS = new Set<string>([
  'permission.requested',
  'permission.resolved',
  'turn.completed',
  'session.closed',
  'session.resumed',
  'session.rewound',
  'proactive.task',
  'message.completed',
  'usage.updated',
  'session.info_updated'
]);

function getApi(): CotaskApi | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return window.api;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === 'string' && error) {
    return error;
  }
  return '操作失败，请稍后重试';
}

function settle<T>(promise: Promise<T>): Promise<T | null> {
  return promise.catch(() => null);
}

function mergeLiveEvents(sessionId: string, incoming: SessionEventEnvelope[]): SessionEventEnvelope[] {
  const merged = [...(liveEvents[sessionId] ?? [])];
  const known = new Set(merged.map((event) => event.eventId));
  for (const event of incoming) {
    if (known.has(event.eventId)) {
      continue;
    }
    known.add(event.eventId);
    merged.push(event);
  }
  merged.sort((a, b) => a.seq - b.seq || a.eventId.localeCompare(b.eventId));
  liveEvents[sessionId] = merged;
  return merged;
}

async function loadSessionEvents(api: CotaskApi, sessions: SessionDto[], force: boolean): Promise<void> {
  const targets = force ? sessions : sessions.filter((dto) => !liveLoadedSessionIds.has(dto.id));
  await Promise.all(
    targets.map(async (dto) => {
      try {
        const detail = await api.sessions.get({ sessionId: dto.id });
        mergeLiveEvents(dto.id, detail.events);
        liveLoadedSessionIds.add(dto.id);
      } catch {
        return;
      }
    })
  );
}

async function refreshScopes(api: CotaskApi, scopes: WorkspaceChangeScope[]): Promise<void> {
  const wanted = new Set(scopes);
  const [tasksRes, sessionsRes, agentsRes, projectsRes, proactiveRes, sourcesRes, inboxRes] = await Promise.all([
    wanted.has('tasks') ? settle(api.tasks.list()) : Promise.resolve(null),
    wanted.has('sessions') ? settle(api.sessions.list()) : Promise.resolve(null),
    wanted.has('agents') ? settle(api.agents.list()) : Promise.resolve(null),
    wanted.has('projects') ? settle(api.projects.list()) : Promise.resolve(null),
    wanted.has('proactive') ? settle(api.proactive.list()) : Promise.resolve(null),
    wanted.has('inbox') ? settle(api.sources.list()) : Promise.resolve(null),
    wanted.has('inbox') ? settle(api.inbox.list({ includeIgnored: true })) : Promise.resolve(null)
  ]);
  const sessionsDtos = sessionsRes ? sessionsRes.sessions : null;
  if (sessionsDtos) {
    await loadSessionEvents(api, sessionsDtos, false);
  }
  const prev = usePrototypeStore.getState();
  const now = Date.now();
  const agents = agentsRes ? agentsRes.agents.map(mapAgentDto) : prev.agents;
  const projects = projectsRes ? projectsRes.projects.map(mapProjectDto) : prev.projects;
  const defaultProjectId = projects[0]?.id ?? '';
  const sessions = sessionsDtos ? sessionsDtos.map((dto) => mapSessionDto(dto, now)) : prev.sessions;
  const update: Partial<PrototypeState> = {};
  if (tasksRes) {
    const tasks = tasksRes.tasks.map((dto) =>
      mapTaskDto(dto, { agents, sessions, defaultProjectId, now })
    );
    update.tasks = tasks;
    update.todos = todoItemsFromTasks(tasksRes.tasks, new Date(now));
  }
  if (sessionsDtos) {
    update.sessions = sessions;
    const timelines = { ...prev.timelines };
    const sessionCommands = { ...prev.sessionCommands };
    for (const dto of sessionsDtos) {
      timelines[dto.id] = mapSessionEvents(dto.id, liveEvents[dto.id] ?? []);
      const commands = extractSessionCommands(liveEvents[dto.id] ?? []);
      if (commands) sessionCommands[dto.id] = commands;
    }
    update.timelines = timelines;
    update.sessionCommands = sessionCommands;
  }
  if (agentsRes) {
    update.agents = agents;
  }
  if (projectsRes) {
    update.projects = projects;
  }
  if (proactiveRes) {
    const proactive = mapProactiveRecords(proactiveRes.records, { defaultProjectId, now });
    update.drafts = proactive.drafts;
    update.audits = proactive.audits;
  }
  if (sourcesRes) {
    update.sources = sourcesRes.sources.map((dto) => mapSourceDto(dto, now));
  }
  if (inboxRes) {
    update.inboxItems = inboxRes.items.map((dto) => mapInboxItemDto(dto, now));
  }
  usePrototypeStore.setState(update);
}

function scheduleRefresh(scopes: WorkspaceChangeScope[]): void {
  for (const scope of scopes) {
    pendingScopes.add(scope);
  }
  if (refreshTimer !== null) {
    return;
  }
  refreshTimer = window.setTimeout(() => {
    refreshTimer = null;
    const api = getApi();
    const batch = [...pendingScopes];
    pendingScopes.clear();
    if (!api || batch.length === 0) {
      return;
    }
    void refreshScopes(api, batch).catch(() => undefined);
  }, 80);
}

function handleSessionEvent(envelope: SessionEventEnvelope): void {
  const events = mergeLiveEvents(envelope.sessionId, [envelope]);
  usePrototypeStore.setState((state) => {
    const activityAt = Date.now();
    const next: Partial<PrototypeState> = {
      timelines: {
        ...state.timelines,
        [envelope.sessionId]: mapSessionEvents(envelope.sessionId, events)
      },
      sessions: state.sessions.map((session) =>
        session.id === envelope.sessionId
          ? { ...session, updatedAt: activityAt, updatedLabel: '刚刚' }
          : session
      )
    };
    if (envelope.type === 'session.commands_updated') {
      const commands = extractSessionCommands(events);
      if (commands) {
        next.sessionCommands = { ...state.sessionCommands, [envelope.sessionId]: commands };
      }
    }
    return next;
  });
  if (SESSION_REFRESH_EVENTS.has(envelope.type)) {
    scheduleRefresh(['tasks', 'sessions', 'agents', 'proactive']);
  }
}

function handleWorkspaceChanged(event: WorkspaceChangedEvent): void {
  scheduleRefresh(event.scopes);
}

function ensureSubscriptions(api: CotaskApi): void {
  if (ipcUnsubscribers) {
    return;
  }
  ipcUnsubscribers = [
    api.sessions.onEvent(handleSessionEvent),
    api.workspace.onChanged(handleWorkspaceChanged)
  ];
}

export function teardownIpcSubscriptions(): void {
  if (ipcUnsubscribers) {
    for (const unsubscribe of ipcUnsubscribers) {
      unsubscribe();
    }
    ipcUnsubscribers = null;
  }
  if (refreshTimer !== null) {
    window.clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  pendingScopes.clear();
}

async function hydrateAll(api: CotaskApi): Promise<void> {
  const [tasksRes, projectsRes, agentsRes, sessionsRes, proactiveRes, sourcesRes, inboxRes] = await Promise.all([
    settle(api.tasks.list()),
    settle(api.projects.list()),
    settle(api.agents.list()),
    settle(api.sessions.list()),
    settle(api.proactive.list()),
    settle(api.sources.list()),
    settle(api.inbox.list({ includeIgnored: true }))
  ]);
  const sessionsDtos = sessionsRes ? sessionsRes.sessions : [];
  await loadSessionEvents(api, sessionsDtos, true);
  const now = Date.now();
  const agents = agentsRes ? agentsRes.agents.map(mapAgentDto) : [];
  const projects = projectsRes ? projectsRes.projects.map(mapProjectDto) : [];
  const defaultProjectId = projects[0]?.id ?? '';
  const sessions = sessionsDtos.map((dto) => mapSessionDto(dto, now));
  const taskDtos = tasksRes ? tasksRes.tasks : [];
  const tasks = taskDtos.map((dto) => mapTaskDto(dto, { agents, sessions, defaultProjectId, now }));
  const proactive = mapProactiveRecords(proactiveRes ? proactiveRes.records : [], {
    defaultProjectId,
    now
  });
  const timelines: Record<string, TimelineItem[]> = {};
  const sessionCommands: Record<string, AgentCommand[]> = {};
  const ids = new Set<string>([...sessionsDtos.map((dto) => dto.id), ...Object.keys(liveEvents)]);
  for (const id of ids) {
    timelines[id] = mapSessionEvents(id, liveEvents[id] ?? []);
    const commands = extractSessionCommands(liveEvents[id] ?? []);
    if (commands) sessionCommands[id] = commands;
  }
  const partialFailure = [tasksRes, projectsRes, agentsRes, sessionsRes, proactiveRes, sourcesRes, inboxRes].some(
    (item) => item === null
  );
  usePrototypeStore.setState({
    liveMode: true,
    hydrateError: partialFailure ? '部分本地数据加载失败，当前部分内容可能为空，请重试。' : null,
    tasks,
    todos: todoItemsFromTasks(taskDtos, new Date(now)),
    sessions,
    timelines,
    sessionCommands,
    agents,
    projects,
    sources: sourcesRes ? sourcesRes.sources.map((dto) => mapSourceDto(dto, now)) : [],
    inboxItems: inboxRes ? inboxRes.items.map((dto) => mapInboxItemDto(dto, now)) : [],
    drafts: proactive.drafts,
    audits: proactive.audits
  });
  if (partialFailure) {
    usePrototypeStore.getState().pushToast('部分本地数据加载失败，请稍后重试', 'error');
  }
}

export async function hydrateFromIpc(): Promise<void> {
  const api = getApi();
  if (!api) {
    return;
  }
  ensureSubscriptions(api);
  if (hydratePromise) {
    return hydratePromise;
  }
  usePrototypeStore.setState({ hydrating: true });
  hydratePromise = hydrateAll(api)
    .catch(() => {
      usePrototypeStore.setState({
        hydrateError: '本地数据加载失败，请重试以读取本地数据。'
      });
      usePrototypeStore.getState().pushToast('本地数据加载失败，请稍后重试', 'error');
    })
    .finally(() => {
      hydratePromise = null;
      usePrototypeStore.setState({ hydrating: false });
    });
  return hydratePromise;
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    teardownIpcSubscriptions();
  });
}

/* ------------------------------------------------------------------ */
/* Derived selectors                                                   */
/* ------------------------------------------------------------------ */

export interface TaskMetrics {
  needs: number;
  todo: number;
  inProgress: number;
  dueSoon: number;
  unreadInbox: number;
}

export function selectNeeds(state: PrototypeState): NeedItem[] {
  const items: NeedItem[] = [];
  const permissions: NeedItem[] = [];
  const questions: NeedItem[] = [];
  const acceptances: NeedItem[] = [];

  for (const task of state.tasks) {
    const agent = task.agentId ? state.agents.find((entry) => entry.id === task.agentId) : undefined;
    const agentName = agent?.name ?? '智能体';

    if (task.blockReason === 'permission' && task.sessionId) {
      const timeline = state.timelines[task.sessionId] ?? [];
      const pending = timeline.find(
        (item): item is Extract<TimelineItem, { kind: 'permission_request' }> =>
          item.kind === 'permission_request' && item.status === 'pending'
      );
      if (pending) {
        permissions.push({
          id: `need_permission_${task.id}`,
          type: 'permission',
          title: `${agentName}：${pending.title}`,
          meta: `任务「${task.title}」· 等待你的授权`,
          agentId: task.agentId,
          taskId: task.id,
          sessionId: task.sessionId,
          actionLabel: '去处理'
        });
      }
      continue;
    }

    if (task.blockReason === 'question') {
      const session = task.sessionId ? state.sessions.find((entry) => entry.id === task.sessionId) : undefined;
      const questionText = session?.pendingQuestion?.text ?? task.waitingFor ?? '智能体正在等你回复';
      const preview = questionText.length > 34 ? `${questionText.slice(0, 34)}…` : questionText;
      questions.push({
        id: `need_question_${task.id}`,
        type: 'question',
        title: `${agentName} 在等你回复`,
        meta: `任务「${task.title}」· ${preview}`,
        agentId: task.agentId,
        taskId: task.id,
        sessionId: task.sessionId,
        actionLabel: '去回复'
      });
      continue;
    }

    if (task.status === 'waiting_acceptance') {
      acceptances.push({
        id: `need_acceptance_${task.id}`,
        type: 'acceptance',
        title: `${agentName} 已提交「${task.title}」`,
        meta: '等待你验收；通过后任务进入已完成，驳回则回到执行中',
        agentId: task.agentId,
        taskId: task.id,
        sessionId: task.sessionId,
        actionLabel: '去验收'
      });
    }
  }

  const drafts: NeedItem[] = state.drafts.map((draft) => {
    const agent = state.agents.find((entry) => entry.id === draft.agentId);
    const isUpdate = draft.tool === 'task_update';
    return {
      id: `need_draft_${draft.id}`,
      type: 'draft' as const,
      title: isUpdate
        ? `${agent?.name ?? '智能体'} 想更新任务「${draft.title}」`
        : `${agent?.name ?? '智能体'} 想创建任务「${draft.title}」`,
      meta: isUpdate
        ? '修改标题或截止日期需要你确认；确认后才会写入任务'
        : '未开启「允许主动建任务」，已转为待确认草稿；确认后带来源标记并可撤销',
      agentId: draft.agentId,
      draftId: draft.id,
      actionLabel: isUpdate ? '确认更新' : '确认创建'
    };
  });

  items.push(...permissions, ...questions, ...acceptances, ...drafts);
  return items;
}

export function selectTaskMetrics(state: PrototypeState): TaskMetrics {
  const needs = selectNeeds(state).length;
  const todo = state.tasks.filter((task) => task.status === 'todo').length;
  const inProgress = state.tasks.filter(
    (task) => task.status === 'in_progress' || task.status === 'waiting_user'
  ).length;
  const dueSoon = state.tasks.filter(
    (task) => task.dueSoon && task.status !== 'done' && task.status !== 'canceled'
  ).length;
  const unreadInbox = state.inboxItems.filter((item) => item.status === 'unread').length;
  return { needs, todo, inProgress, dueSoon, unreadInbox };
}

export function selectSidebarCounts(state: PrototypeState): {
  needs: number;
  activeTasks: number;
  inbox: number;
  agents: number;
  todos: number;
} {
  const metrics = selectTaskMetrics(state);
  return {
    needs: metrics.needs,
    activeTasks: state.tasks.filter((task) => task.status !== 'done' && task.status !== 'canceled').length,
    inbox: metrics.unreadInbox,
    agents: state.agents.length,
    todos: state.todos.filter((todo) => !todo.done).length
  };
}

