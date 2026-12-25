import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { canonicalJsonStringify, isRecord } from './canonical.js';
import { ImportError, ImportInProgressError, errorText, toImportError } from './errors.js';
import { normalizeReplayEvent } from './events.js';
import { mapEventRow, mapImportRunRow, mapSessionRow, asNumber, asString } from './rows.js';
import { ensureImportSchema } from './schema.js';
import {
  DEFAULT_LOCK_TTL_MS,
  IMPORT_LIMITS,
  type ImportLimits,
  type ImportReplayInput,
  type ImportReplayResult,
  type ImportRunRow,
  type ImportSessionInput,
  type ReplayEvent,
  type SessionEventRow,
  type SessionReplayImporterOptions,
  type SessionRow
} from './types.js';

const BUSY_TIMEOUT_MS = 5000;
const MAX_ERROR_TEXT_LENGTH = 2000;
const REPLAY_HASH_PREFIX = 'cotast:replay:v1\n';

interface StagedSummary {
  storedCount: number;
  byteCount: number;
  duplicateCount: number;
  unknownCount: number;
  droppedCount: number;
  truncated: boolean;
  replayHash: string;
}

interface ValidatedInput {
  session: ImportSessionInput;
  metaJson: string | null;
  events: AsyncIterable<ReplayEvent> | Iterable<ReplayEvent>;
}

interface ReplaceParams {
  importId: string;
  runId: string;
  sessionId: string;
  cwd: string | null;
  title: string | null;
  metaJson: string | null;
  staged: StagedSummary;
  status: 'imported' | 'truncated_imported';
  owner: string;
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

/**
 * Minimal vendor-session replay importer (M0).
 *
 * Semantics: stage all events under a fresh `import_id`, then either detect an
 * identical replay by hash (idempotent no-op) or atomically replace the
 * committed projection inside a single `BEGIN IMMEDIATE` transaction. A
 * DB-backed single-flight lock prevents concurrent imports of the same session.
 * The importer never talks to the agent and only touches its own SQLite tables.
 */
export class SessionReplayImporter {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly limits: ImportLimits;
  private readonly lockTtlMs: number;
  private readonly now: () => number;
  private readonly onBeforeCommit: (() => void) | undefined;
  private readonly inProcessLocks = new Map<string, string>();
  private closed = false;

  constructor(options: SessionReplayImporterOptions) {
    if (options.db !== undefined && options.dbPath !== undefined) {
      throw new ImportError('invalid_input', 'Provide either "db" or "dbPath", not both');
    }
    if (options.db === undefined && (typeof options.dbPath !== 'string' || options.dbPath.length === 0)) {
      throw new ImportError('invalid_input', 'SessionReplayImporter requires "db" or a non-empty "dbPath"');
    }
    this.limits = resolveLimits(options.limits);
    const lockTtlMs = options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS;
    if (!Number.isFinite(lockTtlMs) || lockTtlMs <= 0) {
      throw new ImportError('invalid_input', 'lockTtlMs must be a positive number');
    }
    this.lockTtlMs = lockTtlMs;
    const now = options.now ?? Date.now;
    if (typeof now !== 'function') {
      throw new ImportError('invalid_input', '"now" must be a function');
    }
    this.now = now;
    if (options.onBeforeCommit !== undefined && typeof options.onBeforeCommit !== 'function') {
      throw new ImportError('invalid_input', '"onBeforeCommit" must be a function');
    }
    this.onBeforeCommit = options.onBeforeCommit;

    let db: DatabaseSync;
    let ownsDb = false;
    if (options.db !== undefined) {
      db = options.db;
    } else {
      const dbPath = options.dbPath as string;
      try {
        db = new DatabaseSync(dbPath, { timeout: BUSY_TIMEOUT_MS });
      } catch (err) {
        throw toImportError(err, 'storage_failed', `Failed to open import database at "${dbPath}"`);
      }
      ownsDb = true;
    }

    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
      db.exec('PRAGMA foreign_keys = ON');
      if (ownsDb) {
        db.exec('PRAGMA journal_mode = WAL');
        db.exec('PRAGMA synchronous = NORMAL');
      }
      ensureImportSchema(db);
    } catch (err) {
      if (ownsDb) {
        try {
          db.close();
        } catch {
          // Ignore close failures while reporting the initialization error.
        }
      }
      throw toImportError(err, 'storage_failed', 'Failed to initialize import store');
    }

