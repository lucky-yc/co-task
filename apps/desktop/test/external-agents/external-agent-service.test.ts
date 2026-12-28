import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppError,
  externalAgentDtoSchema,
  type AgentDto,
  type ExternalAgentLoginState
} from '@cotask/core';
import { openAppDatabase, type AppDatabase } from '../../src/main/db/database';
import { ensureCollaborationSeed } from '../../src/main/db/seed';
import { getAgentDto } from '../../src/main/db/repos/agents';
import { getExternalAgentRecord } from '../../src/main/db/repos/external-agents';
import { createSettingsRepo } from '../../src/main/db/repos/settings';
import { ExternalAgentService } from '../../src/main/services/external-agents/service';
import type {
  DetectExternalAgentOptions,
  ExternalAgentDetection
} from '../../src/main/services/external-agents/qodercn-detector';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

const tempDirs: string[] = [];

function makeTempDir(prefix = 'cotask-ext-agent-test-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface QoderFixture {
  root: string;
  prefix: string;
  shimPath: string;
  entryPath: string;
  logPath: string;
}

function makeQoderFixture(
  root: string,
  options: { loggedIn?: boolean; acpEnv?: Record<string, string>; failAcp?: boolean } = {}
): QoderFixture {
  const mockAgentPath = fileURLToPath(
    new URL('../../../../tests/mock-acp-agent/src/index.js', import.meta.url)
  );
  const prefix = path.join(root, 'npm-prefix');
  const packageRoot = path.join(prefix, 'node_modules', '@qodercn-ai', 'qoderclicn');
  mkdirSync(path.join(packageRoot, 'bundle'), { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@qodercn-ai/qoderclicn', version: '1.2.6' }),
    'utf8'
  );
  const logPath = path.join(root, 'invocations.log');
  const entryPath = path.join(packageRoot, 'bundle', 'qodercn-npm-dispatcher.cjs');
  const loggedIn = options.loggedIn ?? true;
  const acpEnvOverrides = options.acpEnv ?? {};
  const acpBranch = options.failAcp
    ? [
        `  process.stderr.write('fixture acp failed');`,
        `  process.exit(1);`
      ]
    : [
        `  const env = Object.assign({}, process.env, { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1' }, ${JSON.stringify(acpEnvOverrides)});`,
        `  const child = spawn(process.execPath, [${JSON.stringify(mockAgentPath)}, '--profile', 'full'], { stdio: 'inherit', env });`,
        `  child.on('exit', (code) => process.exit(code ?? 0));`,
        `  process.on('SIGTERM', () => { try { child.kill(); } catch {} });`,
        `  return;`
      ];
  writeFileSync(
    entryPath,
    [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const args = process.argv.slice(2);`,
      `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args }) + '\\n');`,
      `if (args.includes('--version')) { process.stdout.write('qodercn 1.2.6\\n'); process.exit(0); }`,
      `if (args.includes('status')) { process.stdout.write(JSON.stringify({ logged_in: ${loggedIn}, username: 'fixture-account', email: 'fixture@example.test' })); process.exit(0); }`,
      `if (args.includes('--acp')) {`,
      ...acpBranch,
      `}`,
      `process.stderr.write('unexpected args'); process.exit(1);`
    ].join('\n'),
    'utf8'
  );
  const shimPath = path.join(prefix, 'qodercn.cmd');
  writeFileSync(
    shimPath,
    [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%dp0%\\node.exe"  "%dp0%\\node_modules\\@qodercn-ai\\qoderclicn\\bundle\\qodercn-npm-dispatcher.cjs" %*'
    ].join('\r\n'),
    'utf8'
  );
  return { root, prefix, shimPath, entryPath, logPath };
}

function baseEnv(prefix: string): NodeJS.ProcessEnv {
  const empty = path.join(prefix, '__empty__');
  mkdirSync(path.join(empty, 'home'), { recursive: true });
  mkdirSync(path.join(empty, 'appdata'), { recursive: true });
  mkdirSync(path.join(empty, 'config'), { recursive: true });
  return {
    PATH: prefix,
    HOME: path.join(empty, 'home'),
    USERPROFILE: path.join(empty, 'home'),
    APPDATA: path.join(empty, 'appdata'),
    QODERCN_CONFIG_DIR: path.join(empty, 'config')
  };
}

interface LoginFixture {
  root: string;
  prefix: string;
  shimPath: string;
  entryPath: string;
  logPath: string;
  configDir: string;
  invocationArgs: () => string[][];
  loginPid: () => number;
  grandchildPid: () => number;
}

function writeCredential(fixture: LoginFixture): void {
  mkdirSync(path.join(fixture.configDir, '.auth'), { recursive: true });
  writeFileSync(path.join(fixture.configDir, '.auth', 'user'), 'secret-user-marker', 'utf8');
}

function readPid(file: string): number {
  if (!existsSync(file)) return 0;
  const value = Number.parseInt(readFileSync(file, 'utf8').trim(), 10);
  return Number.isFinite(value) ? value : 0;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function makeLoginFixture(
  root: string,
  options: { loggedIn?: boolean } = {}
): LoginFixture {
  mkdirSync(root, { recursive: true });
  const mockAgentPath = fileURLToPath(
    new URL('../../../../tests/mock-acp-agent/src/index.js', import.meta.url)
  );
  const prefix = path.join(root, 'npm-prefix');
  const packageRoot = path.join(prefix, 'node_modules', '@qodercn-ai', 'qoderclicn');
  mkdirSync(path.join(packageRoot, 'bundle'), { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@qodercn-ai/qoderclicn', version: '1.2.6' }),
    'utf8'
  );
  const logPath = path.join(root, 'invocations.log');
  const configDir = path.join(root, 'config');
  const userFile = path.join(configDir, '.auth', 'user');
  const loginPidFile = path.join(root, 'login.pid');
  const grandchildPidFile = path.join(root, 'grandchild.pid');
  const releaseFile = path.join(root, 'release-login');
  const loginEnvFile = path.join(root, 'login-env.txt');
  if (options.loggedIn) {
    mkdirSync(path.dirname(userFile), { recursive: true });
    writeFileSync(userFile, 'secret-user-marker', 'utf8');
  }
  mkdirSync(configDir, { recursive: true });
  const entryPath = path.join(packageRoot, 'bundle', 'qodercn-npm-dispatcher.cjs');
  writeFileSync(
    entryPath,
    [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const args = process.argv.slice(2);`,
      `const userFile = ${JSON.stringify(userFile)};`,
      `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args }) + '\\n');`,
      `if (args.includes('--version')) { process.stdout.write('qodercn 1.2.6\\n'); process.exit(0); }`,
      `if (args.includes('status')) {`,
      `  if (process.env.QODERCN_FIXTURE_STATUS_FAIL === '1') { process.stderr.write('status unavailable'); process.exit(1); }`,
      `  const loggedIn = process.env.QODERCN_FIXTURE_FORCE_LOGIN === '1' || fs.existsSync(userFile);`,
      `  process.stdout.write(JSON.stringify({ logged_in: loggedIn, username: 'fixture-account', email: 'fixture@example.test' }));`,
      `  process.exit(0);`,
      `}`,
      `if (args.includes('--acp')) {`,
      `  const child = spawn(process.execPath, [${JSON.stringify(mockAgentPath)}, '--profile', 'full'], { stdio: 'inherit' });`,
      `  child.on('exit', (code) => process.exit(code ?? 0));`,
      `  return;`,
      `}`,
      `if (args.includes('login')) {`,
      `  fs.writeFileSync(${JSON.stringify(loginPidFile)}, String(process.pid));`,
      `  fs.writeFileSync(${JSON.stringify(loginEnvFile)}, process.env.MY_TEST_TOKEN ?? '');`,
      `  const mode = process.env.QODERCN_FIXTURE_LOGIN_MODE ?? 'success';`,
      `  if (mode === 'fail') { process.stderr.write('login failed for fixture@example.test'); process.exit(1); }`,
      `  if (mode === 'noop') { process.stdout.write('done'); process.exit(0); }`,
      `  process.stdout.write('Open this URL to sign in: https://qoder.com.cn/device/selectAccounts?code=fixture-login\\n');`,
      `  if (mode === 'hang') {`,
      `    const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });`,
      `    fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(grandchild.pid));`,
      `    setInterval(() => {}, 1000);`,
      `    return;`,
      `  }`,
      `  if (mode === 'wait-for-file') {`,
      `    const timer = setInterval(() => {`,
      `      if (!fs.existsSync(${JSON.stringify(releaseFile)})) return;`,
      `      clearInterval(timer);`,
      `      fs.mkdirSync(require('node:path').dirname(userFile), { recursive: true });`,
      `      fs.writeFileSync(userFile, 'secret-user-marker');`,
      `      process.exit(0);`,
      `    }, 20);`,
      `    return;`,
      `  }`,
      `  fs.mkdirSync(require('node:path').dirname(userFile), { recursive: true });`,
      `  fs.writeFileSync(userFile, 'secret-user-marker');`,
      `  process.exit(0);`,
      `}`,
      `process.stderr.write('unexpected args'); process.exit(1);`
    ].join('\n'),
    'utf8'
  );
  const shimPath = path.join(prefix, 'qodercn.cmd');
  writeFileSync(
    shimPath,
    [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'endLocal & goto #_undefined_# 2>/dev/null || title %COMSPEC% & "%dp0%\\node.exe"  "%dp0%\\node_modules\\@qodercn-ai\\qoderclicn\\bundle\\qodercn-npm-dispatcher.cjs" %*'
    ].join('\r\n'),
    'utf8'
  );
  return {
    root,
    prefix,
    shimPath,
    entryPath,
    logPath,
    configDir,
    invocationArgs: () => {
      if (!existsSync(logPath)) return [];
      const text = readFileSync(logPath, 'utf8').trim();
      return text === ''
        ? []
        : text.split('\n').map((line) => (JSON.parse(line) as { args: string[] }).args);
    },
    loginPid: () => readPid(loginPidFile),
    grandchildPid: () => readPid(grandchildPidFile)
  };
}

