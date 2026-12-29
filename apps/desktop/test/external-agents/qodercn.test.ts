import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildSanitizedCommandEnv,
  detectExternalAgent,
  parseStatusJson,
  probeQoderCnLoginStatus,
  qoderCnCredentialFilePaths,
  resolveExternalAgentProbeCwd,
  resolveQoderCnConfigDir,
  runCommandProbe,
  type CommandProbeOptions,
  type CommandProbeResult,
  type CommandRunner
} from '../../src/main/services/external-agents/qodercn-detector';
import {
  QODERCN_LATEST_VERSION_URL,
  checkQoderCnUpdate,
  compareSemver,
  parseSemver
} from '../../src/main/services/external-agents/update-checker';
import {
  buildQoderCnLoginSpec,
  buildQoderCnSpawnSpec,
  extractQoderCnLoginUrl,
  isAllowedQoderCnLoginUrl,
  isQoderCnAuthError,
  qoderCnPermissionPlan,
  withQoderCnAuthHint
} from '../../src/main/services/external-agents/qodercn-acp';
import { getExternalAgentProvider } from '../../src/main/services/external-agents/registry';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'cotask-qoder-test-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

interface ShimFixture {
  root: string;
  prefix: string;
  packageRoot: string;
  entryPath: string;
  shimPath: string;
}

function makeShimFixture(options: {
  packageName?: string;
  shimTarget?: string;
  shimContent?: string;
  removeEntry?: boolean;
} = {}): ShimFixture {
  const root = makeTempDir();
  const prefix = path.join(root, 'npm-prefix');
  const packageRoot = path.join(prefix, 'node_modules', '@qodercn-ai', 'qoderclicn');
  mkdirSync(path.join(packageRoot, 'bundle'), { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: options.packageName ?? '@qodercn-ai/qoderclicn', version: '1.2.6' }),
    'utf8'
  );
  const entryPath = path.join(packageRoot, 'bundle', 'qodercn-npm-dispatcher.cjs');
  if (!options.removeEntry) {
    writeFileSync(entryPath, '// fixture dispatcher\n', 'utf8');
  }
  const shimPath = path.join(prefix, 'qodercn.cmd');
  const target =
    options.shimTarget ?? '%dp0%\\node_modules\\@qodercn-ai\\qoderclicn\\bundle\\qodercn-npm-dispatcher.cjs';
  const content =
    options.shimContent ??
    [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%dp0%\\node.exe"  "' + target + '" %*'
    ].join('\r\n');
  writeFileSync(shimPath, content, 'utf8');
  return { root, prefix, packageRoot, entryPath, shimPath };
}

function baseEnv(prefix: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const empty = path.join(prefix, '__empty__');
  mkdirSync(path.join(empty, 'home'), { recursive: true });
  mkdirSync(path.join(empty, 'appdata'), { recursive: true });
  mkdirSync(path.join(empty, 'config'), { recursive: true });
  return {
    PATH: prefix,
    HOME: path.join(empty, 'home'),
    USERPROFILE: path.join(empty, 'home'),
    APPDATA: path.join(empty, 'appdata'),
    QODERCN_CONFIG_DIR: path.join(empty, 'config'),
    ...extra
  };
}

function okProbe(stdout: string): CommandProbeResult {
  return { stdout, stderr: '', exitCode: 0, timedOut: false };
}

function makeRunner(calls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }>, options: {
  version?: CommandProbeResult;
  status?: CommandProbeResult;
  help?: CommandProbeResult;
} = {}): CommandRunner {
  return async (command, args, probeOptions) => {
    calls.push({ command, args, ...(probeOptions ? { options: probeOptions } : {}) });
    if (args.includes('--help')) {
      return options.help ?? okProbe('Usage: qodercn <command>\n');
    }
    if (args.includes('--version')) {
      return options.version ?? okProbe('qodercn 1.2.6\n');
    }
    if (args.includes('status')) {
      return options.status ?? okProbe(JSON.stringify({ logged_in: true, username: 'fixture-account', email: 'fixture@example.test' }));
    }
    return { stdout: '', stderr: 'unexpected args', exitCode: 1, timedOut: false };
  };
}

