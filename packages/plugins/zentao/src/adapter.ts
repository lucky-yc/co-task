import { z } from 'zod';
import {
  PluginError,
  fingerprintOf,
  formatZodError,
  httpResponseError,
  readJsonBody,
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

export const PLUGIN_ID = 'zentao' as const;

const DEFAULT_PAGE_SIZE = 20;
/** ZenTao stores local wall-clock times and the first deployment target is China Standard Time. */
const ZENTAO_TZ_OFFSET = '+08:00';

export const manifest: DataSourceManifest = {
  id: PLUGIN_ID,
  name: '禅道',
  version: '0.1.0',
  apiVersion: 1,
  entry: 'dist/index.js',
  description: '禅道「我的任务」只读数据源（M4：契约适配层，真实禅道联调见里程碑缺口）',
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
      baseUrl: { type: 'string', title: '禅道地址', format: 'uri', placeholder: 'https://zentao.example.com' },
      token: { type: 'string', title: 'API Token', secret: true },
      pageSize: { type: 'number', title: '每页数量', placeholder: '20' }
    }
  }
};

const zentaoConfigSchema = z.object({
  baseUrl: z.string().min(1),
  token: z.string().min(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional()
});

type ZentaoConfig = z.infer<typeof zentaoConfigSchema>;

const zentaoStatusSchema = z.union([
  z.string(),
  z.object({ code: z.string().optional(), name: z.string().optional() })
]);

const zentaoAssigneeSchema = z.object({
  account: z.string().optional(),
  realname: z.string().optional()
});

const zentaoTaskSchema = z.object({
  id: z.union([z.number(), z.string()]),
  name: z.string(),
  status: zentaoStatusSchema,
  assignedTo: zentaoAssigneeSchema.nullable().optional(),
  url: z.string().optional(),
  desc: z.union([z.string(), z.null()]).optional(),
  description: z.union([z.string(), z.null()]).optional(),
  lastEditedDate: z.string().optional()
});
type ZentaoTask = z.infer<typeof zentaoTaskSchema>;

const pagerNumberSchema = z.union([z.number(), z.string()]);

const zentaoResponseSchema = z.object({
  tasks: z.array(z.unknown()),
  pager: z.object({
    total: pagerNumberSchema.optional(),
    page: pagerNumberSchema.optional(),
    limit: pagerNumberSchema.optional(),
    pageCount: pagerNumberSchema.optional()
  })
});
type ZentaoPager = z.infer<typeof zentaoResponseSchema>['pager'];

function parseConfig(config: Record<string, unknown>): ZentaoConfig {
  const parsed = zentaoConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new PluginError('unknown', `Invalid zentao plugin config: ${formatZodError(parsed.error)}`);
  }
  return parsed.data;
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch (err) {
    throw new PluginError('unknown', `Invalid zentao baseUrl "${raw}"`, { cause: err });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PluginError('unknown', `Invalid zentao baseUrl scheme "${url.protocol}"`);
  }
  return trimmed;
}

function parsePageCursor(cursor: string | undefined): number {
  if (cursor === undefined || cursor.trim() === '') return 1;
  const trimmed = cursor.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    throw new PluginError('unknown', `Invalid zentao page cursor "${cursor}"`);
  }
  return Number(trimmed);
}

function parseSinceMs(since: string | undefined): number | undefined {
  if (since === undefined) return undefined;
  const ms = Date.parse(since);
  if (Number.isNaN(ms)) {
    throw new PluginError('unknown', `Invalid since timestamp "${since}"`);
  }
  return ms;
}

function parsePagerInt(value: number | string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const num = typeof value === 'number' ? value : Number(value.trim());
  if (!Number.isFinite(num) || num < 0) return undefined;
  return Math.floor(num);
}

const LOCAL_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ZONED_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * Parse a ZenTao date string into an ISO-8601 UTC timestamp.
 *
 * Assumption: ZenTao `lastEditedDate` values without a timezone (e.g.
 * "2026-12-20 10:30:00") are wall-clock times in +08:00 (Asia/Shanghai) and
 * are converted accordingly. Zoned ISO strings are parsed as-is.
 * Returns `undefined` for missing/unparseable values (caller maps to schema_mismatch).
 */
