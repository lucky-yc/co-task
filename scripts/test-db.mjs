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

const tempDir = mkdtempSync(join(tmpdir(), 'cotast-test-db-'));
const outPath = join(tempDir, 'sqlite-smoke.json');

let result;
let payload;
try {
  result = await launchAppSmoke({
    command: resolveElectronBinary(),
    args: [entry],
    cwd: desktopDir,
    env: { COTAST_SMOKE_SQLITE_OUT: outPath },
    sentinelPath: outPath,
    timeoutMs: 60000
  });
  if (result.found) {
    try {
      payload = JSON.parse(readFileSync(outPath, 'utf8'));
    } catch {
      payload = null;
    }
  }
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

const checks = [
  {
    name: 'electron-sqlite-smoke-completed',
    passed: result?.found === true && payload !== null && payload.ok === true,
    detail: payload?.error ?? result?.exitInfo ?? null
  },
  {
    name: 'runs-inside-electron',
    passed:
      typeof payload?.electron === 'string' &&
      payload.electron.startsWith('45.') &&
      typeof payload?.modules === 'string',
    detail: { electron: payload?.electron, node: payload?.node, modules: payload?.modules }
  },
  {
    name: 'unpackaged-dev-executable',
    passed: payload?.packaged === false,
    detail: { packaged: payload?.packaged, executablePath: payload?.executablePath }
  },
  {
    name: 'sqlite-wal-journal-mode',
    passed: payload?.journalMode === 'wal'
  },
  {
    name: 'sqlite-fts5-compiled-and-queryable',
    passed:
      payload?.fts5 === true &&
      payload?.ftsRow === 'packaged better sqlite full text search'
  },
  {
    name: 'sqlite-table-roundtrip',
    passed: payload?.row?.id === 1 && payload?.row?.name === 'packaged-better-sqlite3'
  }
];
const failed = checks.filter((check) => !check.passed);
const summary = {
  passed: failed.length === 0,
  cwd: repoRoot,
  checks,
  failed: failed.map((check) => check.name),
  sentinel: payload
};
console.log(`TEST_DB ${JSON.stringify(summary)}`);
process.exit(summary.passed ? 0 : 1);
