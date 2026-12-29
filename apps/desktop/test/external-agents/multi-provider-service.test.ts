import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import { ExternalAgentService } from '../../src/main/services/external-agents/service';
import {
  DOUBAO_LATEST_VERSION_URL,
  WORKBUDDY_LATEST_VERSION_URL
} from '../../src/main/services/external-agents/update-checker';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const mockAgentPath = fileURLToPath(
  new URL('../../../../tests/mock-acp-agent/src/index.js', import.meta.url)
);

const tempDirs: string[] = [];

function makeTempDir(prefix = 'cotask-multi-service-test-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeBaseEnv(prefix: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const root = path.join(prefix, '__empty__');
  const home = path.join(root, 'home');
  mkdirSync(home, { recursive: true });
  mkdirSync(path.join(root, 'appdata'), { recursive: true });
  return {
    PATH: prefix,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(root, 'appdata'),
    QODERCN_CLI_BIN: '',
    CODEBUDDY_CLI_BIN: '',
    DOUBAO_CLI_BIN: '',
    ...extra
  };
}

interface WorkBuddyFixture {
  root: string;
  prefix: string;
  packageRoot: string;
  entryPath: string;
  harnessPath: string | null;
  wrapperPath: string | null;
  shimPath: string;
  logPath: string;
  stateFile: string;
  home: string;
  authDir: string;
  authFile: string;
  invocationRecords: () => Array<{ args: string[]; env: Record<string, string | null> }>;
}

const LOGGED_ENV_KEYS = [
  'CODEBUDDY_INTERNET_ENVIRONMENT',
  'CODEBUDDY_INTERNET_ENVIROMENT',
  'CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT',
  'CODEBUDDY_ACP_SERVER_BIN',
  'CODEBUDDY_IS_SANDBOX',
  'ACC_PRODUCT_CONFIG_V3',
  'ELECTRON_RUN_AS_NODE',
  'MY_TEST_TOKEN',
  'DOUBAO_CLI_ACP_LOGIN'
] as const;

