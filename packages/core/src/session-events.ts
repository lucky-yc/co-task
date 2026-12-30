import { z } from 'zod';
import { AGENT_COMMANDS_MAX_COUNT, agentCommandSchema } from './agents.js';
import { AppError } from './errors.js';
import { SESSION_ATTACHMENT_MAX_COUNT, sessionAttachmentMetaSchema } from './sessions.js';

export const SESSION_EVENT_ORIGINS = ['local', 'acp_live', 'acp_replay'] as const;
export type SessionEventOrigin = (typeof SESSION_EVENT_ORIGINS)[number];

export const SESSION_EVENT_TYPES = [
  'message.delta',
  'message.completed',
  'thought.delta',
  'thought.completed',
  'tool_call.upsert',
  'plan.updated',
  'permission.requested',
  'permission.resolved',
  'session.info_updated',
  'session.commands_updated',
  'session.resumed',
  'session.rewound',
  'session.closed',
  'usage.updated',
  'turn.completed',
  'fs.read',
  'fs.write',
  'terminal.created',
  'terminal.output',
  'terminal.exited',
  'proactive.task',
  'delegation.requested',
  'delegation.completed',
  'session.unknown_update'
] as const;
export type SessionEventType = (typeof SESSION_EVENT_TYPES)[number];

export const SESSION_EVENT_SCHEMA_VERSION = 1;

export const sessionEventOriginSchema = z.enum(SESSION_EVENT_ORIGINS);
export const sessionEventTypeSchema = z.enum(SESSION_EVENT_TYPES);

const roleSchema = z.enum(['user', 'agent']);

const agentAttributionFields = {
  agentId: z.string().min(1).optional(),
  agentName: z.string().min(1).optional()
};

const costSchema = z
  .object({
    amount: z.number(),
    currency: z.string().min(1)
  })
  .strict();

const permissionOptionSchema = z
  .object({
    optionId: z.string().min(1),
    name: z.string(),
    kind: z.string().nullable().optional()
  })
  .strict();

export type PermissionOption = z.infer<typeof permissionOptionSchema>;

const planEntrySchema = z
  .object({
    content: z.string(),
    status: z.string().nullable().optional(),
    priority: z.string().nullable().optional()
  })
  .strict();

