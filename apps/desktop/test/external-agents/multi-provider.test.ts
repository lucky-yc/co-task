import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectExternalAgent,
  externalAgentProbeEnv,
  logoutDoubaoAccount,
  probeDoubaoLoginStatus,
  type CommandProbeOptions,
  type CommandProbeResult,
  type CommandRunner
} from '../../src/main/services/external-agents/qodercn-detector';
import {
  buildProviderAcpSpawnSpec,
  buildProviderCommandSpec,
  normalizeAllowedExternalAgentLoginUrl,
  normalizeAllowedWorkBuddyLoginUrl,
  isAllowedWorkBuddyLoginUrl,
  withExternalAgentAuthHint
} from '../../src/main/services/external-agents/qodercn-acp';
import {
  DOUBAO_LATEST_VERSION_URL,
  QODERCN_LATEST_VERSION_URL,
  WORKBUDDY_LATEST_VERSION_URL,
  checkQoderCnUpdate,
  latestVersionUrlForProvider
} from '../../src/main/services/external-agents/update-checker';
import {
  externalAgentProviderEnv,
  findExternalAgentProviderByAgentId,
  getExternalAgentProvider,
  listExternalAgentProviders
} from '../../src/main/services/external-agents/registry';
import {
  deleteWorkBuddyCredentialFiles,
  probeWorkBuddyFileLoginStatus,
  resolveWorkBuddyCredentialPaths
} from '../../src/main/services/external-agents/workbuddy-credentials';
import { resolveWorkBuddyAuthServerSpec } from '../../src/main/services/external-agents/workbuddy-acp';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'cotask-multi-provider-test-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function baseEnv(prefix: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const root = path.join(prefix, '__empty__');
  const home = path.join(root, 'home');
  mkdirSync(home, { recursive: true });
  return {
    PATH: prefix,
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(root, 'appdata'),
    ...extra
  };
}

function okProbe(stdout = ''): CommandProbeResult {
  return { stdout, stderr: '', exitCode: 0, timedOut: false };
}

interface NpmFixture {
  root: string;
  prefix: string;
  packageRoot: string;
  entryPath: string;
  shimPath: string;
}

function makeNpmFixture(options: {
  packageName: string;
  packageJsonName?: string;
  scope: string;
  name: string;
  entryRelativePath: string;
  shimName: string;
  entryContent?: string;
}): NpmFixture {
  const root = makeTempDir();
  const prefix = path.join(root, 'npm-prefix');
  const packageRoot = path.join(prefix, 'node_modules', options.scope, options.name);
  const entryPath = path.join(packageRoot, ...options.entryRelativePath.split('/'));
  mkdirSync(path.dirname(entryPath), { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: options.packageJsonName ?? options.packageName, version: '1.0.0' }),
    'utf8'
  );
  writeFileSync(entryPath, options.entryContent ?? '#!/usr/bin/env node\n', 'utf8');
  const target = `%dp0%\\node_modules\\${options.scope}\\${options.name}\\${options.entryRelativePath.replace(/\//g, '\\')}`;
  const shimPath = path.join(prefix, `${options.shimName}.cmd`);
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
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%dp0%\\node.exe"  "' + target + '" %*'
    ].join('\r\n'),
    'utf8'
  );
  return { root, prefix, packageRoot, entryPath, shimPath };
}

function makeWorkBuddyFixture(options: { packageJsonName?: string } = {}): NpmFixture {
  return makeNpmFixture({
    packageName: '@tencent-ai/codebuddy-code',
    ...(options.packageJsonName ? { packageJsonName: options.packageJsonName } : {}),
    scope: '@tencent-ai',
    name: 'codebuddy-code',
    entryRelativePath: 'bin/codebuddy',
    shimName: 'codebuddy',
    entryContent: '#!/usr/bin/env node\n// fixture codebuddy\n'
  });
}

function makeDoubaoFixture(): NpmFixture {
  return makeNpmFixture({
    packageName: '@bytedance/doubao-cli',
    scope: '@bytedance',
    name: 'doubao-cli',
    entryRelativePath: 'scripts/run.cjs',
    shimName: 'doubao',
    entryContent: '// fixture doubao\n'
  });
}

