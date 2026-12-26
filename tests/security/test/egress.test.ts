import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  classifyIp,
  createEgressGuard,
  PluginError,
  type DataSourceManifest
} from '@cotask/plugin-sdk';

const BASE = 'https://api.example.test';
const REBIND = 'https://rebind.example.test';

function manifest(egress: string[]): DataSourceManifest {
  return {
    id: 'security-egress',
    name: 'Security egress test',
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

describe('security: egress allowlist and blocked address ranges', () => {
  it('classifies loopback, private, link-local, metadata and reserved ranges', () => {
    expect(classifyIp('127.0.0.1')).toBe('loopback');
    expect(classifyIp('10.0.0.1')).toBe('private');
    expect(classifyIp('172.16.0.1')).toBe('private');
    expect(classifyIp('192.168.1.10')).toBe('private');
    expect(classifyIp('169.254.169.254')).toBe('link_local');
    expect(classifyIp('0.0.0.0')).toBe('unspecified');
    expect(classifyIp('224.0.0.1')).toBe('multicast');
    expect(classifyIp('100.64.0.1')).toBe('reserved');
    expect(classifyIp('::1')).toBe('loopback');
    expect(classifyIp('fe80::1')).toBe('link_local');
    expect(classifyIp('fc00::1')).toBe('private');
    expect(classifyIp('::ffff:127.0.0.1')).toBe('loopback');
    expect(classifyIp('8.8.8.8')).toBeUndefined();
    expect(classifyIp('2606:4700:4700::1111')).toBeUndefined();
  });

  it('enforces the allowlist, scheme, credentials and IP literal rules', () => {
    const guard = createEgressGuard({
      manifest: manifest(['$config.baseUrl']),
      config: { baseUrl: BASE }
    });
    expect(guard.assertUrl(`${BASE}/items`).hostname).toBe('api.example.test');
    expect(() => guard.assertUrl('http://api.example.test/items')).toThrow(PluginError);
    expect(() => guard.assertUrl('https://api.example.test.evil.test/items')).toThrow(PluginError);
    expect(() => guard.assertUrl('https://evil.test/items')).toThrow(PluginError);
    expect(() => guard.assertUrl('https://user:pass@api.example.test/items')).toThrow(PluginError);
    expect(() => guard.assertUrl('file:///etc/passwd')).toThrow(PluginError);
    expect(() => guard.assertUrl('https://api.example.test:444/items')).toThrow(PluginError);
    expect(() => guard.assertUrl('https://127.0.0.1/')).toThrow(PluginError);
    expect(() => guard.assertUrl('https://169.254.169.254/latest/meta-data/')).toThrow(PluginError);
    expect(() => guard.assertUrl('http://localhost/')).toThrow(PluginError);
  });

  it('only relaxes loopback with the explicit test flag and still blocks private ranges', () => {
    const blocked = createEgressGuard({
      manifest: manifest(['$config.baseUrl']),
      config: { baseUrl: 'http://127.0.0.1:8080' }
    });
    expect(() => blocked.assertUrl('http://127.0.0.1:8080/items')).toThrow(PluginError);

    const relaxed = createEgressGuard({
      manifest: manifest(['$config.baseUrl']),
      config: { baseUrl: 'http://127.0.0.1:8080' },
      allowLoopbackForTests: true
    });
    expect(relaxed.assertUrl('http://127.0.0.1:8080/items').hostname).toBe('127.0.0.1');

    const privateGuard = createEgressGuard({
      manifest: manifest(['$config.baseUrl']),
      config: { baseUrl: 'http://10.0.0.1' },
      allowLoopbackForTests: true
    });
    expect(() => privateGuard.assertUrl('http://10.0.0.1/items')).toThrow(PluginError);
  });

  it('blocks DNS answers pointing at metadata/private addresses before connecting', async () => {
    const resolverCalls: string[] = [];
    const guard = createEgressGuard({
      manifest: manifest([BASE]),
      config: { baseUrl: BASE },
      resolveHostForTests: async (hostname) => {
        resolverCalls.push(hostname);
        return [{ address: '169.254.169.254', family: 4 }];
      }
    });
    await expect(guard.fetch(`${BASE}/latest/meta-data/`)).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network'
    });
    expect(resolverCalls).toEqual(['api.example.test']);

    const privateResolver = createEgressGuard({
      manifest: manifest([BASE]),
      config: { baseUrl: BASE },
      resolveHostForTests: async () => [{ address: '10.1.2.3', family: 4 }]
    });
    await expect(privateResolver.fetch(`${BASE}/items`)).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network'
    });
  });
});

describe('security: redirect hops are revalidated and re-pinned', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(302, { location: `${REBIND}/metadata` });
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('server did not bind');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });

  it('rejects a redirect target whose DNS answer is link-local', async () => {
    const resolverCalls: string[] = [];
    const guard = createEgressGuard({
      manifest: manifest(['$config.baseUrl', REBIND]),
      config: { baseUrl },
      allowLoopbackForTests: true,
      resolveHostForTests: async (hostname) => {
        resolverCalls.push(hostname);
        return [{ address: '169.254.169.254', family: 4 }];
      }
    });
    await expect(guard.fetch(`${baseUrl}/start`)).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network'
    });
    expect(resolverCalls).toEqual(['rebind.example.test']);
  });

  it('rejects a redirect to a host outside the allowlist without resolving it', async () => {
    const target = createServer((_req, res) => {
      res.writeHead(302, { location: 'https://evil.test/steal' });
      res.end();
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const address = target.address();
    if (address === null || typeof address === 'string') throw new Error('server did not bind');
    const localUrl = `http://127.0.0.1:${address.port}`;
    try {
      const resolverCalls: string[] = [];
      const guard = createEgressGuard({
        manifest: manifest(['$config.baseUrl']),
        config: { baseUrl: localUrl },
        allowLoopbackForTests: true,
        resolveHostForTests: async (hostname) => {
          resolverCalls.push(hostname);
          return [{ address: '127.0.0.1', family: 4 }];
        }
      });
      await expect(guard.fetch(`${localUrl}/start`)).rejects.toMatchObject({
        name: 'PluginError',
        code: 'network'
      });
      expect(resolverCalls).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => {
        target.close(() => resolve());
        target.closeAllConnections();
      });
    }
  });
});
