import { describe, expect, it } from 'vitest';
import {
  DataSourceManifestSchema,
  InboxItemSchema,
  PluginError,
  dedupeKey,
  fingerprintOf,
  httpResponseError,
  isPluginError,
  parseRetryAfterMs,
  rateLimitResetDelayMs,
  toInboxError,
  validateDataSourceManifest,
  assertDataSourcePlugin,
  type DataSourceManifest
} from '../src/index.js';

export const validManifest: DataSourceManifest = {
  id: 'demo-source',
  name: 'Demo Source',
  version: '1.0.0',
  apiVersion: 1,
  entry: 'dist/index.js',
  description: 'demo',
  readOnly: true,
  poll: { minIntervalSec: 300, defaultIntervalSec: 900 },
  permissions: { network: ['$config.baseUrl'], secrets: ['token'] },
  capabilities: {
    incremental: true,
    pagination: 'page',
    auth: 'token'
  },
  configSchema: {
    type: 'object',
    required: ['baseUrl', 'token'],
    properties: {
      baseUrl: { type: 'string', title: 'Base URL', format: 'uri', placeholder: 'https://example.com' },
      token: { type: 'string', title: 'Token', secret: true }
    }
  }
};

describe('DataSourceManifestSchema', () => {
  it('accepts a valid manifest', () => {
    const parsed = DataSourceManifestSchema.parse(validManifest);
    expect(parsed).toEqual(validManifest);
    expect(parsed.apiVersion).toBe(1);
    expect(parsed.readOnly).toBe(true);
  });

  it('rejects unsupported apiVersion and unknown top-level keys', () => {
    expect(DataSourceManifestSchema.safeParse({ ...validManifest, apiVersion: 2 }).success).toBe(false);
    expect(DataSourceManifestSchema.safeParse({ ...validManifest, contractVersion: 1 }).success).toBe(false);
  });

  it('rejects readOnly=false (M0 sources are read-only)', () => {
    expect(DataSourceManifestSchema.safeParse({ ...validManifest, readOnly: false }).success).toBe(false);
  });

  it('rejects unknown pagination / auth / config field types', () => {
    expect(
      DataSourceManifestSchema.safeParse({
        ...validManifest,
        capabilities: { ...validManifest.capabilities, pagination: 'offset' }
      }).success
    ).toBe(false);
    expect(
      DataSourceManifestSchema.safeParse({
        ...validManifest,
        capabilities: { ...validManifest.capabilities, auth: 'basic' }
      }).success
    ).toBe(false);
    expect(
      DataSourceManifestSchema.safeParse({
        ...validManifest,
        configSchema: {
          ...validManifest.configSchema,
          properties: {
            ...validManifest.configSchema.properties,
            flag: { type: 'date', title: 'Flag' }
          }
        }
      }).success
    ).toBe(false);
    expect(
      DataSourceManifestSchema.safeParse({
        ...validManifest,
        configSchema: {
          ...validManifest.configSchema,
          properties: {
            ...validManifest.configSchema.properties,
            'bad-key': { type: 'string', title: 'Bad' }
          }
        }
      }).success
    ).toBe(false);
  });

  it('rejects malformed ids, entries, poll intervals and missing required fields', () => {
    expect(DataSourceManifestSchema.safeParse({ ...validManifest, id: 'Bad ID' }).success).toBe(false);
    expect(DataSourceManifestSchema.safeParse({ ...validManifest, id: '' }).success).toBe(false);
    expect(DataSourceManifestSchema.safeParse({ ...validManifest, entry: '../index.js' }).success).toBe(false);
    expect(DataSourceManifestSchema.safeParse({ ...validManifest, entry: '/abs/index.js' }).success).toBe(false);
    expect(
      DataSourceManifestSchema.safeParse({
        ...validManifest,
        poll: { minIntervalSec: 600, defaultIntervalSec: 300 }
      }).success
    ).toBe(false);
    const { name: _name, ...withoutName } = validManifest;
    expect(DataSourceManifestSchema.safeParse(withoutName).success).toBe(false);
    expect(
      DataSourceManifestSchema.safeParse({
        ...validManifest,
        permissions: { ...validManifest.permissions, network: [42] }
      }).success
    ).toBe(false);
  });

  it('allows an empty network list (default deny)', () => {
    const manifest = {
      ...validManifest,
      permissions: { ...validManifest.permissions, network: [] }
    };
    expect(DataSourceManifestSchema.safeParse(manifest).success).toBe(true);
  });

  it('requires required config fields to exist and secret fields to match permissions.secrets', () => {
    expect(
      DataSourceManifestSchema.safeParse({
        ...validManifest,
        configSchema: { ...validManifest.configSchema, required: ['baseUrl', 'missing'] }
      }).success
    ).toBe(false);
    expect(
      DataSourceManifestSchema.safeParse({
        ...validManifest,
        permissions: { network: [], secrets: [] }
      }).success
    ).toBe(false);
    expect(
      DataSourceManifestSchema.safeParse({
        ...validManifest,
        permissions: { network: [], secrets: ['token', 'ghost'] }
      }).success
    ).toBe(false);
  });
});

