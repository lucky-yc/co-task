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
  listWorkspaceUsageSince,
  pruneWorkspaceUsage,
  updateModelPriceRow,
  type ModelPriceRow,
  type UsageRecordRow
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

interface TurnUnit {
  id: string;
  source: string;
  kind: 'turn_meta' | 'llm_call';
  purpose: string | null;
  agentId: string | null;
  sessionId: string | null;
  taskId: string | null;
  projectId: string | null;
  model: string | null;
  status: 'ok' | 'failed' | 'cancelled';
  durationMs: number;
  ttftMs: number | null;
  contextObserved: boolean;
  tokenDetail: boolean;
  tokens: UnitTokens | null;
  system: boolean;
  recordedAt: string;
  dayOffset: number;
}

interface Bucket {
  row: UsageDimensionRowDto;
  durationSum: number;
  durationWeight: number;
  estimated: Map<string, number>;
  reported: Map<string, number>;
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

function addTokens(target: UnitTokens, tokens: UnitTokens): void {
  target.input += tokens.input;
  target.output += tokens.output;
  target.cacheRead += tokens.cacheRead;
  target.cacheWrite += tokens.cacheWrite;
  target.thought += tokens.thought;
  target.total += tokens.total;
}

function emptyTokens(): UnitTokens {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thought: 0, total: 0 };
}

