import { afterEach, describe, expect, it } from 'vitest';
import {
  SessionReplayImporter,
  normalizeReplayEvent,
  type ReplayEvent,
  type SessionReplayImporterOptions
} from '../src/index.js';
import { createTempStore, makeEvents, type TempStore } from './helpers.js';

describe('SessionReplayImporter truncation limits', () => {
  const stores: TempStore[] = [];
  const importers: SessionReplayImporter[] = [];

  function setup(options: Partial<SessionReplayImporterOptions> = {}): {
    store: TempStore;
    importer: SessionReplayImporter;
  } {
    const store = createTempStore();
    stores.push(store);
    const importer = new SessionReplayImporter({ dbPath: store.dbPath, ...options });
    importers.push(importer);
    return { store, importer };
  }

  afterEach(() => {
    for (const importer of importers.splice(0)) {
      importer.close();
    }
    for (const store of stores.splice(0)) {
      store.cleanup();
    }
  });

  it('truncates by maxEvents (8 events, limit 5) and reports dropped count', async () => {
    const { importer } = setup({ limits: { maxEvents: 5 } });
    const events = makeEvents(8, 'evt');

    const result = await importer.importReplay({
      session: { sessionId: 'sess-max-events' },
      events
    });

    expect(result).toMatchObject({
      status: 'truncated_imported',
      storedCount: 5,
      droppedCount: 3,
      truncated: true,
      duplicateCount: 0,
      unknownCount: 0,
      replacedPrevious: false
    });

    const rows = importer.getSessionEvents('sess-max-events');
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.map((row) => row.eventId)).toEqual(['evt-1', 'evt-2', 'evt-3', 'evt-4', 'evt-5']);

    const session = importer.getSession('sess-max-events');
    expect(session).toMatchObject({
      eventCount: 5,
      truncated: true,
      droppedCount: 3,
      unknownCount: 0,
      duplicateCount: 0
    });

    const run = importer.getImportRun(result.runId);
    expect(run).toMatchObject({
      status: 'truncated_imported',
      storedCount: 5,
      droppedCount: 3,
      truncated: true,
      error: null
    });
  });

  it('does not truncate when the event count is exactly maxEvents', async () => {
    const { importer } = setup({ limits: { maxEvents: 5 } });
    const result = await importer.importReplay({
      session: { sessionId: 'sess-exact' },
      events: makeEvents(5)
    });

    expect(result).toMatchObject({
      status: 'imported',
      storedCount: 5,
      droppedCount: 0,
      truncated: false
    });
    expect(importer.getSession('sess-exact')?.truncated).toBe(false);
  });

  it('drains an async iterator after truncation so droppedCount is exact', async () => {
    const { importer } = setup({ limits: { maxEvents: 5 } });
    let pulled = 0;
    async function* source(): AsyncGenerator<ReplayEvent> {
      for (let index = 0; index < 8; index += 1) {
        pulled += 1;
        await Promise.resolve();
        yield {
          id: `gen-${index + 1}`,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `m${index + 1}` } }
        };
      }
    }

    const result = await importer.importReplay({
      session: { sessionId: 'sess-async-limit' },
      events: source()
    });

    expect(pulled).toBe(8);
    expect(result).toMatchObject({
      status: 'truncated_imported',
      storedCount: 5,
      droppedCount: 3,
      truncated: true
    });
    expect(importer.getSessionEvents('sess-async-limit').map((row) => row.eventId)).toEqual([
      'gen-1',
      'gen-2',
      'gen-3',
      'gen-4',
      'gen-5'
    ]);
  });

  it('truncates by maxBytes and reports the right stored/dropped counts', async () => {
    const small1: ReplayEvent = {
      id: 'e1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a'.repeat(20) } }
    };
    const small2: ReplayEvent = {
      id: 'e2',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'b'.repeat(20) } }
    };
    const huge: ReplayEvent = {
      id: 'e3',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x'.repeat(1000) } }
    };
    const small3: ReplayEvent = {
      id: 'e4',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'c'.repeat(20) } }
    };
    const small4: ReplayEvent = {
      id: 'e5',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'd'.repeat(20) } }
    };
    const small5: ReplayEvent = {
      id: 'e6',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'e'.repeat(20) } }
    };

    const firstTwoBytes =
      normalizeReplayEvent(small1).bytes + normalizeReplayEvent(small2).bytes;
    // Room for the first two events plus 10 bytes, but not for the 1 KB event.
    const maxBytes = firstTwoBytes + 10;
    expect(normalizeReplayEvent(huge).bytes).toBeGreaterThan(maxBytes);

    const { importer } = setup({ limits: { maxBytes, maxEvents: 100 } });
    const result = await importer.importReplay({
      session: { sessionId: 'sess-max-bytes' },
      events: [small1, small2, huge, small3, small4, small5]
    });

    expect(result).toMatchObject({
      status: 'truncated_imported',
      storedCount: 2,
      droppedCount: 4,
      truncated: true,
      byteCount: firstTwoBytes
    });
    expect(result.byteCount).toBeLessThanOrEqual(maxBytes);

    const rows = importer.getSessionEvents('sess-max-bytes');
    expect(rows.map((row) => row.eventId)).toEqual(['e1', 'e2']);
    expect(rows.reduce((sum, row) => sum + row.bytes, 0)).toBe(result.byteCount);

    const session = importer.getSession('sess-max-bytes');
    expect(session).toMatchObject({
      eventCount: 2,
      byteCount: firstTwoBytes,
      truncated: true,
      droppedCount: 4
    });
  });

  it('truncates everything when the first event alone exceeds maxBytes', async () => {
    const big: ReplayEvent = {
      id: 'big-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'z'.repeat(500) } }
    };
    const { importer } = setup({ limits: { maxBytes: 50 } });

    const result = await importer.importReplay({
      session: { sessionId: 'sess-zero-stored' },
      events: [big, ...makeEvents(2)]
    });

    expect(result).toMatchObject({
      status: 'truncated_imported',
      storedCount: 0,
      droppedCount: 3,
      truncated: true,
      byteCount: 0,
      unknownCount: 0,
      duplicateCount: 0
    });
    expect(importer.getSessionEvents('sess-zero-stored')).toEqual([]);
    expect(importer.getSession('sess-zero-stored')).toMatchObject({
      eventCount: 0,
      byteCount: 0,
      truncated: true,
      droppedCount: 3
    });
  });

  it('does not let duplicate ids consume the event budget and does not count them as dropped', async () => {
    const { importer } = setup({ limits: { maxEvents: 3 } });
    const events: ReplayEvent[] = [
      { id: 'e1', update: { sessionUpdate: 'plan', entries: [] } },
      { id: 'e1', update: { sessionUpdate: 'plan', entries: [{ content: 'dup' }] } },
      { id: 'e2', update: { sessionUpdate: 'plan', entries: [] } },
      { id: 'e3', update: { sessionUpdate: 'plan', entries: [] } },
      { id: 'e3', update: { sessionUpdate: 'plan', entries: [{ content: 'dup-after-limit' }] } },
      { id: 'e4', update: { sessionUpdate: 'plan', entries: [] } },
      { id: 'e5', update: { sessionUpdate: 'plan', entries: [] } }
    ];

    const result = await importer.importReplay({
      session: { sessionId: 'sess-dup-limit' },
      events
    });

    // Stored e1, e2, e3; duplicate e1 skipped; duplicate e3 skipped; e4 triggers
    // truncation and both e4 and e5 are dropped (draining counts them without dedupe).
    expect(result).toMatchObject({
      storedCount: 3,
      duplicateCount: 2,
      droppedCount: 2,
      truncated: true,
      status: 'truncated_imported'
    });
    expect(importer.getSessionEvents('sess-dup-limit').map((row) => row.eventId)).toEqual([
      'e1',
      'e2',
      'e3'
    ]);
  });
});
