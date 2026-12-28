import { z } from 'zod';
import { AppError } from './errors.js';

export const TASK_STATUSES = [
  'todo',
  'in_progress',
  'waiting_user',
  'waiting_acceptance',
  'done',
  'canceled'
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_PRIORITIES = ['low', 'medium', 'high'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const TASK_SOURCE_TYPES = ['manual', 'nl', 'inbox', 'agent', 'proactive'] as const;
export type TaskSourceType = (typeof TASK_SOURCE_TYPES)[number];

export const TASK_BLOCK_REASONS = ['permission', 'question'] as const;
export type TaskBlockReason = (typeof TASK_BLOCK_REASONS)[number];

export const TASK_ACCEPTANCE_METHODS = ['manual', 'acceptance'] as const;
export type TaskAcceptanceMethod = (typeof TASK_ACCEPTANCE_METHODS)[number];

export const TASK_ACTIONS = [
  'start',
  'block',
  'unblock',
  'submit_acceptance',
  'accept',
  'reject_acceptance',
  'complete_manually',
  'cancel',
  'reopen'
] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export const TASK_ACTOR_TYPES = ['user', 'agent', 'system'] as const;
export type TaskActorType = (typeof TASK_ACTOR_TYPES)[number];

export const taskStatusSchema = z.enum(TASK_STATUSES);
export const taskPrioritySchema = z.enum(TASK_PRIORITIES);
export const taskSourceTypeSchema = z.enum(TASK_SOURCE_TYPES);
export const taskBlockReasonSchema = z.enum(TASK_BLOCK_REASONS);
export const taskAcceptanceMethodSchema = z.enum(TASK_ACCEPTANCE_METHODS);
export const taskActionSchema = z.enum(TASK_ACTIONS);
export const taskActorTypeSchema = z.enum(TASK_ACTOR_TYPES);

const nonEmptyString = z.string().min(1);
export const jsonRecordSchema = z.record(z.string(), z.unknown());

export const isoDateTimeStringSchema = z
  .string()
  .min(1)
  .refine((value) => !Number.isNaN(Date.parse(value)), { message: '必须为可解析的 ISO 时间字符串' });

export const taskDtoSchema = z
  .object({
    id: nonEmptyString,
    workspaceId: nonEmptyString,
    projectId: nonEmptyString.nullable(),
    title: z.string(),
    description: z.string().nullable(),
    status: taskStatusSchema,
    blockReason: taskBlockReasonSchema.nullable(),
    priority: taskPrioritySchema,
    dueAt: z.string().nullable(),
    assigneeAgentId: nonEmptyString.nullable(),
    workspaceCwd: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    sessionId: nonEmptyString.nullable(),
    sourceType: taskSourceTypeSchema,
    sourceRef: jsonRecordSchema.nullable(),
    createdBy: jsonRecordSchema.nullable(),
    acceptanceCriteria: z.array(z.string()),
    acceptanceMethod: taskAcceptanceMethodSchema.nullable(),
    sortOrder: z.number().int(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1)
  })
  .strict();
export type TaskDto = z.infer<typeof taskDtoSchema>;

export const taskEventDtoSchema = z
  .object({
    id: nonEmptyString,
    taskId: nonEmptyString,
    actor: jsonRecordSchema,
    type: z.string().min(1),
    data: jsonRecordSchema,
    createdAt: z.string().min(1)
  })
  .strict();
export type TaskEventDto = z.infer<typeof taskEventDtoSchema>;

export const createTaskInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(8000).optional(),
    priority: taskPrioritySchema.optional(),
    projectId: nonEmptyString.optional(),
    assigneeAgentId: nonEmptyString.optional(),
    workspaceCwd: z.string().trim().min(1).max(4096).optional(),
    model: z.string().trim().min(1).max(256).optional(),
    dueAt: isoDateTimeStringSchema.optional(),
    acceptanceCriteria: z.array(z.string().trim().min(1).max(300)).max(30).optional(),
    sourceType: taskSourceTypeSchema.optional(),
    sourceRef: jsonRecordSchema.optional(),
    createdBy: jsonRecordSchema.optional()
  })
  .strict();
export type CreateTaskInput = z.infer<typeof createTaskInputSchema>;

export const taskEditInputSchema = z
  .object({
    taskId: nonEmptyString,
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(8000).nullable().optional(),
    priority: taskPrioritySchema.optional(),
    projectId: nonEmptyString.nullable().optional(),
    assigneeAgentId: nonEmptyString.nullable().optional(),
    workspaceCwd: z.string().trim().min(1).max(4096).nullable().optional(),
    model: z.string().trim().min(1).max(256).nullable().optional(),
    dueAt: isoDateTimeStringSchema.nullable().optional()
  })
  .strict()
  .refine(
    (value) =>
      value.title !== undefined ||
      value.description !== undefined ||
      value.priority !== undefined ||
      value.projectId !== undefined ||
      value.assigneeAgentId !== undefined ||
      value.workspaceCwd !== undefined ||
      value.model !== undefined ||
      value.dueAt !== undefined,
    { message: '至少需要修改一项任务信息' }
  );
export type TaskEditInput = z.infer<typeof taskEditInputSchema>;

