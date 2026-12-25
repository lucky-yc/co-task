import { Buffer } from 'node:buffer';
import { afterEach, describe, expect, it } from 'vitest';
import {
  IMPORT_LIMITS,
  ImportError,
  KNOWN_SESSION_UPDATES,
  SessionReplayImporter,
  normalizeReplayEvent,
  type ReplayEvent,
  type SessionReplayImporterOptions
} from '../src/index.js';
import {
  captureImportError,
  createTempStore,
  makeToolEvent,
  makeUserEvent,
  type TempStore
} from './helpers.js';

const BASE_NOW = Date.UTC(2026, 0, 15, 8, 0, 0);

describe('SessionReplayImporter basic import', () => {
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

  it('exposes the ADR-0002 default limits', () => {
    expect(IMPORT_LIMITS.maxEvents).toBe(20_000);
    expect(IMPORT_LIMITS.maxBytes).toBe(20 * 1024 * 1024);
  });

  it('imports events, dedupes ids, preserves unknown updates, tool history, and meta', async () => {
    const { importer } = setup();

    const userEvent: ReplayEvent = {
      id: 'evt-1',
      update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '你好' } },
      timestamp: '2026-01-15T07:59:59.000Z'
    };
    const duplicateUserEvent: ReplayEvent = {
      id: 'evt-1',
      update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '你好（重复）' } }
    };
    const agentEvent: ReplayEvent = {
      eventId: 'evt-2',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello 世界 🚀' } }
    };
    const thoughtEvent: ReplayEvent = {
      id: 'evt-3',
      update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } }
    };
    const toolCall = makeToolEvent('evt-4', 'tc-1', 'tool_call', 'pending');
    const toolUpdate1 = makeToolEvent('evt-5', 'tc-1', 'tool_call_update', 'in_progress');
    const toolUpdate2 = makeToolEvent('evt-6', 'tc-1', 'tool_call_update', 'completed');
    const unknownEvent: ReplayEvent = {
      id: 'evt-7',
      update: {
        sessionUpdate: 'vendor_future_update',
        payload: { nested: [1, 2, 3], flag: true },
        _meta: { traceId: 'trace-unknown' }
      },
      _meta: { source: 'mock-agent' }
    };
    const tokenUsageEvent: ReplayEvent = {
      id: 'evt-8',
      update: { sessionUpdate: 'token_usage', usage: { inputTokens: 12, outputTokens: 34 } },
      _meta: { draft: true }
    };
    const planEvent: ReplayEvent = {
      id: 'evt-9',
      update: {
        sessionUpdate: 'plan',
        entries: [{ content: 'step 1', status: 'pending', priority: 'high' }]
      }
    };

    const events: ReplayEvent[] = [
      userEvent,
      duplicateUserEvent,
      agentEvent,
      thoughtEvent,
      toolCall,
      toolUpdate1,
      toolUpdate2,
      unknownEvent,
      tokenUsageEvent,
      planEvent
    ];
    const expectedStored: ReplayEvent[] = [
      userEvent,
      agentEvent,
      thoughtEvent,
      toolCall,
      toolUpdate1,
      toolUpdate2,
      unknownEvent,
      tokenUsageEvent,
      planEvent
    ];

    const meta = { agent: 'mock-agent', tags: ['a', 'b'], nested: { z: 1, a: 2 } };
    const result = await importer.importReplay({
      session: {
        sessionId: 'sess-basic',
        cwd: '/workspace/demo',
        title: 'Basic replay',
        meta
      },
      events
    });

    expect(result.sessionId).toBe('sess-basic');
    expect(result.status).toBe('imported');
    expect(result.storedCount).toBe(9);
    expect(result.duplicateCount).toBe(1);
    expect(result.unknownCount).toBe(1);
    expect(result.droppedCount).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.replacedPrevious).toBe(false);
    expect(result.replayHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.runId).toBeTruthy();

    const rows = importer.getSessionEvents('sess-basic');
    expect(rows).toHaveLength(9);
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(rows.map((row) => row.eventId)).toEqual([
      'evt-1',
      'evt-2',
      'evt-3',
      'evt-4',
      'evt-5',
      'evt-6',
      'evt-7',
      'evt-8',
      'evt-9'
    ]);
    expect(rows.map((row) => row.sessionUpdate)).toEqual([
      'user_message_chunk',
      'agent_message_chunk',
      'agent_thought_chunk',
      'tool_call',
      'tool_call_update',
      'tool_call_update',
      'vendor_future_update',
      'token_usage',
      'plan'
    ]);
    expect(rows.map((row) => row.kind)).toEqual([
      'known',
      'known',
      'known',
      'known',
      'known',
      'known',
      'unknown',
      'known',
      'known'
    ]);

    // Duplicate keeps the first occurrence and never stores the second payload.
    expect(rows[0]?.raw).toEqual(userEvent);
    expect(rows.some((row) => row.rawJson.includes('你好（重复）'))).toBe(false);

    // All stored payloads survive intact (including unknown updates and _meta).
    rows.forEach((row, index) => {
      expect(row.raw).toEqual(expectedStored[index]);
      expect(row.rawJson).not.toContain('\n');
      expect(row.bytes).toBe(Buffer.byteLength(row.rawJson, 'utf8'));
    });

    // UTF-8 byte counting, not UTF-16 code-unit length.
    const agentRow = rows[1];
    if (agentRow === undefined) {
      throw new Error('expected agent row at seq 2');
    }
    expect(agentRow.bytes).toBeGreaterThan(agentRow.rawJson.length);

    // Tool history order is preserved.
    const toolRows = rows.filter(
      (row) => row.sessionUpdate === 'tool_call' || row.sessionUpdate === 'tool_call_update'
    );
    expect(toolRows.map((row) => row.eventId)).toEqual(['evt-4', 'evt-5', 'evt-6']);
    expect(
      toolRows.map((row) => (row.raw as { update: { status?: string; toolCallId?: string } }).update.status)
    ).toEqual(['pending', 'in_progress', 'completed']);
    expect(
      toolRows.map((row) => (row.raw as { update: { toolCallId?: string } }).update.toolCallId)
    ).toEqual(['tc-1', 'tc-1', 'tc-1']);

    // Unknown update raw payload and _meta are preserved verbatim.
    const unknownRow = rows[6];
    expect(unknownRow?.raw).toEqual(unknownEvent);
    expect(
      (unknownRow?.raw as { update: { payload: unknown; _meta: unknown } }).update.payload
    ).toEqual({ nested: [1, 2, 3], flag: true });
    expect(
      (unknownRow?.raw as { update: { _meta: unknown } }).update._meta
    ).toEqual({ traceId: 'trace-unknown' });

    // Draft token_usage is known and keeps its _meta.
    const tokenRow = rows[7];
    expect(tokenRow?.kind).toBe('known');
    expect((tokenRow?.raw as { _meta: unknown })._meta).toEqual({ draft: true });

    const totalBytes = rows.reduce((sum, row) => sum + row.bytes, 0);
    expect(result.byteCount).toBe(totalBytes);

    const session = importer.getSession('sess-basic');
    expect(session).not.toBeNull();
    expect(session).toEqual({
      sessionId: 'sess-basic',
      cwd: '/workspace/demo',
      title: 'Basic replay',
      importedAt: new Date(BASE_NOW).toISOString(),
      replayHash: result.replayHash,
      eventCount: 9,
      byteCount: totalBytes,
      truncated: false,
      unknownCount: 1,
      duplicateCount: 1,
      droppedCount: 0,
      meta
    });

    const run = importer.getImportRun(result.runId);
    expect(run).not.toBeNull();
    expect(run).toMatchObject({
      id: result.runId,
      sessionId: 'sess-basic',
      startedAt: new Date(BASE_NOW).toISOString(),
      status: 'imported',
      storedCount: 9,
      droppedCount: 0,
      duplicateCount: 1,
      unknownCount: 1,
      truncated: false,
      error: null
    });
    expect(run?.finishedAt).toBe(new Date(BASE_NOW).toISOString());

    expect(importer.listSessions().map((row) => row.sessionId)).toEqual(['sess-basic']);
  });

  it('dedupes across id/eventId with eventId taking precedence and keeps id-less events', async () => {
    const { importer } = setup();
    const events: ReplayEvent[] = [
      {
        id: 'same',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'first' } }
      },
      {
        eventId: 'same',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'second' } }
      },
      {
        id: 'same',
        eventId: 'other',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'third' } }
      },
      { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'no id 1' } } },
      { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'no id 2' } } }
    ];

    const result = await importer.importReplay({
      session: { sessionId: 'sess-dedupe' },
      events
    });

    expect(result).toMatchObject({
      storedCount: 4,
      duplicateCount: 1,
      unknownCount: 0,
      droppedCount: 0,
      truncated: false
    });
    const rows = importer.getSessionEvents('sess-dedupe');
    expect(rows.map((row) => row.eventId)).toEqual(['same', 'other', null, null]);
    expect(
      rows.map((row) => (row.raw as { update: { content: { text: string } } }).update.content.text)
    ).toEqual(['first', 'third', 'no id 1', 'no id 2']);
  });

  it('preserves raw extra fields and treats empty ids as absent', async () => {
    const { importer } = setup();
    const events: ReplayEvent[] = [
      {
        id: '',
        eventId: '',
        update: { sessionUpdate: 'plan', entries: [] },
        raw: { wire: [1, 2] },
        custom: 'extra-field'
      },
      makeUserEvent('u-1', 'hello')
    ];

    const result = await importer.importReplay({ session: { sessionId: 'sess-extra' }, events });
    expect(result.storedCount).toBe(2);
    const rows = importer.getSessionEvents('sess-extra');
    expect(rows[0]?.eventId).toBeNull();
    expect(rows[0]?.raw).toEqual(events[0]);
    expect(rows[1]?.eventId).toBe('u-1');
  });

  it('classifies every known update type as known and unknown ones as unknown', () => {
    for (const updateType of KNOWN_SESSION_UPDATES) {
      const event: ReplayEvent = {
        id: `id-${updateType}`,
        update: { sessionUpdate: updateType, _meta: { x: 1 } }
      };
      const normalized = normalizeReplayEvent(event);
      expect(normalized.kind).toBe('known');
      expect(normalized.sessionUpdate).toBe(updateType);
      expect(normalized.eventId).toBe(`id-${updateType}`);
      expect(JSON.parse(normalized.rawJson)).toEqual(event);
      expect(normalized.bytes).toBe(Buffer.byteLength(normalized.rawJson, 'utf8'));
    }

    const unknown = normalizeReplayEvent({
      id: 'future-1',
      update: { sessionUpdate: 'vendor_future_update', arbitrary: { deep: [true] } }
    });
    expect(unknown.kind).toBe('unknown');
    expect(unknown.sessionUpdate).toBe('vendor_future_update');
    expect(JSON.parse(unknown.rawJson)).toEqual({
      id: 'future-1',
      update: { sessionUpdate: 'vendor_future_update', arbitrary: { deep: [true] } }
    });
  });

  it('produces deterministic canonical raw JSON (sorted keys, dropped undefined, holes as null)', () => {
    const normalized = normalizeReplayEvent({
      update: {
        sessionUpdate: 'plan',
        b: 1,
        a: { y: true, x: undefined, z: [3, undefined, 1] }
      },
      id: 'canon-1'
    });
    expect(normalized.rawJson).toBe(
      '{"id":"canon-1","update":{"a":{"y":true,"z":[3,null,1]},"b":1,"sessionUpdate":"plan"}}'
    );
    expect(normalized.bytes).toBe(Buffer.byteLength(normalized.rawJson, 'utf8'));
  });

  it('preserves untrusted "__proto__" keys as plain data without polluting prototypes', () => {
    const parsed = JSON.parse(
      '{"id":"proto-1","update":{"sessionUpdate":"plan","__proto__":{"polluted":true}}}'
    ) as ReplayEvent;
    const normalized = normalizeReplayEvent(parsed);
    expect(normalized.kind).toBe('known');
    expect(normalized.rawJson).toBe(
      '{"id":"proto-1","update":{"__proto__":{"polluted":true},"sessionUpdate":"plan"}}'
    );
    const roundTripped = JSON.parse(normalized.rawJson) as {
      update: Record<string, unknown>;
    };
    expect(Object.prototype.hasOwnProperty.call(roundTripped.update, '__proto__')).toBe(true);
    expect(roundTripped.update['__proto__']).toEqual({ polluted: true });
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('rejects malformed events with ImportError(invalid_event)', () => {
    const circular: Record<string, unknown> = { update: { sessionUpdate: 'plan' } };
    circular['self'] = circular;

    const malformed: unknown[] = [
      null,
      undefined,
      'not-an-object',
      42,
      [],
      {},
      { update: null },
      { update: [] },
      { update: {} },
      { update: { sessionUpdate: '' } },
      { update: { sessionUpdate: 42 } },
      { id: 123, update: { sessionUpdate: 'plan' } },
      { eventId: {}, update: { sessionUpdate: 'plan' } },
      { update: { sessionUpdate: 'plan', count: 1n } },
      circular
    ];

    for (const input of malformed) {
      const error = captureImportError(() => normalizeReplayEvent(input));
      expect(error).toBeInstanceOf(ImportError);
      expect(error.code).toBe('invalid_event');
    }
  });
});
