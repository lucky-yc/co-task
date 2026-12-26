import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { launchAppSmoke, makeChecker, repoRoot, runNodeWithTimeout, sleep, writeEvidence } from './lib/common.mjs';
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

const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
// Electron 45 emits a 9-byte fuse wire; @electron/fuses 1.8.0 configures bytes 0-7.
const EXPECTED_FUSE_STATES = [48, 49, 48, 48, 49, 49, 48, 48];

function readElectronFuses(exePath) {
  const binary = readFileSync(exePath);
  const index = binary.indexOf(FUSE_SENTINEL);
  if (index === -1) return null;
  const position = index + FUSE_SENTINEL.length;
  const version = binary[position];
  const length = binary[position + 1];
  const states = [...binary.subarray(position + 2, position + 2 + length)];
  return { version, length, states };
}

function runBundledBridgeHandshake(dir) {
  const bridgeDir = join(dir, 'win-unpacked', 'resources', 'mcp-bridge');
  const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const nodePath = join(bridgeDir, nodeName);
  const cliPath = join(bridgeDir, 'cli.mjs');
  if (!existsSync(nodePath) || !existsSync(cliPath)) {
    return Promise.resolve({ ok: false, reason: 'bridge-files-missing', nodePath, cliPath });
  }
  return new Promise((resolvePromise) => {
    const child = spawn(nodePath, [cliPath], {
      cwd: bridgeDir,
      env: { ...process.env, COTAST_RPC_URL: 'http://127.0.0.1:1', COTAST_SESSION_TOKEN: 'smoke-token' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // already exited
      }
      resolvePromise({ ...result, stdout: stdout.slice(0, 4000), stderr: stderr.slice(0, 1000) });
    };
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), 15000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => finish({ ok: false, reason: String(error) }));
    child.on('exit', (code, signal) => {
      const initialized = stdout.includes('"serverInfo":{"name":"cotast"');
      const tools = stdout.includes('"tools":[') && stdout.includes('"name":"task_create"');
      finish({ ok: code === 0 && initialized && tools, code, signal, initialized, tools });
    });
    setTimeout(() => {
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'release-smoke', version: '1.0' } }
        })}\n`
      );
    }, 100);
    setTimeout(() => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
      child.stdin.end();
    }, 900);
  });
}

function runBundledBridgeToolCall({ bridgeDir, rpcUrl, sessionToken }) {
  const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const nodePath = join(bridgeDir, nodeName);
  const cliPath = join(bridgeDir, 'cli.mjs');
  if (!existsSync(nodePath) || !existsSync(cliPath)) {
    return Promise.resolve({ ok: false, reason: 'bridge-files-missing' });
  }
  const redact = (text) => String(text ?? '').split(sessionToken).join('[REDACTED]');
  return new Promise((resolvePromise) => {
    const child = spawn(nodePath, [cliPath], {
      cwd: bridgeDir,
      env: { ...process.env, COTAST_RPC_URL: rpcUrl, COTAST_SESSION_TOKEN: sessionToken },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdoutBuffer = '';
    let stderr = '';
    let settled = false;
    let initialized = false;
    let toolCallOk = false;
    let taskCount = null;
    let auditIdPresent = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // already exited
      }
      resolvePromise({
        ...result,
        initialized,
        toolCallOk,
        taskCount,
        auditIdPresent,
        stderr: redact(stderr).slice(0, 1000)
      });
    };
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), 20000);
    const handleMessage = (rawLine) => {
      let message;
      try {
        message = JSON.parse(rawLine);
      } catch {
        return;
      }
      if (message.id === 1 && !initialized) {
        initialized = message.result?.serverInfo?.name === 'cotast';
        if (!initialized) {
          finish({ ok: false, reason: 'initialize-unexpected' });
          return;
        }
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
        child.stdin.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'task_list', arguments: { limit: 5 } }
          })}\n`
        );
        return;
      }
      if (message.id === 2) {
        const content = Array.isArray(message.result?.content) ? message.result.content : [];
        const textEntry = content.find((entry) => entry && entry.type === 'text');
        let payload;
        try {
          payload = typeof textEntry?.text === 'string' ? JSON.parse(textEntry.text) : null;
        } catch {
          payload = null;
        }
        auditIdPresent = typeof payload?.auditId === 'string' && payload.auditId.length > 0;
        taskCount = Array.isArray(payload?.tasks) ? payload.tasks.length : null;
        toolCallOk = message.result?.isError !== true && auditIdPresent && Array.isArray(payload?.tasks);
        finish({ ok: toolCallOk, reason: toolCallOk ? undefined : 'task-list-response-invalid' });
      }
    };
    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString('utf8');
      let newlineIndex = stdoutBuffer.indexOf('\n');
      while (newlineIndex >= 0) {
        const line = stdoutBuffer.slice(0, newlineIndex).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        if (line.length > 0) handleMessage(line);
        newlineIndex = stdoutBuffer.indexOf('\n');
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => finish({ ok: false, reason: String(error) }));
    child.on('exit', (code) => finish({ ok: false, reason: `exited-before-tool-call-${code ?? 'null'}` }));
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'release-smoke', version: '1.0' } }
      })}\n`
    );
  });
}

async function runPackagedBridgeLoopback(unpackedExe, outDir) {
  const outPath = join(outDir, 'bridge-probe.json');
  const bridgeDir = join(dirname(unpackedExe), 'resources', 'mcp-bridge');
  const child = spawn(unpackedExe, [`--cotast-smoke-bridge-out=${outPath}`], {
    cwd: dirname(unpackedExe),
    env: { ...process.env },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true
  });
  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  let exitInfo = null;
  let killed = false;
  const exitPromise = new Promise((resolveExit) => {
    child.on('exit', (code, signal) => {
      exitInfo = { code, signal };
      resolveExit(exitInfo);
    });
    child.on('error', (error) => {
      exitInfo = { code: null, signal: null, error: String(error) };
      resolveExit(exitInfo);
    });
  });

  let result = null;
  try {
    let probe = null;
    let probeError = null;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (existsSync(outPath)) {
        try {
          probe = JSON.parse(readFileSync(outPath, 'utf8'));
          try {
            rmSync(outPath, { force: true });
          } catch {
            // transient token file is also removed by runtime dispose and temp cleanup
          }
          break;
        } catch {
          // file may be mid-rename; retry
        }
      }
      if (exitInfo) break;
      await sleep(150);
    }
    if (!probe) probeError = exitInfo ? `app-exited-${exitInfo.code ?? exitInfo.error ?? 'null'}` : 'probe-timeout';

    const probeOk = Boolean(probe) && probe.ok === true && typeof probe.rpcUrl === 'string' && typeof probe.sessionToken === 'string' && probe.sessionToken.length > 0;
    let unauthorizedStatus = null;
    let bridge = { ok: false, reason: 'probe-unavailable' };
    if (probeOk) {
      const endpoint = `${probe.rpcUrl.replace(/\/+$/u, '')}/rpc`;
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-cotast-session-token': 'invalid-smoke-token' },
          body: JSON.stringify({ tool: 'task_list', arguments: { limit: 5 } }),
          signal: AbortSignal.timeout(5000)
        });
        unauthorizedStatus = response.status;
        await response.body?.cancel().catch(() => undefined);
      } catch (error) {
        unauthorizedStatus = `fetch-error:${error instanceof Error ? error.name : 'unknown'}`;
      }
      bridge = await runBundledBridgeToolCall({ bridgeDir, rpcUrl: probe.rpcUrl, sessionToken: probe.sessionToken });
    }

    const secrets = probeOk ? [probe.sessionToken] : [];
    const redact = (text) => secrets.reduce((value, secret) => value.split(secret).join('[REDACTED]'), String(text ?? ''));
    result = {
      ok: probeOk && unauthorizedStatus === 401 && bridge.ok === true,
      probeFound: Boolean(probe),
      probeOk,
      probeError: probeError ? redact(probeError) : probe?.ok === true ? undefined : redact(probe?.error ?? ''),
      unauthorizedStatus,
      bridge,
      killed: false,
      appExit: exitInfo,
      stderr: redact(stderr).slice(-800)
    };
  } finally {
    if (!exitInfo) {
      killed = true;
      try {
        child.kill();
      } catch {
        // already gone
      }
      await Promise.race([exitPromise, sleep(3000)]);
      if (!exitInfo && typeof child.pid === 'number') {
        if (process.platform === 'win32') {
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
        } else {
          try {
            child.kill('SIGKILL');
          } catch {
            // already gone
          }
        }
        await Promise.race([exitPromise, sleep(3000)]);
      }
    }
    if (result) {
      result.killed = killed;
      result.appExit = exitInfo;
    }
  }
  return result;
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
  const bridgeDir = join(dir, 'win-unpacked', 'resources', 'mcp-bridge');
  const present = {
    exe: existsSync(exe),
    blockmap: existsSync(blockmap),
    latestYml: existsSync(latestYml),
    unpackedExe: existsSync(unpackedExe),
    asar: existsSync(asar),
    unpackedNative: existsSync(unpackedNative),
    bridgeNode: existsSync(join(bridgeDir, 'node.exe')),
    bridgeCli: existsSync(join(bridgeDir, 'cli.mjs')),
    bridgeLicense: existsSync(join(bridgeDir, 'Node-LICENSE.txt'))
  };
  check(`artifacts-present-${version}`, Object.values(present).every(Boolean), present);
  if (existsSync(unpackedExe)) {
    const fuses = readElectronFuses(unpackedExe);
    check(
      `electron-fuses-${version}`,
      Boolean(fuses) &&
        fuses.version === 1 &&
        fuses.length >= EXPECTED_FUSE_STATES.length &&
        EXPECTED_FUSE_STATES.every((state, index) => fuses.states[index] === state),
      fuses ?? { reason: 'sentinel-not-found' }
    );
  }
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

    if (existsSync(a1.unpackedExe)) {
      const handshake = await runBundledBridgeHandshake(dirs['0.0.1']);
      check('bundled-mcp-bridge-handshake-0.0.1', handshake.ok, {
        ok: handshake.ok,
        reason: handshake.reason,
        code: handshake.code,
        initialized: handshake.initialized,
        tools: handshake.tools,
        stderr: handshake.stderr
      });
      const bridgeOutDir = join(tempDir, 'bridge-loopback');
      mkdirSync(bridgeOutDir, { recursive: true });
      const loopback = await runPackagedBridgeLoopback(a1.unpackedExe, bridgeOutDir);
      check(
        'packaged-mcp-bridge-rpc-loopback',
        loopback.ok === true &&
          loopback.bridge?.toolCallOk === true &&
          (loopback.bridge?.taskCount ?? 0) >= 1,
        {
          probeFound: loopback.probeFound,
          probeOk: loopback.probeOk,
          probeError: loopback.probeError,
          unauthorizedStatus: loopback.unauthorizedStatus,
          bridge: loopback.bridge,
          appExit: loopback.appExit,
          stderr: loopback.stderr
        }
      );
      check(
        'packaged-mcp-bridge-rejects-invalid-token',
        loopback.unauthorizedStatus === 401,
        { unauthorizedStatus: loopback.unauthorizedStatus }
      );
    }

    if (a1.unpackedExe && existsSync(a1.unpackedExe) && a2.latest && existsSync(a2.exe)) {
      // 2) packaged app loads better-sqlite3 from asar.unpacked (proposal §8.4 #9 / M0 #9)
      {
        const outFile = join(tempDir, 'packaged-sqlite.json');
        const launched = await launchAppSmoke({
          command: a1.unpackedExe,
          args: [`--cotast-smoke-sqlite-out=${outFile}`],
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
            args: [
              `--cotast-smoke-update-feed=${server.url}/`,
              `--cotast-smoke-update-out=${outDir}`,
              '--cotast-smoke-update-exit'
            ],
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
            args: [
              `--cotast-smoke-update-feed=${server.url}/`,
              `--cotast-smoke-update-out=${outDir}`,
              '--cotast-smoke-update-exit'
            ],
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
    'packaged app loads better-sqlite3 native prebuild from app.asar.unpacked',
    'packaged Electron fuses bytes 0-7 match config: RunAsNode/NodeOptions/CLIInspect disabled; cookie encryption, ASAR integrity and load-from-ASAR enabled (Electron 45 wire has 9 bytes; byte 8 is unconfigured and unasserted)',
    'packaged resources include bundled Node MCP bridge runtime (node.exe, cli.mjs, Node-LICENSE.txt) and standalone MCP initialize/tools/list handshake with a stub RPC URL',
    'packaged v0.0.1 app exposes an isolated loopback main-process RPC endpoint; bundled MCP bridge calls task_list end-to-end with a transient session token and receives task data, while an invalid session token is rejected with HTTP 401'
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
