import { createHash } from 'node:crypto';
import { canonicalJsonStringify, isRecord } from './canonical.js';
import { ImportError } from './errors.js';
import { normalizeReplayEvent } from './events.js';
import { IMPORT_LIMITS, type ImportLimits, type ReplayEvent } from './types.js';

export type ReplayCollectorOutcome = 'stored' | 'duplicate' | 'dropped';

export interface ReplayConflict {
  identityKind: 'event_id';
  identity: string;
  distinctContents: number;
}

export interface ReplayCollectorOptions {
  /** ACP session id targeted by `session/load`. */
  sessionId: string;
  limits?: Partial<ImportLimits>;
}

export interface ReplayCollectorSummary {
  receivedCount: number;
  storedCount: number;
  byteCount: number;
  duplicateCount: number;
  unknownCount: number;
  droppedCount: number;
  truncated: boolean;
  conflictCount: number;
}

function resolveLimits(overrides: Partial<ImportLimits> | undefined): ImportLimits {
  const maxEvents = overrides?.maxEvents ?? IMPORT_LIMITS.maxEvents;
  const maxBytes = overrides?.maxBytes ?? IMPORT_LIMITS.maxBytes;
  if (!Number.isInteger(maxEvents) || maxEvents < 0) {
    throw new ImportError('invalid_input', 'limits.maxEvents must be a non-negative integer');
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 0) {
    throw new ImportError('invalid_input', 'limits.maxBytes must be a non-negative integer');
  }
  return { maxEvents, maxBytes };
}

function stableIdentity(
  sessionUpdate: string,
  update: Record<string, unknown>,
  eventId: string | null
): string | null {
  if (eventId !== null) return `event:${eventId}`;
  const messageId = update['messageId'];
  if (typeof messageId === 'string' && messageId.length > 0) {
    return `message:${sessionUpdate}:${messageId}`;
  }
  const toolCallId = update['toolCallId'];
  if (typeof toolCallId === 'string' && toolCallId.length > 0) {
    return `tool_call:${sessionUpdate}:${toolCallId}`;
  }
  return null;
}

/**
 * Deterministic event id for a stored replay fragment, used when ingesting a
 * replay snapshot into the app event log so refreshes stay idempotent.
 */
export function deriveReplayEventId(scope: string, seq: number, rawJson: string): string {
  const digest = createHash('sha256')
    .update(`cotask:replay:event:v1\n${scope}\n${seq}\n${rawJson}\n`)
    .digest('hex')
    .slice(0, 32);
  return `replay_${digest}`;
}

/**
 * Collects `session/update` frames emitted while `session/load` replays a
 * vendor session. Frames are validated/normalized with the frozen v1 replay
 * contract, exact duplicate deliveries sharing a stable identifier are
 * collapsed, and event/byte limits are enforced with truncation accounting.
 *
 * Conflicting payloads for the same stable identifier are never dropped.
 */
export class ReplayCollector implements Iterable<ReplayEvent> {
  readonly sessionId: string;
  private readonly limits: ImportLimits;
  private readonly stored: ReplayEvent[] = [];
  private readonly seenContents = new Map<string, Set<string>>();
  private readonly eventIdContents = new Map<string, Set<string>>();
  private receivedCount = 0;
  private storedCount = 0;
  private byteCount = 0;
  private duplicateCount = 0;
  private unknownCount = 0;
  private droppedCount = 0;
  private truncated = false;

  constructor(options: ReplayCollectorOptions) {
    if (!options || typeof options.sessionId !== 'string' || options.sessionId.length === 0) {
      throw new ImportError('invalid_input', 'ReplayCollector requires a non-empty sessionId');
    }
    this.sessionId = options.sessionId;
    this.limits = resolveLimits(options.limits);
  }

  get isTruncated(): boolean {
    return this.truncated;
  }

  get conflictCount(): number {
    let count = 0;
    for (const contents of this.eventIdContents.values()) {
      if (contents.size > 1) count += 1;
    }
    return count;
  }