describe('qoder-cn detector', () => {
  it('resolves the npm shim strictly, resolves node via PATH or self, and probes version/status', async () => {
    const fixture = makeShimFixture();
    const calls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }> = [];
    const detection = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(fixture.prefix),
      platform: 'win32',
      now: () => new Date('2026-12-26T08:00:00.000Z'),
      runCommand: makeRunner(calls)
    });

    expect(detection.status).toBe('ready');
    expect(detection.version).toBe('1.2.6');
    expect(detection.loggedIn).toBe(true);
    expect(detection.installChannel).toBe('npm');
    expect(detection.executablePath).toBe(fixture.shimPath);
    expect(detection.lastError).toBeNull();
    expect(detection.detectedAt).toBe('2026-12-26T08:00:00.000Z');
    expect(detection.launcher?.kind).toBe('node');
    expect(detection.launcher?.command).toBe(process.execPath);
    expect(detection.launcher?.args).toEqual([fixture.entryPath]);
    expect(detection.launcher?.installChannel).toBe('npm');
    expect(calls.map((call) => call.args)).toEqual([
      [fixture.entryPath, '--version'],
      [fixture.entryPath, 'status', '-o', 'json']
    ]);
    const expectedCwd = path.join(fixture.prefix, '__empty__', 'appdata', 'CoTask', 'cache', 'external-agents');
    expect(calls[0]?.options).toMatchObject({
      timeoutMs: 10_000,
      maxBytes: 4096,
      env: { ELECTRON_RUN_AS_NODE: '1' },
      cwd: expectedCwd
    });
    expect(calls[1]?.options).toMatchObject({ timeoutMs: 15_000, cwd: expectedCwd });
    expect(existsSync(expectedCwd)).toBe(true);
    expect(JSON.stringify(detection)).not.toContain('fixture-account');
    expect(JSON.stringify(detection)).not.toContain('fixture@example.test');
  });

  it('runs probes in an explicit or app cache cwd and never in the process cwd', async () => {
    const fixture = makeShimFixture();
    const dataDir = path.join(makeTempDir(), 'data');
    const calls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }> = [];
    await detectExternalAgent({
      providerId: 'qoder-cn',
      env: { ...baseEnv(fixture.prefix), COTASK_DATA_DIR: dataDir },
      platform: 'win32',
      runCommand: makeRunner(calls)
    });
    const derived = path.join(dataDir, 'cache', 'external-agents');
    expect(calls[0]?.options?.cwd).toBe(derived);
    expect(calls[1]?.options?.cwd).toBe(derived);
    expect(existsSync(derived)).toBe(true);

    const explicit = path.join(makeTempDir(), 'explicit-cache');
    const explicitCalls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }> = [];
    await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(fixture.prefix),
      platform: 'win32',
      cwd: explicit,
      runCommand: makeRunner(explicitCalls)
    });
    expect(explicitCalls[0]?.options?.cwd).toBe(explicit);
    expect(existsSync(explicit)).toBe(true);
    expect(
      resolveExternalAgentProbeCwd(
        { COTASK_EXTERNAL_AGENTS_CACHE_DIR: path.join(dataDir, 'env-cache'), COTASK_DATA_DIR: dataDir },
        'win32'
      )
    ).toBe(path.resolve(dataDir, 'env-cache'));
  });

  it('treats forged or non-template npm shims as unsupported and never falls back to a shell', async () => {
    const wrongName = makeShimFixture({ packageName: '@evil/qoderclicn' });
    const wrongNameDetection = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(wrongName.prefix),
      platform: 'win32',
      runCommand: makeRunner([])
    });
    expect(wrongNameDetection.status).toBe('unsupported');
    expect(wrongNameDetection.launcher).toBeNull();
    expect(wrongNameDetection.lastError).toContain('包名');

    const missingEntry = makeShimFixture({ removeEntry: true });
    const missingDetection = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(missingEntry.prefix),
      platform: 'win32',
      runCommand: makeRunner([])
    });
    expect(missingDetection.status).toBe('unsupported');
    expect(missingDetection.lastError).toContain('入口文件不存在');

    const traversal = makeShimFixture({
      shimTarget: '%dp0%\\node_modules\\@qodercn-ai\\qoderclicn\\..\\evil.cjs'
    });
    const traversalDetection = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(traversal.prefix),
      platform: 'win32',
      runCommand: makeRunner([])
    });
    expect(traversalDetection.status).toBe('unsupported');
    expect(traversalDetection.lastError).toContain('不安全');

    const customShim = makeShimFixture({ shimContent: '@echo off\r\necho hijacked\r\n' });
    const customDetection = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(customShim.prefix),
      platform: 'win32',
      runCommand: makeRunner([])
    });
    expect(customDetection.status).toBe('unsupported');
    expect(customDetection.launcher).toBeNull();
  });

  it('prefers manual override, then QODERCN_CLI_BIN, then native executables over npm shims', async () => {
    const root = makeTempDir();
    const manual = path.join(root, 'manual.exe');
    const envBin = path.join(root, 'env-bin.exe');
    const pathDir = path.join(root, 'path-dir');
    mkdirSync(pathDir, { recursive: true });
    const nativeExe = path.join(pathDir, 'qoderclicn.exe');
    const shimFixture = makeShimFixture();
    writeFileSync(manual, '', 'utf8');
    writeFileSync(envBin, '', 'utf8');
    writeFileSync(nativeExe, '', 'utf8');

    const calls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }> = [];
    const manualDetection = await detectExternalAgent({
      providerId: 'qoder-cn',
      configuredPath: manual,
      env: baseEnv(root, { PATH: pathDir, QODERCN_CLI_BIN: envBin }),
      platform: 'win32',
      runCommand: makeRunner(calls)
    });
    expect(manualDetection.status).toBe('ready');
    expect(manualDetection.executablePath).toBe(manual);
    expect(manualDetection.launcher).toMatchObject({ kind: 'native', command: manual, args: [], installChannel: 'manual' });
    expect(manualDetection.installChannel).toBe('manual');

    const envCalls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }> = [];
    const envDetection = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(root, { PATH: pathDir, QODERCN_CLI_BIN: envBin }),
      platform: 'win32',
      runCommand: makeRunner(envCalls)
    });
    expect(envDetection.executablePath).toBe(envBin);
    expect(envDetection.launcher).toMatchObject({ kind: 'native', command: envBin, installChannel: 'manual' });
    expect(envDetection.installChannel).toBe('manual');

    const nativeCalls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }> = [];
    const nativeDetection = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(pathDir, { PATH: `${pathDir}${path.delimiter}${shimFixture.prefix}` }),
      platform: 'win32',
      runCommand: makeRunner(nativeCalls)
    });
    expect(nativeDetection.status).toBe('ready');
    expect(nativeDetection.launcher?.kind).toBe('native');
    expect(nativeDetection.executablePath?.toLowerCase()).toContain('qoderclicn.exe');
    expect(nativeDetection.installChannel).toBe('native');

    const shimOnly = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(shimFixture.prefix),
      platform: 'win32',
      runCommand: makeRunner([])
    });
    expect(shimOnly.launcher?.kind).toBe('node');
    expect(shimOnly.installChannel).toBe('npm');

    const altDir = path.join(root, 'alt-path');
    mkdirSync(altDir, { recursive: true });
    writeFileSync(path.join(altDir, 'qodercn.exe'), '', 'utf8');
    const altDetection = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(root, { PATH: altDir }),
      platform: 'win32',
      runCommand: makeRunner([])
    });
    expect(altDetection.status).toBe('ready');
    expect(altDetection.launcher?.kind).toBe('native');
    expect(altDetection.executablePath?.toLowerCase()).toContain('qodercn.exe');
    expect(altDetection.executablePath?.toLowerCase()).not.toContain('qoderclicn');
  });

  it('requires --help validation for POSIX native candidates and skips rejected executables', async () => {
    const validRoot = makeTempDir();
    const validDir = path.join(validRoot, 'bin');
    mkdirSync(validDir, { recursive: true });
    const validBinary = path.join(validDir, 'qoderclicn');
    writeFileSync(validBinary, '#!/usr/bin/env node\n', 'utf8');
    chmodSync(validBinary, 0o755);
    const calls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }> = [];
    const valid = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(validRoot, { PATH: validDir }),
      platform: 'linux',
      runCommand: makeRunner(calls)
    });
    expect(valid.status).toBe('ready');
    expect(valid.launcher?.kind).toBe('native');
    expect(valid.installChannel).toBe('native');
    expect(valid.executablePath?.toLowerCase()).toContain('qoderclicn');
    expect(calls.map((call) => call.args)).toEqual([
      ['--help'],
      ['--version'],
      ['status', '-o', 'json']
    ]);

    const rejectedRoot = makeTempDir();
    const rejectedDir = path.join(rejectedRoot, 'bin');
    mkdirSync(rejectedDir, { recursive: true });
    const rejectedBinary = path.join(rejectedDir, 'qodercn');
    writeFileSync(rejectedBinary, 'not the qoder cli\n', 'utf8');
    chmodSync(rejectedBinary, 0o755);
    const rejectedCalls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }> = [];
    const rejected = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(rejectedRoot, { PATH: rejectedDir }),
      platform: 'linux',
      runCommand: makeRunner(rejectedCalls, {
        help: { stdout: 'unrelated tool\n', stderr: '', exitCode: 0, timedOut: false }
      })
    });
    expect(rejected.status).toBe('unsupported');
    expect(rejected.launcher).toBeNull();
    expect(rejected.executablePath).toBeNull();
    expect(rejected.lastError).toContain('--help');
    expect(rejectedCalls.map((call) => call.args)).toEqual([['--help']]);
  });

  it('fails closed without spawning when the probe working directory is unavailable', async () => {
    const root = makeTempDir();
    const notADirectory = path.join(root, 'not-a-directory');
    writeFileSync(notADirectory, 'x', 'utf8');
    const marker = path.join(root, 'spawned.txt');
    const direct = await runCommandProbe(
      process.execPath,
      ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x')`],
      { timeoutMs: 5000, cwd: notADirectory }
    );
    expect(direct.timedOut).toBe(false);
    expect(direct.exitCode).toBeNull();
    expect(direct.stderr).toContain('探测工作目录不可用');
    expect(existsSync(marker)).toBe(false);

    const fixture = makeShimFixture();
    const calls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }> = [];
    const detection = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(fixture.prefix),
      platform: 'win32',
      cwd: notADirectory,
      runCommand: makeRunner(calls)
    });
    expect(detection.status).toBe('unsupported');
    expect(detection.launcher).toBeNull();
    expect(detection.executablePath).toBeNull();
    expect(detection.lastError).toContain('探测工作目录不可用');
    expect(calls).toHaveLength(0);
  });

  it('degrades status/version probe failures without throwing and parses only logged_in', async () => {
    const fixture = makeShimFixture();
    const invalidStatus = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(fixture.prefix),
      platform: 'win32',
      runCommand: makeRunner([], { status: okProbe('not json') })
    });
    expect(invalidStatus.status).toBe('installed');
    expect(invalidStatus.loggedIn).toBeNull();
    expect(invalidStatus.version).toBe('1.2.6');

    const failingVersion = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(fixture.prefix),
      platform: 'win32',
      runCommand: makeRunner([], {
        version: { stdout: '', stderr: 'boom', exitCode: 1, timedOut: false }
      })
    });
    expect(failingVersion.status).toBe('installed');
    expect(failingVersion.version).toBeNull();
    expect(failingVersion.lastError).toBe('无法读取 CLI 版本');

    const timedOut = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(fixture.prefix),
      platform: 'win32',
      runCommand: makeRunner([], {
        version: { stdout: '', stderr: '', exitCode: null, timedOut: true }
      })
    });
    expect(timedOut.status).toBe('installed');
    expect(timedOut.version).toBeNull();
    expect(timedOut.lastError).toBe('无法读取 CLI 版本');

    expect(parseStatusJson('{"logged_in":true,"username":"secret","email":"x@y"}')).toEqual({ loggedIn: true });
    expect(parseStatusJson('{"logged_in":false}')).toEqual({ loggedIn: false });
    expect(parseStatusJson('{"logged_in":"yes"}')).toEqual({ loggedIn: null });
    expect(parseStatusJson('oops')).toEqual({ loggedIn: null });
  });

  it('reports not_installed when no candidate exists', async () => {
    const root = makeTempDir();
    const calls: Array<{ command: string; args: string[]; options?: CommandProbeOptions }> = [];
    const detection = await detectExternalAgent({
      providerId: 'qoder-cn',
      env: baseEnv(root),
      platform: 'win32',
      runCommand: makeRunner(calls)
    });
    expect(detection.status).toBe('not_installed');
    expect(detection.executablePath).toBeNull();
    expect(detection.launcher).toBeNull();
    expect(detection.installChannel).toBe('unknown');
    expect(calls).toHaveLength(0);
  });

  it('runs probes with a sanitized environment, output caps and a timeout', async () => {
    const previousSecret = process.env.MY_TEST_SECRET;
    process.env.MY_TEST_SECRET = 'must-not-leak';
    try {
      const probeCwd = makeTempDir();
      const sanitized = await runCommandProbe(
        process.execPath,
        [
          '-e',
          'process.stdout.write(JSON.stringify({secret: process.env.MY_TEST_SECRET ?? null, extra: process.env.MY_EXTRA ?? null}))'
        ],
        { env: { MY_EXTRA: 'ok' }, timeoutMs: 5000, cwd: probeCwd }
      );
      expect(sanitized.exitCode).toBe(0);
      expect(JSON.parse(sanitized.stdout)).toEqual({ secret: null, extra: 'ok' });

      const capped = await runCommandProbe(
        process.execPath,
        ['-e', 'process.stdout.write("x".repeat(5000))'],
        { timeoutMs: 5000, maxBytes: 64, cwd: probeCwd }
      );
      expect(capped.exitCode).toBe(0);
      expect(capped.stdout).toHaveLength(64);

      const timedOut = await runCommandProbe(
        process.execPath,
        ['-e', 'setInterval(() => undefined, 1000)'],
        { timeoutMs: 300, cwd: probeCwd }
      );
      expect(timedOut.timedOut).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 400));
    } finally {
      if (previousSecret === undefined) delete process.env.MY_TEST_SECRET;
      else process.env.MY_TEST_SECRET = previousSecret;
    }
  });

  it('exposes the single qoder-cn registry entry with install guidance', () => {
    const provider = getExternalAgentProvider('qoder-cn');
    expect(provider).toMatchObject({
      id: 'qoder-cn',
      npmPackageName: '@qodercn-ai/qoderclicn',
      envBinVar: 'QODERCN_CLI_BIN',
      updateCommand: 'qodercn update',
      loginCommand: 'qodercn login'
    });
    expect(provider.nativeBinaryNames).toEqual(expect.arrayContaining(['qoderclicn', 'qodercn']));
    expect(provider.installInstructions.windowsCommand).toContain('install.ps1');
    expect(provider.installInstructions.macosLinuxCommand).toContain('install.sh');
    expect(provider.installInstructions.npmCommand).toBe('npm install -g @qodercn-ai/qoderclicn');
    expect(provider.installInstructions.docsUrl).toBe('https://docs.qoder.cn/cli/installation');
  });
});

