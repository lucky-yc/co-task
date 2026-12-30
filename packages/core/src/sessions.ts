import { z } from 'zod';
import { agentPermissionModeSchema } from './agents.js';
import { externalAgentEffortSchema } from './external-agents.js';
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

export const SESSION_RESUME_MODES = ['load', 'resume'] as const;
export type SessionResumeMode = (typeof SESSION_RESUME_MODES)[number];

export const sessionResumeModeSchema = z.enum(SESSION_RESUME_MODES);

const sessionImportErrorDtoSchema = z
  .object({
    code: nonEmptyString,
    message: z.string(),
    hint: z.string().nullable()
  })
  .strict();

export const sessionImportStateSchema = z
  .object({
    truncated: z.boolean(),
    truncatedLabel: z.string().nullable(),
    readOnly: z.boolean(),
    outsideWorkspaceRoot: z.boolean(),
    requiresResumeAuthorization: z.boolean(),
    historyNotReplayed: z.boolean(),
    warnings: z.array(z.string()),
    error: sessionImportErrorDtoSchema.nullable()
  })
  .strict();
export type SessionImportStateDto = z.infer<typeof sessionImportStateSchema>;

export const sessionUsageDtoSchema = z
  .object({
    contextUsed: z.number().int().nonnegative().nullable(),
    contextSize: z.number().int().nonnegative().nullable(),
    costAmount: z.number().nullable(),
    costCurrency: z.string().nullable(),
    model: z.string().nullable(),
    lastTurn: jsonRecordSchema.nullable(),
    updatedAt: z.string().nullable(),
    tokens: z
      .object({
        input: z.number().int().nonnegative(),
        output: z.number().int().nonnegative(),
        cacheRead: z.number().int().nonnegative(),
        cacheWrite: z.number().int().nonnegative(),
        thought: z.number().int().nonnegative(),
        total: z.number().int().nonnegative()
      })
      .strict()
      .nullable(),
    tokensModel: z.string().nullable(),
    tokensReportedAt: z.string().nullable()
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
    resumeMode: sessionResumeModeSchema.nullable(),
    lastImportedAt: z.string().nullable(),
    lastReplayAt: z.string().nullable(),
    sourceUpdatedAt: z.string().nullable(),
    importState: sessionImportStateSchema,
    status: sessionStatusSchema,
    permissionMode: agentPermissionModeSchema.nullable(),
    model: z.string().nullable().optional(),
    effort: externalAgentEffortSchema.nullable().optional(),
    archived: z.boolean().optional(),
    summary: z.string().nullable(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    usage: sessionUsageDtoSchema
  })
  .strict();
export type SessionDto = z.infer<typeof sessionDtoSchema>;

export const defaultSessionImportState = (): SessionImportStateDto => ({
  truncated: false,
  truncatedLabel: null,
  readOnly: false,
  outsideWorkspaceRoot: false,
  requiresResumeAuthorization: false,
  historyNotReplayed: false,
  warnings: [],
  error: null
});

export const SESSION_ATTACHMENT_KINDS = ['text', 'image', 'audio', 'binary'] as const;
export type SessionAttachmentKind = (typeof SESSION_ATTACHMENT_KINDS)[number];

export const SESSION_ATTACHMENT_MAX_COUNT = 5;
export const SESSION_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const SESSION_ATTACHMENT_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const SESSION_ATTACHMENT_MAX_TEXT_LENGTH = SESSION_ATTACHMENT_MAX_BYTES;
export const SESSION_ATTACHMENT_MAX_BASE64_LENGTH =
  Math.ceil(SESSION_ATTACHMENT_MAX_BYTES / 3) * 4;
/** Max length of a persisted inline preview (compressed image thumbnail or PDF data URL). */
export const SESSION_ATTACHMENT_PREVIEW_MAX_LENGTH = 1_600_000;
/** Max length of a persisted plain-text preview snippet for document attachments. */
export const SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH = 20_000;

export const sessionAttachmentKindSchema = z.enum(SESSION_ATTACHMENT_KINDS);

const sessionAttachmentPreviewSchema = z
  .string()
  .max(SESSION_ATTACHMENT_PREVIEW_MAX_LENGTH)
  .refine(
    (value) =>
      /^data:(?:image\/(?:png|jpeg|webp|gif|bmp)|application\/pdf);base64,[A-Za-z0-9+/]+={0,2}$/.test(
        value
      ),
    { message: '附件预览不是支持的图片或 PDF 数据' }
  );

const sessionAttachmentPreviewFields = {
  /** Renderer-generated, size-bounded data URL used to preview images and PDFs. */
  preview: sessionAttachmentPreviewSchema.optional(),
  /** Plain-text snippet used to preview documents (docx/pptx/xlsx/text). */
  textPreview: z.string().max(SESSION_ATTACHMENT_TEXT_PREVIEW_MAX_LENGTH).optional()
};

const sessionAttachmentBaseFields = {
  name: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(255),
  size: z.number().int().nonnegative().max(SESSION_ATTACHMENT_MAX_BYTES),
  /** Absolute local path when the file came from a native file picker. */
  path: z.string().min(1).max(4096).optional(),
  ...sessionAttachmentPreviewFields
};

const sessionAttachmentBase64Schema = z
  .string()
  .max(SESSION_ATTACHMENT_MAX_BASE64_LENGTH)
  .refine((value) => value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value), {
    message: '附件内容不是有效的 Base64 数据'
  });

