import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentProcess,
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

const USER_TEXT = '请帮我整理本周评审待办';

function textChunks(updates) {
  return updates.filter((update) => update.sessionUpdate === 'agent_message_chunk');
}

describe('session/prompt on the full profile', () => {
  it('streams the complete update set, exercises client capabilities and ends with end_turn', async () => {
    const { agent } = await startInitialized({
      profile: 'full',
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true
      }
    });
    track(agent);

    const { sessionId } = await agent.request('session/new', {
      cwd: TEST_CWD,
      mcpServers: []
    });
    expect(sessionId).toBe('mock-session-4');

    const result = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: USER_TEXT }]
    });
    expect(result).toEqual({ stopReason: 'end_turn' });

    const updates = agent.sessionUpdates(sessionId);
    expect(updates.map((update) => update.sessionUpdate)).toEqual([
      'available_commands_update',
      'agent_thought_chunk',
      'agent_message_chunk',
      'agent_message_chunk',
      'agent_message_chunk',
      'tool_call',
      'tool_call_update',
      'plan',
      'usage_update',
      'vendor_future_update'
    ]);
    expect(updates[0].availableCommands.map((command) => command.name)).toEqual([
      'goal',
      'review',
      'quest',
      'skill-creator'
    ]);

    // Thought chunk
    const thought = updates[1];
    expect(thought.content).toEqual({ type: 'text', text: '正在分析请求并准备 mock 响应。' });
    expect(typeof thought.messageId).toBe('string');

    // At least two agent message chunks, echoing the user text verbatim.
    const chunks = textChunks(updates);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(new Set(chunks.map((chunk) => chunk.messageId)).size).toBe(1);
    for (const chunk of chunks) {
      expect(chunk.content.type).toBe('text');
    }
    expect(chunks.map((chunk) => chunk.content.text).join('')).toBe(
      `mock agent 收到消息：${USER_TEXT}\n（mock-agent 已完成模拟处理）`
    );
    expect(chunks.some((chunk) => chunk.content.text === USER_TEXT)).toBe(true);

    // tool_call + tool_call_update pair sharing toolCallId
    const toolCall = updates[5];
    const toolCallUpdate = updates[6];
    expect(toolCall.sessionUpdate).toBe('tool_call');
    expect(toolCallUpdate.sessionUpdate).toBe('tool_call_update');
    expect(toolCall.toolCallId).toBe('mock-tool-1');
    expect(toolCallUpdate.toolCallId).toBe(toolCall.toolCallId);
    expect(toolCall.status).toBe('in_progress');
    expect(toolCall.kind).toBe('other');
    expect(toolCall.name).toBe('mock_echo');
    expect(toolCall.content).toEqual([
      { type: 'content', content: { type: 'text', text: '准备执行 mock 工具' } }
    ]);
    expect(toolCall.rawInput).toEqual({ text: USER_TEXT });
    expect(toolCallUpdate.status).toBe('completed');
    expect(toolCallUpdate.content).toEqual([
      { type: 'content', content: { type: 'text', text: 'mock 工具执行完成' } }
    ]);
    expect(toolCallUpdate.rawOutput).toEqual({ ok: true, echo: USER_TEXT });

    // plan snapshot
    const plan = updates[7];
    expect(plan.entries).toEqual([
      { content: '接收并理解请求', priority: 'high', status: 'completed' },
      { content: '执行 mock 工具', priority: 'medium', status: 'completed' },
      { content: '返回响应', priority: 'low', status: 'in_progress' }
    ]);

    // usage_update snapshot (exact v1 shape, not accumulated)
    expect(updates[8]).toEqual({
      sessionUpdate: 'usage_update',
      used: 420,
      size: 128000,
      cost: { amount: 0.0042, currency: 'USD' }
    });

    // unknown future vendor update is passed through untouched
    expect(updates[9]).toEqual({
      sessionUpdate: 'vendor_future_update',
      vendorField: 'preserve-me',
      nested: { foo: 'bar', items: [1, 2, 3] }
    });

    // Reverse client requests, in order.
    const methods = agent.clientRequests.map((request) => request.method);
    expect(methods).toEqual([
      'session/request_permission',
      'fs/read_text_file',
      'fs/write_text_file',
      'terminal/create',
      'terminal/wait_for_exit',
      'terminal/output',
      'terminal/release'
    ]);

    const readPath = path.join(TEST_CWD, 'mock-agent-readme.txt');
    const writePath = path.join(TEST_CWD, 'mock-agent-output.txt');

    const permission = agent.clientRequests[0].params;
    expect(permission.sessionId).toBe(sessionId);
    expect(permission.toolCall.toolCallId).toBe('mock-perm-1');
    expect(permission.toolCall.title).toBe('写入 mock-agent-output.txt');
    expect(permission.toolCall.kind).toBe('edit');
    expect(permission.toolCall.status).toBe('pending');
    expect(permission.toolCall.name).toBe('mock_write');
    expect(permission.toolCall.locations).toEqual([{ path: writePath }]);
    expect(permission.toolCall.content).toEqual([
      { type: 'content', content: { type: 'text', text: '需要写入 mock-agent-output.txt' } }
    ]);
    expect(permission.toolCall.rawInput).toEqual({ path: writePath, content: 'mock write ok' });
    expect(permission.options.map((option) => option.kind)).toEqual([
      'allow_once',
      'allow_always',
      'reject_once'
    ]);
    expect(permission.options.map((option) => option.optionId)).toEqual([
      'allow-once',
      'allow-always',
      'reject-once'
    ]);
    for (const option of permission.options) {
      expect(typeof option.name).toBe('string');
      expect(option.name.length).toBeGreaterThan(0);
    }

    expect(agent.clientRequests[1].params).toEqual({ sessionId, path: readPath });
    expect(agent.clientRequests[2].params).toEqual({
      sessionId,
      path: writePath,
      content: 'mock write ok'
    });

    const create = agent.clientRequests[3].params;
    expect(create.command).toBe(process.execPath);
    expect(create.args).toEqual(['-e', "console.log('mock-terminal-ok')"]);
    expect(create.cwd).toBe(TEST_CWD);
    expect(create.sessionId).toBe(sessionId);
    expect(create.env).toEqual([{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }]);

    for (const request of agent.clientRequests.slice(4)) {
      expect(request.params).toEqual({
        sessionId,
        terminalId: 'term-mock-1'
      });
    }

    expect(agent.stdoutNoise).toEqual([]);
  });

  it('maps allow_* permission outcomes to normal completion and reject/cancelled/unknown to refusal', async () => {
    let outcome = { outcome: 'selected', optionId: 'allow-once' };
    const agent = track(
      new AgentProcess({
        profile: 'full',
        clientHandler: createDefaultClientHandlers({
          'session/request_permission': async () => ({ outcome })
        })
      })
    );
    await agent.initialize({
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true }
    });
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });

    const cases = [
      { name: 'allow-once', outcome: { outcome: 'selected', optionId: 'allow-once' }, stopReason: 'end_turn', exercisesClient: true },
      { name: 'allow-always', outcome: { outcome: 'selected', optionId: 'allow-always' }, stopReason: 'end_turn', exercisesClient: true },
      { name: 'reject-once', outcome: { outcome: 'selected', optionId: 'reject-once' }, stopReason: 'refusal', exercisesClient: false },
      { name: 'cancelled', outcome: { outcome: 'cancelled' }, stopReason: 'refusal', exercisesClient: false },
      { name: 'unknown option', outcome: { outcome: 'selected', optionId: 'does-not-exist' }, stopReason: 'refusal', exercisesClient: false },
      { name: 'no outcome', outcome: undefined, stopReason: 'refusal', exercisesClient: false }
    ];

    for (const testCase of cases) {
      outcome = testCase.outcome;
      const before = agent.clientRequests.length;
      const updatesBefore = agent.sessionUpdates(sessionId).length;
      const result = await agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: `case: ${testCase.name}` }]
      });
      expect(result.stopReason, testCase.name).toBe(testCase.stopReason);

      const requested = agent.clientRequests.slice(before).map((request) => request.method);
      if (testCase.exercisesClient) {
        expect(requested, testCase.name).toEqual([
          'session/request_permission',
          'fs/read_text_file',
          'fs/write_text_file',
          'terminal/create',
          'terminal/wait_for_exit',
          'terminal/output',
          'terminal/release'
        ]);
      } else {
        expect(requested, testCase.name).toEqual(['session/request_permission']);
      }

      // Updates stream before the permission request in every case.
      const newUpdates = agent.sessionUpdates(sessionId).slice(updatesBefore);
      expect(
        newUpdates.some(
          (update) =>
            update.sessionUpdate === 'agent_message_chunk' &&
            update.content.text.includes(`case: ${testCase.name}`)
        ),
        testCase.name
      ).toBe(true);
    }
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('skips fs and terminal requests when the client does not advertise them', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientCapabilities: {} });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    const result = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'no client capabilities' }]
    });
    expect(result).toEqual({ stopReason: 'end_turn' });
    expect(agent.clientRequests.map((request) => request.method)).toEqual([
      'session/request_permission'
    ]);
  });

  it('logs and continues after fs errors, and skips terminal/* when terminal/create fails', async () => {
    let failCreate = false;
    const rpcError = (message) => Object.assign(new Error(message), { code: -32603 });
    const agent = track(
      new AgentProcess({
        profile: 'full',
        clientHandler: createDefaultClientHandlers({
          'fs/read_text_file': async () => {
            throw rpcError('read boom');
          },
          'fs/write_text_file': async () => {
            throw rpcError('write boom');
          },
          'terminal/create': async () => {
            if (failCreate) {
              throw rpcError('create boom');
            }
            return { terminalId: 'term-err-1' };
          },
          'terminal/wait_for_exit': async () => {
            throw rpcError('wait boom');
          }
        })
      })
    );
    await agent.initialize({
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true }
    });
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });

    const first = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'first' }]
    });
    expect(first).toEqual({ stopReason: 'end_turn' });
    expect(agent.clientRequests.map((request) => request.method)).toEqual([
      'session/request_permission',
      'fs/read_text_file',
      'fs/write_text_file',
      'terminal/create',
      'terminal/wait_for_exit',
      'terminal/output',
      'terminal/release'
    ]);

    failCreate = true;
    const before = agent.clientRequests.length;
    const second = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'second' }]
    });
    expect(second).toEqual({ stopReason: 'end_turn' });
    expect(agent.clientRequests.slice(before).map((request) => request.method)).toEqual([
      'session/request_permission',
      'fs/read_text_file',
      'fs/write_text_file',
      'terminal/create'
    ]);
    expect(agent.stderrText()).toContain('fs/read_text_file failed');
    expect(agent.stderrText()).toContain('fs/write_text_file failed');
    expect(agent.stderrText()).toContain('terminal/create failed');
  });
});

