import { z } from 'zod';
import {
  PluginError,
  fingerprintOf,
  formatZodError,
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
} from '@cotask/plugin-sdk';

export const PLUGIN_ID = 'zentao' as const;

const DEFAULT_PAGE_SIZE = 20;
/** ZenTao stores local wall-clock times and the first deployment target is China Standard Time. */
const ZENTAO_TZ_OFFSET = '+08:00';
/** Inbox only syncs unstarted and in-progress tasks; ZenTao accepts comma-separated status codes. */
const SYNC_STATUS_QUERY = 'wait,doing';
const SYNC_STATUSES = new Set(['wait', 'doing', '未开始', '进行中']);

export const manifest: DataSourceManifest = {
  id: PLUGIN_ID,
  name: '禅道',
  version: '0.3.3',
  apiVersion: 1,
  entry: 'dist/index.js',
  description: '禅道 REST API v1 只读任务数据源（仅拉取未开始和进行中的任务，默认我负责的任务或按执行 ID 列表读取，仅 GET）',
  readOnly: true,
  poll: { minIntervalSec: 300, defaultIntervalSec: 900 },
  permissions: { network: ['$config.baseUrl'], secrets: ['password', 'token'] },
  capabilities: {
    incremental: true,
    pagination: 'page',
    auth: 'token'
  },
  configSchema: {
    type: 'object',
    required: ['baseUrl'],
    properties: {
      baseUrl: {
        type: 'string',
        title: '禅道 API 地址',
        format: 'uri',
        placeholder: 'https://zentao.example.com/zentao/api.php/v1'
      },
      authMode: {
        type: 'string',
        title: '认证方式',
        description: 'password 为账号密码登录（默认），token 为 API Token',
        default: 'password'
      },
      account: {
        type: 'string',
        title: '禅道账号',
        description: '账号密码登录时填写，用于默认拉取当前账号负责的任务',
        placeholder: 'zhangsan'
      },
      password: {
        type: 'string',
        title: '禅道密码',
        description: '加密保存，仅用于登录换取 Token',
        secret: true
      },
      autoRefreshToken: {
        type: 'boolean',
        title: '自动刷新 Token',
        description: 'Token 失效时使用保存的账号密码自动重新登录',
        default: true
      },
      token: {
        type: 'string',
        title: 'API Token',
        description: '可选；Token 认证方式下必填，账号密码方式下由系统自动获取并加密保存',
        secret: true
      },
      executionId: {
        type: 'string',
        title: '执行 ID',
        description: '可选；多个执行 ID 用逗号分隔；留空拉取当前账号负责的任务；仅同步未开始（wait）和进行中（doing）的任务',
        placeholder: '1, 2'
      },
      pageSize: { type: 'number', title: '每页数量', placeholder: '20' }
    }
  }
};

const executionIdSchema = z.string().trim().optional();

const zentaoConfigSchema = z.object({
  baseUrl: z.string().min(1),
  token: z.string().min(1),
  account: z.string().trim().min(1).optional(),
  executionId: executionIdSchema,
  pageSize: z.coerce.number().int().min(1).max(100).optional()
});

type ZentaoConfig = z.infer<typeof zentaoConfigSchema>;