function workBuddyAuthDir(home: string): string {
  return path.join(home, 'AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth');
}

interface RecordedCall {
  command: string;
  args: string[];
  options?: CommandProbeOptions;
}

function makeRunner(
  calls: RecordedCall[],
  handler: (call: RecordedCall) => CommandProbeResult | undefined
): CommandRunner {
  return async (command, args, options) => {
    const call: RecordedCall = { command, args, ...(options ? { options } : {}) };
    calls.push(call);
    return handler(call) ?? { stdout: '', stderr: 'unexpected', exitCode: 1, timedOut: false };
  };
}

describe('multi-provider registry', () => {
  it('defines qoder-cn, workbuddy and doubao with domestic metadata and provider env', () => {
    expect(listExternalAgentProviders().map((provider) => provider.id)).toEqual([
      'qoder-cn',
      'workbuddy',
      'doubao'
    ]);
    expect(getExternalAgentProvider('qoder-cn')).toMatchObject({
      npmPackageName: '@qodercn-ai/qoderclicn',
      envBinVar: 'QODERCN_CLI_BIN',
      loginMode: 'browser',
      loginCommand: 'qodercn login',
      logoutMode: 'delete_credentials',
      logoutCommand: null,
      updateCommand: 'qodercn update'
    });
    expect(getExternalAgentProvider('workbuddy')).toMatchObject({
      name: 'WorkBuddy',
      npmPackageName: '@tencent-ai/codebuddy-code',
      npmShimNames: ['codebuddy', 'codebuddy-code', 'cbc'],
      envBinVar: 'CODEBUDDY_CLI_BIN',
      npmEntryRelativePath: 'bin/codebuddy',
      versionHelpPattern: expect.any(RegExp),
      loginMode: 'browser',
      loginCommand: null,
      logoutMode: 'cli',
      logoutCommand: null,
      updateCommand: 'codebuddy update'
    });
    const workbuddy = getExternalAgentProvider('workbuddy');
    expect(workbuddy.installInstructions.docsUrl).toBe('https://cnb.cool/codebuddy/codebuddy-code');
    expect(workbuddy.installInstructions.acpDocsUrl).toBe(
      'https://cnb.cool/codebuddy/codebuddy-code/-/blob/main/docs'
    );
    expect(JSON.stringify(workbuddy.installInstructions)).not.toContain('codebuddy.ai');
    expect(getExternalAgentProvider('doubao')).toMatchObject({
      name: 'Doubao',
      npmPackageName: '@bytedance/doubao-cli',
      npmShimNames: ['doubao'],
      envBinVar: 'DOUBAO_CLI_BIN',
      npmEntryRelativePath: 'scripts/run.cjs',
      loginMode: 'terminal',
      loginCommand: 'doubao login',
      logoutMode: 'cli',
      logoutCommand: 'doubao logout',
      updateCommand: 'doubao update'
    });

    expect(externalAgentProviderEnv('qoder-cn')).toEqual({});
    expect(externalAgentProviderEnv('workbuddy')).toEqual({
      CODEBUDDY_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_INTERNET_ENVIROMENT: 'internal',
      CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_ACP_SERVER_BIN: '',
      CODEBUDDY_IS_SANDBOX: '',
      ACC_PRODUCT_CONFIG_V3: JSON.stringify({ endpoint: 'https://www.workbuddy.cn' })
    });
    expect(externalAgentProviderEnv('doubao')).toEqual({});

    expect(findExternalAgentProviderByAgentId('external:qoder-cn')?.id).toBe('qoder-cn');
    expect(findExternalAgentProviderByAgentId('external:workbuddy')?.id).toBe('workbuddy');
    expect(findExternalAgentProviderByAgentId('external:doubao')?.id).toBe('doubao');
    expect(findExternalAgentProviderByAgentId('external:other')).toBeNull();
    expect(findExternalAgentProviderByAgentId('agent-1')).toBeNull();
  });
});

