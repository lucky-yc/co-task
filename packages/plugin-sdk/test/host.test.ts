import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PluginError,
  classifyIp,
  createEgressGuard,
  type DataSourceManifest
} from '../src/index.js';

function manifestWithEgress(egress: string[]): DataSourceManifest {
  return {
    id: 'guard-test',
    name: 'Guard Test',
    version: '1.0.0',
    apiVersion: 1,
    entry: 'dist/index.js',
    readOnly: true,
    poll: { minIntervalSec: 300, defaultIntervalSec: 900 },
    permissions: { network: egress, secrets: [] },
    capabilities: { incremental: true, pagination: 'page', auth: 'token' },
    configSchema: {
      type: 'object',
      required: ['baseUrl'],
      properties: {
        baseUrl: { type: 'string', title: 'Base URL', format: 'uri' }
      }
    }
  };
}

async function expectPluginError(promise: Promise<unknown>, code: PluginError['code'], messagePattern?: RegExp): Promise<PluginError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught, 'expected promise to reject').toBeInstanceOf(PluginError);
  const pluginError = caught as PluginError;
  expect(pluginError.code).toBe(code);
  if (messagePattern) expect(pluginError.message).toMatch(messagePattern);
  return pluginError;
}

let server: Server;
let port: number;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/ok') {
      res.writeHead(200, { 'content-type': 'application/json', 'x-custom': 'yes' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === '/redirect-same') {
      res.writeHead(302, { location: '/ok' });
      res.end();
      return;
    }
    if (url.pathname === '/redirect-out') {
      res.writeHead(302, { location: 'http://example.com/elsewhere' });
      res.end();
      return;
    }
    if (url.pathname === '/redirect-loop') {
      res.writeHead(302, { location: '/redirect-loop' });
      res.end();
      return;
    }
    if (url.pathname === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('x'.repeat(4096));
      return;
    }
    if (url.pathname === '/big-chunked') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      for (let i = 0; i < 10; i += 1) {
        res.write('y'.repeat(100));
      }
      res.end();
      return;
    }
    if (url.pathname === '/slow') {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ slow: true }));
      }, 250);
      return;
    }
    if (url.pathname === '/echo-host') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ host: req.headers.host }));
      return;
    }
    if (url.pathname === '/echo-post') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ method: req.method, body: Buffer.concat(chunks).toString('utf8') }));
      });
      return;
    }
    if (url.pathname === '/redirect-to') {
      res.writeHead(302, { location: url.searchParams.get('to') ?? '/' });
      res.end();
      return;
    }
    if (url.pathname === '/gzip') {
      const body = gzipSync(Buffer.from(JSON.stringify({ gzipped: true })));
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': String(body.byteLength) });
      res.end(body);
      return;
    }
    if (url.pathname === '/no-content') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address() as AddressInfo;
  port = address.port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
});

