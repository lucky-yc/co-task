import { isRecord } from './canonical.js';
import { ImportError } from './errors.js';
import type {
  ImportRunRow,
  ImportRunStatus,
  ReplayEventKind,
  SessionEventRow,
  SessionRow
} from './types.js';

const RUN_STATUSES: readonly ImportRunStatus[] = [
  'staging',
  'staged',
  'idempotent',
  'imported',
  'truncated_imported',
  'failed'
];

export function asString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new ImportError('storage_failed', `Unexpected non-string value in column "${field}"`);
  }
  return value;
}

export function asNullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asString(value, field);
}

export function asNumber(value: unknown, field: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  throw new ImportError('storage_failed', `Unexpected non-numeric value in column "${field}"`);
}

export function asNullableNumber(value: unknown, field: string): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asNumber(value, field);
}

export function asFlag(value: unknown, field: string): boolean {
  const num = asNumber(value, field);
  return num !== 0;
}

export function asNullableFlag(value: unknown, field: string): boolean | null {
  if (value === null || value === undefined) {
    return null;
  }
  return asFlag(value, field);
}

function asEventKind(value: unknown): ReplayEventKind {
  if (value === 'known' || value === 'unknown') {
    return value;
  }
  throw new ImportError('storage_failed', 'Unexpected event kind in session_events');
}

function asRunStatus(value: unknown): ImportRunStatus {
  if (typeof value === 'string' && (RUN_STATUSES as readonly string[]).includes(value)) {
    return value as ImportRunStatus;
  }
  throw new ImportError('storage_failed', 'Unexpected status in import_runs');
}

export function mapSessionRow(row: Record<string, unknown>): SessionRow {
  const metaJson = asNullableString(row['meta_json'], 'meta_json');
  let meta: Record<string, unknown> | null = null;
  if (metaJson !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(metaJson);
    } catch (err) {
      throw new ImportError('storage_failed', 'sessions.meta_json is not valid JSON', {
        cause: err
      });
    }
    if (!isRecord(parsed)) {
      throw new ImportError('storage_failed', 'sessions.meta_json must decode to an object');
    }
    meta = parsed;
  }
  return {
    sessionId: asString(row['session_id'], 'session_id'),
    cwd: asNullableString(row['cwd'], 'cwd'),
    title: asNullableString(row['title'], 'title'),
    importedAt: asString(row['imported_at'], 'imported_at'),
    replayHash: asString(row['replay_hash'], 'replay_hash'),
    eventCount: asNumber(row['event_count'], 'event_count'),
    byteCount: asNumber(row['byte_count'], 'byte_count'),
    truncated: asFlag(row['truncated'], 'truncated'),
    unknownCount: asNumber(row['unknown_count'], 'unknown_count'),
    duplicateCount: asNumber(row['duplicate_count'], 'duplicate_count'),
    droppedCount: asNumber(row['dropped_count'], 'dropped_count'),
    meta
  };
}

export function mapEventRow(row: Record<string, unknown>): SessionEventRow {
  const rawJson = asString(row['raw_json'], 'raw_json');
  let raw: unknown;
  try {
    raw = JSON.parse(rawJson);
  } catch (err) {
    throw new ImportError('storage_failed', 'session_events.raw_json is not valid JSON', {
      cause: err
    });
  }
  return {
    sessionId: asString(row['session_id'], 'session_id'),
    seq: asNumber(row['seq'], 'seq'),
    eventId: asNullableString(row['event_id'], 'event_id'),
    kind: asEventKind(row['kind']),
    sessionUpdate: asString(row['session_update'], 'session_update'),
    rawJson,
    raw,
    bytes: asNumber(row['bytes'], 'bytes')
  };
}

export function mapImportRunRow(row: Record<string, unknown>): ImportRunRow {
  return {
    id: asString(row['id'], 'id'),
    sessionId: asString(row['session_id'], 'session_id'),
    startedAt: asString(row['started_at'], 'started_at'),
    finishedAt: asNullableString(row['finished_at'], 'finished_at'),
    status: asRunStatus(row['status']),
    storedCount: asNullableNumber(row['stored_count'], 'stored_count'),
    droppedCount: asNullableNumber(row['dropped_count'], 'dropped_count'),
    duplicateCount: asNullableNumber(row['duplicate_count'], 'duplicate_count'),
    unknownCount: asNullableNumber(row['unknown_count'], 'unknown_count'),
    truncated: asNullableFlag(row['truncated'], 'truncated'),
    error: asNullableString(row['error'], 'error')
  };
}
