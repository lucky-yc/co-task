import { requireDb, type AppDatabase } from '../database';
import { usageRecords } from '../schema';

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
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  durationMs?: number | null;
  stopReason?: string | null;
  status: string;
  recordedAt?: string;
  schemaVersion?: number;
  rawJson?: Record<string, unknown> | null;
}

export function insertUsageRecord(
  appDb: AppDatabase,
  input: InsertUsageRecordInput,
  now: Date = new Date()
): string {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const id = input.id ?? `usage_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  db.insert(usageRecords)
    .values({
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
      inputTokens: input.inputTokens ?? null,
      outputTokens: input.outputTokens ?? null,
      totalTokens: input.totalTokens ?? null,
      durationMs: input.durationMs ?? null,
      stopReason: input.stopReason ?? null,
      status: input.status,
      recordedAt: input.recordedAt ?? now.toISOString(),
      schemaVersion: input.schemaVersion ?? 1,
      rawJson: input.rawJson ?? null
    })
    .run();
  return id;
}
