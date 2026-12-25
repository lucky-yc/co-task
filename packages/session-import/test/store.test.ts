import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ImportError,
  SessionReplayImporter,
  type ReplayEvent
} from '../src/index.js';
import {
  captureImportError,
  countRows,
  createTempStore,
  expectImportError,
  makeEvent,
  makeEvents,
  makeUserEvent,
  type TempStore
} from './helpers.js';

const BASE_NOW = Date.UTC(2026, 0, 18, 10, 0, 0);

describe('SessionReplayImporter store, lifecycle and configuration', () => {
  const stores: TempStore[] = [];
  const importers: SessionReplayImporter[] = [];
  const rawHandles: DatabaseSync[] = [];

  function newStore(): TempStore {
    const store = createTempStore();
    stores.push(store);
    return store;
  }

  function newImporter(options: ConstructorParameters<typeof SessionReplayImporter>[0]): SessionReplayImporter {
    const importer = new SessionReplayImporter(options);
    importers.push(importer);
    return importer;
  }

  function newRaw(dbPath: string): DatabaseSync {
    const db = new DatabaseSync(dbPath, { timeout: 5000 });
    rawHandles.push(db);
    return db;
  }

  afterEach(() => {
    for (const importer of importers.splice(0)) {
      importer.close();
    }
    for (const db of rawHandles.splice(0)) {
      try {
        db.close();
      } catch {
        // Already closed by the test.
      }
    }
    for (const store of stores.splice(0)) {
      store.cleanup();
    }
  });

  it('creates the schema idempotently and enables WAL for dbPath connections', async () => {
    const store = newStore();
    const importer = newImporter({ dbPath: store.dbPath });
    importer.ensureSchema();
    importer.ensureSchema();

    await importer.importReplay({
      session: { sessionId: 'sess-wal' },
      events: makeEvents(1)
    });

    // A second importer on the same file also initializes cleanly.
    const second = newImporter({ dbPath: store.dbPath });
    second.ensureSchema();
    expect(second.getSessionEvents('sess-wal')).toHaveLength(1);

    importer.close();
    second.close();

    const raw = newRaw(store.dbPath);
    const journalRow = raw.prepare('PRAGMA journal_mode').get();
    expect(journalRow?.['journal_mode']).toBe('wal');

    const tables = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => row['name']);
    expect(tables).toEqual([
      'import_locks',
      'import_runs',
      'session_events',
      'session_events_stage',
      'sessions'
    ]);
  });

  it('uses an injected db without closing it and rejects use after close()', async () => {
    const db = new DatabaseSync(':memory:');
    rawHandles.push(db);
    const importer = newImporter({ db, now: () => BASE_NOW });

    const result = await importer.importReplay({
      session: { sessionId: 'sess-memory' },
      events: [makeUserEvent('m-1', 'hello')]
    });
    expect(result).toMatchObject({ status: 'imported', storedCount: 1 });
    expect(importer.getSession('sess-memory')?.eventCount).toBe(1);

    importer.close();
    importer.close(); // idempotent

    // The injected connection stays open and still holds the imported rows.
    const row = db.prepare('SELECT COUNT(*) AS n FROM session_events WHERE session_id = ?').get('sess-memory');
    expect(row?.['n']).toBe(1);

    const closedError = captureImportError(() => importer.getSession('sess-memory'));
    expect(closedError).toBeInstanceOf(ImportError);
    expect(closedError.code).toBe('closed');

    const closedImport = await expectImportError(
      importer.importReplay({ session: { sessionId: 'sess-after-close' }, events: [] }),
      'closed'
    );
    expect(closedImport).toBeInstanceOf(ImportError);
  });

  it('closes owned dbPath connections and allows re-opening the same file', async () => {
    const store = newStore();
    const first = newImporter({ dbPath: store.dbPath });
    await first.importReplay({
      session: { sessionId: 'sess-reopen' },
      events: makeEvents(2)
    });
    first.close();

    const second = newImporter({ dbPath: store.dbPath });
    expect(second.getSession('sess-reopen')?.eventCount).toBe(2);
    expect(second.getSessionEvents('sess-reopen')).toHaveLength(2);

    const importAfterClose = await expectImportError(
      first.importReplay({ session: { sessionId: 'sess-reopen' }, events: [] }),
      'closed'
    );
    expect(importAfterClose).toBeInstanceOf(ImportError);
  });

  it('read helpers return null/empty for unknown ids and list sessions newest first', async () => {
    const store = newStore();
    const clock = { value: BASE_NOW };
    const importer = newImporter({ dbPath: store.dbPath, now: () => clock.value });

    expect(importer.getSession('missing')).toBeNull();
    expect(importer.getImportRun('missing')).toBeNull();
    expect(importer.getSessionEvents('missing')).toEqual([]);
    expect(importer.listSessions()).toEqual([]);
    expect(importer.listImportRuns()).toEqual([]);

    const older = await importer.importReplay({
      session: { sessionId: 'sess-older', title: 'Older' },
      events: makeEvents(1, 'o')
    });
    clock.value = BASE_NOW + 1_000;
    const newer = await importer.importReplay({
      session: { sessionId: 'sess-newer', title: 'Newer' },
      events: makeEvents(2, 'n')
    });

    expect(importer.listSessions().map((row) => row.sessionId)).toEqual([
      'sess-newer',
      'sess-older'
    ]);
    expect(importer.listImportRuns().map((run) => run.id)).toEqual([
      newer.runId,
      older.runId
    ]);
    expect(importer.listImportRuns('sess-older').map((run) => run.id)).toEqual([older.runId]);
    expect(importer.getImportRun(older.runId)?.sessionId).toBe('sess-older');
    expect(importer.getSession('sess-older')?.meta).toBeNull();
    expect(importer.getSession('sess-older')?.cwd).toBeNull();
    expect(importer.getSession('sess-older')?.title).toBe('Older');
  });

  it('rejects invalid constructor and input options with typed ImportError', async () => {
    const store = newStore();

    const noTarget = captureImportError(() => new SessionReplayImporter({}));
    expect(noTarget.code).toBe('invalid_input');

    const emptyPath = captureImportError(() => new SessionReplayImporter({ dbPath: '' }));
    expect(emptyPath.code).toBe('invalid_input');

    const db = new DatabaseSync(':memory:');
    rawHandles.push(db);
    const both = captureImportError(
      () => new SessionReplayImporter({ db, dbPath: store.dbPath })
    );
    expect(both.code).toBe('invalid_input');

    const badEvents = captureImportError(
      () => new SessionReplayImporter({ db: db, limits: { maxEvents: -1 } })
    );
    expect(badEvents.code).toBe('invalid_input');

    const badBytes = captureImportError(
      () => new SessionReplayImporter({ db, limits: { maxBytes: Number.NaN } })
    );
    expect(badBytes.code).toBe('invalid_input');

    const badTtl = captureImportError(
      () => new SessionReplayImporter({ db, lockTtlMs: 0 })
    );
    expect(badTtl.code).toBe('invalid_input');

    const unopenable = captureImportError(
      () => new SessionReplayImporter({ dbPath: `${store.dir}/does-not-exist/nested/import.sqlite` })
    );
    expect(unopenable.code).toBe('storage_failed');

    const importer = newImporter({ db: db });

    const missingSession = await expectImportError(
      importer.importReplay({
        session: undefined as unknown as { sessionId: string },
        events: []
      }),
      'invalid_input'
    );
    expect(missingSession.code).toBe('invalid_input');

    const emptySessionId = await expectImportError(
      importer.importReplay({ session: { sessionId: '' }, events: [] }),
      'invalid_input'
    );
    expect(emptySessionId.code).toBe('invalid_input');

    const badCwd = await expectImportError(
      importer.importReplay({
        session: { sessionId: 'sess-x', cwd: 123 as unknown as string },
        events: []
      }),
      'invalid_input'
    );
    expect(badCwd.code).toBe('invalid_input');

    const badMeta = await expectImportError(
      importer.importReplay({
        session: { sessionId: 'sess-x', meta: [] as unknown as Record<string, unknown> },
        events: []
      }),
      'invalid_input'
    );
    expect(badMeta.code).toBe('invalid_input');

    const badMetaJson = await expectImportError(
      importer.importReplay({
        session: { sessionId: 'sess-x', meta: { count: 1n } as unknown as Record<string, unknown> },
        events: []
      }),
      'invalid_input'
    );
    expect(badMetaJson.code).toBe('invalid_input');

    const nonIterable = await expectImportError(
      importer.importReplay({
        session: { sessionId: 'sess-x' },
        events: 42 as unknown as Iterable<ReplayEvent>
      }),
      'invalid_input'
    );
    expect(nonIterable.code).toBe('invalid_input');

    const stringEvents = await expectImportError(
      importer.importReplay({
        session: { sessionId: 'sess-x' },
        events: 'not events' as unknown as Iterable<ReplayEvent>
      }),
      'invalid_input'
    );
    expect(stringEvents.code).toBe('invalid_input');

    // None of the rejected inputs created a session, run, stage row or lock.
    expect(importer.listSessions()).toEqual([]);
    expect(importer.listImportRuns()).toEqual([]);
    const counts = db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM sessions) AS sessions,
                (SELECT COUNT(*) FROM import_runs) AS runs,
                (SELECT COUNT(*) FROM import_locks) AS locks,
                (SELECT COUNT(*) FROM session_events_stage) AS stage`
      )
      .get();
    expect(counts?.['sessions']).toBe(0);
    expect(counts?.['runs']).toBe(0);
    expect(counts?.['locks']).toBe(0);
    expect(counts?.['stage']).toBe(0);
  });

  it('records meta, cwd and title as nullable and supports re-import with different metadata', async () => {
    const store = newStore();
    const clock = { value: BASE_NOW };
    const importer = newImporter({ dbPath: store.dbPath, now: () => clock.value });

    await importer.importReplay({
      session: { sessionId: 'sess-meta', meta: { a: 1, z: { b: 2 } } },
      events: [makeEvent('e-1')]
    });
    expect(importer.getSession('sess-meta')?.meta).toEqual({ a: 1, z: { b: 2 } });
    expect(importer.getSession('sess-meta')?.cwd).toBeNull();

    const raw = newRaw(store.dbPath);
    const row = raw.prepare('SELECT meta_json FROM sessions WHERE session_id = ?').get('sess-meta');
    expect(row?.['meta_json']).toBe('{"a":1,"z":{"b":2}}');

    clock.value = BASE_NOW + 500;
    await importer.importReplay({
      session: { sessionId: 'sess-meta', meta: { a: 3 } },
      events: [makeEvent('e-2')]
    });
    expect(importer.getSession('sess-meta')?.meta).toEqual({ a: 3 });
    expect(countRows(raw, 'sessions')).toBe(1);
  });

  it('rejects competing ids as duplicates without counting them as dropped', async () => {
    const store = newStore();
    const importer = newImporter({ dbPath: store.dbPath });
    const result = await importer.importReplay({
      session: { sessionId: 'sess-only-dups' },
      events: [makeEvent('dup'), makeEvent('dup'), makeEvent('dup')]
    });
    expect(result).toMatchObject({
      status: 'imported',
      storedCount: 1,
      duplicateCount: 2,
      droppedCount: 0,
      truncated: false
    });
    expect(importer.getSessionEvents('sess-only-dups')).toHaveLength(1);
  });
});
