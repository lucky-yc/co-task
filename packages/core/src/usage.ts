import { z } from 'zod';

export const USAGE_SOURCES = [
  'app_llm',
  'acp_usage_update',
  'acp_token_usage_draft',
  'agent_extension',
  'turn_meta'
] as const;
export type UsageSource = (typeof USAGE_SOURCES)[number];

export const USAGE_KINDS = ['llm_call', 'turn_meta', 'session_snapshot'] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

export const USAGE_STATUSES = ['ok', 'cancelled', 'failed', 'skipped'] as const;
export type UsageStatus = (typeof USAGE_STATUSES)[number];

export const USAGE_COST_SOURCES = ['agent_reported', 'local_estimate', 'none'] as const;
export type UsageCostSource = (typeof USAGE_COST_SOURCES)[number];

export const USAGE_RANGES = ['today', 'week', 'month'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

export const USAGE_RETENTION_DEFAULT_DAYS = 180;
export const USAGE_RETENTION_MIN_DAYS = 7;
export const USAGE_RETENTION_MAX_DAYS = 3650;

export const TOKEN_USAGE_DRAFT_SETTING_KEY = 'usage.tokenUsageDraft';
export const USAGE_RETENTION_SETTING_KEY = 'usage.retentionDays';

export const tokenCountsSchema = z
  .object({
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
    cacheRead: z.number().int().nonnegative(),
    cacheWrite: z.number().int().nonnegative(),
    thought: z.number().int().nonnegative(),
    total: z.number().int().nonnegative()
  })
  .strict();
export type TokenCountsDto = z.infer<typeof tokenCountsSchema>;

export const tokenTotalsSchema = tokenCountsSchema;
export type TokenTotalsDto = z.infer<typeof tokenTotalsSchema>;

export const currencySumSchema = z
  .object({
    currency: z.string().min(1),
    amount: z.number()
  })
  .strict();
export type CurrencySumDto = z.infer<typeof currencySumSchema>;

export const usageTrendPointSchema = z
  .object({
    dayOffset: z.number().int().nonnegative(),
    label: z.string().min(1),
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
    cache: z.number().int().nonnegative(),
    thought: z.number().int().nonnegative(),
    total: z.number().int().nonnegative()
  })
  .strict();
export type UsageTrendPointDto = z.infer<typeof usageTrendPointSchema>;

export const usageDimensionRowSchema = z
  .object({
    key: z.string().min(1),
    name: z.string(),
    glyph: z.string(),
    tone: z.enum(['jade', 'amber', 'ink', 'crimson', 'violet', 'teal', 'slate']),
    turns: z.number().int().nonnegative(),
    ok: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
    successRate: z.number().min(0).max(1),
    tokensTotal: z.number().int().nonnegative().nullable(),
    tokenDetailTurns: z.number().int().nonnegative(),
    contextSnapshots: z.number().int().nonnegative(),
    tokenCoverage: z.number().min(0).max(1),
    reportedCosts: z.array(currencySumSchema),
    estimatedCosts: z.array(currencySumSchema),
    unpricedTokenTurns: z.number().int().nonnegative(),
    avgDurationMs: z.number().int().nonnegative(),
    note: z.string().optional()
  })
  .strict();
export type UsageDimensionRowDto = z.infer<typeof usageDimensionRowSchema>;

export const usageAssistantSummarySchema = z
  .object({
    calls: z.number().int().nonnegative(),
    ok: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    successRate: z.number().min(0).max(1),
    avgDurationMs: z.number().int().nonnegative(),
    draftsAdopted: z.number().int().nonnegative(),
    adoptionRate: z.number().min(0).max(1)
  })
  .strict();
export type UsageAssistantSummaryDto = z.infer<typeof usageAssistantSummarySchema>;

export const usageSummarySchema = z
  .object({
    turns: z.number().int().nonnegative(),
    ok: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    successRate: z.number().min(0).max(1),
    activeAgents: z.number().int().nonnegative(),
    activeSessions: z.number().int().nonnegative(),
    tokens: tokenTotalsSchema.nullable(),
    reportedCosts: z.array(currencySumSchema),
    estimatedCosts: z.array(currencySumSchema),
    hasPricedTokenTurns: z.boolean(),
    unpricedTokenTurns: z.number().int().nonnegative(),
    contextCoverage: z.number().min(0).max(1),
    tokenCoverage: z.number().min(0).max(1),
    avgDurationMs: z.number().int().nonnegative(),
    p95DurationMs: z.number().int().nonnegative(),
    ttftMs: z.number().int().nonnegative().nullable(),
    byDay: z.array(usageTrendPointSchema),
    trendStartLabel: z.string().min(1),
    trendEndLabel: z.string().min(1),
    byAgent: z.array(usageDimensionRowSchema),
    byModel: z.array(usageDimensionRowSchema),
    byProject: z.array(usageDimensionRowSchema),
    assistant: usageAssistantSummarySchema.nullable()
  })
  .strict();
export type UsageSummaryDto = z.infer<typeof usageSummarySchema>;

export const usageQueryInputSchema = z
  .object({
    range: z.enum(USAGE_RANGES),
    agentIds: z.array(z.string().min(1)).max(100).optional(),
    assistantOnly: z.boolean().optional(),
    projectId: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    excludeSystem: z.boolean().optional()
  })
  .strict();
export type UsageQueryInput = z.infer<typeof usageQueryInputSchema>;

export const usageSummaryOutputSchema = z
  .object({
    summary: usageSummarySchema,
    filterOptions: z
      .object({
        models: z.array(z.string()),
        currencies: z.array(z.string())
      })
      .strict(),
    workspaceUsageCount: z.number().int().nonnegative(),
    importFailures: z.number().int().nonnegative(),
    generatedAt: z.string().min(1)
  })
  .strict();
export type UsageSummaryOutput = z.infer<typeof usageSummaryOutputSchema>;

export const usageCurrencySchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^(?:[A-Za-z]{2,12}|credits:[A-Za-z0-9_.-]{1,32})$/);

