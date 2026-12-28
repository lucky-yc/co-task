import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { uuidv7 } from '@cotask/core';
import { requireDb, type AppDatabase } from '../database';
import { inboxItems, inboxSources, secrets } from '../schema';

export type SourceRecord = typeof inboxSources.$inferSelect;
export type InboxItemRecord = typeof inboxItems.$inferSelect;

export interface CreateSourceRecordInput {
  id?: string;
  workspaceId: string;
  pluginId: string;
  name: string;
  config: Record<string, unknown>;
  secretRefs?: Record<string, string>;
  pollInterval: number;
  fieldMapping?: Record<string, string> | null;
  allowLoopback?: boolean;
  allowPrivateNetwork?: boolean;
}


export function createSourceRecord(appDb: AppDatabase, input: CreateSourceRecordInput, now: Date = new Date()): SourceRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const isoTimestamp = now.toISOString();
  const record: SourceRecord = {
    id: input.id ?? uuidv7(now.getTime()),
    workspaceId: input.workspaceId,
    pluginId: input.pluginId,
    name: input.name,
    configJson: input.config,
    secretRefsJson: input.secretRefs ?? {},
    pollInterval: input.pollInterval,
    enabled: true,
    cursorJson: null,
    status: 'idle',
    lastErrorJson: null,
    lastSyncedAt: null,
    fieldMappingJson: input.fieldMapping ?? null,
    allowLoopback: input.allowLoopback ?? false,
    allowPrivateNetwork: input.allowPrivateNetwork ?? false,
    failureCount: 0,
    nextRetryAt: null,
    pausedFromError: false,
    createdAt: isoTimestamp,
    updatedAt: isoTimestamp
  };
  db.insert(inboxSources).values(record).run();
  return record;
}

export function listSourceRecords(appDb: AppDatabase, workspaceId: string): SourceRecord[] {
  return requireDb(appDb)
    .select()
    .from(inboxSources)
    .where(eq(inboxSources.workspaceId, workspaceId))
    .orderBy(asc(inboxSources.createdAt), asc(inboxSources.id))
    .all();
}

export function getSourceRecord(appDb: AppDatabase, sourceId: string): SourceRecord | undefined {
  if (!appDb.db) return undefined;
  return requireDb(appDb).select().from(inboxSources).where(eq(inboxSources.id, sourceId)).get();
}

export function deleteSourceRecord(appDb: AppDatabase, sourceId: string): void {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const record = getSourceRecord(appDb, sourceId);
  if (!record) return;
  db.transaction((txDb) => {
    const refs = record.secretRefsJson && typeof record.secretRefsJson === 'object' && !Array.isArray(record.secretRefsJson)
      ? Object.values(record.secretRefsJson).filter((value): value is string => typeof value === 'string')
      : [];
    for (const ref of refs) {
      txDb.delete(secrets).where(eq(secrets.ref, ref)).run();
    }
    txDb.delete(inboxSources).where(eq(inboxSources.id, sourceId)).run();
  });
}

export function updateSourceRecord(
  appDb: AppDatabase,
  sourceId: string,
  patch: Partial<Omit<SourceRecord, 'id' | 'workspaceId' | 'createdAt'>>,
  now: Date = new Date()
): SourceRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const updated = db
    .update(inboxSources)
    .set({ ...patch, updatedAt: now.toISOString() })
    .where(eq(inboxSources.id, sourceId))
    .returning()
    .get();
  if (!updated) throw new Error(`Source not found: ${sourceId}`);
  return updated;
}

export function findInboxItemByTriple(
  appDb: AppDatabase,
  sourceId: string,
  externalId: string,
  fingerprint: string
): InboxItemRecord | undefined {
  if (!appDb.db) return undefined;
  return requireDb(appDb)
    .select()
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.sourceId, sourceId),
        eq(inboxItems.externalId, externalId),
        eq(inboxItems.fingerprint, fingerprint)
      )
    )
    .get();
}

export function findInboxItemByExternal(
  appDb: AppDatabase,
  sourceId: string,
  externalId: string
): InboxItemRecord | undefined {
  if (!appDb.db) return undefined;
  return requireDb(appDb)
    .select()
    .from(inboxItems)
    .where(and(eq(inboxItems.sourceId, sourceId), eq(inboxItems.externalId, externalId)))
    .orderBy(desc(inboxItems.createdAt), desc(sql`inbox_items.rowid`))
    .get();
}

