import { describe, expect, it } from 'vitest';
import {
  PluginHostError,
  PluginHostService,
  buildPluginWorkerEnv,
  sanitizePluginMessage,
  type PluginHostTransport
} from '../../src/main/services/plugin-host-service.js';

interface FakeWorkerOptions {
  reply?: (message: Record<string, unknown>) => Record<string, unknown> | undefined;
  onPost?: (message: Record<string, unknown>) => void;
}

class FakeTransport implements PluginHostTransport {
  readonly messages: Record<string, unknown>[] = [];
  killed = false;
  private messageListener: ((message: unknown) => void) | undefined;
  private exitListener: ((code: number) => void) | undefined;
  private readonly reply: FakeWorkerOptions['reply'];

  constructor(options: FakeWorkerOptions = {}) {
    this.reply = options.reply;
  }

  postMessage(message: unknown): void {
    const record = message as Record<string, unknown>;
    this.messages.push(record);
    if (record.type === 'ping') {
      this.messageListener?.({ id: record.id, type: 'pong', service: 'plugin-host' });
      return;
    }
    const response = this.reply?.(record);
    if (response) queueMicrotask(() => this.messageListener?.(response));
  }

  onMessage(listener: (message: unknown) => void): void {
    this.messageListener = listener;
  }

  onExit(listener: (code: number) => void): void {
    this.exitListener = listener;
  }

  kill(): void {
    this.killed = true;
  }

  emitExit(code: number): void {
    this.exitListener?.(code);
  }

  emitMessage(message: unknown): void {
    this.messageListener?.(message);
  }
}

function successSync(message: Record<string, unknown>): Record<string, unknown> {
  return {
    id: message.id,
    type: 'sync-result',
    ok: true,
    result: { items: [], dedupedCount: 0, duplicates: 0, hasMore: false, pages: 1, etag: '"e1"' }
  };
}

