import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { PluginError, createEgressGuard, type DataSourceManifest } from '@cotask/plugin-sdk';
import {
  PluginHostError,
  PluginHostService,
  buildPluginWorkerEnv,
  sanitizePluginMessage,
  type PluginHostTransport
} from '../../../apps/desktop/src/main/services/plugin-host-service.js';

const PUBLIC_BASE = 'https://api.example.test';
const METADATA = 'http://169.254.169.254';
const PRIVATE = 'http://10.0.0.1';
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
    id: 'security-sources',
    name: 'Security sources test',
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
  handler: (request: IncomingMessage, response: ServerResponse) => void
): Promise<{ server: Server; baseUrl: string; port: number }> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, baseUrl: `http://127.0.0.1:${port}`, port };
}

describe('security: production loopback opt-in keeps private ranges blocked', () => {
  it('blocks loopback by default and allows it only with explicit allowLoopback', () => {
    const config = { baseUrl: 'http://127.0.0.1:8080' };
    const egress = ['$config.baseUrl', 'http://localhost:8080'];
    const blocked = createEgressGuard({ manifest: manifest(egress), config });
    expect(() => blocked.assertUrl('http://127.0.0.1:8080/items')).toThrow(PluginError);
    expect(() => blocked.assertUrl('http://localhost:8080/items')).toThrow(PluginError);

    const optedIn = createEgressGuard({
      manifest: manifest(egress),
      config,
      allowLoopback: true
    });
    expect(optedIn.assertUrl('http://127.0.0.1:8080/items').hostname).toBe('127.0.0.1');
    expect(optedIn.assertUrl('http://localhost:8080/items').hostname).toBe('localhost');
    expect(() => optedIn.assertUrl('https://evil.test/items')).toThrow(PluginError);
    expect(() => optedIn.assertUrl('http://127.0.0.1:9090/items')).toThrow(PluginError);
    expect(() => optedIn.assertUrl('file:///etc/passwd')).toThrow(PluginError);
  });

  it('still blocks private, link-local, metadata and reserved ranges when allowLoopback is enabled', () => {
    const guard = createEgressGuard({
      manifest: manifest(['$config.baseUrl', PRIVATE, METADATA, 'http://192.168.1.10', 'http://[fe80::1]']),
      config: { baseUrl: 'http://127.0.0.1:8080' },
      allowLoopback: true
    });
    expect(() => guard.assertUrl(`${PRIVATE}/items`)).toThrow(PluginError);
    expect(() => guard.assertUrl(`${METADATA}/latest/meta-data/`)).toThrow(PluginError);
    expect(() => guard.assertUrl('http://192.168.1.10/items')).toThrow(PluginError);
    expect(() => guard.assertUrl('http://[fe80::1]/items')).toThrow(PluginError);
  });

  it('blocks DNS answers resolving to private or metadata addresses under allowLoopback', async () => {
    const guard = createEgressGuard({
      manifest: manifest(['https://internal.example.test']),
      config: {},
      allowLoopback: true,
      resolveHostForTests: async () => [{ address: '169.254.169.254', family: 4 }]
    });
    await expect(guard.fetch('https://internal.example.test/items')).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network'
    });

    const privateGuard = createEgressGuard({
      manifest: manifest(['https://internal.example.test']),
      config: {},
      allowLoopback: true,
      resolveHostForTests: async () => [{ address: '10.2.3.4', family: 4 }]
    });
    await expect(privateGuard.fetch('https://internal.example.test/items')).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network'
    });
  });
});

describe('security: redirects are revalidated under loopback opt-in', () => {
  it('follows an in-scope same-origin redirect but rejects metadata, private and port escape hops', async () => {
    const target = await listen((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"leaked":true}');
    });
    const hops = await listen((request, response) => {
      if (request.url === '/same-origin') {
        response.writeHead(302, { location: '/ok' });
        response.end();
        return;
      }
      if (request.url === '/ok') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"ok":true}');
        return;
      }
      if (request.url === '/metadata') {
        response.writeHead(302, { location: `${METADATA}/latest/meta-data/` });
        response.end();
        return;
      }
      if (request.url === '/private') {
        response.writeHead(302, { location: `${PRIVATE}/secret` });
        response.end();
        return;
      }
      if (request.url === '/other-port') {
        response.writeHead(302, { location: `${target.baseUrl}/leak` });
        response.end();
        return;
      }
      response.writeHead(404);
      response.end();
    });
    const guard = createEgressGuard({
      manifest: manifest(['$config.baseUrl', METADATA, PRIVATE]),
      config: { baseUrl: hops.baseUrl },
      allowLoopback: true
    });
    const ok = await guard.fetch(`${hops.baseUrl}/same-origin`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('{"ok":true}');

    await expect(guard.fetch(`${hops.baseUrl}/metadata`)).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network'
    });
    await expect(guard.fetch(`${hops.baseUrl}/private`)).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network'
    });
    await expect(guard.fetch(`${hops.baseUrl}/other-port`)).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network'
    });
    expect(target.baseUrl).not.toBe(hops.baseUrl);
  });

  it('blocks a loopback endpoint when loopback opt-in is absent', async () => {
    const hops = await listen((_request, response) => {
      response.writeHead(302, { location: 'http://127.0.0.1:1/items' });
      response.end();
    });
    const guard = createEgressGuard({
      manifest: manifest(['$config.baseUrl']),
      config: { baseUrl: hops.baseUrl }
    });
    await expect(guard.fetch(`${hops.baseUrl}/start`)).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network'
    });
  });
});

