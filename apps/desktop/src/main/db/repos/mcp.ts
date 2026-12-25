import { and, asc, desc, eq, inArray, gte, sql } from 'drizzle-orm';
import {
  AppError,
  uuidv7,
  type McpAuditRecord,
  type McpAuditStatus,
  type McpToolName
} from '@cotast/core';
import { requireDb, type AppDatabase } from '../database';
import { agents, mcpToolCalls } from '../schema';

export type McpToolCallRecord = typeof mcpToolCalls.$inferSelect;

function mapMcpCallRow(row: McpToolCallRecord, agentName: string | null): McpAuditRecord {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    agentName,
    sessionId: row.sessionId,
    tool: row.tool as McpToolName,
    paramsSummary: row.paramsSummary,
    params: row.paramsJson,
    status: row.status as McpAuditStatus,
    autoAllowed: row.autoAllowed,
    result: row.resultJson,
    taskId: row.taskId,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
    decidedAt: row.decidedAt
  };
}

export interface InsertMcpCallInput {
  workspaceId: string;
  agentId: string;
  sessionId?: string | null;
  tool: McpToolName;
  idempotencyKey?: string | null;
  params: Record<string, unknown>;
  paramsSummary: string;
  status: McpAuditStatus;
  autoAllowed: boolean;
  result?: Record<string, unknown> | null;
  taskId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  decidedAt?: string | null;
}

export function insertMcpCall(
  appDb: AppDatabase,
  input: InsertMcpCallInput,
  now: Date = new Date()
): McpAuditRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const isoTimestamp = now.toISOString();
  const record: McpToolCallRecord = {
    id: uuidv7(now.getTime()),
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    sessionId: input.sessionId ?? null,
    tool: input.tool,
    idempotencyKey: input.idempotencyKey ?? null,
    paramsJson: input.params,
    paramsSummary: input.paramsSummary,
    status: input.status,
    autoAllowed: input.autoAllowed,
    resultJson: input.result ?? null,
    taskId: input.taskId ?? null,
    errorCode: input.errorCode ?? null,
    errorMessage: input.errorMessage ?? null,
    createdAt: isoTimestamp,
    decidedAt: input.decidedAt ?? null
  };
  db.insert(mcpToolCalls).values(record).run();
  const agent = db.select({ name: agents.name }).from(agents).where(eq(agents.id, input.agentId)).get();
  return mapMcpCallRow(record, agent?.name ?? null);
}

export function getMcpCall(appDb: AppDatabase, id: string): McpAuditRecord | null {
  const db = requireDb(appDb);
  const row = db.select().from(mcpToolCalls).where(eq(mcpToolCalls.id, id)).get();
  if (!row) return null;
  const agent = db.select({ name: agents.name }).from(agents).where(eq(agents.id, row.agentId)).get();
  return mapMcpCallRow(row, agent?.name ?? null);
}

export function listMcpCalls(appDb: AppDatabase, workspaceId: string, limit = 100): McpAuditRecord[] {
  const db = requireDb(appDb);
  const rows = db
    .select({ call: mcpToolCalls, agentName: agents.name })
    .from(mcpToolCalls)
    .leftJoin(agents, eq(mcpToolCalls.agentId, agents.id))
    .where(eq(mcpToolCalls.workspaceId, workspaceId))
    .orderBy(desc(mcpToolCalls.createdAt), desc(mcpToolCalls.id))
    .limit(limit)
    .all();
  return rows.map((row) => mapMcpCallRow(row.call, row.agentName));
}

export function findMcpCallBySessionToolKey(
  appDb: AppDatabase,
  sessionId: string,
  tool: McpToolName,
  idempotencyKey: string
): McpAuditRecord | null {
  const db = requireDb(appDb);
  const row = db
    .select()
    .from(mcpToolCalls)
    .where(
      and(
        eq(mcpToolCalls.sessionId, sessionId),
        eq(mcpToolCalls.tool, tool),
        eq(mcpToolCalls.idempotencyKey, idempotencyKey)
      )
    )
    .get();
  if (!row) return null;
  const agent = db.select({ name: agents.name }).from(agents).where(eq(agents.id, row.agentId)).get();
  return mapMcpCallRow(row, agent?.name ?? null);
}

export interface McpCallPatch {
  status?: McpAuditStatus;
  result?: Record<string, unknown> | null;
  taskId?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  decidedAt?: string | null;
}

export function updateMcpCall(
  appDb: AppDatabase,
  id: string,
  patch: McpCallPatch,
  now: Date = new Date()
): McpAuditRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const existing = db.select().from(mcpToolCalls).where(eq(mcpToolCalls.id, id)).get();
  if (!existing) {
    throw new AppError('NOT_FOUND', '智能体调用记录不存在');
  }
  const next: McpToolCallRecord = {
    ...existing,
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.result !== undefined ? { resultJson: patch.result } : {}),
    ...(patch.taskId !== undefined ? { taskId: patch.taskId } : {}),
    ...(patch.errorCode !== undefined ? { errorCode: patch.errorCode } : {}),
    ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
    ...(patch.decidedAt !== undefined ? { decidedAt: patch.decidedAt } : { decidedAt: now.toISOString() })
  };
  db.update(mcpToolCalls)
    .set({
      status: next.status,
      resultJson: next.resultJson,
      taskId: next.taskId,
      errorCode: next.errorCode,
      errorMessage: next.errorMessage,
      decidedAt: next.decidedAt
    })
    .where(eq(mcpToolCalls.id, id))
    .run();
  const agent = db.select({ name: agents.name }).from(agents).where(eq(agents.id, next.agentId)).get();
  return mapMcpCallRow(next, agent?.name ?? null);
}

export function countProactiveCallsSince(
  appDb: AppDatabase,
  agentId: string,
  sinceIso: string
): number {
  const db = requireDb(appDb);
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(mcpToolCalls)
    .where(
      and(
        eq(mcpToolCalls.agentId, agentId),
        inArray(mcpToolCalls.tool, ['task_create', 'todo_add']),
        inArray(mcpToolCalls.status, ['auto_created', 'confirmed']),
        gte(mcpToolCalls.createdAt, sinceIso)
      )
    )
    .get();
  return row?.count ?? 0;
}

export function listPendingMcpCalls(appDb: AppDatabase, workspaceId: string): McpAuditRecord[] {
  return listMcpCalls(appDb, workspaceId, 500).filter(
    (record) => record.status === 'pending_confirmation'
  );
}

export function listMcpCallsForSession(appDb: AppDatabase, sessionId: string): McpAuditRecord[] {
  const db = requireDb(appDb);
  return db
    .select()
    .from(mcpToolCalls)
    .where(eq(mcpToolCalls.sessionId, sessionId))
    .orderBy(asc(mcpToolCalls.createdAt), asc(mcpToolCalls.id))
    .all()
    .map((row) => mapMcpCallRow(row, null));
}
