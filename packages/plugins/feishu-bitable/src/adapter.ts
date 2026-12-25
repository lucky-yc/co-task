import { z } from 'zod';
import {
  PluginError,
  fingerprintOf,
  formatZodError,
  httpResponseError,
  rateLimitResetDelayMs,
  readJsonBody,
  retryAfterMsFromHeaders,
  toInboxError,
  type DataSourceManifest,
  type DataSourcePlugin,
  type InboxItem,
  type InboxItemStatus,
  type PluginContext,
  type PullOptions,
  type PullResult,
  type TestConnectionResult
} from '@cotast/plugin-sdk';

export const PLUGIN_ID = 'feishu-bitable' as const;

const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_TOKEN_TTL_SECONDS = 7200;
/** Feishu error codes handled explicitly (see ADR-0003 error model). */
const AUTH_ERROR_CODES = new Set([99991663]);
const RATE_LIMIT_ERROR_CODES = new Set([1254290, 99991400]);

export const manifest: DataSourceManifest = {
  id: PLUGIN_ID,
  name: '飞书多维表格',
  version: '0.1.0',
  apiVersion: 1,
  entry: 'dist/index.js',
  description: '飞书多维表格记录只读数据源（M4：契约适配层，真实飞书联调见里程碑缺口）',
  readOnly: true,
  poll: { minIntervalSec: 300, defaultIntervalSec: 900 },
  permissions: { network: ['$config.baseUrl'], secrets: ['appSecret'] },
  capabilities: {
    incremental: true,
    pagination: 'cursor',
    auth: 'oauth_app'
  },
  configSchema: {
    type: 'object',
    required: ['baseUrl', 'appId', 'appSecret', 'appToken', 'tableId'],
    properties: {
      baseUrl: {
        type: 'string',
        title: '飞书开放平台地址',
        format: 'uri',
        placeholder: 'https://open.feishu.cn'
      },
      appId: { type: 'string', title: 'App ID', placeholder: 'cli_xxxxxxxx' },
      appSecret: { type: 'string', title: 'App Secret', secret: true },
      appToken: { type: 'string', title: '多维表格 App Token', placeholder: 'bascnxxxxxxxx' },
      tableId: { type: 'string', title: '数据表 Table ID', placeholder: 'tblxxxxxxxx' },
      pageSize: { type: 'number', title: '每页数量', placeholder: '100' }
    }
  }
};

const feishuConfigSchema = z.object({
  baseUrl: z.string().min(1),
  appId: z.string().min(1),
  appSecret: z.string().min(1),
  appToken: z.string().min(1),
  tableId: z.string().min(1),
  pageSize: z.coerce.number().int().min(1).max(500).optional()
});

type FeishuConfig = z.infer<typeof feishuConfigSchema>;

const tokenEnvelopeSchema = z.object({
  code: z.number(),
  msg: z.string().optional(),
  tenant_access_token: z.string().optional(),
  expire: z.number().optional()
});

const searchEnvelopeSchema = z.object({
  code: z.number(),
  msg: z.string().optional(),
  data: z.unknown().optional()
});

const searchDataSchema = z.object({
  items: z.array(z.unknown()),
  has_more: z.boolean().optional(),
  page_token: z.string().optional(),
  total: z.number().optional()
});

const recordFieldsSchema = z.object({
  Title: z.string().nullable().optional(),
  Status: z.string().nullable().optional(),
  Assignee: z
    .array(
      z.object({
        name: z.string().nullable().optional(),
        id: z.string().nullable().optional()
      })
    )
    .nullable()
    .optional(),
  DueDate: z.number().nullable().optional(),
  Link: z
    .object({
      link: z.string().nullable().optional(),
      text: z.string().nullable().optional()
    })
    .nullable()
    .optional()
});

const recordSchema = z.object({
  record_id: z.string().min(1),
  fields: recordFieldsSchema,
  last_modified_time: z.union([z.string(), z.number()]).optional()
});

