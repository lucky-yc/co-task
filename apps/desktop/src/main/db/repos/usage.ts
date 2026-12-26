import { AppError } from '@cotast/core';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import { requireDb, type AppDatabase } from '../database';
import { modelPrices, usageRecords } from '../schema';

export interface InsertUsageRecordInput {
  id?: string;
  workspaceId: string;
  agentId?: string | null;
  sessionId?: string | null;
  taskId?: string | null;
  projectId?: string | null;
  source: string;
  kind: string;
  purpose?: string | null;
  turnId?: string | null;
  provider?: string | null;
  model?: string | null;
  currency?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  thoughtTokens?: number | null;
  totalTokens?: number | null;
  costAmount?: number | null;
  costSource?: string | null;
  contextUsed?: number | null;
  contextSize?: number | null;
  durationMs?: number | null;
  ttftMs?: number | null;
  stopReason?: string | null;
  status: string;
  recordedAt?: string;
  schemaVersion?: number;
  rawJson?: Record<string, unknown> | null;
}

function recordValues(input: InsertUsageRecordInput, id: string, now: Date) {
  return {
    id,
    workspaceId: input.workspaceId,
    agentId: input.agentId ?? null,
    sessionId: input.sessionId ?? null,
    taskId: input.taskId ?? null,
    projectId: input.projectId ?? null,
    source: input.source,
    kind: input.kind,
    purpose: input.purpose ?? null,
    turnId: input.turnId ?? null,
    provider: input.provider ?? null,
    model: input.model ?? null,
    currency: input.currency ?? null,
    inputTokens: input.inputTokens ?? null,
    outputTokens: input.outputTokens ?? null,
    cacheReadTokens: input.cacheReadTokens ?? null,
    cacheWriteTokens: input.cacheWriteTokens ?? null,
    thoughtTokens: input.thoughtTokens ?? null,
    totalTokens: input.totalTokens ?? null,
    costAmount: input.costAmount ?? null,
    costSource: input.costSource ?? null,
    contextUsed: input.contextUsed ?? null,
    contextSize: input.contextSize ?? null,
    durationMs: input.durationMs ?? null,
    ttftMs: input.ttftMs ?? null,
    stopReason: input.stopReason ?? null,
    status: input.status,
    recordedAt: input.recordedAt ?? now.toISOString(),
    schemaVersion: input.schemaVersion ?? 1,
    rawJson: input.rawJson ?? null
  };
}

