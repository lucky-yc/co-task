import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PluginError,
  runPluginSync,
  runPluginTestConnection,
  type DataSourceManifest,
  type DataSourcePlugin,
  type PullResult
} from '@cotask/plugin-sdk';
import { isGetOnlyPlugin, workerHostOptions } from '../../src/workers/plugin-host';
import { PLUGIN_ID as ZENTAO_ID, plugin as zentaoPlugin } from '@cotask/plugin-zentao';

const servers: Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop()!;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});

function readOnlyManifest(id = ZENTAO_ID): DataSourceManifest {
  return {
    id,
    name: 'Read only probe',
    version: '0.0.0',
    apiVersion: 1,
    entry: 'dist/index.js',
    readOnly: true,
    poll: { minIntervalSec: 300, defaultIntervalSec: 900 },
    permissions: { network: ['$config.baseUrl'], secrets: [] },
    capabilities: { incremental: false, pagination: 'page', auth: 'token' },
    configSchema: {
      type: 'object',
      required: ['baseUrl'],
      properties: { baseUrl: { type: 'string', title: 'Base URL', format: 'uri' } }
    }
  };
}

function probePlugin(baseUrl: string, method: string): DataSourcePlugin {
  return {
    manifest: readOnlyManifest(),
    async pull(ctx): Promise<PullResult> {
      await ctx.fetch(`${baseUrl}/write`, {
        method,
        ...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' })
      });
      return { items: [], hasMore: false };
    },
    async testConnection(ctx) {
      try {
        await ctx.fetch(`${baseUrl}/write`, { method, body: '{}' });
        return { ok: true };
      } catch (error) {
        return { ok: false, message: error instanceof PluginError ? error.code : 'unknown' };
      }
    }
  };
}

describe('M8 read-only plugin worker guard', () => {
  it('forces readOnlyOnly from the manifest flag and ignores request-supplied overrides', () => {
    const request = {
      pluginId: 'read-only-probe',
      config: { baseUrl: 'http://10.10.0.66/zentao/api.php/v1' },
      readOnlyOnly: false,
      rejectRedirects: false,
      allowPrivateNetwork: true,
      hostOptions: {
        readOnlyOnly: false,
        rejectRedirects: false,
        allowPrivateNetwork: true
      }
    } as unknown as Parameters<typeof workerHostOptions>[0];
    expect(isGetOnlyPlugin(zentaoPlugin)).toBe(true);
    expect(isGetOnlyPlugin({ manifest: readOnlyManifest('read-only-probe') })).toBe(false);
    expect(isGetOnlyPlugin({ manifest: readOnlyManifest() })).toBe(true);
    const readOnly = workerHostOptions(request, isGetOnlyPlugin({ manifest: readOnlyManifest() }));
    expect(readOnly).toMatchObject({
      readOnlyOnly: true,
      allowPrivateNetwork: true
    });
    expect('rejectRedirects' in readOnly).toBe(false);
    expect(workerHostOptions(request, false).readOnlyOnly).toBe(false);

    const loopbackAttempt = workerHostOptions(
      { pluginId: 'read-only-probe', config: {}, allowLoopbackForTests: true } as unknown as Parameters<
        typeof workerHostOptions
      >[0],
      true
    );
    expect(loopbackAttempt).not.toHaveProperty('allowLoopbackForTests');
    expect(loopbackAttempt.readOnlyOnly).toBe(true);
  });

  it('blocks every non-GET request from a read-only plugin before it reaches the mock server', async () => {
    const requests: Array<{ method: string; url: string }> = [];
    const server = createServer((req, res) => {
      requests.push({ method: req.method ?? '', url: req.url ?? '' });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ page: 1, total: 0, limit: 20, tasks: [] }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const config = { baseUrl };
    const probe = probePlugin(baseUrl, 'GET');
    expect(isGetOnlyPlugin(probe)).toBe(true);
    const hostOptions = {
      ...workerHostOptions({ pluginId: ZENTAO_ID, config, hostOptions: { allowLoopback: true } }, isGetOnlyPlugin(probe)),
      allowLoopback: true
    };

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'HEAD']) {
      await expect(
        runPluginSync(probePlugin(baseUrl, method), { config, mode: 'full', hostOptions })
      ).rejects.toMatchObject({ name: 'PluginError', code: 'read_only_violation' });
      const probe = await runPluginTestConnection(probePlugin(baseUrl, method), { config, hostOptions });
      expect(probe).toEqual({ ok: false, message: 'read_only_violation' });
    }
    expect(requests).toEqual([]);

    const allowed = await runPluginSync(probePlugin(baseUrl, 'GET'), { config, mode: 'full', hostOptions });
    expect(allowed.items).toEqual([]);
    expect(requests).toEqual([{ method: 'GET', url: '/write' }]);
  });

});
