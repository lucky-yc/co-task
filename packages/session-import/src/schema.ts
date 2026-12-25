import type { DatabaseSync } from 'node:sqlite';

/**
 * M0 import store schema (see README for column semantics).
 * Created idempotently; compatible with `better-sqlite3`-style SQL and the
 * Electron sqlite adapter that lands in M4.
 */
export const IMPORT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  cwd TEXT,
  title TEXT,
  imported_at TEXT NOT NULL,
  replay_hash TEXT NOT NULL,
  event_count INTEGER NOT NULL,
  byte_count INTEGER NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0,
  unknown_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  dropped_count INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT
);

CREATE TABLE IF NOT EXISTS session_events (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  event_id TEXT,
  kind TEXT NOT NULL,
  session_update TEXT NOT NULL,
  raw_json TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
);

CREATE TABLE IF NOT EXISTS session_events_stage (
  import_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  event_id TEXT,
  kind TEXT NOT NULL,
  session_update TEXT NOT NULL,
  raw_json TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (import_id, seq)
);

CREATE TABLE IF NOT EXISTS import_locks (
  session_key TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS import_runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  stored_count INTEGER,
  dropped_count INTEGER,
  duplicate_count INTEGER,
  unknown_count INTEGER,
  truncated INTEGER,
  error TEXT
);
`;

export function ensureImportSchema(db: DatabaseSync): void {
  db.exec(IMPORT_SCHEMA_SQL);
}
