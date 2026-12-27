import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, externalAgentDtoSchema, type AgentDto } from '@cotask/core';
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

  it('lists the default qoder-cn entry and persists detection without leaking account values', async () => {
    const svc = createService();
    const initial = svc.list();
    expect(initial.agents).toHaveLength(1);
    const initialDto = initial.agents[0]!;
    expect(externalAgentDtoSchema.parse(initialDto)).toEqual(initialDto);
    expect(initialDto).toMatchObject({
      providerId: 'qoder-cn',
      name: 'Qoder CN',
      status: 'not_installed',
      enabled: true,
      accountLabel: null,
      updateCommand: 'qodercn update',
      acpSupported: true,
      installChannel: 'unknown',
      updateStatus: 'unknown'
    });
    expect(initialDto.installInstructions.windowsCommand).toContain('install.ps1');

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
  });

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
