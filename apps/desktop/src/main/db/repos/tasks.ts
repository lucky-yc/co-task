import { and, asc, desc, eq, sql } from 'drizzle-orm';
import {
  AppError,
  uuidv7,
  type TaskAcceptanceMethod,
  type TaskBlockReason,
  type TaskDto,
  type TaskEventDto,
  type TaskListFilter,
  type TaskPriority,
  type TaskSourceType,
  type TaskStatus
} from '@cotask/core';
import { requireDb, type AppDatabase } from '../database';
import { sessions, taskEvents, tasks } from '../schema';

export type TaskRecord = typeof tasks.$inferSelect;
export type TaskEventRecord = typeof taskEvents.$inferSelect;

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function mapTaskRow(row: TaskRecord): TaskDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    projectId: row.projectId,
    title: row.title,
    description: row.description,
    status: row.status as TaskStatus,
    blockReason: (row.blockReason as TaskBlockReason | null) ?? null,
    priority: (row.priority as TaskPriority | null) ?? 'medium',
    dueAt: row.dueAt,
    assigneeAgentId: row.assigneeAgentId,
    workspaceCwd: row.workspaceCwd ?? null,
    model: row.model ?? null,
    sessionId: row.sessionId,
    sourceType: (row.sourceType as TaskSourceType | null) ?? 'manual',
    sourceRef: row.sourceRefJson ?? null,
    createdBy: row.createdByJson ?? null,
    acceptanceCriteria: parseStringArray(row.acceptanceCriteria),
    acceptanceMethod: (row.acceptanceMethod as TaskAcceptanceMethod | null) ?? null,
    sortOrder: row.sortOrder ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

export interface CreateTaskRecordInput {
  id?: string;
  workspaceId: string;
  projectId?: string | null;
  title: string;
  description?: string | null;
  status?: TaskStatus;
  blockReason?: TaskBlockReason | null;
  priority?: TaskPriority;
  dueAt?: string | null;
  assigneeAgentId?: string | null;
  workspaceCwd?: string | null;
  model?: string | null;
  sessionId?: string | null;
  sourceType?: TaskSourceType;
  sourceRef?: Record<string, unknown> | null;
  createdBy?: Record<string, unknown> | null;
  acceptanceCriteria?: string[];
  acceptanceMethod?: TaskAcceptanceMethod | null;
  sortOrder?: number;
}

export interface TaskActor {
  type: 'user' | 'agent' | 'system';
  agentId?: string;
  sessionId?: string;
}

export function appendTaskEvent(
  appDb: AppDatabase,
  taskId: string,
  actor: TaskActor,
  type: string,
  data: Record<string, unknown>,
  now: Date = new Date()
): TaskEventDto {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const record: TaskEventRecord = {
    id: uuidv7(now.getTime()),
    taskId,
    actorJson: { ...actor },
    type,
    dataJson: data,
    createdAt: now.toISOString()
  };
  db.insert(taskEvents).values(record).run();
  return mapTaskEventRow(record);
}

export function mapTaskEventRow(row: TaskEventRecord): TaskEventDto {
  return {
    id: row.id,
    taskId: row.taskId,
    actor: row.actorJson,
    type: row.type,
    data: row.dataJson,
    createdAt: row.createdAt
  };
}

export function createTaskRecord(
  appDb: AppDatabase,
  input: CreateTaskRecordInput,
  actor: TaskActor = { type: 'user' },
  now: Date = new Date()
): TaskDto {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const isoTimestamp = now.toISOString();
  let created: TaskDto | null = null;
  db.transaction((txDb) => {
    const maxRow = txDb
      .select({ maxOrder: sql<number | null>`max(${tasks.sortOrder})` })
      .from(tasks)
      .where(eq(tasks.workspaceId, input.workspaceId))
      .get();
    const record: TaskRecord = {
      id: input.id ?? uuidv7(now.getTime()),
      workspaceId: input.workspaceId,
      projectId: input.projectId ?? null,
      title: input.title,
      description: input.description ?? null,
      status: input.status ?? 'todo',
      blockReason: input.blockReason ?? null,
      priority: input.priority ?? 'medium',
      dueAt: input.dueAt ?? null,
      assigneeAgentId: input.assigneeAgentId ?? null,
      workspaceCwd: input.workspaceCwd ?? null,
      model: input.model ?? null,
      sessionId: input.sessionId ?? null,
      sourceType: input.sourceType ?? 'manual',
      sourceRefJson: input.sourceRef ?? null,
      createdByJson: input.createdBy ?? null,
      acceptanceCriteria:
        input.acceptanceCriteria && input.acceptanceCriteria.length > 0
          ? JSON.stringify(input.acceptanceCriteria)
          : null,
      acceptanceMethod: input.acceptanceMethod ?? null,
      sortOrder: input.sortOrder ?? (maxRow?.maxOrder ?? 0) + 1,
      createdAt: isoTimestamp,
      updatedAt: isoTimestamp
    };
    txDb.insert(tasks).values(record).run();
    txDb
      .insert(taskEvents)
      .values({
        id: uuidv7(now.getTime()),
        taskId: record.id,
        actorJson: { ...actor },
        type: 'created',
        dataJson: {
          title: record.title,
          status: record.status,
          sourceType: record.sourceType,
          priority: record.priority,
          ...(input.sessionId ? { sessionId: input.sessionId } : {})
        },
        createdAt: isoTimestamp
      })
      .run();
    created = mapTaskRow(record);
  });
  if (!created) {
    throw new AppError('INTERNAL', '任务创建失败');
  }
  return created;
}