function parseExecutionIds(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const ids = raw
    .split(/[,，]/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
  for (const id of ids) {
    if (!/^\d+$/.test(id)) {
      throw new PluginError('unknown', '执行 ID 必须为纯数字，多个执行 ID 请用逗号分隔');
    }
  }
  return Array.from(new Set(ids));
}

const zentaoStatusSchema = z.union([
  z.string(),
  z.object({ code: z.string().optional(), name: z.string().optional() }),
  z.null()
]);

const zentaoAssigneeSchema = z
  .object({
    account: z.string().nullable().optional(),
    realname: z.string().nullable().optional()
  })
  .passthrough();

const zentaoTaskSchema = z
  .object({
    id: z.union([z.number().int(), z.string()]),
    name: z.string(),
    status: zentaoStatusSchema.optional(),
    assignedTo: zentaoAssigneeSchema.nullable().optional(),
    assignedToRealName: z.string().nullable().optional(),
    desc: z.union([z.string(), z.null()]).optional(),
    lastEditedDate: z.string().nullable().optional(),
    openedDate: z.unknown().optional(),
    assignedDate: z.unknown().optional(),
    startedDate: z.unknown().optional()
  })
  .passthrough();
type ZentaoTask = z.infer<typeof zentaoTaskSchema>;

const pagerNumberSchema = z.union([z.number(), z.string()]);

const zentaoResponseSchema = z.object({
  tasks: z.array(z.unknown()),
  page: pagerNumberSchema.optional(),
  total: pagerNumberSchema.optional(),
  limit: pagerNumberSchema.optional()
});

const zentaoUserSchema = z
  .object({
    profile: z
      .object({
        account: z.string()
      })
      .passthrough()
  })
  .passthrough();

type TaskScope = { kind: 'my' } | { kind: 'execution'; executionId: string };

interface ParsedZentaoConfig extends ZentaoConfig {
  apiBase: string;
  scopes: TaskScope[];
}

function parseConfig(config: Record<string, unknown>): ParsedZentaoConfig {
  const parsed = zentaoConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new PluginError('unknown', `Invalid zentao plugin config: ${formatZodError(parsed.error)}`);
  }
  const executionIds = parseExecutionIds(parsed.data.executionId);
  const scopes: TaskScope[] =
    executionIds.length === 0
      ? [{ kind: 'my' }]
      : executionIds.map((executionId) => ({ kind: 'execution' as const, executionId }));
  return {
    ...parsed.data,
    apiBase: normalizeZentaoApiBaseUrl(parsed.data.baseUrl),
    scopes
  };
}

/**
 * Normalize user-supplied ZenTao address to `{siteRoot}/api.php/v1`.
 * Accepts `http://host/zentao/api.php/v1`, `http://host/zentao`, `http://host`
 * and keeps any sub-path. Credentials/query/hash are rejected.
 */
