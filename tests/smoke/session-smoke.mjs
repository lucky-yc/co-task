import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnAcpAgent } from '../../packages/acp-host/dist/index.js';
import {
  IMPORT_LIMITS,
  ImportError,
  ImportInProgressError,
  SessionReplayImporter
} from '../../packages/session-import/dist/index.js';
import { makeChecker, repoRoot, sleep, writeEvidence } from './lib/common.mjs';

const checker = makeChecker();
const { check } = checker;
const mockAgent = join(repoRoot, 'tests', 'mock-acp-agent', 'src', 'index.js');
const tempDir = mkdtempSync(join(tmpdir(), 'cotast-session-smoke-'));
const dbPath = join(tempDir, 'sessions.sqlite');
const workspace = tempDir;
const startedAt = new Date().toISOString();

async function collectReplayFromMockAgent() {
  const host = await spawnAcpAgent({
    command: process.execPath,
    args: [mockAgent, '--profile', 'full', '--emit-draft-token-usage'],
    cwd: workspace,
    workspaceRoot: workspace,
    requestTimeoutMs: 15000
  });
  try {
    await host.initialize();
    const updates = [];
    host.onUpdate((update) => updates.push(update));
    await host.loadSession({ sessionId: 'mock-session-1', cwd: workspace });
    return updates;
  } finally {
    await host.dispose();
  }
}

async function expectImportError(promise, expectedCode, label) {
  try {
    await promise;
    check(label, false, { rejected: false });
    return null;
  } catch (error) {
    const code = error instanceof ImportError ? error.code : `unexpected:${error?.name ?? typeof error}`;
    check(label, code === expectedCode, { code, message: error instanceof Error ? error.message : String(error) });
    return error;
  }
}

async function* gatedIterable(events, gate) {
  let index = 0;
  for (const event of events) {
    if (index === gate.after) await gate.wait();
    index += 1;
    yield event;
  }
}

function toReplayEvents(updates) {
  return updates.map((update) => {
    const raw = update.raw;
    const eventId = raw?._meta?.mockEventId;
    return {
      ...(typeof eventId === 'string' && eventId.length > 0 ? { eventId } : {}),
      update: raw
    };
  });
}

