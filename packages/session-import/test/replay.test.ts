import { afterEach, describe, expect, it } from 'vitest';
import {
  ImportError,
  ReplayCollector,
  SessionReplayImporter,
  deriveReplayEventId,
  replaySnapshotDigest,
  type ReplayEvent
} from '../src/index.js';
import { createTempStore, type TempStore } from './helpers.js';

describe('ReplayCollector', () => {
  it('collects replayed updates, dedupes exact duplicate deliveries by stable id, and preserves unknown updates', () => {
    const collector = new ReplayCollector({ sessionId: 'mock-session-1' });
    const duplicate = {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'replay-msg-agent-1',
      content: { type: 'text', text: '已整理出 3 条待办。' },
      _meta: { mockEventId: 'replay-evt-dup-1' }
    };
    const frames = [
      { sessionId: 'mock-session-1', update: { sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: '你好' } } },
      { sessionId: 'mock-session-1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: '好的，' } } },
      { sessionId: 'mock-session-1', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: '我来整理。' } } },
      { sessionId: 'mock-session-1', update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: '读取记录', status: 'in_progress' } },
      { sessionId: 'mock-session-1', update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: '读取记录', status: 'in_progress' } },
      { sessionId: 'mock-session-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' } },
      { sessionId: 'mock-session-1', update: structuredClone(duplicate) },
      { sessionId: 'mock-session-1', update: structuredClone(duplicate) },
      { sessionId: 'mock-session-1', update: { sessionUpdate: 'vendor_future_update', vendorField: 'keep' } },
      { sessionId: 'mock-session-1', update: { sessionUpdate: 'plan', entries: [] }, timestamp: '2026-12-01T00:00:00.000Z' }
    ];
    const outcomes = frames.map((frame) => collector.push(frame));
    expect(outcomes).toEqual([
      'stored',
      'stored',
      'stored',
      'stored',
      'duplicate',
      'stored',
      'stored',
      'duplicate',
      'stored',
      'stored'
    ]);

    const summary = collector.summary();
    expect(summary).toEqual({
      receivedCount: 10,
      storedCount: 8,
      byteCount: summary.byteCount,
      duplicateCount: 2,
      unknownCount: 1,
      droppedCount: 0,
      truncated: false,
      conflictCount: 0
    });
    expect(summary.byteCount).toBeGreaterThan(0);
    expect(collector.conflictCount).toBe(0);
    expect(collector.getConflicts()).toEqual([]);

    const events = collector.events();
    expect(events).toHaveLength(8);
    expect([...collector]).toHaveLength(8);
    expect(events.every((event) => !('sessionId' in event))).toBe(true);
    expect(events[1]).toEqual({
      update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: '好的，' } }
    });
    expect(events[2]).toEqual({
      update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: '我来整理。' } }
    });
    expect(events[7]).toMatchObject({
      timestamp: '2026-12-01T00:00:00.000Z',
      update: { sessionUpdate: 'plan', entries: [] }
    });
    expect(events[6]?.update).toMatchObject({ sessionUpdate: 'vendor_future_update', vendorField: 'keep' });
  });

  it('keeps conflicting payloads for the same eventId and reports the conflict', () => {
    const collector = new ReplayCollector({ sessionId: 's1' });
    expect(
      collector.push({ sessionId: 's1', eventId: 'e1', update: { sessionUpdate: 'plan', entries: [{ content: 'A' }] } })
    ).toBe('stored');
    expect(
      collector.push({ sessionId: 's1', eventId: 'e1', update: { sessionUpdate: 'plan', entries: [{ content: 'A' }] } })
    ).toBe('duplicate');
    expect(
      collector.push({ sessionId: 's1', eventId: 'e1', update: { sessionUpdate: 'plan', entries: [{ content: 'B' }] } })
    ).toBe('stored');
    expect(collector.events()).toHaveLength(2);
    expect(collector.summary()).toMatchObject({ storedCount: 2, duplicateCount: 1, conflictCount: 1 });
    expect(collector.getConflicts()).toEqual([
      { identityKind: 'event_id', identity: 'e1', distinctContents: 2 }
    ]);
  });

  it('does not dedupe events without a stable identifier', () => {
    const collector = new ReplayCollector({ sessionId: 's1' });
    const frame = { sessionId: 's1', update: { sessionUpdate: 'plan', entries: [] } };
    expect(collector.push(frame)).toBe('stored');
    expect(collector.push(frame)).toBe('stored');
    expect(collector.summary()).toMatchObject({ storedCount: 2, duplicateCount: 0 });
  });

  it('rejects foreign session frames and malformed updates', () => {
    const collector = new ReplayCollector({ sessionId: 'target' });
    expect(() => collector.push({ sessionId: 'other', update: { sessionUpdate: 'plan' } })).toThrowError(
      expect.objectContaining({ code: 'invalid_event' })
    );
    expect(() => collector.push({ sessionId: 'target', update: 'not-object' })).toThrowError(
      expect.objectContaining({ code: 'invalid_event' })
    );
    expect(() => collector.push({ sessionId: 'target', update: { sessionUpdate: '' } })).toThrowError(
      expect.objectContaining({ code: 'invalid_event' })
    );
    expect(() => collector.push('not-a-frame')).toThrowError(expect.objectContaining({ code: 'invalid_event' }));
    expect(() => collector.push({ sessionId: 'target', update: { sessionUpdate: 'plan' }, eventId: 7 })).toThrowError(
      expect.objectContaining({ code: 'invalid_event' })
    );
    expect(collector.summary()).toMatchObject({ receivedCount: 3, storedCount: 0, duplicateCount: 0 });
  });

  it('enforces maxEvents and maxBytes with truncation accounting', () => {
    const collector = new ReplayCollector({ sessionId: 's1', limits: { maxEvents: 2 } });
    expect(collector.pushUpdate({ sessionUpdate: 'plan', entries: [] })).toBe('stored');
    expect(collector.pushUpdate({ sessionUpdate: 'plan', entries: [] })).toBe('stored');
    expect(collector.pushUpdate({ sessionUpdate: 'plan', entries: [] })).toBe('dropped');
    expect(collector.pushUpdate({ sessionUpdate: 'plan', entries: [] })).toBe('dropped');
    expect(collector.isTruncated).toBe(true);
    expect(collector.summary()).toMatchObject({
      receivedCount: 4,
      storedCount: 2,
      droppedCount: 2,
      truncated: true
    });

    const tiny = new ReplayCollector({ sessionId: 's1', limits: { maxBytes: 10 } });
    expect(tiny.pushUpdate({ sessionUpdate: 'plan', entries: [] })).toBe('dropped');
    expect(tiny.summary()).toMatchObject({ storedCount: 0, droppedCount: 1, truncated: true });
  });

  it('validates constructor options', () => {
    expect(() => new ReplayCollector({ sessionId: '' })).toThrowError(expect.objectContaining({ code: 'invalid_input' }));
    expect(
      () => new ReplayCollector({ sessionId: 's', limits: { maxEvents: -1 } })
    ).toThrowError(expect.objectContaining({ code: 'invalid_input' }));
    expect(
      () => new ReplayCollector({ sessionId: 's', limits: { maxBytes: 1.5 } })
    ).toThrowError(expect.objectContaining({ code: 'invalid_input' }));
  });
});

