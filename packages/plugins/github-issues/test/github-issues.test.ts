import { createServer, type Server, type ServerResponse } from 'node:http';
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
import { PLUGIN_ID, manifest, plugin } from '../src/index.js';

const ITEMS = [
  {
    id: 1001,
    number: 1,
    title: 'Bug: 登录失败',
    state: 'open',
    html_url: 'https://github.com/acme/demo/issues/1',
    updated_at: '2026-12-20T08:00:00Z',
    assignee: { login: 'alice' },
    labels: [{ name: 'bug' }]
  },
  {
    id: 1002,
    number: 2,
    title: 'Feature: 导出 CSV',
    state: 'open',
    html_url: 'https://github.com/acme/demo/issues/2',
    updated_at: '2026-12-21T09:00:00Z',
    assignee: null,
    labels: []
  },
  {
    id: 1003,
    number: 3,
    title: 'Chore: 升级依赖',
    state: 'closed',
    html_url: 'https://github.com/acme/demo/issues/3',
    updated_at: '2026-12-19T07:00:00Z',
    assignee: { login: 'bob' }
  },
  {
    id: 1004,
    number: 4,
    title: 'PR: 重构',
    state: 'open',
    html_url: 'https://github.com/acme/demo/issues/4',
    updated_at: '2026-12-22T10:00:00Z',
    pull_request: { url: 'https://api.github.com/repos/acme/demo/pulls/4' }
  },
  {
    id: 1005,
    number: 5,
    title: 'Feature: 深色模式',
    state: 'open',
    html_url: 'https://github.com/acme/demo/issues/5',
    updated_at: '2026-12-23T11:00:00Z',
    assignee: { login: 'carol' },
    labels: [{ name: 'enhancement' }]
  }
];

let server: Server;
let port: number;
let lastQuery: URLSearchParams | undefined;
let lastIfNoneMatch: string | undefined;
let requestCount = 0;

function writeJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
}

function buildLinkHeader(
  reqHost: string,
  pathname: string,
  params: { state: string; perPage: number; since: string | null },
  page: number,
  totalPages: number,
  relative: boolean
): string | undefined {
  if (page >= totalPages) return undefined;
  const build = (targetPage: number): string => {
    const query = new URLSearchParams();
    query.set('state', params.state);
    query.set('per_page', String(params.perPage));
    if (params.since !== null) query.set('since', params.since);
    if (targetPage > 1) query.set('page', String(targetPage));
    const pathAndQuery = `${pathname}?${query.toString()}`;
    return relative ? pathAndQuery : `http://${reqHost}${pathAndQuery}`;
  };
  return `<${build(totalPages)}>; rel="last", <${build(page + 1)}>; rel="next"`;
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    requestCount += 1;
    lastQuery = url.searchParams;
    const ifNoneMatch = req.headers['if-none-match'];
    lastIfNoneMatch = typeof ifNoneMatch === 'string' ? ifNoneMatch : undefined;
    const match = /^\/repos\/([^/]+)\/([^/]+)\/issues$/.exec(url.pathname);
    if (req.method !== 'GET' || !match) {
      writeJson(res, 404, { message: 'Not Found' });
      return;
    }
    const owner = decodeURIComponent(match[1] ?? '');
    const auth = req.headers['authorization'];
    const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';

    if (bearer === 'bad-token') {
      writeJson(res, 401, { message: 'Bad credentials' });
      return;
    }
    if (bearer === 'rate-limit-token') {
      writeJson(res, 429, { message: 'API rate limit exceeded' }, { 'retry-after': '1' });
      return;
    }
    if (bearer === 'rate-limit-403-token') {
      const resetSeconds = Math.floor(Date.now() / 1000) + 120;
      writeJson(
        res,
        403,
        { message: 'API rate limit exceeded' },
        { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetSeconds) }
      );
      return;
    }
    if (bearer === 'schema-error-token') {
      writeJson(res, 200, { message: 'not an array' });
      return;
    }
    if (bearer === 'bad-item-token') {
      writeJson(res, 200, [{ id: 1, number: 1, title: 'missing fields' }]);
      return;
    }
    if (bearer === 'etag-token') {
      res.writeHead(304, { etag: '"etag-1"' });
      res.end();
      return;
    }
    if (bearer !== 'ghp_mocktoken') {
      writeJson(res, 401, { message: 'Bad credentials' });
      return;
    }

    const state = url.searchParams.get('state') ?? 'open';
    const perPage = Number(url.searchParams.get('per_page') ?? '30');
    const page = Number(url.searchParams.get('page') ?? '1');
    const since = url.searchParams.get('since');
    // The mock returns the whole fixture regardless of `state` so closed-state normalization is covered;
    // the request itself still carries `state=open`, which is asserted by the test.
    let filtered = ITEMS.slice();
    if (since !== null && since !== '') {
      const sinceMs = Date.parse(since);
      if (!Number.isNaN(sinceMs)) {
        filtered = filtered.filter((item) => Date.parse(item.updated_at) >= sinceMs);
      }
    }
    const start = (page - 1) * perPage;
    const pageItems = filtered.slice(start, start + perPage);
    const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
    const link = buildLinkHeader(req.headers.host ?? `127.0.0.1:${port}`, url.pathname, { state, perPage, since }, page, totalPages, owner === 'relorg');
    const headers: Record<string, string> = { etag: '"etag-page"' };
    if (link !== undefined) headers['link'] = link;
    writeJson(res, 200, pageItems, headers);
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

