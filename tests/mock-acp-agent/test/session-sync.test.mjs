import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentProcess, TEST_CWD, createDefaultClientHandlers, startInitialized } from './helpers.mjs';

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

const REPLAY_TYPES = [
  'user_message_chunk',
  'agent_thought_chunk',
  'agent_message_chunk',
  'tool_call',
  'tool_call_update',
  'agent_message_chunk',
  'agent_message_chunk',
  'plan',
  'usage_update',
  'vendor_future_update'
];

describe('session sync lifecycle (full profile)', () => {
  it('appends MOCK_ACP_REPLAY_EXTRA_MESSAGES bulk chunks during load for large replay fixtures', async () => {
    const { agent } = await startInitialized({
      profile: 'full',
      clientCapabilities: {},
      env: { MOCK_ACP_REPLAY_EXTRA_MESSAGES: '4' }
    });
    track(agent);
    await agent.request('session/load', { sessionId: 'mock-session-1', cwd: TEST_CWD, mcpServers: [] });
    const replay = agent.sessionUpdates('mock-session-1');
    expect(replay).toHaveLength(REPLAY_TYPES.length + 4);
    const bulk = replay.filter((update) => update.messageId?.startsWith('replay-bulk-msg-'));
    expect(bulk.map((update) => update.messageId)).toEqual([
      'replay-bulk-msg-1',
      'replay-bulk-msg-2',
      'replay-bulk-msg-3',
      'replay-bulk-msg-4'
    ]);
    expect(bulk.every((update) => update.sessionUpdate === 'agent_message_chunk')).toBe(true);
    expect(bulk[0].content.text).toBe('批量回放消息 1');
  });

  it('lists fixtures, loads with replay before responding, resumes without replay and closes sessions', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientCapabilities: {} });
    track(agent);

    // --- session/list ------------------------------------------------------
    const listed = await agent.request('session/list', {});
    expect(listed.sessions).toEqual([
      {
        sessionId: 'mock-session-1',
        cwd: TEST_CWD,
        title: 'M0 评审待办梳理',
        updatedAt: '2026-12-01T10:00:00.000Z'
      },
      {
        sessionId: 'mock-session-2',
        cwd: TEST_CWD,
        title: '登录问题排查',
        updatedAt: '2026-12-02T09:30:00.000Z'
      },
      {
        sessionId: 'mock-session-3',
        cwd: TEST_CWD,
        title: '发布说明草稿',
        updatedAt: '2026-12-03T15:45:00.000Z'
      }
    ]);

    const otherCwd = path.join(TEST_CWD, 'other-workspace');
    const scoped = await agent.request('session/list', { cwd: otherCwd, cursor: 'ignored-cursor' });
    expect(scoped.sessions).toHaveLength(3);
    expect(scoped.sessions.every((session) => session.cwd === otherCwd)).toBe(true);
    expect(scoped.sessions.map((session) => session.title)).toEqual([
      'M0 评审待办梳理',
      '登录问题排查',
      '发布说明草稿'
    ]);
    // Fixture sessions remember the scoped cwd until changed again.
    const listedAgain = await agent.request('session/list', {});
    expect(listedAgain.sessions.every((session) => session.cwd === otherCwd)).toBe(true);

    // --- session/load replays history before the response -------------------
    const loadResult = await agent.request('session/load', {
      sessionId: 'mock-session-1',
      cwd: TEST_CWD,
      mcpServers: []
    });
    expect(loadResult).toEqual({});
    const replay = agent.sessionUpdates('mock-session-1');
    expect(replay.map((update) => update.sessionUpdate)).toEqual(REPLAY_TYPES);
    expect(replay.some((update) => update.sessionUpdate === 'token_usage')).toBe(false);

    // Loaded session is active and can be prompted; cwd is the loaded one.
    expect(await agent.request('session/prompt', { sessionId: 'mock-session-1', prompt: [{ type: 'text', text: 'continue' }] })).toEqual({
      stopReason: 'end_turn'
    });
    const permAfterLoad = agent.clientRequests.at(-1).params.toolCall;
    expect(permAfterLoad.locations).toEqual([
      { path: path.join(TEST_CWD, 'mock-agent-output.txt') }
    ]);

    // --- session/resume does not replay ------------------------------------
    const resumeResult = await agent.request('session/resume', {
      sessionId: 'mock-session-2',
      cwd: TEST_CWD,
      mcpServers: []
    });
    expect(resumeResult).toEqual({});
    expect(agent.sessionUpdates('mock-session-2')).toEqual([]);
    expect(await agent.request('session/prompt', { sessionId: 'mock-session-2', prompt: [{ type: 'text', text: 'resumed' }] })).toEqual({
      stopReason: 'end_turn'
    });

    // --- session/close blocks further prompts until re-activated -----------
    expect(await agent.request('session/close', { sessionId: 'mock-session-2' })).toEqual({});
    await expect(
      agent.request('session/prompt', { sessionId: 'mock-session-2', prompt: [{ type: 'text', text: 'after close' }] })
    ).rejects.toMatchObject({ code: -32002, data: { sessionId: 'mock-session-2' } });

    // Closing twice is harmless (idempotent for known sessions).
    expect(await agent.request('session/close', { sessionId: 'mock-session-2' })).toEqual({});

    // Resume re-activates a closed session.
    expect(
      await agent.request('session/resume', { sessionId: 'mock-session-2', cwd: TEST_CWD, mcpServers: [] })
    ).toEqual({});
    expect(await agent.request('session/prompt', { sessionId: 'mock-session-2', prompt: [{ type: 'text', text: 're-activated' }] })).toEqual({
      stopReason: 'end_turn'
    });

    expect(await agent.request('session/close', { sessionId: 'mock-session-1' })).toEqual({});
    await expect(
      agent.request('session/prompt', { sessionId: 'mock-session-1', prompt: [{ type: 'text', text: 'closed' }] })
    ).rejects.toMatchObject({ code: -32002, data: { sessionId: 'mock-session-1' } });

    // --- unknown sessions ---------------------------------------------------
    for (const method of ['session/load', 'session/resume']) {
      await expect(
        agent.request(method, { sessionId: 'nope', cwd: TEST_CWD, mcpServers: [] })
      ).rejects.toMatchObject({ code: -32002, data: { sessionId: 'nope' } });
    }
    await expect(agent.request('session/close', { sessionId: 'nope' })).rejects.toMatchObject({
      code: -32002,
      data: { sessionId: 'nope' }
    });

    // New sessions created via session/new are not part of session/list fixtures.
    const created = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    expect(created.sessionId).toBe('mock-session-4');
    const finalList = await agent.request('session/list', {});
    expect(finalList.sessions.map((session) => session.sessionId)).toEqual([
      'mock-session-1',
      'mock-session-2',
      'mock-session-3'
    ]);
    expect(agent.stdoutNoise).toEqual([]);
  });
});