describe('replay helpers and importer integration', () => {
  const stores: TempStore[] = [];
  const importers: SessionReplayImporter[] = [];

  afterEach(() => {
    for (const importer of importers.splice(0)) importer.close();
    for (const store of stores.splice(0)) store.cleanup();
  });

  it('derives deterministic replay event ids and snapshot digests', () => {
    const id1 = deriveReplayEventId('s1', 1, '{"a":1}');
    const id2 = deriveReplayEventId('s1', 1, '{"a":1}');
    expect(id1).toBe(id2);
    expect(id1).toMatch(/^replay_[0-9a-f]{32}$/);
    expect(deriveReplayEventId('s1', 2, '{"a":1}')).not.toBe(id1);
    expect(deriveReplayEventId('s2', 1, '{"a":1}')).not.toBe(id1);
    expect(deriveReplayEventId('s1', 1, '{"a":2}')).not.toBe(id1);

    const events: ReplayEvent[] = [{ update: { sessionUpdate: 'plan', entries: [] } }];
    expect(replaySnapshotDigest(events)).toBe(replaySnapshotDigest(events));
    expect(replaySnapshotDigest([...events, { update: { sessionUpdate: 'plan', entries: [] } }])).not.toBe(
      replaySnapshotDigest(events)
    );
  });

  it('feeds collected frames into SessionReplayImporter with idempotent refresh', async () => {
    const collector = new ReplayCollector({ sessionId: 'mock-session-1' });
    collector.pushUpdate({ sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: '你好' } });
    collector.pushUpdate({ sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: '你好！' } });
    collector.pushUpdate({ sessionUpdate: 'agent_message_chunk', messageId: 'a1', content: { type: 'text', text: '你好！' } });
    collector.pushUpdate({ sessionUpdate: 'usage_update', used: 10, size: 100 });
    collector.pushUpdate({ sessionUpdate: 'future_vendor_update', foo: 1 });

    const store = createTempStore();
    stores.push(store);
    const importer = new SessionReplayImporter({ dbPath: store.dbPath });
    importers.push(importer);

    const first = await importer.importReplay({
      session: { sessionId: 'mock-session-1', cwd: '/work', title: 'Mock Session' },
      events: collector
    });
    expect(first).toMatchObject({
      status: 'imported',
      storedCount: 4,
      duplicateCount: 0,
      unknownCount: 1,
      truncated: false,
      replacedPrevious: false
    });
    expect(first.replayHash).toMatch(/^[0-9a-f]{64}$/);

    const second = await importer.importReplay({
      session: { sessionId: 'mock-session-1', cwd: '/work', title: 'Mock Session' },
      events: collector
    });
    expect(second).toMatchObject({
      status: 'idempotent',
      replayHash: first.replayHash,
      replacedPrevious: false
    });
    const rows = importer.getSessionEvents('mock-session-1');
    expect(rows).toHaveLength(4);
    expect(rows[3]?.kind).toBe('unknown');
    expect(rows[3]?.raw).toMatchObject({ update: { sessionUpdate: 'future_vendor_update', foo: 1 } });
  });

  it('rejects malformed frames with ImportError', () => {
    expect(() => new ReplayCollector({ sessionId: 's1' }).push({})).toThrowError(ImportError);
  });
});
