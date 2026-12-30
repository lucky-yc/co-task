import { describe, expect, it } from 'vitest';
import {
  IPC_CHANNELS,
  IPC_CONTRACTS,
  SESSION_IMPORT_RESULT_STATUSES,
  SESSION_RESUME_MODES,
  SESSION_SYNC_CAPABILITY_STATES,
  TOKEN_USAGE_DRAFT_SETTING_KEY,
  USAGE_RANGES,
  USAGE_RETENTION_DEFAULT_DAYS,
  USAGE_RETENTION_MAX_DAYS,
  USAGE_RETENTION_MIN_DAYS,
  defaultSessionImportState,
  modelPriceInputSchema,
  sessionContinueInputSchema,
  sessionContextPackInputSchema,
  sessionContextPackSchema,
  sessionEditResendInputSchema,
  sessionImportStateSchema,
  sessionManualImportInputSchema,
  sessionStartWithContextPackInputSchema,
  sessionSyncCapabilitySchema,
  usageClearInputSchema,
  usageCurrencySchema,
  usageQueryInputSchema,
  usageSummaryOutputSchema,
  usageUpdateSettingsInputSchema
} from '../src/index.js';

const M5_CHANNELS = [
  'sessionsContinue',
  'sessionsManualImport',
  'sessionsGenerateContextPack',
  'sessionsStartWithContextPack',
  'usageGetSummary',
  'usageExportCsv',
  'usagePricesList',
  'usagePricesUpsert',
  'usagePricesRemove',
  'usagePricesAddSamples',
  'usagePricesExport',
  'usagePricesImport',
  'usageClear',
  'usageGetSettings',
  'usageUpdateSettings'
] as const;