describe('PluginHostService', () => {
  it('builds a clean worker environment without secrets or tokens', () => {
    const env = buildPluginWorkerEnv({
      PATH: '/usr/bin',
      SystemRoot: 'C:\\Windows',
      OPENAI_API_KEY: 'sk-secret',
      COTASK_SESSION_TOKEN: 'session-token',
      ELECTRON_RUN_AS_NODE: '1'
    });
    expect(env).toEqual({ PATH: '/usr/bin', SystemRoot: 'C:\\Windows' });
    expect(JSON.stringify(env)).not.toMatch(/secret|token/i);
  });

  it('forwards sync payloads and validates results', async () => {
    const transport = new FakeTransport({ reply: successSync });
    const forkCalls: Array<{ path: string; env: Record<string, string> }> = [];
    const service = new PluginHostService({
      workerPath: '/fake/plugin-host.js',
      env: { PATH: 'x', OPENAI_API_KEY: 'sk-secret' },
      forkWorker: (path, env) => {
        forkCalls.push({ path, env });
        return transport;
      }
    });
    const result = await service.sync('zentao', {
      config: { baseUrl: 'https://example.test', token: 'zt-secret-token' },
      mode: 'incremental',
      since: '2026-12-20T00:00:00Z',
      pageSize: 2,
      etag: '"e0"',
      hostOptions: { allowLoopback: true, maxRequestsPerSecond: 5 }
    });
    expect(result.etag).toBe('"e1"');
    expect(forkCalls).toEqual([{ path: '/fake/plugin-host.js', env: { PATH: 'x' } }]);
    expect(transport.messages[0]).toMatchObject({
      type: 'sync',
      pluginId: 'zentao',
      mode: 'incremental',
      since: '2026-12-20T00:00:00Z',
      pageSize: 2,
      etag: '"e0"',
      hostOptions: { allowLoopback: true, maxRequestsPerSecond: 5 }
    });
    expect(await service.ping()).toEqual({ service: 'plugin-host' });
    service.dispose();
    expect(transport.killed).toBe(true);
  });

  it('redacts credentials from worker error messages', async () => {
    const transport = new FakeTransport({
      reply: (message) => ({
        id: message.id,
        type: 'sync-result',
        ok: false,
        error: {
          code: 'auth_expired',
          status: 401,
          message: 'auth failed token=zt-super-secret Authorization: Bearer zt-super-secret'
        }
      })
    });
    const service = new PluginHostService({ forkWorker: () => transport });
    let caught: unknown;
    try {
      await service.sync('zentao', {
        config: { baseUrl: 'https://example.test', token: 'zt-super-secret' },
        mode: 'full'
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PluginHostError);
    const error = caught as PluginHostError;
    expect(error.code).toBe('auth_expired');
    expect(error.status).toBe(401);
    expect(error.message).not.toContain('zt-super-secret');
    expect(error.message).toContain('[REDACTED]');
    expect(sanitizePluginMessage('Bearer abcdef123456', ['abcdef123456'])).not.toContain('abcdef123456');
    service.dispose();
  });

  it('rejects pending work and respawns after a worker crash', async () => {
    const transports: FakeTransport[] = [];
    let hangFirst = true;
    const service = new PluginHostService({
      forkWorker: () => {
        const transport = new FakeTransport({
          reply: (message) => {
            if (hangFirst && message.type === 'sync') {
              hangFirst = false;
              return undefined;
            }
            return successSync(message);
          }
        });
        transports.push(transport);
        return transport;
      }
    });
    const pending = service.sync('feishu-bitable', { config: {}, mode: 'full' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    transports[0]?.emitExit(134);
    await expect(pending).rejects.toMatchObject({ code: 'network' });
    expect(service.running).toBe(false);
    await expect(service.sync('feishu-bitable', { config: {}, mode: 'full' })).resolves.toMatchObject({
      etag: '"e1"'
    });
    expect(transports).toHaveLength(2);
    service.dispose();
  });

  it('times out slow calls, kills the worker and rejects invalid results', async () => {
    let hung = false;
    const transports: FakeTransport[] = [];
    const service = new PluginHostService({
      syncTimeoutMs: 30,
      testTimeoutMs: 30,
      forkWorker: () => {
        const transport = new FakeTransport({
          reply: (message) => {
            if (message.type === 'sync' && hung) return undefined;
            if (message.type === 'test-connection') {
              return { id: message.id, type: 'test-result', ok: true, result: { nope: true } };
            }
            return successSync(message);
          }
        });
        transports.push(transport);
        return transport;
      }
    });
    hung = true;
    await expect(service.sync('github-issues', { config: {}, mode: 'full' })).rejects.toMatchObject({
      code: 'network',
      message: expect.stringMatching(/timed out/)
    });
    expect(transports[0]?.killed).toBe(true);
    hung = false;
    await expect(service.testConnection('github-issues', {})).rejects.toMatchObject({ code: 'schema_mismatch' });
    service.dispose();
  });

  it('sanitizes test-connection messages and gates the test-only loopback flag', async () => {
    const transport = new FakeTransport({
      reply: (message) => ({
        id: message.id,
        type: 'test-result',
        ok: true,
        result: { ok: true, message: 'probe failed token=zt-super-secret Authorization: Bearer zt-super-secret' }
      })
    });
    const service = new PluginHostService({ forkWorker: () => transport });
    const result = await service.testConnection(
      'zentao',
      { baseUrl: 'https://example.test', token: 'zt-super-secret' },
      { allowLoopbackForTests: true }
    );
    expect(result.ok).toBe(true);
    expect(result.message).not.toContain('zt-super-secret');
    expect(result.message).toContain('[REDACTED]');
    expect(transport.messages[0]).not.toHaveProperty('hostOptions');
    service.dispose();

    const envs: Array<Record<string, string>> = [];
    const testTransport = new FakeTransport({ reply: successSync });
    const testService = new PluginHostService({
      allowLoopbackForTests: true,
      env: { PATH: 'x' },
      forkWorker: (_path, env) => {
        envs.push(env);
        return testTransport;
      }
    });
    await testService.sync('zentao', {
      config: {},
      mode: 'full',
      hostOptions: { allowLoopbackForTests: true }
    });
    expect(envs[0]?.['COTASK_PLUGIN_HOST_TEST_MODE']).toBe('1');
    expect(testTransport.messages[0]).toMatchObject({
      hostOptions: { allowLoopbackForTests: true }
    });
    testService.dispose();
  });

  it('ignores stale replies and enforces per-request result types', async () => {
    const transport = new FakeTransport({ reply: successSync });
    const service = new PluginHostService({ forkWorker: () => transport });
    const pending = service.sync('zentao', { config: {}, mode: 'full' });
    // Wrong frame type for a pending sync must be ignored.
    transport.emitMessage({ id: 100, type: 'test-result', ok: true, result: { ok: true } });
    await expect(pending).resolves.toMatchObject({ pages: 1 });
    transport.emitExit(1);
    service.dispose();
  });
});