    this.db = db;
    this.ownsDb = ownsDb;
  }

  /** Idempotently create the import tables on the underlying database. */
  ensureSchema(): void {
    this.ensureOpen();
    try {
      ensureImportSchema(this.db);
    } catch (err) {
      throw toImportError(err, 'storage_failed', 'Failed to ensure import schema');
    }
  }

  async importReplay(input: ImportReplayInput): Promise<ImportReplayResult> {
    this.ensureOpen();
    const validated = this.validateInput(input);
    const { session, metaJson, events } = validated;
    const sessionId = session.sessionId;
    const owner = randomUUID();
    const runId = randomUUID();
    const importId = runId;

    this.acquireLock(sessionId, owner);

    let failed = false;
    let runStarted = false;
    try {
      this.insertRun(runId, sessionId, this.nowIso());
      runStarted = true;

      let staged: StagedSummary;
      try {
        staged = await this.stage(importId, sessionId, events, this.limits);
        this.markRunStaged(runId, staged);
      } catch (err) {
        throw toImportError(err, 'storage_failed', `Failed to stage replay for session ${sessionId}`);
      }

      const existing = this.readSession(sessionId);
      if (existing !== null && existing.replayHash === staged.replayHash) {
        this.deleteStageRows(importId);
        this.markRunIdempotent(runId, existing, this.nowIso());
        return {
          sessionId,
          status: 'idempotent',
          storedCount: existing.eventCount,
          duplicateCount: existing.duplicateCount,
          unknownCount: existing.unknownCount,
          droppedCount: existing.droppedCount,
          truncated: existing.truncated,
          byteCount: existing.byteCount,
          replayHash: existing.replayHash,
          replacedPrevious: false,
          runId
        };
      }

      const status: 'imported' | 'truncated_imported' = staged.truncated
        ? 'truncated_imported'
        : 'imported';
      try {
        this.replaceAtomically({
          importId,
          runId,
          sessionId,
          cwd: session.cwd ?? null,
          title: session.title ?? null,
          metaJson,
          staged,
          status,
          owner
        });
      } catch (err) {
        throw toImportError(err, 'commit_failed', `Failed to atomically replace replay for session ${sessionId}`);
      }

      return {
        sessionId,
        status,
        storedCount: staged.storedCount,
        duplicateCount: staged.duplicateCount,
        unknownCount: staged.unknownCount,
        droppedCount: staged.droppedCount,
        truncated: staged.truncated,
        byteCount: staged.byteCount,
        replayHash: staged.replayHash,
        replacedPrevious: existing !== null,
        runId
      };
    } catch (err) {
      failed = true;
      const importError = toImportError(err, 'storage_failed', `Import failed for session ${sessionId}`);
      this.cleanupAfterFailure(importId, runId, runStarted, importError);
      throw importError;
    } finally {
      this.releaseLock(sessionId, owner, failed);
    }
  }

  getSession(sessionId: string): SessionRow | null {
    this.ensureOpen();
    return this.readSession(sessionId);
  }

  listSessions(): SessionRow[] {
    this.ensureOpen();
    try {
      const rows = this.db
        .prepare('SELECT * FROM sessions ORDER BY imported_at DESC, session_id ASC')
        .all();
      return rows.map((row) => mapSessionRow(row));
    } catch (err) {
      throw toImportError(err, 'storage_failed', 'Failed to list imported sessions');
    }
  }