describe('slow mode and cancellation', () => {
  it('streams chunks ~150ms apart, never finishes on its own, and stops on session/cancel', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientCapabilities: {} });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });

    /** @type {Map<object, number>} */
    const arrival = new Map();
    agent.on('message', (message) => arrival.set(message, Date.now()));

    let settled = false;
    const promptPromise = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'Please enter SLOW mode for this prompt' }]
    });
    promptPromise.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );

    // Wait until the echo chunk plus two periodic chunks have been observed.
    await agent.waitForMessage(
      () => textChunks(agent.sessionUpdates(sessionId)).length >= 3,
      { label: '3 slow agent_message_chunk updates', timeoutMs: 4000 }
    );
    expect(settled).toBe(false);

    const chunkMessages = agent
      .notifications('session/update')
      .filter(
        (message) =>
          message.params?.sessionId === sessionId &&
          message.params?.update?.sessionUpdate === 'agent_message_chunk'
      );
    // echo chunk is the first; periodic chunks follow ~150ms apart
    const gap = arrival.get(chunkMessages[2]) - arrival.get(chunkMessages[0]);
    expect(gap).toBeGreaterThanOrEqual(250);

    const thought = agent
      .sessionUpdates(sessionId)
      .find((update) => update.sessionUpdate === 'agent_thought_chunk');
    expect(thought.content.type).toBe('text');

    const echo = chunkMessages[0].params.update;
    expect(echo.content.text).toBe('mock agent 收到慢速请求：Please enter SLOW mode for this prompt');
    const periodic = chunkMessages[2].params.update;
    expect(periodic.content.text).toContain('处理中');
    expect(periodic.messageId).toBe(echo.messageId);

    agent.notify('session/cancel', { sessionId });
    const result = await promptPromise;
    expect(result).toEqual({ stopReason: 'cancelled' });

    // Nothing is emitted after the cancelled response and no client exercise ran.
    const countAfterCancel = agent.messages.length;
    const updateCountAfterCancel = agent.sessionUpdates(sessionId).length;
    await new Promise((resolve) => {
      setTimeout(resolve, 350);
    });
    expect(agent.messages.length).toBe(countAfterCancel);
    expect(agent.sessionUpdates(sessionId).length).toBe(updateCountAfterCancel);
    expect(agent.clientRequests).toEqual([]);
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('cancels quickly when session/cancel arrives right after the first chunk', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientCapabilities: {} });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });

    const started = Date.now();
    const promptPromise = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'slow immediate cancel' }]
    });
    await agent.waitForMessage(
      (message) =>
        message.method === 'session/update' &&
        message.params?.sessionId === sessionId &&
        message.params?.update?.sessionUpdate === 'agent_message_chunk'
    );
    agent.notify('session/cancel', { sessionId });
    const result = await promptPromise;
    expect(result).toEqual({ stopReason: 'cancelled' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('cancels a turn while a reverse client request is pending and ignores late responses', async () => {
    let resolvePermission;
    const permissionGate = new Promise((resolve) => {
      resolvePermission = resolve;
    });
    const agent = track(
      new AgentProcess({
        profile: 'full',
        clientHandler: createDefaultClientHandlers({
          'session/request_permission': () => permissionGate
        })
      })
    );
    await agent.initialize({ clientCapabilities: {} });
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });

    const promptPromise = agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'cancel while permission pending' }]
    });

    await agent.waitForMessage(
      (message) => message.method === 'session/request_permission',
      { label: 'session/request_permission client request' }
    );
    const pendingPermission = agent.clientRequests[0];

    agent.notify('session/cancel', { sessionId });
    expect(await promptPromise).toEqual({ stopReason: 'cancelled' });

    // The client answers the (now stale) permission request after cancellation:
    // the agent must ignore it and stay healthy.
    resolvePermission({ outcome: { outcome: 'selected', optionId: 'allow-once' } });
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    expect(pendingPermission.method).toBe('session/request_permission');
    expect(agent.clientRequests.map((request) => request.method)).toEqual([
      'session/request_permission'
    ]);

    // Session is still usable and no stray client requests were issued.
    const second = await agent.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text: 'after cancel' }]
    });
    expect(second).toEqual({ stopReason: 'end_turn' });
  });
});

