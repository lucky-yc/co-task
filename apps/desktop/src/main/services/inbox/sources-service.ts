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
import { manifest as feishuManifest } from '@cotask/plugin-feishu-bitable';
import { manifest as githubManifest } from '@cotask/plugin-github-issues';
import { manifest as zentaoManifest } from '@cotask/plugin-zentao';
import { requireDb } from '../../db/database';
import type { AppDatabase } from '../../db/database';
import {
  createSourceRecord,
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

export const BUILTIN_SOURCE_IDS = {
  zentao: 'zentao',
  feishu: 'feishu',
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
    id: BUILTIN_SOURCE_IDS.feishu,
    pluginId: 'feishu-bitable',
    manifest: validateDataSourceManifest(feishuManifest),
    name: '飞书多维表格',
    defaultFieldMapping: { priority: 'fields.Priority', due: 'fields.DueDate' }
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
  const seededPlugins = new Set(existing.map((row) => row.pluginId));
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
  if (pluginId === 'feishu-bitable') return 'row';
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

  private async resolvePluginConfig(record: SourceRecord, manifest: DataSourceManifest): Promise<Record<string, unknown>> {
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
    return config;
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
    // ZenTao 账号登录流需先保存非敏感连接配置，换取 Token 前允许仅缺 secret。
    const missingNonSecret = missing.filter((key) => manifest.configSchema.properties[key]?.secret !== true);
    const pendingSecretOnly =
      pluginId === 'zentao' &&
      missing.length > 0 &&
      missingNonSecret.length === 0 &&
      input.secrets === undefined;
    if (
      missing.length > 0 &&
      !pendingSecretOnly &&
      (isNew || input.config !== undefined || input.secrets !== undefined)
    ) {
      throw new AppError('VALIDATION_FAILED', `缺少必填配置：${missing.join('、')}`);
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
    let config: Record<string, unknown>;
    try {
      config = await this.resolvePluginConfig(record, manifest);
    } catch (error) {
      return { ok: false, message: error instanceof AppError ? error.message : '配置不完整' };
    }
    try {
      const result = await this.pluginHost.testConnection(record.pluginId, config, {
        allowLoopback: record.allowLoopback,
        allowPrivateNetwork: record.allowPrivateNetwork
      });
      return result.message !== undefined ? { ok: result.ok, message: result.message } : { ok: result.ok };
    } catch (error) {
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
    this.getSourceRecordForWorkspace(sourceId);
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
    let config: Record<string, unknown>;
    try {
      config = await this.resolvePluginConfig(record, manifest);
    } catch (error) {
      const message = error instanceof AppError ? error.message : '数据源配置不完整';
      this.recordFailure(record, { code: 'unknown', message });
      throw new AppError('VALIDATION_FAILED', message);
    }
    const cursor = readCursor(record);
    const mode: SourceSyncMode = modeInput ?? (cursor.since !== undefined ? 'incremental' : 'full');
    const startedAt = this.now();
    updateSourceRecord(this.appDb, record.id, { status: 'syncing', enabled: true }, startedAt);
    try {
      const result = await this.pluginHost.sync(record.pluginId, {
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
