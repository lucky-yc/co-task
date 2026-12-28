import { and, asc, desc, eq } from 'drizzle-orm';
import { AppError, uuidv7 } from '@cotask/core';
import { requireDb, type AppDatabase } from '../database';
import { sessions, tasks } from '../schema';

export type SessionRecord = typeof sessions.$inferSelect;

export interface CreateSessionInput {
  workspaceId: string;
  title: string;
  projectId?: string | null;
  agentId?: string | null;
  taskId?: string | null;
  cwd?: string | null;
  acpSessionId?: string | null;
  origin?: 'local' | 'acp_imported';
  resumeMode?: string | null;
  importStateJson?: Record<string, unknown> | null;
  sourceUpdatedAt?: string | null;
  lastImportedAt?: string | null;
  lastReplayAt?: string | null;
  summary?: string | null;
  status?: string;
  permissionMode?: string | null;
  modelModeJson?: Record<string, unknown> | null;
  archivedAt?: string | null;
}

export function createSession(
  appDb: AppDatabase,
  input: CreateSessionInput,
  now: Date = new Date()
): SessionRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const isoTimestamp = now.toISOString();
  const record: SessionRecord = {
    id: uuidv7(now.getTime()),
    workspaceId: input.workspaceId,
    projectId: input.projectId ?? null,
    agentId: input.agentId ?? null,
    taskId: input.taskId ?? null,
    title: input.title,
    cwd: input.cwd ?? null,
    acpSessionId: input.acpSessionId ?? null,
    origin: input.origin ?? 'local',
    resumeMode: input.resumeMode ?? null,
    importStateJson: input.importStateJson ?? null,
    status: input.status ?? 'idle',
    permissionMode: input.permissionMode ?? null,
    modelModeJson: input.modelModeJson ?? null,
    sourceUpdatedAt: input.sourceUpdatedAt ?? null,
    lastImportedAt: input.lastImportedAt ?? null,
    lastReplayAt: input.lastReplayAt ?? null,
    summary: input.summary ?? null,
    archivedAt: input.archivedAt ?? null,
    createdAt: isoTimestamp,
    updatedAt: isoTimestamp
  };
  db.insert(sessions).values(record).run();
  return record;
}

export function getSession(appDb: AppDatabase, id: string): SessionRecord | null {
  const row = requireDb(appDb).select().from(sessions).where(eq(sessions.id, id)).get();
  return row ?? null;
}

export function listSessions(appDb: AppDatabase): SessionRecord[] {
  return requireDb(appDb).select().from(sessions).orderBy(asc(sessions.createdAt), asc(sessions.id)).all();
}

export interface SessionPatch {
  status?: string;
  title?: string;
  acpSessionId?: string | null;
  permissionMode?: string | null;
  modelModeJson?: Record<string, unknown> | null;
  projectId?: string | null;
  taskId?: string | null;
  cwd?: string | null;
  summary?: string | null;
  origin?: 'local' | 'acp_imported';
  resumeMode?: string | null;
  importStateJson?: Record<string, unknown> | null;
  sourceUpdatedAt?: string | null;
  lastImportedAt?: string | null;
  lastReplayAt?: string | null;
  archivedAt?: string | null;
}

export function updateSessionRecord(
  appDb: AppDatabase,
  id: string,
  patch: SessionPatch,
  now: Date = new Date()
): SessionRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const existing = db.select().from(sessions).where(eq(sessions.id, id)).get();
  if (!existing) {
    throw new AppError('NOT_FOUND', '会话不存在');
  }
  const next: SessionRecord = {
    ...existing,
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.acpSessionId !== undefined ? { acpSessionId: patch.acpSessionId } : {}),
    ...(patch.permissionMode !== undefined ? { permissionMode: patch.permissionMode } : {}),
    ...(patch.modelModeJson !== undefined ? { modelModeJson: patch.modelModeJson } : {}),
    ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
    ...(patch.taskId !== undefined ? { taskId: patch.taskId } : {}),
    ...(patch.cwd !== undefined ? { cwd: patch.cwd } : {}),
    ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
    ...(patch.origin !== undefined ? { origin: patch.origin } : {}),
    ...(patch.resumeMode !== undefined ? { resumeMode: patch.resumeMode } : {}),
    ...(patch.importStateJson !== undefined ? { importStateJson: patch.importStateJson } : {}),
    ...(patch.sourceUpdatedAt !== undefined ? { sourceUpdatedAt: patch.sourceUpdatedAt } : {}),
    ...(patch.lastImportedAt !== undefined ? { lastImportedAt: patch.lastImportedAt } : {}),
    ...(patch.lastReplayAt !== undefined ? { lastReplayAt: patch.lastReplayAt } : {}),
    ...(patch.archivedAt !== undefined ? { archivedAt: patch.archivedAt } : {}),
    updatedAt: now.toISOString()
  };
  db.update(sessions)
    .set({
      status: next.status,
      title: next.title,
      acpSessionId: next.acpSessionId,
      permissionMode: next.permissionMode,
      modelModeJson: next.modelModeJson,
      projectId: next.projectId,
      taskId: next.taskId,
      cwd: next.cwd,
      summary: next.summary,
      origin: next.origin,
      resumeMode: next.resumeMode,
      importStateJson: next.importStateJson,
      sourceUpdatedAt: next.sourceUpdatedAt,
      lastImportedAt: next.lastImportedAt,
      lastReplayAt: next.lastReplayAt,
      archivedAt: next.archivedAt,
      updatedAt: next.updatedAt
    })
    .where(eq(sessions.id, id))
    .run();
  return next;
}

export function deleteSessionRecord(appDb: AppDatabase, id: string): boolean {
  appDb.assertWritable();
  const db = requireDb(appDb);
  return db.transaction((txDb) => {
    const existing = txDb.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, id)).get();
    if (!existing) return false;
    txDb.update(tasks).set({ sessionId: null }).where(eq(tasks.sessionId, id)).run();
    txDb.delete(sessions).where(eq(sessions.id, id)).run();
    return true;
  });
}

export function listSessionsByWorkspace(appDb: AppDatabase, workspaceId: string): SessionRecord[] {
  return requireDb(appDb)
    .select()
    .from(sessions)
    .where(eq(sessions.workspaceId, workspaceId))
    .orderBy(asc(sessions.createdAt), asc(sessions.id))
    .all();
}

export function findImportedSessionByAcpId(
  appDb: AppDatabase,
  workspaceId: string,
  agentId: string,
  acpSessionId: string
): SessionRecord | null {
  const row = requireDb(appDb)
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.workspaceId, workspaceId),
        eq(sessions.agentId, agentId),
        eq(sessions.acpSessionId, acpSessionId),
        eq(sessions.origin, 'acp_imported')
      )
    )
    .orderBy(desc(sessions.createdAt), desc(sessions.id))
    .get();
  return row ?? null;
}

export function listImportedSessionsForAgent(
  appDb: AppDatabase,
  workspaceId: string,
  agentId: string
): SessionRecord[] {
  return requireDb(appDb)
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.workspaceId, workspaceId),
        eq(sessions.agentId, agentId),
        eq(sessions.origin, 'acp_imported')
      )
    )
    .orderBy(desc(sessions.createdAt), desc(sessions.id))
    .all();
}