const TOKEN_CACHE_MAX_ENTRIES = 16;
interface CachedTenantToken {
  token: string;
  expiresAtMs: number;
}
/** Tenant token cache shared across sync runs in this worker, keyed by base URL + credentials fingerprint. */
const tokenCache = new Map<string, CachedTenantToken>();

export function clearTenantTokenCacheForTests(): void {
  tokenCache.clear();
}

function makeRoomInTokenCache(nowMs: number): void {
  for (const [key, entry] of tokenCache) {
    if (nowMs >= entry.expiresAtMs) tokenCache.delete(key);
  }
  while (tokenCache.size >= TOKEN_CACHE_MAX_ENTRIES) {
    const oldest = tokenCache.keys().next().value;
    if (oldest === undefined) break;
    tokenCache.delete(oldest);
  }
}

function parseConfig(config: Record<string, unknown>): FeishuConfig {
  const parsed = feishuConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new PluginError('unknown', `Invalid feishu-bitable plugin config: ${formatZodError(parsed.error)}`);
  }
  return parsed.data;
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch (err) {
    throw new PluginError('unknown', `Invalid feishu-bitable baseUrl "${raw}"`, { cause: err });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PluginError('unknown', `Invalid feishu-bitable baseUrl scheme "${url.protocol}"`);
  }
  return trimmed;
}

function parseSinceMs(since: string | undefined): number | undefined {
  if (since === undefined) return undefined;
  const ms = Date.parse(since);
  if (Number.isNaN(ms)) throw new PluginError('unknown', `Invalid since timestamp "${since}"`);
  return ms;
}

function feishuError(
  code: number | undefined,
  response: Response,
  context: string,
  msg: string | undefined,
  nonZeroCodeFallback: 'unknown' | 'schema_mismatch'
): PluginError {
  const suffix = msg !== undefined && msg !== '' ? `: ${msg}` : '';
  const codeText = code !== undefined ? String(code) : 'n/a';
  const status = response.status;
  if (status === 401 || (code !== undefined && AUTH_ERROR_CODES.has(code))) {
    return new PluginError('auth_expired', `${context}: Feishu auth error (HTTP ${status}, code ${codeText})${suffix}`, {
      status
    });
  }
  if (status === 429 || (code !== undefined && RATE_LIMIT_ERROR_CODES.has(code))) {
    const nowMs = Date.now();
    const retryAfterMs = retryAfterMsFromHeaders(response.headers, nowMs) ?? rateLimitResetDelayMs(response.headers, nowMs);
    return new PluginError('rate_limited', `${context}: Feishu rate limited (HTTP ${status}, code ${codeText})${suffix}`, {
      status,
      retryAfterMs
    });
  }
  if (code !== undefined && code !== 0) {
    return new PluginError(nonZeroCodeFallback, `${context}: Feishu error code ${code} (HTTP ${status})${suffix}`, {
      status
    });
  }
  return httpResponseError(response, context);
}

async function parseJsonOrSchemaMismatch(response: Response, context: string): Promise<unknown> {
  try {
    return await readJsonBody(response, context);
  } catch (err) {
    if (response.status === 401 || response.status === 429) {
      throw httpResponseError(response, context);
    }
    throw err;
  }
}

