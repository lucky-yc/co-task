import { asc, eq, sql } from 'drizzle-orm';
import {
  AppError,
  parseSessionEventInput,
  SESSION_EVENT_SCHEMA_VERSION,
  uuidv7,
  type SessionEventEnvelope,
  type SessionEventInput,
  type SessionEventOrigin
} from '@cotast/core';
import { requireDb, type AppDatabase } from '../database';
import { sessionEvents, sessions } from '../schema';

type SessionEventRow = typeof sessionEvents.$inferSelect;

export interface AppendSessionEventsOptions {
  now?: () => Date;
}

function rowToEnvelope(row: SessionEventRow): SessionEventEnvelope {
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

export function appendSessionEvents(
  appDb: AppDatabase,
  sessionId: string,
  inputs: readonly SessionEventInput[],
  options: AppendSessionEventsOptions = {}
): SessionEventEnvelope[] {
  appDb.assertWritable();
  const db = requireDb(appDb);
  if (sessionId.length === 0) {
    throw new AppError('VALIDATION_FAILED', 'sessionId 不能为空');
  }
  const parsedInputs = inputs.map((input) => parseSessionEventInput(input));
  const now = options.now ?? ((): Date => new Date());
  const results: SessionEventEnvelope[] = [];

  db.transaction((txDb) => {
    const session = txDb.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!session) {
      throw new AppError('NOT_FOUND', '会话不存在');
    }
    const maxRow = txDb
      .select({ maxSeq: sql<number | null>`max(${sessionEvents.seq})` })
      .from(sessionEvents)
      .where(eq(sessionEvents.sessionId, sessionId))
      .get();
    let nextSeq = (maxRow?.maxSeq ?? 0) + 1;

    for (const input of parsedInputs) {
      const nowDate = now();
      const eventId = input.eventId ?? uuidv7(nowDate.getTime());
      const existing = txDb.select().from(sessionEvents).where(eq(sessionEvents.eventId, eventId)).get();
      if (existing) {
        if (existing.sessionId !== sessionId) {
          throw new AppError('CONFLICT', '事件 ID 已被其他会话占用');
        }
        results.push(rowToEnvelope(existing));
        continue;
      }
      const record: SessionEventRow = {
        sessionId,
        seq: nextSeq,
        eventId,
        origin: input.origin,
        type: input.type,
        payloadJson: input.payload,
        schemaVersion: SESSION_EVENT_SCHEMA_VERSION,
        createdAt: input.createdAt ?? nowDate.toISOString()
      };
      txDb.insert(sessionEvents).values(record).run();
      nextSeq += 1;
      results.push({
        sessionId,
        seq: record.seq,
        eventId,
        origin: record.origin as SessionEventOrigin,
        type: record.type,
        payload: record.payloadJson,
        schemaVersion: record.schemaVersion,
        createdAt: record.createdAt
      });
    }
  });

  return results;
}

export function listSessionEvents(appDb: AppDatabase, sessionId: string): SessionEventEnvelope[] {
  const db = requireDb(appDb);
  const rows = db
    .select()
    .from(sessionEvents)
    .where(eq(sessionEvents.sessionId, sessionId))
    .orderBy(asc(sessionEvents.seq))
    .all();
  return rows.map(rowToEnvelope);
}
