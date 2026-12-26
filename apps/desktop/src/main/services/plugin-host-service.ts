import { join } from 'node:path';
import type { InboxErrorCode, RunPluginSyncResult, TestConnectionResult } from '@cotask/plugin-sdk';
import type { UtilityProcess } from 'electron';
import { isSensitiveKey, redactText } from './collaboration/redact';

export const PLUGIN_HOST_ENV_WHITELIST = [
  'PATH',
  'Path',
  'SYSTEMROOT',
  'SystemRoot',
  'WINDIR',
  'windir',
  'TEMP',
  'TMP',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'ComSpec',
  'COMSPEC',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'LANG',
  'LC_ALL',
  'TZ'
] as const;

export function buildPluginWorkerEnv(
  source: NodeJS.ProcessEnv = process.env,
  options: { allowLoopbackForTests?: boolean } = {}
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PLUGIN_HOST_ENV_WHITELIST) {
    const value = source[key];
    if (typeof value === 'string') env[key] = value;
  }
  if (options.allowLoopbackForTests === true) env['COTASK_PLUGIN_HOST_TEST_MODE'] = '1';
  return env;
}

export interface PluginHostTransport {
  postMessage(message: unknown): void;
  onMessage(listener: (message: unknown) => void): void;
  onExit(listener: (code: number) => void): void;
  kill(): void;
}

export interface PluginHostFrameOptions {
  allowLoopbackForTests?: boolean;
  allowLoopback?: boolean;
  allowPrivateNetwork?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRequestsPerSecond?: number;
}

export interface PluginHostSyncInput {
  config: Record<string, unknown>;
  mode: 'full' | 'incremental';
  since?: string;
  cursor?: string;
  pageSize?: number;
  etag?: string;
  hostOptions?: PluginHostFrameOptions;
}

export interface PluginHostServiceOptions {
  workerPath?: string;
  forkWorker?: (workerPath: string, env: Record<string, string>) => PluginHostTransport;
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
  /** Overall budget for one sync request across plugin-host IPC. */
  syncTimeoutMs?: number;
  /** Overall budget for a connectivity probe. */
  testTimeoutMs?: number;
  /** TEST-ONLY: allow `allowLoopbackForTests` to reach the worker. Never enable in production. */
  allowLoopbackForTests?: boolean;
}

export class PluginHostError extends Error {
  readonly code: InboxErrorCode;
  readonly retryAfterMs?: number;
  readonly status?: number;

