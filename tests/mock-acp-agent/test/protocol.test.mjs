import { afterEach, describe, expect, it } from 'vitest';
import { AgentProcess, TEST_CWD, startInitialized } from './helpers.mjs';

/** @type {AgentProcess[]} */
const agents = [];

function track(agent) {
  agents.push(agent);
  return agent;
}

afterEach(async () => {
  while (agents.length > 0) {
    await agents.pop().close();
  }
});

describe('JSON-RPC protocol robustness', () => {
  it('answers malformed JSON with -32700 (id null) and keeps serving', async () => {
    const agent = track(new AgentProcess());
    agent.sendRawLine('{not valid json');
    const parseError = await agent.waitForMessage((message) => message.id === null && 'error' in message, {
      label: 'parse error response'
    });
    expect(parseError).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' }
    });

    // Connection recovers: initialize works afterwards.
    const init = await agent.initialize();
    expect(init.protocolVersion).toBe(1);
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('rejects JSON-RPC batch arrays and non-object payloads with -32600', async () => {
    const agent = track(new AgentProcess());
    agent.sendRawLine(JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }]));
    const batchError = await agent.waitForMessage((message) => message.id === null && 'error' in message, {
      label: 'batch error response'
    });
    expect(batchError.error.code).toBe(-32600);

    agent.sendRawLine('42');
    const nonObjectError = await agent.waitForMessage(
      (message) => message.id === null && 'error' in message && message !== batchError,
      { label: 'non-object error response' }
    );
    expect(nonObjectError.error.code).toBe(-32600);

    // Blank lines are ignored silently.
    agent.sendRawLine('');
    agent.sendRawLine('   ');

    const init = await agent.initialize();
    expect(init.protocolVersion).toBe(1);
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('returns -32601 for unknown methods and ignores unknown notifications', async () => {
    const { agent } = await startInitialized({ profile: 'full' });
    track(agent);

    await expect(agent.request('session/delete', { sessionId: 'mock-session-1' })).rejects.toMatchObject({
      code: -32601,
      data: { method: 'session/delete' }
    });
    await expect(agent.request('vendor/unknownMethod', {})).rejects.toMatchObject({
      code: -32601,
      data: { method: 'vendor/unknownMethod' }
    });

    // Unknown notifications and session/cancel for an idle session are ignored.
    agent.notify('vendor/unknownNotification', { foo: 'bar' });
    agent.notify('session/cancel', { sessionId: 'mock-session-1' });
    agent.notify('session/cancel', {});

    const listed = await agent.request('session/list', {});
    expect(listed.sessions).toHaveLength(3);
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('requires initialize before other requests (-32600)', async () => {
    const agent = track(new AgentProcess());
    await expect(agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] })).rejects.toMatchObject({
      code: -32600,
      message: expect.stringContaining("ACP connection must be initialized before 'session/new'")
    });
    const init = await agent.initialize();
    expect(init.protocolVersion).toBe(1);
    const created = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    expect(created.sessionId).toBe('mock-session-4');
  });

  it('echoes string request ids', async () => {
    const agent = track(new AgentProcess());
    agent.sendRaw({
      jsonrpc: '2.0',
      id: 'string-id-1',
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: {} }
    });
    const response = await agent.waitForMessage((message) => message.id === 'string-id-1', {
      label: 'response for string id'
    });
    expect(response.result.protocolVersion).toBe(1);
  });

  it('ignores client responses for unknown request ids', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientCapabilities: {} });
    track(agent);
    agent.sendRaw({ jsonrpc: '2.0', id: 99999, result: { ok: true } });
    const listed = await agent.request('session/list', {});
    expect(listed.sessions).toHaveLength(3);
    expect(agent.stdoutNoise).toEqual([]);
  });
});

describe('stdin EOF shutdown', () => {
  it('exits cleanly with code 0 on stdin EOF', async () => {
    const agent = track(new AgentProcess({ profile: 'full' }));
    const init = await agent.initialize();
    expect(init.protocolVersion).toBe(1);

    agent.endInput();
    const exit = await agent.waitForExit();
    expect(exit.code).toBe(0);
    expect(exit.signal).toBeNull();
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('exits cleanly with code 0 on stdin EOF while a slow prompt is in flight', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientCapabilities: {} });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });

    const promptPromise = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'slow prompt then EOF' }]
    });
    promptPromise.catch(() => {});

    await agent.waitForMessage(
      (message) =>
        message.method === 'session/update' &&
        message.params?.sessionId === sessionId &&
        message.params?.update?.sessionUpdate === 'agent_message_chunk',
      { label: 'first slow chunk' }
    );

    agent.endInput();
    const exit = await agent.waitForExit();
    expect(exit.code).toBe(0);
    // No prompt response should be written once stdin is gone.
    await expect(promptPromise).rejects.toThrow(/agent exited/);
    expect(agent.stdoutNoise).toEqual([]);
  });
});

describe('stdout purity', () => {
  it('writes one JSON-RPC frame per line and nothing else across a full session', async () => {
    const agent = track(new AgentProcess({ profile: 'full', clientHandler: undefined }));
    await agent.initialize({
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true }
    });
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'line\nwith\nnewlines' }]
    });
    await agent.request('session/list', {});

    for (const message of agent.messages) {
      expect(message.jsonrpc).toBe('2.0');
      expect(typeof message === 'object').toBe(true);
    }
    // Every message must have been a complete single-line JSON object.
    expect(agent.stdoutNoise).toEqual([]);
    // The echoed user text kept its embedded newlines inside the JSON string.
    const echo = agent
      .sessionUpdates(sessionId)
      .find(
        (update) =>
          update.sessionUpdate === 'agent_message_chunk' &&
          update.content.text === 'line\nwith\nnewlines'
      );
    expect(echo).toBeTruthy();
  });
});
