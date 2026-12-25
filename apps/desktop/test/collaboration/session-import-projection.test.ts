import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type SessionEventEnvelope,
  type SessionEventOrigin,
  type SessionEventType
} from '@cotast/core';
import { openAppDatabase, requireDb, type AppDatabase } from '../../src/main/db/database';
import { ensureCollaborationSeed } from '../../src/main/db/seed';
import { createSessionImportRunRecord } from '../../src/main/db/repos/session-imports';
import { createSession, getSession } from '../../src/main/db/repos/sessions';
import {
  sessionEvents,
  sessionImportRuns,
  sessionUsage,
  transcriptItems
} from '../../src/main/db/schema';
import {
  buildImportedSessionProjection,
  LOCAL_CONFLICT_PREFIX,
  LOCAL_SOURCE_LABEL,
  VENDOR_SOURCE_LABEL
} from '../../src/main/db/session-import-projection';
import {
  commitReplayImport,
  type CommitReplayImportInput,
  type ReplayCommitEvent
} from '../../src/main/services/collaboration/import-commit';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const createdAt = '2026-12-25T08:00:00.000Z';

function envelope(input: {
  sessionId?: string;
  seq: number;
  eventId: string;
  origin?: SessionEventOrigin;
  type: SessionEventType;
  payload: unknown;
}): SessionEventEnvelope {
  return {
    sessionId: input.sessionId ?? 'sess-1',
    seq: input.seq,
    eventId: input.eventId,
    origin: input.origin ?? 'acp_replay',
    type: input.type,
    payload: input.payload,
    schemaVersion: 1,
    createdAt
  };
}

function projectionEvent(input: {
  prefix: string;
  index: number;
  type: SessionEventType;
  payload: unknown;
  origin?: SessionEventOrigin;
  seq: number;
}): SessionEventEnvelope {
  return envelope({
    seq: input.seq,
    eventId: `${input.prefix}${input.index}_0`,
    origin: input.origin ?? 'acp_replay',
    type: input.type,
    payload: input.payload
  });
}

function findItem(
  projection: ReturnType<typeof buildImportedSessionProjection>,
  kind: string,
  predicate: (refId: string) => boolean
): ReturnType<typeof buildImportedSessionProjection>['transcriptItems'][number] {
  const item = projection.transcriptItems.find(
    (candidate) => candidate.kind === kind && predicate(candidate.refId)
  );
  if (!item) {
    throw new Error(`Missing transcript item ${kind}`);
  }
  return item;
}

