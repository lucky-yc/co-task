import { spawn } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type {
  ExternalAgentInstallChannel,
  ExternalAgentLauncherKind,
  ExternalAgentProviderId,
  ExternalAgentStatus
} from '@cotask/core';
import { isSensitiveEnvName, killProcessTree } from '@cotask/acp-host';
import {
  externalAgentProviderEnv,
  getExternalAgentProvider,
  type ExternalAgentProviderDefinition
} from './registry';
import { probeWorkBuddyLoginStatus } from './workbuddy-acp';

export interface ExternalAgentLauncher {
  kind: ExternalAgentLauncherKind;
  command: string;
  args: string[];
  installChannel: ExternalAgentInstallChannel;
  entryPath?: string;
}

export interface ExternalAgentDetection {
  status: ExternalAgentStatus;
  executablePath: string | null;
  launcher: ExternalAgentLauncher | null;
  version: string | null;
  installChannel: ExternalAgentInstallChannel;
  loggedIn: boolean | null;
  lastError: string | null;
  detectedAt: string;
}

export interface CommandProbeOptions {
  timeoutMs?: number;
  maxBytes?: number;
  env?: Record<string, string>;
  baseEnv?: NodeJS.ProcessEnv;
  cwd?: string;
}

export interface CommandProbeResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: CommandProbeOptions
) => Promise<CommandProbeResult>;

const DETECT_TIMEOUT_MS = 3000;
const QODERCN_VERSION_TIMEOUT_MS = 10_000;
const QODERCN_STATUS_TIMEOUT_MS = 15_000;
const VERSION_OUTPUT_CAP = 4096;
const STATUS_OUTPUT_CAP = 4096;
const SHIM_READ_CAP = 64 * 1024;
const PACKAGE_JSON_CAP = 64 * 1024;

const SEMVER_PATTERN = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function npmShimTargetPattern(provider: ExternalAgentProviderDefinition): RegExp {
  const packagePath = provider.npmPackageName
    .split('/')
    .map((segment) => escapeRegExp(segment))
    .join('[\\\\/]');
  return new RegExp(`node_modules[\\\\/]${packagePath}[\\\\/]([^"'\\s]+)`, 'i');
}

function isNodeScriptFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.cjs') || lower.endsWith('.mjs')) return true;
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buffer = Buffer.alloc(128);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    if (bytes <= 0) return false;
    const firstLine = buffer.subarray(0, bytes).toString('utf8').split(/\r?\n/, 1)[0] ?? '';
    return /^#!.*\bnode\b/i.test(firstLine);
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failures.
      }
    }
  }
}

function defaultTimeout(): number {
  return DETECT_TIMEOUT_MS;
}

export function resolveExternalAgentProbeCwd(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const explicit = env['COTASK_EXTERNAL_AGENTS_CACHE_DIR']?.trim();
  if (explicit) return path.resolve(explicit);
  const dataDir = env['COTASK_DATA_DIR']?.trim();
  if (dataDir) return path.join(path.resolve(dataDir), 'cache', 'external-agents');
  if (platform === 'win32') {
    const base = env.APPDATA?.trim() || path.join(env.USERPROFILE?.trim() || homedir(), 'AppData', 'Roaming');
    return path.join(base, 'CoTask', 'cache', 'external-agents');
  }
  if (platform === 'darwin') {
    return path.join(
      env.HOME?.trim() || homedir(),
      'Library',
      'Application Support',
      'CoTask',
      'cache',
      'external-agents'
    );
  }
  const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(env.HOME?.trim() || homedir(), '.config');
  return path.join(configHome, 'CoTask', 'cache', 'external-agents');
}

function ensureProbeCwd(cwd: string): string | null {
  try {
    mkdirSync(cwd, { recursive: true });
    return statSync(cwd).isDirectory() ? cwd : null;
  } catch {
    return null;
  }
}

export function buildSanitizedCommandEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
  extra?: Record<string, string>
): Record<string, string> {
  const source = baseEnv ?? process.env;
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    if (isSensitiveEnvName(name)) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (typeof value === 'string') env[name] = value;
  }
  return env;
}

