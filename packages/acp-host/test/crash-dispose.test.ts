import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAcpAgent } from '../src/index.js';
import {
  startTestHost,
  waitForExitEvent,
  waitForPidDeath,
  waitForUpdate,
  type TestHostContext,
  type TestHostOptions
} from './helpers/harness.js';

const contexts: TestHostContext[] = [];

async function start(options: TestHostOptions = {}): Promise<TestHostContext> {
  const context = await startTestHost(options);
  contexts.push(context);
  return context;
}

afterEach(async () => {
  while (contexts.length > 0) {
    const context = contexts.pop();
    if (context) await context.cleanup();
  }
});

describe('agent crash handling', () => {
  it('rejects an in-flight prompt with agent_crashed and emits onExit', async () => {
    const { host, sessionId } = await start();
    const exitPromise = waitForExitEvent(host);
    const updatePromise = waitForUpdate(
      host,
      (update) => update.kind === 'agent_message_chunk' && update.text === 'about-to-crash'
    );

    const promptPromise = host.prompt({ sessionId, text: 'crash' });
    const rejection = expect(promptPromise).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'agent_crashed'
    });

    await updatePromise;
    await rejection;

    const exitEvent = await exitPromise;
    expect(exitEvent).toMatchObject({
      code: 7,
      signal: null,
      expected: false,
      reason: 'unexpected_exit'
    });

    // Further requests fail fast with the crash reason.
    await expect(host.prompt({ sessionId, text: 'echo:after-crash' })).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'agent_crashed'
    });

    await expect(host.dispose()).resolves.toBeUndefined();
  });
});

describe('dispose', () => {
  it('is idempotent, rejects pending requests with disposed, and kills the child process', async () => {
    const { host, sessionId } = await start();
    const pid = host.pid;
    expect(typeof pid).toBe('number');
    if (pid === undefined) throw new Error('missing child pid');

    const exitPromise = waitForExitEvent(host);
    const promptPromise = host.prompt({ sessionId, text: 'cancel' });
    const rejection = expect(promptPromise).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'disposed'
    });

    await waitForUpdate(
      host,
      (update) => update.kind === 'agent_message_chunk' && update.text === 'working'
    );

    const first = host.dispose();
    const second = host.dispose();
    expect(second).toBe(first);
    await first;
    await rejection;

    const exitEvent = await exitPromise;
    expect(exitEvent.expected).toBe(true);
    expect(exitEvent.reason).toBe('disposed');
    expect(exitEvent.signal).toBeNull();
    expect(exitEvent.code === null || exitEvent.code === 0).toBe(true);
    expect(await waitForPidDeath(pid, 5000)).toBe(true);

    await expect(host.prompt({ sessionId, text: 'echo:after-dispose' })).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'disposed'
    });
  });
});

describe('spawn failures', () => {
  it('rejects with spawn_failed for missing executables and empty commands', async () => {
    const missing = path.join(
      os.tmpdir(),
      `cotast-missing-agent-${Date.now()}-${Math.random().toString(16).slice(2)}.exe`
    );
    await expect(spawnAcpAgent({ command: missing, cwd: os.tmpdir() })).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'spawn_failed'
    });
    await expect(
      spawnAcpAgent({ command: '   ', cwd: os.tmpdir() })
    ).rejects.toMatchObject({ name: 'AcpHostError', code: 'spawn_failed' });
  });
});
