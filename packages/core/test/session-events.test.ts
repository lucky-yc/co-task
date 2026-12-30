import { describe, expect, it } from 'vitest';
import {
  AppError,
  permissionRequestProjectionId,
  parseSessionEventInput,
  reduceSessionEvents,
  SESSION_EVENT_SCHEMA_VERSION,
  transcriptItemId,
  type SessionEventEnvelope,
  type SessionEventInput
} from '../src/index.js';

const SESSION = 'session-1';
const BASE_TIME = '2026-12-25T05:00:00.000Z';

function envelopes(inputs: ReadonlyArray<SessionEventInput & { sessionId?: string }>): SessionEventEnvelope[] {
  return inputs.map((input, index) => ({
    sessionId: input.sessionId ?? SESSION,
    seq: index + 1,
    eventId: `event-${String(index + 1).padStart(3, '0')}`,
    origin: input.origin,
    type: input.type,
    payload: input.payload,
    schemaVersion: SESSION_EVENT_SCHEMA_VERSION,
    createdAt: input.createdAt ?? new Date(Date.parse(BASE_TIME) + index * 1000).toISOString()
  }));
}

function event(
  seq: number,
  type: string,
  payload: unknown,
  overrides: Partial<SessionEventEnvelope> = {}
): SessionEventEnvelope {
  return {
    sessionId: SESSION,
    seq,
    eventId: `evt-${String(seq).padStart(3, '0')}`,
    origin: 'acp_live',
    type,
    payload,
    schemaVersion: SESSION_EVENT_SCHEMA_VERSION,
    createdAt: new Date(Date.parse(BASE_TIME) + seq * 1000).toISOString(),
    ...overrides
  };
}