export function parseZentaoDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  let iso: string;
  const local = LOCAL_DATE_TIME_RE.exec(trimmed);
  if (local) {
    iso = `${local[1] ?? ''}-${local[2] ?? ''}-${local[3] ?? ''}T${local[4] ?? ''}:${local[5] ?? ''}:${local[6] ?? ''}${ZENTAO_TZ_OFFSET}`;
  } else if (DATE_ONLY_RE.test(trimmed) || ZONED_ISO_RE.test(trimmed)) {
    iso = trimmed;
  } else {
    return undefined;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

function rawStatusText(status: ZentaoTask['status']): string {
  if (typeof status === 'string') return status;
  return status.code ?? status.name ?? '';
}

const CLOSED_STATUSES = new Set([
  'closed',
  'done',
  'cancel',
  'cancelled',
  'canceled',
  'rejected',
  '已完成',
  '已关闭',
  '已取消',
  '关闭'
]);

const OPEN_STATUSES = new Set([
  'open',
  'wait',
  'doing',
  'pause',
  'paused',
  'active',
  'unstarted',
  '进行中',
  '未开始',
  '待处理',
  '待办',
  '未完成'
]);

export function mapZentaoStatus(status: ZentaoTask['status']): InboxItemStatus {
  const text = rawStatusText(status).trim().toLowerCase();
  if (text === '') return 'unknown';
  if (CLOSED_STATUSES.has(text)) return 'closed';
  if (OPEN_STATUSES.has(text)) return 'open';
  return 'unknown';
}

function normalizeTask(task: ZentaoTask, index: number): InboxItem {
  const id = String(task.id).trim();
  if (id === '') {
    throw new PluginError('schema_mismatch', `ZenTao task[${index}] has an empty id`);
  }
  const updatedAt = parseZentaoDate(task.lastEditedDate);
  if (updatedAt === undefined) {
    throw new PluginError(
      'schema_mismatch',
      `ZenTao task ${id} has a missing or unparseable lastEditedDate`
    );
  }
  const realname = task.assignedTo?.realname?.trim() ?? '';
  const account = task.assignedTo?.account?.trim() ?? '';
  const assignee = realname !== '' ? realname : account !== '' ? account : undefined;
  const statusText = rawStatusText(task.status).trim();
  const status = mapZentaoStatus(task.status);
  const fingerprint = fingerprintOf([id, task.name, statusText, status, assignee ?? null, updatedAt]);
  const item: InboxItem = {
    sourceId: PLUGIN_ID,
    externalId: `zentao:${id}`,
    fingerprint,
    title: task.name,
    status,
    updatedAt,
    raw: task
  };
  if (assignee !== undefined) item.assignee = assignee;
  if (task.url !== undefined && task.url !== '') item.url = task.url;
  const description = task.desc ?? task.description;
  if (typeof description === 'string' && description.trim() !== '') item.description = description;
  return item;
}

function computeHasMore(page: number, limit: number, pager: ZentaoPager, returnedCount: number): boolean {
  const pageCount = parsePagerInt(pager.pageCount);
  if (pageCount !== undefined) return page < pageCount;
  const total = parsePagerInt(pager.total);
  if (total !== undefined) {
    const effectiveLimit = parsePagerInt(pager.limit) ?? limit;
    return page * effectiveLimit < total;
  }
  return returnedCount >= limit;
}

export async function pull(ctx: PluginContext, options: PullOptions): Promise<PullResult> {
  const config = parseConfig(ctx.config);
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const limit = Math.max(1, Math.min(100, Math.trunc(options.pageSize ?? config.pageSize ?? DEFAULT_PAGE_SIZE)));
  const page = parsePageCursor(options.cursor);
  const sinceMs = options.mode === 'incremental' ? parseSinceMs(options.since) : undefined;

  const url = `${baseUrl}/api.php/v1/my-tasks?page=${page}&limit=${limit}`;
  const response = await ctx.fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Token: config.token
    },
    signal: ctx.signal
  });
  if (response.status === 401) {
    throw new PluginError('auth_expired', 'ZenTao rejected the API token (HTTP 401)', { status: 401 });
  }
  if (!response.ok) {
    throw httpResponseError(response, 'ZenTao my-tasks');
  }

  const payload = await readJsonBody(response, 'ZenTao my-tasks');
  const envelope = zentaoResponseSchema.safeParse(payload);
  if (!envelope.success) {
    throw new PluginError('schema_mismatch', `ZenTao my-tasks response shape mismatch: ${formatZodError(envelope.error)}`, {
      status: response.status
    });
  }

  const items: InboxItem[] = [];
  for (let index = 0; index < envelope.data.tasks.length; index += 1) {
    const rawTask = envelope.data.tasks[index];
    const parsedTask = zentaoTaskSchema.safeParse(rawTask);
    if (!parsedTask.success) {
      throw new PluginError('schema_mismatch', `ZenTao task[${index}] shape mismatch: ${formatZodError(parsedTask.error)}`, {
        status: response.status
      });
    }
    const item = normalizeTask(parsedTask.data, index);
    if (sinceMs !== undefined && Date.parse(item.updatedAt) <= sinceMs) continue;
    items.push(item);
  }

  const hasMore = computeHasMore(page, limit, envelope.data.pager, envelope.data.tasks.length);
  const nextCursor = hasMore ? String(page + 1) : undefined;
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
