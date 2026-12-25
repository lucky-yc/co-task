import { createHash } from 'node:crypto';
import { z } from 'zod';

export const INBOX_ERROR_CODES = [
  'auth_expired',
  'rate_limited',
  'network',
  'schema_mismatch',
  'unknown'
] as const;

export type InboxErrorCode = (typeof INBOX_ERROR_CODES)[number];

export const InboxErrorCodeSchema = z.enum(INBOX_ERROR_CODES);

// ---------------------------------------------------------------------------
// Manifest schema
// ---------------------------------------------------------------------------

export const ConfigFieldTypeSchema = z.enum(['string', 'secret', 'url', 'number']);
export type ConfigFieldType = z.infer<typeof ConfigFieldTypeSchema>;

export const ConfigFieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  type: ConfigFieldTypeSchema,
  required: z.boolean(),
  placeholder: z.string().optional()
});
export type ConfigField = z.infer<typeof ConfigFieldSchema>;

export const DataSourceCapabilitiesSchema = z.object({
  incremental: z.boolean(),
  pagination: z.enum(['page', 'cursor', 'link']),
  auth: z.enum(['token', 'oauth_app', 'pat']),
  /** Allowlist patterns. May reference `$config.<field>`, e.g. `"$config.baseUrl"`. */
  egress: z.array(z.string())
});
export type DataSourceCapabilities = z.infer<typeof DataSourceCapabilitiesSchema>;

export const DataSourceManifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/, 'manifest id must be lowercase kebab/dot separated'),
  name: z.string().min(1),
  version: z.string().min(1),
  contractVersion: z.literal(1),
  description: z.string().optional(),
  readOnly: z.literal(true),
  capabilities: DataSourceCapabilitiesSchema,
  configFields: z.array(ConfigFieldSchema)
});
export type DataSourceManifest = z.infer<typeof DataSourceManifestSchema>;

// ---------------------------------------------------------------------------
// Normalized inbox item
// ---------------------------------------------------------------------------

export const InboxItemStatusSchema = z.enum(['open', 'closed', 'unknown']);
export type InboxItemStatus = z.infer<typeof InboxItemStatusSchema>;

export const InboxItemSchema = z.object({
  sourceId: z.string().min(1),
  externalId: z.string().min(1),
  fingerprint: z.string().min(1),
  title: z.string(),
  status: InboxItemStatusSchema,
  assignee: z.string().optional(),
  url: z.string().optional(),
  /** ISO-8601 timestamp. */
  updatedAt: z.iso.datetime({ offset: true }),
  description: z.string().optional(),
  raw: z.unknown().optional()
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

export type DedupeKeyInput = Pick<InboxItem, 'sourceId' | 'externalId' | 'fingerprint'>;

/** Dedupe key: `${sourceId}:${externalId}:${fingerprint}`. */
export function dedupeKey(item: DedupeKeyInput): string {
  return `${item.sourceId}:${item.externalId}:${item.fingerprint}`;
}

/**
 * Stable serialization used for fingerprinting: object keys are sorted,
 * `undefined` object values are skipped, arrays keep their order.
 */
function stableSerialize(value: unknown, seen: WeakSet<object>): string {
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'string') return JSON.stringify(value);
  if (kind === 'number') return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
  if (kind === 'boolean') return value === true ? 'true' : 'false';
  if (kind === 'bigint') return JSON.stringify(`${String(value)}n`);
  if (kind === 'undefined') return 'null';
  if (kind === 'function' || kind === 'symbol') return JSON.stringify(String(value));
  // object
  const asObject = value as object;
  if (seen.has(asObject)) return JSON.stringify('[Circular]');
  seen.add(asObject);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((entry) => stableSerialize(entry, seen)).join(',')}]`;
    }
    if (value instanceof Date) {
      return JSON.stringify(Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString());
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const entries = keys.map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key], seen)}`);
    return `{${entries.join(',')}}`;
  } finally {
    seen.delete(asObject);
  }
}

