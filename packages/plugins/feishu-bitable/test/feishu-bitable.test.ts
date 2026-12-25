import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DataSourceManifestSchema,
  PluginError,
  fingerprintOf,
  runPluginSync,
  type PluginContext
} from '@cotast/plugin-sdk';
import { PLUGIN_ID, manifest, plugin } from '../src/index.js';
import { clearTenantTokenCacheForTests } from '../src/adapter.js';

const T0 = 1766100000000;

const RECORDS = [
  {
    record_id: 'rec1',
    fields: {
      Title: '整理周报',
      Status: '进行中',
      Assignee: [
        { name: '张三', id: 'ou_1' },
        { name: '李四', id: 'ou_2' }
      ],
      DueDate: 1767225600000,
      Link: { link: 'https://example.feishu.cn/record/rec1', text: '打开' }
    },
    last_modified_time: T0
  },
  {
    record_id: 'rec2',
    fields: {
      Title: '提交报销',
      Status: '已完成',
      Assignee: [{ id: 'ou_3' }]
    },
    last_modified_time: String(T0 + 100_000)
  },
  {
    record_id: 'rec3',
    fields: {
      Status: '待处理',
      Assignee: []
    },
    last_modified_time: T0 + 200_000
  },
  {
    record_id: 'rec4',
    fields: {
      Title: '发布计划',
      Status: 'unknown-status',
      Assignee: [{ name: '王五' }]
    },
    last_modified_time: T0 + 300_000
  },
  {
    record_id: 'rec5',
    fields: {
      Title: '需求评审',
      Status: 'open',
      Assignee: [{ name: '赵六' }]
    },
    last_modified_time: T0 - 100_000
  }
];

let server: Server;
let port: number;
let tokenRequestCount = 0;

function writeJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      data += chunk;
    });
    req.on('end', () => resolve(data));
  });
}

function tokenForAppId(appId: string): string {
  switch (appId) {
    case 'cli_expired':
      return 't-expired';
    case 'cli_rate_limit':
      return 't-rate-limit';
    case 'cli_schema_error':
      return 't-schema-error';
    case 'cli_bad_json':
      return 't-bad-json';
    case 'cli_unknown_error':
      return 't-unknown-error';
    default:
      return 't-mock-valid';
  }
}

