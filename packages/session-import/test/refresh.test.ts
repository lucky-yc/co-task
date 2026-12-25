import { afterEach, describe, expect, it } from 'vitest';
import {
  ImportError,
  SessionReplayImporter,
  type ReplayEvent,
  type SessionReplayImporterOptions
} from '../src/index.js';
import {
  countRows,
  createTempStore,
  expectImportError,
  makeEvent,
  makeEvents,
  makeUserEvent,
  openRaw,
  type TempStore
} from './helpers.js';

const BASE_NOW = Date.UTC(2026, 0, 16, 9, 30, 0);

describe('SessionReplayImporter refresh, atomicity and idempotency', () => {
  const stores: TempStore[] = [];
  const importers: SessionReplayImporter[] = [];

  function setup(options: Partial<SessionReplayImporterOptions> = {}): {
    store: TempStore;
    importer: SessionReplayImporter;
    clock: { value: number };
  } {
    const store = createTempStore();
    stores.push(store);
    const clock = { value: BASE_NOW };
    const importer = new SessionReplayImporter({
      dbPath: store.dbPath,
      now: () => clock.value,
      ...options
    });
    importers.push(importer);
    return { store, importer, clock };
  }

  afterEach(() => {
    for (const importer of importers.splice(0)) {
      importer.close();
    }
    for (const store of stores.splice(0)) {
      store.cleanup();
    }
  });

  it('atomically replaces committed events on refresh', async () => {
    const { store, importer, clock } = setup();
    const firstEvents = makeEvents(3, 'old');
    const first = await importer.importReplay({
      session: {
        sessionId: 'sess-replace',
        cwd: '/workspace/old',
        title: 'Old title',
        meta: { version: 1 }
      },
      events: firstEvents
    });
    const firstRows = importer.getSessionEvents('sess-replace');
    expect(firstRows.map((row) => row.eventId)).toEqual(['old-1', 'old-2', 'old-3']);

    clock.value = BASE_NOW + 5_000;
    const secondEvents: ReplayEvent[] = [
      makeUserEvent('new-1', 'fresh start'),
      {
        id: 'new-2',
        update: { sessionUpdate: 'vendor_future_update', payload: { rev: 2 } }
      },
      { id: 'new-2', update: { sessionUpdate: 'plan', entries: [{ content: 'dup' }] } },
      makeEvent('new-3', 'second'),
      makeEvent('new-4', 'third')
    ];
    const second = await importer.importReplay({
      session: {
        sessionId: 'sess-replace',
        cwd: '/workspace/new',
        title: 'New title',
        meta: { version: 2 }
      },
      events: secondEvents
    });

    expect(second.sessionId).toBe('sess-replace');
    expect(second.status).toBe('imported');
    expect(second.replacedPrevious).toBe(true);
    expect(second.storedCount).toBe(4);
    expect(second.duplicateCount).toBe(1);
    expect(second.unknownCount).toBe(1);
    expect(second.droppedCount).toBe(0);
    expect(second.truncated).toBe(false);
    expect(second.replayHash).not.toBe(first.replayHash);
    expect(second.runId).not.toBe(first.runId);

    const rows = importer.getSessionEvents('sess-replace');
    expect(rows).toHaveLength(4);
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4]);
    expect(rows.map((row) => row.eventId)).toEqual(['new-1', 'new-2', 'new-3', 'new-4']);
    expect(rows.map((row) => row.kind)).toEqual(['known', 'unknown', 'known', 'known']);
    expect(rows.some((row) => row.eventId?.startsWith('old-'))).toBe(false);
    expect(rows[1]?.raw).toEqual(secondEvents[1]);

    const totalBytes = rows.reduce((sum, row) => sum + row.bytes, 0);
    expect(second.byteCount).toBe(totalBytes);

    const session = importer.getSession('sess-replace');
    expect(session).toEqual({
      sessionId: 'sess-replace',
      cwd: '/workspace/new',
      title: 'New title',
      importedAt: new Date(BASE_NOW + 5_000).toISOString(),
      replayHash: second.replayHash,
      eventCount: 4,
      byteCount: totalBytes,
      truncated: false,
      unknownCount: 1,
      duplicateCount: 1,
      droppedCount: 0,
      meta: { version: 2 }
    });

    const runs = importer.listImportRuns('sess-replace');
    expect(runs.map((run) => run.status)).toEqual(['imported', 'imported']);
    expect(runs[0]?.id).toBe(second.runId);
    expect(runs[1]?.id).toBe(first.runId);

    const raw = openRaw(store.dbPath);
    try {
      expect(countRows(raw, 'session_events_stage')).toBe(0);
      expect(countRows(raw, 'import_locks')).toBe(0);
      expect(countRows(raw, 'session_events')).toBe(4);
    } finally {
      raw.close();
    }
  });

  it('rolls back the whole replace when the commit hook fails and leaves previous data intact', async () => {
    const store = createTempStore();
    stores.push(store);
    let clock = BASE_NOW;
    const stable = new SessionReplayImporter({ dbPath: store.dbPath, now: () => clock });
    const failing = new SessionReplayImporter({
      dbPath: store.dbPath,
      now: () => clock,
      onBeforeCommit: () => {
        throw new Error('simulated commit failure');
      }
    });
    importers.push(stable, failing);

    const initialEvents = [makeUserEvent('keep-1', 'keep me'), makeEvent('keep-2', 'also keep')];
    await stable.importReplay({
      session: {
        sessionId: 'sess-rollback',
        cwd: '/workspace/stable',
        title: 'Stable',
        meta: { stable: true }
      },
      events: initialEvents
    });
    const sessionBefore = stable.getSession('sess-rollback');
    const eventsBefore = stable.getSessionEvents('sess-rollback');
    expect(sessionBefore).not.toBeNull();
    expect(eventsBefore).toHaveLength(2);

    clock = BASE_NOW + 30_000;
    const replacementEvents = [
      makeUserEvent('replacement-1', 'should not persist'),
      makeEvent('replacement-2', 'should not persist either'),
      makeEvent('replacement-3', 'nope')
    ];
    const error = await expectImportError(
      failing.importReplay({
        session: { sessionId: 'sess-rollback', title: 'Replacement' },
        events: replacementEvents
      }),
      'commit_failed'
    );
    expect(error.message).toContain('simulated commit failure');
    expect(error.cause).toBeInstanceOf(Error);
    expect((error.cause as Error).message).toBe('simulated commit failure');

    // Previous committed data is untouched.
    expect(stable.getSession('sess-rollback')).toEqual(sessionBefore);
    expect(stable.getSessionEvents('sess-rollback')).toEqual(eventsBefore);

    // Staging rows are cleaned up, locks are released, and the run is marked failed.
    const raw = openRaw(store.dbPath);
    try {
      expect(countRows(raw, 'session_events_stage')).toBe(0);
      expect(countRows(raw, 'import_locks')).toBe(0);
      expect(countRows(raw, 'session_events')).toBe(2);
    } finally {
      raw.close();
    }
    const runs = stable.listImportRuns('sess-rollback');
    expect(runs).toHaveLength(2);
    const failedRun = runs[0];
    expect(failedRun).toBeDefined();
    expect(failedRun).toMatchObject({
      sessionId: 'sess-rollback',
      status: 'failed',
      error: expect.stringContaining('simulated commit failure')
    });
    expect(failedRun?.finishedAt).toBe(new Date(clock).toISOString());
    expect(failedRun?.storedCount).toBeNull();

    // The lock was released: a normal retry succeeds and replaces the old copy.
    const retry = await stable.importReplay({
      session: { sessionId: 'sess-rollback', title: 'Recovered' },
      events: [makeUserEvent('recovered-1', 'recovered')]
    });
    expect(retry).toMatchObject({
      status: 'imported',
      replacedPrevious: true,
      storedCount: 1
    });
    expect(stable.getSessionEvents('sess-rollback').map((row) => row.eventId)).toEqual([
      'recovered-1'
    ]);
    expect(stable.getSession('sess-rollback')?.title).toBe('Recovered');
  });

  it('treats an identical refresh as idempotent without touching committed rows', async () => {
    const { store, importer, clock } = setup();
    const events: ReplayEvent[] = [
      {
        id: 'evt-1',
        update: {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: 'hello' }
        },
        timestamp: '2026-01-16T09:00:00.000Z'
      },
      {
        id: 'evt-2',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-9',
          title: 'read file',
          kind: 'read',
          status: 'completed'
        }
      },
      {
        id: 'evt-3',
        update: { sessionUpdate: 'vendor_future_update', payload: { keep: [1, 2, 3] } }
      }
    ];

    const first = await importer.importReplay({
      session: { sessionId: 'sess-idempotent', cwd: '/workspace/idem', title: 'Idem', meta: { v: 1 } },
      events
    });
    const sessionBefore = importer.getSession('sess-idempotent');
    const eventsBefore = importer.getSessionEvents('sess-idempotent');
    expect(first.status).toBe('imported');
    expect(first.unknownCount).toBe(1);

    clock.value = BASE_NOW + 60_000;

    // Rebuild the same logical events with reordered object keys: canonical
    // JSON serialization must produce the identical replay hash.
    const reorderedEvents: ReplayEvent[] = [
      {
        timestamp: '2026-01-16T09:00:00.000Z',
        update: { content: { text: 'hello', type: 'text' }, sessionUpdate: 'user_message_chunk' },
        id: 'evt-1'
      },
      {
        update: {
          status: 'completed',
          kind: 'read',
          title: 'read file',
          toolCallId: 'tc-9',
          sessionUpdate: 'tool_call'
        },
        id: 'evt-2'
      },
      {
        update: { payload: { keep: [1, 2, 3] }, sessionUpdate: 'vendor_future_update' },
        id: 'evt-3'
      }
    ];

    const second = await importer.importReplay({
      session: {
        sessionId: 'sess-idempotent',
        cwd: '/workspace/idem',
        title: 'Changed title is ignored on idempotent refresh',
        meta: { v: 2 }
      },
      events: reorderedEvents,
      refreshKey: 'refresh-2'
    });

    expect(second).toMatchObject({
      sessionId: 'sess-idempotent',
      status: 'idempotent',
      replacedPrevious: false,
      storedCount: first.storedCount,
      duplicateCount: first.duplicateCount,
      unknownCount: first.unknownCount,
      droppedCount: first.droppedCount,
      truncated: false,
      byteCount: first.byteCount,
      replayHash: first.replayHash
    });
    expect(second.runId).not.toBe(first.runId);

    // Sessions row and replay events are byte-for-byte unchanged.
    expect(importer.getSession('sess-idempotent')).toEqual(sessionBefore);
    expect(importer.getSessionEvents('sess-idempotent')).toEqual(eventsBefore);
    expect(importer.getSession('sess-idempotent')?.importedAt).toBe(new Date(BASE_NOW).toISOString());
    expect(importer.getSession('sess-idempotent')?.title).toBe('Idem');
    expect(importer.getSession('sess-idempotent')?.meta).toEqual({ v: 1 });

    const run = importer.getImportRun(second.runId);
    expect(run).toMatchObject({
      status: 'idempotent',
      finishedAt: new Date(BASE_NOW + 60_000).toISOString(),
      storedCount: first.storedCount,
      droppedCount: first.droppedCount,
      duplicateCount: first.duplicateCount,
      unknownCount: first.unknownCount,
      truncated: false,
      error: null
    });

    const raw = openRaw(store.dbPath);
    try {
      expect(countRows(raw, 'session_events_stage')).toBe(0);
      expect(countRows(raw, 'import_locks')).toBe(0);
      expect(countRows(raw, 'import_runs')).toBe(2);
    } finally {
      raw.close();
    }
  });

  it('keeps truncation metadata stable across an idempotent refresh', async () => {
    const { importer } = setup({ limits: { maxEvents: 3 } });
    const events = makeEvents(5, 'trunc');

    const first = await importer.importReplay({
      session: { sessionId: 'sess-idem-truncated' },
      events
    });
    expect(first).toMatchObject({
      status: 'truncated_imported',
      truncated: true,
      storedCount: 3,
      droppedCount: 2
    });

    const second = await importer.importReplay({
      session: { sessionId: 'sess-idem-truncated' },
      events: makeEvents(5, 'trunc')
    });
    expect(second).toMatchObject({
      status: 'idempotent',
      truncated: true,
      storedCount: 3,
      droppedCount: 2,
      replacedPrevious: false,
      replayHash: first.replayHash
    });
    expect(importer.getSession('sess-idem-truncated')).toMatchObject({
      truncated: true,
      droppedCount: 2,
      eventCount: 3
    });
  });

  it('leaves previous data intact when staging fails on a malformed event', async () => {
    const { store, importer, clock } = setup();
    const initial = await importer.importReplay({
      session: { sessionId: 'sess-bad-event', title: 'Good copy' },
      events: [makeUserEvent('good-1', 'hello'), makeEvent('good-2', 'world')]
    });
    const sessionBefore = importer.getSession('sess-bad-event');
    const eventsBefore = importer.getSessionEvents('sess-bad-event');
    const runCountBefore = importer.listImportRuns('sess-bad-event').length;

    clock.value = BASE_NOW + 1_000;
    let yielded = 0;
    async function* badSource(): AsyncGenerator<ReplayEvent> {
      yielded += 1;
      yield makeUserEvent('partial-1', 'staged before failure');
      yielded += 1;
      yield { id: 'bad', update: { sessionUpdate: '' } } as unknown as ReplayEvent;
      yielded += 1;
      yield makeEvent('never-reached');
    }

    const error = await expectImportError(
      importer.importReplay({
        session: { sessionId: 'sess-bad-event', title: 'Should not apply' },
        events: badSource()
      }),
      'invalid_event'
    );
    expect(error.message).toContain('sessionUpdate');
    expect(yielded).toBe(2);

    expect(importer.getSession('sess-bad-event')).toEqual(sessionBefore);
    expect(importer.getSessionEvents('sess-bad-event')).toEqual(eventsBefore);
    expect(initial.status).toBe('imported');

    const raw = openRaw(store.dbPath);
    try {
      expect(countRows(raw, 'session_events_stage')).toBe(0);
      expect(countRows(raw, 'import_locks')).toBe(0);
    } finally {
      raw.close();
    }

    const runs = importer.listImportRuns('sess-bad-event');
    expect(runs).toHaveLength(runCountBefore + 1);
    expect(runs[0]).toMatchObject({
      status: 'failed',
      storedCount: null,
      error: expect.stringContaining('invalid_event')
    });
    expect(runs[0]?.finishedAt).toBe(new Date(BASE_NOW + 1_000).toISOString());

    // Lock was released, so retrying the same session works.
    const retry = await importer.importReplay({
      session: { sessionId: 'sess-bad-event', title: 'Good copy' },
      events: [makeUserEvent('good-1', 'hello'), makeEvent('good-2', 'world')]
    });
    expect(retry).toMatchObject({ status: 'idempotent', replacedPrevious: false });
  });

  it('leaves previous data intact when the event source throws mid-stream', async () => {
    const { store, importer } = setup();
    await importer.importReplay({
      session: { sessionId: 'sess-source-fail' },
      events: [makeUserEvent('orig-1', 'original')]
    });
    const sessionBefore = importer.getSession('sess-source-fail');
    const eventsBefore = importer.getSessionEvents('sess-source-fail');

    async function* explodingSource(): AsyncGenerator<ReplayEvent> {
      yield makeEvent('partial-1', 'partial');
      yield makeEvent('partial-2', 'partial');
      throw new Error('stream exploded');
    }

    const error = await expectImportError(
      importer.importReplay({
        session: { sessionId: 'sess-source-fail', title: 'Broken' },
        events: explodingSource()
      }),
      'source_failed'
    );
    expect(error.message).toContain('stream exploded');

    expect(importer.getSession('sess-source-fail')).toEqual(sessionBefore);
    expect(importer.getSessionEvents('sess-source-fail')).toEqual(eventsBefore);
    expect(importer.listImportRuns('sess-source-fail')[0]).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('stream exploded')
    });

    const raw = openRaw(store.dbPath);
    try {
      expect(countRows(raw, 'session_events_stage')).toBe(0);
      expect(countRows(raw, 'import_locks')).toBe(0);
    } finally {
      raw.close();
    }
  });

  it('marks a fresh session import failed without creating a sessions row on staging failure', async () => {
    const { importer } = setup();
    const error = await expectImportError(
      importer.importReplay({
        session: { sessionId: 'sess-new-fail' },
        events: [makeEvent('ok-1'), null as unknown as ReplayEvent]
      }),
      'invalid_event'
    );
    expect(error).toBeInstanceOf(ImportError);
    expect(importer.getSession('sess-new-fail')).toBeNull();
    expect(importer.getSessionEvents('sess-new-fail')).toEqual([]);
    expect(importer.listImportRuns('sess-new-fail')[0]?.status).toBe('failed');
    expect(importer.listSessions()).toEqual([]);
  });
});