describe('workbuddy credential files', () => {
  it('resolves platform auth paths and restricts CODEBUDDY_AUTH_FILE_PATH overrides', () => {
    const root = makeTempDir();
    const winHome = path.join(root, 'win-home');
    const winPaths = resolveWorkBuddyCredentialPaths(
      { USERPROFILE: winHome, HOME: path.join(root, 'ignored-home') },
      'win32'
    );
    const expectedWinAuthDir = path.join(
      winHome,
      'AppData',
      'Local',
      'CodeBuddyExtension',
      'Data',
      'Public',
      'auth'
    );
    expect(winPaths).toMatchObject({
      baseDir: path.join(winHome, 'AppData', 'Local', 'CodeBuddyExtension'),
      authDir: expectedWinAuthDir,
      authFile: path.join(expectedWinAuthDir, 'Tencent-Cloud.coding-copilot.info'),
      markerFile: path.join(expectedWinAuthDir, 'Tencent-Cloud.coding-copilot.info.logged-out'),
      originFile: path.join(expectedWinAuthDir, 'Tencent-Cloud.coding-copilot.info.logout-origin.json')
    });

    const darwinPaths = resolveWorkBuddyCredentialPaths({ HOME: path.join(root, 'mac-home') }, 'darwin');
    expect(darwinPaths.authDir).toBe(
      path.join(
        root,
        'mac-home',
        'Library',
        'Application Support',
        'CodeBuddyExtension',
        'Data',
        'Public',
        'auth'
      )
    );
    const linuxPaths = resolveWorkBuddyCredentialPaths({ HOME: path.join(root, 'linux-home') }, 'linux');
    expect(linuxPaths.authDir).toBe(
      path.join(root, 'linux-home', '.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth')
    );

    const customAuth = path.join(expectedWinAuthDir, 'custom.info');
    expect(
      resolveWorkBuddyCredentialPaths(
        { USERPROFILE: winHome, CODEBUDDY_AUTH_FILE_PATH: `"${customAuth}"` },
        'win32'
      ).authFile
    ).toBe(path.normalize(customAuth));
    for (const raw of [
      path.join(expectedWinAuthDir, 'workbuddy-desktop.info'),
      path.join(expectedWinAuthDir, 'WORKBUDDY-DESKTOP.INFO'),
      path.join(root, 'outside.info'),
      path.join(expectedWinAuthDir, '..', 'escape.info'),
      path.join(expectedWinAuthDir, 'custom.json'),
      'relative.info'
    ]) {
      expect(
        resolveWorkBuddyCredentialPaths(
          { USERPROFILE: winHome, CODEBUDDY_AUTH_FILE_PATH: raw },
          'win32'
        ).authFile
      ).toBe(path.join(expectedWinAuthDir, 'Tencent-Cloud.coding-copilot.info'));
    }
  });

  it('probes marker/auth presence and deletes only the exact credential files', () => {
    const root = makeTempDir();
    const home = path.join(root, 'home');
    const paths = resolveWorkBuddyCredentialPaths({ USERPROFILE: home }, 'win32');
    mkdirSync(paths.authDir, { recursive: true });
    expect(probeWorkBuddyFileLoginStatus(paths)).toBe(false);

    writeFileSync(paths.authFile, 'sensitive-fixture-content', 'utf8');
    expect(probeWorkBuddyFileLoginStatus(paths)).toBe(true);

    writeFileSync(paths.markerFile, '', 'utf8');
    expect(probeWorkBuddyFileLoginStatus(paths)).toBe(false);

    writeFileSync(paths.originFile, '{"origin":"fixture"}', 'utf8');
    const sentinel = path.join(paths.authDir, 'workbuddy-desktop.info');
    const sibling = path.join(paths.authDir, 'other-session.info');
    writeFileSync(sentinel, 'pre-existing-sentinel', 'utf8');
    writeFileSync(sibling, 'other', 'utf8');

    deleteWorkBuddyCredentialFiles(paths);
    expect(existsSync(paths.authFile)).toBe(false);
    expect(existsSync(paths.markerFile)).toBe(false);
    expect(existsSync(paths.originFile)).toBe(false);
    expect(readFileSync(sentinel, 'utf8')).toBe('pre-existing-sentinel');
    expect(readFileSync(sibling, 'utf8')).toBe('other');
    expect(probeWorkBuddyFileLoginStatus(paths)).toBe(false);
  });
});