  getSessionEvents(sessionId: string): SessionEventRow[] {
    this.ensureOpen();
    try {
      const rows = this.db
        .prepare(
          `SELECT session_id, seq, event_id, kind, session_update, raw_json, bytes
           FROM session_events
           WHERE session_id = ?
           ORDER BY seq ASC`
        )
        .all(sessionId);
      return rows.map((row) => mapEventRow(row));
    } catch (err) {
      throw toImportError(err, 'storage_failed', `Failed to read replay events for session ${sessionId}`);
    }
  }

  getImportRun(id: string): ImportRunRow | null {
    this.ensureOpen();
    try {
      const row = this.db.prepare('SELECT * FROM import_runs WHERE id = ?').get(id);
      return row === undefined ? null : mapImportRunRow(row);
    } catch (err) {
      throw toImportError(err, 'storage_failed', `Failed to read import run ${id}`);
    }
  }

  /** Lists audit runs (newest first). Optionally filtered by session. */
  listImportRuns(sessionId?: string): ImportRunRow[] {
    this.ensureOpen();
    try {
      const rows =
        sessionId === undefined
          ? this.db.prepare('SELECT * FROM import_runs ORDER BY rowid DESC').all()
          : this.db
              .prepare('SELECT * FROM import_runs WHERE session_id = ? ORDER BY rowid DESC')
              .all(sessionId);
      return rows.map((row) => mapImportRunRow(row));
    } catch (err) {
      throw toImportError(err, 'storage_failed', 'Failed to list import runs');
    }
  }

