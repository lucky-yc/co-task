import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
export const desktopDir = join(repoRoot, 'apps', 'desktop');
export const evidenceDir = process.env['COTASK_EVIDENCE_DIR']
  ? resolve(process.env['COTASK_EVIDENCE_DIR'])
  : join(repoRoot, 'docs', 'evidence', 'm0');

const desktopRequire = createRequire(join(desktopDir, 'package.json'));

export function resolveElectronBinary() {
  return desktopRequire('electron');
}

export function writeEvidence(name, data) {
  mkdirSync(evidenceDir, { recursive: true });
  const file = join(evidenceDir, name);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return file;
}

export function makeChecker() {
  const checks = [];
  return {
    checks,
    check(name, passed, detail) {
      checks.push({ name, passed: Boolean(passed), ...(detail !== undefined ? { detail } : {}) });
      return Boolean(passed);
    },
    get passed() {
      return checks.length > 0 && checks.every((c) => c.passed);
    },
    failed() {
      return checks.filter((c) => !c.passed).map((c) => c.name);
    }
  };
}

export function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

/**
 * Launches a built Electron main entry directly (not through pnpm/corepack,
 * whose GUI detach makes stdout/exit unreliable on Windows) and waits for a
 * JSON sentinel file written by the entry before exiting.
 */
export async function launchAppSmoke({ command, args = [], cwd = desktopDir, env = {}, sentinelPath, timeoutMs = 120000, killGraceMs = 5000 }) {
  try {
    rmSync(sentinelPath, { force: true });
  } catch {
    // sentinel may be locked briefly; the entry rewrites it
  }
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  let exitInfo = null;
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

  const deadline = Date.now() + timeoutMs;
  let found = false;
  while (Date.now() < deadline) {
    if (existsSync(sentinelPath)) {
      await sleep(200);
      if (existsSync(sentinelPath)) {
        found = true;
        break;
      }
    }
    if (exitInfo) break;
    await sleep(150);
  }

  const graceUntil = Date.now() + killGraceMs;
  while (!exitInfo && Date.now() < graceUntil) {
    await sleep(150);
  }
  let killed = false;
  if (!exitInfo) {
    killed = true;
    try {
      child.kill();
    } catch {
      // already gone
    }
    await Promise.race([exitPromise, sleep(2000)]);
  }
  let sentinel = null;
  if (found) {
    try {
      sentinel = JSON.parse(readFileSync(sentinelPath, 'utf8'));
    } catch {
      sentinel = null;
    }
  }
  return { found, sentinel, exitInfo, killed, stdout, stderr };
}

export async function launchElectronSmoke({ entry, env = {}, sentinelPath, timeoutMs = 120000 }) {
  return launchAppSmoke({
    command: resolveElectronBinary(),
    args: [entry],
    cwd: desktopDir,
    env,
    sentinelPath,
    timeoutMs
  });
}

export function runNodeWithTimeout(args, options = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, args, {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    const timer = options.timeoutMs
      ? setTimeout(() => {
          try {
            child.kill();
          } catch {
            // ignore
          }
        }, options.timeoutMs)
      : null;
    child.on('exit', (code, signal) => {
      if (timer) clearTimeout(timer);
      resolveRun({ code, signal, stdout, stderr });
    });
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      resolveRun({ code: null, signal: null, stdout, stderr, error: String(error) });
    });
  });
}

export function runNode(args, options = {}) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, args, {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('exit', (code, signal) => resolveRun({ code, signal, stdout, stderr }));
    child.on('error', (error) => resolveRun({ code: null, signal: null, stdout, stderr, error: String(error) }));
  });
}
