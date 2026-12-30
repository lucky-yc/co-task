import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  AppError,
  type AgentDto,
  externalAgentRuntimeSettingsSchema,
  type ExternalAgentDto,
  type ExternalAgentLauncherKind,
  type ExternalAgentLoginState,
  type ExternalAgentModelOption,
  type ExternalAgentProviderId,
  type ExternalAgentQuotaDto,
  type ExternalAgentQuotaListOutput,
  type ExternalAgentRuntimeSettings,
  type ExternalAgentStatus,
  type ExternalAgentUpdateStatus,
  type WorkspaceChangeScope
} from '@cotask/core';
import {
  killProcessTree,
  type AcpClientCapabilities,
  type AcpHostSession
} from '@cotask/acp-host';
import type { AppDatabase } from '../../db/database';
import {
  getExternalAgentRecord,
  saveExternalAgentRecord,
  type ExternalAgentRecord
} from '../../db/repos/external-agents';
import { syncExternalAgentAgentRecord } from '../../db/repos/agents';
import { createSettingsRepo } from '../../db/repos/settings';
import {
  buildSanitizedCommandEnv,
  detectExternalAgent,
  logoutDoubaoAccount,
  probeExternalAgentLoginStatus,
  qoderCnCredentialFilePaths,
  type CommandRunner,
  type ExternalAgentDetection,
  type ExternalAgentLauncher
} from './qodercn-detector';
import { checkQoderCnUpdate, latestVersionUrlForProvider } from './update-checker';
import {
  buildProviderAcpSpawnSpec,
  buildQoderCnLoginSpec,
  extractQoderCnLoginUrl,
  normalizeAllowedExternalAgentLoginUrl,
  withExternalAgentAuthHint
} from './qodercn-acp';
import { logoutWorkBuddyAccount } from './workbuddy-acp';
import { spawnProviderAcpAgent } from './workbuddy-refresh-guard';
import { extractModelOptions } from './model-options';
import {
  probeDoubaoQuota,
  probeQoderCnQuota,
  probeWorkBuddyQuota,
  unavailableQuota,
  type ExternalAgentQuotaProbeResult
} from './quota';
import {
  externalAgentsAgentId,
  getExternalAgentProvider,
  listExternalAgentProviders,
  type ExternalAgentProviderDefinition
} from './registry';

export interface ExternalAgentServiceOptions {
  appDb: AppDatabase;
  workspaceId: string;
  probeAgent: (agentId: string) => Promise<AgentDto>;
  broadcast?: (scopes: WorkspaceChangeScope[]) => void;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  latestVersionUrl?: string;
  latestVersionUrls?: Partial<Record<ExternalAgentProviderId, string>>;
  startupDelayMs?: number;
  cacheDir?: string;
  detect?: typeof detectExternalAgent;
  runCommand?: CommandRunner;
  loginTimeoutMs?: number;
  quotaCacheTtlMs?: number;
  /** Loopback override for local E2E fixtures; `null` disables vendor quota network calls. */
  workBuddyQuotaBaseUrl?: string | null;
  emitLoginEvent?: (state: ExternalAgentLoginState) => void;
  log?: (message: string) => void;
}

const DETECT_COOLDOWN_MS = 5000;
const QUOTA_CACHE_TTL_MS = 60 * 1000;
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const LOGIN_OUTPUT_CAP = 32 * 1024;
const LOGIN_FAILED_MESSAGE = '登录失败，请稍后重试或在终端运行 qodercn login。';
const LOGIN_TIMEOUT_MESSAGE = '登录超时，请重试或在终端运行 qodercn login。';
const LOGIN_WAITING_MESSAGE = '请在浏览器中打开登录链接完成登录，完成后会自动检测登录状态。';

interface ProviderLoginMessages {
  failed: string;
  timeout: string;
  incomplete: string;
  waiting: string;
}

function loginMessagesFor(provider: ExternalAgentProviderDefinition): ProviderLoginMessages {
  if (provider.id === 'qoder-cn') {
    return {
      failed: LOGIN_FAILED_MESSAGE,
      timeout: LOGIN_TIMEOUT_MESSAGE,
      incomplete: '登录未完成，请重试或在终端运行 qodercn login。',
      waiting: LOGIN_WAITING_MESSAGE
    };
  }
  if (provider.id === 'workbuddy') {
    return {
      failed: '登录失败，请稍后重试。',
      timeout: '登录超时，请重试。',
      incomplete: '登录未完成，请重试。',
      waiting: LOGIN_WAITING_MESSAGE
    };
  }
  const command = provider.loginCommand ?? provider.id;
  return {
    failed: `登录失败，请运行 ${command} 重试。`,
    timeout: `登录超时，请运行 ${command} 重试。`,
    incomplete: `登录未完成，请运行 ${command} 重试。`,
    waiting: LOGIN_WAITING_MESSAGE
  };
}

function fallbackLaunchCommand(provider: ExternalAgentProviderDefinition): string {
  if (provider.id === 'workbuddy') return 'codebuddy';
  if (provider.id === 'doubao') return 'doubao';
  return 'qodercn';
}
const RUNTIME_SETTINGS_KEY = 'external-agent-runtime-settings';
const runtimeEntrySchema = externalAgentRuntimeSettingsSchema.omit({ providerId: true });
type RuntimeEntry = ReturnType<typeof runtimeEntrySchema.parse>;
const DEFAULT_RUNTIME_ENTRY: RuntimeEntry = {
  defaultModel: null,
  effort: 'high',
  startupTimeoutSeconds: null
};
const LAUNCHER_KINDS = new Set<ExternalAgentLauncherKind>(['native', 'node', 'unsupported']);
const STATUSES = new Set<ExternalAgentStatus>([
  'not_installed',
  'installed',
  'needs_login',
  'ready',
  'unsupported'
]);
const UPDATE_STATUSES = new Set<ExternalAgentUpdateStatus>([
  'unknown',
  'up_to_date',
  'update_available',
  'check_failed'
]);

function parseLauncher(raw: unknown): ExternalAgentLauncher | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.kind !== 'string' || !LAUNCHER_KINDS.has(record.kind as ExternalAgentLauncherKind)) {
    return null;
  }
  if (typeof record.command !== 'string' || record.command.trim() === '') return null;
  const args = Array.isArray(record.args)
    ? record.args.filter((item): item is string => typeof item === 'string')
    : [];
  if (record.kind === 'unsupported') return null;
  return {
    kind: record.kind as ExternalAgentLauncherKind,
    command: record.command,
    args,
    installChannel:
      record.installChannel === 'native' ||
      record.installChannel === 'npm' ||
      record.installChannel === 'manual'
        ? record.installChannel
        : 'unknown',
    ...(typeof record.entryPath === 'string' ? { entryPath: record.entryPath } : {})
  };
}

function defaultRecord(providerId: ExternalAgentProviderId, nowIso: string): ExternalAgentRecord {
  return {
    providerId,
    enabled: true,
    configuredPath: null,
    status: 'not_installed',
    executablePath: null,
    launcherJson: null,
    version: null,
    installChannel: 'unknown',
    loggedIn: null,
    accountLabel: null,
    latestVersion: null,
    updateStatus: 'unknown',
    updateCheckedAt: null,
    updateMessage: null,
    detectedAt: null,
    lastVerifiedAt: null,
    acpReady: null,
    lastError: null,
    updatedAt: nowIso
  };
}

