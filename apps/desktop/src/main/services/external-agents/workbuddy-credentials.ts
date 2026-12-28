import { rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export interface WorkBuddyCredentialPaths {
  authFile: string;
  markerFile: string;
  originFile: string;
  authDir: string;
  baseDir: string;
}

const DEFAULT_AUTH_FILE_NAME = 'Tencent-Cloud.coding-copilot.info';
const AUTH_FILE_NAME_PATTERN = /^[A-Za-z0-9._-]+\.info$/;

function resolveHome(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    return env.USERPROFILE?.trim() || env.HOME?.trim() || homedir();
  }
  return env.HOME?.trim() || homedir();
}

function resolveBaseDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  const home = resolveHome(env, platform);
  if (platform === 'win32') {
    return path.join(home, 'AppData', 'Local', 'CodeBuddyExtension');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'CodeBuddyExtension');
  }
  return path.join(home, '.local', 'share', 'CodeBuddyExtension');
}

function resolveAuthFile(
  authDir: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string {
  const fallback = path.join(authDir, DEFAULT_AUTH_FILE_NAME);
  const raw = env['CODEBUDDY_AUTH_FILE_PATH']?.trim();
  if (!raw) return fallback;
  let candidate = raw;
  if (
    candidate.length >= 2 &&
    candidate.startsWith('"') &&
    candidate.endsWith('"')
  ) {
    candidate = candidate.slice(1, -1).trim();
  }
  if (!candidate || !path.isAbsolute(candidate)) return fallback;
  const normalized = path.normalize(candidate);
  const base = path.basename(normalized);
  if (!AUTH_FILE_NAME_PATTERN.test(base) || base.toLowerCase() === 'workbuddy-desktop.info') {
    return fallback;
  }
  const parent = path.dirname(normalized);
  const normalizedAuthDir = path.resolve(authDir);
  const parentMatches =
    platform === 'win32'
      ? path.resolve(parent).toLowerCase() === normalizedAuthDir.toLowerCase()
      : path.resolve(parent) === normalizedAuthDir;
  if (!parentMatches) return fallback;
  return normalized;
}

export function resolveWorkBuddyCredentialPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): WorkBuddyCredentialPaths {
  const baseDir = resolveBaseDir(env, platform);
  const authDir = path.join(baseDir, 'Data', 'Public', 'auth');
  const authFile = resolveAuthFile(authDir, env, platform);
  return {
    authFile,
    markerFile: `${authFile}.logged-out`,
    originFile: `${authFile}.logout-origin.json`,
    authDir,
    baseDir
  };
}

function pathState(target: string): 'file' | 'missing' | 'error' {
  try {
    const stat = statSync(target);
    return stat.isFile() ? 'file' : 'missing';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'error';
  }
}

export function probeWorkBuddyFileLoginStatus(paths: WorkBuddyCredentialPaths): boolean | null {
  const marker = pathState(paths.markerFile);
  if (marker === 'error') return null;
  if (marker === 'file') return false;
  const auth = pathState(paths.authFile);
  if (auth === 'error') return null;
  if (auth === 'missing') return false;
  return true;
}

export function deleteWorkBuddyCredentialFiles(paths: WorkBuddyCredentialPaths): void {
  for (const file of [paths.authFile, paths.markerFile, paths.originFile]) {
    rmSync(file, { force: true });
  }
}