describe('egress guard: loopback, private and metadata blocking', () => {
  it('blocks loopback by default even when the allowlist matches $config.baseUrl', async () => {
    const baseUrl = `http://127.0.0.1:${port}`;
    const guard = createEgressGuard({ manifest: manifestWithEgress(['$config.baseUrl']), config: { baseUrl } });
    expect(() => guard.assertUrl(`${baseUrl}/ok`)).toThrow(PluginError);
    await expectPluginError(guard.fetch(`${baseUrl}/ok`), 'network', /loopback|blocked/i);
  });

  it('blocks loopback hostname localhost and IPv6 ::1 by default', async () => {
    const config = { baseUrl: `http://localhost:${port}` };
    const guard = createEgressGuard({ manifest: manifestWithEgress(['$config.baseUrl']), config });
    expect(() => guard.assertUrl(`http://localhost:${port}/ok`)).toThrow(/loopback/i);
    await expectPluginError(guard.fetch(`http://localhost:${port}/ok`), 'network', /loopback/i);

    const v6Config = { baseUrl: `http://[::1]:${port}` };
    const guardV6 = createEgressGuard({ manifest: manifestWithEgress(['$config.baseUrl']), config: v6Config });
    expect(() => guardV6.assertUrl(`http://[::1]:${port}/ok`)).toThrow(/loopback/i);
    await expectPluginError(guardV6.fetch(`http://[::1]:${port}/ok`), 'network', /loopback/i);
  });

  it('blocks metadata, private, link-local, unspecified, multicast and reserved IP literals', () => {
    const blockedUrls = [
      'http://169.254.169.254/latest/meta-data',
      'http://127.0.0.1/',
      'http://[::1]/',
      'http://localhost/',
      'http://0.0.0.0/',
      'http://10.0.0.5/',
      'http://172.16.0.1/',
      'http://192.168.1.1/',
      'http://[fe80::1]/',
      'http://[fc00::1]/',
      'http://[::ffff:7f00:1]/',
      'http://224.0.0.1/',
      'http://255.255.255.255/',
      'http://[::]/'
    ];
    const hosts = [
      '169.254.169.254',
      '127.0.0.1',
      '::1',
      'localhost',
      '0.0.0.0',
      '10.0.0.5',
      '172.16.0.1',
      '192.168.1.1',
      'fe80::1',
      'fc00::1',
      '::ffff:7f00:1',
      '224.0.0.1',
      '255.255.255.255',
      '::'
    ];
    const guard = createEgressGuard({ manifest: manifestWithEgress(hosts), config: {} });
    for (const blocked of blockedUrls) {
      expect(() => guard.assertUrl(blocked), blocked).toThrow(PluginError);
    }
  });

  it('classifies IP ranges consistently', () => {
    expect(classifyIp('8.8.8.8')).toBeUndefined();
    expect(classifyIp('1.1.1.1')).toBeUndefined();
    expect(classifyIp('2606:4700:4700::1111')).toBeUndefined();
    expect(classifyIp('169.254.169.254')).toBe('link_local');
    expect(classifyIp('127.0.0.1')).toBe('loopback');
    expect(classifyIp('::1')).toBe('loopback');
    expect(classifyIp('::ffff:127.0.0.1')).toBe('loopback');
    expect(classifyIp('0.0.0.0')).toBe('unspecified');
    expect(classifyIp('::')).toBe('unspecified');
    expect(classifyIp('10.1.2.3')).toBe('private');
    expect(classifyIp('172.31.255.255')).toBe('private');
    expect(classifyIp('192.168.0.1')).toBe('private');
    expect(classifyIp('fc00::1')).toBe('private');
    expect(classifyIp('fd12:3456::1')).toBe('private');
    expect(classifyIp('fe80::1')).toBe('link_local');
    expect(classifyIp('224.0.0.1')).toBe('multicast');
    expect(classifyIp('ff02::1')).toBe('multicast');
    expect(classifyIp('240.0.0.1')).toBe('reserved');
    expect(classifyIp('100.64.0.1')).toBe('reserved');
    expect(classifyIp('2001:db8::1')).toBe('reserved');
  });

  it('blocks non-allowlisted hosts and schemes, and rejects URL credentials', () => {
    const guard = createEgressGuard({
      manifest: manifestWithEgress(['https://api.example.com']),
      config: {}
    });
    expect(() => guard.assertUrl('https://api.example.com/repos')).not.toThrow();
    expect(() => guard.assertUrl('http://api.example.com/repos')).toThrow(/allowlist/i);
    expect(() => guard.assertUrl('https://evil.example.com/repos')).toThrow(/allowlist/i);
    expect(() => guard.assertUrl('https://api.example.com.evil.net/')).toThrow(/allowlist/i);
    expect(() => guard.assertUrl('file:///etc/passwd')).toThrow(/scheme/i);
    expect(() => guard.assertUrl('ftp://api.example.com/')).toThrow(/scheme/i);
    expect(() => guard.assertUrl('not a url')).toThrow(PluginError);

    const credsGuard = createEgressGuard({
      manifest: manifestWithEgress(['127.0.0.1']),
      config: {}
    });
    expect(() => credsGuard.assertUrl('http://user:pass@127.0.0.1:8080/x')).toThrow(/credentials/i);
  });

  it('denies everything when a $config reference cannot be resolved', async () => {
    const guard = createEgressGuard({ manifest: manifestWithEgress(['$config.baseUrl']), config: {} });
    await expectPluginError(guard.fetch('https://api.example.com/'), 'network', /allowlist/i);
  });

  it('supports wildcard host patterns and exact origins', () => {
    const wildcard = createEgressGuard({ manifest: manifestWithEgress(['*.example.com']), config: {} });
    expect(() => wildcard.assertUrl('https://api.example.com/v1')).not.toThrow();
    expect(() => wildcard.assertUrl('https://a.b.example.com/v1')).not.toThrow();
    expect(() => wildcard.assertUrl('http://api.example.com/v1')).not.toThrow();
    expect(() => wildcard.assertUrl('https://example.com/v1')).toThrow(/allowlist/i);
    expect(() => wildcard.assertUrl('https://evil-example.com/v1')).toThrow(/allowlist/i);

    const origin = createEgressGuard({
      manifest: manifestWithEgress(['https://api.example.com:8443/base']),
      config: {}
    });
    expect(() => origin.assertUrl('https://api.example.com:8443/other')).not.toThrow();
    expect(() => origin.assertUrl('https://api.example.com/other')).toThrow(/allowlist/i);
    expect(() => origin.assertUrl('http://api.example.com:8443/other')).toThrow(/allowlist/i);
  });

  it('returns a parsed URL from assertUrl', () => {
    const guard = createEgressGuard({ manifest: manifestWithEgress(['https://api.example.com']), config: {} });
    const parsed = guard.assertUrl('https://api.example.com/repos/o/r/issues?page=2');
    expect(parsed).toBeInstanceOf(URL);
    expect(parsed.pathname).toBe('/repos/o/r/issues');
    expect(parsed.searchParams.get('page')).toBe('2');
  });
});

