import { describe, expect, it } from 'vitest';
import {
  IMPORT_CONCURRENCY,
  REPLAY_TIMEOUT_MS,
  SESSION_DISCOVERY_LIMITS,
  SESSION_SYNC_CAPABILITY_LABELS,
  SESSION_SYNC_CAPABILITY_STATES,
  resolveSessionSyncCapability
} from '../src/index.js';

describe('session sync capability routing', () => {
  it('exposes proposal sync constants', () => {
    expect(SESSION_SYNC_CAPABILITY_STATES).toEqual([
      'import_resume',
      'resume_only',
      'metadata_only',
      'unsupported'
    ]);
    expect(SESSION_SYNC_CAPABILITY_LABELS).toEqual({
      import_resume: '可导入并续聊（load）',
      resume_only: '可继续（resume，无历史回放）',
      metadata_only: '仅元数据（无 load/resume，不可导入）',
      unsupported: '不支持发现'
    });
    expect(REPLAY_TIMEOUT_MS).toBe(120_000);
    expect(IMPORT_CONCURRENCY).toBe(2);
    expect(SESSION_DISCOVERY_LIMITS).toEqual({ timeoutMs: 15_000, maxPages: 20, maxSessions: 500 });
  });

  it('routes list + load (full agent) to import_resume', () => {
    const summary = resolveSessionSyncCapability({ list: true, load: true, resume: true, close: true });
    expect(summary).toMatchObject({
      state: 'import_resume',
      label: '可导入并续聊（load）',
      canDiscover: true,
      canImport: true,
      canResume: true,
      canOpenExisting: true,
      manualSessionId: false,
      contextPackAvailable: true,
      missing: []
    });
  });

  it('routes load without list to manual sessionId import (path B)', () => {
    const summary = resolveSessionSyncCapability({ list: false, load: true, resume: false, close: false });
    expect(summary).toMatchObject({
      state: 'import_resume',
      canDiscover: false,
      canImport: true,
      canResume: false,
      canOpenExisting: true,
      manualSessionId: true,
      missing: ['list']
    });
  });

  it('routes resume without load to resume_only (no history replay)', () => {
    const listed = resolveSessionSyncCapability({ list: true, load: false, resume: true });
    expect(listed).toMatchObject({
      state: 'resume_only',
      label: '可继续（resume，无历史回放）',
      canDiscover: true,
      canImport: false,
      canResume: true,
      canOpenExisting: true,
      manualSessionId: false,
      missing: ['load']
    });
    const unlisted = resolveSessionSyncCapability({ list: false, load: false, resume: true });
    expect(unlisted).toMatchObject({
      state: 'resume_only',
      canDiscover: false,
      canImport: false,
      canResume: true,
      manualSessionId: true,
      missing: ['load', 'list']
    });
  });

  it('routes list-only to metadata_only and all-missing to unsupported', () => {
    const metadata = resolveSessionSyncCapability({ list: true, load: false, resume: false });
    expect(metadata).toMatchObject({
      state: 'metadata_only',
      label: '仅元数据（无 load/resume，不可导入）',
      canDiscover: true,
      canImport: false,
      canResume: false,
      canOpenExisting: false,
      manualSessionId: false,
      missing: ['load', 'resume']
    });
    for (const nothing of [null, undefined, {}, { list: false, load: false, resume: false }]) {
      const unsupported = resolveSessionSyncCapability(nothing);
      expect(unsupported).toMatchObject({
        state: 'unsupported',
        label: '不支持发现',
        canDiscover: false,
        canImport: false,
        canResume: false,
        canOpenExisting: false,
        manualSessionId: false,
        contextPackAvailable: true,
        missing: ['list', 'load', 'resume']
      });
      expect(unsupported.hint).toContain('上下文包');
    }
  });
});
