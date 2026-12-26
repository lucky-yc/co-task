import type { Agent, CostEntry, ModelPrice, Project, TokenCounts, UsageRecord } from '../fixtures/types';
import type { AvatarTone } from '@cotast/ui';
import type { ModelPriceDto, UsageDimensionRowDto, UsageSummaryDto } from '@cotast/core';
import { ADOPTED_DRAFT_COUNT } from '../fixtures/data';
import { groupCosts, type CurrencySum } from './format';

export type StatsRange = 'today' | 'week' | 'month';

export const STATS_RANGE_OPTIONS: ReadonlyArray<{ value: StatsRange; label: string; days: number }> = [
  { value: 'today', label: '今日', days: 1 },
  { value: 'week', label: '近 7 天', days: 7 },
  { value: 'month', label: '近 30 天', days: 30 }
];

export const RANGE_DAYS: Record<StatsRange, number> = {
  today: 1,
  week: 7,
  month: 30
};

export const ASSISTANT_AGENT_KEY = '__assistant__';

export interface UsageFilter {
  range: StatsRange;
  /** Empty = all agents; otherwise match any selected agent id. */
  agentIds: string[];
  /** When true, only app-owned LLM calls (no agent records). */
  assistantOnly: boolean;
  /** '' = all; or project id. */
  projectId: string;
  /** '' = all; or model id. */
  model: string;
}

export interface TokenTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  thought: number;
  total: number;
}

export interface TrendPoint {
  dayOffset: number;
  label: string;
  input: number;
  output: number;
  cache: number;
  thought: number;
  total: number;
}

export interface DimensionRow {
  key: string;
  name: string;
  glyph: string;
  tone: AvatarTone;
  turns: number;
  ok: number;
  failed: number;
  cancelled: number;
  successRate: number;
  tokensTotal: number | null;
  tokenDetailTurns: number;
  contextSnapshots: number;
  tokenCoverage: number;
  reportedCosts: CurrencySum[];
  estimatedCosts: CurrencySum[];
  unpricedTokenTurns: number;
  avgDurationMs: number;
  note?: string;
}

export interface AssistantSummary {
  calls: number;
  ok: number;
  failed: number;
  successRate: number;
  avgDurationMs: number;
  draftsAdopted: number;
  adoptionRate: number;
}

export interface UsageSummary {
  turns: number;
  ok: number;
  cancelled: number;
  failed: number;
  successRate: number;
  activeAgents: number;
  activeSessions: number;
  tokens: TokenTotals | null;
  reportedCosts: CurrencySum[];
  estimatedCosts: CurrencySum[];
  hasPricedTokenTurns: boolean;
  unpricedTokenTurns: number;
  contextCoverage: number;
  tokenCoverage: number;
  avgDurationMs: number;
  p95DurationMs: number;
  ttftMs: number | null;
  byDay: TrendPoint[];
  trendStartLabel: string;
  trendEndLabel: string;
  byAgent: DimensionRow[];
  byModel: DimensionRow[];
  byProject: DimensionRow[];
  assistant: AssistantSummary | null;
}

/** Deterministic date labels relative to the fixture "today" (Dec 25). */
export function labelForDayOffset(dayOffset: number): string {
  if (dayOffset === 0) {
    return '今天';
  }
  if (dayOffset === 1) {
    return '昨天';
  }
  const decDay = 25 - dayOffset;
  if (decDay >= 1) {
    return `12-${String(decDay).padStart(2, '0')}`;
  }
  const novDay = 30 + decDay;
  return `11-${String(Math.max(1, novDay)).padStart(2, '0')}`;
}

export function filterUsageRecords(records: UsageRecord[], filter: UsageFilter): UsageRecord[] {
  const days = RANGE_DAYS[filter.range];
  return records.filter((record) => {
    if (record.dayOffset >= days) {
      return false;
    }
    if (filter.assistantOnly) {
      if (record.agentId !== undefined) {
        return false;
      }
    } else if (
      filter.agentIds.length > 0 &&
      (record.agentId === undefined || !filter.agentIds.includes(record.agentId))
    ) {
      return false;
    }
    if (filter.projectId !== '' && record.projectId !== filter.projectId) {
      return false;
    }
    if (filter.model !== '' && record.model !== filter.model) {
      return false;
    }
    return true;
  });
}