export const runCommandProbe: CommandRunner = (command, args, options = {}) => {
  const timeoutMs = options.timeoutMs ?? defaultTimeout();
  const maxBytes = options.maxBytes ?? 4096;
  const env = buildSanitizedCommandEnv(options.baseEnv, options.env);
  const cwd = ensureProbeCwd(options.cwd ?? resolveExternalAgentProbeCwd(process.env, process.platform));
  if (!cwd) {
    return Promise.resolve({
      stdout: '',
      stderr: '探测工作目录不可用',
      exitCode: null,
      timedOut: false
    });
  }
  return new Promise<CommandProbeResult>((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let child: ReturnType<typeof spawn>;
    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode, timedOut });
    };
    try {
      child = spawn(command, args, {
        env,
        cwd,
        // POSIX 下作为进程组组长，超时时 killProcessTree 才能清理整个进程组。
        detached: process.platform !== 'win32',
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      resolve({
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        exitCode: null,
        timedOut: false
      });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid === undefined) {
        finish(null);
        return;
      }
      void killProcessTree(child.pid, child)
        .catch(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already gone.
          }
        })
        .finally(() => finish(null));
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxBytes) return;
      const next = Math.min(chunk.length, maxBytes - stdoutBytes);
      stdout += chunk.subarray(0, next).toString('utf8');
      stdoutBytes += next;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= maxBytes) return;
      const next = Math.min(chunk.length, maxBytes - stderrBytes);
      stderr += chunk.subarray(0, next).toString('utf8');
      stderrBytes += next;
    });
    child.once('error', (error) => {
      if (stderr.length === 0) stderr = error.message;
      finish(null);
    });
    child.once('close', (code) => finish(code));
  });
};

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return false;
    accessSync(filePath, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function safeRealpath(filePath: string): string | null {
  try {
    return realpathSync.native(filePath);
  } catch {
    try {
      return realpathSync(filePath);
    } catch {
      return null;
    }
  }
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function readPackageRootForEntry(entryPath: string): string | null {
  let current = path.dirname(entryPath);
  for (let i = 0; i < 10; i += 1) {
    const packageJsonPath = path.join(current, 'package.json');
    if (existsSync(packageJsonPath)) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function verifyPackageRoot(
  provider: ExternalAgentProviderDefinition,
  packageRoot: string,
  entryPath: string
): string | null {
  const realRoot = safeRealpath(packageRoot);
  const realEntry = safeRealpath(entryPath);
  if (!realRoot || !realEntry) return null;
  if (!isInside(realRoot, realEntry)) return null;
  const packageJsonPath = path.join(realRoot, 'package.json');
  try {
    const stat = statSync(packageJsonPath);
    if (!stat.isFile() || stat.size > PACKAGE_JSON_CAP) return null;
    const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { name?: unknown };
    if (parsed.name !== provider.npmPackageName) return null;
    return realEntry;
  } catch {
    return null;
  }
}

function resolveNodeCommand(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const pathValue = env.PATH ?? env.Path ?? '';
  const names = platform === 'win32' ? ['node.exe', 'node'] : ['node'];
  for (const rawDir of pathValue.split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (dir === '') continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return process.execPath;
}

function nodeLauncher(
  command: string,
  entryPath: string,
  installChannel: ExternalAgentInstallChannel
): ExternalAgentLauncher {
  return {
    kind: 'node',
    command,
    args: [entryPath],
    installChannel,
    entryPath
  };
}

function inspectManualOrEnvFile(
  provider: ExternalAgentProviderDefinition,
  rawPath: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): { launcher: ExternalAgentLauncher | null; reason: string | null } {
  const absolute = path.isAbsolute(rawPath) ? path.normalize(rawPath) : path.resolve(rawPath);
  if (!isExecutableFile(absolute)) {
    return { launcher: null, reason: `启动文件不存在或不可执行：${rawPath}` };
  }
  const realPath = safeRealpath(absolute) ?? absolute;
  const lower = realPath.toLowerCase();
  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
    const shim = inspectNpmShim(provider, absolute, env, platform, 'manual');
    if (!shim.launcher) return shim;
    return { launcher: { ...shim.launcher, installChannel: 'manual', entryPath: shim.launcher.entryPath }, reason: null };
  }
  if (isNodeScriptFile(absolute)) {
    const packageRoot = readPackageRootForEntry(realPath);
    if (!packageRoot) {
      return { launcher: null, reason: `无法确认该脚本属于 ${provider.name} CLI 包` };
    }
    const verified = verifyPackageRoot(provider, packageRoot, realPath);
    if (!verified) {
      return {
        launcher: null,
        reason: `脚本不属于 ${provider.npmPackageName} 包，已拒绝使用`
      };
    }
    return {
      launcher: nodeLauncher(resolveNodeCommand(env, platform), verified, 'manual'),
      reason: null
    };
  }
  return {
    launcher: { kind: 'native', command: realPath, args: [], installChannel: 'manual' },
    reason: null
  };
}

function inspectNpmShim(
  provider: ExternalAgentProviderDefinition,
  shimPath: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  installChannel: ExternalAgentInstallChannel
): { launcher: ExternalAgentLauncher | null; reason: string | null } {
  let content: string;
  try {
    const stat = statSync(shimPath);
    if (!stat.isFile() || stat.size > SHIM_READ_CAP) {
      return { launcher: null, reason: '启动脚本超出安全大小限制' };
    }
    content = readFileSync(shimPath, 'utf8');
  } catch {
    return { launcher: null, reason: '无法读取启动脚本' };
  }
  const isCmdShim =
    platform === 'win32' &&
    /\.cmd$/i.test(shimPath) &&
    /@ECHO\s+off/i.test(content) &&
    /%~dp0/i.test(content) &&
    /%\*/.test(content);
  if (!isCmdShim) {
    const realPath = safeRealpath(shimPath);
    if (realPath) {
      const packageRoot = readPackageRootForEntry(realPath);
      if (packageRoot) {
        const verified = verifyPackageRoot(provider, packageRoot, realPath);
        if (verified) {
          return {
            launcher: nodeLauncher(resolveNodeCommand(env, platform), verified, installChannel),
            reason: null
          };
        }
      }
    }
    return { launcher: null, reason: `不是受支持的 ${provider.name} npm 启动脚本` };
  }
  const match = npmShimTargetPattern(provider).exec(content.replace(/\\\\/g, '\\'));
  if (!match?.[1]) {
    return { launcher: null, reason: 'npm 启动脚本未指向预期入口' };
  }
  const relative = match[1].replace(/^[\\/]+/, '').replace(/\\/g, '/');
  if (relative.split('/').some((segment) => segment === '..' || segment === '')) {
    return { launcher: null, reason: 'npm 启动脚本包含不安全的相对路径' };
  }
  const packageRoot = path.join(
    path.dirname(shimPath),
    'node_modules',
    ...provider.npmPackageName.split('/')
  );
  const entryCandidate = path.join(packageRoot, ...relative.split('/'));
  if (!isExecutableFile(entryCandidate)) {
    return { launcher: null, reason: 'npm 入口文件不存在' };
  }
  const verified = verifyPackageRoot(provider, packageRoot, entryCandidate);
  if (!verified) {
    return { launcher: null, reason: 'npm 入口未通过包名或真实路径校验' };
  }
  return {
    launcher: nodeLauncher(resolveNodeCommand(env, platform), verified, installChannel),
    reason: null
  };
}

function findOnPath(
  names: readonly string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string[] {
  const pathValue = env.PATH ?? env.Path ?? '';
  const found: string[] = [];
  const seen = new Set<string>();
  for (const rawDir of pathValue.split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (dir === '') continue;
    for (const baseName of names) {
      const variants =
        platform === 'win32'
          ? [`${baseName}.exe`, `${baseName}.cmd`, baseName]
          : [baseName];
      for (const variant of variants) {
        const candidate = path.join(dir, variant);
        const key = platform === 'win32' ? candidate.toLowerCase() : candidate;
        if (seen.has(key)) continue;
        if (isExecutableFile(candidate)) {
          seen.add(key);
          found.push(candidate);
        }
      }
    }
  }
  return found;
}

const SAFE_CONFIG_DIR_NAME = /^[A-Za-z0-9._-]+$/;

function sanitizeConfigDirName(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || trimmed.length > 128) return null;
  if (!SAFE_CONFIG_DIR_NAME.test(trimmed)) return null;
  return trimmed;
}

export function resolveQoderCnConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const override = env['QODERCN_CONFIG_DIR']?.trim();
  if (override) return path.resolve(override);
  const cliHome = env['QODERCN_CLI_HOME']?.trim();
  let home: string;
  if (cliHome) {
    home = cliHome;
  } else if (platform === 'win32') {
    home = env.USERPROFILE?.trim() || env.HOME?.trim() || homedir();
  } else {
    home = env.HOME?.trim() || homedir();
  }
  const dirName = sanitizeConfigDirName(env['QODERCN_CONFIG_DIR_NAME']) ?? '.qoder-cn';
  return path.join(home, dirName);
}

export function qoderCnCredentialFilePaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string[] {
  const configDir = resolveQoderCnConfigDir(env, platform);
  return [
    path.join(configDir, '.auth', 'user'),
    path.join(configDir, '.auth', 'user.daily'),
    path.join(configDir, '.auth', 'user.test'),
    path.join(configDir, 'qoder_oauth_creds.json')
  ];
}

function homeConfigBinDirs(
  provider: ExternalAgentProviderDefinition,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string[] {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const dirs: string[] = [];
  if (provider.id === 'qoder-cn') {
    const resolvedBin = path.join(resolveQoderCnConfigDir(env, platform), 'bin');
    dirs.push(resolvedBin);
    const defaultBin = path.join(home, provider.defaultConfigDirName, 'bin');
    if (path.resolve(defaultBin) !== path.resolve(resolvedBin)) dirs.push(defaultBin);
    if (platform === 'win32') {
      const appData = env.APPDATA;
      if (appData) dirs.push(path.join(appData, provider.defaultConfigDirName, 'bin'));
    }
    return dirs;
  }
  dirs.push(path.join(home, provider.defaultConfigDirName, 'bin'));
  if (platform === 'win32') {
    const appData = env.APPDATA;
    if (appData) dirs.push(path.join(appData, provider.defaultConfigDirName, 'bin'));
  }
  return dirs;
}

function parseVersion(stdout: string): string | null {
  const match = SEMVER_PATTERN.exec(stdout);
  return match?.[1] ?? null;
}

export function parseStatusJson(stdout: string): { loggedIn: boolean | null } {
  try {
    const parsed = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return { loggedIn: null };
    return { loggedIn: typeof parsed.logged_in === 'boolean' ? parsed.logged_in : null };
  } catch {
    return { loggedIn: null };
  }
}

export function launcherSpawnEnv(launcher: ExternalAgentLauncher): Record<string, string> {
  if (launcher.kind === 'node' && path.resolve(launcher.command) === path.resolve(process.execPath)) {
    return { ELECTRON_RUN_AS_NODE: '1' };
  }
  return {};
}

export function externalAgentProbeEnv(
  providerId: ExternalAgentProviderId,
  launcher: ExternalAgentLauncher
): Record<string, string> {
  return {
    ...launcherSpawnEnv(launcher),
    ...externalAgentProviderEnv(providerId)
  };
}

export interface QoderCnStatusProbeOptions {
  launcher: ExternalAgentLauncher;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  cwd?: string;
  runCommand?: CommandRunner;
  timeoutMs?: number;
}

export async function probeQoderCnLoginStatus(
  options: QoderCnStatusProbeOptions
): Promise<boolean | null> {
  if (options.launcher.kind === 'unsupported') return null;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runner = options.runCommand ?? runCommandProbe;
  const probeCwd = ensureProbeCwd(
    options.cwd?.trim()
      ? path.resolve(options.cwd.trim())
      : resolveExternalAgentProbeCwd(env, platform)
  );
  if (!probeCwd) return null;
  const result = await runner(
    options.launcher.command,
    [...options.launcher.args, 'status', '-o', 'json'],
    {
      timeoutMs: options.timeoutMs ?? QODERCN_STATUS_TIMEOUT_MS,
      maxBytes: STATUS_OUTPUT_CAP,
      env: launcherSpawnEnv(options.launcher),
      baseEnv: env,
      cwd: probeCwd
    }
  );
  if (result.exitCode !== 0 || result.timedOut) return null;
  return parseStatusJson(result.stdout).loggedIn;
}

export interface DoubaoStatusProbeOptions {
  launcher: ExternalAgentLauncher;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  cwd?: string;
  runCommand?: CommandRunner;
  timeoutMs?: number;
}

export async function probeDoubaoLoginStatus(
  options: DoubaoStatusProbeOptions
): Promise<boolean | null> {
  if (options.launcher.kind === 'unsupported') return null;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runner = options.runCommand ?? runCommandProbe;
  const probeCwd = ensureProbeCwd(
    options.cwd?.trim()
      ? path.resolve(options.cwd.trim())
      : resolveExternalAgentProbeCwd(env, platform)
  );
  if (!probeCwd) return null;
  const result = await runner(
    options.launcher.command,
    [...options.launcher.args, 'auth', 'status'],
    {
      timeoutMs: options.timeoutMs ?? DETECT_TIMEOUT_MS,
      maxBytes: STATUS_OUTPUT_CAP,
      env: externalAgentProbeEnv('doubao', options.launcher),
      baseEnv: env,
      cwd: probeCwd
    }
  );
  if (result.timedOut) return null;
  if (result.exitCode === 0) return true;
  if (result.exitCode === 4) return false;
  return null;
}

export async function logoutDoubaoAccount(
  options: DoubaoStatusProbeOptions
): Promise<boolean> {
  if (options.launcher.kind === 'unsupported') return false;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const runner = options.runCommand ?? runCommandProbe;
  const probeCwd = ensureProbeCwd(
    options.cwd?.trim()
      ? path.resolve(options.cwd.trim())
      : resolveExternalAgentProbeCwd(env, platform)
  );
  if (!probeCwd) return false;
  const result = await runner(
    options.launcher.command,
    [...options.launcher.args, 'logout'],
    {
      timeoutMs: options.timeoutMs ?? 5000,
      maxBytes: STATUS_OUTPUT_CAP,
      env: externalAgentProbeEnv('doubao', options.launcher),
      baseEnv: env,
      cwd: probeCwd
    }
  );
  return !result.timedOut && result.exitCode === 0;
}

export interface ExternalAgentStatusProbeOptions {
  providerId: ExternalAgentProviderId;
  launcher: ExternalAgentLauncher;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  cwd?: string;
  /** Command probes only; WorkBuddy launches its bundled ACP auth server over stdio instead. */
  runCommand?: CommandRunner;
  timeoutMs?: number;
}

export async function probeExternalAgentLoginStatus(
  options: ExternalAgentStatusProbeOptions
): Promise<boolean | null> {
  if (options.launcher.kind === 'unsupported') return null;
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (options.providerId === 'qoder-cn') {
    return probeQoderCnLoginStatus({
      launcher: options.launcher,
      env,
      platform,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.runCommand ? { runCommand: options.runCommand } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    });
  }
  if (options.providerId === 'doubao') {
    return probeDoubaoLoginStatus({
      launcher: options.launcher,
      env,
      platform,
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.runCommand ? { runCommand: options.runCommand } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    });
  }
  if (options.providerId === 'workbuddy') {
    const probeCwd = ensureProbeCwd(
      options.cwd?.trim()
        ? path.resolve(options.cwd.trim())
        : resolveExternalAgentProbeCwd(env, platform)
    );
    if (!probeCwd) return null;
    return probeWorkBuddyLoginStatus({
      launcher: options.launcher,
      env,
      platform,
      cwd: probeCwd,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    });
  }
  return null;
}

export interface DetectExternalAgentOptions {
  providerId: ExternalAgentProviderId;
  configuredPath?: string | null;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  now?: () => Date;
  runCommand?: CommandRunner;
  disableStatusProbe?: boolean;
  cwd?: string;
}

export async function detectExternalAgent(
  options: DetectExternalAgentOptions
): Promise<ExternalAgentDetection> {
  const provider = getExternalAgentProvider(options.providerId);
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const now = options.now ?? (() => new Date());
  const runner = options.runCommand ?? runCommandProbe;
  const probeCwd = ensureProbeCwd(
    options.cwd?.trim()
      ? path.resolve(options.cwd.trim())
      : resolveExternalAgentProbeCwd(env, platform)
  );
  const detectedAt = now().toISOString();
  if (!probeCwd) {
    return {
      status: 'unsupported',
      executablePath: null,
      launcher: null,
      version: null,
      installChannel: 'unknown',
      loggedIn: null,
      lastError: '探测工作目录不可用，已跳过检测',
      detectedAt
    };
  }

  let launcher: ExternalAgentLauncher | null = null;
  let lastError: string | null = null;
  let executablePath: string | null = null;
  let unsupported = false;
  let nativeRejectedReason: string | null = null;

  const configured = options.configuredPath?.trim();
  if (configured) {
    const inspected = inspectManualOrEnvFile(provider, configured, env, platform);
    if (inspected.launcher) {
      launcher = inspected.launcher;
      executablePath = configured;
    } else {
      lastError = inspected.reason ?? '手动指定的启动路径不可用';
      const isUnsupported = inspected.reason?.includes('拒绝') || inspected.reason?.includes('不受支持');
      unsupported = isUnsupported === true;
    }
  }

  if (!launcher && !configured) {
    const envBin = env[provider.envBinVar]?.trim();
    if (envBin) {
      const inspected = inspectManualOrEnvFile(provider, envBin, env, platform);
      if (inspected.launcher) {
        launcher = inspected.launcher;
        executablePath = envBin;
      } else {
        lastError = `${provider.envBinVar} 无效：${inspected.reason ?? '不可用'}`;
      }
    }
  }

  if (!launcher && !configured) {
    const nativeNames = platform === 'win32'
      ? provider.nativeBinaryNames.map((name) => `${name}.exe`)
      : provider.nativeBinaryNames;
    const nativeSearchDirs = homeConfigBinDirs(provider, env, platform);
    const pathValue = env.PATH ?? env.Path ?? '';
    for (const rawDir of pathValue.split(path.delimiter)) {
      const dir = rawDir.trim().replace(/^"|"$/g, '');
      if (dir !== '') nativeSearchDirs.push(dir);
    }
    for (const dir of nativeSearchDirs) {
      let found = false;
      for (const name of nativeNames) {
        const candidate = path.join(dir, name);
        if (!isExecutableFile(candidate)) continue;
        const real = safeRealpath(candidate) ?? candidate;
        if (platform !== 'win32') {
          const help = await runner(real, ['--help'], {
            timeoutMs: DETECT_TIMEOUT_MS,
            maxBytes: VERSION_OUTPUT_CAP,
            env: {},
            baseEnv: env,
            cwd: probeCwd
          });
          const helpOutput = `${help.stdout}\n${help.stderr}`;
          if (help.exitCode !== 0 || help.timedOut || !provider.versionHelpPattern.test(helpOutput)) {
            nativeRejectedReason = `候选可执行文件未通过 --help 校验：${path.basename(candidate)}`;
            unsupported = true;
            continue;
          }
        }
        launcher = { kind: 'native', command: real, args: [], installChannel: 'native' };
        executablePath = real;
        found = true;
        break;
      }
      if (found) break;
    }
  }

  if (!launcher && !configured) {
    const shimNames =
      platform === 'win32'
        ? provider.npmShimNames.flatMap((name) => [`${name}.cmd`, `${name}.ps1`])
        : [...provider.npmShimNames];
    const candidates = findOnPath(shimNames, env, platform).filter(
      (candidate) => !candidate.toLowerCase().endsWith('.ps1')
    );
    let firstReason: string | null = null;
    for (const candidate of candidates) {
      const inspected = inspectNpmShim(provider, candidate, env, platform, 'npm');
      if (inspected.launcher) {
        launcher = inspected.launcher;
        executablePath = candidate;
        break;
      }
      if (!firstReason) firstReason = inspected.reason;
    }
    if (!launcher && candidates.length > 0) {
      lastError = nativeRejectedReason ?? firstReason ?? '检测到不受支持的启动脚本';
      unsupported = true;
    }
  }

  if (!launcher) {
    return {
      status: unsupported ? 'unsupported' : 'not_installed',
      executablePath: null,
      launcher: null,
      version: null,
      installChannel: configured ? 'manual' : 'unknown',
      loggedIn: null,
      lastError: lastError ?? nativeRejectedReason,
      detectedAt
    };
  }

  const probeEnv = externalAgentProbeEnv(provider.id, launcher);
  const versionTimeoutMs =
    provider.id === 'qoder-cn' ? QODERCN_VERSION_TIMEOUT_MS : DETECT_TIMEOUT_MS;
  const versionResult = await runner(launcher.command, [...launcher.args, '--version'], {
    timeoutMs: versionTimeoutMs,
    maxBytes: VERSION_OUTPUT_CAP,
    env: probeEnv,
    baseEnv: env,
    cwd: probeCwd
  });
  const version =
    versionResult.exitCode === 0 && !versionResult.timedOut
      ? parseVersion(`${versionResult.stdout}\n${versionResult.stderr}`)
      : null;

  let loggedIn: boolean | null = null;
  if (!options.disableStatusProbe && versionResult.exitCode === 0) {
    loggedIn = await probeExternalAgentLoginStatus({
      providerId: provider.id,
      launcher,
      env,
      platform,
      cwd: probeCwd,
      runCommand: runner
    });
  }

  const status: ExternalAgentStatus =
    loggedIn === true ? 'ready' : loggedIn === false ? 'needs_login' : 'installed';
  return {
    status,
    executablePath,
    launcher,
    version,
    installChannel: launcher.installChannel,
    loggedIn,
    lastError: version === null && versionResult.exitCode !== 0 ? '无法读取 CLI 版本' : null,
    detectedAt
  };
}
