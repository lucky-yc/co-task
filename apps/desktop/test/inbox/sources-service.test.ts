import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { SourceSyncOutput } from '@cotask/core';
import { PluginHostError, type PluginHostService, type PluginHostSyncInput } from '../../src/main/services/plugin-host-service';
import { openAppDatabase, requireDb, type AppDatabase } from '../../src/main/db/database';
import { secrets } from '../../src/main/db/schema';
import { ensureCollaborationSeed } from '../../src/main/db/seed';
import { createDbSecretStore, sourceSecretRef, type SecretCipher } from '../../src/main/services/inbox/secret-store';
import { createSourceRecord, getSourceRecord, updateSourceRecord } from '../../src/main/db/repos/inbox';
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

interface LoginServer {
  baseUrl: string;
  requests: Array<{ method: string; url: string; body: Record<string, unknown> }>;
  setTokens: (tokens: string[]) => void;
  setFailure: (status: number | null) => void;
  close: () => Promise<void>;
}

async function startLoginServer(): Promise<LoginServer> {
  const requests: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
  let tokens = ['fresh-token'];
  let failureStatus: number | null = null;
  let counter = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed: Record<string, unknown> = {};
      try {
        const value: unknown = JSON.parse(raw);
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
          parsed = value as Record<string, unknown>;
        }
      } catch {
        parsed = {};
      }
      requests.push({ method: req.method ?? '', url: req.url ?? '', body: parsed });
      if (req.url !== '/zentao/api.php/v1/tokens') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found' }));
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'method_not_allowed' }));
        return;
      }
      if (failureStatus !== null) {
        res.writeHead(failureStatus, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'login_failed' }));
        return;
      }
      const token = tokens[Math.min(counter, tokens.length - 1)] ?? tokens[0] ?? 'fresh-token';
      counter += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ token }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    baseUrl,
    requests,
    setTokens: (next) => {
      tokens = next;
      counter = 0;
    },
    setFailure: (status) => {
      failureStatus = status;
    },
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  };
}