describe('egress guard: allowLoopbackForTests (test-only flag)', () => {
  it('allows a local server only when the allowlist matches $config.baseUrl', async () => {
    const baseUrl = `http://127.0.0.1:${port}`;
    const guard = createEgressGuard({
      manifest: manifestWithEgress(['https://api.example.com']),
      config: { baseUrl },
      allowLoopbackForTests: true
    });
    await expectPluginError(guard.fetch(`${baseUrl}/ok`), 'network', /allowlist/i);

    const allowed = createEgressGuard({
      manifest: manifestWithEgress(['$config.baseUrl']),
      config: { baseUrl },
      allowLoopbackForTests: true
    });
    const response = await allowed.fetch(`${baseUrl}/ok`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('x-custom')).toBe('yes');
    expect(await response.json()).toEqual({ ok: true });
  });

  it('still blocks metadata, private and link-local ranges when loopback is allowed', async () => {
    const guard = createEgressGuard({
      manifest: manifestWithEgress(['169.254.169.254', '10.0.0.5', 'fe80::1']),
      config: {},
      allowLoopbackForTests: true
    });
    expect(() => guard.assertUrl('http://169.254.169.254/latest/meta-data')).toThrow(/link_local/i);
    expect(() => guard.assertUrl('http://10.0.0.5/')).toThrow(/private/i);
    expect(() => guard.assertUrl('http://[fe80::1]/')).toThrow(/link_local/i);
    await expectPluginError(guard.fetch('http://169.254.169.254/latest/meta-data'), 'network', /blocked/i);
  });

  it('allows http://localhost only with allowLoopbackForTests', async () => {
    const guard = createEgressGuard({
      manifest: manifestWithEgress(['localhost']),
      config: {},
      allowLoopbackForTests: true
    });
    expect(() => guard.assertUrl(`http://localhost:${port}/ok`)).not.toThrow();
    const denied = createEgressGuard({ manifest: manifestWithEgress(['localhost']), config: {} });
    expect(() => denied.assertUrl(`http://localhost:${port}/ok`)).toThrow(/loopback/i);
  });
});

