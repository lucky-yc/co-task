import { afterEach, describe, expect, it } from 'vitest';
import type {
  AcpAvailableCommandsUpdate,
  AcpCurrentModeUpdate,
  AcpDraftTokenUsageUpdate,
  AcpMessageChunkUpdate,
  AcpNormalizedUpdate,
  AcpPlanUpdate,
  AcpToolCallUpdate,
  AcpUnknownUpdate,
  AcpUsageUpdate
} from '../src/index.js';
import {
  collectUpdates,
  startTestHost,
  type TestHostContext,
  type TestHostOptions
} from './helpers/harness.js';

const contexts: TestHostContext[] = [];

async function start(options: TestHostOptions = {}): Promise<TestHostContext> {
  const context = await startTestHost(options);
  contexts.push(context);
  return context;
}

afterEach(async () => {
  while (contexts.length > 0) {
    const context = contexts.pop();
    if (context) await context.cleanup();
  }
});

type UpdateOfKind<K extends AcpNormalizedUpdate['kind']> = {
  [P in AcpNormalizedUpdate as P['kind']]: P;
}[K];

function byKind<K extends AcpNormalizedUpdate['kind']>(
  updates: readonly AcpNormalizedUpdate[],
  kind: K
): UpdateOfKind<K>[] {
  return updates.filter((update) => update.kind === kind) as UpdateOfKind<K>[];
}

