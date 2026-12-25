import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertDataSourcePlugin,
  createEgressGuard,
  runPluginSync,
  validateDataSourceManifest,
  type PluginContext
} from '../src/index.js';
import { manifest, plugin } from '../example/demo-source-plugin.js';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.headers.authorization !== 'Bearer demo-token') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const page = url.searchParams.get('page') ?? '1';
    const body =
      page === '1'
        ? { items: [{ id: '1', title: 'First', updatedAt: '2026-12-20T00:00:00.000Z' }], hasMore: true }
        : { items: [{ id: '2', title: 'Second', closed: true, updatedAt: '2026-12-21T00:00:00.000Z' }], hasMore: false };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
});

describe('example data source plugin', () => {
  it('satisfies the frozen v1 contract', () => {
    expect(validateDataSourceManifest(manifest).apiVersion).toBe(1);
    expect(assertDataSourcePlugin(plugin)).toBe(plugin);
  });

  it('works through the egress guard and sync orchestrator', async () => {
    const config = { baseUrl, token: 'demo-token' };
    const guard = createEgressGuard({ manifest, config, allowLoopbackForTests: true });
    const ctx: PluginContext = {
      config,
      fetch: guard.fetch,
      now: () => new Date('2026-12-25T00:00:00.000Z'),
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      signal: new AbortController().signal
    };
    await expect(plugin.testConnection(ctx)).resolves.toEqual({ ok: true });
    const firstPage = await plugin.pull(ctx, { mode: 'full' });
    expect(firstPage.items.map((item) => item.externalId)).toEqual(['demo:1']);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).toBe('2');

    const result = await runPluginSync(plugin, {
      config,
      mode: 'full',
      hostOptions: { allowLoopbackForTests: true }
    });
    expect(result.items.map((item) => item.externalId)).toEqual(['demo:1', 'demo:2']);
    expect(result.pages).toBe(2);
    expect(result.duplicates).toBe(0);
  });

  it('reports rejected credentials as a non-ok connection test', async () => {
    const config = { baseUrl, token: 'wrong-token' };
    const guard = createEgressGuard({ manifest, config, allowLoopbackForTests: true });
    const ctx: PluginContext = {
      config,
      fetch: guard.fetch,
      now: () => new Date('2026-12-25T00:00:00.000Z'),
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      signal: new AbortController().signal
    };
    await expect(plugin.testConnection(ctx)).resolves.toEqual({ ok: false, message: 'HTTP 401' });
  });
});