beforeEach(() => {
  tokenRequestCount = 0;
  clearTenantTokenCacheForTests();
});

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'POST' && url.pathname === '/auth/v3/tenant_access_token/internal') {
      tokenRequestCount += 1;
      void readBody(req).then((raw) => {
        let body: { app_id?: string; app_secret?: string };
        try {
          body = JSON.parse(raw) as { app_id?: string; app_secret?: string };
        } catch {
          writeJson(res, 400, { code: 10003, msg: 'invalid json' });
          return;
        }
        if (body.app_secret === 'bad-secret') {
          writeJson(res, 401, { code: 99991663, msg: 'invalid app_secret' });
          return;
        }
        if (body.app_secret === 'no-token-secret') {
          writeJson(res, 200, { code: 0, msg: 'ok', expire: 7200 });
          return;
        }
        if (body.app_secret === 'error-secret') {
          writeJson(res, 200, { code: 10003, msg: 'unknown app error' });
          return;
        }
        if (body.app_secret === 'rate-limit-secret') {
          writeJson(res, 429, { code: 1254290, msg: 'too many request' }, { 'retry-after': '1' });
          return;
        }
        if (body.app_secret !== 'valid-secret') {
          writeJson(res, 401, { code: 99991663, msg: 'invalid app' });
          return;
        }
        const appId = body.app_id ?? 'cli_mock_app';
        writeJson(res, 200, {
          code: 0,
          msg: 'ok',
          tenant_access_token: tokenForAppId(appId),
          expire: 7200
        });
      });
      return;
    }

    const searchMatch = /^\/bitable\/v1\/apps\/([^/]+)\/tables\/([^/]+)\/records\/search$/.exec(url.pathname);
    if (req.method === 'POST' && searchMatch) {
      const appToken = decodeURIComponent(searchMatch[1] ?? '');
      const tableId = decodeURIComponent(searchMatch[2] ?? '');
      const auth = req.headers['authorization'];
      const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
      void readBody(req).then(() => {
        if (appToken !== 'app_mock_token') {
          writeJson(res, 404, { code: 1254040, msg: 'app not found' });
          return;
        }
        if (bearer === 't-expired') {
          writeJson(res, 401, { code: 99991663, msg: 'tenant access token invalid' });
          return;
        }
        if (bearer === 't-rate-limit') {
          writeJson(res, 429, { code: 1254290, msg: 'too many request' }, { 'retry-after': '1' });
          return;
        }
        if (bearer === 't-schema-error') {
          writeJson(res, 200, { code: 0, msg: 'ok', data: {} });
          return;
        }
        if (bearer === 't-bad-json') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{"code":0,"data":');
          return;
        }
        if (bearer === 't-unknown-error') {
          writeJson(res, 200, { code: 1254003, msg: 'something went wrong' });
          return;
        }
        if (bearer !== 't-mock-valid') {
          writeJson(res, 401, { code: 99991663, msg: 'missing or invalid token' });
          return;
        }

        const pageSize = Number(url.searchParams.get('page_size') ?? '100');
        const pageToken = url.searchParams.get('page_token');

        if (tableId === 'tbl_badtime') {
          writeJson(res, 200, {
            code: 0,
            msg: 'success',
            data: {
              items: [{ record_id: 'bad1', fields: { Title: '坏时间' }, last_modified_time: 'not-a-time' }],
              has_more: false,
              total: 1
            }
          });
          return;
        }
        if (tableId === 'tbl_missingtime') {
          writeJson(res, 200, {
            code: 0,
            msg: 'success',
            data: {
              items: [{ record_id: 'bad2', fields: { Title: '缺时间' } }],
              has_more: false,
              total: 1
            }
          });
          return;
        }
        if (tableId === 'tbl_dup') {
          const offset = pageToken === 'p1' ? 1 : 0;
          const hasMore = offset === 0;
          writeJson(res, 200, {
            code: 0,
            msg: 'success',
            data: {
              items: [RECORDS[0]],
              has_more: hasMore,
              ...(hasMore ? { page_token: 'p1' } : {}),
              total: 2
            }
          });
          return;
        }

        const offset = pageToken !== null && pageToken !== '' ? Number(pageToken.replace(/^p/, '')) : 0;
        if (!Number.isFinite(offset) || offset < 0) {
          writeJson(res, 400, { code: 1254015, msg: 'invalid page_token' });
          return;
        }
        const items = RECORDS.slice(offset, offset + pageSize);
        const nextOffset = offset + pageSize;
        const hasMore = nextOffset < RECORDS.length;
        writeJson(res, 200, {
          code: 0,
          msg: 'success',
          data: {
            items,
            has_more: hasMore,
            ...(hasMore ? { page_token: `p${nextOffset}` } : {}),
            total: RECORDS.length
          }
        });
      });
      return;
    }

    writeJson(res, 404, { code: 404, msg: 'not found' });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
});

function makeConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    appId: 'cli_mock_app',
    appSecret: 'valid-secret',
    appToken: 'app_mock_token',
    tableId: 'tbl_mock',
    ...overrides
  };
}

const hostOptions = { allowLoopbackForTests: true } as const;