function addTokens(total: TokenTotals, tokens: TokenCounts): void {
  total.input += tokens.input;
  total.output += tokens.output;
  total.cacheRead += tokens.cacheRead;
  total.cacheWrite += tokens.cacheWrite;
  total.thought += tokens.thought;
  total.total += tokens.total;
}

function priceFor(model: string | undefined, prices: ModelPrice[]): ModelPrice | undefined {
  if (!model) {
    return undefined;
  }
  return prices.find((price) => price.model === model);
}

function estimateCost(tokens: TokenCounts, price: ModelPrice): number {
  return (
    (tokens.input / 1_000_000) * price.inputPerMtok +
    (tokens.output / 1_000_000) * price.outputPerMtok +
    (tokens.cacheRead / 1_000_000) * price.cacheReadPerMtok +
    (tokens.cacheWrite / 1_000_000) * price.cacheWritePerMtok
  );
}

interface Bucket {
  row: DimensionRow;
  estimated: Map<string, number>;
}

function newBucket(key: string, name: string, glyph: string, tone: AvatarTone, note?: string): Bucket {
  return {
    row: {
      key,
      name,
      glyph,
      tone,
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
      note
    },
    estimated: new Map<string, number>()
  };
}

function durationAccumulator(): { weighted: number; weight: number } {
  return { weighted: 0, weight: 0 };
}

function durationFor(map: Map<string, { weighted: number; weight: number }>, key: string): { weighted: number; weight: number } {
  let acc = map.get(key);
  if (!acc) {
    acc = durationAccumulator();
    map.set(key, acc);
  }
  return acc;
}

function addRecordToBucket(bucket: Bucket, record: UsageRecord, prices: ModelPrice[], durations: { weighted: number; weight: number }): void {
  const row = bucket.row;
  row.turns += record.turns;
  row.ok += record.ok;
  row.failed += record.failed;
  row.cancelled += record.cancelled;
  row.tokenDetailTurns += record.tokenDetailTurns;
  row.contextSnapshots += record.contextSnapshots;

  if (record.tokens) {
    row.tokensTotal = (row.tokensTotal ?? 0) + record.tokens.total;
  }

  const price = priceFor(record.model, prices);
  if (record.tokenDetailTurns > 0) {
    if (price && record.tokens) {
      const amount = estimateCost(record.tokens, price);
      bucket.estimated.set(price.currency, (bucket.estimated.get(price.currency) ?? 0) + amount);
    } else {
      row.unpricedTokenTurns += record.tokenDetailTurns;
    }
  }

  durations.weighted += record.avgDurationMs * record.turns;
  durations.weight += record.turns;
}

function finalizeBucket(bucket: Bucket, durations: { weighted: number; weight: number }, costsAcc: CostEntry[]): DimensionRow {
  const row = bucket.row;
  row.successRate = row.turns > 0 ? row.ok / row.turns : 0;
  row.tokenCoverage = row.turns > 0 ? row.tokenDetailTurns / row.turns : 0;
  row.avgDurationMs = durations.weight > 0 ? durations.weighted / durations.weight : 0;
  row.reportedCosts = groupCosts(costsAcc);
  row.estimatedCosts = [...bucket.estimated.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }));
  return row;
}

