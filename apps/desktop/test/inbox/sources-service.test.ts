import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { AppError, type SourceSyncOutput } from '@cotask/core';
import { PluginHostError, type PluginHostService, type PluginHostSyncInput } from '../../src/main/services/plugin-host-service';
import { openAppDatabase, requireDb, type AppDatabase } from '../../src/main/db/database';
import { secrets } from '../../src/main/db/schema';
import { ensureCollaborationSeed } from '../../src/main/db/seed';
import { createDbSecretStore, sourceSecretRef, type SecretCipher } from '../../src/main/services/inbox/secret-store';
import { getSourceRecord, updateSourceRecord } from '../../src/main/db/repos/inbox';
import {
  AUTO_PAUSE_THRESHOLD,
  ensureDefaultSources,
  InboxSourceService
} from '../../src/main/services/inbox/sources-service';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

class FakeCipher implements SecretCipher {
  available = true;
  async isEncryptionAvailable(): Promise<boolean> {
    return this.available;
  }
  async encryptString(plain: string): Promise<Buffer> {
    return Buffer.from(`enc:${plain}`, 'utf8');
  }
  async decryptString(encrypted: Buffer): Promise<string> {
    const text = encrypted.toString('utf8');
    if (!text.startsWith('enc:')) throw new Error('bad ciphertext');
    return text.slice(4);
  }
}

interface FakeHost {
  sync: ReturnType<typeof vi.fn<(pluginId: string, input: PluginHostSyncInput) => Promise<unknown>>>;
  testConnection: ReturnType<typeof vi.fn<(pluginId: string, config: Record<string, unknown>, options?: unknown) => Promise<unknown>>>;
  ping: ReturnType<typeof vi.fn>;
  cancelPending: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}

function makeHost(): FakeHost {
  return {
    sync: vi.fn(),
    testConnection: vi.fn(async () => ({ ok: true })),
    ping: vi.fn(async () => ({ service: 'plugin-host' as const })),
    cancelPending: vi.fn(),
    dispose: vi.fn()
  };
}

const item = (id: string, updatedAt: string, overrides: Record<string, unknown> = {}) => ({
  sourceId: 'zentao',
  externalId: `zentao:${id}`,
  fingerprint: `fp-${id}`,
  title: `任务 ${id}`,
  status: 'open',
  assignee: '张三',
  updatedAt,
  ...overrides
});

const syncResult = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  items,
  pages: 1,
  hasMore: false,
  duplicates: 0,
  dedupedCount: 0,
  ...extra
});