describe('session/load replay payload', () => {
  it('replays message chunks, tool history, duplicate update, plan, usage snapshot and vendor update', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientCapabilities: {} });
    track(agent);

    const result = await agent.request('session/load', {
      sessionId: 'mock-session-1',
      cwd: TEST_CWD,
      mcpServers: []
    });
    expect(result).toEqual({});

    const replay = agent.sessionUpdates('mock-session-1');
    expect(replay.map((update) => update.sessionUpdate)).toEqual(REPLAY_TYPES);

    // user / thought / first agent message
    expect(replay[0]).toEqual({
      sessionUpdate: 'user_message_chunk',
      messageId: 'replay-msg-user-1',
      content: { type: 'text', text: '请帮我整理本周评审待办' }
    });
    expect(replay[1]).toEqual({
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'replay-thought-1',
      content: { type: 'text', text: '先读取评审记录，再整理待办。' }
    });
    expect(replay[2]).toEqual({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'replay-msg-agent-1',
      content: { type: 'text', text: '好的，我来整理本周评审待办。' }
    });

    // tool_call + tool_call_update pair
    const readPath = path.join(TEST_CWD, 'mock-agent-readme.txt');
    expect(replay[3]).toEqual({
      sessionUpdate: 'tool_call',
      toolCallId: 'replay-tool-1',
      title: '读取评审记录',
      name: 'mock_read',
      kind: 'read',
      status: 'in_progress',
      content: [{ type: 'content', content: { type: 'text', text: '正在读取评审记录' } }],
      locations: [{ path: readPath }],
      rawInput: { path: readPath }
    });
    expect(replay[4]).toEqual({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'replay-tool-1',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: '评审记录读取完成' } }],
      rawOutput: { ok: true }
    });
    expect(replay[3].toolCallId).toBe(replay[4].toolCallId);

    // Duplicate delivery: two identical updates with the same messageId AND _meta.mockEventId.
    const duplicates = replay.filter((update) => update._meta?.mockEventId === 'replay-evt-dup-1');
    expect(duplicates).toHaveLength(2);
    expect(duplicates[0]).toEqual(duplicates[1]);
    expect(duplicates[0]).toEqual({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'replay-msg-agent-1',
      content: {
        type: 'text',
        text: '已整理出 3 条待办：① 修复登录问题；② 补充回归测试；③ 更新发布说明。'
      },
      _meta: { mockEventId: 'replay-evt-dup-1' }
    });
    const firstDuplicateIndex = replay.findIndex(
      (update) => update._meta?.mockEventId === 'replay-evt-dup-1'
    );
    expect(firstDuplicateIndex).toBe(5);
    expect(replay[6]).toEqual(replay[5]);

    const agentChunks = replay.filter(
      (update) => update.sessionUpdate === 'agent_message_chunk'
    );
    expect(agentChunks.map((chunk) => chunk.messageId)).toEqual([
      'replay-msg-agent-1',
      'replay-msg-agent-1',
      'replay-msg-agent-1'
    ]);

    // plan snapshot
    expect(replay[7]).toEqual({
      sessionUpdate: 'plan',
      entries: [
        { content: '读取评审记录', priority: 'high', status: 'completed' },
        { content: '整理待办清单', priority: 'high', status: 'completed' },
        { content: '同步给团队', priority: 'medium', status: 'pending' }
      ]
    });

    // usage_update snapshot (exact v1 shape)
    expect(replay[8]).toEqual({
      sessionUpdate: 'usage_update',
      used: 1200,
      size: 128000,
      cost: { amount: 0.0123, currency: 'USD' }
    });

    // Draft token_usage is gated off by default
    expect(replay.some((update) => update.sessionUpdate === 'token_usage')).toBe(false);

    // unknown vendor update preserved verbatim at the end
    expect(replay[9]).toEqual({
      sessionUpdate: 'vendor_future_update',
      vendorField: 'preserve-me',
      nested: { foo: 'bar', items: [1, 2, 3] }
    });

    expect(agent.stdoutNoise).toEqual([]);
  });

  it('emits Draft token_usage only with --emit-draft-token-usage, MOCK_ACP_EMIT_DRAFT=1 or MOCK_ACP_DRAFT_TOKEN_USAGE=1', async () => {
    const variants = [
      { name: 'cli flag', options: { profile: 'full', args: ['--emit-draft-token-usage'] }, expectDraft: true },
      {
        name: 'env flag',
        options: { profile: 'full', env: { MOCK_ACP_DRAFT_TOKEN_USAGE: '1' } },
        expectDraft: true
      },
      {
        name: 'sanitization-safe env flag',
        options: { profile: 'full', env: { MOCK_ACP_EMIT_DRAFT: '1' } },
        expectDraft: true
      },
      { name: 'default', options: { profile: 'full' }, expectDraft: false }
    ];

    for (const variant of variants) {
      const agent = track(
        new AgentProcess({
          ...variant.options,
          clientHandler: createDefaultClientHandlers()
        })
      );
      await agent.initialize();
      const result = await agent.request('session/load', {
        sessionId: 'mock-session-1',
        cwd: TEST_CWD,
        mcpServers: []
      });
      expect(result, variant.name).toEqual({});

      const replay = agent.sessionUpdates('mock-session-1');
      const types = replay.map((update) => update.sessionUpdate);
      if (variant.expectDraft) {
        expect(types, variant.name).toEqual([
          'user_message_chunk',
          'agent_thought_chunk',
          'agent_message_chunk',
          'tool_call',
          'tool_call_update',
          'agent_message_chunk',
          'agent_message_chunk',
          'plan',
          'usage_update',
          'token_usage',
          'vendor_future_update'
        ]);
        const tokenUsage = replay[9];
        expect(tokenUsage, variant.name).toEqual({
          sessionUpdate: 'token_usage',
          usage: { totalTokens: 150, inputTokens: 100, outputTokens: 50 },
          model: 'mock-model'
        });
        // usage_update stays a snapshot; token_usage is not accumulated into it.
        expect(replay[8]).toMatchObject({ sessionUpdate: 'usage_update', used: 1200 });
      } else {
        expect(types, variant.name).toEqual(REPLAY_TYPES);
      }
      expect(agent.stdoutNoise, variant.name).toEqual([]);
    }
  });
});