function normalizeStatus(value: string): ExternalAgentStatus {
  return STATUSES.has(value as ExternalAgentStatus)
    ? (value as ExternalAgentStatus)
    : 'not_installed';
}

function normalizeUpdateStatus(value: string): ExternalAgentUpdateStatus {
  return UPDATE_STATUSES.has(value as ExternalAgentUpdateStatus)
    ? (value as ExternalAgentUpdateStatus)
    : 'unknown';
}

interface DetectInFlightEntry {
  configuredPath: string | null;
  promise: Promise<ExternalAgentDto>;
}

function targetIdentity(record: ExternalAgentRecord): string {
  return JSON.stringify({
    configuredPath: record.configuredPath,
    status: normalizeStatus(record.status),
    version: record.version,
    installChannel: record.installChannel,
    executablePath: record.executablePath,
    launcherJson: record.launcherJson ?? null
  });
}

function launcherSummary(launcher: ExternalAgentLauncher | null): {
  launchCommand: string | null;
  launchArgs: string[];
  launcherKind: ExternalAgentLauncherKind | null;
} {
  if (!launcher) return { launchCommand: null, launchArgs: [], launcherKind: null };
  return {
    launchCommand: launcher.command,
    launchArgs: launcher.args,
    launcherKind: launcher.kind
  };
}

function sanitizeFailureMessage(
  provider: ExternalAgentProviderDefinition,
  message: string
): string {
  const firstLine = message.split(/\r?\n/).find((line) => line.trim() !== '') ?? message;
  return withExternalAgentAuthHint(provider.id, firstLine.trim().slice(0, 400));
}

function statusForLogin(loggedIn: boolean | null): ExternalAgentStatus {
  return loggedIn === true ? 'ready' : loggedIn === false ? 'needs_login' : 'installed';
}

