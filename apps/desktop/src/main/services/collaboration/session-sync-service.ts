import { mkdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import {
  AppError,
  type AgentDto,
  type SessionCancelImportInput,
  type SessionDiscoverInput,
  type SessionDiscoverOutput,
  type SessionDiscoveryBatchDto,
  type SessionDto,
  type SessionImportErrorDto,
  type SessionImportInput,
  type SessionImportOutput,
  type SessionImportResultDto,
  type SessionImportRunsInput,
  type SessionImportRunsOutput,
  type SessionImportSelection,
  type SessionManualImportInput,
  type WorkspaceChangeScope
} from '@cotask/core';
import {
  AcpHostError,
  createSessionSync,
  getSessionSyncSupport,
  isPathInside,
  normalizeSessionUpdate,
  type AcpAgentCapabilitySnapshot,
  type AcpClientHandlers,
  type AcpHostSession
} from '@cotask/acp-host';
import {
  IMPORT_CONCURRENCY,
  ImportInProgressError,
  ImportLockTable,
  REPLAY_TIMEOUT_MS,
  ReplayCollector,
  SESSION_DISCOVERY_LIMITS,
  normalizeDiscoveredSessions,
  replaySnapshotDigest,
  resolveSessionSyncCapability,
  sessionImportLockKey,
  type ImportLimits,
  type ImportLockLease,
  type ReplayCollectorSummary,
  type ReplayConflict
} from '@cotask/session-import';
import { requireDb, type AppDatabase } from '../../db/database';
import {
  permissionRequests,
  sessionEvents,
  sessionImportRuns,
  sessionUsage,
  sessions,
  transcriptItems
} from '../../db/schema';
import {
  createSessionImportRunRecord,
  finishSessionImportRunRecord,
  listSessionImportRunRecords,
  toSessionImportRunDto
} from '../../db/repos/session-imports';
import {
  createSession as createSessionRecord,
  findImportedSessionByAcpId,
  getSession,
  listImportedSessionsForAgent,
  listSessionsByWorkspace
} from '../../db/repos/sessions';
import { getAgentDto, listAgentDtos, updateAgentRuntimeRecord } from '../../db/repos/agents';
import {
  buildReplayEventPrefix,
  VENDOR_SOURCE_LABEL,
  LOCAL_SOURCE_LABEL
} from '../../db/session-import-projection';
import {
  externalAgentProviderEnv,
  findExternalAgentProviderByAgentId
} from '../external-agents/registry';
import { spawnProviderAcpAgent } from '../external-agents/workbuddy-refresh-guard';
import { AcpEventMapper } from './acp-event-mapper';
import { commitReplayImport, type ReplayCommitEvent } from './import-commit';
import { persistableCapabilities, type SessionReplayCapture } from './session-manager';

const INIT_TIMEOUT_MS = 15_000;
const CLOSE_TIMEOUT_MS = 5_000;
const MAX_ERROR_MESSAGE_CHARS = 500;

export interface SessionSyncServiceOptions {
  appDb: AppDatabase;
  workspaceId: string;
  projectId: string | null;
  workspaceRootForAgent: (agentId: string) => string;
  getSessionDto?: (sessionId: string) => SessionDto | null;
  isSessionLive?: (sessionId: string) => boolean;
  isSessionRecovering?: (sessionId: string) => boolean;
  releaseLiveSession?: (sessionId: string) => void;
  onWorkspaceChanged?: (scopes: WorkspaceChangeScope[]) => void;
  onLog?: (message: string) => void;
  now?: () => Date;
  replayTimeoutMs?: number;
  limits?: Partial<ImportLimits>;
  importConcurrency?: number;
}

interface ImportFailure {
  status: 'failed' | 'unsupported' | 'cancelled' | 'timeout';
  error: SessionImportErrorDto;
}

class ImportCancelledError extends Error {
  constructor() {
    super('导入已取消');
    this.name = 'ImportCancelledError';
  }
}

class ImportTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`导入超时（超过 ${timeoutMs} 毫秒）`);
    this.name = 'ImportTimeoutError';
  }
}

class ImportRejectedError extends Error {
  readonly code: string;
  readonly hint: string | null;

  constructor(code: string, message: string, hint: string | null) {
    super(message);
    this.name = 'ImportRejectedError';
    this.code = code;
    this.hint = hint;
  }
}