export const sessionEventPayloadSchemas = {
  'message.delta': z
    .object({
      role: roleSchema,
      messageId: z.string().min(1),
      delta: z.string(),
      ...agentAttributionFields
    })
    .strict(),
  'message.completed': z
    .object({
      role: roleSchema,
      messageId: z.string().min(1),
      text: z.string().optional(),
      stopReason: z.string().nullable().optional(),
      attachments: z.array(sessionAttachmentMetaSchema).max(SESSION_ATTACHMENT_MAX_COUNT).optional(),
      ...agentAttributionFields
    })
    .strict(),
  'thought.delta': z
    .object({
      messageId: z.string().min(1),
      delta: z.string(),
      ...agentAttributionFields
    })
    .strict(),
  'thought.completed': z
    .object({
      messageId: z.string().min(1),
      text: z.string().optional(),
      ...agentAttributionFields
    })
    .strict(),
  'tool_call.upsert': z
    .object({
      toolCallId: z.string().min(1),
      title: z.string().nullable().optional(),
      name: z.string().nullable().optional(),
      kind: z.string().nullable().optional(),
      status: z.string().nullable().optional(),
      rawInput: z.unknown().optional(),
      rawOutput: z.unknown().optional(),
      content: z.array(z.unknown()).nullable().optional(),
      locations: z.array(z.unknown()).nullable().optional(),
      ...agentAttributionFields
    })
    .strict(),
  'plan.updated': z
    .object({
      entries: z.array(planEntrySchema),
      ...agentAttributionFields
    })
    .strict(),
  'permission.requested': z
    .object({
      requestId: z.string().min(1),
      title: z.string(),
      toolCallId: z.string().nullable().optional(),
      options: z.array(permissionOptionSchema).optional(),
      rawInput: z.unknown().optional(),
      tool: z.string().nullable().optional(),
      risk: z.enum(['read', 'write', 'terminal', 'outside']).nullable().optional(),
      description: z.string().nullable().optional(),
      target: z.string().nullable().optional(),
      scopeNote: z.string().nullable().optional(),
      ...agentAttributionFields
    })
    .strict(),
  'permission.resolved': z
    .object({
      requestId: z.string().min(1),
      decision: z.string().min(1),
      resolvedAt: z.string().optional(),
      ...agentAttributionFields
    })
    .strict(),
  'session.info_updated': z
    .object({
      title: z.string().nullable().optional(),
      updatedAt: z.string().nullable().optional()
    })
    .strict(),
  'session.commands_updated': z
    .object({
      commands: z.array(agentCommandSchema).max(AGENT_COMMANDS_MAX_COUNT),
      ...agentAttributionFields
    })
    .strict(),
  'session.resumed': z.object({}).strict(),
  'session.rewound': z
    .object({
      /** Events with `seq >= fromSeq` are discarded from the visible projection. */
      fromSeq: z.number().int().positive()
    })
    .strict(),
  'session.closed': z
    .object({
      reason: z.string().nullable().optional()
    })
    .strict(),
  'usage.updated': z
    .object({
      used: z.number().int().nonnegative().nullable().optional(),
      size: z.number().int().nonnegative().nullable().optional(),
      cost: costSchema.nullable().optional(),
      model: z.string().nullable().optional(),
      ...agentAttributionFields
    })
    .strict(),
  'turn.completed': z
    .object({
      turnId: z.string().nullable().optional(),
      stopReason: z.string().nullable().optional(),
      durationMs: z.number().nonnegative().nullable().optional(),
      tokenSummary: z
        .object({
          input: z.number().int().nonnegative(),
          output: z.number().int().nonnegative(),
          cacheRead: z.number().int().nonnegative(),
          cacheWrite: z.number().int().nonnegative(),
          thought: z.number().int().nonnegative(),
          total: z.number().int().nonnegative(),
          model: z.string().nullable()
        })
        .strict()
        .nullable()
        .optional(),
      ...agentAttributionFields
    })
    .strict(),
  'fs.read': z
    .object({
      requestId: z.string().min(1),
      path: z.string().min(1),
      status: z.enum(['allowed', 'denied']),
      line: z.number().int().positive().nullable().optional(),
      limit: z.number().int().positive().nullable().optional(),
      bytes: z.number().int().nonnegative().nullable().optional(),
      reason: z.string().nullable().optional(),
      ...agentAttributionFields
    })
    .strict(),
  'fs.write': z
    .object({
      requestId: z.string().min(1),
      path: z.string().min(1),
      bytes: z.number().int().nonnegative(),
      status: z.enum(['allowed', 'denied']),
      reason: z.string().nullable().optional(),
      ...agentAttributionFields
    })
    .strict(),
  'terminal.created': z
    .object({
      terminalId: z.string().min(1),
      command: z.string(),
      args: z.array(z.string()),
      cwd: z.string().nullable().optional(),
      status: z.enum(['allowed', 'denied']),
      reason: z.string().nullable().optional(),
      ...agentAttributionFields
    })
    .strict(),
  'terminal.output': z
    .object({
      terminalId: z.string().min(1),
      output: z.string(),
      truncated: z.boolean().optional(),
      ...agentAttributionFields
    })
    .strict(),
  'terminal.exited': z
    .object({
      terminalId: z.string().min(1),
      exitCode: z.number().int().nullable(),
      signal: z.string().nullable().optional(),
      ...agentAttributionFields
    })
    .strict(),
  'proactive.task': z
    .object({
      auditId: z.string().min(1),
      tool: z.enum(['task_create', 'task_update', 'todo_add']),
      status: z.enum([
        'auto_created',
        'updated',
        'pending_confirmation',
        'confirmed',
        'rejected',
        'undone',
        'denied',
        'error'
      ]),
      title: z.string(),
      description: z.string().nullable().optional(),
      priority: z.string().nullable().optional(),
      taskId: z.string().nullable().optional(),
      autoAllowed: z.boolean().optional(),
      errorCode: z.string().nullable().optional()
    })
    .strict(),
  'delegation.requested': z
    .object({
      delegationId: z.string().min(1),
      fromAgentId: z.string().min(1),
      fromAgentName: z.string().min(1),
      toAgentId: z.string().min(1),
      toAgentName: z.string().min(1),
      task: z.string().min(1)
    })
    .strict(),
  'delegation.completed': z
    .object({
      delegationId: z.string().min(1),
      fromAgentId: z.string().min(1).optional(),
      fromAgentName: z.string().min(1).optional(),
      toAgentId: z.string().min(1).optional(),
      toAgentName: z.string().min(1).optional(),
      status: z.enum(['completed', 'failed', 'cancelled']),
      summary: z.string().nullable().optional()
    })
    .strict(),
  'session.unknown_update': z
    .object({
      sessionUpdate: z.string().nullable(),
      raw: z.unknown()
    })
    .strict()
} satisfies Record<SessionEventType, z.ZodType>;

