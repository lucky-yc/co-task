import { describe, expect, it } from 'vitest';
import type { TaskDto } from '@cotast/core';
import { isTaskDueSoon, mapTasksToTodoItems, sortTodoItems, todoItemsFromTasks } from '../../src/renderer/widget/widget-live';

const NOW = new Date('2026-12-25T09:00:00');

function task(overrides: Partial<TaskDto> & Pick<TaskDto, 'id' | 'title'>): TaskDto {
  return {
    workspaceId: 'ws_test',
    projectId: null,
    description: null,
    status: 'todo',
    blockReason: null,
    priority: 'medium',
    dueAt: null,
    assigneeAgentId: null,
    sessionId: null,
    sourceType: 'manual',
    sourceRef: null,
    createdBy: null,
    acceptanceCriteria: [],
    acceptanceMethod: null,
    sortOrder: 0,
    createdAt: '2026-12-25T08:00:00.000Z',
    updatedAt: '2026-12-25T08:00:00.000Z',
    ...overrides
  };
}

describe('widget live todo mapping', () => {
  it('includes todo, waiting_user and done while hiding in-progress task states', () => {
    const items = mapTasksToTodoItems(
      [
        task({ id: 't_todo', title: '提交周报', sortOrder: 2 }),
        task({ id: 't_wait', title: '等你确认权限', status: 'waiting_user', sortOrder: 1 }),
        task({ id: 't_done', title: '归档', status: 'done', sortOrder: 3 }),
        task({ id: 't_progress', title: '运行中', status: 'in_progress' }),
        task({ id: 't_accept', title: '待验收', status: 'waiting_acceptance' }),
        task({ id: 't_canceled', title: '已取消', status: 'canceled' })
      ],
      NOW
    );
    expect(items.map((item) => item.id)).toEqual(['t_wait', 't_todo', 't_done']);
    expect(items[0]).toMatchObject({ waitingUser: true, done: false });
    expect(items[1]?.done).toBe(false);
    expect(items[1]?.waitingUser).toBeUndefined();
    expect(items[2]).toMatchObject({ done: true });
  });

  it('maps due labels and flags only unfinished tasks due by end of today', () => {
    const dueToday = new Date(2026, 11, 25, 20, 0).toISOString();
    const dueTomorrow = new Date(2026, 11, 26, 10, 0).toISOString();
    const overdue = new Date(2026, 11, 24, 18, 0).toISOString();
    const items = mapTasksToTodoItems(
      [
        task({ id: 'due_today', title: '当天', dueAt: dueToday }),
        task({ id: 'due_tomorrow', title: '明天', dueAt: dueTomorrow }),
        task({ id: 'overdue', title: '逾期', dueAt: overdue }),
        task({ id: 'done_overdue', title: '已完成逾期', dueAt: overdue, status: 'done' })
      ],
      NOW
    );
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get('due_today')).toMatchObject({ dueLabel: '今天 20:00', dueSoon: true });
    expect(byId.get('due_tomorrow')).toMatchObject({ dueLabel: '明天 10:00', dueSoon: false });
    expect(byId.get('overdue')).toMatchObject({ dueSoon: true });
    expect(byId.get('done_overdue')).toMatchObject({ done: true, dueSoon: false });
    expect(isTaskDueSoon(null, NOW)).toBe(false);
    expect(isTaskDueSoon('not-a-date', NOW)).toBe(false);
  });

  it('shares widget ordering: waiting_user, then due-soon and priority, with done items last', () => {
    const dueToday = new Date(2026, 11, 25, 20, 0).toISOString();
    const dueTomorrow = new Date(2026, 11, 26, 10, 0).toISOString();
    const items = todoItemsFromTasks(
      [
        task({ id: 't_low_today', title: '低优先当天', priority: 'low', dueAt: dueToday, sortOrder: 0 }),
        task({ id: 't_high_later', title: '高优先明天', priority: 'high', dueAt: dueTomorrow, sortOrder: 1 }),
        task({ id: 't_wait', title: '等你回复', status: 'waiting_user', priority: 'low', sortOrder: 2 }),
        task({ id: 't_high_today', title: '高优先当天', priority: 'high', dueAt: dueToday, sortOrder: 3 }),
        task({ id: 't_done', title: '已完成', status: 'done', priority: 'high', dueAt: dueToday, sortOrder: 4 }),
        task({ id: 't_med_today', title: '中优先当天', priority: 'medium', dueAt: dueToday, sortOrder: 5 })
      ],
      NOW
    );
    expect(items.map((item) => item.id)).toEqual([
      't_wait',
      't_high_today',
      't_med_today',
      't_low_today',
      't_high_later',
      't_done'
    ]);
    expect(sortTodoItems([...items].reverse()).map((item) => item.id)).toEqual(items.map((item) => item.id));
  });
});