describe('feishu-bitable plugin contract', () => {
  it('exposes a valid read-only manifest with $config.baseUrl egress', () => {
    expect(PLUGIN_ID).toBe('feishu-bitable');
    expect(manifest.id).toBe('feishu-bitable');
    expect(DataSourceManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest.readOnly).toBe(true);
    expect(manifest.capabilities.pagination).toBe('cursor');
    expect(manifest.permissions.network).toEqual(['$config.baseUrl']);
    expect(manifest.permissions.secrets).toEqual(['appSecret']);
  });

  it('exchanges tenant token, paginates records and normalizes fields', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig(),
      mode: 'full',
      pageSize: 2,
      hostOptions
    });

    expect(tokenRequestCount).toBe(1);
    expect(result.pages).toBe(3);
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeUndefined();
    expect(result.duplicates).toBe(0);
    expect(result.items.map((item) => item.externalId)).toEqual([
      'feishu:rec1',
      'feishu:rec2',
      'feishu:rec3',
      'feishu:rec4',
      'feishu:rec5'
    ]);

    const rec1 = result.items[0];
    expect(rec1).toBeDefined();
    if (rec1) {
      expect(rec1.sourceId).toBe('feishu-bitable');
      expect(rec1.title).toBe('整理周报');
      expect(rec1.status).toBe('open');
      expect(rec1.assignee).toBe('张三');
      expect(rec1.url).toBe('https://example.feishu.cn/record/rec1');
      expect(rec1.updatedAt).toBe(new Date(T0).toISOString());
      expect(rec1.fingerprint).toBe(
        fingerprintOf(['rec1', '整理周报', 'open', '张三', 'https://example.feishu.cn/record/rec1', rec1.updatedAt])
      );
      expect(rec1.raw).toMatchObject({ record_id: 'rec1' });
    }

    const rec2 = result.items[1];
    expect(rec2?.title).toBe('提交报销');
    expect(rec2?.status).toBe('closed');
    expect(rec2?.assignee).toBe('ou_3');
    expect(rec2?.url).toBeUndefined();
    expect(rec2?.updatedAt).toBe(new Date(T0 + 100_000).toISOString());

    const rec3 = result.items[2];
    expect(rec3?.title).toBe('(无标题)');
    expect(rec3?.status).toBe('open');
    expect(rec3?.assignee).toBeUndefined();

    expect(result.items[3]?.status).toBe('unknown');
    expect(result.items[3]?.assignee).toBe('王五');
    expect(result.items[4]?.status).toBe('open');
    expect(result.items[4]?.assignee).toBe('赵六');
    expect(result.items[4]?.updatedAt).toBe(new Date(T0 - 100_000).toISOString());

    const fingerprints = result.items.map((item) => item.fingerprint);
    expect(new Set(fingerprints).size).toBe(5);
    expect(fingerprints.every((fp) => /^[0-9a-f]{64}$/.test(fp))).toBe(true);
  });

  it('reuses the cached tenant token across runs and refreshes it after expiry', async () => {
    const baseNow = Date.parse('2026-01-01T00:00:00.000Z');
    const first = await runPluginSync(plugin, {
      config: makeConfig(),
      mode: 'full',
      pageSize: 2,
      hostOptions,
      now: () => new Date(baseNow)
    });
    expect(tokenRequestCount).toBe(1);
    const second = await runPluginSync(plugin, {
      config: makeConfig(),
      mode: 'full',
      pageSize: 2,
      hostOptions,
      now: () => new Date(baseNow + 60_000)
    });
    expect(tokenRequestCount).toBe(1);
    expect(second.items).toEqual(first.items);

    const third = await runPluginSync(plugin, {
      config: makeConfig({ appId: 'cli_mock_app_b' }),
      mode: 'full',
      pageSize: 2,
      hostOptions,
      now: () => new Date(baseNow + 120_000)
    });
    expect(tokenRequestCount).toBe(2);
    expect(third.items).toEqual(first.items);

    const afterExpiry = await runPluginSync(plugin, {
      config: makeConfig(),
      mode: 'full',
      pageSize: 2,
      hostOptions,
      now: () => new Date(baseNow + 60_000 + 7_200_000)
    });
    expect(tokenRequestCount).toBe(3);
    expect(afterExpiry.items).toEqual(first.items);
  });

  it('filters by since client-side in incremental mode (strictly greater)', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig(),
      mode: 'incremental',
      since: new Date(T0 + 200_000).toISOString(),
      pageSize: 2,
      hostOptions
    });
    expect(result.pages).toBe(3);
    expect(result.items.map((item) => item.externalId)).toEqual(['feishu:rec4']);
  });

  it('dedupes repeated records across pages via runPluginSync', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig({ tableId: 'tbl_dup' }),
      mode: 'full',
      pageSize: 1,
      hostOptions
    });
    expect(result.pages).toBe(2);
    expect(result.items.map((item) => item.externalId)).toEqual(['feishu:rec1']);
    expect(result.dedupedCount).toBe(1);
    expect(result.duplicates).toBe(1);
  });

  it('never includes appSecret in thrown error messages', async () => {
    const secret = 'super-secret-feishu-value';
    let caught: unknown;
    try {
      await runPluginSync(plugin, {
        config: makeConfig({ appSecret: secret, tableId: 'tbl_badtime' }),
        mode: 'full',
        hostOptions
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as Error).message).not.toContain(secret);
  });

  it('maps bad app credentials (401) to auth_expired', async () => {
    await expect(
      runPluginSync(plugin, { config: makeConfig({ appSecret: 'bad-secret' }), mode: 'full', hostOptions })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'auth_expired', status: 401 });
  });

  it('maps expired bearer token (401 / 99991663) to auth_expired', async () => {
    await expect(
      runPluginSync(plugin, { config: makeConfig({ appId: 'cli_expired' }), mode: 'full', hostOptions })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'auth_expired', status: 401 });
  });

  it('maps 429 / 1254290 to rate_limited with Retry-After', async () => {
    let caught: unknown;
    try {
      await runPluginSync(plugin, { config: makeConfig({ appId: 'cli_rate_limit' }), mode: 'full', hostOptions });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PluginError);
    const err = caught as PluginError;
    expect(err.code).toBe('rate_limited');
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(1000);
  });

  it('maps malformed records/search responses to schema_mismatch', async () => {
    for (const appId of ['cli_schema_error', 'cli_bad_json', 'cli_unknown_error']) {
      await expect(
        runPluginSync(plugin, { config: makeConfig({ appId }), mode: 'full', hostOptions }),
        appId
      ).rejects.toMatchObject({ name: 'PluginError', code: 'schema_mismatch' });
    }
  });

  it('maps missing token field, bad and missing last_modified_time to schema_mismatch', async () => {
    await expect(
      runPluginSync(plugin, { config: makeConfig({ appSecret: 'no-token-secret' }), mode: 'full', hostOptions })
    ).rejects.toMatchObject({ code: 'schema_mismatch' });

    for (const tableId of ['tbl_badtime', 'tbl_missingtime']) {
      await expect(
        runPluginSync(plugin, { config: makeConfig({ tableId }), mode: 'full', hostOptions }),
        tableId
      ).rejects.toMatchObject({ code: 'schema_mismatch' });
    }
  });

  it('maps unknown token error codes to unknown', async () => {
    await expect(
      runPluginSync(plugin, { config: makeConfig({ appSecret: 'error-secret' }), mode: 'full', hostOptions })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'unknown' });
  });

  it('rejects invalid config', async () => {
    await expect(
      runPluginSync(plugin, { config: { baseUrl: `http://127.0.0.1:${port}`, appId: 'cli_mock_app' }, mode: 'full', hostOptions })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'unknown' });
  });

  it('goes through the egress guard (loopback blocked without the test-only flag)', async () => {
    await expect(runPluginSync(plugin, { config: makeConfig(), mode: 'full' })).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network'
    });
  });

  it('forwards ctx.signal to token and records search requests', async () => {
    const controller = new AbortController();
    const seen: Array<AbortSignal | null | undefined> = [];
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const ctx: PluginContext = {
      config: makeConfig(),
      fetch: async (input, init) => {
        seen.push(init?.signal);
        if (String(input).endsWith('/auth/v3/tenant_access_token/internal')) {
          return json({ code: 0, msg: 'ok', tenant_access_token: 't-mock-valid', expire: 7200 });
        }
        return json({ code: 0, msg: 'success', data: { items: [], has_more: false, total: 0 } });
      },
      now: () => new Date(),
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      signal: controller.signal
    };
    await expect(plugin.pull(ctx, { mode: 'full' })).resolves.toMatchObject({ items: [] });
    expect(seen).toEqual([controller.signal, controller.signal]);
  });

  it('stops before the records request when aborted after fetching the tenant token', async () => {
    const controller = new AbortController();
    let calls = 0;
    const ctx: PluginContext = {
      config: makeConfig(),
      fetch: async () => {
        calls += 1;
        controller.abort();
        return new Response(
          JSON.stringify({ code: 0, msg: 'ok', tenant_access_token: 't-mock-valid', expire: 7200 }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
      now: () => new Date(),
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      signal: controller.signal
    };
    await expect(plugin.pull(ctx, { mode: 'full' })).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network',
      message: 'Feishu request aborted'
    });
    expect(calls).toBe(1);
  });
});