export type SessionEventPayloads = {
  [K in SessionEventType]: z.infer<(typeof sessionEventPayloadSchemas)[K]>;
};

export const sessionEventEnvelopeSchema = z
  .object({
    sessionId: z.string().min(1),
    seq: z.number().int().positive(),
    eventId: z.string().min(1),
    origin: sessionEventOriginSchema,
    type: z.string().min(1),
    payload: z.unknown(),
    schemaVersion: z.number().int().positive(),
    createdAt: z.string().min(1)
  })
  .strict();

export type SessionEventEnvelope = z.infer<typeof sessionEventEnvelopeSchema>;

export const sessionEventInputSchema = z
  .object({
    origin: sessionEventOriginSchema,
    type: sessionEventTypeSchema,
    payload: z.unknown(),
    eventId: z.string().min(1).optional(),
    createdAt: z.string().min(1).optional()
  })
  .strict();

export type SessionEventInput = z.infer<typeof sessionEventInputSchema>;

function issueSummary(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; code: string }>): Array<{ path: string; code: string }> {
  return issues.map((issue) => ({
    path: issue.path.map((part) => String(part)).join('.'),
    code: issue.code
  }));
}

export function parseSessionEventInput(raw: unknown): SessionEventInput {
  const base = sessionEventInputSchema.safeParse(raw);
  if (!base.success) {
    throw new AppError('VALIDATION_FAILED', '事件输入校验失败', {
      details: { issues: issueSummary(base.error.issues) }
    });
  }
  const payloadSchema = sessionEventPayloadSchemas[base.data.type];
  const payload = payloadSchema.safeParse(base.data.payload);
  if (!payload.success) {
    throw new AppError('VALIDATION_FAILED', '事件负载校验失败', {
      details: { type: base.data.type, issues: issueSummary(payload.error.issues) }
    });
  }
  return { ...base.data, payload: payload.data };
}