describe('qoder-cn update checker', () => {
  it('compares semver and reports available updates with a read-only registry GET', async () => {
    expect(parseSemver('v1.2.6')).toEqual({ major: 1, minor: 2, patch: 6, prerelease: null });
    expect(parseSemver('not-semver')).toBeNull();
    expect(compareSemver('1.3.0', '1.2.6')).toBe(1);
    expect(compareSemver('1.2.6', '1.2.6')).toBe(0);
    expect(compareSemver('1.2.5', '1.2.6')).toBe(-1);
    expect(compareSemver('1.2.6-beta.1', '1.2.6')).toBe(-1);
    expect(compareSemver('1.2.6-beta.10', '1.2.6-beta.2')).toBe(1);
    expect(compareSemver('1.2.6-beta.2', '1.2.6-beta.10')).toBe(-1);
    expect(compareSemver('1.2.6-beta.1', '1.2.6-beta.alpha')).toBe(-1);
    expect(compareSemver('1.2.6-alpha.1', '1.2.6-alpha')).toBe(1);
    expect(compareSemver('1.2.6-beta', '1.2.6-beta.1')).toBe(-1);
    expect(compareSemver('1.2.6-alpha', '1.2.6-beta')).toBe(-1);
    expect(compareSemver('x', '1.2.6')).toBeNull();

    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), ...(init ? { init } : {}) });
      return new Response(JSON.stringify({ version: '1.3.0' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }) as typeof fetch;

    const available = await checkQoderCnUpdate({
      currentVersion: '1.2.6',
      launcherKind: 'node',
      installChannel: 'npm',
      fetchImpl
    });
    expect(available).toEqual({
      updateStatus: 'update_available',
      latestVersion: '1.3.0',
      updateMessage: '发现新版本 1.3.0，可运行 qodercn update 手动升级'
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(QODERCN_LATEST_VERSION_URL);
    expect(calls[0]?.url).toBe('https://registry.npmjs.org/@qodercn-ai/qoderclicn/latest');
    expect(calls[0]?.init?.method).toBe('GET');
    expect(calls[0]?.init?.redirect).toBe('error');
    const headerText = JSON.stringify(calls[0]?.init?.headers ?? {});
    expect(headerText).toContain('application/json');
    expect(headerText.toLowerCase()).not.toMatch(/authorization|cookie|token|"body"/);

    const upToDate = await checkQoderCnUpdate({
      currentVersion: '1.2.6',
      launcherKind: 'node',
      installChannel: 'npm',
      fetchImpl: (async () => new Response(JSON.stringify({ version: '1.2.6' }), { status: 200 })) as typeof fetch
    });
    expect(upToDate).toMatchObject({ updateStatus: 'up_to_date', latestVersion: '1.2.6', updateMessage: null });

    const olderRemote = await checkQoderCnUpdate({
      currentVersion: '1.2.6',
      launcherKind: 'node',
      installChannel: 'npm',
      fetchImpl: (async () => new Response(JSON.stringify({ version: '1.2.5' }), { status: 200 })) as typeof fetch
    });
    expect(olderRemote).toMatchObject({ updateStatus: 'up_to_date', latestVersion: '1.2.5' });
  });

  it('returns unknown for non-npm installs without network access', async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    for (const input of [
      { launcherKind: 'native' as const, installChannel: 'native' },
      { launcherKind: 'node' as const, installChannel: 'manual' },
      { launcherKind: null, installChannel: 'npm' }
    ]) {
      const result = await checkQoderCnUpdate({ currentVersion: '1.2.6', fetchImpl, ...input });
      expect(result).toEqual({
        updateStatus: 'unknown',
        latestVersion: null,
        updateMessage: '非 npm 安装的 CLI 不执行在线版本比较'
      });
    }
    expect(called).toBe(false);
  });

  it('maps invalid versions, HTTP errors, malformed bodies, timeouts and network errors to check_failed', async () => {
    const noFetch = (async () => {
      throw new Error('fetch should not be called');
    }) as typeof fetch;
    await expect(
      checkQoderCnUpdate({ currentVersion: null, launcherKind: 'node', installChannel: 'npm', fetchImpl: noFetch })
    ).resolves.toMatchObject({ updateStatus: 'check_failed' });
    await expect(
      checkQoderCnUpdate({ currentVersion: 'dev', launcherKind: 'node', installChannel: 'npm', fetchImpl: noFetch })
    ).resolves.toMatchObject({ updateStatus: 'check_failed' });

    const base = { currentVersion: '1.2.6', launcherKind: 'node' as const, installChannel: 'npm' };
    await expect(
      checkQoderCnUpdate({
        ...base,
        fetchImpl: (async () => new Response('oops', { status: 500 })) as typeof fetch
      })
    ).resolves.toMatchObject({ updateStatus: 'check_failed', updateMessage: '版本服务返回 HTTP 500' });

    await expect(
      checkQoderCnUpdate({
        ...base,
        fetchImpl: (async () => new Response(JSON.stringify({ version: 'invalid' }), { status: 200 })) as typeof fetch
      })
    ).resolves.toMatchObject({ updateStatus: 'check_failed', updateMessage: '版本服务响应无法解析' });

    await expect(
      checkQoderCnUpdate({
        ...base,
        fetchImpl: (async () => {
          throw new Error('offline');
        }) as typeof fetch
      })
    ).resolves.toMatchObject({ updateStatus: 'check_failed', updateMessage: '无法连接版本服务' });

    await expect(
      checkQoderCnUpdate({
        ...base,
        fetchImpl: (async () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          throw error;
        }) as typeof fetch
      })
    ).resolves.toMatchObject({ updateStatus: 'check_failed', updateMessage: '更新检查超时' });
  });
});

