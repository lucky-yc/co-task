import { describe, expect, it } from 'vitest';
import {
  APP_ERROR_CODES,
  APP_NAME,
  DEFAULT_APPEARANCE,
  IPC_CHANNELS,
  SESSION_EVENT_ORIGINS,
  SESSION_EVENT_TYPES,
  TASK_STATUSES
} from '@cotast/core';
import { IMPORT_LIMITS } from '@cotast/session-import';
import { INBOX_ERROR_CODES } from '@cotast/plugin-sdk';

describe('@cotast/core contract baseline', () => {
  it('exposes the product name and task status set', () => {
    expect(APP_NAME).toBe('CoTast');
    expect(TASK_STATUSES).toEqual([
      'todo',
      'in_progress',
      'waiting_acceptance',
      'done',
      'canceled'
    ]);
  });

  it('keeps import and inbox error constants available to consumers', () => {
    expect(IMPORT_LIMITS.maxEvents).toBe(20_000);
    expect(IMPORT_LIMITS.maxBytes).toBe(20 * 1024 * 1024);
    expect(INBOX_ERROR_CODES).toContain('auth_expired');
  });

  it('freezes the M1 IPC, error, appearance and session-event contracts', () => {
    expect(IPC_CHANNELS).toEqual({
      appearanceGet: 'appearance:get',
      appearanceSet: 'appearance:set',
      appearanceChanged: 'appearance:changed',
      systemGetStatus: 'system:get-status'
    });
    expect(APP_ERROR_CODES).toEqual([
      'VALIDATION_FAILED',
      'UNTRUSTED_SENDER',
      'NOT_FOUND',
      'CONFLICT',
      'DB_READ_ONLY',
      'DB_UNAVAILABLE',
      'UNSUPPORTED',
      'INTERNAL'
    ]);
    expect(DEFAULT_APPEARANCE).toEqual({ mode: 'system', accent: 'jade' });
    expect(SESSION_EVENT_ORIGINS).toEqual(['local', 'acp_live', 'acp_replay']);
    expect(SESSION_EVENT_TYPES).toContain('permission.requested');
    expect(SESSION_EVENT_TYPES).toContain('usage.updated');
    expect(SESSION_EVENT_TYPES).toContain('turn.completed');
  });
});
