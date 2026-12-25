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
  type PluginContext,
  type PullOptions,
  type PullResult,
  type TestConnectionResult
} from '@cotast/plugin-sdk';

export const PLUGIN_ID = 'github-issues' as const;

const DEFAULT_BASE_URL = 'https://api.github.com';
const DEFAULT_PER_PAGE = 30;
const USER_AGENT = 'cotast-github-issues-plugin';

export const manifest: DataSourceManifest = {
  id: PLUGIN_ID,
  name: 'GitHub Issues',
  version: '0.1.0',
  apiVersion: 1,
  entry: 'dist/index.js',
  description: 'GitHub 仓库 Issues 只读数据源（M4：契约适配层，支持 ETag 增量条件请求，默认排除 Pull Request）',
  readOnly: true,
  poll: { minIntervalSec: 300, defaultIntervalSec: 900 },
  permissions: { network: ['$config.baseUrl', DEFAULT_BASE_URL], secrets: ['token'] },
  capabilities: {
    incremental: true,
    pagination: 'link',
    auth: 'pat'
  },
  configSchema: {
    type: 'object',
    required: ['token', 'owner', 'repo'],
    properties: {
      baseUrl: { type: 'string', title: 'API 地址', format: 'uri', placeholder: DEFAULT_BASE_URL },
      token: { type: 'string', title: 'Personal Access Token', secret: true },
      owner: { type: 'string', title: '仓库 Owner', placeholder: 'octocat' },
      repo: { type: 'string', title: '仓库名称', placeholder: 'hello-world' },
      includePullRequests: { type: 'boolean', title: '包含 Pull Request', default: false },
      perPage: { type: 'number', title: '每页数量', placeholder: '30' }
    }
  }
};

const githubConfigSchema = z.object({
  baseUrl: z.string().min(1).optional(),
  token: z.string().min(1),
  owner: z.string().min(1),
  repo: z.string().min(1),
  includePullRequests: z.union([z.boolean(), z.string()]).optional(),
  perPage: z.coerce.number().int().min(1).max(100).optional()
});

type GithubConfig = z.infer<typeof githubConfigSchema>;

const githubIssueSchema = z.object({
  id: z.number().int(),
  number: z.number().int(),
  title: z.string(),
  state: z.string(),
  html_url: z.string(),
  updated_at: z.iso.datetime({ offset: true }),
  assignee: z.object({ login: z.string().optional() }).nullable().optional(),
  labels: z.array(z.object({ name: z.string().optional() })).optional(),
  pull_request: z.unknown().optional()
});
type GithubIssue = z.infer<typeof githubIssueSchema>;

function parseConfig(config: Record<string, unknown>): GithubConfig {
  const parsed = githubConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new PluginError('unknown', `Invalid github-issues plugin config: ${formatZodError(parsed.error)}`);
  }
  return parsed.data;
}

function normalizeBaseUrl(raw: string | undefined): string {
  const trimmed = (raw ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch (err) {
    throw new PluginError('unknown', `Invalid github-issues baseUrl "${raw ?? ''}"`, { cause: err });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PluginError('unknown', `Invalid github-issues baseUrl scheme "${url.protocol}"`);
  }
  return trimmed;
}

function parseIncludePullRequests(value: boolean | string | undefined): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  }
  return false;
}

function buildInitialUrl(baseUrl: string, config: GithubConfig, perPage: number, options: PullOptions): string {
  const params = ['state=open', `per_page=${perPage}`];
  if (options.mode === 'incremental' && options.since !== undefined && options.since !== '') {
    params.push(`since=${encodeURIComponent(options.since)}`);
  }
  return `${baseUrl}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/issues?${params.join('&')}`;
}

function resolveStartUrl(baseUrl: string, config: GithubConfig, perPage: number, options: PullOptions): string {
  if (options.cursor !== undefined && options.cursor.trim() !== '') {
    let url: URL;
    try {
      url = new URL(options.cursor.trim(), `${baseUrl}/`);
    } catch (err) {
      throw new PluginError('unknown', `Invalid github-issues cursor URL "${options.cursor}"`, { cause: err });
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new PluginError('unknown', `Invalid github-issues cursor URL scheme "${url.protocol}"`);
    }
    return url.href;
  }
  return buildInitialUrl(baseUrl, config, perPage, options);
}

/** Extract the `rel="next"` target from a GitHub `Link` header, resolved against the request URL. */
export function parseNextLink(header: string | null, requestUrl: string): string | undefined {
  if (header === null || header.trim() === '') return undefined;
  const linkPattern = /<([^>]*)>([^,]*)/g;
  let match = linkPattern.exec(header);
  while (match !== null) {
    const target = (match[1] ?? '').trim();
    const params = match[2] ?? '';
    const relMatch = /;\s*rel\s*=\s*(?:"([^"]*)"|([^;,\s]+))/i.exec(params);
    const relValue = relMatch ? relMatch[1] ?? relMatch[2] ?? '' : '';
    const rels = relValue.toLowerCase().split(/\s+/).filter((rel) => rel !== '');
    if (rels.includes('next') && target !== '') {
      try {
        return new URL(target, requestUrl).href;
      } catch (err) {
        throw new PluginError('schema_mismatch', `GitHub Link header has an invalid next URL "${target}"`, { cause: err });
      }
    }
    match = linkPattern.exec(header);
  }
  return undefined;
}

