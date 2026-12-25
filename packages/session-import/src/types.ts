/**
 * Shared public types and constants for `@cotast/session-import`.
 */
import type { DatabaseSync } from 'node:sqlite';

/**
 * Default replay limits from ADR-0002 / proposal §4.3.2:
 * a single session replay stores at most 20,000 events or 20 MB of raw JSON.
 */
export const IMPORT_LIMITS = {
  maxEvents: 20_000,
  maxBytes: 20 * 1024 * 1024
} as const;

export interface ImportLimits {
  maxEvents: number;
  maxBytes: number;
}

/** Default single-flight lock TTL; long enough to cover the ~120 s replay timeout. */
export const DEFAULT_LOCK_TTL_MS = 120_000;

/**
 * ACP `session/update` variants that M0 knows about. `token_usage` is still a
 * Draft RFD and is deliberately kept as a known type; any other
 * `sessionUpdate` is stored with `kind = 'unknown'` and its raw payload intact.
 */
export const KNOWN_SESSION_UPDATES = [
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
  'available_commands_update',
  'current_mode_update',
  'usage_update',
  'config_option_update',
  'session_info_update',
  'token_usage'
] as const;

export type KnownSessionUpdate = (typeof KNOWN_SESSION_UPDATES)[number];

export type ReplayEventKind = 'known' | 'unknown';

export interface ReplayUpdate {
  sessionUpdate: string;
  [key: string]: unknown;
}

/**
 * Flexible replay event shape accepted by {@link SessionReplayImporter.importReplay}.
 * Extra fields are preserved verbatim in `raw_json`.
 */
export interface ReplayEvent {
  id?: string;
  eventId?: string;
  seq?: number;
  update: ReplayUpdate;
  timestamp?: string;
  _meta?: Record<string, unknown>;
  raw?: unknown;
  [key: string]: unknown;
}

/** Normalized event ready to be staged. Not exported from the package root. */
export interface NormalizedReplayEvent {
  eventId: string | null;
  kind: ReplayEventKind;
  sessionUpdate: string;
  rawJson: string;
  bytes: number;
}

export interface ImportSessionInput {
  sessionId: string;
  cwd?: string;
  title?: string;
  meta?: Record<string, unknown>;
}

export interface ImportReplayInput {
  session: ImportSessionInput;
  events: AsyncIterable<ReplayEvent> | Iterable<ReplayEvent>;
  /**
   * Accepted for caller correlation (e.g. a UI refresh token). It is not part
   * of `replayHash` and is not persisted in M0.
   */
  refreshKey?: string;
}

export type ImportReplayStatus = 'imported' | 'idempotent' | 'truncated_imported';

export interface ImportReplayResult {
  sessionId: string;
  status: ImportReplayStatus;
  storedCount: number;
  duplicateCount: number;
  unknownCount: number;
  droppedCount: number;
  truncated: boolean;
  byteCount: number;
  replayHash: string;
  replacedPrevious: boolean;
  /** Audit row id in `import_runs` for this attempt. */
  runId: string;
}

export type ImportRunStatus =
  | 'staging'
  | 'staged'
  | 'idempotent'
  | 'imported'
  | 'truncated_imported'
  | 'failed';

export interface ImportRunRow {
  id: string;
  sessionId: string;
  startedAt: string;
  finishedAt: string | null;
  status: ImportRunStatus;
  storedCount: number | null;
  droppedCount: number | null;
  duplicateCount: number | null;
  unknownCount: number | null;
  truncated: boolean | null;
  error: string | null;
}

export interface SessionRow {
  sessionId: string;
  cwd: string | null;
  title: string | null;
  importedAt: string;
  replayHash: string;
  eventCount: number;
  byteCount: number;
  truncated: boolean;
  unknownCount: number;
  duplicateCount: number;
  droppedCount: number;
  meta: Record<string, unknown> | null;
}

export interface SessionEventRow {
  sessionId: string;
  seq: number;
  eventId: string | null;
  kind: ReplayEventKind;
  sessionUpdate: string;
  rawJson: string;
  /** `JSON.parse(rawJson)` for convenience; consumers must treat it as untrusted. */
  raw: unknown;
  bytes: number;
}

export interface SessionReplayImporterOptions {
  /** Path to the SQLite database file. The importer opens and owns the connection. */
  dbPath?: string;
  /** Existing connection. The importer uses it but does not close it in `close()`. */
  db?: DatabaseSync;
  /** Overrides for {@link IMPORT_LIMITS}; used by tests and custom policies. */
  limits?: Partial<ImportLimits>;
  /** Single-flight lock TTL in milliseconds. Defaults to {@link DEFAULT_LOCK_TTL_MS}. */
  lockTtlMs?: number;
  /** Injectable clock (milliseconds since epoch). Defaults to `Date.now`. */
  now?: () => number;
  /**
   * Test-only hook invoked inside the atomic replace transaction right before
   * `COMMIT`. Throwing from it exercises rollback; do not use in production.
   */
  onBeforeCommit?: () => void;
}
