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
import { PLUGIN_ID as FEISHU_ID, plugin as feishuPlugin } from '@cotask/plugin-feishu-bitable';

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
    expect(isGetOnlyPlugin(feishuPlugin)).toBe(false);
    expect(feishuPlugin.manifest.readOnly).toBe(true);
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

  it('keeps Feishu POST auth and records search working through worker host options', async () => {
    const requests: Array<{ method: string; url: string }> = [];
    const server = createServer((req, res) => {
      requests.push({ method: req.method ?? '', url: req.url ?? '' });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      if (req.url?.startsWith('/auth/v3/tenant_access_token/internal')) {
        res.end(JSON.stringify({ code: 0, msg: 'ok', tenant_access_token: 't-worker-mock', expire: 7200 }));
        return;
      }
      res.end(
        JSON.stringify({
          code: 0,
          msg: 'success',
          data: {
            items: [{ record_id: 'rec1', fields: { Title: 'Worker path record' }, last_modified_time: 1766100000000 }],
            has_more: false,
            total: 1
          }
        })
      );
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const config = {
      baseUrl,
      appId: 'cli_worker_probe',
      appSecret: 'worker-probe-secret',
      appToken: 'app_worker',
      tableId: 'tbl_worker',
      pageSize: 10
    };
    expect(feishuPlugin.manifest.readOnly).toBe(true);
    expect(isGetOnlyPlugin(feishuPlugin)).toBe(false);
    const hostOptions = {
      ...workerHostOptions({ pluginId: FEISHU_ID, config, hostOptions: { allowLoopback: true } }, isGetOnlyPlugin(feishuPlugin)),
      allowLoopback: true
    };
    expect(hostOptions.readOnlyOnly).toBe(false);

    const result = await runPluginSync(feishuPlugin, { config, mode: 'full', hostOptions });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.title).toBe('Worker path record');
    const probe = await runPluginTestConnection(feishuPlugin, { config, hostOptions });
    expect(probe).toEqual({ ok: true });
    expect(requests.map((entry) => entry.method)).toEqual(['POST', 'POST', 'POST']);
    expect(requests[0]?.url).toBe('/auth/v3/tenant_access_token/internal');
    expect(requests[1]?.url).toContain('/bitable/v1/apps/app_worker/tables/tbl_worker/records/search');
  });
});
