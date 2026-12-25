# @cotast/session-import

Vendor-session replay importer with a frozen v1 import/staging contract (ADR-0002, proposal §4.3.2, smoke #5).

It takes a normalized ACP `session/update` replay stream, stages it, and atomically
replaces the local copy of a session. It guarantees:

- staging + single atomic replace per session (no partial transcripts),
- a DB-backed single-flight lock per session plus an in-process guard,
- idempotent refresh (identical replay is a no-op),
- duplicate event-id handling (first occurrence wins),
- unknown `sessionUpdate` preservation (`kind = 'unknown'`, raw payload kept),
- tool history preservation (order and payloads untouched),
- event/byte truncation limits (default 20,000 events or 20 MB).

The package only writes its own SQLite tables. It never talks to an agent, never
calls `session/delete`/`session/set_title`, and never deletes agent-side data.
There is no background import or polling: callers import only after an explicit
user action.

## M0 scope and assumptions

- **Store**: Node 24 built-in `node:sqlite` (`DatabaseSync`). The Electron/sqlite
  adapter, transcript projection rebuild, and ACP `session/load` wiring land in
  M4/M5. Schema SQL is plain SQLite so a `better-sqlite3`/Electron adapter can
  reuse it.
- **Untrusted content**: imported payloads are stored verbatim as untrusted
  external content. Markdown sanitization, "do not auto-execute historical tool
  calls", and "not a system instruction" handling happen at ingestion/rendering
  in desktop later; nothing here executes or interprets event bodies.
- **Session identity**: M0 keys everything by the vendor `sessionId` string.
  The full `workspace + agent + session` isolation lands with the app schema in
  M4.
- **History merge**: M0 replaces the local replay copy as a whole. Merging local
  increments created after the replay snapshot (proposal "replay snapshot +
  local increments") is deferred until live events exist (M4/M5).
- **Timeout**: the ~120 s `session/load` timeout is enforced by the ACP caller.
  `lockTtlMs` (default 120 s) only bounds stale locks left by a crashed process.
- **Cancel/abort**: callers cancel by abandoning the async iterator / closing
  the connection; a rejected iterator marks the run failed and cleans staging.
- **Defaults**: nothing is imported implicitly; limits default to
  `IMPORT_LIMITS = { maxEvents: 20_000, maxBytes: 20 * 1024 * 1024 }`.

## Data model

All tables are created idempotently via `ensureImportSchema(db)` (also exposed
as `importer.ensureSchema()`).

```sql
sessions (
  session_id TEXT PRIMARY KEY,
  cwd TEXT,
  title TEXT,
  imported_at TEXT NOT NULL,          -- ISO-8601, time of last non-idempotent replace
  replay_hash TEXT NOT NULL,          -- sha256 hex, see below
  event_count INTEGER NOT NULL,       -- stored events in session_events
  byte_count INTEGER NOT NULL,        -- sum of stored UTF-8 bytes
  truncated INTEGER NOT NULL DEFAULT 0,
  unknown_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0,
  dropped_count INTEGER NOT NULL DEFAULT 0,
  meta_json TEXT                      -- canonical JSON object or NULL
)

session_events (                      -- committed replay projection
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,               -- 1-based assigned order
  event_id TEXT,                      -- eventId ?? id, NULL when absent
  kind TEXT NOT NULL,                 -- 'known' | 'unknown'
  session_update TEXT NOT NULL,
  raw_json TEXT NOT NULL,             -- canonical compact JSON of the event
  bytes INTEGER NOT NULL,             -- Buffer.byteLength(raw_json, 'utf8')
  PRIMARY KEY (session_id, seq)
)

session_events_stage (                -- staging area, never read by consumers
  import_id TEXT NOT NULL,            -- one UUID per import run
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  event_id TEXT,
  kind TEXT NOT NULL,
  session_update TEXT NOT NULL,
  raw_json TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (import_id, seq)
)

import_locks (                        -- DB-backed single-flight lock
  session_key TEXT PRIMARY KEY,       -- sessionId
  owner TEXT NOT NULL,                -- randomUUID of the running import
  acquired_at INTEGER NOT NULL,       -- epoch ms
  expires_at INTEGER NOT NULL         -- epoch ms; stale when expires_at <= now
)

import_runs (                         -- audit trail of every import attempt
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,               -- staging | staged | idempotent | imported | truncated_imported | failed
  stored_count INTEGER,
  dropped_count INTEGER,
  duplicate_count INTEGER,
  unknown_count INTEGER,
  truncated INTEGER,
  error TEXT
)
```

Connection settings: every connection gets `PRAGMA busy_timeout = 5000` and
`PRAGMA foreign_keys = ON`. Connections opened from `dbPath` (owned) also get
`PRAGMA journal_mode = WAL` and `PRAGMA synchronous = NORMAL`; an injected `db`
keeps its own journal/synchronous settings and is not closed by `close()`.

`import_runs.status` lifecycle: `staging` (row created) → `staged` (all events
staged) → `imported` / `truncated_imported` / `idempotent` (success) or
`failed` (staging, source, commit, or lock lost). Failed runs have `error` set
and count columns reset to `NULL` because nothing was committed.

## API

```ts
import {
  IMPORT_CONTRACT_VERSION,
  IMPORT_LIMITS,
  DEFAULT_LOCK_TTL_MS,
  KNOWN_SESSION_UPDATES,
  REPLAY_EVENT_KINDS,
  REPLAY_HASH_PREFIX,
  SessionReplayImporter,
  ImportError,
  ImportInProgressError,
  normalizeReplayEvent,
  isKnownSessionUpdate,
  type ReplayEvent,
  type ReplayUpdate,
  type NormalizedReplayEvent,
  type StagedReplayEvent,
  type ReplayStageSummary,
  type ImportReplayResult
} from '@cotast/session-import';
```

### Frozen import/staging contract (v1)

`IMPORT_CONTRACT_VERSION = 1` freezes the replay input, staging normalization,
hash input and result shapes consumed by later session-sync/UI work:

- **Input (`ReplayEvent`)**: an object with `update: { sessionUpdate: string, ... }`; optional `eventId`/`id` (string), `seq` (ignored), `timestamp`, `_meta`, `raw` and extra fields preserved in `raw_json`. Duplicate `eventId`/`id` — first occurrence wins.
- **Normalized/staged (`NormalizedReplayEvent`, `StagedReplayEvent`)**: `{ eventId: string | null, kind: 'known' | 'unknown', sessionUpdate, rawJson, bytes }`; staging adds the 1-based `seq`. `REPLAY_EVENT_KINDS = ['known', 'unknown']`.
- **Staging summary (`ReplayStageSummary`)**: `{ storedCount, byteCount, duplicateCount, unknownCount, droppedCount, truncated, replayHash }`; `ImportReplayResult` extends it with `sessionId`, `status`, `replacedPrevious`, `runId`.
- **Replay hash**: `REPLAY_HASH_PREFIX = "cotast:replay:v1\n"` followed by `JSON.stringify([seq, eventIdOrNull, rawJson]) + "\n"` per stored row, then `truncated=<0|1>\n` and `stored=<count>\n` (SHA-256 hex).
- **Limits/lock**: `IMPORT_LIMITS = { maxEvents: 20_000, maxBytes: 20 * 1024 * 1024 }`, `DEFAULT_LOCK_TTL_MS = 120_000`.

Breaking changes to any of the above require bumping `IMPORT_CONTRACT_VERSION` and `REPLAY_HASH_PREFIX` together.

### `new SessionReplayImporter(options)`

```ts
interface SessionReplayImporterOptions {
  dbPath?: string;               // open (and own) this SQLite file
  db?: DatabaseSync;             // or reuse an existing connection (not closed)
  limits?: Partial<ImportLimits>; // override maxEvents / maxBytes (tests, policies)
  lockTtlMs?: number;            // default 120_000
  now?: () => number;            // injectable clock in epoch ms (default Date.now)
  onBeforeCommit?: () => void;   // TEST-ONLY hook inside the replace transaction
}
```

Exactly one of `dbPath` / `db` is required (otherwise `ImportError('invalid_input')`).
Invalid limits, non-positive `lockTtlMs`, or an unopenable path also throw
`ImportError` (`invalid_input` / `storage_failed`).

### `importReplay(input)`

```ts
interface ReplayEvent {
  id?: string;
  eventId?: string;              // wins over `id` when both are present
  seq?: number;                  // ignored; seq is assigned 1..n in arrival order
  update: { sessionUpdate: string; [k: string]: unknown };
  timestamp?: string;
  _meta?: Record<string, unknown>;
  raw?: unknown;
  [k: string]: unknown;          // extra fields are preserved in raw_json
}

importReplay(input: {
  session: { sessionId: string; cwd?: string; title?: string; meta?: Record<string, unknown> };
  events: AsyncIterable<ReplayEvent> | Iterable<ReplayEvent>;
  refreshKey?: string;           // accepted for caller correlation; not hashed/persisted in M0
}): Promise<ImportReplayResult>

interface ImportReplayResult {
  sessionId: string;
  status: 'imported' | 'idempotent' | 'truncated_imported';
  storedCount: number;
  duplicateCount: number;
  unknownCount: number;
  droppedCount: number;
  truncated: boolean;
  byteCount: number;
  replayHash: string;
  replacedPrevious: boolean;     // true when a committed copy existed and was replaced
  runId: string;                 // id of the import_runs audit row
}
```

Phase order:

1. **Validate input** (`invalid_input`; no lock, run, or rows created).
2. **Acquire single-flight lock** for `sessionId`:
   - in-process `Map<sessionId, owner>` catches concurrent calls on the same
     importer instance;
   - a short `BEGIN IMMEDIATE` transaction checks/inserts `import_locks`
     (catching concurrency across connections/processes);
   - an unexpired foreign lock throws `ImportInProgressError` (code
     `'lock_failed'`, `sessionId`, `expiresAt`);
   - a lock with `expires_at <= now` is stale and reclaimed.
3. **Create run** (`import_runs.status = 'staging'`).
4. **Stage** into `session_events_stage` under a fresh `import_id` (one
   autocommit insert per stored event so no write transaction is held while an
   async iterator is paused).
   - `update.sessionUpdate` must be a non-empty string and the event must be
     JSON-serializable, otherwise `ImportError('invalid_event')`; the iterator
     is closed, staging is deleted, the run is marked `failed`, and committed
     data is untouched.
   - Duplicate ids (`eventId`/`id`, first occurrence wins) increment
     `duplicateCount`; they are neither stored nor counted as dropped.
   - Limits are checked before storing each event: if
     `storedCount >= maxEvents` or `byteCount + bytes > maxBytes`, truncation
     starts; that event and every remaining event increment `droppedCount`.
     Remaining events are drained cheaply (not validated, not deduped) so
     `droppedCount` is exact.
   - Errors thrown by the event source become `ImportError('source_failed')`.
5. **Compute `replayHash`** and mark the run `staged`.
6. **Idempotency**: if a committed `sessions` row already has the same
   `replayHash`, delete this `import_id`'s staging rows, mark the run
   `idempotent`, and return the existing committed counts with
   `status: 'idempotent'`, `replacedPrevious: false`. `sessions`,
   `session_events`, and `imported_at` are not touched.
7. **Atomic replace** inside `BEGIN IMMEDIATE`: verify the lock is still ours,
   delete old `session_events` for the session, copy staged rows in `seq`
   order, upsert `sessions`, delete this `import_id`'s staging rows, and update
   the run to `imported` / `truncated_imported`. `onBeforeCommit?.()` runs just
   before `COMMIT` (test-only rollback hook). Any error rolls the transaction
   back, the previous committed copy stays intact, staging is cleaned up, and
   the run is marked `failed`. If the lock was taken over after expiry, commit
   fails with `ImportError('lock_failed')` without clobbering the new copy.
8. **Release lock** in `finally` (in-process entry + `DELETE ... WHERE owner = ?`).

Status meaning: `'imported'` = fresh/refresh snapshot stored untruncated;
`'truncated_imported'` = snapshot stored but truncated; `'idempotent'` =
identical snapshot already committed. `truncated` is also returned as a
boolean in all cases.

### Normalization rules

- `raw_json` is a deterministic, compact JSON serialization of the whole event
  object: object keys sorted recursively, `undefined` object properties dropped,
  array holes/non-finite numbers as `null`, `toJSON` honored. `raw` and extra
  fields are included. Unknown keys such as `__proto__` are kept as plain data.
- `bytes = Buffer.byteLength(raw_json, 'utf8')`.
- Known `sessionUpdate` values (`KNOWN_SESSION_UPDATES`):
  `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`,
  `tool_call`, `tool_call_update`, `plan`, `available_commands_update`,
  `current_mode_update`, `usage_update`, `config_option_update`,
  `session_info_update`, `token_usage` (Draft, kept as known). `_meta` is
  preserved. Any other value → `kind = 'unknown'` and is still stored.
- `normalizeReplayEvent` and `isKnownSessionUpdate` are exported for callers
  that want to pre-validate or classify.

### `replayHash`

`sha256` hex over the stored sequence only (not `session.meta`, `cwd`, `title`,
`refreshKey`, or duplicate events):

```text
"cotast:replay:v1\n"
for each stored row in seq order:
  JSON.stringify([seq, eventIdOrNull, rawJson]) + "\n"
"truncated=<0|1>\n"
"stored=<storedCount>\n"
```

Because `rawJson` is canonical, reordered keys in equivalent events still hash
identically.

### Read helpers

- `getSession(sessionId): SessionRow | null`
- `listSessions(): SessionRow[]` (newest `imported_at` first, then session id)
- `getSessionEvents(sessionId): SessionEventRow[]` (ordered by `seq`; each row
  includes `rawJson` plus `raw = JSON.parse(rawJson)`)
- `getImportRun(id): ImportRunRow | null`
- `listImportRuns(sessionId?): ImportRunRow[]` (newest first)
- `ensureSchema(): void`
- `close(): void` (closes only a `dbPath`-owned connection; idempotent; later
  calls throw `ImportError('closed')`). Do not call while an import is running.

`SessionRow` / `ImportRunRow` expose camelCase fields mapped from the snake_case
columns above (`truncated` is a boolean; `meta` is parsed from `meta_json`).

### Errors

```ts
type ImportErrorCode =
  | 'invalid_input'    // bad constructor options or importReplay input
  | 'invalid_event'    // malformed/non-serializable replay event
  | 'lock_failed'      // lock conflict, lock DB failure, or lock lost before commit
  | 'source_failed'    // events iterable threw while being read
  | 'storage_failed'   // SQLite/schema/read/write failure outside the commit tx
  | 'commit_failed'    // failure inside the atomic replace transaction
  | 'closed';          // importer was closed
```

`ImportError` carries `code` and optional `cause`.
`ImportInProgressError extends ImportError` has `code = 'lock_failed'`,
`name = 'ImportInProgressError'`, `sessionId`, and `expiresAt` (epoch ms or
`null` for the in-process guard).

## Verification

```bash
corepack pnpm --filter @cotast/session-import typecheck
corepack pnpm --filter @cotast/session-import build
corepack pnpm exec vitest run packages/session-import
corepack pnpm exec eslint packages/session-import
```

Tests (`test/*.test.ts`) use temp directories under `os.tmpdir()` and cover the frozen staging contract (constants, normalized event shape, hash prefix, unknown/invalid events), basic import (duplicates, unknown updates, tool history, meta), maxEvents /
maxBytes truncation (sync iterables, drained async generators, zero-stored
edge), atomic refresh, rollback via `onBeforeCommit`, idempotent refresh
(including reordered keys and truncated snapshots), malformed-event and
source-error staging failures, in-process and cross-connection single-flight
locking, stale lock reclamation, lock-loss protection, WAL mode, injected `db`
lifecycle, and invalid-input handling.

## Desktop orchestration helpers (M4)

Additional pure helpers support the desktop session-sync flow without touching
the frozen M0 tables or contract:

- `resolveSessionSyncCapability(support)` — maps ACP capability flags to one of
  `SESSION_SYNC_CAPABILITY_STATES` (`import_resume`, `resume_only`,
  `metadata_only`, `unsupported`) with the proposal §4.3.2 labels/hints, route
  booleans (`canDiscover`, `canImport`, `canResume`, `canOpenExisting`,
  `manualSessionId`) and missing capability list. Unsupported agents fall back
  to the context-pack entry (`contextPackAvailable: true`).
- `normalizeDiscoveredSessions(raw, options)` — validates/dedupes/filters
  `session/list` rows, marks already-imported sessions, sorts newest first,
  applies `maxSessions` truncation and returns a `DiscoveryBatch`
  (`candidates`, `total`, `skippedCount`, `truncated`, `capability`,
  `discoveredAt`). Supports optional `cwdFilter`.
- `ReplayCollector` — consumes `session/load` update frames for one target
  session (rejects foreign `sessionId` frames), suppresses exact duplicate
  deliveries by stable `eventId`/`messageId`/`toolCallId` identity, keeps
  conflicting payloads for the same id and reports them via `getConflicts()`,
  preserves unknown updates, enforces `IMPORT_LIMITS` with truncation/drop
  accounting, and exposes deterministic `deriveReplayEventId` /
  `replaySnapshotDigest`. Its iterable output feeds `SessionReplayImporter`.
- `sessionImportLockKey` / `ImportLockTable` — scoped
  `workspace + agent + session` single-flight lock keys and an in-process TTL
  lease table for app-level orchestration (the app DB gains no extra tables).
- Constants: `REPLAY_TIMEOUT_MS = 120_000`, `IMPORT_CONCURRENCY = 2`,
  `SESSION_DISCOVERY_LIMITS = { timeoutMs: 15_000, maxPages: 20, maxSessions: 500 }`.

## Known M0 limitations / open items

- Staging writes one autocommit row per event so concurrent lock probes never
  block on an open write transaction. A 20,000-event import takes about 2 s on
  the dev Windows machine; the 2,000-event smoke target is ~0.2 s. If replay
  import needs to be non-blocking in M4, move it to a worker/adapter.
- Truncation drains the rest of the iterable to keep `droppedCount`
  deterministic; an unbounded async stream relies on the caller's ~120 s
  timeout/cancellation to stop.
- A replay that runs longer than `lockTtlMs` can have its lock reclaimed; the
  late importer then fails with `lock_failed` at commit rather than clobbering
  the newer copy.
- `refreshKey` is accepted but not persisted or hashed in M0.
- Idempotent refresh intentionally leaves `title`/`cwd`/`meta`/`imported_at`
  untouched; change the event content (hash) to update metadata.
- No FTS indexing, transcript projection (`transcript_items`), usage records,
  `origin` columns, `cwd` validation, or markdown sanitization here; those
  belong to the app DB layer / M4/M5 and the desktop ingestion path.