describe('core: M5 session sync and usage contracts', () => {
  it('freezes M5 IPC channels and wires schemas for every channel', () => {
    expect(IPC_CHANNELS).toMatchObject({
      sessionsContinue: 'sessions:continue',
      sessionsManualImport: 'sessions:manual-import',
      sessionsGenerateContextPack: 'sessions:generate-context-pack',
      sessionsStartWithContextPack: 'sessions:start-with-context-pack',
      usageGetSummary: 'usage:get-summary',
      usageExportCsv: 'usage:export-csv',
      usagePricesList: 'usage:prices-list',
      usagePricesUpsert: 'usage:prices-upsert',
      usagePricesRemove: 'usage:prices-remove',
      usagePricesAddSamples: 'usage:prices-add-samples',
      usagePricesExport: 'usage:prices-export',
      usagePricesImport: 'usage:prices-import',
      usageClear: 'usage:clear',
      usageGetSettings: 'usage:get-settings',
      usageUpdateSettings: 'usage:update-settings'
    });
    for (const key of M5_CHANNELS) {
      expect(IPC_CHANNELS[key]).toBeTruthy();
      expect(IPC_CONTRACTS[IPC_CHANNELS[key]]).toBeTruthy();
    }
  });

  it('validates session import state, resume modes and capability contract', () => {
    expect(SESSION_RESUME_MODES).toEqual(['load', 'resume']);
    expect(SESSION_IMPORT_RESULT_STATUSES).toEqual([
      'imported',
      'idempotent',
      'truncated_imported',
      'failed',
      'unsupported',
      'cancelled',
      'timeout'
    ]);
    expect(SESSION_SYNC_CAPABILITY_STATES).toEqual([
      'import_resume',
      'resume_only',
      'metadata_only',
      'unsupported'
    ]);
    const defaults = defaultSessionImportState();
    expect(sessionImportStateSchema.parse(defaults)).toEqual(defaults);
    expect(defaults).toMatchObject({
      truncated: false,
      readOnly: false,
      outsideWorkspaceRoot: false,
      requiresResumeAuthorization: false,
      historyNotReplayed: false,
      warnings: []
    });
    expect(sessionImportStateSchema.safeParse({ ...defaults, extra: true }).success).toBe(false);

    const support = { list: true, load: true, resume: true, close: true };
    const capability = sessionSyncCapabilitySchema.parse({
      state: 'import_resume',
      label: '支持发现、导入与续聊',
      hint: '可用',
      support,
      missing: [],
      canDiscover: true,
      canImport: true,
      canResume: true,
      canOpenExisting: true,
      manualSessionId: false,
      contextPackAvailable: true
    });
    expect(capability.state).toBe('import_resume');
    expect(
      sessionSyncCapabilitySchema.safeParse({ ...capability, state: 'magic' }).success
    ).toBe(false);
    expect(
      sessionSyncCapabilitySchema.safeParse({ ...capability, contextPackAvailable: false }).success
    ).toBe(false);
    const unsupported = sessionSyncCapabilitySchema.parse({
      state: 'unsupported',
      label: '不支持',
      hint: '仅可生成上下文包',
      support: { list: false, load: false, resume: false, close: true },
      missing: ['list', 'load', 'resume'],
      canDiscover: false,
      canImport: false,
      canResume: false,
      canOpenExisting: false,
      manualSessionId: false,
      contextPackAvailable: true
    });
    expect(unsupported.canImport).toBe(false);

    expect(sessionContinueInputSchema.parse({ sessionId: 's1' })).toEqual({ sessionId: 's1' });
    expect(sessionContinueInputSchema.parse({ sessionId: 's1', authorizeCwd: true }).authorizeCwd).toBe(true);
    expect(sessionContinueInputSchema.safeParse({ sessionId: '' }).success).toBe(false);
    expect(sessionContinueInputSchema.safeParse({ sessionId: 's1', extra: 1 }).success).toBe(false);

    expect(
      sessionManualImportInputSchema.parse({ agentId: 'a', sessionId: 'vendor-1', title: '导入' })
    ).toMatchObject({ agentId: 'a', sessionId: 'vendor-1' });
    expect(sessionManualImportInputSchema.safeParse({ agentId: 'a', sessionId: '' }).success).toBe(false);

    expect(
      IPC_CONTRACTS[IPC_CHANNELS.sessionsContinue].output.safeParse({
        session: null,
        ready: false
      }).success
    ).toBe(false);
  });

  it('bounds context pack requests and summaries', () => {
    expect(sessionContextPackInputSchema.parse({})).toEqual({});
    expect(
      sessionContextPackInputSchema.parse({ maxTurns: 20, maxChars: 30000, targetAgentId: 'a' })
    ).toMatchObject({ maxTurns: 20, maxChars: 30000 });
    expect(sessionContextPackInputSchema.safeParse({ maxTurns: 0 }).success).toBe(false);
    expect(sessionContextPackInputSchema.safeParse({ maxTurns: 21 }).success).toBe(false);
    expect(sessionContextPackInputSchema.safeParse({ maxChars: 999 }).success).toBe(false);
    expect(sessionContextPackInputSchema.safeParse({ maxChars: 30001 }).success).toBe(false);

    const pack = {
      text: '上下文包正文',
      sourceSessionId: null,
      taskId: null,
      targetAgentId: 'agent_2',
      messageCount: 0,
      taskCount: 0,
      truncated: false,
      warnings: [],
      generatedAt: '2026-12-25T10:00:00.000Z'
    };
    expect(sessionContextPackSchema.parse(pack)).toEqual(pack);
    expect(sessionContextPackSchema.safeParse({ ...pack, extra: true }).success).toBe(false);

    expect(sessionStartWithContextPackInputSchema.parse({ agentId: 'a', text: '  hello  ' }).text).toBe(
      'hello'
    );
    expect(sessionStartWithContextPackInputSchema.safeParse({ agentId: 'a', text: '   ' }).success).toBe(
      false
    );
    expect(
      sessionStartWithContextPackInputSchema.safeParse({
        agentId: 'a',
        title: 'x'.repeat(121),
        text: 'hello'
      }).success
    ).toBe(false);
    expect(
      sessionStartWithContextPackInputSchema.parse({
        agentId: 'a',
        title: '分支会话',
        description: '分支说明',
        text: 'hello',
        cwd: '/tmp/workspace',
        permissionMode: 'ask',
        model: 'model-a',
        effort: 'high'
      })
    ).toMatchObject({
      title: '分支会话',
      description: '分支说明',
      cwd: '/tmp/workspace',
      permissionMode: 'ask',
      model: 'model-a',
      effort: 'high'
    });
    expect(sessionStartWithContextPackInputSchema.safeParse({ agentId: 'a', text: 'hello', cwd: '' }).success).toBe(
      false
    );
    expect(
      sessionStartWithContextPackInputSchema.safeParse({
        agentId: 'a',
        text: 'hello',
        permissionMode: 'invalid'
      }).success
    ).toBe(false);
    const attachment = {
      kind: 'text' as const,
      name: 'note.txt',
      mimeType: 'text/plain',
      size: 5,
      text: 'hello'
    };
    expect(
      sessionEditResendInputSchema.parse({
        sessionId: 's_1',
        userMessageOrdinal: 1,
        text: '编辑后的消息',
        attachments: [attachment]
      })
    ).toMatchObject({
      sessionId: 's_1',
      userMessageOrdinal: 1,
      text: '编辑后的消息',
      attachments: [attachment]
    });
    expect(
      sessionEditResendInputSchema.safeParse({
        sessionId: 's_1',
        userMessageOrdinal: 1,
        text: '   '
      }).success
    ).toBe(false);
    expect(
      sessionEditResendInputSchema.safeParse({
        sessionId: 's_1',
        userMessageOrdinal: -1,
        text: 'hello'
      }).success
    ).toBe(false);
  });

  it('validates usage query, clear, settings, price and summary contracts', () => {
    expect(USAGE_RANGES).toEqual(['today', 'week', 'month']);
    expect(USAGE_RETENTION_DEFAULT_DAYS).toBe(180);
    expect(USAGE_RETENTION_MIN_DAYS).toBe(7);
    expect(USAGE_RETENTION_MAX_DAYS).toBe(3650);
    expect(TOKEN_USAGE_DRAFT_SETTING_KEY).toBe('usage.tokenUsageDraft');

    expect(usageQueryInputSchema.parse({ range: 'week' })).toEqual({ range: 'week' });
    expect(
      usageQueryInputSchema.parse({
        range: 'today',
        agentIds: ['a'],
        assistantOnly: true,
        projectId: 'p',
        model: 'm',
        excludeSystem: true
      }).excludeSystem
    ).toBe(true);
    expect(usageQueryInputSchema.safeParse({ range: 'year' }).success).toBe(false);
    expect(usageQueryInputSchema.safeParse({ range: 'today', extra: true }).success).toBe(false);
    expect(usageQueryInputSchema.safeParse({ range: 'today', agentIds: [] }).success).toBe(true);

    expect(usageClearInputSchema.safeParse({ confirm: true }).success).toBe(true);
    expect(usageClearInputSchema.safeParse({ confirm: false }).success).toBe(false);
    expect(usageClearInputSchema.safeParse({}).success).toBe(false);

    expect(usageUpdateSettingsInputSchema.safeParse({ retentionDays: 30 }).success).toBe(true);
    expect(usageUpdateSettingsInputSchema.safeParse({ tokenUsageDraftEnabled: true }).success).toBe(true);
    expect(usageUpdateSettingsInputSchema.safeParse({}).success).toBe(false);
    expect(usageUpdateSettingsInputSchema.safeParse({ retentionDays: 6 }).success).toBe(false);
    expect(usageUpdateSettingsInputSchema.safeParse({ retentionDays: 3651 }).success).toBe(false);

    expect(usageCurrencySchema.safeParse('USD').success).toBe(true);
    expect(usageCurrencySchema.safeParse('credits:team-1').success).toBe(true);
    expect(usageCurrencySchema.safeParse('credits:').success).toBe(false);
    expect(usageCurrencySchema.safeParse('US D').success).toBe(false);

    const price = {
      provider: 'OpenAI',
      model: 'gpt-4.1',
      currency: 'USD',
      inputPerMtok: 2,
      outputPerMtok: 8,
      cacheReadPerMtok: 0.5,
      cacheWritePerMtok: 0.25,
      effectiveFrom: '2026-01-01'
    };
    expect(modelPriceInputSchema.parse(price)).toEqual(price);
    expect(modelPriceInputSchema.safeParse({ ...price, inputPerMtok: -1 }).success).toBe(false);
    expect(modelPriceInputSchema.safeParse({ ...price, effectiveFrom: '2026/01/01' }).success).toBe(false);
    expect(modelPriceInputSchema.safeParse({ ...price, updatedAt: 'x' }).success).toBe(false);

    const emptySummary = {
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
      byDay: [],
      trendStartLabel: '12/25',
      trendEndLabel: '12/25',
      byAgent: [],
      byModel: [],
      byProject: [],
      assistant: null
    };
    const summaryOutput = {
      summary: emptySummary,
      filterOptions: { models: [], currencies: [] },
      workspaceUsageCount: 0,
      importFailures: 0,
      generatedAt: '2026-12-25T10:00:00.000Z'
    };
    expect(usageSummaryOutputSchema.parse(summaryOutput)).toEqual(summaryOutput);
    expect(
      usageSummaryOutputSchema.safeParse({
        ...summaryOutput,
        summary: { ...emptySummary, extra: true }
      }).success
    ).toBe(false);
  });
});
