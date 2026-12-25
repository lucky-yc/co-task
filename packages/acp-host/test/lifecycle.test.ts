import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AcpNormalizedUpdate } from '../src/index.js';
import {
  collectUpdates,
  startTestHost,
  waitForUpdate,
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

describe('session listing', () => {
  it('lists sessions with normalized fields and passes cursors through', async () => {
    const { host, workspaceRoot } = await start();

    const firstPage = await host.listSessions();
    expect(firstPage.sessions.map((session) => session.sessionId)).toEqual([
      'listed-1',
      'listed-2'
    ]);
    expect(firstPage.nextCursor).toBe('cursor-2');
    expect(firstPage.sessions[0]).toMatchObject({
      sessionId: 'listed-1',
      cwd: workspaceRoot,
      title: 'First session',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    expect(firstPage.sessions[0]?.additionalDirectories).toEqual([]);
    expect(firstPage.sessions[1]).toMatchObject({
      sessionId: 'listed-2',
      title: null,
      updatedAt: null
    });
    expect(firstPage.sessions[1]?.additionalDirectories).toEqual([
      path.join(workspaceRoot, 'extra')
    ]);

    const secondPage = await host.listSessions({ cursor: 'cursor-2' });
    expect(secondPage.sessions.map((session) => session.sessionId)).toEqual(['listed-3']);
    expect(secondPage.nextCursor).toBeUndefined();
    expect(secondPage.raw.sessions).toHaveLength(1);
  });
});

describe('session import lifecycle', () => {
  it('replays loadSession updates through the update handler before resolving', async () => {
    const { host } = await start();
    const updates: AcpNormalizedUpdate[] = [];
    host.onUpdate((update) => updates.push(update));

    await host.loadSession({ sessionId: 'loaded-session-1' });

    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({
      sessionId: 'loaded-session-1',
      kind: 'user_message_chunk',
      text: 'old user message'
    });
    expect(updates[1]).toMatchObject({
      sessionId: 'loaded-session-1',
      kind: 'agent_message_chunk',
      text: 'old agent message',
      messageId: 'replay-1'
    });
  });

  it('resumes a session and continues prompting on it', async () => {
    const { host } = await start();
    const updates = collectUpdates(host);

    await host.resumeSession({ sessionId: 'resumed-session-1' });
    const result = await host.prompt({ sessionId: 'resumed-session-1', text: 'echo:after-resume' });

    expect(result.stopReason).toBe('end_turn');
    expect(updates.at(-1)).toMatchObject({
      sessionId: 'resumed-session-1',
      kind: 'agent_message_chunk',
      text: 'echo:echo:after-resume'
    });
  });

  it('accepts prompt ContentBlock arrays', async () => {
    const { host, sessionId } = await start();
    const updates = collectUpdates(host);

    const result = await host.prompt({
      sessionId,
      prompt: [{ type: 'text', text: 'echo:block-array' }]
    });

    expect(result.stopReason).toBe('end_turn');
    expect(updates.at(-1)).toMatchObject({ kind: 'agent_message_chunk', text: 'echo:echo:block-array' });
  });

  it('closes sessions, treating session-not-found as success', async () => {
    const { host, sessionId } = await start();

    await expect(host.closeSession(sessionId)).resolves.toBeUndefined();
    await expect(host.closeSession('missing-session-1')).resolves.toBeUndefined();
  });
});

describe('prompt cancellation and timeout', () => {
  it('cancels a slow prompt through session/cancel and resolves with cancelled', async () => {
    const { host, sessionId } = await start();
    const updates = collectUpdates(host);

    const promptPromise = host.prompt({ sessionId, text: 'cancel' });
    await waitForUpdate(
      host,
      (update) => update.kind === 'agent_message_chunk' && update.text === 'working'
    );
    await host.cancel(sessionId);

    const result = await promptPromise;
    expect(result.stopReason).toBe('cancelled');
    expect(updates.some((update) => update.kind === 'agent_message_chunk' && update.text === 'working')).toBe(true);
  });

  it('rejects a slow prompt with timeout and keeps the connection usable', async () => {
    const { host, sessionId } = await start();

    await expect(
      host.prompt({ sessionId, text: 'cancel', timeoutMs: 150 })
    ).rejects.toMatchObject({ name: 'AcpHostError', code: 'timeout' });

    const followUp = await host.prompt({ sessionId, text: 'echo:after-timeout' });
    expect(followUp.stopReason).toBe('end_turn');
  });
});