  /** Closes the underlying DB only when this importer opened it from `dbPath`. */
  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.inProcessLocks.clear();
    if (this.ownsDb) {
      try {
        this.db.close();
      } catch {
        // Closing an already-closed or broken handle is not actionable here.
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Input validation
  // ---------------------------------------------------------------------------

  private validateInput(input: unknown): ValidatedInput {
    if (!isRecord(input)) {
      throw new ImportError('invalid_input', 'importReplay requires an input object');
    }
    const session = input['session'];
    if (!isRecord(session)) {
      throw new ImportError('invalid_input', 'input.session must be an object');
    }
    const sessionId = session['sessionId'];
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new ImportError('invalid_input', 'input.session.sessionId must be a non-empty string');
    }
    const cwd = session['cwd'];
    if (cwd !== undefined && typeof cwd !== 'string') {
      throw new ImportError('invalid_input', 'input.session.cwd must be a string when present');
    }
    const title = session['title'];
    if (title !== undefined && typeof title !== 'string') {
      throw new ImportError('invalid_input', 'input.session.title must be a string when present');
    }
    const meta = session['meta'];
    let metaJson: string | null = null;
    let normalizedMeta: Record<string, unknown> | undefined;
    if (meta !== undefined) {
      if (!isRecord(meta)) {
        throw new ImportError('invalid_input', 'input.session.meta must be an object when present');
      }
      try {
        metaJson = canonicalJsonStringify(meta);
      } catch (err) {
        throw new ImportError('invalid_input', 'input.session.meta is not JSON-serializable', {
          cause: err
        });
      }
      normalizedMeta = meta;
    }

    const events = input['events'];
    const isIterable =
      events !== null &&
      typeof events === 'object' &&
      (typeof (events as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function' ||
        typeof (events as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function');
    if (!isIterable) {
      throw new ImportError('invalid_input', 'input.events must be an iterable or async iterable');
    }

    return {
      session: {
        sessionId,
        cwd,
        title,
        meta: normalizedMeta
      },
      metaJson,
      events: events as AsyncIterable<ReplayEvent> | Iterable<ReplayEvent>
    };
  }

  // ---------------------------------------------------------------------------
  // Single-flight lock
  // ---------------------------------------------------------------------------

  private acquireLock(sessionId: string, owner: string): void {
    if (this.inProcessLocks.has(sessionId)) {
      throw new ImportInProgressError(
        sessionId,
        `Import already in progress for session ${sessionId} (in-process lock)`
      );
    }
    const nowMs = this.now();
    const expiresAt = nowMs + this.lockTtlMs;
    try {
      this.db.exec('BEGIN IMMEDIATE');
    } catch (err) {
      throw toImportError(err, 'lock_failed', `Failed to begin lock transaction for session ${sessionId}`);
    }
    try {
      const row = this.db
        .prepare('SELECT owner, expires_at FROM import_locks WHERE session_key = ?')
        .get(sessionId);
      if (row !== undefined) {
        const existingOwner = asString(row['owner'], 'owner');
        const existingExpiresAt = asNumber(row['expires_at'], 'expires_at');
        if (existingOwner !== owner && existingExpiresAt > nowMs) {
          throw new ImportInProgressError(
            sessionId,
            `Import already in progress for session ${sessionId}; lock held by ${existingOwner} until ${new Date(existingExpiresAt).toISOString()}`,
            { expiresAt: existingExpiresAt }
          );
        }
        this.db
          .prepare(
            'UPDATE import_locks SET owner = ?, acquired_at = ?, expires_at = ? WHERE session_key = ?'
          )
          .run(owner, nowMs, expiresAt, sessionId);
      } else {
        this.db
          .prepare(
            'INSERT INTO import_locks (session_key, owner, acquired_at, expires_at) VALUES (?, ?, ?, ?)'
          )
          .run(sessionId, owner, nowMs, expiresAt);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.safeRollback();
      if (err instanceof ImportInProgressError) {
        throw err;
      }
      throw toImportError(err, 'lock_failed', `Failed to acquire import lock for session ${sessionId}`);
    }
    this.inProcessLocks.set(sessionId, owner);
  }

  private releaseLock(sessionId: string, owner: string, failed: boolean): void {
    if (this.inProcessLocks.get(sessionId) === owner) {
      this.inProcessLocks.delete(sessionId);
    }
    try {
      this.db
        .prepare('DELETE FROM import_locks WHERE session_key = ? AND owner = ?')
        .run(sessionId, owner);
    } catch (err) {
      if (!failed) {
        throw toImportError(err, 'lock_failed', `Failed to release import lock for session ${sessionId}`);
      }
      // Preserve the primary failure; the lock row expires on its own.
    }
  }

  // ---------------------------------------------------------------------------
  // Staging
  // ---------------------------------------------------------------------------

  private async stage(
    importId: string,
    sessionId: string,
    events: AsyncIterable<ReplayEvent> | Iterable<ReplayEvent>,
    limits: ImportLimits
  ): Promise<StagedSummary> {
    const insertStage = this.db.prepare(
      `INSERT INTO session_events_stage
         (import_id, session_id, seq, event_id, kind, session_update, raw_json, bytes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const seenEventIds = new Set<string>();
    const hash = createHash('sha256');
    hash.update(REPLAY_HASH_PREFIX);

    let storedCount = 0;
    let byteCount = 0;
    let duplicateCount = 0;
    let unknownCount = 0;
    let droppedCount = 0;
    let truncated = false;

    try {
      for await (const rawEvent of events) {
        if (truncated) {
          // Already over limits: drain cheaply and count what was dropped.
          droppedCount += 1;
          continue;
        }
        const event = normalizeReplayEvent(rawEvent);
        if (event.eventId !== null && seenEventIds.has(event.eventId)) {
          // Keep the first occurrence; duplicates are neither stored nor dropped.
          duplicateCount += 1;
          continue;
        }
        if (storedCount >= limits.maxEvents || byteCount + event.bytes > limits.maxBytes) {
          truncated = true;
          droppedCount += 1;
          continue;
        }
        const seq = storedCount + 1;
        try {
          insertStage.run(
            importId,
            sessionId,
            seq,
            event.eventId,
            event.kind,
            event.sessionUpdate,
            event.rawJson,
            event.bytes
          );
        } catch (err) {
          throw toImportError(
            err,
            'storage_failed',
            `Failed to stage replay event ${seq} for session ${sessionId}`
          );
        }
        if (event.eventId !== null) {
          seenEventIds.add(event.eventId);
        }
        storedCount += 1;
        byteCount += event.bytes;
        if (event.kind === 'unknown') {
          unknownCount += 1;
        }
        hash.update(JSON.stringify([seq, event.eventId, event.rawJson]));
        hash.update('\n');
      }
    } catch (err) {
      if (err instanceof ImportError) {
        throw err;
      }
      throw toImportError(err, 'source_failed', `Failed to read replay events for session ${sessionId}`);
    }

    hash.update(`truncated=${truncated ? 1 : 0}\n`);
    hash.update(`stored=${storedCount}\n`);

    return {
      storedCount,
      byteCount,
      duplicateCount,
      unknownCount,
      droppedCount,
      truncated,
      replayHash: hash.digest('hex')
    };
  }

  // ---------------------------------------------------------------------------
  // Import run audit trail
  // ---------------------------------------------------------------------------

  private insertRun(runId: string, sessionId: string, startedAt: string): void {
    try {
      this.db
        .prepare(
          `INSERT INTO import_runs
             (id, session_id, started_at, finished_at, status, stored_count, dropped_count,
              duplicate_count, unknown_count, truncated, error)
           VALUES (?, ?, ?, NULL, 'staging', NULL, NULL, NULL, NULL, NULL, NULL)`
        )
        .run(runId, sessionId, startedAt);
    } catch (err) {
      throw toImportError(err, 'storage_failed', `Failed to create import run for session ${sessionId}`);
    }
  }

  private markRunStaged(runId: string, staged: StagedSummary): void {
    try {
      this.db
        .prepare(
          `UPDATE import_runs
           SET status = 'staged', stored_count = ?, dropped_count = ?, duplicate_count = ?,
               unknown_count = ?, truncated = ?, error = NULL
           WHERE id = ?`
        )
        .run(
          staged.storedCount,
          staged.droppedCount,
          staged.duplicateCount,
          staged.unknownCount,
          staged.truncated ? 1 : 0,
          runId
        );
    } catch (err) {
      throw toImportError(err, 'storage_failed', `Failed to record staged import run ${runId}`);
    }
  }

  private markRunIdempotent(runId: string, existing: SessionRow, finishedAt: string): void {
    try {
      this.db
        .prepare(
          `UPDATE import_runs
           SET status = 'idempotent', finished_at = ?, stored_count = ?, dropped_count = ?,
               duplicate_count = ?, unknown_count = ?, truncated = ?, error = NULL
           WHERE id = ?`
        )
        .run(
          finishedAt,
          existing.eventCount,
          existing.droppedCount,
          existing.duplicateCount,
          existing.unknownCount,
          existing.truncated ? 1 : 0,
          runId
        );
    } catch (err) {
      throw toImportError(err, 'storage_failed', `Failed to record idempotent import run ${runId}`);
    }
  }

  private cleanupAfterFailure(
    importId: string,
    runId: string,
    runStarted: boolean,
    error: ImportError
  ): void {
    try {
      this.db.prepare('DELETE FROM session_events_stage WHERE import_id = ?').run(importId);
    } catch {
      // Best effort; staging rows are keyed by a unique import_id and unreadable by consumers.
    }
    if (!runStarted) {
      return;
    }
    try {
      const message = errorText(error).slice(0, MAX_ERROR_TEXT_LENGTH);
      this.db
        .prepare(
          `UPDATE import_runs
           SET status = 'failed', finished_at = ?, error = ?,
               stored_count = NULL, dropped_count = NULL, duplicate_count = NULL,
               unknown_count = NULL, truncated = NULL
           WHERE id = ?`
        )
        .run(this.nowIso(), message, runId);
    } catch {
      // Best effort audit update; do not mask the original failure.
    }
  }

  // ---------------------------------------------------------------------------
  // Atomic replace
  // ---------------------------------------------------------------------------

  private replaceAtomically(params: ReplaceParams): void {
    const { importId, runId, sessionId, staged, status, owner } = params;
    const finishedAt = this.nowIso();
    this.db.exec('BEGIN IMMEDIATE');
    let committed = false;
    try {
      const lockRow = this.db
        .prepare('SELECT owner FROM import_locks WHERE session_key = ?')
        .get(sessionId);
      if (lockRow === undefined || asString(lockRow['owner'], 'owner') !== owner) {
        throw new ImportError(
          'lock_failed',
          `Lost import lock for session ${sessionId} before commit; another import took over`
        );
      }
      this.db.prepare('DELETE FROM session_events WHERE session_id = ?').run(sessionId);
      this.db
        .prepare(
          `INSERT INTO session_events (session_id, seq, event_id, kind, session_update, raw_json, bytes)
           SELECT ?, seq, event_id, kind, session_update, raw_json, bytes
           FROM session_events_stage
           WHERE import_id = ?
           ORDER BY seq ASC`
        )
        .run(sessionId, importId);
      this.db
        .prepare(
          `INSERT INTO sessions
             (session_id, cwd, title, imported_at, replay_hash, event_count, byte_count,
              truncated, unknown_count, duplicate_count, dropped_count, meta_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET
             cwd = excluded.cwd,
             title = excluded.title,
             imported_at = excluded.imported_at,
             replay_hash = excluded.replay_hash,
             event_count = excluded.event_count,
             byte_count = excluded.byte_count,
             truncated = excluded.truncated,
             unknown_count = excluded.unknown_count,
             duplicate_count = excluded.duplicate_count,
             dropped_count = excluded.dropped_count,
             meta_json = excluded.meta_json`
        )
        .run(
          sessionId,
          params.cwd,
          params.title,
          finishedAt,
          staged.replayHash,
          staged.storedCount,
          staged.byteCount,
          staged.truncated ? 1 : 0,
          staged.unknownCount,
          staged.duplicateCount,
          staged.droppedCount,
          params.metaJson
        );
      this.db.prepare('DELETE FROM session_events_stage WHERE import_id = ?').run(importId);
      this.db
        .prepare(
          `UPDATE import_runs
           SET status = ?, finished_at = ?, stored_count = ?, dropped_count = ?, duplicate_count = ?,
               unknown_count = ?, truncated = ?, error = NULL
           WHERE id = ?`
        )
        .run(
          status,
          finishedAt,
          staged.storedCount,
          staged.droppedCount,
          staged.duplicateCount,
          staged.unknownCount,
          staged.truncated ? 1 : 0,
          runId
        );
      this.onBeforeCommit?.();
      this.db.exec('COMMIT');
      committed = true;
    } catch (err) {
      if (!committed) {
        this.safeRollback();
      }
      throw err;
    }
  }

  private deleteStageRows(importId: string): void {
    try {
      this.db.prepare('DELETE FROM session_events_stage WHERE import_id = ?').run(importId);
    } catch (err) {
      throw toImportError(err, 'storage_failed', `Failed to clean staging rows for import ${importId}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private readSession(sessionId: string): SessionRow | null {
    let row: Record<string, unknown> | undefined;
    try {
      row = this.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId);
    } catch (err) {
      throw toImportError(err, 'storage_failed', `Failed to read session ${sessionId}`);
    }
    return row === undefined ? null : mapSessionRow(row);
  }

  private safeRollback(): void {
    try {
      this.db.exec('ROLLBACK');
    } catch {
      // No transaction is active (already rolled back or never started).
    }
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new ImportError('closed', 'SessionReplayImporter is closed');
    }
  }

  private nowIso(): string {
    return new Date(this.now()).toISOString();
  }
}
