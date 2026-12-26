import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { CurrencySumDto, UsageSettingsDto, UsageSummaryOutput } from '@cotask/core';
import { openAppDatabase, type AppDatabase } from '../../src/main/db/database';
import { ensureCollaborationSeed } from '../../src/main/db/seed';
import { createSession, getSession } from '../../src/main/db/repos/sessions';
import { createTaskRecord, getTaskRecord } from '../../src/main/db/repos/tasks';
import { createAgentRecord } from '../../src/main/db/repos/agents';
import {
  createSessionImportRunRecord,
  listSessionImportRunRecords
} from '../../src/main/db/repos/session-imports';
import { countWorkspaceUsage, insertUsageRecord } from '../../src/main/db/repos/usage';
import { UsageService } from '../../src/main/services/usage/usage-service';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const TOKENS = { input: 1000, output: 500, cacheRead: 200, cacheWrite: 100, thought: 50, total: 1850 };

interface Harness {
  tempRoot: string;
  appDb: AppDatabase;
  workspaceId: string;
  projectId: string;
  agentId: string;
  base: Date;
  clock: { now: () => Date; set(ms: number): void };
  usage: UsageService;
  sessionIds: string[];
  addSession(agentId?: string): string;
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (!cleanup) continue;
    try {
      cleanup();
    } catch {
      // Best effort teardown.
    }
  }
});

function createHarness(): Harness {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'cotask-usage-'));
  const dataDir = path.join(tempRoot, 'data');
  mkdirSync(dataDir, { recursive: true });
  const base = new Date(2026, 11, 25, 12, 0, 0);
  let currentMs = base.getTime();
  const clock = {
    now: () => new Date(currentMs),
    set: (ms: number) => {
      currentMs = ms;
    }
  };
  const appDb = openAppDatabase({ dataDir, migrationsFolder, now: clock.now });
  const seed = ensureCollaborationSeed(appDb, {
    mockAgent: { id: 'agent_mock', name: 'Mock Agent', command: 'node', args: [] },
    now: clock.now()
  });
  const agentId = seed.mockAgentId ?? 'agent_mock';
  const usage = new UsageService({ appDb, workspaceId: seed.workspaceId, now: clock.now });
  const sessionIds: string[] = [];
  cleanups.push(() => appDb.close());
  cleanups.push(() => rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return {
    tempRoot,
    appDb,
    workspaceId: seed.workspaceId,
    projectId: seed.projectId,
    agentId,
    base,
    clock,
    usage,
    sessionIds,
    addSession(overrideAgent?: string): string {
      const record = createSession(
        appDb,
        {
          workspaceId: seed.workspaceId,
          title: `会话 ${sessionIds.length + 1}`,
          projectId: seed.projectId,
          agentId: overrideAgent ?? agentId
        },
        clock.now()
      );
      sessionIds.push(record.id);
      return record.id;
    }
  };
}

function amount(sums: CurrencySumDto[], currency: string): number | undefined {
  return sums.find((entry) => entry.currency === currency)?.amount;
}

function recordTurn(
  h: Harness,
  sessionId: string,
  turnId: string,
  patch: Partial<Parameters<UsageService['recordTurn']>[0]> = {}
): void {
  h.usage.recordTurn({
    sessionId,
    agentId: h.agentId,
    projectId: h.projectId,
    taskId: null,
    turnId,
    status: 'ok',
    stopReason: 'end_turn',
    durationMs: 1000,
    ttftMs: 250,
    model: 'gpt-4.1',
    contextObserved: true,
    toolCallCount: 1,
    permissionRequestCount: 0,
    ...patch
  });
}

