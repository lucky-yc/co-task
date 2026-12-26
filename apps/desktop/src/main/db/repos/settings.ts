import { eq } from 'drizzle-orm';
import { AppError } from '@cotask/core';
import { requireDb, type AppDatabase } from '../database';
import { settings } from '../schema';

export interface SettingsRepo {
  get(key: string): unknown;
  set(key: string, value: unknown, now?: Date): void;
}

export function createSettingsRepo(appDb: AppDatabase): SettingsRepo {
  return {
    get(key: string): unknown {
      if (!appDb.db) {
        return undefined;
      }
      try {
        const row = appDb.db.select({ valueJson: settings.valueJson }).from(settings).where(eq(settings.key, key)).get();
        return row?.valueJson;
      } catch {
        return undefined;
      }
    },
    set(key: string, value: unknown, now: Date = new Date()): void {
      appDb.assertWritable();
      const db = requireDb(appDb);
      if (key.length === 0) {
        throw new AppError('VALIDATION_FAILED', '设置键不能为空');
      }
      let serialized: string | undefined;
      try {
        serialized = JSON.stringify(value);
      } catch {
        serialized = undefined;
      }
      if (serialized === undefined) {
        throw new AppError('VALIDATION_FAILED', '设置值必须可序列化为 JSON');
      }
      const updatedAt = now.toISOString();
      db.insert(settings)
        .values({ key, valueJson: value, updatedAt })
        .onConflictDoUpdate({ target: settings.key, set: { valueJson: value, updatedAt } })
        .run();
    }
  };
}