describe('buildImportedSessionProjection', () => {
  const oldPrefix = 'replay:old0000000000000000000000000000:';
  const newPrefix = 'replay:new0000000000000000000000000000:';

  it('scopes to the latest replay generation and keeps absorbed or local increments', () => {
    const events: SessionEventEnvelope[] = [
      projectionEvent({
        seq: 1,
        prefix: oldPrefix,
        index: 0,
        type: 'message.delta',
        payload: { role: 'agent', messageId: 'm-old', delta: '旧代内容' }
      }),
      projectionEvent({
        seq: 2,
        prefix: newPrefix,
        index: 0,
        type: 'message.delta',
        payload: { role: 'user', messageId: 'm-u', delta: '问题' }
      }),
      projectionEvent({
        seq: 3,
        prefix: newPrefix,
        index: 1,
        type: 'message.delta',
        payload: { role: 'agent', messageId: 'm-a', delta: '回答' }
      }),
      projectionEvent({
        seq: 4,
        prefix: newPrefix,
        index: 2,
        type: 'tool_call.upsert',
        payload: {
          toolCallId: 't-1',
          title: '读文件',
          status: 'in_progress',
          rawInput: { path: 'a.txt' }
        }
      }),
      projectionEvent({
        seq: 5,
        prefix: newPrefix,
        index: 3,
        type: 'tool_call.upsert',
        payload: { toolCallId: 't-1', status: 'completed' }
      }),
      projectionEvent({
        seq: 6,
        prefix: newPrefix,
        index: 4,
        type: 'plan.updated',
        payload: { entries: [{ content: '步骤', status: 'completed' }] }
      }),
      projectionEvent({
        seq: 7,
        prefix: newPrefix,
        index: 5,
        type: 'session.unknown_update',
        payload: { sessionUpdate: 'future_x', raw: { x: 1 } }
      }),
      envelope({
        seq: 8,
        eventId: 'local-absorbed-msg',
        origin: 'acp_live',
        type: 'message.delta',
        payload: { role: 'agent', messageId: 'm-a', delta: '回答' }
      }),
      envelope({
        seq: 9,
        eventId: 'local-absorbed-user',
        origin: 'acp_live',
        type: 'message.completed',
        payload: { role: 'user', messageId: 'm-u', text: '问题' }
      }),
      envelope({
        seq: 10,
        eventId: 'local-msg',
        origin: 'acp_live',
        type: 'message.delta',
        payload: { role: 'agent', messageId: 'm-local', delta: '本地补充' }
      }),
      envelope({
        seq: 11,
        eventId: 'local-tool',
        origin: 'acp_live',
        type: 'tool_call.upsert',
        payload: { toolCallId: 't-local', title: '本地工具', rawInput: { path: 'b.txt' } }
      }),
      envelope({
        seq: 12,
        eventId: 'local-unknown',
        origin: 'acp_live',
        type: 'session.unknown_update',
        payload: { sessionUpdate: 'local_future', raw: { y: 2 } }
      })
    ];

    const projection = buildImportedSessionProjection('sess-1', events, newPrefix);
    expect(projection.transcriptItems.some((item) => item.refId === 'm-old')).toBe(false);
    expect(
      projection.transcriptItems.filter((item) => item.refId === 'm-a')
    ).toHaveLength(1);
    expect(
      projection.transcriptItems.filter((item) => item.refId === 'm-u')
    ).toHaveLength(1);
    expect(projection.transcriptItems.map((item) => item.kind).sort()).toEqual(
      [
        'agent_message',
        'agent_message',
        'plan',
        'tool_call',
        'tool_call',
        'unsupported_update',
        'unsupported_update',
        'user_message'
      ].sort()
    );

    const vendorItems = projection.transcriptItems.filter(
      (item) => item.data['provenance'] === 'vendor'
    );
    const localItems = projection.transcriptItems.filter(
      (item) => item.data['provenance'] === 'local'
    );
    expect(vendorItems).toHaveLength(5);
    expect(localItems).toHaveLength(3);
    expect(
      vendorItems.every(
        (item) => item.data['sourceLabel'] === VENDOR_SOURCE_LABEL && item.data['untrusted'] === true
      )
    ).toBe(true);
    expect(
      localItems.every(
        (item) =>
          item.data['sourceLabel'] === LOCAL_SOURCE_LABEL && item.data['untrusted'] === undefined
      )
    ).toBe(true);
    expect(vendorItems.every((item) => item.data['conflict'] === undefined)).toBe(true);
    expect(localItems.every((item) => item.data['conflict'] === undefined)).toBe(true);

    const vendorMaxSeq = Math.max(...vendorItems.map((item) => item.seq));
    const localMinSeq = Math.min(...localItems.map((item) => item.seq));
    expect(localMinSeq).toBeGreaterThan(vendorMaxSeq);

    const userItem = findItem(projection, 'user_message', (refId) => refId === 'm-u');
    expect(userItem.text).toBe('问题');
    expect(userItem.data['untrusted']).toBe(true);

    const agentItem = findItem(projection, 'agent_message', (refId) => refId === 'm-a');
    expect(agentItem.text).toBe('回答');
    expect(agentItem.data['provenance']).toBe('vendor');

    const localMessage = findItem(projection, 'agent_message', (refId) => refId === 'm-local');
    expect(localMessage.text).toBe('本地补充');
    expect(localMessage.data['provenance']).toBe('local');

    const vendorTool = findItem(projection, 'tool_call', (refId) => refId === 't-1');
    expect(vendorTool.text).toBe('读文件');
    expect(vendorTool.data).toMatchObject({
      status: 'completed',
      rawInput: { path: 'a.txt' },
      provenance: 'vendor',
      untrusted: true
    });
    const localTool = findItem(projection, 'tool_call', (refId) => refId === 't-local');
    expect(localTool.text).toBe('本地工具');
    expect(localTool.data['provenance']).toBe('local');
    expect(localTool.data['untrusted']).toBeUndefined();

    const vendorPlan = findItem(projection, 'plan', (refId) => refId === 'plan');
    expect(vendorPlan.text).toBe('步骤');
    expect(vendorPlan.data['provenance']).toBe('vendor');
    expect(vendorPlan.data['untrusted']).toBe(true);

    const vendorUnknown = findItem(projection, 'unsupported_update', (refId) =>
      refId.includes(`${newPrefix}5_0`)
    );
    expect(vendorUnknown.data['provenance']).toBe('vendor');
    expect(vendorUnknown.data['untrusted']).toBe(true);
    expect(vendorUnknown.data).toMatchObject({
      sessionUpdate: 'future_x',
      rawPayload: { x: 1 }
    });
    const localUnknown = findItem(projection, 'unsupported_update', (refId) =>
      refId.includes('local-unknown')
    );
    expect(localUnknown.data['provenance']).toBe('local');
    expect(localUnknown.data['untrusted']).toBeUndefined();
  });

  it('keeps both sides of same-id conflicts with provenance labels', () => {
    const prefix = 'replay:conflict0000000000000000000:';
    const events: SessionEventEnvelope[] = [
      projectionEvent({
        seq: 1,
        prefix,
        index: 0,
        type: 'message.delta',
        payload: { role: 'agent', messageId: 'm-c', delta: '厂商版本' }
      }),
      projectionEvent({
        seq: 2,
        prefix,
        index: 1,
        type: 'tool_call.upsert',
        payload: { toolCallId: 't-c', title: '厂商工具', rawInput: { a: 1 } }
      }),
      envelope({
        seq: 3,
        eventId: 'local-message-conflict',
        origin: 'acp_live',
        type: 'message.delta',
        payload: { role: 'agent', messageId: 'm-c', delta: '本地版本' }
      }),
      envelope({
        seq: 4,
        eventId: 'local-tool-conflict',
        origin: 'acp_live',
        type: 'tool_call.upsert',
        payload: { toolCallId: 't-c', title: '本地工具', rawInput: { a: 2 } }
      })
    ];

    const projection = buildImportedSessionProjection('sess-1', events, prefix);
    const vendorMessage = findItem(projection, 'agent_message', (refId) => refId === 'm-c');
    const localMessage = findItem(
      projection,
      'agent_message',
      (refId) => refId === `${LOCAL_CONFLICT_PREFIX}m-c`
    );
    expect(vendorMessage.text).toBe('厂商版本');
    expect(vendorMessage.data).toMatchObject({
      provenance: 'vendor',
      sourceLabel: VENDOR_SOURCE_LABEL,
      untrusted: true,
      conflict: true
    });
    expect(localMessage.text).toBe('本地版本');
    expect(localMessage.data).toMatchObject({
      provenance: 'local',
      sourceLabel: LOCAL_SOURCE_LABEL,
      conflict: true
    });
    expect(localMessage.data['untrusted']).toBeUndefined();

    const vendorTool = findItem(projection, 'tool_call', (refId) => refId === 't-c');
    const localTool = findItem(
      projection,
      'tool_call',
      (refId) => refId === `${LOCAL_CONFLICT_PREFIX}t-c`
    );
    expect(vendorTool.text).toBe('厂商工具');
    expect(vendorTool.data).toMatchObject({
      provenance: 'vendor',
      conflict: true,
      rawInput: { a: 1 }
    });
    expect(localTool.text).toBe('本地工具');
    expect(localTool.data).toMatchObject({
      provenance: 'local',
      conflict: true,
      rawInput: { a: 2 }
    });
    expect(localTool.data['untrusted']).toBeUndefined();
  });

  it('labels a local plan as local and falls back to plain reduction without a prefix', () => {
    const prefix = 'replay:plan00000000000000000000000000:';
    const events: SessionEventEnvelope[] = [
      projectionEvent({
        seq: 1,
        prefix,
        index: 0,
        type: 'plan.updated',
        payload: { entries: [{ content: '厂商计划', status: 'pending' }] }
      }),
      envelope({
        seq: 2,
        eventId: 'local-plan',
        origin: 'acp_live',
        type: 'plan.updated',
        payload: { entries: [{ content: '本地计划', status: 'completed' }] }
      })
    ];
    const projection = buildImportedSessionProjection('sess-1', events, prefix);
    const plan = findItem(projection, 'plan', (refId) => refId === 'plan');
    expect(plan.text).toBe('本地计划');
    expect(plan.data).toMatchObject({
      provenance: 'local',
      sourceLabel: LOCAL_SOURCE_LABEL
    });
    expect(plan.data['untrusted']).toBeUndefined();

    const plainEvents: SessionEventEnvelope[] = [
      projectionEvent({
        seq: 1,
        prefix,
        index: 0,
        type: 'message.delta',
        payload: { role: 'agent', messageId: 'm-plain', delta: 'A' }
      }),
      envelope({
        seq: 2,
        eventId: 'local-plain',
        origin: 'acp_live',
        type: 'message.delta',
        payload: { role: 'agent', messageId: 'm-plain', delta: 'B' }
      })
    ];
    const plain = buildImportedSessionProjection('sess-1', plainEvents, null);
    expect(plain.transcriptItems).toHaveLength(1);
    expect(plain.transcriptItems[0]?.text).toBe('AB');
    expect(plain.transcriptItems[0]?.data['provenance']).toBeUndefined();
  });
});