export function normalizeZentaoApiBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch (err) {
    throw new PluginError('unknown', `Invalid zentao baseUrl "${raw}"`, { cause: err });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PluginError('unknown', `Invalid zentao baseUrl scheme "${url.protocol}"`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new PluginError('unknown', 'ZenTao baseUrl must not contain credentials');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new PluginError('unknown', 'ZenTao baseUrl must not contain query or hash');
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  let siteRoot: string;
  if (pathname.endsWith('/api.php/v1')) {
    siteRoot = pathname.slice(0, -'/api.php/v1'.length);
  } else if (pathname.endsWith('/api.php')) {
    siteRoot = pathname.slice(0, -'/api.php'.length);
  } else {
    siteRoot = pathname;
  }
  siteRoot = siteRoot.replace(/\/+$/, '');
  return `${url.origin}${siteRoot}/api.php/v1`;
}

interface ZentaoPageCursor {
  scopeIndex: number;
  page: number;
}

function parsePageCursor(cursor: string | undefined, scopeCount: number): ZentaoPageCursor {
  if (cursor === undefined || cursor.trim() === '') return { scopeIndex: 0, page: 1 };
  const trimmed = cursor.trim();
  if (/^[1-9]\d*$/.test(trimmed)) {
    return { scopeIndex: 0, page: Number(trimmed) };
  }
  const match = /^i:(\d+):([1-9]\d*)$/.exec(trimmed);
  if (!match) {
    throw new PluginError('unknown', `Invalid zentao page cursor "${cursor}"`);
  }
  const scopeIndex = Number(match[1]);
  const page = Number(match[2]);
  if (!Number.isSafeInteger(scopeIndex) || scopeIndex < 0 || scopeIndex >= scopeCount) {
    throw new PluginError('unknown', `Invalid zentao page cursor "${cursor}"`);
  }
  return { scopeIndex, page };
}

function encodePageCursor(scopeIndex: number, page: number, scopeCount: number): string {
  return scopeCount > 1 ? `i:${scopeIndex}:${page}` : String(page);
}

function scopeTasksUrl(
  apiBase: string,
  scope: TaskScope,
  account: string | undefined,
  page: number,
  limit: number
): string {
  if (scope.kind === 'my') {
    if (account === undefined || account === '') {
      throw new PluginError('unknown', 'ZenTao 我的任务查询缺少账号');
    }
    return `${apiBase}/tasks?search=1&assignedTo=${encodeURIComponent(account)}&status=${SYNC_STATUS_QUERY}&page=${page}&limit=${limit}`;
  }
  return `${apiBase}/executions/${encodeURIComponent(scope.executionId)}/tasks?status=${SYNC_STATUS_QUERY}&page=${page}&limit=${limit}`;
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
 * Naive wall-clock values are interpreted as +08:00 (Asia/Shanghai); zoned ISO
 * values are parsed as-is. Returns undefined when unparseable.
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
  if (status && typeof status === 'object') return status.code ?? status.name ?? '';
  return '';
}

function isSyncedTaskStatus(status: ZentaoTask['status']): boolean {
  return SYNC_STATUSES.has(rawStatusText(status).trim().toLowerCase());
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

function resolveAssignee(task: ZentaoTask): string | undefined {
  const realName = task.assignedToRealName?.trim() ?? '';
  if (realName !== '') return realName;
  const directoryName = task.assignedTo?.realname?.trim() ?? '';
  if (directoryName !== '') return directoryName;
  const account = task.assignedTo?.account?.trim() ?? '';
  return account !== '' ? account : undefined;
}

function resolveTaskUpdatedAt(task: ZentaoTask): string | undefined {
  const lastEdited = task.lastEditedDate;
  if (typeof lastEdited === 'string' && lastEdited.trim() !== '') {
    return parseZentaoDate(lastEdited);
  }
  // ZenTao returns lastEditedDate: null for tasks never edited after creation.
  for (const candidate of [task.openedDate, task.assignedDate, task.startedDate]) {
    if (typeof candidate !== 'string' || candidate.trim() === '') continue;
    const parsed = parseZentaoDate(candidate);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function normalizeTask(task: ZentaoTask, index: number): InboxItem {
  const id = String(task.id).trim();
  if (id === '') {
    throw new PluginError('schema_mismatch', `ZenTao task[${index}] has an empty id`);
  }
  const updatedAt = resolveTaskUpdatedAt(task);
  if (updatedAt === undefined) {
    throw new PluginError(
      'schema_mismatch',
      `ZenTao task ${id} has a missing or unparseable lastEditedDate`
    );
  }
  const assignee = resolveAssignee(task);
  const statusText = rawStatusText(task.status).trim();
  const status = mapZentaoStatus(task.status);
  const fingerprint = fingerprintOf([id, task.name, statusText, status, assignee ?? null, updatedAt]);
  const item: InboxItem = {
    sourceId: PLUGIN_ID,
    externalId: `zentao:task:${id}`,
    fingerprint,
    title: task.name,
    status,
    updatedAt,
    raw: { ...task, itemType: 'task' }
  };
  if (assignee !== undefined) item.assignee = assignee;
  if (typeof task.desc === 'string' && task.desc.trim() !== '') item.description = task.desc;
  return item;
}

function parseRetryAfterMs(response: Response): number | undefined {
  const raw = response.headers.get('retry-after');
  if (raw === null) return undefined;
  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.floor(seconds * 1000);
}

async function getZentaoJson(
  ctx: PluginContext,
  url: string,
  token: string,
  label: string
): Promise<{ response: Response; payload: unknown }> {
  const response = await ctx.fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Token: token
    },
    signal: ctx.signal
  });
  if (response.status === 401) {
    throw new PluginError('auth_expired', 'ZenTao 拒绝了 API Token（HTTP 401），请重新登录或更新 Token', {
      status: 401
    });
  }
  if (response.status === 403) {
    throw new PluginError('auth_expired', 'ZenTao 拒绝访问（HTTP 403）：请确认 Token 有效且当前账号有任务或执行查看权限', {
      status: 403
    });
  }
  if (response.status === 429) {
    const retryAfterMs = parseRetryAfterMs(response);
    throw new PluginError('rate_limited', 'ZenTao 触发限流（HTTP 429）', {
      status: 429,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {})
    });
  }
  if (!response.ok) {
    throw new PluginError('unknown', `ZenTao 请求失败（HTTP ${response.status}）`, { status: response.status });
  }
  const payload = await readJsonBody(response, `ZenTao ${label}`);
  return { response, payload };
}

