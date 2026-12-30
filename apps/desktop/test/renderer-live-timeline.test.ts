import { describe, expect, it } from 'vitest';
import { SESSION_EVENT_SCHEMA_VERSION, type SessionEventEnvelope } from '@cotask/core';
import { extractSessionCommands, mapSessionEvents } from '../src/renderer/live';
import { formatMonthDayTimeLabel } from '../src/renderer/lib/format';

function event(
  seq: number,
  type: string,
  payload: unknown,
  origin: SessionEventEnvelope['origin'] = 'acp_live'
): SessionEventEnvelope {
  return {
    sessionId: 's_live',
    seq,
    eventId: `evt-${String(seq).padStart(3, '0')}`,
    origin,
    type,
    payload,
    schemaVersion: SESSION_EVENT_SCHEMA_VERSION,
    createdAt: new Date(Date.UTC(2026, 11, 28, 1, 0, seq)).toISOString()
  };
}

function turnEvents(options: {
  turnId: string;
  userMessageId: string;
  userText: string;
  thoughtId: string;
  thoughtText: string;
  agentMessageId: string;
  agentText: string;
}): SessionEventEnvelope[] {
  return [
    event(0, 'message.completed', {
      role: 'user',
      messageId: options.userMessageId,
      text: options.userText
    }),
    event(0, 'thought.delta', { messageId: options.thoughtId, delta: options.thoughtText }),
    event(0, 'message.delta', {
      role: 'agent',
      messageId: options.agentMessageId,
      delta: options.agentText
    }),
    event(0, 'message.completed', {
      role: 'agent',
      messageId: options.agentMessageId,
      stopReason: 'end_turn'
    }),
    event(0, 'thought.completed', { messageId: options.thoughtId }),
    event(0, 'turn.completed', {
      turnId: options.turnId,
      stopReason: 'end_turn',
      durationMs: 1200
    })
  ];
}