describe('plugin contract validation helpers', () => {
  const validPlugin = {
    manifest: validManifest,
    async testConnection() {
      return { ok: true };
    },
    async pull() {
      return { items: [], hasMore: false };
    }
  };

  it('validateDataSourceManifest returns the parsed manifest or throws schema_mismatch', () => {
    expect(validateDataSourceManifest(validManifest)).toEqual(validManifest);
    try {
      validateDataSourceManifest({ ...validManifest, readOnly: false });
      throw new Error('expected validateDataSourceManifest to throw');
    } catch (err) {
      expect(err).toMatchObject({ name: 'PluginError', code: 'schema_mismatch' });
    }
  });

  it('assertDataSourcePlugin requires manifest, testConnection and pull; getItem is optional', () => {
    expect(assertDataSourcePlugin(validPlugin)).toBe(validPlugin);
    const withGetItem = { ...validPlugin, getItem: async () => null };
    expect(assertDataSourcePlugin(withGetItem)).toBe(withGetItem);
    expect(() => assertDataSourcePlugin(null)).toThrow(/expected an object/);
    expect(() => assertDataSourcePlugin({ manifest: validManifest, pull: validPlugin.pull })).toThrow(/testConnection/);
    expect(() =>
      assertDataSourcePlugin({ manifest: validManifest, testConnection: validPlugin.testConnection })
    ).toThrow(/pull\(\)/);
    expect(() => assertDataSourcePlugin({ ...validPlugin, getItem: 'nope' })).toThrow(/getItem/);
    expect(() =>
      assertDataSourcePlugin({ ...validPlugin, manifest: { ...validManifest, apiVersion: 2 } })
    ).toThrow(/Invalid plugin manifest/);
  });
});

describe('InboxItemSchema', () => {
  const baseItem = {
    sourceId: 'demo-source',
    externalId: 'demo:1',
    fingerprint: 'a'.repeat(64),
    title: 'Example',
    status: 'open',
    updatedAt: '2026-12-25T00:00:00.000Z'
  };

  it('accepts a minimal normalized item', () => {
    const parsed = InboxItemSchema.parse(baseItem);
    expect(parsed.title).toBe('Example');
  });

  it('accepts optional fields including raw payload', () => {
    const parsed = InboxItemSchema.parse({
      ...baseItem,
      assignee: 'alice',
      url: 'https://example.com/1',
      description: 'desc',
      raw: { anything: [1, 2, 3] }
    });
    expect(parsed.raw).toEqual({ anything: [1, 2, 3] });
  });

  it('rejects bad status and non-ISO updatedAt', () => {
    expect(InboxItemSchema.safeParse({ ...baseItem, status: 'done' }).success).toBe(false);
    expect(InboxItemSchema.safeParse({ ...baseItem, updatedAt: '2026-12-25 00:00:00' }).success).toBe(false);
    expect(InboxItemSchema.safeParse({ ...baseItem, updatedAt: 'not-a-date' }).success).toBe(false);
  });
});

