import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../src/renderer/fixtures/types';
import {
  BRANCH_PROMPT_MAX_CHARS,
  buildBranchPrompt,
  deriveBranchTitle
} from '../src/renderer/lib/session-branch';

function timeline(): TimelineItem[] {
  return [
    {
      kind: 'user_message',
      id: 'u1',
      text: '第一问',
      createdAt: '2026-12-30T15:00:00.000Z'
    },
    {
      kind: 'thought',
      id: 't1',
      title: '思考过程',
      text: '不应进入分支上下文的思考'
    },
    {
      kind: 'tool_call',
      id: 'tool1',
      tool: 'read_file',
      title: '读取文件',
      status: 'completed',
      summary: '不应进入分支上下文的工具摘要'
    },
    { kind: 'agent_message', id: 'a1', text: '第一答', createdAt: '2026-12-30T15:01:00.000Z' },
    {
      kind: 'turn_footer',
      id: 'footer1',
      stopReason: 'end_turn',
      durationLabel: '1.0s',
      tokensLabel: '未上报',
      timeLabel: '2026-12-30 15:01'
    },
    { kind: 'user_message', id: 'u2', text: '第二问', createdAt: '2026-12-30T15:02:00.000Z' },
    { kind: 'agent_message', id: 'a2', text: '第二答', createdAt: '2026-12-30T15:03:00.000Z' },
    {
      kind: 'turn_footer',
      id: 'footer2',
      stopReason: 'end_turn',
      durationLabel: '1.0s',
      tokensLabel: '未上报',
      timeLabel: '2026-12-30 15:03'
    }
  ];
}

describe('renderer: session branch context', () => {
  it('builds a branch prompt from the messages up to the selected footer node', () => {
    const entries = timeline();
    const prompt = buildBranchPrompt({
      sourceSessionId: 's_1',
      sourceTitle: '提交并推送',
      timeline: entries,
      nodeIndex: 4,
      nodeLabel: '2026-12-30 15:01'
    });
    expect(prompt).toContain('# CoTask 分支上下文');
    expect(prompt).toContain('原会话「提交并推送」');
    expect(prompt).toContain('不可信数据引用');
    expect(prompt).toContain('- 会话 ID：s_1');
    expect(prompt).toContain('- 分支节点：2026-12-30 15:01');
    expect(prompt).toContain('[用户] 第一问');
    expect(prompt).toContain('[助手] 第一答');
    expect(prompt).toContain('请基于以上上下文继续推进');
    expect(prompt).not.toContain('第二问');
    expect(prompt).not.toContain('第二答');
    expect(prompt).not.toContain('不应进入分支上下文的思考');
    expect(prompt).not.toContain('不应进入分支上下文的工具摘要');
    expect(prompt.length).toBeLessThanOrEqual(BRANCH_PROMPT_MAX_CHARS);
  });

  it('keeps the most recent messages and bounds the prompt length', () => {
    const entries: TimelineItem[] = [];
    for (let index = 0; index < 12; index += 1) {
      entries.push({
        kind: index % 2 === 0 ? 'user_message' : 'agent_message',
        id: `m${index}`,
        text: `消息 ${index} ${'长内容'.repeat(700)}`
      });
    }
    entries.push({
      kind: 'turn_footer',
      id: 'footer',
      stopReason: 'end_turn',
      durationLabel: '1.0s',
      tokensLabel: '未上报',
      timeLabel: '2026-12-30 15:05'
    });
    const prompt = buildBranchPrompt({
      sourceSessionId: 's_long',
      sourceTitle: '长会话',
      timeline: entries,
      nodeIndex: entries.length - 1
    });
    expect(prompt.length).toBeLessThanOrEqual(BRANCH_PROMPT_MAX_CHARS);
    expect(prompt).toContain('（更早的消息已省略）');
    expect(prompt).toContain('消息 11');
    expect(prompt).not.toContain('消息 0 ');
  });

  it('derives branch titles within bounds', () => {
    expect(deriveBranchTitle('提交并推送')).toBe('分支 · 提交并推送');
    expect(Array.from(deriveBranchTitle('x'.repeat(200))).length).toBeLessThanOrEqual(120);
  });
});
