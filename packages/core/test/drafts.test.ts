import { describe, expect, it } from 'vitest';
import {
  IPC_CHANNELS,
  IPC_CONTRACTS,
  buildFallbackDraft,
  buildLocalDraftFields,
  captureCreatedBy,
  captureSourceRef,
  describeDraftDate,
  draftCreateTaskInputSchema,
  draftParseInputSchema,
  extractJsonObject,
  mergeLlmDraft,
  parseLocalDueAt,
  taskDraftSchema,
  type DraftContext
} from '../src/index.js';

const NOW = new Date(2026, 11, 25, 9, 30, 0, 0);

const context: DraftContext = {
  projects: [
    { id: 'proj_default', name: 'CoTask 默认项目' },
    { id: 'proj_beta', name: 'Beta 发布' }
  ],
  agents: [
    { id: 'agent_mock', name: 'Mock 助手', description: '测试智能体' },
    { id: 'agent_review', name: '评审智能体', description: null }
  ],
  now: NOW
};

function localParts(iso: string | null): string {
  if (!iso) return 'null';
  const date = new Date(iso);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

describe('core: local draft parser and fallback', () => {
  it('parses natural date phrases in local timezone', () => {
    expect(localParts(parseLocalDueAt('明天 10:30 开会', NOW))).toBe('2026-12-26 10:30');
    expect(localParts(parseLocalDueAt('今天下午交周报', NOW))).toBe('2026-12-25 18:00');
    expect(localParts(parseLocalDueAt('今晚复盘', NOW))).toBe('2026-12-25 20:00');
    expect(localParts(parseLocalDueAt('后天 09:15 发版', NOW))).toBe('2026-12-27 09:15');
    expect(localParts(parseLocalDueAt('下周一 14:00 评审', NOW))).toBe('2026-12-28 14:00');
    expect(localParts(parseLocalDueAt('2027-01-05 08:00 里程碑', NOW))).toBe('2027-01-05 08:00');
    expect(localParts(parseLocalDueAt('1月3日 11:00 回归', NOW))).toBe('2027-01-03 11:00');
    expect(localParts(parseLocalDueAt('明天 10 点 提交周报', NOW))).toBe('2026-12-26 10:00');
    expect(localParts(parseLocalDueAt('明天下午 3 点 评审', NOW))).toBe('2026-12-26 15:00');
    expect(localParts(parseLocalDueAt('今晚 8 点半 复盘', NOW))).toBe('2026-12-25 20:30');
    expect(localParts(parseLocalDueAt('上午 9 点 15 分 站会', NOW))).toBe('2026-12-25 09:15');
    expect(localParts(parseLocalDueAt('1月3日 10点 回归', NOW))).toBe('2027-01-03 10:00');
    expect(parseLocalDueAt('没有日期的任务', NOW)).toBeNull();
  });

  it('combines weekday and period words, applies period modifiers to colons, and rolls over month/year', () => {
    expect(localParts(parseLocalDueAt('下周一 下午2点 评审', NOW))).toBe('2026-12-28 14:00');
    expect(localParts(parseLocalDueAt('周三上午10点 复盘', NOW))).toBe('2026-12-30 10:00');
    expect(localParts(parseLocalDueAt('周一晚上8点 站会', NOW))).toBe('2026-12-28 20:00');
    expect(localParts(parseLocalDueAt('下周五 发版', NOW))).toBe('2027-01-01 18:00');
    expect(localParts(parseLocalDueAt('12月31日的明天 提交', NOW))).toBe('2027-01-01 18:00');
    expect(localParts(parseLocalDueAt('今天下午3:30 对齐', NOW))).toBe('2026-12-25 15:30');
    expect(localParts(parseLocalDueAt('今晚9:30 复盘', NOW))).toBe('2026-12-25 21:30');
    expect(localParts(parseLocalDueAt('2026-12-25 下午3点 里程碑', NOW))).toBe('2026-12-25 15:00');
    expect(localParts(parseLocalDueAt('12月25日下午3点 交付', NOW))).toBe('2026-12-25 15:00');
    expect(localParts(parseLocalDueAt('下午2点 开会', NOW))).toBe('2026-12-25 14:00');
    expect(parseLocalDueAt('2月30日 开会', NOW)).toBeNull();
    expect(parseLocalDueAt('2026-02-30 开会', NOW)).toBeNull();
  });

  it('strips combined weekday/period/date phrases from draft titles', () => {
    const weekday = buildLocalDraftFields('下周一 下午2点 评审材料 @Beta', context);
    expect(weekday.title).toBe('评审材料');
    expect(weekday.projectId).toBe('proj_beta');
    expect(localParts(weekday.dueAt)).toBe('2026-12-28 14:00');

    const absolute = buildLocalDraftFields('2026-12-25 下午3点 里程碑', context);
    expect(absolute.title).toBe('里程碑');
    expect(localParts(absolute.dueAt)).toBe('2026-12-25 15:00');

    const monthDay = buildLocalDraftFields('12月25日下午3点 交付', context);
    expect(monthDay.title).toBe('交付');
    expect(localParts(monthDay.dueAt)).toBe('2026-12-25 15:00');
  });

  it('bounds long unknown project mention hints within schema limits', () => {
    const raw = `整理材料 @${'x'.repeat(400)} 明天 10:00`;
    const fields = buildLocalDraftFields(raw, context);
    expect(fields.hints.length).toBeGreaterThan(0);
    expect(fields.hints.every((hint) => hint.length <= 300)).toBe(true);
    const draft = buildFallbackDraft(raw, context, {
      status: 'skipped',
      message: '未配置模型，已使用本地规则草稿'
    });
    expect(draft.hints.every((hint) => hint.length <= 300)).toBe(true);
    expect(taskDraftSchema.safeParse(draft).success).toBe(true);
    const merged = mergeLlmDraft(raw, context, { title: '整理材料', hints: ['模型提示'] });
    expect(merged.hints.every((hint) => hint.length <= 300)).toBe(true);
    expect(taskDraftSchema.safeParse(merged).success).toBe(true);
  });

  it('parses priority shortcuts and project mentions, hinting on unknown project', () => {
    const fields = buildLocalDraftFields('整理评审材料 !高 @Beta 明天 10:00', context);
    expect(fields.title).toBe('整理评审材料');
    expect(fields.priority).toBe('high');
    expect(fields.projectId).toBe('proj_beta');
    expect(localParts(fields.dueAt)).toBe('2026-12-26 10:00');
    expect(fields.hints).toEqual([]);

    const unknown = buildLocalDraftFields('修 bug @不存在 尽快', context);
    expect(unknown.title).toContain('@不存在');
    expect(unknown.priority).toBe('high');
    expect(unknown.projectId).toBeNull();
    expect(unknown.hints.join('')).toContain('未找到项目「不存在」');

    const low = buildLocalDraftFields('整理归档 !低', context);
    expect(low.title).toBe('整理归档');
    expect(low.priority).toBe('low');

    const quickAdd = buildLocalDraftFields('明天 10 点 提交周报', context);
    expect(quickAdd.title).toBe('提交周报');
    expect(localParts(quickAdd.dueAt)).toBe('2026-12-26 10:00');
    const afternoon = buildLocalDraftFields('明天下午 3 点 和客户对齐', context);
    expect(afternoon.title).toBe('和客户对齐');
    expect(localParts(afternoon.dueAt)).toBe('2026-12-26 15:00');
  });

  it('builds frozen fallback drafts for skipped and failed LLM', () => {
    const skipped = buildFallbackDraft('明天 10:00 写周报 !高', context, {
      status: 'skipped',
      message: '未配置模型，已使用本地规则草稿'
    });
    expect(skipped.source).toBe('fallback');
    expect(skipped.llm.status).toBe('skipped');
    expect(skipped.title).toBe('写周报');
    expect(skipped.priority).toBe('high');
    expect(localParts(skipped.dueAt)).toBe('2026-12-26 10:00');
    expect(skipped.confidence).toBe('medium');
    expect(skipped.hints).toContain('未配置模型，已使用本地规则草稿');

    const failed = buildFallbackDraft('随手记一下', context, {
      status: 'failed',
      message: '模型请求超时'
    });
    expect(failed.source).toBe('fallback');
    expect(failed.llm).toEqual({ status: 'failed', message: '模型请求超时' });
    expect(failed.confidence).toBe('low');
    expect(failed.hints).toContain('模型请求超时');
  });
});

describe('core: LLM draft merge and validation', () => {
  it('extracts JSON from fenced or noisy content', () => {
    expect(extractJsonObject('```json\n{"title":"A"}\n```')).toEqual({ title: 'A' });
    expect(extractJsonObject('前缀 {"title":"B"} 后缀')).toEqual({ title: 'B' });
    expect(() => extractJsonObject('不是 JSON')).toThrow();
  });

  it('accepts valid projects and agents from the minimal workspace context', () => {
    const draft = mergeLlmDraft('明天 10:00 准备评审 @Beta', context, {
      title: '准备 Beta 评审',
      description: '梳理评审材料',
      priority: 'high',
      dueAt: '2026-12-26T02:00:00.000Z',
      projectId: 'proj_beta',
      suggestedAgentId: 'agent_review',
      acceptanceCriteria: ['材料齐全', '结论明确'],
      subtasks: ['整理议程', '邀请参会人'],
      confidence: 'high',
      hints: ['涉及外部参会人']
    });
    expect(draft.source).toBe('llm');
    expect(draft.llm).toEqual({ status: 'ok', message: null });
    expect(draft.title).toBe('准备 Beta 评审');
    expect(draft.priority).toBe('high');
    expect(draft.projectId).toBe('proj_beta');
    expect(draft.suggestedAgentId).toBe('agent_review');
    expect(draft.acceptanceCriteria).toEqual(['材料齐全', '结论明确']);
    expect(draft.subtasks).toEqual(['整理议程', '邀请参会人']);
    expect(draft.confidence).toBe('high');
    expect(draft.hints).toContain('涉及外部参会人');
  });

  it('discards unauthorized project/agent ids and invalid due date with hints', () => {
    const draft = mergeLlmDraft('明天 10:00 准备评审', context, {
      title: '准备评审',
      projectId: 'proj_other_workspace',
      suggestedAgentId: 'agent_other_workspace',
      dueAt: 'not-a-date',
      priority: 'high'
    });
    expect(draft.projectId).toBeNull();
    expect(draft.suggestedAgentId).toBeNull();
    expect(localParts(draft.dueAt)).toBe('2026-12-26 10:00');
    expect(draft.priority).toBe('high');
    expect(draft.hints).toEqual(
      expect.arrayContaining([
        '模型建议的项目不在当前工作区，已忽略',
        '模型建议的智能体不在当前工作区，已忽略',
        '模型返回的截止时间无效，已忽略'
      ])
    );
  });

  it('validates draft IPC schemas strictly', () => {
    expect(draftParseInputSchema.safeParse({ text: '  ' }).success).toBe(false);
    expect(draftParseInputSchema.safeParse({ text: 'ok', mode: 'local', extra: 1 }).success).toBe(false);
    expect(draftParseInputSchema.parse({ text: ' 写周报 ', mode: 'auto' })).toEqual({ text: '写周报', mode: 'auto' });
    expect(draftCreateTaskInputSchema.safeParse({ draft: {}, idempotencyKey: 'k1' }).success).toBe(false);
    expect(IPC_CONTRACTS[IPC_CHANNELS.draftParse]).toBeDefined();
    expect(IPC_CONTRACTS[IPC_CHANNELS.draftCreateTask]).toBeDefined();
    expect(IPC_CONTRACTS[IPC_CHANNELS.llmGetStatus]).toBeDefined();
  });

  it('formats capture metadata and draft date descriptions', () => {
    expect(captureCreatedBy('nl')).toEqual({ type: 'user', captureMethod: 'nl' });
    expect(captureSourceRef('widget', { draftId: 'd1' })).toEqual({ captureMethod: 'widget', draftId: 'd1' });
    expect(describeDraftDate(new Date(2026, 11, 25, 18, 0).toISOString(), NOW)).toBe('今天 18:00');
    expect(describeDraftDate(new Date(2026, 11, 26, 9, 5).toISOString(), NOW)).toBe('明天 09:05');
    expect(describeDraftDate(new Date(2026, 11, 29, 8, 0).toISOString(), NOW)).toBe('12-29 08:00');
    expect(describeDraftDate(null, NOW)).toBe('');
  });
});
