import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { projectRoot } from './launch';

export function controlledQoderEnv(
  root: string,
  fixturePrefix: string | null,
  extra: Record<string, string> = {}
): Record<string, string> {
  const systemRoot = process.env['SystemRoot'] ?? process.env['WINDIR'] ?? 'C:\\Windows';
  const home = path.join(root, 'home');
  const appData = path.join(root, 'appdata');
  const localAppData = path.join(root, 'localappdata');
  const config = path.join(root, 'qoder-config');
  for (const dir of [home, appData, localAppData, config]) {
    mkdirSync(dir, { recursive: true });
  }
  const pathParts = [fixturePrefix, path.join(systemRoot, 'System32'), systemRoot].filter(
    (entry): entry is string => entry !== null && entry !== ''
  );
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    QODERCN_CONFIG_DIR: config,
    PATH: pathParts.join(path.delimiter),
    QODERCN_CLI_BIN: '',
    COTASK_DISABLE_EXTERNAL_AGENTS_STARTUP: '1',
    COTASK_LOG_LEVEL: 'silent',
    ...extra
  };
}

export interface QoderFixtureOptions {
  version?: string;
  loggedIn?: boolean;
  includePathShim?: boolean;
  acpEnv?: Record<string, string>;
}

export interface QoderFixture {
  prefix: string;
  entryPath: string;
  shimPath: string;
  registryShimPath: string;
  logPath: string;
  configDir: string;
  authDir: string;
  userFile: string;
  loginModePath: string;
  loginReleasePath: string;
  loginPidPath: string;
}

export function setQoderLoginMode(fixture: QoderFixture, mode: 'wait' | 'hang' | 'fail' | 'noop'): void {
  rmSync(fixture.loginReleasePath, { force: true });
  writeFileSync(fixture.loginModePath, mode, 'utf8');
}

export function releaseQoderLogin(fixture: QoderFixture): void {
  writeFileSync(fixture.loginReleasePath, 'release', 'utf8');
}

/**
 * Controlled @qodercn-ai/qoderclicn package fixture. It implements only the
 * `--version` / `status -o json` / `--acp` surface CoTask probes; `--acp`
 * delegates to the repository mock ACP agent.
 */