function makeWorkBuddyFixture(
  root: string,
  options: {
    authMode?: 'immediate' | 'noop' | 'error' | 'hang';
    authUrl?: string;
    includeHarness?: boolean;
    authInHarness?: boolean;
    includeWrapper?: boolean;
    harnessDelayMs?: number;
    initialAuthState?: string;
  } = {}
): WorkBuddyFixture {
  const prefix = path.join(root, 'npm-prefix');
  const packageRoot = path.join(prefix, 'node_modules', '@tencent-ai', 'codebuddy-code');
  const binDir = path.join(packageRoot, 'bin');
  mkdirSync(binDir, { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@tencent-ai/codebuddy-code', version: '2.192.0' }),
    'utf8'
  );
  const entryPath = path.join(binDir, 'codebuddy');
  const harnessPath = path.join(packageRoot, 'harness', 'bin', 'agent-harness-node.mjs');
  const logPath = path.join(root, 'invocations.log');
  const stateFile = path.join(root, 'auth-state.txt');
  const home = path.join(prefix, '__empty__', 'home');
  const authDir = path.join(home, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth');
  const authFile = path.join(authDir, 'Tencent-Cloud.coding-copilot.info');
  const authMode = options.authMode ?? 'immediate';
  const authUrl = options.authUrl ?? 'https://www.codebuddy.cn/mock-login?code=cotask';
  const includeHarness = options.includeHarness ?? true;
  const authInHarness = options.authInHarness ?? true;
  const includeWrapper = options.includeWrapper ?? false;
  const harnessDelayMs = options.harnessDelayMs ?? 0;
  const initialAuthState = options.initialAuthState ?? 'unauthenticated';
  const logSnippet = `
const fs = require('node:fs');
const envPick = {};
for (const key of ${JSON.stringify([...LOGGED_ENV_KEYS])}) {
  envPick[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : null;
}
`;
  writeFileSync(
    entryPath,
    [
      '#!/usr/bin/env node',
      logSnippet,
      `const args = process.argv.slice(2);`,
      `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, env: envPick }) + '\\n');`,
      `if (args.includes('--version')) { process.stdout.write('codebuddy 2.192.0\\n'); process.exit(0); }`,
      `if (args.includes('--acp')) {`,
      `  const { spawn } = require('node:child_process');`,
      `  const env = Object.assign({}, process.env, {`,
      `    MOCK_ACP_AUTH: '1',`,
      `    MOCK_ACP_AUTH_INITIAL: ${JSON.stringify(initialAuthState)},`,
      `    MOCK_ACP_AUTH_STATE_FILE: ${JSON.stringify(stateFile)},`,
      `    MOCK_ACP_AUTH_MODE: ${JSON.stringify(authMode)},`,
      `    MOCK_ACP_AUTH_URL: ${JSON.stringify(authUrl)}`,
      `  });`,
      `  const child = spawn(process.execPath, [${JSON.stringify(mockAgentPath)}, '--profile', 'full', '--auth'], { stdio: 'inherit', env });`,
      `  child.on('exit', (code) => process.exit(code ?? 0));`,
      `  process.on('SIGTERM', () => { try { child.kill(); } catch {} });`,
      `  process.on('SIGINT', () => { try { child.kill(); } catch {} });`,
      `  return;`,
      `}`,
      `process.stderr.write('unexpected args'); process.exit(1);`
    ].join('\n'),
    'utf8'
  );
  let harnessFile: string | null = null;
  if (includeHarness) {
    mkdirSync(path.dirname(harnessPath), { recursive: true });
    harnessFile = harnessPath;
    writeFileSync(
      harnessPath,
      [
        `import fs from 'node:fs';`,
        `import { spawn } from 'node:child_process';`,
        `const envPick = {};`,
        `for (const key of ${JSON.stringify([...LOGGED_ENV_KEYS])}) {`,
        `  envPick[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : null;`,
        `}`,
        `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args: ['harness', ...process.argv.slice(2)], env: envPick }) + '\\n');`,
        `const env = Object.assign({}, process.env, {`,
        `  MOCK_ACP_AUTH_INITIAL: ${JSON.stringify(initialAuthState)},`,
        `  MOCK_ACP_AUTH_STATE_FILE: ${JSON.stringify(stateFile)},`,
        `  MOCK_ACP_AUTH_MODE: ${JSON.stringify(authMode)},`,
        `  MOCK_ACP_AUTH_URL: ${JSON.stringify(authUrl)}`,
        `});`,
        `const mockArgs = [${JSON.stringify(mockAgentPath)}, '--profile', 'full'${authInHarness ? ", '--auth'" : ''}];`,
        `const start = () => {`,
        `  const child = spawn(process.execPath, mockArgs, { stdio: 'inherit', env });`,
        `  child.on('exit', (code) => process.exit(code ?? 0));`,
        `  process.on('SIGTERM', () => { try { child.kill(); } catch {} });`,
        `  process.on('SIGINT', () => { try { child.kill(); } catch {} });`,
        `};`,
        `if (${harnessDelayMs} > 0) setTimeout(start, ${harnessDelayMs}); else start();`
      ].join('\n'),
      'utf8'
    );
  }
  let wrapperFile: string | null = null;
  if (includeWrapper) {
    const wrapperPath = path.join(binDir, 'codebuddy-acp-server');
    wrapperFile = wrapperPath;
    writeFileSync(
      wrapperPath,
      [
        `#!/usr/bin/env node`,
        logSnippet,
        `const { spawn } = require('node:child_process');`,
        `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args: ['wrapper', ...process.argv.slice(2)], env: envPick }) + '\\n');`,
        `const env = Object.assign({}, process.env, {`,
        `  MOCK_ACP_AUTH: '1',`,
        `  MOCK_ACP_AUTH_INITIAL: ${JSON.stringify(initialAuthState)},`,
        `  MOCK_ACP_AUTH_STATE_FILE: ${JSON.stringify(stateFile)},`,
        `  MOCK_ACP_AUTH_MODE: ${JSON.stringify(authMode)},`,
        `  MOCK_ACP_AUTH_URL: ${JSON.stringify(authUrl)}`,
        `});`,
        `const child = spawn(process.execPath, [${JSON.stringify(mockAgentPath)}, '--profile', 'full', '--auth'], { stdio: 'inherit', env });`,
        `child.on('exit', (code) => process.exit(code ?? 0));`,
        `process.on('SIGTERM', () => { try { child.kill(); } catch {} });`,
        `process.on('SIGINT', () => { try { child.kill(); } catch {} });`
      ].join('\n'),
      'utf8'
    );
  }
  const shimPath = path.join(prefix, 'codebuddy.cmd');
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
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%dp0%\\node.exe"  "%dp0%\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\codebuddy" %*'
    ].join('\r\n'),
    'utf8'
  );
  mkdirSync(home, { recursive: true });
  return {
    root,
    prefix,
    packageRoot,
    entryPath,
    harnessPath: harnessFile,
    wrapperPath: wrapperFile,
    shimPath,
    logPath,
    stateFile,
    home,
    authDir,
    authFile,
    invocationRecords: () => {
      if (!existsSync(logPath)) return [];
      const text = readFileSync(logPath, 'utf8').trim();
      return text === ''
        ? []
        : text
            .split('\n')
            .map((line) => JSON.parse(line) as { args: string[]; env: Record<string, string | null> });
    }
  };
}

interface DoubaoFixture {
  root: string;
  prefix: string;
  entryPath: string;
  shimPath: string;
  logPath: string;
  loginFile: string;
  invocationRecords: () => Array<{ args: string[]; env: Record<string, string | null> }>;
}

