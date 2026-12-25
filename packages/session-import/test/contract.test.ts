import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCK_TTL_MS,
  IMPORT_CONTRACT_VERSION,
  IMPORT_LIMITS,
  KNOWN_SESSION_UPDATES,
  REPLAY_EVENT_KINDS,
  REPLAY_HASH_PREFIX,
  ImportError,
  normalizeReplayEvent,
  type ImportReplayResult,
  type NormalizedReplayEvent,
  type ReplayStageSummary,
  type StagedReplayEvent
} from '../src/index.js';

describe('session import frozen staging contract v1', () => {
  it('exposes frozen contract constants', () => {
    expect(IMPORT_CONTRACT_VERSION).toBe(1);
    expect(REPLAY_HASH_PREFIX).toBe('cotast:replay:v1\n');
    expect(REPLAY_EVENT_KINDS).toEqual(['known', 'unknown']);
    expect(DEFAULT_LOCK_TTL_MS).toBe(120_000);
    expect(IMPORT_LIMITS).toEqual({ maxEvents: 20_000, maxBytes: 20 * 1024 * 1024 });
    expect(KNOWN_SESSION_UPDATES).toContain('user_message_chunk');
    expect(KNOWN_SESSION_UPDATES).toContain('token_usage');
  });

  it('normalizes events into the stable staging shape and replay hash input', () => {
    const normalized: NormalizedReplayEvent = normalizeReplayEvent({
      eventId: 'evt-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } },
      _meta: { source: 'mock' }
    });
    const expectedRaw =
      '{"_meta":{"source":"mock"},"eventId":"evt-1","update":{"content":{"text":"hello","type":"text"},"sessionUpdate":"agent_message_chunk"}}';
    expect(Object.keys(normalized).sort()).toEqual(['bytes', 'eventId', 'kind', 'rawJson', 'sessionUpdate']);
    expect(normalized).toEqual({
      eventId: 'evt-1',
      kind: 'known',
      sessionUpdate: 'agent_message_chunk',
      rawJson: expectedRaw,
      bytes: Buffer.byteLength(expectedRaw, 'utf8')
    });

    const staged: StagedReplayEvent = { seq: 1, ...normalized };
    expect(staged.seq).toBe(1);

    const summary: ReplayStageSummary = {
      storedCount: 1,
      byteCount: staged.bytes,
      duplicateCount: 0,
      unknownCount: 0,
      droppedCount: 0,
      truncated: false,
      replayHash: createHash('sha256')
        .update(REPLAY_HASH_PREFIX)
        .update(JSON.stringify([1, staged.eventId, staged.rawJson]) + '\n')
        .update('truncated=0\n')
        .update('stored=1\n')
        .digest('hex')
    };
    const result: ImportReplayResult = {
      ...summary,
      sessionId: 's-1',
      status: 'imported',
      replacedPrevious: false,
      runId: 'run-1'
    };
    expect(result.replayHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('classifies unknown updates without dropping payload and rejects invalid events', () => {
    const unknown = normalizeReplayEvent({ update: { sessionUpdate: 'x_future_update', value: 1 } });
    expect(unknown.kind).toBe('unknown');
    expect(unknown.eventId).toBeNull();
    expect(unknown.rawJson).toBe('{"update":{"sessionUpdate":"x_future_update","value":1}}');
    expect(() => normalizeReplayEvent({})).toThrow(ImportError);
    expect(() => normalizeReplayEvent({ update: { sessionUpdate: '' } })).toThrow(ImportError);
  });
});
