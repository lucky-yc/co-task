import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PathGuard, type AcpNormalizedUpdate } from '../src/index.js';
import { AcpTerminalManager } from '../src/terminal-manager.js';
import {
  collectUpdates,
  lastAgentChunkJson,
  startTestHost,
  waitForPidDeath,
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

interface TerminalScenarioSummary {
  started: boolean;
  killOk: boolean;
  exitCode: number | null;
  exitSignal: string | null;
  hasExitStatusAfterKill: boolean;
  releaseOk: boolean;
  cwdEscapeErrorDataCode: string | null;
}

function lastAgentSummary(updates: readonly AcpNormalizedUpdate[]): TerminalScenarioSummary {
  return lastAgentChunkJson<TerminalScenarioSummary>(updates);
}

describe('terminal lifecycle through the agent', () => {
  it('runs a long-lived terminal, kills its process tree, releases it, and rejects escaped cwd', async () => {
    const { host, sessionId, workspaceRoot } = await start();
    const updates = collectUpdates(host);

    const result = await host.prompt({ sessionId, text: 'terminal' });

    expect(result.stopReason).toBe('end_turn');
    const summary = lastAgentSummary(updates);
    expect(summary).toMatchObject({
      started: true,
      killOk: true,
      hasExitStatusAfterKill: true,
      releaseOk: true,
      cwdEscapeErrorDataCode: 'terminal_failed'
    });

    const pidText = await readFile(path.join(workspaceRoot, 'terminal-child.pid'), 'utf8');
    const pid = Number(pidText.trim());
    expect(Number.isInteger(pid)).toBe(true);
    expect(pid).toBeGreaterThan(0);
    expect(await waitForPidDeath(pid, 5000)).toBe(true);
  });
});

describe('AcpTerminalManager', () => {
  it('bounds output to a tail buffer and enforces session/terminal ownership', async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'cotask-acp-term-'));
    const manager = new AcpTerminalManager({ pathGuard: new PathGuard({ workspaceRoot }) });
    try {
      const created = await manager.create({
        sessionId: 'session-a',
        command: process.execPath,
        args: [
          '-e',
          'process.stdout.write("a".repeat(30)); process.stdout.write("b".repeat(30)); process.stdout.write("c".repeat(30));'
        ],
        outputByteLimit: 64
      });

      const exit = await manager.waitForExit({
        sessionId: 'session-a',
        terminalId: created.terminalId
      });
      expect(exit.exitCode).toBe(0);

      const output = await manager.output({
        sessionId: 'session-a',
        terminalId: created.terminalId
      });
      expect(output.truncated).toBe(true);
      expect(output.output).toBe(`${'a'.repeat(4)}${'b'.repeat(30)}${'c'.repeat(30)}`);
      expect(output.exitStatus?.exitCode).toBe(0);

      await expect(
        manager.output({ sessionId: 'session-b', terminalId: created.terminalId })
      ).rejects.toMatchObject({ code: 'terminal_failed' });

      await manager.release({ sessionId: 'session-a', terminalId: created.terminalId });
      await expect(
        manager.output({ sessionId: 'session-a', terminalId: created.terminalId })
      ).rejects.toMatchObject({ code: 'terminal_failed' });
    } finally {
      await manager.releaseAll();
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('sanitizes secret-looking environment variables and applies explicit env', async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'cotask-acp-term-'));
    const previousToken = process.env.COTASK_TEST_TOKEN;
    const previousPlain = process.env.MY_PLAIN_VAR;
    process.env.COTASK_TEST_TOKEN = 'super-secret';
    process.env.MY_PLAIN_VAR = 'visible';
    const manager = new AcpTerminalManager({ pathGuard: new PathGuard({ workspaceRoot }) });
    try {
      const script =
        'console.log(JSON.stringify({' +
        'token: process.env.COTASK_TEST_TOKEN ?? null,' +
        'plain: process.env.MY_PLAIN_VAR ?? null,' +
        'extra: process.env.EXTRA_VAR ?? null' +
        '}))';
      const created = await manager.create({
        sessionId: 'session-env',
        command: process.execPath,
        args: ['-e', script],
        env: [{ name: 'EXTRA_VAR', value: 'extra' }]
      });
      const exit = await manager.waitForExit({
        sessionId: 'session-env',
        terminalId: created.terminalId
      });
      expect(exit.exitCode).toBe(0);
      const output = await manager.output({
        sessionId: 'session-env',
        terminalId: created.terminalId
      });
      const parsed = JSON.parse(output.output.trim()) as {
        token: string | null;
        plain: string | null;
        extra: string | null;
      };
      expect(parsed).toEqual({ token: null, plain: 'visible', extra: 'extra' });
      await manager.release({ sessionId: 'session-env', terminalId: created.terminalId });
    } finally {
      await manager.releaseAll();
      if (previousToken === undefined) delete process.env.COTASK_TEST_TOKEN;
      else process.env.COTASK_TEST_TOKEN = previousToken;
      if (previousPlain === undefined) delete process.env.MY_PLAIN_VAR;
      else process.env.MY_PLAIN_VAR = previousPlain;
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  });
});