/** Stable SHA-256 hex digest over an ordered list of parts. */
export function fingerprintOf(parts: unknown[]): string {
  const payload = stableSerialize(parts, new WeakSet<object>());
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// Plugin runtime contracts
// ---------------------------------------------------------------------------

export interface PluginLogger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export interface PluginContext {
  config: Record<string, unknown>;
  /** Egress-guarded fetch injected by the host. Plugins MUST use this. */
  fetch: typeof fetch;
  now(): Date;
  logger: PluginLogger;
}

export interface FetchItemsOptions {
  mode: 'full' | 'incremental';
  since?: string;
  cursor?: string;
  pageSize?: number;
}

export interface FetchItemsResult {
  items: InboxItem[];
  nextCursor?: string;
  hasMore: boolean;
}

export interface TestConnectionResult {
  ok: boolean;
  message?: string;
}

export interface DataSourcePlugin {
  manifest: DataSourceManifest;
  /** Fetch one page/batch of items. Host orchestration loops via `hasMore` / `nextCursor`. */
  fetchItems(ctx: PluginContext, options: FetchItemsOptions): Promise<FetchItemsResult>;
  /** Optional hook reserved for future cursor resolution. */
  resolveCursor?(ctx: PluginContext, options: FetchItemsOptions): Promise<string | undefined>;
  /** Optional lightweight connectivity probe. */
  testConnection?(ctx: PluginContext): Promise<TestConnectionResult>;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export interface PluginErrorOptions {
  retryAfterMs?: number;
  status?: number;
  cause?: unknown;
}

export class PluginError extends Error {
  readonly code: InboxErrorCode;
  readonly retryAfterMs?: number;
  readonly status?: number;

  constructor(code: InboxErrorCode, message: string, options: PluginErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'PluginError';
    this.code = code;
    this.retryAfterMs = options.retryAfterMs;
    this.status = options.status;
  }
}

export function isPluginError(err: unknown): err is PluginError {
  return err instanceof PluginError;
}

export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

export type HeaderBag = Headers | Record<string, string | undefined>;

function readHeader(headers: HeaderBag, name: string): string | null {
  if (typeof (headers as Headers).get === 'function') {
    const value = (headers as Headers).get(name);
    return value ?? null;
  }
  const record = headers as Record<string, string | undefined>;
  const direct = record[name];
  if (typeof direct === 'string') return direct;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === lower && typeof value === 'string') return value;
  }
  return null;
}

/** Parse `Retry-After` (delta-seconds or HTTP-date) into milliseconds. */
export function parseRetryAfterMs(value: string | null | undefined, nowMs: number = Date.now()): number | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return undefined;
    return Math.max(0, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  return Math.max(0, dateMs - nowMs);
}

export function retryAfterMsFromHeaders(headers: HeaderBag, nowMs: number = Date.now()): number | undefined {
  return parseRetryAfterMs(readHeader(headers, 'retry-after'), nowMs);
}

/** `X-RateLimit-Reset` is an epoch timestamp in seconds (GitHub). */
export function rateLimitResetDelayMs(headers: HeaderBag, nowMs: number = Date.now()): number | undefined {
  const raw = readHeader(headers, 'x-ratelimit-reset');
  if (raw === null) return undefined;
  const seconds = Number(raw.trim());
  if (raw.trim() === '' || !Number.isFinite(seconds)) return undefined;
  return Math.max(0, Math.round(seconds * 1000 - nowMs));
}

/**
 * Map a non-OK HTTP response to a `PluginError`:
 * 401/403 -> auth_expired, 429 -> rate_limited (Retry-After / X-RateLimit-Reset), else unknown.
 */
export function httpResponseError(response: Response, context?: string): PluginError {
  const status = response.status;
  const statusLine = `HTTP ${status}${response.statusText ? ` ${response.statusText}` : ''}`;
  const message = context ? `${context}: ${statusLine}` : statusLine;
  const nowMs = Date.now();
  if (status === 429) {
    const retryAfterMs = retryAfterMsFromHeaders(response.headers, nowMs) ?? rateLimitResetDelayMs(response.headers, nowMs);
    return new PluginError('rate_limited', message, { status, retryAfterMs });
  }
  if (status === 401 || status === 403) {
    return new PluginError('auth_expired', message, { status });
  }
  return new PluginError('unknown', message, { status });
}