describe('core: session event reduction', () => {
  it('reduces streaming deltas, completions, thoughts, tool calls and plans into transcript items', () => {
    const events = envelopes([
      { origin: 'acp_live', type: 'message.delta', payload: { role: 'user', messageId: 'u1', delta: '帮我' } },
      { origin: 'acp_live', type: 'message.delta', payload: { role: 'user', messageId: 'u1', delta: '汇总周报' } },
      { origin: 'acp_live', type: 'message.completed', payload: { role: 'user', messageId: 'u1' } },
      { origin: 'acp_live', type: 'message.delta', payload: { role: 'agent', messageId: 'a1', delta: '好的，' } },
      { origin: 'acp_live', type: 'message.delta', payload: { role: 'agent', messageId: 'a1', delta: '正在处理' } },
      {
        origin: 'acp_live',
        type: 'message.completed',
        payload: { role: 'agent', messageId: 'a1', stopReason: 'end_turn' }
      },
      { origin: 'acp_live', type: 'thought.delta', payload: { messageId: 't1', delta: '先看' } },
      { origin: 'acp_live', type: 'thought.delta', payload: { messageId: 't1', delta: '数据' } },
      { origin: 'acp_live', type: 'thought.completed', payload: { messageId: 't1' } },
      {
        origin: 'acp_live',
        type: 'tool_call.upsert',
        payload: { toolCallId: 'tc1', title: '读取文件', status: 'pending', name: 'read' }
      },
      {
        origin: 'acp_live',
        type: 'tool_call.upsert',
        payload: { toolCallId: 'tc1', status: 'completed', rawOutput: { lines: 42 } }
      },
      {
        origin: 'acp_live',
        type: 'plan.updated',
        payload: {
          entries: [
            { content: '收集数据', status: 'completed', priority: 'high' },
            { content: '生成周报', status: 'in_progress' }
          ]
        }
      }
    ]);

    const state = reduceSessionEvents(SESSION, events);
    expect(state.skippedEvents).toBe(0);
    expect(state.transcriptItems).toHaveLength(5);

    const byId = new Map(state.transcriptItems.map((item) => [item.id, item]));
    const user = byId.get(transcriptItemId(SESSION, 'user_message', 'u1'));
    expect(user).toMatchObject({
      kind: 'user_message',
      refId: 'u1',
      text: '帮我汇总周报',
      seq: 3,
      createdAt: events[0]?.createdAt,
      updatedAt: events[2]?.createdAt
    });
    const agent = byId.get(transcriptItemId(SESSION, 'agent_message', 'a1'));
    expect(agent).toMatchObject({ text: '好的，正在处理', data: { stopReason: 'end_turn' } });
    const thought = byId.get(transcriptItemId(SESSION, 'thought', 't1'));
    expect(thought?.text).toBe('先看数据');
    const toolCall = byId.get(transcriptItemId(SESSION, 'tool_call', 'tc1'));
    expect(toolCall).toMatchObject({
      text: '读取文件',
      seq: 11,
      data: { title: '读取文件', status: 'completed', name: 'read', rawOutput: { lines: 42 } }
    });
    const plan = byId.get(transcriptItemId(SESSION, 'plan', 'plan'));
    expect(plan?.text).toBe('收集数据\n生成周报');
    expect(plan?.data['entries']).toEqual([
      { content: '收集数据', status: 'completed', priority: 'high' },
      { content: '生成周报', status: 'in_progress' }
    ]);
  });

  it('supports completed text replacement and permission request resolution', () => {
    const events = envelopes([
      { origin: 'acp_live', type: 'message.delta', payload: { role: 'agent', messageId: 'a2', delta: '部分' } },
      {
        origin: 'acp_live',
        type: 'message.completed',
        payload: { role: 'agent', messageId: 'a2', text: '最终完整文本' }
      },
      {
        origin: 'acp_live',
        type: 'permission.requested',
        payload: {
          requestId: 'perm-1',
          title: '写入 weekly.md',
          toolCallId: 'tc-write',
          options: [
            { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
            { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }
          ],
          rawInput: { path: 'weekly.md' }
        }
      },
      {
        origin: 'acp_live',
        type: 'permission.resolved',
        payload: { requestId: 'perm-1', decision: 'allowed_once', resolvedAt: '2026-12-25T05:10:00.000Z' }
      }
    ]);

    const state = reduceSessionEvents(SESSION, events);
    expect(state.transcriptItems[0]?.text).toBe('最终完整文本');
    expect(state.permissionRequests).toEqual([
      {
        id: permissionRequestProjectionId(SESSION, 'perm-1'),
        sessionId: SESSION,
        requestId: 'perm-1',
        title: '写入 weekly.md',
        toolCallId: 'tc-write',
        status: 'allowed_once',
        options: [
          { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
          { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }
        ],
        rawInput: { path: 'weekly.md' },
        requestedSeq: 3,
        resolvedSeq: 4,
        requestedAt: events[2]?.createdAt,
        resolvedAt: '2026-12-25T05:10:00.000Z'
      }
    ]);
  });

  it('treats usage updates as snapshots (not additive) and keeps turn metadata and session info', () => {
    const events = envelopes([
      { origin: 'acp_live', type: 'usage.updated', payload: { used: 1200, size: 200000 } },
      {
        origin: 'acp_live',
        type: 'usage.updated',
        payload: { used: 1800, size: 200000, cost: { amount: 0.12, currency: 'USD' }, model: 'agent-x' }
      },
      {
        origin: 'acp_live',
        type: 'turn.completed',
        payload: { turnId: 'turn-1', stopReason: 'end_turn', durationMs: 4200 }
      },
      {
        origin: 'acp_replay',
        type: 'session.info_updated',
        payload: { title: 'Q4 周报汇总', updatedAt: '2026-12-25T04:00:00.000Z' }
      }
    ]);

    const state = reduceSessionEvents(SESSION, events);
    expect(state.sessionUsage).toMatchObject({
      sessionId: SESSION,
      contextUsed: 1800,
      contextSize: 200000,
      costAmount: 0.12,
      costCurrency: 'USD',
      model: 'agent-x',
      lastTurn: { turnId: 'turn-1', stopReason: 'end_turn', durationMs: 4200 },
      updatedSeq: 3
    });
    expect(state.sessionInfo).toEqual({
      sessionId: SESSION,
      title: 'Q4 周报汇总',
      updatedAt: '2026-12-25T04:00:00.000Z',
      seq: 4
    });
  });

  it('projects unsupported updates with their raw payload and tag', () => {
    const events = envelopes([
      {
        origin: 'acp_replay',
        type: 'session.unknown_update',
        payload: { sessionUpdate: 'future_x', raw: { sessionUpdate: 'future_x', nested: [1, 2] } }
      },
      {
        origin: 'acp_replay',
        type: 'session.unknown_update',
        payload: { sessionUpdate: null, raw: { weird: true } }
      }
    ]);
    const state = reduceSessionEvents(SESSION, events);
    expect(state.transcriptItems).toHaveLength(2);
    expect(state.transcriptItems[0]).toMatchObject({
      kind: 'unsupported_update',
      text: '不支持的更新类型',
      data: {
        sessionUpdate: 'future_x',
        rawPayload: { sessionUpdate: 'future_x', nested: [1, 2] }
      }
    });
    expect(state.transcriptItems[1]).toMatchObject({
      kind: 'unsupported_update',
      text: '不支持的更新类型',
      data: { sessionUpdate: null, rawPayload: { weird: true } }
    });
  });

  it('sorts by seq, ignores other sessions and skips unknown or malformed events', () => {
    const events: SessionEventEnvelope[] = [
      event(5, 'message.delta', { role: 'agent', messageId: 'a1', delta: ' world' }),
      event(2, 'message.delta', { role: 'agent', messageId: 'a1', delta: 'hello' }),
      event(9, 'future.event', { anything: true }),
      event(10, 'plan.updated', { entries: 'not-an-array' }),
      event(11, 'message.delta', { role: 'agent', messageId: 'a1', delta: '!' }, { sessionId: 'other-session' })
    ];
    const state = reduceSessionEvents(SESSION, events);
    expect(state.skippedEvents).toBe(2);
    expect(state.transcriptItems).toHaveLength(1);
    expect(state.transcriptItems[0]).toMatchObject({ text: 'hello world', seq: 5 });
    expect(reduceSessionEvents(SESSION, []).transcriptItems).toEqual([]);
  });

  it('is stable across JSON serialization round-trips (SQLite JSON columns)', () => {
    const events = envelopes([
      { origin: 'acp_live', type: 'message.delta', payload: { role: 'user', messageId: 'u1', delta: 'hi' } },
      {
        origin: 'acp_live',
        type: 'tool_call.upsert',
        payload: { toolCallId: 'tc1', title: 'run', rawInput: { cmd: 'ls', nested: [1, 2, { ok: true }] } }
      },
      {
        origin: 'acp_live',
        type: 'permission.requested',
        payload: { requestId: 'p1', title: '执行命令', options: [{ optionId: 'allow', name: '允许' }] }
      },
      { origin: 'acp_live', type: 'usage.updated', payload: { used: 10, size: 100 } },
      { origin: 'acp_live', type: 'session.closed', payload: { reason: 'done' } },
      { origin: 'acp_live', type: 'session.resumed', payload: {} }
    ]);
    const first = reduceSessionEvents(SESSION, events);
    const roundTripped = JSON.parse(JSON.stringify(events)) as SessionEventEnvelope[];
    const second = reduceSessionEvents(SESSION, roundTripped);
    expect(second).toEqual(first);
  });

  it('namespaces attributed transcript items per agent and keeps delegation events out of the transcript', () => {
    const events = envelopes([
      {
        origin: 'acp_live',
        type: 'message.delta',
        payload: {
          role: 'agent',
          messageId: 'm1',
          delta: 'Qoder 回复',
          agentId: 'external:qoder-cn',
          agentName: 'Qoder CN'
        }
      },
      {
        origin: 'acp_live',
        type: 'message.delta',
        payload: {
          role: 'agent',
          messageId: 'm1',
          delta: 'WorkBuddy 回复',
          agentId: 'external:workbuddy',
          agentName: 'WorkBuddy'
        }
      },
      {
        origin: 'acp_live',
        type: 'thought.delta',
        payload: {
          messageId: 't1',
          delta: '思考',
          agentId: 'external:workbuddy',
          agentName: 'WorkBuddy'
        }
      },
      {
        origin: 'acp_live',
        type: 'tool_call.upsert',
        payload: {
          toolCallId: 'tc1',
          title: '读取文件',
          status: 'completed',
          agentId: 'external:workbuddy',
          agentName: 'WorkBuddy'
        }
      },
      {
        origin: 'acp_live',
        type: 'plan.updated',
        payload: {
          entries: [{ content: '整理', status: 'completed' }],
          agentId: 'external:workbuddy',
          agentName: 'WorkBuddy'
        }
      },
      {
        origin: 'acp_live',
        type: 'delegation.requested',
        payload: {
          delegationId: 'dg-1',
          fromAgentId: 'external:qoder-cn',
          fromAgentName: 'Qoder CN',
          toAgentId: 'external:workbuddy',
          toAgentName: 'WorkBuddy',
          task: '整理需求'
        }
      },
      {
        origin: 'acp_live',
        type: 'delegation.completed',
        payload: {
          delegationId: 'dg-1',
          fromAgentId: 'external:qoder-cn',
          fromAgentName: 'Qoder CN',
          toAgentId: 'external:workbuddy',
          toAgentName: 'WorkBuddy',
          status: 'completed',
          summary: '完成'
        }
      }
    ]);

    const state = reduceSessionEvents(SESSION, events);
    expect(state.skippedEvents).toBe(0);
    expect(state.transcriptItems.map((item) => item.refId).sort()).toEqual(
      [
        'external:qoder-cn:m1',
        'external:workbuddy:m1',
        'external:workbuddy:t1',
        'external:workbuddy:tc1',
        'external:workbuddy:plan'
      ].sort()
    );
    const byId = new Map(state.transcriptItems.map((item) => [item.id, item]));
    expect(byId.get(transcriptItemId(SESSION, 'agent_message', 'external:qoder-cn:m1'))).toMatchObject({
      text: 'Qoder 回复',
      data: { agentId: 'external:qoder-cn', agentName: 'Qoder CN' }
    });
    expect(byId.get(transcriptItemId(SESSION, 'agent_message', 'external:workbuddy:m1'))).toMatchObject({
      text: 'WorkBuddy 回复',
      data: { agentId: 'external:workbuddy', agentName: 'WorkBuddy' }
    });
    expect(
      byId.get(transcriptItemId(SESSION, 'tool_call', 'external:workbuddy:tc1'))?.data
    ).toMatchObject({ agentId: 'external:workbuddy', agentName: 'WorkBuddy' });
    expect(
      byId.get(transcriptItemId(SESSION, 'plan', 'external:workbuddy:plan'))?.data
    ).toMatchObject({ agentId: 'external:workbuddy', agentName: 'WorkBuddy' });
  });

  it('validates delegation event payloads strictly', () => {
    expect(
      parseSessionEventInput({
        origin: 'acp_live',
        type: 'delegation.requested',
        payload: {
          delegationId: 'dg-1',
          fromAgentId: 'external:qoder-cn',
          fromAgentName: 'Qoder CN',
          toAgentId: 'external:workbuddy',
          toAgentName: 'WorkBuddy',
          task: '整理需求'
        }
      }).type
    ).toBe('delegation.requested');
    expect(
      parseSessionEventInput({
        origin: 'acp_live',
        type: 'delegation.completed',
        payload: { delegationId: 'dg-1', status: 'failed', summary: null }
      }).type
    ).toBe('delegation.completed');
    expect(() =>
      parseSessionEventInput({
        origin: 'acp_live',
        type: 'delegation.completed',
        payload: { delegationId: 'dg-1', status: 'unknown' }
      })
    ).toThrowError(AppError);
    expect(() =>
      parseSessionEventInput({
        origin: 'acp_live',
        type: 'delegation.requested',
        payload: {
          delegationId: 'dg-1',
          fromAgentId: 'external:qoder-cn',
          fromAgentName: 'Qoder CN',
          toAgentId: 'external:workbuddy',
          toAgentName: 'WorkBuddy',
          task: ''
        }
      })
    ).toThrowError(AppError);
  });

  it('validates append input payloads and surfaces validation errors', () => {
    const valid = parseSessionEventInput({
      origin: 'local',
      type: 'message.delta',
      payload: { role: 'user', messageId: 'u1', delta: 'ok' }
    });
    expect(valid.type).toBe('message.delta');

    expect(() =>
      parseSessionEventInput({ origin: 'local', type: 'message.delta', payload: { role: 'user' } })
    ).toThrowError(AppError);
    try {
      parseSessionEventInput({ origin: 'nope', type: 'message.delta', payload: {} });
      throw new Error('expected parseSessionEventInput to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe('VALIDATION_FAILED');
    }
  });
});