function rateLimitedError(response: Response, context: string): PluginError {
  const nowMs = Date.now();
  const retryAfterMs = retryAfterMsFromHeaders(response.headers, nowMs) ?? rateLimitResetDelayMs(response.headers, nowMs);
  return new PluginError('rate_limited', `${context}: GitHub rate limit reached (HTTP ${response.status})`, {
    status: response.status,
    retryAfterMs
  });
}

function errorForResponse(response: Response, context: string): PluginError {
  const status = response.status;
  if (status === 429) return rateLimitedError(response, context);
  if (status === 403) {
    const remaining = response.headers.get('x-ratelimit-remaining');
    if (remaining === '0' || response.headers.get('retry-after') !== null) {
      return rateLimitedError(response, context);
    }
    return new PluginError('auth_expired', `${context}: GitHub forbidden (HTTP 403)`, { status });
  }
  return httpResponseError(response, context);
}

function normalizeIssue(issue: GithubIssue, includePullRequests: boolean, raw: unknown): InboxItem | undefined {
  const isPullRequest = issue.pull_request !== undefined && issue.pull_request !== null;
  if (isPullRequest && !includePullRequests) return undefined;
  const updatedMs = Date.parse(issue.updated_at);
  if (Number.isNaN(updatedMs)) {
    throw new PluginError('schema_mismatch', `GitHub issue ${issue.number} has an invalid updated_at "${issue.updated_at}"`);
  }
  const updatedAt = new Date(updatedMs).toISOString();
  const status = issue.state === 'open' ? 'open' : 'closed';
  const assignee = issue.assignee?.login !== undefined && issue.assignee.login !== '' ? issue.assignee.login : undefined;
  const fingerprint = fingerprintOf([issue.number, issue.state, updatedAt, issue.title]);

  const item: InboxItem = {
    sourceId: PLUGIN_ID,
    externalId: `github:${issue.id}`,
    fingerprint,
    title: issue.title,
    status,
    url: issue.html_url,
    updatedAt,
    raw
  };
  if (assignee !== undefined) item.assignee = assignee;
  return item;
}

export async function pull(ctx: PluginContext, options: PullOptions): Promise<PullResult> {
  const config = parseConfig(ctx.config);
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const perPage = Math.max(1, Math.min(100, Math.trunc(options.pageSize ?? config.perPage ?? DEFAULT_PER_PAGE)));
  const includePullRequests = parseIncludePullRequests(config.includePullRequests);
  const requestUrl = resolveStartUrl(baseUrl, config, perPage, options);

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${config.token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': USER_AGENT
  };
  if (options.etag !== undefined && options.etag.trim() !== '') {
    headers['If-None-Match'] = options.etag.trim();
  }
  const response = await ctx.fetch(requestUrl, {
    method: 'GET',
    headers,
    signal: ctx.signal
  });

  if (response.status === 304) {
    // Not modified (conditional request): no changes to report.
    await response.body?.cancel().catch(() => undefined);
    const etag = response.headers.get('etag') ?? options.etag;
    const notModified: PullResult = { items: [], hasMore: false };
    if (etag !== undefined && etag.trim() !== '') notModified.etag = etag;
    return notModified;
  }
  if (!response.ok) {
    throw errorForResponse(response, 'GitHub issues');
  }

  const payload = await readJsonBody(response, 'GitHub issues');
  if (!Array.isArray(payload)) {
    throw new PluginError('schema_mismatch', 'GitHub issues response is not an array', { status: response.status });
  }

  const items: InboxItem[] = [];
  for (let index = 0; index < payload.length; index += 1) {
    const parsed = githubIssueSchema.safeParse(payload[index]);
    if (!parsed.success) {
      throw new PluginError('schema_mismatch', `GitHub issue[${index}] shape mismatch: ${formatZodError(parsed.error)}`, {
        status: response.status
      });
    }
    const item = normalizeIssue(parsed.data, includePullRequests, payload[index]);
    if (item !== undefined) items.push(item);
  }

  const nextUrl = parseNextLink(response.headers.get('link'), requestUrl);
  const result: PullResult = { items, hasMore: nextUrl !== undefined };
  if (nextUrl !== undefined) result.nextCursor = nextUrl;
  const etag = response.headers.get('etag');
  if (etag !== null && etag.trim() !== '') result.etag = etag;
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