describe('security: cross-origin redirects never forward credentials', () => {
  it('keeps authorization on same-origin hops, rejects auth-header cross-origin hops, and strips other headers', async () => {
    const destination = await listen((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          authorization: request.headers.authorization ?? null,
          cookie: request.headers.cookie ?? null,
          proxyAuthorization: request.headers['proxy-authorization'] ?? null,
          token: request.headers.token ?? null,
          apiKey: request.headers['x-api-key'] ?? null,
          custom: request.headers['x-custom'] ?? null,
          requestId: request.headers['x-request-id'] ?? null,
          accept: request.headers.accept ?? null,
          contentType: request.headers['content-type'] ?? null
        })
      );
    });
    const origin = await listen((request, response) => {
      if (request.url === '/same') {
        response.writeHead(302, { location: '/ok' });
        response.end();
        return;
      }
      if (request.url === '/ok') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            authorization: request.headers.authorization ?? null,
            token: request.headers.token ?? null,
            custom: request.headers['x-custom'] ?? null
          })
        );
        return;
      }
      if (request.url === '/cross') {
        response.writeHead(302, { location: `${destination.baseUrl}/echo` });
        response.end();
        return;
      }
      response.writeHead(404);
      response.end();
    });
    const guard = createEgressGuard({
      manifest: manifest(['$config.baseUrl', '$config.otherUrl']),
      config: { baseUrl: origin.baseUrl, otherUrl: destination.baseUrl },
      allowLoopback: true
    });
    const credentials = {
      authorization: 'Bearer secret-token',
      cookie: 'sid=secret-cookie',
      'proxy-authorization': 'Basic secret-proxy',
      token: 'custom-token-secret',
      'x-api-key': 'api-key-secret',
      'x-custom': 'custom-secret',
      'x-request-id': 'request-123',
      accept: 'application/json'
    };
    const same = await guard.fetch(`${origin.baseUrl}/same`, { headers: credentials });
    expect(same.status).toBe(200);
    expect(await same.json()).toEqual({
      authorization: 'Bearer secret-token',
      token: 'custom-token-secret',
      custom: 'custom-secret'
    });

    for (const authHeader of ['authorization', 'token', 'cookie', 'proxy-authorization']) {
      await expect(
        guard.fetch(`${origin.baseUrl}/cross`, {
          headers: { ...credentials, [authHeader]: headersValue(authHeader) }
        })
      ).rejects.toMatchObject({ name: 'PluginError', code: 'network' });
    }

    const cross = await guard.fetch(`${origin.baseUrl}/cross`, {
      headers: {
        'x-api-key': 'api-key-secret',
        'x-custom': 'custom-secret',
        'x-request-id': 'request-123',
        accept: 'application/json'
      }
    });
    expect(cross.status).toBe(200);
    expect(await cross.json()).toEqual({
      authorization: null,
      cookie: null,
      proxyAuthorization: null,
      token: null,
      apiKey: null,
      custom: null,
      requestId: null,
      accept: 'application/json',
      contentType: null
    });
  });
});

function headersValue(name: string): string {
  return name === 'cookie' ? 'sid=secret-cookie' : name === 'proxy-authorization' ? 'Basic secret-proxy' : 'secret';
}

describe('security: plugin worker environment and error redaction', () => {
  it('passes only whitelisted host variables to the plugin worker', () => {
    const env = buildPluginWorkerEnv({
      PATH: 'C:\\Windows\\System32',
      SystemRoot: 'C:\\Windows',
      TEMP: 'C:\\Temp',
      GITHUB_TOKEN: 'ghp_secret_token',
      OPENAI_API_KEY: 'sk-secret',
      COTASK_SESSION_TOKEN: 'session-token',
      DATABASE_PASSWORD: 'db-password',
      ELECTRON_RUN_AS_NODE: '1'
    });
    expect(env).toEqual({ PATH: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp' });
    expect(JSON.stringify(env)).not.toMatch(/ghp_secret|sk-secret|session-token|db-password/);
  });

  it('redacts source secrets and auth headers from worker error messages', async () => {
    const secret = 'ghp_very_secret_token_value';
    let listener: ((message: unknown) => void) | undefined;
    const transport: PluginHostTransport = {
      postMessage(message: unknown) {
        const record = message as Record<string, unknown>;
        if (record.type !== 'sync') return;
        queueMicrotask(() => {
          listener?.({
            id: record.id,
            type: 'sync-result',
            ok: false,
            error: {
              code: 'auth_expired',
              status: 401,
              message: `Authorization: Bearer ${secret}; token=${secret}; rejected`
            }
          });
        });
      },
      onMessage(nextListener) {
        listener = nextListener;
      },
      onExit(_listener) {},
      kill() {}
    };
    const service = new PluginHostService({ forkWorker: () => transport });
    let caught: unknown;
    try {
      await service.sync('github-issues', {
        config: { baseUrl: PUBLIC_BASE, token: secret, owner: 'acme', repo: 'demo' },
        mode: 'full'
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PluginHostError);
    const error = caught as PluginHostError;
    expect(error.code).toBe('auth_expired');
    expect(error.message).not.toContain(secret);
    expect(error.message).toContain('[REDACTED]');
    expect(sanitizePluginMessage(`Bearer abcdefghijklmnop failed`, ['abcdefghijklmnop'])).toBe('Bearer [REDACTED] failed');
    expect(sanitizePluginMessage('x'.repeat(600), []).length).toBeLessThanOrEqual(500);
    service.dispose();
  });
});
