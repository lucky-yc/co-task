import { describe, expect, it } from 'vitest';
import type { AcpNormalizedUpdate } from '@cotask/acp-host';
import {
  AGENT_COMMAND_DESCRIPTION_MAX_LENGTH,
  AGENT_COMMAND_NAME_MAX_LENGTH,
  AGENT_COMMANDS_MAX_COUNT,
  type SessionEventInput
} from '@cotask/core';
import {
  AcpEventMapper,
  normalizeAvailableCommands
} from '../../src/main/services/collaboration/acp-event-mapper';
import { PermissionBroker } from '../../src/main/services/collaboration/permission-broker';

describe('AcpEventMapper', () => {
  it('maps streaming, tool calls, plans and usage with redaction', () => {
    const mapper = new AcpEventMapper();
    const updates: AcpNormalizedUpdate[] = [
      { sessionId: 'acp1', kind: 'agent_message_chunk', raw: {}, text: '你好', messageId: 'm1', content: null },
      { sessionId: 'acp1', kind: 'agent_thought_chunk', raw: {}, text: '想想', messageId: 't1', content: null },
      {
        sessionId: 'acp1',
        kind: 'tool_call',
        raw: {},
        toolCallId: 'tc1',
        title: '读文件',
        name: 'read',
        toolKind: 'read',
        status: 'pending',
        content: null,
        locations: null,
        rawInput: { path: 'a.txt', token: 'secret-value' },
        rawOutput: null
      },
      { sessionId: 'acp1', kind: 'plan', raw: {}, entries: [{ content: '步骤一', priority: 'high', status: 'pending' }] },
      { sessionId: 'acp1', kind: 'usage_update', raw: {}, used: 10, size: 100, cost: { amount: 0.5, currency: 'USD' }, snapshot: true }
    ];
    const events = updates.flatMap((update) => mapper.mapUpdate(update));
    expect(events.map((event) => event.type)).toEqual([
      'message.delta',
      'thought.delta',
      'tool_call.upsert',
      'plan.updated',
      'usage.updated'
    ]);
    const toolEvent = events[2]!;
    expect((toolEvent.payload as { rawInput: { token: string } }).rawInput.token).toBe('[REDACTED]');
    const completed = mapper.completeTurn('end_turn', 1200);
    expect(completed.map((event) => event.type)).toEqual([
      'message.completed',
      'thought.completed',
      'tool_call.upsert',
      'turn.completed'
    ]);
    expect(completed[2]!.payload).toMatchObject({ toolCallId: 'tc1', status: 'failed' });
    expect(completed[3]!.payload).toEqual({ stopReason: 'end_turn', durationMs: 1200 });
    expect(mapper.completeTurn('end_turn', null).map((e) => e.type)).toEqual(['turn.completed']);
  });

  it('generates unique fallback IDs for chunks without messageId across turns and mapper instances', () => {
    const mapper = new AcpEventMapper();
    const firstMessage = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'agent_message_chunk',
      raw: {},
      text: '第一轮回复',
      messageId: null,
      content: null
    })[0]!;
    const firstThought = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'agent_thought_chunk',
      raw: {},
      text: '第一轮思考',
      messageId: null,
      content: null
    })[0]!;
    const firstUserChunk = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'user_message_chunk',
      raw: {},
      text: '第一轮用户',
      messageId: null,
      content: null
    })[0]!;
    const firstMessageId = (firstMessage.payload as { messageId: string }).messageId;
    const firstThoughtId = (firstThought.payload as { messageId: string }).messageId;
    const firstUserId = (firstUserChunk.payload as { messageId: string }).messageId;
    expect(firstMessageId).toMatch(/^agent-message-/);
    expect(firstThoughtId).toMatch(/^agent-thought-/);
    expect(firstUserId).toMatch(/^user-message-/);

    const firstCompleted = mapper.completeTurn('end_turn', 100);
    expect(
      firstCompleted.find(
        (event) =>
          event.type === 'message.completed' &&
          (event.payload as { messageId: string }).messageId === firstMessageId
      )
    ).toBeTruthy();
    expect(
      firstCompleted.find(
        (event) =>
          event.type === 'thought.completed' &&
          (event.payload as { messageId: string }).messageId === firstThoughtId
      )
    ).toBeTruthy();

    const secondMessage = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'agent_message_chunk',
      raw: {},
      text: '第二轮回复',
      messageId: null,
      content: null
    })[0]!;
    const secondThought = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'agent_thought_chunk',
      raw: {},
      text: '第二轮思考',
      messageId: null,
      content: null
    })[0]!;
    const secondUserChunk = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'user_message_chunk',
      raw: {},
      text: '第二轮用户',
      messageId: null,
      content: null
    })[0]!;
    const secondMessageId = (secondMessage.payload as { messageId: string }).messageId;
    const secondThoughtId = (secondThought.payload as { messageId: string }).messageId;
    const secondUserId = (secondUserChunk.payload as { messageId: string }).messageId;
    expect(secondMessageId).not.toBe(firstMessageId);
    expect(secondThoughtId).not.toBe(firstThoughtId);
    expect(secondUserId).not.toBe(firstUserId);
    expect(secondMessageId).not.toBe('agent-message');
    expect(secondThoughtId).not.toBe('agent-thought');

    const otherMapper = new AcpEventMapper();
    const otherMessage = otherMapper.mapUpdate({
      sessionId: 'acp2',
      kind: 'agent_message_chunk',
      raw: {},
      text: '另一会话',
      messageId: null,
      content: null
    })[0]!;
    expect((otherMessage.payload as { messageId: string }).messageId).not.toBe(secondMessageId);
    expect((mapper.userMessage('甲').payload as { messageId: string }).messageId).not.toBe(
      (mapper.userMessage('乙').payload as { messageId: string }).messageId
    );
  });

  it('splits fallback thought and message segments on channel changes and tool calls', () => {
    const mapper = new AcpEventMapper('acp_replay');
    const firstThought = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'agent_thought_chunk',
      raw: {},
      text: '调用前思考',
      messageId: null,
      content: null
    })[0]!;
    const firstThoughtId = (firstThought.payload as { messageId: string }).messageId;
    mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'tool_call',
      raw: {},
      toolCallId: 'tc1',
      title: '读文件',
      name: 'read',
      toolKind: 'read',
      status: 'pending',
      content: null,
      locations: null,
      rawInput: null,
      rawOutput: null
    });
    const secondThought = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'agent_thought_chunk',
      raw: {},
      text: '调用后思考',
      messageId: null,
      content: null
    })[0]!;
    const secondThoughtId = (secondThought.payload as { messageId: string }).messageId;
    const answer = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'agent_message_chunk',
      raw: {},
      text: '工具结果回复',
      messageId: null,
      content: null
    })[0]!;
    const answerId = (answer.payload as { messageId: string }).messageId;
    const moreThought = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'agent_thought_chunk',
      raw: {},
      text: '再思考',
      messageId: null,
      content: null
    })[0]!;
    const moreThoughtId = (moreThought.payload as { messageId: string }).messageId;

    expect(secondThoughtId).not.toBe(firstThoughtId);
    expect(moreThoughtId).not.toBe(secondThoughtId);
    expect(answerId).toMatch(/^agent-message-/);

    const completed = mapper.completeTurn('end_turn', 100);
    expect(
      completed.filter(
        (event) => event.type === 'thought.completed' && (event.payload as { messageId: string }).messageId === firstThoughtId
      )
    ).toHaveLength(1);
    expect(
      completed.filter(
        (event) => event.type === 'thought.completed' && (event.payload as { messageId: string }).messageId === secondThoughtId
      )
    ).toHaveLength(1);
    expect(
      completed.filter(
        (event) => event.type === 'thought.completed' && (event.payload as { messageId: string }).messageId === moreThoughtId
      )
    ).toHaveLength(1);
  });

  it('maps session_info_update and preserves unknown updates with their raw payload', () => {
    const mapper = new AcpEventMapper('acp_replay');
    expect(
      mapper.mapUpdate({
        sessionId: 'acp1',
        kind: 'unknown',
        sessionUpdate: 'session_info_update',
        raw: {
          sessionUpdate: 'session_info_update',
          title: '新标题',
          updatedAt: '2026-12-20T08:00:00.000Z'
        },
        draft: false
      })
    ).toEqual([
      {
        origin: 'acp_replay',
        type: 'session.info_updated',
        payload: { title: '新标题', updatedAt: '2026-12-20T08:00:00.000Z' }
      }
    ]);
    expect(
      mapper.mapUpdate({
        sessionId: 'acp1',
        kind: 'unknown',
        sessionUpdate: 'future_x',
        raw: { sessionUpdate: 'future_x', nested: { k: 1 } },
        draft: false
      })
    ).toEqual([
      {
        origin: 'acp_replay',
        type: 'session.unknown_update',
        payload: { sessionUpdate: 'future_x', raw: { sessionUpdate: 'future_x', nested: { k: 1 } } }
      }
    ]);
    expect(
      mapper.mapUpdate({
        sessionId: 'acp1',
        kind: 'unknown',
        sessionUpdate: 'session_info_update',
        raw: { sessionUpdate: 'session_info_update' },
        draft: false
      })
    ).toEqual([]);
    expect(
      mapper.mapUpdate({
        sessionId: 'acp1',
        kind: 'unknown',
        sessionUpdate: null,
        raw: 'not-json-object',
        draft: false
      })
    ).toEqual([
      {
        origin: 'acp_replay',
        type: 'session.unknown_update',
        payload: { sessionUpdate: null, raw: 'not-json-object' }
      }
    ]);
  });

  it('normalizes available_commands_update into session.commands_updated events', () => {
    const mapper = new AcpEventMapper('acp_live');
    const events = mapper.mapUpdate({
      sessionId: 'acp1',
      kind: 'available_commands_update',
      raw: {},
      availableCommands: [
        { name: '/Goal', description: '  设定目标  ', input: { hint: '目标描述' } },
        { name: 'goal', description: '重复项应被忽略' },
        { name: 'review', description: '' },
        { name: '   ' },
        { command: 'quest', inputHint: '步骤' }
      ]
    });
    expect(events).toEqual([
      {
        origin: 'acp_live',
        type: 'session.commands_updated',
        payload: {
          commands: [
            { name: 'Goal', description: '设定目标', inputHint: '目标描述' },
            { name: 'review', description: null, inputHint: null },
            { name: 'quest', description: null, inputHint: '步骤' }
          ]
        }
      }
    ]);

    expect(normalizeAvailableCommands('not-an-array')).toEqual([]);
    expect(
      normalizeAvailableCommands([null, 42, { description: '缺少名称' }, { name: '/  ' }])
    ).toEqual([]);
    const many = Array.from({ length: AGENT_COMMANDS_MAX_COUNT + 10 }, (_, index) => ({
      name: `cmd-${index}`
    }));
    expect(normalizeAvailableCommands(many)).toHaveLength(AGENT_COMMANDS_MAX_COUNT);
    expect(
      normalizeAvailableCommands([
        { name: 'x'.repeat(200), description: 'd'.repeat(4000), input: { hint: 'h'.repeat(500) } }
      ])[0]
    ).toMatchObject({
      name: 'x'.repeat(AGENT_COMMAND_NAME_MAX_LENGTH),
      description: 'd'.repeat(AGENT_COMMAND_DESCRIPTION_MAX_LENGTH),
      inputHint: 'h'.repeat(500)
    });
  });

  it('attributes agent-origin events without attributing user messages', () => {
    const mapper = new AcpEventMapper('acp_live', {
      agentId: 'external:workbuddy',
      agentName: 'WorkBuddy'
    });
    const updates: AcpNormalizedUpdate[] = [
      { sessionId: 'acp1', kind: 'agent_message_chunk', raw: {}, text: '回答', messageId: 'm1', content: null },
      { sessionId: 'acp1', kind: 'agent_thought_chunk', raw: {}, text: '思考', messageId: 't1', content: null },
      { sessionId: 'acp1', kind: 'user_message_chunk', raw: {}, text: '用户回显', messageId: 'u1', content: null },
      {
        sessionId: 'acp1',
        kind: 'tool_call',
        raw: {},
        toolCallId: 'tc1',
        title: '读文件',
        name: 'read',
        toolKind: 'read',
        status: 'in_progress',
        content: null,
        locations: null,
        rawInput: null,
        rawOutput: null
      },
      { sessionId: 'acp1', kind: 'plan', raw: {}, entries: [{ content: '步骤', priority: 'high', status: 'pending' }] },
      { sessionId: 'acp1', kind: 'available_commands_update', raw: {}, availableCommands: [{ name: 'review' }] },
      { sessionId: 'acp1', kind: 'usage_update', raw: {}, used: 1, size: 2, cost: null, snapshot: true }
    ];
    const mapped = updates.flatMap((update) => mapper.mapUpdate(update));
    const attributed = { agentId: 'external:workbuddy', agentName: 'WorkBuddy' };
    expect(mapped.map((event) => event.type)).toEqual([
      'message.delta',
      'thought.delta',
      'message.delta',
      'tool_call.upsert',
      'plan.updated',
      'session.commands_updated',
      'usage.updated'
    ]);
    for (const event of mapped) {
      const payload = event.payload as Record<string, unknown>;
      if (payload['role'] === 'user') {
        expect(payload['agentId']).toBeUndefined();
        expect(payload['agentName']).toBeUndefined();
      } else {
        expect(payload).toMatchObject(attributed);
      }
    }
    const completed = mapper.completeTurn('end_turn', 10, { turnId: 'turn-1' });
    for (const event of completed) {
      expect(event.payload).toMatchObject(attributed);
    }
    const userMessage = mapper.userMessage('原始用户输入');
    expect(userMessage.payload).not.toMatchObject(attributed);
  });
});

