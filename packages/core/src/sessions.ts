import { z } from 'zod';
import { agentPermissionModeSchema } from './agents.js';
import { jsonRecordSchema } from './tasks.js';

export const SESSION_STATUSES = ['starting', 'active', 'waiting_user', 'idle', 'error', 'closed'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const SESSION_ORIGINS = ['local', 'acp_imported'] as const;
export type SessionOrigin = (typeof SESSION_ORIGINS)[number];

export const PERMISSION_DECISIONS = ['allow_once', 'allow_session', 'reject'] as const;
export type PermissionDecision = (typeof PERMISSION_DECISIONS)[number];

const nonEmptyString = z.string().min(1);

export const sessionStatusSchema = z.enum(SESSION_STATUSES);
export const sessionOriginSchema = z.enum(SESSION_ORIGINS);
export const permissionDecisionSchema = z.enum(PERMISSION_DECISIONS);

export const sessionUsageDtoSchema = z
  .object({
    contextUsed: z.number().int().nonnegative().nullable(),
    contextSize: z.number().int().nonnegative().nullable(),
    costAmount: z.number().nullable(),
    costCurrency: z.string().nullable(),
    model: z.string().nullable(),
    lastTurn: jsonRecordSchema.nullable(),
    updatedAt: z.string().nullable()
  })
  .strict();
export type SessionUsageDto = z.infer<typeof sessionUsageDtoSchema>;

export const sessionDtoSchema = z
  .object({
    id: nonEmptyString,
    workspaceId: nonEmptyString,
    projectId: nonEmptyString.nullable(),
    agentId: nonEmptyString.nullable(),
    taskId: nonEmptyString.nullable(),
    title: z.string(),
    cwd: z.string().nullable(),
    acpSessionId: z.string().nullable(),
    origin: sessionOriginSchema,
    status: sessionStatusSchema,
    permissionMode: agentPermissionModeSchema.nullable(),
    summary: z.string().nullable(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    usage: sessionUsageDtoSchema
  })
  .strict();
export type SessionDto = z.infer<typeof sessionDtoSchema>;

export const sessionStartInputSchema = z
  .object({
    taskId: nonEmptyString,
    agentId: nonEmptyString.optional(),
    prompt: z.string().min(1).max(20000).optional()
  })
  .strict();
export type SessionStartInput = z.infer<typeof sessionStartInputSchema>;

export const sessionSendInputSchema = z
  .object({
    sessionId: nonEmptyString,
    text: z.string().min(1).max(20000)
  })
  .strict();
export type SessionSendInput = z.infer<typeof sessionSendInputSchema>;

export const sessionIdInputSchema = z.object({ sessionId: nonEmptyString }).strict();
export const sessionGetInputSchema = sessionIdInputSchema;
export type SessionIdInput = z.infer<typeof sessionIdInputSchema>;

export const permissionRespondInputSchema = z
  .object({
    sessionId: nonEmptyString,
    requestId: nonEmptyString,
    decision: permissionDecisionSchema
  })
  .strict();
export type PermissionRespondInput = z.infer<typeof permissionRespondInputSchema>;

export const sessionStartOutputSchema = z
  .object({
    session: sessionDtoSchema
  })
  .strict();