export function createQoderFixture(root: string, options: QoderFixtureOptions = {}): QoderFixture {
  const version = options.version ?? '1.2.6';
  const loggedIn = options.loggedIn ?? true;
  const acpEnvOverrides = options.acpEnv ?? {};
  const prefix = path.join(root, 'qoder-prefix');
  const packageRoot = path.join(prefix, 'node_modules', '@qodercn-ai', 'qoderclicn');
  const bundleDir = path.join(packageRoot, 'bundle');
  mkdirSync(bundleDir, { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@qodercn-ai/qoderclicn', version }),
    'utf8'
  );
  const logPath = path.join(root, 'qoder-invocations.log');
  const configDir = path.join(root, 'qoder-config');
  const authDir = path.join(configDir, '.auth');
  const userFile = path.join(authDir, 'user');
  const loginModePath = path.join(root, 'qoder-login-mode');
  const loginReleasePath = path.join(root, 'qoder-login-release');
  const loginPidPath = path.join(root, 'qoder-login.pid');
  mkdirSync(authDir, { recursive: true });
  if (loggedIn) {
    writeFileSync(userFile, 'fixture-secret-user', 'utf8');
  } else {
    rmSync(userFile, { force: true });
  }
  const mockAgentPath = path.resolve(projectRoot, 'tests/mock-acp-agent/src/index.js');
  const entryPath = path.join(bundleDir, 'qodercn-npm-dispatcher.cjs');
  writeFileSync(
    entryPath,
    [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const args = process.argv.slice(2);`,
      `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args }) + '\\n');`,
      `if (args.includes('--version')) { process.stdout.write('qodercn ${version}\\n'); process.exit(0); }`,
      `if (args.includes('status')) {`,
      `  const loggedIn = fs.existsSync(${JSON.stringify(userFile)});`,
      `  process.stdout.write(JSON.stringify({ logged_in: loggedIn, username: 'fixture-account', email: 'fixture@example.test' }));`,
      `  process.exit(0);`,
      `}`,
      `if (args.includes('--acp')) {`,
      `  const env = Object.assign({}, process.env, { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1' }, ${JSON.stringify(acpEnvOverrides)});`,
      `  const child = spawn(process.execPath, [${JSON.stringify(mockAgentPath)}, '--profile', 'full'], { stdio: 'inherit', env });`,
      `  child.on('exit', (code) => process.exit(code ?? 0));`,
      `  process.on('SIGTERM', () => { try { child.kill(); } catch {} });`,
      `  return;`,
      `}`,
      `if (args.includes('login')) {`,
      `  fs.writeFileSync(${JSON.stringify(loginPidPath)}, String(process.pid));`,
      `  const mode = fs.existsSync(${JSON.stringify(loginModePath)}) ? fs.readFileSync(${JSON.stringify(loginModePath)}, 'utf8').trim() : 'wait';`,
      `  if (mode === 'fail') { process.stderr.write('login failed for fixture@example.test'); process.exit(1); }`,
      `  if (mode === 'noop') { process.stdout.write('done'); process.exit(0); }`,
      `  process.stdout.write('Sign in for fixture@example.test: https://qoder.com.cn/device/selectAccounts?code=cotask-e2e-login\\n');`,
      `  if (mode === 'hang') { setInterval(() => {}, 1000); return; }`,
      `  const timer = setInterval(() => {`,
      `    if (!fs.existsSync(${JSON.stringify(loginReleasePath)})) return;`,
      `    clearInterval(timer);`,
      `    fs.mkdirSync(${JSON.stringify(authDir)}, { recursive: true });`,
      `    fs.writeFileSync(${JSON.stringify(userFile)}, JSON.stringify({ username: 'fixture-account', email: 'fixture@example.test', token: 'fixture-secret-user' }));`,
      `    process.exit(0);`,
      `  }, 50);`,
      `  return;`,
      `}`,
      `if (args.includes('--sdk')) {`,
      `  const readline = require('node:readline');`,
      `  const rl = readline.createInterface({ input: process.stdin });`,
      `  rl.on('line', (line) => {`,
      `    let msg;`,
      `    try { msg = JSON.parse(line); } catch { return; }`,
      `    if (!msg || msg.type !== 'control_request') return;`,
      `    const subtype = msg.request && msg.request.subtype;`,
      `    if (subtype === 'daemon.initialize') {`,
      `      process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { daemon_protocol_version: 2 } } }) + '\\n');`,
      `    } else if (subtype === 'daemon.get_usage_info') {`,
      `      process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { usage: { userId: 'fixture-secret-user-id', totalUsagePercentage: 25, userQuota: { total: 1000, used: 250, remaining: 750, unit: 'credits' } }, session: { total_credits: 0 } } } }) + '\\n');`,
      `    }`,
      `  });`,
      `  rl.on('close', () => process.exit(0));`,
      `  return;`,
      `}`,
      `process.stderr.write('unexpected args: ' + args.join(' '));`,
      `process.exit(1);`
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
  const registryShimPath = path.join(root, 'outside-package.cjs');
  writeFileSync(
    registryShimPath,
    `process.stdout.write('not a registered qoder cli\\n'); process.exit(1);`,
    'utf8'
  );
  return {
    prefix,
    entryPath,
    shimPath,
    registryShimPath,
    logPath,
    configDir,
    authDir,
    userFile,
    loginModePath,
    loginReleasePath,
    loginPidPath
  };
}

export interface QoderInvocation {
  args: string[];
}

export function readInvocations(fixture: QoderFixture): QoderInvocation[] {
  try {
    const text = readFileSync(fixture.logPath, 'utf8').trim();
    if (text === '') return [];
    return text.split('\n').map((line) => JSON.parse(line) as QoderInvocation);
  } catch {
    return [];
  }
}
