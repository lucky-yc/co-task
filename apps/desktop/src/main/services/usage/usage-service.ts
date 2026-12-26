import { randomUUID } from 'node:crypto';
import {
  AppError,
  TOKEN_USAGE_DRAFT_SETTING_KEY,
  USAGE_RETENTION_DEFAULT_DAYS,
  USAGE_RETENTION_MAX_DAYS,
  USAGE_RETENTION_MIN_DAYS,
  USAGE_RETENTION_SETTING_KEY,
  modelPriceInputSchema,
  usageCurrencySchema,
  type CurrencySumDto,
  type ModelPriceDto,
  type ModelPriceInput,
  type TokenCountsDto,
  type UsageAssistantSummaryDto,
  type UsageDimensionRowDto,
  type UsageQueryInput,
  type UsageRange,
  type UsageSettingsDto,
  type UsageSummaryDto,
  type UsageSummaryOutput,
  type UsageTrendPointDto
} from '@cotast/core';
import type { AppDatabase } from '../../db/database';
import { listAgentDtos, listProjectDtos } from '../../db/repos/agents';
import { createSettingsRepo } from '../../db/repos/settings';
import { listTaskRecords } from '../../db/repos/tasks';
import { listSessionImportRunRecords } from '../../db/repos/session-imports';
import {
  clearWorkspaceUsage,
  countWorkspaceUsage,
  deleteModelPriceRow,
  findModelPriceRow,
  getModelPriceRow,
  insertModelPriceRow,
  insertUsageRecord,
  insertUsageRecordIfNew,
  listModelPriceRows,
  listWorkspaceUsageCurrencies,
  listWorkspaceUsageModels,
  pruneWorkspaceUsage,
  updateModelPriceRow,
  type ModelPriceRow
} from '../../db/repos/usage';

const ASSISTANT_AGENT_KEY = '__assistant__';
const RANGE_DAYS: Record<UsageRange, number> = { today: 1, week: 7, month: 30 };
const DAY_MS = 86_400_000;

type Tone = UsageDimensionRowDto['tone'];

const PROJECT_TONE: Record<string, Tone> = {
  jade: 'jade',
  ochre: 'amber',
  amber: 'amber',
  slate: 'slate',
  ink: 'slate',
  plum: 'violet',
  violet: 'violet',
  teal: 'teal',
  rose: 'crimson',
  crimson: 'crimson'
};

export interface ModelPriceListResult {
  prices: ModelPriceDto[];
}

export interface ModelPriceUpsertResult {
  price: ModelPriceDto;
  prices: ModelPriceDto[];
}

export interface ModelPriceRemoveResult {
  removed: boolean;
  prices: ModelPriceDto[];
}

export interface ModelPriceAddSamplesResult {
  added: number;
  prices: ModelPriceDto[];
}

export interface ModelPriceExportResult {
  filename: string;
  json: string;
  notice: string;
}

export interface ModelPriceImportResult {
  imported: number;
  skipped: number;
  prices: ModelPriceDto[];
}

export interface UsageExportCsvResult {
  filename: string;
  csv: string;
  notice: string;
  rowCount: number;
}

export interface UsageClearResult {
  deleted: number;
  remaining: number;
}

export interface UsageUpdateSettingsResult {
  settings: UsageSettingsDto;
  pruned: number;
}

export interface RecordTurnUsageInput {
  sessionId: string;
  agentId: string;
  projectId: string | null;
  taskId: string | null;
  turnId: string;
  status: 'ok' | 'failed' | 'cancelled';
  stopReason: string | null;
  durationMs: number;
  ttftMs: number | null;
  model: string | null;
  contextObserved: boolean;
  toolCallCount: number;
  permissionRequestCount: number;
  recordedAt?: string;
}

export interface RecordSnapshotUsageInput {
  sessionId: string;
  agentId: string;
  projectId: string | null;
  taskId: string | null;
  used: number;
  size: number;
  costAmount: number | null;
  costCurrency: string | null;
  model: string | null;
  recordedAt?: string;
}

export interface RecordTokenUsageInput {
  sessionId: string;
  agentId: string;
  projectId: string | null;
  taskId: string | null;
  turnId: string;
  seq: number;
  model: string | null;
  tokens: TokenCountsDto;
  recordedAt?: string;
}

export interface SessionUsageRecorder {
  isTokenUsageDraftEnabled(): boolean;
  recordTurn(input: RecordTurnUsageInput): void;
  recordSnapshot(input: RecordSnapshotUsageInput): void;
  recordTokenUsage(input: RecordTokenUsageInput): void;
}

type UnitTokens = TokenCountsDto;

interface Bucket {
  row: UsageDimensionRowDto;
  durationSum: number;
  durationWeight: number;
  estimated: Map<string, number>;
  reported: Map<string, number>;
}

interface UsageTurnRow {
  agentId: string | null;
  sessionId: string | null;
  projectId: string | null;
  model: string | null;
  status: 'ok' | 'failed' | 'cancelled';
  durationMs: number;
  ttftMs: number | null;
  turnId: string | null;
  purpose: string | null;
  source: string;
  contextObserved: number;
  systemFlag: number;
  dayOffset: number | null;
}

interface UsageTokenRow {
  id: string;
  source: string;
  purpose: string | null;
  turnId: string | null;
  agentId: string | null;
  sessionId: string | null;
  projectId: string | null;
  model: string | null;
  status: string;
  durationMs: number | null;
  ttftMs: number | null;
  recordedAt: string;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  thought: number | null;
  total: number | null;
}

interface UsageAppLlmRow {
  sessionId: string | null;
  projectId: string | null;
  model: string | null;
  status: 'ok' | 'failed' | 'cancelled';
  purpose: string | null;
  durationMs: number;
  ttftMs: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  thought: number | null;
  total: number | null;
  systemFlag: number;
  dayOffset: number | null;
}

interface UsageSnapshotRow {
  id: string;
  agentId: string | null;
  sessionId: string | null;
  projectId: string | null;
  purpose: string | null;
  model: string | null;
  currency: string | null;
  costAmount: number | null;
  costSource: string | null;
  recordedAt: string;
  rawJson: string | null;
}