function invocationCount(fixture: QoderFixture): number {
  if (!existsSync(fixture.logPath)) return 0;
  const text = readFileSync(fixture.logPath, 'utf8').trim();
  return text === '' ? 0 : text.split('\n').length;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function readyDetection(overrides: Partial<ExternalAgentDetection> = {}): ExternalAgentDetection {
  return {
    status: 'ready',
    executablePath: 'C:\\fixture\\qoderclicn.exe',
    launcher: { kind: 'native', command: 'C:\\fixture\\qoderclicn.exe', args: [], installChannel: 'native' },
    version: '1.2.6',
    installChannel: 'native',
    loggedIn: true,
    lastError: null,
    detectedAt: '2026-12-26T09:00:00.000Z',
    ...overrides
  };
}

describe('ExternalAgentService', () => {
  let tempDir: string;
  let appDb: AppDatabase;
  let workspaceId: string;
  let clock: Date;
  let probeAgent: ReturnType<typeof vi.fn<(agentId: string) => Promise<AgentDto>>>;
  let fixture: QoderFixture;
  let service: ExternalAgentService | null;

  beforeEach(() => {
    tempDir = makeTempDir();
    appDb = openAppDatabase({ dataDir: path.join(tempDir, 'data'), migrationsFolder });
    expect(appDb.status).toBe('ready');
    workspaceId = ensureCollaborationSeed(appDb).workspaceId;
    clock = new Date('2026-12-26T09:00:00.000Z');
    probeAgent = vi.fn();
    fixture = makeQoderFixture(tempDir);
    service = null;
  });

  afterEach(() => {
    service?.dispose();
    appDb.close();
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function createService(options: Partial<ConstructorParameters<typeof ExternalAgentService>[0]> = {}) {
    service = new ExternalAgentService({
      appDb,
      workspaceId,
      probeAgent,
      env: baseEnv(fixture.prefix),
      platform: 'win32',
      now: () => clock,
      startupDelayMs: 5,
      cacheDir: path.join(tempDir, 'external-agent-cache'),
      log: () => undefined,
      ...options
    });
    return service;
  }

  it('lists the default provider entries and persists detection without leaking account values', async () => {
    const svc = createService();
    const initial = svc.list();
    expect(initial.agents).toHaveLength(3);
    expect(initial.agents.map((item) => item.providerId)).toEqual([
      'qoder-cn',
      'workbuddy',
      'doubao'
    ]);
    for (const dto of initial.agents) {
      expect(externalAgentDtoSchema.parse(dto)).toEqual(dto);
      expect(dto).toMatchObject({
        status: 'not_installed',
        enabled: true,
        accountLabel: null,
        acpSupported: true,
        installChannel: 'unknown',
        updateStatus: 'unknown'
      });
    }
    const initialDto = initial.agents[0]!;
    expect(initialDto).toMatchObject({
      providerId: 'qoder-cn',
      name: 'Qoder CN',
      updateCommand: 'qodercn update',
      loginCommand: 'qodercn login',
      loginMode: 'browser',
      logoutMode: 'delete_credentials',
      logoutCommand: null
    });
    expect(initialDto.installInstructions.windowsCommand).toContain('install.ps1');
    expect(initial.agents[1]).toMatchObject({
      providerId: 'workbuddy',
      name: 'WorkBuddy',
      updateCommand: 'codebuddy update',
      loginMode: 'browser',
      loginCommand: null,
      logoutMode: 'cli',
      logoutCommand: null
    });
    expect(initial.agents[1]?.installInstructions.docsUrl).toBe(
      'https://cnb.cool/codebuddy/codebuddy-code'
    );
    expect(initial.agents[2]).toMatchObject({
      providerId: 'doubao',
      name: 'Doubao',
      updateCommand: 'doubao update',
      loginMode: 'terminal',
      loginCommand: 'doubao login',
      logoutMode: 'cli',
      logoutCommand: 'doubao logout'
    });
    expect(initial.agents[2]?.installInstructions.npmCommand).toContain('--foreground-scripts');

    const detected = await svc.detect('qoder-cn', { force: true });
    expect(externalAgentDtoSchema.parse(detected)).toEqual(detected);
    expect(detected).toMatchObject({
      providerId: 'qoder-cn',
      status: 'ready',
      enabled: true,
      version: '1.2.6',
      loggedIn: true,
      accountLabel: null,
      executablePath: fixture.shimPath,
      configuredPath: null,
      launcherKind: 'node',
      launchCommand: process.execPath,
      launchArgs: [fixture.entryPath],
      installChannel: 'npm',
      acpReady: null,
      lastVerifiedAt: null,
      lastError: null,
      detectedAt: clock.toISOString(),
      updatedAt: clock.toISOString()
    });
    expect(JSON.stringify(detected)).not.toContain('fixture-account');
    expect(JSON.stringify(detected)).not.toContain('fixture@example.test');

    const record = getExternalAgentRecord(appDb, 'qoder-cn');
    expect(record).toMatchObject({
      providerId: 'qoder-cn',
      status: 'ready',
      enabled: true,
      accountLabel: null,
      loggedIn: true,
      version: '1.2.6'
    });
    expect(JSON.stringify(record)).not.toContain('fixture-account');

    const internal = getAgentDto(appDb, 'external:qoder-cn');
    expect(internal).toMatchObject({
      id: 'external:qoder-cn',
      workspaceId,
      name: 'Qoder CN',
      command: process.execPath,
      args: [fixture.entryPath, '--acp'],
      enabled: true
    });
    expect(invocationCount(fixture)).toBe(2);
  }, 15000);

  it('enforces cooldown, single-flights concurrent detections and keeps rows when unavailable', async () => {
    const svc = createService();
    const [first, second] = await Promise.all([
      svc.detect('qoder-cn', { force: true }),
      svc.detect('qoder-cn', { force: true })
    ]);
    expect(first).toEqual(second);
    expect(invocationCount(fixture)).toBe(2);

    clock = new Date(clock.getTime() + 1000);
    const cached = await svc.detect('qoder-cn');
    expect(cached.status).toBe('ready');
    expect(invocationCount(fixture)).toBe(2);

    rmSync(fixture.entryPath);
    const missing = await svc.detect('qoder-cn', { force: true });
    expect(missing.status).toBe('unsupported');
    expect(missing.launcherKind).toBeNull();
    expect(missing.launchArgs).toEqual([]);
    expect(missing.lastError).toContain('入口文件不存在');
    expect(missing.enabled).toBe(true);
    expect(getExternalAgentRecord(appDb, 'qoder-cn')?.status).toBe('unsupported');
    expect(getAgentDto(appDb, 'external:qoder-cn')?.enabled).toBe(false);

    const restored = makeQoderFixture(tempDir);
    const recovered = await svc.detect('qoder-cn', { force: true });
    expect(recovered.status).toBe('ready');
    expect(restored.shimPath).toBe(fixture.shimPath);
  });

  it('reports needs_login when status reports logged out', async () => {
    const loggedOutDir = makeTempDir('cotask-ext-agent-loggedout-');
    const loggedOut = makeQoderFixture(loggedOutDir, { loggedIn: false });
    const svc = createService({ env: baseEnv(loggedOut.prefix) });
    const detected = await svc.detect('qoder-cn', { force: true });
    expect(detected.status).toBe('needs_login');
    expect(detected.loggedIn).toBe(false);
    expect(detected.accountLabel).toBeNull();
    expect(getAgentDto(appDb, 'external:qoder-cn')?.args).toEqual([loggedOut.entryPath, '--acp']);
  });

  it('persists the manual executable path override and resets back to detection', async () => {
    const svc = createService();
    await svc.detect('qoder-cn', { force: true });

    const manual = await svc.setExecutablePath('qoder-cn', fixture.entryPath);
    expect(manual).toMatchObject({
      status: 'ready',
      configuredPath: fixture.entryPath,
      executablePath: fixture.entryPath,
      launcherKind: 'node',
      launchArgs: [fixture.entryPath],
      installChannel: 'manual',
      version: '1.2.6'
    });
    expect(externalAgentDtoSchema.parse(manual)).toEqual(manual);

    const reset = await svc.setExecutablePath('qoder-cn', null);
    expect(reset).toMatchObject({
      status: 'ready',
      configuredPath: null,
      executablePath: fixture.shimPath,
      installChannel: 'npm'
    });
  });

  it('toggles enablement by upserting the internal external:qoder-cn agent', async () => {
    const svc = createService();
    await svc.detect('qoder-cn', { force: true });
    expect(getAgentDto(appDb, 'external:qoder-cn')?.enabled).toBe(true);

    const disabled = await svc.setEnabled('qoder-cn', false);
    expect(disabled.enabled).toBe(false);
    expect(getExternalAgentRecord(appDb, 'qoder-cn')?.enabled).toBe(false);
    expect(getAgentDto(appDb, 'external:qoder-cn')?.enabled).toBe(false);

    const enabled = await svc.setEnabled('qoder-cn', true);
    expect(enabled.enabled).toBe(true);
    expect(getAgentDto(appDb, 'external:qoder-cn')?.enabled).toBe(true);
  });

  it('checks npm registry updates for npm installs and stays unknown for manual channels', async () => {
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      fetchCalls.push({ url: String(input), ...(init ? { init } : {}) });
      return new Response(JSON.stringify({ version: '1.3.0' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }) as typeof fetch;
    const svc = createService({ fetchImpl });
    await svc.detect('qoder-cn', { force: true });

    const updated = await svc.checkUpdates('qoder-cn');
    expect(updated).toMatchObject({
      updateStatus: 'update_available',
      latestVersion: '1.3.0',
      updateCheckedAt: clock.toISOString(),
      updateMessage: '发现新版本 1.3.0，可运行 qodercn update 手动升级'
    });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.url).toBe('https://registry.npmjs.org/@qodercn-ai/qoderclicn/latest');
    expect(fetchCalls[0]?.init?.method).toBe('GET');

    await svc.setExecutablePath('qoder-cn', fixture.entryPath);
    const manual = await svc.checkUpdates('qoder-cn');
    expect(manual).toMatchObject({
      updateStatus: 'unknown',
      latestVersion: null,
      updateCheckedAt: clock.toISOString()
    });
    expect(fetchCalls).toHaveLength(1);
  });

  it('verifies ACP readiness through probeAgent and maps auth failures to a login hint', async () => {
    const svc = createService();
    await svc.detect('qoder-cn', { force: true });

    probeAgent.mockResolvedValueOnce({} as AgentDto);
    const ok = await svc.verify('qoder-cn');
    expect(probeAgent).toHaveBeenCalledWith('external:qoder-cn');
    expect(ok).toMatchObject({
      acpReady: true,
      lastVerifiedAt: clock.toISOString(),
      lastError: null
    });

    probeAgent.mockRejectedValueOnce(new AppError('INTERNAL', 'HTTP 401 Unauthorized\nupstream body secret'));
    const failed = await svc.verify('qoder-cn');
    expect(failed.acpReady).toBe(false);
    expect(failed.lastError).toBe('HTTP 401 Unauthorized。请先在终端运行 qodercn login 完成登录后重试。');
    expect(failed.lastError).not.toContain('upstream body secret');

    rmSync(fixture.entryPath);
    probeAgent.mockClear();
    const unavailable = await svc.verify('qoder-cn');
    expect(unavailable.acpReady).toBe(false);
    expect(unavailable.lastError).toContain('入口文件不存在');
    expect(probeAgent).not.toHaveBeenCalled();
  });

  it('runs startup detection and update check asynchronously and stops after dispose', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ version: '1.2.6' }), { status: 200 })) as typeof fetch;
    const svc = createService({ fetchImpl });
    svc.scheduleStartupTasks();
    svc.scheduleStartupTasks();
    await vi.waitFor(() => {
      expect(getExternalAgentRecord(appDb, 'qoder-cn')?.updateCheckedAt).toBe(clock.toISOString());
    });
    const record = getExternalAgentRecord(appDb, 'qoder-cn');
    expect(record).toMatchObject({ status: 'ready', version: '1.2.6', updateStatus: 'up_to_date' });
    expect(invocationCount(fixture)).toBe(2);

    const disposed = createService({ startupDelayMs: 2000 });
    disposed.scheduleStartupTasks();
    disposed.dispose();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(getExternalAgentRecord(appDb, 'qoder-cn')?.status).toBe('ready');
  });

  it('passes the configured probe cache cwd and records detection exceptions as unsupported without a launcher', async () => {
    const cacheDir = path.join(tempDir, 'probe-cache');
    let received: DetectExternalAgentOptions | null = null;
    const svc = createService({
      cacheDir,
      detect: async (options) => {
        received = options;
        return {
          status: 'not_installed',
          executablePath: null,
          launcher: null,
          version: null,
          installChannel: 'unknown',
          loggedIn: null,
          lastError: null,
          detectedAt: '2026-12-26T09:00:00.000Z'
        };
      }
    });
    const detected = await svc.detect('qoder-cn', { force: true });
    expect(received?.cwd).toBe(cacheDir);
    expect(detected.status).toBe('not_installed');

    const failing = createService({
      detect: async () => {
        throw new Error('probe runner exploded');
      }
    });
    const failed = await failing.detect('qoder-cn', { force: true });
    expect(failed.status).toBe('unsupported');
    expect(failed.launcherKind).toBeNull();
    expect(failed.launchCommand).toBeNull();
    expect(failed.enabled).toBe(true);
    expect(failed.lastError).toContain('检测失败');
    const record = getExternalAgentRecord(appDb, 'qoder-cn');
    expect(record).toMatchObject({ status: 'unsupported', launcherJson: null, executablePath: null });
    const internalAgent = getAgentDto(appDb, 'external:qoder-cn');
    expect(internalAgent === null || internalAgent.enabled === false).toBe(true);
  });

  it('ignores a stale in-flight detection after the executable path override changes', async () => {
    const firstGate = deferred<ExternalAgentDetection>();
    const secondGate = deferred<ExternalAgentDetection>();
    const secondStarted = deferred<void>();
    let calls = 0;
    const receivedOptions: DetectExternalAgentOptions[] = [];
    const detectImpl = async (options: DetectExternalAgentOptions): Promise<ExternalAgentDetection> => {
      calls += 1;
      receivedOptions.push(options);
      if (calls === 1) return firstGate.promise;
      secondStarted.resolve();
      return secondGate.promise;
    };
    const svc = createService({ detect: detectImpl });

    const first = svc.detect('qoder-cn', { force: true });
    expect(calls).toBe(1);
    expect(receivedOptions[0]?.configuredPath).toBeNull();

    const changed = svc.setExecutablePath('qoder-cn', fixture.entryPath);
    await Promise.resolve();
    expect(calls).toBe(1);

    firstGate.resolve({
      ...readyDetection(),
      version: '1.0.0',
      launcher: {
        kind: 'node',
        command: process.execPath,
        args: [path.join(tempDir, 'old-entry.cjs')],
        installChannel: 'npm'
      },
      installChannel: 'npm',
      executablePath: path.join(tempDir, 'old-entry.cjs')
    });
    await first;
    expect(getExternalAgentRecord(appDb, 'qoder-cn')).toMatchObject({
      configuredPath: fixture.entryPath,
      status: 'not_installed',
      version: null
    });

    await secondStarted.promise;
    expect(calls).toBe(2);
    expect(receivedOptions[1]?.configuredPath).toBe(fixture.entryPath);
    secondGate.resolve(
      readyDetection({
        executablePath: fixture.entryPath,
        launcher: { kind: 'node', command: process.execPath, args: [fixture.entryPath], installChannel: 'manual' },
        installChannel: 'manual'
      })
    );
    const final = await changed;
    expect(final).toMatchObject({
      configuredPath: fixture.entryPath,
      executablePath: fixture.entryPath,
      installChannel: 'manual',
      version: '1.2.6',
      status: 'ready'
    });
    expect(getExternalAgentRecord(appDb, 'qoder-cn')).toMatchObject({
      configuredPath: fixture.entryPath,
      version: '1.2.6',
      installChannel: 'manual'
    });
    expect(getAgentDto(appDb, 'external:qoder-cn')?.args).toEqual([fixture.entryPath, '--acp']);
  });

  it('preserves a disable toggle made while a detection is in flight', async () => {
    let gate: Deferred<ExternalAgentDetection> | null = null;
    let calls = 0;
    const detectImpl = async (): Promise<ExternalAgentDetection> => {
      calls += 1;
      if (gate) return gate.promise;
      return readyDetection({
        executablePath: fixture.entryPath,
        launcher: { kind: 'node', command: process.execPath, args: [fixture.entryPath], installChannel: 'npm' },
        installChannel: 'npm'
      });
    };
    const svc = createService({ detect: detectImpl });
    await svc.detect('qoder-cn', { force: true });
    expect(calls).toBe(1);
    expect(getExternalAgentRecord(appDb, 'qoder-cn')?.enabled).toBe(true);

    gate = deferred<ExternalAgentDetection>();
    const detecting = svc.detect('qoder-cn', { force: true });
    expect(calls).toBe(2);
    const disabled = await svc.setEnabled('qoder-cn', false);
    expect(disabled.enabled).toBe(false);

    gate.resolve(
      readyDetection({
        executablePath: fixture.entryPath,
        launcher: { kind: 'node', command: process.execPath, args: [fixture.entryPath], installChannel: 'npm' },
        installChannel: 'npm'
      })
    );
    const detected = await detecting;
    expect(detected.enabled).toBe(false);
    expect(getExternalAgentRecord(appDb, 'qoder-cn')).toMatchObject({ enabled: false, status: 'ready' });
    expect(getAgentDto(appDb, 'external:qoder-cn')?.enabled).toBe(false);
  });

  it('preserves enablement changes made during an update check', async () => {
    const responseGate = deferred<Response>();
    const fetchImpl = vi.fn(async () => responseGate.promise) as unknown as typeof fetch;
    const svc = createService({ fetchImpl });
    await svc.detect('qoder-cn', { force: true });

    const checking = svc.checkUpdates('qoder-cn');
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    const disabled = await svc.setEnabled('qoder-cn', false);
    expect(disabled.enabled).toBe(false);

    responseGate.resolve(new Response(JSON.stringify({ version: '1.3.0' }), { status: 200 }));
    const updated = await checking;
    expect(updated).toMatchObject({
      enabled: false,
      updateStatus: 'update_available',
      latestVersion: '1.3.0'
    });
    expect(getExternalAgentRecord(appDb, 'qoder-cn')).toMatchObject({
      enabled: false,
      updateStatus: 'update_available',
      latestVersion: '1.3.0'
    });
    expect(getAgentDto(appDb, 'external:qoder-cn')?.enabled).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('discards stale update results after the executable path changes mid-check', async () => {
    const responseGate = deferred<Response>();
    const fetchImpl = vi.fn(async () => responseGate.promise) as unknown as typeof fetch;
    const svc = createService({ fetchImpl });
    await svc.detect('qoder-cn', { force: true });

    const checking = svc.checkUpdates('qoder-cn');
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    const manual = await svc.setExecutablePath('qoder-cn', fixture.entryPath);
    expect(manual).toMatchObject({ configuredPath: fixture.entryPath, installChannel: 'manual' });

    responseGate.resolve(new Response(JSON.stringify({ version: '1.3.0' }), { status: 200 }));
    const updated = await checking;
    expect(updated).toMatchObject({
      configuredPath: fixture.entryPath,
      installChannel: 'manual',
      updateStatus: 'unknown',
      latestVersion: null
    });
    expect(getExternalAgentRecord(appDb, 'qoder-cn')).toMatchObject({
      configuredPath: fixture.entryPath,
      installChannel: 'manual',
      updateStatus: 'unknown',
      latestVersion: null
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('discards a stale ACP verification result after the path changes during the probe', async () => {
    const probeGate = deferred<AgentDto>();
    const svc = createService();
    await svc.detect('qoder-cn', { force: true });
    probeAgent.mockImplementationOnce(() => probeGate.promise);

    const verifying = svc.verify('qoder-cn');
    await vi.waitFor(() => expect(probeAgent).toHaveBeenCalledTimes(1));
    const manual = await svc.setExecutablePath('qoder-cn', fixture.entryPath);
    expect(manual.configuredPath).toBe(fixture.entryPath);

    probeGate.resolve({} as AgentDto);
    const verified = await verifying;
    expect(verified).toMatchObject({
      configuredPath: fixture.entryPath,
      installChannel: 'manual',
      acpReady: null
    });
    expect(getExternalAgentRecord(appDb, 'qoder-cn')).toMatchObject({
      configuredPath: fixture.entryPath,
      acpReady: null,
      lastVerifiedAt: null
    });
  });

  it('does not re-enable an agent disabled while ACP verification is running', async () => {
    const probeGate = deferred<AgentDto>();
    const svc = createService();
    await svc.detect('qoder-cn', { force: true });
    probeAgent.mockImplementationOnce(() => probeGate.promise);

    const verifying = svc.verify('qoder-cn');
    await vi.waitFor(() => expect(probeAgent).toHaveBeenCalledTimes(1));
    await svc.setEnabled('qoder-cn', false);
    probeGate.resolve({} as AgentDto);
    const verified = await verifying;
    expect(verified).toMatchObject({ enabled: false, acpReady: true });
    expect(getExternalAgentRecord(appDb, 'qoder-cn')).toMatchObject({
      enabled: false,
      acpReady: true
    });
    expect(getAgentDto(appDb, 'external:qoder-cn')?.enabled).toBe(false);
  });

  it('defaults runtime settings and persists updates across service instances', () => {
    const svc = createService();
    expect(svc.getRuntimeSettings('qoder-cn')).toEqual({
      providerId: 'qoder-cn',
      defaultModel: null,
      effort: 'high',
      startupTimeoutSeconds: null
    });
    expect(svc.getStoredRuntimeSettings('qoder-cn')).toBeNull();

    const saved = svc.setRuntimeSettings({
      providerId: 'qoder-cn',
      defaultModel: 'dfmodel',
      effort: 'max',
      startupTimeoutSeconds: 45
    });
    expect(saved).toEqual({
      providerId: 'qoder-cn',
      defaultModel: 'dfmodel',
      effort: 'max',
      startupTimeoutSeconds: 45
    });
    expect(svc.getStoredRuntimeSettings('qoder-cn')).toEqual(saved);
    expect(svc.getRuntimeSettings('qoder-cn')).toEqual(saved);
    svc.dispose();
    service = null;

    const reloaded = createService();
    expect(reloaded.getStoredRuntimeSettings('qoder-cn')).toEqual(saved);
    expect(reloaded.getRuntimeSettings('qoder-cn')).toEqual(saved);

    const cleared = reloaded.setRuntimeSettings({
      providerId: 'qoder-cn',
      defaultModel: null,
      effort: 'high',
      startupTimeoutSeconds: null
    });
    expect(cleared).toEqual({
      providerId: 'qoder-cn',
      defaultModel: null,
      effort: 'high',
      startupTimeoutSeconds: null
    });
    expect(reloaded.getStoredRuntimeSettings('qoder-cn')).toEqual(cleared);
  });

  it('rejects invalid runtime settings without overwriting saved values', () => {
    const svc = createService();
    svc.setRuntimeSettings({
      providerId: 'qoder-cn',
      defaultModel: 'auto',
      effort: 'low',
      startupTimeoutSeconds: 20
    });
    expect(() =>
      svc.setRuntimeSettings({
        providerId: 'qoder-cn',
        defaultModel: 'auto',
        effort: 'invalid' as never,
        startupTimeoutSeconds: 20
      })
    ).toThrowError(AppError);
    expect(() =>
      svc.setRuntimeSettings({
        providerId: 'qoder-cn',
        defaultModel: 'auto',
        effort: 'low',
        startupTimeoutSeconds: 0
      })
    ).toThrowError(/外部智能体运行设置校验失败/);
    expect(svc.getStoredRuntimeSettings('qoder-cn')).toEqual({
      providerId: 'qoder-cn',
      defaultModel: 'auto',
      effort: 'low',
      startupTimeoutSeconds: 20
    });
  });

  it('rejects unknown providers and structurally invalid default models while accepting dynamic model ids', () => {
    const svc = createService();
    expect(() =>
      svc.setRuntimeSettings({
        providerId: 'other-agent' as never,
        defaultModel: 'auto',
        effort: 'high',
        startupTimeoutSeconds: null
      })
    ).toThrowError(/外部智能体运行设置校验失败/);
    for (const invalid of ['   ', 'bad\u0000model', 'm'.repeat(129)]) {
      expect(() =>
        svc.setRuntimeSettings({
          providerId: 'qoder-cn',
          defaultModel: invalid as never,
          effort: 'high',
          startupTimeoutSeconds: null
        })
      ).toThrowError(/外部智能体运行设置校验失败/);
    }
    expect(() => svc.getRuntimeSettings('other-agent' as never)).toThrowError(
      /未知的外部智能体/
    );
    expect(() => svc.getStoredRuntimeSettings('other-agent' as never)).toThrowError(
      /未知的外部智能体/
    );
    expect(svc.getStoredRuntimeSettings('qoder-cn')).toBeNull();

    const dynamic = svc.setRuntimeSettings({
      providerId: 'qoder-cn',
      defaultModel: 'future-model-id',
      effort: 'high',
      startupTimeoutSeconds: null
    });
    expect(dynamic.defaultModel).toBe('future-model-id');
    expect(svc.getStoredRuntimeSettings('qoder-cn')).toEqual(dynamic);
  });

  it('returns defaults when database is unavailable and rejects writes with DB_UNAVAILABLE', () => {
    const unavailable = {
      dataDir: appDb.dataDir,
      dbPath: appDb.dbPath,
      backupsDir: appDb.backupsDir,
      status: 'unavailable',
      error: 'fixture unavailable',
      sqlite: null,
      db: null,
      close: () => undefined,
      assertWritable: () => {
        throw new AppError('DB_UNAVAILABLE', '数据库不可用，无法保存修改');
      }
    } as unknown as AppDatabase;
    const svc = createService({ appDb: unavailable });
    expect(svc.getRuntimeSettings('qoder-cn')).toEqual({
      providerId: 'qoder-cn',
      defaultModel: null,
      effort: 'high',
      startupTimeoutSeconds: null
    });
    expect(svc.getStoredRuntimeSettings('qoder-cn')).toBeNull();
    let thrown: unknown;
    try {
      svc.setRuntimeSettings({
        providerId: 'qoder-cn',
        defaultModel: 'auto',
        effort: 'high',
        startupTimeoutSeconds: 10
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('DB_UNAVAILABLE');
  });

  it('reads persisted runtime settings in readonly mode and rejects writes with DB_READ_ONLY', () => {
    const writable = createService();
    const saved = writable.setRuntimeSettings({
      providerId: 'qoder-cn',
      defaultModel: 'qmodel_latest',
      effort: 'low',
      startupTimeoutSeconds: 30
    });
    writable.dispose();
    service = null;

    const readonly = {
      dataDir: appDb.dataDir,
      dbPath: appDb.dbPath,
      backupsDir: appDb.backupsDir,
      status: 'readonly',
      error: 'fixture readonly',
      sqlite: appDb.sqlite,
      db: appDb.db,
      close: () => undefined,
      assertWritable: () => {
        throw new AppError('DB_READ_ONLY', '数据库处于只读模式，无法保存修改');
      }
    } as unknown as AppDatabase;
    const svc = createService({ appDb: readonly });
    expect(svc.getStoredRuntimeSettings('qoder-cn')).toEqual(saved);
    expect(svc.getRuntimeSettings('qoder-cn')).toEqual(saved);
    let thrown: unknown;
    try {
      svc.setRuntimeSettings({
        providerId: 'qoder-cn',
        defaultModel: null,
        effort: 'high',
        startupTimeoutSeconds: null
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('DB_READ_ONLY');
  });

  it('falls back to defaults for corrupt stored runtime entries', () => {
    createSettingsRepo(appDb).set('external-agent-runtime-settings', {
      providers: {
        'qoder-cn': {
          defaultModel: 'bad\nmodel',
          effort: 'invalid',
          startupTimeoutSeconds: 999
        }
      }
    });
    const svc = createService();
    expect(svc.getRuntimeSettings('qoder-cn')).toEqual({
      providerId: 'qoder-cn',
      defaultModel: null,
      effort: 'high',
      startupTimeoutSeconds: null
    });
    expect(svc.getStoredRuntimeSettings('qoder-cn')).toBeNull();

    createSettingsRepo(appDb).set('external-agent-runtime-settings', { providers: [] });
    expect(svc.getRuntimeSettings('qoder-cn')).toEqual({
      providerId: 'qoder-cn',
      defaultModel: null,
      effort: 'high',
      startupTimeoutSeconds: null
    });
  });

  it('reads model options through an ACP session/new probe and dedupes concurrent requests', async () => {
    const svc = createService();
    const [first, second] = await Promise.all([
      svc.listModels('qoder-cn'),
      svc.listModels('qoder-cn')
    ]);
    expect(first.models).toHaveLength(15);
    expect(first.models[0]).toEqual({
      value: 'auto',
      name: 'Auto (default)',
      description: 'Reasoning · Vision · 0.30x Credit'
    });
    expect(first.models).toContainEqual({
      value: 'dfmodel',
      name: 'DeepSeek-Flash',
      description: 'Reasoning · Vision · New · 0.10x Credit'
    });
    expect(second).toEqual(first);
    expect(getExternalAgentRecord(appDb, 'qoder-cn')?.status).toBe('ready');
    expect(existsSync(path.join(tempDir, 'external-agent-cache', 'models'))).toBe(true);

    const invocations = readFileSync(fixture.logPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { args: string[] });
    expect(invocations.filter((entry) => entry.args.includes('--acp'))).toHaveLength(1);
  });

  it('returns an empty model list when the agent declares no session config options', async () => {
    const emptyFixture = makeQoderFixture(path.join(tempDir, 'empty-models'), {
      acpEnv: { MOCK_ACP_SESSION_CONFIG_OPTIONS: '0' }
    });
    const svc = createService({ env: baseEnv(emptyFixture.prefix) });
    const result = await svc.listModels('qoder-cn');
    expect(result).toEqual({ models: [] });
  });

  it('reports a conflict when no supported launcher exists to read models', async () => {
    const svc = createService({
      detect: async () => ({
        status: 'not_installed',
        executablePath: null,
        launcher: null,
        version: null,
        installChannel: 'unknown',
        loggedIn: null,
        lastError: null,
        detectedAt: '2026-12-26T09:00:00.000Z'
      })
    });
    let thrown: unknown;
    try {
      await svc.listModels('qoder-cn');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('CONFLICT');
    expect((thrown as AppError).message).toContain('无法读取模型列表');
  });

  it('wraps ACP probe failures as a model list read error', async () => {
    const failingFixture = makeQoderFixture(path.join(tempDir, 'failing-acp'), {
      failAcp: true
    });
    const svc = createService({ env: baseEnv(failingFixture.prefix) });
    let thrown: unknown;
    try {
      await svc.listModels('qoder-cn');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).code).toBe('INTERNAL');
    expect((thrown as AppError).message).toContain('读取模型列表失败');
  });

  it('checks login status on demand without a full detection and degrades honestly on probe failure', async () => {
    const loginFixture = makeLoginFixture(path.join(tempDir, 'login-check'));
    const svc = createService({
      env: { ...baseEnv(loginFixture.prefix), QODERCN_CONFIG_DIR: loginFixture.configDir }
    });
    const detected = await svc.detect('qoder-cn', { force: true });
    expect(detected).toMatchObject({ status: 'needs_login', loggedIn: false, accountLabel: null });
    expect(loginFixture.invocationArgs()).toEqual([['--version'], ['status', '-o', 'json']]);

    writeCredential(loginFixture);
    const checked = await svc.checkLogin('qoder-cn');
    expect(externalAgentDtoSchema.parse(checked)).toEqual(checked);
    expect(checked).toMatchObject({
      status: 'ready',
      loggedIn: true,
      accountLabel: null,
      lastError: null,
      updatedAt: clock.toISOString()
    });
    expect(JSON.stringify(checked)).not.toContain('fixture-account');
    expect(JSON.stringify(checked)).not.toContain('fixture@example.test');
    expect(loginFixture.invocationArgs()).toEqual([
      ['--version'],
      ['status', '-o', 'json'],
      ['status', '-o', 'json']
    ]);

    rmSync(path.join(loginFixture.configDir, '.auth', 'user'), { force: true });
    const checkedOut = await svc.checkLogin('qoder-cn');
    expect(checkedOut).toMatchObject({ status: 'needs_login', loggedIn: false, lastError: null });

    const svcUnknown = createService({
      env: {
        ...baseEnv(loginFixture.prefix),
        QODERCN_CONFIG_DIR: loginFixture.configDir,
        QODERCN_FIXTURE_STATUS_FAIL: '1'
      }
    });
    const unknown = await svcUnknown.checkLogin('qoder-cn');
    expect(unknown).toMatchObject({
      status: 'installed',
      loggedIn: null,
      accountLabel: null,
      lastError: '无法确认登录状态（CLI 状态探测失败）'
    });
  });

  it('rejects login actions when no supported launcher is installed', async () => {
    const missing = createService({
      detect: async () => ({
        status: 'not_installed',
        executablePath: null,
        launcher: null,
        version: null,
        installChannel: 'unknown',
        loggedIn: null,
        lastError: null,
        detectedAt: '2026-12-26T09:00:00.000Z'
      })
    });
    await missing.detect('qoder-cn', { force: true });
    for (const action of [
      () => missing.checkLogin('qoder-cn'),
      () => missing.startLogin('qoder-cn'),
      () => missing.logout('qoder-cn')
    ]) {
      let thrown: unknown;
      try {
        await action();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(AppError);
      expect((thrown as AppError).code).toBe('CONFLICT');
    }
    expect(missing.getLoginState('qoder-cn')).toEqual({
      providerId: 'qoder-cn',
      state: 'idle',
      loginUrl: null,
      message: null
    });
  });

  it('short-circuits login when already logged in and reports the login URL then success', async () => {
    const alreadyFixture = makeLoginFixture(path.join(tempDir, 'login-already'), { loggedIn: true });
    const events: ExternalAgentLoginState[] = [];
    const already = createService({
      env: { ...baseEnv(alreadyFixture.prefix), QODERCN_CONFIG_DIR: alreadyFixture.configDir },
      emitLoginEvent: (state) => events.push(state)
    });
    await already.detect('qoder-cn', { force: true });
    const before = alreadyFixture.invocationArgs().length;
    const short = await already.startLogin('qoder-cn');
    expect(short.login).toEqual({
      providerId: 'qoder-cn',
      state: 'succeeded',
      loginUrl: null,
      message: '当前已登录；如需切换账号，请先退出登录。'
    });
    expect(alreadyFixture.invocationArgs()).toHaveLength(before);
    expect(already.getActiveLoginUrl('qoder-cn')).toBeNull();

    const loginFixture = makeLoginFixture(path.join(tempDir, 'login-success'));
    const loginEvents: ExternalAgentLoginState[] = [];
    const svc = createService({
      env: {
        ...baseEnv(loginFixture.prefix),
        QODERCN_CONFIG_DIR: loginFixture.configDir,
        QODERCN_FIXTURE_LOGIN_MODE: 'wait-for-file',
        MY_TEST_TOKEN: 'must-not-leak-to-login'
      },
      emitLoginEvent: (state) => loginEvents.push(state)
    });
    const detected = await svc.detect('qoder-cn', { force: true });
    expect(detected.status).toBe('needs_login');
    const started = await svc.startLogin('qoder-cn');
    expect(started.login).toMatchObject({ providerId: 'qoder-cn', state: 'starting', loginUrl: null });
    await vi.waitFor(() => {
      expect(svc.getLoginState('qoder-cn').state).toBe('waiting');
    });
    const waiting = svc.getLoginState('qoder-cn');
    expect(waiting.loginUrl).toBe('https://qoder.com.cn/device/selectAccounts?code=fixture-login');
    expect(waiting.message).toContain('请在浏览器中打开登录链接完成登录');
    expect(svc.getActiveLoginUrl('qoder-cn')).toBe(waiting.loginUrl);
    expect(loginFixture.loginPid()).toBeGreaterThan(0);

    const loginArgs = loginFixture.invocationArgs().filter((args) => args[0] === 'login');
    expect(loginArgs).toEqual([['login']]);
    for (const args of loginArgs) {
      expect(args).not.toContain('--acp');
      expect(args).not.toContain('--yolo');
      expect(args).not.toContain('--dangerously-skip-permissions');
    }
    writeFileSync(path.join(loginFixture.root, 'release-login'), 'ok', 'utf8');
    await vi.waitFor(() => {
      expect(loginEvents.some((event) => event.state === 'succeeded')).toBe(true);
    });
    const finalState = svc.getLoginState('qoder-cn');
    expect(finalState).toMatchObject({
      providerId: 'qoder-cn',
      state: 'succeeded',
      loginUrl: null,
      message: '登录成功，已更新登录状态。'
    });
    expect(svc.getActiveLoginUrl('qoder-cn')).toBeNull();
    expect(svc.list().agents[0]).toMatchObject({
      status: 'ready',
      loggedIn: true,
      accountLabel: null,
      lastError: null,
      acpReady: null,
      lastVerifiedAt: null
    });
    expect(getExternalAgentRecord(appDb, 'qoder-cn')?.accountLabel).toBeNull();
    expect(JSON.stringify(loginEvents)).not.toContain('fixture-account');
    expect(JSON.stringify(loginEvents)).not.toContain('fixture@example.test');
    expect(readFileSync(path.join(loginFixture.root, 'login-env.txt'), 'utf8')).toBe('');
    expect(loginEvents.map((event) => event.state)).toEqual(['starting', 'waiting', 'succeeded']);
    expect(existsSync(path.join(tempDir, 'external-agent-cache', 'login'))).toBe(true);
  });

  it('reports generic failure messages and detects incomplete login after exit', async () => {
    const failingFixture = makeLoginFixture(path.join(tempDir, 'login-fail'));
    const events: ExternalAgentLoginState[] = [];
    const observed = createService({
      env: {
        ...baseEnv(failingFixture.prefix),
        QODERCN_CONFIG_DIR: failingFixture.configDir,
        QODERCN_FIXTURE_LOGIN_MODE: 'fail'
      },
      emitLoginEvent: (state) => events.push(state)
    });
    await observed.detect('qoder-cn', { force: true });
    await observed.startLogin('qoder-cn');
    await vi.waitFor(() => {
      expect(observed.getLoginState('qoder-cn').state).toBe('failed');
    });
    const failed = observed.getLoginState('qoder-cn');
    expect(failed.message).toBe('登录失败，请稍后重试或在终端运行 qodercn login。');
    expect(JSON.stringify(failed)).not.toContain('fixture@example.test');
    expect(JSON.stringify(events)).not.toContain('fixture@example.test');
    expect(observed.list().agents[0]?.status).toBe('needs_login');

    const incompleteFixture = makeLoginFixture(path.join(tempDir, 'login-incomplete'));
    const incomplete = createService({
      env: {
        ...baseEnv(incompleteFixture.prefix),
        QODERCN_CONFIG_DIR: incompleteFixture.configDir,
        QODERCN_FIXTURE_LOGIN_MODE: 'noop'
      }
    });
    await incomplete.detect('qoder-cn', { force: true });
    await incomplete.startLogin('qoder-cn');
    await vi.waitFor(() => {
      expect(incomplete.getLoginState('qoder-cn').state).toBe('failed');
    });
    expect(incomplete.getLoginState('qoder-cn').message).toBe(
      '登录未完成，请重试或在终端运行 qodercn login。'
    );
    expect(incomplete.list().agents[0]?.status).toBe('needs_login');
  });

  it('cancels, times out and disposes active login processes without leaving them running', async () => {
    const cancelFixture = makeLoginFixture(path.join(tempDir, 'login-cancel'));
    const events: ExternalAgentLoginState[] = [];
    const svc = createService({
      env: {
        ...baseEnv(cancelFixture.prefix),
        QODERCN_CONFIG_DIR: cancelFixture.configDir,
        QODERCN_FIXTURE_LOGIN_MODE: 'hang'
      },
      loginTimeoutMs: 60_000,
      emitLoginEvent: (state) => events.push(state)
    });
    await svc.detect('qoder-cn', { force: true });
    await svc.startLogin('qoder-cn');
    await vi.waitFor(() => {
      expect(svc.getLoginState('qoder-cn').state).toBe('waiting');
      expect(cancelFixture.loginPid()).toBeGreaterThan(0);
      expect(cancelFixture.grandchildPid()).toBeGreaterThan(0);
    });
    const pid = cancelFixture.loginPid();
    const grandchildPid = cancelFixture.grandchildPid();
    const cancelled = await svc.cancelLogin('qoder-cn');
    expect(cancelled.login).toEqual({
      providerId: 'qoder-cn',
      state: 'cancelled',
      loginUrl: null,
      message: '已取消登录。'
    });
    await vi.waitFor(() => {
      expect(isProcessAlive(pid)).toBe(false);
      expect(isProcessAlive(grandchildPid)).toBe(false);
    });
    expect(events.map((event) => event.state)).toContain('cancelled');
    expect(svc.getActiveLoginUrl('qoder-cn')).toBeNull();
    // Repeated cancel is idempotent.
    expect((await svc.cancelLogin('qoder-cn')).login.state).toBe('cancelled');

    const timeoutFixture = makeLoginFixture(path.join(tempDir, 'login-timeout'));
    const timeoutSvc = createService({
      env: {
        ...baseEnv(timeoutFixture.prefix),
        QODERCN_CONFIG_DIR: timeoutFixture.configDir,
        QODERCN_FIXTURE_LOGIN_MODE: 'hang'
      },
      loginTimeoutMs: 150
    });
    await timeoutSvc.detect('qoder-cn', { force: true });
    await timeoutSvc.startLogin('qoder-cn');
    await vi.waitFor(() => {
      expect(timeoutSvc.getLoginState('qoder-cn').state).toBe('failed');
    }, { timeout: 5000 });
    expect(timeoutSvc.getLoginState('qoder-cn').message).toBe(
      '登录超时，请重试或在终端运行 qodercn login。'
    );
    await vi.waitFor(() => {
      expect(isProcessAlive(timeoutFixture.loginPid())).toBe(false);
    });
    timeoutSvc.dispose();
    service = null;

    const disposeFixture = makeLoginFixture(path.join(tempDir, 'login-dispose'));
    const disposeSvc = createService({
      env: {
        ...baseEnv(disposeFixture.prefix),
        QODERCN_CONFIG_DIR: disposeFixture.configDir,
        QODERCN_FIXTURE_LOGIN_MODE: 'hang'
      }
    });
    await disposeSvc.detect('qoder-cn', { force: true });
    await disposeSvc.startLogin('qoder-cn');
    await vi.waitFor(() => {
      expect(disposeFixture.loginPid()).toBeGreaterThan(0);
      expect(disposeSvc.getLoginState('qoder-cn').state).toBe('waiting');
    });
    const disposePid = disposeFixture.loginPid();
    disposeSvc.dispose();
    service = null;
    await vi.waitFor(() => {
      expect(isProcessAlive(disposePid)).toBe(false);
    });
  });

  it('logs out by deleting exact credential files without touching sentinels and re-probes status', async () => {
    const logoutFixture = makeLoginFixture(path.join(tempDir, 'logout'), { loggedIn: true });
    const authDir = path.join(logoutFixture.configDir, '.auth');
    writeFileSync(path.join(authDir, 'user.daily'), 'secret-daily', 'utf8');
    writeFileSync(path.join(authDir, 'user.test'), 'secret-test', 'utf8');
    writeFileSync(path.join(logoutFixture.configDir, 'qoder_oauth_creds.json'), 'secret-oauth', 'utf8');
    writeFileSync(path.join(authDir, 'machine_id'), 'machine-123', 'utf8');
    writeFileSync(path.join(authDir, '.credential-transaction-abc'), 'tx', 'utf8');
    writeFileSync(path.join(logoutFixture.configDir, 'settings.json'), '{"theme":"dark"}', 'utf8');
    const svc = createService({
      env: { ...baseEnv(logoutFixture.prefix), QODERCN_CONFIG_DIR: logoutFixture.configDir }
    });
    await svc.detect('qoder-cn', { force: true });
    probeAgent.mockResolvedValueOnce({} as AgentDto);
    await svc.verify('qoder-cn');
    expect(getExternalAgentRecord(appDb, 'qoder-cn')).toMatchObject({
      status: 'ready',
      loggedIn: true,
      acpReady: true
    });

    const loggedOut = await svc.logout('qoder-cn');
    expect(externalAgentDtoSchema.parse(loggedOut)).toEqual(loggedOut);
    expect(loggedOut).toMatchObject({
      status: 'needs_login',
      loggedIn: false,
      accountLabel: null,
      acpReady: null,
      lastVerifiedAt: null,
      lastError: null,
      updatedAt: clock.toISOString()
    });
    expect(existsSync(path.join(authDir, 'user'))).toBe(false);
    expect(existsSync(path.join(authDir, 'user.daily'))).toBe(false);
    expect(existsSync(path.join(authDir, 'user.test'))).toBe(false);
    expect(existsSync(path.join(logoutFixture.configDir, 'qoder_oauth_creds.json'))).toBe(false);
    expect(readFileSync(path.join(authDir, 'machine_id'), 'utf8')).toBe('machine-123');
    expect(readFileSync(path.join(authDir, '.credential-transaction-abc'), 'utf8')).toBe('tx');
    expect(readFileSync(path.join(logoutFixture.configDir, 'settings.json'), 'utf8')).toBe(
      '{"theme":"dark"}'
    );
    expect(logoutFixture.invocationArgs().slice(-1)).toEqual([['status', '-o', 'json']]);

    const stillFixture = makeLoginFixture(path.join(tempDir, 'logout-still'), { loggedIn: true });
    const stillSvc = createService({
      env: {
        ...baseEnv(stillFixture.prefix),
        QODERCN_CONFIG_DIR: stillFixture.configDir,
        QODERCN_FIXTURE_FORCE_LOGIN: '1'
      }
    });
    await stillSvc.detect('qoder-cn', { force: true });
    const still = await stillSvc.logout('qoder-cn');
    expect(still).toMatchObject({
      status: 'ready',
      loggedIn: true,
      accountLabel: null,
      lastError: '已清除本机登录凭据，但检测到仍处于登录状态（可能由环境变量提供凭据）'
    });
    expect(existsSync(path.join(stillFixture.configDir, '.auth', 'user'))).toBe(false);

    const unknownFixture = makeLoginFixture(path.join(tempDir, 'logout-unknown'), { loggedIn: true });
    const unknownSvc = createService({
      env: {
        ...baseEnv(unknownFixture.prefix),
        QODERCN_CONFIG_DIR: unknownFixture.configDir,
        QODERCN_FIXTURE_STATUS_FAIL: '1'
      }
    });
    const detected = await unknownSvc.detect('qoder-cn', { force: true });
    expect(detected.loggedIn).toBeNull();
    const unknown = await unknownSvc.logout('qoder-cn');
    expect(unknown).toMatchObject({
      status: 'installed',
      loggedIn: null,
      accountLabel: null,
      lastError: '已清除本机登录凭据，但无法确认当前登录状态'
    });
    expect(existsSync(path.join(unknownFixture.configDir, '.auth', 'user'))).toBe(false);
  });

  it('cancels an active login before logging out', async () => {
    const fixtureOut = makeLoginFixture(path.join(tempDir, 'logout-active'));
    const events: ExternalAgentLoginState[] = [];
    const svc = createService({
      env: {
        ...baseEnv(fixtureOut.prefix),
        QODERCN_CONFIG_DIR: fixtureOut.configDir,
        QODERCN_FIXTURE_LOGIN_MODE: 'hang'
      },
      emitLoginEvent: (state) => events.push(state)
    });
    await svc.detect('qoder-cn', { force: true });
    await svc.startLogin('qoder-cn');
    await vi.waitFor(() => {
      expect(svc.getLoginState('qoder-cn').state).toBe('waiting');
      expect(fixtureOut.loginPid()).toBeGreaterThan(0);
    });
    const pid = fixtureOut.loginPid();
    const result = await svc.logout('qoder-cn');
    expect(result).toMatchObject({ status: 'needs_login', loggedIn: false, accountLabel: null });
    expect(svc.getLoginState('qoder-cn').state).toBe('cancelled');
    await vi.waitFor(() => expect(isProcessAlive(pid)).toBe(false));
    expect(events.map((event) => event.state)).toContain('cancelled');
  });

  it('reloads persisted state into a new service instance', async () => {
    const svc = createService();
    await svc.detect('qoder-cn', { force: true });
    svc.dispose();
    service = null;

    const reloaded = createService({ env: baseEnv(path.join(tempDir, 'does-not-exist')), platform: 'win32' });
    const listed = reloaded.list().agents[0]!;
    expect(listed).toMatchObject({
      status: 'ready',
      version: '1.2.6',
      loggedIn: true,
      executablePath: fixture.shimPath,
      launchArgs: [fixture.entryPath]
    });
  });
});
