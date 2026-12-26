import type { InboxFieldMapping } from '@cotask/core';

export interface MappedInboxFields {
  title?: string;
  externalStatus?: string;
  priority?: 'low' | 'medium' | 'high';
  assignees?: string[];
  labels?: string[];
  body?: string;
  url?: string;
  dueAt?: string | null;
}

export function resolveFieldPath(value: unknown, path: string): unknown {
  const trimmed = path.trim();
  if (trimmed === '') return undefined;
  const segments: string[] = [];
  const pattern = /([^.[\]]+)|\[(\d+)\]|\["([^"]+)"\]|\['([^']+)'\]/g;
  let match = pattern.exec(trimmed);
  while (match !== null) {
    const segment = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (segment !== undefined) segments.push(segment);
    match = pattern.exec(trimmed);
  }
  let current: unknown = value;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0) return undefined;
      current = current[index];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function asText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return undefined;
}

function asLabelList(value: unknown): string[] {
  if (Array.isArray(value)) {
    const out: string[] = [];
    for (const entry of value) {
      if (typeof entry === 'string') {
        if (entry.trim() !== '') out.push(entry.trim());
      } else if (typeof entry === 'number' || typeof entry === 'boolean') {
        out.push(String(entry));
      } else if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>;
        const label = asText(record.name ?? record.label ?? record.title ?? record.text);
        if (label !== undefined) out.push(label);
      }
    }
    return out;
  }
  if (typeof value === 'string') {
    return value
      .split(/[,，]/)
      .map((part) => part.trim())
      .filter((part) => part !== '');
  }
  return [];
}

function asAssigneeList(value: unknown): string[] {
  if (Array.isArray(value)) return asLabelList(value);
  if (typeof value === 'string') {
    const text = value.trim();
    return text === '' ? [] : [text];
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const name = asText(record.name ?? record.realname ?? record.login ?? record.displayName ?? record.account ?? record.id);
    return name !== undefined ? [name] : [];
  }
  return [];
}

function normalizeDueAt(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1_000_000_000_000 ? value * 1000 : value;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return undefined;
    const localMatch = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(trimmed);
    const candidate = localMatch
      ? `${localMatch[1]}-${localMatch[2]}-${localMatch[3]}T${localMatch[4]}:${localMatch[5]}:${localMatch[6]}+08:00`
      : trimmed;
    const ms = Date.parse(candidate);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  return null;
}

function normalizePriority(value: unknown): 'low' | 'medium' | 'high' | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value <= 0) return undefined;
    if (value <= 2) return 'high';
    if (value === 3) return 'medium';
    return 'low';
  }
  const text = asText(value)?.toLowerCase();
  if (text === undefined) return undefined;
  if (['high', 'urgent', 'critical', 'p0', 'p1', '高', '紧急', '1', '2'].includes(text)) return 'high';
  if (['medium', 'normal', 'p2', '中', '3'].includes(text)) return 'medium';
  if (['low', 'minor', 'p3', 'p4', '低', '4'].includes(text)) return 'low';
  return undefined;
}

function normalizeStatus(value: unknown): string | undefined {
  const text = asText(value);
  if (text === undefined) return undefined;
  const lowered = text.toLowerCase();
  if (['open', 'todo', 'doing', 'wait', 'active', '进行中', '待处理', '未开始', '未完成', '打开'].includes(lowered)) {
    return 'open';
  }
  if (['closed', 'done', 'cancel', 'cancelled', 'canceled', '已完成', '已关闭', '关闭'].includes(lowered)) {
    return 'closed';
  }
  return text;
}

export function applyFieldMapping(raw: unknown, mapping: InboxFieldMapping): MappedInboxFields {
  const out: MappedInboxFields = {};
  if (mapping.title !== undefined && mapping.title.trim() !== '') {
    const title = asText(resolveFieldPath(raw, mapping.title));
    if (title !== undefined) out.title = title.slice(0, 500);
  }
  if (mapping.status !== undefined && mapping.status.trim() !== '') {
    const status = normalizeStatus(resolveFieldPath(raw, mapping.status));
    if (status !== undefined) out.externalStatus = status;
  }
  if (mapping.assignee !== undefined && mapping.assignee.trim() !== '') {
    const assignees = asAssigneeList(resolveFieldPath(raw, mapping.assignee));
    if (assignees.length > 0) out.assignees = assignees.slice(0, 20);
  }
  if (mapping.due !== undefined && mapping.due.trim() !== '') {
    const due = normalizeDueAt(resolveFieldPath(raw, mapping.due));
    if (due !== undefined) out.dueAt = due;
  }
  if (mapping.priority !== undefined && mapping.priority.trim() !== '') {
    const priority = normalizePriority(resolveFieldPath(raw, mapping.priority));
    if (priority !== undefined) out.priority = priority;
  }
  if (mapping.labels !== undefined && mapping.labels.trim() !== '') {
    const resolved = resolveFieldPath(raw, mapping.labels);
    if (resolved !== undefined) out.labels = asLabelList(resolved).slice(0, 50);
  }
  if (mapping.body !== undefined && mapping.body.trim() !== '') {
    const body = asText(resolveFieldPath(raw, mapping.body));
    if (body !== undefined) out.body = body.slice(0, 100_000);
  }
  if (mapping.link !== undefined && mapping.link.trim() !== '') {
    const link = asText(resolveFieldPath(raw, mapping.link));
    if (link !== undefined) out.url = link.slice(0, 2000);
  }
  return out;
}