export function getTaskRecord(
  appDb: AppDatabase,
  taskId: string,
  workspaceId?: string
): TaskDto | null {
  const db = requireDb(appDb);
  const conditions = workspaceId
    ? and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId))
    : eq(tasks.id, taskId);
  const row = db.select().from(tasks).where(conditions).get();
  return row ? mapTaskRow(row) : null;
}

export function listTaskRecords(
  appDb: AppDatabase,
  workspaceId: string,
  filter: TaskListFilter = {}
): TaskDto[] {
  const db = requireDb(appDb);
  const conditions = [eq(tasks.workspaceId, workspaceId)];
  if (filter.status) conditions.push(eq(tasks.status, filter.status));
  if (filter.projectId) conditions.push(eq(tasks.projectId, filter.projectId));
  if (filter.assigneeAgentId) conditions.push(eq(tasks.assigneeAgentId, filter.assigneeAgentId));
  const rows = db
    .select()
    .from(tasks)
    .where(and(...conditions))
    .orderBy(asc(tasks.sortOrder), asc(tasks.createdAt), asc(tasks.id))
    .all();
  return rows.map(mapTaskRow);
}

export function listTaskEventRecords(appDb: AppDatabase, taskId: string): TaskEventDto[] {
  const db = requireDb(appDb);
  return db
    .select()
    .from(taskEvents)
    .where(eq(taskEvents.taskId, taskId))
    .orderBy(asc(taskEvents.createdAt), sql`rowid`)
    .all()
    .map(mapTaskEventRow);
}

export type TaskFieldPatch = Partial<{
  projectId: string | null;
  title: string;
  description: string | null;
  status: TaskStatus;
  blockReason: TaskBlockReason | null;
  priority: TaskPriority;
  dueAt: string | null;
  assigneeAgentId: string | null;
  workspaceCwd: string | null;
  model: string | null;
  sessionId: string | null;
  acceptanceCriteria: string[];
  acceptanceMethod: TaskAcceptanceMethod | null;
}>;

export interface TaskMutationEvent {
  actor: TaskActor;
  type: string;
  data: Record<string, unknown>;
}

export function updateTaskRecord(
  appDb: AppDatabase,
  taskId: string,
  workspaceId: string,
  patch: TaskFieldPatch,
  event?: TaskMutationEvent,
  now: Date = new Date()
): TaskDto {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const isoTimestamp = now.toISOString();
  let updated: TaskDto | null = null;
  db.transaction((txDb) => {
    const existing = txDb
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId)))
      .get();
    if (!existing) {
      throw new AppError('NOT_FOUND', '任务不存在');
    }
    const next: TaskRecord = {
      ...existing,
      ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.blockReason !== undefined ? { blockReason: patch.blockReason } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.dueAt !== undefined ? { dueAt: patch.dueAt } : {}),
      ...(patch.assigneeAgentId !== undefined ? { assigneeAgentId: patch.assigneeAgentId } : {}),
      ...(patch.workspaceCwd !== undefined ? { workspaceCwd: patch.workspaceCwd } : {}),
      ...(patch.model !== undefined ? { model: patch.model } : {}),
      ...(patch.sessionId !== undefined ? { sessionId: patch.sessionId } : {}),
      ...(patch.acceptanceCriteria !== undefined
        ? {
            acceptanceCriteria:
              patch.acceptanceCriteria.length > 0 ? JSON.stringify(patch.acceptanceCriteria) : null
          }
        : {}),
      ...(patch.acceptanceMethod !== undefined ? { acceptanceMethod: patch.acceptanceMethod } : {}),
      updatedAt: isoTimestamp
    };
    txDb
      .update(tasks)
      .set({
        projectId: next.projectId,
        title: next.title,
        description: next.description,
        status: next.status,
        blockReason: next.blockReason,
        priority: next.priority,
        dueAt: next.dueAt,
        assigneeAgentId: next.assigneeAgentId,
        workspaceCwd: next.workspaceCwd,
        model: next.model,
        sessionId: next.sessionId,
        acceptanceCriteria: next.acceptanceCriteria,
        acceptanceMethod: next.acceptanceMethod,
        updatedAt: next.updatedAt
      })
      .where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId)))
      .run();
    if (event) {
      txDb
        .insert(taskEvents)
        .values({
          id: uuidv7(now.getTime()),
          taskId,
          actorJson: { ...event.actor },
          type: event.type,
          dataJson: event.data,
          createdAt: isoTimestamp
        })
        .run();
    }
    updated = mapTaskRow(next);
  });
  if (!updated) {
    throw new AppError('INTERNAL', '任务更新失败');
  }
  return updated;
}

export function listRecentTaskRecords(appDb: AppDatabase, workspaceId: string, limit = 100): TaskDto[] {
  const db = requireDb(appDb);
  return db
    .select()
    .from(tasks)
    .where(eq(tasks.workspaceId, workspaceId))
    .orderBy(desc(tasks.updatedAt), desc(tasks.id))
    .limit(limit)
    .all()
    .map(mapTaskRow);
}

export function deleteUnlinkedTaskRecord(appDb: AppDatabase, taskId: string, workspaceId: string): boolean {
  appDb.assertWritable();
  const db = requireDb(appDb);
  return db.transaction((txDb) => {
    const existing = txDb
      .select()
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId)))
      .get();
    if (!existing || existing.sessionId !== null) {
      return false;
    }
    const linked = txDb
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.taskId, taskId), eq(sessions.workspaceId, workspaceId)))
      .limit(1)
      .get();
    if (linked) {
      return false;
    }
    txDb.delete(taskEvents).where(eq(taskEvents.taskId, taskId)).run();
    txDb.delete(tasks).where(and(eq(tasks.id, taskId), eq(tasks.workspaceId, workspaceId))).run();
    return true;
  });
}
