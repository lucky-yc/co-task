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
import {
  IMPORT_CONTRACT_VERSION,
  IMPORT_LIMITS,
  REPLAY_EVENT_KINDS,
  REPLAY_HASH_PREFIX,
  normalizeReplayEvent
} from '@cotast/session-import';
import { INBOX_ERROR_CODES } from '@cotast/plugin-sdk';

describe('@cotast/core contract baseline', () => {
  it('exposes the product name and task status set', () => {
    expect(APP_NAME).toBe('CoTast');
    expect(TASK_STATUSES).toEqual([
      'todo',
      'in_progress',
      'waiting_user',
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

  it('freezes the replay staging contract v1', () => {
    expect(IMPORT_CONTRACT_VERSION).toBe(1);
    expect(REPLAY_HASH_PREFIX).toBe('cotast:replay:v1\n');
    expect(REPLAY_EVENT_KINDS).toEqual(['known', 'unknown']);
    const normalized = normalizeReplayEvent({ update: { sessionUpdate: 'agent_message_chunk' } });
    expect(Object.keys(normalized).sort()).toEqual(['bytes', 'eventId', 'kind', 'rawJson', 'sessionUpdate']);
    expect(normalized).toMatchObject({ eventId: null, kind: 'known', sessionUpdate: 'agent_message_chunk' });
  });

  it('freezes the M1 IPC, error, appearance and session-event contracts', () => {
    expect(IPC_CHANNELS).toMatchObject({
      appearanceGet: 'appearance:get',
      appearanceSet: 'appearance:set',
      appearanceChanged: 'appearance:changed',
      systemGetStatus: 'system:get-status',
      tasksList: 'tasks:list',
      tasksTransition: 'tasks:transition',
      sessionsStart: 'sessions:start',
      sessionsRespondPermission: 'sessions:respond-permission',
      proactiveConfirm: 'proactive:confirm',
      sessionEvent: 'session:event',
      workspaceChanged: 'workspace:changed'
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
    expect(SESSION_EVENT_TYPES).toContain('fs.read');
    expect(SESSION_EVENT_TYPES).toContain('fs.write');
    expect(SESSION_EVENT_TYPES).toContain('terminal.created');
    expect(SESSION_EVENT_TYPES).toContain('terminal.output');
    expect(SESSION_EVENT_TYPES).toContain('terminal.exited');
    expect(SESSION_EVENT_TYPES).toContain('proactive.task');
  });
});
