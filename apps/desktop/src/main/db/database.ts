import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { AppError, type DbStatus } from '@cotast/core';
import { createBackup, ensureDailyBackup } from './backup';
import * as schema from './schema';

export const DB_FILE_NAME = 'cotast.db';
export const BACKUPS_DIR_NAME = 'backups';
export const MIGRATIONS_TABLE = '__drizzle_migrations';

export type CoTastDb = BetterSQLite3Database<typeof schema>;

export interface AppDatabase {
  readonly dataDir: string;
  readonly dbPath: string;
  readonly backupsDir: string;
  readonly status: DbStatus;
  readonly error: string | null;
  readonly sqlite: Database.Database | null;
  readonly db: CoTastDb | null;
  close(): void;
  assertWritable(): void;
}

export interface OpenAppDatabaseOptions {
  dataDir: string;
  migrationsFolder: string;
  now?: () => Date;
  logger?: { warn(message: string): void };
}

interface MigrationJournalEntry {
  when: number;
  tag: string;
}

function readJournalEntries(migrationsFolder: string): MigrationJournalEntry[] {
  const journalPath = join(migrationsFolder, 'meta', '_journal.json');
  if (!existsSync(journalPath)) {
    throw new Error('缺少 Drizzle 迁移清单 meta/_journal.json');
  }
  const raw = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries?: unknown };
  if (!Array.isArray(raw.entries)) {
    throw new Error('Drizzle 迁移清单格式无效');
  }
  return raw.entries
    .filter((entry): entry is { when: number; tag: string } => {
      if (typeof entry !== 'object' || entry === null) return false;
      const record = entry as Record<string, unknown>;
      return typeof record['when'] === 'number' && typeof record['tag'] === 'string';
    })
    .map((entry) => ({ when: entry.when, tag: entry.tag }));
}

export function countPendingMigrations(sqlite: Database.Database, migrationsFolder: string): number {
  const entries = readJournalEntries(migrationsFolder);
  if (entries.length === 0) {
    return 0;
  }
  const hasTable = sqlite
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(MIGRATIONS_TABLE) as { present: number } | undefined;
  if (!hasTable) {
    return entries.length;
  }
  const row = sqlite.prepare(`SELECT MAX(created_at) AS maxApplied FROM ${MIGRATIONS_TABLE}`).get() as
    | { maxApplied: number | null }
    | undefined;
  const maxApplied = Number(row?.maxApplied ?? 0);
  return entries.filter((entry) => entry.when > maxApplied).length;
}

function applyWritePragmas(sqlite: Database.Database): void {
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.pragma('synchronous = NORMAL');
}

function applyReadOnlyPragmas(sqlite: Database.Database): void {
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
}

export function requireDb(appDb: AppDatabase): CoTastDb {
  if (!appDb.db) {
    throw new AppError('DB_UNAVAILABLE', '数据库不可用');
  }
  return appDb.db;
}

export function openAppDatabase(options: OpenAppDatabaseOptions): AppDatabase {
  const dataDir = options.dataDir;
  const backupsDir = join(dataDir, BACKUPS_DIR_NAME);
  const dbPath = join(dataDir, DB_FILE_NAME);
  const now = options.now ?? ((): Date => new Date());
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(backupsDir, { recursive: true });
  const existed = existsSync(dbPath);

  const makeHandle = (status: DbStatus, sqlite: Database.Database | null, error: string | null): AppDatabase => {
    let currentSqlite = sqlite;
    const db = sqlite ? drizzle(sqlite, { schema }) : null;
    return {
      dataDir,
      dbPath,
      backupsDir,
      status,
      error,
      get sqlite() {
        return currentSqlite;
      },
      db,
      close() {
        if (currentSqlite) {
          try {
            currentSqlite.close();
          } catch {
            // Closing an already broken handle is best-effort.
          }
          currentSqlite = null;
        }
      },
      assertWritable() {
        if (status === 'ready') return;
        if (status === 'readonly') {
          throw new AppError('DB_READ_ONLY', '数据库处于只读模式，无法保存修改');
        }
        throw new AppError('DB_UNAVAILABLE', '数据库不可用，无法保存修改');
      }
    };
  };

  let sqlite: Database.Database | null = null;
  try {
    sqlite = new Database(dbPath);
    applyWritePragmas(sqlite);
    const pending = countPendingMigrations(sqlite, options.migrationsFolder);
    if (pending > 0 && existed) {
      createBackup(sqlite, backupsDir, 'premigrate', now());
    }
    migrate(drizzle(sqlite, { schema }), { migrationsFolder: options.migrationsFolder });
    try {
      ensureDailyBackup(sqlite, backupsDir, now());
    } catch (backupError) {
      options.logger?.warn(
        `daily backup skipped: ${backupError instanceof Error ? backupError.name : 'unknown error'}`
      );
    }
    return makeHandle('ready', sqlite, null);
  } catch (startupError) {
    options.logger?.warn(
      `database startup failed: ${startupError instanceof Error ? startupError.name : 'unknown error'}`
    );
    if (sqlite) {
      try {
        sqlite.close();
      } catch {
        // ignore close failure after a failed migration
      }
    }
    try {
      const readOnly = new Database(dbPath, { readonly: true, fileMustExist: true });
      applyReadOnlyPragmas(readOnly);
      return makeHandle('readonly', readOnly, '数据库迁移失败，已以只读模式启动');
    } catch {
      return makeHandle('unavailable', null, '数据库不可用');
    }
  }
}