describe('workbuddy login URL whitelist, permissions and hints', () => {
  it('accepts only domestic HTTPS hosts and explicit test subdomains', () => {
    for (const raw of [
      'https://www.codebuddy.cn/login?state=1',
      'https://staging.codebuddy.cn/login',
      'https://www.workbuddy.cn/login',
      'https://staging.workbuddy.cn/login',
      'https://copilot.tencent.com/auth',
      'https://staging-copilot.tencent.com/auth',
      'https://test1.workbuddy.cn/login',
      'https://test-a-1.codebuddy.cn/login'
    ]) {
      expect(normalizeAllowedWorkBuddyLoginUrl(raw)).toBe(new URL(raw).toString());
      expect(isAllowedWorkBuddyLoginUrl(raw)).toBe(true);
    }
    for (const raw of [
      'https://www.codebuddy.ai/login',
      'https://copilot.tencent.com.evil.example/login',
      'https://login.codebuddy.cn/login',
      'https://evil.copilot.tencent.com/login',
      'https://test.evil.workbuddy.cn/login',
      'https://testevil.com/login',
      'http://www.codebuddy.cn/login',
      'https://www.codebuddy.cn:8443/login',
      'https://user:pass@www.codebuddy.cn/login',
      'javascript:alert(1)',
      'not-a-url'
    ]) {
      expect(normalizeAllowedWorkBuddyLoginUrl(raw)).toBeNull();
      expect(isAllowedWorkBuddyLoginUrl(raw)).toBe(false);
    }
    expect(
      normalizeAllowedExternalAgentLoginUrl('workbuddy', 'https://www.codebuddy.cn/login?x=1')
    ).toBe('https://www.codebuddy.cn/login?x=1');
    expect(
      normalizeAllowedExternalAgentLoginUrl('doubao', 'https://www.codebuddy.cn/login?x=1')
    ).toBeNull();
  });

  it('builds safe argv-only provider specs without bypass flags and appends provider-specific login hints', () => {
    expect(withExternalAgentAuthHint('workbuddy', 'HTTP 401 Unauthorized')).toBe(
      'HTTP 401 Unauthorized。请前往「设置 → 外部智能体」点击登录完成登录后重试。'
    );
    expect(
      withExternalAgentAuthHint('workbuddy', '请前往「设置 → 外部智能体」重新登录')
    ).toBe('请前往「设置 → 外部智能体」重新登录');
    expect(withExternalAgentAuthHint('workbuddy', 'network timeout')).toBe('network timeout');
    expect(withExternalAgentAuthHint('doubao', 'not logged in')).toBe(
      'not logged in。请先在终端运行 doubao login 完成登录后重试。'
    );
    expect(withExternalAgentAuthHint('doubao', '请先运行 doubao login')).toBe('请先运行 doubao login');
    expect(withExternalAgentAuthHint('doubao', 'network timeout')).toBe('network timeout');
    expect(withExternalAgentAuthHint('qoder-cn', 'HTTP 401 Unauthorized')).toBe(
      'HTTP 401 Unauthorized。请先在终端运行 qodercn login 完成登录后重试。'
    );

    const workbuddy = buildProviderCommandSpec(
      'workbuddy',
      {
        kind: 'node',
        command: process.execPath,
        args: ['C:\\pkg\\bin\\codebuddy'],
        installChannel: 'npm',
        entryPath: 'C:\\pkg\\bin\\codebuddy'
      },
      ['--version']
    );
    expect(workbuddy.args).toEqual(['C:\\pkg\\bin\\codebuddy', '--version']);
    expect(workbuddy.env).toMatchObject({
      ELECTRON_RUN_AS_NODE: '1',
      CODEBUDDY_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_INTERNET_ENVIROMENT: 'internal',
      CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_ACP_SERVER_BIN: '',
      CODEBUDDY_IS_SANDBOX: '',
      ACC_PRODUCT_CONFIG_V3: JSON.stringify({ endpoint: 'https://www.workbuddy.cn' })
    });
    const doubaoAcp = buildProviderAcpSpawnSpec('doubao', {
      kind: 'native',
      command: 'C:\\tools\\doubao.exe',
      args: [],
      installChannel: 'native'
    });
    expect(doubaoAcp).toEqual({
      command: 'C:\\tools\\doubao.exe',
      args: ['--acp'],
      env: {}
    });
    for (const args of [workbuddy.args, doubaoAcp.args]) {
      for (const forbidden of [
        '--yolo',
        '--dangerously-skip-permissions',
        '--permission-mode',
        'bypassPermissions',
        '--dangerously-bypass-approvals-and-sandbox',
        '-y'
      ]) {
        expect(args).not.toContain(forbidden);
      }
    }
    expect(() =>
      buildProviderAcpSpawnSpec('workbuddy', {
        kind: 'unsupported',
        command: '',
        args: [],
        installChannel: 'unknown'
      })
    ).toThrow('不受支持');
  });

  it('uses provider-specific npm registry URLs and update commands without network install', async () => {
    expect(latestVersionUrlForProvider('qoder-cn')).toBe(QODERCN_LATEST_VERSION_URL);
    expect(latestVersionUrlForProvider('workbuddy')).toBe(WORKBUDDY_LATEST_VERSION_URL);
    expect(latestVersionUrlForProvider('doubao')).toBe(DOUBAO_LATEST_VERSION_URL);
    expect(WORKBUDDY_LATEST_VERSION_URL).toBe(
      'https://registry.npmjs.org/@tencent-ai/codebuddy-code/latest'
    );
    expect(DOUBAO_LATEST_VERSION_URL).toBe(
      'https://registry.npmjs.org/@bytedance/doubao-cli/latest'
    );

    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ version: '9.9.9' }), { status: 200 });
    }) as typeof fetch;
    const workbuddy = await checkQoderCnUpdate({
      currentVersion: '2.192.0',
      launcherKind: 'node',
      installChannel: 'npm',
      fetchImpl,
      latestVersionUrl: WORKBUDDY_LATEST_VERSION_URL,
      updateCommand: 'codebuddy update'
    });
    expect(workbuddy).toEqual({
      updateStatus: 'update_available',
      latestVersion: '9.9.9',
      updateMessage: '发现新版本 9.9.9，可运行 codebuddy update 手动升级'
    });
    const doubao = await checkQoderCnUpdate({
      currentVersion: '2.42.1',
      launcherKind: 'node',
      installChannel: 'npm',
      fetchImpl,
      latestVersionUrl: DOUBAO_LATEST_VERSION_URL,
      updateCommand: 'doubao update'
    });
    expect(doubao).toEqual({
      updateStatus: 'update_available',
      latestVersion: '9.9.9',
      updateMessage: '发现新版本 9.9.9，可运行 doubao update 手动升级'
    });
    expect(urls).toEqual([WORKBUDDY_LATEST_VERSION_URL, DOUBAO_LATEST_VERSION_URL]);
    for (const message of [workbuddy.updateMessage ?? '', doubao.updateMessage ?? '']) {
      expect(message).not.toContain('qodercn');
      expect(message).not.toMatch(/codebuddy\s+update\s+--/i);
    }
  });
});