function isInstalledStatus(status: string): boolean {
  const normalized = normalizeStatus(status);
  return normalized === 'installed' || normalized === 'needs_login' || normalized === 'ready';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

interface LoginRun {
  providerId: ExternalAgentProviderId;
  launcher: ExternalAgentLauncher;
  child: ChildProcess | null;
  host: AcpHostSession | null;
  epoch: number;
  targetIdentity: string;
  output: string;
  loginUrl: string | null;
  timer: NodeJS.Timeout | null;
  finalized: boolean;
  cancelRequested: boolean;
  exited: Promise<void>;
  resolveExited: () => void;
  killPromise: Promise<void> | null;
}

export class ExternalAgentService {
  private readonly appDb: AppDatabase;
  private readonly workspaceId: string;
  private readonly probeAgent: (agentId: string) => Promise<AgentDto>;
  private readonly broadcastScopes: (scopes: WorkspaceChangeScope[]) => void;
  private readonly env?: NodeJS.ProcessEnv;
  private readonly platform?: NodeJS.Platform;
  private readonly now: () => Date;
  private readonly fetchImpl?: typeof fetch;
  private readonly latestVersionUrl?: string;
  private readonly latestVersionUrls?: Partial<Record<ExternalAgentProviderId, string>>;
  private readonly startupDelayMs: number;
  private readonly cacheDir?: string;
  private readonly detectImpl: typeof detectExternalAgent;
  private readonly runCommand?: CommandRunner;
  private readonly loginTimeoutMs: number;
  private readonly quotaCacheTtlMs: number;
  private readonly workBuddyQuotaBaseUrl?: string | null;
  private readonly emitLoginEvent?: (state: ExternalAgentLoginState) => void;
  private readonly log: (message: string) => void;
  private readonly settingsRepo: ReturnType<typeof createSettingsRepo>;
  private readonly loginRuns = new Map<ExternalAgentProviderId, LoginRun>();
  private readonly loginStates = new Map<ExternalAgentProviderId, ExternalAgentLoginState>();
  private readonly loginTerminations = new Map<ExternalAgentProviderId, Promise<void>>();
  private readonly loginEpochs = new Map<ExternalAgentProviderId, number>();
  private readonly detectInFlight = new Map<string, DetectInFlightEntry>();
  private readonly updateInFlight = new Map<string, Promise<ExternalAgentDto>>();
  private readonly quotaCache = new Map<
    ExternalAgentProviderId,
    { expiresAt: number; quota: ExternalAgentQuotaDto }
  >();
  private readonly quotaInFlight = new Map<
    ExternalAgentProviderId,
    Promise<ExternalAgentQuotaDto>
  >();
  private readonly modelListInFlight = new Map<
    string,
    Promise<{ models: ExternalAgentModelOption[] }>
  >();
  private readonly lastDetectedAt = new Map<string, number>();
  private startupTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(options: ExternalAgentServiceOptions) {
    this.appDb = options.appDb;
    this.workspaceId = options.workspaceId;
    this.probeAgent = options.probeAgent;
    this.broadcastScopes = options.broadcast ?? (() => undefined);
    this.env = options.env;
    this.platform = options.platform;
    this.now = options.now ?? (() => new Date());
    this.fetchImpl = options.fetchImpl;
    this.latestVersionUrl = options.latestVersionUrl;
    this.latestVersionUrls = options.latestVersionUrls;
    this.startupDelayMs = options.startupDelayMs ?? 3000;
    this.cacheDir = options.cacheDir;
    this.detectImpl = options.detect ?? detectExternalAgent;
    this.runCommand = options.runCommand;
    this.loginTimeoutMs = options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS;
    this.quotaCacheTtlMs = options.quotaCacheTtlMs ?? QUOTA_CACHE_TTL_MS;
    this.workBuddyQuotaBaseUrl = options.workBuddyQuotaBaseUrl;
    this.emitLoginEvent = options.emitLoginEvent;
    this.log = options.log ?? ((message) => console.warn(`[cotask] ${message}`));
    this.settingsRepo = createSettingsRepo(this.appDb);
  }

  private readStoredRuntimeEntries(): Record<string, unknown> {
    if (!this.appDb.db) return {};
    const raw = this.settingsRepo.get(RUNTIME_SETTINGS_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const providers = (raw as Record<string, unknown>)['providers'];
    if (!providers || typeof providers !== 'object' || Array.isArray(providers)) return {};
    return { ...(providers as Record<string, unknown>) };
  }

  getRuntimeSettings(providerId: ExternalAgentProviderId): ExternalAgentRuntimeSettings {
    const provider = this.provider(providerId);
    const raw = this.readStoredRuntimeEntries()[provider.id];
    const parsed = runtimeEntrySchema.safeParse(raw);
    return {
      providerId: provider.id,
      ...(parsed.success ? parsed.data : DEFAULT_RUNTIME_ENTRY)
    };
  }

  getStoredRuntimeSettings(providerId: ExternalAgentProviderId): ExternalAgentRuntimeSettings | null {
    const provider = this.provider(providerId);
    const raw = this.readStoredRuntimeEntries()[provider.id];
    if (raw === undefined) return null;
    const parsed = runtimeEntrySchema.safeParse(raw);
    if (!parsed.success) return null;
    return { providerId: provider.id, ...parsed.data };
  }

  async listModels(
    providerId: ExternalAgentProviderId
  ): Promise<{ models: ExternalAgentModelOption[] }> {
    const provider = this.provider(providerId);
    const inFlight = this.modelListInFlight.get(provider.id);
    if (inFlight) return inFlight;
    const task = this.runListModels(provider);
    const tracked = task.finally(() => {
      if (this.modelListInFlight.get(provider.id) === tracked) {
        this.modelListInFlight.delete(provider.id);
      }
    });
    this.modelListInFlight.set(provider.id, tracked);
    return tracked;
  }

  private async runListModels(
    provider: ExternalAgentProviderDefinition
  ): Promise<{ models: ExternalAgentModelOption[] }> {
    let record = this.recordOrNull(provider.id);
    if (!record || record.detectedAt === null) {
      await this.detect(provider.id, { force: false });
      record = this.recordOrNull(provider.id);
    }
    const launcher = record ? parseLauncher(record.launcherJson) : null;
    if (!launcher) {
      const reason =
        record?.status === 'unsupported'
          ? `${provider.name} 启动器不受支持`
          : `未检测到可用的 ${provider.name} CLI`;
      throw new AppError('CONFLICT', `${reason}，无法读取模型列表`);
    }
    const cwd = this.cacheDir
      ? path.join(this.cacheDir, 'models')
      : path.join(tmpdir(), 'cotask-external-agent-models');
    const settings = this.getStoredRuntimeSettings(provider.id);
    const timeoutMs =
      settings?.startupTimeoutSeconds != null
        ? settings.startupTimeoutSeconds * 1000
        : undefined;
    let host: AcpHostSession | null = null;
    try {
      mkdirSync(cwd, { recursive: true });
      const spec = buildProviderAcpSpawnSpec(provider.id, launcher);
      host = await spawnProviderAcpAgent(provider.id, {
        command: spec.command,
        args: spec.args,
        cwd,
        workspaceRoot: cwd,
        env: spec.env,
        ...(timeoutMs !== undefined ? { requestTimeoutMs: timeoutMs } : {})
      });
      const snapshot = await host.initialize(timeoutMs !== undefined ? { timeoutMs } : {});
      const created = await host.newSession({
        cwd,
        mcpServers: [],
        ...(timeoutMs !== undefined ? { timeoutMs } : {})
      });
      const models = extractModelOptions(created);
      if (snapshot.sessionCapabilities.close) {
        try {
          await host.closeSession(created.sessionId, timeoutMs !== undefined ? { timeoutMs } : {});
        } catch {
          // Closing the temporary probe session is best-effort.
        }
      }
      return { models };
    } catch (error) {
      const detail =
        error instanceof AppError
          ? error.message
          : error instanceof Error
            ? error.message
            : String(error);
      throw new AppError('INTERNAL', `读取模型列表失败：${sanitizeFailureMessage(provider, detail)}`, {
        cause: error
      });
    } finally {
      if (host) await host.dispose().catch(() => undefined);
    }
  }

  setRuntimeSettings(input: ExternalAgentRuntimeSettings): ExternalAgentRuntimeSettings {
    const parsed = externalAgentRuntimeSettingsSchema.safeParse(input);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', '外部智能体运行设置校验失败');
    }
    const provider = this.provider(parsed.data.providerId);
    const entry: RuntimeEntry = {
      defaultModel: parsed.data.defaultModel,
      effort: parsed.data.effort,
      startupTimeoutSeconds: parsed.data.startupTimeoutSeconds
    };
    const providers = this.readStoredRuntimeEntries();
    providers[provider.id] = entry;
    this.settingsRepo.set(
      RUNTIME_SETTINGS_KEY,
      { providers },
      this.now()
    );
    return { providerId: provider.id, ...entry };
  }

  private provider(providerId: ExternalAgentProviderId): ExternalAgentProviderDefinition {
    const provider = getExternalAgentProvider(providerId);
    if (!provider) {
      throw new AppError('VALIDATION_FAILED', '未知的外部智能体');
    }
    return provider;
  }

  private resolveLatestVersionUrl(providerId: ExternalAgentProviderId): string {
    const scoped = this.latestVersionUrls?.[providerId];
    if (scoped) return scoped;
    if (providerId === 'qoder-cn' && this.latestVersionUrl) return this.latestVersionUrl;
    return latestVersionUrlForProvider(providerId);
  }

  private recordOrNull(providerId: ExternalAgentProviderId): ExternalAgentRecord | null {
    return this.appDb.status === 'ready' ? getExternalAgentRecord(this.appDb, providerId) ?? null : null;
  }

  private toDto(
    provider: ExternalAgentProviderDefinition,
    record: ExternalAgentRecord
  ): ExternalAgentDto {
    const launcher = parseLauncher(record.launcherJson);
    const summary = launcherSummary(launcher);
    return {
      providerId: provider.id,
      name: provider.name,
      description: provider.description,
      status: normalizeStatus(record.status),
      enabled: record.enabled,
      executablePath: record.executablePath,
      configuredPath: record.configuredPath,
      ...summary,
      version: record.version,
      installChannel:
        record.installChannel === 'native' ||
        record.installChannel === 'npm' ||
        record.installChannel === 'manual'
          ? record.installChannel
          : 'unknown',
      loggedIn: record.loggedIn,
      accountLabel: null,
      latestVersion: record.latestVersion,
      updateStatus: normalizeUpdateStatus(record.updateStatus),
      updateCheckedAt: record.updateCheckedAt,
      updateMessage: record.updateMessage,
      updateCommand: provider.updateCommand,
      detectedAt: record.detectedAt,
      lastVerifiedAt: record.lastVerifiedAt,
      acpReady: record.acpReady,
      lastError: record.lastError,
      acpSupported: true,
      loginMode: provider.loginMode,
      loginCommand: provider.loginCommand,
      logoutMode: provider.logoutMode,
      logoutCommand: provider.logoutCommand,
      installInstructions: provider.installInstructions,
      updatedAt: record.updatedAt
    };
  }

  private syncInternalAgent(provider: ExternalAgentProviderDefinition, record: ExternalAgentRecord): void {
    if (this.appDb.status !== 'ready') return;
    const launcher = parseLauncher(record.launcherJson);
    const installed =
      record.status === 'installed' || record.status === 'needs_login' || record.status === 'ready';
    const agentId = externalAgentsAgentId(provider.id);
    const spawnSpec = launcher ? buildProviderAcpSpawnSpec(provider.id, launcher) : null;
    const command = spawnSpec?.command ?? '';
    const args = spawnSpec?.args ?? [];
    syncExternalAgentAgentRecord(this.appDb, {
      id: agentId,
      workspaceId: this.workspaceId,
      name: provider.name,
      command: command.length > 0 ? command : fallbackLaunchCommand(provider),
      args,
      enabled: record.enabled && installed && launcher !== null
    }, this.now());
  }

  private emitChanged(): void {
    this.quotaCache.clear();
    try {
      this.broadcastScopes(['agents']);
    } catch (error) {
      this.log(`external agents broadcast failed: ${error instanceof Error ? error.name : 'unknown'}`);
    }
  }

  list(): { agents: ExternalAgentDto[] } {
    const nowIso = this.now().toISOString();
    const agents = listExternalAgentProviders().map((provider) => {
      const record = this.recordOrNull(provider.id) ?? defaultRecord(provider.id, nowIso);
      return this.toDto(provider, record);
    });
    return { agents };
  }

  async getQuotas(): Promise<ExternalAgentQuotaListOutput> {
    const nowIso = this.now().toISOString();
    const providers = listExternalAgentProviders().filter((provider) => {
      const record = this.recordOrNull(provider.id) ?? defaultRecord(provider.id, nowIso);
      return record.enabled && isInstalledStatus(record.status);
    });
    const quotas = await Promise.all(
      providers.map((provider) => this.getProviderQuota(provider))
    );
    return { quotas };
  }

  private quotaDefaultUnit(providerId: ExternalAgentProviderId): string {
    return providerId === 'qoder-cn' ? 'Credits' : '积分';
  }

  private getProviderQuota(
    provider: ExternalAgentProviderDefinition
  ): Promise<ExternalAgentQuotaDto> {
    const nowMs = this.now().getTime();
    const cached = this.quotaCache.get(provider.id);
    if (cached && cached.expiresAt > nowMs) {
      return Promise.resolve(cached.quota);
    }
    const inFlight = this.quotaInFlight.get(provider.id);
    if (inFlight) return inFlight;
    const record =
      this.recordOrNull(provider.id) ?? defaultRecord(provider.id, this.now().toISOString());
    const task = this.runQuotaProbe(provider, record)
      .then((quota) => {
        this.quotaCache.set(provider.id, {
          expiresAt: this.now().getTime() + this.quotaCacheTtlMs,
          quota
        });
        return quota;
      })
      .finally(() => {
        if (this.quotaInFlight.get(provider.id) === task) {
          this.quotaInFlight.delete(provider.id);
        }
      });
    this.quotaInFlight.set(provider.id, task);
    return task;
  }

  private async runQuotaProbe(
    provider: ExternalAgentProviderDefinition,
    record: ExternalAgentRecord
  ): Promise<ExternalAgentQuotaDto> {
    const defaultUnit = this.quotaDefaultUnit(provider.id);
    const toDto = (result: ExternalAgentQuotaProbeResult): ExternalAgentQuotaDto => ({
      providerId: provider.id,
      unit: result.unit,
      total: result.total,
      remaining: result.remaining,
      remainingPercent: result.remainingPercent,
      status: result.status,
      reason: result.reason,
      updatedAt: this.now().toISOString()
    });
    if (provider.id !== 'doubao') {
      if (record.status === 'needs_login' || record.loggedIn === false) {
        return toDto(unavailableQuota(defaultUnit, `请先登录 ${provider.name}`));
      }
    }
    const launcher = parseLauncher(record.launcherJson);
    if (!launcher) {
      return toDto(unavailableQuota(defaultUnit, `未检测到可用的 ${provider.name} CLI`));
    }
    try {
      let result: ExternalAgentQuotaProbeResult;
      if (provider.id === 'qoder-cn') {
        result = await probeQoderCnQuota({
          launcher,
          ...(this.env ? { env: this.env } : {}),
          ...(this.platform ? { platform: this.platform } : {}),
          cwd: this.cacheDir
            ? path.join(this.cacheDir, 'quota')
            : path.join(tmpdir(), 'cotask-external-agent-quota')
        });
      } else if (provider.id === 'workbuddy') {
        if (this.workBuddyQuotaBaseUrl === null) {
          result = unavailableQuota('积分', '测试环境未配置额度服务');
        } else {
          result = await probeWorkBuddyQuota({
            ...(this.env ? { env: this.env } : {}),
            ...(this.platform ? { platform: this.platform } : {}),
            ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
            ...(typeof this.workBuddyQuotaBaseUrl === 'string'
              ? { baseUrl: this.workBuddyQuotaBaseUrl }
              : {})
          });
        }
      } else {
        result = await probeDoubaoQuota();
      }
      return toDto(result);
    } catch {
      return toDto(unavailableQuota(defaultUnit, `暂时无法获取 ${provider.name} 额度`));
    }
  }

  private async settleDetect(providerId: ExternalAgentProviderId): Promise<void> {
    const inFlight = this.detectInFlight.get(providerId);
    if (!inFlight) return;
    try {
      await inFlight.promise;
    } catch {
      // Detection persistence failures are rethrown to explicit callers; update checks proceed from latest state.
    }
  }

  private async runDetect(
    provider: ExternalAgentProviderDefinition,
    configuredPath: string | null
  ): Promise<ExternalAgentDto> {
    let detection: ExternalAgentDetection;
    try {
      detection = await this.detectImpl({
        providerId: provider.id,
        configuredPath,
        ...(this.env ? { env: this.env } : {}),
        ...(this.platform ? { platform: this.platform } : {}),
        ...(this.cacheDir ? { cwd: this.cacheDir } : {}),
        ...(this.runCommand ? { runCommand: this.runCommand } : {}),
        now: this.now
      });
    } catch (error) {
      detection = {
        status: 'unsupported',
        executablePath: null,
        launcher: null,
        version: null,
        installChannel: 'unknown',
        loggedIn: null,
        lastError: `检测失败：${error instanceof Error ? error.message : String(error)}`.slice(0, 400),
        detectedAt: this.now().toISOString()
      };
    }
    const now = this.now();
    const nowIso = now.toISOString();
    const latest = this.appDb.status === 'ready' ? this.recordOrNull(provider.id) : null;
    if (latest && (latest.configuredPath ?? null) !== configuredPath) {
      return this.toDto(provider, latest);
    }
    const base = latest ?? defaultRecord(provider.id, nowIso);
    const previousLauncher = JSON.stringify(base.launcherJson ?? null);
    const nextLauncher = detection.launcher
      ? {
          kind: detection.launcher.kind,
          command: detection.launcher.command,
          args: detection.launcher.args,
          installChannel: detection.launcher.installChannel,
          ...(detection.launcher.entryPath ? { entryPath: detection.launcher.entryPath } : {})
        }
      : null;
    const launcherChanged = previousLauncher !== JSON.stringify(nextLauncher);
    const versionChanged = base.version !== detection.version;
    const installed =
      detection.status === 'installed' ||
      detection.status === 'needs_login' ||
      detection.status === 'ready';
    const updateReset = !installed || versionChanged;
    const row: ExternalAgentRecord = {
      ...base,
      configuredPath,
      status: detection.status,
      executablePath: detection.executablePath,
      launcherJson: nextLauncher,
      version: detection.version,
      installChannel: detection.installChannel,
      loggedIn: detection.loggedIn,
      accountLabel: null,
      latestVersion: updateReset ? null : base.latestVersion,
      updateStatus: updateReset ? 'unknown' : base.updateStatus,
      updateCheckedAt: updateReset ? null : base.updateCheckedAt,
      updateMessage: updateReset ? null : base.updateMessage,
      detectedAt: detection.detectedAt,
      lastVerifiedAt: launcherChanged || versionChanged ? null : base.lastVerifiedAt,
      acpReady: launcherChanged || versionChanged ? null : base.acpReady,
      lastError: detection.lastError,
      updatedAt: nowIso
    };
    if (this.appDb.status === 'ready') {
      saveExternalAgentRecord(this.appDb, row);
      this.syncInternalAgent(provider, row);
    }
    this.lastDetectedAt.set(provider.id, now.getTime());
    this.emitChanged();
    return this.toDto(provider, row);
  }

  async detect(
    providerId: ExternalAgentProviderId,
    options: { force?: boolean } = {}
  ): Promise<ExternalAgentDto> {
    const provider = this.provider(providerId);
    for (;;) {
      const existing = this.recordOrNull(providerId);
      const targetPath = existing?.configuredPath ?? null;
      const inFlight = this.detectInFlight.get(providerId);
      if (inFlight) {
        if (inFlight.configuredPath === targetPath) return inFlight.promise;
        try {
          await inFlight.promise;
        } catch {
          // Retry against the current configured path after a failed stale detection.
        }
        continue;
      }
      const lastAt = this.lastDetectedAt.get(providerId);
      if (
        !options.force &&
        existing &&
        lastAt !== undefined &&
        this.now().getTime() - lastAt < DETECT_COOLDOWN_MS
      ) {
        return this.toDto(provider, existing);
      }
      const entry: DetectInFlightEntry = {
        configuredPath: targetPath,
        promise: this.runDetect(provider, targetPath)
      };
      void entry.promise
        .finally(() => {
          if (this.detectInFlight.get(providerId) === entry) {
            this.detectInFlight.delete(providerId);
          }
        })
        .catch(() => undefined);
      this.detectInFlight.set(providerId, entry);
      return entry.promise;
    }
  }

  async detectAll(options: { force?: boolean } = {}): Promise<{ agents: ExternalAgentDto[] }> {
    const agents: ExternalAgentDto[] = [];
    for (const provider of listExternalAgentProviders()) {
      agents.push(await this.detect(provider.id, options));
    }
    return { agents };
  }

  async checkUpdates(providerId: ExternalAgentProviderId): Promise<ExternalAgentDto> {
    const provider = this.provider(providerId);
    const inFlight = this.updateInFlight.get(providerId);
    if (inFlight) return inFlight;
    const task = (async (): Promise<ExternalAgentDto> => {
      const computeFor = async (base: ExternalAgentRecord) => {
        const status = normalizeStatus(base.status);
        const launcher = parseLauncher(base.launcherJson);
        if (status === 'installed' || status === 'needs_login' || status === 'ready') {
          return checkQoderCnUpdate({
            currentVersion: base.version,
            launcherKind: launcher?.kind ?? null,
            installChannel: base.installChannel,
            ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
            latestVersionUrl: this.resolveLatestVersionUrl(provider.id),
            updateCommand: provider.updateCommand
          });
        }
        return {
          updateStatus: 'unknown' as const,
          latestVersion: null,
          updateMessage: null
        };
      };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await this.settleDetect(providerId);
        let record = this.recordOrNull(providerId);
        if (!record || record.detectedAt === null) {
          await this.detect(providerId, { force: false });
          await this.settleDetect(providerId);
          record = this.recordOrNull(providerId);
        }
        const base = record ?? defaultRecord(providerId, this.now().toISOString());
        const identity = targetIdentity(base);
        const result = await computeFor(base);
        const nowIso = this.now().toISOString();
        if (this.appDb.status === 'ready') {
          const latest = this.recordOrNull(providerId);
          if (latest && targetIdentity(latest) !== identity) {
            if (attempt === 0) continue;
            return this.toDto(provider, latest);
          }
          const target = latest ?? base;
          const row: ExternalAgentRecord = {
            ...target,
            latestVersion: result.latestVersion,
            updateStatus: result.updateStatus,
            updateCheckedAt: nowIso,
            updateMessage: result.updateMessage,
            updatedAt: nowIso
          };
          saveExternalAgentRecord(this.appDb, row);
          this.emitChanged();
          return this.toDto(provider, row);
        }
        const row: ExternalAgentRecord = {
          ...base,
          latestVersion: result.latestVersion,
          updateStatus: result.updateStatus,
          updateCheckedAt: nowIso,
          updateMessage: result.updateMessage,
          updatedAt: nowIso
        };
        this.emitChanged();
        return this.toDto(provider, row);
      }
      const fallback = this.recordOrNull(providerId) ?? defaultRecord(providerId, this.now().toISOString());
      return this.toDto(provider, fallback);
    })().finally(() => {
      this.updateInFlight.delete(providerId);
    });
    this.updateInFlight.set(providerId, task);
    return task;
  }

  async checkUpdatesAll(): Promise<{ agents: ExternalAgentDto[] }> {
    const agents: ExternalAgentDto[] = [];
    for (const provider of listExternalAgentProviders()) {
      agents.push(await this.checkUpdates(provider.id));
    }
    return { agents };
  }

  async setEnabled(
    providerId: ExternalAgentProviderId,
    enabled: boolean
  ): Promise<ExternalAgentDto> {
    const provider = this.provider(providerId);
    let record = this.recordOrNull(providerId);
    if (!record) {
      await this.detect(providerId, { force: true });
      record = this.recordOrNull(providerId);
    }
    const nowIso = this.now().toISOString();
    const row: ExternalAgentRecord = {
      ...(record ?? defaultRecord(providerId, nowIso)),
      enabled,
      updatedAt: nowIso
    };
    if (this.appDb.status === 'ready') {
      saveExternalAgentRecord(this.appDb, row);
      this.syncInternalAgent(provider, row);
    }
    this.emitChanged();
    return this.toDto(provider, row);
  }

  async setExecutablePath(
    providerId: ExternalAgentProviderId,
    executablePath: string | null
  ): Promise<ExternalAgentDto> {
    const nowIso = this.now().toISOString();
    const existing = this.recordOrNull(providerId) ?? defaultRecord(providerId, nowIso);
    const row: ExternalAgentRecord = {
      ...existing,
      configuredPath: executablePath,
      updatedAt: nowIso
    };
    if (this.appDb.status === 'ready') saveExternalAgentRecord(this.appDb, row);
    return this.detect(providerId, { force: true });
  }

  async verify(providerId: ExternalAgentProviderId): Promise<ExternalAgentDto> {
    const provider = this.provider(providerId);
    await this.detect(providerId, { force: true });
    const record = this.recordOrNull(providerId) ?? defaultRecord(providerId, this.now().toISOString());
    const checkedAt = this.now().toISOString();
    const launcher = parseLauncher(record.launcherJson);
    if (!launcher) {
      const latest = this.appDb.status === 'ready' ? this.recordOrNull(providerId) : null;
      const base = latest ?? record;
      const row: ExternalAgentRecord = {
        ...base,
        acpReady: false,
        lastVerifiedAt: checkedAt,
        lastError: base.lastError ?? `未检测到可用的 ${provider.name} CLI`,
        updatedAt: checkedAt
      };
      if (this.appDb.status === 'ready') saveExternalAgentRecord(this.appDb, row);
      this.emitChanged();
      return this.toDto(provider, row);
    }
    this.syncInternalAgent(provider, record);
    const identity = targetIdentity(record);
    const agentId = externalAgentsAgentId(provider.id);
    let acpReady: boolean;
    let lastError: string | null;
    try {
      await this.probeAgent(agentId);
      acpReady = true;
      lastError = null;
    } catch (error) {
      acpReady = false;
      lastError = sanitizeFailureMessage(
        provider,
        error instanceof AppError ? error.message : error instanceof Error ? error.message : String(error)
      );
    }
    const verifiedAt = this.now().toISOString();
    if (this.appDb.status === 'ready') {
      const latest = this.recordOrNull(providerId);
      if (latest && targetIdentity(latest) !== identity) {
        return this.toDto(provider, latest);
      }
      const target = latest ?? record;
      const row: ExternalAgentRecord = {
        ...target,
        acpReady,
        lastVerifiedAt: verifiedAt,
        lastError,
        updatedAt: verifiedAt
      };
      saveExternalAgentRecord(this.appDb, row);
      this.emitChanged();
      return this.toDto(provider, row);
    }
    const row: ExternalAgentRecord = {
      ...record,
      acpReady,
      lastVerifiedAt: verifiedAt,
      lastError,
      updatedAt: verifiedAt
    };
    this.emitChanged();
    return this.toDto(provider, row);
  }

  private requireInstalledLauncher(
    provider: ExternalAgentProviderDefinition,
    providerId: ExternalAgentProviderId,
    actionLabel: string
  ): { record: ExternalAgentRecord; launcher: ExternalAgentLauncher } {
    const record = this.recordOrNull(providerId);
    const launcher = record ? parseLauncher(record.launcherJson) : null;
    if (!record || !launcher || !isInstalledStatus(record.status)) {
      throw new AppError('CONFLICT', `未检测到可用的 ${provider.name} CLI，无法${actionLabel}`);
    }
    return { record, launcher };
  }

  private bumpLoginEpoch(providerId: ExternalAgentProviderId): number {
    const next = (this.loginEpochs.get(providerId) ?? 0) + 1;
    this.loginEpochs.set(providerId, next);
    return next;
  }

  private isLoginEpoch(providerId: ExternalAgentProviderId, epoch: number): boolean {
    return (this.loginEpochs.get(providerId) ?? 0) === epoch;
  }

  private currentLoginState(providerId: ExternalAgentProviderId): ExternalAgentLoginState {
    return (
      this.loginStates.get(providerId) ?? {
        providerId,
        state: 'idle',
        loginUrl: null,
        message: null
      }
    );
  }

  private setLoginState(
    providerId: ExternalAgentProviderId,
    patch: {
      state: ExternalAgentLoginState['state'];
      loginUrl: string | null;
      message: string | null;
    }
  ): ExternalAgentLoginState {
    const next: ExternalAgentLoginState = { providerId, ...patch };
    this.loginStates.set(providerId, next);
    try {
      this.emitLoginEvent?.(next);
    } catch (error) {
      this.log(`external agent login event failed: ${error instanceof Error ? error.name : 'unknown'}`);
    }
    return next;
  }

  private async probeLoginStatus(
    providerId: ExternalAgentProviderId,
    launcher: ExternalAgentLauncher
  ): Promise<boolean | null> {
    try {
      return await probeExternalAgentLoginStatus({
        providerId,
        launcher,
        ...(this.env ? { env: this.env } : {}),
        ...(this.platform ? { platform: this.platform } : {}),
        ...(this.cacheDir ? { cwd: this.cacheDir } : {}),
        ...(this.runCommand ? { runCommand: this.runCommand } : {})
      });
    } catch (error) {
      this.log(`external agent status probe failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return null;
    }
  }

  private killRunChild(run: LoginRun): Promise<void> {
    if (run.killPromise) return run.killPromise;
    run.killPromise = (async () => {
      if (run.host) {
        try {
          await run.host.dispose();
        } catch {
          // Host teardown is best effort.
        }
        run.resolveExited();
      } else if (run.child) {
        const child = run.child;
        const pid = child.pid;
        if (pid !== undefined) {
          try {
            await killProcessTree(pid, child);
          } catch {
            try {
              child.kill('SIGKILL');
            } catch {
              // Already gone.
            }
          }
        }
      } else {
        run.resolveExited();
      }
      await Promise.race([run.exited, delay(1500)]);
    })();
    return run.killPromise;
  }

  private abortLoginRun(
    run: LoginRun,
    state: 'failed' | 'cancelled',
    message: string
  ): ExternalAgentLoginState {
    if (!run.finalized) {
      run.finalized = true;
      run.cancelRequested = state === 'cancelled';
      if (run.timer) {
        clearTimeout(run.timer);
        run.timer = null;
      }
      this.bumpLoginEpoch(run.providerId);
      if (this.loginRuns.get(run.providerId) === run) {
        this.loginRuns.delete(run.providerId);
      }
    }
    const next = this.setLoginState(run.providerId, { state, loginUrl: null, message });
    const termination = this.killRunChild(run)
      .catch(() => undefined)
      .finally(() => {
        if (this.loginTerminations.get(run.providerId) === termination) {
          this.loginTerminations.delete(run.providerId);
        }
      });
    this.loginTerminations.set(run.providerId, termination);
    void termination;
    return next;
  }

  private async finalizeLoginRun(
    run: LoginRun,
    outcome: 'exited' | 'error',
    exitCode: number | null
  ): Promise<void> {
    if (run.finalized) return;
    run.finalized = true;
    if (run.timer) {
      clearTimeout(run.timer);
      run.timer = null;
    }
    const providerId = run.providerId;
    const provider = this.provider(providerId);
    const messages = loginMessagesFor(provider);
    if (this.loginRuns.get(providerId) === run) {
      this.loginRuns.delete(providerId);
    }
    if (outcome === 'error' || exitCode !== 0) {
      this.setLoginState(providerId, {
        state: 'failed',
        loginUrl: null,
        message: messages.failed
      });
      return;
    }
    const probed = await this.probeLoginStatus(providerId, run.launcher);
    if (this.disposed || !this.isLoginEpoch(providerId, run.epoch)) return;
    const latest = this.recordOrNull(providerId);
    if (latest && targetIdentity(latest) === run.targetIdentity) {
      const nowIso = this.now().toISOString();
      const nextStatus = statusForLogin(probed);
      const authChanged = latest.loggedIn !== probed || normalizeStatus(latest.status) !== nextStatus;
      const row: ExternalAgentRecord = {
        ...latest,
        status: nextStatus,
        loggedIn: probed,
        accountLabel: null,
        acpReady: authChanged && probed === true ? null : latest.acpReady,
        lastVerifiedAt: authChanged && probed === true ? null : latest.lastVerifiedAt,
        lastError: probed === null ? '无法确认登录状态（CLI 状态探测失败）' : null,
        updatedAt: nowIso
      };
      if (this.appDb.status === 'ready') {
        saveExternalAgentRecord(this.appDb, row);
        this.syncInternalAgent(provider, row);
      }
      this.emitChanged();
    }
    if (probed === true) {
      this.setLoginState(providerId, {
        state: 'succeeded',
        loginUrl: null,
        message: '登录成功，已更新登录状态。'
      });
    } else if (probed === false) {
      this.setLoginState(providerId, {
        state: 'failed',
        loginUrl: null,
        message: messages.incomplete
      });
    } else {
      this.setLoginState(providerId, {
        state: 'failed',
        loginUrl: null,
        message: '登录命令已结束，但无法确认登录状态，请重试检测。'
      });
    }
  }

  async checkLogin(providerId: ExternalAgentProviderId): Promise<ExternalAgentDto> {
    const provider = this.provider(providerId);
    const { record, launcher } = this.requireInstalledLauncher(provider, providerId, '检测登录状态');
    const identity = targetIdentity(record);
    const probed = await this.probeLoginStatus(providerId, launcher);
    const latest = this.recordOrNull(providerId);
    if (latest && targetIdentity(latest) !== identity) {
      return this.toDto(provider, latest);
    }
    const base = latest ?? record;
    const nowIso = this.now().toISOString();
    const row: ExternalAgentRecord = {
      ...base,
      status: statusForLogin(probed),
      loggedIn: probed,
      accountLabel: null,
      lastError: probed === null ? '无法确认登录状态（CLI 状态探测失败）' : null,
      updatedAt: nowIso
    };
    if (this.appDb.status === 'ready') {
      saveExternalAgentRecord(this.appDb, row);
      this.syncInternalAgent(provider, row);
    }
    this.emitChanged();
    return this.toDto(provider, row);
  }

  getLoginState(providerId: ExternalAgentProviderId): ExternalAgentLoginState {
    this.provider(providerId);
    return this.currentLoginState(providerId);
  }

  getActiveLoginUrl(providerId: ExternalAgentProviderId): string | null {
    this.provider(providerId);
    const state = this.currentLoginState(providerId);
    if (state.state !== 'starting' && state.state !== 'waiting') return null;
    if (!state.loginUrl) return null;
    return normalizeAllowedExternalAgentLoginUrl(providerId, state.loginUrl);
  }

  private ensureLoginCwd(): string {
    const cwd = this.cacheDir
      ? path.join(this.cacheDir, 'login')
      : path.join(tmpdir(), 'cotask-external-agent-login');
    try {
      mkdirSync(cwd, { recursive: true });
      if (!statSync(cwd).isDirectory()) throw new Error('登录工作目录不是目录');
      return cwd;
    } catch (error) {
      throw new AppError('INTERNAL', '登录工作目录不可用，无法启动登录', { cause: error });
    }
  }

  private armLoginTimer(run: LoginRun, message: string): void {
    const timer = setTimeout(() => {
      if (run.finalized) return;
      this.abortLoginRun(run, 'failed', message);
    }, Math.max(1, this.loginTimeoutMs));
    timer.unref?.();
    run.timer = timer;
  }

  private async startWorkBuddyLogin(
    provider: ExternalAgentProviderDefinition,
    record: ExternalAgentRecord,
    launcher: ExternalAgentLauncher
  ): Promise<{ login: ExternalAgentLoginState }> {
    const messages = loginMessagesFor(provider);
    let spec: ReturnType<typeof buildProviderAcpSpawnSpec>;
    try {
      spec = buildProviderAcpSpawnSpec(provider.id, launcher);
    } catch (error) {
      throw new AppError('CONFLICT', `${provider.name} 启动器不受支持，无法登录`, { cause: error });
    }
    const cwd = this.ensureLoginCwd();
    const epoch = this.bumpLoginEpoch(provider.id);
    const identity = targetIdentity(record);
    this.setLoginState(provider.id, {
      state: 'starting',
      loginUrl: null,
      message: '正在启动登录流程…'
    });
    let resolveExited!: () => void;
    const exited = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });
    const run: LoginRun = {
      providerId: provider.id,
      launcher,
      child: null,
      host: null,
      epoch,
      targetIdentity: identity,
      output: '',
      loginUrl: null,
      timer: null,
      finalized: false,
      cancelRequested: false,
      exited,
      resolveExited,
      killPromise: null
    };
    this.loginRuns.set(provider.id, run);
    this.armLoginTimer(run, messages.timeout);
    let host: AcpHostSession;
    try {
      host = await spawnProviderAcpAgent(provider.id, {
        command: spec.command,
        args: spec.args,
        cwd,
        workspaceRoot: cwd,
        env: buildSanitizedCommandEnv(this.env, spec.env),
        clientCapabilities: {
          elicitation: { form: {}, url: {} }
        } as unknown as AcpClientCapabilities,
        handlers: {
          createElicitation: async () => ({ action: 'decline' as const }),
          requestPermission: async () => ({ outcome: { outcome: 'cancelled' as const } })
        }
      });
    } catch {
      if (!run.finalized) {
        run.finalized = true;
        if (run.timer) {
          clearTimeout(run.timer);
          run.timer = null;
        }
        if (this.loginRuns.get(provider.id) === run) this.loginRuns.delete(provider.id);
        resolveExited();
        this.setLoginState(provider.id, {
          state: 'failed',
          loginUrl: null,
          message: messages.failed
        });
      }
      return { login: this.currentLoginState(provider.id) };
    }
    if (run.finalized) {
      await host.dispose().catch(() => undefined);
      return { login: this.currentLoginState(provider.id) };
    }
    run.host = host;
    let finishing = false;
    host.onAgentNotification(({ method, params }) => {
      if (run.finalized || run.loginUrl) return;
      if (method !== '_codebuddy.ai/authUrl') return;
      if (!params || typeof params !== 'object' || Array.isArray(params)) return;
      const rawUrl = (params as Record<string, unknown>)['authUrl'];
      if (typeof rawUrl !== 'string') return;
      const normalized = normalizeAllowedExternalAgentLoginUrl(provider.id, rawUrl);
      if (!normalized) return;
      run.loginUrl = normalized;
      this.setLoginState(provider.id, {
        state: 'waiting',
        loginUrl: normalized,
        message: messages.waiting
      });
    });
    host.onExit(() => {
      resolveExited();
      if (!finishing && !run.finalized) {
        void this.finalizeLoginRun(run, 'error', null);
      }
    });
    void (async () => {
      let outcome: 'exited' | 'error';
      try {
        const snapshot = await host.initialize();
        if (run.finalized) return;
        const internalMethod = snapshot.authMethods.find((method) => method.id === 'internal');
        if (!internalMethod) throw new Error('internal auth method unavailable');
        await host.authenticate('internal');
        if (run.finalized) return;
        outcome = 'exited';
      } catch {
        outcome = 'error';
      }
      finishing = true;
      await host.dispose().catch(() => undefined);
      resolveExited();
      if (!run.finalized) {
        if (outcome === 'exited') {
          void this.finalizeLoginRun(run, 'exited', 0);
        } else {
          void this.finalizeLoginRun(run, 'error', null);
        }
      }
    })();
    return { login: this.currentLoginState(provider.id) };
  }

  async startLogin(providerId: ExternalAgentProviderId): Promise<{ login: ExternalAgentLoginState }> {
    const provider = this.provider(providerId);
    const pendingTermination = this.loginTerminations.get(providerId);
    if (pendingTermination) {
      await pendingTermination.catch(() => undefined);
    }
    const active = this.loginRuns.get(providerId);
    if (active && !active.finalized) {
      return { login: this.currentLoginState(providerId) };
    }
    const { record, launcher } = this.requireInstalledLauncher(provider, providerId, '登录');
    if (record.loggedIn === true) {
      return {
        login: this.setLoginState(providerId, {
          state: 'succeeded',
          loginUrl: null,
          message: '当前已登录；如需切换账号，请先退出登录。'
        })
      };
    }
    if (provider.loginMode === 'terminal') {
      throw new AppError(
        'CONFLICT',
        `${provider.name} CLI 请在终端运行 ${provider.loginCommand ?? `${provider.id} login`} 完成登录`
      );
    }
    if (provider.id === 'workbuddy') {
      return this.startWorkBuddyLogin(provider, record, launcher);
    }
    const messages = loginMessagesFor(provider);
    let spec: ReturnType<typeof buildQoderCnLoginSpec>;
    try {
      spec = buildQoderCnLoginSpec(launcher);
    } catch (error) {
      throw new AppError('CONFLICT', `${provider.name} 启动器不受支持，无法登录`, { cause: error });
    }
    const cwd = this.ensureLoginCwd();
    const epoch = this.bumpLoginEpoch(providerId);
    const identity = targetIdentity(record);
    this.setLoginState(providerId, {
      state: 'starting',
      loginUrl: null,
      message: '正在启动登录流程…'
    });
    let child: ChildProcess;
    try {
      child = spawn(spec.command, spec.args, {
        env: buildSanitizedCommandEnv(this.env, spec.env),
        cwd,
        detached: process.platform !== 'win32',
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch {
      return {
        login: this.setLoginState(providerId, {
          state: 'failed',
          loginUrl: null,
          message: messages.failed
        })
      };
    }
    let resolveExited!: () => void;
    const exited = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });
    const run: LoginRun = {
      providerId,
      launcher,
      child,
      host: null,
      epoch,
      targetIdentity: identity,
      output: '',
      loginUrl: null,
      timer: null,
      finalized: false,
      cancelRequested: false,
      exited,
      resolveExited,
      killPromise: null
    };
    this.loginRuns.set(providerId, run);
    const appendOutput = (chunk: Buffer): void => {
      if (run.finalized || run.loginUrl) return;
      run.output += chunk.toString('utf8');
      if (run.output.length > LOGIN_OUTPUT_CAP) {
        run.output = run.output.slice(-LOGIN_OUTPUT_CAP);
      }
      const url = extractQoderCnLoginUrl(run.output);
      if (url && !run.finalized) {
        run.loginUrl = url;
        this.setLoginState(providerId, {
          state: 'waiting',
          loginUrl: url,
          message: messages.waiting
        });
      }
    };
    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);
    child.once('error', () => {
      resolveExited();
      if (!run.finalized) void this.finalizeLoginRun(run, 'error', null);
    });
    child.once('close', (code) => {
      resolveExited();
      if (!run.finalized) void this.finalizeLoginRun(run, 'exited', code);
    });
    this.armLoginTimer(run, messages.timeout);
    return { login: this.currentLoginState(providerId) };
  }

  async cancelLogin(
    providerId: ExternalAgentProviderId
  ): Promise<{ login: ExternalAgentLoginState }> {
    this.provider(providerId);
    const active = this.loginRuns.get(providerId);
    if (active && !active.finalized) {
      return { login: this.abortLoginRun(active, 'cancelled', '已取消登录。') };
    }
    const current = this.currentLoginState(providerId);
    if (current.state === 'starting' || current.state === 'waiting') {
      this.bumpLoginEpoch(providerId);
      return {
        login: this.setLoginState(providerId, {
          state: 'cancelled',
          loginUrl: null,
          message: '已取消登录。'
        })
      };
    }
    return { login: current };
  }

  async logout(providerId: ExternalAgentProviderId): Promise<ExternalAgentDto> {
    const provider = this.provider(providerId);
    const { launcher } = this.requireInstalledLauncher(provider, providerId, '退出登录');
    this.bumpLoginEpoch(providerId);
    const active = this.loginRuns.get(providerId);
    if (active && !active.finalized) {
      this.abortLoginRun(active, 'cancelled', '已取消登录。');
    } else {
      const current = this.currentLoginState(providerId);
      if (current.state === 'starting' || current.state === 'waiting') {
        this.setLoginState(providerId, {
          state: 'cancelled',
          loginUrl: null,
          message: '已取消登录。'
        });
      }
    }
    const pendingTermination = this.loginTerminations.get(providerId);
    if (pendingTermination) {
      await pendingTermination.catch(() => undefined);
    }
    const recordBefore = this.recordOrNull(providerId);
    const baseBefore = recordBefore ?? defaultRecord(providerId, this.now().toISOString());
    const identity = targetIdentity(baseBefore);
    const env = this.env ?? process.env;
    const platform = this.platform ?? process.platform;
    let logoutMode: 'files' | 'cli' | 'workbuddy-files' | 'workbuddy-acp' | 'doubao-cli';
    if (provider.id === 'qoder-cn') {
      const credentialFiles = qoderCnCredentialFilePaths(env, platform);
      try {
        for (const file of credentialFiles) {
          rmSync(file, { force: true });
        }
      } catch (error) {
        throw new AppError('INTERNAL', '退出登录失败：无法删除本机登录凭据', { cause: error });
      }
      logoutMode = 'files';
    } else if (provider.id === 'workbuddy') {
      const cwd = this.cacheDir
        ? path.join(this.cacheDir, 'login')
        : path.join(tmpdir(), 'cotask-external-agent-login');
      try {
        const result = await logoutWorkBuddyAccount({
          launcher,
          env,
          platform,
          cwd,
          timeoutMs: 8000
        });
        logoutMode = result === 'acp' ? 'workbuddy-acp' : 'workbuddy-files';
      } catch (error) {
        throw new AppError('INTERNAL', '退出登录失败：无法清除本机登录凭据', { cause: error });
      }
    } else {
      const cwd = this.cacheDir
        ? path.join(this.cacheDir, 'login')
        : path.join(tmpdir(), 'cotask-external-agent-login');
      let ok: boolean;
      try {
        ok = await logoutDoubaoAccount({
          launcher,
          env,
          platform,
          cwd,
          ...(this.runCommand ? { runCommand: this.runCommand } : {}),
          timeoutMs: 5000
        });
      } catch {
        ok = false;
      }
      if (!ok) {
        throw new AppError(
          'INTERNAL',
          '退出登录失败，请稍后重试或在终端运行 doubao logout'
        );
      }
      logoutMode = 'doubao-cli';
    }
    const probed = await this.probeLoginStatus(providerId, launcher);
    const latest = this.recordOrNull(providerId);
    if (latest && targetIdentity(latest) !== identity) {
      return this.toDto(provider, latest);
    }
    const nowIso = this.now().toISOString();
    const usedCli = logoutMode === 'workbuddy-acp' || logoutMode === 'doubao-cli';
    const lastError =
      probed === true
        ? usedCli
          ? '已退出登录，但检测到仍处于登录状态（可能由环境变量提供凭据）'
          : '已清除本机登录凭据，但检测到仍处于登录状态（可能由环境变量提供凭据）'
        : probed === null
          ? usedCli
            ? '已退出登录，但无法确认当前登录状态'
            : '已清除本机登录凭据，但无法确认当前登录状态'
          : null;
    const row: ExternalAgentRecord = {
      ...(latest ?? baseBefore),
      status: statusForLogin(probed),
      loggedIn: probed,
      accountLabel: null,
      acpReady: null,
      lastVerifiedAt: null,
      lastError,
      updatedAt: nowIso
    };
    if (this.appDb.status === 'ready') {
      saveExternalAgentRecord(this.appDb, row);
      this.syncInternalAgent(provider, row);
    }
    this.emitChanged();
    return this.toDto(provider, row);
  }

  scheduleStartupTasks(): void {
    if (this.disposed || this.startupTimer) return;
    const delay = Math.max(0, this.startupDelayMs);
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      if (this.disposed) return;
      void this.detectAll()
        .then(() => this.checkUpdatesAll())
        .catch((error) => {
          this.log(`external agents startup check failed: ${error instanceof Error ? error.name : 'unknown'}`);
        });
    }, delay);
    this.startupTimer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    for (const provider of listExternalAgentProviders()) {
      this.bumpLoginEpoch(provider.id);
    }
    for (const run of [...this.loginRuns.values()]) {
      if (run.finalized) continue;
      run.finalized = true;
      run.cancelRequested = true;
      if (run.timer) {
        clearTimeout(run.timer);
        run.timer = null;
      }
      this.loginRuns.delete(run.providerId);
      void this.killRunChild(run).catch(() => undefined);
    }
  }
}