  getConflicts(): ReplayConflict[] {
    const conflicts: ReplayConflict[] = [];
    for (const [identity, contents] of this.eventIdContents) {
      if (contents.size > 1) {
        conflicts.push({ identityKind: 'event_id', identity, distinctContents: contents.size });
      }
    }
    return conflicts;
  }

  /**
   * Accepts a raw `session/update` notification params object:
   * `{ sessionId, update, ... }`. Frames for another session are rejected.
   */
  push(frame: unknown): ReplayCollectorOutcome {
    if (!isRecord(frame)) {
      throw new ImportError('invalid_event', 'Replay frame must be an object');
    }
    if ('sessionId' in frame && frame['sessionId'] !== this.sessionId) {
      throw new ImportError(
        'invalid_event',
        `Replay frame sessionId does not match target session ${this.sessionId}`
      );
    }
    this.receivedCount += 1;
    if (this.truncated) {
      this.droppedCount += 1;
      return 'dropped';
    }
    const update = frame['update'];
    if (!isRecord(update)) {
      throw new ImportError('invalid_event', 'Replay frame must contain an "update" object');
    }
    const candidate: Record<string, unknown> = { update };
    for (const key of ['eventId', 'id', 'timestamp', '_meta', 'raw'] as const) {
      if (key in frame) candidate[key] = frame[key];
    }
    const normalized = normalizeReplayEvent(candidate);

    let contentHash: string | null = null;
    const identity = stableIdentity(normalized.sessionUpdate, update, normalized.eventId);
    if (identity !== null) {
      contentHash = createHash('sha256').update(normalized.rawJson).digest('hex');
      const seen = this.seenContents.get(identity);
      if (seen?.has(contentHash)) {
        this.duplicateCount += 1;
        return 'duplicate';
      }
    }

    if (
      this.storedCount >= this.limits.maxEvents ||
      this.byteCount + normalized.bytes > this.limits.maxBytes
    ) {
      this.truncated = true;
      this.droppedCount += 1;
      return 'dropped';
    }

    if (identity !== null && contentHash !== null) {
      let seen = this.seenContents.get(identity);
      if (!seen) {
        seen = new Set<string>();
        this.seenContents.set(identity, seen);
      }
      seen.add(contentHash);
      if (normalized.eventId !== null) {
        let contents = this.eventIdContents.get(normalized.eventId);
        if (!contents) {
          contents = new Set<string>();
          this.eventIdContents.set(normalized.eventId, contents);
        }
        contents.add(contentHash);
      }
    }

    this.stored.push(candidate as unknown as ReplayEvent);
    this.storedCount += 1;
    this.byteCount += normalized.bytes;
    if (normalized.kind === 'unknown') this.unknownCount += 1;
    return 'stored';
  }

  /** Convenience wrapper for an already-unwrapped `update` payload. */
  pushUpdate(update: unknown): ReplayCollectorOutcome {
    return this.push({ sessionId: this.sessionId, update });
  }

  events(): ReplayEvent[] {
    return [...this.stored];
  }

  summary(): ReplayCollectorSummary {
    return {
      receivedCount: this.receivedCount,
      storedCount: this.storedCount,
      byteCount: this.byteCount,
      duplicateCount: this.duplicateCount,
      unknownCount: this.unknownCount,
      droppedCount: this.droppedCount,
      truncated: this.truncated,
      conflictCount: this.conflictCount
    };
  }

  [Symbol.iterator](): Iterator<ReplayEvent> {
    return this.stored[Symbol.iterator]();
  }

  /** Canonical JSON of the collected events (handy for tests/diagnostics). */
  toCanonicalJson(): string {
    return canonicalJsonStringify(this.stored);
  }
}

/**
 * Derives a deterministic `replayKey` for collector events that lacks one, so
 * callers can build a stable idempotency token for an import batch.
 */
export function replaySnapshotDigest(events: Iterable<ReplayEvent>): string {
  const hash = createHash('sha256');
  hash.update('cotask:replay:snapshot:v1\n');
  for (const event of events) {
    hash.update(canonicalJsonStringify(event));
    hash.update('\n');
  }
  return hash.digest('hex');
}
