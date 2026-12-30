import { describe, expect, it } from 'vitest';
import {
  SESSION_EVENT_SCHEMA_VERSION,
  type SessionEventEnvelope
} from '@cotask/core';
import {
  CURRENT_REQUEST_HEADER,
  buildEditResendContextPreamble,
  buildSharedContextPreamble,
  buildSharedSessionPrompt,
  currentRequestBody,
  extractSharedContextMessages
} from '../../src/main/services/collaboration/shared-context';

function event(
  seq: number,
  type: string,
  payload: unknown,
  origin: SessionEventEnvelope['origin'] = 'acp_live'
): SessionEventEnvelope {
  return {
    sessionId: 'sess-1',
    seq,
    eventId: `evt-${seq}`,
    origin,
    type,
    payload,
    schemaVersion: SESSION_EVENT_SCHEMA_VERSION,
    createdAt: new Date(Date.UTC(2026, 11, 30, 1, 0, seq)).toISOString()
  };
}

describe('extractSharedContextMessages', () => {
  it('merges deltas with completed text and preserves attribution', () => {
    const messages = extractSharedContextMessages([
      event(1, 'message.completed', {
        role: 'user',
        messageId: 'u1',
        text: '请整理需求'
      }),
      event(2, 'message.delta', {
        role: 'agent',
        messageId: 'm1',
        delta: '第一段',
        agentId: 'external:workbuddy',
        agentName: 'WorkBuddy'
      }),
      event(3, 'message.delta', {
        role: 'agent',
        messageId: 'm1',
        delta: '第二段',
        agentId: 'external:workbuddy',
        agentName: 'WorkBuddy'
      }),
      event(4, 'message.completed', {
        role: 'agent',
        messageId: 'm1',
        text: '最终结果',
        agentId: 'external:workbuddy',
        agentName: 'WorkBuddy'
      })
    ]);
    expect(messages).toEqual([
      {
        role: 'user',
        messageId: 'u1',
        text: '请整理需求',
        agentId: null,
        agentName: null
      },
      {
        role: 'agent',
        messageId: 'm1',
        text: '最终结果',
        agentId: 'external:workbuddy',
        agentName: 'WorkBuddy'
      }
    ]);
  });

  it('keeps identical message ids from different agents and users separate', () => {
    const messages = extractSharedContextMessages([
      event(1, 'message.delta', { role: 'user', messageId: 'shared', delta: '用户内容' }),
      event(2, 'message.delta', {
        role: 'agent',
        messageId: 'shared',
        delta: 'Qoder 内容',
        agentId: 'external:qoder-cn',
        agentName: 'Qoder CN'
      }),
      event(3, 'message.delta', {
        role: 'agent',
        messageId: 'shared',
        delta: '豆包内容',
        agentId: 'external:doubao',
        agentName: '豆包'
      })
    ]);
    expect(messages.map((message) => [message.role, message.agentId, message.text])).toEqual([
      ['user', null, '用户内容'],
      ['agent', 'external:qoder-cn', 'Qoder 内容'],
      ['agent', 'external:doubao', '豆包内容']
    ]);
  });

  it('orders mixed events by sequence and drops empty messages', () => {
    const messages = extractSharedContextMessages([
      event(5, 'message.delta', { role: 'agent', messageId: 'b', delta: '后' }),
      event(1, 'message.delta', { role: 'agent', messageId: 'a', delta: '先' }),
      event(2, 'message.completed', { role: 'agent', messageId: 'empty', text: '   ' })
    ]);
    expect(messages.map((message) => message.text)).toEqual(['先', '后']);
  });
});

