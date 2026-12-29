import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { projectRoot } from './launch';

export interface MultiAgentInvocation {
  kind: 'entry' | 'harness';
  args: string[];
  env: Record<string, string | undefined>;
}

export interface WorkBuddyFixture {
  prefix: string;
  entryPath: string;
  harnessPath: string | null;
  logPath: string;
  configPath: string;
  stateFile: string;
  home: string;
  authDir: string;
  authFile: string;
  sentinelFile: string;
  siblingFile: string;
}

export interface WorkBuddyFixtureOptions {
  includeHarness?: boolean;
  initialState?: 'authenticated' | 'unauthenticated';
  authFilePath?: string | null;
}

const WORKBUDDY_ENV_KEYS = [
  'CODEBUDDY_INTERNET_ENVIRONMENT',
  'CODEBUDDY_INTERNET_ENVIROMENT',
  'CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT',
  'CODEBUDDY_ACP_SERVER_BIN',
  'CODEBUDDY_IS_SANDBOX',
  'ACC_PRODUCT_CONFIG_V3',
  'CODEBUDDY_AUTH_FILE_PATH',
  'ELECTRON_RUN_AS_NODE'
];

export function setWorkBuddyAuthConfig(
  fixture: WorkBuddyFixture,
  config: { mode?: 'immediate' | 'noop' | 'error' | 'hang'; url?: string }
): void {
  const current = readWorkBuddyConfig(fixture);
  writeFileSync(
    fixture.configPath,
    JSON.stringify({ ...current, ...config }),
    'utf8'
  );
}

function readWorkBuddyConfig(fixture: WorkBuddyFixture): {
  mode?: string;
  url?: string;
} {
  try {
    return JSON.parse(readFileSync(fixture.configPath, 'utf8')) as {
      mode?: string;
      url?: string;
    };
  } catch {
    return {};
  }
}

