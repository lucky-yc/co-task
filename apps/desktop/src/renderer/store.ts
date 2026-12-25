import { create } from 'zustand';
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
  PermissionStatus,
  Priority,
  ProactiveDraft,
  Session,
  Task,
  TaskSourceType,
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
  SAMPLE_MODEL_PRICES,
  SESSIONS,
  TASKS,
  TIMELINES,
  TODOS,
  buildUsageRecords
} from './fixtures/data';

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

export interface AddTaskInput {
  title: string;
  description?: string;
  priority: Priority;
  projectId: string;
  agentId?: string;
  dueLabel?: string;
  dueSoon?: boolean;
  sourceType: TaskSourceType;
  sourceLabel: string;
  acceptanceCriteria?: string[];
}

export interface PrototypeState {
  tasks: Task[];
  sessions: Session[];
  timelines: Record<string, TimelineItem[]>;
  inboxItems: InboxItem[];
  sources: InboxSource[];
  agents: Agent[];
  drafts: ProactiveDraft[];
  audits: AuditRecord[];
  todos: TodoItem[];
  usageRecords: UsageRecord[];
  modelPrices: ModelPrice[];
  importedDiscoveredIds: string[];
  toasts: ToastMessage[];

  /* tasks */
  addTask: (input: AddTaskInput) => string;
  startTask: (taskId: string) => void;
  cancelTask: (taskId: string) => void;
  acceptTask: (taskId: string) => void;
  rejectAcceptance: (taskId: string) => void;
  reopenTask: (taskId: string) => void;

  /* session permissions & conversation */
  resolvePermission: (sessionId: string, eventId: string, decision: Exclude<PermissionStatus, 'pending'>) => void;
  replyToQuestion: (sessionId: string, text: string) => void;
  sendMessage: (sessionId: string, text: string) => void;
  startSession: (agentId: string) => string;
  importDiscoveredSessions: (agentId: string, discoveredIds: string[]) => string[];

  /* inbox */
  convertInboxItem: (itemId: string, draft: InboxConvertDraft) => string;
  ignoreInboxItem: (itemId: string) => void;
  restoreInboxItem: (itemId: string) => void;
  analyzeInboxItem: (itemId: string, agentId: string) => string;
  retrySource: (sourceId: InboxSourceId) => void;
  pauseSource: (sourceId: InboxSourceId) => void;
  resumeSource: (sourceId: InboxSourceId) => void;

  /* agents */
  setAgentPermission: (agentId: string, mode: PermissionMode) => void;
  setAgentCanCreateTasks: (agentId: string, enabled: boolean) => void;
  testAgentConnection: (agentId: string) => void;
  addCustomAgent: (name: string, command: string) => string;

  /* proactive drafts */
  confirmDraft: (draftId: string) => void;
  rejectDraft: (draftId: string) => void;

  /* todos */
  addTodo: (title: string) => void;
  toggleTodo: (todoId: string) => void;

  /* usage */
  addSamplePrices: () => void;
  removePrice: (priceId: string) => void;
  clearUsage: () => void;

  /* toasts */
  pushToast: (text: string, tone?: ToastTone) => void;
  dismissToast: (toastId: string) => void;
}

function cloneInitial<T>(value: T): T {
  return structuredClone(value);
}

