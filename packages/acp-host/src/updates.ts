import type {
  AcpCost,
  AcpMessageChunkUpdate,
  AcpNormalizedUpdate,
  AcpPlanEntry,
  AcpTokenCounts
} from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function arrayOrNull(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

function normalizeCost(value: unknown): AcpCost | null {
  const record = isRecord(value) ? value : null;
  if (!record) return null;
  return {
    amount: numberOrNull(record.amount) ?? 0,
    currency: stringOrNull(record.currency) ?? ''
  };
}

function normalizePlanEntries(value: unknown): AcpPlanEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: AcpPlanEntry[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    entries.push({
      content: stringOrNull(item.content) ?? '',
      priority: stringOrNull(item.priority),
      status: stringOrNull(item.status)
    });
  }
  return entries;
}

function normalizeTokenCounts(value: unknown): AcpTokenCounts | null {
  if (!isRecord(value)) return null;
  return {
    totalTokens: numberOrNull(value.totalTokens),
    inputTokens: numberOrNull(value.inputTokens),
    outputTokens: numberOrNull(value.outputTokens),
    thoughtTokens: numberOrNull(value.thoughtTokens),
    cachedReadTokens: numberOrNull(value.cachedReadTokens),
    cachedWriteTokens: numberOrNull(value.cachedWriteTokens)
  };
}

function normalizeChunk(
  sessionId: string,
  kind: AcpMessageChunkUpdate['kind'],
  raw: unknown,
  update: Record<string, unknown>
): AcpMessageChunkUpdate {
  const content = isRecord(update.content) ? update.content : null;
  const isTextContent = content !== null && (content.type === 'text' || content.type === undefined);
  return {
    sessionId,
    kind,
    raw,
    content: update.content ?? null,
    text: isTextContent && typeof content.text === 'string' ? content.text : null,
    messageId: stringOrNull(update.messageId)
  };
}

/**
 * Update tags that only exist in the SDK `/unstable` schema (`token_usage`,
 * `prompt_suggestions_update`, `cursor_update`).
 */
const DRAFT_SESSION_UPDATES: ReadonlySet<string> = new Set([
  'token_usage',
  'prompt_suggestions_update',
  'cursor_update'
]);

/**
 * Normalizes a raw `session/update` payload. Never throws and never drops the
 * raw payload: unknown tags become `kind: 'unknown'` with `raw` preserved.
 */
export function normalizeSessionUpdate(sessionId: string, raw: unknown): AcpNormalizedUpdate {
  const update = isRecord(raw) ? raw : null;
  if (!update) {
    return { sessionId, kind: 'unknown', raw, sessionUpdate: null, draft: false };
  }
  const tag = stringOrNull(update.sessionUpdate);

  switch (tag) {
    case 'agent_message_chunk':
    case 'user_message_chunk':
    case 'agent_thought_chunk':
      return normalizeChunk(sessionId, tag, raw, update);

    case 'tool_call':
    case 'tool_call_update':
      return {
        sessionId,
        kind: tag,
        raw,
        toolCallId: stringOrNull(update.toolCallId) ?? '',
        title: stringOrNull(update.title),
        name: stringOrNull(update.name),
        toolKind: stringOrNull(update.kind),
        status: stringOrNull(update.status),
        content: arrayOrNull(update.content),
        locations: arrayOrNull(update.locations),
        rawInput: update.rawInput,
        rawOutput: update.rawOutput
      };

    case 'plan':
      return {
        sessionId,
        kind: 'plan',
        raw,
        entries: normalizePlanEntries(update.entries)
      };

    case 'available_commands_update':
      return {
        sessionId,
        kind: 'available_commands_update',
        raw,
        availableCommands: arrayOrNull(update.availableCommands) ?? []
      };

    case 'current_mode_update':
      return {
        sessionId,
        kind: 'current_mode_update',
        raw,
        currentModeId: stringOrNull(update.currentModeId)
      };

    case 'usage_update': {
      const result: Extract<AcpNormalizedUpdate, { kind: 'usage_update' }> = {
        sessionId,
        kind: 'usage_update',
        raw,
        used: numberOrNull(update.used) ?? 0,
        size: numberOrNull(update.size) ?? 0,
        cost: normalizeCost(update.cost),
        snapshot: true
      };
      if (update.cumulativeUsage !== undefined) {
        result.cumulativeUsage = update.cumulativeUsage;
      }
      return result;
    }

    case 'token_usage':
      return {
        sessionId,
        kind: 'draft_token_usage',
        raw,
        draft: true,
        model: stringOrNull(update.model),
        usage: normalizeTokenCounts(update.usage)
      };

    default:
      return {
        sessionId,
        kind: 'unknown',
        raw,
        sessionUpdate: tag,
        draft: tag !== null && DRAFT_SESSION_UPDATES.has(tag)
      };
  }
}