describe('qoder-cn ACP helpers', () => {
  it('builds argv-only spawn specs with --acp and never passes yolo/dangerous flags', () => {
    const native = buildQoderCnSpawnSpec({
      kind: 'native',
      command: 'C:\\tools\\qoderclicn.exe',
      args: [],
      installChannel: 'native'
    });
    expect(native).toEqual({ command: 'C:\\tools\\qoderclicn.exe', args: ['--acp'], env: {} });

    const selfNode = buildQoderCnSpawnSpec({
      kind: 'node',
      command: process.execPath,
      args: ['C:\\pkg\\dispatcher.cjs'],
      installChannel: 'npm',
      entryPath: 'C:\\pkg\\dispatcher.cjs'
    });
    expect(selfNode).toEqual({
      command: process.execPath,
      args: ['C:\\pkg\\dispatcher.cjs', '--acp'],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    });

    const otherNode = buildQoderCnSpawnSpec({
      kind: 'node',
      command: 'C:\\nodejs\\node.exe',
      args: ['C:\\pkg\\dispatcher.cjs'],
      installChannel: 'manual',
      entryPath: 'C:\\pkg\\dispatcher.cjs'
    });
    expect(otherNode.env).toEqual({});
    for (const spec of [native, selfNode, otherNode]) {
      expect(spec.args).toContain('--acp');
      expect(spec.args).not.toContain('--yolo');
      expect(spec.args).not.toContain('--dangerously-skip-permissions');
    }
    expect(() =>
      buildQoderCnSpawnSpec({ kind: 'unsupported', command: '', args: [], installChannel: 'unknown' })
    ).toThrow('不受支持');
  });

  it('plans permissions without claiming a read-only sandbox and hints at qodercn login', () => {
    expect(qoderCnPermissionPlan('ask')).toEqual({ mode: 'ask', qoderPermissionMode: 'default', warning: null });
    const readOnly = qoderCnPermissionPlan('read_only');
    expect(readOnly.qoderPermissionMode).toBeNull();
    expect(readOnly.warning).toContain('无原生只读沙箱');
    expect(qoderCnPermissionPlan('full_access').warning).toContain('受信任');

    expect(isQoderCnAuthError('Please log in to Qoder')).toBe(true);
    expect(isQoderCnAuthError('HTTP 401 Unauthorized')).toBe(true);
    expect(isQoderCnAuthError('tool failed')).toBe(false);
    expect(withQoderCnAuthHint('HTTP 401 Unauthorized')).toBe(
      'HTTP 401 Unauthorized。请先在终端运行 qodercn login 完成登录后重试。'
    );
    expect(withQoderCnAuthHint('请先运行 qodercn login')).toBe('请先运行 qodercn login');
    expect(withQoderCnAuthHint('network timeout')).toBe('network timeout');
  });

  it('builds login specs without --acp/yolo and validates login URLs strictly', () => {
    const selfNode = buildQoderCnLoginSpec({
      kind: 'node',
      command: process.execPath,
      args: ['C:\\pkg\\dispatcher.cjs'],
      installChannel: 'npm',
      entryPath: 'C:\\pkg\\dispatcher.cjs'
    });
    expect(selfNode).toEqual({
      command: process.execPath,
      args: ['C:\\pkg\\dispatcher.cjs', 'login'],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    });
    const native = buildQoderCnLoginSpec({
      kind: 'native',
      command: 'C:\\tools\\qoderclicn.exe',
      args: [],
      installChannel: 'native'
    });
    expect(native).toEqual({ command: 'C:\\tools\\qoderclicn.exe', args: ['login'], env: {} });
    for (const spec of [selfNode, native]) {
      expect(spec.args).not.toContain('--acp');
      expect(spec.args).not.toContain('--yolo');
      expect(spec.args).not.toContain('--dangerously-skip-permissions');
    }

    expect(isAllowedQoderCnLoginUrl('https://qoder.cn/device/selectAccounts?code=abc')).toBe(true);
    expect(isAllowedQoderCnLoginUrl('https://auth.qoder.com.cn/login?state=1')).toBe(true);
    expect(isAllowedQoderCnLoginUrl('http://qoder.com.cn/login')).toBe(false);
    expect(isAllowedQoderCnLoginUrl('https://evil-qoder.com.cn/login')).toBe(false);
    expect(isAllowedQoderCnLoginUrl('https://qoder.com.cn.evil.example/login')).toBe(false);
    expect(isAllowedQoderCnLoginUrl('https://user:pass@qoder.com.cn/login')).toBe(false);
    expect(isAllowedQoderCnLoginUrl('https://qoder.com.cn:8443/login')).toBe(false);
    expect(isAllowedQoderCnLoginUrl('javascript:alert(1)')).toBe(false);

    expect(
      extractQoderCnLoginUrl(
        'Starting browser login...\n  https://qoder.com.cn/device/selectAccounts?code=abc\nWaiting...'
      )
    ).toBe('https://qoder.com.cn/device/selectAccounts?code=abc');
    expect(
      extractQoderCnLoginUrl('open (https://qoder.cn/login?state=xyz). then continue')
    ).toBe('https://qoder.cn/login?state=xyz');
    expect(
      extractQoderCnLoginUrl('https://evil.example/login then https://qoder.cn/login?state=ok')
    ).toBe('https://qoder.cn/login?state=ok');
    expect(extractQoderCnLoginUrl('no url here')).toBeNull();
  });
});