describe('renderer: mapSessionEvents', () => {
  it('keeps messages and thoughts separate when external agents reuse fallback IDs across turns', () => {
    const events = [
      ...turnEvents({
        turnId: 'turn-1',
        userMessageId: 'user-1',
        userText: '你好',
        thoughtId: 'agent-thought',
        thoughtText: '第一轮推理',
        agentMessageId: 'agent-message',
        agentText: '第一轮回复'
      }),
      ...turnEvents({
        turnId: 'turn-2',
        userMessageId: 'user-2',
        userText: '用 HTML 画一只鹈鹕',
        thoughtId: 'agent-thought',
        thoughtText: '第二轮推理',
        agentMessageId: 'agent-message',
        agentText: '第二轮回复'
      })
    ].map((item, index) => ({
      ...item,
      seq: index + 1,
      eventId: `evt-${String(index + 1).padStart(3, '0')}`
    }));

    const timeline = mapSessionEvents('s_live', events);
    expect(timeline.map((item) => item.kind)).toEqual([
      'user_message',
      'thought',
      'agent_message',
      'turn_footer',
      'user_message',
      'thought',
      'agent_message',
      'turn_footer'
    ]);
    const thoughts = timeline.filter((item) => item.kind === 'thought');
    expect(thoughts.map((item) => item.text)).toEqual(['第一轮推理', '第二轮推理']);
    expect(new Set(thoughts.map((item) => item.id)).size).toBe(2);
    expect(thoughts.every((item) => item.streaming === false)).toBe(true);
    const agentMessages = timeline.filter((item) => item.kind === 'agent_message');
    expect(agentMessages.map((item) => item.text)).toEqual(['第一轮回复', '第二轮回复']);
    expect(new Set(agentMessages.map((item) => item.id)).size).toBe(2);
    const userMessages = timeline.filter((item) => item.kind === 'user_message');
    expect(userMessages.map((item) => item.text)).toEqual(['你好', '用 HTML 画一只鹈鹕']);
  });

  it('marks streaming thoughts and closes them when output moves on', () => {
    const thoughtEvents = [
      event(1, 'message.completed', { role: 'user', messageId: 'user-1', text: '问题' }),
      event(2, 'thought.delta', { messageId: 'thought-1', delta: '先分析' }),
      event(3, 'thought.delta', { messageId: 'thought-1', delta: '再执行' }),
      event(4, 'usage.updated', { used: 10, size: 100 })
    ];
    const streaming = mapSessionEvents('s_live', thoughtEvents);
    const streamingThought = streaming.find((item) => item.kind === 'thought');
    expect(streamingThought).toMatchObject({
      kind: 'thought',
      text: '先分析再执行',
      streaming: true
    });

    const afterMessage = mapSessionEvents('s_live', [
      ...thoughtEvents,
      event(5, 'message.delta', { role: 'agent', messageId: 'agent-1', delta: '开始输出' })
    ]);
    const closedThought = afterMessage.find((item) => item.kind === 'thought');
    expect(closedThought).toMatchObject({ text: '先分析再执行', streaming: false });
    expect(afterMessage.find((item) => item.kind === 'agent_message')).toMatchObject({
      text: '开始输出',
      streaming: true
    });

    const completed = mapSessionEvents('s_live', [
      event(1, 'thought.delta', { messageId: 'thought-1', delta: '推理' }),
      event(2, 'thought.completed', { messageId: 'thought-1' })
    ]);
    expect(completed.find((item) => item.kind === 'thought')).toMatchObject({
      text: '推理',
      streaming: false
    });
  });

  it('keeps replay thoughts static and separates imported turns without turn.completed', () => {
    const replay: SessionEventEnvelope[] = [
      event(1, 'message.delta', { role: 'user', messageId: 'user-1', delta: '第一问' }, 'acp_replay'),
      event(2, 'thought.delta', { messageId: 'agent-thought', delta: '第一轮推理' }, 'acp_replay'),
      event(3, 'message.delta', { role: 'agent', messageId: 'agent-message', delta: '第一轮回复' }, 'acp_replay'),
      event(4, 'message.delta', { role: 'user', messageId: 'user-2', delta: '第二问' }, 'acp_replay'),
      event(5, 'thought.delta', { messageId: 'agent-thought', delta: '第二轮推理' }, 'acp_replay'),
      event(6, 'message.delta', { role: 'agent', messageId: 'agent-message', delta: '第二轮回复' }, 'acp_replay')
    ];
    const timeline = mapSessionEvents('s_live', replay);
    expect(timeline.map((item) => item.kind)).toEqual([
      'user_message',
      'thought',
      'agent_message',
      'user_message',
      'thought',
      'agent_message'
    ]);
    const thoughts = timeline.filter((item) => item.kind === 'thought');
    expect(thoughts.map((item) => item.text)).toEqual(['第一轮推理', '第二轮推理']);
    expect(thoughts.every((item) => item.streaming === false)).toBe(true);
    expect(new Set(thoughts.map((item) => item.id)).size).toBe(2);
    const agentMessages = timeline.filter((item) => item.kind === 'agent_message');
    expect(agentMessages.map((item) => item.text)).toEqual(['第一轮回复', '第二轮回复']);
    expect(new Set(agentMessages.map((item) => item.id)).size).toBe(2);
  });

  it('removes resolved permission requests from the conversation timeline', () => {
    const requested = event(1, 'permission.requested', {
      requestId: 'perm_1',
      title: 'Edit pelican-bicycle.html',
      tool: 'write',
      risk: 'write',
      description: '写入文件',
      target: 'pelican-bicycle.html',
      scopeNote: '仅对当前请求生效'
    });
    const pending = mapSessionEvents('s_live', [requested]);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      kind: 'permission_request',
      id: 'perm_1',
      status: 'pending'
    });

    const resolved = mapSessionEvents('s_live', [
      requested,
      event(2, 'permission.resolved', { requestId: 'perm_1', decision: 'auto_allowed' })
    ]);
    expect(resolved.some((item) => item.kind === 'permission_request')).toBe(false);
  });

  it('maps attachment metadata onto user messages including attachment-only turns', () => {
    const attachments = [
      {
        kind: 'image' as const,
        name: 'diagram.png',
        mimeType: 'image/png',
        size: 4,
        preview: 'data:image/webp;base64,UklGRg==',
        textPreview: undefined
      },
      { kind: 'text' as const, name: 'notes.txt', mimeType: 'text/plain', size: 13, textPreview: '附件正文' }
    ];
    const timeline = mapSessionEvents('s_live', [
      event(1, 'message.completed', { role: 'user', messageId: 'u1', text: '', attachments }),
      event(2, 'message.delta', { role: 'agent', messageId: 'a1', delta: '已收到附件' }),
      event(3, 'message.completed', { role: 'agent', messageId: 'a1', stopReason: 'end_turn' })
    ]);
    expect(timeline.find((item) => item.kind === 'user_message')).toEqual({
      kind: 'user_message',
      id: 'user:0:u1',
      text: '',
      createdAt: '2026-12-28T01:00:01.000Z',
      attachments: [
        {
          kind: 'image',
          name: 'diagram.png',
          mimeType: 'image/png',
          size: 4,
          preview: 'data:image/webp;base64,UklGRg=='
        },
        { kind: 'text', name: 'notes.txt', mimeType: 'text/plain', size: 13, textPreview: '附件正文' }
      ]
    });
  });

  it('records user message timestamps from the earliest event and completion', () => {
    const timeline = mapSessionEvents('s_live', [
      event(1, 'message.delta', { role: 'user', messageId: 'u-delta', delta: '流式' }),
      event(2, 'message.delta', { role: 'user', messageId: 'u-delta', delta: '消息' }),
      event(3, 'message.completed', { role: 'user', messageId: 'u-delta', text: '流式消息' }),
      event(4, 'message.completed', { role: 'user', messageId: 'u-complete', text: '完成消息' })
    ]);
    const users = timeline.filter((item) => item.kind === 'user_message');
    expect(users.map((item) => [item.text, item.createdAt])).toEqual([
      ['流式消息', '2026-12-28T01:00:01.000Z'],
      ['完成消息', '2026-12-28T01:00:04.000Z']
    ]);
  });

  it('extracts the latest agent-advertised commands from session events', () => {
    expect(extractSessionCommands([])).toBeNull();
    expect(extractSessionCommands([event(1, 'message.delta', { role: 'agent', delta: 'hi' })])).toBeNull();

    const commands = extractSessionCommands([
      event(1, 'session.commands_updated', {
        commands: [{ name: 'old', description: '旧技能', inputHint: null }]
      }),
      event(2, 'session.commands_updated', {
        commands: [
          { name: 'goal', description: '设定目标', inputHint: '目标' },
          { name: 'review', description: null, inputHint: null }
        ]
      })
    ]);
    expect(commands).toEqual([
      { name: 'goal', description: '设定目标', inputHint: '目标' },
      { name: 'review', description: null, inputHint: null }
    ]);
    expect(
      extractSessionCommands([
        event(1, 'session.commands_updated', { commands: [{ name: 'goal', description: null, inputHint: null }] }),
        event(2, 'session.commands_updated', { commands: [] })
      ])
    ).toEqual([]);
  });

  it('completes terminals without exit info and closes dangling tools when the turn ends', () => {
    const timeline = mapSessionEvents('s_live', [
      event(1, 'terminal.created', {
        terminalId: 't1',
        command: 'git',
        args: ['status'],
        cwd: 'D:\\Code\\CoTask',
        status: 'allowed'
      }),
      event(2, 'terminal.created', {
        terminalId: 't2',
        command: 'pnpm',
        args: ['build'],
        status: 'allowed'
      }),
      event(3, 'terminal.output', { terminalId: 't1', output: 'clean\n' }),
      event(4, 'terminal.exited', { terminalId: 't1', exitCode: null, signal: null }),
      event(5, 'turn.completed', { turnId: 'turn-1', stopReason: 'end_turn', durationMs: 500 })
    ]);
    const terminals = timeline.filter((item) => item.kind === 'tool_call' && item.tool === 'terminal_exec');
    const t1 = terminals.find((item) => item.id === 't1');
    const t2 = terminals.find((item) => item.id === 't2');
    expect(t1).toMatchObject({ status: 'completed', summary: '命令已结束' });
    expect(t1?.output).toContain('命令已结束（未返回退出码）');
    expect(t2).toMatchObject({ status: 'failed', summary: '未返回结果（回合已结束）' });
    expect(t2?.output).toContain('未返回结果（回合已结束）');
  });

  it('records artifact paths from granted fs.write events and keeps them for output listing', () => {
    const timeline = mapSessionEvents('s_live', [
      event(1, 'fs.write', {
        requestId: 'req-1',
        path: 'D:\\Code\\CoTask\\docs\\report.md',
        bytes: 128,
        status: 'allowed'
      }),
      event(2, 'fs.write', {
        requestId: 'req-2',
        path: 'D:\\Code\\CoTask\\secret.txt',
        bytes: 4,
        status: 'denied',
        reason: '不允许写入'
      })
    ]);
    const calls = timeline.filter((item) => item.kind === 'tool_call');
    expect(calls[0]).toMatchObject({
      tool: 'fs_write',
      status: 'completed',
      artifactPaths: ['D:\\Code\\CoTask\\docs\\report.md']
    });
    expect(calls[1]).toMatchObject({ status: 'failed' });
    expect(calls[1]).not.toHaveProperty('artifactPaths');
  });

  it('formats agent output timestamps as month-day time labels', () => {
    expect(formatMonthDayTimeLabel(new Date(2026, 11, 29, 15, 19))).toBe('12月29日 15:19');
    expect(formatMonthDayTimeLabel(new Date(2026, 0, 5, 8, 3))).toBe('1月5日 08:03');
    expect(formatMonthDayTimeLabel('not-a-date')).toBe('');
  });

  it('keeps attributed messages, thoughts and tools separate across agents and updates delegation cards', () => {
    const qoder = { agentId: 'external:qoder-cn', agentName: 'Qoder CN' };
    const workbuddy = { agentId: 'external:workbuddy', agentName: 'WorkBuddy' };
    const timeline = mapSessionEvents('s_live', [
      event(1, 'message.completed', {
        role: 'user',
        messageId: 'u1',
        text: '@WorkBuddy 整理需求文档'
      }),
      event(2, 'message.delta', {
        role: 'agent',
        messageId: 'shared-id',
        delta: '我将委派：\n@WorkBuddy 整理需求文档',
        ...qoder
      }),
      event(3, 'message.completed', { role: 'agent', messageId: 'shared-id', ...qoder }),
      event(4, 'delegation.requested', {
        delegationId: 'dg-1',
        fromAgentId: qoder.agentId,
        fromAgentName: qoder.agentName,
        toAgentId: workbuddy.agentId,
        toAgentName: workbuddy.agentName,
        task: '整理需求文档'
      }),
      event(5, 'thought.delta', { messageId: 'same-thought', delta: '分析需求', ...workbuddy }),
      event(6, 'tool_call.upsert', {
        toolCallId: 'same-tool',
        title: '记录 mock 请求',
        status: 'completed',
        ...workbuddy
      }),
      event(7, 'tool_call.upsert', {
        toolCallId: 'same-tool',
        title: '读取文件',
        status: 'completed',
        ...qoder
      }),
      event(8, 'message.delta', {
        role: 'agent',
        messageId: 'shared-id',
        delta: 'mock agent 收到消息：整理完成',
        ...workbuddy
      }),
      event(9, 'message.completed', { role: 'agent', messageId: 'shared-id', ...workbuddy }),
      event(10, 'delegation.completed', {
        delegationId: 'dg-1',
        status: 'completed',
        summary: '已整理需求文档摘要'
      }),
      event(11, 'turn.completed', { turnId: 'turn-wb', stopReason: 'end_turn', durationMs: 800, ...workbuddy })
    ]);

    const messages = timeline.filter(
      (item): item is Extract<(typeof timeline)[number], { kind: 'agent_message' }> =>
        item.kind === 'agent_message'
    );
    expect(messages).toHaveLength(2);
    expect(messages.map((item) => [item.agentId, item.agentName, item.text, item.streaming])).toEqual([
      [qoder.agentId, qoder.agentName, '我将委派：\n@WorkBuddy 整理需求文档', false],
      [workbuddy.agentId, workbuddy.agentName, 'mock agent 收到消息：整理完成', false]
    ]);
    expect(messages[0]?.id).not.toBe(messages[1]?.id);
    expect(messages[0]?.createdAt).toBe('2026-12-28T01:00:02.000Z');
    expect(messages[1]?.createdAt).toBe('2026-12-28T01:00:08.000Z');

    const thoughts = timeline.filter((item) => item.kind === 'thought');
    expect(thoughts).toHaveLength(1);
    expect(thoughts[0]).toMatchObject({ agentId: workbuddy.agentId, agentName: workbuddy.agentName });

    const tools = timeline.filter((item) => item.kind === 'tool_call');
    expect(tools).toHaveLength(2);
    expect(tools.map((item) => [item.id, item.title])).toEqual([
      [`${workbuddy.agentId}:same-tool`, '记录 mock 请求'],
      [`${qoder.agentId}:same-tool`, '读取文件']
    ]);
    expect(tools[0]).toMatchObject({ agentId: workbuddy.agentId, agentName: workbuddy.agentName });

    const cards = timeline.filter((item) => item.kind === 'delegation');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      delegationId: 'dg-1',
      fromAgentId: qoder.agentId,
      fromAgentName: qoder.agentName,
      toAgentId: workbuddy.agentId,
      toAgentName: workbuddy.agentName,
      task: '整理需求文档',
      status: 'completed',
      summary: '已整理需求文档摘要'
    });
    expect(timeline.some((item) => item.kind === 'user_message' && item.text.includes('@WorkBuddy'))).toBe(
      true
    );
  });

  it('omits session close and resume system notes while still closing dangling tool calls', () => {
    const timeline = mapSessionEvents('s_live', [
      event(1, 'message.completed', { role: 'user', messageId: 'user-1', text: 'ping' }),
      event(2, 'tool_call.upsert', {
        toolCallId: 'tool-1',
        title: '记录 mock 请求',
        status: 'in_progress'
      }),
      event(3, 'session.closed', { reason: 'app_restart' }, 'local'),
      event(4, 'session.closed', { reason: 'agent_crashed' }),
      event(5, 'session.resumed', {}),
      event(6, 'message.completed', { role: 'agent', messageId: 'agent-1', text: 'pong' })
    ]);
    expect(timeline.some((item) => item.kind === 'system_note')).toBe(false);
    expect(timeline.map((item) => item.kind)).toEqual(['user_message', 'tool_call', 'agent_message']);
    expect(timeline[1]).toMatchObject({ kind: 'tool_call', status: 'failed' });
  });

  it('rewinds turns on session.rewound and keeps new-turn IDs isolated from the kept prefix', () => {
    const timeline = mapSessionEvents('s_live', [
      event(1, 'message.completed', { role: 'user', messageId: 'u1', text: '第一问' }),
      event(2, 'message.delta', { role: 'agent', messageId: 'm1', delta: '第一答' }),
      event(3, 'message.completed', { role: 'agent', messageId: 'm1' }),
      event(4, 'tool_call.upsert', { toolCallId: 'mock-tool-1', title: '记录 mock 请求', status: 'completed' }),
      event(5, 'turn.completed', { turnId: 'turn-1', stopReason: 'end_turn', durationMs: 100 }),
      event(6, 'message.completed', { role: 'user', messageId: 'u2', text: '第二问' }),
      event(7, 'message.delta', { role: 'agent', messageId: 'm2', delta: '第二答' }),
      event(8, 'message.completed', { role: 'agent', messageId: 'm2' }),
      event(9, 'tool_call.upsert', { toolCallId: 'mock-tool-2', title: '记录 mock 请求', status: 'completed' }),
      event(10, 'turn.completed', { turnId: 'turn-2', stopReason: 'end_turn', durationMs: 100 }),
      event(11, 'session.rewound', { fromSeq: 6 }),
      event(12, 'message.completed', { role: 'user', messageId: 'u3', text: '编辑后的第二问' }),
      event(13, 'message.delta', { role: 'agent', messageId: 'm1', delta: '新回答' }),
      event(14, 'message.completed', { role: 'agent', messageId: 'm1' }),
      event(15, 'tool_call.upsert', {
        toolCallId: 'mock-tool-1',
        title: '记录 mock 请求',
        rawInput: { text: '编辑后的第二问' },
        status: 'completed'
      }),
      event(16, 'turn.completed', { turnId: 'turn-1', stopReason: 'end_turn', durationMs: 100 })
    ]);
    expect(
      timeline.filter((item) => item.kind === 'user_message').map((item) => item.text)
    ).toEqual(['第一问', '编辑后的第二问']);
    expect(
      timeline.filter((item) => item.kind === 'agent_message').map((item) => item.text)
    ).toEqual(['第一答', '新回答']);
    expect(timeline.filter((item) => item.kind === 'turn_footer')).toHaveLength(2);
    const tools = timeline.filter((item) => item.kind === 'tool_call');
    expect(tools).toHaveLength(2);
    expect(new Set(tools.map((item) => item.id)).size).toBe(2);
    expect(tools[0]?.params).toBeUndefined();
    expect(tools[1]?.params).toContain('编辑后的第二问');
  });
});