describe('commitReplayImport', () => {
  let tempDir: string;
  let appDb: AppDatabase;
  let workspaceId: string;
  let projectId: string;
  let agentId: string;
  let clockMs: number;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'cotast-import-commit-'));
    appDb = openAppDatabase({ dataDir: path.join(tempDir, 'data'), migrationsFolder });
    clockMs = Date.parse('2026-12-25T09:00:00.000Z');
    const seed = ensureCollaborationSeed(appDb, {
      mockAgent: { id: 'agent_commit', name: 'Agent', command: 'node', args: [] },
      now: new Date(clockMs)
    });
    workspaceId = seed.workspaceId;
    projectId = seed.projectId;
    agentId = seed.mockAgentId ?? 'agent_commit';
  });

  afterEach(() => {
    appDb.close();
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const now = (): Date => new Date(clockMs);

  function replayEvents(
    prefix: string,
    specs: Array<{ type: ReplayCommitEvent['type']; payload: unknown }>
  ): ReplayCommitEvent[] {
    return specs.map((spec, index) => ({
      origin: 'acp_replay',
      type: spec.type,
      payload: spec.payload,
      eventId: `${prefix}${index}_0`,
      createdAt
    }));
  }

  function newRun(sessionId: string | null = null): string {
    const run = createSessionImportRunRecord(
      appDb,
      {
        sessionId,
        agentId,
        acpSessionId: 'vendor-1',
        mode: 'import'
      },
      now()
    );
    return run.id;
  }

  function commitInput(
    runId: string,
    overrides: Partial<CommitReplayImportInput> = {}
  ): CommitReplayImportInput {
    const events = overrides.events ?? [];
    return {
      workspaceId,
      projectId,
      agentId,
      acpSessionId: 'vendor-1',
      title: '默认标题',
      cwd: path.join(tempDir, 'project-a'),
      sourceUpdatedAt: null,
      resumeMode: 'resume',
      snapshotDigest: '1'.repeat(64),
      replayEventPrefix: 'replay:g1:',
      events,
      replayMeta: { marker: 'meta-1' },
      runId,
      truncated: false,
      replayedEvents: events.length,
      summary: '厂商会话副本',
      now: now(),
      ...overrides
    };
  }

  function readEvents(sessionId: string) {
    return requireDb(appDb)
      .select()
      .from(sessionEvents)
      .where(eq(sessionEvents.sessionId, sessionId))
      .orderBy(asc(sessionEvents.seq))
      .all();
  }

  function readItems(sessionId: string) {
    return requireDb(appDb)
      .select()
      .from(transcriptItems)
      .where(eq(transcriptItems.sessionId, sessionId))
      .orderBy(asc(transcriptItems.seq))
      .all();
  }

  function readRun(runId: string) {
    const row = requireDb(appDb)
      .select()
      .from(sessionImportRuns)
      .where(eq(sessionImportRuns.id, runId))
      .get();
    if (!row) throw new Error(`Missing run ${runId}`);
    return row;
  }

  it('creates, stays idempotent and refreshes a replay snapshot atomically', () => {
    const events = replayEvents('replay:g1:', [
      { type: 'message.delta', payload: { role: 'user', messageId: 'u1', delta: '需求' } },
      { type: 'message.delta', payload: { role: 'agent', messageId: 'a1', delta: '旧答复' } },
      {
        type: 'session.info_updated',
        payload: { title: '厂商标题', updatedAt: '2026-12-20T08:00:00.000Z' }
      },
      { type: 'usage.updated', payload: { used: 10, size: 100, cost: { amount: 0.01, currency: 'USD' } } },
      {
        type: 'session.unknown_update',
        payload: { sessionUpdate: 'future_x', raw: { k: 'v' } }
      }
    ]);
    const run1 = newRun();
    const created = commitReplayImport(
      appDb,
      commitInput(run1, {
        title: '传入标题',
        sourceUpdatedAt: '2026-12-01T00:00:00.000Z',
        events
      })
    );
    expect(created).toMatchObject({
      status: 'imported',
      sessionId: 'vendor-1',
      created: true,
      storedEvents: 5,
      transcriptItems: 3
    });
    const localId = created.localSessionId;
    const session = getSession(appDb, localId);
    expect(session).toMatchObject({
      workspaceId,
      projectId,
      agentId,
      acpSessionId: 'vendor-1',
      origin: 'acp_imported',
      title: '厂商标题',
      cwd: path.join(tempDir, 'project-a'),
      resumeMode: 'resume',
      sourceUpdatedAt: '2026-12-20T08:00:00.000Z',
      lastImportedAt: now().toISOString(),
      lastReplayAt: now().toISOString(),
      summary: '厂商会话副本'
    });
    expect(session?.importStateJson).toMatchObject({
      marker: 'meta-1',
      version: 1,
      snapshotDigest: '1'.repeat(64),
      replayEventPrefix: 'replay:g1:',
      transcriptItems: 3
    });
    expect(readEvents(localId)).toHaveLength(5);
    expect(readItems(localId).map((item) => item.kind)).toEqual([
      'user_message',
      'agent_message',
      'unsupported_update'
    ]);
    expect(
      requireDb(appDb).select().from(sessionUsage).where(eq(sessionUsage.sessionId, localId)).get()
    ).toMatchObject({ contextUsed: 10, contextSize: 100, costAmount: 0.01, costCurrency: 'USD' });
    expect(readRun(run1)).toMatchObject({
      sessionId: localId,
      status: 'imported',
      storedItems: 5,
      replayedEvents: 5,
      truncated: false,
      errorJson: null
    });
    expect(readRun(run1).detailsJson).toMatchObject({
      idempotent: false,
      snapshotDigest: '1'.repeat(64),
      storedEvents: 5,
      transcriptItems: 3
    });

    clockMs += 1000;
    const run2 = newRun(localId);
    const idempotent = commitReplayImport(appDb, commitInput(run2, { events }));
    expect(idempotent).toMatchObject({
      status: 'idempotent',
      localSessionId: localId,
      created: false,
      storedEvents: 0,
      transcriptItems: 3
    });
    expect(readEvents(localId)).toHaveLength(5);
    expect(readItems(localId)).toHaveLength(3);
    const sessionAfterIdempotent = getSession(appDb, localId);
    expect(sessionAfterIdempotent?.lastImportedAt).toBe('2026-12-25T09:00:00.000Z');
    expect(sessionAfterIdempotent?.lastReplayAt).toBe('2026-12-25T09:00:01.000Z');
    expect(sessionAfterIdempotent?.updatedAt).toBe('2026-12-25T09:00:00.000Z');
    expect(readRun(run2)).toMatchObject({
      sessionId: localId,
      status: 'idempotent',
      storedItems: 0,
      replayedEvents: 5,
      truncated: false,
      errorJson: null
    });
    expect(readRun(run2).detailsJson).toMatchObject({
      idempotent: true,
      snapshotDigest: '1'.repeat(64),
      transcriptItems: 3
    });

    clockMs += 1000;
    const run3 = newRun(localId);
    const newEvents = replayEvents('replay:g2:', [
      { type: 'message.delta', payload: { role: 'user', messageId: 'u1', delta: '需求' } },
      { type: 'message.delta', payload: { role: 'agent', messageId: 'a1', delta: '新答复' } },
      { type: 'message.delta', payload: { role: 'agent', messageId: 'a2', delta: '附加' } }
    ]);
    const refreshed = commitReplayImport(
      appDb,
      commitInput(run3, {
        events: newEvents,
        title: '新标题',
        cwd: path.join(tempDir, 'project-b'),
        resumeMode: 'load',
        sourceUpdatedAt: '2026-12-22T00:00:00.000Z',
        snapshotDigest: '2'.repeat(64),
        replayEventPrefix: 'replay:g2:',
        replayMeta: { marker: 'meta-2' }
      })
    );
    expect(refreshed).toMatchObject({
      status: 'imported',
      localSessionId: localId,
      created: false,
      storedEvents: 3,
      transcriptItems: 3
    });
    const allEvents = readEvents(localId);
    expect(allEvents).toHaveLength(8);
    expect(allEvents.filter((event) => event.eventId.startsWith('replay:g1:'))).toHaveLength(5);
    expect(allEvents.filter((event) => event.eventId.startsWith('replay:g2:'))).toHaveLength(3);
    const items = readItems(localId);
    expect(items.map((item) => item.text)).toEqual(['需求', '新答复', '附加']);
    expect(items.every((item) => item.dataJson['provenance'] === 'vendor')).toBe(true);
    const refreshedSession = getSession(appDb, localId);
    expect(refreshedSession).toMatchObject({
      title: '新标题',
      cwd: path.join(tempDir, 'project-b'),
      resumeMode: 'load',
      sourceUpdatedAt: '2026-12-22T00:00:00.000Z',
      lastImportedAt: '2026-12-25T09:00:02.000Z'
    });
    expect(refreshedSession?.importStateJson).toMatchObject({
      marker: 'meta-2',
      snapshotDigest: '2'.repeat(64),
      replayEventPrefix: 'replay:g2:',
      transcriptItems: 3
    });
    expect(readRun(run3)).toMatchObject({ status: 'imported', storedItems: 3, replayedEvents: 3 });
  });

  it('rolls back on cross-session event-id collisions and rejects invalid events before writing', () => {
    const run1 = newRun();
    const created = commitReplayImport(
      appDb,
      commitInput(run1, {
        events: replayEvents('replay:g1:', [
          { type: 'message.delta', payload: { role: 'agent', messageId: 'a1', delta: '保留内容' } }
        ])
      })
    );
    const localId = created.localSessionId;
    const otherSession = createSession(appDb, { workspaceId, title: '其他会话' }, now());
    requireDb(appDb)
      .insert(sessionEvents)
      .values({
        sessionId: otherSession.id,
        seq: 1,
        eventId: 'foreign-event',
        origin: 'acp_live',
        type: 'message.delta',
        payloadJson: { role: 'agent', messageId: 'other', delta: 'other' },
        schemaVersion: 1,
        createdAt
      })
      .run();

    const sessionBefore = getSession(appDb, localId);
    const eventsBefore = readEvents(localId);
    const itemsBefore = readItems(localId);
    const sessionsBefore = requireDb(appDb).select().from(sessionEvents).all().length;

    clockMs += 1000;
    const run2 = newRun(localId);
    const collisionEvents: ReplayCommitEvent[] = [
      {
        origin: 'acp_replay',
        type: 'message.delta',
        payload: { role: 'agent', messageId: 'a1', delta: '新内容' },
        eventId: 'replay:g2:0_0',
        createdAt
      },
      {
        origin: 'acp_replay',
        type: 'message.delta',
        payload: { role: 'agent', messageId: 'a2', delta: '冲突事件' },
        eventId: 'foreign-event',
        createdAt
      }
    ];
    expect(() =>
      commitReplayImport(
        appDb,
        commitInput(run2, {
          events: collisionEvents,
          title: '不应生效',
          snapshotDigest: '2'.repeat(64),
          replayEventPrefix: 'replay:g2:'
        })
      )
    ).toThrowError(expect.objectContaining({ code: 'CONFLICT' }));
    expect(getSession(appDb, localId)).toEqual(sessionBefore);
    expect(readEvents(localId)).toEqual(eventsBefore);
    expect(readItems(localId)).toEqual(itemsBefore);
    expect(requireDb(appDb).select().from(sessionEvents).all().length).toBe(sessionsBefore);
    expect(readRun(run2)).toMatchObject({ status: 'running', finishedAt: null, errorJson: null });

    const run3 = newRun(localId);
    expect(() =>
      commitReplayImport(
        appDb,
        commitInput(run3, {
          events: [
            {
              origin: 'acp_replay',
              type: 'message.delta',
              payload: { role: 'agent', messageId: 'broken' },
              eventId: 'replay:g3:0_0',
              createdAt
            } as ReplayCommitEvent
          ],
          snapshotDigest: '3'.repeat(64),
          replayEventPrefix: 'replay:g3:'
        })
      )
    ).toThrowError(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(getSession(appDb, localId)).toEqual(sessionBefore);
    expect(readEvents(localId)).toEqual(eventsBefore);
    expect(readItems(localId)).toEqual(itemsBefore);
    expect(readRun(run3)).toMatchObject({ status: 'running', finishedAt: null, errorJson: null });
  });
});
