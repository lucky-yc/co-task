import { describe, expect, it } from 'vitest';
import { ImportError, normalizeDiscoveredSessions } from '../src/index.js';

const fixedNow = () => Date.UTC(2026, 11, 25, 8, 0, 0);

describe('normalizeDiscoveredSessions', () => {
  it('normalizes fields, dedupes ids, filters invalid entries and sorts newest first', () => {
    const batch = normalizeDiscoveredSessions(
      [
        { sessionId: 's-old', title: '  旧会话  ', cwd: '/work/a', updatedAt: '2026-12-01T10:00:00Z' },
        { sessionId: 's-new', title: '新会话', cwd: '/work/a', updatedAt: '2026-12-03T15:45:00.000Z' },
        { sessionId: 's-old', title: '重复应忽略', cwd: '/work/b', updatedAt: '2026-12-20T00:00:00.000Z' },
        { sessionId: '', title: '空 id' },
        { sessionId: '   ', title: '空白 id' },
        { title: '缺 id' },
        null,
        'bad',
        {
          sessionId: 's-misc',
          title: '   ',
          cwd: '   ',
          updatedAt: 'not-a-date',
          additionalDirectories: ['/extra', '/extra', '', 42, '/more']
        }
      ],
      {
        capability: { list: true, load: true, resume: true },
        importedSessions: new Map([['s-new', '2026-12-24T01:02:03.000Z']]),
        now: fixedNow
      }
    );

    expect(batch.candidates.map((candidate) => candidate.sessionId)).toEqual(['s-new', 's-old', 's-misc']);
    expect(batch.candidates[0]).toEqual({
      sessionId: 's-new',
      title: '新会话',
      cwd: '/work/a',
      updatedAt: '2026-12-03T15:45:00.000Z',
      additionalDirectories: [],
      imported: true,
      importedAt: '2026-12-24T01:02:03.000Z'
    });
    expect(batch.candidates[1]).toMatchObject({ title: '旧会话', imported: false, importedAt: null });
    expect(batch.candidates[2]).toEqual({
      sessionId: 's-misc',
      title: '未命名会话',
      cwd: null,
      updatedAt: null,
      additionalDirectories: ['/extra', '/more'],
      imported: false,
      importedAt: null
    });
    expect(batch.total).toBe(3);
    expect(batch.skippedCount).toBe(6);
    expect(batch.truncated).toBe(false);
    expect(batch.discoveredAt).toBe('2026-12-25T08:00:00.000Z');
    expect(batch.capability).toMatchObject({ state: 'import_resume', canImport: true });
  });

  it('supports imported id arrays and map entries with unknown timestamps', () => {
    const batch = normalizeDiscoveredSessions(
      [
        { sessionId: 'a', title: 'A', cwd: '/w', updatedAt: '2026-12-02T00:00:00Z' },
        { sessionId: 'b', title: 'B', cwd: '/w', updatedAt: '2026-12-02T00:00:00Z' },
        { sessionId: 'c', title: 'C', cwd: '/w', updatedAt: '2026-12-01T00:00:00Z' }
      ],
      { capability: null, importedSessions: ['a', 'c'], now: fixedNow }
    );
    expect(batch.capability.state).toBe('unsupported');
    expect(batch.candidates.map((candidate) => [candidate.sessionId, candidate.imported, candidate.importedAt])).toEqual([
      ['a', true, null],
      ['b', false, null],
      ['c', true, null]
    ]);

    const mapped = normalizeDiscoveredSessions([{ sessionId: 'x', cwd: '/w' }], {
      capability: { list: true },
      importedSessions: new Map([['x', null]]),
      now: fixedNow
    });
    expect(mapped.candidates[0]).toMatchObject({ imported: true, importedAt: null });
  });

  it('applies defensive cwd filtering and maxSessions truncation', () => {
    const raw = Array.from({ length: 5 }, (_, index) => ({
      sessionId: `s${index + 1}`,
      title: `会话 ${index + 1}`,
      cwd: index % 2 === 0 ? '/work/a' : '/work/b',
      updatedAt: `2026-12-0${index + 1}T00:00:00.000Z`
    }));
    const filtered = normalizeDiscoveredSessions(raw, {
      capability: { list: true },
      cwdFilter: '/work/a',
      now: fixedNow
    });
    expect(filtered.candidates.map((candidate) => candidate.sessionId)).toEqual(['s5', 's3', 's1']);
    expect(filtered.total).toBe(3);
    expect(filtered.skippedCount).toBe(2);

    const capped = normalizeDiscoveredSessions(raw, {
      capability: { list: true, resume: true },
      maxSessions: 2,
      now: fixedNow
    });
    expect(capped.capability.state).toBe('resume_only');
    expect(capped.candidates.map((candidate) => candidate.sessionId)).toEqual(['s5', 's4']);
    expect(capped.total).toBe(5);
    expect(capped.truncated).toBe(true);
    expect(capped.skippedCount).toBe(3);

    const zero = normalizeDiscoveredSessions(raw, { capability: null, maxSessions: 0, now: fixedNow });
    expect(zero.candidates).toEqual([]);
    expect(zero.truncated).toBe(true);
  });

  it('accepts a pre-resolved capability summary without recomputing it', () => {
    const capability = {
      state: 'metadata_only' as const,
      label: 'custom-label',
      hint: 'custom',
      support: { list: true, load: false, resume: false, close: false },
      canDiscover: true,
      canImport: false,
      canResume: false,
      canOpenExisting: false,
      manualSessionId: false,
      contextPackAvailable: true as const,
      missing: ['load' as const, 'resume' as const]
    };
    const batch = normalizeDiscoveredSessions([], { capability, now: fixedNow });
    expect(batch.capability).toBe(capability);
  });

  it('rejects non-array input and invalid maxSessions', () => {
    expect(() => normalizeDiscoveredSessions({}, { capability: null })).toThrowError(ImportError);
    try {
      normalizeDiscoveredSessions({}, { capability: null });
    } catch (err) {
      expect((err as ImportError).code).toBe('invalid_input');
    }
    expect(() => normalizeDiscoveredSessions([], { capability: null, maxSessions: -1 })).toThrowError(
      expect.objectContaining({ code: 'invalid_input' })
    );
    expect(() => normalizeDiscoveredSessions([], { capability: null, maxSessions: 1.5 })).toThrowError(
      expect.objectContaining({ code: 'invalid_input' })
    );
  });
});
