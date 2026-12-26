import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  spawnAcpAgent,
  type AcpAgentExitEvent,
  type AcpHostSession,
  type AcpNormalizedUpdate,
  type SpawnAcpAgentOptions
} from '../../src/index.js';

export const FAKE_AGENT_PATH = fileURLToPath(new URL('./fake-agent.mjs', import.meta.url));

export interface TestHostOptions
  extends Partial<Omit<SpawnAcpAgentOptions, 'command' | 'cwd' | 'args'>> {
  /** Whether the helper should call `initialize()`. Defaults to true. */
  initialize?: boolean;
  /** Whether the helper should create a session after initialize. Defaults to true. */
  createSession?: boolean;
}

export interface TestHostContext {
  host: AcpHostSession;
  sessionId: string;
  workspaceRoot: string;
  cleanup(): Promise<void>;
}

export async function startTestHost(options: TestHostOptions = {}): Promise<TestHostContext> {
  const { initialize = true, createSession = true, ...overrides } = options;
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'cotask-acp-host-'));
  const host = await spawnAcpAgent({
    command: process.execPath,
    args: [FAKE_AGENT_PATH],
    cwd: workspaceRoot,
    workspaceRoot,
    ...overrides
  });

  let sessionId = '';
  try {
    if (initialize) {
      await host.initialize();
      if (createSession) {
        const created = await host.newSession();
        sessionId = created.sessionId;
      }
    }
  } catch (error) {
    await host.dispose().catch(() => undefined);
    await rm(workspaceRoot, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }

  let cleaned = false;
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    await host.dispose().catch(() => undefined);
    await rm(workspaceRoot, { recursive: true, force: true }).catch(() => undefined);
  };

  return { host, sessionId, workspaceRoot, cleanup };
}

export function waitForUpdate(
  host: AcpHostSession,
  predicate: (update: AcpNormalizedUpdate) => boolean,
  timeoutMs = 5000
): Promise<AcpNormalizedUpdate> {
  return new Promise<AcpNormalizedUpdate>((resolve, reject) => {
    let unsubscribe: () => void = () => undefined;
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out waiting for ACP update'));
    }, timeoutMs);
    timer.unref();
    unsubscribe = host.onUpdate((update) => {
      if (!predicate(update)) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(update);
    });
  });
}

export function waitForExitEvent(host: AcpHostSession, timeoutMs = 5000): Promise<AcpAgentExitEvent> {
  return new Promise<AcpAgentExitEvent>((resolve, reject) => {
    let unsubscribe: () => void = () => undefined;
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out waiting for ACP agent exit'));
    }, timeoutMs);
    timer.unref();
    unsubscribe = host.onExit((event) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(event);
    });
  });
}

export function collectUpdates(host: AcpHostSession): AcpNormalizedUpdate[] {
  const updates: AcpNormalizedUpdate[] = [];
  host.onUpdate((update) => updates.push(update));
  return updates;
}

export function lastAgentChunkText(updates: readonly AcpNormalizedUpdate[]): string {
  for (let index = updates.length - 1; index >= 0; index -= 1) {
    const update = updates[index];
    if (update && update.kind === 'agent_message_chunk' && update.text !== null) {
      return update.text;
    }
  }
  throw new Error('No agent_message_chunk with text was received');
}

export function lastAgentChunkJson<T>(updates: readonly AcpNormalizedUpdate[]): T {
  return JSON.parse(lastAgentChunkText(updates)) as T;
}

export function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function waitForPidDeath(pid: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await delay(25);
  }
  return !isPidAlive(pid);
}
