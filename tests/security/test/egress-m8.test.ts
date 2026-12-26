import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PluginError,
  createEgressGuard,
  isAddressAllowed,
  type DataSourceManifest
} from '@cotask/plugin-sdk';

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

function manifest(egress: string[]): DataSourceManifest {
  return {
    id: 'm8-egress',
    name: 'M8 egress security',
    version: '0.0.0',
    apiVersion: 1,
    entry: 'dist/index.js',
    readOnly: true,
    poll: { minIntervalSec: 300, defaultIntervalSec: 900 },
    permissions: { network: egress, secrets: [] },
    capabilities: { incremental: false, pagination: 'page', auth: 'token' },
    configSchema: { type: 'object', required: [], properties: {} }
  };
}

async function listen(
  handler: (request: { method: string; url: string; headers: Record<string, string | string[] | undefined> }, response: ServerResponse) => void
): Promise<{ baseUrl: string; requests: Array<{ method: string; url: string; headers: Record<string, string | string[] | undefined> }> }> {
  const requests: Array<{ method: string; url: string; headers: Record<string, string | string[] | undefined> }> = [];
  const server = createServer((req, res) => {
    const record = { method: req.method ?? '', url: req.url ?? '', headers: req.headers };
    requests.push(record);
    handler(record, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { baseUrl: `http://127.0.0.1:${port}`, requests };
}

async function expectPluginError(
  promise: Promise<unknown>,
  code: PluginError['code'],
  pattern?: RegExp
): Promise<PluginError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught, 'expected promise to reject').toBeInstanceOf(PluginError);
  const pluginError = caught as PluginError;
  expect(pluginError.code).toBe(code);
  if (pattern) expect(pluginError.message).toMatch(pattern);
  return pluginError;
}

describe('security M8: readOnlyOnly GET-only guard', () => {
  it('rejects every non-GET method with read_only_violation and never reaches the server', async () => {
    const { baseUrl, requests } = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const guard = createEgressGuard({
      manifest: manifest(['$config.baseUrl']),
      config: { baseUrl },
      allowLoopback: true,
      readOnlyOnly: true
    });
    const methods = ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'HEAD'];
    for (const method of methods) {
      await expectPluginError(
        guard.fetch(`${baseUrl}/write`, {
          method,
          ...(method === 'HEAD' ? {} : { body: '{}' })
        }),
        'read_only_violation',
        /read-only plugin blocked/i
      );
    }
    await expectPluginError(
      guard.fetch(`${baseUrl}/lower`, { method: 'post', body: '{}' }),
      'read_only_violation'
    );
    expect(requests).toEqual([]);

    const ok = await guard.fetch(`${baseUrl}/read`, { method: 'GET' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    expect(requests.map((req) => `${req.method} ${req.url}`)).toEqual(['GET /read']);
  });

  it('rejects non-GET requests before DNS resolution or URL allowlist checks', async () => {
    const resolverCalls: string[] = [];
    const guard = createEgressGuard({
      manifest: manifest(['https://allowed.example.test']),
      config: {},
      readOnlyOnly: true,
      resolveHostForTests: async (hostname) => {
        resolverCalls.push(hostname);
        return [{ address: '93.184.216.34', family: 4 }];
      }
    });
    const error = await expectPluginError(
      guard.fetch('https://allowed.example.test/write', { method: 'DELETE' }),
      'read_only_violation'
    );
    expect(error.message).toContain('DELETE');
    expect(resolverCalls).toEqual([]);
  });

  it('rejects redirects when rejectRedirects is set for the login channel', async () => {
    const { baseUrl, requests } = await listen((_req, res) => {
      res.writeHead(302, { location: '/api.php/v1/elsewhere' });
      res.end();
    });
    const guard = createEgressGuard({
      manifest: manifest(['$config.baseUrl']),
      config: { baseUrl },
      allowLoopback: true,
      rejectRedirects: true
    });
    await expectPluginError(guard.fetch(`${baseUrl}/api.php/v1/tokens`), 'network', /redirects are not allowed/i);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/api.php/v1/tokens');
  });
});

describe('security M8: allowPrivateNetwork RFC1918 opt-in', () => {
  it('allows only RFC1918 IPv4 through the explicit private-network flag', () => {
    for (const allowed of ['10.0.0.1', '10.255.255.254', '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.168.255.254']) {
      expect(isAddressAllowed(allowed, false, true), allowed).toBe(true);
      expect(isAddressAllowed(allowed, false, false), allowed).toBe(false);
      expect(isAddressAllowed(allowed, true, false), allowed).toBe(false);
    }
    expect(isAddressAllowed('8.8.8.8', false, false)).toBe(true);
    expect(isAddressAllowed('172.15.255.255', false, false)).toBe(true);
    expect(isAddressAllowed('172.32.0.1', false, false)).toBe(true);
  });

  it('never allows loopback through allowPrivateNetwork and never allows metadata, link-local, CGNAT, reserved, multicast or ULA', () => {
    const alwaysBlockedWithPrivate = [
      '127.0.0.1',
      '127.1.2.3',
      '::1',
      '169.254.169.254',
      '169.254.1.1',
      'fe80::1',
      '0.0.0.0',
      '100.64.0.1',
      '192.0.2.10',
      '198.18.0.1',
      '224.0.0.1',
      '255.255.255.255',
      'fc00::1',
      'fd12:3456::1',
      '::ffff:10.0.0.1',
      '::ffff:192.168.1.1'
    ];
    for (const address of alwaysBlockedWithPrivate) {
      expect(isAddressAllowed(address, false, true), address).toBe(false);
    }
    for (const loopback of ['127.0.0.1', '::1']) {
      expect(isAddressAllowed(loopback, true, false), loopback).toBe(true);
    }
  });

  it('enforces the matrix on URL literals and DNS answers', async () => {
    const base = 'http://10.10.0.66/zentao/api.php/v1';
    const blockedUrls = [
      'http://127.0.0.1:8080/',
      'http://localhost:8080/',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/',
      'http://224.0.0.1/',
      'http://[fe80::1]/',
      'http://[fc00::1]/',
      'http://[::ffff:10.0.0.1]/',
      'http://0.0.0.0/'
    ];
    const egress = [base, 'http://172.16.0.1', 'http://192.168.1.10', ...blockedUrls];
    const guard = createEgressGuard({
      manifest: manifest(egress),
      config: { baseUrl: base },
      allowPrivateNetwork: true
    });
    expect(guard.assertUrl(base).hostname).toBe('10.10.0.66');
    expect(guard.assertUrl('http://172.16.0.1/items').hostname).toBe('172.16.0.1');
    expect(guard.assertUrl('http://192.168.1.10/items').hostname).toBe('192.168.1.10');
    for (const blocked of blockedUrls) {
      expect(() => guard.assertUrl(blocked), blocked).toThrow(PluginError);
    }

    const defaultOff = createEgressGuard({
      manifest: manifest([base]),
      config: { baseUrl: base }
    });
    expect(() => defaultOff.assertUrl(base)).toThrow(/blocked private/i);

    const loopbackOnly = createEgressGuard({
      manifest: manifest([base]),
      config: { baseUrl: base },
      allowLoopback: true
    });
    expect(() => loopbackOnly.assertUrl(base)).toThrow(/blocked private/i);

    const metadataDns = createEgressGuard({
      manifest: manifest(['https://internal.example.test']),
      config: {},
      allowPrivateNetwork: true,
      resolveHostForTests: async () => [{ address: '169.254.169.254', family: 4 }]
    });
    await expectPluginError(metadataDns.fetch('https://internal.example.test/items'), 'network', /link_local/i);

    const loopbackDns = createEgressGuard({
      manifest: manifest(['https://internal.example.test']),
      config: {},
      allowPrivateNetwork: true,
      resolveHostForTests: async () => [{ address: '127.0.0.1', family: 4 }]
    });
    await expectPluginError(loopbackDns.fetch('https://internal.example.test/items'), 'network', /loopback/i);

    const mixedDns = createEgressGuard({
      manifest: manifest(['https://internal.example.test']),
      config: {},
      allowPrivateNetwork: true,
      resolveHostForTests: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '100.64.0.5', family: 4 }
      ]
    });
    await expectPluginError(mixedDns.fetch('https://internal.example.test/items'), 'network', /reserved/i);

    const privateDnsDefaultOff = createEgressGuard({
      manifest: manifest(['https://internal.example.test']),
      config: {},
      resolveHostForTests: async () => [{ address: '10.10.0.66', family: 4 }]
    });
    await expectPluginError(
      privateDnsDefaultOff.fetch('https://internal.example.test/items'),
      'network',
      /blocked private/i
    );
  });

  it('re-validates redirect hops against the private-network opt-in and rejects metadata targets', async () => {
    const { baseUrl, requests } = await listen((req, res) => {
      if (req.url === '/start') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      if (req.url === '/to-private') {
        res.writeHead(302, { location: 'http://10.10.0.66/zentao/api.php/v1/executions' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
    const guard = createEgressGuard({
      manifest: manifest(['$config.baseUrl', 'http://169.254.169.254']),
      config: { baseUrl },
      allowLoopback: true,
      allowPrivateNetwork: true
    });
    await expectPluginError(guard.fetch(`${baseUrl}/start`), 'network', /link_local|metadata/i);

    const privateBlocked = createEgressGuard({
      manifest: manifest(['$config.baseUrl', 'http://10.10.0.66']),
      config: { baseUrl },
      allowLoopback: true,
      allowPrivateNetwork: false
    });
    await expectPluginError(privateBlocked.fetch(`${baseUrl}/to-private`), 'network', /blocked private/i);
    expect(requests.map((req) => req.url)).toEqual(['/start', '/to-private']);
  });
});
