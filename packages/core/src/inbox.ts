import { z } from 'zod';
import { isoDateTimeStringSchema, jsonRecordSchema, taskDtoSchema, taskPrioritySchema } from './tasks.js';

export const SOURCE_STATUSES = ['idle', 'syncing', 'synced', 'error', 'paused'] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

export const SOURCE_SYNC_MODES = ['incremental', 'full'] as const;
export type SourceSyncMode = (typeof SOURCE_SYNC_MODES)[number];

export const INBOX_FIELD_MAPPING_FIELDS = [
  'title',
  'status',
  'assignee',
  'due',
  'priority',
  'labels',
  'body',
  'link'
] as const;
export type InboxFieldMappingField = (typeof INBOX_FIELD_MAPPING_FIELDS)[number];

const mappingPathSchema = z.string().trim().max(200);
export const inboxFieldMappingSchema = z
  .object({
    title: mappingPathSchema.optional(),
    status: mappingPathSchema.optional(),
    assignee: mappingPathSchema.optional(),
    due: mappingPathSchema.optional(),
    priority: mappingPathSchema.optional(),
    labels: mappingPathSchema.optional(),
    body: mappingPathSchema.optional(),
    link: mappingPathSchema.optional()
  })
  .strict();
export type InboxFieldMapping = z.infer<typeof inboxFieldMappingSchema>;

export const sourceErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string(),
    retryAfterMs: z.number().int().nonnegative().optional(),
    status: z.number().int().optional(),
    at: z.string().min(1)
  })
  .strict();
export type SourceError = z.infer<typeof sourceErrorSchema>;

export const sourceDtoSchema = z
  .object({
    id: z.string().min(1),
    workspaceId: z.string().min(1),
    pluginId: z.string().min(1),
    name: z.string().min(1),
    status: z.enum(SOURCE_STATUSES),
    enabled: z.boolean(),
    pollIntervalSec: z.number().int().min(60),
    config: jsonRecordSchema,
    secretKeys: z.array(z.string()),
    secretConfigured: z.array(z.string()),
    fieldMapping: inboxFieldMappingSchema,
    allowLoopback: z.boolean(),
    allowPrivateNetwork: z.boolean(),
    lastSyncAt: z.string().nullable(),
    lastError: sourceErrorSchema.nullable(),
    consecutiveFailures: z.number().int().min(0),
    nextRetryAt: z.string().nullable(),
    pausedFromError: z.boolean(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1)
  })
  .strict();
export type SourceDto = z.infer<typeof sourceDtoSchema>;

export const inboxItemDtoSchema = z
  .object({
    id: z.string().min(1),
    sourceId: z.string().min(1),
    sourceName: z.string().min(1),
    pluginId: z.string().min(1),
    externalId: z.string().min(1),
    fingerprint: z.string().min(1),
    type: z.string().min(1),
    title: z.string(),
    body: z.string().nullable(),
    url: z.string().nullable(),
    externalStatus: z.string().nullable(),
    priority: taskPrioritySchema.nullable(),
    assignees: z.array(z.string()),
    labels: z.array(z.string()),
    dueAt: z.string().nullable(),
    raw: z.unknown().nullable(),
    convertedTaskId: z.string().nullable(),
    ignoredAt: z.string().nullable(),
    receivedAt: z.string().min(1),
    updatedAt: z.string().min(1)
  })
  .strict();
export type InboxItemDto = z.infer<typeof inboxItemDtoSchema>;

export const sourceIdInputSchema = z.object({ sourceId: z.string().min(1) }).strict();
export type SourceIdInput = z.infer<typeof sourceIdInputSchema>;

export const sourceUpsertInputSchema = z
  .object({
    sourceId: z.string().min(1).optional(),
    pluginId: z.string().min(1).optional(),
    name: z.string().trim().min(1).max(80).optional(),
    config: jsonRecordSchema.optional(),
    /** Secret values to replace; empty string keeps the stored value, null clears it. */
    secrets: z.record(z.string(), z.string().nullable()).optional(),
    pollIntervalSec: z.number().int().min(60).max(86_400).optional(),
    allowLoopback: z.boolean().optional(),
    allowPrivateNetwork: z.boolean().optional()
  })
  .strict()
  .refine((value) => value.sourceId !== undefined || value.pluginId !== undefined, {
    message: '必须提供 sourceId 或 pluginId'
  });
export type SourceUpsertInput = z.infer<typeof sourceUpsertInputSchema>;

export const zentaoLoginInputSchema = z
  .object({
    sourceId: z.string().min(1),
    account: z.string().trim().min(1).max(128),
    password: z.string().min(1).max(512)
  })
  .strict();
export type ZentaoLoginInput = z.infer<typeof zentaoLoginInputSchema>;

export const zentaoLoginOutputSchema = z.object({ ok: z.literal(true) }).strict();
export type ZentaoLoginOutput = z.infer<typeof zentaoLoginOutputSchema>;

export const sourceSyncInputSchema = z
  .object({
    sourceId: z.string().min(1),
    mode: z.enum(SOURCE_SYNC_MODES).optional()
  })
  .strict();
export type SourceSyncInput = z.infer<typeof sourceSyncInputSchema>;

export const sourceSyncOutputSchema = z
  .object({
    source: sourceDtoSchema,
    mode: z.enum(SOURCE_SYNC_MODES),
    fetched: z.number().int().nonnegative(),
    stored: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    duplicates: z.number().int().nonnegative(),
    pages: z.number().int().nonnegative(),
    syncedAt: z.string().min(1),
    truncated: z.boolean().optional(),
    warning: z.string().optional()
  })
  .strict();
export type SourceSyncOutput = z.infer<typeof sourceSyncOutputSchema>;

export const sourceUpdateFieldMappingInputSchema = z
  .object({
    sourceId: z.string().min(1),
    fieldMapping: inboxFieldMappingSchema
  })
  .strict();
export type SourceUpdateFieldMappingInput = z.infer<typeof sourceUpdateFieldMappingInputSchema>;

export const sourceUpdateFieldMappingOutputSchema = z
  .object({
    source: sourceDtoSchema,
    remappedItems: z.number().int().nonnegative()
  })
  .strict();

export const inboxItemsListInputSchema = z
  .object({
    sourceId: z.string().min(1).optional(),
    includeIgnored: z.boolean().optional()
  })
  .strict();
export type InboxItemsListInput = z.infer<typeof inboxItemsListInputSchema>;

export const inboxItemIdInputSchema = z.object({ itemId: z.string().min(1) }).strict();
export type InboxItemIdInput = z.infer<typeof inboxItemIdInputSchema>;

export const inboxConvertInputSchema = z
  .object({
    itemId: z.string().min(1),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(8000).optional(),
    priority: taskPrioritySchema.optional(),
    projectId: z.string().min(1).optional(),
    assigneeAgentId: z.string().min(1).optional(),
    workspaceCwd: z.string().trim().min(1).max(4096).optional(),
    model: z.string().trim().min(1).max(256).optional(),
    dueAt: isoDateTimeStringSchema.optional()
  })
  .strict();
export type InboxConvertInput = z.infer<typeof inboxConvertInputSchema>;

export const inboxConvertOutputSchema = z
  .object({
    task: taskDtoSchema,
    item: inboxItemDtoSchema,
    created: z.boolean()
  })
  .strict();
export type InboxConvertOutput = z.infer<typeof inboxConvertOutputSchema>;

export const inboxItemOutputSchema = z.object({ item: inboxItemDtoSchema }).strict();