function newUsageId(now: Date): string {
  return `usage_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function insertUsageRecord(
  appDb: AppDatabase,
  input: InsertUsageRecordInput,
  now: Date = new Date()
): string {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const id = input.id ?? newUsageId(now);
  db.insert(usageRecords).values(recordValues(input, id, now)).run();
  return id;
}

/** Inserts a usage row unless the deterministic id already exists. */
export function insertUsageRecordIfNew(
  appDb: AppDatabase,
  input: InsertUsageRecordInput,
  now: Date = new Date()
): string | null {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const id = input.id ?? newUsageId(now);
  const result = db
    .insert(usageRecords)
    .values(recordValues(input, id, now))
    .onConflictDoNothing({ target: usageRecords.id })
    .run();
  return result.changes > 0 ? id : null;
}

export function countWorkspaceUsage(appDb: AppDatabase, workspaceId: string): number {
  const row = requireDb(appDb)
    .select({ count: sql<number>`count(*)` })
    .from(usageRecords)
    .where(eq(usageRecords.workspaceId, workspaceId))
    .get();
  return row?.count ?? 0;
}

export function clearWorkspaceUsage(appDb: AppDatabase, workspaceId: string): number {
  appDb.assertWritable();
  const result = requireDb(appDb)
    .delete(usageRecords)
    .where(eq(usageRecords.workspaceId, workspaceId))
    .run();
  return result.changes;
}

export function pruneWorkspaceUsage(
  appDb: AppDatabase,
  workspaceId: string,
  cutoffIso: string
): number {
  appDb.assertWritable();
  const result = requireDb(appDb)
    .delete(usageRecords)
    .where(and(eq(usageRecords.workspaceId, workspaceId), lt(usageRecords.recordedAt, cutoffIso)))
    .run();
  return result.changes;
}

export type UsageRecordRow = typeof usageRecords.$inferSelect;

function requireUsageSqlite(appDb: AppDatabase): NonNullable<AppDatabase['sqlite']> {
  requireDb(appDb);
  if (!appDb.sqlite) {
    throw new AppError('DB_UNAVAILABLE', '数据库不可用');
  }
  return appDb.sqlite;
}

export function listWorkspaceUsageModels(appDb: AppDatabase, workspaceId: string): string[] {
  const sqlite = requireUsageSqlite(appDb);
  const next = sqlite.prepare(
    `SELECT model FROM usage_records
     WHERE workspace_id = ? AND model IS NOT NULL AND model <> '' AND model > ?
     ORDER BY model ASC LIMIT 1`
  );
  const models: string[] = [];
  let cursor = '';
  for (;;) {
    const row = next.get(workspaceId, cursor) as { model: string } | undefined;
    if (!row) break;
    models.push(row.model);
    cursor = row.model;
  }
  return models.sort((a, b) => a.localeCompare(b));
}

export function listWorkspaceUsageCurrencies(appDb: AppDatabase, workspaceId: string): string[] {
  const sqlite = requireUsageSqlite(appDb);
  const next = sqlite.prepare(
    `SELECT currency FROM usage_records
     WHERE workspace_id = ? AND currency IS NOT NULL AND currency <> '' AND currency > ?
     ORDER BY currency ASC LIMIT 1`
  );
  const set = new Set<string>();
  let cursor = '';
  for (;;) {
    const row = next.get(workspaceId, cursor) as { currency: string } | undefined;
    if (!row) break;
    set.add(row.currency);
    cursor = row.currency;
  }
  for (const row of requireDb(appDb).selectDistinct({ currency: modelPrices.currency }).from(modelPrices).all()) {
    if (typeof row.currency === 'string' && row.currency.length > 0) set.add(row.currency);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

export interface SessionTokenSummary {
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    thought: number;
    total: number;
  };
  model: string | null;
  reportedAt: string;
}

export function getLatestSessionTokens(
  appDb: AppDatabase,
  sessionId: string
): SessionTokenSummary | null {
  const row = requireDb(appDb)
    .select()
    .from(usageRecords)
    .where(and(eq(usageRecords.sessionId, sessionId), eq(usageRecords.kind, 'llm_call')))
    .orderBy(desc(usageRecords.recordedAt), desc(usageRecords.id))
    .limit(20)
    .all()
    .find(
      (candidate) =>
        candidate.inputTokens !== null ||
        candidate.outputTokens !== null ||
        candidate.totalTokens !== null ||
        candidate.cacheReadTokens !== null ||
        candidate.cacheWriteTokens !== null ||
        candidate.thoughtTokens !== null
    );
  if (!row) return null;
  const input = row.inputTokens ?? 0;
  const output = row.outputTokens ?? 0;
  const cacheRead = row.cacheReadTokens ?? 0;
  const cacheWrite = row.cacheWriteTokens ?? 0;
  const thought = row.thoughtTokens ?? 0;
  const total = row.totalTokens ?? input + output + cacheRead + cacheWrite + thought;
  return {
    tokens: { input, output, cacheRead, cacheWrite, thought, total },
    model: row.model,
    reportedAt: row.recordedAt
  };
}

export type ModelPriceRow = typeof modelPrices.$inferSelect;

export function listModelPriceRows(appDb: AppDatabase): ModelPriceRow[] {
  return requireDb(appDb)
    .select()
    .from(modelPrices)
    .orderBy(desc(modelPrices.effectiveFrom), desc(modelPrices.updatedAt), modelPrices.provider, modelPrices.model)
    .all();
}

export function getModelPriceRow(appDb: AppDatabase, id: string): ModelPriceRow | null {
  return requireDb(appDb).select().from(modelPrices).where(eq(modelPrices.id, id)).get() ?? null;
}

export function findModelPriceRow(
  appDb: AppDatabase,
  match: { provider: string; model: string; currency: string; effectiveFrom: string }
): ModelPriceRow | null {
  return (
    requireDb(appDb)
      .select()
      .from(modelPrices)
      .where(
        and(
          eq(modelPrices.provider, match.provider),
          eq(modelPrices.model, match.model),
          eq(modelPrices.currency, match.currency),
          eq(modelPrices.effectiveFrom, match.effectiveFrom)
        )
      )
      .orderBy(desc(modelPrices.updatedAt))
      .get() ?? null
  );
}

export function insertModelPriceRow(appDb: AppDatabase, row: ModelPriceRow): void {
  appDb.assertWritable();
  requireDb(appDb).insert(modelPrices).values(row).run();
}

export function updateModelPriceRow(appDb: AppDatabase, row: ModelPriceRow): void {
  appDb.assertWritable();
  requireDb(appDb)
    .update(modelPrices)
    .set({
      provider: row.provider,
      model: row.model,
      currency: row.currency,
      inputPerMtok: row.inputPerMtok,
      outputPerMtok: row.outputPerMtok,
      cacheReadPerMtok: row.cacheReadPerMtok,
      cacheWritePerMtok: row.cacheWritePerMtok,
      effectiveFrom: row.effectiveFrom,
      updatedAt: row.updatedAt
    })
    .where(eq(modelPrices.id, row.id))
    .run();
}

export function deleteModelPriceRow(appDb: AppDatabase, id: string): boolean {
  appDb.assertWritable();
  const result = requireDb(appDb).delete(modelPrices).where(eq(modelPrices.id, id)).run();
  return result.changes > 0;
}