async function resolveCurrentAccount(config: ParsedZentaoConfig, ctx: PluginContext): Promise<string> {
  if (config.account !== undefined && config.account !== '') return config.account;
  const { response, payload } = await getZentaoJson(ctx, `${config.apiBase}/user`, config.token, '当前用户');
  const parsed = zentaoUserSchema.safeParse(payload);
  if (!parsed.success) {
    throw new PluginError(
      'schema_mismatch',
      `ZenTao 当前用户 response shape mismatch: ${formatZodError(parsed.error)}`,
      { status: response.status }
    );
  }
  const account = parsed.data.profile.account.trim();
  if (account === '') {
    throw new PluginError('schema_mismatch', 'ZenTao 当前用户响应缺少账号', { status: response.status });
  }
  return account;
}

export async function pull(ctx: PluginContext, options: PullOptions): Promise<PullResult> {
  const config = parseConfig(ctx.config);
  const limit = Math.max(1, Math.min(100, Math.trunc(options.pageSize ?? config.pageSize ?? DEFAULT_PAGE_SIZE)));
  const cursor = parsePageCursor(options.cursor, config.scopes.length);
  const scope = config.scopes[cursor.scopeIndex];
  if (!scope) {
    throw new PluginError('unknown', 'Invalid zentao task scope');
  }
  const sinceMs = options.mode === 'incremental' ? parseSinceMs(options.since) : undefined;
  const endpointLabel = scope.kind === 'my' ? '我的任务' : '执行任务';

  const account = scope.kind === 'my' ? await resolveCurrentAccount(config, ctx) : undefined;
  const url = scopeTasksUrl(config.apiBase, scope, account, cursor.page, limit);
  const { response, payload } = await getZentaoJson(ctx, url, config.token, endpointLabel);
  const envelope = zentaoResponseSchema.safeParse(payload);
  if (!envelope.success) {
    throw new PluginError(
      'schema_mismatch',
      `ZenTao ${endpointLabel} response shape mismatch: ${formatZodError(envelope.error)}`,
      { status: response.status }
    );
  }

  const items: InboxItem[] = [];
  for (let index = 0; index < envelope.data.tasks.length; index += 1) {
    const rawTask = envelope.data.tasks[index];
    const parsedTask = zentaoTaskSchema.safeParse(rawTask);
    if (!parsedTask.success) {
      throw new PluginError(
        'schema_mismatch',
        `ZenTao task[${index}] shape mismatch: ${formatZodError(parsedTask.error)}`,
        { status: response.status }
      );
    }
    const item = normalizeTask(parsedTask.data, index);
    // Inbox only syncs unstarted and in-progress tasks; other statuses stay in ZenTao and are skipped.
    if (!isSyncedTaskStatus(parsedTask.data.status)) continue;
    if (sinceMs !== undefined && Date.parse(item.updatedAt) <= sinceMs) continue;
    items.push(item);
  }

  const responseLimit = parsePagerInt(envelope.data.limit);
  const effectiveLimit = responseLimit !== undefined && responseLimit > 0 ? responseLimit : limit;
  const total = parsePagerInt(envelope.data.total);
  const moreInScope =
    total !== undefined ? cursor.page * effectiveLimit < total : envelope.data.tasks.length >= effectiveLimit;
  const hasNextScope = cursor.scopeIndex < config.scopes.length - 1;
  let hasMore = false;
  let nextCursor: string | undefined;
  if (moreInScope) {
    hasMore = true;
    nextCursor = encodePageCursor(cursor.scopeIndex, cursor.page + 1, config.scopes.length);
  } else if (hasNextScope) {
    hasMore = true;
    nextCursor = encodePageCursor(cursor.scopeIndex + 1, 1, config.scopes.length);
  }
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