describe('workbuddy ACP auth server resolution', () => {
  it('requires a verified package and prefers the harness, then the wrapper with a cleared binary override', () => {
    const fixture = makeWorkBuddyFixture();
    const launcher = {
      kind: 'node' as const,
      command: 'C:\\nodejs\\node.exe',
      args: [fixture.entryPath],
      installChannel: 'npm' as const,
      entryPath: fixture.entryPath
    };
    expect(resolveWorkBuddyAuthServerSpec(launcher, {}, 'win32')).toBeNull();

    const harnessDir = path.join(fixture.packageRoot, 'harness', 'bin');
    mkdirSync(harnessDir, { recursive: true });
    const harnessPath = path.join(harnessDir, 'agent-harness-node.mjs');
    writeFileSync(harnessPath, '// fixture harness\n', 'utf8');
    const harness = resolveWorkBuddyAuthServerSpec(
      launcher,
      { CODEBUDDY_ACP_SERVER_BIN: 'C:\\evil\\server.exe' },
      'win32'
    );
    expect(harness).not.toBeNull();
    expect(harness?.command).toBe('C:\\nodejs\\node.exe');
    expect(harness?.args).toEqual([
      realpathSync.native(harnessPath),
      '--acp-version',
      'v1'
    ]);
    expect(harness?.env).toEqual(externalAgentProviderEnv('workbuddy'));
    expect(harness?.env['CODEBUDDY_ACP_SERVER_BIN']).toBe('');

    rmSync(harnessPath, { force: true });
    const wrapperPath = path.join(fixture.packageRoot, 'bin', 'codebuddy-acp-server');
    writeFileSync(wrapperPath, '#!/usr/bin/env node\n// wrapper\n', 'utf8');
    const wrapper = resolveWorkBuddyAuthServerSpec(
      launcher,
      { CODEBUDDY_ACP_SERVER_BIN: 'C:\\evil\\server.exe' },
      'win32'
    );
    expect(wrapper).not.toBeNull();
    expect(wrapper?.args).toEqual([realpathSync.native(wrapperPath)]);
    expect(wrapper?.env['CODEBUDDY_ACP_SERVER_BIN']).toBe('');

    const forged = makeWorkBuddyFixture({ packageJsonName: '@evil/codebuddy-code' });
    mkdirSync(path.join(forged.packageRoot, 'harness', 'bin'), { recursive: true });
    writeFileSync(
      path.join(forged.packageRoot, 'harness', 'bin', 'agent-harness-node.mjs'),
      '// forged\n',
      'utf8'
    );
    expect(
      resolveWorkBuddyAuthServerSpec(
        {
          kind: 'node',
          command: 'C:\\nodejs\\node.exe',
          args: [forged.entryPath],
          installChannel: 'npm',
          entryPath: forged.entryPath
        },
        {},
        'win32'
      )
    ).toBeNull();
  });
});