describe('session/prompt non-text content blocks', () => {
  it('acknowledges image, resource and resource_link blocks alongside text', async () => {
    const { agent } = await startInitialized({ profile: 'unsupported' });
    track(agent);
    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    const result = await agent.request('session/prompt', {
      sessionId,
      prompt: [
        { type: 'text', text: '请查看附件' },
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
        {
          type: 'resource_link',
          uri: 'file:///tmp/notes.txt',
          name: 'notes.txt',
          mimeType: 'text/plain'
        },
        {
          type: 'resource',
          resource: { uri: 'file:///tmp/a.txt', mimeType: 'text/plain', text: 'abc' }
        }
      ]
    });
    expect(result).toEqual({ stopReason: 'end_turn' });
    const chunks = textChunks(agent.sessionUpdates(sessionId)).map((chunk) => chunk.content.text);
    const joined = chunks.join('');
    expect(joined).toContain('mock agent 收到消息：请查看附件');
    expect(joined).toContain(
      '（mock-agent 已接收附件：image:image/png、resource_link:notes.txt:text/plain、resource:text/plain:text）'
    );
  });
});

describe('session/prompt error handling', () => {
  it('rejects unknown sessions and closed sessions with -32002', async () => {
    const { agent } = await startInitialized({ profile: 'full', clientCapabilities: {} });
    track(agent);

    await expect(
      agent.request('session/prompt', {
        sessionId: 'does-not-exist',
        prompt: [{ type: 'text', text: 'hi' }]
      })
    ).rejects.toMatchObject({ code: -32002, data: { sessionId: 'does-not-exist' } });

    // A listed fixture that was neither loaded nor resumed is inactive.
    await expect(
      agent.request('session/prompt', {
        sessionId: 'mock-session-1',
        prompt: [{ type: 'text', text: 'hi' }]
      })
    ).rejects.toMatchObject({ code: -32002, data: { sessionId: 'mock-session-1' } });

    const { sessionId } = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    await agent.request('session/close', { sessionId });
    await expect(
      agent.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'hi' }]
      })
    ).rejects.toMatchObject({ code: -32002, data: { sessionId } });

    // Unknown session error arrives even when prompt is malformed otherwise.
    await expect(
      agent.request('session/prompt', { sessionId })
    ).rejects.toMatchObject({ code: -32602 });
  });
});
