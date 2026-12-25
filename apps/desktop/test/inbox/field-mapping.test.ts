import { describe, expect, it } from 'vitest';
import { applyFieldMapping, resolveFieldPath } from '../../src/main/services/inbox/field-mapping';

describe('inbox field mapping', () => {
  it('resolves dotted and bracket field paths', () => {
    const raw = { fields: { Priority: '高' }, assignees: [{ name: '张三' }], 'weird.key': 1 };
    expect(resolveFieldPath(raw, 'fields.Priority')).toBe('高');
    expect(resolveFieldPath(raw, 'assignees[0].name')).toBe('张三');
    expect(resolveFieldPath(raw, 'missing.path')).toBeUndefined();
    expect(resolveFieldPath(raw, '')).toBeUndefined();
  });

  it('maps all standard fields from raw records', () => {
    const mapped = applyFieldMapping(
      {
        fields: {
          Title: '  修复登录  ',
          Status: '已完成',
          Owner: { realname: '王五' },
          DueDate: '2026-12-31 18:00:00',
          Priority: '紧急',
          Labels: [{ name: 'bug' }, 'urgent'],
          Desc: '详细说明',
          Link: 'https://example.com/item/1'
        }
      },
      {
        title: 'fields.Title',
        status: 'fields.Status',
        assignee: 'fields.Owner',
        due: 'fields.DueDate',
        priority: 'fields.Priority',
        labels: 'fields.Labels',
        body: 'fields.Desc',
        link: 'fields.Link'
      }
    );
    expect(mapped.title).toBe('修复登录');
    expect(mapped.externalStatus).toBe('closed');
    expect(mapped.assignees).toEqual(['王五']);
    expect(mapped.dueAt).toBe('2026-12-31T10:00:00.000Z');
    expect(mapped.priority).toBe('high');
    expect(mapped.labels).toEqual(['bug', 'urgent']);
    expect(mapped.body).toBe('详细说明');
    expect(mapped.url).toBe('https://example.com/item/1');
  });

  it('normalizes statuses, priorities and due formats', () => {
    expect(applyFieldMapping({ s: '进行中', p: 1 }, { status: 's', priority: 'p' })).toMatchObject({
      externalStatus: 'open',
      priority: 'high'
    });
    expect(applyFieldMapping({ s: 'closed', p: 'P3' }, { status: 's', priority: 'p' })).toMatchObject({
      externalStatus: 'closed',
      priority: 'low'
    });
    const epochSec = applyFieldMapping({ due: 1798176000 }, { due: 'due' });
    expect(epochSec.dueAt).toBe(new Date(1798176000 * 1000).toISOString());
    const epochMs = applyFieldMapping({ due: 1798176000000 }, { due: 'due' });
    expect(epochMs.dueAt).toBe(new Date(1798176000000).toISOString());
    expect(applyFieldMapping({ due: 'not-a-date' }, { due: 'due' })).toEqual({ dueAt: null });
    expect(applyFieldMapping({ labels: 'a，b, c' }, { labels: 'labels' }).labels).toEqual(['a', 'b', 'c']);
  });

  it('skips empty mapping paths and missing values', () => {
    expect(applyFieldMapping({ title: 'x' }, {})).toEqual({});
    expect(applyFieldMapping({ title: 'x' }, { title: '   ', body: 'missing' })).toEqual({});
    expect(applyFieldMapping(null, { title: 'title' })).toEqual({});
  });
});
