import { asc, eq } from 'drizzle-orm';
import {
  AppError,
  type PermissionOption,
  type PermissionRequestProjection,
  type SessionUsageProjection,
  type TranscriptItemKind,
  type TranscriptItemProjection
} from '@cotast/core';
import { requireDb, type AppDatabase } from '../database';
import { permissionRequests, sessionUsage, sessions, transcriptItems } from '../schema';
import { buildImportedSessionProjection, readReplayEventPrefix } from '../session-import-projection';
import { listSessionEvents } from './session-events';

export interface SessionProjectionSnapshot {
  transcriptItems: TranscriptItemProjection[];
  permissionRequests: PermissionRequestProjection[];
  sessionUsage: SessionUsageProjection | null;
}

export interface SessionProjectionRebuildResult {
  sessionId: string;
  events: number;
  transcriptItems: number;
  permissionRequests: number;
  sessionUsage: boolean;
  skippedEvents: number;
}

export interface RebuildAllProjectionsResult {
  sessions: number;
  events: number;
  transcriptItems: number;
  permissionRequests: number;
  sessionUsage: number;
  skippedEvents: number;
}

export interface RebuildProjectionsOptions {
  now?: () => Date;
}

export function rebuildSessionProjections(
  appDb: AppDatabase,
  sessionId: string,
  options: RebuildProjectionsOptions = {}
): SessionProjectionRebuildResult {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const session = db
    .select({ id: sessions.id, importStateJson: sessions.importStateJson })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .get();
  if (!session) {
    throw new AppError('NOT_FOUND', '会话不存在');
  }
  const events = listSessionEvents(appDb, sessionId);
  const state = buildImportedSessionProjection(sessionId, events, readReplayEventPrefix(session.importStateJson));
  const now = options.now ?? ((): Date => new Date());

  db.transaction((txDb) => {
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

    if (state.sessionInfo && state.sessionInfo.title !== null) {
      txDb
        .update(sessions)
        .set({ title: state.sessionInfo.title, updatedAt: state.sessionInfo.updatedAt ?? now().toISOString() })
        .where(eq(sessions.id, sessionId))
        .run();
    }
  });

  return {
    sessionId,
    events: events.length,
    transcriptItems: state.transcriptItems.length,
    permissionRequests: state.permissionRequests.length,
    sessionUsage: state.sessionUsage !== null,
    skippedEvents: state.skippedEvents
  };
}

export function rebuildAllProjections(
  appDb: AppDatabase,
  options: RebuildProjectionsOptions = {}
): RebuildAllProjectionsResult {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const sessionRows = db
    .select({ id: sessions.id })
    .from(sessions)
    .orderBy(asc(sessions.createdAt), asc(sessions.id))
    .all();
  const total: RebuildAllProjectionsResult = {
    sessions: 0,
    events: 0,
    transcriptItems: 0,
    permissionRequests: 0,
    sessionUsage: 0,
    skippedEvents: 0
  };
  for (const row of sessionRows) {
    const result = rebuildSessionProjections(appDb, row.id, options);
    total.sessions += 1;
    total.events += result.events;
    total.transcriptItems += result.transcriptItems;
    total.permissionRequests += result.permissionRequests;
    total.sessionUsage += result.sessionUsage ? 1 : 0;
    total.skippedEvents += result.skippedEvents;
  }
  return total;
}

export function getSessionProjections(appDb: AppDatabase, sessionId: string): SessionProjectionSnapshot {
  const db = requireDb(appDb);
  const transcriptRows = db
    .select()
    .from(transcriptItems)
    .where(eq(transcriptItems.sessionId, sessionId))
    .orderBy(asc(transcriptItems.seq), asc(transcriptItems.id))
    .all();
  const permissionRows = db
    .select()
    .from(permissionRequests)
    .where(eq(permissionRequests.sessionId, sessionId))
    .orderBy(asc(permissionRequests.requestedSeq), asc(permissionRequests.id))
    .all();
  const usageRow = db.select().from(sessionUsage).where(eq(sessionUsage.sessionId, sessionId)).get();

  return {
    transcriptItems: transcriptRows.map((row) => ({
      id: row.id,
      sessionId: row.sessionId,
      seq: row.seq,
      kind: row.kind as TranscriptItemKind,
      refId: row.refId,
      text: row.text,
      data: row.dataJson,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt
    })),
    permissionRequests: permissionRows.map((row) => ({
      id: row.id,
      sessionId: row.sessionId,
      requestId: row.requestId,
      title: row.title,
      toolCallId: row.toolCallId,
      status: row.status,
      options: row.optionsJson as PermissionOption[],
      rawInput: row.rawInputJson,
      requestedSeq: row.requestedSeq,
      resolvedSeq: row.resolvedSeq,
      requestedAt: row.requestedAt,
      resolvedAt: row.resolvedAt
    })),
    sessionUsage: usageRow
      ? {
          sessionId: usageRow.sessionId,
          contextUsed: usageRow.contextUsed,
          contextSize: usageRow.contextSize,
          costAmount: usageRow.costAmount,
          costCurrency: usageRow.costCurrency,
          model: usageRow.model,
          lastTurn: usageRow.lastTurnJson,
          updatedSeq: usageRow.updatedSeq,
          updatedAt: usageRow.updatedAt
        }
      : null
  };
}
