import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  desktopDir,
  launchAppSmoke,
  repoRoot,
  resolveElectronBinary
} from '../tests/smoke/lib/common.mjs';

const entry = join(desktopDir, 'out', 'main', 'index.js');
if (!existsSync(entry)) {
  console.error(`test:db requires a built desktop app. Run "corepack pnpm build" first (missing ${entry}).`);
  process.exit(1);
}

function parseJson(filePath) {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

const tempDir = mkdtempSync(join(tmpdir(), 'cotast-test-db-'));
const sqliteOutPath = join(tempDir, 'sqlite-smoke.json');
const dbOutPath = join(tempDir, 'db-smoke.json');

let sqliteResult;
let sqlitePayload;
let dbResult;
let dbPayload;
try {
  sqliteResult = await launchAppSmoke({
    command: resolveElectronBinary(),
    args: [entry],
    cwd: desktopDir,
    env: { COTAST_SMOKE_SQLITE_OUT: sqliteOutPath },
    sentinelPath: sqliteOutPath,
    timeoutMs: 60000
  });
  sqlitePayload = sqliteResult.found ? parseJson(sqliteOutPath) : null;

  dbResult = await launchAppSmoke({
    command: resolveElectronBinary(),
    args: [entry],
    cwd: desktopDir,
    env: { COTAST_SMOKE_DB_OUT: dbOutPath },
    sentinelPath: dbOutPath,
    timeoutMs: 120000
  });
  dbPayload = dbResult.found ? parseJson(dbOutPath) : null;
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

const dbChecks = Array.isArray(dbPayload?.checks)
  ? dbPayload.checks.map((check) => ({
      name: `db-${check.name}`,
      passed: check.passed === true,
      ...(check.detail !== undefined ? { detail: check.detail } : {})
    }))
  : [];

const checks = [
  {
    name: 'electron-sqlite-smoke-completed',
    passed: sqliteResult?.found === true && sqlitePayload !== null && sqlitePayload.ok === true,
    detail: sqlitePayload?.error ?? sqliteResult?.exitInfo ?? null
  },
  {
    name: 'runs-inside-electron',
    passed:
      typeof sqlitePayload?.electron === 'string' &&
      sqlitePayload.electron.startsWith('45.') &&
      typeof sqlitePayload?.modules === 'string',
    detail: { electron: sqlitePayload?.electron, node: sqlitePayload?.node, modules: sqlitePayload?.modules }
  },
  {
    name: 'unpackaged-dev-executable',
    passed: sqlitePayload?.packaged === false,
    detail: { packaged: sqlitePayload?.packaged, executablePath: sqlitePayload?.executablePath }
  },
  {
    name: 'sqlite-wal-journal-mode',
    passed: sqlitePayload?.journalMode === 'wal'
  },
  {
    name: 'sqlite-fts5-compiled-and-queryable',
    passed:
      sqlitePayload?.fts5 === true &&
      sqlitePayload?.ftsRow === 'packaged better sqlite full text search'
  },
  {
    name: 'sqlite-table-roundtrip',
    passed: sqlitePayload?.row?.id === 1 && sqlitePayload?.row?.name === 'packaged-better-sqlite3'
  },
  {
    name: 'db-smoke-completed',
    passed: dbResult?.found === true && dbPayload !== null && dbPayload.ok === true,
    detail: dbPayload?.error ?? dbPayload?.failed ?? dbResult?.exitInfo ?? null
  },
  ...dbChecks
];
const failed = checks.filter((check) => !check.passed);
const summary = {
  passed: failed.length === 0,
  cwd: repoRoot,
  checks,
  failed: failed.map((check) => check.name),
  sentinel: sqlitePayload,
  dbSentinel: dbPayload
};
console.log(`TEST_DB ${JSON.stringify(summary)}`);
process.exit(summary.passed ? 0 : 1);