describe('UsageService', () => {
  it('records L1-L4 usage with latest snapshot, coverage and separated costs', () => {
    const h = createHarness();
    const s1 = h.addSession();
    const s2 = h.addSession();

    recordTurn(h, s1, 'turn_1', { contextObserved: true, durationMs: 1200, ttftMs: 250 });
    recordTurn(h, s1, 'turn_2', { status: 'failed', contextObserved: false, durationMs: 2800, ttftMs: null });

    const tokenBeforeEnable = {
      sessionId: s1,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      turnId: 'turn_1',
      seq: 1,
      model: 'gpt-4.1',
      tokens: TOKENS
    };
    h.usage.recordTokenUsage(tokenBeforeEnable);
    expect(
      countWorkspaceUsage(h.appDb, h.workspaceId)
    ).toBe(2);

    const settings = h.usage.updateSettings({ tokenUsageDraftEnabled: true });
    expect(settings.settings.tokenUsageDraftEnabled).toBe(true);
    h.usage.recordTokenUsage(tokenBeforeEnable);
    h.usage.recordTokenUsage(tokenBeforeEnable);
    expect(countWorkspaceUsage(h.appDb, h.workspaceId)).toBe(3);

    h.usage.upsertPrice({
      provider: 'OpenAI',
      model: 'gpt-4.1',
      currency: 'USD',
      inputPerMtok: 2,
      outputPerMtok: 8,
      cacheReadPerMtok: 0.5,
      cacheWritePerMtok: 0.25,
      effectiveFrom: '2026-01-01'
    });

    const earlier = new Date(h.base.getTime() - 60_000).toISOString();
    h.usage.recordSnapshot({
      sessionId: s1,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      used: 10000,
      size: 100000,
      costAmount: 0.12,
      costCurrency: 'USD',
      model: 'gpt-4.1',
      recordedAt: earlier
    });
    h.usage.recordSnapshot({
      sessionId: s1,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      used: 12000,
      size: 100000,
      costAmount: 0.3,
      costCurrency: 'USD',
      model: 'gpt-4.1',
      recordedAt: h.base.toISOString()
    });
    h.usage.recordSnapshot({
      sessionId: s2,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      used: 5000,
      size: 80000,
      costAmount: 2.5,
      costCurrency: 'CNY',
      model: 'gpt-4.1',
      recordedAt: h.base.toISOString()
    });
    h.usage.recordSnapshot({
      sessionId: s2,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      used: 5000,
      size: 80000,
      costAmount: 9,
      costCurrency: 'BAD CURRENCY',
      model: 'gpt-4.1',
      recordedAt: earlier
    });

    const out = h.usage.getSummary({ range: 'today' });
    const { summary } = out;
    expect(summary.turns).toBe(2);
    expect(summary.ok).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.successRate).toBe(0.5);
    expect(summary.contextCoverage).toBe(0.5);
    expect(summary.tokenCoverage).toBe(0.5);
    expect(summary.tokens).toEqual(TOKENS);
    expect(summary.tokens).not.toEqual({ ...TOKENS, total: 0 });
    expect(summary.avgDurationMs).toBe(2000);
    expect(summary.ttftMs).toBe(250);
    expect(summary.p95DurationMs).toBe(2800);

    const expectedEstimate = (1000 * 2 + 500 * 8 + 200 * 0.5 + 100 * 0.25) / 1_000_000;
    expect(amount(summary.estimatedCosts, 'USD')).toBeCloseTo(expectedEstimate, 8);
    expect(amount(summary.reportedCosts, 'USD')).toBeCloseTo(0.3, 8);
    expect(amount(summary.reportedCosts, 'CNY')).toBeCloseTo(2.5, 8);
    expect(summary.estimatedCosts.some((entry) => entry.currency === 'CNY')).toBe(false);
    expect(summary.reportedCosts.some((entry) => entry.amount === expectedEstimate)).toBe(false);
    expect(summary.hasPricedTokenTurns).toBe(true);
    expect(summary.unpricedTokenTurns).toBe(0);

    const agentRow = summary.byAgent.find((row) => row.key === h.agentId);
    expect(agentRow?.turns).toBe(2);
    expect(agentRow?.tokensTotal).toBe(TOKENS.total);
    expect(agentRow?.tokenDetailTurns).toBe(1);
    expect(agentRow?.contextSnapshots).toBe(1);
    expect(agentRow?.tokenCoverage).toBe(0.5);
    expect(amount(agentRow?.reportedCosts ?? [], 'USD')).toBeCloseTo(0.3, 8);
    expect(amount(agentRow?.reportedCosts ?? [], 'CNY')).toBeCloseTo(2.5, 8);
    expect(amount(agentRow?.estimatedCosts ?? [], 'USD')).toBeCloseTo(expectedEstimate, 8);

    const modelRow = summary.byModel.find((row) => row.name.includes('gpt-4.1'));
    expect(modelRow?.tokensTotal).toBe(TOKENS.total);
    const dayPoint = summary.byDay.find((point) => point.dayOffset === 0);
    expect(dayPoint?.total).toBe(TOKENS.total);
    expect(dayPoint?.cache).toBe(300);

    const sqlite = h.appDb.sqlite;
    expect(sqlite).not.toBeNull();
    const stored = sqlite!
      .prepare('select kind, cost_amount as costAmount, cost_source as costSource from usage_records')
      .all() as Array<{ kind: string; costAmount: number | null; costSource: string | null }>;
    for (const row of stored.filter((entry) => entry.kind !== 'session_snapshot')) {
      expect(row.costAmount).toBeNull();
      expect(row.costSource).toBe('none');
    }
    expect(out.workspaceUsageCount).toBe(7);
    expect(out.filterOptions.currencies).toEqual(expect.arrayContaining(['CNY', 'USD']));
    expect(out.filterOptions.models).toContain('gpt-4.1');
  });

  it('supports filters, assistant adoption and system exclusion', () => {
    const h = createHarness();
    const s1 = h.addSession();
    const otherAgentRecord = createAgentRecord(
      h.appDb,
      { workspaceId: h.workspaceId, name: 'Other Agent', command: 'node', args: [] },
      h.base
    );
    const otherAgent = h.addSession(otherAgentRecord.id);
    recordTurn(h, s1, 'turn_main');
    recordTurn(h, otherAgent, 'turn_other', { agentId: otherAgentRecord.id, model: 'qwen-plus' });

    insertUsageRecord(
      h.appDb,
      {
        workspaceId: h.workspaceId,
        agentId: null,
        sessionId: null,
        projectId: h.projectId,
        source: 'app_llm',
        kind: 'llm_call',
        purpose: 'task_draft',
        model: 'gpt-4.1',
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
        durationMs: 800,
        status: 'ok'
      },
      h.base
    );
    insertUsageRecord(
      h.appDb,
      {
        workspaceId: h.workspaceId,
        source: 'app_llm',
        kind: 'llm_call',
        purpose: 'diagnostic_probe',
        model: 'gpt-4.1',
        durationMs: 20,
        status: 'ok'
      },
      h.base
    );
    createTaskRecord(
      h.appDb,
      {
        workspaceId: h.workspaceId,
        projectId: h.projectId,
        title: '采纳的草稿任务',
        sourceType: 'draft',
        sourceRef: { captureMethod: 'nl', draftId: 'draft_1' },
        createdBy: { type: 'user', captureMethod: 'nl' }
      },
      { type: 'user' },
      h.base
    );
    createTaskRecord(
      h.appDb,
      {
        workspaceId: h.workspaceId,
        projectId: h.projectId,
        title: '已取消任务',
        status: 'canceled',
        sourceType: 'draft',
        sourceRef: { captureMethod: 'nl', draftId: 'draft_2' }
      },
      { type: 'user' },
      h.base
    );

    const all = h.usage.getSummary({ range: 'today' });
    expect(all.summary.turns).toBe(4);
    expect(all.summary.assistant).toMatchObject({
      calls: 1,
      ok: 1,
      failed: 0,
      draftsAdopted: 1,
      adoptionRate: 1,
      avgDurationMs: 800
    });
    expect(all.summary.byModel.some((row) => row.name.includes('__unreported_model__'))).toBe(false);

    const stripped = h.usage.getSummary({ range: 'today', excludeSystem: true });
    expect(stripped.summary.turns).toBe(3);
    expect(stripped.summary.assistant?.calls).toBe(1);

    const assistant = h.usage.getSummary({ range: 'today', assistantOnly: true });
    expect(assistant.summary.turns).toBe(1);
    expect(assistant.summary.assistant?.calls).toBe(1);
    expect(assistant.summary.byAgent.some((row) => row.key === '__assistant__')).toBe(true);

    const byAgent = h.usage.getSummary({ range: 'today', agentIds: [otherAgentRecord.id] });
    expect(byAgent.summary.turns).toBe(1);
    expect(byAgent.summary.assistant).toBeNull();
    expect(byAgent.summary.byAgent.map((row) => row.key)).toEqual([otherAgentRecord.id]);

    const byModel = h.usage.getSummary({ range: 'today', model: 'qwen-plus' });
    expect(byModel.summary.turns).toBe(1);

    const byProject = h.usage.getSummary({ range: 'today', projectId: h.projectId });
    expect(byProject.summary.turns).toBe(3);
    const otherProject = h.usage.getSummary({ range: 'today', projectId: 'project_missing' });
    expect(otherProject.summary.turns).toBe(0);

    const empty = h.usage.getSummary({ range: 'today', model: 'no-such-model' });
    expect(empty.summary.turns).toBe(0);
    expect(empty.summary.tokens).toBeNull();
    expect(empty.summary.assistant).toBeNull();
    expect(empty.summary.successRate).toBe(0);
  });

  it('marks unreported token details as null instead of zero and tracks unpriced turns', () => {
    const h = createHarness();
    const s = h.addSession();
    recordTurn(h, s, 'turn_no_tokens');
    const out = h.usage.getSummary({ range: 'today' });
    expect(out.summary.turns).toBe(1);
    expect(out.summary.tokens).toBeNull();
    expect(out.summary.tokenCoverage).toBe(0);
    expect(out.summary.byAgent[0]?.tokensTotal).toBeNull();
    expect(out.summary.byAgent[0]?.note).toBe('未上报 Token 明细');
    expect(out.summary.reportedCosts).toEqual([]);
    expect(out.summary.estimatedCosts).toEqual([]);

    h.usage.updateSettings({ tokenUsageDraftEnabled: true });
    h.usage.recordTokenUsage({
      sessionId: s,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      turnId: 'turn_no_tokens',
      seq: 1,
      model: 'unpriced-model',
      tokens: TOKENS
    });
    const unpriced = h.usage.getSummary({ range: 'today' });
    expect(unpriced.summary.tokens).toEqual(TOKENS);
    expect(unpriced.summary.tokenCoverage).toBe(1);
    expect(unpriced.summary.hasPricedTokenTurns).toBe(false);
    expect(unpriced.summary.unpricedTokenTurns).toBe(1);

    const { price } = h.usage.upsertPrice({
      provider: 'Test',
      model: 'unpriced-model',
      currency: 'USD',
      inputPerMtok: 1,
      outputPerMtok: 2,
      cacheReadPerMtok: 0,
      cacheWritePerMtok: 0,
      effectiveFrom: '2026-01-01'
    });
    const priced = h.usage.getSummary({ range: 'today' });
    expect(priced.summary.hasPricedTokenTurns).toBe(true);
    expect(priced.summary.unpricedTokenTurns).toBe(0);
    expect(amount(priced.summary.estimatedCosts, 'USD')).toBeGreaterThan(0);

    h.usage.upsertPrice({
      id: price.id,
      provider: price.provider,
      model: price.model,
      currency: price.currency,
      inputPerMtok: 10,
      outputPerMtok: 20,
      cacheReadPerMtok: price.cacheReadPerMtok,
      cacheWritePerMtok: price.cacheWritePerMtok,
      effectiveFrom: price.effectiveFrom
    });
    const repriced = h.usage.getSummary({ range: 'today' });
    expect(amount(repriced.summary.estimatedCosts, 'USD')).toBeCloseTo(
      (amount(priced.summary.estimatedCosts, 'USD') ?? 0) * 10,
      8
    );
    const persisted = h.appDb.sqlite!
      .prepare("select count(*) as count from usage_records where kind = 'turn_meta' and cost_amount is not null")
      .get() as { count: number };
    expect(persisted.count).toBe(0);
  });

  it('attributes snapshot fallback model to the latest session turn model', () => {
    const h = createHarness();
    const sessionId = h.addSession();
    recordTurn(h, sessionId, 'turn_old', {
      model: 'model-old',
      recordedAt: new Date(h.base.getTime() - 2000).toISOString()
    });
    recordTurn(h, sessionId, 'turn_new', {
      model: 'model-new',
      recordedAt: new Date(h.base.getTime() - 1000).toISOString()
    });
    h.usage.recordSnapshot({
      sessionId,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      used: 1000,
      size: 10000,
      costAmount: 1.25,
      costCurrency: 'USD',
      model: null,
      recordedAt: h.base.toISOString()
    });

    const { summary } = h.usage.getSummary({ range: 'today' });
    const oldRow = summary.byModel.find((row) => row.key === 'model-old');
    const newRow = summary.byModel.find((row) => row.key === 'model-new');
    expect(oldRow?.reportedCosts).toEqual([]);
    expect(amount(newRow?.reportedCosts ?? [], 'USD')).toBeCloseTo(1.25, 8);
    const filtered = h.usage.getSummary({ range: 'today', model: 'model-new' });
    expect(amount(filtered.summary.reportedCosts, 'USD')).toBeCloseTo(1.25, 8);
  });

  it('estimates with session-reported currency and leaves ambiguous currencies unpriced', () => {
    const h = createHarness();
    h.usage.updateSettings({ tokenUsageDraftEnabled: true });
    h.usage.upsertPrice({
      provider: 'Dual',
      model: 'dual-model',
      currency: 'USD',
      inputPerMtok: 2,
      outputPerMtok: 4,
      cacheReadPerMtok: 0,
      cacheWritePerMtok: 0,
      effectiveFrom: '2026-01-01'
    });
    h.usage.upsertPrice({
      provider: 'Dual',
      model: 'dual-model',
      currency: 'CNY',
      inputPerMtok: 10,
      outputPerMtok: 20,
      cacheReadPerMtok: 0,
      cacheWritePerMtok: 0,
      effectiveFrom: '2026-01-01'
    });
    const tokens = { input: 1_000_000, output: 500_000, cacheRead: 0, cacheWrite: 0, thought: 0, total: 1_500_000 };

    const cnySession = h.addSession();
    recordTurn(h, cnySession, 'turn_cny', { model: 'dual-model' });
    h.usage.recordTokenUsage({
      sessionId: cnySession,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      turnId: 'turn_cny',
      seq: 1,
      model: 'dual-model',
      tokens
    });
    h.usage.recordSnapshot({
      sessionId: cnySession,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      used: 1000,
      size: 10000,
      costAmount: 0.5,
      costCurrency: 'CNY',
      model: 'dual-model',
      recordedAt: h.base.toISOString()
    });

    const ambiguousSession = h.addSession();
    recordTurn(h, ambiguousSession, 'turn_ambiguous', { model: 'dual-model' });
    h.usage.recordTokenUsage({
      sessionId: ambiguousSession,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      turnId: 'turn_ambiguous',
      seq: 1,
      model: 'dual-model',
      tokens
    });

    const { summary } = h.usage.getSummary({ range: 'today' });
    expect(amount(summary.estimatedCosts, 'CNY')).toBeCloseTo(20, 8);
    expect(amount(summary.estimatedCosts, 'USD')).toBeUndefined();
    expect(summary.unpricedTokenTurns).toBe(1);
    expect(summary.hasPricedTokenTurns).toBe(true);
    expect(amount(summary.reportedCosts, 'CNY')).toBeCloseTo(0.5, 8);
  });

  it('exports summary-only CSV with formula injection guarding and notice', () => {
    const h = createHarness();
    const s = h.addSession();
    recordTurn(h, s, 'turn_csv');
    h.appDb.sqlite!
      .prepare('update agents set name = ? where id = ?')
      .run('=HYPERLINK("http://evil.example","x")', h.agentId);

    const exported = h.usage.exportCsv({ range: 'today' });
    expect(exported.filename).toBe('cotask-usage-summary-today.csv');
    expect(exported.notice).toContain('不含会话正文');
    expect(exported.notice).toContain('提示词');
    expect(exported.notice).toContain('MCP');
    expect(exported.rowCount).toBeGreaterThan(0);
    expect(exported.csv.endsWith('\n')).toBe(true);
    expect(exported.csv).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
    const header = exported.csv.split('\n')[0];
    expect(header).toContain('"section","key","name"');
    expect(header).not.toContain('prompt');
    expect(exported.csv).not.toContain('cmd.exe');
  });

  it('clears only usage records and keeps sessions, tasks, import runs and prices', () => {
    const h = createHarness();
    const s = h.addSession();
    recordTurn(h, s, 'turn_clear');
    h.usage.updateSettings({ tokenUsageDraftEnabled: true });
    h.usage.recordTokenUsage({
      sessionId: s,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      turnId: 'turn_clear',
      seq: 1,
      model: 'gpt-4.1',
      tokens: TOKENS
    });
    h.usage.addSamplePrices();
    const task = createTaskRecord(
      h.appDb,
      { workspaceId: h.workspaceId, title: '保留任务', projectId: h.projectId },
      { type: 'user' },
      h.base
    );
    const run = createSessionImportRunRecord(
      h.appDb,
      { mode: 'discover', agentId: h.agentId, acpSessionId: 'vendor_1' },
      h.base
    );

    const cleared = h.usage.clearUsage();
    expect(cleared.deleted).toBe(2);
    expect(cleared.remaining).toBe(0);
    expect(h.usage.getSummary({ range: 'today' }).summary.turns).toBe(0);
    expect(getSession(h.appDb, s)?.id).toBe(s);
    expect(getTaskRecord(h.appDb, task.id, h.workspaceId)?.id).toBe(task.id);
    expect(listSessionImportRunRecords(h.appDb, h.workspaceId).some((row) => row.id === run.id)).toBe(true);
    expect(h.usage.listPrices().prices.length).toBe(2);
    expect(h.usage.getSettings().tokenUsageDraftEnabled).toBe(true);
  });

  it('prunes expired rows according to retention settings', () => {
    const h = createHarness();
    const s = h.addSession();
    const old = new Date(h.base.getTime() - 200 * 86_400_000).toISOString();
    h.usage.recordTurn({
      sessionId: s,
      agentId: h.agentId,
      projectId: h.projectId,
      taskId: null,
      turnId: 'turn_old',
      status: 'ok',
      stopReason: 'end_turn',
      durationMs: 100,
      ttftMs: null,
      model: null,
      contextObserved: false,
      toolCallCount: 0,
      permissionRequestCount: 0,
      recordedAt: old
    });
    recordTurn(h, s, 'turn_new');
    expect(countWorkspaceUsage(h.appDb, h.workspaceId)).toBe(2);

    const updated = h.usage.updateSettings({ retentionDays: 30 });
    expect(updated.pruned).toBe(1);
    expect(updated.settings).toMatchObject({ retentionDays: 30, tokenUsageDraftEnabled: false });
    expect(countWorkspaceUsage(h.appDb, h.workspaceId)).toBe(1);

    const settings: UsageSettingsDto = h.usage.getSettings();
    expect(settings.retentionDays).toBe(30);
    expect(h.usage.updateSettings({ tokenUsageDraftEnabled: false }).pruned).toBe(0);
  });

  it('manages price list CRUD, samples, import and export', () => {
    const h = createHarness();
    expect(h.usage.addSamplePrices().added).toBe(2);
    expect(h.usage.addSamplePrices().added).toBe(0);

    const created = h.usage.upsertPrice({
      provider: 'OpenAI',
      model: 'gpt-4.1',
      currency: 'USD',
      inputPerMtok: 2,
      outputPerMtok: 8,
      cacheReadPerMtok: 0.5,
      cacheWritePerMtok: 0.25,
      effectiveFrom: '2026-01-01'
    });
    expect(created.prices.some((price) => price.id === created.price.id)).toBe(true);
    const updated = h.usage.upsertPrice({
      id: created.price.id,
      provider: created.price.provider,
      model: created.price.model,
      currency: created.price.currency,
      inputPerMtok: 3,
      outputPerMtok: 9,
      cacheReadPerMtok: created.price.cacheReadPerMtok,
      cacheWritePerMtok: created.price.cacheWritePerMtok,
      effectiveFrom: created.price.effectiveFrom
    });
    expect(updated.price.id).toBe(created.price.id);
    expect(updated.price.inputPerMtok).toBe(3);
    expect(updated.prices.filter((price) => price.model === 'gpt-4.1' && price.currency === 'USD')).toHaveLength(1);

    const exported = h.usage.exportPrices();
    expect(exported.filename).toBe('cotask-model-prices.json');
    expect(exported.notice).toContain('不包含用量记录');
    const parsed = JSON.parse(exported.json) as { version: number; prices: unknown[] };
    expect(parsed.version).toBe(1);
    expect(parsed.prices.length).toBe(3);

    const imported = h.usage.importPrices({
      json: JSON.stringify({
        prices: [
          {
            provider: 'Anthropic',
            model: 'claude-sonnet',
            currency: 'USD',
            inputPerMtok: 3,
            outputPerMtok: 15,
            cacheReadPerMtok: 0.3,
            cacheWritePerMtok: 3.75,
            effectiveFrom: '2026-02-01'
          },
          { provider: 'Broken' }
        ]
      })
    });
    expect(imported.imported).toBe(1);
    expect(imported.skipped).toBe(1);
    expect(imported.prices.some((price) => price.model === 'claude-sonnet')).toBe(true);

    const arrayImport = h.usage.importPrices({
      json: JSON.stringify([
        {
          provider: 'Anthropic',
          model: 'claude-sonnet',
          currency: 'USD',
          inputPerMtok: 3,
          outputPerMtok: 15,
          cacheReadPerMtok: 0.3,
          cacheWritePerMtok: 3.75,
          effectiveFrom: '2026-02-01'
        }
      ])
    });
    expect(arrayImport.imported).toBe(1);
    expect(arrayImport.skipped).toBe(0);
    expect(arrayImport.prices.filter((price) => price.model === 'claude-sonnet')).toHaveLength(1);

    expect(() => h.usage.importPrices({ json: '{not-json' })).toThrow(/JSON/);
    expect(() => h.usage.importPrices({ json: '{"nope":true}' })).toThrow();

    const removed = h.usage.removePrice(created.price.id);
    expect(removed.removed).toBe(true);
    expect(removed.prices.some((price) => price.id === created.price.id)).toBe(false);
    expect(h.usage.removePrice('price_missing').removed).toBe(false);
    expect(h.usage.listPrices().prices.length).toBe(3);
  });

  it('aggregates 100k records within the 30-day performance target', () => {
    const h = createHarness();
    const s = h.addSession();
    const sqlite = h.appDb.sqlite!;
    const insert = sqlite.prepare(
      `insert into usage_records (
        id, workspace_id, agent_id, session_id, project_id, source, kind, purpose, turn_id,
        model, status, recorded_at, schema_version, duration_ms, ttft_ms, stop_reason, raw_json
      ) values (?, ?, ?, ?, ?, 'turn_meta', 'turn_meta', 'turn', ?, 'gpt-4.1', ?, ?, 1, ?, 100, 'end_turn', ?)`
    );
    const total = 100_000;
    const baseMs = h.base.getTime();
    sqlite.transaction(() => {
      for (let index = 0; index < total; index += 1) {
        const recordedAt = new Date(baseMs - (index % 29) * 3_600_000 - Math.floor(index / 29) * 1000 * 600);
        insert.run(
          `usage_perf_${index}`,
          h.workspaceId,
          h.agentId,
          s,
          h.projectId,
          `turn_${index}`,
          index % 50 === 0 ? 'failed' : 'ok',
          recordedAt.toISOString(),
          500 + (index % 1000),
          JSON.stringify({ contextObserved: index % 2 === 0, toolCalls: 0, permissions: 0 })
        );
      }
    })();
    expect(countWorkspaceUsage(h.appDb, h.workspaceId)).toBe(total);

    const started = performance.now();
    const out: UsageSummaryOutput = h.usage.getSummary({ range: 'month' });
    const elapsed = performance.now() - started;
    expect(out.summary.turns).toBeGreaterThan(50_000);
    expect(out.summary.turns).toBeLessThanOrEqual(total);
    expect(out.summary.byDay).toHaveLength(30);
    expect(elapsed).toBeLessThan(5000);
  }, 60_000);
});