/** Read and JSON-parse a response body, mapping failures to `schema_mismatch`. */
export async function readJsonBody(response: Response, context: string): Promise<unknown> {
  const text = await response.text();
  if (text.trim() === '') {
    throw new PluginError('schema_mismatch', `${context}: empty response body`, { status: response.status });
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    throw new PluginError('schema_mismatch', `${context}: response is not valid JSON`, {
      status: response.status,
      cause: err
    });
  }
}

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
  'UND_ERR_ABORTED'
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function readNumericStatus(err: unknown): number | undefined {
  const record = asRecord(err);
  if (!record) return undefined;
  for (const key of ['status', 'statusCode']) {
    const value = record[key];
    if (typeof value === 'number' && Number.isInteger(value)) return value;
  }
  const response = asRecord(record['response']);
  if (response && typeof response['status'] === 'number') return response['status'] as number;
  return undefined;
}

function readErrorHeaders(err: unknown): HeaderBag | undefined {
  const record = asRecord(err);
  if (!record) return undefined;
  const direct = record['headers'];
  if (direct instanceof Headers) return direct;
  const directRecord = asRecord(direct);
  if (directRecord) return directRecord as Record<string, string | undefined>;
  const response = asRecord(record['response']);
  if (response) {
    const headers = response['headers'];
    if (headers instanceof Headers) return headers;
    const headersRecord = asRecord(headers);
    if (headersRecord) return headersRecord as Record<string, string | undefined>;
  }
  return undefined;
}

function readNumericRetryAfter(err: unknown): number | undefined {
  const record = asRecord(err);
  if (!record) return undefined;
  if (typeof record['retryAfterMs'] === 'number' && Number.isFinite(record['retryAfterMs'])) {
    return Math.max(0, record['retryAfterMs']);
  }
  return undefined;
}

/**
 * Normalize any thrown value into a `PluginError`.
 * - existing PluginError: returned as-is
 * - HTTP status 401/403 -> auth_expired; 429 -> rate_limited (Retry-After / X-RateLimit-Reset)
 * - AbortError/TimeoutError/TypeError/network errno -> network
 * - ZodError -> schema_mismatch
 * - anything else -> unknown
 */
export function toInboxError(err: unknown): PluginError {
  if (err instanceof PluginError) return err;

  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown plugin error';
  const cause = err;
  const status = readNumericStatus(err);
  const headers = readErrorHeaders(err);
  const nowMs = Date.now();

  if (status !== undefined) {
    if (status === 429) {
      const retryAfterMs =
        readNumericRetryAfter(err) ??
        (headers ? retryAfterMsFromHeaders(headers, nowMs) : undefined) ??
        (headers ? rateLimitResetDelayMs(headers, nowMs) : undefined);
      return new PluginError('rate_limited', message || `HTTP ${status}`, { status, retryAfterMs, cause });
    }
    if (status === 401 || status === 403) {
      return new PluginError('auth_expired', message || `HTTP ${status}`, { status, cause });
    }
  }

  if (err instanceof z.ZodError) {
    return new PluginError('schema_mismatch', message || 'Schema validation failed', { cause });
  }

  const name = err instanceof Error ? err.name : undefined;
  if (name === 'AbortError' || name === 'TimeoutError') {
    return new PluginError('network', message || 'Request aborted or timed out', { cause });
  }
  if (err instanceof TypeError) {
    return new PluginError('network', message || 'Network error', { cause });
  }
  const code = asRecord(err)?.['code'];
  if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) {
    return new PluginError('network', message || code, { cause });
  }
  if (asRecord(cause)?.['name'] === 'AbortError' || asRecord(cause)?.['name'] === 'TimeoutError') {
    return new PluginError('network', message || 'Request aborted or timed out', { cause });
  }
  return new PluginError('unknown', message || 'Unknown plugin error', { cause });
}