async function getTenantToken(ctx: PluginContext, config: FeishuConfig, baseUrl: string): Promise<string> {
  const cacheKey = fingerprintOf([baseUrl, config.appId, config.appSecret]);
  const nowMs = ctx.now().getTime();
  const cached = tokenCache.get(cacheKey);
  if (cached !== undefined) {
    if (nowMs < cached.expiresAtMs) return cached.token;
    tokenCache.delete(cacheKey);
  }

  const response = await ctx.fetch(`${baseUrl}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'content-type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret }),
    signal: ctx.signal
  });
  if (response.status === 401 || response.status === 429) {
    throw feishuError(undefined, response, 'Feishu tenant_access_token', undefined, 'unknown');
  }
  const payload = await parseJsonOrSchemaMismatch(response, 'Feishu tenant_access_token');
  const parsed = tokenEnvelopeSchema.safeParse(payload);
  if (!parsed.success) {
    if (!response.ok) throw httpResponseError(response, 'Feishu tenant_access_token');
    throw new PluginError(
      'schema_mismatch',
      `Feishu tenant_access_token response shape mismatch: ${formatZodError(parsed.error)}`,
      { status: response.status }
    );
  }
  const envelope = parsed.data;
  if (envelope.code !== 0 || !response.ok) {
    throw feishuError(envelope.code, response, 'Feishu tenant_access_token', envelope.msg, 'unknown');
  }
  const token = envelope.tenant_access_token;
  if (token === undefined || token === '') {
    throw new PluginError('schema_mismatch', 'Feishu tenant_access_token response is missing tenant_access_token', {
      status: response.status
    });
  }
  const ttlSeconds =
    typeof envelope.expire === 'number' && Number.isFinite(envelope.expire) && envelope.expire > 0
      ? envelope.expire
      : DEFAULT_TOKEN_TTL_SECONDS;
  // Renew slightly early (at most 60 s, never more than 10% of the TTL).
  const renewMarginMs = Math.min(60_000, Math.floor(ttlSeconds * 1000 * 0.1));
  makeRoomInTokenCache(nowMs);
  tokenCache.set(cacheKey, {
    token,
    expiresAtMs: nowMs + ttlSeconds * 1000 - renewMarginMs
  });
  return token;
}

const CLOSED_STATUSES = new Set(['已完成', 'done']);
const OPEN_STATUSES = new Set(['待处理', '进行中', 'open']);

export function mapFeishuStatus(raw: string | null | undefined): InboxItemStatus {
  const text = (raw ?? '').trim().toLowerCase();
  if (text === '') return 'unknown';
  if (CLOSED_STATUSES.has(text)) return 'closed';
  if (OPEN_STATUSES.has(text)) return 'open';
  return 'unknown';
}

/** Parse a Feishu millisecond epoch (number or numeric string) into epoch ms. */
export function parseFeishuTimestamp(value: string | number | undefined): number | undefined {
  if (value === undefined) return undefined;
  let num: number;
  if (typeof value === 'number') {
    num = value;
  } else {
    const trimmed = value.trim();
    if (trimmed === '' || !/^-?\d+(\.\d+)?$/.test(trimmed)) return undefined;
    num = Number(trimmed);
  }
  if (!Number.isFinite(num)) return undefined;
  const check = new Date(num);
  if (Number.isNaN(check.getTime())) return undefined;
  return num;
}

function normalizeRecord(rawRecord: unknown, index: number): { item: InboxItem; updatedMs: number } {
  const parsed = recordSchema.safeParse(rawRecord);
  if (!parsed.success) {
    throw new PluginError('schema_mismatch', `Feishu record[${index}] shape mismatch: ${formatZodError(parsed.error)}`);
  }
  const record = parsed.data;
  const updatedMs = parseFeishuTimestamp(record.last_modified_time);
  if (updatedMs === undefined) {
    throw new PluginError(
      'schema_mismatch',
      `Feishu record ${record.record_id} has a missing or invalid last_modified_time`
    );
  }
  const updatedAt = new Date(updatedMs).toISOString();
  const fields = record.fields;
  const title = fields.Title ?? '(无标题)';
  const status = mapFeishuStatus(fields.Status);
  const firstAssignee = fields.Assignee?.[0];
  const assigneeName = firstAssignee?.name?.trim() ?? '';
  const assigneeId = firstAssignee?.id?.trim() ?? '';
  const assignee = assigneeName !== '' ? assigneeName : assigneeId !== '' ? assigneeId : undefined;
  const link = fields.Link?.link;
  const url = link !== undefined && link !== null && link !== '' ? link : undefined;

  const fingerprint = fingerprintOf([record.record_id, title, status, assignee ?? null, url ?? null, updatedAt]);
  const item: InboxItem = {
    sourceId: PLUGIN_ID,
    externalId: `feishu:${record.record_id}`,
    fingerprint,
    title,
    status,
    updatedAt,
    raw: rawRecord
  };
  if (assignee !== undefined) item.assignee = assignee;
  if (url !== undefined) item.url = url;
  return { item, updatedMs };
}

export async function pull(ctx: PluginContext, options: PullOptions): Promise<PullResult> {
  const config = parseConfig(ctx.config);
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const pageSize = Math.max(1, Math.min(500, Math.trunc(options.pageSize ?? config.pageSize ?? DEFAULT_PAGE_SIZE)));
  const sinceMs = options.mode === 'incremental' ? parseSinceMs(options.since) : undefined;
  const pageToken = options.cursor !== undefined && options.cursor !== '' ? options.cursor : undefined;

  const tenantToken = await getTenantToken(ctx, config, baseUrl);
  if (ctx.signal.aborted) {
    throw new PluginError('network', 'Feishu request aborted');
  }

  const query = [`page_size=${pageSize}`];
  if (pageToken !== undefined) query.push(`page_token=${encodeURIComponent(pageToken)}`);
  const url = `${baseUrl}/bitable/v1/apps/${encodeURIComponent(config.appToken)}/tables/${encodeURIComponent(config.tableId)}/records/search?${query.join('&')}`;

  const response = await ctx.fetch(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${tenantToken}`,
      'content-type': 'application/json; charset=utf-8'
    },
    body: JSON.stringify({ page_size: pageSize }),
    signal: ctx.signal
  });
  if (response.status === 401 || response.status === 429) {
    throw feishuError(undefined, response, 'Feishu records search', undefined, 'schema_mismatch');
  }
  const payload = await parseJsonOrSchemaMismatch(response, 'Feishu records search');
  const envelopeParsed = searchEnvelopeSchema.safeParse(payload);
  if (!envelopeParsed.success) {
    if (!response.ok) throw httpResponseError(response, 'Feishu records search');
    throw new PluginError('schema_mismatch', `Feishu records search response shape mismatch: ${formatZodError(envelopeParsed.error)}`, {
      status: response.status
    });
  }
  const envelope = envelopeParsed.data;
  if (envelope.code !== 0 || !response.ok) {
    throw feishuError(envelope.code, response, 'Feishu records search', envelope.msg, 'schema_mismatch');
  }
  if (envelope.data === undefined || envelope.data === null) {
    throw new PluginError('schema_mismatch', 'Feishu records search response is missing data.items', {
      status: response.status
    });
  }
  const dataParsed = searchDataSchema.safeParse(envelope.data);
  if (!dataParsed.success) {
    throw new PluginError('schema_mismatch', `Feishu records search data shape mismatch: ${formatZodError(dataParsed.error)}`, {
      status: response.status
    });
  }
  const data = dataParsed.data;

  const items: InboxItem[] = [];
  for (let index = 0; index < data.items.length; index += 1) {
    const { item, updatedMs } = normalizeRecord(data.items[index], index);
    if (sinceMs !== undefined && updatedMs <= sinceMs) continue;
    items.push(item);
  }

  const hasMore = data.has_more === true;
  if (hasMore && (data.page_token === undefined || data.page_token === '')) {
    throw new PluginError('schema_mismatch', 'Feishu records search returned has_more=true without page_token', {
      status: response.status
    });
  }
  const nextCursor = hasMore ? data.page_token : undefined;
  const result: PullResult = { items, hasMore };
  if (nextCursor !== undefined) result.nextCursor = nextCursor;
  return result;
}

export async function testConnection(ctx: PluginContext): Promise<TestConnectionResult> {
  try {
    await pull(ctx, { mode: 'full', pageSize: 1 });
    return { ok: true };
  } catch (error) {
    return { ok: false, message: toInboxError(error).code };
  }
}

export const plugin: DataSourcePlugin = {
  manifest,
  testConnection,
  pull
};