function toErrorJson(error: SessionImportErrorDto): Record<string, unknown> {
  return { code: error.code, message: error.message, hint: error.hint };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function truncateMessage(message: string): string {
  return message.length > MAX_ERROR_MESSAGE_CHARS
    ? `${message.slice(0, MAX_ERROR_MESSAGE_CHARS - 3)}...`
    : message;
}

function errorText(error: unknown): string {
  if (error instanceof AcpHostError) {
    return `${error.message}${error.details === undefined ? '' : ` ${safeJson(error.details)}`}`;
  }
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return safeJson(error);
}

function isAuthFailure(error: unknown): boolean {
  const text = errorText(error);
  return /unauthori[sz]ed|not\s+authenticated|authenticat|re-?login|log\s*in|token[_\s-]*(expired|invalid)|expired[_\s-]*token|auth[_\s-]*required|-32000|\b401\b/i.test(
    text
  );
}

/**
 * Discovers vendor sessions through `session/list` and imports selected
 * sessions through `session/load` using an isolated, initialized ACP child
 * process. Replay payloads are staged in memory and committed atomically with
 * the local transcript rebuild; vendor-side data is never deleted or renamed.
 */
export class SessionSyncService {
  private readonly appDb: AppDatabase;
  private readonly workspaceId: string;
  private readonly projectId: string | null;
  private readonly workspaceRootForAgent: (agentId: string) => string;
  private readonly getSessionDto: ((sessionId: string) => SessionDto | null) | undefined;
  private readonly isSessionLive: ((sessionId: string) => boolean) | undefined;
  private readonly isSessionRecovering: ((sessionId: string) => boolean) | undefined;
  private readonly releaseLiveSession: ((sessionId: string) => void) | undefined;
  private readonly onWorkspaceChanged: ((scopes: WorkspaceChangeScope[]) => void) | undefined;
  private readonly log: (message: string) => void;
  private readonly now: () => Date;
  private readonly replayTimeoutMs: number;
  private readonly limits: Partial<ImportLimits> | undefined;
  private readonly importConcurrency: number;
  private readonly locks: ImportLockTable;
  private readonly activeImports = new Map<string, AbortController>();

  constructor(options: SessionSyncServiceOptions) {
    this.appDb = options.appDb;
    this.workspaceId = options.workspaceId;
    this.projectId = options.projectId;
    this.workspaceRootForAgent = options.workspaceRootForAgent;
    this.getSessionDto = options.getSessionDto;
    this.isSessionLive = options.isSessionLive;
    this.isSessionRecovering = options.isSessionRecovering;
    this.releaseLiveSession = options.releaseLiveSession;
    this.onWorkspaceChanged = options.onWorkspaceChanged;
    this.log = options.onLog ?? ((): void => undefined);
    this.now = options.now ?? ((): Date => new Date());
    const timeout = options.replayTimeoutMs ?? REPLAY_TIMEOUT_MS;
    this.replayTimeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : REPLAY_TIMEOUT_MS;
    this.limits = options.limits;
    const concurrency = options.importConcurrency ?? IMPORT_CONCURRENCY;
    this.importConcurrency =
      Number.isInteger(concurrency) && concurrency > 0 ? concurrency : IMPORT_CONCURRENCY;
    this.locks = new ImportLockTable({
      ttlMs: this.replayTimeoutMs + 30_000,
      now: () => this.now().getTime()
    });
  }

  dispose(): void {
    for (const controller of [...this.activeImports.values()]) {
      if (!controller.signal.aborted) controller.abort();
    }
    this.activeImports.clear();
    this.locks.clear();
  }

  async discoverSessions(input: SessionDiscoverInput): Promise<SessionDiscoverOutput> {
    const agent = this.requireAgent(input.agentId);
    if (input.cwdFilter !== undefined) {
      this.assertExistingAbsoluteDir(input.cwdFilter, 'cwdFilter');
    }
    const run = createSessionImportRunRecord(
      this.appDb,
      { agentId: agent.id, acpSessionId: null, mode: 'discover' },
      this.now()
    );
    const workspaceRoot = path.resolve(this.workspaceRootForAgent(agent.id));
    mkdirSync(workspaceRoot, { recursive: true });
    let host: AcpHostSession | null = null;
    let initialized = false;
    try {
      host = await this.spawnHost(agent, workspaceRoot);
      const snapshot = await host.initialize({ timeoutMs: INIT_TIMEOUT_MS });
      initialized = true;
      this.persistAgentCapabilities(agent.id, snapshot);
      const support = getSessionSyncSupport(snapshot);
      const capability = resolveSessionSyncCapability(support);
      if (!capability.canDiscover) {
        const nowIso = this.now().toISOString();
        const message = `${capability.label}：${capability.hint}`;
        this.finishRunSafely(run.id, {
          status: 'unsupported',
          finishedAt: nowIso,
          errorJson: { code: 'unsupported_capability', message, hint: capability.hint },
          detailsJson: {
            capabilityState: capability.state,
            support: capability.support,
            canDiscover: false
          }
        });
        return {
          batch: {
            candidates: [],
            total: 0,
            skippedCount: 0,
            truncated: false,
            capability,
            discoveredAt: nowIso
          },
          runId: run.id
        };
      }
      const sync = createSessionSync(host);
      const limits = SESSION_DISCOVERY_LIMITS;
      const listed = await sync.listAllSessions({
        ...(input.cwdFilter !== undefined ? { cwd: input.cwdFilter } : {}),
        maxPages: limits.maxPages,
        maxSessions: limits.maxSessions,
        timeoutMs: limits.timeoutMs
      });
      const imported = new Map<string, string | null>();
      for (const record of listImportedSessionsForAgent(this.appDb, this.workspaceId, agent.id)) {
        if (record.acpSessionId !== null) {
          imported.set(record.acpSessionId, record.lastImportedAt ?? null);
        }
      }
      const normalized = normalizeDiscoveredSessions(listed.sessions, {
        capability,
        importedSessions: imported,
        ...(input.cwdFilter !== undefined ? { cwdFilter: input.cwdFilter } : {}),
        maxSessions: limits.maxSessions,
        now: () => this.now().getTime()
      });
      const batch: SessionDiscoveryBatchDto = {
        ...normalized,
        truncated: listed.truncated || normalized.truncated
      };
      this.finishRunSafely(run.id, {
        status: 'completed',
        finishedAt: this.now().toISOString(),
        storedItems: 0,
        truncated: batch.truncated,
        detailsJson: {
          pages: listed.pages,
          listed: listed.sessions.length,
          nextCursor: listed.nextCursor ?? null,
          candidateCount: batch.candidates.length,
          total: batch.total,
          skippedCount: batch.skippedCount,
          truncated: batch.truncated,
          capabilityState: capability.state,
          support: capability.support
        }
      });
      return { batch, runId: run.id };
    } catch (error) {
      const message = describeError(error);
      if (!initialized) this.markAgentHealth(agent.id, 'error');
      this.finishRunSafely(run.id, {
        status: 'failed',
        finishedAt: this.now().toISOString(),
        errorJson: { code: 'discover_failed', message: truncateMessage(message), hint: null },
        detailsJson: {}
      });
      throw new AppError('INTERNAL', `发现会话失败：${message}`, { cause: error });
    } finally {
      if (host) await host.dispose().catch(() => undefined);
    }
  }

  async importSelected(input: SessionImportInput): Promise<SessionImportOutput> {
    const agent = this.requireAgent(input.agentId);
    const results = await this.mapWithConcurrency(
      input.selections,
      this.importConcurrency,
      (selection) => this.importOne(agent, selection)
    );
    return { results };
  }

  cancelImport(input: SessionCancelImportInput): { cancelled: boolean } {
    let key: string;
    try {
      key = sessionImportLockKey({
        workspaceId: this.workspaceId,
        agentId: input.agentId,
        sessionId: input.sessionId
      });
    } catch {
      return { cancelled: false };
    }
    const controller = this.activeImports.get(key);
    if (!controller) return { cancelled: false };
    if (!controller.signal.aborted) controller.abort();
    return { cancelled: true };
  }

  listImportRuns(input: SessionImportRunsInput): SessionImportRunsOutput {
    const limit = input.limit ?? 50;
    if (input.agentId !== undefined) {
      const agent = getAgentDto(this.appDb, input.agentId);
      if (!agent || agent.workspaceId !== this.workspaceId) {
        throw new AppError('NOT_FOUND', '智能体不存在');
      }
    }
    if (input.sessionId !== undefined) {
      const session = getSession(this.appDb, input.sessionId);
      if (!session || session.workspaceId !== this.workspaceId) {
        throw new AppError('NOT_FOUND', '会话不存在');
      }
    }
    const rows = listSessionImportRunRecords(this.appDb, {
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {})
    });
    const agentIds = new Set(listAgentDtos(this.appDb, this.workspaceId).map((agent) => agent.id));
    const sessionIds = new Set(
      listSessionsByWorkspace(this.appDb, this.workspaceId).map((session) => session.id)
    );
    const scoped = rows.filter((row) => {
      if (row.sessionId !== null) return sessionIds.has(row.sessionId);
      return row.agentId !== null && agentIds.has(row.agentId);
    });
    return { runs: scoped.slice(0, limit).map((row) => toSessionImportRunDto(row)) };
  }

  async manualImportSession(
    input: SessionManualImportInput
  ): Promise<{ result: SessionImportResultDto }> {
    const agent = this.requireAgent(input.agentId);
    const acpSessionId = input.sessionId.trim();
    if (acpSessionId.length === 0) {
      throw new AppError('VALIDATION_FAILED', '会话 ID 不能为空', {
        details: { field: 'sessionId' }
      });
    }
    const cwdInput = input.cwd !== undefined ? this.assertExistingAbsoluteDir(input.cwd, 'cwd') : null;
    const existing = findImportedSessionByAcpId(
      this.appDb,
      this.workspaceId,
      agent.id,
      acpSessionId
    );
    const workspaceRoot = path.resolve(this.workspaceRootForAgent(agent.id));
    mkdirSync(workspaceRoot, { recursive: true });
    const cwd = cwdInput ?? existing?.cwd ?? workspaceRoot;

    let capability: ReturnType<typeof resolveSessionSyncCapability>;
    try {
      capability = await this.probeCapability(agent);
    } catch (error) {
      const failure = this.describeImportFailure(error);
      const run = createSessionImportRunRecord(
        this.appDb,
        {
          sessionId: existing?.id ?? null,
          agentId: agent.id,
          acpSessionId,
          mode: 'import'
        },
        this.now()
      );
      this.finishRunSafely(run.id, {
        status: failure.status,
        finishedAt: this.now().toISOString(),
        replayedEvents: 0,
        storedItems: 0,
        truncated: false,
        errorJson: toErrorJson(failure.error),
        detailsJson: { stage: 'manual_probe' }
      });
      if (failure.error.code !== 'cancelled') this.markAgentHealth(agent.id, 'error');
      return { result: this.buildFailureResult(acpSessionId, existing?.id ?? null, failure, 0) };
    }

    if (capability.canImport) {
      return {
        result: await this.importOne(agent, {
          sessionId: acpSessionId,
          cwd,
          ...(input.title !== undefined && input.title.trim().length > 0
            ? { title: input.title.trim() }
            : {})
        })
      };
    }

    if (capability.support.resume) {
      const lockKey = sessionImportLockKey({
        workspaceId: this.workspaceId,
        agentId: agent.id,
        sessionId: acpSessionId
      });
      let lease: ImportLockLease;
      try {
        lease = this.locks.acquire(lockKey, acpSessionId);
      } catch (error) {
        const message = error instanceof ImportInProgressError ? error.message : describeError(error);
        const failure: ImportFailure = {
          status: 'failed',
          error: {
            code: 'lock_failed',
            message: truncateMessage(message),
            hint: '该会话正在导入，请稍后重试'
          }
        };
        const run = createSessionImportRunRecord(
          this.appDb,
          { sessionId: existing?.id ?? null, agentId: agent.id, acpSessionId, mode: 'import' },
          this.now()
        );
        this.finishRunSafely(run.id, {
          status: 'failed',
          finishedAt: this.now().toISOString(),
          errorJson: toErrorJson(failure.error),
          detailsJson: { stage: 'manual_lock' }
        });
        return { result: this.buildFailureResult(acpSessionId, existing?.id ?? null, failure, 0) };
      }
      try {
        const latestExisting = findImportedSessionByAcpId(
          this.appDb,
          this.workspaceId,
          agent.id,
          acpSessionId
        );
        if (latestExisting) {
          const transcriptCount = this.countTranscriptItems(latestExisting.id);
          return {
            result: {
              sessionId: acpSessionId,
              localSessionId: latestExisting.id,
              session: this.getSessionDto?.(latestExisting.id) ?? null,
              status: 'idempotent',
              replayedEvents: 0,
              storedItems: 0,
              transcriptItems: transcriptCount,
              truncated: false,
              warnings: this.readImportWarnings(latestExisting.importStateJson),
              error: null
            }
          };
        }
        return { result: this.createResumeOnlyImport(agent, acpSessionId, cwd, cwdInput, workspaceRoot, input.title) };
      } finally {
        this.locks.release(lockKey, lease.owner);
      }
    }

    const run = createSessionImportRunRecord(
      this.appDb,
      { sessionId: existing?.id ?? null, agentId: agent.id, acpSessionId, mode: 'import' },
      this.now()
    );
    const failure: ImportFailure = {
      status: 'unsupported',
      error: {
        code: 'unsupported_capability',
        message: `${capability.label}：${capability.hint}`,
        hint: '该智能体不支持历史回放导入，请使用上下文包新建会话'
      }
    };
    this.finishRunSafely(run.id, {
      status: 'unsupported',
      finishedAt: this.now().toISOString(),
      replayedEvents: 0,
      storedItems: 0,
      truncated: false,
      errorJson: toErrorJson(failure.error),
      detailsJson: { capabilityState: capability.state, support: capability.support }
    });
    return { result: this.buildFailureResult(acpSessionId, existing?.id ?? null, failure, 0) };
  }

  private createResumeOnlyImport(
    agent: AgentDto,
    acpSessionId: string,
    cwd: string,
    cwdInput: string | null,
    workspaceRoot: string,
    titleInput: string | undefined
  ): SessionImportResultDto {
        const outsideWorkspaceRoot =
          cwdInput !== null ? this.isOutsideConfiguredRoots(agent, workspaceRoot, cwd) : false;
        const warnings = [
          '该智能体仅支持 session/resume，未回放历史消息；可继续会话或生成上下文包新建会话',
          ...(outsideWorkspaceRoot
            ? ['会话工作目录位于已配置工作区根之外，继续对话需显式授权']
            : [])
        ];
        const nowDate = this.now();
        const nowIso = nowDate.toISOString();
        const run = createSessionImportRunRecord(
          this.appDb,
          { agentId: agent.id, acpSessionId, mode: 'import' },
          nowDate
        );
        const title =
          titleInput !== undefined && titleInput.trim().length > 0
            ? titleInput.trim()
            : `厂商会话 ${acpSessionId}`;
        const importStateJson: Record<string, unknown> = {
          version: 1,
          truncated: false,
          truncatedLabel: null,
          readOnly: false,
          outsideWorkspaceRoot,
          requiresResumeAuthorization: outsideWorkspaceRoot,
          historyNotReplayed: true,
          warnings,
          error: null
        };
        const record = createSessionRecord(
          this.appDb,
          {
            workspaceId: this.workspaceId,
            title,
            projectId: this.projectId,
            agentId: agent.id,
            taskId: null,
            cwd,
            acpSessionId,
            origin: 'acp_imported',
            resumeMode: 'resume',
            importStateJson,
            sourceUpdatedAt: null,
            lastImportedAt: nowIso,
            lastReplayAt: null,
            summary: '厂商会话副本（仅元数据，历史未回放）',
            status: 'closed',
            permissionMode: null
          },
          nowDate
        );
        this.finishRunSafely(run.id, {
          status: 'imported',
          finishedAt: nowIso,
          replayedEvents: 0,
          storedItems: 0,
          truncated: false,
          errorJson: null,
          detailsJson: { mode: 'metadata_only', sessionId: record.id }
        });
        this.broadcast(['sessions']);
        return {
          sessionId: acpSessionId,
          localSessionId: record.id,
          session: this.getSessionDto?.(record.id) ?? null,
          status: 'imported',
          replayedEvents: 0,
          storedItems: 0,
          transcriptItems: 0,
          truncated: false,
          warnings,
          error: null
        };
  }

  commitContinueReplay(input: SessionReplayCapture): void {
    this.appDb.assertWritable();
    const run = createSessionImportRunRecord(
      this.appDb,
      {
        sessionId: input.existing.id,
        agentId: input.agentId,
        acpSessionId: input.acpSessionId,
        mode: 'import'
      },
      input.now
    );
    const collected = input.collected;
    const snapshotDigest = replaySnapshotDigest(collected);
    const replayEventPrefix = buildReplayEventPrefix({
      workspaceId: this.workspaceId,
      agentId: input.agentId,
      acpSessionId: input.acpSessionId,
      snapshotDigest
    });
    const mapper = new AcpEventMapper('acp_replay');
    const defaultTimestamp = input.now.toISOString();
    const events: ReplayCommitEvent[] = [];
    collected.forEach((event, index) => {
      const normalized = normalizeSessionUpdate(input.acpSessionId, event.update);
      const mapped = mapper.mapUpdate(normalized);
      const timestamp =
        typeof event.timestamp === 'string' && !Number.isNaN(Date.parse(event.timestamp))
          ? new Date(event.timestamp).toISOString()
          : defaultTimestamp;
      mapped.forEach((mappedEvent, subIndex) => {
        events.push({
          origin: 'acp_replay',
          type: mappedEvent.type,
          payload: mappedEvent.payload,
          eventId: `${replayEventPrefix}${index}_${subIndex}`,
          createdAt: timestamp
        });
      });
    });
    const warnings = this.buildReplayWarnings(
      input.summary,
      input.conflicts,
      input.outsideWorkspaceRoot
    );
    const title =
      input.existing.title.trim().length > 0 ? input.existing.title : input.acpSessionId;
    const resumeMode = input.supportResume ? 'resume' : 'load';
    const summaryText = input.summary.truncated
      ? '厂商会话副本（内容已截断）'
      : input.outsideWorkspaceRoot
        ? '厂商会话副本（工作区外已授权继续）'
        : '厂商会话副本';
    const replayMeta: Record<string, unknown> = {
      truncated: input.summary.truncated,
      truncatedMarker: input.summary.truncated ? '内容超出上限，已截断' : null,
      droppedCount: input.summary.droppedCount,
      duplicateCount: input.summary.duplicateCount,
      unknownCount: input.summary.unknownCount,
      conflictCount: input.summary.conflictCount,
      conflicts: input.conflicts,
      replayedEvents: input.summary.receivedCount,
      storedEvents: events.length,
      outsideWorkspaceRoot: input.outsideWorkspaceRoot,
      readOnly: false,
      requiresResumeAuthorization: false,
      warnings,
      sourceLabel: VENDOR_SOURCE_LABEL,
      localSourceLabel: LOCAL_SOURCE_LABEL,
      replayGeneratorVersion: 1
    };
    commitReplayImport(this.appDb, {
      workspaceId: this.workspaceId,
      projectId: input.existing.projectId ?? this.projectId,
      agentId: input.agentId,
      acpSessionId: input.acpSessionId,
      title,
      cwd: input.cwd,
      sourceUpdatedAt: input.existing.sourceUpdatedAt,
      resumeMode,
      snapshotDigest,
      replayEventPrefix,
      events,
      replayMeta,
      runId: run.id,
      truncated: input.summary.truncated,
      replayedEvents: input.summary.receivedCount,
      summary: summaryText,
      now: input.now
    });
    this.broadcast(['sessions']);
  }

  removeImportedSession(sessionId: string): { removed: boolean; sessionId: string } {
    this.appDb.assertWritable();
    const record = getSession(this.appDb, sessionId);
    if (!record || record.workspaceId !== this.workspaceId) {
      throw new AppError('NOT_FOUND', '会话不存在');
    }
    if (record.origin !== 'acp_imported') {
      throw new AppError('CONFLICT', '只能移除导入的会话本地副本');
    }
    if (this.isSessionRecovering?.(record.id)) {
      throw new AppError('CONFLICT', '会话正在继续或恢复中，暂不能移除');
    }
    if (this.isSessionLive?.(record.id)) {
      if (!this.releaseLiveSession) {
        throw new AppError('CONFLICT', '会话正在运行，请先关闭会话后再移除副本');
      }
      this.releaseLiveSession(record.id);
    }
    if (record.agentId !== null && record.acpSessionId !== null) {
      const key = sessionImportLockKey({
        workspaceId: this.workspaceId,
        agentId: record.agentId,
        sessionId: record.acpSessionId
      });
      if (this.locks.isLocked(key)) {
        throw new AppError('CONFLICT', '会话正在导入中，暂不能移除');
      }
    }
    const db = requireDb(this.appDb);
    db.transaction((txDb) => {
      if (record.agentId !== null && record.acpSessionId !== null) {
        txDb
          .delete(sessionImportRuns)
          .where(eq(sessionImportRuns.sessionId, sessionId))
          .run();
        txDb
          .delete(sessionImportRuns)
          .where(
            and(
              eq(sessionImportRuns.agentId, record.agentId),
              eq(sessionImportRuns.acpSessionId, record.acpSessionId)
            )
          )
          .run();
      } else {
        txDb.delete(sessionImportRuns).where(eq(sessionImportRuns.sessionId, sessionId)).run();
      }
      txDb.delete(transcriptItems).where(eq(transcriptItems.sessionId, sessionId)).run();
      txDb.delete(permissionRequests).where(eq(permissionRequests.sessionId, sessionId)).run();
      txDb.delete(sessionUsage).where(eq(sessionUsage.sessionId, sessionId)).run();
      txDb.delete(sessionEvents).where(eq(sessionEvents.sessionId, sessionId)).run();
      txDb.delete(sessions).where(eq(sessions.id, sessionId)).run();
    });
    this.broadcast(['sessions']);
    return { removed: true, sessionId };
  }

  // -------------------------------------------------------------------------
  // Per-selection import
  // -------------------------------------------------------------------------

  private async importOne(
    agent: AgentDto,
    selection: SessionImportSelection
  ): Promise<SessionImportResultDto> {
    const existing = findImportedSessionByAcpId(
      this.appDb,
      this.workspaceId,
      agent.id,
      selection.sessionId
    );
    const run = createSessionImportRunRecord(
      this.appDb,
      {
        sessionId: existing?.id ?? null,
        agentId: agent.id,
        acpSessionId: selection.sessionId,
        mode: 'import'
      },
      this.now()
    );
    const lockKey = sessionImportLockKey({
      workspaceId: this.workspaceId,
      agentId: agent.id,
      sessionId: selection.sessionId
    });
    let lease: ImportLockLease;
    try {
      lease = this.locks.acquire(lockKey, selection.sessionId);
    } catch (error) {
      const message = error instanceof ImportInProgressError ? error.message : describeError(error);
      const failure: ImportFailure = {
        status: 'failed',
        error: {
          code: 'lock_failed',
          message: truncateMessage(message),
          hint: '该会话正在导入，请稍后重试'
        }
      };
      this.finishRunSafely(run.id, {
        status: 'failed',
        finishedAt: this.now().toISOString(),
        errorJson: toErrorJson(failure.error),
        detailsJson: { stage: 'lock' }
      });
      return this.buildFailureResult(selection.sessionId, existing?.id ?? null, failure, 0);
    }

    const controller = new AbortController();
    this.activeImports.set(lockKey, controller);
    let host: AcpHostSession | null = null;
    let collectorRef: ReplayCollector | null = null;
    let summary: ReplayCollectorSummary | null = null;
    let outsideWorkspaceRoot = false;
    let warnings: string[] = [];
    let initialized = false;
    let spawnAttempted = false;

    try {
      const workspaceRoot = path.resolve(this.workspaceRootForAgent(agent.id));
      mkdirSync(workspaceRoot, { recursive: true });
      const cwd = this.resolveImportCwd(selection.cwd ?? existing?.cwd ?? null);
      outsideWorkspaceRoot = this.isOutsideConfiguredRoots(agent, workspaceRoot, cwd);

      spawnAttempted = true;
      host = await this.spawnHost(agent, workspaceRoot);
      const snapshot = await this.raceAbort(
        host.initialize({ timeoutMs: INIT_TIMEOUT_MS }),
        controller.signal
      );
      initialized = true;
      this.persistAgentCapabilities(agent.id, snapshot);
      const support = getSessionSyncSupport(snapshot);
      const capability = resolveSessionSyncCapability(support);
      if (!capability.canImport) {
        const message = `${capability.label}：${capability.hint}`;
        const failure: ImportFailure = {
          status: 'unsupported',
          error: { code: 'unsupported_capability', message, hint: capability.hint }
        };
        this.finishRunSafely(run.id, {
          status: 'unsupported',
          finishedAt: this.now().toISOString(),
          replayedEvents: 0,
          storedItems: 0,
          truncated: false,
          errorJson: toErrorJson(failure.error),
          detailsJson: {
            capabilityState: capability.state,
            support: capability.support
          }
        });
        return this.buildFailureResult(selection.sessionId, existing?.id ?? null, failure, 0);
      }

      const syncService = createSessionSync(host);
      const collector = new ReplayCollector({
        sessionId: selection.sessionId,
        ...(this.limits !== undefined ? { limits: this.limits } : {})
      });
      collectorRef = collector;
      let collectError: unknown = null;
      const unsub = host.onUpdate((normalized) => {
        if (normalized.sessionId !== selection.sessionId) return;
        try {
          collector.push({ sessionId: normalized.sessionId, update: normalized.raw });
        } catch (error) {
          collectError ??= error;
        }
      });
      try {
        const loadPromise = syncService.loadSession({
          sessionId: selection.sessionId,
          cwd,
          mcpServers: [],
          timeoutMs: this.replayTimeoutMs
        });
        await this.raceWithTimeout(loadPromise, controller.signal, this.replayTimeoutMs);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      } finally {
        unsub();
      }
      if (collectError !== null) throw collectError;
      if (controller.signal.aborted) throw new ImportCancelledError();

      const collectedSummary = collector.summary();
      summary = collectedSummary;

      if (support.close) {
        try {
          await syncService.closeSession(selection.sessionId, { timeoutMs: CLOSE_TIMEOUT_MS });
        } catch (error) {
          this.log(`session/close after replay failed: ${describeError(error)}`);
        }
      }

      const collected = collector.events();
      const snapshotDigest = replaySnapshotDigest(collected);
      const replayEventPrefix = buildReplayEventPrefix({
        workspaceId: this.workspaceId,
        agentId: agent.id,
        acpSessionId: selection.sessionId,
        snapshotDigest
      });
      const mapper = new AcpEventMapper('acp_replay');
      const defaultTimestamp = this.now().toISOString();
      const events: ReplayCommitEvent[] = [];
      collected.forEach((event, index) => {
        const normalized = normalizeSessionUpdate(selection.sessionId, event.update);
        const mapped = mapper.mapUpdate(normalized);
        const timestamp =
          typeof event.timestamp === 'string' && !Number.isNaN(Date.parse(event.timestamp))
            ? new Date(event.timestamp).toISOString()
            : defaultTimestamp;
        mapped.forEach((mappedEvent, subIndex) => {
          events.push({
            origin: 'acp_replay',
            type: mappedEvent.type,
            payload: mappedEvent.payload,
            eventId: `${replayEventPrefix}${index}_${subIndex}`,
            createdAt: timestamp
          });
        });
      });

      const conflicts: ReplayConflict[] = collector.getConflicts();
      warnings = this.buildReplayWarnings(collectedSummary, conflicts, outsideWorkspaceRoot);

      const titleFromSelection = typeof selection.title === 'string' ? selection.title.trim() : '';
      const title =
        titleFromSelection.length > 0
          ? titleFromSelection
          : (existing?.title ?? selection.sessionId);
      const sourceUpdatedAt = selection.updatedAt ?? existing?.sourceUpdatedAt ?? null;
      const resumeMode = support.resume ? 'resume' : 'load';
      const summaryText = outsideWorkspaceRoot
        ? '厂商会话副本（工作区外只读）'
        : collectedSummary.truncated
          ? '厂商会话副本（内容已截断）'
          : '厂商会话副本';
      const replayMeta: Record<string, unknown> = {
        truncated: collectedSummary.truncated,
        truncatedMarker: collectedSummary.truncated ? '内容超出上限，已截断' : null,
        droppedCount: collectedSummary.droppedCount,
        duplicateCount: collectedSummary.duplicateCount,
        unknownCount: collectedSummary.unknownCount,
        conflictCount: collectedSummary.conflictCount,
        conflicts,
        replayedEvents: collectedSummary.receivedCount,
        storedEvents: events.length,
        outsideWorkspaceRoot,
        readOnly: outsideWorkspaceRoot,
        requiresResumeAuthorization: outsideWorkspaceRoot,
        warnings,
        sourceLabel: VENDOR_SOURCE_LABEL,
        localSourceLabel: LOCAL_SOURCE_LABEL,
        replayGeneratorVersion: 1
      };

      const committed = commitReplayImport(this.appDb, {
        workspaceId: this.workspaceId,
        projectId: this.projectId,
        agentId: agent.id,
        acpSessionId: selection.sessionId,
        title,
        cwd,
        sourceUpdatedAt,
        resumeMode,
        snapshotDigest,
        replayEventPrefix,
        events,
        replayMeta,
        runId: run.id,
        truncated: collectedSummary.truncated,
        replayedEvents: collectedSummary.receivedCount,
        summary: summaryText,
        now: this.now()
      });
      if (committed.status !== 'idempotent') this.broadcast(['sessions']);
      return {
        sessionId: selection.sessionId,
        localSessionId: committed.localSessionId,
        session: this.getSessionDto?.(committed.localSessionId) ?? null,
        status: committed.status,
        replayedEvents: collectedSummary.receivedCount,
        storedItems: committed.storedEvents,
        transcriptItems: committed.transcriptItems,
        truncated: collectedSummary.truncated,
        warnings,
        error: null
      };
    } catch (error) {
      const failure = this.describeImportFailure(error);
      if (!initialized && spawnAttempted && failure.error.code !== 'cancelled') {
        this.markAgentHealth(agent.id, 'error');
      }
      const latestSummary = summary ?? collectorRef?.summary() ?? null;
      const summaryCount = latestSummary?.receivedCount ?? 0;
      const failureWarnings = latestSummary
        ? this.buildReplayWarnings(latestSummary, collectorRef?.getConflicts() ?? [], outsideWorkspaceRoot)
        : warnings;
      this.finishRunSafely(run.id, {
        status: failure.status,
        finishedAt: this.now().toISOString(),
        replayedEvents: summaryCount,
        storedItems: 0,
        truncated: latestSummary?.truncated ?? false,
        errorJson: toErrorJson(failure.error),
        detailsJson: { stage: 'replay' }
      });
      return this.buildFailureResult(
        selection.sessionId,
        existing?.id ?? null,
        failure,
        summaryCount,
        { truncated: latestSummary?.truncated ?? false, warnings: failureWarnings }
      );
    } finally {
      if (host) await host.dispose().catch(() => undefined);
      this.locks.release(lockKey, lease.owner);
      if (this.activeImports.get(lockKey) === controller) {
        this.activeImports.delete(lockKey);
      }
    }
  }

  private describeImportFailure(error: unknown): ImportFailure {
    if (error instanceof ImportCancelledError) {
      return {
        status: 'cancelled',
        error: { code: 'cancelled', message: '导入已取消', hint: null }
      };
    }
    if (error instanceof ImportTimeoutError) {
      return {
        status: 'timeout',
        error: {
          code: 'timeout',
          message: truncateMessage(error.message),
          hint: '可稍后重试；已有本地副本保持不变'
        }
      };
    }
    if (error instanceof ImportRejectedError) {
      return {
        status: 'failed',
        error: {
          code: error.code,
          message: truncateMessage(error.message),
          hint: error.hint
        }
      };
    }
    if (error instanceof AcpHostError && error.code === 'timeout') {
      return {
        status: 'timeout',
        error: {
          code: 'timeout',
          message: truncateMessage(error.message),
          hint: '可稍后重试；已有本地副本保持不变'
        }
      };
    }
    const text = errorText(error) || '导入失败';
    if (isAuthFailure(error)) {
      return {
        status: 'failed',
        error: {
          code: 'auth_expired',
          message: truncateMessage(text),
          hint: '登录凭证可能已过期，请在智能体中重新登录后重试'
        }
      };
    }
    if (error instanceof AcpHostError) {
      if (error.code === 'unsupported_capability') {
        return {
          status: 'unsupported',
          error: {
            code: 'unsupported_capability',
            message: truncateMessage(error.message),
            hint: '该智能体不支持历史回放导入，请使用上下文包新建会话'
          }
        };
      }
      if (error.code === 'spawn_failed' || error.code === 'agent_crashed') {
        return {
          status: 'failed',
          error: {
            code: 'agent_unavailable',
            message: truncateMessage(error.message),
            hint: '请检查智能体配置或稍后重试'
          }
        };
      }
      if (error.code === 'protocol_error') {
        return {
          status: 'failed',
          error: {
            code: 'protocol_error',
            message: truncateMessage(error.message),
            hint: null
          }
        };
      }
    }
    return {
      status: 'failed',
      error: { code: 'import_failed', message: truncateMessage(text), hint: null }
    };
  }

  private async probeCapability(
    agent: AgentDto
  ): Promise<ReturnType<typeof resolveSessionSyncCapability>> {
    const workspaceRoot = path.resolve(this.workspaceRootForAgent(agent.id));
    mkdirSync(workspaceRoot, { recursive: true });
    let host: AcpHostSession | null = null;
    try {
      host = await this.spawnHost(agent, workspaceRoot);
      const snapshot = await host.initialize({ timeoutMs: INIT_TIMEOUT_MS });
      this.persistAgentCapabilities(agent.id, snapshot);
      return resolveSessionSyncCapability(getSessionSyncSupport(snapshot));
    } finally {
      if (host) await host.dispose().catch(() => undefined);
    }
  }

  private countTranscriptItems(sessionId: string): number {
    const row = requireDb(this.appDb)
      .select({ count: sql<number>`count(*)` })
      .from(transcriptItems)
      .where(eq(transcriptItems.sessionId, sessionId))
      .get();
    return Number(row?.count ?? 0);
  }

  private readImportWarnings(importStateJson: Record<string, unknown> | null): string[] {
    if (!importStateJson || !Array.isArray(importStateJson['warnings'])) return [];
    return importStateJson['warnings'].filter((item): item is string => typeof item === 'string');
  }

  private buildReplayWarnings(
    summary: ReplayCollectorSummary,
    conflicts: readonly ReplayConflict[],
    outsideWorkspaceRoot: boolean
  ): string[] {
    const warnings: string[] = [];
    if (summary.truncated) {
      warnings.push(`内容超过导入上限，已截断（丢弃 ${summary.droppedCount} 条更新）`);
    }
    if (conflicts.length > 0) {
      warnings.push(`发现 ${conflicts.length} 处同标识冲突内容，已保留全部记录`);
    }
    if (outsideWorkspaceRoot) {
      warnings.push('会话工作目录位于已配置工作区根之外，当前为只读展示；继续对话需显式授权');
    }
    if (summary.unknownCount > 0) {
      warnings.push(`包含 ${summary.unknownCount} 条不支持的更新类型，已保留原始负载`);
    }
    return warnings;
  }

  private buildFailureResult(
    acpSessionId: string,
    localSessionId: string | null,
    failure: ImportFailure,
    replayedEvents: number,
    meta: { truncated?: boolean; warnings?: string[] } = {}
  ): SessionImportResultDto {
    const session =
      localSessionId !== null && this.getSessionDto ? (this.getSessionDto(localSessionId) ?? null) : null;
    return {
      sessionId: acpSessionId,
      localSessionId,
      session,
      status: failure.status,
      replayedEvents,
      storedItems: 0,
      transcriptItems: 0,
      truncated: meta.truncated === true,
      warnings: meta.warnings ?? [],
      error: failure.error
    };
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private requireAgent(agentId: string): AgentDto {
    const agent = getAgentDto(this.appDb, agentId);
    if (!agent || agent.workspaceId !== this.workspaceId) {
      throw new AppError('NOT_FOUND', '智能体不存在');
    }
    if (!agent.enabled) {
      throw new AppError('CONFLICT', '智能体已停用');
    }
    return agent;
  }

  private assertExistingAbsoluteDir(raw: string, label: string): string {
    if (!path.isAbsolute(raw)) {
      throw new AppError('VALIDATION_FAILED', `${label} 必须为绝对路径`, {
        details: { field: label }
      });
    }
    if (!this.isExistingDirectory(raw)) {
      throw new AppError('VALIDATION_FAILED', `${label} 不存在或不是目录`, {
        details: { field: label }
      });
    }
    return path.resolve(raw);
  }

  private resolveImportCwd(raw: string | null): string {
    if (raw === null || raw.trim().length === 0) {
      throw new ImportRejectedError(
        'invalid_cwd',
        '会话缺少工作目录，无法导入',
        '请提供会话的工作目录（绝对路径）'
      );
    }
    if (!path.isAbsolute(raw)) {
      throw new ImportRejectedError(
        'invalid_cwd',
        `工作目录必须为绝对路径：${raw}`,
        '请提供绝对路径的工作目录'
      );
    }
    if (!this.isExistingDirectory(raw)) {
      throw new ImportRejectedError(
        'invalid_cwd',
        `工作目录不存在或不是目录：${raw}`,
        '请确认工作目录存在且可访问'
      );
    }
    return path.resolve(raw);
  }

  private isExistingDirectory(raw: string): boolean {
    try {
      return statSync(raw).isDirectory();
    } catch {
      return false;
    }
  }

  private canonicalPath(raw: string): string {
    try {
      return realpathSync.native(raw);
    } catch {
      return path.resolve(raw);
    }
  }

  private isOutsideConfiguredRoots(agent: AgentDto, workspaceRoot: string, cwd: string): boolean {
    const roots = [
      workspaceRoot,
      ...agent.permission.allowedRoots.map((root) => path.resolve(root))
    ];
    const canonicalCwd = this.canonicalPath(cwd);
    return !roots.some((root) => isPathInside(this.canonicalPath(root), canonicalCwd));
  }

  private async spawnHost(agent: AgentDto, workspaceRoot: string): Promise<AcpHostSession> {
    const env: Record<string, string> = {};
    if (agent.command === process.execPath) env['ELECTRON_RUN_AS_NODE'] = '1';
    const provider = findExternalAgentProviderByAgentId(agent.id);
    if (provider) Object.assign(env, externalAgentProviderEnv(provider.id));
    const denyFs = (): never => {
      throw new AcpHostError('fs_denied', '导入回放期间禁止访问文件系统');
    };
    const denyTerminal = (): never => {
      throw new AcpHostError('terminal_failed', '导入回放期间禁止执行终端命令');
    };
    const handlers: Partial<AcpClientHandlers> = {
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      readTextFile: denyFs,
      writeTextFile: denyFs,
      createTerminal: denyTerminal,
      terminalOutput: denyTerminal,
      waitForExit: denyTerminal,
      killTerminal: denyTerminal,
      releaseTerminal: denyTerminal
    };
    return spawnProviderAcpAgent(provider?.id ?? null, {
      command: agent.command,
      args: agent.args,
      cwd: workspaceRoot,
      workspaceRoot,
      env,
      handlers
    });
  }

  private persistAgentCapabilities(agentId: string, snapshot: AcpAgentCapabilitySnapshot): void {
    try {
      updateAgentRuntimeRecord(
        this.appDb,
        agentId,
        { health: 'connected', capabilitiesSnapshot: persistableCapabilities(snapshot) },
        this.now()
      );
      this.broadcast(['agents']);
    } catch (error) {
      this.log(`persist agent capabilities failed: ${describeError(error)}`);
    }
  }

  private markAgentHealth(agentId: string, health: 'error'): void {
    try {
      updateAgentRuntimeRecord(this.appDb, agentId, { health }, this.now());
      this.broadcast(['agents']);
    } catch {
      // Best effort only.
    }
  }

  private finishRunSafely(
    runId: string,
    patch: Parameters<typeof finishSessionImportRunRecord>[2]
  ): void {
    try {
      finishSessionImportRunRecord(this.appDb, runId, patch, this.now());
    } catch (error) {
      this.log(`finish import run failed: ${describeError(error)}`);
    }
  }

  private broadcast(scopes: WorkspaceChangeScope[]): void {
    try {
      this.onWorkspaceChanged?.([...new Set(scopes)]);
    } catch (error) {
      this.log(`workspace broadcast failed: ${describeError(error)}`);
    }
  }

  private raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
      promise.catch(() => undefined);
      return Promise.reject(new ImportCancelledError());
    }
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(new ImportCancelledError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          reject(error);
        }
      );
    });
  }

  private raceWithTimeout<T>(
    promise: Promise<T>,
    signal: AbortSignal,
    timeoutMs: number
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cleanup = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const finish = (action: () => void): void => {
        if (settled) return;
        settled = true;
        cleanup();
        action();
      };
      const timer = setTimeout(() => {
        finish(() => reject(new ImportTimeoutError(timeoutMs)));
      }, timeoutMs);
      timer.unref?.();
      const onAbort = (): void => {
        finish(() => reject(new ImportCancelledError()));
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      promise.then(
        (value) => finish(() => resolve(value)),
        (error) => finish(() => reject(error))
      );
    });
  }

  private async mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    worker: (item: T, index: number) => Promise<R>
  ): Promise<R[]> {
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const workerCount = Math.max(1, Math.min(limit, items.length));
    const run = async (): Promise<void> => {
      for (;;) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index] as T, index);
      }
    };
    await Promise.all(Array.from({ length: workerCount }, () => run()));
    return results;
  }
}

