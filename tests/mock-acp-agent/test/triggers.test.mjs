import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TEST_CWD,
  createDefaultClientHandlers,
  startInitialized
} from './helpers.mjs';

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

function updateTexts(agent) {
  return agent
    .sessionUpdates()
    .filter((update) => update.sessionUpdate === 'agent_message_chunk')
    .map((update) => update.content?.text ?? '');
}

describe('prompt triggers', () => {
  it('ping replies pong without touching client capabilities', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientHandler: createDefaultClientHandlers() });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    const result = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '  PING  ' }]
    });
    expect(result.stopReason).toBe('end_turn');
    expect(updateTexts(agent)).toEqual(['pong']);
    expect(agent.clientRequests).toEqual([]);
  });

  it('/crash streams a notice and exits with code 1', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientHandler: createDefaultClientHandlers() });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    const exitPromise = agent.waitForExit();
    await expect(
      agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/crash' }] })
    ).rejects.toThrow(/exited before responding/);
    const info = await exitPromise;
    expect(info.code).toBe(1);
    expect(updateTexts(agent)).toContain('mock agent 即将崩溃');
    expect(agent.clientRequests).toEqual([]);
  });

  it('/outside reads and writes sibling files of the session cwd', async () => {
    const { agent } = await startInitialized({
      profile: 'unsupported',
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
      clientHandler: createDefaultClientHandlers()
    });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    const result = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/outside' }]
    });
    expect(result.stopReason).toBe('end_turn');
    expect(agent.clientRequests.map((request) => request.method)).toEqual([
      'fs/read_text_file',
      'fs/write_text_file'
    ]);
    const [read, write] = agent.clientRequests;
    expect(read.params.path).toBe(path.join(path.dirname(TEST_CWD), 'cotask-outside-read.txt'));
    expect(write.params).toMatchObject({ content: 'outside write ok' });
    expect(updateTexts(agent)).toEqual([
      'OUTSIDE_READ_OK mock agent readme content',
      'OUTSIDE_WRITE_OK'
    ]);
  });

  it('mcp prompts report MCP_ERROR when no MCP server or invalid arguments are present', async () => {
    const { agent } = await startInitialized({
      profile: 'unsupported',
      clientHandler: createDefaultClientHandlers()
    });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'mcp:task_list' }]
    });
    expect(updateTexts(agent).at(-1)).toContain('mcp_not_configured');

    const second = await agent.request('session/new', {
      cwd: TEST_CWD,
      mcpServers: [
        {
          name: 'cotask',
          command: process.execPath,
          args: ['/nonexistent/cotask-mcp-bridge.js'],
          env: [{ name: 'COTASK_RPC_URL', value: 'http://127.0.0.1:1' }]
        }
      ]
    });
    await agent.request('session/prompt', {
      sessionId: second.sessionId,
      prompt: [{ type: 'text', text: 'mcp:task_create {not-json' }]
    });
    const last = updateTexts(agent).at(-1);
    expect(last).toContain('MCP_ERROR');
    expect(last).toContain('invalid_json_arguments');
  });

  it('/stubborn streams a notice and keeps running after session/cancel', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientHandler: createDefaultClientHandlers() });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    let settled = false;
    const promptPromise = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: '/stubborn' }]
    });
    promptPromise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    await agent.waitForMessage(
      (message) =>
        message.method === 'session/update' &&
        message.params?.sessionId === sessionId &&
        message.params?.update?.sessionUpdate === 'agent_message_chunk',
      { label: 'stubborn agent_message_chunk' }
    );
    agent.notify('session/cancel', { sessionId });
    await new Promise((resolve) => {
      setTimeout(resolve, 250);
    });
    expect(settled).toBe(false);
    expect(updateTexts(agent)).toContain('mock agent 卡住且忽略取消');
  });

  it('slow detection ignores trigger prompts', async () => {
    const { agent } = await startInitialized({ profile: 'unsupported', clientHandler: createDefaultClientHandlers() });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    const result = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'ping' }]
    });
    expect(result.stopReason).toBe('end_turn');
  });
});