describe('normalized session updates', () => {
  it('streams and normalizes known, usage, draft and unknown updates in order', async () => {
    const { host, sessionId } = await start();
    const updates = collectUpdates(host);

    const result = await host.prompt({ sessionId, text: 'stream' });
    expect(result.stopReason).toBe('end_turn');
    expect(result.raw).toMatchObject({ stopReason: 'end_turn' });

    expect(updates.map((update) => update.kind)).toEqual([
      'user_message_chunk',
      'agent_message_chunk',
      'agent_thought_chunk',
      'tool_call',
      'tool_call_update',
      'plan',
      'available_commands_update',
      'current_mode_update',
      'usage_update',
      'draft_token_usage',
      'unknown',
      'usage_update'
    ]);
    for (const update of updates) {
      expect(update.sessionId).toBe(sessionId);
    }

    const userChunks = byKind(updates, 'user_message_chunk');
    const agentChunks = byKind(updates, 'agent_message_chunk');
    const thoughtChunks = byKind(updates, 'agent_thought_chunk');
    expect(userChunks).toHaveLength(1);
    expect(agentChunks).toHaveLength(1);
    expect(thoughtChunks).toHaveLength(1);

    const agentChunk = agentChunks[0] as AcpMessageChunkUpdate;
    expect(agentChunk.text).toBe('chunk-1');
    expect(agentChunk.messageId).toBe('m1');
    expect(agentChunk.content).toEqual({ type: 'text', text: 'chunk-1' });
    expect(agentChunk.raw).toEqual({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'chunk-1' },
      messageId: 'm1'
    });
    expect((userChunks[0] as AcpMessageChunkUpdate).text).toBe('hello from user');
    expect((thoughtChunks[0] as AcpMessageChunkUpdate).text).toBe('thinking');

    const toolCalls = byKind(updates, 'tool_call');
    const toolCallUpdates = byKind(updates, 'tool_call_update');
    expect(toolCalls).toHaveLength(1);
    expect(toolCallUpdates).toHaveLength(1);

    const toolCall = toolCalls[0] as AcpToolCallUpdate;
    expect(toolCall).toMatchObject({
      toolCallId: 'tool-1',
      title: 'Read file',
      name: null,
      toolKind: 'read',
      status: 'pending',
      rawInput: { path: 'a.txt' },
      rawOutput: undefined
    });
    expect(toolCall.locations).toBeNull();
    expect(toolCall.content).toHaveLength(1);

    const toolCallUpdate = toolCallUpdates[0] as AcpToolCallUpdate;
    expect(toolCallUpdate).toMatchObject({
      toolCallId: 'tool-1',
      title: null,
      status: 'completed',
      rawOutput: { ok: true }
    });

    const plans = byKind(updates, 'plan');
    expect(plans).toHaveLength(1);
    expect((plans[0] as AcpPlanUpdate).entries).toEqual([
      { content: 'Step 1', priority: 'high', status: 'completed' },
      { content: 'Step 2', priority: 'medium', status: 'in_progress' }
    ]);

    const commands = byKind(updates, 'available_commands_update');
    expect(commands).toHaveLength(1);
    expect((commands[0] as AcpAvailableCommandsUpdate).availableCommands).toEqual([
      { name: '/help', description: 'Show help' }
    ]);

    const modes = byKind(updates, 'current_mode_update');
    expect(modes).toHaveLength(1);
    expect((modes[0] as AcpCurrentModeUpdate).currentModeId).toBe('code');

    const usageUpdates = byKind(updates, 'usage_update');
    expect(usageUpdates).toHaveLength(2);
    const firstUsage = usageUpdates[0] as AcpUsageUpdate;
    expect(firstUsage).toMatchObject({
      used: 100,
      size: 1000,
      cost: { amount: 0.01, currency: 'USD' },
      snapshot: true
    });
    expect(firstUsage.raw).toEqual({
      sessionUpdate: 'usage_update',
      used: 100,
      size: 1000,
      cost: { amount: 0.01, currency: 'USD' }
    });
    const secondUsage = usageUpdates[1] as AcpUsageUpdate;
    expect(secondUsage).toMatchObject({
      used: 250,
      size: 1000,
      cost: null,
      snapshot: true
    });
    expect(secondUsage.raw).toEqual({ sessionUpdate: 'usage_update', used: 250, size: 1000 });

    // usage_update is a snapshot: last usage reflects the second report, not a sum.
    const lastUsage = host.getLastUsage();
    expect(lastUsage).toMatchObject({ sessionId, used: 250, size: 1000, cost: null });
    expect(host.getLastUsage(sessionId)?.used).toBe(250);
    expect(host.getLastUsage('another-session')).toBeNull();

    const draftUpdates = byKind(updates, 'draft_token_usage');
    expect(draftUpdates).toHaveLength(1);
    const draft = draftUpdates[0] as AcpDraftTokenUsageUpdate;
    expect(draft).toMatchObject({
      draft: true,
      model: 'fake-model',
      usage: {
        totalTokens: 120,
        inputTokens: 80,
        outputTokens: 40,
        thoughtTokens: null,
        cachedReadTokens: null,
        cachedWriteTokens: null
      }
    });
    expect(draft.raw).toEqual({
      sessionUpdate: 'token_usage',
      usage: { totalTokens: 120, inputTokens: 80, outputTokens: 40 },
      model: 'fake-model'
    });

    const unknownUpdates = byKind(updates, 'unknown');
    expect(unknownUpdates).toHaveLength(1);
    const unknown = unknownUpdates[0] as AcpUnknownUpdate;
    expect(unknown).toMatchObject({
      sessionUpdate: 'brand_new_update',
      draft: false,
      raw: { sessionUpdate: 'brand_new_update', payload: { value: 42 } }
    });

    // Unknown update handling must not break the stream for later prompts.
    const followUp = await host.prompt({ sessionId, text: 'echo:still-alive' });
    expect(followUp.stopReason).toBe('end_turn');
  });

  it('supports unsubscribing update listeners', async () => {
    const { host, sessionId } = await start();
    const seen: string[] = [];
    const unsubscribe = host.onUpdate((update) => seen.push(update.kind));
    unsubscribe();

    const result = await host.prompt({ sessionId, text: 'echo:after-unsubscribe' });
    expect(result.stopReason).toBe('end_turn');
    expect(seen).toEqual([]);
  });
});
