import {
  AppError,
  sourceDtoSchema,
  sourceErrorSchema,
  type InboxFieldMapping,
  type InboxItemDto,
  type SourceDto,
  type SourceSyncMode,
  type SourceSyncOutput,
  type SourceUpsertInput,
  type WorkspaceChangeScope
} from '@cotask/core';
import {
  nextBackoffMs,
  toInboxError,
  validateDataSourceManifest,
  type DataSourceManifest,
  type InboxErrorCode,
  type InboxItem as SdkInboxItem
} from '@cotask/plugin-sdk';
import { manifest as githubManifest } from '@cotask/plugin-github-issues';
import { manifest as zentaoManifest } from '@cotask/plugin-zentao';
import { requireDb } from '../../db/database';
import type { AppDatabase } from '../../db/database';
import {
  createSourceRecord,
  deleteSourceRecord,
  findInboxItemByExternal,
  getInboxItemWithSource,
  getSourceRecord,
  insertInboxItemRecord,
  listInboxItemsWithSource,
  listSourceRecords,
  updateInboxItemRecord,
  updateInboxItemsFromMapping,
  updateSourceRecord,
  type InboxItemRecord,
  type InboxItemWithSource,
  type SourceRecord
} from '../../db/repos/inbox';
import { applyFieldMapping } from './field-mapping';
import { PluginHostError, sanitizePluginMessage, type PluginHostService } from '../plugin-host-service';
import { sourceSecretRef, type SecretStore } from './secret-store';
import { requestZentaoToken } from './zentao-auth';

export const BUILTIN_SOURCE_IDS = {
  zentao: 'zentao',
  github: 'github'
} as const;

interface BuiltinSourceDefinition {
  id: string;
  pluginId: string;
  manifest: DataSourceManifest;
  name: string;
  defaultFieldMapping: InboxFieldMapping;
}

const BUILTIN_SOURCES: BuiltinSourceDefinition[] = [
  {
    id: BUILTIN_SOURCE_IDS.zentao,
    pluginId: 'zentao',
    manifest: validateDataSourceManifest(zentaoManifest),
    name: '禅道',
    defaultFieldMapping: {}
  },
  {
    id: BUILTIN_SOURCE_IDS.github,
    pluginId: 'github-issues',
    manifest: validateDataSourceManifest(githubManifest),
    name: 'GitHub Issues',
    defaultFieldMapping: { labels: 'labels', body: 'body' }
  }
];

const DEFAULT_MANIFEST_BY_PLUGIN = new Map(BUILTIN_SOURCES.map((entry) => [entry.pluginId, entry]));

export function getBuiltinManifest(pluginId: string): DataSourceManifest | undefined {
  const manifest = DEFAULT_MANIFEST_BY_PLUGIN.get(pluginId)?.manifest;
  return manifest ? validateDataSourceManifest(manifest) : undefined;
}

export function getDefaultFieldMapping(pluginId: string): InboxFieldMapping {
  return { ...(DEFAULT_MANIFEST_BY_PLUGIN.get(pluginId)?.defaultFieldMapping ?? {}) };
}

export const AUTO_PAUSE_THRESHOLD = 5;
const SCHEDULER_INTERVAL_MS = 30_000;