  constructor(code: InboxErrorCode, message: string, extra: { retryAfterMs?: number; status?: number } = {}) {
    super(message);
    this.name = 'PluginHostError';
    this.code = code;
    if (extra.retryAfterMs !== undefined) this.retryAfterMs = extra.retryAfterMs;
    if (extra.status !== undefined) this.status = extra.status;
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  frameType: 'sync-result' | 'test-result' | 'pong';
  secretValues: string[];
}

interface WorkerReply {
  id?: unknown;
  type?: unknown;
  ok?: unknown;
  result?: unknown;
  error?: unknown;
}

const DEFAULT_SYNC_TIMEOUT_MS = 120_000;
const DEFAULT_TEST_TIMEOUT_MS = 30_000;

async function defaultForkWorker(workerPath: string, env: Record<string, string>): Promise<PluginHostTransport> {
  const { utilityProcess } = await import('electron');
  const child: UtilityProcess = utilityProcess.fork(workerPath, [], { env, stdio: 'pipe' });
  return {
    postMessage: (message) => child.postMessage(message),
    onMessage: (listener) => child.on('message', listener),
    onExit: (listener) => child.on('exit', (code) => listener(code)),
    kill: () => child.kill()
  };
}

function collectSecretValues(config: Record<string, unknown>): string[] {
  const values: string[] = [];
  for (const [key, value] of Object.entries(config)) {
    if (isSensitiveKey(key) && typeof value === 'string' && value.length >= 4) {
      values.push(value);
    }
  }
  return values;
}

export function sanitizePluginMessage(message: string, secretValues: string[]): string {
  let output = redactText(message);
  for (const secret of secretValues) {
    if (secret.length === 0) continue;
    output = output.split(secret).join('[REDACTED]');
  }
  return output.length > 500 ? `${output.slice(0, 497)}...` : output;
}

function isInboxErrorCode(value: unknown): value is InboxErrorCode {
  return (
    value === 'auth_expired' ||
    value === 'rate_limited' ||
    value === 'network' ||
    value === 'schema_mismatch' ||
    value === 'read_only_violation' ||
    value === 'unknown'
  );
}

function errorFromReply(rawError: unknown, frameType: string, secretValues: string[]): PluginHostError {
  const record =
    typeof rawError === 'object' && rawError !== null ? (rawError as Record<string, unknown>) : {};
  const code = isInboxErrorCode(record.code) ? record.code : 'unknown';
  const message =
    typeof record.message === 'string' && record.message !== ''
      ? sanitizePluginMessage(record.message, secretValues)
      : `Plugin host ${frameType} failed`;
  const extra: { retryAfterMs?: number; status?: number } = {};
  if (typeof record.retryAfterMs === 'number' && Number.isFinite(record.retryAfterMs)) {
    extra.retryAfterMs = record.retryAfterMs;
  }
  if (typeof record.status === 'number' && Number.isFinite(record.status)) extra.status = record.status;
  return new PluginHostError(code, message, extra);
}

function validateSyncResult(raw: unknown): RunPluginSyncResult {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : undefined;
  if (
    !record ||
    !Array.isArray(record.items) ||
    typeof record.dedupedCount !== 'number' ||
    typeof record.duplicates !== 'number' ||
    typeof record.hasMore !== 'boolean' ||
    typeof record.pages !== 'number'
  ) {
    throw new PluginHostError('schema_mismatch', 'Plugin host returned an invalid sync result');
  }
  const result = record as unknown as RunPluginSyncResult;
  return result;
}

function validateTestResult(raw: unknown, secretValues: string[]): TestConnectionResult {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : undefined;
  if (!record || typeof record.ok !== 'boolean' || (record.message !== undefined && typeof record.message !== 'string')) {
    throw new PluginHostError('schema_mismatch', 'Plugin host returned an invalid test result');
  }
  return record.message !== undefined
    ? { ok: record.ok, message: sanitizePluginMessage(record.message, secretValues) }
    : { ok: record.ok };
}

/**
 * Owns the plugin-host utility process. Every source plugin call (probe/sync)
 * is isolated from the main process; crashes, timeouts and cancellation kill
 * the worker and reject pending calls with a redacted structured error.
 */
export class PluginHostService {
  private readonly workerPath: string;
  private readonly forkWorker: (workerPath: string, env: Record<string, string>) => Promise<PluginHostTransport>;
  private readonly env: NodeJS.ProcessEnv;
  private readonly log: (message: string) => void;
  private readonly syncTimeoutMs: number;
  private readonly testTimeoutMs: number;
  private readonly allowLoopbackForTests: boolean;
  private readonly pending = new Map<number, PendingRequest>();
  private transport: PluginHostTransport | null = null;
  private spawning: Promise<PluginHostTransport> | null = null;
  private nextId = 1;
  private disposed = false;

  constructor(options: PluginHostServiceOptions = {}) {
    this.workerPath = options.workerPath ?? join(__dirname, 'workers', 'plugin-host.js');
    const customFork = options.forkWorker;
    this.forkWorker = customFork
      ? async (path, env) => customFork(path, env)
      : (path, env) => defaultForkWorker(path, env);
    this.env = options.env ?? process.env;
    this.log = options.log ?? ((message) => console.warn(`[cotask] ${message}`));
    this.syncTimeoutMs = options.syncTimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
    this.testTimeoutMs = options.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
    this.allowLoopbackForTests = options.allowLoopbackForTests === true;
  }

  private sanitizeHostOptions(hostOptions?: PluginHostFrameOptions): PluginHostFrameOptions | undefined {
    if (!hostOptions) return undefined;
    const sanitized: PluginHostFrameOptions = { ...hostOptions };
    if (!this.allowLoopbackForTests) delete sanitized.allowLoopbackForTests;
    return Object.keys(sanitized).length > 0 ? sanitized : undefined;
  }

  get running(): boolean {
    return this.transport !== null;
  }

  private async ensureTransport(): Promise<PluginHostTransport> {
    if (this.disposed) throw new PluginHostError('network', 'Plugin host has been disposed');
    if (this.transport) return this.transport;
    if (this.spawning) return this.spawning;
    this.spawning = (async () => {
      const transport = await this.forkWorker(
        this.workerPath,
        buildPluginWorkerEnv(this.env, { allowLoopbackForTests: this.allowLoopbackForTests })
      );
      let exited = false;
      transport.onMessage((raw) => this.handleMessage(raw));
      transport.onExit((code) => {
        if (exited) return;
        exited = true;
        if (this.transport === transport) this.transport = null;
        this.rejectAllPending(
          new PluginHostError('network', `Plugin host worker exited unexpectedly (code ${code})`)
        );
        if (!this.disposed) this.log(`plugin host worker exited with code ${code}; will respawn on next call`);
      });
      this.transport = transport;
      return transport;
    })();
    try {
      return await this.spawning;
    } finally {
      this.spawning = null;
    }
  }