function makeDoubaoFixture(root: string): DoubaoFixture {
  const prefix = path.join(root, 'npm-prefix');
  const packageRoot = path.join(prefix, 'node_modules', '@bytedance', 'doubao-cli');
  const scriptsDir = path.join(packageRoot, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@bytedance/doubao-cli', version: '2.42.1' }),
    'utf8'
  );
  const entryPath = path.join(scriptsDir, 'run.cjs');
  const logPath = path.join(root, 'invocations.log');
  const loginFile = path.join(root, 'doubao-login.flag');
  writeFileSync(
    entryPath,
    [
      `const fs = require('node:fs');`,
      `const args = process.argv.slice(2);`,
      `const envPick = {};`,
      `for (const key of ${JSON.stringify([...LOGGED_ENV_KEYS])}) {`,
      `  envPick[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : null;`,
      `}`,
      `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args, env: envPick }) + '\\n');`,
      `if (args.includes('--version')) { process.stdout.write('doubao 2.42.1\\n'); process.exit(0); }`,
      `if (args[0] === 'auth' && args[1] === 'status') {`,
      `  process.stdout.write('account-secret-fixture\\n');`,
      `  process.exit(fs.existsSync(${JSON.stringify(loginFile)}) ? 0 : 4);`,
      `}`,
      `if (args[0] === 'logout') {`,
      `  if (process.env.DOUBAO_FIXTURE_FAIL_LOGOUT === '1') { process.stdout.write('logout failed account-secret-fixture\\n'); process.exit(1); }`,
      `  try { fs.unlinkSync(${JSON.stringify(loginFile)}); } catch {}`,
      `  process.stdout.write('logout ok\\n');`,
      `  process.exit(0);`,
      `}`,
      `if (args.includes('--acp')) {`,
      `  if (process.env.DOUBAO_CLI_ACP_LOGIN !== undefined) {`,
      `    process.stderr.write('auth_unavailable: interactive QR login is unavailable in ACP mode\\n');`,
      `    process.exit(3);`,
      `  }`,
      `  const { spawn } = require('node:child_process');`,
      `  const child = spawn(process.execPath, [${JSON.stringify(mockAgentPath)}, '--profile', 'full'], { stdio: 'inherit', env: process.env });`,
      `  child.on('exit', (code) => process.exit(code ?? 0));`,
      `  process.on('SIGTERM', () => { try { child.kill(); } catch {} });`,
      `  return;`,
      `}`,
      `process.stderr.write('unexpected args'); process.exit(1);`
    ].join('\n'),
    'utf8'
  );
  const shimPath = path.join(prefix, 'doubao.cmd');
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
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%dp0%\\node.exe"  "%dp0%\\node_modules\\@bytedance\\doubao-cli\\scripts\\run.cjs" %*'
    ].join('\r\n'),
    'utf8'
  );
  return {
    root,
    prefix,
    entryPath,
    shimPath,
    logPath,
    loginFile,
    invocationRecords: () => {
      if (!existsSync(logPath)) return [];
      const text = readFileSync(logPath, 'utf8').trim();
      return text === ''
        ? []
        : text
            .split('\n')
            .map((line) => JSON.parse(line) as { args: string[]; env: Record<string, string | null> });
    }
  };
}

function assertDomesticWorkBuddyEnv(env: Record<string, string | null>): void {
  expect(env['CODEBUDDY_INTERNET_ENVIRONMENT']).toBe('internal');
  expect(env['CODEBUDDY_INTERNET_ENVIROMENT']).toBe('internal');
  expect(env['CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT']).toBe('internal');
  expect(env['CODEBUDDY_ACP_SERVER_BIN']).toBe('');
  expect(env['CODEBUDDY_IS_SANDBOX']).toBe('');
  expect(JSON.parse(env['ACC_PRODUCT_CONFIG_V3'] ?? '{}')).toEqual({
    endpoint: 'https://www.workbuddy.cn'
  });
  expect(env['ELECTRON_RUN_AS_NODE']).toBe('1');
  expect(env['MY_TEST_TOKEN']).toBeNull();
}

function assertSafeInvocationArgs(args: string[]): void {
  for (const forbidden of [
    '--yolo',
    '--dangerously-skip-permissions',
    '--permission-mode',
    'bypassPermissions',
    '--dangerously-bypass-approvals-and-sandbox',
    '-y',
    'update',
    '--service-stop'
  ]) {
    expect(args).not.toContain(forbidden);
  }
  expect(args).not.toContain('login');
}

