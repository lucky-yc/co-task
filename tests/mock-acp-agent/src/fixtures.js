import path from 'node:path';

export const AGENT_INFO = Object.freeze({
  name: 'cotask-mock-acp-agent',
  title: 'CoTask Mock ACP Agent',
  version: '0.0.0'
});

/** Fixed sessions returned by `session/list` (in this order). */
export const FIXTURE_SESSIONS = Object.freeze([
  Object.freeze({
    sessionId: 'mock-session-1',
    title: 'M0 评审待办梳理',
    updatedAt: '2026-12-01T10:00:00.000Z'
  }),
  Object.freeze({
    sessionId: 'mock-session-2',
    title: '登录问题排查',
    updatedAt: '2026-12-02T09:30:00.000Z'
  }),
  Object.freeze({
    sessionId: 'mock-session-3',
    title: '发布说明草稿',
    updatedAt: '2026-12-03T15:45:00.000Z'
  })
]);

export const FIRST_NEW_SESSION_NUMBER = FIXTURE_SESSIONS.length + 1; // mock-session-4, -5, ...

export const SLOW_DELAY_MS = 150;
export const SLOW_THOUGHT_LEAD_MS = 1200;
export const SLOW_CANCELLED_TEXT = 'slow 模式：每 150ms 输出一块，直到收到 session/cancel。';

export const UNKNOWN_VENDOR_UPDATE = Object.freeze({
  sessionUpdate: 'vendor_future_update',
  vendorField: 'preserve-me',
  nested: Object.freeze({ foo: 'bar', items: Object.freeze([1, 2, 3]) })
});

/**
 * Session updates streamed during a normal (non-slow) `session/prompt`.
 * All `sessionUpdate` variants except the vendor future update are part of the
 * stable ACP v1 schema in @agentclientprotocol/sdk 2.16.1.
 */
export function buildPromptStreamUpdates(turnId, text, attachmentNotice = '') {
  const messageId = `mock-turn-${turnId}-agent`;
  const thoughtId = `mock-turn-${turnId}-thought`;
  const toolCallId = `mock-tool-${turnId}`;
  return [
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: thoughtId,
      content: { type: 'text', text: '正在分析请求并准备 mock 响应。' }
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text: 'mock agent 收到消息：' }
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text }
    },
    ...(attachmentNotice
      ? [
          {
            sessionUpdate: 'agent_message_chunk',
            messageId,
            content: { type: 'text', text: `\n（mock-agent 已接收附件：${attachmentNotice}）` }
          }
        ]
      : []),
    {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text: '\n（mock-agent 已完成模拟处理）' }
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: '记录 mock 请求',
      name: 'mock_echo',
      kind: 'other',
      status: 'in_progress',
      content: [
        { type: 'content', content: { type: 'text', text: '准备执行 mock 工具' } }
      ],
      rawInput: { text }
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: 'completed',
      content: [
        { type: 'content', content: { type: 'text', text: 'mock 工具执行完成' } }
      ],
      rawOutput: { ok: true, echo: text }
    },
    {
      sessionUpdate: 'plan',
      entries: [
        { content: '接收并理解请求', priority: 'high', status: 'completed' },
        { content: '执行 mock 工具', priority: 'medium', status: 'completed' },
        { content: '返回响应', priority: 'low', status: 'in_progress' }
      ]
    },
    {
      sessionUpdate: 'usage_update',
      used: 420,
      size: 128000,
      cost: { amount: 0.0042, currency: 'USD' }
    },
    structuredClone(UNKNOWN_VENDOR_UPDATE)
  ];
}

export const TASK_ANALYSIS_PREFIX = '请先对本任务进行只读分析';

/**
 * Read-only analysis response used when CoTask starts a task and sends the
 * built-in task analysis prompt. It deliberately skips client capability
 * exercises (no permission request or file writes) so the read-only session
 * can finish with end_turn.
 */