export const sessionAttachmentInputSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...sessionAttachmentBaseFields,
      kind: z.literal('text'),
      text: z.string().max(SESSION_ATTACHMENT_MAX_TEXT_LENGTH)
    })
    .strict(),
  z
    .object({
      ...sessionAttachmentBaseFields,
      kind: z.literal('image'),
      data: sessionAttachmentBase64Schema
    })
    .strict(),
  z
    .object({
      ...sessionAttachmentBaseFields,
      kind: z.literal('audio'),
      data: sessionAttachmentBase64Schema
    })
    .strict(),
  z
    .object({
      ...sessionAttachmentBaseFields,
      kind: z.literal('binary'),
      data: sessionAttachmentBase64Schema
    })
    .strict()
]);
export type SessionAttachmentInput = z.infer<typeof sessionAttachmentInputSchema>;

export const sessionAttachmentMetaSchema = z
  .object({
    kind: sessionAttachmentKindSchema,
    name: z.string().trim().min(1).max(255),
    mimeType: z.string().trim().min(1).max(255),
    size: z.number().int().nonnegative(),
    ...sessionAttachmentPreviewFields
  })
  .strict();
export type SessionAttachmentMeta = z.infer<typeof sessionAttachmentMetaSchema>;

export const sessionAttachmentInputListSchema = z
  .array(sessionAttachmentInputSchema)
  .max(SESSION_ATTACHMENT_MAX_COUNT)
  .refine(
    (items) =>
      items.reduce((total, item) => total + item.size, 0) <= SESSION_ATTACHMENT_MAX_TOTAL_BYTES,
    { message: '附件总大小不能超过 20 MB' }
  );

export const sessionStartInputSchema = z
  .object({
    taskId: nonEmptyString,
    agentId: nonEmptyString.optional(),
    prompt: z.string().max(20000).optional(),
    attachments: sessionAttachmentInputListSchema.optional(),
    /** null = recent task without workspace directory; omitted = agent default workspace. */
    cwd: z.string().trim().min(1).max(4096).nullable().optional(),
    permissionMode: agentPermissionModeSchema.optional(),
    model: z.string().trim().min(1).max(256).optional(),
    effort: externalAgentEffortSchema.optional()
  })
  .strict();
export type SessionStartInput = z.infer<typeof sessionStartInputSchema>;

export const sessionUpdateInputSchema = z
  .object({
    sessionId: nonEmptyString,
    permissionMode: agentPermissionModeSchema.optional(),
    model: z.string().trim().min(1).max(256).optional(),
    effort: externalAgentEffortSchema.optional(),
    title: z.string().trim().min(1).max(120).optional(),
    archived: z.boolean().optional()
  })
  .strict()
  .refine(
    (value) =>
      value.permissionMode !== undefined ||
      value.model !== undefined ||
      value.effort !== undefined ||
      value.title !== undefined ||
      value.archived !== undefined,
    {
      message: '至少需要修改一项会话设置'
    }
  );
export type SessionUpdateInput = z.infer<typeof sessionUpdateInputSchema>;

export const sessionSendInputSchema = z
  .object({
    sessionId: nonEmptyString,
    text: z.string().max(20000),
    attachments: sessionAttachmentInputListSchema.optional()
  })
  .strict()
  .refine(
    (value) => value.text.trim().length > 0 || (value.attachments?.length ?? 0) > 0,
    { message: '消息内容和附件不能同时为空' }
  );
export type SessionSendInput = z.infer<typeof sessionSendInputSchema>;

export const sessionEditResendInputSchema = z
  .object({
    sessionId: nonEmptyString,
    /** Zero-based ordinal of the user message among the visible user messages. */
    userMessageOrdinal: z.number().int().nonnegative(),
    text: z.string().max(20000),
    attachments: sessionAttachmentInputListSchema.optional()
  })
  .strict()
  .refine(
    (value) => value.text.trim().length > 0 || (value.attachments?.length ?? 0) > 0,
    { message: '消息内容和附件不能同时为空' }
  );
export type SessionEditResendInput = z.infer<typeof sessionEditResendInputSchema>;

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

export const SESSION_TITLE_MAX_LENGTH = 15;
export const DEFAULT_SESSION_TITLE = '新会话';

function stripLeadingRequestPrefixes(input: string): string {
  let text = input;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = text
      .replace(/^(?:请|请你|麻烦|帮我|帮忙|我想要|我想|我要|我需要|能不能|能否|可以|可否|劳驾|辛苦你|辛苦)\s*/u, '')
      .trim();
    if (next === text) break;
    text = next;
  }
  return text;
}

/**
 * Derives a deterministic, single-line session title (<= maxLength code points)
 * from the user's first prompt. Falls back to `新会话` when nothing usable remains.
 */
export function deriveSessionTitle(prompt: string, maxLength = SESSION_TITLE_MAX_LENGTH): string {
  const limit = Math.max(1, Math.floor(maxLength));
  const fallback = Array.from(DEFAULT_SESSION_TITLE).slice(0, limit).join('');
  const normalized = prompt
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return fallback;
  let text = normalized.split(/[。！？!?；;]/u)[0]?.trim() ?? '';
  text = text.replace(/^[\s>#*+\-•\d.、)）]+/u, '');
  text = stripLeadingRequestPrefixes(text);
  text = text.replace(/[，,。.!！?？;；:：、\s]+$/u, '').trim();
  if (!text) text = normalized;
  if (!/[\p{L}\p{N}]/u.test(text)) return fallback;
  const chars = Array.from(text);
  if (chars.length <= limit) return chars.join('');
  if (limit === 1) return chars[0] ?? '…';
  return `${chars.slice(0, limit - 1).join('').trimEnd()}…`;
}

export function isPlaceholderSessionTitle(title: string | null | undefined): boolean {
  const trimmed = (title ?? '').trim();
  return trimmed.length === 0 || trimmed === DEFAULT_SESSION_TITLE || trimmed.startsWith(`${DEFAULT_SESSION_TITLE} ·`);
}
