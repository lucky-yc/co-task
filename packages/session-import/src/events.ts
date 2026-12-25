import { Buffer } from 'node:buffer';
import { canonicalJsonStringify, isRecord } from './canonical.js';
import { ImportError } from './errors.js';
import { KNOWN_SESSION_UPDATES, type NormalizedReplayEvent, type ReplayEventKind } from './types.js';

const KNOWN_UPDATE_SET: ReadonlySet<string> = new Set(KNOWN_SESSION_UPDATES);

export function isKnownSessionUpdate(sessionUpdate: string): boolean {
  return KNOWN_UPDATE_SET.has(sessionUpdate);
}

/**
 * Validate and normalize one inbound replay event.
 *
 * - `update.sessionUpdate` must be a non-empty string; every other shape is
 *   accepted and preserved in the canonical compact JSON.
 * - `eventId` wins over `id` when both are present; empty ids are treated as absent.
 * - Unknown update types are classified as `'unknown'` but never dropped.
 */
export function normalizeReplayEvent(input: unknown): NormalizedReplayEvent {
  if (!isRecord(input)) {
    throw new ImportError('invalid_event', 'Replay event must be a JSON object');
  }
  const update = input['update'];
  if (!isRecord(update)) {
    throw new ImportError('invalid_event', 'Replay event must contain an "update" object');
  }
  const sessionUpdate = update['sessionUpdate'];
  if (typeof sessionUpdate !== 'string' || sessionUpdate.length === 0) {
    throw new ImportError(
      'invalid_event',
      'Replay event "update.sessionUpdate" must be a non-empty string'
    );
  }
  const eventId = resolveEventId(input);
  let rawJson: string;
  try {
    rawJson = canonicalJsonStringify(input);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ImportError('invalid_event', `Replay event is not JSON-serializable: ${detail}`, {
      cause: err
    });
  }
  const bytes = Buffer.byteLength(rawJson, 'utf8');
  const kind: ReplayEventKind = KNOWN_UPDATE_SET.has(sessionUpdate) ? 'known' : 'unknown';
  return { eventId, kind, sessionUpdate, rawJson, bytes };
}

function resolveEventId(event: Record<string, unknown>): string | null {
  for (const key of ['eventId', 'id'] as const) {
    const value = event[key];
    if (value === undefined || value === null) {
      continue;
    }
    if (typeof value !== 'string') {
      throw new ImportError('invalid_event', `Replay event "${key}" must be a string when present`);
    }
    if (value.length > 0) {
      return value;
    }
  }
  return null;
}
