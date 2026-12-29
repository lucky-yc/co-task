import { describe, expect, it } from 'vitest';
import {
  APP_ERROR_CODES,
  APP_NAME,
  DEFAULT_APPEARANCE,
  IPC_BROADCAST_SCHEMAS,
  IPC_CHANNELS,
  IPC_CONTRACTS,
  SESSION_EVENT_ORIGINS,
  SESSION_EVENT_TYPES,
  TASK_STATUSES,
  sessionContinueInputSchema,
  sessionContextPackInputSchema,
  usageClearInputSchema
} from '@cotask/core';
import {
  IMPORT_CONTRACT_VERSION,
  IMPORT_LIMITS,
  REPLAY_EVENT_KINDS,
  REPLAY_HASH_PREFIX,
  normalizeReplayEvent
} from '@cotask/session-import';
import { INBOX_ERROR_CODES } from '@cotask/plugin-sdk';

describe('@cotask/core contract baseline', () => {
  it('exposes the product name and task status set', () => {
    expect(APP_NAME).toBe('CoTask');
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
    expect(REPLAY_HASH_PREFIX).toBe('cotask:replay:v1\n');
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

  it('freezes M5 session sync and usage IPC contracts', () => {
    expect(IPC_CHANNELS).toMatchObject({
      sessionsContinue: 'sessions:continue',
      sessionsManualImport: 'sessions:manual-import',
      sessionsGenerateContextPack: 'sessions:generate-context-pack',
      sessionsStartWithContextPack: 'sessions:start-with-context-pack',
      usageGetSummary: 'usage:get-summary',
      usageExportCsv: 'usage:export-csv',
      usagePricesList: 'usage:prices-list',
      usagePricesUpsert: 'usage:prices-upsert',
      usagePricesRemove: 'usage:prices-remove',
      usagePricesAddSamples: 'usage:prices-add-samples',
      usagePricesExport: 'usage:prices-export',
      usagePricesImport: 'usage:prices-import',
      usageClear: 'usage:clear',
      usageGetSettings: 'usage:get-settings',
      usageUpdateSettings: 'usage:update-settings'
    });
    expect(IPC_CONTRACTS['sessions:continue'].input).toBe(sessionContinueInputSchema);
    expect(IPC_CONTRACTS['sessions:generate-context-pack'].input).toBe(
      sessionContextPackInputSchema
    );
    expect(IPC_CONTRACTS['usage:clear'].input).toBe(usageClearInputSchema);
    expect(IPC_CONTRACTS['usage:clear'].input.safeParse({ confirm: true }).success).toBe(true);
    expect(IPC_CONTRACTS['usage:clear'].input.safeParse({ confirm: false }).success).toBe(false);
    expect(IPC_CONTRACTS['sessions:continue'].input.safeParse({ sessionId: 's1' }).success).toBe(true);
    expect(IPC_CONTRACTS['sessions:generate-context-pack'].input.safeParse({ maxTurns: 21 }).success).toBe(
      false
    );
  });
});

describe('update contract baseline', () => {
  it('freezes update channels, preferences and check result shape', () => {
    expect(IPC_CHANNELS).toMatchObject({
      systemGetUpdatePreferences: 'system:get-update-preferences',
      systemSetUpdatePreferences: 'system:set-update-preferences',
      systemCheckUpdate: 'system:check-update',
      systemDownloadUpdate: 'system:download-update',
      systemInstallUpdate: 'system:install-update',
      systemUpdateEvent: 'system:update-event'
    });
    const getPrefs = IPC_CONTRACTS[IPC_CHANNELS.systemGetUpdatePreferences];
    expect(getPrefs.output.safeParse({ allowPrerelease: false }).success).toBe(true);
    expect(getPrefs.output.safeParse({ allowPrerelease: 'yes' }).success).toBe(false);
    const checkUpdate = IPC_CONTRACTS[IPC_CHANNELS.systemCheckUpdate];
    expect(
      checkUpdate.output.safeParse({
        status: 'available',
        version: '0.0.2',
        message: '发现新版本',
        releaseNotes: null,
        releaseUrl: null,
        publishedAt: null
      }).success
    ).toBe(true);
    expect(
      checkUpdate.output.safeParse({ status: 'not-available', version: null, message: null }).success
    ).toBe(false);
  });
});

describe('window close contract baseline', () => {
  it('freezes close-request broadcast and close-respond actions', () => {
    expect(IPC_CHANNELS).toMatchObject({
      windowCloseRequest: 'window:close-request',
      windowCloseRespond: 'window:close-respond'
    });
    expect(IPC_BROADCAST_SCHEMAS[IPC_CHANNELS.windowCloseRequest].safeParse(null).success).toBe(true);
    expect(IPC_BROADCAST_SCHEMAS[IPC_CHANNELS.windowCloseRequest].safeParse({}).success).toBe(false);

    const respond = IPC_CONTRACTS[IPC_CHANNELS.windowCloseRespond];
    expect(respond.input.safeParse({ action: 'cancel', remember: false }).success).toBe(true);
    expect(respond.input.safeParse({ action: 'minimize-to-tray', remember: true }).success).toBe(true);
    expect(respond.input.safeParse({ action: 'quit', remember: true }).success).toBe(true);
    expect(respond.input.safeParse({ action: 'quit' }).success).toBe(false);
    expect(respond.input.safeParse({ action: 'quit', remember: 'yes' }).success).toBe(false);
    expect(respond.input.safeParse({ action: 'terminate', remember: false }).success).toBe(false);
    expect(respond.output.safeParse({ action: 'minimize-to-tray', remember: false }).success).toBe(true);
  });
});