describe('inbox sources service', () => {
  let tempDir: string;
  let appDb: AppDatabase;
  let workspaceId: string;
  let cipher: FakeCipher;
  let host: FakeHost;
  let service: InboxSourceService;
  let broadcasts: string[][];
  let notifications: Array<Record<string, unknown>>;
  const loginServers: LoginServer[] = [];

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

  afterEach(async () => {
    service.dispose();
    appDb.close();
    while (loginServers.length > 0) {
      await loginServers.pop()?.close();
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function configureZentao(extra: Record<string, unknown> = {}) {
    return service.upsertSource({
      sourceId: 'zentao',
      config: { baseUrl: 'https://zentao.example.com', authMode: 'token', executionId: '1' },
      secrets: { token: 'zt-secret-token' },
      allowLoopback: true,
      ...extra
    });
  }

  async function startServer(): Promise<LoginServer> {
    const server = await startLoginServer();
    loginServers.push(server);
    return server;
  }

  async function configureZentaoPassword(
    server: LoginServer,
    extraConfig: Record<string, unknown> = {},
    extraInput: Record<string, unknown> = {}
  ) {
    return service.upsertSource({
      sourceId: 'zentao',
      config: { baseUrl: `${server.baseUrl}/zentao`, account: 'tester', ...extraConfig },
      secrets: { password: 'pw-secret-1' },
      allowLoopback: true,
      ...extraInput
    });
  }

  it('seeds the two built-in sources and exposes manifest metadata', async () => {
    const { sources } = await service.listSources();
    expect(sources.map((source) => source.id)).toEqual(['zentao', 'github']);
    expect(sources.map((source) => source.pluginId)).toEqual(['zentao', 'github-issues']);
    expect(sources.find((source) => source.id === 'zentao')).toMatchObject({
      status: 'idle',
      secretKeys: ['password', 'token'],
      secretConfigured: [],
      fieldMapping: {},
      allowLoopback: false
    });
    expect(sources.find((source) => source.id === 'github')?.fieldMapping).toMatchObject({
      labels: 'labels',
      body: 'body'
    });
  });

  it('removes legacy Feishu Bitable sources and their encrypted secrets on startup seeding', async () => {
    const ref = sourceSecretRef('feishu', 'appSecret');
    await service.getSecretStore().setSecret(ref, 'source', 'legacy-secret');
    createSourceRecord(
      appDb,
      {
        id: 'feishu',
        workspaceId,
        pluginId: 'feishu-bitable',
        name: '飞书多维表格',
        config: { baseUrl: 'https://open.feishu.cn/open-apis' },
        secretRefs: { appSecret: ref },
        pollInterval: 900,
        fieldMapping: { title: 'fields.Title' }
      },
      new Date('2026-12-25T08:00:00.000Z')
    );
    ensureDefaultSources(appDb, workspaceId, new Date('2026-12-25T08:00:00.000Z'));
    expect(getSourceRecord(appDb, 'feishu')).toBeUndefined();
    await expect(service.getSecretStore().hasSecret(ref)).resolves.toBe(false);
    expect(requireDb(appDb).select().from(secrets).where(eq(secrets.ref, ref)).all()).toEqual([]);
    expect((await service.listSources()).sources.map((source) => source.id)).toEqual(['zentao', 'github']);
  });

  it('stores API token encrypted in token mode and never returns secret values in DTOs or errors', async () => {
    const { source } = await configureZentao();
    expect(source.secretConfigured).toEqual(['token']);
    expect(source.config).toEqual({
      baseUrl: 'https://zentao.example.com',
      authMode: 'token',
      executionId: '1'
    });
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
      code: 'VALIDATION_FAILED',
      message: expect.stringContaining('API Token')
    });
  });

  it('passes only baseUrl, token, executionId list and pageSize to the ZenTao plugin, defaulting executionId away', async () => {
    await configureZentao({
      config: {
        baseUrl: 'https://zentao.example.com',
        authMode: 'token',
        executionId: ' 1, 2 ',
        pageSize: 50
      }
    });
    host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-20T10:00:00.000Z')]));
    await service.syncSource('zentao');
    expect(host.sync.mock.calls[0]?.[1]).toMatchObject({
      config: {
        baseUrl: 'https://zentao.example.com',
        token: 'zt-secret-token',
        executionId: '1, 2',
        pageSize: 50
      }
    });
    const actualConfig = host.sync.mock.calls[0]?.[1].config ?? {};
    expect(Object.keys(actualConfig).sort()).toEqual(['baseUrl', 'executionId', 'pageSize', 'token']);

    await service.upsertSource({
      sourceId: 'zentao',
      config: { executionId: null, pageSize: null }
    });
    host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-20T10:00:00.000Z')]));
    await service.syncSource('zentao');
    const defaultConfig = host.sync.mock.calls[1]?.[1].config ?? {};
    expect(defaultConfig).toEqual({ baseUrl: 'https://zentao.example.com', token: 'zt-secret-token' });
  });

  it('rejects missing required config, invalid auth mode and unknown fields', async () => {
    await expect(
      service.upsertSource({
        sourceId: 'zentao',
        config: { baseUrl: 'https://zentao.example.com', authMode: 'password' }
      })
    ).rejects.toThrow('缺少必填配置：禅道账号、禅道密码');
    await expect(
      service.upsertSource({
        sourceId: 'zentao',
        config: { baseUrl: 'https://zentao.example.com', authMode: 'password', account: 'tester' }
      })
    ).rejects.toThrow('缺少必填配置：禅道密码');
    await expect(
      service.upsertSource({
        sourceId: 'zentao',
        config: { baseUrl: 'https://zentao.example.com', authMode: 'token' }
      })
    ).rejects.toThrow('缺少必填配置：API Token');
    await expect(
      service.upsertSource({
        sourceId: 'zentao',
        config: { baseUrl: 'https://zentao.example.com', authMode: 'password', account: 'tester', bogus: 'x' },
        secrets: { password: 'pw' }
      })
    ).rejects.toThrow('未知配置项');
    await expect(
      service.upsertSource({
        sourceId: 'zentao',
        config: { baseUrl: 'https://zentao.example.com', authMode: 'password', account: 'tester' },
        secrets: { other: 'x' }
      })
    ).rejects.toThrow('未知凭据项');
    await expect(
      service.upsertSource({
        sourceId: 'zentao',
        config: { baseUrl: 'https://zentao.example.com', authMode: 'magic', account: 'tester' },
        secrets: { password: 'pw' }
      })
    ).rejects.toThrow('认证方式无效');
    await expect(
      service.upsertSource({
        sourceId: 'zentao',
        config: { baseUrl: null, authMode: 'token' },
        secrets: { token: 'zt-secret-token' }
      })
    ).rejects.toThrow('缺少必填配置：baseUrl');

    const inferredToken = await service.upsertSource({
      sourceId: 'zentao',
      config: { baseUrl: 'https://zentao.example.com' },
      secrets: { token: 'zt-secret-token' }
    });
    expect(inferredToken.source.secretConfigured).toEqual(['token']);
    await expect(
      service.upsertSource({ sourceId: 'zentao', config: { authMode: 'token' }, secrets: { token: null } })
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringContaining('API Token')
    });
    expect(service.getSourceRecordForWorkspace('zentao').pluginId).toBe('zentao');
  });

  it('infers password login by default from account and encrypted password', async () => {
    const server = await startServer();
    const saved = await service.upsertSource({
      sourceId: 'zentao',
      config: { baseUrl: `${server.baseUrl}/zentao`, account: 'tester', executionId: '1' },
      secrets: { password: 'pw-secret-1' },
      allowLoopback: true
    });
    expect(saved.source.secretConfigured).toEqual(['password']);
    expect(saved.source.config).toMatchObject({ account: 'tester', executionId: '1' });
    expect(JSON.stringify(saved.source)).not.toContain('pw-secret-1');
    expect(server.requests).toEqual([]);
  });

  it('auto logs in when password mode has no cached token and reuses the encrypted token afterwards', async () => {
    const server = await startServer();
    await configureZentaoPassword(server, { executionId: '1' });
    expect(server.requests).toEqual([]);
    expect((await service.listSources()).sources.find((source) => source.id === 'zentao')?.secretConfigured).toEqual([
      'password'
    ]);

    host.testConnection.mockResolvedValueOnce({ ok: true });
    await expect(service.testSource('zentao')).resolves.toEqual({ ok: true });
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatchObject({
      method: 'POST',
      url: '/zentao/api.php/v1/tokens',
      body: { account: 'tester', password: 'pw-secret-1' }
    });
    const [, testConfig] = host.testConnection.mock.calls[0] ?? [];
    expect(testConfig).toEqual({
      baseUrl: `${server.baseUrl}/zentao`,
      token: 'fresh-token',
      account: 'tester',
      executionId: '1'
    });
    expect(JSON.stringify(testConfig)).not.toContain('pw-secret-1');
    await expect(service.getSecretStore().getSecret(sourceSecretRef('zentao', 'token'))).resolves.toBe('fresh-token');
    const dto = (await service.listSources()).sources.find((source) => source.id === 'zentao');
    expect(dto?.secretConfigured).toEqual(['password', 'token']);
    expect(JSON.stringify(dto)).not.toContain('fresh-token');
    expect(JSON.stringify(dto)).not.toContain('pw-secret-1');
    expect(JSON.stringify(service.listItems())).not.toContain('pw-secret-1');

    host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-20T10:00:00.000Z')]));
    await expect(service.syncSource('zentao')).resolves.toMatchObject({ stored: 1 });
    expect(server.requests).toHaveLength(1);
    expect(host.sync.mock.calls[0]?.[1].config).toMatchObject({ token: 'fresh-token', account: 'tester' });

    server.setTokens(['token-after-change']);
    await service.upsertSource({ sourceId: 'zentao', secrets: { password: 'pw-secret-2' } });
    expect(
      (await service.listSources()).sources.find((source) => source.id === 'zentao')?.secretConfigured
    ).toEqual(['password']);
    host.testConnection.mockResolvedValueOnce({ ok: true });
    await expect(service.testSource('zentao')).resolves.toEqual({ ok: true });
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]?.body).toEqual({ account: 'tester', password: 'pw-secret-2' });
    expect(host.testConnection.mock.calls[1]?.[1]).toMatchObject({ token: 'token-after-change' });
  });

  it('auto refreshes an expired token once on sync and once on testConnection when enabled', async () => {
    const server = await startServer();
    server.setTokens(['token-1', 'token-2', 'token-3']);
    await configureZentaoPassword(server);

    host.testConnection.mockResolvedValueOnce({ ok: true });
    await expect(service.testSource('zentao')).resolves.toEqual({ ok: true });
    expect(host.testConnection.mock.calls[0]?.[1]).toMatchObject({ token: 'token-1' });
    expect(server.requests).toHaveLength(1);

    host.sync.mockRejectedValueOnce(new PluginHostError('auth_expired', 'expired'));
    host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-20T10:00:00.000Z')]));
    await expect(service.syncSource('zentao')).resolves.toMatchObject({ stored: 1 });
    expect(server.requests).toHaveLength(2);
    expect(server.requests[1]?.body).toEqual({ account: 'tester', password: 'pw-secret-1' });
    expect(host.sync.mock.calls).toHaveLength(2);
    expect(host.sync.mock.calls[0]?.[1].config).toMatchObject({ token: 'token-1' });
    expect(host.sync.mock.calls[1]?.[1].config).toMatchObject({ token: 'token-2' });
    expect((await service.listSources()).sources.find((source) => source.id === 'zentao')).toMatchObject({
      status: 'synced',
      consecutiveFailures: 0,
      lastError: null
    });

    host.testConnection.mockRejectedValueOnce(new PluginHostError('auth_expired', 'expired'));
    host.testConnection.mockResolvedValueOnce({ ok: true });
    await expect(service.testSource('zentao')).resolves.toEqual({ ok: true });
    expect(server.requests).toHaveLength(3);
    expect(host.testConnection.mock.calls[2]?.[1]).toMatchObject({ token: 'token-3' });
  });

  it('does not refresh automatically when autoRefreshToken is disabled', async () => {
    const server = await startServer();
    await configureZentaoPassword(server, { authMode: 'password', autoRefreshToken: false });
    host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-20T10:00:00.000Z')]));
    await service.syncSource('zentao');
    expect(server.requests).toHaveLength(1);

    host.sync.mockRejectedValueOnce(new PluginHostError('auth_expired', 'expired', { status: 401 }));
    await expect(service.syncSource('zentao')).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(server.requests).toHaveLength(1);
    expect(host.sync.mock.calls).toHaveLength(2);
    expect((await service.listSources()).sources.find((source) => source.id === 'zentao')).toMatchObject({
      status: 'error',
      consecutiveFailures: 1,
      lastError: { code: 'auth_expired' }
    });
  });

  it('records auth_expired without looping when refresh login fails or the retried call still fails', async () => {
    const server = await startServer();
    server.setTokens(['token-1', 'token-2']);
    await configureZentaoPassword(server);
    host.sync.mockResolvedValueOnce(syncResult([item('1', '2026-12-20T10:00:00.000Z')]));
    await service.syncSource('zentao');
    expect(server.requests).toHaveLength(1);

    server.setFailure(401);
    host.sync.mockRejectedValueOnce(new PluginHostError('auth_expired', 'expired'));
    await expect(service.syncSource('zentao')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: '禅道账号或密码错误，或该账号无权登录'
    });
    expect(server.requests).toHaveLength(2);
    expect(host.sync).toHaveBeenCalledTimes(2);
    expect((await service.listSources()).sources.find((source) => source.id === 'zentao')).toMatchObject({
      status: 'error',
      consecutiveFailures: 1,
      lastError: { code: 'auth_expired' }
    });
    await expect(service.getSecretStore().getSecret(sourceSecretRef('zentao', 'token'))).resolves.toBe('token-1');

    server.setFailure(null);
    server.setTokens(['token-3']);
    host.sync.mockRejectedValueOnce(new PluginHostError('auth_expired', 'expired'));
    host.sync.mockRejectedValueOnce(new PluginHostError('auth_expired', 'still expired'));
    await expect(service.syncSource('zentao')).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(server.requests).toHaveLength(3);
    expect(host.sync.mock.calls.slice(-2).map((call) => call[1].config)).toMatchObject([
      { token: 'token-1' },
      { token: 'token-3' }
    ]);
    expect((await service.listSources()).sources.find((source) => source.id === 'zentao')).toMatchObject({
      status: 'error',
      consecutiveFailures: 2,
      lastError: { code: 'auth_expired' }
    });
  });

  it('records auth_expired when the initial password login fails instead of leaking upstream details', async () => {
    const server = await startServer();
    server.setFailure(401);
    await configureZentaoPassword(server);
    await expect(service.syncSource('zentao')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: '禅道账号或密码错误，或该账号无权登录'
    });
    expect(server.requests).toHaveLength(1);
    expect(host.sync).not.toHaveBeenCalled();
    const failed = (await service.listSources()).sources.find((source) => source.id === 'zentao');
    expect(failed).toMatchObject({
      status: 'error',
      consecutiveFailures: 1,
      lastError: { code: 'auth_expired' }
    });
    expect(JSON.stringify(failed)).not.toContain('pw-secret-1');
    await expect(service.testSource('zentao')).resolves.toEqual({
      ok: false,
      message: '禅道账号或密码错误，或该账号无权登录'
    });
    expect(server.requests).toHaveLength(2);
  });

  it('reports encryption unavailability instead of storing plaintext', async () => {
    cipher.available = false;
    await expect(configureZentao()).rejects.toThrow('系统安全存储不可用');
    const store = createDbSecretStore(appDb, cipher);
    await expect(store.setSecret('source:x:token', 'source', 'plain')).rejects.toThrow('系统安全存储不可用');
  });

  it('syncs items, dedupes by triple, maps GitHub fields and persists cursors', async () => {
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
    expect(broadcasts.some((scopes) => scopes.includes('inbox'))).toBe(true);

    await expect(
      service.updateFieldMapping('zentao', { title: 'fields.Title', priority: 'fields.Priority' })
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      message: '禅道数据源不支持字段映射配置'
    });

    await service.upsertSource({
      sourceId: 'github',
      config: { owner: 'acme', repo: 'demo' },
      secrets: { token: 'gh-secret-token' }
    });
    host.sync.mockResolvedValueOnce(
      syncResult([
        {
          sourceId: 'github-issues',
          externalId: 'github:1',
          fingerprint: 'fp-g1',
          title: '原始标题',
          status: 'open',
          updatedAt: '2026-12-20T10:00:00.000Z',
          raw: { id: 1, title: '原始标题', fields: { Title: '映射标题', Priority: '高' } }
        }
      ])
    );
    await service.syncSource('github');
    const mapped = await service.updateFieldMapping('github', {
      title: 'fields.Title',
      priority: 'fields.Priority'
    });
    expect(mapped.remappedItems).toBe(1);
    const githubItem = service.listItems({ sourceId: 'github' }).items.find((entry) => entry.externalId === 'github:1');
    expect(githubItem).toMatchObject({ title: '映射标题', priority: 'high' });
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
      config: { baseUrl: 'https://zentao.example.com', authMode: 'token', executionId: '1' },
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
        config: { baseUrl: 'https://zentao.example.com', authMode: 'token', executionId: '1' },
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
        config: { baseUrl: 'https://zentao.example.com', authMode: 'token', executionId: '1' },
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

  it('resets the ZenTao cursor when execution scope config changes', async () => {
    await configureZentao();
    updateSourceRecord(
      appDb,
      'zentao',
      { cursorJson: { since: '2026-12-20T10:00:00.000Z', pendingCursor: 'i:1:2' }, status: 'synced' },
      new Date('2026-12-25T08:00:00.000Z')
    );
    await service.upsertSource({ sourceId: 'zentao', config: { executionId: '1, 2' } });
    const record = getSourceRecord(appDb, 'zentao');
    expect(record?.cursorJson).toBeNull();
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
