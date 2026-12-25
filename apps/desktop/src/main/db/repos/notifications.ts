import { desc, eq } from 'drizzle-orm';
import { AppError, uuidv7 } from '@cotast/core';
import { requireDb, type AppDatabase } from '../database';
import { notifications } from '../schema';

export type NotificationRow = typeof notifications.$inferSelect;

export interface NotificationRecord {
  id: string;
  type: string;
  title: string;
  body: string | null;
  read: boolean;
  targetRoute: string | null;
  createdAt: string;
  readAt: string | null;
}

export interface CreateNotificationRecordInput {
  type: string;
  title: string;
  body?: string | null;
  targetRoute?: string | null;
}

export function mapNotificationRow(row: NotificationRow): NotificationRecord {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    read: row.read,
    targetRoute: row.targetRoute,
    createdAt: row.createdAt,
    readAt: row.readAt
  };
}

export function insertNotification(
  appDb: AppDatabase,
  input: CreateNotificationRecordInput,
  now: Date = new Date()
): NotificationRecord {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const type = input.type.trim();
  const title = input.title.trim();
  if (type.length === 0 || title.length === 0) {
    throw new AppError('VALIDATION_FAILED', '通知类型与标题不能为空');
  }
  const record: NotificationRecord = {
    id: uuidv7(now.getTime()),
    type,
    title,
    body: input.body ?? null,
    read: false,
    targetRoute: input.targetRoute ?? null,
    createdAt: now.toISOString(),
    readAt: null
  };
  db.insert(notifications)
    .values({
      id: record.id,
      type: record.type,
      title: record.title,
      body: record.body,
      read: false,
      targetRoute: record.targetRoute,
      createdAt: record.createdAt,
      readAt: null
    })
    .run();
  return record;
}

export interface ListNotificationsOptions {
  limit?: number;
  unreadOnly?: boolean;
}

export function listNotifications(
  appDb: AppDatabase,
  options: ListNotificationsOptions = {}
): NotificationRecord[] {
  const db = requireDb(appDb);
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 50), 1), 200);
  const query = db
    .select()
    .from(notifications)
    .where(options.unreadOnly ? eq(notifications.read, false) : undefined)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit);
  return query.all().map(mapNotificationRow);
}

export function markNotificationRead(
  appDb: AppDatabase,
  id: string,
  now: Date = new Date()
): NotificationRecord | null {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const row = db.select().from(notifications).where(eq(notifications.id, id)).get();
  if (!row) return null;
  if (row.read) return mapNotificationRow(row);
  const readAt = now.toISOString();
  db.update(notifications).set({ read: true, readAt }).where(eq(notifications.id, id)).run();
  return { ...mapNotificationRow(row), read: true, readAt };
}

export function markAllNotificationsRead(appDb: AppDatabase, now: Date = new Date()): number {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const unread = db
    .select({ id: notifications.id })
    .from(notifications)
    .where(eq(notifications.read, false))
    .all();
  if (unread.length === 0) return 0;
  const readAt = now.toISOString();
  db.update(notifications).set({ read: true, readAt }).where(eq(notifications.read, false)).run();
  return unread.length;
}

export function countUnreadNotifications(appDb: AppDatabase): number {
  const db = requireDb(appDb);
  return db
    .select({ id: notifications.id })
    .from(notifications)
    .where(eq(notifications.read, false))
    .all().length;
}