export interface InsertInboxItemInput {
  id?: string;
  sourceId: string;
  externalId: string;
  fingerprint: string;
  type: string;
  title: string;
  body: string | null;
  url: string | null;
  externalStatus: string | null;
  priority: string | null;
  assignees: string[];
  labels: string[];
  raw: Record<string, unknown> | null;
  dueAt: string | null;
  createdAt?: string;
}

export function insertInboxItemRecord(appDb: AppDatabase, input: InsertInboxItemInput, now: Date = new Date()): InboxItemRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const isoTimestamp = now.toISOString();
  const record: InboxItemRecord = {
    id: input.id ?? uuidv7(now.getTime()),
    sourceId: input.sourceId,
    externalId: input.externalId,
    fingerprint: input.fingerprint,
    type: input.type,
    title: input.title,
    body: input.body,
    url: input.url,
    externalStatus: input.externalStatus,
    priority: input.priority,
    assigneesJson: input.assignees,
    labelsJson: input.labels,
    rawJson: input.raw,
    dueAt: input.dueAt,
    convertedTaskId: null,
    ignoredAt: null,
    createdAt: input.createdAt ?? isoTimestamp,
    updatedAt: isoTimestamp
  };
  db.insert(inboxItems).values(record).run();
  return record;
}

export interface InboxItemWithSource {
  item: InboxItemRecord;
  source: SourceRecord;
}

export function listInboxItemsWithSource(
  appDb: AppDatabase,
  workspaceId: string,
  options: { sourceId?: string; includeIgnored?: boolean } = {}
): InboxItemWithSource[] {
  const db = requireDb(appDb);
  const conditions = [eq(inboxSources.workspaceId, workspaceId)];
  if (options.sourceId !== undefined) conditions.push(eq(inboxItems.sourceId, options.sourceId));
  const rows = db
    .select({ item: inboxItems, source: inboxSources })
    .from(inboxItems)
    .innerJoin(inboxSources, eq(inboxItems.sourceId, inboxSources.id))
    .where(and(...conditions))
    .orderBy(desc(inboxItems.createdAt), desc(sql`inbox_items.rowid`))
    .all();
  return options.includeIgnored === true ? rows : rows.filter((row) => row.item.ignoredAt === null);
}

export function getInboxItemWithSource(appDb: AppDatabase, itemId: string): InboxItemWithSource | undefined {
  if (!appDb.db) return undefined;
  return requireDb(appDb)
    .select({ item: inboxItems, source: inboxSources })
    .from(inboxItems)
    .innerJoin(inboxSources, eq(inboxItems.sourceId, inboxSources.id))
    .where(eq(inboxItems.id, itemId))
    .get();
}

export function updateInboxItemRecord(
  appDb: AppDatabase,
  itemId: string,
  patch: Partial<
    Pick<
      InboxItemRecord,
      | 'fingerprint'
      | 'type'
      | 'title'
      | 'body'
      | 'url'
      | 'externalStatus'
      | 'priority'
      | 'assigneesJson'
      | 'labelsJson'
      | 'rawJson'
      | 'dueAt'
      | 'ignoredAt'
      | 'convertedTaskId'
    >
  >,
  now: Date = new Date()
): InboxItemRecord {
  appDb.assertWritable();
  const updated = requireDb(appDb)
    .update(inboxItems)
    .set({ ...patch, updatedAt: now.toISOString() })
    .where(eq(inboxItems.id, itemId))
    .returning()
    .get();
  if (!updated) throw new Error(`Inbox item not found: ${itemId}`);
  return updated;
}

export function updateInboxItemsFromMapping(
  appDb: AppDatabase,
  sourceId: string,
  compute: (item: InboxItemRecord) => Partial<Pick<InboxItemRecord, 'title' | 'body' | 'url' | 'externalStatus' | 'priority' | 'assigneesJson' | 'labelsJson' | 'dueAt'>>,
  now: Date = new Date()
): number {
  appDb.assertWritable();
  const db = requireDb(appDb);
  let remapped = 0;
  db.transaction((txDb) => {
    const rows = txDb.select().from(inboxItems).where(eq(inboxItems.sourceId, sourceId)).all();
    for (const row of rows) {
      const patch = compute(row);
      if (Object.keys(patch).length === 0) continue;
      txDb
        .update(inboxItems)
        .set({ ...patch, updatedAt: now.toISOString() })
        .where(eq(inboxItems.id, row.id))
        .run();
      remapped += 1;
    }
  });
  return remapped;
}
