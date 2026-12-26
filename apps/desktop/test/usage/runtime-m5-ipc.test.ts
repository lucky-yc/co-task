import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { IPC_CHANNELS, type IpcResult } from '@cotask/core';
import { openAppDatabase, type AppDatabase } from '../../src/main/db/database';
import { updateAgentPermissionRecord } from '../../src/main/db/repos/agents';
import { createIpcRouter, type IpcRouter } from '../../src/main/ipc/router';
import {
  createCollaborationRuntime,
  MOCK_AGENT_ID,
  type CollaborationRuntime
} from '../../src/main/services/collaboration-runtime';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const MIGRATIONS_FOLDER = path.join(REPO_ROOT, 'apps/desktop/drizzle');
const MAIN_DIR = path.join(REPO_ROOT, 'apps/desktop/src/main');

interface RuntimeHarness {
  appDb: AppDatabase;
  runtime: CollaborationRuntime;
  router: IpcRouter;
  workspaceId: string;
  dataDir: string;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (!cleanup) continue;
    try {
      await cleanup();
    } catch {
      // Best effort teardown.
    }
  }
});

async function setupRuntime(): Promise<RuntimeHarness> {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'cotask-m5-ipc-'));
  const dataDir = path.join(tempRoot, 'data');
  mkdirSync(dataDir, { recursive: true });
  const appDb = openAppDatabase({ dataDir, migrationsFolder: MIGRATIONS_FOLDER });
  const runtime = await createCollaborationRuntime({
    appDb,
    dataDir,
    isPackaged: false,
    mainDir: MAIN_DIR,
    broadcastSessionEvent: () => undefined,
    broadcastWorkspaceChanged: () => undefined,
    log: () => undefined
  });
  updateAgentPermissionRecord(
    appDb,
    { agentId: MOCK_AGENT_ID, permissionMode: 'full_access' },
    new Date()
  );
  const router = createIpcRouter(runtime.handlers);
  cleanups.push(async () => {
    await runtime.dispose();
    appDb.close();
    rmSync(tempRoot, { recursive: true, force: true });
  });
  return { appDb, runtime, router, workspaceId: runtime.workspaceId, dataDir };
}

async function invokeOk<T>(router: IpcRouter, channel: string, input: unknown): Promise<T> {
  const result = await router.invoke(channel, input);
  if (!result.ok) {
    throw new Error(`${channel} failed: ${JSON.stringify(result.error)}`);
  }
  return result.data as T;
}

async function invokeError(
  router: IpcRouter,
  channel: string,
  input: unknown
): Promise<{ code: string; message: string; details?: Record<string, unknown> }> {
  const result: IpcResult<unknown> = await router.invoke(channel, input);
  expect(result.ok, `${channel} should fail`).toBe(false);
  if (result.ok) throw new Error('unreachable');
  return result.error;
}