function safeCount(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function hasTokenFields(row: UsageRecordRow): boolean {
  return (
    row.kind === 'llm_call' &&
    (row.inputTokens !== null ||
      row.outputTokens !== null ||
      row.cacheReadTokens !== null ||
      row.cacheWriteTokens !== null ||
      row.thoughtTokens !== null ||
      row.totalTokens !== null)
  );
}

function rowTokens(row: UsageRecordRow): UnitTokens {
  const input = safeCount(row.inputTokens);
  const output = safeCount(row.outputTokens);
  const cacheRead = safeCount(row.cacheReadTokens);
  const cacheWrite = safeCount(row.cacheWriteTokens);
  const thought = safeCount(row.thoughtTokens);
  const total = row.totalTokens !== null && row.totalTokens !== undefined ? safeCount(row.totalTokens) : input + output + cacheRead + cacheWrite + thought;
  return { input, output, cacheRead, cacheWrite, thought, total };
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

function percentile95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return sorted[index] ?? 0;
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
    const rows = listWorkspaceUsageSince(this.appDb, this.workspaceId, rangeStartIso);
    const todayCal = calibrate(now);
    const modelMap = new Map(
      listAgentDtos(this.appDb, this.workspaceId).map((agent) => [agent.id, agent])
    );
    const projectMap = new Map(
      listProjectDtos(this.appDb, this.workspaceId).map((project) => [project.id, project])
    );
    const todayStr = localDateString(now);
    const pricesByModel = new Map<string, ModelPriceDto[]>();
    for (const row of listModelPriceRows(this.appDb)) {
      const dto = priceToDto(row);
      if (dto.effectiveFrom > todayStr) continue;
      const key = dto.model.trim().toLowerCase();
      const list = pricesByModel.get(key);
      if (list) list.push(dto);
      else pricesByModel.set(key, [dto]);
    }
    const sessionCurrencyMap = new Map<string, string>();
    for (const row of rows) {
      if (row.kind !== 'session_snapshot' || !row.sessionId) continue;
      if (sessionCurrencyMap.has(row.sessionId)) continue;
      if (row.costAmount === null || row.costAmount === undefined || row.costSource === 'none') continue;
      if (!row.currency || !usageCurrencySchema.safeParse(row.currency).success) continue;
      sessionCurrencyMap.set(row.sessionId, row.currency);
    }
    const resolvePrice = (unit: TurnUnit): ModelPriceDto | undefined => {
      if (!unit.model) return undefined;
      const candidates = pricesByModel.get(unit.model.trim().toLowerCase());
      if (!candidates || candidates.length === 0) return undefined;
      const currencies = new Set(candidates.map((item) => item.currency));
      if (currencies.size === 1) return candidates[0];
      const reportedCurrency = unit.sessionId ? sessionCurrencyMap.get(unit.sessionId) : undefined;
      if (!reportedCurrency) return undefined;
      return candidates.find((item) => item.currency === reportedCurrency);
    };

    const sessionModelMap = new Map<string, string>();
    for (const row of rows) {
      if (row.model && (row.kind === 'llm_call' || row.kind === 'turn_meta') && row.sessionId) {
        if (!sessionModelMap.has(row.sessionId)) {
          sessionModelMap.set(row.sessionId, row.model);
        }
      }
    }

    const turnMetaRows = rows.filter((row) => row.kind === 'turn_meta');
    const appLlmRows = rows.filter(
      (row) => row.source === 'app_llm' && row.kind === 'llm_call' && row.status !== 'skipped'
    );
    const tokenRows = rows.filter((row) => {
      if (!hasTokenFields(row)) return false;
      return row.source === 'acp_token_usage_draft' || row.source === 'agent_extension' || row.source === 'app_llm';
    });
    const acpTokenByTurn = new Map<string, UsageRecordRow[]>();
    for (const row of tokenRows) {
      if (row.source === 'app_llm') continue;
      if (!row.turnId) continue;
      const list = acpTokenByTurn.get(row.turnId);
      if (list) list.push(row);
      else acpTokenByTurn.set(row.turnId, [row]);
    }

    const toDayOffset = (recordedAt: string): number => {
      const parsed = new Date(recordedAt);
      if (Number.isNaN(parsed.getTime())) return -1;
      return todayCal - calibrate(parsed);
    };

    const systemFlag = (row: UsageRecordRow): boolean => {
      const raw = isRecord(row.rawJson) ? row.rawJson : null;
      return raw?.['system'] === true || isSystemPurpose(row.purpose);
    };

    const units: TurnUnit[] = [];
    for (const row of turnMetaRows) {
      const dayOffset = toDayOffset(row.recordedAt);
      if (dayOffset < 0 || dayOffset >= rangeDays) continue;
      const tokenCandidates = row.turnId ? (acpTokenByTurn.get(row.turnId) ?? []) : [];
      let tokens: UnitTokens | null = null;
      let tokenModel: string | null = null;
      for (const tokenRow of tokenCandidates) {
        const rowTok = rowTokens(tokenRow);
        if (!tokens) tokens = emptyTokens();
        addTokens(tokens, rowTok);
        if (tokenRow.model) tokenModel = tokenRow.model;
      }
      const raw = isRecord(row.rawJson) ? row.rawJson : null;
      units.push({
        id: row.id,
        source: row.source,
        kind: 'turn_meta',
        purpose: row.purpose,
        agentId: row.agentId,
        sessionId: row.sessionId,
        taskId: row.taskId,
        projectId: row.projectId,
        model: tokenModel ?? row.model ?? null,
        status: normalizeStatus(row.status),
        durationMs: Math.max(0, row.durationMs ?? 0),
        ttftMs: row.ttftMs !== null ? Math.max(0, row.ttftMs) : null,
        contextObserved: raw?.['contextObserved'] === true,
        tokenDetail: tokens !== null,
        tokens,
        system: systemFlag(row),
        recordedAt: row.recordedAt,
        dayOffset
      });
    }
    for (const row of appLlmRows) {
      const dayOffset = toDayOffset(row.recordedAt);
      if (dayOffset < 0 || dayOffset >= rangeDays) continue;
      const tokens = hasTokenFields(row) ? rowTokens(row) : null;
      units.push({
        id: row.id,
        source: row.source,
        kind: 'llm_call',
        purpose: row.purpose ?? 'task_draft',
        agentId: null,
        sessionId: row.sessionId,
        taskId: row.taskId,
        projectId: row.projectId,
        model: row.model,
        status: normalizeStatus(row.status),
        durationMs: Math.max(0, row.durationMs ?? 0),
        ttftMs: row.ttftMs !== null ? Math.max(0, row.ttftMs) : null,
        contextObserved: false,
        tokenDetail: tokens !== null,
        tokens,
        system: systemFlag(row),
        recordedAt: row.recordedAt,
        dayOffset
      });
    }

    const matchedTokenIds = new Set<string>();
    const turnMetaById = new Map(turnMetaRows.map((row) => [row.id, row]));
    for (const unit of units) {
      if (unit.kind !== 'turn_meta') continue;
      const row = turnMetaById.get(unit.id);
      if (!row?.turnId) continue;
      for (const tokenRow of acpTokenByTurn.get(row.turnId) ?? []) matchedTokenIds.add(tokenRow.id);
    }
    const unmatchedGroups = new Map<string, UsageRecordRow[]>();
    for (const row of tokenRows) {
      if (row.source === 'app_llm' || matchedTokenIds.has(row.id)) continue;
      const key = row.turnId ?? `row:${row.id}`;
      const list = unmatchedGroups.get(key);
      if (list) list.push(row);
      else unmatchedGroups.set(key, [row]);
    }
    for (const group of unmatchedGroups.values()) {
      const first = group[0];
      if (!first) continue;
      const dayOffset = toDayOffset(first.recordedAt);
      if (dayOffset < 0 || dayOffset >= rangeDays) continue;
      const tokens = emptyTokens();
      let model: string | null = null;
      for (const row of group) {
        addTokens(tokens, rowTokens(row));
        if (row.model) model = row.model;
      }
      units.push({
        id: `synthetic:${first.id}`,
        source: first.source,
        kind: 'llm_call',
        purpose: first.purpose,
        agentId: first.agentId,
        sessionId: first.sessionId,
        taskId: first.taskId,
        projectId: first.projectId,
        model,
        status: normalizeStatus(first.status),
        durationMs: Math.max(0, first.durationMs ?? 0),
        ttftMs: first.ttftMs !== null ? Math.max(0, first.ttftMs) : null,
        contextObserved: false,
        tokenDetail: true,
        tokens,
        system: systemFlag(first),
        recordedAt: first.recordedAt,
        dayOffset
      });
    }

    const agentFilter = input.agentIds && input.agentIds.length > 0 ? new Set(input.agentIds) : null;
    const assistantOnly = input.assistantOnly === true;
    const excludeSystem = input.excludeSystem === true;
    const matchesNonSnapshot = (unit: TurnUnit): boolean => {
      if (assistantOnly) {
        if (unit.source !== 'app_llm') return false;
        if (unit.purpose && unit.purpose !== 'task_draft') return false;
      }
      if (unit.kind === 'llm_call' && unit.source === 'app_llm' && unit.purpose && unit.purpose !== 'task_draft' && assistantOnly) {
        return false;
      }
      if (agentFilter) {
        const key = unit.agentId ?? ASSISTANT_AGENT_KEY;
        if (!agentFilter.has(key)) return false;
      }
      if (input.projectId && unit.projectId !== input.projectId) return false;
      if (input.model && unit.model !== input.model) return false;
      if (excludeSystem && unit.system) return false;
      return true;
    };
    const filteredUnits = units.filter(matchesNonSnapshot);

    const latestSnapshots = new Map<string, UsageRecordRow>();
    for (const row of rows) {
      if (row.kind !== 'session_snapshot') continue;
      const dayOffset = toDayOffset(row.recordedAt);
      if (dayOffset < 0 || dayOffset >= rangeDays) continue;
      const key = row.sessionId ?? `row:${row.id}`;
      if (!latestSnapshots.has(key)) latestSnapshots.set(key, row);
    }
    const snapshotCosts: Array<{ row: UsageRecordRow; amount: number; currency: string; model: string | null }> = [];
    for (const row of latestSnapshots.values()) {
      if (assistantOnly) continue;
      if (agentFilter && (!row.agentId || !agentFilter.has(row.agentId))) continue;
      if (input.projectId && row.projectId !== input.projectId) continue;
      if (excludeSystem && systemFlag(row)) continue;
      const model = row.model ?? (row.sessionId ? sessionModelMap.get(row.sessionId) ?? null : null);
      if (input.model && model !== input.model) continue;
      if (row.costAmount === null || row.costAmount === undefined) continue;
      if (!Number.isFinite(row.costAmount) || row.costAmount < 0) continue;
      if (row.costSource === 'none') continue;
      if (!row.currency || !usageCurrencySchema.safeParse(row.currency).success) continue;
      snapshotCosts.push({ row, amount: row.costAmount, currency: row.currency, model });
    }

    const bucketAgentName = (key: string): { name: string; glyph: string; tone: Tone; note?: string } => {
      if (key === ASSISTANT_AGENT_KEY) {
        return { name: '任务助手（应用自有 LLM）', glyph: '助', tone: 'teal', note: 'L2 · 直接 LLM 调用' };
      }
      const agent = modelMap.get(key);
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
    const agentBuckets = new Map<string, Bucket>();
    const modelBuckets = new Map<string, Bucket>();
    const projectBuckets = new Map<string, Bucket>();
    const ensureBucket = (
      map: Map<string, Bucket>,
      key: string,
      meta: { name: string; glyph: string; tone: Tone; note?: string }
    ): Bucket => {
      let bucket = map.get(key);
      if (!bucket) {
        bucket = newBucket(key, meta);
        map.set(key, bucket);
      }
      return bucket;
    };
    const addCostToBucket = (bucket: Bucket, currency: string, amount: number, reported: boolean): void => {
      const target = reported ? bucket.reported : bucket.estimated;
      target.set(currency, (target.get(currency) ?? 0) + amount);
    };
    const addUnitToBucket = (bucket: Bucket, unit: TurnUnit, price: ModelPriceDto | undefined): void => {
      bucket.row.turns += 1;
      if (unit.status === 'ok') bucket.row.ok += 1;
      else if (unit.status === 'cancelled') bucket.row.cancelled += 1;
      else bucket.row.failed += 1;
      if (unit.contextObserved) bucket.row.contextSnapshots += 1;
      if (unit.tokenDetail) bucket.row.tokenDetailTurns += 1;
      if (unit.tokens) {
        bucket.row.tokensTotal = (bucket.row.tokensTotal ?? 0) + unit.tokens.total;
      }
      if (unit.tokenDetail) {
        if (price && unit.tokens) {
          addCostToBucket(bucket, price.currency, estimateCost(unit.tokens, price), false);
        } else {
          bucket.row.unpricedTokenTurns += 1;
        }
      }
      bucket.durationSum += unit.durationMs;
      bucket.durationWeight += 1;
    };

    const totalTokens = emptyTokens();
    let hasTokens = false;
    let turns = 0;
    let ok = 0;
    let cancelled = 0;
    let failed = 0;
    let contextSnapshots = 0;
    let tokenDetailTurns = 0;
    let unpricedTokenTurns = 0;
    let hasPricedTokenTurns = false;
    const durationSum = { total: 0 };
    const durations: number[] = [];
    let ttftSum = 0;
    let ttftWeight = 0;
    const activeAgents = new Set<string>();
    const activeSessions = new Set<string>();
    const estimatedByCurrency = new Map<string, number>();
    const dayBuckets = new Map<number, UsageTrendPointDto>();
    for (let day = rangeDays - 1; day >= 0; day -= 1) {
      dayBuckets.set(day, {
        dayOffset: day,
        label: dayLabel(day, now),
        input: 0,
        output: 0,
        cache: 0,
        thought: 0,
        total: 0
      });
    }

    for (const unit of filteredUnits) {
      turns += 1;
      if (unit.status === 'ok') ok += 1;
      else if (unit.status === 'cancelled') cancelled += 1;
      else failed += 1;
      if (unit.contextObserved) contextSnapshots += 1;
      if (unit.tokenDetail) tokenDetailTurns += 1;
      if (unit.agentId) activeAgents.add(unit.agentId);
      if (unit.sessionId) activeSessions.add(unit.sessionId);
      durationSum.total += unit.durationMs;
      durations.push(unit.durationMs);
      if (unit.ttftMs !== null) {
        ttftSum += unit.ttftMs;
        ttftWeight += 1;
      }
      const price = resolvePrice(unit);
      if (unit.tokens) {
        hasTokens = true;
        addTokens(totalTokens, unit.tokens);
        const point = dayBuckets.get(unit.dayOffset);
        if (point) {
          point.input += unit.tokens.input;
          point.output += unit.tokens.output;
          point.cache += unit.tokens.cacheRead + unit.tokens.cacheWrite;
          point.thought += unit.tokens.thought;
          point.total = point.input + point.output + point.cache + point.thought;
        }
      }
      if (unit.tokenDetail) {
        if (price && unit.tokens) {
          hasPricedTokenTurns = true;
          const amount = estimateCost(unit.tokens, price);
          estimatedByCurrency.set(price.currency, (estimatedByCurrency.get(price.currency) ?? 0) + amount);
        } else {
          unpricedTokenTurns += 1;
        }
      }
      const agentKey = unit.agentId ?? ASSISTANT_AGENT_KEY;
      addUnitToBucket(
        ensureBucket(agentBuckets, agentKey, bucketAgentName(agentKey)),
        unit,
        price
      );
      const modelKey = unit.model ?? '__unreported_model__';
      addUnitToBucket(ensureBucket(modelBuckets, modelKey, bucketModelName(modelKey)), unit, price);
      const projectKey = unit.projectId ?? '__unassigned__';
      addUnitToBucket(ensureBucket(projectBuckets, projectKey, bucketProjectName(projectKey)), unit, price);
    }

    const reportedByCurrency = new Map<string, number>();
    for (const snapshot of snapshotCosts) {
      reportedByCurrency.set(
        snapshot.currency,
        (reportedByCurrency.get(snapshot.currency) ?? 0) + snapshot.amount
      );
      if (snapshot.row.agentId) {
        addCostToBucket(
          ensureBucket(agentBuckets, snapshot.row.agentId, bucketAgentName(snapshot.row.agentId)),
          snapshot.currency,
          snapshot.amount,
          true
        );
      }
      const modelKey = snapshot.model ?? '__unreported_model__';
      addCostToBucket(
        ensureBucket(modelBuckets, modelKey, bucketModelName(modelKey)),
        snapshot.currency,
        snapshot.amount,
        true
      );
      const projectKey = snapshot.row.projectId ?? '__unassigned__';
      addCostToBucket(
        ensureBucket(projectBuckets, projectKey, bucketProjectName(projectKey)),
        snapshot.currency,
        snapshot.amount,
        true
      );
    }

    const finalizeBuckets = (map: Map<string, Bucket>): UsageDimensionRowDto[] =>
      [...map.values()]
        .map((bucket) => {
          const row = bucket.row;
          row.successRate = row.turns > 0 ? row.ok / row.turns : 0;
          row.tokenCoverage = row.turns > 0 ? row.tokenDetailTurns / row.turns : 0;
          row.avgDurationMs = bucket.durationWeight > 0 ? Math.round(bucket.durationSum / bucket.durationWeight) : 0;
          row.reportedCosts = currencySums(bucket.reported);
          row.estimatedCosts = currencySums(bucket.estimated);
          if (!row.note && row.turns > 0 && row.tokensTotal === null) {
            row.note = '未上报 Token 明细';
          }
          return row;
        })
        .sort((a, b) => b.turns - a.turns || a.name.localeCompare(b.name));

    const assistantUnits = filteredUnits.filter(
      (unit) =>
        unit.source === 'app_llm' && (unit.purpose === null || unit.purpose === 'task_draft')
    );
    let assistant: UsageAssistantSummaryDto | null = null;
    if (assistantUnits.length > 0) {
      const calls = assistantUnits.length;
      const aOk = assistantUnits.filter((unit) => unit.status === 'ok').length;
      const aFailed = assistantUnits.filter((unit) => unit.status === 'failed').length;
      const aDuration = assistantUnits.reduce((sum, unit) => sum + unit.durationMs, 0);
      const startMs = rangeStart.getTime();
      const endMs = now.getTime() + DAY_MS;
      const adopted = listTaskRecords(this.appDb, this.workspaceId).filter((task) => {
        const created = Date.parse(task.createdAt);
        if (Number.isNaN(created) || created < startMs || created > endMs) return false;
        if (task.status === 'canceled') return false;
        if (input.projectId && task.projectId !== input.projectId) return false;
        const sourceRef = isRecord(task.sourceRef) ? task.sourceRef : null;
        const createdBy = isRecord(task.createdBy) ? task.createdBy : null;
        const method = sourceRef?.['captureMethod'] ?? createdBy?.['captureMethod'];
        return method === 'nl' && typeof sourceRef?.['draftId'] === 'string';
      }).length;
      assistant = {
        calls,
        ok: aOk,
        failed: aFailed,
        successRate: calls > 0 ? aOk / calls : 0,
        avgDurationMs: calls > 0 ? Math.round(aDuration / calls) : 0,
        draftsAdopted: adopted,
        adoptionRate: aOk > 0 ? Math.min(1, adopted / aOk) : 0
      };
    }

    const summary: UsageSummaryDto = {
      turns,
      ok,
      cancelled,
      failed,
      successRate: turns > 0 ? ok / turns : 0,
      activeAgents: activeAgents.size,
      activeSessions: activeSessions.size,
      tokens: hasTokens ? totalTokens : null,
      reportedCosts: currencySums(reportedByCurrency),
      estimatedCosts: currencySums(estimatedByCurrency),
      hasPricedTokenTurns,
      unpricedTokenTurns,
      contextCoverage: turns > 0 ? contextSnapshots / turns : 0,
      tokenCoverage: turns > 0 ? tokenDetailTurns / turns : 0,
      avgDurationMs: turns > 0 ? Math.round(durationSum.total / turns) : 0,
      p95DurationMs: Math.round(percentile95(durations)),
      ttftMs: ttftWeight > 0 ? Math.round(ttftSum / ttftWeight) : null,
      byDay: [...dayBuckets.values()],
      trendStartLabel: dayLabel(rangeDays - 1, now),
      trendEndLabel: '今天',
      byAgent: finalizeBuckets(agentBuckets),
      byModel: finalizeBuckets(modelBuckets),
      byProject: finalizeBuckets(projectBuckets),
      assistant
    };

    const agents = listAgentDtos(this.appDb, this.workspaceId);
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
        models: listWorkspaceUsageModels(this.appDb, this.workspaceId),
        currencies: listWorkspaceUsageCurrencies(this.appDb, this.workspaceId)
      },
      workspaceUsageCount: countWorkspaceUsage(this.appDb, this.workspaceId),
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
