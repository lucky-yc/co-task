import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { openAppDatabase, type AppDatabase } from '../../apps/desktop/src/main/db/database';
import { ensureCollaborationSeed } from '../../apps/desktop/src/main/db/seed';
import { UsageService } from '../../apps/desktop/src/main/services/usage/usage-service';

const migrationsFolder = fileURLToPath(new URL('../../apps/desktop/drizzle', import.meta.url));
const DAY_MS = 86_400_000;
const RECORD_TARGET = 100_000;
const TARGET_MS = 300;

let tempRoot = '';
let appDb: AppDatabase | null = null;

afterAll(() => {
  appDb?.close();
  appDb = null;
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

describe('perf: 100k usage_records 30-day aggregation', () => {
  it('benchmarks UsageService.getSummary({ range: month }) over 100,000 records', () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'cotast-perf-usage-'));
    const dataDir = path.join(tempRoot, 'data');
    mkdirSync(dataDir, { recursive: true });
    const now = new Date();
    appDb = openAppDatabase({ dataDir, migrationsFolder, now: () => now });
    const seed = ensureCollaborationSeed(appDb, {
      mockAgent: { id: 'agent_mock', name: 'Mock Agent', command: 'node', args: [] },
      now
    });
    const sqlite = appDb.sqlite;
    expect(sqlite).not.toBeNull();
    const workspaceId = seed.workspaceId;
    const projectId = seed.projectId;
    const agentId = seed.mockAgentId ?? 'agent_mock';
    const sessionId = 'perf_session_1';
    sqlite!
      .prepare(
        'INSERT INTO sessions (id, workspace_id, project_id, agent_id, title, origin, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(sessionId, workspaceId, projectId, agentId, '性能基准会话', 'local', 'active', now.toISOString(), now.toISOString());

    const insert = sqlite!.prepare(
      `INSERT INTO usage_records (
        id, workspace_id, agent_id, session_id, project_id, source, kind, purpose, turn_id, provider, model,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, thought_tokens, total_tokens,
        cost_amount, cost_source, context_used, context_size, duration_ms, ttft_ms, stop_reason, status,
        recorded_at, schema_version, raw_json
      ) VALUES (
        @id, @workspaceId, @agentId, @sessionId, @projectId, @source, @kind, @purpose, @turnId, @provider, @model,
        @inputTokens, @outputTokens, @cacheReadTokens, @cacheWriteTokens, @thoughtTokens, @totalTokens,
        @costAmount, @costSource, @contextUsed, @contextSize, @durationMs, @ttftMs, @stopReason, @status,
        @recordedAt, 1, @rawJson
      )`
    );
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const recordedAtFor = (index: number): string => {
      const dayOffset = index % 28;
      if (dayOffset === 0) return new Date(now.getTime() - 60_000 - index).toISOString();
      return new Date(startOfToday - dayOffset * DAY_MS + (8 + (index % 10)) * 3_600_000).toISOString();
    };
    const models = ['gpt-4.1', 'qwen-plus', 'claude-sonnet'];
    let seq = 0;
    const seedAll = sqlite!.transaction(() => {
      for (let i = 0; i < 70_000; i += 1) {
        seq += 1;
        const model = models[i % models.length]!;
        insert.run({
          id: `perf_turn_${seq}`,
          workspaceId,
          agentId,
          sessionId,
          projectId,
          source: 'acp_host',
          kind: 'turn_meta',
          purpose: null,
          turnId: `turn_${i}`,
          provider: null,
          model,
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          cacheWriteTokens: null,
          thoughtTokens: null,
          totalTokens: null,
          costAmount: null,
          costSource: 'none',
          contextUsed: null,
          contextSize: null,
          durationMs: 800 + (i % 2400),
          ttftMs: 120 + (i % 300),
          stopReason: 'end_turn',
          status: i % 25 === 0 ? 'failed' : 'ok',
          recordedAt: recordedAtFor(i),
          rawJson: JSON.stringify({ contextObserved: i % 4 === 0, toolCallCount: i % 5, permissionRequestCount: 0 })
        });
      }
      for (let i = 0; i < 20_000; i += 1) {
        seq += 1;
        const model = models[i % models.length]!;
        const input = 800 + (i % 1200);
        const output = 200 + (i % 600);
        const cacheRead = 100 + (i % 200);
        const thought = 20 + (i % 80);
        insert.run({
          id: `perf_token_${seq}`,
          workspaceId,
          agentId,
          sessionId,
          projectId,
          source: 'acp_token_usage_draft',
          kind: 'llm_call',
          purpose: null,
          turnId: `turn_${i}`,
          provider: null,
          model,
          inputTokens: input,
          outputTokens: output,
          cacheReadTokens: cacheRead,
          cacheWriteTokens: 0,
          thoughtTokens: thought,
          totalTokens: input + output + cacheRead + thought,
          costAmount: null,
          costSource: 'none',
          contextUsed: null,
          contextSize: null,
          durationMs: null,
          ttftMs: null,
          stopReason: null,
          status: 'ok',
          recordedAt: recordedAtFor(i),
          rawJson: null
        });
      }
      for (let i = 0; i < 9_500; i += 1) {
        seq += 1;
        const model = models[i % models.length]!;
        const input = 120 + (i % 300);
        const output = 40 + (i % 120);
        insert.run({
          id: `perf_llm_${seq}`,
          workspaceId,
          agentId: null,
          sessionId: null,
          projectId,
          source: 'app_llm',
          kind: 'llm_call',
          purpose: i % 3 === 0 ? 'task_draft' : 'diagnostic_probe',
          turnId: null,
          provider: 'openai-compatible',
          model,
          inputTokens: input,
          outputTokens: output,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          thoughtTokens: 0,
          totalTokens: input + output,
          costAmount: null,
          costSource: 'none',
          contextUsed: null,
          contextSize: null,
          durationMs: 120 + (i % 800),
          ttftMs: null,
          stopReason: null,
          status: i % 40 === 0 ? 'failed' : 'ok',
          recordedAt: recordedAtFor(i),
          rawJson: null
        });
      }
      for (let i = 0; i < 500; i += 1) {
        seq += 1;
        insert.run({
          id: `perf_snapshot_${seq}`,
          workspaceId,
          agentId,
          sessionId,
          projectId,
          source: 'acp_host',
          kind: 'session_snapshot',
          purpose: null,
          turnId: null,
          provider: null,
          model: models[i % models.length]!,
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          cacheWriteTokens: null,
          thoughtTokens: null,
          totalTokens: null,
          costAmount: 0.01 + (i % 50) * 0.001,
          costSource: 'agent_reported',
          contextUsed: 10_000 + i,
          contextSize: 128_000,
          durationMs: null,
          ttftMs: null,
          stopReason: null,
          status: 'ok',
          recordedAt: recordedAtFor(i),
          rawJson: null
        });
      }
    });
    seedAll();
    expect(seq).toBe(RECORD_TARGET);

    const usage = new UsageService({ appDb, workspaceId, now: () => now });
    usage.upsertPrice({
      provider: 'OpenAI',
      model: 'gpt-4.1',
      currency: 'USD',
      inputPerMtok: 2,
      outputPerMtok: 8,
      cacheReadPerMtok: 0.5,
      cacheWritePerMtok: 0.25,
      effectiveFrom: '2020-01-01'
    });
    usage.upsertPrice({
      provider: 'Qwen',
      model: 'qwen-plus',
      currency: 'CNY',
      inputPerMtok: 0.8,
      outputPerMtok: 2,
      cacheReadPerMtok: 0.2,
      cacheWritePerMtok: 0.2,
      effectiveFrom: '2020-01-01'
    });

    const first = usage.getSummary({ range: 'month' });
    expect(first.summary.turns).toBe(79_500);
    expect(first.workspaceUsageCount).toBe(RECORD_TARGET);

    const samples: number[] = [];
    let last = first;
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      last = usage.getSummary({ range: 'month' });
      samples.push(performance.now() - started);
    }
    const report = {
      records: RECORD_TARGET,
      range: 'month',
      samplesMs: samples.map((value) => Math.round(value * 10) / 10),
      medianMs: Math.round(median(samples) * 10) / 10,
      minMs: Math.round(Math.min(...samples) * 10) / 10,
      maxMs: Math.round(Math.max(...samples) * 10) / 10,
      targetMs: TARGET_MS,
      withinTarget: median(samples) <= TARGET_MS
    };
    console.log(`[perf] usage-aggregation-100k ${JSON.stringify(report)}`);
    expect(last.summary.turns).toBe(79_500);
    expect(median(samples)).toBeLessThanOrEqual(TARGET_MS);
  });
});
