import { z } from 'zod';
import { jsonRecordSchema } from './tasks.js';

export const MCP_TOOL_NAMES = [
  'task_create',
  'task_update',
  'task_list',
  'todo_add',
  'inbox_list',
  'inbox_link_task'
] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export const MCP_DEFAULT_LIST_LIMIT = 20;
export const MCP_MAX_LIST_LIMIT = 100;

export const FORBIDDEN_MCP_ARGUMENT_KEYS = [
  'session_token',
  'sessionToken',
  'session-token',
  'x-cotast-session-token'
] as const;

export const MCP_AUDIT_STATUSES = [
  'pending_confirmation',
  'auto_created',
  'updated',
  'confirmed',
  'rejected',
  'undone',
  'denied',
  'error'
] as const;
export type McpAuditStatus = (typeof MCP_AUDIT_STATUSES)[number];

export const mcpAuditRecordSchema = z
  .object({
    id: z.string().min(1),
    workspaceId: z.string().min(1),
    agentId: z.string().min(1),
    agentName: z.string().nullable(),
    sessionId: z.string().min(1).nullable(),
    tool: z.enum(MCP_TOOL_NAMES),
    paramsSummary: z.string(),
    params: jsonRecordSchema,
    status: z.enum(MCP_AUDIT_STATUSES),
    autoAllowed: z.boolean(),
    result: jsonRecordSchema.nullable(),
    taskId: z.string().min(1).nullable(),
    errorCode: z.string().nullable(),
    errorMessage: z.string().nullable(),
    createdAt: z.string().min(1),
    decidedAt: z.string().nullable()
  })
  .strict();
export type McpAuditRecord = z.infer<typeof mcpAuditRecordSchema>;

const nonEmptyString = z.string().min(1);
const taskSourceSchema = z.enum(['manual', 'agent', 'inbox']);
const taskPrioritySchema = z.enum(['low', 'medium', 'high']);
const taskStatusSchema = z.enum([
  'todo',
  'in_progress',
  'waiting_user',
  'waiting_acceptance',
  'done',
  'canceled'
]);
const inboxSourceSchema = z.enum(['zentao', 'feishu-bitable', 'github-issues']);

const taskTitleSchema = z.string().min(1).max(200);
const limitSchema = z.number().int().min(1).max(MCP_MAX_LIST_LIMIT).default(MCP_DEFAULT_LIST_LIMIT);
const dueAtSchema = z
  .string()
  .min(1)
  .refine((value) => !Number.isNaN(Date.parse(value)), { message: 'due_at must be an ISO date-time' });
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => !hasControlCharacter(value), {
    message: 'idempotency_key must not contain control characters'
  });

export const taskCreateInputSchema = z
  .object({
    title: taskTitleSchema,
    description: z.string().max(8000).optional(),
    source: taskSourceSchema.optional(),
    sourceRef: nonEmptyString.optional(),
    dedupeKey: nonEmptyString.optional(),
    idempotency_key: idempotencyKeySchema.optional(),
    priority: taskPrioritySchema.optional(),
    acceptance_criteria: z.array(z.string().min(1).max(300)).max(30).optional(),
    due_at: dueAtSchema.optional(),
    project_id: nonEmptyString.optional(),
    subtasks: z.array(z.string().min(1).max(300)).max(20).optional()
  })
  .strict();
export type TaskCreateToolInput = z.infer<typeof taskCreateInputSchema>;

export const taskUpdateInputSchema = z
  .object({
    taskId: nonEmptyString,
    title: taskTitleSchema.optional(),
    description: z.string().max(8000).optional(),
    status: taskStatusSchema.optional(),
    due_at: dueAtSchema.optional()
  })
  .strict()
  .refine(
    (value) =>
      value.title !== undefined ||
      value.description !== undefined ||
      value.status !== undefined ||
      value.due_at !== undefined,
    { message: 'task_update requires at least one of title, description, status, or due_at' }
  );
export type TaskUpdateToolInput = z.infer<typeof taskUpdateInputSchema>;

export const taskListInputSchema = z
  .object({
    status: taskStatusSchema.optional(),
    limit: limitSchema
  })
  .strict();
export type TaskListToolInput = z.infer<typeof taskListInputSchema>;

export const todoAddInputSchema = z
  .object({
    text: nonEmptyString,
    taskId: nonEmptyString.optional(),
    idempotency_key: idempotencyKeySchema.optional()
  })
  .strict();
export type TodoAddToolInput = z.infer<typeof todoAddInputSchema>;

export const inboxListInputSchema = z
  .object({
    source: inboxSourceSchema.optional(),
    limit: limitSchema
  })
  .strict();
export type InboxListToolInput = z.infer<typeof inboxListInputSchema>;

export const inboxLinkTaskInputSchema = z
  .object({
    inboxItemId: nonEmptyString,
    taskId: nonEmptyString
  })
  .strict();
export type InboxLinkTaskToolInput = z.infer<typeof inboxLinkTaskInputSchema>;

export const MCP_TOOL_INPUT_SCHEMAS = {
  task_create: taskCreateInputSchema,
  task_update: taskUpdateInputSchema,
  task_list: taskListInputSchema,
  todo_add: todoAddInputSchema,
  inbox_list: inboxListInputSchema,
  inbox_link_task: inboxLinkTaskInputSchema
} as const;

export const mcpToolCallInputSchema = z
  .object({
    tool: z.enum(MCP_TOOL_NAMES),
    arguments: jsonRecordSchema
  })
  .strict();
export type McpToolCallInput = z.infer<typeof mcpToolCallInputSchema>;

export const proactiveDecisionInputSchema = z.object({ auditId: nonEmptyString }).strict();
export type ProactiveDecisionInput = z.infer<typeof proactiveDecisionInputSchema>;