describe('inbox sources service', () => {
  let tempDir: string;
  let appDb: AppDatabase;
  let workspaceId: string;
  let cipher: FakeCipher;
  let host: FakeHost;
  let service: InboxSourceService;
  let broadcasts: string[][];
  let notifications: Array<Record<string, unknown>>;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'cotask-inbox-test-'));
    appDb = openAppDatabase({ dataDir: tempDir, migrationsFolder });
    expect(appDb.status).toBe('ready');
    workspaceId = ensureCollaborationSeed(appDb).workspaceId;
    cipher = new FakeCipher();
    host = makeHost();
    broadcasts = [];
    notifications = [];
    const secretStore = createDbSecretStore(appDb, cipher);
    service = new InboxSourceService({
      appDb,
      workspaceId,
      pluginHost: host as unknown as PluginHostService,
      secretStore,
      broadcast: (scopes) => broadcasts.push([...scopes]),
      notify: (input) => notifications.push(input),
      now: () => new Date('2026-12-25T08:00:00.000Z')
    });
    ensureDefaultSources(appDb, workspaceId, new Date('2026-12-25T08:00:00.000Z'));
  });

  afterEach(() => {
    service.dispose();
    appDb.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function configureZentao(extra: Record<string, unknown> = {}) {
    return service.upsertSource({
      sourceId: 'zentao',
      config: { baseUrl: 'https://zentao.example.com', executionId: '1' },
      secrets: { token: 'zt-secret-token' },
      allowLoopback: true,
      ...extra
    });
  }

  it('seeds the three built-in sources and exposes manifest metadata', async () => {
    const { sources } = await service.listSources();
    expect(sources.map((source) => source.id)).toEqual(['zentao', 'feishu', 'github']);
    expect(sources.map((source) => source.pluginId)).toEqual(['zentao', 'feishu-bitable', 'github-issues']);
    expect(sources.find((source) => source.id === 'zentao')).toMatchObject({
      status: 'idle',
      secretKeys: ['token'],
      secretConfigured: [],
      allowLoopback: false
    });
    expect(sources.find((source) => source.id === 'feishu')?.fieldMapping).toMatchObject({
      priority: 'fields.Priority',
      due: 'fields.DueDate'
    });
  });

  it('stores credentials encrypted and never returns secret values in DTOs or errors', async () => {
    const { source } = await configureZentao();
    expect(source.secretConfigured).toEqual(['token']);
    expect(source.config).toEqual({ baseUrl: 'https://zentao.example.com', executionId: '1' });
    expect(source.allowLoopback).toBe(true);
    expect(JSON.stringify(source)).not.toContain('zt-secret-token');
    const rows = requireDb(appDb).select().from(secrets).where(eq(secrets.ref, sourceSecretRef('zentao', 'token'))).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.ciphertext).not.toContain('zt-secret-token');
    expect(Buffer.from(rows[0]?.ciphertext ?? '', 'base64').toString('utf8')).toBe('enc:zt-secret-token');

    host.testConnection.mockResolvedValueOnce({ ok: true });
    await expect(service.testSource('zentao')).resolves.toEqual({ ok: true });
    const [, config, hostOptions] = host.testConnection.mock.calls[0] ?? [];
    expect(config).toEqual({ baseUrl: 'https://zentao.example.com', executionId: '1', token: 'zt-secret-token' });
    expect(hostOptions).toEqual({ allowLoopback: true, allowPrivateNetwork: false });

    host.testConnection.mockRejectedValueOnce(new PluginHostError('auth_expired', 'token zt-secret-token rejected'));
    await expect(service.testSource('zentao')).resolves.toEqual({ ok: false, message: 'auth_expired' });

    await expect(service.upsertSource({ sourceId: 'zentao', secrets: { token: null } })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED'
    });
  });

  it('rejects missing required config and unknown fields', async () => {
    await expect(configureZentao({ config: { baseUrl: null } })).rejects.toBeInstanceOf(AppError);
    await expect(service.upsertSource({ sourceId: 'zentao', config: { baseUrl: 'ftp://bad' } })).rejects.toThrow(
      '缺少必填配置'
    );
    await expect(service.upsertSource({ sourceId: 'zentao', config: { bogus: 'x' } })).rejects.toThrow('未知配置项');
    await expect(service.upsertSource({ sourceId: 'zentao', secrets: { other: 'x' } })).rejects.toThrow('未知凭据项');
  });

  it('only allows saving without a secret for ZenTao password-login setup', async () => {
    await expect(
      service.upsertSource({
        sourceId: 'feishu',
        config: {
          baseUrl: 'https://open.feishu.cn/open-apis',
          appId: 'cli_test',
          appToken: 'app_test',
          tableId: 'tbl_test'
        }
      })
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringContaining('appSecret')
    });
    const saved = await service.upsertSource({
      sourceId: 'zentao',
      config: {
        baseUrl: 'https://zentao.example.com',
        executionId: '1'
      }
    });
    expect(saved.source.secretConfigured).toEqual([]);
  });

  it('reports encryption unavailability instead of storing plaintext', async () => {
    cipher.available = false;
    await expect(configureZentao()).rejects.toThrow('系统安全存储不可用');
    const store = createDbSecretStore(appDb, cipher);
    await expect(store.setSecret('source:x:token', 'source', 'plain')).rejects.toThrow('系统安全存储不可用');
  });

  it('syncs items, dedupes by triple, maps fields and persists cursors', async () => {
    await configureZentao();
    host.sync.mockResolvedValueOnce(
      syncResult([
        item('1', '2026-12-20T10:00:00.000Z', {
          raw: {
            id: 1,
            type: 'bug',
            title: '原始标题',
            fields: { Title: '映射标题', Priority: '高', DueDate: '2026-12-31 18:00:00', Owner: { name: '李四' } }
          }
        }),
        item('2', '2026-12-21T10:00:00.000Z', { raw: { id: 2 }, title: '任务 2' })
      ])
    );
    const first = await service.syncSource('zentao');
    expect(first).toMatchObject({ mode: 'full', fetched: 2, stored: 2, updated: 0, duplicates: 0, pages: 1 });
    expect(first.source).toMatchObject({ status: 'synced', consecutiveFailures: 0, lastError: null });
    expect(host.sync).toHaveBeenCalledWith(
      'zentao',
      expect.objectContaining({
        config: { baseUrl: 'https://zentao.example.com', executionId: '1', token: 'zt-secret-token' },
        mode: 'full',
        hostOptions: { allowLoopback: true, allowPrivateNetwork: false }
      })
    );
    const { items } = service.listItems();
    expect(items.map((entry) => entry.externalId)).toEqual(['zentao:2', 'zentao:1']);
    expect(items.find((entry) => entry.externalId === 'zentao:1')).toMatchObject({
      type: 'bug',
      title: '任务 1',
      priority: null,
      dueAt: null,
      assignees: ['张三']
    });
    expect((await service.listSources()).sources.find((source) => source.id === 'zentao')?.lastSyncAt).toBe(
      '2026-12-25T08:00:00.000Z'
    );

    host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-20T10:00:00.000Z'), item('2', '2026-12-21T10:00:00.000Z')], { etag: 'etag-2' }));
    const second = await service.syncSource('zentao');
    expect(second).toMatchObject({ mode: 'incremental', fetched: 2, stored: 0, duplicates: 2 });
    expect(host.sync.mock.calls[1]?.[1]).toMatchObject({ mode: 'incremental', since: '2026-12-21T10:00:00.000Z' });
    expect(service.listItems().items).toHaveLength(2);

    host.sync.mockResolvedValueOnce(
      syncResult([{ ...item('2', '2026-12-24T10:00:00.000Z'), fingerprint: 'fp-2b', title: '任务 2（已更新）' }], {
        etag: 'etag-3'
      })
    );
    const third = await service.syncSource('zentao');
    expect(third).toMatchObject({ stored: 0, updated: 1, duplicates: 0 });
    expect(host.sync.mock.calls[2]?.[1]).toMatchObject({ etag: 'etag-2' });
    const updatedItem = service.listItems().items.find((entry) => entry.externalId === 'zentao:2');
    expect(updatedItem).toMatchObject({ title: '任务 2（已更新）', fingerprint: 'fp-2b' });
    expect(service.listItems().items).toHaveLength(2);

    const mapped = await service.updateFieldMapping('zentao', {
      title: 'fields.Title',
      priority: 'fields.Priority',
      due: 'fields.DueDate',
      assignee: 'fields.Owner',
      body: 'fields.DueDate'
    });
    expect(mapped.remappedItems).toBe(1);
    const updated = service.listItems().items.find((entry) => entry.externalId === 'zentao:1');
    expect(updated).toMatchObject({
      title: '映射标题',
      priority: 'high',
      dueAt: '2026-12-31T10:00:00.000Z',
      assignees: ['李四'],
      body: '2026-12-31 18:00:00'
    });
    expect(updated?.raw).toMatchObject({ fields: { Priority: '高' } });
    expect(broadcasts.some((scopes) => scopes.includes('inbox'))).toBe(true);
  });

  it('recovers from errors, tracks backoff, auto-pauses after 5 failures and resumes', async () => {
    await configureZentao();
    host.sync.mockRejectedValue(new PluginHostError('auth_expired', 'Auth failed for token zt-secret-token', { status: 401 }));
    for (let attempt = 1; attempt <= AUTO_PAUSE_THRESHOLD; attempt += 1) {
      await expect(service.syncSource('zentao')).rejects.toMatchObject({ code: 'INTERNAL' });
      const record = (await service.listSources()).sources.find((source) => source.id === 'zentao');
      expect(record?.consecutiveFailures).toBe(attempt);
      if (attempt < AUTO_PAUSE_THRESHOLD) {
        expect(record).toMatchObject({ status: 'error', pausedFromError: false });
        expect(record?.lastError?.code).toBe('auth_expired');
        expect(record?.nextRetryAt).not.toBeNull();
        expect(JSON.stringify(record)).not.toContain('zt-secret-token');
      } else {
        expect(record).toMatchObject({ status: 'paused', pausedFromError: true, nextRetryAt: null, enabled: false });
      }
    }
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ title: '数据源已自动暂停' });

    await service.upsertSource({ sourceId: 'zentao', secrets: { token: 'fresh-token' } });
    expect((await service.listSources()).sources.find((source) => source.id === 'zentao')).toMatchObject({
      status: 'idle',
      consecutiveFailures: 0,
      pausedFromError: false
    });
    host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-20T10:00:00.000Z')]));
    await expect(service.syncSource('zentao')).resolves.toMatchObject({ stored: 1 });
    expect(host.sync.mock.calls.at(-1)?.[1].config).toMatchObject({ token: 'fresh-token' });

    expect((await service.pauseSource('zentao')).source).toMatchObject({ status: 'paused', enabled: false });
    await expect(service.syncSource('zentao')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await service.resumeSource('zentao')).source).toMatchObject({ status: 'idle', enabled: true });
  });

  it('persists explicit allowLoopback when creating a source', async () => {
    const { createWorkspace } = await import('../../src/main/db/repos/workspaces');
    const otherWorkspaceId = createWorkspace(appDb, { name: 'Fresh workspace' }).id;
    const fresh = new InboxSourceService({
      appDb,
      workspaceId: otherWorkspaceId,
      pluginHost: host as unknown as PluginHostService,
      secretStore: createDbSecretStore(appDb, cipher),
      broadcast: () => undefined,
      now: () => new Date('2026-12-25T08:00:00.000Z')
    });
    try {
      const { source } = await fresh.upsertSource({
        pluginId: 'zentao',
        config: { baseUrl: 'https://zentao.example.com', executionId: '1' },
        secrets: { token: 'fresh-token' },
        allowLoopback: true
      });
      expect(source.allowLoopback).toBe(true);
      expect(source.allowPrivateNetwork).toBe(false);
      expect(getSourceRecord(appDb, source.id)?.allowLoopback).toBe(true);
    } finally {
      fresh.dispose();
    }
  });

  it('persists allowPrivateNetwork separately from allowLoopback and passes both to the host', async () => {
    const { source } = await service.upsertSource({
      sourceId: 'zentao',
      config: { baseUrl: 'https://zentao.example.com', executionId: '1' },
      secrets: { token: 'zt-secret-token' },
      allowPrivateNetwork: true
    });
    expect(source.allowLoopback).toBe(false);
    expect(source.allowPrivateNetwork).toBe(true);
    expect(getSourceRecord(appDb, 'zentao')?.allowPrivateNetwork).toBe(true);

    host.testConnection.mockResolvedValueOnce({ ok: true });
    await service.testSource('zentao');
    expect(host.testConnection.mock.calls[0]?.[2]).toEqual({
      allowLoopback: false,
      allowPrivateNetwork: true
    });

    host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-20T10:00:00.000Z')]));
    await service.syncSource('zentao');
    expect(host.sync.mock.calls[0]?.[1]).toMatchObject({
      hostOptions: { allowLoopback: false, allowPrivateNetwork: true }
    });

    const { source: disabled } = await service.upsertSource({ sourceId: 'zentao', allowPrivateNetwork: false });
    expect(disabled.allowPrivateNetwork).toBe(false);
    expect(disabled.allowLoopback).toBe(false);
  });

  it('retries a failed initial sync once its backoff elapses', async () => {
    const clock = { now: new Date('2026-12-25T08:00:00.000Z') };
    const schedulerService = new InboxSourceService({
      appDb,
      workspaceId,
      pluginHost: host as unknown as PluginHostService,
      secretStore: createDbSecretStore(appDb, cipher),
      broadcast: () => undefined,
      now: () => clock.now
    });
    try {
      await schedulerService.upsertSource({
        sourceId: 'zentao',
        config: { baseUrl: 'https://zentao.example.com', executionId: '1' },
        secrets: { token: 'zt-secret-token' }
      });
      host.sync.mockRejectedValueOnce(new PluginHostError('network', 'offline'));
      await expect(schedulerService.syncSource('zentao')).rejects.toMatchObject({ code: 'INTERNAL' });
      const failed = (await schedulerService.listSources()).sources.find((source) => source.id === 'zentao');
      expect(failed).toMatchObject({ status: 'error', consecutiveFailures: 1 });
      expect(failed?.nextRetryAt).toBeTruthy();

      await schedulerService.runScheduledSyncs();
      expect(host.sync).toHaveBeenCalledTimes(1);

      clock.now = new Date(Date.parse(failed?.nextRetryAt ?? '') + 1000);
      host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-25T08:10:00.000Z')]));
      await schedulerService.runScheduledSyncs();
      expect(host.sync).toHaveBeenCalledTimes(2);
      expect((await schedulerService.listSources()).sources.find((source) => source.id === 'zentao')).toMatchObject({
        status: 'synced',
        consecutiveFailures: 0
      });
    } finally {
      schedulerService.dispose();
    }
  });

  it('reclaims stale syncing sources left behind by a crash', async () => {
    const schedulerService = new InboxSourceService({
      appDb,
      workspaceId,
      pluginHost: host as unknown as PluginHostService,
      secretStore: createDbSecretStore(appDb, cipher),
      broadcast: () => undefined,
      now: () => new Date('2026-12-25T08:00:00.000Z')
    });
    try {
      await schedulerService.upsertSource({
        sourceId: 'zentao',
        config: { baseUrl: 'https://zentao.example.com', executionId: '1' },
        secrets: { token: 'zt-secret-token' }
      });
      updateSourceRecord(
        appDb,
        'zentao',
        { status: 'syncing', enabled: true },
        new Date('2026-12-25T08:00:00.000Z')
      );
      host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-25T08:00:00.000Z')]));
      await schedulerService.runScheduledSyncs();
      expect(host.sync).toHaveBeenCalledTimes(1);
      expect((await schedulerService.listSources()).sources.find((source) => source.id === 'zentao')).toMatchObject({
        status: 'synced'
      });
    } finally {
      schedulerService.dispose();
    }
  });

  it('keeps the committed since watermark and resumes from nextCursor at the page cap', async () => {
    await configureZentao();
    host.sync.mockResolvedValueOnce(
      syncResult([item('1', '2026-12-20T10:00:00.000Z')], {
        hasMore: true,
        nextCursor: '51',
        pages: 50
      })
    );
    const partial = await service.syncSource('zentao');
    expect(partial).toMatchObject({ truncated: true, pages: 50, stored: 1 });
    expect(partial.warning).toContain('截断');
    let record = getSourceRecord(appDb, 'zentao');
    expect(record?.cursorJson).toMatchObject({
      pendingCursor: '51',
      pendingSince: '2026-12-20T10:00:00.000Z'
    });
    expect(record?.cursorJson).not.toHaveProperty('since');

    host.sync.mockResolvedValueOnce(syncResult([item('2', '2026-12-21T10:00:00.000Z')], { pages: 2 }));
    const completed = await service.syncSource('zentao');
    expect(completed.truncated).toBeUndefined();
    expect(host.sync.mock.calls[1]?.[1]).toMatchObject({ cursor: '51', mode: 'full' });
    expect(host.sync.mock.calls[1]?.[1]).not.toHaveProperty('since');
    record = getSourceRecord(appDb, 'zentao');
    expect(record?.cursorJson).toMatchObject({ since: '2026-12-21T10:00:00.000Z' });
    expect(record?.cursorJson).not.toHaveProperty('pendingCursor');
    expect(record?.cursorJson).not.toHaveProperty('pendingSince');

    host.sync.mockResolvedValueOnce(syncResult([item('3', '2026-12-22T10:00:00.000Z')]));
    await service.syncSource('zentao');
    expect(host.sync.mock.calls[2]?.[1]).toMatchObject({
      mode: 'incremental',
      since: '2026-12-21T10:00:00.000Z'
    });
  });

  it('single-flights concurrent syncs for the same source', async () => {
    await configureZentao();
    let resolveSync: ((value: unknown) => void) | null = null;
    host.sync.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSync = resolve;
        })
    );
    const pending = service.syncSource('zentao');
    await expect(service.syncSource('zentao')).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(service.syncSource('zentao', 'full')).rejects.toMatchObject({ code: 'CONFLICT' });
    resolveSync?.(syncResult([]));
    const result: SourceSyncOutput = await pending;
    expect(result.stored).toBe(0);
  });

  it('ignores/restores items and scopes listings by workspace', async () => {
    await configureZentao();
    host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-20T10:00:00.000Z')]));
    await service.syncSource('zentao');
    const target = service.listItems().items[0];
    expect(target).toBeDefined();
    service.ignoreItem(target!.id);
    expect(service.listItems().items).toHaveLength(0);
    expect(service.listItems({ includeIgnored: true }).items[0]?.ignoredAt).not.toBeNull();
    service.restoreItem(target!.id);
    expect(service.listItems().items).toHaveLength(1);

    const { createWorkspace } = await import('../../src/main/db/repos/workspaces');
    const otherWorkspaceId = createWorkspace(appDb, { name: 'Other' }).id;
    ensureDefaultSources(appDb, otherWorkspaceId);
    const otherService = new InboxSourceService({
      appDb,
      workspaceId: otherWorkspaceId,
      pluginHost: host as unknown as PluginHostService,
      secretStore: createDbSecretStore(appDb, cipher),
      broadcast: () => undefined
    });
    expect(otherService.listItems().items).toHaveLength(0);
    expect(() => otherService.getItemDto(target!.id)).toThrow('收件箱条目不存在');
    otherService.dispose();
  });
});
