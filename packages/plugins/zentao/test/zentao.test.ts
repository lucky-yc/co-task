import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DataSourceManifestSchema,
  PluginError,
  createEgressGuard,
  fingerprintOf,
  runPluginSync,
  type PluginContext
} from '@cotast/plugin-sdk';
import { PLUGIN_ID, manifest, plugin } from '../src/index.js';

const TASKS = [
  {
    id: 101,
    name: '修复登录缺陷',
    status: 'doing',
    assignedTo: { account: 'zhangsan', realname: '张三' },
    url: 'https://zentao.example.com/task-101.html',
    lastEditedDate: '2026-12-20 10:30:00'
  },
  {
    id: 102,
    name: '编写接口文档',
    status: { code: 'done', name: '已完成' },
    assignedTo: { account: 'lisi' },
    lastEditedDate: '2026-12-21T08:00:00.000Z'
  },
  {
    id: 103,
    name: '回归测试',
    status: { name: 'wait' },
    assignedTo: null,
    lastEditedDate: '2026-12-19 23:15:30'
  },
  {
    id: 104,
    name: '评审需求',
    status: 'closed',
    assignedTo: { account: 'wangwu', realname: '王五' },
    lastEditedDate: '2026-12-22 09:00:00'
  },
  {
    id: 105,
    name: '部署预发',
    status: 'wait',
    assignedTo: { realname: '赵六' },
    desc: '<p>部署到预发环境并验证</p>',
    lastEditedDate: '2026-12-18 12:00:00'
  }
];

let server: Server;
let port: number;