export function buildTaskAnalysisStreamUpdates(turnId, text) {
  const title = /^任务标题：(.*)$/m.exec(text)?.[1]?.trim() || '未命名任务';
  const description = /^任务描述：(.*)$/m.exec(text)?.[1]?.trim() || '（无补充描述）';
  const messageId = `mock-turn-${turnId}-analysis`;
  const thoughtId = `mock-turn-${turnId}-thought`;
  return [
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: thoughtId,
      content: { type: 'text', text: '正在梳理任务目标、约束与执行步骤。' }
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text: '### 任务只读研判\n' }
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: {
        type: 'text',
        text: `- 任务目标与范围：${title}。${description === '（无补充描述）' ? '当前没有补充描述，建议先确认范围。' : description}\n`
      }
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text: '- 关键约束与风险：本次为只读分析，不修改文件，也不执行写入类操作。\n' }
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text: '- 建议的执行步骤：1) 确认目标与边界；2) 定位相关代码或资料；3) 拆解改动并验证；4) 回归检查。\n' }
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text: '- 需要我确认的问题：如需写入文件或访问工作区外路径，请先授权并说明范围。' }
    },
    {
      sessionUpdate: 'plan',
      entries: [
        { content: '梳理任务目标与范围', priority: 'high', status: 'completed' },
        { content: '识别约束与风险', priority: 'medium', status: 'completed' },
        { content: '提出执行步骤与待确认问题', priority: 'low', status: 'completed' }
      ]
    },
    {
      sessionUpdate: 'usage_update',
      used: 420,
      size: 128000,
      cost: { amount: 0.0042, currency: 'USD' }
    }
  ];
}

/**
 * Deterministic history replayed by `session/load` (in this exact order).
 *
 * Contains:
 * - user/agent message chunks and an agent thought chunk
 * - tool_call + tool_call_update history sharing `toolCallId: replay-tool-1`
 * - a duplicate delivery: two identical updates sharing the same `messageId`
 *   (`replay-msg-agent-1`) AND the same `_meta.mockEventId`
 *   (`replay-evt-dup-1`)
 * - a plan snapshot and a usage_update snapshot
 * - optionally N extra bulk `agent_message_chunk` updates (`extraMessageCount`)
 * - optionally (experimental gate) a Draft `token_usage` update
 * - an unknown vendor `sessionUpdate` that consumers must preserve
 */
export function buildReplayUpdates(cwd, { emitDraftTokenUsage = false, extraMessageCount = 0 } = {}) {
  const readPath = path.join(cwd, 'mock-agent-readme.txt');
  const duplicateChunk = {
    sessionUpdate: 'agent_message_chunk',
    messageId: 'replay-msg-agent-1',
    content: {
      type: 'text',
      text: '已整理出 3 条待办：① 修复登录问题；② 补充回归测试；③ 更新发布说明。'
    },
    _meta: { mockEventId: 'replay-evt-dup-1' }
  };

  const updates = [
    {
      sessionUpdate: 'user_message_chunk',
      messageId: 'replay-msg-user-1',
      content: { type: 'text', text: '请帮我整理本周评审待办' }
    },
    {
      sessionUpdate: 'agent_thought_chunk',
      messageId: 'replay-thought-1',
      content: { type: 'text', text: '先读取评审记录，再整理待办。' }
    },
    {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'replay-msg-agent-1',
      content: { type: 'text', text: '好的，我来整理本周评审待办。' }
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'replay-tool-1',
      title: '读取评审记录',
      name: 'mock_read',
      kind: 'read',
      status: 'in_progress',
      content: [
        { type: 'content', content: { type: 'text', text: '正在读取评审记录' } }
      ],
      locations: [{ path: readPath }],
      rawInput: { path: readPath }
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'replay-tool-1',
      status: 'completed',
      content: [
        { type: 'content', content: { type: 'text', text: '评审记录读取完成' } }
      ],
      rawOutput: { ok: true }
    },
    structuredClone(duplicateChunk),
    // Duplicate delivery: identical messageId + _meta.mockEventId + content.
    structuredClone(duplicateChunk),
    {
      sessionUpdate: 'plan',
      entries: [
        { content: '读取评审记录', priority: 'high', status: 'completed' },
        { content: '整理待办清单', priority: 'high', status: 'completed' },
        { content: '同步给团队', priority: 'medium', status: 'pending' }
      ]
    },
    {
      sessionUpdate: 'usage_update',
      used: 1200,
      size: 128000,
      cost: { amount: 0.0123, currency: 'USD' }
    }
  ];

  for (let index = 0; index < extraMessageCount; index += 1) {
    updates.push({
      sessionUpdate: 'agent_message_chunk',
      messageId: `replay-bulk-msg-${index + 1}`,
      content: { type: 'text', text: `批量回放消息 ${index + 1}` }
    });
  }

  if (emitDraftTokenUsage) {
    // Draft / experimental (`clientCapabilities.session.tokenUsage` in the
    // unstable schema). Only emitted when --emit-draft-token-usage or
    // MOCK_ACP_DRAFT_TOKEN_USAGE=1 is set.
    updates.push({
      sessionUpdate: 'token_usage',
      usage: { totalTokens: 150, inputTokens: 100, outputTokens: 50 },
      model: 'mock-model'
    });
  }

  updates.push(structuredClone(UNKNOWN_VENDOR_UPDATE));
  return updates;
}