describe('buildSharedSessionPrompt', () => {
  const baseInput = {
    sessionTitle: '需求评审',
    taskTitle: '整理会议纪要',
    viewer: { id: 'external:qoder-cn', name: 'Qoder CN' },
    collaborators: [
      { id: 'external:qoder-cn', name: 'Qoder CN' },
      { id: 'external:workbuddy', name: 'WorkBuddy' },
      { id: 'external:doubao', name: '豆包' }
    ]
  };

  it('builds a deterministic preamble with titles, collaborators and transcript', () => {
    const events = [
      event(1, 'message.completed', {
        role: 'user',
        messageId: 'u1',
        text: '请 WorkBuddy 整理需求，豆包检查风险'
      }),
      event(2, 'message.delta', {
        role: 'agent',
        messageId: 'm1',
        delta: '已整理完成',
        agentId: 'external:workbuddy',
        agentName: 'WorkBuddy'
      })
    ];
    const preamble = buildSharedContextPreamble({ ...baseInput, events });
    expect(preamble).toContain('【CoTask 共享会话上下文】');
    expect(preamble).toContain('会话：需求评审');
    expect(preamble).toContain('任务：整理会议纪要');
    expect(preamble).toContain('当前执行者：@Qoder CN');
    expect(preamble).toContain('协作智能体：@WorkBuddy、@豆包');
    expect(preamble).not.toContain('协作智能体：@Qoder CN');
    expect(preamble).toContain('--- 共享记录开始 ---\n用户：请 WorkBuddy 整理需求，豆包检查风险\n@WorkBuddy：已整理完成\n--- 共享记录结束 ---');
    expect(buildSharedContextPreamble({ ...baseInput, events })).toBe(preamble);
  });

  it('renders an empty transcript marker and no-collaborator hint', () => {
    const preamble = buildSharedContextPreamble({
      viewer: { id: 'external:qoder-cn', name: 'Qoder CN' },
      collaborators: [{ id: 'external:qoder-cn', name: 'Qoder CN' }],
      events: []
    });
    expect(preamble).toContain('协作智能体：暂无可委派的其他智能体。');
    expect(preamble).toContain('--- 共享记录开始 ---\n（暂无历史记录）\n--- 共享记录结束 ---');
    expect(preamble).not.toContain('会话：');
    expect(preamble).not.toContain('任务：');
  });

  it('redacts secrets and truncates long transcripts', () => {
    const events = [
      event(1, 'message.completed', {
        role: 'user',
        messageId: 'u1',
        text: `older message ${'x'.repeat(200)}`
      }),
      event(2, 'message.completed', {
        role: 'agent',
        messageId: 'a1',
        text: 'api_key=sk-secret123 Authorization: Bearer abc.def',
        agentId: 'external:workbuddy',
        agentName: 'WorkBuddy'
      }),
      event(3, 'message.completed', {
        role: 'agent',
        messageId: 'a2',
        text: `newest ${'y'.repeat(80)}`,
        agentId: 'external:doubao',
        agentName: '豆包'
      })
    ];
    const preamble = buildSharedContextPreamble({
      ...baseInput,
      events,
      maxMessages: 2,
      maxMessageChars: 60,
      maxChars: 200
    });
    expect(preamble).not.toContain('sk-secret123');
    expect(preamble).not.toContain('abc.def');
    expect(preamble).toContain('api_key=[REDACTED]');
    expect(preamble).toContain('Bearer [REDACTED]');
    expect(preamble).not.toContain('older message');
    expect(preamble).toContain('@豆包：newest ');
    expect(preamble).toContain('…');
  });

  it('appends the current request after the shared context and extracts it back', () => {
    const body = '请补充测试方案\n包含回归用例';
    const prompt = buildSharedSessionPrompt({
      ...baseInput,
      events: [event(1, 'message.completed', { role: 'user', messageId: 'u1', text: '历史' })],
      body
    });
    expect(prompt).toBe(`${buildSharedContextPreamble({ ...baseInput, events: [event(1, 'message.completed', { role: 'user', messageId: 'u1', text: '历史' })] })}\n\n${CURRENT_REQUEST_HEADER}\n${body}`);
    expect(currentRequestBody(prompt)).toBe(body);
    expect(currentRequestBody('没有标记的请求')).toBe('没有标记的请求');
  });

  it('extracts content after the last sentinel when the body repeats the header', () => {
    const body = '说明：\n【当前请求】\n示例正文';
    const prompt = buildSharedSessionPrompt({ ...baseInput, events: [], body });
    expect(currentRequestBody(prompt)).toBe('示例正文');
  });
});

describe('buildEditResendContextPreamble', () => {
  it('includes the prior dialogue and ends with the request marker', () => {
    const preamble = buildEditResendContextPreamble({
      sessionTitle: '测试会话',
      events: [
        event(1, 'message.completed', { role: 'user', messageId: 'u1', text: '第一问' }),
        event(2, 'message.completed', { role: 'agent', messageId: 'a1', text: '第一答' })
      ],
      requestText: '编辑后的第二问'
    });
    expect(preamble).toContain('# CoTask 会话上下文');
    expect(preamble).toContain('会话：测试会话');
    expect(preamble).toContain('[用户] 第一问');
    expect(preamble).toContain('[助手] 第一答');
    expect(preamble.endsWith(`${CURRENT_REQUEST_HEADER}\n`)).toBe(true);
    expect(preamble).not.toContain('编辑后的第二问');
  });

  it('ignores events discarded by session.rewound markers', () => {
    const preamble = buildEditResendContextPreamble({
      events: [
        event(1, 'message.completed', { role: 'user', messageId: 'u1', text: '第一问' }),
        event(2, 'message.completed', { role: 'agent', messageId: 'a1', text: '第一答' }),
        event(3, 'message.completed', { role: 'user', messageId: 'u2', text: '旧问题' }),
        event(4, 'message.completed', { role: 'agent', messageId: 'a2', text: '旧回答' }),
        event(5, 'session.rewound', { fromSeq: 3 }),
        event(6, 'message.completed', { role: 'user', messageId: 'u3', text: '新问题' }),
        event(7, 'message.completed', { role: 'agent', messageId: 'a3', text: '新回答' })
      ],
      requestText: '再编辑'
    });
    expect(preamble).toContain('第一问');
    expect(preamble).toContain('新问题');
    expect(preamble).not.toContain('旧问题');
    expect(preamble).not.toContain('旧回答');
  });
});