  private handleMessage(raw: unknown): void {
    const reply = typeof raw === 'object' && raw !== null ? (raw as WorkerReply) : undefined;
    if (!reply || typeof reply.id !== 'number') return;
    const entry = this.pending.get(reply.id);
    if (!entry) return;
    if (reply.type !== entry.frameType) return;
    this.pending.delete(reply.id);
    clearTimeout(entry.timer);
    if (reply.type === 'pong') {
      entry.resolve(reply);
      return;
    }
    if (reply.ok === true) {
      entry.resolve(reply.result);
    } else {
      entry.reject(errorFromReply(reply.error, String(reply.type), entry.secretValues));
    }
  }

  private rejectAllPending(error: Error): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }

  private killTransport(reason: string): void {
    const transport = this.transport;
    this.transport = null;
    this.rejectAllPending(new PluginHostError('network', reason));
    if (transport) {
      try {
        transport.kill();
      } catch {
        // worker may already be gone
      }
    }
  }

  private async request(
    payload: Record<string, unknown>,
    frameType: PendingRequest['frameType'],
    timeoutMs: number,
    secretValues: string[],
    label: string
  ): Promise<unknown> {
    let transport: PluginHostTransport;
    try {
      transport = await this.ensureTransport();
    } catch (error) {
      throw new PluginHostError(
        'network',
        sanitizePluginMessage(error instanceof Error ? error.message : String(error), secretValues)
      );
    }
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new PluginHostError('network', `${label} timed out after ${timeoutMs}ms`));
        this.killTransport(`${label} timed out after ${timeoutMs}ms; worker terminated`);
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, frameType, secretValues });
      try {
        transport.postMessage({ ...payload, id });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(
          new PluginHostError(
            'network',
            sanitizePluginMessage(error instanceof Error ? error.message : String(error), secretValues)
          )
        );
      }
    });
  }

  async ping(): Promise<{ service: 'plugin-host' }> {
    try {
      const reply = (await this.request({ type: 'ping' }, 'pong', 5_000, [], 'plugin-host ping')) as {
        service?: unknown;
      };
      if (reply.service !== 'plugin-host') throw new PluginHostError('schema_mismatch', 'Unexpected plugin-host pong');
      return { service: 'plugin-host' };
    } catch (error) {
      if (error instanceof PluginHostError) throw error;
      throw new PluginHostError('unknown', error instanceof Error ? error.message : String(error));
    }
  }

  async testConnection(
    pluginId: string,
    config: Record<string, unknown>,
    hostOptions?: PluginHostFrameOptions
  ): Promise<TestConnectionResult> {
    const secretValues = collectSecretValues(config);
    const safeHostOptions = this.sanitizeHostOptions(hostOptions);
    const result = await this.request(
      {
        type: 'test-connection',
        pluginId,
        config,
        ...(safeHostOptions ? { hostOptions: safeHostOptions } : {})
      },
      'test-result',
      this.testTimeoutMs,
      secretValues,
      `Plugin "${pluginId}" test connection`
    );
    return validateTestResult(result, secretValues);
  }

  async sync(pluginId: string, input: PluginHostSyncInput): Promise<RunPluginSyncResult> {
    const secretValues = collectSecretValues(input.config);
    const payload: Record<string, unknown> = {
      type: 'sync',
      pluginId,
      config: input.config,
      mode: input.mode
    };
    if (input.since !== undefined) payload.since = input.since;
    if (input.cursor !== undefined) payload.cursor = input.cursor;
    if (input.pageSize !== undefined) payload.pageSize = input.pageSize;
    if (input.etag !== undefined) payload.etag = input.etag;
    const safeHostOptions = this.sanitizeHostOptions(input.hostOptions);
    if (safeHostOptions) payload.hostOptions = safeHostOptions;
    const result = await this.request(
      payload,
      'sync-result',
      this.syncTimeoutMs,
      secretValues,
      `Plugin "${pluginId}" sync`
    );
    return validateSyncResult(result);
  }

  cancelPending(reason = 'Plugin host request cancelled'): void {
    this.killTransport(reason);
  }

  dispose(): void {
    this.disposed = true;
    this.killTransport('Plugin host disposed');
  }
}

export function createPluginHostService(options?: PluginHostServiceOptions): PluginHostService {
  return new PluginHostService(options);
}