export function summarizeUsage(
  records: UsageRecord[],
  options: {
    prices: ModelPrice[];
    agents: Agent[];
    projects: Project[];
    range: StatsRange;
  }
): UsageSummary {
  const { prices, agents, projects, range } = options;
  const days = RANGE_DAYS[range];

  const agentBuckets = new Map<string, Bucket>();
  const modelBuckets = new Map<string, Bucket>();
  const projectBuckets = new Map<string, Bucket>();
  const agentDurations = new Map<string, { weighted: number; weight: number }>();
  const modelDurations = new Map<string, { weighted: number; weight: number }>();
  const projectDurations = new Map<string, { weighted: number; weight: number }>();
  const agentCosts = new Map<string, CostEntry[]>();
  const modelCosts = new Map<string, CostEntry[]>();
  const projectCosts = new Map<string, CostEntry[]>();

  const tokensTotal: TokenTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thought: 0, total: 0 };
  let hasTokens = false;
  let hasPricedTokenTurns = false;
  const allReportedCosts: CostEntry[] = [];
  const estimatedByCurrency = new Map<string, number>();

  let turns = 0;
  let ok = 0;
  let cancelled = 0;
  let failed = 0;
  let contextSnapshots = 0;
  let tokenDetailTurns = 0;
  let unpricedTokenTurns = 0;
  let durationWeighted = 0;
  let p95Weighted = 0;
  let ttftWeighted = 0;
  let ttftWeight = 0;
  const activeAgentIds = new Set<string>();
  const activeSessionIds = new Set<string>();

  let assistantCalls = 0;
  let assistantOk = 0;
  let assistantFailed = 0;
  let assistantDurationWeighted = 0;

  const dayBuckets = new Map<number, TrendPoint>();
  for (let day = days - 1; day >= 0; day -= 1) {
    dayBuckets.set(day, {
      dayOffset: day,
      label: labelForDayOffset(day),
      input: 0,
      output: 0,
      cache: 0,
      thought: 0,
      total: 0
    });
  }

  const ensureAgentBucket = (record: UsageRecord): Bucket => {
    const key = record.agentId ?? ASSISTANT_AGENT_KEY;
    let bucket = agentBuckets.get(key);
    if (!bucket) {
      const agent = record.agentId ? agents.find((item) => item.id === record.agentId) : undefined;
      if (record.agentId) {
        bucket = newBucket(
          key,
          agent?.name ?? record.agentId,
          agent?.glyph ?? '智',
          agent?.tone ?? 'slate',
          agent?.usageReporting === 'metadata_only'
            ? '仅元数据，未上报 Token'
            : agent?.usageReporting === 'none'
              ? '未上报任何用量'
              : undefined
        );
      } else {
        bucket = newBucket(key, '任务助手（应用自有 LLM）', '助', 'teal', 'L2 · 直接 LLM 调用');
      }
      agentBuckets.set(key, bucket);
      agentDurations.set(key, durationAccumulator());
      agentCosts.set(key, []);
    }
    return bucket;
  };

  const ensureModelBucket = (record: UsageRecord): Bucket => {
    const key = record.model ?? '__unreported_model__';
    let bucket = modelBuckets.get(key);
    if (!bucket) {
      bucket = newBucket(key, record.model ?? '未上报模型', '模', 'slate');
      modelBuckets.set(key, bucket);
      modelDurations.set(key, durationAccumulator());
      modelCosts.set(key, []);
    }
    return bucket;
  };

  const ensureProjectBucket = (record: UsageRecord): Bucket => {
    const key = record.projectId ?? '__unassigned__';
    let bucket = projectBuckets.get(key);
    if (!bucket) {
      const project = record.projectId ? projects.find((item) => item.id === record.projectId) : undefined;
      bucket = newBucket(key, project?.name ?? '未归属项目', '项', project?.tone ?? 'slate');
      projectBuckets.set(key, bucket);
      projectDurations.set(key, durationAccumulator());
      projectCosts.set(key, []);
    }
    return bucket;
  };

  for (const record of records) {
    if (record.dayOffset >= days) {
      continue;
    }
    turns += record.turns;
    ok += record.ok;
    cancelled += record.cancelled;
    failed += record.failed;
    contextSnapshots += record.contextSnapshots;
    tokenDetailTurns += record.tokenDetailTurns;
    durationWeighted += record.avgDurationMs * record.turns;
    p95Weighted += record.p95DurationMs * record.turns;
    if (record.ttftMs !== undefined) {
      ttftWeighted += record.ttftMs * record.turns;
      ttftWeight += record.turns;
    }
    for (const sessionId of record.sessionIds) {
      activeSessionIds.add(sessionId);
    }
    if (record.agentId) {
      activeAgentIds.add(record.agentId);
    }

    if (record.purpose === 'task_draft') {
      assistantCalls += record.turns;
      assistantOk += record.ok;
      assistantFailed += record.failed;
      assistantDurationWeighted += record.avgDurationMs * record.turns;
    }

    if (record.tokens) {
      hasTokens = true;
      addTokens(tokensTotal, record.tokens);
      const point = dayBuckets.get(record.dayOffset);
      if (point) {
        point.input += record.tokens.input;
        point.output += record.tokens.output;
        point.cache += record.tokens.cacheRead + record.tokens.cacheWrite;
        point.thought += record.tokens.thought;
        point.total = point.input + point.output + point.cache + point.thought;
      }
    }

    const price = priceFor(record.model, prices);
    if (record.tokenDetailTurns > 0 && price && record.tokens) {
      hasPricedTokenTurns = true;
      estimatedByCurrency.set(price.currency, (estimatedByCurrency.get(price.currency) ?? 0) + estimateCost(record.tokens, price));
    } else if (record.tokenDetailTurns > 0) {
      unpricedTokenTurns += record.tokenDetailTurns;
    }

    allReportedCosts.push(...record.costs);

    const agentBucket = ensureAgentBucket(record);
    addRecordToBucket(agentBucket, record, prices, durationFor(agentDurations, agentBucket.row.key));
    agentCosts.get(agentBucket.row.key)?.push(...record.costs);

    const modelBucket = ensureModelBucket(record);
    addRecordToBucket(modelBucket, record, prices, durationFor(modelDurations, modelBucket.row.key));
    modelCosts.get(modelBucket.row.key)?.push(...record.costs);

    const projectBucket = ensureProjectBucket(record);
    addRecordToBucket(projectBucket, record, prices, durationFor(projectDurations, projectBucket.row.key));
    projectCosts.get(projectBucket.row.key)?.push(...record.costs);
  }

  const finalize = (
    buckets: Map<string, Bucket>,
    durations: Map<string, { weighted: number; weight: number }>,
    costs: Map<string, CostEntry[]>
  ): DimensionRow[] =>
    [...buckets.values()]
      .map((bucket) =>
        finalizeBucket(
          bucket,
          durations.get(bucket.row.key) ?? { weighted: 0, weight: 0 },
          costs.get(bucket.row.key) ?? []
        )
      )
      .sort((a, b) => b.turns - a.turns || a.name.localeCompare(b.name));

  const byAgent = finalize(agentBuckets, agentDurations, agentCosts);
  const byModel = finalize(modelBuckets, modelDurations, modelCosts);
  const byProject = finalize(projectBuckets, projectDurations, projectCosts);

  const estimatedCosts: CurrencySum[] = [...estimatedByCurrency.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }));

  const byDay = [...dayBuckets.values()];

  return {
    turns,
    ok,
    cancelled,
    failed,
    successRate: turns > 0 ? ok / turns : 0,
    activeAgents: activeAgentIds.size,
    activeSessions: activeSessionIds.size,
    tokens: hasTokens ? tokensTotal : null,
    reportedCosts: groupCosts(allReportedCosts),
    estimatedCosts,
    hasPricedTokenTurns,
    unpricedTokenTurns,
    contextCoverage: turns > 0 ? contextSnapshots / turns : 0,
    tokenCoverage: turns > 0 ? tokenDetailTurns / turns : 0,
    avgDurationMs: turns > 0 ? durationWeighted / turns : 0,
    p95DurationMs: turns > 0 ? p95Weighted / turns : 0,
    ttftMs: ttftWeight > 0 ? ttftWeighted / ttftWeight : null,
    byDay,
    trendStartLabel: labelForDayOffset(days - 1),
    trendEndLabel: '今天',
    byAgent,
    byModel,
    byProject,
    assistant:
      assistantCalls > 0
        ? {
            calls: assistantCalls,
            ok: assistantOk,
            failed: assistantFailed,
            successRate: assistantOk / assistantCalls,
            avgDurationMs: assistantDurationWeighted / assistantCalls,
            draftsAdopted: Math.min(ADOPTED_DRAFT_COUNT, assistantOk),
            adoptionRate: assistantOk > 0 ? Math.min(ADOPTED_DRAFT_COUNT, assistantOk) / assistantOk : 0
          }
        : null
  };
}