function makeConfig(token: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    owner: 'acme',
    repo: 'demo',
    ...overrides
  };
}

function makeContext(config: Record<string, unknown>): PluginContext {
  const guard = createEgressGuard({
    manifest,
    config,
    allowLoopbackForTests: true
  });
  return {
    config,
    fetch: guard.fetch,
    now: () => new Date(),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    signal: new AbortController().signal
  };
}

const hostOptions = { allowLoopbackForTests: true } as const;

function currentQuery(): URLSearchParams | undefined {
  return lastQuery;
}

describe('github-issues plugin contract', () => {
  it('exposes a valid read-only manifest with $config.baseUrl plus default api.github.com egress', () => {
    expect(PLUGIN_ID).toBe('github-issues');
    expect(manifest.id).toBe('github-issues');
    expect(DataSourceManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest.readOnly).toBe(true);
    expect(manifest.capabilities.pagination).toBe('link');
    expect(manifest.capabilities.auth).toBe('pat');
    expect(manifest.permissions.network).toEqual(['$config.baseUrl', 'https://api.github.com']);
    expect(manifest.permissions.secrets).toEqual(['token']);
  });

  it('allows the default api.github.com base URL when baseUrl is omitted', () => {
    const config = { token: 'ghp_mocktoken', owner: 'acme', repo: 'demo' };
    const guard = createEgressGuard({ manifest, config });
    expect(() => guard.assertUrl('https://api.github.com/repos/acme/demo/issues?state=open')).not.toThrow();
    expect(() => guard.assertUrl('http://api.github.com/repos/acme/demo/issues')).toThrow(/allowlist/i);

    const customGuard = createEgressGuard({ manifest, config: { ...config, baseUrl: 'https://github.enterprise.test' } });
    expect(() => customGuard.assertUrl('https://github.enterprise.test/api/v3/repos/acme/demo/issues')).not.toThrow();
  });

  it('follows Link headers across pages, excludes PRs by default and normalizes fields', async () => {
    lastQuery = undefined;
    const result = await runPluginSync(plugin, {
      config: makeConfig('ghp_mocktoken'),
      mode: 'full',
      pageSize: 2,
      hostOptions
    });

    expect(result.pages).toBe(3);
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeUndefined();
    expect(result.duplicates).toBe(0);
    expect(result.items.map((item) => item.externalId)).toEqual([
      'github:1001',
      'github:1002',
      'github:1003',
      'github:1005'
    ]);
    expect(currentQuery()?.get('state')).toBe('open');
    expect(currentQuery()?.get('per_page')).toBe('2');

    const first = result.items[0];
    expect(first).toBeDefined();
    if (first) {
      expect(first.sourceId).toBe('github-issues');
      expect(first.title).toBe('Bug: 登录失败');
      expect(first.status).toBe('open');
      expect(first.assignee).toBe('alice');
      expect(first.url).toBe('https://github.com/acme/demo/issues/1');
      expect(first.updatedAt).toBe('2026-12-20T08:00:00.000Z');
      expect(first.fingerprint).toBe(
        fingerprintOf([1, 'open', '2026-12-20T08:00:00.000Z', 'Bug: 登录失败'])
      );
      expect(first.raw).toMatchObject({ id: 1001, number: 1 });
    }

    const second = result.items[1];
    expect(second?.assignee).toBeUndefined();
    expect(second?.updatedAt).toBe('2026-12-21T09:00:00.000Z');

    const third = result.items[2];
    expect(third?.status).toBe('closed');
    expect(third?.assignee).toBe('bob');
    expect(third?.updatedAt).toBe('2026-12-19T07:00:00.000Z');

    expect(result.items[3]?.assignee).toBe('carol');
    expect(result.items[3]?.status).toBe('open');
    expect(result.items[3]?.updatedAt).toBe('2026-12-23T11:00:00.000Z');

    const fingerprints = result.items.map((item) => item.fingerprint);
    expect(new Set(fingerprints).size).toBe(4);
    expect(fingerprints.every((fp) => /^[0-9a-f]{64}$/.test(fp))).toBe(true);
  });

  it('includes pull requests when includePullRequests is enabled (boolean or string)', async () => {
    for (const includePullRequests of [true, 'true']) {
      const result = await runPluginSync(plugin, {
        config: makeConfig('ghp_mocktoken', { includePullRequests, perPage: 2 }),
        mode: 'full',
        hostOptions
      });
      expect(result.pages).toBe(3);
      expect(result.items.map((item) => item.externalId)).toEqual([
        'github:1001',
        'github:1002',
        'github:1003',
        'github:1004',
        'github:1005'
      ]);
      expect(result.items[3]?.title).toBe('PR: 重构');
    }
  });

  it('resolves relative Link headers against the request URL', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig('ghp_mocktoken', { owner: 'relorg', perPage: 2 }),
      mode: 'full',
      hostOptions
    });
    expect(result.pages).toBe(3);
    expect(result.items.map((item) => item.externalId)).toEqual([
      'github:1001',
      'github:1002',
      'github:1003',
      'github:1005'
    ]);
  });

  it('passes since to the API in incremental mode', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig('ghp_mocktoken'),
      mode: 'incremental',
      since: '2026-12-21T09:00:00Z',
      pageSize: 2,
      hostOptions
    });
    expect(result.pages).toBe(2);
    expect(result.items.map((item) => item.externalId)).toEqual(['github:1002', 'github:1005']);
  });

  it('resumes pagination from the nextCursor URL', async () => {
    const config = makeConfig('ghp_mocktoken');
    const ctx = makeContext(config);
    const firstPage = await plugin.pull(ctx, { mode: 'full', pageSize: 2 });
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).toBeDefined();
    expect(firstPage.nextCursor).toContain('page=2');
    expect(firstPage.items.map((item) => item.externalId)).toEqual(['github:1001', 'github:1002']);

    const resumed = await runPluginSync(plugin, {
      config,
      mode: 'full',
      cursor: firstPage.nextCursor,
      pageSize: 2,
      hostOptions
    });
    expect(resumed.pages).toBe(2);
    expect(resumed.items.map((item) => item.externalId)).toEqual(['github:1003', 'github:1005']);
  });

  it('returns no items on HTTP 304 (not modified)', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig('etag-token'),
      mode: 'incremental',
      since: '2026-12-21T09:00:00Z',
      hostOptions
    });
    expect(result.pages).toBe(1);
    expect(result.items).toEqual([]);
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeUndefined();
  });

  it('sends If-None-Match from options.etag and surfaces response ETags', async () => {
    lastIfNoneMatch = undefined;
    const config = makeConfig('ghp_mocktoken');
    const first = await plugin.pull(makeContext(config), {
      mode: 'incremental',
      since: '2026-12-21T09:00:00Z',
      pageSize: 3,
      etag: '"etag-prev"'
    });
    expect(lastIfNoneMatch).toBe('"etag-prev"');
    expect(first.etag).toBe('"etag-page"');
    expect(first.items.map((item) => item.externalId)).toEqual(['github:1002', 'github:1005']);

    const notModified = await plugin.pull(makeContext(makeConfig('etag-token')), {
      mode: 'incremental',
      since: '2026-12-21T09:00:00Z',
      etag: '"etag-1"'
    });
    expect(notModified.items).toEqual([]);
    expect(notModified.etag).toBe('"etag-1"');
    expect(notModified.hasMore).toBe(false);
  });

  it('handles a single page with no Link header', async () => {
    const result = await runPluginSync(plugin, {
      config: makeConfig('ghp_mocktoken', { perPage: 100 }),
      mode: 'full',
      hostOptions
    });
    expect(result.pages).toBe(1);
    expect(result.items).toHaveLength(4);
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeUndefined();
  });

  it('maps 401 to auth_expired', async () => {
    await expect(
      runPluginSync(plugin, { config: makeConfig('bad-token'), mode: 'full', hostOptions })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'auth_expired', status: 401 });
  });

  it('maps 429 and 403 rate limits to rate_limited', async () => {
    let caught: unknown;
    try {
      await runPluginSync(plugin, { config: makeConfig('rate-limit-token'), mode: 'full', hostOptions });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PluginError);
    expect((caught as PluginError).code).toBe('rate_limited');
    expect((caught as PluginError).status).toBe(429);
    expect((caught as PluginError).retryAfterMs).toBe(1000);

    let caught403: unknown;
    try {
      await runPluginSync(plugin, { config: makeConfig('rate-limit-403-token'), mode: 'full', hostOptions });
    } catch (err) {
      caught403 = err;
    }
    expect(caught403).toBeInstanceOf(PluginError);
    const err403 = caught403 as PluginError;
    expect(err403.code).toBe('rate_limited');
    expect(err403.status).toBe(403);
    expect(err403.retryAfterMs).toBeDefined();
    expect(err403.retryAfterMs ?? 0).toBeGreaterThan(0);
  });

  it('maps malformed bodies and bad items to schema_mismatch', async () => {
    for (const token of ['schema-error-token', 'bad-item-token']) {
      await expect(
        runPluginSync(plugin, { config: makeConfig(token), mode: 'full', hostOptions }),
        token
      ).rejects.toMatchObject({ name: 'PluginError', code: 'schema_mismatch' });
    }
  });

  it('rejects invalid config', async () => {
    await expect(
      runPluginSync(plugin, { config: { token: 'ghp_mocktoken', owner: 'acme' }, mode: 'full', hostOptions })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'unknown' });
  });

  it('goes through the egress guard (loopback blocked without the test-only flag)', async () => {
    const before = requestCount;
    await expect(
      runPluginSync(plugin, { config: makeConfig('ghp_mocktoken'), mode: 'full' })
    ).rejects.toMatchObject({ name: 'PluginError', code: 'network' });
    expect(requestCount).toBe(before);
  });

  it('forwards ctx.signal to fetch requests', async () => {
    const controller = new AbortController();
    const seen: Array<AbortSignal | null | undefined> = [];
    const ctx: PluginContext = {
      config: makeConfig('ghp_mocktoken'),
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
