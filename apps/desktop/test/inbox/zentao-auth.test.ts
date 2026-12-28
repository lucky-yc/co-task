import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '@cotask/core';
import { openAppDatabase, requireDb, type AppDatabase } from '../../src/main/db/database';
import { ensureCollaborationSeed } from '../../src/main/db/seed';
import { secrets } from '../../src/main/db/schema';
import { getSourceRecord } from '../../src/main/db/repos/inbox';
import type { PluginHostService } from '../../src/main/services/plugin-host-service';
import { createDbSecretStore, sourceSecretRef, type SecretCipher } from '../../src/main/services/inbox/secret-store';
import { ensureDefaultSources, InboxSourceService } from '../../src/main/services/inbox/sources-service';
import { loginZentaoWithPassword } from '../../src/main/services/inbox/zentao-auth';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

const TEST_ACCOUNT = 'tester';
const TEST_PASSWORD = 'FakePass!ZentaoTest#2026';
const TEST_TOKEN = 'mock-zt-token-ZentaoTest-2026';
const SEED_ACCOUNT = 'seed-account';
const SEED_PASSWORD = 'SeedPass!ZentaoTest#2026';
const UPSTREAM_MARKER = 'upstream-secret-body-marker';

class ReverseCipher implements SecretCipher {
  available = true;
  async isEncryptionAvailable(): Promise<boolean> {
    return this.available;
  }
  async encryptString(plain: string): Promise<Buffer> {
    return Buffer.from(plain.split('').reverse().join(''), 'utf8');
  }
  async decryptString(encrypted: Buffer): Promise<string> {
    return encrypted.toString('utf8').split('').reverse().join('');
  }
}

interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

interface Reply {
  status?: number;
  body?: string;
  location?: string;
}

function readTreeBytes(root: string): Buffer {
  const chunks: Buffer[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else chunks.push(readFileSync(full));
    }
  };
  walk(root);
  return Buffer.concat(chunks);
}

async function expectLoginError(promise: Promise<unknown>, code: AppError['code'], message: string): Promise<AppError> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, 'expected login to reject').toBeInstanceOf(AppError);
  const appError = caught as AppError;
  expect(appError.code).toBe(code);
  expect(appError.message).toBe(message);
  expect(appError.message).not.toContain(TEST_PASSWORD);
  expect(appError.message).not.toContain(TEST_TOKEN);
  expect(appError.message).not.toContain(UPSTREAM_MARKER);
  return appError;
}