/** 7-day summary for an agent card (fixed 7 days regardless of stats filters). */
export function summarizeAgentWeek(
  records: UsageRecord[],
  agentId: string
): { turns: number; contextCoverage: number; tokenCoverage: number; reportedCosts: CurrencySum[]; hasTokens: boolean } {
  const scoped = records.filter((record) => record.agentId === agentId && record.dayOffset < 7);
  let turns = 0;
  let contextSnapshots = 0;
  let tokenDetailTurns = 0;
  let hasTokens = false;
  const costs: CostEntry[] = [];
  for (const record of scoped) {
    turns += record.turns;
    contextSnapshots += record.contextSnapshots;
    tokenDetailTurns += record.tokenDetailTurns;
    if (record.tokens) {
      hasTokens = true;
    }
    costs.push(...record.costs);
  }
  return {
    turns,
    contextCoverage: turns > 0 ? contextSnapshots / turns : 0,
    tokenCoverage: turns > 0 ? tokenDetailTurns / turns : 0,
    reportedCosts: groupCosts(costs),
    hasTokens
  };
}

/* ------------------------- Live IPC mapping helpers ------------------------ */


const LIVE_TONE_MAP: Record<UsageDimensionRowDto['tone'], AvatarTone> = {
  jade: 'jade',
  amber: 'ochre',
  ink: 'slate',
  crimson: 'rose',
  violet: 'plum',
  teal: 'teal',
  slate: 'slate'
};

