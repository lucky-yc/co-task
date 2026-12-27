import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  spawnAcpAgent,
  type AcpHostSession,
  type AcpMessageChunkUpdate,
  type AcpNormalizedUpdate,
  type AcpElicitationDecision,
  type SpawnAcpAgentOptions
} from '../src/index.js';

const MOCK_AGENT_PATH = fileURLToPath(
  new URL('../../../tests/mock-acp-agent/src/index.js', import.meta.url)
);

const contexts: Array<{ host: AcpHostSession; workspaceRoot: string }> = [];

async function start(
  options: Partial<Omit<SpawnAcpAgentOptions, 'command' | 'cwd' | 'args'>> = {}
): Promise<{ host: AcpHostSession; workspaceRoot: string; updates: AcpNormalizedUpdate[] }> {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'cotask-acp-elicit-'));
  const host = await spawnAcpAgent({
    command: process.execPath,
    args: [MOCK_AGENT_PATH, '--profile', 'full'],
    cwd: workspaceRoot,
    workspaceRoot,
    ...options
  });
  contexts.push({ host, workspaceRoot });
  const updates: AcpNormalizedUpdate[] = [];
  host.onUpdate((update) => updates.push(update));
  return { host, workspaceRoot, updates };
}

afterEach(async () => {
  while (contexts.length > 0) {
    const context = contexts.pop()!;
    await context.host.dispose().catch(() => undefined);
    await rm(context.workspaceRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});

function textOf(update: AcpNormalizedUpdate): string | null {
  return update.kind === 'agent_message_chunk' ? (update as AcpMessageChunkUpdate).text : null;
}

describe('ACP elicitation and Qoder-like session setup', () => {
  it('advertises form elicitation only when a handler is supplied and returns the handler decision', async () => {
    const calls: Array<{ message: string; mode: string | undefined; fields: string[] }> = [];
    const { host, updates } = await start({
      handlers: {
        createElicitation: async (request): Promise<AcpElicitationDecision> => {
          const form = request as unknown as {
            mode?: string;
            message?: string;
            requestedSchema?: { properties?: Record<string, unknown> };
          };
          calls.push({
            mode: form.mode,
            message: form.message ?? '',
            fields: Object.keys(form.requestedSchema?.properties ?? {})
          });
          return { action: 'accept', content: { choice: 'continue' } };
        }
      }
    });
    await host.initialize();
    const created = await host.newSession();

    expect(created.sessionId).toMatch(/^mock-session-/);
    expect(created.raw).toMatchObject({ configOptions: expect.any(Array) });
    expect(created.raw).toHaveProperty('models');
    expect(created.models?.currentModelId).toBe('dfmodel');
    expect(created.models?.availableModels.map((model) => model.modelId)).toEqual([
      'auto',
      'qmodel_latest',
      'dfmodel',
      'mmodel_latest'
    ]);
    expect(created.configOptions?.[0]).toMatchObject({ id: 'model', category: 'model' });

    const result = await host.prompt({ sessionId: created.sessionId, text: '/elicit' });
    expect(result.stopReason).toBe('end_turn');
    expect(calls).toEqual([{ mode: 'form', message: '请选择处理方式', fields: ['choice'] }]);
    const texts = updates.map(textOf).filter((text): text is string => text !== null);
    expect(texts).toContain('ELICITATION_ADVERTISED true');
    expect(texts).toContain('ELICITATION_RESULT {"action":"accept","content":{"choice":"continue"}}');
  });

  it('stays compatible without an elicitation handler by declining and not advertising', async () => {
    const { host, updates } = await start();
    await host.initialize();
    const created = await host.newSession();
    const result = await host.prompt({ sessionId: created.sessionId, text: '/elicit' });
    expect(result.stopReason).toBe('end_turn');
    const texts = updates.map(textOf).filter((text): text is string => text !== null);
    expect(texts).toContain('ELICITATION_ADVERTISED false');
    expect(texts).toContain('ELICITATION_RESULT {"action":"decline"}');
  });

  it('normalizes non-empty model lists and drops malformed model entries', async () => {
    const { host } = await start();
    await host.initialize();
    const created = await host.newSession();
    expect(created.models?.availableModels).toHaveLength(4);
    expect(created.models?.currentModelId).toBe('dfmodel');
    expect(created.configOptions).toHaveLength(1);
    const updated = await host.setConfigOption({
      sessionId: created.sessionId,
      configId: 'model',
      value: 'qmodel_latest'
    });
    expect(updated.configOptions[0]).toMatchObject({ id: 'model', currentValue: 'qmodel_latest' });
  });

  it('keeps explicit client elicitation capabilities intact and normalizes cancel decisions', async () => {
    const { host, updates } = await start({
      clientCapabilities: { elicitation: { form: {}, url: {} } },
      handlers: { createElicitation: () => ({ action: 'cancel' }) }
    });
    await host.initialize();
    const created = await host.newSession();
    await host.prompt({ sessionId: created.sessionId, text: '/elicit' });
    const texts = updates.map(textOf).filter((text): text is string => text !== null);
    expect(texts).toContain('ELICITATION_ADVERTISED true');
    expect(texts).toContain('ELICITATION_RESULT {"action":"cancel"}');
  });
  it('returns env-gated session config options and updates them via setConfigOption', async () => {
    const { host } = await start({ env: { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1' } });
    await host.initialize();
    const created = await host.newSession();
    expect(created.configOptions).toHaveLength(2);
    const modelOption = created.configOptions?.find((option) => option['id'] === 'model');
    const effortOption = created.configOptions?.find((option) => option['id'] === 'thought_level');
    expect(modelOption).toMatchObject({ category: 'model', type: 'select', currentValue: 'auto' });
    expect(effortOption).toMatchObject({
      category: 'thought_level',
      type: 'select',
      currentValue: 'high'
    });

    const modelUpdated = await host.setConfigOption({
      sessionId: created.sessionId,
      configId: 'model',
      value: 'dfmodel'
    });
    expect(modelUpdated.configOptions.find((option) => option['id'] === 'model')).toMatchObject({
      currentValue: 'dfmodel'
    });

    const effortUpdated = await host.setConfigOption({
      sessionId: created.sessionId,
      configId: 'thought_level',
      value: 'max'
    });
    expect(effortUpdated.configOptions.find((option) => option['id'] === 'model')).toMatchObject({
      currentValue: 'dfmodel'
    });
    expect(
      effortUpdated.configOptions.find((option) => option['id'] === 'thought_level')
    ).toMatchObject({
      currentValue: 'max'
    });

    await expect(
      host.setConfigOption({
        sessionId: created.sessionId,
        configId: 'model',
        value: 'not-a-model'
      })
    ).rejects.toBeInstanceOf(Error);
  });

});
