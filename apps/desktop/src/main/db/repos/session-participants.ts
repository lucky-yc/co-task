import { and, asc, eq } from 'drizzle-orm';
import { requireDb, type AppDatabase } from '../database';
import { sessionParticipants } from '../schema';

export type SessionParticipantRecord = typeof sessionParticipants.$inferSelect;

export function listSessionParticipants(
  appDb: AppDatabase,
  sessionId: string
): SessionParticipantRecord[] {
  return requireDb(appDb)
    .select()
    .from(sessionParticipants)
    .where(eq(sessionParticipants.sessionId, sessionId))
    .orderBy(asc(sessionParticipants.createdAt), asc(sessionParticipants.agentId))
    .all();
}

export function getSessionParticipant(
  appDb: AppDatabase,
  sessionId: string,
  agentId: string
): SessionParticipantRecord | null {
  const row = requireDb(appDb)
    .select()
    .from(sessionParticipants)
    .where(
      and(
        eq(sessionParticipants.sessionId, sessionId),
        eq(sessionParticipants.agentId, agentId)
      )
    )
    .get();
  return row ?? null;
}

export function saveSessionParticipant(
  appDb: AppDatabase,
  sessionId: string,
  agentId: string,
  acpSessionId: string | null,
  now: Date = new Date()
): SessionParticipantRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const isoTimestamp = now.toISOString();
  const existing = getSessionParticipant(appDb, sessionId, agentId);
  if (existing) {
    const next: SessionParticipantRecord = {
      ...existing,
      acpSessionId: acpSessionId ?? existing.acpSessionId,
      updatedAt: isoTimestamp
    };
    db.update(sessionParticipants)
      .set({ acpSessionId: next.acpSessionId, updatedAt: next.updatedAt })
      .where(
        and(
          eq(sessionParticipants.sessionId, sessionId),
          eq(sessionParticipants.agentId, agentId)
        )
      )
      .run();
    return next;
  }
  const record: SessionParticipantRecord = {
    sessionId,
    agentId,
    acpSessionId,
    createdAt: isoTimestamp,
    updatedAt: isoTimestamp
  };
  db.insert(sessionParticipants).values(record).run();
  return record;
}
