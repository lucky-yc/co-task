import { describe, expect, it } from 'vitest';
import type { AcpNormalizedUpdate } from '@cotast/acp-host';
import { AcpEventMapper } from '../../src/main/services/collaboration/acp-event-mapper';
import { PermissionBroker } from '../../src/main/services/collaboration/permission-broker';
import type { SessionEventInput } from '@cotast/core';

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
    expect(completed.map((event) => event.type)).toEqual(['message.completed', 'thought.completed', 'turn.completed']);
    expect(completed[2]!.payload).toEqual({ stopReason: 'end_turn', durationMs: 1200 });
    expect(mapper.completeTurn('end_turn', null).map((e) => e.type)).toEqual(['turn.completed']);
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
