import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';

export const BACKUP_RETENTION = 7;
export type BackupKind = 'daily' | 'premigrate' | 'manual';

export interface BackupFileInfo {
  name: string;
  path: string;
  size: number;
  createdAtMs: number;
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

function dayStamp(now: Date): string {
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
}

function timestampStamp(now: Date): string {
  return `${dayStamp(now)}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}${pad(now.getUTCMilliseconds(), 3)}Z`;
}

export function listBackups(backupsDir: string): BackupFileInfo[] {
  if (!existsSync(backupsDir)) {
    return [];
  }
  return readdirSync(backupsDir)
    .filter((name) => name.endsWith('.db'))
    .map((name) => {
      const filePath = join(backupsDir, name);
      const stats = statSync(filePath);
      return { name, path: filePath, size: stats.size, createdAtMs: stats.mtimeMs };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function pruneBackups(backupsDir: string, keep: number = BACKUP_RETENTION): string[] {
  const files = listBackups(backupsDir);
  const excess = Math.max(0, files.length - Math.max(0, keep));
  const removed: string[] = [];
  for (const file of files.slice(0, excess)) {
    rmSync(file.path, { force: true });
    removed.push(file.name);
  }
  return removed;
}

export function createBackup(
  sqlite: Database.Database,
  backupsDir: string,
  kind: BackupKind,
  now: Date = new Date()
): string {
  mkdirSync(backupsDir, { recursive: true });
  let destination: string;
  if (kind === 'daily') {
    destination = join(backupsDir, `cotask-${dayStamp(now)}-daily.db`);
    if (existsSync(destination)) {
      pruneBackups(backupsDir);
      return destination;
    }
  } else {
    const base = `cotask-${timestampStamp(now)}-${kind}`;
    destination = join(backupsDir, `${base}.db`);
    let counter = 1;
    while (existsSync(destination)) {
      destination = join(backupsDir, `${base}-${counter}.db`);
      counter += 1;
    }
  }
  sqlite.prepare('VACUUM INTO ?').run(destination);
  pruneBackups(backupsDir);
  return destination;
}

export function ensureDailyBackup(
  sqlite: Database.Database,
  backupsDir: string,
  now: Date = new Date()
): string | null {
  const destination = join(backupsDir, `cotask-${dayStamp(now)}-daily.db`);
  if (existsSync(destination)) {
    return null;
  }
  return createBackup(sqlite, backupsDir, 'daily', now);
}
