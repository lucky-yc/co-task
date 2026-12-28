import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  isSensitiveEnvName,
  spawnAcpAgent,
  type AcpHostSession
} from '@cotask/acp-host';
import type { ExternalAgentLauncher } from './qodercn-detector';
import { externalAgentProviderEnv } from './registry';
import {
  deleteWorkBuddyCredentialFiles,
  probeWorkBuddyFileLoginStatus,
  resolveWorkBuddyCredentialPaths
} from './workbuddy-credentials';

const WORKBUDDY_PACKAGE_NAME = '@tencent-ai/codebuddy-code';
const PACKAGE_JSON_CAP = 64 * 1024;
const DEFAULT_AUTH_TIMEOUT_MS = 5000;

export interface WorkBuddyAuthServerSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface WorkBuddyAuthProbeOptions {
  launcher: ExternalAgentLauncher;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  cwd?: string;
  timeoutMs?: number;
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

function isWorkBuddyPackageFile(filePath: string): string | null {
  const realFile = safeRealpath(filePath);
  if (!realFile) return null;
  const root = readPackageRootForEntry(realFile);
  if (!root) return null;
  const realRoot = safeRealpath(root);
  if (!realRoot || !isInside(realRoot, realFile)) return null;
  const packageJsonPath = path.join(realRoot, 'package.json');
  try {
    const stat = statSync(packageJsonPath);
    if (!stat.isFile() || stat.size > PACKAGE_JSON_CAP) return null;
    const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { name?: unknown };
    if (parsed.name !== WORKBUDDY_PACKAGE_NAME) return null;
    return realRoot;
  } catch {
    return null;
  }
}

function resolveWorkBuddyPackageRoot(launcher: ExternalAgentLauncher): string | null {
  if (launcher.kind === 'node') {
    const entry = launcher.entryPath ?? launcher.args[0];
    return entry ? isWorkBuddyPackageFile(entry) : null;
  }
  if (launcher.kind === 'native') {
    return isWorkBuddyPackageFile(launcher.command);
  }
  return null;
}

function resolveNodeCommand(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const pathValue = env.PATH ?? env.Path ?? '';
  const names = platform === 'win32' ? ['node.exe', 'node'] : ['node'];
  for (const rawDir of pathValue.split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (dir === '') continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      const real = safeRealpath(candidate);
      if (!real) continue;
      try {
        if (statSync(real).isFile()) return candidate;
      } catch {
        // Continue searching PATH.
      }
    }
  }
  return process.execPath;
}

function buildHostEnv(
  baseEnv: NodeJS.ProcessEnv | undefined,
  extra: Record<string, string>
): Record<string, string> {
  const source = baseEnv ?? process.env;
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (typeof value !== 'string') continue;
    if (isSensitiveEnvName(name)) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(extra)) {
    env[name] = value;
  }
  return env;
}

export function resolveWorkBuddyAuthServerSpecs(
  launcher: ExternalAgentLauncher,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): WorkBuddyAuthServerSpec[] {
  const packageRoot = resolveWorkBuddyPackageRoot(launcher);
  if (!packageRoot) return [];
  const nodeCommand =
    launcher.kind === 'node' ? launcher.command : resolveNodeCommand(env, platform);
  const baseEnv: Record<string, string> = { ...externalAgentProviderEnv('workbuddy') };
  if (path.resolve(nodeCommand) === path.resolve(process.execPath)) {
    baseEnv['ELECTRON_RUN_AS_NODE'] = '1';
  }
  const specs: WorkBuddyAuthServerSpec[] = [];
  const harnessCandidate = path.join(
    packageRoot,
    'harness',
    'bin',
    'agent-harness-node.mjs'
  );
  const realHarness = safeRealpath(harnessCandidate);
  if (realHarness && isInside(packageRoot, realHarness)) {
    try {
      if (statSync(realHarness).isFile()) {
        specs.push({
          command: nodeCommand,
          args: [realHarness, '--acp-version', 'v1'],
          env: baseEnv
        });
      }
    } catch {
      // Fall through to the package launcher wrapper.
    }
  }
  const wrapperCandidate = path.join(packageRoot, 'bin', 'codebuddy-acp-server');
  const realWrapper = safeRealpath(wrapperCandidate);
  if (realWrapper && isInside(packageRoot, realWrapper)) {
    try {
      if (statSync(realWrapper).isFile()) {
        specs.push({
          command: nodeCommand,
          args: [realWrapper],
          env: baseEnv
        });
      }
    } catch {
      // No supported auth server entry.
    }
  }
  return specs;
}

