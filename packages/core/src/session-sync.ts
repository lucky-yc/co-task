import { z } from 'zod';
import { agentPermissionModeSchema } from './agents.js';
import { externalAgentEffortSchema } from './external-agents.js';
import { sessionDtoSchema } from './sessions.js';

const nonEmptyString = z.string().min(1);

export const SESSION_SYNC_CAPABILITY_STATES = [
  'import_resume',
  'resume_only',
  'metadata_only',
  'unsupported'
] as const;
export type SessionSyncCapabilityState = (typeof SESSION_SYNC_CAPABILITY_STATES)[number];

export const SESSION_IMPORT_RESULT_STATUSES = [
  'imported',
  'idempotent',
  'truncated_imported',
  'failed',
  'unsupported',
  'cancelled',
  'timeout'
] as const;
export type SessionImportResultStatus = (typeof SESSION_IMPORT_RESULT_STATUSES)[number];

export const SESSION_IMPORT_RUN_MODES = ['discover', 'import'] as const;

export const sessionSyncSupportSchema = z
  .object({
    list: z.boolean(),
    load: z.boolean(),
    resume: z.boolean(),
    close: z.boolean()
  })
  .strict();

export const sessionSyncCapabilitySchema = z
  .object({
    state: z.enum(SESSION_SYNC_CAPABILITY_STATES),
    label: z.string().min(1),
    hint: z.string().min(1),
    support: sessionSyncSupportSchema,
    canDiscover: z.boolean(),
    canImport: z.boolean(),
    canResume: z.boolean(),
    canOpenExisting: z.boolean(),
    manualSessionId: z.boolean(),
    contextPackAvailable: z.literal(true),
    missing: z.array(z.enum(['list', 'load', 'resume']))
  })
  .strict();
export type SessionSyncCapabilityDto = z.infer<typeof sessionSyncCapabilitySchema>;

export const discoveredSessionCandidateSchema = z
  .object({
    sessionId: nonEmptyString,
    title: z.string(),
    cwd: z.string().nullable(),
    updatedAt: z.string().nullable(),
    additionalDirectories: z.array(z.string()),
    imported: z.boolean(),
    importedAt: z.string().nullable()
  })
  .strict();
export type DiscoveredSessionCandidateDto = z.infer<typeof discoveredSessionCandidateSchema>;

export const sessionDiscoveryBatchSchema = z
  .object({
    candidates: z.array(discoveredSessionCandidateSchema),
    total: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    truncated: z.boolean(),
    capability: sessionSyncCapabilitySchema,
    discoveredAt: nonEmptyString
  })
  .strict();
export type SessionDiscoveryBatchDto = z.infer<typeof sessionDiscoveryBatchSchema>;

export const sessionDiscoverInputSchema = z
  .object({
    agentId: nonEmptyString,
    cwdFilter: z.string().min(1).optional()
  })
  .strict();
export type SessionDiscoverInput = z.infer<typeof sessionDiscoverInputSchema>;

export const sessionDiscoverOutputSchema = z
  .object({
    batch: sessionDiscoveryBatchSchema,
    runId: nonEmptyString
  })
  .strict();
export type SessionDiscoverOutput = z.infer<typeof sessionDiscoverOutputSchema>;

export const sessionImportSelectionSchema = z
  .object({
    sessionId: nonEmptyString,
    cwd: z.string().min(1).optional(),
    title: z.string().optional(),
    updatedAt: z.string().min(1).optional()
  })
  .strict();
export type SessionImportSelection = z.infer<typeof sessionImportSelectionSchema>;

export const sessionImportInputSchema = z
  .object({
    agentId: nonEmptyString,
    selections: z.array(sessionImportSelectionSchema).min(1).max(100)
  })
  .strict();
export type SessionImportInput = z.infer<typeof sessionImportInputSchema>;

export const sessionImportErrorSchema = z
  .object({
    code: nonEmptyString,
    message: z.string(),
    hint: z.string().nullable()
  })
  .strict();
export type SessionImportErrorDto = z.infer<typeof sessionImportErrorSchema>;

export const sessionImportResultSchema = z
  .object({
    sessionId: nonEmptyString,
    localSessionId: nonEmptyString.nullable(),
    session: sessionDtoSchema.nullable(),
    status: z.enum(SESSION_IMPORT_RESULT_STATUSES),
    replayedEvents: z.number().int().nonnegative(),
    storedItems: z.number().int().nonnegative(),
    transcriptItems: z.number().int().nonnegative(),
    truncated: z.boolean(),
    warnings: z.array(z.string()),
    error: sessionImportErrorSchema.nullable()
  })
  .strict();
export type SessionImportResultDto = z.infer<typeof sessionImportResultSchema>;

export const sessionImportOutputSchema = z
  .object({
    results: z.array(sessionImportResultSchema)
  })
  .strict();
export type SessionImportOutput = z.infer<typeof sessionImportOutputSchema>;