export const taskTransitionInputSchema = z
  .object({
    taskId: nonEmptyString,
    action: taskActionSchema,
    blockReason: taskBlockReasonSchema.optional(),
    reason: z.string().max(1000).optional()
  })
  .strict()
  .refine((value) => value.action !== 'block' || value.blockReason !== undefined, {
    message: 'block 动作必须提供 blockReason',
    path: ['blockReason']
  });
export type TaskTransitionInput = z.infer<typeof taskTransitionInputSchema>;

export const taskListFilterSchema = z
  .object({
    status: taskStatusSchema.optional(),
    projectId: nonEmptyString.optional(),
    assigneeAgentId: nonEmptyString.optional()
  })
  .strict();
export type TaskListFilter = z.infer<typeof taskListFilterSchema>;

export const listTasksInputSchema = taskListFilterSchema.optional();
export const getTaskInputSchema = z.object({ taskId: nonEmptyString }).strict();

export interface TaskTransitionState {
  status: TaskStatus;
  blockReason: TaskBlockReason | null;
  acceptanceMethod: TaskAcceptanceMethod | null;
}

export interface TaskTransitionOptions {
  blockReason?: TaskBlockReason;
  reason?: string;
  acceptanceMethod?: TaskAcceptanceMethod;
}

export interface TaskTransitionResult extends TaskTransitionState {
  action: TaskAction;
  fromStatus: TaskStatus;
  fromBlockReason: TaskBlockReason | null;
  eventType: 'transitioned';
  eventData: Record<string, unknown>;
}

interface TransitionRule {
  from: readonly TaskStatus[];
  to: TaskStatus;
}

const TRANSITIONS: Record<TaskAction, TransitionRule> = {
  start: { from: ['todo'], to: 'in_progress' },
  block: { from: ['in_progress'], to: 'waiting_user' },
  unblock: { from: ['waiting_user'], to: 'in_progress' },
  submit_acceptance: { from: ['in_progress'], to: 'waiting_acceptance' },
  accept: { from: ['waiting_acceptance'], to: 'done' },
  reject_acceptance: { from: ['waiting_acceptance'], to: 'in_progress' },
  complete_manually: { from: ['todo'], to: 'done' },
  cancel: { from: ['todo', 'in_progress', 'waiting_user', 'waiting_acceptance'], to: 'canceled' },
  reopen: { from: ['done', 'canceled'], to: 'todo' }
};

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return status === 'done' || status === 'canceled';
}

export function canApplyTaskAction(status: TaskStatus, action: TaskAction): boolean {
  return TRANSITIONS[action].from.includes(status);
}

export function applyTaskTransition(
  current: TaskTransitionState,
  action: TaskAction,
  options: TaskTransitionOptions = {}
): TaskTransitionResult {
  const rule = TRANSITIONS[action];
  if (!rule.from.includes(current.status)) {
    throw new AppError('CONFLICT', `任务当前状态 ${current.status} 不允许执行 ${action}`, {
      details: { action, from: current.status, allowedFrom: [...rule.from] }
    });
  }

  let blockReason: TaskBlockReason | null = null;
  if (rule.to === 'waiting_user') {
    if (!options.blockReason) {
      throw new AppError('VALIDATION_FAILED', '进入等待用户状态必须提供原因', {
        details: { action, field: 'blockReason' }
      });
    }
    blockReason = options.blockReason;
  }

  let acceptanceMethod: TaskAcceptanceMethod | null = current.acceptanceMethod;
  if (action === 'accept') {
    acceptanceMethod = 'acceptance';
  } else if (action === 'complete_manually') {
    acceptanceMethod = 'manual';
  } else if (
    action === 'reject_acceptance' ||
    action === 'cancel' ||
    action === 'start' ||
    action === 'reopen'
  ) {
    acceptanceMethod = null;
  }

  if (rule.to === 'done' && !acceptanceMethod) {
    throw new AppError('VALIDATION_FAILED', '完成任务必须记录验收方式', {
      details: { action }
    });
  }

  const eventData: Record<string, unknown> = {
    action,
    from: current.status,
    to: rule.to,
    fromBlockReason: current.blockReason,
    toBlockReason: blockReason
  };
  if (options.reason !== undefined && options.reason.length > 0) {
    eventData['reason'] = options.reason;
  }
  if (acceptanceMethod !== null) {
    eventData['acceptanceMethod'] = acceptanceMethod;
  }

  return {
    status: rule.to,
    blockReason,
    acceptanceMethod,
    action,
    fromStatus: current.status,
    fromBlockReason: current.blockReason,
    eventType: 'transitioned',
    eventData
  };
}

export const projectDtoSchema = z
  .object({
    id: nonEmptyString,
    workspaceId: nonEmptyString,
    name: z.string().min(1),
    rootPath: z.string().nullable(),
    color: z.string().nullable(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1)
  })
  .strict();
export type ProjectDto = z.infer<typeof projectDtoSchema>;

export const WORKSPACE_CHANGE_SCOPES = ['tasks', 'sessions', 'agents', 'proactive', 'projects', 'inbox'] as const;
export type WorkspaceChangeScope = (typeof WORKSPACE_CHANGE_SCOPES)[number];

export const workspaceChangedEventSchema = z
  .object({
    scopes: z.array(z.enum(WORKSPACE_CHANGE_SCOPES)).min(1)
  })
  .strict();
export type WorkspaceChangedEvent = z.infer<typeof workspaceChangedEventSchema>;