describe('egress guard: redirects, size limit, timeout', () => {
  function localGuard(options: { timeoutMs?: number; maxResponseBytes?: number } = {}) {
    const baseUrl = `http://127.0.0.1:${port}`;
    return {
      baseUrl,
      guard: createEgressGuard({
        manifest: manifestWithEgress(['$config.baseUrl']),
        config: { baseUrl },
        allowLoopbackForTests: true,
        ...options
      })
    };
  }

  it('follows same-origin redirects manually', async () => {
    const { baseUrl, guard } = localGuard();
    const response = await guard.fetch(`${baseUrl}/redirect-same`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('blocks redirects to non-allowlisted hosts before connecting', async () => {
    const { baseUrl, guard } = localGuard();
    await expectPluginError(guard.fetch(`${baseUrl}/redirect-out`), 'network', /allowlist/i);
  });

  it('caps redirect chains at 3 hops', async () => {
    const { baseUrl, guard } = localGuard();
    await expectPluginError(guard.fetch(`${baseUrl}/redirect-loop`), 'network', /too many redirects/i);
  });

  it('rejects responses over maxResponseBytes (content-length and streamed)', async () => {
    const { baseUrl, guard } = localGuard({ maxResponseBytes: 512 });
    await expectPluginError(guard.fetch(`${baseUrl}/big`), 'network', /maximum size/i);
    await expectPluginError(guard.fetch(`${baseUrl}/big-chunked`), 'network', /maximum size/i);

    const okGuard = localGuard({ maxResponseBytes: 10_000 });
    const ok = await okGuard.guard.fetch(`${okGuard.baseUrl}/ok`);
    expect(ok.status).toBe(200);
  });

  it('times out slow responses', async () => {
    const { baseUrl, guard } = localGuard({ timeoutMs: 60 });
    await expectPluginError(guard.fetch(`${baseUrl}/slow`), 'network', /timed out/i);
  });

  it('maps connection failures to network errors', async () => {
    // Port 1 on loopback is closed; connection should be refused.
    const guard = createEgressGuard({
      manifest: manifestWithEgress(['127.0.0.1']),
      config: {},
      allowLoopbackForTests: true
    });
    await expectPluginError(guard.fetch('http://127.0.0.1:1/unreachable'), 'network');
  });

  it('forwards request bodies, decodes gzip responses and handles 204', async () => {
    const { baseUrl, guard } = localGuard();
    const posted = await guard.fetch(`${baseUrl}/echo-post`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hello: 'world' })
    });
    expect(posted.status).toBe(200);
    expect(await posted.json()).toEqual({ method: 'POST', body: '{"hello":"world"}' });

    const gz = await guard.fetch(`${baseUrl}/gzip`);
    expect(gz.headers.get('content-encoding')).toBeNull();
    expect(await gz.json()).toEqual({ gzipped: true });

    const empty = await guard.fetch(`${baseUrl}/no-content`);
    expect(empty.status).toBe(204);
    expect(await empty.text()).toBe('');
  });
});

describe('egress guard: DNS pinning and rebinding protection', () => {
  function pinnedGuard(resolve: (hostname: string) => Promise<Array<{ address: string; family: number }>>) {
    return createEgressGuard({
      manifest: manifestWithEgress(['$config.baseUrl', 'http://evil.test']),
      config: { baseUrl: `http://rebind.test:${port}` },
      allowLoopbackForTests: true,
      resolveHostForTests: resolve
    });
  }

  it('connects only to the validated address and never resolves the hostname twice', async () => {
    const calls: string[] = [];
    const guard = pinnedGuard(async (hostname) => {
      calls.push(hostname);
      if (calls.length > 1) throw new Error('DNS rebinding attempt: second lookup must not happen');
      return [{ address: '127.0.0.1', family: 4 }];
    });
    const response = await guard.fetch(`http://rebind.test:${port}/echo-host`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ host: `rebind.test:${port}` });
    expect(calls).toEqual(['rebind.test']);
  });

  it('prefers a validated IPv4 address when multiple records are returned', async () => {
    const guard = pinnedGuard(async () => [
      { address: '::1', family: 6 },
      { address: '127.0.0.1', family: 4 }
    ]);
    const response = await guard.fetch(`http://rebind.test:${port}/ok`);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('blocks a hostname whose resolved address is private before connecting', async () => {
    const guard = createEgressGuard({
      manifest: manifestWithEgress(['$config.baseUrl', 'evil.test']),
      config: { baseUrl: `http://127.0.0.1:${port}` },
      allowLoopbackForTests: true,
      resolveHostForTests: async (hostname) =>
        hostname === 'evil.test' ? [{ address: '10.0.0.5', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]
    });
    await expectPluginError(
      guard.fetch(`http://127.0.0.1:${port}/redirect-to?to=${encodeURIComponent('http://evil.test/private')}`),
      'network',
      /private/i
    );
  });

  it('re-validates and re-pins every redirect hop', async () => {
    const calls: string[] = [];
    const guard = createEgressGuard({
      manifest: manifestWithEgress(['$config.baseUrl', 'second.test']),
      config: { baseUrl: `http://first.test:${port}` },
      allowLoopbackForTests: true,
      resolveHostForTests: async (hostname) => {
        calls.push(hostname);
        if (calls.filter((entry) => entry === hostname).length > 1) {
          throw new Error(`DNS rebinding attempt for ${hostname}`);
        }
        return [{ address: '127.0.0.1', family: 4 }];
      }
    });
    const target = encodeURIComponent(`http://second.test:${port}/echo-host`);
    const response = await guard.fetch(`http://first.test:${port}/redirect-to?to=${target}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ host: `second.test:${port}` });
    expect(calls).toEqual(['first.test', 'second.test']);
  });
});