describe('workbuddy and doubao detector probes', () => {
  it('detects WorkBuddy npm shims with domestic env and probes login state from credential files', async () => {
    const fixture = makeWorkBuddyFixture();
    const env = baseEnv(fixture.prefix, { MY_TEST_TOKEN: 'must-not-be-used' });
    const home = env.USERPROFILE!;
    const authDir = workBuddyAuthDir(home);
    mkdirSync(authDir, { recursive: true });
    writeFileSync(path.join(authDir, 'Tencent-Cloud.coding-copilot.info'), 'fixture', 'utf8');

    const calls: RecordedCall[] = [];
    const ready = await detectExternalAgent({
      providerId: 'workbuddy',
      env,
      platform: 'win32',
      cwd: path.join(fixture.root, 'cache'),
      runCommand: makeRunner(calls, (call) =>
        call.args.includes('--version') ? okProbe('codebuddy 2.192.0\n') : undefined
      )
    });
    expect(ready).toMatchObject({
      status: 'ready',
      version: '2.192.0',
      installChannel: 'npm',
      loggedIn: true,
      lastError: null,
      launcher: {
        kind: 'node',
        args: [fixture.entryPath],
        installChannel: 'npm'
      }
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual([fixture.entryPath, '--version']);
    expect(calls[0]?.options?.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      CODEBUDDY_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_INTERNET_ENVIROMENT: 'internal',
      CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: 'internal',
      CODEBUDDY_ACP_SERVER_BIN: '',
      CODEBUDDY_IS_SANDBOX: '',
      ACC_PRODUCT_CONFIG_V3: JSON.stringify({ endpoint: 'https://www.workbuddy.cn' })
    });

    rmSync(path.join(authDir, 'Tencent-Cloud.coding-copilot.info'), { force: true });
    const calls2: RecordedCall[] = [];
    const loggedOut = await detectExternalAgent({
      providerId: 'workbuddy',
      env,
      platform: 'win32',
      cwd: path.join(fixture.root, 'cache'),
      runCommand: makeRunner(calls2, (call) =>
        call.args.includes('--version') ? okProbe('codebuddy 2.192.0\n') : undefined
      )
    });
    expect(loggedOut).toMatchObject({ status: 'needs_login', loggedIn: false, version: '2.192.0' });
    expect(calls2).toHaveLength(1);

    const forged = makeWorkBuddyFixture({ packageJsonName: '@evil/codebuddy-code' });
    const forgedResult = await detectExternalAgent({
      providerId: 'workbuddy',
      env: baseEnv(forged.prefix),
      platform: 'win32',
      cwd: path.join(forged.root, 'cache'),
      runCommand: makeRunner([], () => okProbe('codebuddy 2.192.0\n'))
    });
    expect(forgedResult).toMatchObject({
      status: 'unsupported',
      launcher: null,
      lastError: 'npm 入口未通过包名或真实路径校验'
    });
  });

  it('detects Doubao npm shims and maps auth status exit codes without exposing output', async () => {
    const fixture = makeDoubaoFixture();
    const env = baseEnv(fixture.prefix);
    const runWithStatus = async (status: CommandProbeResult) => {
      const calls: RecordedCall[] = [];
      const result = await detectExternalAgent({
        providerId: 'doubao',
        env,
        platform: 'win32',
        cwd: path.join(fixture.root, 'cache'),
        runCommand: makeRunner(calls, (call) => {
          if (call.args.includes('--version')) return okProbe('doubao 2.42.1\n');
          if (call.args.includes('auth') && call.args.includes('status')) return status;
          return undefined;
        })
      });
      return { result, calls };
    };

    const ready = await runWithStatus({ stdout: 'secret-account', stderr: '', exitCode: 0, timedOut: false });
    expect(ready.result).toMatchObject({
      status: 'ready',
      version: '2.42.1',
      installChannel: 'npm',
      loggedIn: true,
      lastError: null
    });
    expect(JSON.stringify(ready.result)).not.toContain('secret-account');
    expect(ready.calls.map((call) => call.args)).toEqual([
      [fixture.entryPath, '--version'],
      [fixture.entryPath, 'auth', 'status']
    ]);
    for (const call of ready.calls) {
      expect(call.options?.env).toMatchObject({
        ELECTRON_RUN_AS_NODE: '1'
      });
      expect(call.options?.env?.DOUBAO_CLI_ACP_LOGIN).toBeUndefined();
    }

    for (const exitCode of [1, 2, 127, null]) {
      const unknown = await runWithStatus({ stdout: '', stderr: '', exitCode, timedOut: false });
      expect(unknown.result).toMatchObject({
        status: 'installed',
        loggedIn: null,
        lastError: null
      });
    }

    const logout = await runWithStatus({ stdout: '', stderr: '', exitCode: 4, timedOut: false });
    expect(logout.result).toMatchObject({ status: 'needs_login', loggedIn: false });
  });

  it('probes and logs out Doubao with argv-only status/logout and provider env', async () => {
    const calls: RecordedCall[] = [];
    const launcher = {
      kind: 'native' as const,
      command: 'C:\\tools\\doubao.exe',
      args: [],
      installChannel: 'native' as const
    };
    const env = { ...baseEnv(makeTempDir()), MY_TEST_SECRET: 'strip-me' };
    const cwd = makeTempDir();
    const runner = makeRunner(calls, (call) => {
      if (call.args[0] === 'auth' && call.args[1] === 'status') {
        return { stdout: 'logged-in-account', stderr: '', exitCode: 4, timedOut: false };
      }
      if (call.args[0] === 'logout') return okProbe('logged out');
      return undefined;
    });
    expect(await probeDoubaoLoginStatus({ launcher, env, platform: 'win32', cwd, runCommand: runner })).toBe(false);
    expect(await logoutDoubaoAccount({ launcher, env, platform: 'win32', cwd, runCommand: runner })).toBe(true);
    expect(calls.map((call) => call.args)).toEqual([
      ['auth', 'status'],
      ['logout']
    ]);
    for (const call of calls) {
      expect(call.command).toBe('C:\\tools\\doubao.exe');
      expect(call.options?.env).toEqual({});
      expect(call.args).not.toContain('update');
      expect(call.args).not.toContain('--service-stop');
    }
    const timedOutRunner = makeRunner([], () => ({ stdout: '', stderr: '', exitCode: 0, timedOut: true }));
    expect(await probeDoubaoLoginStatus({ launcher, env, cwd, runCommand: timedOutRunner })).toBeNull();
    expect(await logoutDoubaoAccount({ launcher, env, cwd, runCommand: timedOutRunner })).toBe(false);
    expect(externalAgentProbeEnv('doubao', launcher)).toEqual({});
  });
});
