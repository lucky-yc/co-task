import { asc, eq, sql } from 'drizzle-orm';
import {
  AppError,
  SESSION_EVENT_SCHEMA_VERSION,
  parseSessionEventInput,
  uuidv7,
  type SessionEventEnvelope,
  type SessionEventInput,
  type SessionEventOrigin,
  type SessionProjectionState
} from '@cotask/core';
import { requireDb, type AppDatabase } from '../../db/database';
import {
  permissionRequests,
  sessionEvents,
  sessionImportRuns,
  sessionUsage,
  sessions,
  transcriptItems
} from '../../db/schema';
import { buildImportedSessionProjection } from '../../db/session-import-projection';

export interface ReplayCommitEvent extends Omit<SessionEventInput, 'eventId' | 'createdAt' | 'origin'> {
  origin: 'acp_replay';
  eventId: string;
  createdAt: string;
}

export interface CommitReplayImportInput {
  workspaceId: string;
  projectId: string | null;
  agentId: string;
  acpSessionId: string;
  title: string;
  cwd: string;
  sourceUpdatedAt: string | null;
  resumeMode: string;
  snapshotDigest: string;
  replayEventPrefix: string;
  events: readonly ReplayCommitEvent[];
  replayMeta: Record<string, unknown>;
  runId: string;
  truncated: boolean;
  replayedEvents: number;
  summary: string | null;
  now?: Date;
}

