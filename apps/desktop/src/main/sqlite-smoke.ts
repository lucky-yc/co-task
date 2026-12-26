import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import Database from 'better-sqlite3';

export function runSqliteSmoke(outPath: string): void {
  let ok = false;
  let error: string | undefined;
  let detail: Record<string, unknown> = {};
  const workDir = mkdtempSync(join(tmpdir(), 'cotask-sqlite-smoke-'));
  try {
    const db = new Database(join(workDir, 'smoke.db'));
    try {
      const version = db.prepare('SELECT sqlite_version() AS v').get() as { v: string };
      const fts = db.prepare("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS fts5").get() as { fts5: number };
      const journal = db.pragma('journal_mode = WAL') as Array<{ journal_mode: string }>;
      const journalMode = journal[0]?.journal_mode?.toLowerCase() ?? '';
      db.exec('CREATE TABLE smoke (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
      db.exec('CREATE VIRTUAL TABLE smoke_fts USING fts5(name)');
      db.prepare('INSERT INTO smoke (id, name) VALUES (?, ?)').run(1, 'packaged-better-sqlite3');
      db.prepare('INSERT INTO smoke_fts (name) VALUES (?)').run('packaged better sqlite full text search');
      const row = db.prepare('SELECT id, name FROM smoke').get() as { id: number; name: string };
      const ftsRow = db.prepare("SELECT name FROM smoke_fts WHERE smoke_fts MATCH 'full'").get() as
        | { name: string }
        | undefined;
      detail = {
        sqliteVersion: version.v,
        fts5: Boolean(fts.fts5),
        journalMode,
        row,
        ftsRow: ftsRow?.name ?? null
      };
      ok =
        Boolean(fts.fts5) &&
        journalMode === 'wal' &&
        row.name === 'packaged-better-sqlite3' &&
        ftsRow?.name === 'packaged better sqlite full text search';
    } finally {
      db.close();
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.stack ?? caught.message : String(caught);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
  const payload = {
    ok,
    electron: process.versions.electron,
    node: process.versions.node,
    modules: process.versions.modules,
    packaged: app.isPackaged,
    executablePath: app.getPath('exe'),
    ...detail,
    ...(error !== undefined ? { error } : {})
  };
  try {
    writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  } catch {
    // fall through to exit code
  }
  app.exit(ok ? 0 : 1);
}
