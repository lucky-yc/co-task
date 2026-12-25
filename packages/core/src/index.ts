export const APP_NAME = 'CoTast' as const;

export const TASK_STATUSES = [
  'todo',
  'in_progress',
  'waiting_acceptance',
  'done',
  'canceled'
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];