export function mapLiveDimensionRow(row: UsageDimensionRowDto): DimensionRow {
  return {
    key: row.key,
    name: row.name,
    glyph: row.glyph,
    tone: LIVE_TONE_MAP[row.tone] ?? 'slate',
    turns: row.turns,
    ok: row.ok,
    failed: row.failed,
    cancelled: row.cancelled,
    successRate: row.successRate,
    tokensTotal: row.tokensTotal,
    tokenDetailTurns: row.tokenDetailTurns,
    contextSnapshots: row.contextSnapshots,
    tokenCoverage: row.tokenCoverage,
    reportedCosts: row.reportedCosts,
    estimatedCosts: row.estimatedCosts,
    unpricedTokenTurns: row.unpricedTokenTurns,
    avgDurationMs: row.avgDurationMs,
    ...(row.note ? { note: row.note } : {})
  };
}

export function mapLiveUsageSummary(summary: UsageSummaryDto): UsageSummary {
  return {
    turns: summary.turns,
    ok: summary.ok,
    cancelled: summary.cancelled,
    failed: summary.failed,
    successRate: summary.successRate,
    activeAgents: summary.activeAgents,
    activeSessions: summary.activeSessions,
    tokens: summary.tokens,
    reportedCosts: summary.reportedCosts,
    estimatedCosts: summary.estimatedCosts,
    hasPricedTokenTurns: summary.hasPricedTokenTurns,
    unpricedTokenTurns: summary.unpricedTokenTurns,
    contextCoverage: summary.contextCoverage,
    tokenCoverage: summary.tokenCoverage,
    avgDurationMs: summary.avgDurationMs,
    p95DurationMs: summary.p95DurationMs,
    ttftMs: summary.ttftMs,
    byDay: summary.byDay.map((point) => ({
      dayOffset: point.dayOffset,
      label: point.label,
      input: point.input,
      output: point.output,
      cache: point.cache,
      thought: point.thought,
      total: point.total
    })),
    trendStartLabel: summary.trendStartLabel,
    trendEndLabel: summary.trendEndLabel,
    byAgent: summary.byAgent.map(mapLiveDimensionRow),
    byModel: summary.byModel.map(mapLiveDimensionRow),
    byProject: summary.byProject.map(mapLiveDimensionRow),
    assistant: summary.assistant
  };
}

export function mapLiveModelPrice(dto: ModelPriceDto): ModelPrice {
  return {
    id: dto.id,
    provider: dto.provider,
    model: dto.model,
    currency: dto.currency,
    inputPerMtok: dto.inputPerMtok,
    outputPerMtok: dto.outputPerMtok,
    cacheReadPerMtok: dto.cacheReadPerMtok,
    cacheWritePerMtok: dto.cacheWritePerMtok,
    effectiveFromLabel: dto.effectiveFrom
  };
}

export function emptyUsageSummary(range: StatsRange): UsageSummary {
  const days = RANGE_DAYS[range];
  const byDay: TrendPoint[] = Array.from({ length: days }, (_, index) => {
    const dayOffset = days - 1 - index;
    return { dayOffset, label: labelForDayOffset(dayOffset), input: 0, output: 0, cache: 0, thought: 0, total: 0 };
  });
  return {
    turns: 0,
    ok: 0,
    cancelled: 0,
    failed: 0,
    successRate: 0,
    activeAgents: 0,
    activeSessions: 0,
    tokens: null,
    reportedCosts: [],
    estimatedCosts: [],
    hasPricedTokenTurns: false,
    unpricedTokenTurns: 0,
    contextCoverage: 0,
    tokenCoverage: 0,
    avgDurationMs: 0,
    p95DurationMs: 0,
    ttftMs: null,
    byDay,
    trendStartLabel: '',
    trendEndLabel: '',
    byAgent: [],
    byModel: [],
    byProject: [],
    assistant: null
  };
}
