import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { SessionEventInput } from '@cotask/core';
import { openAppDatabase, type AppDatabase } from '../../apps/desktop/src/main/db/database';
import { appendSessionEvents } from '../../apps/desktop/src/main/db/repos/session-events';
import { createSession } from '../../apps/desktop/src/main/db/repos/sessions';
import { rebuildSessionProjections } from '../../apps/desktop/src/main/db/repos/projections';
import { ensureDefaultWorkspace } from '../../apps/desktop/src/main/db/repos/workspaces';
import { ensureCollaborationSeed } from '../../apps/desktop/src/main/db/seed';
import { buildReplayEventPrefix } from '../../apps/desktop/src/main/db/session-import-projection';
import { commitReplayImport, type ReplayCommitEvent } from '../../apps/desktop/src/main/services/collaboration/import-commit';

const migrationsFolder = fileURLToPath(new URL('../../apps/desktop/drizzle', import.meta.url));
const BATCH_EVENTS = 10;
const BATCH_TARGET_MS = 10;
const REPLAY_EVENTS = 2_000;
const REPLAY_TARGET_MS = 5_000;
const REBUILD_TARGET_MS = 300;

let tempRoot = '';
let appDb: AppDatabase | null = null;

afterAll(() => {
  appDb?.close();
  appDb = null;
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

function messageEvents(count: number, prefix: string, origin: SessionEventInput['origin']): SessionEventInput[] {
  const events: SessionEventInput[] = [];
  for (let index = 0; index < count; index += 1) {
    events.push({
      origin,
      type: 'message.completed',
      payload: {
        role: index % 2 === 0 ? 'user' : 'agent',
        messageId: `${prefix}_m_${index}`,
        text: `性能基准回放消息 ${index} ${'内容'.repeat(8)}`,
        stopReason: 'end_turn'
      }
    });
  }
  return events;
}

describe('perf: database event batch write and 2,000-event replay projection', () => {
  it('writes a 10-event transaction batch within 10ms median', () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'cotask-perf-db-'));
    const dataDir = path.join(tempRoot, 'data');
    mkdirSync(dataDir, { recursive: true });
    const now = new Date('2026-12-26T10:00:00.000Z');
    appDb = openAppDatabase({ dataDir, migrationsFolder, now: () => now });
    const workspace = ensureDefaultWorkspace(appDb, now);
    const session = createSession(appDb, { workspaceId: workspace.id, title: '单批写入基准' }, now);
    appendSessionEvents(appDb, session.id, messageEvents(BATCH_EVENTS, 'warmup', 'acp_live'), { now: () => now });

    const samples: number[] = [];
    for (let batch = 0; batch < 25; batch += 1) {
      const events = messageEvents(BATCH_EVENTS, `batch_${batch}`, 'acp_live');
      const started = performance.now();
      const appended = appendSessionEvents(appDb, session.id, events, { now: () => now });
      samples.push(performance.now() - started);
      expect(appended).toHaveLength(BATCH_EVENTS);
    }
    const result = median(samples);
    console.log(`[perf] db-single-batch-events: median=${result.toFixed(2)}ms samples=${samples.map((v) => v.toFixed(2)).join(',')}`);
    expect(result).toBeLessThanOrEqual(BATCH_TARGET_MS);
  });

  it('ingests 2,000 replay events in <=5s and rebuilds projections in <=300ms', () => {
    if (!appDb) throw new Error('database not initialized');
    const now = new Date('2026-12-26T10:00:00.000Z');
    const workspace = ensureDefaultWorkspace(appDb, now);
    const session = createSession(
      appDb,
      { workspaceId: workspace.id, title: '回放导入基准', origin: 'acp_imported' },
      now
    );
    const events = messageEvents(REPLAY_EVENTS, 'replay', 'acp_replay');

    const ingestStarted = performance.now();
    const appended = appendSessionEvents(appDb, session.id, events, { now: () => now });
    const ingestMs = performance.now() - ingestStarted;

    const rebuildStarted = performance.now();
    const rebuild = rebuildSessionProjections(appDb, session.id, { now: () => now });
    const rebuildMs = performance.now() - rebuildStarted;

    console.log(
      `[perf] replay-import: events=${appended.length} ingest=${ingestMs.toFixed(2)}ms rebuild=${rebuildMs.toFixed(2)}ms transcriptItems=${rebuild.transcriptItems}`
    );
    expect(appended).toHaveLength(REPLAY_EVENTS);
    expect(rebuild.events).toBe(REPLAY_EVENTS);
    expect(rebuild.transcriptItems).toBe(REPLAY_EVENTS);
    expect(ingestMs).toBeLessThanOrEqual(REPLAY_TARGET_MS);
    expect(rebuildMs).toBeLessThanOrEqual(REBUILD_TARGET_MS);
  });

  it('commits a 2,000-event replay snapshot atomically within 5s', () => {
    if (!appDb) throw new Error('database not initialized');
    const now = new Date('2026-12-26T10:05:00.000Z');
    const seed = ensureCollaborationSeed(appDb, {
      mockAgent: { id: 'agent_perf_replay', name: '回放性能 Agent', command: 'node', args: [] },
      now
    });
    if (!seed.mockAgentId) throw new Error('agent seed failed');
    const snapshotDigest = 'a'.repeat(64);
    const replayEventPrefix = buildReplayEventPrefix({
      workspaceId: seed.workspaceId,
      agentId: seed.mockAgentId,
      acpSessionId: 'perf_acp_replay',
      snapshotDigest
    });
    const events: ReplayCommitEvent[] = messageEvents(REPLAY_EVENTS, 'replay_commit', 'acp_replay').map(
      (event, index) => ({
        origin: 'acp_replay',
        type: event.type,
        payload: event.payload,
        eventId: `${replayEventPrefix}${index}_0`,
        createdAt: new Date(now.getTime() - (REPLAY_EVENTS - index) * 1000).toISOString()
      })
    );
    appDb.sqlite!
      .prepare(
        'INSERT INTO session_import_runs (id, agent_id, acp_session_id, mode, started_at, status, truncated) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run('perf_replay_run', seed.mockAgentId, 'perf_acp_replay', 'replay', now.toISOString(), 'running', 0);

    const started = performance.now();
    const result = commitReplayImport(appDb, {
      workspaceId: seed.workspaceId,
      projectId: seed.projectId,
      agentId: seed.mockAgentId,
      acpSessionId: 'perf_acp_replay',
      title: '回放提交基准',
      cwd: '.',
      sourceUpdatedAt: null,
      resumeMode: 'resume',
      snapshotDigest,
      replayEventPrefix,
      events,
      replayMeta: { replayedEvents: REPLAY_EVENTS, storedEvents: REPLAY_EVENTS },
      runId: 'perf_replay_run',
      truncated: false,
      replayedEvents: REPLAY_EVENTS,
      summary: '厂商会话副本',
      now
    });
    const commitMs = performance.now() - started;

    console.log(
      `[perf] replay-commit: events=${events.length} stored=${result.storedEvents} transcriptItems=${result.transcriptItems} commit=${commitMs.toFixed(2)}ms`
    );
    expect(result.status).toBe('imported');
    expect(result.storedEvents).toBe(REPLAY_EVENTS);
    expect(result.transcriptItems).toBe(REPLAY_EVENTS);
    expect(commitMs).toBeLessThanOrEqual(REPLAY_TARGET_MS);
  });
});
