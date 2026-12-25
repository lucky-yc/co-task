import { uuidv7 } from '@cotast/core';
import { requireDb, type AppDatabase } from '../database';
import { workspaces } from '../schema';

export type WorkspaceRecord = typeof workspaces.$inferSelect;

export interface CreateWorkspaceInput {
  name: string;
  kind?: 'personal' | 'team';
}

export function createWorkspace(
  appDb: AppDatabase,
  input: CreateWorkspaceInput,
  now: Date = new Date()
): WorkspaceRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  if (input.name.trim().length === 0) {
    throw new Error('工作区名称不能为空');
  }
  const record: WorkspaceRecord = {
    id: uuidv7(now.getTime()),
    name: input.name,
    kind: input.kind ?? 'personal',
    createdAt: now.toISOString()
  };
  db.insert(workspaces).values(record).run();
  return record;
}

export function listWorkspaces(appDb: AppDatabase): WorkspaceRecord[] {
  return requireDb(appDb).select().from(workspaces).all();
}

export function ensureDefaultWorkspace(appDb: AppDatabase, now: Date = new Date()): WorkspaceRecord {
  const existing = requireDb(appDb).select().from(workspaces).limit(1).get();
  if (existing) {
    return existing;
  }
  return createWorkspace(appDb, { name: '个人工作区', kind: 'personal' }, now);
}
