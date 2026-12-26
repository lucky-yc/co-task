import path from 'node:path';
import { desktopRequire } from './launch';

type UsageFixture = 'unreported' | 'low-coverage';

interface SqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): unknown;
}

interface SqliteDatabase {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  close(): void;
}

type SqliteConstructor = new (file: string) => SqliteDatabase;

const DAY_MS = 86_400_000;

/**
 * Seeds deterministic usage rows after the app has created and migrated the
 * database, so visual baselines can cover unreported and low-coverage states.
 */
export function seedUsageFixture(dataDir: string, fixture: UsageFixture): void {
  const Database = desktopRequire('better-sqlite3') as SqliteConstructor;
  const db = new Database(path.join(dataDir, 'cotast.db'));
  try {
    const workspace = db.prepare('SELECT id FROM workspaces LIMIT 1').get() as { id: string } | undefined;
    const project = db
      .prepare('SELECT id FROM projects WHERE workspace_id = ? ORDER BY id LIMIT 1')
      .get(workspace?.id) as { id: string } | undefined;
    const agent = db
      .prepare('SELECT id FROM agents WHERE workspace_id = ? ORDER BY id LIMIT 1')
      .get(workspace?.id) as { id: string } | undefined;
    if (!workspace || !project || !agent) {
      throw new Error('seed data missing: expected workspace, project and agent rows');
    }
    const workspaceId = workspace.id;
    const projectId = project.id;
    const agentId = agent.id;
    const now = new Date();
    const iso = (offsetMs: number): string => new Date(now.getTime() - offsetMs).toISOString();

    const insertSession = db.prepare(
      'INSERT INTO sessions (id, workspace_id, project_id, agent_id, title, origin, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const insertUsage = db.prepare(
      `INSERT INTO usage_records (
        id, workspace_id, agent_id, session_id, project_id, source, kind, purpose, turn_id, provider, model, currency,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, thought_tokens, total_tokens,
        cost_amount, cost_source, context_used, context_size, duration_ms, ttft_ms, stop_reason, status,
        recorded_at, schema_version, raw_json
      ) VALUES (
        @id, @workspaceId, @agentId, @sessionId, @projectId, @source, @kind, @purpose, @turnId, @provider, @model, @currency,
        @inputTokens, @outputTokens, @cacheReadTokens, @cacheWriteTokens, @thoughtTokens, @totalTokens,
        @costAmount, @costSource, @contextUsed, @contextSize, @durationMs, @ttftMs, @stopReason, @status,
        @recordedAt, 1, @rawJson
      )`
    );

    const base = {
      workspaceId,
      agentId,
      projectId,
      source: 'acp_host',
      kind: 'turn_meta',
      purpose: null,
      turnId: null,
      provider: null,
      model: null,
      currency: null,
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
      durationMs: 1200,
      ttftMs: 240,
      stopReason: 'end_turn',
      status: 'ok',
      recordedAt: null,
      rawJson: null
    };

    db.exec('BEGIN');
    try {
      insertSession.run('visual_session_1', workspaceId, projectId, agentId, '视觉基线会话一', 'local', 'closed', iso(5 * 3_600_000), iso(3_600_000));
      insertSession.run('visual_session_2', workspaceId, projectId, agentId, '视觉基线会话二', 'local', 'closed', iso(8 * 3_600_000), iso(2 * 3_600_000));

      if (fixture === 'unreported') {
        insertUsage.run({
          ...base,
          id: 'visual_unreported_1',
          sessionId: 'visual_session_1',
          turnId: 'visual_turn_1',
          recordedAt: iso(3_600_000),
          durationMs: 1800,
          ttftMs: 210,
          rawJson: JSON.stringify({ contextObserved: true, toolCallCount: 1, permissionRequestCount: 0 })
        });
        insertUsage.run({
          ...base,
          id: 'visual_unreported_2',
          sessionId: 'visual_session_1',
          turnId: 'visual_turn_2',
          recordedAt: iso(2 * DAY_MS),
          durationMs: 2600,
          ttftMs: 330,
          rawJson: JSON.stringify({ contextObserved: true, toolCallCount: 2, permissionRequestCount: 0 })
        });
        insertUsage.run({
          ...base,
          id: 'visual_unreported_3',
          sessionId: 'visual_session_2',
          turnId: 'visual_turn_3',
          recordedAt: iso(3 * DAY_MS),
          status: 'failed',
          stopReason: 'refusal',
          durationMs: 900,
          ttftMs: null,
          rawJson: JSON.stringify({ contextObserved: true, toolCallCount: 0, permissionRequestCount: 1 })
        });
      } else {
        insertUsage.run({
          ...base,
          id: 'visual_low_1',
          sessionId: 'visual_session_1',
          turnId: 'visual_low_turn_1',
          model: 'gpt-4.1',
          recordedAt: iso(3_600_000),
          rawJson: JSON.stringify({ contextObserved: true, toolCallCount: 2, permissionRequestCount: 0 })
        });
        insertUsage.run({
          ...base,
          id: 'visual_low_token_1',
          sessionId: 'visual_session_1',
          turnId: 'visual_low_turn_1',
          source: 'acp_token_usage_draft',
          kind: 'llm_call',
          purpose: 'session_turn',
          model: 'gpt-4.1',
          inputTokens: 12_000,
          outputTokens: 4_000,
          cacheReadTokens: 2_000,
          cacheWriteTokens: 0,
          thoughtTokens: 500,
          totalTokens: 18_500,
          status: 'ok',
          durationMs: 0,
          ttftMs: null,
          stopReason: null,
          recordedAt: iso(3_600_000)
        });
        insertUsage.run({
          ...base,
          id: 'visual_low_snapshot_1',
          sessionId: 'visual_session_1',
          turnId: null,
          source: 'agent_extension',
          kind: 'session_snapshot',
          model: 'gpt-4.1',
          currency: 'USD',
          costAmount: 0.42,
          costSource: 'agent_reported',
          contextUsed: 10_000,
          contextSize: 128_000,
          durationMs: null,
          ttftMs: null,
          stopReason: null,
          recordedAt: iso(3_600_000),
          rawJson: JSON.stringify({ contextObserved: true })
        });
        for (let index = 2; index <= 5; index += 1) {
          insertUsage.run({
            ...base,
            id: `visual_low_${index}`,
            sessionId: index <= 3 ? 'visual_session_1' : 'visual_session_2',
            turnId: `visual_low_turn_${index}`,
            recordedAt: iso(index * 3_600_000 + DAY_MS),
            status: index === 5 ? 'failed' : 'ok',
            durationMs: 700 + index * 400,
            ttftMs: 150 + index * 20,
            rawJson: JSON.stringify({ contextObserved: false, toolCallCount: 0, permissionRequestCount: 0 })
          });
        }
        db.prepare(
          'INSERT INTO model_prices (id, provider, model, currency, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok, effective_from, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run('visual_price_gpt41', 'OpenAI', 'gpt-4.1', 'USD', 2, 8, 0.5, 0.25, '2020-01-01', iso(0));
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}
