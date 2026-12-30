import type { CostEntry, Priority, TaskStatus } from '../fixtures/types';

const numberFormatter = new Intl.NumberFormat('zh-CN');

export function formatNumber(value: number): string {
  return numberFormatter.format(Math.round(value));
}

export function formatCurrencyAmount(amount: number, currency: string): string {
  let fixed: string;
  if (amount >= 100) {
    fixed = amount.toFixed(0);
  } else if (amount >= 1 || amount === 0) {
    fixed = amount.toFixed(2);
  } else if (amount >= 0.01) {
    fixed = amount.toFixed(4);
  } else if (amount >= 0.0001) {
    fixed = amount.toFixed(6);
  } else {
    fixed = amount.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
  }
  return `${currency} ${fixed}`;
}

export interface CurrencySum {
  currency: string;
  amount: number;
}

export function groupCosts(costs: CostEntry[]): CurrencySum[] {
  const map = new Map<string, number>();
  for (const cost of costs) {
    map.set(cost.currency, (map.get(cost.currency) ?? 0) + cost.amount);
  }
  return [...map.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 }));
}

export function formatCurrencySums(sums: CurrencySum[]): string {
  if (sums.length === 0) {
    return '未上报';
  }
  return sums.map((item) => formatCurrencyAmount(item.amount, item.currency)).join(' · ');
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '—';
  }
  if (ms < 1000) {
    return `${Math.round(ms)} 毫秒`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)} 秒`;
  }
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes} 分 ${seconds} 秒`;
}

export function formatTimestampLabel(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const pad2 = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatMonthDayTimeLabel(value: string | number | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const pad2 = (part: number) => String(part).padStart(2, '0');
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio)) {
    return '—';
  }
  return `${Math.round(ratio * 100)}%`;
}

export const PRIORITY_LABEL: Record<Priority, string> = {
  high: '高',
  medium: '中',
  low: '低'
};

export const PRIORITY_RANK: Record<Priority, number> = {
  high: 0,
  medium: 1,
  low: 2
};

export type BadgeToneName = 'neutral' | 'accent' | 'amber' | 'blue' | 'green' | 'red';

export interface TaskStatusMeta {
  status: TaskStatus;
  label: string;
  hint: string;
  tone: BadgeToneName;
}

/** Board columns follow the task state machine in proposal §4.1.1. */
export const TASK_STATUS_META: TaskStatusMeta[] = [
  { status: 'todo', label: '未执行', hint: '待开始或待派发', tone: 'neutral' },
  { status: 'in_progress', label: '执行中', hint: '含「等你回复」阻塞子状态', tone: 'blue' },
  { status: 'waiting_acceptance', label: '待验收', hint: '智能体已提交结果', tone: 'amber' },
  { status: 'done', label: '已完成', hint: '已验收或人工勾选', tone: 'green' },
  { status: 'canceled', label: '已取消', hint: '不再执行', tone: 'neutral' }
];

export function taskStatusLabel(status: TaskStatus): string {
  if (status === 'waiting_user') {
    return '执行中 · 等你回复';
  }
  return TASK_STATUS_META.find((item) => item.status === status)?.label ?? status;
}

export function taskStatusTone(status: TaskStatus): BadgeToneName {
  if (status === 'waiting_user') {
    return 'amber';
  }
  return TASK_STATUS_META.find((item) => item.status === status)?.tone ?? 'neutral';
}

export const TASK_SOURCE_ICON: Record<string, string> = {
  manual: '手动',
  nl: '一句话',
  inbox: '收件箱',
  agent: '智能体',
  proactive: '主动创建'
};
