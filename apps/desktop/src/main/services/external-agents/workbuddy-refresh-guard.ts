import { statSync } from 'node:fs';
import type { ExternalAgentProviderId } from '@cotask/core';
import { spawnAcpAgent, type AcpHostSession } from '@cotask/acp-host';
import { resolveWorkBuddyCredentialPaths } from './workbuddy-credentials';

const AUTH_REFRESH_COOLDOWN_MS = 30_000;
const REFRESH_SETTLE_TIMEOUT_MS = 5_000;
const SETTLE_POLL_INTERVAL_MS = 100;

const refreshTailByProvider = new Map<string, Promise<void>>();

function statMtimeMs(file: string): number | null {
  try {
    const stat = statSync(file);
    return stat.isFile() ? stat.mtimeMs : null;
  } catch {
    return null;
  }
}

function waitForMtimeChange(
  file: string,
  before: number | null,
  timeoutMs: number
): Promise<void> {
  if (before === null) return Promise.resolve();
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const check = (): void => {
      const current = statMtimeMs(file);
      if (current === null || current !== before || Date.now() >= deadline) {
        resolve();
        return;
      }
      const timer = setTimeout(check, SETTLE_POLL_INTERVAL_MS);
      timer.unref?.();
    };
    check();
  });
}

function targetsCodeBuddyCli(options: Parameters<typeof spawnAcpAgent>[0]): boolean {
  const haystack = [options.command, ...(options.args ?? [])].join(' ');
  return /codebuddy/i.test(haystack);
}

/**
 * WorkBuddy/CodeBuddy CLI refreshes its login session right after process
 * startup and writes the rotated tokens back to the shared auth file. Running
 * several CLI processes at once (or killing one while that refresh is in
 * flight) loses the rotated refresh token and makes later requests fail with
 * "Authentication required". Serialize CLI startup per provider and defer
 * disposal until the startup refresh has settled.
 */
export async function spawnProviderAcpAgent(
  providerId: ExternalAgentProviderId | null,
  options: Parameters<typeof spawnAcpAgent>[0]
): Promise<AcpHostSession> {
  if (providerId !== 'workbuddy' || !targetsCodeBuddyCli(options)) {
    return spawnAcpAgent(options);
  }
  const previous = refreshTailByProvider.get(providerId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  refreshTailByProvider.set(providerId, tail);
  await previous.catch(() => undefined);

  const env = { ...process.env, ...(options.env ?? {}) } as NodeJS.ProcessEnv;
  const authFile = resolveWorkBuddyCredentialPaths(env, process.platform).authFile;
  const mtimeBefore = statMtimeMs(authFile);

  let host: AcpHostSession;
  try {
    host = await spawnAcpAgent(options);
  } catch (error) {
    release();
    if (refreshTailByProvider.get(providerId) === tail) {
      refreshTailByProvider.delete(providerId);
    }
    throw error;
  }

  const refreshExpected =
    mtimeBefore !== null && Date.now() - mtimeBefore >= AUTH_REFRESH_COOLDOWN_MS - 1000;
  const settled = refreshExpected
    ? waitForMtimeChange(authFile, mtimeBefore, REFRESH_SETTLE_TIMEOUT_MS)
    : Promise.resolve();
  void settled.finally(() => {
    release();
    if (refreshTailByProvider.get(providerId) === tail) {
      refreshTailByProvider.delete(providerId);
    }
  });

  const originalDispose = host.dispose.bind(host);
  let disposePromise: Promise<void> | null = null;
  host.dispose = (): Promise<void> => {
    if (!disposePromise) {
      disposePromise = settled
        .catch(() => undefined)
        .then(() => originalDispose());
    }
    return disposePromise;
  };
  return host;
}
