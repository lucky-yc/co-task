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
} from '@cotask/plugin-sdk';
import { PLUGIN_ID, manifest, normalizeZentaoApiBaseUrl, plugin } from '../src/index.js';

const EXECUTION_ID = '7';
const TASKS_PREFIX = `/zentao/api.php/v1/executions/${EXECUTION_ID}/tasks`;
const EXECUTION_8_PREFIX = '/zentao/api.php/v1/executions/8/tasks';
const MY_TASKS_PATH = '/zentao/api.php/v1/tasks';
const USER_PATH = '/zentao/api.php/v1/user';
const TOKENS_PATH = '/zentao/api.php/v1/tokens';

const TASKS = [
  {
    id: 101,
    project: 1,
    execution: 7,
    type: 'task',
    name: '修复登录缺陷',
    status: 'doing',
    assignedTo: { account: 'zhangsan', realname: '张三' },
    assignedToRealName: '张三',
    desc: '<p>修复登录缺陷</p>',
    url: 'https://evil.example.com/should-not-be-used',
    lastEditedDate: '2026-12-20 10:30:00'
  },
  {
    id: 102,
    name: '编写接口文档',
    status: 'done',
    assignedTo: { account: 'lisi' },
    lastEditedDate: '2026-12-21T08:00:00.000Z'
  },
  {
    id: 103,
    name: '回归测试',
    status: 'wait',
    assignedTo: null,
    lastEditedDate: '2026-12-19 23:15:30'
  },
  {
    id: 104,
    name: '评审需求',
    status: 'closed',
    assignedTo: { account: 'wangwu', realname: '王五' },
    assignedToRealName: '王五（优先）',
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

const MY_TASKS = [
  {
    id: 301,
    name: '我负责的默认任务',
    status: 'doing',
    assignedTo: { account: 'zhangsan', realname: '张三' },
    lastEditedDate: '2026-12-23 09:00:00'
  }
];

const EXECUTION_8_TASKS = [
  {
    id: 201,
    name: '执行 8 的任务 A',
    status: 'wait',
    assignedTo: { account: 'zhangsan', realname: '张三' },
    lastEditedDate: '2026-12-23 10:00:00'
  },
  {
    id: 202,
    name: '执行 8 的任务 B',
    status: 'done',
    assignedTo: null,
    lastEditedDate: '2026-12-23 11:00:00'
  }
];

interface CapturedRequest {
  method: string;
  path: string;
  query: string;
  token: string | undefined;
}

let server: Server;
let port: number;
const captured: CapturedRequest[] = [];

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
    const tokenHeader = req.headers['token'];
    const token = typeof tokenHeader === 'string' ? tokenHeader : undefined;
    captured.push({ method: req.method ?? '', path: url.pathname, query: url.search, token });
    if (url.pathname === TOKENS_PATH) {
      // Login is not exercised by this adapter test; any attempt is recorded.
      write(methodNotAllowedJson('POST'));
      return;
    }
    if (url.pathname === USER_PATH) {
      if (req.method !== 'GET') {
        write(methodNotAllowedJson('GET'));
        return;
      }
      if (token === 'bad-token') {
        write(sendJson(401, { error: 'unauthorized' }));
        return;
      }
      if (token === 'forbidden-token') {
        write(sendJson(403, { error: 'forbidden' }));
        return;
      }
      if (token === 'rate-limit-token') {
        write(sendJson(429, { error: 'too many requests' }, { 'retry-after': '1' }));
        return;
      }
      if (token === 'user-shape-token') {
        write(sendJson(200, { profile: {} }));
        return;
      }
      if (token === 'zt-valid-token') {
        write(sendJson(200, { profile: { account: 'zhangsan', realname: '张三' } }));
        return;
      }
      write(sendJson(401, { error: 'invalid token' }));
      return;
    }
    let scopeTasks: Array<Record<string, unknown>> | undefined;
    if (url.pathname === TASKS_PREFIX) {
      scopeTasks = TASKS;
    } else if (url.pathname === EXECUTION_8_PREFIX) {
      scopeTasks = EXECUTION_8_TASKS;
    } else if (url.pathname === MY_TASKS_PATH) {
      if (url.searchParams.get('search') !== '1') {
        write(sendJson(400, { error: 'unexpected_query' }));
        return;
      }
      const assignedTo = url.searchParams.get('assignedTo');
      if (assignedTo === null || assignedTo === '') {
        write(sendJson(400, { error: 'missing_assigned_to' }));
        return;
      }
      scopeTasks = MY_TASKS.filter((task) => task.assignedTo?.account === assignedTo);
    }
    if (scopeTasks === undefined) {
      write({ status: 404, body: 'not found', headers: { 'content-type': 'text/plain' } });
      return;
    }
    if (req.method !== 'GET') {
      write(methodNotAllowedJson('GET'));
      return;
    }
    if (token === 'bad-token') {
      write(sendJson(401, { error: 'unauthorized' }));
      return;
    }
    if (token === 'forbidden-token') {
      write(sendJson(403, { error: 'forbidden' }));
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
      write(sendJson(200, { tasks: [{ id: 1 }], page: 1, total: 1 }));
      return;
    }
    if (token === 'invalid-date-token') {
      write(
        sendJson(200, {
          page: 1,
          total: 1,
          limit: 20,
          tasks: [{ id: 201, name: '坏日期', status: 'wait', lastEditedDate: 'not-a-date' }]
        })
      );
      return;
    }
    if (token === 'missing-date-token') {
      write(
        sendJson(200, {
          page: 1,
          total: 1,
          limit: 20,
          tasks: [{ id: 203, name: '无日期', status: 'wait', lastEditedDate: null, openedDate: null }]
        })
      );
      return;
    }
    if (token === 'null-date-token') {
      write(
        sendJson(200, {
          page: 1,
          total: 2,
          limit: 20,
          tasks: [
            {
              id: 401,
              name: '未编辑任务',
              status: 'wait',
              lastEditedDate: null,
              openedDate: '2026-12-24 08:00:00'
            },
            {
              id: 402,
              name: '回退指派时间',
              status: 'doing',
              lastEditedDate: null,
              openedDate: null,
              assignedDate: '2026-12-24T09:00:00.000Z'
            }
          ]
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
        page,
        total: scopeTasks.length,
        limit,
        tasks: scopeTasks.slice(start, start + limit)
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

function methodNotAllowedJson(allow: string): { status: number; body: string; headers: Record<string, string> } {
  return sendJson(405, { error: 'method_not_allowed', allow }, { allow });
}

function apiBase(): string {
  return `http://127.0.0.1:${port}/zentao/api.php/v1`;
}

function makeConfig(token: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { baseUrl: apiBase(), token, executionId: EXECUTION_ID, ...extra };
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

describe('zentao v1 plugin contract', () => {
  it('exposes a valid read-only v0.3.3 manifest with optional executionId, password/token secrets and $config.baseUrl egress', () => {
    expect(PLUGIN_ID).toBe('zentao');
    expect(manifest.id).toBe('zentao');
    expect(manifest.version).toBe('0.3.3');
    expect(DataSourceManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest.readOnly).toBe(true);
    expect(manifest.permissions.network).toEqual(['$config.baseUrl']);
    expect(manifest.permissions.secrets).toEqual(['password', 'token']);
    expect(manifest.configSchema.required).toEqual(['baseUrl']);
    const properties = manifest.configSchema.properties;
    expect(properties.authMode).toMatchObject({ type: 'string', default: 'password' });
    expect(properties.password).toMatchObject({ type: 'string', secret: true });
    expect(properties.token).toMatchObject({ type: 'string', secret: true });
    expect(properties.autoRefreshToken).toMatchObject({ type: 'boolean', default: true });
    expect(properties.executionId).toMatchObject({ type: 'string' });
    expect(properties.executionId?.description).toContain('逗号');
    expect(properties.executionId?.description).toContain('wait');
    expect(properties.executionId?.description).toContain('doing');
  });

  it('normalizes baseUrl to {siteRoot}/api.php/v1 and rejects unsafe forms', () => {
    expect(normalizeZentaoApiBaseUrl('http://10.10.0.66/zentao/api.php/v1')).toBe(
      'http://10.10.0.66/zentao/api.php/v1'
    );
    expect(normalizeZentaoApiBaseUrl('http://10.10.0.66/zentao/api.php/v1/')).toBe(
      'http://10.10.0.66/zentao/api.php/v1'
    );
    expect(normalizeZentaoApiBaseUrl('http://10.10.0.66/zentao')).toBe(
      'http://10.10.0.66/zentao/api.php/v1'
    );
    expect(normalizeZentaoApiBaseUrl('http://10.10.0.66')).toBe('http://10.10.0.66/api.php/v1');
    expect(normalizeZentaoApiBaseUrl('https://zentao.example.com/sub/site/')).toBe(
      'https://zentao.example.com/sub/site/api.php/v1'
    );
    for (const bad of [
      'ftp://example.com/zentao',
      'http://user:pass@example.com/zentao',
      'http://example.com/zentao?token=x',
      'http://example.com/zentao#frag',
      'not a url'
    ]) {
      expect(() => normalizeZentaoApiBaseUrl(bad)).toThrowError(PluginError);
    }
  });

  it('queries my assigned tasks via search=1&assignedTo when executionId is omitted', async () => {
    captured.length = 0;
    const { executionId: _omit, ...withoutExecution } = makeConfig('zt-valid-token');
    const config = { ...withoutExecution, account: 'zhangsan' };
    const result = await runPluginSync(plugin, { config, mode: 'full', hostOptions });
    expect(result.items.map((item) => item.externalId)).toEqual(['zentao:task:301']);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ method: 'GET', path: MY_TASKS_PATH, token: 'zt-valid-token' });
    const syncQuery = new URLSearchParams(captured[0]?.query ?? '');
    expect(syncQuery.get('search')).toBe('1');
    expect(syncQuery.get('assignedTo')).toBe('zhangsan');
    expect(syncQuery.get('status')).toBe('wait,doing');
    expect(syncQuery.get('page')).toBe('1');
    expect(syncQuery.get('limit')).toBe('20');

    captured.length = 0;
    await expect(plugin.testConnection(makeContext(config))).resolves.toEqual({ ok: true });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ method: 'GET', path: MY_TASKS_PATH, token: 'zt-valid-token' });
    const probeQuery = new URLSearchParams(captured[0]?.query ?? '');
    expect(probeQuery.get('search')).toBe('1');
    expect(probeQuery.get('assignedTo')).toBe('zhangsan');
    expect(probeQuery.get('status')).toBe('wait,doing');
    expect(probeQuery.get('limit')).toBe('1');
  });

  it('resolves the current account via GET /user when account is absent and only issues GET requests', async () => {
    captured.length = 0;
    const { executionId: _omit, ...withoutExecution } = makeConfig('zt-valid-token');
    const result = await runPluginSync(plugin, { config: withoutExecution, mode: 'full', hostOptions });
    expect(result.items.map((item) => item.externalId)).toEqual(['zentao:task:301']);
    expect(captured.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      `GET ${USER_PATH}`,
      `GET ${MY_TASKS_PATH}`
    ]);
    expect(captured.every((entry) => entry.token === 'zt-valid-token')).toBe(true);
    const query = new URLSearchParams(captured[1]?.query ?? '');
    expect(query.get('search')).toBe('1');
    expect(query.get('assignedTo')).toBe('zhangsan');
    expect(query.get('status')).toBe('wait,doing');

    captured.length = 0;
    await expect(
      runPluginSync(plugin, {
        config: { ...withoutExecution, token: 'user-shape-token' },
        mode: 'full',
        hostOptions
      })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'schema_mismatch' });
    expect(captured.map((entry) => entry.path)).toEqual([USER_PATH]);
  });

  it('accepts comma-separated execution IDs and rejects non-numeric values', async () => {
    await expect(
      runPluginSync(plugin, {
        config: makeConfig('zt-valid-token', { executionId: '7, 8' }),
        mode: 'full',
        hostOptions
      })
    ).resolves.toMatchObject({ pages: 2 });
    for (const executionId of ['../admin', '1,abc', '-1', '1, 2,bad']) {
      await expect(
        runPluginSync(plugin, {
          config: makeConfig('zt-valid-token', { executionId }),
          mode: 'full',
          hostOptions
        })
      ).rejects.toMatchObject({
        name: 'PluginError',
        code: 'unknown',
        message: '执行 ID 必须为纯数字，多个执行 ID 请用逗号分隔'
      });
    }
  });

  it('walks multiple execution scopes with composite cursors and deduplicates repeated IDs', async () => {
    captured.length = 0;
    const result = await runPluginSync(plugin, {
      config: makeConfig('zt-valid-token', { executionId: '7, 7，8' }),
      mode: 'full',
      pageSize: 2,
      hostOptions
    });
    expect(captured.every((entry) => entry.method === 'GET')).toBe(true);
    expect(captured.map((entry) => entry.path)).toEqual([
      TASKS_PREFIX,
      TASKS_PREFIX,
      TASKS_PREFIX,
      EXECUTION_8_PREFIX
    ]);
    expect(result.pages).toBe(4);
    expect(result.hasMore).toBe(false);
    expect(result.items.map((item) => item.externalId)).toEqual([
      'zentao:task:101',
      'zentao:task:103',
      'zentao:task:105',
      'zentao:task:201'
    ]);

    const multiConfig = makeConfig('zt-valid-token', { executionId: '7, 8' });
    const firstScopeLastPage = await plugin.pull(
      {
        config: multiConfig,
        fetch: (async () =>
          new Response(JSON.stringify({ page: 1, total: 5, limit: 5, tasks: TASKS }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })) as typeof fetch,
        now: () => new Date(),
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
        signal: new AbortController().signal
      },
      { mode: 'full', pageSize: 5 }
    );
    expect(firstScopeLastPage.hasMore).toBe(true);
    expect(firstScopeLastPage.nextCursor).toBe('i:1:1');

    captured.length = 0;
    const secondScope = await plugin.pull(makeContext(multiConfig), {
      mode: 'full',
      pageSize: 5,
      cursor: 'i:1:1'
    });
    expect(secondScope.hasMore).toBe(false);
    expect(secondScope.nextCursor).toBeUndefined();
    expect(secondScope.items.map((item) => item.externalId)).toEqual(['zentao:task:201']);
    expect(captured[0]).toMatchObject({ method: 'GET', path: EXECUTION_8_PREFIX });

    await expect(plugin.pull(makeContext(multiConfig), { mode: 'full', cursor: 'i:2:1' })).rejects.toMatchObject({
      name: 'PluginError',
      code: 'unknown'
    });
  });

  it('testConnection probes credentials with a single light GET and maps errors', async () => {
    captured.length = 0;
    await expect(plugin.testConnection(makeContext(makeConfig('zt-valid-token')))).resolves.toEqual({ ok: true });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ method: 'GET', path: TASKS_PREFIX, token: 'zt-valid-token' });
    await expect(plugin.testConnection(makeContext(makeConfig('bad-token')))).resolves.toEqual({
      ok: false,
      message: 'auth_expired'
    });
    await expect(plugin.testConnection(makeContext(makeConfig('forbidden-token')))).resolves.toEqual({
      ok: false,
      message: 'auth_expired'
    });
    await expect(plugin.testConnection(makeContext(makeConfig('rate-limit-token')))).resolves.toEqual({
      ok: false,
      message: 'rate_limited'
    });
  });

  it('pages through execution tasks via GET only and normalizes fields', async () => {
    captured.length = 0;
    const result = await runPluginSync(plugin, {
      config: makeConfig('zt-valid-token'),
      mode: 'full',
      pageSize: 2,
      hostOptions
    });

    expect(captured.every((entry) => entry.method === 'GET')).toBe(true);
    expect(captured.every((entry) => entry.path === TASKS_PREFIX)).toBe(true);
    expect(captured.every((entry) => new URLSearchParams(entry.query).get('status') === 'wait,doing')).toBe(true);
    expect(captured.map((entry) => entry.token)).toEqual(['zt-valid-token', 'zt-valid-token', 'zt-valid-token']);
    expect(result.pages).toBe(3);
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeUndefined();
    expect(result.duplicates).toBe(0);
    expect(result.items.map((item) => item.externalId)).toEqual([
      'zentao:task:101',
      'zentao:task:103',
      'zentao:task:105'
    ]);

    const first = result.items[0];
    expect(first).toBeDefined();
    if (first) {
      expect(first.sourceId).toBe('zentao');
      expect(first.title).toBe('修复登录缺陷');
      expect(first.status).toBe('open');
      expect(first.assignee).toBe('张三');
      expect(first.url).toBeUndefined();
      expect(first.description).toBe('<p>修复登录缺陷</p>');
      expect(first.updatedAt).toBe('2026-12-20T02:30:00.000Z');
      expect(first.fingerprint).toBe(fingerprintOf(['101', '修复登录缺陷', 'doing', 'open', '张三', first.updatedAt]));
      expect(first.raw).toMatchObject({ id: 101, itemType: 'task' });
    }

    const regression = result.items[1];
    expect(regression?.status).toBe('open');
    expect(regression?.assignee).toBeUndefined();
    expect(regression?.updatedAt).toBe('2026-12-19T15:15:30.000Z');

    expect(result.items[2]?.status).toBe('open');
    expect(result.items[2]?.assignee).toBe('赵六');
    expect(result.items[2]?.description).toBe('<p>部署到预发环境并验证</p>');

    const fingerprints = result.items.map((item) => item.fingerprint);
    expect(new Set(fingerprints).size).toBe(3);
    expect(fingerprints.every((fp) => /^[0-9a-f]{64}$/.test(fp))).toBe(true);
  });

  it('requests only wait/doing tasks and skips other statuses client-side', async () => {
    const seen: string[] = [];
    const tasks = [
      { id: 1, name: '未开始', status: 'wait', lastEditedDate: '2026-12-20 10:00:00' },
      { id: 2, name: '进行中', status: 'doing', lastEditedDate: '2026-12-20 10:00:00' },
      { id: 3, name: '对象状态', status: { code: 'doing', name: '进行中' }, lastEditedDate: '2026-12-20 10:00:00' },
      { id: 4, name: '已暂停', status: 'pause', lastEditedDate: '2026-12-20 10:00:00' },
      { id: 5, name: '已取消', status: 'cancel', lastEditedDate: '2026-12-20 10:00:00' },
      { id: 6, name: '未知状态', status: 'custom', lastEditedDate: '2026-12-20 10:00:00' }
    ];
    const ctx: PluginContext = {
      config: makeConfig('zt-valid-token'),
      fetch: (async (input: Parameters<typeof fetch>[0]) => {
        seen.push(String(input));
        return new Response(JSON.stringify({ page: 1, total: tasks.length, limit: 20, tasks }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }) as typeof fetch,
      now: () => new Date(),
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      signal: new AbortController().signal
    };
    const result = await plugin.pull(ctx, { mode: 'full' });
    expect(seen).toHaveLength(1);
    expect(new URL(seen[0] ?? '').searchParams.get('status')).toBe('wait,doing');
    expect(result.items.map((item) => item.externalId)).toEqual([
      'zentao:task:1',
      'zentao:task:2',
      'zentao:task:3'
    ]);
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
    expect(result.items).toHaveLength(3);
  });

  it('filters by since client-side in incremental mode (strictly greater)', async () => {
    const incremental = await runPluginSync(plugin, {
      config: makeConfig('zt-valid-token'),
      mode: 'incremental',
      since: '2026-12-19T15:15:30.000Z',
      hostOptions
    });
    expect(incremental.items.map((item) => item.externalId)).toEqual([
      'zentao:task:101'
    ]);
    expect(incremental.hasMore).toBe(false);
  });

  it('falls back to opened/assigned/started dates when lastEditedDate is null', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig('null-date-token'),
      mode: 'full',
      hostOptions
    });
    expect(result.items.map((item) => [item.externalId, item.updatedAt])).toEqual([
      ['zentao:task:401', '2026-12-24T00:00:00.000Z'],
      ['zentao:task:402', '2026-12-24T09:00:00.000Z']
    ]);
  });

  it('maps malformed JSON, wrong shape and bad dates to schema_mismatch', async () => {
    for (const token of ['schema-error-token', 'shape-error-token', 'invalid-date-token', 'missing-date-token']) {
      await expect(
        runPluginSync(plugin, { config: makeConfig(token), mode: 'full', hostOptions })
      ).rejects.toMatchObject({ name: 'PluginError', code: 'schema_mismatch' });
    }
  });

  it('maps 401/403 to auth_expired, 429 to rate_limited and keeps the 403 permission hint', async () => {
    await expect(
      runPluginSync(plugin, { config: makeConfig('bad-token'), mode: 'full', hostOptions })
    ).rejects.toMatchObject({ code: 'auth_expired', status: 401 });
    await expect(
      runPluginSync(plugin, { config: makeConfig('rate-limit-token'), mode: 'full', hostOptions })
    ).rejects.toMatchObject({ code: 'rate_limited', status: 429, retryAfterMs: 1000 });
    await expect(
      runPluginSync(plugin, { config: makeConfig('forbidden-token'), mode: 'full', hostOptions })
    ).rejects.toMatchObject({
      code: 'auth_expired',
      status: 403,
      message: expect.stringContaining('任务或执行查看权限')
    });
  });

  it('uses the response limit when deciding whether more pages exist', async () => {
    const makePullContext = (config: Record<string, unknown>, body: unknown): PluginContext => ({
      config,
      fetch: (async () =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })) as typeof fetch,
      now: () => new Date(),
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      signal: new AbortController().signal
    });
    const withTotal = await plugin.pull(
      makePullContext(makeConfig('zt-valid-token'), {
        page: 1,
        total: 5,
        limit: 2,
        tasks: TASKS.slice(0, 2)
      }),
      { mode: 'full', pageSize: 5 }
    );
    expect(withTotal.hasMore).toBe(true);
    expect(withTotal.nextCursor).toBe('2');

    const withoutTotal = await plugin.pull(
      makePullContext(makeConfig('zt-valid-token'), {
        page: 1,
        limit: 2,
        tasks: TASKS.slice(0, 2)
      }),
      { mode: 'full', pageSize: 5 }
    );
    expect(withoutTotal.hasMore).toBe(true);
    expect(withoutTotal.nextCursor).toBe('2');

    const lastPage = await plugin.pull(
      makePullContext(makeConfig('zt-valid-token'), {
        page: 3,
        total: 5,
        limit: 2,
        tasks: [TASKS[4]]
      }),
      { mode: 'full', pageSize: 5, cursor: '3' }
    );
    expect(lastPage.hasMore).toBe(false);
    expect(lastPage.nextCursor).toBeUndefined();
  });

  it('goes through the egress guard (loopback blocked without the test-only flag)', async () => {
    await expect(
      runPluginSync(plugin, { config: makeConfig('zt-valid-token'), mode: 'full' })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'network' });
  });

  it('forwards ctx.signal to fetch requests', async () => {
    const controller = new AbortController();
    const seen: AbortSignal[] = [];
    const ctx: PluginContext = {
      config: makeConfig('zt-valid-token'),
      fetch: (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (init?.signal) seen.push(init.signal as AbortSignal);
        throw new Error('aborted in test');
      }) as typeof fetch,
      now: () => new Date(),
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      signal: controller.signal
    };
    await expect(plugin.pull(ctx, { mode: 'full' })).rejects.toBeTruthy();
    expect(seen).toEqual([controller.signal]);
  });
});
