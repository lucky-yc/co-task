import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
      `if (args.includes('status')) { process.stdout.write(JSON.stringify({ logged_in: ${loggedIn}, username: 'fixture-account', email: 'fixture@example.test' })); process.exit(0); }`,
      `if (args.includes('--acp')) {`,
      `  const env = Object.assign({}, process.env, { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1' }, ${JSON.stringify(acpEnvOverrides)});`,
      `  const child = spawn(process.execPath, [${JSON.stringify(mockAgentPath)}, '--profile', 'full'], { stdio: 'inherit', env });`,
      `  child.on('exit', (code) => process.exit(code ?? 0));`,
      `  process.on('SIGTERM', () => { try { child.kill(); } catch {} });`,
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
  return { prefix, entryPath, shimPath, registryShimPath, logPath };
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
