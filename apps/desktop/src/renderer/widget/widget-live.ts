import { describeDraftDate } from '@cotast/core/date-format';
import type { TaskDto } from '@cotast/core';
import type { TodoItem } from '../fixtures/types';
import { PRIORITY_RANK } from '../lib/format';

const WIDGET_TASK_STATUSES = new Set<TaskDto['status']>(['todo', 'waiting_user', 'done']);

export function isTaskDueSoon(dueAt: string | null, now: Date = new Date()): boolean {
  if (!dueAt) return false;
  const due = Date.parse(dueAt);
  if (Number.isNaN(due)) return false;
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  return due <= endOfToday;
}

export function mapTaskToTodoItem(task: TaskDto, now: Date = new Date()): TodoItem | null {
  if (!WIDGET_TASK_STATUSES.has(task.status)) return null;
  const dueLabel = task.dueAt ? describeDraftDate(task.dueAt, now) : undefined;
  const waitingUser = task.status === 'waiting_user';
  return {
    id: task.id,
    title: task.title,
    done: task.status === 'done',
    priority: task.priority,
    ...(dueLabel ? { dueLabel } : {}),
    ...(task.assigneeAgentId ? { agentId: task.assigneeAgentId } : {}),
    ...(waitingUser ? { waitingUser: true } : {}),
    dueSoon: task.status !== 'done' && isTaskDueSoon(task.dueAt, now)
  };
}

export function mapTasksToTodoItems(tasks: readonly TaskDto[], now: Date = new Date()): TodoItem[] {
  return tasks
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((task) => mapTaskToTodoItem(task, now))
    .filter((item): item is TodoItem => item !== null);
}

export function sortTodoItems(items: readonly TodoItem[]): TodoItem[] {
  const open: TodoItem[] = [];
  const done: TodoItem[] = [];
  for (const item of items) {
    (item.done ? done : open).push(item);
  }
  open.sort(
    (a, b) =>
      Number(Boolean(b.waitingUser)) - Number(Boolean(a.waitingUser)) ||
      Number(Boolean(b.dueSoon)) - Number(Boolean(a.dueSoon)) ||
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
  );
  return [...open, ...done];
}

export function todoItemsFromTasks(tasks: readonly TaskDto[], now: Date = new Date()): TodoItem[] {
  return sortTodoItems(mapTasksToTodoItems(tasks, now));
}