function sendJson(status: number, body: unknown, headers: Record<string, string> = {}): { status: number; body: string; headers: Record<string, string> } {
  return { status, body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const write = (reply: { status: number; body: string; headers: Record<string, string> }) => {
      res.writeHead(reply.status, reply.headers);
      res.end(reply.body);
    };
    if (url.pathname !== '/api.php/v1/my-tasks') {
      write({ status: 404, body: 'not found', headers: { 'content-type': 'text/plain' } });
      return;
    }
    const tokenHeader = req.headers['token'];
    const token = typeof tokenHeader === 'string' ? tokenHeader : '';
    if (token === 'bad-token') {
      write(sendJson(401, { error: 'unauthorized' }));
      return;
    }
    if (token === 'rate-limit-token') {
      write(sendJson(429, { error: 'too many requests' }, { 'retry-after': '1' }));
      return;
    }
    if (token === 'schema-error-token') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('this is not valid json {');
      return;
    }
    if (token === 'shape-error-token') {
      write(sendJson(200, { tasks: [{ id: 1 }], pager: {} }));
      return;
    }
    if (token === 'invalid-date-token') {
      write(
        sendJson(200, {
          tasks: [{ id: 201, name: '坏日期', status: 'wait', lastEditedDate: 'not-a-date' }],
          pager: { total: 1, page: 1, limit: 20, pageCount: 1 }
        })
      );
      return;
    }
    if (token === 'duplicate-token') {
      const page = Number(url.searchParams.get('page') ?? '1');
      write(
        sendJson(200, {
          tasks: page <= 2 ? [TASKS[0]] : [],
          pager: { total: 2, page, limit: 1, pageCount: 2 }
        })
      );
      return;
    }
    if (token !== 'zt-valid-token') {
      write(sendJson(401, { error: 'invalid token' }));
      return;
    }
    const page = Number(url.searchParams.get('page') ?? '1');
    const limit = Number(url.searchParams.get('limit') ?? '20');
    const start = (page - 1) * limit;
    write(
      sendJson(200, {
        tasks: TASKS.slice(start, start + limit),
        pager: { total: TASKS.length, page, limit, pageCount: Math.ceil(TASKS.length / limit) }
      })
    );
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

function makeConfig(token: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { baseUrl: `http://127.0.0.1:${port}`, token, ...extra };
}

function makeContext(config: Record<string, unknown>): PluginContext {
  const guard = createEgressGuard({ manifest, config, allowLoopbackForTests: true });
  return {
    config,
    fetch: guard.fetch,
    now: () => new Date(),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    signal: new AbortController().signal
  };
}

const hostOptions = { allowLoopbackForTests: true } as const;

describe('zentao plugin contract', () => {
  it('exposes a valid read-only manifest with $config.baseUrl egress', () => {
    expect(PLUGIN_ID).toBe('zentao');
    expect(manifest.id).toBe('zentao');
    expect(DataSourceManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest.readOnly).toBe(true);
    expect(manifest.permissions.network).toEqual(['$config.baseUrl']);
    expect(manifest.permissions.secrets).toEqual(['token']);
  });

  it('testConnection probes credentials and reports normalized error codes', async () => {
    await expect(plugin.testConnection(makeContext(makeConfig('zt-valid-token')))).resolves.toEqual({ ok: true });
    await expect(plugin.testConnection(makeContext(makeConfig('bad-token')))).resolves.toEqual({
      ok: false,
      message: 'auth_expired'
    });
    await expect(plugin.testConnection(makeContext(makeConfig('rate-limit-token')))).resolves.toEqual({
      ok: false,
      message: 'rate_limited'
    });
  });

  it('pages through all my-tasks and normalizes fields', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig('zt-valid-token'),
      mode: 'full',
      pageSize: 2,
      hostOptions
    });

    expect(result.pages).toBe(3);
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeUndefined();
    expect(result.duplicates).toBe(0);
    expect(result.items.map((item) => item.externalId)).toEqual([
      'zentao:101',
      'zentao:102',
      'zentao:103',
      'zentao:104',
      'zentao:105'
    ]);

    const first = result.items[0];
    expect(first).toBeDefined();
    if (first) {
      expect(first.sourceId).toBe('zentao');
      expect(first.title).toBe('修复登录缺陷');
      expect(first.status).toBe('open');
      expect(first.assignee).toBe('张三');
      expect(first.url).toBe('https://zentao.example.com/task-101.html');
      // "2026-12-20 10:30:00" without timezone assumed +08:00 -> 02:30:00Z
      expect(first.updatedAt).toBe('2026-12-20T02:30:00.000Z');
      expect(first.fingerprint).toBe(fingerprintOf(['101', '修复登录缺陷', 'doing', 'open', '张三', first.updatedAt]));
      expect(first.raw).toMatchObject({ id: 101 });
    }

    const docTask = result.items[1];
    expect(docTask?.status).toBe('closed');
    expect(docTask?.assignee).toBe('lisi');
    expect(docTask?.updatedAt).toBe('2026-12-21T08:00:00.000Z');
    expect(docTask?.url).toBeUndefined();

    const regression = result.items[2];
    expect(regression?.status).toBe('open');
    expect(regression?.assignee).toBeUndefined();
    expect(regression?.updatedAt).toBe('2026-12-19T15:15:30.000Z');

    expect(result.items[3]?.status).toBe('closed');
    expect(result.items[3]?.assignee).toBe('王五');
    expect(result.items[4]?.status).toBe('open');
    expect(result.items[4]?.assignee).toBe('赵六');
    expect(result.items[4]?.description).toBe('<p>部署到预发环境并验证</p>');

    const fingerprints = result.items.map((item) => item.fingerprint);
    expect(new Set(fingerprints).size).toBe(5);
    expect(fingerprints.every((fp) => /^[0-9a-f]{64}$/.test(fp))).toBe(true);
  });

  it('is deterministic across runs', async () => {
    const firstRun = await runPluginSync(plugin, {
      config: makeConfig('zt-valid-token'),
      mode: 'full',
      pageSize: 2,
      hostOptions
    });
    const secondRun = await runPluginSync(plugin, {
      config: makeConfig('zt-valid-token'),
      mode: 'full',
      pageSize: 2,
      hostOptions
    });
    expect(secondRun.items).toEqual(firstRun.items);
  });

  it('uses config.pageSize when no pageSize option is provided', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig('zt-valid-token', { pageSize: 2 }),
      mode: 'full',
      hostOptions
    });
    expect(result.pages).toBe(3);
    expect(result.items).toHaveLength(5);
  });

  it('filters by since client-side in incremental mode (strictly greater)', async () => {
    const incremental = await runPluginSync(plugin, {
      config: makeConfig('zt-valid-token'),
      mode: 'incremental',
      since: '2026-12-20T00:00:00.000Z',
      pageSize: 2,
      hostOptions
    });
    expect(incremental.pages).toBe(3);
    expect(incremental.items.map((item) => item.externalId)).toEqual(['zentao:101', 'zentao:102', 'zentao:104']);

    const boundary = await runPluginSync(plugin, {
      config: makeConfig('zt-valid-token'),
      mode: 'incremental',
      since: '2026-12-21T08:00:00.000Z',
      pageSize: 2,
      hostOptions
    });
    expect(boundary.items.map((item) => item.externalId)).toEqual(['zentao:104']);
  });

  it('dedupes repeated tasks across pages via runPluginSync', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig('duplicate-token'),
      mode: 'full',
      pageSize: 1,
      hostOptions
    });
    expect(result.pages).toBe(2);
    expect(result.items.map((item) => item.externalId)).toEqual(['zentao:101']);
    expect(result.dedupedCount).toBe(1);
    expect(result.duplicates).toBe(1);
  });

  it('maps 401 to auth_expired', async () => {
    await expect(
      runPluginSync(plugin, { config: makeConfig('bad-token'), mode: 'full', hostOptions })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'auth_expired', status: 401 });
  });

  it('maps 429 to rate_limited with Retry-After', async () => {
    let caught: unknown;
    try {
      await runPluginSync(plugin, { config: makeConfig('rate-limit-token'), mode: 'full', hostOptions });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PluginError);
    const err = caught as PluginError;
    expect(err.code).toBe('rate_limited');
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(1000);
  });

  it('maps malformed JSON, wrong shape and bad dates to schema_mismatch', async () => {
    for (const token of ['schema-error-token', 'shape-error-token', 'invalid-date-token']) {
      await expect(
        runPluginSync(plugin, { config: makeConfig(token), mode: 'full', hostOptions }),
        token
      ).rejects.toMatchObject({ name: 'PluginError', code: 'schema_mismatch' });
    }
  });

  it('rejects invalid config', async () => {
    await expect(
      runPluginSync(plugin, { config: { baseUrl: `http://127.0.0.1:${port}` }, mode: 'full', hostOptions })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'unknown' });
  });

  it('goes through the egress guard (loopback blocked without the test-only flag)', async () => {
    await expect(
      runPluginSync(plugin, { config: makeConfig('zt-valid-token'), mode: 'full' })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'network' });
  });

  it('forwards ctx.signal to fetch requests', async () => {
    const controller = new AbortController();
    const seen: Array<AbortSignal | null | undefined> = [];
    const ctx: PluginContext = {
      config: makeConfig('zt-valid-token'),
      fetch: async (_input, init) => {
        seen.push(init?.signal);
        throw new PluginError('network', 'Request aborted');
      },
      now: () => new Date(),
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      signal: controller.signal
    };
    await expect(plugin.pull(ctx, { mode: 'full' })).rejects.toMatchObject({ code: 'network' });
    expect(seen).toEqual([controller.signal]);
  });
});
