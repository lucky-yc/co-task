import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PluginError,
  createEgressGuard,
  runPluginSync,
  runPluginTestConnection,
  type DataSourcePlugin,
  type InboxItem,
  type PullOptions,
  type PullResult
} from '../src/index.js';

let server: Server;
let port: number;

beforeAll(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', etag: '"v42"' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
});

function item(externalId: string): InboxItem {
  return {
    sourceId: 'etag-demo',
    externalId,
    fingerprint: `fp-${externalId}`,
    title: `Item ${externalId}`,
    status: 'open',
    updatedAt: '2026-12-20T00:00:00.000Z'
  };
}

describe('plugin-sdk host M4 features', () => {
  it('passes ETag only on the first page and returns the latest ETag', async () => {
    const seen: PullOptions[] = [];
    const plugin: DataSourcePlugin = {
      manifest: {
        id: 'etag-demo',
        name: 'ETag demo',
        version: '1.0.0',
        apiVersion: 1,
        entry: 'dist/index.js',
        description: 'demo',
        readOnly: true,
        poll: { minIntervalSec: 60, defaultIntervalSec: 300 },
        permissions: { network: ['https://etag.example.test'], secrets: [] },
        capabilities: { incremental: true, pagination: 'cursor', auth: 'token' },
        configSchema: { type: 'object', required: [], properties: {} }
      },
      testConnection: async () => ({ ok: true }),
      pull: async (_ctx, options): Promise<PullResult> => {
        seen.push(options);
        if (options.cursor === undefined) return { items: [item('1')], hasMore: true, nextCursor: 'p2', etag: '"v1"' };
        return { items: [item('2')], hasMore: false, etag: '"v2"' };
      }
    };

    const result = await runPluginSync(plugin, {
      config: {},
      mode: 'incremental',
      etag: '"v0"',
      pageSize: 1
    });
    expect(result.items.map((entry) => entry.externalId)).toEqual(['1', '2']);
    expect(result.etag).toBe('"v2"');
    expect(seen[0]?.etag).toBe('"v0"');
    expect(seen[1]?.etag).toBeUndefined();
  });

  it('runPluginTestConnection returns guarded network denial and plugin results', async () => {
    let mode: 'ok' | 'throw' = 'ok';
    const config: Record<string, unknown> = { baseUrl: `http://127.0.0.1:${port}` };
    const plugin: DataSourcePlugin = {
      manifest: {
        id: 'probe-demo',
        name: 'Probe demo',
        version: '1.0.0',
        apiVersion: 1,
        entry: 'dist/index.js',
        description: 'demo',
        readOnly: true,
        poll: { minIntervalSec: 60, defaultIntervalSec: 300 },
        permissions: { network: ['$config.baseUrl'], secrets: [] },
        capabilities: { incremental: false, pagination: 'page', auth: 'token' },
        configSchema: { type: 'object', required: ['baseUrl'], properties: { baseUrl: { type: 'string', title: 'Base URL' } } }
      },
      pull: async () => ({ items: [], hasMore: false }),
      testConnection: async (ctx) => {
        if (mode === 'throw') throw new PluginError('schema_mismatch', 'bad payload');
        const response = await ctx.fetch(`${String(ctx.config.baseUrl)}/probe`);
        return response.ok ? { ok: true } : { ok: false, message: 'HTTP error' };
      }
    };

    await expect(runPluginTestConnection(plugin, { config })).resolves.toEqual({ ok: false, message: 'network' });
    await expect(
      runPluginTestConnection(plugin, { config, hostOptions: { allowLoopback: true } })
    ).resolves.toEqual({ ok: true });
    mode = 'throw';
    await expect(
      runPluginTestConnection(plugin, { config, hostOptions: { allowLoopback: true } })
    ).resolves.toEqual({ ok: false, message: 'schema_mismatch' });
  });

  it('supports explicit allowLoopback while blocking metadata and private hosts', () => {
    const manifest = {
      id: 'lb-demo',
      name: 'LB demo',
      version: '1.0.0',
      apiVersion: 1 as const,
      entry: 'dist/index.js',
      description: 'demo',
      readOnly: true as const,
      poll: { minIntervalSec: 60, defaultIntervalSec: 300 },
      permissions: { network: ['http://127.0.0.1:8080', 'http://169.254.169.254', 'http://10.0.0.1'], secrets: [] },
      capabilities: { incremental: false, pagination: 'page' as const, auth: 'token' as const },
      configSchema: { type: 'object' as const, required: [], properties: {} }
    };
    expect(() => createEgressGuard({ manifest, config: {} }).assertUrl('http://127.0.0.1:8080/x')).toThrow();
    expect(() =>
      createEgressGuard({ manifest, config: {}, allowLoopback: true }).assertUrl('http://127.0.0.1:8080/x')
    ).not.toThrow();
    expect(() =>
      createEgressGuard({ manifest, config: {}, allowLoopback: true }).assertUrl('http://169.254.169.254/latest')
    ).toThrow();
    expect(() =>
      createEgressGuard({ manifest, config: {}, allowLoopback: true }).assertUrl('http://10.0.0.1/x')
    ).toThrow();
  });

  it('rate limits sustained outbound requests and aborts while waiting', async () => {
    const manifest = {
      id: 'rate-demo',
      name: 'Rate demo',
      version: '1.0.0',
      apiVersion: 1 as const,
      entry: 'dist/index.js',
      description: 'demo',
      readOnly: true as const,
      poll: { minIntervalSec: 60, defaultIntervalSec: 300 },
      permissions: { network: [`http://127.0.0.1:${port}`], secrets: [] },
      capabilities: { incremental: false, pagination: 'page' as const, auth: 'token' as const },
      configSchema: { type: 'object' as const, required: [], properties: {} }
    };
    const guard = createEgressGuard({
      manifest,
      config: {},
      allowLoopback: true,
      maxRequestsPerSecond: 1
    });
    const url = `http://127.0.0.1:${port}/rate`;
    await (await guard.fetch(url)).json();
    const started = Date.now();
    await guard.fetch(url);
    expect(Date.now() - started).toBeGreaterThanOrEqual(800);

    const controller = new AbortController();
    const pending = guard.fetch(url, { signal: controller.signal });
    setTimeout(() => controller.abort(), 60);
    await expect(pending).rejects.toMatchObject({ code: 'network' });
  });
});
