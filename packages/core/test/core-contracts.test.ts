import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ACCENTS,
  AppError,
  DEFAULT_APPEARANCE,
  IPC_CHANNELS,
  IPC_CONTRACTS,
  THEME_MODES,
  appearancePatchSchema,
  appearanceStateSchema,
  isIpcInvokeChannel,
  isUuidV7,
  parseAppearance,
  patchAppearance,
  serializeAppError,
  toAppError,
  uuidv7
} from '../src/index.js';

describe('core: error model', () => {
  it('serializes AppError with code, message and JSON-safe details', () => {
    const error = new AppError('DB_READ_ONLY', '数据库为只读模式', {
      details: { status: 'readonly' }
    });
    expect(error.name).toBe('AppError');
    expect(serializeAppError(error)).toEqual({
      code: 'DB_READ_ONLY',
      message: '数据库为只读模式',
      details: { status: 'readonly' }
    });
  });

  it('redacts unexpected errors so raw messages and secrets never cross IPC', () => {
    const raw = new Error('failed with token=SECRET_VALUE');
    const serialized = serializeAppError(raw);
    expect(serialized.code).toBe('INTERNAL');
    expect(serialized.message).not.toContain('SECRET_VALUE');
    expect(JSON.stringify(serialized)).not.toContain('SECRET_VALUE');
    expect(toAppError(raw).cause).toBe(raw);
  });
});

describe('core: UUIDv7 ids', () => {
  it('encodes timestamp, version and variant bits', () => {
    const now = Date.UTC(2026, 11, 25, 5, 30, 0);
    const id = uuidv7(now);
    expect(isUuidV7(id)).toBe(true);
    const timestampHex = id.slice(0, 8) + id.slice(9, 13);
    expect(Number.parseInt(timestampHex, 16)).toBe(now);
    expect(id[14]).toBe('7');
    expect(['8', '9', 'a', 'b']).toContain(id[19]);
  });

  it('produces unique ids and rejects non-v7 strings', () => {
    const ids = new Set(Array.from({ length: 500 }, () => uuidv7()));
    expect(ids.size).toBe(500);
    expect(isUuidV7('00000000-0000-4000-8000-000000000000')).toBe(false);
    expect(isUuidV7('not-a-uuid')).toBe(false);
  });
});

describe('core: appearance contract', () => {
  it('keeps the frozen mode and accent sets', () => {
    expect(THEME_MODES).toEqual(['light', 'dark', 'system']);
    expect(ACCENTS).toEqual(['jade', 'amber', 'ink', 'crimson', 'violet']);
    expect(DEFAULT_APPEARANCE).toEqual({ mode: 'system', accent: 'jade' });
  });

  it('validates full state and patches strictly', () => {
    expect(appearanceStateSchema.parse({ mode: 'dark', accent: 'amber' })).toEqual({
      mode: 'dark',
      accent: 'amber'
    });
    expect(appearancePatchSchema.parse({ accent: 'ink' })).toEqual({ accent: 'ink' });
    expect(appearancePatchSchema.safeParse({}).success).toBe(false);
    expect(appearancePatchSchema.safeParse({ mode: 'dark', extra: true }).success).toBe(false);
    expect(appearancePatchSchema.safeParse({ mode: 'sepia' }).success).toBe(false);
    expect(patchAppearance(DEFAULT_APPEARANCE, { accent: 'crimson' })).toEqual({
      mode: 'system',
      accent: 'crimson'
    });
    expect(parseAppearance({ mode: 'bogus', accent: 'jade' })).toEqual(DEFAULT_APPEARANCE);
  });
});

describe('core: IPC contract', () => {
  it('freezes channel names and validates input/output schemas', () => {
    expect(IPC_CHANNELS).toMatchObject({
      appearanceGet: 'appearance:get',
      appearanceSet: 'appearance:set',
      appearanceChanged: 'appearance:changed',
      systemGetStatus: 'system:get-status',
      tasksList: 'tasks:list',
      sessionsStart: 'sessions:start',
      sessionEvent: 'session:event',
      workspaceChanged: 'workspace:changed'
    });
    expect(isIpcInvokeChannel('appearance:set')).toBe(true);
    expect(isIpcInvokeChannel('appearance:changed')).toBe(false);
    expect(isIpcInvokeChannel('unknown:channel')).toBe(false);

    expect(IPC_CONTRACTS['appearance:get'].output.parse({ mode: 'light', accent: 'jade' })).toEqual({
      mode: 'light',
      accent: 'jade'
    });
    expect(IPC_CONTRACTS['appearance:set'].input.safeParse({ mode: 'dark' }).success).toBe(true);
    expect(IPC_CONTRACTS['appearance:set'].input.safeParse({}).success).toBe(false);
    expect(IPC_CONTRACTS['system:get-status'].output.parse({ status: 'ready', readonly: false, message: null })).toEqual({
      status: 'ready',
      readonly: false,
      message: null
    });
    expect(
      IPC_CONTRACTS['system:get-status'].output.safeParse({ status: 'ready', readonly: false, message: null, extra: 1 })
        .success
    ).toBe(false);
    expect(z.string().safeParse('ok').success).toBe(true);
  });
});
