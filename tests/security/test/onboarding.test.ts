import { describe, expect, it } from 'vitest';
import {
  AppError,
  ONBOARDING_SETTINGS_KEY,
  agentCreateInputSchema,
  onboardingCompleteInputSchema,
  type OnboardingState
} from '../../../packages/core/src/index.js';
import { createOnboardingService } from '../../../apps/desktop/src/main/services/onboarding.js';
import { parseAgentCommandLine } from '../../../apps/desktop/src/main/services/agents/command-line.js';

function createHarness(initial: unknown) {
  let stored = initial;
  const sets: Array<{ key: string; value: unknown; now?: Date }> = [];
  const now = new Date('2026-12-26T00:00:00.000Z');
  const service = createOnboardingService({
    store: {
      get: () => stored,
      set: (key, value, at) => {
        sets.push({ key, value, now: at });
        stored = value;
      }
    },
    now: () => now
  });
  return { service, sets, now };
}

describe('security: onboarding service', () => {
  it('defaults to incomplete with widget enabled and no completion time', () => {
    for (const initial of [undefined, null, 'garbage', { completed: 'yes' }, { completed: true }]) {
      const { service, sets } = createHarness(initial);
      expect(service.get()).toEqual({ completed: false, widgetEnabled: true, completedAt: null });
      expect(sets).toHaveLength(0);
    }
  });

  it('persists completion with widget choice and keeps the first completion time', () => {
    const { service, sets, now } = createHarness(undefined);
    const completed = service.complete({ widgetEnabled: false });
    expect(completed).toEqual({
      completed: true,
      widgetEnabled: false,
      completedAt: now.toISOString()
    });
    expect(sets).toEqual([
      {
        key: ONBOARDING_SETTINGS_KEY,
        value: completed,
        now
      }
    ]);
    completed.widgetEnabled = true;
    expect(service.get().widgetEnabled).toBe(false);

    const updated = service.complete({ widgetEnabled: true });
    expect(updated).toEqual({
      completed: true,
      widgetEnabled: true,
      completedAt: now.toISOString()
    });
    expect(service.get()).toEqual(updated);
  });

  it('rejects invalid completion inputs without writing', () => {
    const { service, sets } = createHarness(undefined);
    for (const bad of [{}, { widgetEnabled: 'yes' }, { widgetEnabled: true, extra: 1 }, null]) {
      expect(() => service.complete(bad as never)).toThrowError(AppError);
      try {
        service.complete(bad as never);
      } catch (error) {
        expect((error as AppError).code).toBe('VALIDATION_FAILED');
      }
    }
    expect(sets).toHaveLength(0);
    expect(service.get()).toEqual({ completed: false, widgetEnabled: true, completedAt: null });
    expect(onboardingCompleteInputSchema.safeParse({ widgetEnabled: true }).success).toBe(true);
  });

  it('keeps state unchanged when persistence fails', () => {
    const service = createOnboardingService({
      store: {
        get: () => undefined,
        set: () => {
          throw new AppError('DB_READ_ONLY', '数据库处于只读模式，无法保存修改');
        }
      }
    });
    expect(() => service.complete({ widgetEnabled: true })).toThrowError(AppError);
    expect(service.get()).toEqual({ completed: false, widgetEnabled: true, completedAt: null });
  });

  it('returns stored states as copies', () => {
    const stored: OnboardingState = {
      completed: true,
      widgetEnabled: false,
      completedAt: '2026-12-26T00:00:00.000Z'
    };
    const { service } = createHarness(stored);
    const copy = service.get();
    copy.completed = false;
    expect(service.get()).toEqual(stored);
  });
});

describe('security: agent command parsing and schema', () => {
  it('parses quoted and bare command lines without invoking a shell', () => {
    expect(parseAgentCommandLine('  my-agent --acp --stdio  ')).toEqual({
      command: 'my-agent',
      args: ['--acp', '--stdio']
    });
    expect(parseAgentCommandLine('"C:\\Program Files\\node.exe" "C:\\agents\\mock.js" --flag')).toEqual({
      command: 'C:\\Program Files\\node.exe',
      args: ['C:\\agents\\mock.js', '--flag']
    });
    expect(parseAgentCommandLine("agent 'two words' --x=\"a b\"")).toEqual({
      command: 'agent',
      args: ['two words', '--x=a b']
    });
    expect(parseAgentCommandLine('agent --path="C:\\temp\\x"')).toEqual({
      command: 'agent',
      args: ['--path=C:\\temp\\x']
    });
  });

  it('rejects malformed or oversized commands before execution', () => {
    const invalid = [
      '',
      '   ',
      'agent "unterminated',
      "agent 'unterminated",
      'agent\n--stdio',
      'agent\u0000--stdio',
      `${'a'.repeat(1025)}`,
      Array.from({ length: 66 }, (_, index) => `arg${index}`).join(' '),
      `agent ${'x'.repeat(2049)}`
    ];
    for (const line of invalid) {
      expect(() => parseAgentCommandLine(line), JSON.stringify(line.slice(0, 40))).toThrowError(AppError);
    }
    expect(() => parseAgentCommandLine('agent; rm -rf /')).not.toThrow();
    expect(parseAgentCommandLine('agent; rm -rf /')).toEqual({
      command: 'agent;',
      args: ['rm', '-rf', '/']
    });
  });

  it('validates agent create input strictly', () => {
    expect(agentCreateInputSchema.safeParse({ name: 'Mock', command: 'node mock.js' }).success).toBe(true);
    expect(agentCreateInputSchema.safeParse({ name: '', command: 'node mock.js' }).success).toBe(false);
    expect(agentCreateInputSchema.safeParse({ name: 'Mock', command: '' }).success).toBe(false);
    expect(agentCreateInputSchema.safeParse({ name: 'Mock', command: 'node\nmock.js' }).success).toBe(false);
    expect(agentCreateInputSchema.safeParse({ name: 'Mock', command: 'node', extra: true }).success).toBe(false);
    expect(agentCreateInputSchema.safeParse({ name: 'x'.repeat(65), command: 'node' }).success).toBe(false);
  });
});