export function resolveWorkBuddyAuthServerSpec(
  launcher: ExternalAgentLauncher,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): WorkBuddyAuthServerSpec | null {
  return resolveWorkBuddyAuthServerSpecs(launcher, env, platform)[0] ?? null;
}

function ensureCwd(cwd: string): string | null {
  try {
    mkdirSync(cwd, { recursive: true });
    return statSync(cwd).isDirectory() ? cwd : null;
  } catch {
    return null;
  }
}

function resolveAuthCwd(options: WorkBuddyAuthProbeOptions): string | null {
  const explicit = options.cwd?.trim();
  const base = explicit
    ? path.resolve(explicit)
    : path.join(process.env.TEMP || process.env.TMP || process.cwd(), 'cotask-workbuddy-auth');
  return ensureCwd(base);
}

async function spawnWorkBuddyAuthHost(
  options: WorkBuddyAuthProbeOptions,
  spec: WorkBuddyAuthServerSpec
): Promise<AcpHostSession> {
  const cwd = resolveAuthCwd(options);
  if (!cwd) throw new Error('WorkBuddy auth working directory unavailable');
  const timeoutMs = options.timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  const capabilities = {
    elicitation: { form: {}, url: {} }
  } as unknown as Parameters<typeof spawnAcpAgent>[0]['clientCapabilities'];
  return spawnAcpAgent({
    command: spec.command,
    args: spec.args,
    cwd,
    workspaceRoot: cwd,
    env: buildHostEnv(options.env, spec.env),
    clientCapabilities: capabilities,
    requestTimeoutMs: timeoutMs
  });
}

export async function probeWorkBuddyAcpLoginStatus(
  options: WorkBuddyAuthProbeOptions
): Promise<boolean | null> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const specs = resolveWorkBuddyAuthServerSpecs(options.launcher, env, platform);
  const timeoutMs = options.timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  for (const spec of specs) {
    let host: AcpHostSession | null = null;
    try {
      host = await spawnWorkBuddyAuthHost(options, spec);
      await host.initialize({ timeoutMs });
      const status = await host.authStatus({ timeoutMs });
      if (status.state === 'authenticated' || status.state === 'not_required') return true;
      if (status.state === 'unauthenticated') return false;
    } catch {
      // Try the next bundled auth server (wrapper) before falling back to files.
    } finally {
      if (host) await host.dispose().catch(() => undefined);
    }
  }
  return null;
}

export async function probeWorkBuddyLoginStatus(
  options: WorkBuddyAuthProbeOptions
): Promise<boolean | null> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const acp = await probeWorkBuddyAcpLoginStatus(options);
  if (acp !== null) return acp;
  return probeWorkBuddyFileLoginStatus(resolveWorkBuddyCredentialPaths(env, platform));
}

export async function logoutWorkBuddyAccount(
  options: WorkBuddyAuthProbeOptions
): Promise<'acp' | 'files'> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const specs = resolveWorkBuddyAuthServerSpecs(options.launcher, env, platform);
  const timeoutMs = options.timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  for (const spec of specs) {
    let host: AcpHostSession | null = null;
    try {
      host = await spawnWorkBuddyAuthHost(options, spec);
      await host.initialize({ timeoutMs });
      await host.logout({ timeoutMs });
      return 'acp';
    } catch {
      // Try the next bundled auth server before falling back to files.
    } finally {
      if (host) await host.dispose().catch(() => undefined);
    }
  }
  deleteWorkBuddyCredentialFiles(resolveWorkBuddyCredentialPaths(env, platform));
  return 'files';
}
