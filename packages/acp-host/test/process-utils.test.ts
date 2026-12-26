import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import {
  buildSanitizedEnv,
  isSensitiveEnvName,
  killProcessTree
} from '../src/process-utils.js';

function setExitState(child: ChildProcess, code: number | null): void {
  Object.defineProperty(child, 'exitCode', { value: code, configurable: true, writable: true });
}

function fakeChild(options: { exitCode?: number | null } = {}): ChildProcess & { killedSignals: Array<NodeJS.Signals | number> } {
  const emitter = new EventEmitter() as unknown as ChildProcess & { killedSignals: Array<NodeJS.Signals | number> };
  setExitState(emitter, options.exitCode ?? null);
  Object.defineProperty(emitter, 'signalCode', { value: null, configurable: true, writable: true });
  emitter.killedSignals = [];
  emitter.kill = ((signal?: NodeJS.Signals | number) => {
    if (signal !== undefined) emitter.killedSignals.push(signal);
    return true;
  }) as ChildProcess['kill'];
  return emitter;
}

describe('buildSanitizedEnv', () => {
  it('recognizes sensitive environment variable names', () => {
    expect(isSensitiveEnvName('GITHUB_TOKEN')).toBe(true);
    expect(isSensitiveEnvName('APP_SECRET')).toBe(true);
    expect(isSensitiveEnvName('MY_API_KEY')).toBe(true);
    expect(isSensitiveEnvName('COTASK_SESSION_TOKEN')).toBe(true);
    expect(isSensitiveEnvName('PATH')).toBe(false);
    expect(isSensitiveEnvName('USERPROFILE')).toBe(false);
  });

  it('strips sensitive host variables and applies explicit overrides', () => {
    process.env['COTASK_TEST_SANITIZE_TOKEN'] = 'host-secret';
    process.env['COTASK_TEST_SANITIZE_PLAIN'] = 'host-internal';
    process.env['SANITIZE_TEST_PLAIN'] = 'host-plain';
    try {
      const env = buildSanitizedEnv([{ name: 'ACP_TEST_VALUE', value: 'explicit' }]);
      expect(env['COTASK_TEST_SANITIZE_TOKEN']).toBeUndefined();
      expect(env['COTASK_TEST_SANITIZE_PLAIN']).toBeUndefined();
      expect(env['SANITIZE_TEST_PLAIN']).toBe('host-plain');
      expect(env['ACP_TEST_VALUE']).toBe('explicit');
    } finally {
      delete process.env['COTASK_TEST_SANITIZE_TOKEN'];
      delete process.env['COTASK_TEST_SANITIZE_PLAIN'];
      delete process.env['SANITIZE_TEST_PLAIN'];
    }
  });
});

describe('killProcessTree', () => {
  it('signals the whole POSIX process group and escalates to SIGKILL', async () => {
    const calls: Array<{ pid: number; signal: NodeJS.Signals | number }> = [];
    const child = fakeChild();
    await killProcessTree(4242, child, {
      platform: 'linux',
      graceMs: 10,
      killWaitMs: 10,
      kill: (pid, signal) => {
        calls.push({ pid, signal });
      }
    });
    expect(calls).toEqual([
      { pid: -4242, signal: 'SIGTERM' },
      { pid: -4242, signal: 'SIGKILL' }
    ]);
    expect(child.killedSignals).toEqual([]);
  });

  it('does not escalate when the child exits after SIGTERM', async () => {
    const calls: Array<{ pid: number; signal: NodeJS.Signals | number }> = [];
    const child = fakeChild();
    await killProcessTree(77, child, {
      platform: 'darwin',
      graceMs: 200,
      killWaitMs: 10,
      kill: (pid, signal) => {
        calls.push({ pid, signal });
        setExitState(child, 0);
        child.emit('exit', 0, null);
      }
    });
    expect(calls).toEqual([{ pid: -77, signal: 'SIGTERM' }]);
  });

  it('falls back to killing the child directly when the process group is unavailable', async () => {
    const child = fakeChild({ exitCode: 0 });
    await killProcessTree(99, child, {
      platform: 'linux',
      graceMs: 10,
      killWaitMs: 10,
      kill: () => {
        throw Object.assign(new Error('no such process group'), { code: 'ESRCH' });
      }
    });
    expect(child.killedSignals).toEqual(['SIGTERM']);
  });

  it('uses taskkill on Windows and only force-kills if the child survives', async () => {
    const taskkilled: number[] = [];
    const child = fakeChild();
    await killProcessTree(1234, child, {
      platform: 'win32',
      graceMs: 10,
      killWaitMs: 10,
      taskkill: async (pid) => {
        taskkilled.push(pid);
      }
    });
    expect(taskkilled).toEqual([1234]);
    expect(child.killedSignals).toEqual(['SIGKILL']);
  });
});
