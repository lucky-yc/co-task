import { and, desc, eq } from 'drizzle-orm';
import { AppError, uuidv7, type SessionImportRunDto } from '@cotast/core';
import { requireDb, type AppDatabase } from '../database';
import { sessionImportRuns } from '../schema';

export type SessionImportRunRecord = typeof sessionImportRuns.$inferSelect;

export interface CreateSessionImportRunInput {
  sessionId?: string | null;
  agentId?: string | null;
  acpSessionId?: string | null;
  mode: 'discover' | 'import';
}

export interface FinishSessionImportRunPatch {
  status: string;
  finishedAt?: string;
  replayedEvents?: number | null;
  storedItems?: number | null;
  truncated?: boolean;
  errorJson?: Record<string, unknown> | null;
  detailsJson?: Record<string, unknown> | null;
}

export interface ListSessionImportRunsFilter {
  sessionId?: string;
  agentId?: string;
  limit?: number;
}

export function toSessionImportRunDto(record: SessionImportRunRecord): SessionImportRunDto {
  return {
    id: record.id,
    sessionId: record.sessionId,
    agentId: record.agentId,
    acpSessionId: record.acpSessionId,
    mode: record.mode,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    status: record.status,
    replayedEvents: record.replayedEvents,
    storedItems: record.storedItems,
    truncated: record.truncated,
    error: record.errorJson,
    details: record.detailsJson
  };
}

export function createSessionImportRunRecord(
  appDb: AppDatabase,
  input: CreateSessionImportRunInput,
  now: Date = new Date()
): SessionImportRunRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const record: SessionImportRunRecord = {
    id: uuidv7(now.getTime()),
    sessionId: input.sessionId ?? null,
    agentId: input.agentId ?? null,
    acpSessionId: input.acpSessionId ?? null,
    mode: input.mode,
    startedAt: now.toISOString(),
    finishedAt: null,
    status: 'running',
    replayedEvents: null,
    storedItems: null,
    truncated: false,
    errorJson: null,
    detailsJson: null
  };
  db.insert(sessionImportRuns).values(record).run();
  return record;
}

export function finishSessionImportRunRecord(
  appDb: AppDatabase,
  id: string,
  patch: FinishSessionImportRunPatch,
  now: Date = new Date()
): SessionImportRunRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const existing = db.select().from(sessionImportRuns).where(eq(sessionImportRuns.id, id)).get();
  if (!existing) {
    throw new AppError('NOT_FOUND', '导入记录不存在');
  }
  const next: SessionImportRunRecord = {
    ...existing,
    status: patch.status,
    finishedAt: patch.finishedAt ?? now.toISOString(),
    ...(patch.replayedEvents !== undefined ? { replayedEvents: patch.replayedEvents } : {}),
    ...(patch.storedItems !== undefined ? { storedItems: patch.storedItems } : {}),
    ...(patch.truncated !== undefined ? { truncated: patch.truncated } : {}),
    ...(patch.errorJson !== undefined ? { errorJson: patch.errorJson } : {}),
    ...(patch.detailsJson !== undefined ? { detailsJson: patch.detailsJson } : {})
  };
  db.update(sessionImportRuns)
    .set({
      status: next.status,
      finishedAt: next.finishedAt,
      replayedEvents: next.replayedEvents,
      storedItems: next.storedItems,
      truncated: next.truncated,
      errorJson: next.errorJson,
      detailsJson: next.detailsJson
    })
    .where(eq(sessionImportRuns.id, id))
    .run();
  return next;
}

export function listSessionImportRunRecords(
  appDb: AppDatabase,
  filter: ListSessionImportRunsFilter = {}
): SessionImportRunRecord[] {
  const db = requireDb(appDb);
  const conditions = [];
  if (filter.sessionId !== undefined) conditions.push(eq(sessionImportRuns.sessionId, filter.sessionId));
  if (filter.agentId !== undefined) conditions.push(eq(sessionImportRuns.agentId, filter.agentId));
  const base = db.select().from(sessionImportRuns);
  const rows = conditions.length > 0
    ? base.where(and(...conditions)).orderBy(desc(sessionImportRuns.startedAt), desc(sessionImportRuns.id)).all()
    : base.orderBy(desc(sessionImportRuns.startedAt), desc(sessionImportRuns.id)).all();
  return filter.limit !== undefined ? rows.slice(0, filter.limit) : rows;
}
