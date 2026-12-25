import { asc, eq } from 'drizzle-orm';
import { AppError, uuidv7 } from '@cotast/core';
import { requireDb, type AppDatabase } from '../database';
import { sessions } from '../schema';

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
  status?: string;
  permissionMode?: string | null;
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
    resumeMode: null,
    importStateJson: null,
    status: input.status ?? 'idle',
    permissionMode: input.permissionMode ?? null,
    modelModeJson: null,
    sourceUpdatedAt: null,
    lastImportedAt: null,
    lastReplayAt: null,
    summary: null,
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
  projectId?: string | null;
  taskId?: string | null;
  cwd?: string | null;
  summary?: string | null;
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
    ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
    ...(patch.taskId !== undefined ? { taskId: patch.taskId } : {}),
    ...(patch.cwd !== undefined ? { cwd: patch.cwd } : {}),
    ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
    updatedAt: now.toISOString()
  };
  db.update(sessions)
    .set({
      status: next.status,
      title: next.title,
      acpSessionId: next.acpSessionId,
      permissionMode: next.permissionMode,
      projectId: next.projectId,
      taskId: next.taskId,
      cwd: next.cwd,
      summary: next.summary,
      updatedAt: next.updatedAt
    })
    .where(eq(sessions.id, id))
    .run();
  return next;
}

export function listSessionsByWorkspace(appDb: AppDatabase, workspaceId: string): SessionRecord[] {
  return requireDb(appDb)
    .select()
    .from(sessions)
    .where(eq(sessions.workspaceId, workspaceId))
    .orderBy(asc(sessions.createdAt), asc(sessions.id))
    .all();
}