export const usePrototypeStore = create<PrototypeState>((set, get) => {
  const pushToast = (text: string, tone: ToastTone = 'info'): void => {
    const id = nextId('toast');
    const toast: ToastMessage = { id, text, tone };
    set((state) => ({ toasts: [...state.toasts.slice(-3), toast] }));
    window.setTimeout(() => {
      get().dismissToast(id);
    }, 4200);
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

  const addAudit = (record: Omit<AuditRecord, 'id' | 'atLabel'>): void => {
    set((state) => ({
      audits: [{ ...record, id: nextId('aud'), atLabel: '刚刚' }, ...state.audits]
    }));
  };

  return {
    tasks: cloneInitial(TASKS),
    sessions: cloneInitial(SESSIONS),
    timelines: cloneInitial(TIMELINES),
    inboxItems: cloneInitial(INBOX_ITEMS),
    sources: cloneInitial(INBOX_SOURCES),
    agents: cloneInitial(AGENTS),
    drafts: cloneInitial(PROACTIVE_DRAFTS),
    audits: cloneInitial(AUDIT_RECORDS),
    todos: cloneInitial(TODOS),
    usageRecords: buildUsageRecords(),
    modelPrices: cloneInitial(INITIAL_MODEL_PRICES),
    importedDiscoveredIds: [],
    toasts: [],

    pushToast,
    dismissToast: (toastId) => {
      set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== toastId) }));
    },

    addTask: (input) => {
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
        dueLabel: input.dueLabel,
        dueSoon: input.dueSoon ?? false,
        sourceType: input.sourceType,
        sourceLabel: input.sourceLabel,
        createdByLabel: '我',
        acceptanceCriteria: input.acceptanceCriteria ?? [],
        updatedLabel: '刚刚',
        sortOrder: maxOrder + 1
      };
      set((state) => ({ tasks: [...state.tasks, task] }));
      return id;
    },

    startTask: (taskId) => {
      patchTask(taskId, (task) => ({
        ...task,
        status: 'in_progress',
        blockReason: null,
        waitingFor: undefined,
        updatedLabel: '刚刚'
      }));
      pushToast('任务已开始执行', 'success');
    },

    cancelTask: (taskId) => {
      patchTask(taskId, (task) => ({
        ...task,
        status: 'canceled',
        blockReason: null,
        waitingFor: undefined,
        updatedLabel: '刚刚'
      }));
      pushToast('任务已取消', 'info');
    },

    acceptTask: (taskId) => {
      patchTask(taskId, (task) => ({
        ...task,
        status: 'done',
        blockReason: null,
        waitingFor: undefined,
        acceptanceMethod: '验收通过',
        updatedLabel: '刚刚'
      }));
      pushToast('已验收通过，任务移到「已完成」', 'success');
    },

    rejectAcceptance: (taskId) => {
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

    reopenTask: (taskId) => {
      patchTask(taskId, (task) => ({
        ...task,
        status: 'in_progress',
        blockReason: null,
        waitingFor: undefined,
        acceptanceMethod: undefined,
        updatedLabel: '刚刚'
      }));
      pushToast('任务已重新打开并回到「执行中」', 'info');
    },

    resolvePermission: (sessionId, eventId, decision) => {
      const state = get();
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) {
        return;
      }
      patchTimeline(sessionId, (items) =>
        items.map((item) =>
          item.kind === 'permission_request' && item.id === eventId ? { ...item, status: decision } : item
        )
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
          updatedLabel: '刚刚'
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
        updatedLabel: '刚刚'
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

    replyToQuestion: (sessionId, text) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }
      const state = get();
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) {
        return;
      }
      patchTimeline(sessionId, (items) => [
        ...items,
        { kind: 'user_message', id: nextId('ev_user'), text: trimmed },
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
        updatedLabel: '刚刚'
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

    sendMessage: (sessionId, text) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }
      const state = get();
      const session = state.sessions.find((item) => item.id === sessionId);
      if (!session) {
        return;
      }
      if (session.status === 'waiting_user' && session.pendingQuestion) {
        get().replyToQuestion(sessionId, trimmed);
        return;
      }
      patchTimeline(sessionId, (items) => [
        ...items,
        { kind: 'user_message', id: nextId('ev_user'), text: trimmed }
      ]);
      patchSession(sessionId, (item) => ({
        ...item,
        status: 'running',
        updatedLabel: '刚刚'
      }));
    },

    startSession: (agentId) => {
      const state = get();
      const agent = state.agents.find((item) => item.id === agentId);
      const id = nextId('s');
      const session: Session = {
        id,
        title: agent ? `新会话 · ${agent.name}` : '新会话',
        agentId,
        origin: 'local',
        status: 'idle',
        permissionMode: agent?.permissionMode ?? 'ask',
        cwd: `D:\\CoTask\\workspaces\\${agentId.replace('agent_', '')}`,
        model: agent?.model,
        summary: '新建会话，等待你的第一条消息。',
        updatedLabel: '刚刚',
        usage: {
          contextUsed: 0,
          contextSize: agent?.usageReporting === 'usage_update' ? 128000 : undefined,
          snapshotAtLabel: '刚刚'
        }
      };
      set((current) => ({
        sessions: [session, ...current.sessions],
        timelines: { ...current.timelines, [id]: [] }
      }));
      pushToast(agent ? `已为「${agent.name}」新建会话` : '已新建会话', 'success');
      return id;
    },

    importDiscoveredSessions: (agentId, discoveredIds) => {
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
          { kind: 'user_message', id: nextId('ev_user'), text: '（回放）请继续整理该会话的要点。' },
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
            tokensLabel: '未上报'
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

    convertInboxItem: (itemId, draft) => {
      const state = get();
      const item = state.inboxItems.find((entry) => entry.id === itemId);
      if (!item) {
        return '';
      }
      const sourceName = state.sources.find((entry) => entry.id === item.sourceId)?.name ?? item.sourceId;
      const taskId = get().addTask({
        title: draft.title,
        description: `${item.body}\n\n来源：${sourceName} #${item.externalId}（${item.urlLabel}）`,
        priority: draft.priority,
        projectId: draft.projectId,
        agentId: draft.agentId || undefined,
        sourceType: 'inbox',
        sourceLabel: `${sourceName} #${item.externalId}`
      });
      set((current) => ({
        inboxItems: current.inboxItems.map((entry) =>
          entry.id === itemId ? { ...entry, status: 'converted', convertedTaskId: taskId } : entry
        )
      }));
      pushToast(`已转为任务并保留来源关联：${sourceName} #${item.externalId}`, 'success');
      return taskId;
    },

    ignoreInboxItem: (itemId) => {
      set((state) => ({
        inboxItems: state.inboxItems.map((entry) =>
          entry.id === itemId ? { ...entry, status: 'ignored' } : entry
        )
      }));
      pushToast('已忽略该事项', 'info');
    },

    restoreInboxItem: (itemId) => {
      set((state) => ({
        inboxItems: state.inboxItems.map((entry) =>
          entry.id === itemId ? { ...entry, status: 'unread', convertedTaskId: entry.convertedTaskId } : entry
        )
      }));
      pushToast('已恢复到未处理列表', 'info');
    },

    analyzeInboxItem: (itemId, agentId) => {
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
          text: `请分析这条外部事项，给出影响面、紧急度与下一步建议：\n标题：${item.title}\n摘要：${item.body}`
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

    retrySource: (sourceId) => {
      const source = get().sources.find((entry) => entry.id === sourceId);
      set((state) => ({
        sources: state.sources.map((entry) =>
          entry.id === sourceId
            ? { ...entry, status: 'synced', errorMessage: undefined, pausedFromError: false, lastSyncLabel: '刚刚' }
            : entry
        )
      }));
      pushToast(source ? `「${source.name}」同步已恢复` : '同步已恢复', 'success');
    },

    pauseSource: (sourceId) => {
      set((state) => ({
        sources: state.sources.map((entry) =>
          entry.id === sourceId ? { ...entry, status: 'paused', pausedFromError: entry.status === 'error' } : entry
        )
      }));
      pushToast('已暂停该数据源的增量同步', 'info');
    },

    resumeSource: (sourceId) => {
      const source = get().sources.find((entry) => entry.id === sourceId);
      if (source?.pausedFromError && source.errorMessage) {
        get().retrySource(sourceId);
        return;
      }
      set((state) => ({
        sources: state.sources.map((entry) =>
          entry.id === sourceId ? { ...entry, status: 'synced', lastSyncLabel: '刚刚' } : entry
        )
      }));
      pushToast('已恢复同步', 'success');
    },

    setAgentPermission: (agentId, mode) => {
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

    setAgentCanCreateTasks: (agentId, enabled) => {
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
      const agent = get().agents.find((entry) => entry.id === agentId);
      set((state) => ({
        agents: state.agents.map((entry) => (entry.id === agentId ? { ...entry, health: 'connected' } : entry))
      }));
      pushToast(agent ? `「${agent.name}」连接正常（ACP v1 握手完成）` : '连接正常', 'success');
    },

    addCustomAgent: (name, command) => {
      const id = nextId('agent_custom');
      const trimmedName = name.trim() || '自定义智能体';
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

    confirmDraft: (draftId) => {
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

    rejectDraft: (draftId) => {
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

    addTodo: (title) => {
      const trimmed = title.trim();
      if (!trimmed) {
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

    toggleTodo: (todoId) => {
      set((state) => ({
        todos: state.todos.map((todo) => (todo.id === todoId ? { ...todo, done: !todo.done } : todo))
      }));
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
    }
  };
});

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

    if (task.blockReason === 'question' && task.sessionId) {
      const session = state.sessions.find((entry) => entry.id === task.sessionId);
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
    return {
      id: `need_draft_${draft.id}`,
      type: 'draft' as const,
      title: `${agent?.name ?? '智能体'} 想创建任务「${draft.title}」`,
      meta: '未开启「允许主动建任务」，已转为待确认草稿；确认后带来源标记并可撤销',
      agentId: draft.agentId,
      draftId: draft.id,
      actionLabel: '确认创建'
    };
  });

  items.push(...permissions, ...questions, ...acceptances, ...drafts);
  return items;
}

export function selectTaskMetrics(state: PrototypeState): TaskMetrics {
  const needs = selectNeeds(state).length;
  const todo = state.tasks.filter((task) => task.status === 'todo').length;
  const inProgress = state.tasks.filter((task) => task.status === 'in_progress').length;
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

