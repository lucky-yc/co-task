import { z } from 'zod';

export const AGENT_PERMISSION_MODES = ['read_only', 'ask', 'auto_edit', 'full_access'] as const;
export type AgentPermissionMode = (typeof AGENT_PERMISSION_MODES)[number];

export const DEFAULT_AGENT_PERMISSION_MODE: AgentPermissionMode = 'ask';
export const DEFAULT_PROACTIVE_DAILY_LIMIT = 50;
export const MAX_PROACTIVE_DAILY_LIMIT = 500;

export const AGENT_PERMISSION_MODE_LABELS: Record<AgentPermissionMode, string> = {
  read_only: '只读',
  ask: '询问',
  auto_edit: '自动接受编辑',
  full_access: '全部放行'
};

export const AGENT_HEALTH_STATUSES = ['unknown', 'stopped', 'starting', 'connected', 'error'] as const;
export type AgentHealthStatus = (typeof AGENT_HEALTH_STATUSES)[number];

export const agentPermissionModeSchema = z.enum(AGENT_PERMISSION_MODES);
export const agentHealthSchema = z.enum(AGENT_HEALTH_STATUSES);
const nonEmptyString = z.string().min(1);

export const agentPermissionDtoSchema = z
  .object({
    mode: agentPermissionModeSchema,
    canCreateTasks: z.boolean(),
    allowedRoots: z.array(z.string().min(1)),
    proactiveDailyLimit: z.number().int().min(0).max(MAX_PROACTIVE_DAILY_LIMIT)
  })
  .strict();
export type AgentPermissionDto = z.infer<typeof agentPermissionDtoSchema>;

export const agentDtoSchema = z
  .object({
    id: nonEmptyString,
    workspaceId: nonEmptyString,
    name: z.string().min(1),
    avatarSeed: z.string().nullable(),
    command: z.string().min(1),
    args: z.array(z.string()),
    envRefs: z.array(z.unknown()),
    capabilitiesSnapshot: z.record(z.string(), z.unknown()).nullable(),
    health: agentHealthSchema,
    enabled: z.boolean(),
    permission: agentPermissionDtoSchema,
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1)
  })
  .strict();
export type AgentDto = z.infer<typeof agentDtoSchema>;

export const agentUpdateInputSchema = z
  .object({
    agentId: nonEmptyString,
    permissionMode: agentPermissionModeSchema.optional(),
    canCreateTasks: z.boolean().optional(),
    proactiveDailyLimit: z.number().int().min(0).max(MAX_PROACTIVE_DAILY_LIMIT).optional(),
    allowedRoots: z.array(z.string().min(1)).max(32).optional()
  })
  .strict()
  .refine(
    (value) =>
      value.permissionMode !== undefined ||
      value.canCreateTasks !== undefined ||
      value.proactiveDailyLimit !== undefined ||
      value.allowedRoots !== undefined,
    { message: '至少需要修改一项智能体设置' }
  );
export type AgentUpdateInput = z.infer<typeof agentUpdateInputSchema>;

export const agentProbeInputSchema = z.object({ agentId: nonEmptyString }).strict();
export type AgentProbeInput = z.infer<typeof agentProbeInputSchema>;

export const agentCreateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    command: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine((value) => !/[\0\r\n]/.test(value), { message: '启动命令不能包含控制字符' })
  })
  .strict();
export type AgentCreateInput = z.infer<typeof agentCreateInputSchema>;

export const AGENT_MODEL_ID_MAX_LENGTH = 256;
export const agentModelOptionSchema = z
  .object({
    modelId: z.string().min(1).max(AGENT_MODEL_ID_MAX_LENGTH),
    name: z.string().min(1).max(256),
    description: z.string().nullable()
  })
  .strict();
export type AgentModelOption = z.infer<typeof agentModelOptionSchema>;

export const agentModelsInputSchema = z.object({ agentId: nonEmptyString }).strict();
export type AgentModelsInput = z.infer<typeof agentModelsInputSchema>;

export const agentModelsOutputSchema = z
  .object({
    agentId: nonEmptyString,
    models: z.array(agentModelOptionSchema),
    currentModelId: z.string().nullable()
  })
  .strict();
export type AgentModelsOutput = z.infer<typeof agentModelsOutputSchema>;

export const AGENT_COMMANDS_MAX_COUNT = 200;
export const AGENT_COMMAND_NAME_MAX_LENGTH = 128;
export const AGENT_COMMAND_DESCRIPTION_MAX_LENGTH = 2048;
export const AGENT_COMMAND_HINT_MAX_LENGTH = 512;

/**
 * A command or skill advertised by an ACP agent through
 * `available_commands_update`. Names arrive without a leading slash.
 */
export const agentCommandSchema = z
  .object({
    name: z.string().trim().min(1).max(AGENT_COMMAND_NAME_MAX_LENGTH),
    description: z.string().max(AGENT_COMMAND_DESCRIPTION_MAX_LENGTH).nullable(),
    inputHint: z.string().max(AGENT_COMMAND_HINT_MAX_LENGTH).nullable()
  })
  .strict();
export type AgentCommand = z.infer<typeof agentCommandSchema>;

export const agentCommandsInputSchema = z.object({ agentId: nonEmptyString }).strict();
export type AgentCommandsInput = z.infer<typeof agentCommandsInputSchema>;

export const agentCommandsOutputSchema = z
  .object({
    agentId: nonEmptyString,
    commands: z.array(agentCommandSchema).max(AGENT_COMMANDS_MAX_COUNT)
  })
  .strict();
export type AgentCommandsOutput = z.infer<typeof agentCommandsOutputSchema>;