describe('PermissionBroker', () => {
  function setup() {
    const events: SessionEventInput[] = [];
    const broker = new PermissionBroker({ emit: (input) => events.push(input), timeoutMs: 0 });
    return { broker, events };
  }

  it('emits requested/resolved events and resolves allow decisions', async () => {
    const { broker, events } = setup();
    const pending = broker.request({
      sessionId: 's1',
      tool: 'write',
      title: '写入 a.txt',
      description: '写文件',
      risk: 'write',
      target: 'a.txt',
      scopeKey: 'write:workspace',
      scopeNote: '仅本次会话'
    });
    expect(events[0]!.type).toBe('permission.requested');
    expect(events[0]!.payload).toMatchObject({ title: '写入 a.txt', risk: 'write', target: 'a.txt' });
    const requestId = (events[0]!.payload as { requestId: string }).requestId;
    expect(broker.respond('other-session', requestId, 'allow_once')).toBe(false);
    expect(broker.respond('s1', requestId, 'allow_session')).toBe(true);
    await expect(pending).resolves.toEqual({ decision: 'allow_session', autoAllowed: false });
    expect(broker.hasGrant('s1', 'write:workspace')).toBe(true);
    expect(broker.hasGrant('s2', 'write:workspace')).toBe(false);
    expect(events[1]!.type).toBe('permission.resolved');
    expect(events[1]!.payload).toMatchObject({ requestId, decision: 'allow_session' });
  });

  it('cancels pending prompts per session', async () => {
    const { broker, events } = setup();
    const first = broker.request({
      sessionId: 's1',
      tool: 'write',
      title: 'a',
      description: 'a',
      risk: 'write',
      target: 'a',
      scopeKey: 'write:workspace',
      scopeNote: null
    });
    const second = broker.request({
      sessionId: 's2',
      tool: 'write',
      title: 'b',
      description: 'b',
      risk: 'write',
      target: 'b',
      scopeKey: 'write:workspace',
      scopeNote: null
    });
    broker.cancelSession('s1');
    await expect(first).resolves.toEqual({ decision: 'cancelled', autoAllowed: false });
    expect(broker.pendingCount()).toBe(1);
    broker.cancelAll();
    await expect(second).resolves.toEqual({ decision: 'cancelled', autoAllowed: false });
    expect(broker.pendingCount()).toBe(0);
    expect(events.filter((event) => event.type === 'permission.resolved')).toHaveLength(2);
    broker.clearSession('s1');
    expect(broker.hasGrant('s1', 'write:workspace')).toBe(false);
  });
});