describe('ZenTao controlled login (POST /tokens only)', () => {
  let tempDir: string;
  let appDb: AppDatabase;
  let workspaceId: string;
  let cipher: ReverseCipher;
  let service: InboxSourceService;
  let broadcasts: string[][];
  let server: Server;
  let baseUrl: string;
  let requests: RecordedRequest[];
  let reply: Reply;
  const fakeHost = {
    sync: async () => ({}),
    testConnection: async () => ({ ok: true }),
    ping: async () => ({ service: 'plugin-host' as const }),
    cancelPending: () => undefined,
    dispose: () => undefined
  } as unknown as PluginHostService;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'cotask-zentao-auth-test-'));
    appDb = openAppDatabase({ dataDir: tempDir, migrationsFolder });
    expect(appDb.status).toBe('ready');
    workspaceId = ensureCollaborationSeed(appDb).workspaceId;
    cipher = new ReverseCipher();
    broadcasts = [];
    repliesReset();
    service = new InboxSourceService({
      appDb,
      workspaceId,
      pluginHost: fakeHost,
      secretStore: createDbSecretStore(appDb, cipher),
      broadcast: (scopes) => broadcasts.push([...scopes]),
      log: () => undefined,
      now: () => new Date('2026-12-26T09:30:00.000Z')
    });
    ensureDefaultSources(appDb, workspaceId, new Date('2026-12-26T09:30:00.000Z'));

    requests = [];
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        requests.push({
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
        if (reply.location !== undefined) {
          res.writeHead(302, { location: reply.location });
          res.end();
          return;
        }
        const status = reply.status ?? 200;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(reply.body ?? JSON.stringify({ token: TEST_TOKEN }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    service.dispose();
    appDb.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    rmSync(tempDir, { recursive: true, force: true });
  });

  function repliesReset(): void {
    reply = {};
  }

  async function configure(options: { basePath?: string; allowLoopback?: boolean; allowPrivateNetwork?: boolean } = {}) {
    const basePath = options.basePath ?? '/zentao';
    await service.upsertSource({
      sourceId: 'zentao',
      config: {
        baseUrl: `${baseUrl}${basePath}`,
        authMode: 'password',
        account: SEED_ACCOUNT,
        executionId: '1'
      },
      secrets: { password: SEED_PASSWORD },
      allowLoopback: options.allowLoopback ?? true,
      allowPrivateNetwork: options.allowPrivateNetwork ?? false
    });
    broadcasts.length = 0;
  }

  function login(account = TEST_ACCOUNT, password = TEST_PASSWORD) {
    return loginZentaoWithPassword(service, { sourceId: 'zentao', account, password });
  }

  it('posts once to the exact normalized tokens endpoint and stores only an encrypted token', async () => {
    await configure({ basePath: '/zentao' });
    const result = await login(`  ${TEST_ACCOUNT}  `, TEST_PASSWORD);
    expect(result).toEqual({ ok: true });
    expect(Object.keys(result)).toEqual(['ok']);
    expect(JSON.stringify(result)).not.toContain(TEST_TOKEN);
    expect(JSON.stringify(result)).not.toContain(TEST_PASSWORD);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: '/zentao/api.php/v1/tokens'
    });
    expect(requests[0]?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(requests[0]?.body ?? '{}')).toEqual({ account: TEST_ACCOUNT, password: TEST_PASSWORD });
    expect(requests[0]?.headers['token']).toBeUndefined();
    expect(requests[0]?.headers['authorization']).toBeUndefined();
    expect(broadcasts).toEqual([['inbox']]);

    const ref = sourceSecretRef('zentao', 'token');
    await expect(service.getSecretStore().getSecret(ref)).resolves.toBe(TEST_TOKEN);
    const rows = requireDb(appDb).select().from(secrets).all();
    expect(rows).toHaveLength(2);
    const tokenRow = rows.find((row) => row.ref === ref);
    expect(tokenRow).toBeDefined();
    expect(tokenRow?.ciphertext).not.toContain(TEST_TOKEN);
    expect(tokenRow?.ciphertext).not.toContain(TEST_PASSWORD);
    expect(Buffer.from(tokenRow?.ciphertext ?? '', 'base64').toString('utf8')).not.toContain(TEST_TOKEN);

    const record = getSourceRecord(appDb, 'zentao');
    expect(record?.secretRefsJson).toMatchObject({ token: ref, password: sourceSecretRef('zentao', 'password') });
    expect(JSON.stringify(record)).not.toContain(TEST_TOKEN);
    expect(JSON.stringify(record)).not.toContain(TEST_PASSWORD);
    expect(JSON.stringify(record)).not.toContain(SEED_PASSWORD);
    const listed = await service.listSources();
    const dto = listed.sources.find((source) => source.id === 'zentao');
    expect(dto?.secretConfigured).toEqual(['password', 'token']);
    expect(JSON.stringify(listed)).not.toContain(TEST_TOKEN);
    expect(JSON.stringify(listed)).not.toContain(TEST_PASSWORD);
    expect(JSON.stringify(listed)).not.toContain(SEED_PASSWORD);

    const dbBytes = readTreeBytes(tempDir);
    expect(dbBytes.includes(Buffer.from(TEST_TOKEN))).toBe(false);
    expect(dbBytes.includes(Buffer.from(TEST_PASSWORD))).toBe(false);

    requests.length = 0;
    await configure({ basePath: '/zentao/api.php/v1' });
    await expect(login()).resolves.toEqual({ ok: true });
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      'POST /zentao/api.php/v1/tokens'
    ]);
  });

  it('requires explicit loopback opt-in even when allowPrivateNetwork is enabled', async () => {
    await configure({ allowLoopback: false, allowPrivateNetwork: true });
    await expectLoginError(login(), 'VALIDATION_FAILED', '禅道 API 地址未通过出网安全校验');
    expect(requests).toEqual([]);
    await expect(service.getSecretStore().getSecret(sourceSecretRef('zentao', 'token'))).resolves.toBeNull();
  });

  it('rejects non-ZenTao sources and invalid/missing inputs without any network call', async () => {
    await expect(loginZentaoWithPassword(service, { sourceId: 'github', account: TEST_ACCOUNT, password: TEST_PASSWORD }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED', message: '仅禅道数据源支持账号登录' });
    await expect(loginZentaoWithPassword(service, { sourceId: 'zentao', account: TEST_ACCOUNT, password: TEST_PASSWORD }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED', message: '请先保存禅道 API 地址后再登录' });
    await configure();
    await expectLoginError(login('   ', TEST_PASSWORD), 'VALIDATION_FAILED', '请输入禅道账号和密码');
    await expectLoginError(login(TEST_ACCOUNT, ''), 'VALIDATION_FAILED', '请输入禅道账号和密码');
    expect(requests).toEqual([]);
  });

  it('maps HTTP login failures to fixed Chinese messages without leaking upstream bodies', async () => {
    await configure();
    const cases: Array<[number, string]> = [
      [401, '禅道账号或密码错误，或该账号无权登录'],
      [403, '禅道账号或密码错误，或该账号无权登录'],
      [404, '禅道站点未开启 REST API v1 登录接口，请确认地址与站点版本'],
      [405, '禅道站点未开启 REST API v1 登录接口，请确认地址与站点版本'],
      [429, '禅道登录接口限流，请稍后重试'],
      [500, '禅道登录失败，请检查地址与接口配置']
    ];
    for (const [status, message] of cases) {
      repliesReset();
      requests.length = 0;
      reply = { status, body: JSON.stringify({ error: UPSTREAM_MARKER, password: TEST_PASSWORD }) };
      await expectLoginError(login(), 'VALIDATION_FAILED', message);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.method).toBe('POST');
      expect(requests[0]?.url).toBe('/zentao/api.php/v1/tokens');
      await expect(service.getSecretStore().getSecret(sourceSecretRef('zentao', 'token'))).resolves.toBeNull();
    }
  });

  it('rejects malformed, empty, oversized or non-string token responses without saving anything', async () => {
    await configure();
    const bodies = [
      '{"token":"',
      '{}',
      '{"token":"   "}',
      '{"token":123}',
      '{"token":null}',
      JSON.stringify({ token: `${TEST_TOKEN}${'x'.repeat(70_000)}` })
    ];
    for (const body of bodies) {
      repliesReset();
      requests.length = 0;
      reply = { status: 200, body };
      await expectLoginError(login(), 'VALIDATION_FAILED', '禅道登录响应格式异常，未获取到 Token');
      expect(requests).toHaveLength(1);
      await expect(service.getSecretStore().getSecret(sourceSecretRef('zentao', 'token'))).resolves.toBeNull();
    }
    await expect(service.getSecretStore().getSecret(sourceSecretRef('zentao', 'token'))).resolves.toBeNull();
  });

  it('rejects redirects on the login POST without following them', async () => {
    await configure();
    reply = { location: '/zentao/api.php/v1/redirected' };
    await expectLoginError(
      login(),
      'VALIDATION_FAILED',
      '无法连接禅道登录接口，请检查地址、网络或回环/私网放行设置'
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/zentao/api.php/v1/tokens');
    await expect(service.getSecretStore().getSecret(sourceSecretRef('zentao', 'token'))).resolves.toBeNull();
  });

  it('fails safely when the OS secret store is unavailable', async () => {
    await configure();
    cipher.available = false;
    await expectLoginError(login(), 'INTERNAL', '系统安全存储不可用，无法保存禅道 Token');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/zentao/api.php/v1/tokens');
    const record = getSourceRecord(appDb, 'zentao');
    expect(record?.secretRefsJson ?? {}).not.toHaveProperty('token');
    expect(JSON.stringify(record)).not.toContain(TEST_TOKEN);
    expect(JSON.stringify(record)).not.toContain(TEST_PASSWORD);
    expect(JSON.stringify(record)).not.toContain(SEED_PASSWORD);
  });
});
