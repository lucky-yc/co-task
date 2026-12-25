import { asc, eq } from 'drizzle-orm';
import { uuidv7 } from '@cotast/core';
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