describe('dedupeKey / fingerprintOf', () => {
  it('builds dedupe keys as sourceId:externalId:fingerprint', () => {
    expect(
      dedupeKey({ sourceId: 'zentao', externalId: 'zentao:7', fingerprint: 'abc123' })
    ).toBe('zentao:zentao:7:abc123');
  });

  it('produces a stable sha256 hex fingerprint', () => {
    const first = fingerprintOf(['zentao:1', 'Fix bug', 'doing']);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprintOf(['zentao:1', 'Fix bug', 'doing'])).toBe(first);
    expect(fingerprintOf(['zentao:1', 'Fix bug', 'done'])).not.toBe(first);
    expect(fingerprintOf(['doing', 'Fix bug', 'zentao:1'])).not.toBe(first);
  });

  it('is independent of object key order and undefined values', () => {
    const a = fingerprintOf([{ b: 2, a: 1, nested: { y: true, x: null } }, 'tail']);
    const b = fingerprintOf([{ nested: { x: null, y: true }, a: 1, b: 2 }, 'tail']);
    const c = fingerprintOf([{ a: 1, b: 2, nested: { y: true, x: null }, skipped: undefined }, 'tail']);
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it('preserves array order and handles empty parts', () => {
    expect(fingerprintOf([1, 2])).not.toBe(fingerprintOf([2, 1]));
    expect(fingerprintOf([])).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('PluginError helpers', () => {
  it('carries code, status, retryAfterMs and cause', () => {
    const cause = new Error('origin');
    const err = new PluginError('rate_limited', 'slow down', { status: 429, retryAfterMs: 1500, cause });
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('PluginError');
    expect(err.code).toBe('rate_limited');
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(1500);
    expect(err.cause).toBe(cause);
    expect(isPluginError(err)).toBe(true);
    expect(isPluginError(new Error('nope'))).toBe(false);
  });

  it('parses Retry-After seconds and HTTP dates', () => {
    expect(parseRetryAfterMs('1')).toBe(1000);
    expect(parseRetryAfterMs('0')).toBe(0);
    expect(parseRetryAfterMs('1.5')).toBe(1500);
    expect(parseRetryAfterMs('')).toBeUndefined();
    expect(parseRetryAfterMs('soon')).toBeUndefined();
    const now = Date.UTC(2026, 11, 25, 0, 0, 0);
    expect(parseRetryAfterMs(new Date(now + 5_000).toUTCString(), now)).toBe(5_000);
    expect(parseRetryAfterMs(new Date(now - 5_000).toUTCString(), now)).toBe(0);
  });

  it('parses X-RateLimit-Reset epoch seconds', () => {
    const now = 1_800_000_000_000;
    const resetSeconds = Math.floor(now / 1000) + 90;
    expect(rateLimitResetDelayMs({ 'X-RateLimit-Reset': String(resetSeconds) }, now)).toBe(90_000);
    expect(rateLimitResetDelayMs(new Headers({ 'x-ratelimit-reset': String(resetSeconds) }), now)).toBe(90_000);
    expect(rateLimitResetDelayMs({}, now)).toBeUndefined();
  });

  it('normalizes HTTP statuses', () => {
    expect(httpResponseError(new Response('', { status: 401 })).code).toBe('auth_expired');
    expect(httpResponseError(new Response('', { status: 403 })).code).toBe('auth_expired');
    const limited = httpResponseError(new Response('', { status: 429, headers: { 'retry-after': '2' } }));
    expect(limited.code).toBe('rate_limited');
    expect(limited.retryAfterMs).toBe(2000);
    expect(httpResponseError(new Response('', { status: 500 })).code).toBe('unknown');
  });

  it('toInboxError passes PluginError through untouched', () => {
    const original = new PluginError('schema_mismatch', 'bad shape');
    expect(toInboxError(original)).toBe(original);
  });

  it('toInboxError maps HTTP statuses (401/403/429 with Retry-After)', () => {
    expect(toInboxError({ status: 401, message: 'unauthorized' }).code).toBe('auth_expired');
    expect(toInboxError({ status: 403, message: 'forbidden' }).code).toBe('auth_expired');
    const limited = toInboxError({
      status: 429,
      message: 'too many',
      headers: new Headers({ 'retry-after': '3' })
    });
    expect(limited.code).toBe('rate_limited');
    expect(limited.retryAfterMs).toBe(3000);
    expect(limited.status).toBe(429);

    const dateLimited = toInboxError({
      status: 429,
      message: 'too many',
      headers: { 'Retry-After': new Date(Date.now() + 4_000).toUTCString() }
    });
    expect(dateLimited.code).toBe('rate_limited');
    expect(dateLimited.retryAfterMs).toBeGreaterThan(1_000);
    expect(dateLimited.retryAfterMs).toBeLessThanOrEqual(4_000);
  });

  it('toInboxError maps network / abort / timeout errors', () => {
    expect(toInboxError(new TypeError('fetch failed')).code).toBe('network');
    expect(toInboxError(new DOMException('The operation was aborted', 'AbortError')).code).toBe('network');
    expect(toInboxError(new DOMException('The operation timed out', 'TimeoutError')).code).toBe('network');
    const named = new Error('aborted');
    named.name = 'AbortError';
    expect(toInboxError(named).code).toBe('network');
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    expect(toInboxError(refused).code).toBe('network');
  });

  it('toInboxError maps zod failures to schema_mismatch and anything else to unknown', () => {
    const bad = InboxItemSchema.safeParse({});
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(toInboxError(bad.error).code).toBe('schema_mismatch');
    }
    expect(toInboxError(new Error('mystery')).code).toBe('unknown');
    expect(toInboxError('a string').code).toBe('unknown');
    expect(toInboxError(null).code).toBe('unknown');
  });
});
