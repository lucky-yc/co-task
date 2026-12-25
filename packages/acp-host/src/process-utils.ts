import { spawn, type ChildProcess } from 'node:child_process';

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/**
 * Resolves `true` once the child has exited, or `false` after `timeoutMs`.
 */
export function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (hasExited(child)) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    function finish(exited: boolean): void {
      if (settled) return;
      settled = true;
      child.removeListener('exit', onExit);
      resolve(exited);
    }
    const onExit = (): void => finish(true);
    child.once('exit', onExit);
    const timer = setTimeout(() => finish(hasExited(child)), timeoutMs);
    timer.unref();
  });
}

/**
 * Kills a process tree on Windows using `taskkill /pid <pid> /T /F`.
 * Resolves when taskkill closes (or after a bounded timeout); never rejects.
 */
export function taskkillTree(pid: number): Promise<void> {
  if (process.platform !== 'win32') return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    let killer: ChildProcess;
    try {
      killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      });
    } catch {
      finish();
      return;
    }
    killer.once('error', finish);
    killer.once('close', finish);
    const timer = setTimeout(finish, 3000);
    timer.unref();
  });
}

const SENSITIVE_ENV_PATTERN =
  /(?:token|secret|password|passwd|passphrase|credential|api[_-]?key|access[_-]?key|private[_-]?key|^COTAST_)/i;

export function isSensitiveEnvName(name: string): boolean {
  return SENSITIVE_ENV_PATTERN.test(name);
}

export interface KillProcessTreeDeps {
  platform?: NodeJS.Platform;
  kill?: (pid: number, signal: NodeJS.Signals | number) => void;
  taskkill?: (pid: number) => Promise<void>;
  graceMs?: number;
  killWaitMs?: number;
}

/**
 * Terminates an Agent child together with its descendants. On Windows this uses
 * `taskkill /T /F`; on POSIX the child is spawned as a process-group leader
 * (`detached: true`) and the whole group receives SIGTERM, then SIGKILL.
 */
export async function killProcessTree(
  pid: number,
  child: ChildProcess,
  deps: KillProcessTreeDeps = {}
): Promise<void> {
  const platform = deps.platform ?? process.platform;
  const graceMs = deps.graceMs ?? 1500;
  const killWaitMs = deps.killWaitMs ?? 1500;
  const killDirect = (signal: NodeJS.Signals): void => {
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  };

  if (platform === 'win32') {
    await (deps.taskkill ?? taskkillTree)(pid);
    if (!(await waitForChildExit(child, deps.graceMs ?? 1000))) {
      killDirect('SIGKILL');
      await waitForChildExit(child, deps.killWaitMs ?? 1000);
    }
    return;
  }

  const kill = deps.kill ?? ((targetPid: number, signal: NodeJS.Signals | number) => process.kill(targetPid, signal));
  const signalTree = (signal: NodeJS.Signals): void => {
    try {
      kill(-pid, signal);
    } catch {
      killDirect(signal);
    }
  };
  signalTree('SIGTERM');
  if (!(await waitForChildExit(child, graceMs))) {
    signalTree('SIGKILL');
    await waitForChildExit(child, killWaitMs);
  }
}

/**
 * Builds the environment for an Agent-spawned terminal command: starts from the
 * host environment, strips secret-looking variables, then applies the Agent's
 * explicit request env entries. HOME/USERPROFILE are never rewritten.
 */
export function buildSanitizedEnv(
  extra?: ReadonlyArray<{ name: string; value: string }> | null
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') continue;
    if (isSensitiveEnvName(key)) continue;
    env[key] = value;
  }
  if (extra) {
    for (const item of extra) {
      if (typeof item?.name === 'string' && typeof item.value === 'string') {
        env[item.name] = item.value;
      }
    }
  }
  return env;
}