describe('ExternalAgentService multi-provider flows', () => {
  let tempDir: string;
  let appDb: AppDatabase;
  let workspaceId: string;
  let clock: Date;
  let probeAgent: ReturnType<typeof vi.fn<(agentId: string) => Promise<AgentDto>>>;
  let service: ExternalAgentService | null;

  beforeEach(() => {
    tempDir = makeTempDir();
    appDb = openAppDatabase({ dataDir: path.join(tempDir, 'data'), migrationsFolder });
    expect(appDb.status).toBe('ready');
    workspaceId = ensureCollaborationSeed(appDb).workspaceId;
    clock = new Date('2026-12-28T09:00:00.000Z');
    probeAgent = vi.fn();
    service = null;
  });

  afterEach(async () => {
    service?.dispose();
    appDb.close();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      for (let attempt = 0; ; attempt += 1) {
        try {
          rmSync(dir, { recursive: true, force: true });
          break;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (attempt >= 80 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'ENOTEMPTY')) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
    }
  });

  function createService(
    env: NodeJS.ProcessEnv,
    options: Partial<ConstructorParameters<typeof ExternalAgentService>[0]> = {}
  ): ExternalAgentService {
    service = new ExternalAgentService({
      appDb,
      workspaceId,
      probeAgent,
      env,
      platform: 'win32',
      now: () => clock,
      startupDelayMs: 5,
      cacheDir: path.join(tempDir, 'external-agent-cache'),
      log: () => undefined,
      ...options
    });
    return service;
  }

  it('logs in WorkBuddy via ACP internal auth, accepts only allowed domestic URLs and discards account meta', async () => {
    const fixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-login'), {
      authMode: 'immediate',
      authUrl: 'https://www.codebuddy.cn/mock-login?code=cotask'
    });
    const events: ExternalAgentLoginState[] = [];
    const svc = createService(
      makeBaseEnv(fixture.prefix, {
        MY_TEST_TOKEN: 'must-not-leak-to-login',
        CODEBUDDY_IS_SANDBOX: '1'
      }),
      { emitLoginEvent: (state) => events.push(state) }
    );

    const detected = await svc.detect('workbuddy', { force: true });
    expect(externalAgentDtoSchema.parse(detected)).toEqual(detected);
    expect(detected).toMatchObject({
      providerId: 'workbuddy',
      status: 'needs_login',
      enabled: true,
      version: '2.192.0',
      installChannel: 'npm',
      loggedIn: false,
      accountLabel: null,
      executablePath: fixture.shimPath,
      launcherKind: 'node',
      launchCommand: process.execPath,
      launchArgs: [fixture.entryPath],
      loginMode: 'browser',
      loginCommand: null,
      logoutMode: 'cli',
      logoutCommand: null,
      updateCommand: 'codebuddy update'
    });
    expect(getAgentDto(appDb, 'external:workbuddy')).toMatchObject({
      id: 'external:workbuddy',
      name: 'WorkBuddy',
      command: process.execPath,
      args: [fixture.entryPath, '--acp'],
      enabled: true
    });

    const started = await svc.startLogin('workbuddy');
    expect(started.login).toMatchObject({
      providerId: 'workbuddy',
      state: 'starting',
      loginUrl: null
    });
    await vi.waitFor(() => {
      expect(svc.getLoginState('workbuddy').state).toBe('succeeded');
    }, { timeout: 15000 });
    const waiting = events.find((event) => event.state === 'waiting');
    expect(waiting).toEqual({
      providerId: 'workbuddy',
      state: 'waiting',
      loginUrl: 'https://www.codebuddy.cn/mock-login?code=cotask',
      message: '请在浏览器中打开登录链接完成登录，完成后会自动检测登录状态。'
    });
    const finalState = svc.getLoginState('workbuddy');
    expect(finalState).toEqual({
      providerId: 'workbuddy',
      state: 'succeeded',
      loginUrl: null,
      message: '登录成功，已更新登录状态。'
    });
    expect(svc.getActiveLoginUrl('workbuddy')).toBeNull();
    expect(events.map((event) => event.state)).toEqual(['starting', 'waiting', 'succeeded']);
    expect(JSON.stringify(events)).not.toContain('mock@example.test');
    expect(JSON.stringify(events)).not.toContain('mock-account');
    expect(readFileSync(fixture.stateFile, 'utf8').trim()).toBe('authenticated');

    const ready = svc.list().agents.find((agent) => agent.providerId === 'workbuddy');
    expect(ready).toMatchObject({
      status: 'ready',
      loggedIn: true,
      accountLabel: null,
      lastError: null,
      acpReady: null,
      lastVerifiedAt: null
    });
    expect(getExternalAgentRecord(appDb, 'workbuddy')?.accountLabel).toBeNull();

    const calls = fixture.invocationRecords();
    const acpCall = calls.find((call) => call.args.includes('--acp'));
    expect(acpCall?.args).toEqual(['--acp']);
    const harnessCalls = calls.filter((call) => call.args[0] === 'harness');
    expect(harnessCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) {
      assertSafeInvocationArgs(call.args);
      assertDomesticWorkBuddyEnv(call.env);
    }
    for (const call of harnessCalls) {
      expect(call.args).toEqual(['harness', '--acp-version', 'v1']);
    }
    expect(JSON.stringify(ready)).not.toContain('mock@example.test');
    expect(JSON.stringify(ready)).not.toContain('mock-account');
  }, 25000);

  it('rejects non-whitelisted WorkBuddy URLs and handles error, timeout and cancellation', async () => {
    const evilFixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-evil'), {
      authMode: 'noop',
      authUrl: 'https://www.codebuddy.ai/login?code=evil'
    });
    const events: ExternalAgentLoginState[] = [];
    const svc = createService(makeBaseEnv(evilFixture.prefix), {
      emitLoginEvent: (state) => events.push(state)
    });
    await svc.detect('workbuddy', { force: true });
    await svc.startLogin('workbuddy');
    await vi.waitFor(() => {
      expect(svc.getLoginState('workbuddy').state).toBe('failed');
    }, { timeout: 15000 });
    expect(svc.getLoginState('workbuddy')).toEqual({
      providerId: 'workbuddy',
      state: 'failed',
      loginUrl: null,
      message: '登录未完成，请重试。'
    });
    expect(events.some((event) => event.state === 'waiting')).toBe(false);
    expect(svc.getActiveLoginUrl('workbuddy')).toBeNull();
    expect(JSON.stringify(events)).not.toContain('codebuddy.ai');

    const errorFixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-error'), {
      authMode: 'error',
      authUrl: 'https://www.codebuddy.cn/login?code=error'
    });
    const errorSvc = createService(makeBaseEnv(errorFixture.prefix), {
      emitLoginEvent: (state) => events.push(state)
    });
    service = errorSvc;
    await errorSvc.detect('workbuddy', { force: true });
    await errorSvc.startLogin('workbuddy');
    await vi.waitFor(() => {
      expect(errorSvc.getLoginState('workbuddy').state).toBe('failed');
    }, { timeout: 15000 });
    expect(errorSvc.getLoginState('workbuddy').message).toBe('登录失败，请稍后重试。');
    expect(JSON.stringify(errorSvc.getLoginState('workbuddy'))).not.toContain('mock@example.test');
    expect(errorSvc.list().agents.find((agent) => agent.providerId === 'workbuddy')?.status).toBe(
      'needs_login'
    );

    const hangFixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-hang'), { authMode: 'hang' });
    const hangSvc = createService(makeBaseEnv(hangFixture.prefix), {
      loginTimeoutMs: 60_000,
      emitLoginEvent: (state) => events.push(state)
    });
    service = hangSvc;
    await hangSvc.detect('workbuddy', { force: true });
    await hangSvc.startLogin('workbuddy');
    await vi.waitFor(() => {
      expect(hangSvc.getLoginState('workbuddy').state).toBe('waiting');
    }, { timeout: 15000 });
    expect(hangSvc.getActiveLoginUrl('workbuddy')).toBe(
      'https://www.codebuddy.cn/mock-login?code=cotask'
    );
    const cancelled = await hangSvc.cancelLogin('workbuddy');
    expect(cancelled.login).toEqual({
      providerId: 'workbuddy',
      state: 'cancelled',
      loginUrl: null,
      message: '已取消登录。'
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(hangSvc.getLoginState('workbuddy').state).toBe('cancelled');
    expect(hangSvc.getActiveLoginUrl('workbuddy')).toBeNull();

    const timeoutFixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-timeout'), { authMode: 'hang' });
    const timeoutSvc = createService(makeBaseEnv(timeoutFixture.prefix), { loginTimeoutMs: 200 });
    service = timeoutSvc;
    await timeoutSvc.detect('workbuddy', { force: true });
    await timeoutSvc.startLogin('workbuddy');
    await vi.waitFor(() => {
      expect(timeoutSvc.getLoginState('workbuddy').state).toBe('failed');
    }, { timeout: 15000 });
    expect(timeoutSvc.getLoginState('workbuddy').message).toBe('登录超时，请重试。');
  }, 45000);

  it('uses WorkBuddy ACP logout and falls back to deleting only exact credential files', async () => {
    const acpFixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-logout-acp'), {
      initialAuthState: 'authenticated'
    });
    const acpSvc = createService(makeBaseEnv(acpFixture.prefix));
    const detected = await acpSvc.detect('workbuddy', { force: true });
    expect(detected).toMatchObject({ status: 'ready', loggedIn: true });
    probeAgent.mockResolvedValueOnce({} as AgentDto);
    await acpSvc.verify('workbuddy');
    expect(getExternalAgentRecord(appDb, 'workbuddy')).toMatchObject({
      status: 'ready',
      loggedIn: true,
      acpReady: true
    });
    const loggedOut = await acpSvc.logout('workbuddy');
    expect(externalAgentDtoSchema.parse(loggedOut)).toEqual(loggedOut);
    expect(loggedOut).toMatchObject({
      status: 'needs_login',
      loggedIn: false,
      accountLabel: null,
      acpReady: null,
      lastVerifiedAt: null,
      lastError: null
    });
    expect(readFileSync(acpFixture.stateFile, 'utf8').trim()).toBe('unauthenticated');

    const fileFixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-logout-files'), {
      includeHarness: false
    });
    mkdirSync(fileFixture.authDir, { recursive: true });
    writeFileSync(fileFixture.authFile, 'fixture-auth-secret', 'utf8');
    writeFileSync(`${fileFixture.authFile}.logged-out`, '', 'utf8');
    writeFileSync(`${fileFixture.authFile}.logout-origin.json`, '{"origin":"fixture"}', 'utf8');
    const sentinel = path.join(fileFixture.authDir, 'workbuddy-desktop.info');
    writeFileSync(sentinel, 'pre-existing-sentinel', 'utf8');
    const sibling = path.join(fileFixture.authDir, 'other.info');
    writeFileSync(sibling, 'other-fixture', 'utf8');
    // The marker file wins over the auth file, so remove it before detecting.
    rmSync(`${fileFixture.authFile}.logged-out`, { force: true });

    const fileSvc = createService(makeBaseEnv(fileFixture.prefix));
    service = fileSvc;
    const fileDetected = await fileSvc.detect('workbuddy', { force: true });
    expect(fileDetected).toMatchObject({ status: 'ready', loggedIn: true, lastError: null });
    const fileLoggedOut = await fileSvc.logout('workbuddy');
    expect(fileLoggedOut).toMatchObject({
      status: 'needs_login',
      loggedIn: false,
      accountLabel: null,
      lastError: null
    });
    expect(existsSync(fileFixture.authFile)).toBe(false);
    expect(existsSync(`${fileFixture.authFile}.logout-origin.json`)).toBe(false);
    expect(readFileSync(sentinel, 'utf8')).toBe('pre-existing-sentinel');
    expect(readFileSync(sibling, 'utf8')).toBe('other-fixture');

    const fallbackFixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-logout-fallback'), {
      authInHarness: false
    });
    mkdirSync(fallbackFixture.authDir, { recursive: true });
    writeFileSync(fallbackFixture.authFile, 'fixture-auth-secret', 'utf8');
    const fallbackSvc = createService(makeBaseEnv(fallbackFixture.prefix));
    service = fallbackSvc;
    const fallbackDetected = await fallbackSvc.detect('workbuddy', { force: true });
    expect(fallbackDetected).toMatchObject({ status: 'ready', loggedIn: true });
    const fallbackLoggedOut = await fallbackSvc.logout('workbuddy');
    expect(fallbackLoggedOut).toMatchObject({
      status: 'needs_login',
      loggedIn: false,
      lastError: null
    });
    expect(existsSync(fallbackFixture.authFile)).toBe(false);
    expect(existsSync(fallbackFixture.harnessPath!)).toBe(true);
  }, 30000);

  it('falls back to the bundled wrapper when the WorkBuddy harness fails at runtime', async () => {
    const fixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-wrapper-fallback'), {
      includeHarness: true,
      authInHarness: false,
      includeWrapper: true,
      initialAuthState: 'authenticated'
    });
    mkdirSync(fixture.authDir, { recursive: true });
    writeFileSync(fixture.authFile, 'fixture-auth-secret', 'utf8');
    const svc = createService(makeBaseEnv(fixture.prefix));

    const detected = await svc.detect('workbuddy', { force: true });
    expect(detected).toMatchObject({ status: 'ready', loggedIn: true, version: '2.192.0' });
    let calls = fixture.invocationRecords();
    expect(calls.some((call) => call.args[0] === 'harness')).toBe(true);
    expect(calls.some((call) => call.args[0] === 'wrapper')).toBe(true);

    const loggedOut = await svc.logout('workbuddy');
    expect(loggedOut).toMatchObject({ status: 'needs_login', loggedIn: false, lastError: null });
    expect(readFileSync(fixture.stateFile, 'utf8').trim()).toBe('unauthenticated');
    expect(existsSync(fixture.authFile)).toBe(true);
    calls = fixture.invocationRecords();
    expect(calls.filter((call) => call.args[0] === 'wrapper').length).toBeGreaterThanOrEqual(3);
    for (const call of calls) {
      assertSafeInvocationArgs(call.args);
      assertDomesticWorkBuddyEnv(call.env);
    }
  }, 30000);

  it('discards stale login finalization after cancel, logout or dispose during the status probe window', async () => {
    const probeDelayMs = 250;
    const waitForFinalizeProbe = async (
      fixture: WorkBuddyFixture,
      svc: ExternalAgentService
    ): Promise<void> => {
      await vi.waitFor(
        () => {
          const harnessCalls = fixture
            .invocationRecords()
            .filter((call) => call.args[0] === 'harness');
          expect(harnessCalls.length).toBeGreaterThanOrEqual(2);
        },
        { timeout: 15000 }
      );
      expect(svc.getLoginState('workbuddy').state).toBe('waiting');
    };

    const cancelFixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-finalize-cancel'), {
      harnessDelayMs: probeDelayMs
    });
    const cancelEvents: ExternalAgentLoginState[] = [];
    const cancelSvc = createService(makeBaseEnv(cancelFixture.prefix), {
      emitLoginEvent: (state) => cancelEvents.push(state)
    });
    await cancelSvc.detect('workbuddy', { force: true });
    await cancelSvc.startLogin('workbuddy');
    await waitForFinalizeProbe(cancelFixture, cancelSvc);
    const cancelled = await cancelSvc.cancelLogin('workbuddy');
    expect(cancelled.login.state).toBe('cancelled');
    await new Promise((resolve) => setTimeout(resolve, probeDelayMs + 250));
    expect(cancelSvc.getLoginState('workbuddy').state).toBe('cancelled');
    expect(cancelSvc.getActiveLoginUrl('workbuddy')).toBeNull();
    expect(cancelEvents.some((event) => event.state === 'succeeded')).toBe(false);

    const logoutFixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-finalize-logout'), {
      harnessDelayMs: probeDelayMs
    });
    const logoutSvc = createService(makeBaseEnv(logoutFixture.prefix));
    await logoutSvc.detect('workbuddy', { force: true });
    await logoutSvc.startLogin('workbuddy');
    await waitForFinalizeProbe(logoutFixture, logoutSvc);
    const loggedOut = await logoutSvc.logout('workbuddy');
    expect(loggedOut).toMatchObject({ status: 'needs_login', loggedIn: false });
    expect(logoutSvc.getLoginState('workbuddy').state).toBe('cancelled');
    expect(logoutSvc.getActiveLoginUrl('workbuddy')).toBeNull();

    const disposeFixture = makeWorkBuddyFixture(path.join(tempDir, 'wb-finalize-dispose'), {
      harnessDelayMs: probeDelayMs
    });
    const disposeEvents: ExternalAgentLoginState[] = [];
    const disposeSvc = createService(makeBaseEnv(disposeFixture.prefix), {
      emitLoginEvent: (state) => disposeEvents.push(state)
    });
    await disposeSvc.detect('workbuddy', { force: true });
    await disposeSvc.startLogin('workbuddy');
    await waitForFinalizeProbe(disposeFixture, disposeSvc);
    const eventsBeforeDispose = disposeEvents.length;
    disposeSvc.dispose();
    service = null;
    await new Promise((resolve) => setTimeout(resolve, probeDelayMs + 250));
    expect(disposeEvents).toHaveLength(eventsBeforeDispose);
    expect(disposeSvc.getLoginState('workbuddy').state).not.toBe('succeeded');
  }, 60000);

  it('requires terminal login for Doubao, supports CLI status/logout and never exposes raw output', async () => {
    const fixture = makeDoubaoFixture(path.join(tempDir, 'doubao'));
    const events: ExternalAgentLoginState[] = [];
    const svc = createService(
      makeBaseEnv(fixture.prefix, { MY_TEST_TOKEN: 'must-not-leak-to-doubao' }),
      { emitLoginEvent: (state) => events.push(state) }
    );
    const detected = await svc.detect('doubao', { force: true });
    expect(externalAgentDtoSchema.parse(detected)).toEqual(detected);
    expect(detected).toMatchObject({
      providerId: 'doubao',
      status: 'needs_login',
      enabled: true,
      version: '2.42.1',
      installChannel: 'npm',
      loggedIn: false,
      accountLabel: null,
      loginMode: 'terminal',
      loginCommand: 'doubao login',
      logoutMode: 'cli',
      logoutCommand: 'doubao logout',
      updateCommand: 'doubao update',
      executablePath: fixture.shimPath,
      launcherKind: 'node',
      launchCommand: process.execPath,
      launchArgs: [fixture.entryPath]
    });
    expect(getAgentDto(appDb, 'external:doubao')).toMatchObject({
      id: 'external:doubao',
      name: 'Doubao',
      command: process.execPath,
      args: [fixture.entryPath, '--acp'],
      enabled: true
    });
    const beforeLogin = fixture.invocationRecords().length;
    const loginFailure = await svc.startLogin('doubao').catch((error: unknown) => error);
    expect(loginFailure).toBeInstanceOf(AppError);
    expect(loginFailure).toMatchObject({
      code: 'CONFLICT',
      message: 'Doubao CLI 请在终端运行 doubao login 完成登录'
    });
    expect(svc.getLoginState('doubao')).toEqual({
      providerId: 'doubao',
      state: 'idle',
      loginUrl: null,
      message: null
    });
    expect(svc.getActiveLoginUrl('doubao')).toBeNull();
    expect(fixture.invocationRecords()).toHaveLength(beforeLogin);
    expect(events).toHaveLength(0);
    assertSafeInvocationArgs(fixture.invocationRecords().flatMap((call) => call.args));

    writeFileSync(fixture.loginFile, 'logged-in', 'utf8');
    const loggedIn = await svc.checkLogin('doubao');
    expect(loggedIn).toMatchObject({
      status: 'ready',
      loggedIn: true,
      accountLabel: null,
      lastError: null
    });
    expect(JSON.stringify(loggedIn)).not.toContain('account-secret-fixture');
    const models = await svc.listModels('doubao');
    expect(models.models.map((model) => model.value)).toEqual([
      'auto',
      'qmodel_latest',
      'dfmodel',
      'mmodel_latest'
    ]);
    const acpCalls = fixture.invocationRecords().filter((call) => call.args.includes('--acp'));
    expect(acpCalls).toHaveLength(1);
    expect(acpCalls[0]?.env['DOUBAO_CLI_ACP_LOGIN']).toBeNull();
    const already = await svc.startLogin('doubao');
    expect(already.login).toEqual({
      providerId: 'doubao',
      state: 'succeeded',
      loginUrl: null,
      message: '当前已登录；如需切换账号，请先退出登录。'
    });
    expect(svc.getActiveLoginUrl('doubao')).toBeNull();

    const loggedOut = await svc.logout('doubao');
    expect(loggedOut).toMatchObject({
      status: 'needs_login',
      loggedIn: false,
      accountLabel: null,
      acpReady: null,
      lastVerifiedAt: null,
      lastError: null
    });
    expect(existsSync(fixture.loginFile)).toBe(false);
    const calls = fixture.invocationRecords();
    expect(calls.some((call) => call.args[0] === 'logout')).toBe(true);
    expect(calls.some((call) => call.args[0] === 'auth' && call.args[1] === 'status')).toBe(true);
    for (const call of calls) {
      expect(call.env['DOUBAO_CLI_ACP_LOGIN']).toBeNull();
      expect(call.env['MY_TEST_TOKEN']).toBeNull();
      assertSafeInvocationArgs(call.args);
      expect(call.args[0]).not.toBe('login');
    }
    expect(JSON.stringify(loggedOut)).not.toContain('account-secret-fixture');

    const failFixture = makeDoubaoFixture(path.join(tempDir, 'doubao-fail'));
    writeFileSync(failFixture.loginFile, 'logged-in', 'utf8');
    const failSvc = createService(
      makeBaseEnv(failFixture.prefix, { DOUBAO_FIXTURE_FAIL_LOGOUT: '1' })
    );
    service = failSvc;
    await failSvc.detect('doubao', { force: true });
    const logoutFailure = await failSvc.logout('doubao').catch((error: unknown) => error);
    expect(logoutFailure).toBeInstanceOf(AppError);
    expect(logoutFailure).toMatchObject({
      code: 'INTERNAL',
      message: '退出登录失败，请稍后重试或在终端运行 doubao logout'
    });
    expect((logoutFailure as Error).message).not.toContain('account-secret-fixture');
    expect(failSvc.list().agents.find((agent) => agent.providerId === 'doubao')).toMatchObject({
      status: 'ready',
      loggedIn: true
    });
  }, 30000);

  it('checks provider-specific update URLs and adds provider-aware ACP auth hints', async () => {
    const wb = makeWorkBuddyFixture(path.join(tempDir, 'wb-update'));
    const db = makeDoubaoFixture(path.join(tempDir, 'db-update'));
    mkdirSync(wb.authDir, { recursive: true });
    writeFileSync(wb.authFile, 'fixture', 'utf8');
    const env = makeBaseEnv(wb.prefix, {
      PATH: `${wb.prefix}${path.delimiter}${db.prefix}`
    });
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ version: '99.0.0' }), { status: 200 });
    }) as typeof fetch;
    const svc = createService(env, { fetchImpl });
    await svc.detect('workbuddy', { force: true });
    await svc.detect('doubao', { force: true });
    const wbUpdate = await svc.checkUpdates('workbuddy');
    expect(wbUpdate).toMatchObject({
      providerId: 'workbuddy',
      updateStatus: 'update_available',
      latestVersion: '99.0.0',
      updateMessage: '发现新版本 99.0.0，可运行 codebuddy update 手动升级'
    });
    const dbUpdate = await svc.checkUpdates('doubao');
    expect(dbUpdate).toMatchObject({
      providerId: 'doubao',
      updateStatus: 'update_available',
      latestVersion: '99.0.0',
      updateMessage: '发现新版本 99.0.0，可运行 doubao update 手动升级'
    });
    expect(urls).toEqual([WORKBUDDY_LATEST_VERSION_URL, DOUBAO_LATEST_VERSION_URL]);

    probeAgent.mockRejectedValueOnce(new AppError('INTERNAL', 'HTTP 401 Unauthorized'));
    const wbVerify = await svc.verify('workbuddy');
    expect(wbVerify.acpReady).toBe(false);
    expect(wbVerify.lastError).toContain('设置 → 外部智能体');
    expect(wbVerify.lastError).toContain('点击登录');
    expect(wbVerify.lastError).not.toContain('qodercn login');

    probeAgent.mockRejectedValueOnce(new AppError('INTERNAL', 'HTTP 401 Unauthorized'));
    const dbVerify = await svc.verify('doubao');
    expect(dbVerify.acpReady).toBe(false);
    expect(dbVerify.lastError).toContain('doubao login');
    expect(dbVerify.lastError).not.toContain('qodercn login');
  }, 25000);
});