export function ensureDefaultSources(appDb: AppDatabase, workspaceId: string, now: Date = new Date()): void {
  if (appDb.status !== 'ready') return;
  const existing = listSourceRecords(appDb, workspaceId);
  for (const row of existing) {
    if (row.pluginId === 'feishu-bitable') deleteSourceRecord(appDb, row.id);
  }
  const seededPlugins = new Set(existing.filter((row) => row.pluginId !== 'feishu-bitable').map((row) => row.pluginId));
  BUILTIN_SOURCES.forEach((definition, index) => {
    if (seededPlugins.has(definition.pluginId)) return;
    const desiredId = getSourceRecord(appDb, definition.id)
      ? `${definition.id}_${workspaceId.slice(-8)}`
      : definition.id;
    createSourceRecord(
      appDb,
      {
        id: desiredId,
        workspaceId,
        pluginId: definition.pluginId,
        name: definition.name,
        config: {},
        pollInterval: definition.manifest.poll.defaultIntervalSec,
        fieldMapping: { ...definition.defaultFieldMapping }
      },
      new Date(now.getTime() + index * 1000)
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseFieldMapping(raw: Record<string, unknown> | null | undefined, pluginId: string): InboxFieldMapping {
  if (pluginId === 'zentao') return {};
  if (!raw) return getDefaultFieldMapping(pluginId);
  const out: InboxFieldMapping = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && value.trim() !== '') {
      out[key as keyof InboxFieldMapping] = value.trim();
    }
  }
  return out;
}

export function cleanFieldMapping(mapping: InboxFieldMapping): InboxFieldMapping {
  const out: InboxFieldMapping = {};
  for (const [key, value] of Object.entries(mapping)) {
    if (typeof value === 'string' && value.trim() !== '') {
      out[key as keyof InboxFieldMapping] = value.trim();
    }
  }
  return out;
}

function normalizeScalar(manifest: DataSourceManifest, key: string, value: unknown): unknown {
  const property = manifest.configSchema.properties[key];
  if (!property || value === undefined || value === null) return undefined;
  if (value === '') return undefined;
  if (property.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const lowered = value.trim().toLowerCase();
      if (lowered === 'true' || lowered === '1') return true;
      if (lowered === 'false' || lowered === '0') return false;
    }
    return undefined;
  }
  if (property.type === 'number') {
    const num = typeof value === 'number' ? value : Number(String(value).trim());
    return Number.isFinite(num) ? num : undefined;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    const text = String(value).trim();
    if (text === '') return undefined;
    if (property.format === 'uri') {
      try {
        const url = new URL(text);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
      } catch {
        return undefined;
      }
    }
    return text;
  }
  return undefined;
}

function sourceTypeFor(pluginId: string, raw: unknown): string {
  if (pluginId === 'github-issues') {
    return isRecord(raw) && raw.pull_request !== undefined && raw.pull_request !== null ? 'pr' : 'issue';
  }
  if (pluginId === 'zentao') {
    if (isRecord(raw) && typeof raw.itemType === 'string' && raw.itemType.trim() !== '') {
      return raw.itemType.trim();
    }
    return isRecord(raw) && (raw.type === 'bug' || raw.type === 'story') ? String(raw.type) : 'task';
  }
  return 'item';
}

function itemFieldsFromSdk(item: SdkInboxItem, pluginId: string, mapping: InboxFieldMapping) {
  const rawRecord = isRecord(item.raw) ? item.raw : null;
  const mapped = applyFieldMapping(rawRecord ?? item.raw, mapping);
  const assignees = mapped.assignees ?? (item.assignee ? [item.assignee] : []);
  return {
    type: sourceTypeFor(pluginId, rawRecord),
    title: mapped.title ?? item.title,
    body: mapped.body ?? item.description ?? null,
    url: mapped.url ?? item.url ?? null,
    externalStatus: mapped.externalStatus ?? item.status,
    priority: mapped.priority ?? null,
    assignees,
    labels: mapped.labels ?? [],
    raw: rawRecord,
    dueAt: mapped.dueAt ?? null
  };
}

interface CursorState {
  since?: string;
  etag?: string;
  pendingCursor?: string;
  pendingSince?: string;
}

function readCursor(record: SourceRecord): CursorState {
  const raw = record.cursorJson;
  const out: CursorState = {};
  if (isRecord(raw)) {
    if (typeof raw.since === 'string' && raw.since !== '') out.since = raw.since;
    if (typeof raw.etag === 'string' && raw.etag !== '') out.etag = raw.etag;
    if (typeof raw.pendingCursor === 'string' && raw.pendingCursor !== '') out.pendingCursor = raw.pendingCursor;
    if (typeof raw.pendingSince === 'string' && raw.pendingSince !== '') out.pendingSince = raw.pendingSince;
  }
  return out;
}

type ZentaoAuthMode = 'password' | 'token';

function resolveZentaoAuthMode(
  config: Record<string, unknown>,
  hasPassword: boolean,
  hasToken: boolean
): ZentaoAuthMode {
  if (config.authMode === 'password' || config.authMode === 'token') return config.authMode;
  const account = typeof config.account === 'string' ? config.account.trim() : '';
  if (account !== '' && hasPassword) return 'password';
  if (hasToken) return 'token';
  return 'password';
}

function zentaoAutoRefreshEnabled(config: Record<string, unknown>): boolean {
  return config.autoRefreshToken !== false;
}

interface ResolvedPluginCall {
  config: Record<string, unknown>;
  zentao?: {
    canAutoRefresh: boolean;
    tokenRefreshed: boolean;
  };
}

class RecordedSyncError extends Error {
  constructor(readonly appError: AppError) {
    super(appError.message);
  }
}

export interface InboxSourceServiceOptions {
  appDb: AppDatabase;
  workspaceId: string;
  pluginHost: PluginHostService;
  secretStore: SecretStore;
  broadcast: (scopes: WorkspaceChangeScope[]) => void;
  notify?: (input: { type: 'system'; title: string; body: string; targetRoute?: string }) => void;
  log?: (message: string) => void;
  now?: () => Date;
}

export interface InboxServiceLike {
  listSources(): Promise<{ sources: SourceDto[] }>;
  upsertSource(input: SourceUpsertInput): Promise<{ source: SourceDto }>;
  testSource(sourceId: string): Promise<{ ok: boolean; message?: string }>;
  syncSource(sourceId: string, mode?: SourceSyncMode): Promise<SourceSyncOutput>;
  pauseSource(sourceId: string): Promise<{ source: SourceDto }>;
  resumeSource(sourceId: string): Promise<{ source: SourceDto }>;
  updateFieldMapping(
    sourceId: string,
    fieldMapping: InboxFieldMapping
  ): Promise<{ source: SourceDto; remappedItems: number }>;
  listItems(input?: { sourceId?: string; includeIgnored?: boolean }): { items: InboxItemDto[] };
  ignoreItem(itemId: string): { item: InboxItemDto };
  restoreItem(itemId: string): { item: InboxItemDto };
  getItemDto(itemId: string): InboxItemDto;
  getSourceRecordForWorkspace(sourceId: string): SourceRecord;
  getItemWithSource(itemId: string): InboxItemWithSource;
  markItemConverted(itemId: string, taskId: string): { item: InboxItemDto };
  requirePluginId(sourceId: string): string;
  getSecretStore(): SecretStore;
  getAppDb(): AppDatabase;
  getWorkspaceId(): string;
  getNow(): Date;
  broadcast(scopes: WorkspaceChangeScope[]): void;
  startScheduler(): void;
  dispose(): void;
}

export class InboxSourceService implements InboxServiceLike {
  private readonly appDb: AppDatabase;
  private readonly workspaceId: string;
  private readonly pluginHost: PluginHostService;
  private readonly secretStore: SecretStore;
  private readonly broadcastScopes: (scopes: WorkspaceChangeScope[]) => void;
  private readonly notify?: InboxSourceServiceOptions['notify'];
  private readonly log: (message: string) => void;
  private readonly now: () => Date;
  private readonly inFlight = new Map<string, Promise<SourceSyncOutput>>();
  private scheduler: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(options: InboxSourceServiceOptions) {
    this.appDb = options.appDb;
    this.workspaceId = options.workspaceId;
    this.pluginHost = options.pluginHost;
    this.secretStore = options.secretStore;
    this.broadcastScopes = options.broadcast;
    this.notify = options.notify;
    this.log = options.log ?? ((message) => console.warn(`[cotask] ${message}`));
    this.now = options.now ?? (() => new Date());
  }

  getSecretStore(): SecretStore {
    return this.secretStore;
  }

  getAppDb(): AppDatabase {
    return this.appDb;
  }

  getWorkspaceId(): string {
    return this.workspaceId;
  }

  getNow(): Date {
    return this.now();
  }

  broadcast(scopes: WorkspaceChangeScope[]): void {
    this.broadcastScopes(scopes);
  }

  requirePluginId(sourceId: string): string {
    return this.getSourceRecordForWorkspace(sourceId).pluginId;
  }

  getSourceRecordForWorkspace(sourceId: string): SourceRecord {
    const record = getSourceRecord(this.appDb, sourceId);
    if (!record || record.workspaceId !== this.workspaceId) {
      throw new AppError('NOT_FOUND', '数据源不存在');
    }
    return record;
  }

  private manifestFor(pluginId: string): DataSourceManifest {
    const manifest = getBuiltinManifest(pluginId);
    if (!manifest) throw new AppError('UNSUPPORTED', `不支持的数据源插件：${pluginId}`);
    return manifest;
  }

  private async configuredSecretKeys(record: SourceRecord): Promise<string[]> {
    const refs = isRecord(record.secretRefsJson) ? record.secretRefsJson : {};
    const keys = Object.keys(refs);
    const configured: string[] = [];
    for (const key of keys) {
      const ref = refs[key];
      if (typeof ref === 'string' && (await this.secretStore.hasSecret(ref))) configured.push(key);
    }
    return configured;
  }

  private async toSourceDto(record: SourceRecord): Promise<SourceDto> {
    const manifest = getBuiltinManifest(record.pluginId);
    const secretKeys = manifest ? [...manifest.permissions.secrets] : [];
    const configured = new Set(await this.configuredSecretKeys(record));
    let lastError: SourceDto['lastError'] = null;
    if (record.lastErrorJson) {
      const parsed = sourceErrorSchema.safeParse(record.lastErrorJson);
      if (parsed.success) lastError = parsed.data;
    }
    const config: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record.configJson ?? {})) {
      if (manifest?.configSchema.properties[key]?.secret === true) continue;
      if (isRecord(record.secretRefsJson) && key in record.secretRefsJson) continue;
      config[key] = value;
    }
    const status = ['idle', 'syncing', 'synced', 'error', 'paused'].includes(record.status)
      ? (record.status as SourceDto['status'])
      : 'idle';
    return sourceDtoSchema.parse({
      id: record.id,
      workspaceId: record.workspaceId,
      pluginId: record.pluginId,
      name: record.name,
      status,
      enabled: record.enabled,
      pollIntervalSec: record.pollInterval,
      config,
      secretKeys,
      secretConfigured: secretKeys.filter((key) => configured.has(key)),
      fieldMapping: parseFieldMapping(record.fieldMappingJson, record.pluginId),
      allowLoopback: record.allowLoopback,
      allowPrivateNetwork: record.allowPrivateNetwork,
      lastSyncAt: record.lastSyncedAt,
      lastError,
      consecutiveFailures: record.failureCount,
      nextRetryAt: record.nextRetryAt,
      pausedFromError: record.pausedFromError,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    });
  }

  private zentaoPluginConfig(
    rawConfig: Record<string, unknown>,
    token: string,
    account?: string
  ): Record<string, unknown> {
    const config: Record<string, unknown> = { baseUrl: rawConfig.baseUrl, token };
    if (account !== undefined && account !== '') {
      config.account = account;
    }
    if (typeof rawConfig.executionId === 'string' && rawConfig.executionId.trim() !== '') {
      config.executionId = rawConfig.executionId.trim();
    }
    if (typeof rawConfig.pageSize === 'number') {
      config.pageSize = rawConfig.pageSize;
    }
    return config;
  }

  private async readStoredSecret(ref: string | undefined, key: string): Promise<string> {
    if (typeof ref !== 'string') {
      throw new AppError('VALIDATION_FAILED', `数据源凭据未配置：${key}`);
    }
    const value = await this.secretStore.getSecret(ref);
    if (value === null || value === '') {
      throw new AppError('VALIDATION_FAILED', `数据源凭据无法解密：${key}`);
    }
    return value;
  }

  private async loginAndStoreZentaoToken(
    record: SourceRecord,
    baseUrl: string,
    account: string,
    password: string
  ): Promise<string> {
    let token: string;
    try {
      token = await requestZentaoToken({
        baseUrl,
        allowLoopback: record.allowLoopback,
        allowPrivateNetwork: record.allowPrivateNetwork,
        account,
        password
      });
    } catch (error) {
      if (error instanceof AppError) {
        throw new AppError(error.code, error.message, {
          cause: error,
          details: { ...(error.details ?? {}), zentaoAuthFailed: true }
        });
      }
      throw error;
    }
    if (!(await this.secretStore.isAvailable())) {
      throw new AppError('INTERNAL', '系统安全存储不可用，无法保存禅道 Token');
    }
    const now = this.now();
    const ref = sourceSecretRef(record.id, 'token');
    try {
      await this.secretStore.setSecret(ref, 'source', token, now);
    } catch {
      throw new AppError('INTERNAL', '无法安全保存禅道 Token');
    }
    const existingRefs = isRecord(record.secretRefsJson) ? record.secretRefsJson : {};
    const secretRefs: Record<string, string> = {};
    for (const [key, value] of Object.entries(existingRefs)) {
      if (typeof value === 'string') secretRefs[key] = value;
    }
    secretRefs.token = ref;
    updateSourceRecord(this.appDb, record.id, { secretRefsJson: secretRefs }, now);
    record.secretRefsJson = secretRefs;
    return token;
  }

  private async resolveZentaoPluginCallConfig(
    record: SourceRecord,
    forceTokenRefresh: boolean
  ): Promise<ResolvedPluginCall> {
    const rawConfig = isRecord(record.configJson) ? record.configJson : {};
    if (typeof rawConfig.baseUrl !== 'string' || rawConfig.baseUrl.trim() === '') {
      throw new AppError('VALIDATION_FAILED', '缺少必填配置：baseUrl');
    }
    const refs = isRecord(record.secretRefsJson) ? record.secretRefsJson : {};
    const hasPassword =
      typeof refs.password === 'string' && (await this.secretStore.hasSecret(refs.password));
    const hasToken = typeof refs.token === 'string' && (await this.secretStore.hasSecret(refs.token));
    const mode = resolveZentaoAuthMode(rawConfig, hasPassword, hasToken);

    if (mode === 'token') {
      if (!hasToken) throw new AppError('VALIDATION_FAILED', '缺少必填配置：API Token');
      const token = await this.readStoredSecret(
        typeof refs.token === 'string' ? refs.token : undefined,
        'token'
      );
      return {
        config: this.zentaoPluginConfig(rawConfig, token),
        zentao: { canAutoRefresh: false, tokenRefreshed: false }
      };
    }

    const account = typeof rawConfig.account === 'string' ? rawConfig.account.trim() : '';
    if (account === '') throw new AppError('VALIDATION_FAILED', '缺少必填配置：禅道账号');
    if (!hasPassword) throw new AppError('VALIDATION_FAILED', '缺少必填配置：禅道密码');
    const password = await this.readStoredSecret(
      typeof refs.password === 'string' ? refs.password : undefined,
      'password'
    );
    const canAutoRefresh = zentaoAutoRefreshEnabled(rawConfig);
    if (forceTokenRefresh && !canAutoRefresh) {
      throw new AppError('VALIDATION_FAILED', '禅道未开启自动刷新 Token');
    }

    let token: string | null = null;
    if (hasToken && typeof refs.token === 'string') {
      const cached = await this.secretStore.getSecret(refs.token);
      if (cached !== null && cached !== '') token = cached;
    }
    let tokenRefreshed = false;
    if (forceTokenRefresh || token === null) {
      token = await this.loginAndStoreZentaoToken(record, rawConfig.baseUrl, account, password);
      tokenRefreshed = true;
    }
    return {
      config: this.zentaoPluginConfig(rawConfig, token, account),
      zentao: { canAutoRefresh, tokenRefreshed }
    };
  }

  private async resolvePluginCallConfig(
    record: SourceRecord,
    manifest: DataSourceManifest,
    options: { forceZentaoTokenRefresh?: boolean } = {}
  ): Promise<ResolvedPluginCall> {
    if (record.pluginId === 'zentao') {
      return this.resolveZentaoPluginCallConfig(record, options.forceZentaoTokenRefresh === true);
    }
    const config: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record.configJson ?? {})) {
      if (manifest.configSchema.properties[key]?.secret === true) continue;
      config[key] = value;
    }
    const refs = isRecord(record.secretRefsJson) ? record.secretRefsJson : {};
    for (const secretKey of manifest.permissions.secrets) {
      const ref = refs[secretKey];
      if (typeof ref !== 'string') {
        throw new AppError('VALIDATION_FAILED', `数据源凭据未配置：${secretKey}`);
      }
      const value = await this.secretStore.getSecret(ref);
      if (value === null) {
        throw new AppError('VALIDATION_FAILED', `数据源凭据无法解密：${secretKey}`);
      }
      config[secretKey] = value;
    }
    return { config };
  }

  private canRefreshZentaoAuth(prepared: ResolvedPluginCall): boolean {
    return prepared.zentao?.canAutoRefresh === true && prepared.zentao.tokenRefreshed === false;
  }

  async listSources(): Promise<{ sources: SourceDto[] }> {
    const sources: SourceDto[] = [];
    for (const row of listSourceRecords(this.appDb, this.workspaceId)) {
      sources.push(await this.toSourceDto(row));
    }
    return { sources };
  }

  async upsertSource(input: SourceUpsertInput): Promise<{ source: SourceDto }> {
    let current: SourceRecord | undefined;
    if (input.sourceId !== undefined) {
      const found = getSourceRecord(this.appDb, input.sourceId);
      if (found && found.workspaceId === this.workspaceId) current = found;
      if (input.pluginId !== undefined && input.pluginId !== current?.pluginId) {
        throw new AppError('VALIDATION_FAILED', '数据源插件不可更改');
      }
      if (!current && input.pluginId === undefined) throw new AppError('NOT_FOUND', '数据源不存在');
    } else if (input.pluginId !== undefined) {
      current = listSourceRecords(this.appDb, this.workspaceId).find((row) => row.pluginId === input.pluginId);
    } else {
      throw new AppError('VALIDATION_FAILED', '缺少数据源插件标识');
    }
    const now = this.now();
    const isNew = current === undefined;
    const pluginId = current?.pluginId ?? input.pluginId ?? '';
    const manifest = this.manifestFor(pluginId);

    const persistedConfig: Record<string, unknown> =
      current && isRecord(current.configJson) ? { ...current.configJson } : {};
    const mergedInputConfig = { ...(input.config ?? {}) };
    for (const key of Object.keys(mergedInputConfig)) {
      const property = manifest.configSchema.properties[key];
      if (!property) throw new AppError('VALIDATION_FAILED', `未知配置项：${key}`);
      if (property.secret === true) delete mergedInputConfig[key];
    }
    for (const [key, value] of Object.entries(mergedInputConfig)) {
      if (value === null || value === undefined) {
        delete persistedConfig[key];
        continue;
      }
      const normalized = normalizeScalar(manifest, key, value);
      if (normalized === undefined) delete persistedConfig[key];
      else persistedConfig[key] = normalized;
    }

    const secretRefs: Record<string, string> = {};
    if (current && isRecord(current.secretRefsJson)) {
      for (const [key, value] of Object.entries(current.secretRefsJson)) {
        if (typeof value === 'string') secretRefs[key] = value;
      }
    }
    const pendingSecrets: Record<string, string> = {};
    if (input.secrets) {
      for (const [key, value] of Object.entries(input.secrets)) {
        if (!manifest.permissions.secrets.includes(key)) {
          throw new AppError('VALIDATION_FAILED', `未知凭据项：${key}`);
        }
        if (value === null) {
          const existingRef = secretRefs[key];
          if (typeof existingRef === 'string') await this.secretStore.deleteSecret(existingRef);
          delete secretRefs[key];
        } else if (value.trim() !== '') {
          pendingSecrets[key] = value;
        }
      }
    }

    const shouldValidate = isNew || input.config !== undefined || input.secrets !== undefined;
    if (pluginId === 'zentao') {
      const authModeRaw = persistedConfig.authMode;
      if (authModeRaw !== undefined && authModeRaw !== 'password' && authModeRaw !== 'token') {
        throw new AppError('VALIDATION_FAILED', `认证方式无效：${String(authModeRaw)}`);
      }
      const hasPassword =
        pendingSecrets.password !== undefined ||
        (typeof secretRefs.password === 'string' && (await this.secretStore.hasSecret(secretRefs.password)));
      const hasToken =
        pendingSecrets.token !== undefined ||
        (typeof secretRefs.token === 'string' && (await this.secretStore.hasSecret(secretRefs.token)));
      const mode = resolveZentaoAuthMode(persistedConfig, hasPassword, hasToken);
      const missing: string[] = [];
      if (persistedConfig.baseUrl === undefined || persistedConfig.baseUrl === null || persistedConfig.baseUrl === '') {
        missing.push('baseUrl');
      }
      if (mode === 'password') {
        const account = typeof persistedConfig.account === 'string' ? persistedConfig.account.trim() : '';
        if (account === '') missing.push('禅道账号');
        if (!hasPassword) missing.push('禅道密码');
      } else if (!hasToken) {
        missing.push('API Token');
      }
      if (shouldValidate && missing.length > 0) {
        throw new AppError('VALIDATION_FAILED', `缺少必填配置：${missing.join('、')}`);
      }
      if (mode === 'password') {
        const previousAccount =
          current && isRecord(current.configJson) && typeof current.configJson.account === 'string'
            ? current.configJson.account.trim()
            : '';
        const nextAccount = typeof persistedConfig.account === 'string' ? persistedConfig.account.trim() : '';
        const passwordChanged = pendingSecrets.password !== undefined;
        const accountChanged = current !== undefined && previousAccount !== nextAccount;
        if ((passwordChanged || accountChanged) && typeof secretRefs.token === 'string') {
          try {
            await this.secretStore.deleteSecret(secretRefs.token);
          } catch {
            // A stale token cache is harmless; it will be replaced on the next login.
          }
          delete secretRefs.token;
        }
      }
    } else {
      const missing: string[] = [];
      for (const key of manifest.configSchema.required) {
        const property = manifest.configSchema.properties[key];
        if (property?.secret === true) {
          const existing = secretRefs[key];
          const configured =
            pendingSecrets[key] !== undefined ||
            (typeof existing === 'string' && (await this.secretStore.hasSecret(existing)));
          if (!configured) missing.push(key);
        } else {
          const value = persistedConfig[key];
          if (value === undefined || value === null || value === '') missing.push(key);
        }
      }
      if (missing.length > 0 && shouldValidate) {
        throw new AppError('VALIDATION_FAILED', `缺少必填配置：${missing.join('、')}`);
      }
    }

    const targetId = current?.id ?? input.sourceId ?? uuidFallbackSourceId(pluginId);
    for (const [key, value] of Object.entries(pendingSecrets)) {
      const ref = sourceSecretRef(targetId, key);
      await this.secretStore.setSecret(ref, 'source', value, now);
      secretRefs[key] = ref;
    }

    const minInterval = Math.max(60, manifest.poll.minIntervalSec);
    const pollInterval = input.pollIntervalSec ?? current?.pollInterval ?? manifest.poll.defaultIntervalSec;
    const fieldMapping = current?.fieldMappingJson ?? { ...getDefaultFieldMapping(pluginId) };
    const configChanged = input.config !== undefined || input.secrets !== undefined;

    if (!current) {
      const created = createSourceRecord(
        this.appDb,
        {
          id: targetId,
          workspaceId: this.workspaceId,
          pluginId,
          name: input.name ?? manifest.name,
          config: persistedConfig,
          secretRefs,
          pollInterval: Math.max(minInterval, pollInterval),
          fieldMapping,
          allowLoopback: input.allowLoopback ?? false,
          allowPrivateNetwork: input.allowPrivateNetwork ?? false
        },
        now
      );
      const dto = await this.toSourceDto(created);
      this.broadcastScopes(['inbox']);
      return { source: dto };
    }

    const patch: Parameters<typeof updateSourceRecord>[2] = {
      name: input.name ?? current.name,
      configJson: persistedConfig,
      secretRefsJson: secretRefs,
      pollInterval: Math.max(minInterval, pollInterval),
      ...(input.allowLoopback !== undefined ? { allowLoopback: input.allowLoopback } : {}),
      ...(input.allowPrivateNetwork !== undefined ? { allowPrivateNetwork: input.allowPrivateNetwork } : {})
    };
    if (configChanged) {
      const manuallyPaused = current.status === 'paused' && !current.pausedFromError;
      patch.failureCount = 0;
      patch.nextRetryAt = null;
      patch.lastErrorJson = null;
      if (pluginId === 'zentao') {
        // Execution scopes / credentials may change the endpoint shape; restart from page 1.
        patch.cursorJson = null;
      }
      if (manuallyPaused) {
        patch.pausedFromError = false;
        patch.status = 'paused';
        patch.enabled = false;
      } else {
        patch.pausedFromError = false;
        patch.status = 'idle';
        patch.enabled = true;
      }
    }
    const updated = updateSourceRecord(this.appDb, current.id, patch, now);
    this.broadcastScopes(['inbox']);
    return { source: await this.toSourceDto(updated) };
  }

  async testSource(sourceId: string): Promise<{ ok: boolean; message?: string }> {
    const record = this.getSourceRecordForWorkspace(sourceId);
    const manifest = this.manifestFor(record.pluginId);
    let prepared: ResolvedPluginCall;
    try {
      prepared = await this.resolvePluginCallConfig(record, manifest);
    } catch (error) {
      return { ok: false, message: error instanceof AppError ? error.message : '配置不完整' };
    }
    const invoke = () =>
      this.pluginHost.testConnection(record.pluginId, prepared.config, {
        allowLoopback: record.allowLoopback,
        allowPrivateNetwork: record.allowPrivateNetwork
      });
    try {
      let result = await invoke();
      if (
        !result.ok &&
        result.message === 'auth_expired' &&
        this.canRefreshZentaoAuth(prepared)
      ) {
        try {
          prepared = await this.resolvePluginCallConfig(record, manifest, { forceZentaoTokenRefresh: true });
        } catch (refreshError) {
          return {
            ok: false,
            message: refreshError instanceof AppError ? refreshError.message : '禅道 Token 刷新失败'
          };
        }
        result = await invoke();
      }
      return result.message !== undefined ? { ok: result.ok, message: result.message } : { ok: result.ok };
    } catch (error) {
      if (error instanceof PluginHostError && error.code === 'auth_expired' && this.canRefreshZentaoAuth(prepared)) {
        try {
          prepared = await this.resolvePluginCallConfig(record, manifest, { forceZentaoTokenRefresh: true });
          const retried = await invoke();
          return retried.message !== undefined ? { ok: retried.ok, message: retried.message } : { ok: retried.ok };
        } catch (refreshOrRetryError) {
          if (refreshOrRetryError instanceof AppError) {
            return { ok: false, message: refreshOrRetryError.message };
          }
          const code = refreshOrRetryError instanceof PluginHostError ? refreshOrRetryError.code : 'unknown';
          return { ok: false, message: code };
        }
      }
      const code = error instanceof PluginHostError ? error.code : 'unknown';
      return { ok: false, message: code };
    }
  }

  async pauseSource(sourceId: string): Promise<{ source: SourceDto }> {
    this.getSourceRecordForWorkspace(sourceId);
    const updated = updateSourceRecord(
      this.appDb,
      sourceId,
      {
        enabled: false,
        status: 'paused',
        pausedFromError: false,
        nextRetryAt: null
      },
      this.now()
    );
    this.broadcastScopes(['inbox']);
    return { source: await this.toSourceDto(updated) };
  }

  async resumeSource(sourceId: string): Promise<{ source: SourceDto }> {
    this.getSourceRecordForWorkspace(sourceId);
    const updated = updateSourceRecord(
      this.appDb,
      sourceId,
      {
        enabled: true,
        status: 'idle',
        pausedFromError: false,
        failureCount: 0,
        nextRetryAt: null,
        lastErrorJson: null
      },
      this.now()
    );
    this.broadcastScopes(['inbox']);
    return { source: await this.toSourceDto(updated) };
  }

  async updateFieldMapping(
    sourceId: string,
    fieldMapping: InboxFieldMapping
  ): Promise<{ source: SourceDto; remappedItems: number }> {
    const record = this.getSourceRecordForWorkspace(sourceId);
    if (record.pluginId === 'zentao') {
      throw new AppError('VALIDATION_FAILED', '禅道数据源不支持字段映射配置');
    }
    const clean = cleanFieldMapping(fieldMapping);
    const now = this.now();
    const updated = updateSourceRecord(this.appDb, sourceId, { fieldMappingJson: clean }, now);
    let remappedItems = 0;
    if (Object.keys(clean).length > 0) {
      remappedItems = updateInboxItemsFromMapping(
        this.appDb,
        sourceId,
        (row) => {
          const raw = isRecord(row.rawJson) ? row.rawJson : null;
          if (!raw) return {};
          const mapped = applyFieldMapping(raw, clean);
          const patch: Partial<
            Pick<InboxItemRecord, 'title' | 'body' | 'url' | 'externalStatus' | 'priority' | 'assigneesJson' | 'labelsJson' | 'dueAt'>
          > = {};
          if (mapped.title !== undefined) patch.title = mapped.title;
          if (mapped.body !== undefined) patch.body = mapped.body;
          if (mapped.url !== undefined) patch.url = mapped.url;
          if (mapped.externalStatus !== undefined) patch.externalStatus = mapped.externalStatus;
          if (mapped.priority !== undefined) patch.priority = mapped.priority;
          if (mapped.assignees !== undefined) patch.assigneesJson = mapped.assignees;
          if (mapped.labels !== undefined) patch.labelsJson = mapped.labels;
          if (mapped.dueAt !== undefined) patch.dueAt = mapped.dueAt;
          return patch;
        },
        now
      );
    }
    this.broadcastScopes(['inbox']);
    return { source: await this.toSourceDto(updated), remappedItems };
  }

  async syncSource(sourceId: string, modeInput?: SourceSyncMode): Promise<SourceSyncOutput> {
    const existingFlight = this.inFlight.get(sourceId);
    if (existingFlight) throw new AppError('CONFLICT', '数据源正在同步，请稍候');
    const record = this.getSourceRecordForWorkspace(sourceId);
    if (record.status === 'paused' && !record.pausedFromError) {
      throw new AppError('CONFLICT', '数据源已暂停，请先恢复同步');
    }
    const promise = this.runSync(record, modeInput);
    this.inFlight.set(sourceId, promise);
    try {
      return await promise;
    } finally {
      this.inFlight.delete(sourceId);
    }
  }

  private async runSync(record: SourceRecord, modeInput?: SourceSyncMode): Promise<SourceSyncOutput> {
    const manifest = this.manifestFor(record.pluginId);
    let prepared: ResolvedPluginCall;
    try {
      prepared = await this.resolvePluginCallConfig(record, manifest);
    } catch (error) {
      const message = error instanceof AppError ? error.message : '数据源配置不完整';
      const code: InboxErrorCode =
        error instanceof AppError && error.details?.zentaoAuthFailed === true ? 'auth_expired' : 'unknown';
      this.recordFailure(record, { code, message });
      throw new AppError('VALIDATION_FAILED', message);
    }
    let config = prepared.config;
    const cursor = readCursor(record);
    const mode: SourceSyncMode = modeInput ?? (cursor.since !== undefined ? 'incremental' : 'full');
    const startedAt = this.now();
    updateSourceRecord(this.appDb, record.id, { status: 'syncing', enabled: true }, startedAt);
    try {
      const invokeSync = () =>
        this.pluginHost.sync(record.pluginId, {
          config,
          mode,
          ...(mode === 'incremental' && cursor.since !== undefined ? { since: cursor.since } : {}),
          ...(cursor.pendingCursor !== undefined ? { cursor: cursor.pendingCursor } : {}),
          ...(cursor.pendingCursor === undefined && cursor.etag !== undefined ? { etag: cursor.etag } : {}),
          hostOptions: {
            allowLoopback: record.allowLoopback,
            allowPrivateNetwork: record.allowPrivateNetwork
          }
        });
      let result: Awaited<ReturnType<PluginHostService['sync']>>;
      try {
        result = await invokeSync();
      } catch (error) {
        const authExpired = error instanceof PluginHostError && error.code === 'auth_expired';
        if (!authExpired || !this.canRefreshZentaoAuth(prepared)) throw error;
        try {
          prepared = await this.resolvePluginCallConfig(record, manifest, { forceZentaoTokenRefresh: true });
          config = prepared.config;
        } catch (refreshError) {
          const message = refreshError instanceof AppError ? refreshError.message : '禅道 Token 刷新失败';
          this.recordFailure(record, { code: 'auth_expired', message });
          throw new RecordedSyncError(new AppError('VALIDATION_FAILED', message));
        }
        result = await invokeSync();
      }
      const finishedAt = this.now();
      const mapping = parseFieldMapping(record.fieldMappingJson, record.pluginId);
      let stored = 0;
      let updated = 0;
      let duplicates = 0;
      const baseSince = cursor.pendingSince ?? cursor.since;
      let maxSince = baseSince;
      let maxSinceMs = baseSince !== undefined ? Date.parse(baseSince) : Number.NEGATIVE_INFINITY;
      const db = requireDb(this.appDb);
      db.transaction(() => {
        for (const item of result.items) {
          const itemTime = Date.parse(item.updatedAt);
          if (!Number.isNaN(itemTime) && itemTime > maxSinceMs) {
            maxSinceMs = itemTime;
            maxSince = item.updatedAt;
          }
          const fields = itemFieldsFromSdk(item, record.pluginId, mapping);
          const existing = findInboxItemByExternal(this.appDb, record.id, item.externalId);
          if (existing) {
            if (existing.fingerprint === item.fingerprint) {
              duplicates += 1;
              continue;
            }
            updateInboxItemRecord(
              this.appDb,
              existing.id,
              {
                fingerprint: item.fingerprint,
                type: fields.type,
                title: fields.title,
                body: fields.body,
                url: fields.url,
                externalStatus: fields.externalStatus,
                priority: fields.priority,
                assigneesJson: fields.assignees,
                labelsJson: fields.labels,
                rawJson: fields.raw,
                dueAt: fields.dueAt
              },
              finishedAt
            );
            updated += 1;
            continue;
          }
          insertInboxItemRecord(
            this.appDb,
            {
              sourceId: record.id,
              externalId: item.externalId,
              fingerprint: item.fingerprint,
              ...fields
            },
            finishedAt
          );
          stored += 1;
        }
        if (result.duplicates > 0) duplicates += result.duplicates;
        const nextCursor: Record<string, unknown> = {};
        if (result.hasMore) {
          // Keep the committed watermark untouched and persist a resumable page cursor so
          // an incremental sync never skips items beyond the per-run page cap.
          if (cursor.since !== undefined) nextCursor.since = cursor.since;
          if (cursor.etag !== undefined) nextCursor.etag = cursor.etag;
          if (maxSince !== undefined) nextCursor.pendingSince = maxSince;
          if (result.nextCursor !== undefined && result.nextCursor !== '') {
            nextCursor.pendingCursor = result.nextCursor;
          }
        } else {
          if (maxSince !== undefined) nextCursor.since = maxSince;
          const nextEtag = result.etag ?? cursor.etag;
          if (nextEtag !== undefined) nextCursor.etag = nextEtag;
        }
        updateSourceRecord(
          this.appDb,
          record.id,
          {
            status: 'synced',
            enabled: true,
            lastSyncedAt: finishedAt.toISOString(),
            lastErrorJson: null,
            failureCount: 0,
            nextRetryAt: null,
            pausedFromError: false,
            cursorJson: Object.keys(nextCursor).length > 0 ? nextCursor : null
          },
          finishedAt
        );
      });
      this.broadcastScopes(['inbox']);
      const refreshed = this.getSourceRecordForWorkspace(record.id);
      const truncated = result.hasMore === true;
      const warning = truncated
        ? result.nextCursor !== undefined && result.nextCursor !== ''
          ? '同步达到单次分页上限，结果已截断；已保留续拉游标，下次同步将从断点继续'
          : '数据源声明还有更多数据但未提供续拉游标，本次结果可能不完整；已保留同步水位以便重试'
        : undefined;
      return {
        source: await this.toSourceDto(refreshed),
        mode,
        fetched: result.items.length,
        stored,
        updated,
        duplicates,
        pages: result.pages,
        syncedAt: finishedAt.toISOString(),
        ...(truncated ? { truncated: true } : {}),
        ...(warning !== undefined ? { warning } : {})
      };
    } catch (error) {
      if (error instanceof RecordedSyncError) {
        throw error.appError;
      }
      if (error instanceof PluginHostError) {
        const secretValues = manifest.permissions.secrets
          .map((key) => config[key])
          .filter((value): value is string => typeof value === 'string' && value.length >= 4);
        const safeMessage = sanitizePluginMessage(error.message, secretValues);
        this.recordFailure(record, {
          code: error.code,
          message: safeMessage,
          ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
          ...(error.status !== undefined ? { status: error.status } : {})
        });
        throw new AppError('INTERNAL', `数据源同步失败（${error.code}），请在数据源管理中检查配置`, {
          details: { sourceId: record.id, code: error.code }
        });
      }
      const normalized = toInboxError(error);
      const secretValues = manifest.permissions.secrets
        .map((key) => config[key])
        .filter((value): value is string => typeof value === 'string' && value.length >= 4);
      this.recordFailure(record, {
        code: normalized.code,
        message: sanitizePluginMessage(normalized.message, secretValues)
      });
      throw new AppError('INTERNAL', `数据源同步失败（${normalized.code}）`, {
        details: { sourceId: record.id, code: normalized.code }
      });
    }
  }

  private recordFailure(
    record: SourceRecord,
    error: { code: InboxErrorCode; message: string; retryAfterMs?: number; status?: number }
  ): void {
    const now = this.now();
    const failureCount = record.failureCount + 1;
    const autoPaused = failureCount >= AUTO_PAUSE_THRESHOLD;
    const backoff = autoPaused
      ? 0
      : Math.min(
          60 * 60_000,
          error.retryAfterMs !== undefined
            ? Math.max(error.retryAfterMs, nextBackoffMs(failureCount))
            : nextBackoffMs(failureCount)
        );
    const nextRetryAt = autoPaused ? null : new Date(now.getTime() + backoff).toISOString();
    const lastError = {
      code: error.code,
      message: error.message,
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
      ...(error.status !== undefined ? { status: error.status } : {}),
      at: now.toISOString()
    };
    updateSourceRecord(
      this.appDb,
      record.id,
      {
        status: autoPaused ? 'paused' : 'error',
        enabled: autoPaused ? false : true,
        lastErrorJson: lastError,
        failureCount,
        nextRetryAt,
        pausedFromError: autoPaused
      },
      now
    );
    this.broadcastScopes(['inbox']);
    if (autoPaused) {
      try {
        this.notify?.({
          type: 'system',
          title: '数据源已自动暂停',
          body: `「${record.name}」连续 ${AUTO_PAUSE_THRESHOLD} 次同步失败，已自动暂停同步`,
          targetRoute: '/inbox'
        });
      } catch {
        // notification dispatch must not mask the sync failure
      }
    }
  }

  listItems(input: { sourceId?: string; includeIgnored?: boolean } = {}): { items: InboxItemDto[] } {
    const rows = listInboxItemsWithSource(this.appDb, this.workspaceId, input);
    return { items: rows.map((row) => this.toItemDto(row)) };
  }

  private toItemDto(row: InboxItemWithSource): InboxItemDto {
    const item = row.item;
    const priority =
      item.priority === 'low' || item.priority === 'medium' || item.priority === 'high' ? item.priority : null;
    const assignees = Array.isArray(item.assigneesJson)
      ? item.assigneesJson.filter((entry): entry is string => typeof entry === 'string')
      : [];
    const labels = Array.isArray(item.labelsJson)
      ? item.labelsJson.filter((entry): entry is string => typeof entry === 'string')
      : [];
    return {
      id: item.id,
      sourceId: item.sourceId,
      sourceName: row.source.name,
      pluginId: row.source.pluginId,
      externalId: item.externalId,
      fingerprint: item.fingerprint,
      type: item.type,
      title: item.title,
      body: item.body,
      url: item.url,
      externalStatus: item.externalStatus,
      priority,
      assignees,
      labels,
      dueAt: item.dueAt,
      raw: item.rawJson,
      convertedTaskId: item.convertedTaskId,
      ignoredAt: item.ignoredAt,
      receivedAt: item.createdAt,
      updatedAt: item.updatedAt
    };
  }

  getItemWithSource(itemId: string): InboxItemWithSource {
    const row = getInboxItemWithSource(this.appDb, itemId);
    if (!row || row.source.workspaceId !== this.workspaceId) {
      throw new AppError('NOT_FOUND', '收件箱条目不存在');
    }
    return row;
  }

  getItemDto(itemId: string): InboxItemDto {
    return this.toItemDto(this.getItemWithSource(itemId));
  }

  ignoreItem(itemId: string): { item: InboxItemDto } {
    this.getItemWithSource(itemId);
    updateInboxItemRecord(this.appDb, itemId, { ignoredAt: this.now().toISOString() }, this.now());
    this.broadcastScopes(['inbox']);
    return { item: this.getItemDto(itemId) };
  }

  restoreItem(itemId: string): { item: InboxItemDto } {
    this.getItemWithSource(itemId);
    updateInboxItemRecord(this.appDb, itemId, { ignoredAt: null }, this.now());
    this.broadcastScopes(['inbox']);
    return { item: this.getItemDto(itemId) };
  }

  markItemConverted(itemId: string, taskId: string): { item: InboxItemDto } {
    this.getItemWithSource(itemId);
    updateInboxItemRecord(this.appDb, itemId, { convertedTaskId: taskId, ignoredAt: null }, this.now());
    this.broadcastScopes(['inbox']);
    return { item: this.getItemDto(itemId) };
  }

  startScheduler(): void {
    if (this.scheduler || this.disposed) return;
    this.recoverStaleSyncing();
    this.scheduler = setInterval(() => {
      void this.runScheduledSyncs();
    }, SCHEDULER_INTERVAL_MS);
    this.scheduler.unref?.();
  }

  /** A crash mid-sync can leave rows stuck in `syncing`; reclaim them once the process is back. */
  recoverStaleSyncing(): void {
    if (this.appDb.status !== 'ready') return;
    let records: SourceRecord[];
    try {
      records = listSourceRecords(this.appDb, this.workspaceId);
    } catch {
      return;
    }
    const now = this.now();
    for (const record of records) {
      if (record.status !== 'syncing' || this.inFlight.has(record.id)) continue;
      try {
        updateSourceRecord(
          this.appDb,
          record.id,
          { status: record.lastSyncedAt !== null ? 'synced' : 'idle' },
          now
        );
      } catch {
        // Read-only or locked database: leave the record for the next attempt.
      }
    }
  }

  async runScheduledSyncs(): Promise<void> {
    if (this.disposed) return;
    this.recoverStaleSyncing();
    const nowMs = this.now().getTime();
    let records: SourceRecord[];
    try {
      records = listSourceRecords(this.appDb, this.workspaceId);
    } catch {
      return;
    }
    for (const record of records) {
      if (this.disposed) return;
      if (!record.enabled || record.status === 'syncing' || record.status === 'paused') continue;
      if (record.nextRetryAt !== null && Date.parse(record.nextRetryAt) > nowMs) continue;
      const last = record.lastSyncedAt !== null ? Date.parse(record.lastSyncedAt) : Number.NaN;
      const intervalMs = record.pollInterval * 1000;
      const jitter = record.id.length % 7 * 1000;
      if (!Number.isNaN(last) && nowMs < last + intervalMs + jitter) continue;
      if (this.inFlight.has(record.id)) continue;
      const manifest = getBuiltinManifest(record.pluginId);
      if (!manifest) continue;
      if (!(await this.isConfigComplete(record, manifest))) continue;
      try {
        await this.syncSource(record.id);
      } catch (error) {
        this.log(`scheduled sync failed for source ${record.id}: ${error instanceof Error ? error.message : 'unknown'}`);
      }
    }
  }

  private async isConfigComplete(record: SourceRecord, manifest: DataSourceManifest): Promise<boolean> {
    const configured = new Set(await this.configuredSecretKeys(record));
    const config = record.configJson ?? {};
    if (record.pluginId === 'zentao') {
      if (typeof config.baseUrl !== 'string' || config.baseUrl.trim() === '') return false;
      const mode = resolveZentaoAuthMode(config, configured.has('password'), configured.has('token'));
      if (mode === 'token') return configured.has('token');
      return (
        typeof config.account === 'string' &&
        config.account.trim() !== '' &&
        configured.has('password')
      );
    }
    for (const key of manifest.configSchema.required) {
      const property = manifest.configSchema.properties[key];
      if (property?.secret === true) {
        if (!configured.has(key)) return false;
      } else if (config[key] === undefined || config[key] === null || config[key] === '') {
        return false;
      }
    }
    return true;
  }

  dispose(): void {
    this.disposed = true;
    if (this.scheduler) {
      clearInterval(this.scheduler);
      this.scheduler = null;
    }
    this.inFlight.clear();
  }
}

let fallbackCounter = 0;
function uuidFallbackSourceId(pluginId: string): string {
  fallbackCounter += 1;
  const clean = pluginId.replace(/[^a-z0-9-]/gi, '').slice(0, 30) || 'source';
  return `${clean}_${Date.now().toString(36)}_${fallbackCounter.toString(36)}`;
}
