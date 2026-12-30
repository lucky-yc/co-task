import { describe, expect, it } from 'vitest';
import {
  parseDelegationDirectives,
  resolveLeadingAgentMention
} from '../../src/main/services/collaboration/agent-mentions';

const agents = [
  { id: 'external:qoder-cn', name: 'Qoder CN', enabled: true },
  { id: 'external:workbuddy', name: 'WorkBuddy', enabled: true },
  { id: 'external:doubao', name: '豆包', enabled: true },
  { id: 'agent-disabled', name: '停用智能体', enabled: false }
];

describe('resolveLeadingAgentMention', () => {
  it('matches a leading mention anywhere in the first token and strips separators', () => {
    expect(resolveLeadingAgentMention('@WorkBuddy 整理需求文档', agents)).toMatchObject({
      agent: { id: 'external:workbuddy' },
      rest: '整理需求文档'
    });
    expect(resolveLeadingAgentMention('  @workbuddy：整理需求文档', agents)).toMatchObject({
      agent: { id: 'external:workbuddy' },
      rest: '整理需求文档'
    });
    expect(resolveLeadingAgentMention('@豆包，分析日志', agents)).toMatchObject({
      agent: { id: 'external:doubao' },
      rest: '分析日志'
    });
    expect(resolveLeadingAgentMention('@豆包做总结', agents)).toMatchObject({
      agent: { id: 'external:doubao' },
      rest: '做总结'
    });
    expect(resolveLeadingAgentMention('@Qoder CN --- 写方案', agents)).toMatchObject({
      agent: { id: 'external:qoder-cn' },
      rest: '写方案'
    });
  });

  it('requires a word boundary for ASCII agent names', () => {
    expect(resolveLeadingAgentMention('@WorkBuddyX 做事', agents)).toBeNull();
    expect(resolveLeadingAgentMention('@WorkBuddy_2 做事', agents)).toBeNull();
    expect(resolveLeadingAgentMention('@WorkBuddy', agents)).toMatchObject({
      agent: { id: 'external:workbuddy' },
      rest: ''
    });
  });

  it('prefers the longest matching agent name', () => {
    const overlapping = [
      { id: 'short', name: 'Qoder', enabled: true },
      { id: 'long', name: 'Qoder CN', enabled: true }
    ];
    expect(resolveLeadingAgentMention('@Qoder CN 任务', overlapping)).toMatchObject({
      agent: { id: 'long' },
      rest: '任务'
    });
    expect(resolveLeadingAgentMention('@Qoder 任务', overlapping)).toMatchObject({
      agent: { id: 'short' },
      rest: '任务'
    });
  });

  it('ignores unknown, disabled and non-leading mentions', () => {
    expect(resolveLeadingAgentMention('@Unknown 任务', agents)).toBeNull();
    expect(resolveLeadingAgentMention('@停用智能体 任务', agents)).toBeNull();
    expect(resolveLeadingAgentMention('请 @WorkBuddy 帮忙', agents)).toBeNull();
    expect(resolveLeadingAgentMention('帮我总结一下', agents)).toBeNull();
  });
});

describe('parseDelegationDirectives', () => {
  it('extracts standalone directives with case-insensitive agent matching', () => {
    const text = [
      '我先规划一下：',
      '  @workbuddy：整理需求文档',
      '中间说明',
      '@豆包，分析日志',
      '@Unknown 不存在的智能体',
      '@WorkBuddy',
      '请 @WorkBuddy 不要匹配'
    ].join('\r\n');
    expect(parseDelegationDirectives(text, agents)).toEqual([
      {
        agent: { id: 'external:workbuddy', name: 'WorkBuddy', enabled: true },
        task: '整理需求文档',
        raw: '@workbuddy：整理需求文档'
      },
      {
        agent: { id: 'external:doubao', name: '豆包', enabled: true },
        task: '分析日志',
        raw: '@豆包，分析日志'
      }
    ]);
  });

  it('skips directives inside fenced code blocks', () => {
    const text = [
      '```markdown',
      '@WorkBuddy 这是示例不要执行',
      '```',
      '@WorkBuddy 真正执行',
      '~~~',
      '@豆包 也是示例',
      '~~~',
      '@WorkBuddy 不在围栏内'
    ].join('\n');
    expect(parseDelegationDirectives(text, agents).map((directive) => directive.task)).toEqual([
      '真正执行',
      '不在围栏内'
    ]);
  });

  it('excludes disabled agents', () => {
    expect(parseDelegationDirectives('@停用智能体 任务', agents)).toEqual([]);
  });
});