export function parseSessionEventEnvelope(raw: unknown): SessionEventEnvelope | null {
  const parsed = sessionEventEnvelopeSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export interface RewoundSessionEvent {
  event: SessionEventEnvelope;
  /** Increments after each `session.rewound` so new turns never collide with kept prefix IDs. */
  epoch: number;
}

/**
 * Applies `session.rewound` control events sequentially so the returned events
 * reflect the current visible history of the session.
 */
export function applySessionRewindsWithEpoch(
  events: readonly SessionEventEnvelope[]
): RewoundSessionEvent[] {
  const ordered = events
    .slice()
    .sort((left, right) => left.seq - right.seq || left.eventId.localeCompare(right.eventId));
  let visible: RewoundSessionEvent[] = [];
  let epoch = 0;
  for (const event of ordered) {
    if (event.type === 'session.rewound') {
      const payload = sessionEventPayloadSchemas['session.rewound'].safeParse(event.payload);
      if (payload.success) {
        const fromSeq = payload.data.fromSeq;
        visible = visible.filter((entry) => entry.event.seq < fromSeq);
        epoch += 1;
      }
      continue;
    }
    visible.push({ event, epoch });
  }
  return visible;
}

export function applySessionRewinds(
  events: readonly SessionEventEnvelope[]
): SessionEventEnvelope[] {
  return applySessionRewindsWithEpoch(events).map((entry) => entry.event);
}

export const TRANSCRIPT_ITEM_KINDS = [
  'user_message',
  'agent_message',
  'thought',
  'tool_call',
  'plan',
  'proactive_task',
  'unsupported_update'
] as const;
export type TranscriptItemKind = (typeof TRANSCRIPT_ITEM_KINDS)[number];

export interface TranscriptItemProjection {
  id: string;
  sessionId: string;
  seq: number;
  kind: TranscriptItemKind;
  refId: string;
  text: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface PermissionRequestProjection {
  id: string;
  sessionId: string;
  requestId: string;
  title: string;
  toolCallId: string | null;
  status: string;
  options: PermissionOption[];
  rawInput: unknown;
  requestedSeq: number;
  resolvedSeq: number | null;
  requestedAt: string;
  resolvedAt: string | null;
}

export interface SessionUsageProjection {
  sessionId: string;
  contextUsed: number | null;
  contextSize: number | null;
  costAmount: number | null;
  costCurrency: string | null;
  model: string | null;
  lastTurn: Record<string, unknown> | null;
  updatedSeq: number;
  updatedAt: string;
}

export interface SessionInfoProjection {
  sessionId: string;
  title: string | null;
  updatedAt: string | null;
  seq: number;
}

export interface SessionProjectionState {
  transcriptItems: TranscriptItemProjection[];
  permissionRequests: PermissionRequestProjection[];
  sessionUsage: SessionUsageProjection | null;
  sessionInfo: SessionInfoProjection | null;
  skippedEvents: number;
}

function definedEntries(record: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

export function transcriptItemId(sessionId: string, kind: TranscriptItemKind, refId: string): string {
  return `${sessionId}:transcript:${kind}:${refId}`;
}

export function permissionRequestProjectionId(sessionId: string, requestId: string): string {
  return `${sessionId}:permission:${requestId}`;
}

function attributionOf(payload: Record<string, unknown>): Record<string, unknown> {
  const attribution: Record<string, unknown> = {};
  if (typeof payload['agentId'] === 'string') attribution['agentId'] = payload['agentId'];
  if (typeof payload['agentName'] === 'string') attribution['agentName'] = payload['agentName'];
  return attribution;
}

function attributedRefId(
  role: 'user' | 'agent',
  refId: string,
  payload: Record<string, unknown>
): string {
  if (role === 'user') return refId;
  const agentId = payload['agentId'];
  return typeof agentId === 'string' && agentId.length > 0 ? `${agentId}:${refId}` : refId;
}

export function reduceSessionEvents(
  sessionId: string,
  events: readonly SessionEventEnvelope[]
): SessionProjectionState {
  const ordered = applySessionRewindsWithEpoch(
    events.filter((event) => event.sessionId === sessionId)
  );

  const items = new Map<string, TranscriptItemProjection>();
  const permissions = new Map<string, PermissionRequestProjection>();
  const projection: { usage: SessionUsageProjection | null; info: SessionInfoProjection | null } = {
    usage: null,
    info: null
  };
  let skippedEvents = 0;

  const touchItem = (
    kind: TranscriptItemKind,
    refId: string,
    event: SessionEventEnvelope,
    update: (current: TranscriptItemProjection | undefined) => { text?: string; data?: Record<string, unknown> }
  ): void => {
    const id = transcriptItemId(sessionId, kind, refId);
    const current = items.get(id);
    const patch = update(current);
    items.set(id, {
      id,
      sessionId,
      seq: event.seq,
      kind,
      refId,
      text: patch.text ?? current?.text ?? '',
      data: patch.data ?? current?.data ?? {},
      createdAt: current?.createdAt ?? event.createdAt,
      updatedAt: event.createdAt
    });
  };

  const baseUsage = (): SessionUsageProjection => ({
    sessionId,
    contextUsed: null,
    contextSize: null,
    costAmount: null,
    costCurrency: null,
    model: null,
    lastTurn: null,
    updatedSeq: 0,
    updatedAt: ''
  });

  for (const { event, epoch } of ordered) {
    const scopedRef = (refId: string): string => (epoch > 0 ? `e${epoch}:${refId}` : refId);
    const schema = (sessionEventPayloadSchemas as Record<string, z.ZodType>)[event.type];
    if (!schema) {
      skippedEvents += 1;
      continue;
    }
    const parsed = schema.safeParse(event.payload);
    if (!parsed.success) {
      skippedEvents += 1;
      continue;
    }
    const payload = parsed.data as Record<string, unknown>;

    switch (event.type as SessionEventType) {
      case 'message.delta': {
        const role = payload['role'] === 'user' ? 'user' : 'agent';
        const kind: TranscriptItemKind = role === 'user' ? 'user_message' : 'agent_message';
        const messageId = String(payload['messageId']);
        const refId = attributedRefId(role, messageId, payload);
        const delta = String(payload['delta']);
        const attribution = attributionOf(payload);
        touchItem(kind, scopedRef(refId), event, (current) => ({
          text: `${current?.text ?? ''}${delta}`,
          ...(Object.keys(attribution).length > 0
            ? { data: { ...(current?.data ?? {}), ...attribution } }
            : {})
        }));
        break;
      }
      case 'message.completed': {
        const role = payload['role'] === 'user' ? 'user' : 'agent';
        const kind: TranscriptItemKind = role === 'user' ? 'user_message' : 'agent_message';
        const messageId = String(payload['messageId']);
        const refId = attributedRefId(role, messageId, payload);
        const text = payload['text'];
        const stopReason = payload['stopReason'];
        const attachments = payload['attachments'];
        touchItem(kind, scopedRef(refId), event, (current) => ({
          ...(typeof text === 'string' ? { text } : {}),
          data: definedEntries({
            ...(current?.data ?? {}),
            ...(stopReason !== undefined ? { stopReason } : {}),
            ...(Array.isArray(attachments) ? { attachments } : {}),
            ...attributionOf(payload)
          })
        }));
        break;
      }
      case 'thought.delta': {
        const messageId = String(payload['messageId']);
        const refId = attributedRefId('agent', messageId, payload);
        const delta = String(payload['delta']);
        const attribution = attributionOf(payload);
        touchItem('thought', scopedRef(refId), event, (current) => ({
          text: `${current?.text ?? ''}${delta}`,
          ...(Object.keys(attribution).length > 0
            ? { data: { ...(current?.data ?? {}), ...attribution } }
            : {})
        }));
        break;
      }
      case 'thought.completed': {
        const messageId = String(payload['messageId']);
        const refId = attributedRefId('agent', messageId, payload);
        const text = payload['text'];
        const attribution = attributionOf(payload);
        touchItem('thought', scopedRef(refId), event, (current) => ({
          ...(typeof text === 'string' ? { text } : {}),
          data: { ...(current?.data ?? {}), ...attribution }
        }));
        break;
      }
      case 'tool_call.upsert': {
        const toolCallId = String(payload['toolCallId']);
        const refId = attributedRefId('agent', toolCallId, payload);
        const fields = definedEntries(payload);
        delete fields['toolCallId'];
        const title = payload['title'];
        touchItem('tool_call', scopedRef(refId), event, (current) => ({
          ...(typeof title === 'string' ? { text: title } : {}),
          data: { ...(current?.data ?? {}), ...fields }
        }));
        break;
      }
      case 'plan.updated': {
        const entries = (payload['entries'] as Array<Record<string, unknown>>).map((entry) =>
          definedEntries(entry)
        );
        const refId = attributedRefId('agent', 'plan', payload);
        const attribution = attributionOf(payload);
        touchItem('plan', scopedRef(refId), event, () => ({
          text: entries.map((entry) => String(entry['content'] ?? '')).join('\n'),
          data: { entries, ...attribution }
        }));
        break;
      }
      case 'permission.requested': {
        const requestId = String(payload['requestId']);
        const id = permissionRequestProjectionId(sessionId, scopedRef(requestId));
        const current = permissions.get(id);
        const options = ((payload['options'] as Array<Record<string, unknown>> | undefined) ?? []).map((option) =>
          definedEntries(option)
        ) as PermissionOption[];
        permissions.set(id, {
          id,
          sessionId,
          requestId,
          title: String(payload['title'] ?? ''),
          toolCallId: (payload['toolCallId'] as string | null | undefined) ?? null,
          status: current?.status ?? 'pending',
          options,
          rawInput: payload['rawInput'] ?? null,
          requestedSeq: current?.requestedSeq ?? event.seq,
          resolvedSeq: current?.resolvedSeq ?? null,
          requestedAt: current?.requestedAt ?? event.createdAt,
          resolvedAt: current?.resolvedAt ?? null
        });
        break;
      }
      case 'permission.resolved': {
        const requestId = String(payload['requestId']);
        const id = permissionRequestProjectionId(sessionId, scopedRef(requestId));
        const current = permissions.get(id);
        const decision = String(payload['decision']);
        const resolvedAt = typeof payload['resolvedAt'] === 'string' ? payload['resolvedAt'] : event.createdAt;
        if (current) {
          permissions.set(id, {
            ...current,
            status: decision,
            resolvedSeq: event.seq,
            resolvedAt
          });
        } else {
          permissions.set(id, {
            id,
            sessionId,
            requestId,
            title: '',
            toolCallId: null,
            status: decision,
            options: [],
            rawInput: null,
            requestedSeq: event.seq,
            resolvedSeq: event.seq,
            requestedAt: event.createdAt,
            resolvedAt
          });
        }
        break;
      }
      case 'session.info_updated': {
        const title = payload['title'];
        const updatedAt = payload['updatedAt'];
        const currentInfo = projection.info;
        projection.info = {
          sessionId,
          title: title !== undefined ? (title as string | null) : (currentInfo?.title ?? null),
          updatedAt:
            updatedAt !== undefined ? (updatedAt as string | null) : (currentInfo?.updatedAt ?? null),
          seq: event.seq
        };
        break;
      }
      case 'usage.updated': {
        const base = projection.usage ?? baseUsage();
        const cost = payload['cost'] as { amount: number; currency: string } | null | undefined;
        const model = payload['model'];
        projection.usage = {
          ...base,
          contextUsed: payload['used'] !== undefined ? (payload['used'] as number | null) : base.contextUsed,
          contextSize: payload['size'] !== undefined ? (payload['size'] as number | null) : base.contextSize,
          costAmount: cost !== undefined ? (cost?.amount ?? null) : base.costAmount,
          costCurrency: cost !== undefined ? (cost?.currency ?? null) : base.costCurrency,
          model: model !== undefined ? (model as string | null) : base.model,
          updatedSeq: event.seq,
          updatedAt: event.createdAt
        };
        break;
      }
      case 'turn.completed': {
        const base = projection.usage ?? baseUsage();
        projection.usage = {
          ...base,
          lastTurn: definedEntries(payload),
          updatedSeq: event.seq,
          updatedAt: event.createdAt
        };
        break;
      }
      case 'fs.read': {
        const requestId = String(payload['requestId']);
        const path = String(payload['path']);
        touchItem('tool_call', scopedRef(`fs-read:${requestId}`), event, (current) => ({
          text: `读取 ${path}`,
          data: { ...(current?.data ?? {}), category: 'fs_read', ...definedEntries(payload) }
        }));
        break;
      }
      case 'fs.write': {
        const requestId = String(payload['requestId']);
        const path = String(payload['path']);
        touchItem('tool_call', scopedRef(`fs-write:${requestId}`), event, (current) => ({
          text: `写入 ${path}`,
          data: { ...(current?.data ?? {}), category: 'fs_write', ...definedEntries(payload) }
        }));
        break;
      }
      case 'terminal.created': {
        const terminalId = String(payload['terminalId']);
        touchItem('tool_call', scopedRef(`terminal:${terminalId}`), event, (current) => ({
          text: `终端 ${String(payload['command'] ?? '')}`,
          data: { ...(current?.data ?? {}), category: 'terminal', ...definedEntries(payload) }
        }));
        break;
      }
      case 'terminal.output': {
        const terminalId = String(payload['terminalId']);
        touchItem('tool_call', scopedRef(`terminal:${terminalId}`), event, (current) => ({
          data: {
            ...(current?.data ?? {}),
            category: 'terminal',
            output: `${String((current?.data ?? {})['output'] ?? '')}${String(payload['output'] ?? '')}`,
            ...(payload['truncated'] !== undefined ? { truncated: payload['truncated'] } : {})
          }
        }));
        break;
      }
      case 'terminal.exited': {
        const terminalId = String(payload['terminalId']);
        touchItem('tool_call', scopedRef(`terminal:${terminalId}`), event, (current) => ({
          data: {
            ...(current?.data ?? {}),
            category: 'terminal',
            exitCode: payload['exitCode'],
            ...(payload['signal'] !== undefined ? { signal: payload['signal'] } : {})
          }
        }));
        break;
      }
      case 'proactive.task': {
        const auditId = String(payload['auditId']);
        const fields = definedEntries(payload);
        delete fields['auditId'];
        touchItem('proactive_task', scopedRef(auditId), event, (current) => ({
          ...(typeof payload['title'] === 'string' ? { text: payload['title'] } : {}),
          data: { ...(current?.data ?? {}), ...fields }
        }));
        break;
      }
      case 'session.unknown_update': {
        const sessionUpdate = typeof payload['sessionUpdate'] === 'string' ? payload['sessionUpdate'] : null;
        const refId = `unknown:${event.eventId}`;
        touchItem('unsupported_update', scopedRef(refId), event, (current) => ({
          ...(current?.text ? {} : { text: '不支持的更新类型' }),
          data: {
            ...(current?.data ?? {}),
            sessionUpdate,
            rawPayload: payload['raw']
          }
        }));
        break;
      }
      case 'session.commands_updated':
      case 'session.resumed':
      case 'session.rewound':
      case 'session.closed':
      case 'delegation.requested':
      case 'delegation.completed':
        break;
    }
  }

  const transcriptItems = Array.from(items.values()).sort(
    (left, right) => left.seq - right.seq || left.id.localeCompare(right.id)
  );
  const permissionRequests = Array.from(permissions.values()).sort(
    (left, right) => left.requestedSeq - right.requestedSeq || left.id.localeCompare(right.id)
  );

  return {
    transcriptItems,
    permissionRequests,
    sessionUsage: projection.usage,
    sessionInfo: projection.info,
    skippedEvents
  };
}