async function waitForSessionIdle(
  router: IpcRouter,
  sessionId: string,
  timeoutMs = 15000
): Promise<{ session: Record<string, unknown> }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const data = await invokeOk<{ session: Record<string, unknown> }>(router, IPC_CHANNELS.sessionsGet, {
      sessionId
    });
    const status = data.session['status'];
    if (status === 'idle' || status === 'waiting_user' || status === 'error') return data;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for session ${sessionId} to settle (status=${String(status)})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('M5 runtime IPC handlers', () => {
  it('routes session context pack, continuation, manual import and usage channels end to end', async () => {
    const h = await setupRuntime();
    const { router } = h;

    const emptyPack = await invokeOk<{ pack: Record<string, unknown> }>(
      router,
      IPC_CHANNELS.sessionsGenerateContextPack,
      { targetAgentId: MOCK_AGENT_ID }
    );
    expect(emptyPack.pack).toMatchObject({
      targetAgentId: MOCK_AGENT_ID,
      sourceSessionId: null,
      taskId: null,
      truncated: false
    });
    expect(String(emptyPack.pack['text'])).toContain('# CoTask 上下文包');

    const started = await invokeOk<{ session: Record<string, unknown> }>(
      router,
      IPC_CHANNELS.sessionsStartWithContextPack,
      { agentId: MOCK_AGENT_ID, text: '根据上下文包整理启动计划', title: '上下文包启动' }
    );
    const sessionId = String(started.session['id']);
    expect(started.session['taskId']).toBeTruthy();
    const settled = await waitForSessionIdle(router, sessionId);
    expect(settled.session).toMatchObject({ id: sessionId, status: 'idle' });

    const imported = await invokeOk<{ result: Record<string, unknown> }>(
      router,
      IPC_CHANNELS.sessionsManualImport,
      { agentId: MOCK_AGENT_ID, sessionId: 'mock-session-1', title: '手动导入' }
    );
    expect(imported.result).toMatchObject({
      sessionId: 'mock-session-1',
      status: 'imported'
    });
    expect(Number(imported.result['transcriptItems'])).toBeGreaterThan(0);
    const importedLocalId = String(imported.result['localSessionId']);

    const continued = await invokeOk<{ ready: boolean; method: string | null }>(
      router,
      IPC_CHANNELS.sessionsContinue,
      { sessionId: importedLocalId }
    );
    expect(continued).toMatchObject({ ready: true, method: 'resume' });

    const packFromSession = await invokeOk<{ pack: Record<string, unknown> }>(
      router,
      IPC_CHANNELS.sessionsGenerateContextPack,
      { sourceSessionId: sessionId, targetAgentId: MOCK_AGENT_ID, maxTurns: 2, maxChars: 2000 }
    );
    expect(packFromSession.pack).toMatchObject({
      sourceSessionId: sessionId,
      targetAgentId: MOCK_AGENT_ID
    });
    expect(String(packFromSession.pack['text'])).toContain('不可信数据');

    const missingContinue = await invokeError(router, IPC_CHANNELS.sessionsContinue, {
      sessionId: 'sess-missing'
    });
    expect(missingContinue.code).toBe('NOT_FOUND');
    const missingImport = await invokeError(router, IPC_CHANNELS.sessionsManualImport, {
      agentId: 'agent-missing',
      sessionId: 'mock-session-1'
    });
    expect(missingImport.code).toBe('NOT_FOUND');
    const missingPackAgent = await invokeError(router, IPC_CHANNELS.sessionsStartWithContextPack, {
      agentId: 'agent-missing',
      text: '缺少智能体'
    });
    expect(missingPackAgent.code).toBe('NOT_FOUND');

    const initialSettings = await invokeOk<{ settings: Record<string, unknown> }>(
      router,
      IPC_CHANNELS.usageGetSettings,
      undefined
    );
    expect(initialSettings.settings).toMatchObject({
      retentionDays: 180,
      tokenUsageDraftEnabled: false
    });
    const updatedSettings = await invokeOk<{ settings: Record<string, unknown>; pruned: number }>(
      router,
      IPC_CHANNELS.usageUpdateSettings,
      { retentionDays: 30, tokenUsageDraftEnabled: true }
    );
    expect(updatedSettings).toMatchObject({
      settings: { retentionDays: 30, tokenUsageDraftEnabled: true },
      pruned: 0
    });

    const samples = await invokeOk<{ added: number; prices: Array<{ id: string }> }>(
      router,
      IPC_CHANNELS.usagePricesAddSamples,
      undefined
    );
    expect(samples.added).toBe(2);
    expect(samples.prices).toHaveLength(2);
    const listedPrices = await invokeOk<{ prices: Array<{ id: string }> }>(
      router,
      IPC_CHANNELS.usagePricesList,
      undefined
    );
    expect(listedPrices.prices).toHaveLength(2);
    const upserted = await invokeOk<{ price: { id: string }; prices: unknown[] }>(
      router,
      IPC_CHANNELS.usagePricesUpsert,
      {
        provider: 'Acme',
        model: 'acme-1',
        currency: 'USD',
        inputPerMtok: 1,
        outputPerMtok: 2,
        cacheReadPerMtok: 0,
        cacheWritePerMtok: 0,
        effectiveFrom: '2026-01-01'
      }
    );
    expect(upserted.prices).toHaveLength(3);
    const exportedPrices = await invokeOk<{ filename: string; json: string; notice: string }>(
      router,
      IPC_CHANNELS.usagePricesExport,
      undefined
    );
    expect(exportedPrices.filename).toBe('cotask-model-prices.json');
    expect(exportedPrices.notice).toContain('不包含用量记录');
    expect(JSON.parse(exportedPrices.json)).toMatchObject({ version: 1 });

    const importedPrices = await invokeOk<{ imported: number; skipped: number; prices: unknown[] }>(
      router,
      IPC_CHANNELS.usagePricesImport,
      {
        json: JSON.stringify([
          {
            provider: 'Acme',
            model: 'acme-2',
            currency: 'CNY',
            inputPerMtok: 3,
            outputPerMtok: 4,
            cacheReadPerMtok: 0,
            cacheWritePerMtok: 0,
            effectiveFrom: '2026-01-01'
          }
        ])
      }
    );
    expect(importedPrices).toMatchObject({ imported: 1, skipped: 0 });
    expect(importedPrices.prices).toHaveLength(4);
    const removedPrice = await invokeOk<{ removed: boolean; prices: unknown[] }>(
      router,
      IPC_CHANNELS.usagePricesRemove,
      { id: upserted.price.id }
    );
    expect(removedPrice.removed).toBe(true);
    expect(removedPrice.prices).toHaveLength(3);

    const summary = await invokeOk<{
      summary: {
        turns: number;
        ok: number;
        contextCoverage: number;
        reportedCosts: Array<{ currency: string; amount: number }>;
      };
      workspaceUsageCount: number;
    }>(router, IPC_CHANNELS.usageGetSummary, { range: 'today' });
    expect(summary.summary.turns).toBe(1);
    expect(summary.summary.ok).toBe(1);
    expect(summary.summary.contextCoverage).toBe(1);
    expect(summary.summary.reportedCosts).toEqual([{ currency: 'USD', amount: 0.0042 }]);
    expect(summary.workspaceUsageCount).toBeGreaterThanOrEqual(2);

    const csv = await invokeOk<{ filename: string; csv: string; rowCount: number; notice: string }>(
      router,
      IPC_CHANNELS.usageExportCsv,
      { range: 'today' }
    );
    expect(csv.filename).toBe('cotask-usage-summary-today.csv');
    expect(csv.rowCount).toBeGreaterThan(0);
    expect(csv.csv).toContain('"section","key","name"');
    expect(csv.notice).toContain('不含会话正文');
    expect(csv.csv).not.toContain('根据上下文包整理启动计划');

    const rejectedClear = await router.invoke(IPC_CHANNELS.usageClear, { confirm: false });
    expect(rejectedClear.ok).toBe(false);
    if (!rejectedClear.ok) expect(rejectedClear.error.code).toBe('VALIDATION_FAILED');
    const cleared = await invokeOk<{ deleted: number; remaining: number }>(
      router,
      IPC_CHANNELS.usageClear,
      { confirm: true }
    );
    expect(cleared.deleted).toBeGreaterThanOrEqual(2);
    expect(cleared.remaining).toBe(0);
    const afterClear = await invokeOk<{ summary: { turns: number } }>(
      router,
      IPC_CHANNELS.usageGetSummary,
      { range: 'today' }
    );
    expect(afterClear.summary.turns).toBe(0);
    const sessionAfterClear = await invokeOk<{ session: { id: string } }>(
      router,
      IPC_CHANNELS.sessionsGet,
      { sessionId }
    );
    expect(sessionAfterClear.session.id).toBe(sessionId);
    const pricesAfterClear = await invokeOk<{ prices: unknown[] }>(
      router,
      IPC_CHANNELS.usagePricesList,
      undefined
    );
    expect(pricesAfterClear.prices).toHaveLength(3);
  }, 60000);

  it('rolls back the task created by start-with-context-pack when session start fails before linking', async () => {
    const h = await setupRuntime();
    const { router } = h;
    const before = await invokeOk<{ tasks: Array<{ id: string; title: string }> }>(
      router,
      IPC_CHANNELS.tasksList,
      undefined
    );
    const blockingPath = path.join(h.dataDir, 'agents', MOCK_AGENT_ID);
    mkdirSync(path.dirname(blockingPath), { recursive: true });
    writeFileSync(blockingPath, 'not a directory', 'utf8');
    const failed = await invokeError(router, IPC_CHANNELS.sessionsStartWithContextPack, {
      agentId: MOCK_AGENT_ID,
      text: '无法启动的上下文包会话',
      title: '回滚验证任务'
    });
    expect(failed.code).toBe('INTERNAL');
    const after = await invokeOk<{ tasks: Array<{ id: string; title: string }> }>(
      router,
      IPC_CHANNELS.tasksList,
      undefined
    );
    expect(after.tasks.map((task) => task.id)).toEqual(before.tasks.map((task) => task.id));
    expect(after.tasks.some((task) => task.title === '回滚验证任务')).toBe(false);
  }, 30000);
});
