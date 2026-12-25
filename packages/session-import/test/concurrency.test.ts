import { afterEach, describe, expect, it } from 'vitest';
import {
  ImportError,
  ImportInProgressError,
  SessionReplayImporter,
  type ReplayEvent,
  type SessionReplayImporterOptions
} from '../src/index.js';
import {
  countRows,
  createGatedEvents,
  createTempStore,
  expectImportError,
  makeEvent,
  makeEvents,
  makeUserEvent,
  openRaw,
  type Gate,
  type TempStore
} from './helpers.js';

const BASE_NOW = Date.UTC(2026, 0, 17, 12, 0, 0);

describe('SessionReplayImporter single-flight locking', () => {
  const stores: TempStore[] = [];
  const importers: SessionReplayImporter[] = [];

  function newStore(): TempStore {
    const store = createTempStore();
    stores.push(store);
    return store;
  }

  function newImporter(options: SessionReplayImporterOptions): SessionReplayImporter {
    const importer = new SessionReplayImporter(options);
    importers.push(importer);
    return importer;
  }

  afterEach(() => {
    for (const importer of importers.splice(0)) {
      importer.close();
    }
    for (const store of stores.splice(0)) {
      store.cleanup();
    }
  });

  it('rejects concurrent same-session imports in-process while allowing other sessions', async () => {
    const store = newStore();
    const importer = newImporter({ dbPath: store.dbPath });
    const gate: Gate = createGatedEvents(makeEvent('local-1', 'first'), [
      makeEvent('local-2', 'second')
    ]);

    const first = importer.importReplay({
      session: { sessionId: 'sess-local' },
      events: gate.events
    });
    await gate.started;

    const conflict = await expectImportError(
      importer.importReplay({
        session: { sessionId: 'sess-local' },
        events: makeEvents(2)
      }),
      'lock_failed'
    );
    expect(conflict).toBeInstanceOf(ImportInProgressError);
    const progressError = conflict as ImportInProgressError;
    expect(progressError.name).toBe('ImportInProgressError');
    expect(progressError.sessionId).toBe('sess-local');

    let otherResult: Awaited<ReturnType<SessionReplayImporter['importReplay']>>;
    try {
      otherResult = await importer.importReplay({
        session: { sessionId: 'sess-local-other' },
        events: makeEvents(1, 'other')
      });
    } finally {
      gate.release();
    }
    expect(otherResult.status).toBe('imported');
    expect(otherResult.storedCount).toBe(1);

    const firstResult = await first;
    expect(firstResult).toMatchObject({
      sessionId: 'sess-local',
      status: 'imported',
      storedCount: 2,
      replacedPrevious: false
    });

    // After completion the lock is free again: refresh works.
    const refreshed = await importer.importReplay({
      session: { sessionId: 'sess-local' },
      events: [makeUserEvent('local-new', 'replacement')]
    });
    expect(refreshed).toMatchObject({
      status: 'imported',
      storedCount: 1,
      replacedPrevious: true
    });
  });

  it('enforces the DB lock across separate importer instances and allows other sessions concurrently', async () => {
    const store = newStore();
    const importerA = newImporter({ dbPath: store.dbPath });
    const importerB = newImporter({ dbPath: store.dbPath });
    const gate = createGatedEvents(makeEvent('shared-1', 'first'), [
      makeEvent('shared-2', 'second')
    ]);

    const first = importerA.importReplay({
      session: { sessionId: 'sess-shared' },
      events: gate.events
    });
    await gate.started;

    const conflict = await expectImportError(
      importerB.importReplay({
        session: { sessionId: 'sess-shared' },
        events: makeEvents(2)
      }),
      'lock_failed'
    );
    expect(conflict).toBeInstanceOf(ImportInProgressError);
    expect((conflict as ImportInProgressError).sessionId).toBe('sess-shared');
    expect((conflict as ImportInProgressError).expiresAt).toBeGreaterThan(0);

    // A different session on the second connection can proceed while A is paused.
    let otherResult: Awaited<ReturnType<SessionReplayImporter['importReplay']>>;
    try {
      otherResult = await importerB.importReplay({
        session: { sessionId: 'sess-other' },
        events: makeEvents(3, 'b-other')
      });
    } finally {
      gate.release();
    }
    expect(otherResult.status).toBe('imported');
    expect(otherResult.storedCount).toBe(3);

    const firstResult = await first;
    expect(firstResult).toMatchObject({
      sessionId: 'sess-shared',
      status: 'imported',
      storedCount: 2,
      replacedPrevious: false
    });

    // A holds no lock anymore; B can refresh the same session.
    const refreshed = await importerB.importReplay({
      session: { sessionId: 'sess-shared' },
      events: [makeUserEvent('shared-new', 'from B')]
    });
    expect(refreshed).toMatchObject({
      status: 'imported',
      storedCount: 1,
      replacedPrevious: true
    });
    expect(importerB.getSessionEvents('sess-shared').map((row) => row.eventId)).toEqual([
      'shared-new'
    ]);

    const raw = openRaw(store.dbPath);
    try {
      expect(countRows(raw, 'import_locks')).toBe(0);
      expect(countRows(raw, 'session_events_stage')).toBe(0);
    } finally {
      raw.close();
    }
  });

  it('releases the lock after a commit failure and after a staging failure', async () => {
    const store = newStore();
    const failing = newImporter({
      dbPath: store.dbPath,
      onBeforeCommit: () => {
        throw new Error('boom');
      }
    });
    const healthy = newImporter({ dbPath: store.dbPath });

    await expectImportError(
      failing.importReplay({
        session: { sessionId: 'sess-release-commit' },
        events: makeEvents(2)
      }),
      'commit_failed'
    );

    let raw = openRaw(store.dbPath);
    try {
      expect(countRows(raw, 'import_locks')).toBe(0);
      expect(countRows(raw, 'session_events_stage')).toBe(0);
    } finally {
      raw.close();
    }

    const afterCommitFailure = await healthy.importReplay({
      session: { sessionId: 'sess-release-commit' },
      events: makeEvents(2, 'ok')
    });
    expect(afterCommitFailure).toMatchObject({
      status: 'imported',
      storedCount: 2,
      replacedPrevious: false
    });

    await expectImportError(
      failing.importReplay({
        session: { sessionId: 'sess-release-stage' },
        events: [{ id: 'bad', update: { sessionUpdate: '' } } as unknown as ReplayEvent]
      }),
      'invalid_event'
    );

    raw = openRaw(store.dbPath);
    try {
      expect(countRows(raw, 'import_locks')).toBe(0);
      expect(countRows(raw, 'session_events_stage')).toBe(0);
    } finally {
      raw.close();
    }

    const afterStageFailure = await healthy.importReplay({
      session: { sessionId: 'sess-release-stage' },
      events: makeEvents(1, 'ok')
    });
    expect(afterStageFailure).toMatchObject({
      status: 'imported',
      storedCount: 1,
      replacedPrevious: false
    });
  });

  it('rejects unexpired foreign locks and reclaims stale locks once they expire', async () => {
    const store = newStore();
    const clock = { value: BASE_NOW };
    const importer = newImporter({
      dbPath: store.dbPath,
      lockTtlMs: 10_000,
      now: () => clock.value
    });

    const raw = openRaw(store.dbPath);
    try {
      raw
        .prepare(
          'INSERT INTO import_locks (session_key, owner, acquired_at, expires_at) VALUES (?, ?, ?, ?)'
        )
        .run('sess-stale', 'ghost-owner', clock.value - 1_000, clock.value + 10_000);

      const conflict = await expectImportError(
        importer.importReplay({
          session: { sessionId: 'sess-stale' },
          events: makeEvents(1)
        }),
        'lock_failed'
      );
      expect(conflict).toBeInstanceOf(ImportInProgressError);
      expect((conflict as ImportInProgressError).expiresAt).toBe(clock.value + 10_000);
      expect(importer.getSession('sess-stale')).toBeNull();
      expect(importer.listImportRuns('sess-stale')).toEqual([]);

      // expires_at <= now means the lock is stale and may be reclaimed.
      clock.value += 10_000;
      const reclaimed = await importer.importReplay({
        session: { sessionId: 'sess-stale' },
        events: makeEvents(2)
      });
      expect(reclaimed).toMatchObject({
        status: 'imported',
        storedCount: 2,
        replacedPrevious: false
      });
      expect(countRows(raw, 'import_locks')).toBe(0);
    } finally {
      raw.close();
    }
  });

  it('reclaims a directly expired lock row', async () => {
    const store = newStore();
    const clock = { value: BASE_NOW };
    const importer = newImporter({ dbPath: store.dbPath, now: () => clock.value, lockTtlMs: 5_000 });

    const raw = openRaw(store.dbPath);
    try {
      raw
        .prepare(
          'INSERT INTO import_locks (session_key, owner, acquired_at, expires_at) VALUES (?, ?, ?, ?)'
        )
        .run('sess-expired', 'ghost-owner', clock.value - 10_000, clock.value - 5_000);

      const result = await importer.importReplay({
        session: { sessionId: 'sess-expired' },
        events: makeEvents(1)
      });
      expect(result.status).toBe('imported');
      expect(countRows(raw, 'import_locks')).toBe(0);
    } finally {
      raw.close();
    }
  });

  it('fails the late importer with lock_failed when a stale lock was taken over', async () => {
    const store = newStore();
    const clock = { value: BASE_NOW };
    const importerA = newImporter({
      dbPath: store.dbPath,
      lockTtlMs: 1_000,
      now: () => clock.value
    });
    const importerB = newImporter({
      dbPath: store.dbPath,
      lockTtlMs: 1_000,
      now: () => clock.value
    });

    const gate = createGatedEvents(makeEvent('a-1', 'slow first event'), [
      makeEvent('a-2', 'slow second event'),
      makeEvent('a-3', 'slow third event')
    ]);
    const slowImport = importerA.importReplay({
      session: { sessionId: 'sess-takeover' },
      events: gate.events
    });
    await gate.started;

    // Let A's lock expire while it is paused mid-stream.
    clock.value += 2_000;
    const takeover = await importerB.importReplay({
      session: { sessionId: 'sess-takeover', title: 'Winner' },
      events: [makeUserEvent('b-1', 'second importer wins'), makeEvent('b-2', 'done')]
    });
    expect(takeover).toMatchObject({
      status: 'imported',
      storedCount: 2,
      replacedPrevious: false
    });

    gate.release();
    const lateError = await expectImportError(slowImport, 'lock_failed');
    expect(lateError).toBeInstanceOf(ImportError);
    expect(lateError.message).toContain('Lost import lock');

    // B's committed copy is untouched and A's staging rows are gone.
    expect(importerB.getSessionEvents('sess-takeover').map((row) => row.eventId)).toEqual([
      'b-1',
      'b-2'
    ]);
    expect(importerB.getSession('sess-takeover')).toMatchObject({
      title: 'Winner',
      replayHash: takeover.replayHash,
      eventCount: 2
    });

    const runs = importerA.listImportRuns('sess-takeover');
    expect(runs).toHaveLength(2);
    const lateRun = runs.find((run) => run.status === 'failed');
    expect(lateRun).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('Lost import lock')
    });

    const raw = openRaw(store.dbPath);
    try {
      expect(countRows(raw, 'import_locks')).toBe(0);
      expect(countRows(raw, 'session_events_stage')).toBe(0);
    } finally {
      raw.close();
    }
  });
});