export interface CommitReplayImportResult {
  status: 'imported' | 'idempotent' | 'truncated_imported';
  sessionId: string;
  localSessionId: string;
  created: boolean;
  storedEvents: number;
  transcriptItems: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function writeProjection(
  txDb: Parameters<Parameters<ReturnType<typeof requireDb>['transaction']>[0]>[0],
  sessionId: string,
  state: SessionProjectionState
): void {
  txDb.delete(transcriptItems).where(eq(transcriptItems.sessionId, sessionId)).run();
  txDb.delete(permissionRequests).where(eq(permissionRequests.sessionId, sessionId)).run();
  txDb.delete(sessionUsage).where(eq(sessionUsage.sessionId, sessionId)).run();

  if (state.transcriptItems.length > 0) {
    txDb
      .insert(transcriptItems)
      .values(
        state.transcriptItems.map((item) => ({
          id: item.id,
          sessionId: item.sessionId,
          seq: item.seq,
          kind: item.kind,
          refId: item.refId,
          text: item.text,
          dataJson: item.data,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt
        }))
      )
      .run();
  }
  if (state.permissionRequests.length > 0) {
    txDb
      .insert(permissionRequests)
      .values(
        state.permissionRequests.map((request) => ({
          id: request.id,
          sessionId: request.sessionId,
          requestId: request.requestId,
          title: request.title,
          toolCallId: request.toolCallId,
          status: request.status,
          optionsJson: request.options,
          rawInputJson: request.rawInput ?? null,
          requestedSeq: request.requestedSeq,
          resolvedSeq: request.resolvedSeq,
          requestedAt: request.requestedAt,
          resolvedAt: request.resolvedAt
        }))
      )
      .run();
  }
  if (state.sessionUsage) {
    txDb
      .insert(sessionUsage)
      .values({
        sessionId: state.sessionUsage.sessionId,
        contextUsed: state.sessionUsage.contextUsed,
        contextSize: state.sessionUsage.contextSize,
        costAmount: state.sessionUsage.costAmount,
        costCurrency: state.sessionUsage.costCurrency,
        model: state.sessionUsage.model,
        lastTurnJson: state.sessionUsage.lastTurn,
        updatedSeq: state.sessionUsage.updatedSeq,
        updatedAt: state.sessionUsage.updatedAt
      })
      .run();
  }
}

function rowToEnvelope(row: typeof sessionEvents.$inferSelect): SessionEventEnvelope {
  return {
    sessionId: row.sessionId,
    seq: row.seq,
    eventId: row.eventId,
    origin: row.origin as SessionEventOrigin,
    type: row.type,
    payload: row.payloadJson,
    schemaVersion: row.schemaVersion,
    createdAt: row.createdAt
  };
}

/**
 * Commits a collected replay snapshot and rebuilds the local transcript
 * projection inside a single SQLite transaction. Older replay generations stay
 * in `session_events` (append-only); the projection only reads the latest
 * `replayEventPrefix` plus local / live increments. Re-importing an identical
 * snapshot is idempotent and leaves events and transcript untouched.
 */
export function commitReplayImport(
  appDb: AppDatabase,
  input: CommitReplayImportInput
): CommitReplayImportResult {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const nowDate = input.now ?? new Date();
  const nowIso = nowDate.toISOString();

  const parsedEvents = input.events.map((event) => {
    if (event.origin !== 'acp_replay' || event.eventId.length === 0 || event.createdAt.length === 0) {
      throw new AppError('VALIDATION_FAILED', '回放事件缺少必要字段');
    }
    const parsed = parseSessionEventInput(event);
    return { ...parsed, eventId: event.eventId, createdAt: event.createdAt };
  });

  return db.transaction((txDb) => {
    const existing = txDb
      .select()
      .from(sessions)
      .where(
        sql`${sessions.workspaceId} = ${input.workspaceId} and ${sessions.agentId} = ${input.agentId} and ${sessions.acpSessionId} = ${input.acpSessionId} and ${sessions.origin} = 'acp_imported'`
      )
      .get();

    const previousState = existing && isRecord(existing.importStateJson) ? existing.importStateJson : {};
    const previousDigest =
      typeof previousState['snapshotDigest'] === 'string' ? previousState['snapshotDigest'] : null;

    if (existing && previousDigest === input.snapshotDigest) {
      const existingTranscriptCount = txDb
        .select({ id: transcriptItems.id })
        .from(transcriptItems)
        .where(eq(transcriptItems.sessionId, existing.id))
        .all().length;
      txDb
        .update(sessions)
        .set({ lastReplayAt: nowIso })
        .where(eq(sessions.id, existing.id))
        .run();
      txDb
        .update(sessionImportRuns)
        .set({
          sessionId: existing.id,
          status: 'idempotent',
          finishedAt: nowIso,
          replayedEvents: input.replayedEvents,
          storedItems: 0,
          truncated: input.truncated,
          errorJson: null,
          detailsJson: {
            idempotent: true,
            snapshotDigest: input.snapshotDigest,
            transcriptItems: existingTranscriptCount
          }
        })
        .where(eq(sessionImportRuns.id, input.runId))
        .run();
      return {
        status: 'idempotent',
        sessionId: input.acpSessionId,
        localSessionId: existing.id,
        created: false,
        storedEvents: 0,
        transcriptItems: existingTranscriptCount
      };
    }

    let localSessionId: string;
    let created = false;
    if (existing) {
      localSessionId = existing.id;
    } else {
      created = true;
      localSessionId = uuidv7(nowDate.getTime());
      txDb
        .insert(sessions)
        .values({
          id: localSessionId,
          workspaceId: input.workspaceId,
          projectId: input.projectId,
          agentId: input.agentId,
          taskId: null,
          title: input.title,
          cwd: input.cwd,
          acpSessionId: input.acpSessionId,
          origin: 'acp_imported',
          resumeMode: input.resumeMode,
          importStateJson: {
            ...input.replayMeta,
            version: 1,
            snapshotDigest: input.snapshotDigest,
            replayEventPrefix: input.replayEventPrefix
          },
          status: 'closed',
          permissionMode: null,
          modelModeJson: null,
          sourceUpdatedAt: input.sourceUpdatedAt,
          lastImportedAt: nowIso,
          lastReplayAt: nowIso,
          summary: input.summary,
          createdAt: nowIso,
          updatedAt: nowIso
        })
        .run();
    }

    const maxRow = txDb
      .select({ maxSeq: sql<number | null>`max(${sessionEvents.seq})` })
      .from(sessionEvents)
      .where(eq(sessionEvents.sessionId, localSessionId))
      .get();
    let nextSeq = (maxRow?.maxSeq ?? 0) + 1;
    let insertedCount = 0;
    for (const event of parsedEvents) {
      const collision = txDb
        .select({ sessionId: sessionEvents.sessionId })
        .from(sessionEvents)
        .where(eq(sessionEvents.eventId, event.eventId))
        .get();
      if (collision) {
        if (collision.sessionId !== localSessionId) {
          throw new AppError('CONFLICT', '事件 ID 已被其他会话占用');
        }
        continue;
      }
      txDb
        .insert(sessionEvents)
        .values({
          sessionId: localSessionId,
          seq: nextSeq,
          eventId: event.eventId,
          origin: event.origin,
          type: event.type,
          payloadJson: event.payload,
          schemaVersion: SESSION_EVENT_SCHEMA_VERSION,
          createdAt: event.createdAt
        })
        .run();
      nextSeq += 1;
      insertedCount += 1;
    }

    const envelopes = txDb
      .select()
      .from(sessionEvents)
      .where(eq(sessionEvents.sessionId, localSessionId))
      .orderBy(asc(sessionEvents.seq))
      .all()
      .map(rowToEnvelope);
    const projection = buildImportedSessionProjection(
      localSessionId,
      envelopes,
      input.replayEventPrefix
    );
    writeProjection(txDb, localSessionId, projection);

    const importState: Record<string, unknown> = {
      ...input.replayMeta,
      version: 1,
      snapshotDigest: input.snapshotDigest,
      replayEventPrefix: input.replayEventPrefix,
      transcriptItems: projection.transcriptItems.length
    };
    const infoTitle = projection.sessionInfo?.title;
    const title =
      typeof infoTitle === 'string' && infoTitle.trim().length > 0 ? infoTitle.trim() : input.title;
    const infoUpdatedAt = projection.sessionInfo?.updatedAt;
    const sourceUpdatedAt =
      typeof infoUpdatedAt === 'string' && infoUpdatedAt.trim().length > 0
        ? infoUpdatedAt.trim()
        : input.sourceUpdatedAt;
    txDb
      .update(sessions)
      .set({
        title,
        cwd: input.cwd,
        resumeMode: input.resumeMode,
        importStateJson: importState,
        sourceUpdatedAt,
        lastImportedAt: nowIso,
        lastReplayAt: nowIso,
        summary: input.summary,
        updatedAt: nowIso
      })
      .where(eq(sessions.id, localSessionId))
      .run();

    txDb
      .update(sessionImportRuns)
      .set({
        sessionId: localSessionId,
        status: input.truncated ? 'truncated_imported' : 'imported',
        finishedAt: nowIso,
        replayedEvents: input.replayedEvents,
        storedItems: insertedCount,
        truncated: input.truncated,
        errorJson: null,
        detailsJson: {
          idempotent: false,
          snapshotDigest: input.snapshotDigest,
          storedEvents: insertedCount,
          transcriptItems: projection.transcriptItems.length
        }
      })
      .where(eq(sessionImportRuns.id, input.runId))
      .run();

    return {
      status: input.truncated ? 'truncated_imported' : 'imported',
      sessionId: input.acpSessionId,
      localSessionId,
      created,
      storedEvents: insertedCount,
      transcriptItems: projection.transcriptItems.length
    };
  });
}