let importer = null;
try {
  const updates = await collectReplayFromMockAgent();
  const events = toReplayEvents(updates);
  check('replay-events-collected-from-mock-agent', updates.length === 11 && events.length === 11, { updates: updates.length });
  const duplicateEvents = events.filter((e) => e.eventId === 'replay-evt-dup-1');
  check('replay-has-duplicate-event-id', duplicateEvents.length === 2, { count: duplicateEvents.length });

  importer = new SessionReplayImporter({ dbPath });
  check('default-import-limits', IMPORT_LIMITS.maxEvents === 20000 && IMPORT_LIMITS.maxBytes === 20 * 1024 * 1024, IMPORT_LIMITS);

  // 1) first import (new session)
  const session = { sessionId: 'mock-session-1', cwd: workspace, title: 'M0 评审待办梳理' };
  const first = await importer.importReplay({ session, events });
  check(
    'import-fresh-session',
    first.status === 'imported' &&
      first.storedCount === 10 &&
      first.duplicateCount === 1 &&
      first.unknownCount === 1 &&
      first.droppedCount === 0 &&
      first.truncated === false &&
      first.replacedPrevious === false &&
      /^[0-9a-f]{64}$/.test(first.replayHash),
    {
      status: first.status,
      storedCount: first.storedCount,
      duplicateCount: first.duplicateCount,
      unknownCount: first.unknownCount,
      droppedCount: first.droppedCount,
      truncated: first.truncated,
      replacedPrevious: first.replacedPrevious
    }
  );

  const row = importer.getSession('mock-session-1');
  check(
    'stored-session-row',
    row?.title === 'M0 评审待办梳理' &&
      row.cwd === workspace &&
      row.eventCount === 10 &&
      row.duplicateCount === 1 &&
      row.unknownCount === 1 &&
      row.truncated === false &&
      row.replayHash === first.replayHash,
    { eventCount: row?.eventCount, title: row?.title, replayHash: row?.replayHash }
  );
  const stored = importer.getSessionEvents('mock-session-1');
  check(
    'stored-events-order-and-seq',
    stored.length === 10 && stored.every((event, index) => event.seq === index + 1 && event.sessionId === 'mock-session-1'),
    { seqs: stored.map((e) => e.seq) }
  );

  const firstDuplicateText = stored.filter((event) => event.raw?.update?._meta?.mockEventId === 'replay-evt-dup-1');
  check(
    'duplicate-event-id-stored-once-first-kept',
    firstDuplicateText.length === 1 && firstDuplicateText[0].raw.update.sessionUpdate === 'agent_message_chunk',
    { count: firstDuplicateText.length, eventId: firstDuplicateText[0]?.eventId }
  );

  const toolEvents = stored.filter((event) => ['tool_call', 'tool_call_update'].includes(event.raw?.update?.sessionUpdate));
  check(
    'tool-history-preserved',
    toolEvents.length === 2 &&
      toolEvents[0].raw.update.toolCallId === 'replay-tool-1' &&
      toolEvents[0].raw.update.sessionUpdate === 'tool_call' &&
      toolEvents[1].raw.update.toolCallId === 'replay-tool-1' &&
      toolEvents[1].raw.update.rawOutput?.ok === true,
    { toolEvents: toolEvents.map((e) => ({ seq: e.seq, kind: e.raw.update.sessionUpdate, toolCallId: e.raw.update.toolCallId })) }
  );
  const unknownEvent = stored.find((event) => event.raw?.update?.sessionUpdate === 'vendor_future_update');
  check(
    'unknown-update-preserved-raw',
    unknownEvent?.kind === 'unknown' &&
      unknownEvent.raw.update.vendorField === 'preserve-me' &&
      unknownEvent.raw.update.nested?.items?.length === 3,
    { kind: unknownEvent?.kind, sessionUpdate: unknownEvent?.sessionUpdate }
  );
  const draftEvent = stored.find((event) => event.raw?.update?.sessionUpdate === 'token_usage');
  check(
    'draft-token-usage-stored-as-known',
    draftEvent?.kind === 'known' && draftEvent.raw.update.usage?.totalTokens === 150 && draftEvent.raw.update.model === 'mock-model',
    { kind: draftEvent?.kind, usage: draftEvent?.raw?.update?.usage }
  );

  const run1 = importer.getImportRun(first.runId);
  check('first-import-run-recorded', run1?.status === 'imported' && run1.storedCount === 10 && run1.finishedAt !== null, { status: run1?.status });

  // WAL mode on owned dbPath connections
  {
    const probe = new DatabaseSync(dbPath);
    try {
      const mode = probe.prepare('PRAGMA journal_mode').get();
      const journal = String(mode?.journal_mode ?? '').toLowerCase();
      const stageRows = probe.prepare('SELECT COUNT(*) AS count FROM session_events_stage').get();
      const locks = probe.prepare('SELECT COUNT(*) AS count FROM import_locks').get();
      check('sqlite-wal-journal-mode', journal === 'wal', { journalMode: journal });
      check('staging-and-locks-clean-after-import', Number(stageRows?.count) === 0 && Number(locks?.count) === 0, {
        stageRows: stageRows?.count,
        locks: locks?.count
      });
    } finally {
      probe.close();
    }
  }

  // 2) idempotent refresh: identical events (even with different title) -> no-op
  const importedAtBefore = importer.getSession('mock-session-1')?.importedAt;
  await sleep(20);
  const second = await importer.importReplay({
    session: { sessionId: 'mock-session-1', cwd: workspace, title: '标题不应覆盖' },
    events
  });
  const afterIdempotent = importer.getSession('mock-session-1');
  check(
    'idempotent-refresh-no-op',
    second.status === 'idempotent' &&
      second.replacedPrevious === false &&
      second.storedCount === 10 &&
      second.replayHash === first.replayHash &&
      afterIdempotent?.importedAt === importedAtBefore &&
      afterIdempotent?.title === 'M0 评审待办梳理',
    { status: second.status, importedAtUnchanged: afterIdempotent?.importedAt === importedAtBefore, title: afterIdempotent?.title }
  );

  // 3) changed replay -> replaces previous atomically
  const changedEvents = [
    ...events,
    { eventId: 'extra-evt-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '追加事件' } } }
  ];
  const third = await importer.importReplay({
    session: { sessionId: 'mock-session-1', cwd: workspace, title: 'M0 评审待办梳理 v2' },
    events: changedEvents
  });
  const afterReplace = importer.getSession('mock-session-1');
  check(
    'refresh-replaces-previous',
    third.status === 'imported' &&
      third.replacedPrevious === true &&
      third.storedCount === 11 &&
      third.replayHash !== first.replayHash &&
      afterReplace?.eventCount === 11 &&
      afterReplace?.title === 'M0 评审待办梳理 v2' &&
      importer.getSessionEvents('mock-session-1').length === 11,
    { status: third.status, storedCount: third.storedCount, replacedPrevious: third.replacedPrevious, title: afterReplace?.title }
  );

  // 4) failed atomic replace (onBeforeCommit hook throws) keeps previous copy intact
  {
    const failing = new SessionReplayImporter({
      dbPath,
      onBeforeCommit: () => {
        throw new Error('simulated crash before commit');
      }
    });
    try {
      await expectImportError(
        failing.importReplay({
          session: { sessionId: 'mock-session-1', cwd: workspace, title: '失败版本' },
          events: [...changedEvents, { eventId: 'extra-evt-2', update: { sessionUpdate: 'plan', entries: [] } }]
        }),
        'commit_failed',
        'commit-failure-rolls-back-commit_failed'
      );
    } finally {
      failing.close();
    }
    const intact = importer.getSession('mock-session-1');
    const intactEvents = importer.getSessionEvents('mock-session-1');
    const runs = importer.listImportRuns('mock-session-1');
    const failedRun = runs.find((run) => run.status === 'failed');
    const probe = new DatabaseSync(dbPath);
    let stageCount = -1;
    let lockCount = -1;
    try {
      stageCount = Number(probe.prepare('SELECT COUNT(*) AS count FROM session_events_stage').get()?.count ?? -1);
      lockCount = Number(probe.prepare('SELECT COUNT(*) AS count FROM import_locks').get()?.count ?? -1);
    } finally {
      probe.close();
    }
    check(
      'failed-replace-keeps-previous-and-releases-lock',
      intact?.title === 'M0 评审待办梳理 v2' &&
        intact?.eventCount === 11 &&
        intactEvents.length === 11 &&
        failedRun !== undefined &&
        failedRun.storedCount === null &&
        stageCount === 0 &&
        lockCount === 0,
      {
        title: intact?.title,
        eventCount: intact?.eventCount,
        failedRunStatus: failedRun?.status,
        failedRunError: failedRun?.error,
        stageCount,
        lockCount
      }
    );
  }

  // 5) concurrent import on another connection -> ImportInProgressError
  {
    let releaseGate;
    const gatePromise = new Promise((resolve) => {
      releaseGate = resolve;
    });
    const other = new SessionReplayImporter({ dbPath });
    try {
      const pendingImport = importer.importReplay({
        session: { sessionId: 'concurrent-session', cwd: workspace, title: '并发导入' },
        events: gatedIterable(events, {
          after: 1,
          wait: () => gatePromise
        })
      });
      await sleep(300);
      const conflict = await expectImportError(
        other.importReplay({
          session: { sessionId: 'concurrent-session', cwd: workspace, title: '并发导入' },
          events
        }),
        'lock_failed',
        'concurrent-import-lock_failed'
      );
      check('concurrent-import-is-ImportInProgressError', conflict instanceof ImportInProgressError && conflict.sessionId === 'concurrent-session', {
        name: conflict?.name,
        sessionId: conflict?.sessionId
      });
      releaseGate();
      const done = await pendingImport;
      check('concurrent-first-import-completes', done.status === 'imported' && done.storedCount === 10, { status: done.status, storedCount: done.storedCount });
      // after completion, the other connection can import (lock released)
      const retry = await other.importReplay({ session: { sessionId: 'concurrent-session', cwd: workspace, title: '并发导入' }, events });
      check('lock-released-after-completion', retry.status === 'idempotent', { status: retry.status });
    } finally {
      other.close();
    }
  }

  // 6) truncation by maxEvents and maxBytes
  {
    const maxEventsImporter = new SessionReplayImporter({ dbPath, limits: { maxEvents: 4 } });
    try {
      const truncated = await maxEventsImporter.importReplay({
        session: { sessionId: 'truncated-events-session', cwd: workspace, title: '截断事件数' },
        events: events.map((event) => ({ ...event, eventId: undefined }))
      });
      const eventsStoredAfter = maxEventsImporter.getSessionEvents('truncated-events-session');
      check(
        'truncation-max-events',
        truncated.status === 'truncated_imported' &&
          truncated.truncated === true &&
          truncated.storedCount === 4 &&
          truncated.droppedCount === 7 &&
          eventsStoredAfter.length === 4,
        { status: truncated.status, storedCount: truncated.storedCount, droppedCount: truncated.droppedCount, truncated: truncated.truncated }
      );
    } finally {
      maxEventsImporter.close();
    }
    const maxBytesImporter = new SessionReplayImporter({ dbPath, limits: { maxBytes: 700 } });
    try {
      const truncatedBytes = await maxBytesImporter.importReplay({
        session: { sessionId: 'truncated-bytes-session', cwd: workspace, title: '截断字节数' },
        events: events.map((event) => ({ ...event, eventId: undefined }))
      });
      check(
        'truncation-max-bytes',
        truncatedBytes.status === 'truncated_imported' &&
          truncatedBytes.truncated === true &&
          truncatedBytes.byteCount <= 700 &&
          truncatedBytes.storedCount >= 1 &&
          truncatedBytes.storedCount < 11 &&
          truncatedBytes.storedCount + truncatedBytes.droppedCount === 11,
        { status: truncatedBytes.status, storedCount: truncatedBytes.storedCount, droppedCount: truncatedBytes.droppedCount, byteCount: truncatedBytes.byteCount }
      );
    } finally {
      maxBytesImporter.close();
    }
  }

  // 7) invalid event and source failure do not corrupt committed data
  {
    const beforeTitle = importer.getSession('mock-session-1')?.title;
    await expectImportError(
      importer.importReplay({
        session: { sessionId: 'invalid-session', cwd: workspace, title: '非法事件' },
        events: [{ update: { sessionUpdate: 'agent_message_chunk' } }, { update: { sessionUpdate: '' } }]
      }),
      'invalid_event',
      'invalid-event-import-rejected'
    );
    check('invalid-event-not-committed', importer.getSession('invalid-session') === null);
    const failedRun = importer.listImportRuns('invalid-session').find((run) => run.status === 'failed');
    check('invalid-event-run-marked-failed', failedRun !== undefined && failedRun.error !== null, { status: failedRun?.status, error: failedRun?.error });

    // invalid event during refresh of an existing session keeps previous copy
    await expectImportError(
      importer.importReplay({
        session: { sessionId: 'mock-session-1', cwd: workspace, title: '不应覆盖' },
        events: [{ update: { sessionUpdate: 'agent_message_chunk' } }, { update: { sessionUpdate: 42 } }]
      }),
      'invalid_event',
      'invalid-event-refresh-rejected'
    );
    check(
      'invalid-event-refresh-keeps-previous',
      importer.getSession('mock-session-1')?.title === beforeTitle && importer.getSessionEvents('mock-session-1').length === 11,
      { title: importer.getSession('mock-session-1')?.title }
    );

    async function* brokenSource() {
      yield { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'before failure' } } };
      throw new Error('simulated upstream replay failure');
    }
    await expectImportError(
      importer.importReplay({
        session: { sessionId: 'source-failed-session', cwd: workspace, title: '来源失败' },
        events: brokenSource()
      }),
      'source_failed',
      'source-failure-rejected'
    );
    const sourceFailedRun = importer.listImportRuns('source-failed-session').find((run) => run.status === 'failed');
    check(
      'source-failure-not-committed-and-run-failed',
      importer.getSession('source-failed-session') === null && sourceFailedRun !== undefined && sourceFailedRun.error !== null,
      { status: sourceFailedRun?.status, error: sourceFailedRun?.error }
    );

    const probe = new DatabaseSync(dbPath);
    try {
      const stageCount = Number(probe.prepare('SELECT COUNT(*) AS count FROM session_events_stage').get()?.count ?? -1);
      const lockCount = Number(probe.prepare('SELECT COUNT(*) AS count FROM import_locks').get()?.count ?? -1);
      check('failed-runs-clean-staging-and-locks', stageCount === 0 && lockCount === 0, { stageCount, lockCount });
    } finally {
      probe.close();
    }

    // importer still usable after failures
    const recovered = await importer.importReplay({
      session: { sessionId: 'recovered-session', cwd: workspace, title: '失败后可继续导入' },
      events: events.slice(0, 2)
    });
    check('importer-recovers-after-failures', recovered.status === 'imported' && recovered.storedCount === 2, { status: recovered.status, storedCount: recovered.storedCount });
    const sessions = importer.listSessions();
    check('listSessions-returns-committed-sessions', sessions.length >= 5 && sessions.some((s) => s.sessionId === 'mock-session-1'), {
      sessions: sessions.map((s) => s.sessionId)
    });
  }
} catch (error) {
  check('unexpected-error', false, { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined });
} finally {
  if (importer) {
    try {
      importer.close();
      check('importer-close-idempotent', true);
    } catch (error) {
      check('importer-close-idempotent', false, { message: String(error) });
    }
  }
  rmSync(tempDir, { recursive: true, force: true });
}

const evidence = {
  passed: checker.passed,
  startedAt,
  finishedAt: new Date().toISOString(),
  store: 'packages/session-import (node:sqlite DatabaseSync, temp SQLite file, WAL)',
  replaySource: 'tests/mock-acp-agent session/load replay via packages/acp-host normalized updates',
  notes: [
    'M0 store uses node:sqlite; Electron/better-sqlite3 adapter + transcript projection + workspace isolation land in M1/M4',
    'Multi-select UI import action is covered by renderer fixture prototype; this smoke verifies the importer itself'
  ],
  checks: checker.checks
};
const file = writeEvidence('session-smoke.json', evidence);
console.log(`SESSION_SMOKE ${JSON.stringify({ passed: evidence.passed, total: checker.checks.length, failed: checker.failed(), evidence: file })}`);
process.exit(evidence.passed ? 0 : 1);