export const sessionImportRunDtoSchema = z
  .object({
    id: nonEmptyString,
    sessionId: nonEmptyString.nullable(),
    agentId: nonEmptyString.nullable(),
    acpSessionId: z.string().nullable(),
    mode: z.string().min(1),
    startedAt: nonEmptyString,
    finishedAt: z.string().nullable(),
    status: z.string().min(1),
    replayedEvents: z.number().int().nonnegative().nullable(),
    storedItems: z.number().int().nonnegative().nullable(),
    truncated: z.boolean(),
    error: z.record(z.string(), z.unknown()).nullable(),
    details: z.record(z.string(), z.unknown()).nullable()
  })
  .strict();
export type SessionImportRunDto = z.infer<typeof sessionImportRunDtoSchema>;

export const sessionImportRunsInputSchema = z
  .object({
    agentId: nonEmptyString.optional(),
    sessionId: nonEmptyString.optional(),
    limit: z.number().int().positive().max(200).optional()
  })
  .strict();
export type SessionImportRunsInput = z.infer<typeof sessionImportRunsInputSchema>;

export const sessionImportRunsOutputSchema = z
  .object({
    runs: z.array(sessionImportRunDtoSchema)
  })
  .strict();
export type SessionImportRunsOutput = z.infer<typeof sessionImportRunsOutputSchema>;

export const sessionCancelImportInputSchema = z
  .object({
    agentId: nonEmptyString,
    sessionId: nonEmptyString
  })
  .strict();
export type SessionCancelImportInput = z.infer<typeof sessionCancelImportInputSchema>;

export const sessionCancelImportOutputSchema = z
  .object({
    cancelled: z.boolean()
  })
  .strict();

export const sessionRemoveImportedInputSchema = z.object({ sessionId: nonEmptyString }).strict();

export const sessionRemoveImportedOutputSchema = z
  .object({
    removed: z.boolean(),
    sessionId: nonEmptyString
  })
  .strict();

export const sessionManualImportInputSchema = z
  .object({
    agentId: nonEmptyString,
    sessionId: nonEmptyString.max(500),
    cwd: z.string().min(1).optional(),
    title: z.string().max(500).optional()
  })
  .strict();
export type SessionManualImportInput = z.infer<typeof sessionManualImportInputSchema>;

export const sessionManualImportOutputSchema = z
  .object({ result: sessionImportResultSchema })
  .strict();

export const sessionContinueInputSchema = z
  .object({
    sessionId: nonEmptyString,
    authorizeCwd: z.boolean().optional()
  })
  .strict();
export type SessionContinueInput = z.infer<typeof sessionContinueInputSchema>;

export const sessionContinueMethodSchema = z.enum(['resume', 'load']).nullable();

export const sessionContinueOutputSchema = z
  .object({
    session: sessionDtoSchema,
    ready: z.boolean(),
    requiresAuthorization: z.boolean(),
    cwd: z.string().nullable(),
    method: sessionContinueMethodSchema,
    historyReplayed: z.boolean()
  })
  .strict();
export type SessionContinueOutput = z.infer<typeof sessionContinueOutputSchema>;

export const sessionContextPackInputSchema = z
  .object({
    sourceSessionId: nonEmptyString.optional(),
    taskId: nonEmptyString.optional(),
    targetAgentId: nonEmptyString.optional(),
    maxTurns: z.number().int().min(1).max(20).optional(),
    maxChars: z.number().int().min(1000).max(30000).optional()
  })
  .strict();
export type SessionContextPackInput = z.infer<typeof sessionContextPackInputSchema>;

export const sessionContextPackSchema = z
  .object({
    text: z.string().min(1).max(30000),
    sourceSessionId: z.string().nullable(),
    taskId: z.string().nullable(),
    targetAgentId: z.string().nullable(),
    messageCount: z.number().int().nonnegative(),
    taskCount: z.number().int().nonnegative(),
    truncated: z.boolean(),
    warnings: z.array(z.string()),
    generatedAt: nonEmptyString
  })
  .strict();
export type SessionContextPackDto = z.infer<typeof sessionContextPackSchema>;

export const sessionContextPackOutputSchema = z
  .object({ pack: sessionContextPackSchema })
  .strict();
export type SessionContextPackOutput = z.infer<typeof sessionContextPackOutputSchema>;

export const sessionStartWithContextPackInputSchema = z
  .object({
    agentId: nonEmptyString,
    title: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(8000).optional(),
    text: z.string().trim().min(1).max(30000),
    /** null = recent task without workspace directory; omitted = agent default workspace. */
    cwd: z.string().trim().min(1).max(4096).nullable().optional(),
    permissionMode: agentPermissionModeSchema.optional(),
    model: z.string().trim().min(1).max(256).optional(),
    effort: externalAgentEffortSchema.optional()
  })
  .strict();
export type SessionStartWithContextPackInput = z.infer<
  typeof sessionStartWithContextPackInputSchema
>;

export const sessionStartWithContextPackOutputSchema = z
  .object({ session: sessionDtoSchema })
  .strict();
