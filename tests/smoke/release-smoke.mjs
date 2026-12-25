import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchAppSmoke, makeChecker, repoRoot, runNodeWithTimeout, writeEvidence } from './lib/common.mjs';
import { startStaticServer } from './lib/static-server.mjs';

const checker = makeChecker();
const { check } = checker;
const startedAt = new Date().toISOString();
const releaseRoot = join(repoRoot, 'release');
const reuse = process.env['COTAST_SMOKE_REUSE_RELEASE'] === '1';
const tempDir = mkdtempSync(join(tmpdir(), 'cotast-release-smoke-'));

function sha512Base64(file) {
  const hash = createHash('sha512');
  hash.update(readFileSync(file));
  return hash.digest('base64');
}

function parseLatestYml(text) {
  const version = /^version:\s*(\S+)\s*$/m.exec(text)?.[1] ?? null;
  const path = /^path:\s*(\S+)\s*$/m.exec(text)?.[1] ?? null;
  const sha512 = /\bsha512:\s*(\S+)\s*$/m.exec(text)?.[1] ?? null;
  const size = /\bsize:\s*(\d+)\s*$/m.exec(text)?.[1] ?? null;
  return { version, path, sha512, size: size !== null ? Number(size) : null };
}

function findReusableDir(version) {
  const envKey = `COTAST_RELEASE_DIR_V${version.replace(/\./g, '')}`;
  const fromEnv = process.env[envKey];
  const exeName = `CoTast-Setup-${version}.exe`;
  if (fromEnv && existsSync(join(fromEnv, exeName))) return fromEnv;
  if (!existsSync(releaseRoot)) return null;
  const escaped = version.replace(/\./g, '\\.');
  const pattern = new RegExp(`^v${escaped}(?:-r\\d+)?$`);
  const candidates = readdirSync(releaseRoot)
    .filter((name) => pattern.test(name) && existsSync(join(releaseRoot, name, exeName)))
    .map((name) => ({ dir: join(releaseRoot, name), mtime: statSync(join(releaseRoot, name, exeName)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return candidates[0]?.dir ?? null;
}

async function buildVersion(version) {
  const result = await runNodeWithTimeout(['scripts/package-win.mjs', `--version=${version}`], {
    cwd: repoRoot,
    timeoutMs: 600000
  });
  const match = /PACKAGE_WIN_OK version=\S+ output=([^\r\n]+)/.exec(result.stdout);
  const tail = (result.stdout + result.stderr).trim().split(/\r?\n/).slice(-6).join(' | ');
  if (result.code !== 0 || !match) {
    return { ok: false, dir: null, detail: { code: result.code, signal: result.signal, tail: tail.slice(0, 800) } };
  }
  const rel = match[1].trim().replace(/\\/g, '/');
  const dir = join(repoRoot, rel);
  return { ok: true, dir, detail: { code: result.code, output: rel } };
}

function verifyArtifacts(version, dir) {
  const exe = join(dir, `CoTast-Setup-${version}.exe`);
  const blockmap = `${exe}.blockmap`;
  const latestYml = join(dir, 'latest.yml');
  const unpackedExe = join(dir, 'win-unpacked', 'CoTast.exe');
  const asar = join(dir, 'win-unpacked', 'resources', 'app.asar');
  const unpackedNative = join(
    dir,
    'win-unpacked',
    'resources',
    'app.asar.unpacked',
    'node_modules',
    'better-sqlite3',
    'prebuilds',
    'win32-x64.node'
  );
  const present = {
    exe: existsSync(exe),
    blockmap: existsSync(blockmap),
    latestYml: existsSync(latestYml),
    unpackedExe: existsSync(unpackedExe),
    asar: existsSync(asar),
    unpackedNative: existsSync(unpackedNative)
  };
  check(`artifacts-present-${version}`, Object.values(present).every(Boolean), present);
  if (!present.exe || !present.latestYml) return { exe, unpackedExe, latest: null };
  const latest = parseLatestYml(readFileSync(latestYml, 'utf8'));
  const exeStat = statSync(exe);
  const actualSha = sha512Base64(exe);
  check(
    `latest-yml-matches-artifact-${version}`,
    latest.version === version &&
      latest.path === `CoTast-Setup-${version}.exe` &&
      latest.sha512 === actualSha &&
      latest.size === exeStat.size &&
      exeStat.size > 100 * 1024 * 1024,
    { latestVersion: latest.version, latestPath: latest.path, shaMatches: latest.sha512 === actualSha, latestSize: latest.size, actualSize: exeStat.size }
  );
  return { exe, unpackedExe, latest, unpackedNative };
}

const dirs = {};
const artifacts = {};

try {
  // 1) obtain v0.0.1 and v0.0.2 build outputs
  for (const version of ['0.0.1', '0.0.2']) {
    let dir = reuse ? findReusableDir(version) : null;
    let buildInfo = { reused: Boolean(dir), dir };
    if (!dir) {
      const built = await buildVersion(version);
      check(`package-win-${version}`, built.ok, built.detail);
      dir = built.dir;
      buildInfo = { reused: false, dir, ...built.detail };
    } else {
      check(`package-win-${version}`, true, { reused: true, dir });
    }
    dirs[version] = dir;
    buildInfo.dir = dir;
    artifacts[version] = buildInfo;
  }

  if (dirs['0.0.1'] && dirs['0.0.2']) {
    const a1 = verifyArtifacts('0.0.1', dirs['0.0.1']);
    const a2 = verifyArtifacts('0.0.2', dirs['0.0.2']);

    if (a1.unpackedExe && existsSync(a1.unpackedExe) && a2.latest && existsSync(a2.exe)) {
      // 2) packaged app loads better-sqlite3 from asar.unpacked (proposal §8.4 #9 / M0 #9)
      {
        const outFile = join(tempDir, 'packaged-sqlite.json');
        const launched = await launchAppSmoke({
          command: a1.unpackedExe,
          args: [],
          env: { COTAST_SMOKE_SQLITE_OUT: outFile },
          sentinelPath: outFile,
          timeoutMs: 60000
        });
        const sqlite = launched.sentinel;
        check(
          'packaged-better-sqlite3-loads',
          Boolean(sqlite) &&
            sqlite.ok === true &&
            sqlite.packaged === true &&
            sqlite.electron === '45.8.2' &&
            sqlite.row?.name === 'packaged-better-sqlite3' &&
            sqlite.fts5 === true &&
            sqlite.journalMode === 'wal' &&
            sqlite.ftsRow === 'packaged better sqlite full text search' &&
            typeof sqlite.sqliteVersion === 'string',
          sqlite ?? { found: launched.found, exit: launched.exitInfo, stderr: launched.stderr.slice(-400) }
        );
        if (sqlite) writeEvidence('packaged-sqlite.json', sqlite);
      }

      // 3) local update feed: v0.0.1 app against v0.0.1 feed -> up-to-date
      {
        const server = await startStaticServer(dirs['0.0.1']);
        try {
          const outDir = join(tempDir, 'up-to-date');
          mkdirSync(outDir, { recursive: true });
          const sentinelPath = join(outDir, 'update-smoke.json');
          const launched = await launchAppSmoke({
            command: a1.unpackedExe,
            args: [],
            env: {
              COTAST_UPDATE_SMOKE_FEED: `${server.url}/`,
              COTAST_UPDATE_SMOKE_OUT: outDir,
              COTAST_UPDATE_SMOKE_EXIT: '1'
            },
            sentinelPath,
            timeoutMs: 90000
          });
          const sentinel = launched.sentinel;
          const eventTypes = (sentinel?.events ?? []).map((event) => event.type);
          check(
            'update-feed-up-to-date',
            Boolean(sentinel) &&
              sentinel.status === 'up-to-date' &&
              sentinel.appVersion === '0.0.1' &&
              eventTypes.includes('checking-for-update') &&
              eventTypes.includes('update-not-available'),
            sentinel ?? { found: launched.found, exit: launched.exitInfo, stderr: launched.stderr.slice(-400) }
          );
          check(
            'update-feed-up-to-date-requests',
            server.requests.some((request) => request.method === 'GET' && request.path.split('?')[0] === '/latest.yml'),
            { requests: server.requests.map((r) => `${r.method} ${r.path}`).slice(0, 10) }
          );
          if (sentinel) writeEvidence('update-up-to-date.json', sentinel);
        } finally {
          await server.close();
        }
      }

      // 4) local update feed: v0.0.1 app against v0.0.2 feed -> update available + downloaded + sha512 verified
      {
        // clear any pending update cached by earlier runs so the download really goes through the local feed
        let cacheCleared = true;
        const updaterCacheDir = process.platform === 'win32' && process.env['LOCALAPPDATA'] ? join(process.env['LOCALAPPDATA'], '@cotastdesktop-updater') : null;
        if (updaterCacheDir && existsSync(updaterCacheDir)) {
          try {
            rmSync(join(updaterCacheDir, 'pending'), { recursive: true, force: true });
            rmSync(join(updaterCacheDir, 'installer.exe'), { force: true });
            rmSync(join(updaterCacheDir, 'current.blockmap'), { force: true });
          } catch {
            cacheCleared = false;
          }
        }
        check('updater-cache-cleared-before-download', cacheCleared, { updaterCacheDir: updaterCacheDir ?? 'n/a' });
        const server = await startStaticServer(dirs['0.0.2']);
        try {
          const outDir = join(tempDir, 'downloaded');
          mkdirSync(outDir, { recursive: true });
          const sentinelPath = join(outDir, 'update-smoke.json');
          const launched = await launchAppSmoke({
            command: a1.unpackedExe,
            args: [],
            env: {
              COTAST_UPDATE_SMOKE_FEED: `${server.url}/`,
              COTAST_UPDATE_SMOKE_OUT: outDir,
              COTAST_UPDATE_SMOKE_EXIT: '1'
            },
            sentinelPath,
            timeoutMs: 180000,
            killGraceMs: 10000
          });
          const sentinel = launched.sentinel;
          const eventTypes = (sentinel?.events ?? []).map((event) => event.type);
          const downloadedFile = sentinel?.downloadedFile ?? null;
          const downloadedSha = downloadedFile && existsSync(downloadedFile) ? sha512Base64(downloadedFile) : null;
          check(
            'update-feed-detects-and-downloads-0.0.2',
            Boolean(sentinel) &&
              sentinel.status === 'downloaded' &&
              sentinel.appVersion === '0.0.1' &&
              sentinel.newVersion === '0.0.2' &&
              eventTypes.includes('checking-for-update') &&
              eventTypes.includes('update-available') &&
              eventTypes.includes('update-downloaded') &&
              typeof downloadedFile === 'string' &&
              existsSync(downloadedFile) &&
              downloadedSha === a2.latest.sha512,
            {
              status: sentinel?.status,
              appVersion: sentinel?.appVersion,
              newVersion: sentinel?.newVersion,
              events: eventTypes,
              downloadedFile,
              downloadedShaMatches: downloadedSha === a2.latest.sha512,
              error: sentinel?.error
            }
          );
          const requestedPaths = server.requests.map((request) => `${request.method} ${request.path.split('?')[0]}`);
          check(
            'update-feed-requests-latest-yml-and-exe',
            server.requests.some((request) => request.path.split('?')[0] === '/latest.yml') &&
              server.requests.some((request) => request.path.split('?')[0] === '/CoTast-Setup-0.0.2.exe'),
            { requests: requestedPaths.slice(0, 12) }
          );
          if (sentinel) writeEvidence('update-downloaded.json', sentinel);
        } finally {
          await server.close();
        }
      }
    } else {
      check('packaged-updater-smoke-prerequisites', false, { unpackedExe: a1.unpackedExe, latest002: Boolean(a2.latest) });
    }
  } else {
    check('release-builds-available', false, { dirs });
  }
} catch (error) {
  check('unexpected-error', false, { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined });
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

const evidence = {
  passed: checker.passed,
  startedAt,
  finishedAt: new Date().toISOString(),
  platform: process.platform === 'win32' ? 'win32 (Windows 11)' : process.platform,
  signed: false,
  artifacts,
  checks: checker.checks,
  verifiedScope: [
    'unsigned NSIS installer artifacts for v0.0.1 and v0.0.2 with local generic update feed (127.0.0.1)',
    'v0.0.1 unpacked app detects up-to-date against v0.0.1 feed',
    'v0.0.1 unpacked app detects v0.0.2, downloads installer from feed, sha512 matches latest.yml',
    'packaged app loads better-sqlite3 native prebuild from app.asar.unpacked'
  ],
  unverifiedGaps: [
    'Windows Authenticode signing: NOT verified (unsigned; requires user code-signing certificate)',
    'Apple Developer ID signing + notarization + stapling: NOT verified (no macOS 13+ machine / Apple certificate)',
    'Installer upgrade install/restart (quitAndInstall) from packaged update feed: NOT verified in this environment (prior manual attempt exited without installing)',
    'Silent NSIS install (/S) succeeded manually once; uninstaller hung in this environment (Un_A.exe) and was cleaned up manually',
    'Real update staging/CDN and NSIS delta (blockmap) update: NOT verified (local generic feed only)'
  ]
};
const file = writeEvidence('release-smoke.json', evidence);
console.log(`RELEASE_SMOKE ${JSON.stringify({ passed: evidence.passed, total: checker.checks.length, failed: checker.failed(), evidence: file })}`);
process.exit(evidence.passed ? 0 : 1);
