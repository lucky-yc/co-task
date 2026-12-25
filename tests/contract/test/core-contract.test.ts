import { describe, expect, it } from 'vitest';
import { APP_NAME, TASK_STATUSES } from '@cotast/core';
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
});