const nonNegativePriceSchema = z.number().finite().nonnegative().max(1_000_000_000);
export const modelPriceDtoSchema = z
  .object({
    id: z.string().min(1),
    provider: z.string().min(1),
    model: z.string().min(1),
    currency: usageCurrencySchema,
    inputPerMtok: nonNegativePriceSchema,
    outputPerMtok: nonNegativePriceSchema,
    cacheReadPerMtok: nonNegativePriceSchema,
    cacheWritePerMtok: nonNegativePriceSchema,
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    updatedAt: z.string().min(1)
  })
  .strict();
export type ModelPriceDto = z.infer<typeof modelPriceDtoSchema>;

export const modelPriceInputSchema = z
  .object({
    id: z.string().min(1).optional(),
    provider: z.string().min(1).max(120),
    model: z.string().min(1).max(200),
    currency: usageCurrencySchema,
    inputPerMtok: nonNegativePriceSchema,
    outputPerMtok: nonNegativePriceSchema,
    cacheReadPerMtok: nonNegativePriceSchema,
    cacheWritePerMtok: nonNegativePriceSchema,
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  })
  .strict();
export type ModelPriceInput = z.infer<typeof modelPriceInputSchema>;

export const modelPriceListOutputSchema = z
  .object({
    prices: z.array(modelPriceDtoSchema)
  })
  .strict();

export const modelPriceUpsertOutputSchema = z
  .object({
    price: modelPriceDtoSchema,
    prices: z.array(modelPriceDtoSchema)
  })
  .strict();

export const modelPriceRemoveInputSchema = z.object({ id: z.string().min(1) }).strict();

export const modelPriceRemoveOutputSchema = z
  .object({
    removed: z.boolean(),
    prices: z.array(modelPriceDtoSchema)
  })
  .strict();

export const modelPriceAddSamplesOutputSchema = z
  .object({
    added: z.number().int().nonnegative(),
    prices: z.array(modelPriceDtoSchema)
  })
  .strict();

export const modelPriceExportOutputSchema = z
  .object({
    filename: z.string().min(1),
    json: z.string(),
    notice: z.string().min(1)
  })
  .strict();

export const modelPriceImportInputSchema = z
  .object({
    json: z.string().min(1).max(1_000_000)
  })
  .strict();

export const modelPriceImportOutputSchema = z
  .object({
    imported: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    prices: z.array(modelPriceDtoSchema)
  })
  .strict();

export const usageExportCsvOutputSchema = z
  .object({
    filename: z.string().min(1),
    csv: z.string(),
    notice: z.string().min(1),
    rowCount: z.number().int().nonnegative()
  })
  .strict();

export const usageClearInputSchema = z.object({ confirm: z.literal(true) }).strict();

export const usageClearOutputSchema = z
  .object({
    deleted: z.number().int().nonnegative(),
    remaining: z.number().int().nonnegative()
  })
  .strict();

export const usageSettingsSchema = z
  .object({
    retentionDays: z
      .number()
      .int()
      .min(USAGE_RETENTION_MIN_DAYS)
      .max(USAGE_RETENTION_MAX_DAYS),
    tokenUsageDraftEnabled: z.boolean()
  })
  .strict();
export type UsageSettingsDto = z.infer<typeof usageSettingsSchema>;

export const usageGetSettingsOutputSchema = z
  .object({ settings: usageSettingsSchema })
  .strict();

export const usageUpdateSettingsInputSchema = z
  .object({
    retentionDays: z
      .number()
      .int()
      .min(USAGE_RETENTION_MIN_DAYS)
      .max(USAGE_RETENTION_MAX_DAYS)
      .optional(),
    tokenUsageDraftEnabled: z.boolean().optional()
  })
  .strict()
  .refine(
    (value) => value.retentionDays !== undefined || value.tokenUsageDraftEnabled !== undefined,
    { message: '至少需要修改一项设置' }
  );
export type UsageUpdateSettingsInput = z.infer<typeof usageUpdateSettingsInputSchema>;

export const usageUpdateSettingsOutputSchema = z
  .object({
    settings: usageSettingsSchema,
    pruned: z.number().int().nonnegative()
  })
  .strict();