interface TokenAggregate extends UnitTokens {
  model: string | null;
  modelRecordedAt: string;
  modelId: string;
  matched: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function roundAmount(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function currencySums(map: Map<string, number>): CurrencySumDto[] {
  return [...map.entries()]
    .filter(([, amount]) => Number.isFinite(amount) && amount > 0)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([currency, amount]) => ({ currency, amount: roundAmount(amount) }));
}

function safeCount(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function calibrate(day: Date): number {
  return Math.floor(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / DAY_MS);
}

function dayLabel(dayOffset: number, now: Date): string {
  if (dayOffset === 0) return '今天';
  if (dayOffset === 1) return '昨天';
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayOffset);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

function localDateString(day: Date): string {
  const month = String(day.getMonth() + 1).padStart(2, '0');
  const date = String(day.getDate()).padStart(2, '0');
  return `${day.getFullYear()}-${month}-${date}`;
}

function isSystemPurpose(purpose: string | null): boolean {
  if (!purpose) return false;
  return /^(test|system|probe|diagnostic)/i.test(purpose);
}

function normalizeStatus(value: string): 'ok' | 'failed' | 'cancelled' {
  if (value === 'cancelled' || value === 'canceled') return 'cancelled';
  if (value === 'ok' || value === 'success') return 'ok';
  return 'failed';
}

function estimateCost(tokens: UnitTokens, price: ModelPriceDto): number {
  return (
    (tokens.input / 1_000_000) * price.inputPerMtok +
    (tokens.output / 1_000_000) * price.outputPerMtok +
    (tokens.cacheRead / 1_000_000) * price.cacheReadPerMtok +
    (tokens.cacheWrite / 1_000_000) * price.cacheWritePerMtok
  );
}


function csvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${guarded.replace(/"/g, '""')}"`;
}

function priceToDto(row: ModelPriceRow): ModelPriceDto {
  return {
    id: row.id,
    provider: row.provider,
    model: row.model,
    currency: row.currency,
    inputPerMtok: row.inputPerMtok ?? 0,
    outputPerMtok: row.outputPerMtok ?? 0,
    cacheReadPerMtok: row.cacheReadPerMtok ?? 0,
    cacheWritePerMtok: row.cacheWritePerMtok ?? 0,
    effectiveFrom: row.effectiveFrom,
    updatedAt: row.updatedAt
  };
}

const SAMPLE_PRICES: ReadonlyArray<ModelPriceInput & { id: string }> = [
  {
    id: 'price_qwen_plus',
    provider: '通义千问',
    model: 'qwen-plus',
    currency: 'CNY',
    inputPerMtok: 0.8,
    outputPerMtok: 2,
    cacheReadPerMtok: 0.2,
    cacheWritePerMtok: 0,
    effectiveFrom: '2026-12-01'
  },
  {
    id: 'price_codex_mini',
    provider: 'OpenAI',
    model: 'codex-mini',
    currency: 'USD',
    inputPerMtok: 1.5,
    outputPerMtok: 6,
    cacheReadPerMtok: 0.375,
    cacheWritePerMtok: 0,
    effectiveFrom: '2026-12-01'
  }
];

/**
 * Stores and aggregates local usage statistics. Token totals come only from
 * reported detail; estimated costs are computed from the user-maintained price
 * table at query time and never persisted or mixed with agent-reported costs.
 */
export class UsageService implements SessionUsageRecorder {
  private readonly appDb: AppDatabase;
  private readonly workspaceId: string;
  private readonly now: () => Date;
  private readonly log: (message: string) => void;
  private readonly settings: ReturnType<typeof createSettingsRepo>;

  constructor(options: {
    appDb: AppDatabase;
    workspaceId: string;
    now?: () => Date;
    onLog?: (message: string) => void;
  }) {
    this.appDb = options.appDb;
    this.workspaceId = options.workspaceId;
    this.now = options.now ?? ((): Date => new Date());
    this.log = options.onLog ?? ((): void => undefined);
    this.settings = createSettingsRepo(options.appDb);
  }

  getSettings(): UsageSettingsDto {
    const rawRetention = this.settings.get(USAGE_RETENTION_SETTING_KEY);
    const retentionCandidate =
      typeof rawRetention === 'number' && Number.isInteger(rawRetention) ? rawRetention : USAGE_RETENTION_DEFAULT_DAYS;
    const retentionDays = Math.min(
      USAGE_RETENTION_MAX_DAYS,
      Math.max(USAGE_RETENTION_MIN_DAYS, retentionCandidate)
    );
    const rawDraft = this.settings.get(TOKEN_USAGE_DRAFT_SETTING_KEY);
    return {
      retentionDays,
      tokenUsageDraftEnabled: rawDraft === true
    };
  }

  isTokenUsageDraftEnabled(): boolean {
    return this.getSettings().tokenUsageDraftEnabled;
  }

  updateSettings(input: { retentionDays?: number; tokenUsageDraftEnabled?: boolean }): UsageUpdateSettingsResult {
    const now = this.now();
    if (input.retentionDays !== undefined) {
      this.settings.set(USAGE_RETENTION_SETTING_KEY, input.retentionDays, now);
    }
    if (input.tokenUsageDraftEnabled !== undefined) {
      this.settings.set(TOKEN_USAGE_DRAFT_SETTING_KEY, input.tokenUsageDraftEnabled, now);
    }
    const settings = this.getSettings();
    const pruned =
      input.retentionDays !== undefined ? this.pruneExpired(settings.retentionDays) : 0;
    return { settings, pruned };
  }

  pruneExpired(retentionDays?: number): number {
    const days = retentionDays ?? this.getSettings().retentionDays;
    const cutoff = new Date(this.now().getTime() - days * DAY_MS).toISOString();
    try {
      return pruneWorkspaceUsage(this.appDb, this.workspaceId, cutoff);
    } catch (error) {
      this.log(`prune usage failed: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    }
  }

  clearUsage(): UsageClearResult {
    const deleted = clearWorkspaceUsage(this.appDb, this.workspaceId);
    return { deleted, remaining: countWorkspaceUsage(this.appDb, this.workspaceId) };
  }

  recordTurn(input: RecordTurnUsageInput): void {
    try {
      insertUsageRecord(
        this.appDb,
        {
          workspaceId: this.workspaceId,
          agentId: input.agentId,
          sessionId: input.sessionId,
          taskId: input.taskId,
          projectId: input.projectId,
          source: 'turn_meta',
          kind: 'turn_meta',
          purpose: 'turn',
          turnId: input.turnId,
          model: input.model,
          durationMs: Math.max(0, Math.round(input.durationMs)),
          ttftMs: input.ttftMs === null ? null : Math.max(0, Math.round(input.ttftMs)),
          stopReason: input.stopReason,
          status: input.status,
          costSource: 'none',
          recordedAt: input.recordedAt ?? this.now().toISOString(),
          rawJson: {
            contextObserved: input.contextObserved,
            toolCalls: input.toolCallCount,
            permissions: input.permissionRequestCount
          }
        },
        this.now()
      );
    } catch (error) {
      this.log(`record turn usage failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  recordSnapshot(input: RecordSnapshotUsageInput): void {
    try {
      const used = Math.max(0, Math.floor(Number.isFinite(input.used) ? input.used : 0));
      const size = Math.max(0, Math.floor(Number.isFinite(input.size) ? input.size : 0));
      const costOk =
        input.costAmount !== null &&
        Number.isFinite(input.costAmount) &&
        input.costAmount >= 0 &&
        input.costCurrency !== null &&
        usageCurrencySchema.safeParse(input.costCurrency).success;
      insertUsageRecord(
        this.appDb,
        {
          workspaceId: this.workspaceId,
          agentId: input.agentId,
          sessionId: input.sessionId,
          taskId: input.taskId,
          projectId: input.projectId,
          source: 'acp_usage_update',
          kind: 'session_snapshot',
          model: input.model,
          currency: costOk ? input.costCurrency : null,
          costAmount: costOk ? input.costAmount : null,
          costSource: costOk ? 'agent_reported' : 'none',
          contextUsed: used,
          contextSize: size,
          status: 'ok',
          recordedAt: input.recordedAt ?? this.now().toISOString(),
          rawJson: null
        },
        this.now()
      );
    } catch (error) {
      this.log(`record snapshot usage failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  recordTokenUsage(input: RecordTokenUsageInput): void {
    if (!this.isTokenUsageDraftEnabled()) return;
    try {
      const tokens = input.tokens;
      const id = `usage_tok_${input.sessionId}_${input.turnId}_${input.seq}`;
      insertUsageRecordIfNew(
        this.appDb,
        {
          id,
          workspaceId: this.workspaceId,
          agentId: input.agentId,
          sessionId: input.sessionId,
          taskId: input.taskId,
          projectId: input.projectId,
          source: 'acp_token_usage_draft',
          kind: 'llm_call',
          purpose: 'session_turn',
          turnId: input.turnId,
          model: input.model,
          inputTokens: tokens.input,
          outputTokens: tokens.output,
          cacheReadTokens: tokens.cacheRead,
          cacheWriteTokens: tokens.cacheWrite,
          thoughtTokens: tokens.thought,
          totalTokens: tokens.total,
          costSource: 'none',
          status: 'ok',
          recordedAt: input.recordedAt ?? this.now().toISOString(),
          rawJson: { draft: true, seq: input.seq }
        },
        this.now()
      );
    } catch (error) {
      this.log(`record token usage failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  getSummary(input: UsageQueryInput): UsageSummaryOutput {
    const now = this.now();
    const rangeDays = RANGE_DAYS[input.range];
    const rangeStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (rangeDays - 1), 0, 0, 0, 0);
    const rangeStartIso = rangeStart.toISOString();
    const tomorrowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
    const tomorrowStartIso = tomorrowStart.toISOString();
    const todayStr = localDateString(now);
    const todayCal = calibrate(now);
    const sqlite = this.appDb.sqlite;
    if (!sqlite) {
      throw new AppError('DB_UNAVAILABLE', '数据库不可用');
    }
    const workspaceId = this.workspaceId;
    const toDayOffset = (recordedAt: string): number => {
      const parsed = new Date(recordedAt);
      if (Number.isNaN(parsed.getTime())) return -1;
      return todayCal - calibrate(parsed);
    };

    const agents = listAgentDtos(this.appDb, workspaceId);
    const agentMap = new Map(agents.map((agent) => [agent.id, agent]));
    const projectMap = new Map(
      listProjectDtos(this.appDb, workspaceId).map((project) => [project.id, project])
    );
    const singleCurrencyPrices = new Map<string, ModelPriceDto>();
    const multiCurrencyPrices = new Map<string, ModelPriceDto[]>();
    const pricesByModel = new Map<string, ModelPriceDto[]>();
    for (const row of listModelPriceRows(this.appDb)) {
      const dto = priceToDto(row);
      if (dto.effectiveFrom > todayStr) continue;
      const key = dto.model.trim().toLowerCase();
      const list = pricesByModel.get(key);
      if (list) list.push(dto);
      else pricesByModel.set(key, [dto]);
    }
    for (const [key, list] of pricesByModel) {
      const currencies = new Set(list.map((item) => item.currency));
      if (currencies.size === 1) singleCurrencyPrices.set(key, list[0]!);
      else multiCurrencyPrices.set(key, list);
    }
    const priceCache = new Map<string, ModelPriceDto | null>();
    const resolvePriceFor = (model: string | null, sessionCurrency: string | undefined): ModelPriceDto | undefined => {
      if (!model) return undefined;
      const cacheKey = sessionCurrency ? `${model}\u0000${sessionCurrency}` : model;
      const cached = priceCache.get(cacheKey);
      if (cached !== undefined) return cached ?? undefined;
      const key = model.trim().toLowerCase();
      let price: ModelPriceDto | undefined = singleCurrencyPrices.get(key);
      if (!price && sessionCurrency) {
        const candidates = multiCurrencyPrices.get(key);
        if (candidates) price = candidates.find((item) => item.currency === sessionCurrency);
      }
      priceCache.set(cacheKey, price ?? null);
      return price;
    };

    const agentFilter = input.agentIds && input.agentIds.length > 0 ? new Set(input.agentIds) : null;
    const assistantOnly = input.assistantOnly === true;
    const excludeSystem = input.excludeSystem === true;
    const projectFilter = input.projectId || null;
    const modelFilter = input.model || null;

    const snapshotRows = sqlite
      .prepare(
        `SELECT
           id,
           agent_id AS agentId,
           session_id AS sessionId,
           project_id AS projectId,
           purpose,
           model,
           currency,
           cost_amount AS costAmount,
           cost_source AS costSource,
           recorded_at AS recordedAt,
           raw_json AS rawJson
         FROM usage_records
         WHERE workspace_id = ? AND recorded_at >= ? AND kind = 'session_snapshot'
         ORDER BY recorded_at DESC, id DESC`
      )
      .all(workspaceId, rangeStartIso) as UsageSnapshotRow[];

    const sessionCurrencyMap = new Map<string, string>();
    for (const row of snapshotRows) {
      if (!row.sessionId) continue;
      if (sessionCurrencyMap.has(row.sessionId)) continue;
      if (row.costAmount === null || row.costAmount === undefined || row.costSource === 'none') continue;
      if (!row.currency || !usageCurrencySchema.safeParse(row.currency).success) continue;
      sessionCurrencyMap.set(row.sessionId, row.currency);
    }
    const latestSnapshots = new Map<string, UsageSnapshotRow>();
    for (const row of snapshotRows) {
      const dayOffset = toDayOffset(row.recordedAt);
      if (dayOffset < 0 || dayOffset >= rangeDays) continue;
      const key = row.sessionId ?? `row:${row.id}`;
      if (!latestSnapshots.has(key)) latestSnapshots.set(key, row);
    }

    const rawHasSystemFlag = (rawJson: string | null): boolean => {
      if (!rawJson) return false;
      try {
        const parsed: unknown = JSON.parse(rawJson);
        return isRecord(parsed) && parsed['system'] === true;
      } catch {
        return false;
      }
    };
    const snapshotSystemFlag = (row: UsageSnapshotRow): boolean =>
      isSystemPurpose(row.purpose) || rawHasSystemFlag(row.rawJson);

    const sessionModelCache = new Map<string, string | null>();
    const sessionModelStatement = sqlite.prepare(
      `SELECT model FROM usage_records
       WHERE workspace_id = ? AND session_id = ? AND recorded_at >= ?
         AND model IS NOT NULL AND model <> '' AND kind IN ('llm_call', 'turn_meta')
       ORDER BY recorded_at DESC, id DESC
       LIMIT 1`
    );
    const sessionModelFor = (sessionId: string | null): string | null => {
      if (!sessionId) return null;
      if (sessionModelCache.has(sessionId)) return sessionModelCache.get(sessionId) ?? null;
      const found = sessionModelStatement.get(workspaceId, sessionId, rangeStartIso) as
        | { model: string }
        | undefined;
      const model = found?.model ?? null;
      sessionModelCache.set(sessionId, model);
      return model;
    };

    const snapshotCosts: Array<{
      row: UsageSnapshotRow;
      amount: number;
      currency: string;
      model: string | null;
    }> = [];
    for (const row of latestSnapshots.values()) {
      if (assistantOnly) continue;
      if (agentFilter && (!row.agentId || !agentFilter.has(row.agentId))) continue;
      if (projectFilter && row.projectId !== projectFilter) continue;
      if (excludeSystem && snapshotSystemFlag(row)) continue;
      const model = row.model ?? sessionModelFor(row.sessionId);
      if (modelFilter && model !== modelFilter) continue;
      if (row.costAmount === null || row.costAmount === undefined) continue;
      if (!Number.isFinite(row.costAmount) || row.costAmount < 0) continue;
      if (row.costSource === 'none') continue;
      if (!row.currency || !usageCurrencySchema.safeParse(row.currency).success) continue;
      snapshotCosts.push({ row, amount: row.costAmount, currency: row.currency, model });
    }

    const tokenRows = sqlite
      .prepare(
        `SELECT
           id,
           source,
           purpose,
           turn_id AS turnId,
           agent_id AS agentId,
           session_id AS sessionId,
           project_id AS projectId,
           model,
           status,
           duration_ms AS durationMs,
           ttft_ms AS ttftMs,
           recorded_at AS recordedAt,
           input_tokens AS input,
           output_tokens AS output,
           cache_read_tokens AS cacheRead,
           cache_write_tokens AS cacheWrite,
           thought_tokens AS thought,
           total_tokens AS total
         FROM usage_records
         WHERE workspace_id = ? AND recorded_at >= ?
           AND kind = 'llm_call'
           AND source IN ('acp_token_usage_draft', 'agent_extension')
           AND (
             input_tokens IS NOT NULL OR output_tokens IS NOT NULL OR cache_read_tokens IS NOT NULL
             OR cache_write_tokens IS NOT NULL OR thought_tokens IS NOT NULL OR total_tokens IS NOT NULL
           )`
      )
      .all(workspaceId, rangeStartIso) as UsageTokenRow[];

    const createTokenAggregate = (): TokenAggregate => ({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      thought: 0,
      total: 0,
      model: null,
      modelRecordedAt: '',
      modelId: '',
      matched: false
    });
    const addTokenRow = (aggregate: TokenAggregate, row: UsageTokenRow): void => {
      const input = safeCount(row.input);
      const output = safeCount(row.output);
      const cacheRead = safeCount(row.cacheRead);
      const cacheWrite = safeCount(row.cacheWrite);
      const thought = safeCount(row.thought);
      aggregate.input += input;
      aggregate.output += output;
      aggregate.cacheRead += cacheRead;
      aggregate.cacheWrite += cacheWrite;
      aggregate.thought += thought;
      aggregate.total +=
        row.total !== null && row.total !== undefined
          ? safeCount(row.total)
          : input + output + cacheRead + cacheWrite + thought;
      if (
        row.model &&
        (aggregate.model === null ||
          row.recordedAt < aggregate.modelRecordedAt ||
          (row.recordedAt === aggregate.modelRecordedAt && row.id < aggregate.modelId))
      ) {
        aggregate.model = row.model;
        aggregate.modelRecordedAt = row.recordedAt;
        aggregate.modelId = row.id;
      }
    };
    const tokenAggByTurn = new Map<string, TokenAggregate>();
    for (const row of tokenRows) {
      if (!row.turnId) continue;
      let aggregate = tokenAggByTurn.get(row.turnId);
      if (!aggregate) {
        aggregate = createTokenAggregate();
        tokenAggByTurn.set(row.turnId, aggregate);
      }
      addTokenRow(aggregate, row);
    }

    const statusSql = (column: string): string =>
      `CASE WHEN ${column} IN ('cancelled', 'canceled') THEN 'cancelled' WHEN ${column} IN ('ok', 'success') THEN 'ok' ELSE 'failed' END`;
    const dayOffsetSql = (column: string): string =>
      `CAST(julianday('${todayStr}') - julianday(date(${column}, 'localtime')) AS INTEGER)`;

    const turnRows = sqlite
      .prepare(
        `SELECT
           agent_id AS agentId,
           session_id AS sessionId,
           project_id AS projectId,
           model,
           ${statusSql('status')} AS status,
           CASE WHEN duration_ms > 0 THEN duration_ms ELSE 0 END AS durationMs,
           CASE WHEN ttft_ms IS NULL THEN NULL WHEN ttft_ms > 0 THEN ttft_ms ELSE 0 END AS ttftMs,
           turn_id AS turnId,
           purpose,
           source,
           CASE WHEN json_type(raw_json, '$.contextObserved') = 'true' THEN 1 ELSE 0 END AS contextObserved,
           CASE WHEN json_type(raw_json, '$.system') = 'true' THEN 1 ELSE 0 END AS systemFlag,
           ${dayOffsetSql('recorded_at')} AS dayOffset
         FROM usage_records
         WHERE workspace_id = ? AND recorded_at >= ? AND recorded_at < ?
           AND kind = 'turn_meta'`
      )
      .all(workspaceId, rangeStartIso, tomorrowStartIso) as UsageTurnRow[];

    const appLlmRows = sqlite
      .prepare(
        `SELECT
           session_id AS sessionId,
           project_id AS projectId,
           model,
           ${statusSql('status')} AS status,
           purpose,
           CASE WHEN duration_ms > 0 THEN duration_ms ELSE 0 END AS durationMs,
           CASE WHEN ttft_ms IS NULL THEN NULL WHEN ttft_ms > 0 THEN ttft_ms ELSE 0 END AS ttftMs,
           input_tokens AS input,
           output_tokens AS output,
           cache_read_tokens AS cacheRead,
           cache_write_tokens AS cacheWrite,
           thought_tokens AS thought,
           total_tokens AS total,
           CASE WHEN json_type(raw_json, '$.system') = 'true' THEN 1 ELSE 0 END AS systemFlag,
           ${dayOffsetSql('recorded_at')} AS dayOffset
         FROM usage_records
         WHERE workspace_id = ? AND recorded_at >= ? AND recorded_at < ?
           AND source = 'app_llm' AND kind = 'llm_call' AND status <> 'skipped'`
      )
      .all(workspaceId, rangeStartIso, tomorrowStartIso) as UsageAppLlmRow[];

    const bucketAgentName = (key: string): { name: string; glyph: string; tone: Tone; note?: string } => {
      if (key === ASSISTANT_AGENT_KEY) {
        return { name: '任务助手（应用自有 LLM）', glyph: '助', tone: 'teal', note: 'L2 · 直接 LLM 调用' };
      }
      const agent = agentMap.get(key);
      const name = agent?.name ?? key;
      const glyph = Array.from(name.trim())[0] ?? '智';
      return { name, glyph, tone: 'teal' };
    };
    const bucketModelName = (key: string): { name: string; glyph: string; tone: Tone } => {
      if (key === '__unreported_model__') return { name: '未上报模型', glyph: '模', tone: 'slate' };
      return { name: key, glyph: '模', tone: 'slate' };
    };
    const bucketProjectName = (key: string): { name: string; glyph: string; tone: Tone } => {
      if (key === '__unassigned__') return { name: '未归属项目', glyph: '项', tone: 'slate' };
      const project = projectMap.get(key);
      const name = project?.name ?? '未归属项目';
      const rawTone = typeof project?.color === 'string' ? project.color : 'jade';
      const tone = PROJECT_TONE[rawTone] ?? 'jade';
      return { name, glyph: Array.from(name.trim())[0] ?? '项', tone };
    };
    const newBucket = (key: string, meta: { name: string; glyph: string; tone: Tone; note?: string }): Bucket => ({
      row: {
        key,
        name: meta.name,
        glyph: meta.glyph,
        tone: meta.tone,
        turns: 0,
        ok: 0,
        failed: 0,
        cancelled: 0,
        successRate: 0,
        tokensTotal: null,
        tokenDetailTurns: 0,
        contextSnapshots: 0,
        tokenCoverage: 0,
        reportedCosts: [],
        estimatedCosts: [],
        unpricedTokenTurns: 0,
        avgDurationMs: 0,
        ...(meta.note ? { note: meta.note } : {})
      },
      durationSum: 0,
      durationWeight: 0,
      estimated: new Map<string, number>(),
      reported: new Map<string, number>()
    });
    const ensureAgentBucket = (key: string): Bucket => {
      let bucket = agentBuckets.get(key);
      if (!bucket) {
        bucket = newBucket(key, bucketAgentName(key));
        agentBuckets.set(key, bucket);
      }
      return bucket;
    };
    const ensureModelBucket = (key: string): Bucket => {
      let bucket = modelBuckets.get(key);
      if (!bucket) {
        bucket = newBucket(key, bucketModelName(key));
        modelBuckets.set(key, bucket);
      }
      return bucket;
    };
    const ensureProjectBucket = (key: string): Bucket => {
      let bucket = projectBuckets.get(key);
      if (!bucket) {
        bucket = newBucket(key, bucketProjectName(key));
        projectBuckets.set(key, bucket);
      }
      return bucket;
    };
    const addCostToBucket = (bucket: Bucket, currency: string, amount: number, reported: boolean): void => {
      const target = reported ? bucket.reported : bucket.estimated;
      target.set(currency, (target.get(currency) ?? 0) + amount);
    };

    const agentBuckets = new Map<string, Bucket>();
    const modelBuckets = new Map<string, Bucket>();
    const projectBuckets = new Map<string, Bucket>();
    const dayInput = new Array<number>(rangeDays).fill(0);
    const dayOutput = new Array<number>(rangeDays).fill(0);
    const dayCache = new Array<number>(rangeDays).fill(0);
    const dayThought = new Array<number>(rangeDays).fill(0);
    const durations = new Float64Array(turnRows.length + appLlmRows.length + tokenRows.length);
    let durationCount = 0;
    let turns = 0;
    let ok = 0;
    let cancelled = 0;
    let failed = 0;
    let contextSnapshots = 0;
    let tokenDetailTurns = 0;
    let tIn = 0;
    let tOut = 0;
    let tCacheRead = 0;
    let tCacheWrite = 0;
    let tThought = 0;
    let tTotal = 0;
    let durationSum = 0;
    let ttftSum = 0;
    let ttftWeight = 0;
    let unpricedTokenTurns = 0;
    let hasPricedTokenTurns = false;
    let assistantCalls = 0;
    let assistantOk = 0;
    let assistantFailed = 0;
    let assistantDuration = 0;
    const activeAgents = new Set<string>();
    const activeSessions = new Set<string>();
    const estimatedByCurrency = new Map<string, number>();

    const passesFilters = (
      agentId: string | null,
      projectId: string | null,
      model: string | null,
      system: boolean,
      source: string,
      purpose: string | null
    ): boolean => {
      if (assistantOnly && !(source === 'app_llm' && (purpose === null || purpose === 'task_draft'))) {
        return false;
      }
      if (agentFilter && !agentFilter.has(agentId ?? ASSISTANT_AGENT_KEY)) return false;
      if (projectFilter && projectId !== projectFilter) return false;
      if (modelFilter && model !== modelFilter) return false;
      if (excludeSystem && system) return false;
      return true;
    };

    const addUnitToBucket = (
      bucket: Bucket,
      status: 'ok' | 'failed' | 'cancelled',
      contextObserved: boolean,
      hasTokens: boolean,
      tokensTotal: number,
      amount: number | undefined,
      priceCurrency: string | undefined,
      durationMs: number
    ): void => {
      bucket.row.turns += 1;
      if (status === 'ok') bucket.row.ok += 1;
      else if (status === 'cancelled') bucket.row.cancelled += 1;
      else bucket.row.failed += 1;
      if (contextObserved) bucket.row.contextSnapshots += 1;
      if (hasTokens) {
        bucket.row.tokenDetailTurns += 1;
        bucket.row.tokensTotal = (bucket.row.tokensTotal ?? 0) + tokensTotal;
        if (amount !== undefined && priceCurrency !== undefined) {
          addCostToBucket(bucket, priceCurrency, amount, false);
        } else {
          bucket.row.unpricedTokenTurns += 1;
        }
      }
      bucket.durationSum += durationMs;
      bucket.durationWeight += 1;
    };

    const accumulateUnit = (
      agentId: string | null,
      sessionId: string | null,
      projectId: string | null,
      model: string | null,
      status: 'ok' | 'failed' | 'cancelled',
      durationMs: number,
      ttftMs: number | null,
      contextObserved: boolean,
      tokens: UnitTokens | null,
      source: string,
      purpose: string | null,
      dayOffset: number
    ): void => {
      const price = tokens ? resolvePriceFor(model, sessionId ? sessionCurrencyMap.get(sessionId) : undefined) : undefined;
      let amount: number | undefined;
      let priceCurrency: string | undefined;
      if (tokens) {
        if (price) {
          amount = estimateCost(tokens, price);
          priceCurrency = price.currency;
          hasPricedTokenTurns = true;
          estimatedByCurrency.set(
            price.currency,
            (estimatedByCurrency.get(price.currency) ?? 0) + amount
          );
        } else {
          unpricedTokenTurns += 1;
        }
      }
      turns += 1;
      if (status === 'ok') ok += 1;
      else if (status === 'cancelled') cancelled += 1;
      else failed += 1;
      if (contextObserved) contextSnapshots += 1;
      if (tokens) {
        tokenDetailTurns += 1;
        tIn += tokens.input;
        tOut += tokens.output;
        tCacheRead += tokens.cacheRead;
        tCacheWrite += tokens.cacheWrite;
        tThought += tokens.thought;
        tTotal += tokens.total;
        dayInput[dayOffset] = (dayInput[dayOffset] ?? 0) + tokens.input;
        dayOutput[dayOffset] = (dayOutput[dayOffset] ?? 0) + tokens.output;
        dayCache[dayOffset] = (dayCache[dayOffset] ?? 0) + tokens.cacheRead + tokens.cacheWrite;
        dayThought[dayOffset] = (dayThought[dayOffset] ?? 0) + tokens.thought;
      }
      if (agentId) activeAgents.add(agentId);
      if (sessionId) activeSessions.add(sessionId);
      durationSum += durationMs;
      durations[durationCount] = durationMs;
      durationCount += 1;
      if (ttftMs !== null) {
        ttftSum += ttftMs;
        ttftWeight += 1;
      }
      const hasTokens = tokens !== null;
      const tokensTotal = tokens ? tokens.total : 0;
      const agentKey = agentId ?? ASSISTANT_AGENT_KEY;
      addUnitToBucket(
        ensureAgentBucket(agentKey),
        status,
        contextObserved,
        hasTokens,
        tokensTotal,
        amount,
        priceCurrency,
        durationMs
      );
      const modelKey = model ?? '__unreported_model__';
      addUnitToBucket(
        ensureModelBucket(modelKey),
        status,
        contextObserved,
        hasTokens,
        tokensTotal,
        amount,
        priceCurrency,
        durationMs
      );
      const projectKey = projectId ?? '__unassigned__';
      addUnitToBucket(
        ensureProjectBucket(projectKey),
        status,
        contextObserved,
        hasTokens,
        tokensTotal,
        amount,
        priceCurrency,
        durationMs
      );
      if (source === 'app_llm' && (purpose === null || purpose === 'task_draft')) {
        assistantCalls += 1;
        if (status === 'ok') assistantOk += 1;
        else if (status === 'failed') assistantFailed += 1;
        assistantDuration += durationMs;
      }
    };

    for (const row of turnRows) {
      const dayOffset = row.dayOffset;
      if (typeof dayOffset !== 'number' || !Number.isFinite(dayOffset) || dayOffset < 0 || dayOffset >= rangeDays) {
        continue;
      }
      const aggregate = row.turnId ? tokenAggByTurn.get(row.turnId) : undefined;
      if (aggregate) aggregate.matched = true;
      const model = aggregate?.model ?? row.model ?? null;
      const system = row.systemFlag === 1 || isSystemPurpose(row.purpose);
      if (!passesFilters(row.agentId, row.projectId, model, system, row.source, row.purpose)) continue;
      accumulateUnit(
        row.agentId,
        row.sessionId,
        row.projectId,
        model,
        row.status,
        row.durationMs,
        row.ttftMs,
        row.contextObserved === 1,
        aggregate ?? null,
        row.source,
        row.purpose,
        dayOffset
      );
    }

    for (const row of appLlmRows) {
      const dayOffset = row.dayOffset;
      if (typeof dayOffset !== 'number' || !Number.isFinite(dayOffset) || dayOffset < 0 || dayOffset >= rangeDays) {
        continue;
      }
      const rawPurpose = row.purpose;
      const system = row.systemFlag === 1 || isSystemPurpose(rawPurpose);
      const hasTokenFields =
        row.input !== null ||
        row.output !== null ||
        row.cacheRead !== null ||
        row.cacheWrite !== null ||
        row.thought !== null ||
        row.total !== null;
      let tokens: UnitTokens | null = null;
      if (hasTokenFields) {
        const input = safeCount(row.input);
        const output = safeCount(row.output);
        const cacheRead = safeCount(row.cacheRead);
        const cacheWrite = safeCount(row.cacheWrite);
        const thought = safeCount(row.thought);
        tokens = {
          input,
          output,
          cacheRead,
          cacheWrite,
          thought,
          total:
            row.total !== null && row.total !== undefined
              ? safeCount(row.total)
              : input + output + cacheRead + cacheWrite + thought
        };
      }
      const purpose = rawPurpose ?? 'task_draft';
      if (!passesFilters(null, row.projectId, row.model ?? null, system, 'app_llm', purpose)) continue;
      accumulateUnit(
        null,
        row.sessionId,
        row.projectId,
        row.model ?? null,
        row.status,
        row.durationMs,
        row.ttftMs,
        false,
        tokens,
        'app_llm',
        purpose,
        dayOffset
      );
    }

    const unmatchedGroups = new Map<string, { first: UsageTokenRow; aggregate: TokenAggregate }>();
    for (const row of tokenRows) {
      if (row.turnId) {
        const matched = tokenAggByTurn.get(row.turnId);
        if (matched?.matched) continue;
      }
      const key = row.turnId ?? `row:${row.id}`;
      let group = unmatchedGroups.get(key);
      if (!group) {
        group = { first: row, aggregate: createTokenAggregate() };
        unmatchedGroups.set(key, group);
      } else if (
        row.recordedAt > group.first.recordedAt ||
        (row.recordedAt === group.first.recordedAt && row.id > group.first.id)
      ) {
        group.first = row;
      }
      addTokenRow(group.aggregate, row);
    }
    if (unmatchedGroups.size > 0) {
      const rawJsonStatement = sqlite.prepare('SELECT raw_json AS rawJson FROM usage_records WHERE id = ?');
      for (const group of unmatchedGroups.values()) {
        const first = group.first;
        const dayOffset = toDayOffset(first.recordedAt);
        if (dayOffset < 0 || dayOffset >= rangeDays) continue;
        const model = group.aggregate.model ?? first.model ?? null;
        const rawRow = rawJsonStatement.get(first.id) as { rawJson: string | null } | undefined;
        const system = rawHasSystemFlag(rawRow?.rawJson ?? null) || isSystemPurpose(first.purpose);
        if (
          !passesFilters(first.agentId, first.projectId, model, system, first.source, first.purpose)
        ) {
          continue;
        }
        accumulateUnit(
          first.agentId,
          first.sessionId,
          first.projectId,
          model,
          normalizeStatus(first.status),
          Math.max(0, first.durationMs ?? 0),
          first.ttftMs !== null ? Math.max(0, first.ttftMs) : null,
          false,
          group.aggregate,
          first.source,
          first.purpose,
          dayOffset
        );
      }
    }

    const reportedByCurrency = new Map<string, number>();
    for (const snapshot of snapshotCosts) {
      reportedByCurrency.set(
        snapshot.currency,
        (reportedByCurrency.get(snapshot.currency) ?? 0) + snapshot.amount
      );
      if (snapshot.row.agentId) {
        addCostToBucket(ensureAgentBucket(snapshot.row.agentId), snapshot.currency, snapshot.amount, true);
      }
      const modelKey = snapshot.model ?? '__unreported_model__';
      addCostToBucket(ensureModelBucket(modelKey), snapshot.currency, snapshot.amount, true);
      const projectKey = snapshot.row.projectId ?? '__unassigned__';
      addCostToBucket(ensureProjectBucket(projectKey), snapshot.currency, snapshot.amount, true);
    }

    const finalizeBuckets = (map: Map<string, Bucket>): UsageDimensionRowDto[] =>
      [...map.values()]
        .map((bucket) => {
          const row = bucket.row;
          row.successRate = row.turns > 0 ? row.ok / row.turns : 0;
          row.tokenCoverage = row.turns > 0 ? row.tokenDetailTurns / row.turns : 0;
          row.avgDurationMs =
            bucket.durationWeight > 0 ? Math.round(bucket.durationSum / bucket.durationWeight) : 0;
          row.reportedCosts = currencySums(bucket.reported);
          row.estimatedCosts = currencySums(bucket.estimated);
          if (!row.note && row.turns > 0 && row.tokensTotal === null) {
            row.note = '未上报 Token 明细';
          }
          return row;
        })
        .sort((a, b) => b.turns - a.turns || a.name.localeCompare(b.name));

    let p95DurationMs = 0;
    if (durationCount > 0) {
      const sortedDurations = durations.subarray(0, durationCount);
      sortedDurations.sort();
      const index = Math.min(durationCount - 1, Math.max(0, Math.ceil(durationCount * 0.95) - 1));
      p95DurationMs = Math.round(sortedDurations[index] ?? 0);
    }

    let assistant: UsageAssistantSummaryDto | null = null;
    if (assistantCalls > 0) {
      const startMs = rangeStart.getTime();
      const endMs = now.getTime() + DAY_MS;
      const adopted = listTaskRecords(this.appDb, workspaceId).filter((task) => {
        const created = Date.parse(task.createdAt);
        if (Number.isNaN(created) || created < startMs || created > endMs) return false;
        if (task.status === 'canceled') return false;
        if (projectFilter && task.projectId !== projectFilter) return false;
        const sourceRef = isRecord(task.sourceRef) ? task.sourceRef : null;
        const createdBy = isRecord(task.createdBy) ? task.createdBy : null;
        const method = sourceRef?.['captureMethod'] ?? createdBy?.['captureMethod'];
        return method === 'nl' && typeof sourceRef?.['draftId'] === 'string';
      }).length;
      assistant = {
        calls: assistantCalls,
        ok: assistantOk,
        failed: assistantFailed,
        successRate: assistantCalls > 0 ? assistantOk / assistantCalls : 0,
        avgDurationMs: assistantCalls > 0 ? Math.round(assistantDuration / assistantCalls) : 0,
        draftsAdopted: adopted,
        adoptionRate: assistantOk > 0 ? Math.min(1, adopted / assistantOk) : 0
      };
    }

    const byDay: UsageTrendPointDto[] = [];
    for (let day = rangeDays - 1; day >= 0; day -= 1) {
      const input = dayInput[day] ?? 0;
      const output = dayOutput[day] ?? 0;
      const cache = dayCache[day] ?? 0;
      const thought = dayThought[day] ?? 0;
      byDay.push({
        dayOffset: day,
        label: dayLabel(day, now),
        input,
        output,
        cache,
        thought,
        total: input + output + cache + thought
      });
    }

    const tokens =
      tokenDetailTurns > 0
        ? {
            input: tIn,
            output: tOut,
            cacheRead: tCacheRead,
            cacheWrite: tCacheWrite,
            thought: tThought,
            total: tTotal
          }
        : null;

    const summary: UsageSummaryDto = {
      turns,
      ok,
      cancelled,
      failed,
      successRate: turns > 0 ? ok / turns : 0,
      activeAgents: activeAgents.size,
      activeSessions: activeSessions.size,
      tokens,
      reportedCosts: currencySums(reportedByCurrency),
      estimatedCosts: currencySums(estimatedByCurrency),
      hasPricedTokenTurns,
      unpricedTokenTurns,
      contextCoverage: turns > 0 ? contextSnapshots / turns : 0,
      tokenCoverage: turns > 0 ? tokenDetailTurns / turns : 0,
      avgDurationMs: turns > 0 ? Math.round(durationSum / turns) : 0,
      p95DurationMs,
      ttftMs: ttftWeight > 0 ? Math.round(ttftSum / ttftWeight) : null,
      byDay,
      trendStartLabel: dayLabel(rangeDays - 1, now),
      trendEndLabel: '今天',
      byAgent: finalizeBuckets(agentBuckets),
      byModel: finalizeBuckets(modelBuckets),
      byProject: finalizeBuckets(projectBuckets),
      assistant
    };

    const agentIds = new Set(agents.map((agent) => agent.id));
    const importFailures = listSessionImportRunRecords(this.appDb)
      .filter((run) => {
        if (run.status !== 'failed' && run.status !== 'timeout') return false;
        if (run.startedAt < rangeStartIso) return false;
        return run.agentId !== null && agentIds.has(run.agentId);
      }).length;

    return {
      summary,
      filterOptions: {
        models: listWorkspaceUsageModels(this.appDb, workspaceId),
        currencies: listWorkspaceUsageCurrencies(this.appDb, workspaceId)
      },
      workspaceUsageCount: countWorkspaceUsage(this.appDb, workspaceId),
      importFailures,
      generatedAt: now.toISOString()
    };
  }

  exportCsv(input: UsageQueryInput): UsageExportCsvResult {
    const { summary } = this.getSummary(input);
    const header = [
      'section',
      'key',
      'name',
      'turns',
      'ok',
      'failed',
      'cancelled',
      'success_rate',
      'tokens_input',
      'tokens_output',
      'tokens_cache',
      'tokens_thought',
      'tokens_total',
      'token_detail_turns',
      'context_snapshots',
      'token_coverage',
      'reported_costs',
      'estimated_costs',
      'unpriced_token_turns',
      'avg_duration_ms'
    ];
    const formatCosts = (sums: CurrencySumDto[]): string =>
      sums.map((item) => `${item.currency} ${item.amount}`).join('; ');
    const lines: string[] = [header.map(csvCell).join(',')];
    const pushRow = (
      section: string,
      key: string,
      name: string,
      row: {
        turns: number;
        ok: number;
        failed: number;
        cancelled: number;
        successRate: number;
        tokensTotal: number | null;
        tokenDetailTurns: number;
        contextSnapshots: number;
        tokenCoverage: number;
        reportedCosts: CurrencySumDto[];
        estimatedCosts: CurrencySumDto[];
        unpricedTokenTurns: number;
        avgDurationMs: number;
      },
      tokens?: TokenCountsDto | null
    ): void => {
      lines.push(
        [
          section,
          key,
          name,
          row.turns,
          row.ok,
          row.failed,
          row.cancelled,
          row.successRate.toFixed(4),
          tokens?.input ?? '',
          tokens?.output ?? '',
          tokens ? tokens.cacheRead + tokens.cacheWrite : '',
          tokens?.thought ?? '',
          row.tokensTotal ?? '',
          row.tokenDetailTurns,
          row.contextSnapshots,
          row.tokenCoverage.toFixed(4),
          formatCosts(row.reportedCosts),
          formatCosts(row.estimatedCosts),
          row.unpricedTokenTurns,
          row.avgDurationMs
        ]
          .map(csvCell)
          .join(',')
      );
    };
    pushRow(
      'summary',
      'all',
      'all',
      {
        turns: summary.turns,
        ok: summary.ok,
        failed: summary.failed,
        cancelled: summary.cancelled,
        successRate: summary.successRate,
        tokensTotal: summary.tokens?.total ?? null,
        tokenDetailTurns: summary.tokens ? Math.round(summary.tokenCoverage * summary.turns) : 0,
        contextSnapshots: Math.round(summary.contextCoverage * summary.turns),
        tokenCoverage: summary.tokenCoverage,
        reportedCosts: summary.reportedCosts,
        estimatedCosts: summary.estimatedCosts,
        unpricedTokenTurns: summary.unpricedTokenTurns,
        avgDurationMs: summary.avgDurationMs
      },
      summary.tokens
    );
    for (const [section, rows] of [
      ['agent', summary.byAgent],
      ['model', summary.byModel],
      ['project', summary.byProject]
    ] as const) {
      for (const row of rows) {
        pushRow(section, row.key, row.name, row);
      }
    }
    if (summary.assistant) {
      lines.push(
        [
          'assistant',
          'assistant',
          '任务助手',
          summary.assistant.calls,
          summary.assistant.ok,
          summary.assistant.failed,
          0,
          summary.assistant.successRate.toFixed(4),
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          `draftsAdopted=${summary.assistant.draftsAdopted}`,
          `adoptionRate=${summary.assistant.adoptionRate.toFixed(4)}`,
          '',
          summary.assistant.avgDurationMs
        ]
          .map(csvCell)
          .join(',')
      );
    }
    const rowCount = lines.length - 1;
    return {
      filename: `cotast-usage-summary-${input.range}.csv`,
      csv: `${lines.join('\n')}\n`,
      notice: '仅导出所选筛选条件下的用量汇总，不含会话正文、提示词、MCP 调用参数或凭据；费用仅供参考。',
      rowCount
    };
  }

  listPrices(): ModelPriceListResult {
    return { prices: listModelPriceRows(this.appDb).map(priceToDto) };
  }

  private findPriceDtoById(id: string): ModelPriceDto | null {
    const row = getModelPriceRow(this.appDb, id);
    return row ? priceToDto(row) : null;
  }

  upsertPrice(input: ModelPriceInput): ModelPriceUpsertResult {
    const parsed = modelPriceInputSchema.parse(input);
    const nowIso = this.now().toISOString();
    let row: ModelPriceRow | null;
    if (parsed.id) {
      row = getModelPriceRow(this.appDb, parsed.id);
    } else {
      row = findModelPriceRow(this.appDb, {
        provider: parsed.provider,
        model: parsed.model,
        currency: parsed.currency,
        effectiveFrom: parsed.effectiveFrom
      });
    }
    const next: ModelPriceRow = {
      id: row?.id ?? parsed.id ?? `price_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
      provider: parsed.provider,
      model: parsed.model,
      currency: parsed.currency,
      inputPerMtok: parsed.inputPerMtok,
      outputPerMtok: parsed.outputPerMtok,
      cacheReadPerMtok: parsed.cacheReadPerMtok,
      cacheWritePerMtok: parsed.cacheWritePerMtok,
      effectiveFrom: parsed.effectiveFrom,
      updatedAt: nowIso
    };
    if (row) {
      updateModelPriceRow(this.appDb, next);
    } else {
      insertModelPriceRow(this.appDb, next);
    }
    return { price: priceToDto(next), prices: listModelPriceRows(this.appDb).map(priceToDto) };
  }

  removePrice(id: string): ModelPriceRemoveResult {
    const removed = deleteModelPriceRow(this.appDb, id);
    return { removed, prices: listModelPriceRows(this.appDb).map(priceToDto) };
  }

  addSamplePrices(): ModelPriceAddSamplesResult {
    let added = 0;
    const nowIso = this.now().toISOString();
    for (const sample of SAMPLE_PRICES) {
      const existing = findModelPriceRow(this.appDb, {
        provider: sample.provider,
        model: sample.model,
        currency: sample.currency,
        effectiveFrom: sample.effectiveFrom
      });
      if (existing) continue;
      const byId = getModelPriceRow(this.appDb, sample.id);
      const row: ModelPriceRow = {
        id: byId ? `price_${randomUUID().replace(/-/g, '').slice(0, 16)}` : sample.id,
        provider: sample.provider,
        model: sample.model,
        currency: sample.currency,
        inputPerMtok: sample.inputPerMtok,
        outputPerMtok: sample.outputPerMtok,
        cacheReadPerMtok: sample.cacheReadPerMtok,
        cacheWritePerMtok: sample.cacheWritePerMtok,
        effectiveFrom: sample.effectiveFrom,
        updatedAt: nowIso
      };
      insertModelPriceRow(this.appDb, row);
      added += 1;
    }
    return { added, prices: listModelPriceRows(this.appDb).map(priceToDto) };
  }

  exportPrices(): ModelPriceExportResult {
    const prices = listModelPriceRows(this.appDb).map(priceToDto);
    return {
      filename: 'cotast-model-prices.json',
      json: JSON.stringify({ version: 1, exportedAt: this.now().toISOString(), prices }, null, 2),
      notice: '导出文件仅包含模型单价配置，不包含用量记录、会话正文或凭据。'
    };
  }

  importPrices(input: { json: string }): ModelPriceImportResult {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(input.json);
    } catch {
      throw new AppError('VALIDATION_FAILED', '单价文件不是有效的 JSON');
    }
    const candidates = Array.isArray(parsedJson)
      ? parsedJson
      : isRecord(parsedJson) && Array.isArray(parsedJson['prices'])
        ? parsedJson['prices']
        : null;
    if (!candidates) {
      throw new AppError('VALIDATION_FAILED', '单价 JSON 需要是数组或包含 prices 数组');
    }
    const list = candidates.slice(0, 1000);
    let imported = 0;
    let skipped = candidates.length - list.length;
    for (const item of list) {
      if (!isRecord(item)) {
        skipped += 1;
        continue;
      }
      const candidate = {
        ...(typeof item['id'] === 'string' && item['id'].length > 0 ? { id: item['id'] } : {}),
        provider: item['provider'],
        model: item['model'],
        currency: item['currency'],
        inputPerMtok: item['inputPerMtok'],
        outputPerMtok: item['outputPerMtok'],
        cacheReadPerMtok: item['cacheReadPerMtok'] ?? 0,
        cacheWritePerMtok: item['cacheWritePerMtok'] ?? 0,
        effectiveFrom: item['effectiveFrom']
      };
      const parsed = modelPriceInputSchema.safeParse(candidate);
      if (!parsed.success) {
        skipped += 1;
        continue;
      }
      if (parsed.data.id && this.findPriceDtoById(parsed.data.id)) {
        this.upsertPrice({ ...parsed.data, id: parsed.data.id });
      } else {
        this.upsertPrice({ ...parsed.data, ...(parsed.data.id ? { id: parsed.data.id } : {}) });
      }
      imported += 1;
    }
    return { imported, skipped, prices: listModelPriceRows(this.appDb).map(priceToDto) };
  }
}