export function createWorkBuddyFixture(
  root: string,
  options: WorkBuddyFixtureOptions = {}
): WorkBuddyFixture {
  const includeHarness = options.includeHarness ?? true;
  const initialState = options.initialState ?? 'unauthenticated';
  const prefix = path.join(root, 'workbuddy-prefix');
  const packageRoot = path.join(prefix, 'node_modules', '@tencent-ai', 'codebuddy-code');
  const binDir = path.join(packageRoot, 'bin');
  const harnessDir = path.join(packageRoot, 'harness', 'bin');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(harnessDir, { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@tencent-ai/codebuddy-code', version: '2.192.0' }),
    'utf8'
  );
  const logPath = path.join(root, 'workbuddy-invocations.log');
  const configPath = path.join(root, 'workbuddy-auth-config.json');
  const stateFile = path.join(root, 'workbuddy-auth-state.txt');
  writeFileSync(configPath, JSON.stringify({ mode: 'immediate' }), 'utf8');
  writeFileSync(stateFile, `${initialState}\n`, 'utf8');
  const home = path.join(root, 'home');
  const authDir = path.join(
    home,
    'AppData',
    'Local',
    'CodeBuddyExtension',
    'Data',
    'Public',
    'auth'
  );
  mkdirSync(authDir, { recursive: true });
  const authFile = options.authFilePath ?? path.join(authDir, 'Tencent-Cloud.coding-copilot.info');
  if (authFile !== path.join(authDir, 'Tencent-Cloud.coding-copilot.info')) {
    mkdirSync(path.dirname(authFile), { recursive: true });
  }
  const sentinelFile = path.join(authDir, 'workbuddy-desktop.info');
  const siblingFile = path.join(authDir, 'other-sibling.info');

  const mockAgentPath = path.resolve(projectRoot, 'tests/mock-acp-agent/src/index.js');
  const envPick = JSON.stringify(WORKBUDDY_ENV_KEYS);
  const spawnHelper = [
    `function appendLog(kind, args) {`,
    `  const env = {};`,
    `  for (const key of ${envPick}) env[key] = process.env[key];`,
    `  fs.appendFileSync(logPath, JSON.stringify({ kind, args, env }) + '\\n');`,
    `}`,
    `function launchMock(profileArgs) {`,
    `  let config = {};`,
    `  try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}`,
    `  const childEnv = Object.assign({}, process.env, {`,
    `    ELECTRON_RUN_AS_NODE: '1',`,
    `    MOCK_ACP_AUTH: '1',`,
    `    MOCK_ACP_AUTH_INITIAL: initialState,`,
    `    MOCK_ACP_AUTH_STATE_FILE: stateFile,`,
    `    MOCK_ACP_AUTH_MODE: config.mode || 'immediate',`,
    `    MOCK_ACP_AUTH_URL: config.url || 'https://www.codebuddy.cn/mock-login?code=cotask'`,
    `  });`,
    `  const child = spawn(process.execPath, [mockAgentPath, '--profile', 'full', '--auth'], {`,
    `    stdio: 'inherit',`,
    `    env: childEnv`,
    `  });`,
    `  child.on('error', (error) => { process.stderr.write(String(error)); process.exit(1); });`,
    `  child.on('exit', (code) => process.exit(code ?? 0));`,
    `  const shutdown = () => { try { child.kill(); } catch {} };`,
    `  process.on('SIGTERM', shutdown);`,
    `  process.on('SIGINT', shutdown);`,
    `  process.stdin.on('end', shutdown);`,
    `}`
  ].join('\n');

  const entryPath = path.join(binDir, 'codebuddy');
  writeFileSync(
    entryPath,
    [
      '#!/usr/bin/env node',
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const logPath = ${JSON.stringify(logPath)};`,
      `const configPath = ${JSON.stringify(configPath)};`,
      `const stateFile = ${JSON.stringify(stateFile)};`,
      `const initialState = ${JSON.stringify(initialState)};`,
      `const mockAgentPath = ${JSON.stringify(mockAgentPath)};`,
      `const args = process.argv.slice(2);`,
      spawnHelper,
      `appendLog('entry', args);`,
      `if (args.includes('--version')) { process.stdout.write('codebuddy 2.192.0\\n'); process.exit(0); }`,
      `if (args.includes('--acp')) { launchMock(); return; }`,
      `process.stderr.write('unexpected workbuddy args: ' + args.join(' ') + '\\n');`,
      `process.exit(2);`
    ].join('\n'),
    'utf8'
  );

  const harnessPath = includeHarness
    ? path.join(harnessDir, 'agent-harness-node.mjs')
    : null;
  if (harnessPath) {
    writeFileSync(
      harnessPath,
      [
        `import fs from 'node:fs';`,
        `import { spawn } from 'node:child_process';`,
        `const logPath = ${JSON.stringify(logPath)};`,
        `const configPath = ${JSON.stringify(configPath)};`,
        `const stateFile = ${JSON.stringify(stateFile)};`,
        `const initialState = ${JSON.stringify(initialState)};`,
        `const mockAgentPath = ${JSON.stringify(mockAgentPath)};`,
        `const args = process.argv.slice(2);`,
        `const envPick = ${envPick};`,
        `const recordedEnv = {};`,
        `for (const key of envPick) recordedEnv[key] = process.env[key];`,
        `fs.appendFileSync(logPath, JSON.stringify({ kind: 'harness', args, env: recordedEnv }) + '\\n');`,
        `let config = {};`,
        `try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch {}`,
        `const childEnv = Object.assign({}, process.env, {`,
        `  ELECTRON_RUN_AS_NODE: '1',`,
        `  MOCK_ACP_AUTH: '1',`,
        `  MOCK_ACP_AUTH_INITIAL: initialState,`,
        `  MOCK_ACP_AUTH_STATE_FILE: stateFile,`,
        `  MOCK_ACP_AUTH_MODE: config.mode || 'immediate',`,
        `  MOCK_ACP_AUTH_URL: config.url || 'https://www.codebuddy.cn/mock-login?code=cotask'`,
        `});`,
        `const child = spawn(process.execPath, [mockAgentPath, '--profile', 'full', '--auth'], {`,
        `  stdio: 'inherit',`,
        `  env: childEnv`,
        `});`,
        `child.on('error', (error) => { process.stderr.write(String(error)); process.exit(1); });`,
        `child.on('exit', (code) => process.exit(code ?? 0));`,
        `const shutdown = () => { try { child.kill(); } catch {} };`,
        `process.on('SIGTERM', shutdown);`,
        `process.on('SIGINT', shutdown);`,
        `process.stdin.on('end', shutdown);`
      ].join('\n'),
      'utf8'
    );
  }

  return {
    prefix,
    entryPath,
    harnessPath,
    logPath,
    configPath,
    stateFile,
    home,
    authDir,
    authFile,
    sentinelFile,
    siblingFile
  };
}

export interface DoubaoFixture {
  prefix: string;
  entryPath: string;
  logPath: string;
  loginFlagPath: string;
}

export function setDoubaoLoggedIn(fixture: DoubaoFixture, loggedIn: boolean): void {
  if (loggedIn) {
    writeFileSync(fixture.loginFlagPath, 'logged-in', 'utf8');
  } else {
    rmSync(fixture.loginFlagPath, { force: true });
  }
}

const DOUBAO_ENV_KEYS = [
  'DOUBAO_CLI_ACP_LOGIN',
  'DOUBAO_CLI_UPDATE_DISABLED',
  'ELECTRON_RUN_AS_NODE'
];

export function createDoubaoFixture(
  root: string,
  options: { loggedIn?: boolean } = {}
): DoubaoFixture {
  const loggedIn = options.loggedIn ?? false;
  const prefix = path.join(root, 'doubao-prefix');
  const packageRoot = path.join(prefix, 'node_modules', '@bytedance', 'doubao-cli');
  const scriptsDir = path.join(packageRoot, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@bytedance/doubao-cli', version: '2.42.1' }),
    'utf8'
  );
  const logPath = path.join(root, 'doubao-invocations.log');
  const loginFlagPath = path.join(root, 'doubao-logged-in.flag');
  if (loggedIn) writeFileSync(loginFlagPath, 'logged-in', 'utf8');
  const mockAgentPath = path.resolve(projectRoot, 'tests/mock-acp-agent/src/index.js');
  const envPick = JSON.stringify(DOUBAO_ENV_KEYS);
  const entryPath = path.join(scriptsDir, 'run.cjs');
  writeFileSync(
    entryPath,
    [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const logPath = ${JSON.stringify(logPath)};`,
      `const loginFlagPath = ${JSON.stringify(loginFlagPath)};`,
      `const mockAgentPath = ${JSON.stringify(mockAgentPath)};`,
      `const envPick = ${envPick};`,
      `const args = process.argv.slice(2);`,
      `const env = {};`,
      `for (const key of envPick) env[key] = process.env[key];`,
      `fs.appendFileSync(logPath, JSON.stringify({ args, env }) + '\\n');`,
      `if (args.includes('--version')) { process.stdout.write('doubao 2.42.1\\n'); process.exit(0); }`,
      `if (args.includes('auth') && args.includes('status')) {`,
      `  const logged = fs.existsSync(loginFlagPath);`,
      `  process.stdout.write('raw-secret-doubao-account@example.test\\n');`,
      `  process.stderr.write('raw-secret-doubao-stderr\\n');`,
      `  process.exit(logged ? 0 : 4);`,
      `}`,
      `if (args.includes('logout')) {`,
      `  if (process.env.DOUBAO_FIXTURE_FAIL_LOGOUT === '1') {`,
      `    process.stdout.write('raw-secret-doubao-account@example.test\\n');`,
      `    process.exit(1);`,
      `  }`,
      `  fs.rmSync(loginFlagPath, { force: true });`,
      `  process.stdout.write('logout ok\\n');`,
      `  process.exit(0);`,
      `}`,
      `if (args.includes('--acp')) {`,
      `  if (process.env.DOUBAO_CLI_ACP_LOGIN !== undefined) {`,
      `    process.stderr.write('auth_unavailable: interactive QR login is unavailable in ACP mode\\n');`,
      `    process.exit(3);`,
      `  }`,
      `  const child = spawn(process.execPath, [mockAgentPath, '--profile', 'full'], {`,
      `    stdio: 'inherit',`,
      `    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' })`,
      `  });`,
      `  child.on('error', (error) => { process.stderr.write(String(error)); process.exit(1); });`,
      `  child.on('exit', (code) => process.exit(code ?? 0));`,
      `  const shutdown = () => { try { child.kill(); } catch {} };`,
      `  process.on('SIGTERM', shutdown);`,
      `  process.on('SIGINT', shutdown);`,
      `  process.stdin.on('end', shutdown);`,
      `  return;`,
      `}`,
      `if (args.includes('login')) {`,
      `  process.stderr.write('doubao login must not be invoked by CoTask\\n');`,
      `  process.exit(2);`,
      `}`,
      `process.stderr.write('unexpected doubao args: ' + args.join(' ') + '\\n');`,
      `process.exit(2);`
    ].join('\n'),
    'utf8'
  );
  return { prefix, entryPath, logPath, loginFlagPath };
}

export function readMultiAgentInvocations(logPath: string): MultiAgentInvocation[] {
  try {
    const text = readFileSync(logPath, 'utf8').trim();
    if (text === '') return [];
    return text.split('\n').map((line) => JSON.parse(line) as MultiAgentInvocation);
  } catch {
    return [];
  }
}

export function credentialsSentinelSetup(fixture: WorkBuddyFixture): void {
  mkdirSync(path.dirname(fixture.sentinelFile), { recursive: true });
  if (!existsSync(fixture.sentinelFile)) {
    writeFileSync(fixture.sentinelFile, 'sentinel-workbuddy-desktop', 'utf8');
  }
  if (!existsSync(fixture.siblingFile)) {
    writeFileSync(fixture.siblingFile, 'sentinel-sibling', 'utf8');
  }
}