describe('qoder-cn config dir and status probe helpers', () => {
  it('resolves the CLI config directory, validates the dir name and lists exact credential files', () => {
    const root = makeTempDir();
    expect(
      resolveQoderCnConfigDir({ QODERCN_CONFIG_DIR: path.join(root, 'custom') }, 'win32')
    ).toBe(path.resolve(root, 'custom'));
    expect(
      resolveQoderCnConfigDir(
        { USERPROFILE: path.join(root, 'home'), HOME: path.join(root, 'home') },
        'win32'
      )
    ).toBe(path.join(root, 'home', '.qoder-cn'));
    expect(
      resolveQoderCnConfigDir({ QODERCN_CLI_HOME: path.join(root, 'cli-home'), HOME: '/ignored' }, 'linux')
    ).toBe(path.join(root, 'cli-home', '.qoder-cn'));
    expect(
      resolveQoderCnConfigDir(
        { QODERCN_CLI_HOME: path.join(root, 'cli-home'), QODERCN_CONFIG_DIR_NAME: 'custom-dir' },
        'linux'
      )
    ).toBe(path.join(root, 'cli-home', 'custom-dir'));
    for (const unsafe of ['..', '.', 'a/b', 'a\\b', '../escape', 'bad name', '']) {
      expect(
        resolveQoderCnConfigDir(
          { QODERCN_CLI_HOME: path.join(root, 'cli-home'), QODERCN_CONFIG_DIR_NAME: unsafe },
          'linux'
        )
      ).toBe(path.join(root, 'cli-home', '.qoder-cn'));
    }
    const configDir = path.join(root, 'config');
    expect(
      qoderCnCredentialFilePaths({ QODERCN_CONFIG_DIR: configDir }, 'win32')
    ).toEqual([
      path.join(configDir, '.auth', 'user'),
      path.join(configDir, '.auth', 'user.daily'),
      path.join(configDir, '.auth', 'user.test'),
      path.join(configDir, 'qoder_oauth_creds.json')
    ]);
  });

  it('sanitizes provided base env for child probes and retains non-sensitive config overrides', async () => {
    const root = makeTempDir();
    const cwd = makeTempDir();
    const sanitized = buildSanitizedCommandEnv(
      {
        PATH: process.env.PATH,
        HOME: root,
        QODERCN_CONFIG_DIR: path.join(root, 'cfg'),
        MY_TEST_TOKEN: 'secret-token',
        QODERCN_FIXTURE_LOGIN: '1'
      },
      { ELECTRON_RUN_AS_NODE: '1' }
    );
    expect(sanitized.HOME).toBe(root);
    expect(sanitized.QODERCN_CONFIG_DIR).toBe(path.join(root, 'cfg'));
    expect(sanitized.QODERCN_FIXTURE_LOGIN).toBe('1');
    expect(sanitized.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(sanitized.MY_TEST_TOKEN).toBeUndefined();

    const probe = await runCommandProbe(
      process.execPath,
      [
        '-e',
        'process.stdout.write(JSON.stringify({ home: process.env.HOME ?? null, token: process.env.MY_TEST_TOKEN ?? null, cfg: process.env.QODERCN_CONFIG_DIR ?? null }))'
      ],
      {
        timeoutMs: 5000,
        cwd,
        baseEnv: {
          PATH: process.env.PATH,
          HOME: root,
          QODERCN_CONFIG_DIR: path.join(root, 'cfg'),
          MY_TEST_TOKEN: 'must-not-leak'
        }
      }
    );
    expect(probe.exitCode).toBe(0);
    expect(JSON.parse(probe.stdout)).toEqual({
      home: root,
      token: null,
      cfg: path.join(root, 'cfg')
    });
  });

  it('probes login status and degrades to null on failure or unavailable cwd', async () => {
    const launcher = {
      kind: 'native' as const,
      command: 'qoderclicn',
      args: [],
      installChannel: 'native' as const
    };
    const runner = (result: CommandProbeResult): CommandRunner => async (_command, args) => {
      expect(args).toEqual(['status', '-o', 'json']);
      return result;
    };
    const cwd = makeTempDir();
    await expect(
      probeQoderCnLoginStatus({
        launcher,
        cwd,
        runCommand: runner({ stdout: '{"logged_in":true,"username":"secret"}', stderr: '', exitCode: 0, timedOut: false })
      })
    ).resolves.toBe(true);
    await expect(
      probeQoderCnLoginStatus({
        launcher,
        cwd,
        runCommand: runner({ stdout: '{"logged_in":false}', stderr: '', exitCode: 0, timedOut: false })
      })
    ).resolves.toBe(false);
    await expect(
      probeQoderCnLoginStatus({
        launcher,
        cwd,
        runCommand: runner({ stdout: '', stderr: 'fail', exitCode: 1, timedOut: false })
      })
    ).resolves.toBeNull();
    await expect(
      probeQoderCnLoginStatus({
        launcher,
        cwd,
        runCommand: runner({ stdout: '', stderr: '', exitCode: null, timedOut: true })
      })
    ).resolves.toBeNull();
    const notADirectory = path.join(makeTempDir(), 'file');
    writeFileSync(notADirectory, 'x', 'utf8');
    let called = false;
    await expect(
      probeQoderCnLoginStatus({
        launcher,
        cwd: notADirectory,
        runCommand: async () => {
          called = true;
          return { stdout: '{"logged_in":true}', stderr: '', exitCode: 0, timedOut: false };
        }
      })
    ).resolves.toBeNull();
    expect(called).toBe(false);
  });
});
