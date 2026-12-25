import { z } from 'zod';
import { isoDateTimeStringSchema, taskDtoSchema, taskPrioritySchema, type TaskPriority } from './tasks.js';

export const TASK_DRAFT_SOURCES = ['llm', 'fallback'] as const;
export type TaskDraftSource = (typeof TASK_DRAFT_SOURCES)[number];

export const DRAFT_LLM_STATUSES = ['ok', 'failed', 'skipped'] as const;
export type DraftLlmStatus = (typeof DRAFT_LLM_STATUSES)[number];

export const DRAFT_CONFIDENCES = ['high', 'medium', 'low'] as const;
export type DraftConfidence = (typeof DRAFT_CONFIDENCES)[number];

export const DRAFT_PARSE_MODES = ['auto', 'local'] as const;
export type DraftParseMode = (typeof DRAFT_PARSE_MODES)[number];

export const TASK_CAPTURE_METHODS = ['manual', 'nl', 'widget'] as const;
export type TaskCaptureMethod = (typeof TASK_CAPTURE_METHODS)[number];

export const LLM_DEFAULT_TIMEOUT_MS = 4000;
export const DRAFT_MAX_TEXT_LENGTH = 2000;
export const DRAFT_MAX_TITLE_LENGTH = 200;
export const DRAFT_MAX_HINTS = 20;

const DRAFT_MAX_HINT_LENGTH = 300;
const DRAFT_MAX_MENTION_LENGTH = 80;

function truncateHintText(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function normalizeHints(values: readonly string[]): string[] {
  const normalized: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    normalized.push(truncateHintText(trimmed, DRAFT_MAX_HINT_LENGTH));
    if (normalized.length >= DRAFT_MAX_HINTS) break;
  }
  return normalized;
}

export const taskDraftSourceSchema = z.enum(TASK_DRAFT_SOURCES);
export const draftLlmStatusSchema = z.enum(DRAFT_LLM_STATUSES);
export const draftConfidenceSchema = z.enum(DRAFT_CONFIDENCES);
export const draftParseModeSchema = z.enum(DRAFT_PARSE_MODES);
export const taskCaptureMethodSchema = z.enum(TASK_CAPTURE_METHODS);

const nonEmptyString = z.string().trim().min(1);
const boundedLine = z.string().trim().min(1).max(300);

export const draftLlmMetaSchema = z
  .object({
    status: draftLlmStatusSchema,
    message: z.string().max(300).nullable()
  })
  .strict();
export type DraftLlmMeta = z.infer<typeof draftLlmMetaSchema>;

export const taskDraftSchema = z
  .object({
    rawText: z.string().trim().min(1).max(DRAFT_MAX_TEXT_LENGTH),
    title: z.string().trim().min(1).max(DRAFT_MAX_TITLE_LENGTH),
    description: z.string().max(8000).nullable(),
    priority: taskPrioritySchema,
    dueAt: isoDateTimeStringSchema.nullable(),
    projectId: nonEmptyString.nullable(),
    suggestedAgentId: nonEmptyString.nullable(),
    acceptanceCriteria: z.array(boundedLine).max(30),
    subtasks: z.array(boundedLine).max(30),
    confidence: draftConfidenceSchema,
    hints: z.array(z.string().max(300)).max(DRAFT_MAX_HINTS),
    source: taskDraftSourceSchema,
    llm: draftLlmMetaSchema
  })
  .strict();
export type TaskDraft = z.infer<typeof taskDraftSchema>;

export const draftParseInputSchema = z
  .object({
    text: z.string().trim().min(1).max(DRAFT_MAX_TEXT_LENGTH),
    mode: draftParseModeSchema.optional(),
    captureMethod: taskCaptureMethodSchema.optional()
  })
  .strict();
export type DraftParseInput = z.infer<typeof draftParseInputSchema>;

export const draftParseOutputSchema = z
  .object({
    draft: taskDraftSchema,
    usageId: nonEmptyString.nullable()
  })
  .strict();
export type DraftParseOutput = z.infer<typeof draftParseOutputSchema>;

export const draftCreateTaskInputSchema = z
  .object({
    draft: taskDraftSchema,
    idempotencyKey: z.string().trim().min(1).max(128),
    captureMethod: taskCaptureMethodSchema.optional()
  })
  .strict();
export type DraftCreateTaskInput = z.infer<typeof draftCreateTaskInputSchema>;

export const draftCreateTaskOutputSchema = z
  .object({
    task: taskDtoSchema,
    created: z.boolean()
  })
  .strict();
export type DraftCreateTaskOutput = z.infer<typeof draftCreateTaskOutputSchema>;

export const llmStatusSchema = z
  .object({
    configured: z.boolean(),
    provider: z.string().min(1).nullable(),
    model: z.string().min(1).nullable(),
    endpointHost: z.string().min(1).nullable(),
    timeoutMs: z.number().int().positive()
  })
  .strict();
export type LlmStatus = z.infer<typeof llmStatusSchema>;

export interface DraftProjectOption {
  id: string;
  name: string;
}

export interface DraftAgentOption {
  id: string;
  name: string;
  description?: string | null;
}

export interface DraftContext {
  projects: readonly DraftProjectOption[];
  agents: readonly DraftAgentOption[];
  now?: Date;
}

export interface LocalDraftFields {
  title: string;
  description: string | null;
  priority: TaskPriority;
  dueAt: string | null;
  projectId: string | null;
  suggestedAgentId: string | null;
  acceptanceCriteria: string[];
  subtasks: string[];
  hints: string[];
}

export const llmDraftOutputSchema = z.object({
  title: z.string().max(DRAFT_MAX_TITLE_LENGTH).optional().nullable(),
  description: z.string().max(8000).optional().nullable(),
  priority: taskPrioritySchema.optional().nullable(),
  dueAt: z.string().max(80).optional().nullable(),
  projectId: z.string().max(200).optional().nullable(),
  suggestedAgentId: z.string().max(200).optional().nullable(),
  acceptanceCriteria: z.array(z.string().max(300)).max(30).optional().nullable(),
  subtasks: z.array(z.string().max(300)).max(30).optional().nullable(),
  confidence: draftConfidenceSchema.optional().nullable(),
  hints: z.array(z.string().max(300)).max(DRAFT_MAX_HINTS).optional().nullable()
});
export type LlmDraftOutput = z.infer<typeof llmDraftOutputSchema>;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function clampDate(year: number, month: number, day: number, hours: number, minutes: number): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }
  const date = new Date(year, month - 1, day, hours, minutes, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

const PERIOD_TEXT = '上午|早上|早晨|中午|下午|晚上|今晚|傍晚';
const DAY_WORD_TEXT = '今天|今日|明天|明日|后天';
const DAY_OR_PERIOD_TEXT = `${DAY_WORD_TEXT}|${PERIOD_TEXT}`;
const CLOCK_TEXT_PATTERN = '\\d{1,2}(?:\\s*[:：]\\s*\\d{2}|\\s*点(?:\\s*(?:半|[0-5]?\\d)\\s*分?)?)';
const TIME_TEXT_PATTERN = `(?:${PERIOD_TEXT}\\s*)?${CLOCK_TEXT_PATTERN}`;

function relativeDayOffset(token: string | undefined): number {
  if (token === '明天' || token === '明日') return 1;
  if (token === '后天') return 2;
  return 0;
}

function applyPeriodModifier(hours: number, modifier: string | undefined): number {
  let value = hours;
  if (!modifier) return value;
  if ((modifier === '下午' || modifier === '晚上' || modifier === '今晚' || modifier === '傍晚') && value < 12) {
    value += 12;
  } else if ((modifier === '上午' || modifier === '早上' || modifier === '早晨') && value === 12) {
    value = 0;
  }
  return value;
}

function parseExplicitTime(text: string): { hours: number; minutes: number } | null {
  const colon = new RegExp(`(${PERIOD_TEXT})?\\s*(\\d{1,2})\\s*[:：]\\s*(\\d{2})`).exec(text);
  if (colon) {
    const hours = applyPeriodModifier(Number(colon[2]), colon[1]);
    const minutes = Number(colon[3]);
    if (hours > 23 || minutes > 59) return null;
    return { hours, minutes };
  }
  const dian = new RegExp(`(${PERIOD_TEXT})?\\s*(\\d{1,2})\\s*点(?:\\s*(半|[0-5]?\\d)\\s*分?)?`).exec(text);
  if (!dian) return null;
  const hours = applyPeriodModifier(Number(dian[2]), dian[1]);
  const minutes = dian[3] === '半' ? 30 : dian[3] !== undefined ? Number(dian[3]) : 0;
  if (hours > 23 || minutes > 59) return null;
  return { hours, minutes };
}

/**
 * Rules-based date phrase parser used for the immediate local draft and as the
 * fallback whenever the configured LLM is unavailable, slow or returns junk.
 * Dates are interpreted in the host's local timezone.
 */
function resolveDueDate(base: Date, offset: number, hours: number, minutes: number): string {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset, hours, minutes, 0, 0).toISOString();
}

export function parseLocalDueAt(raw: string, now: Date = new Date()): string | null {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const day = now.getDate();
  const todayStart = new Date(year, now.getMonth(), now.getDate(), 0, 0, 0, 0);

  const absolute = /(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:日|号)?(?:的?(今天|今日|明天|明日|后天))?/.exec(raw);
  if (absolute) {
    const base = clampDate(Number(absolute[1]), Number(absolute[2]), Number(absolute[3]), 0, 0);
    if (!base) return null;
    const explicit = parseExplicitTime(raw);
    return resolveDueDate(
      base,
      relativeDayOffset(absolute[4]),
      explicit ? explicit.hours : 18,
      explicit ? explicit.minutes : 0
    );
  }

  const monthDay = /(\d{1,2})月(\d{1,2})[日号](?:的?(今天|今日|明天|明日|后天))?/.exec(raw);
  if (monthDay) {
    const targetMonth = Number(monthDay[1]);
    const targetDay = Number(monthDay[2]);
    let base = clampDate(year, targetMonth, targetDay, 0, 0);
    if (!base) return null;
    if (base.getTime() < todayStart.getTime()) {
      base = clampDate(year + 1, targetMonth, targetDay, 0, 0);
      if (!base) return null;
    }
    const explicit = parseExplicitTime(raw);
    return resolveDueDate(
      base,
      relativeDayOffset(monthDay[3]),
      explicit ? explicit.hours : 18,
      explicit ? explicit.minutes : 0
    );
  }

  const weekday = /(下周|本周|这周|周|星期)([一二三四五六日天])/.exec(raw);
  if (weekday) {
    const targetMap: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
    const targetDay = targetMap[weekday[2] ?? ''];
    if (targetDay !== undefined) {
      const today = new Date(year, month - 1, day);
      const todayMon = (today.getDay() + 6) % 7;
      const targetMon = (targetDay + 6) % 7;
      let delta = targetMon - todayMon;
      if (weekday[1] === '下周') delta += 7;
      if (weekday[1] !== '下周' && delta < 0) delta += 7;
      const explicit = parseExplicitTime(raw);
      const target = new Date(
        year,
        month - 1,
        day + delta,
        explicit ? explicit.hours : 18,
        explicit ? explicit.minutes : 0,
        0,
        0
      );
      return target.toISOString();
    }
  }

  const dayWord = /(今天|今日|明天|明日|后天|今晚)/.exec(raw);
  if (dayWord) {
    const token = dayWord[1] ?? '';
    const explicit = parseExplicitTime(raw);
    const defaultHours = token === '今晚' ? 20 : 18;
    const target = new Date(
      year,
      month - 1,
      day + relativeDayOffset(token),
      explicit ? explicit.hours : defaultHours,
      explicit ? explicit.minutes : 0,
      0,
      0
    );
    return target.toISOString();
  }

  const timeOnly = parseExplicitTime(raw);
  if (timeOnly) {
    const target = clampDate(year, month, day, timeOnly.hours, timeOnly.minutes);
    return target ? target.toISOString() : null;
  }
  return null;
}

function matchProject(
  raw: string,
  projects: readonly DraftProjectOption[]
): { projectId: string | null; cleaned: string; unmatchedTokens: string[] } {
  let cleaned = raw;
  let projectId: string | null = null;
  const unmatched: string[] = [];
  const tokens = [...raw.matchAll(/(^|\s)@([^\s@]+)/g)];
  for (const match of tokens) {
    const token = (match[2] ?? '').trim();
    if (!token) continue;
    const lowered = token.toLowerCase();
    const matched =
      projects.find((project) => project.id.toLowerCase() === lowered) ??
      projects.find((project) => project.name.toLowerCase() === lowered) ??
      projects.find((project) => project.name.toLowerCase().includes(lowered)) ??
      projects.find((project) => lowered.includes(project.name.toLowerCase()));
    if (matched) {
      projectId = projectId ?? matched.id;
      cleaned = cleaned.replace(match[0], match[1] ?? '');
    } else {
      unmatched.push(token);
    }
  }
  return { projectId, cleaned: cleaned.replace(/\s+/g, ' ').trim(), unmatchedTokens: unmatched };
}

export function buildLocalDraftFields(raw: string, context: DraftContext): LocalDraftFields {
  const now = context.now ?? new Date();
  let priority: TaskPriority = 'medium';
  let title = raw.trim();
  const hints: string[] = [];

  if (/[!！]\s*(高|紧急|加急)/.test(title)) {
    priority = 'high';
    title = title.replace(/[!！]\s*(高|紧急|加急)/g, '');
  } else if (/[!！]\s*低/.test(title)) {
    priority = 'low';
    title = title.replace(/[!！]\s*低/g, '');
  } else if (/加急|尽快|紧急/.test(title)) {
    priority = 'high';
  } else if (/不急|低优先/.test(title)) {
    priority = 'low';
  }

  const projectMatch = matchProject(title, context.projects);
  title = projectMatch.cleaned;
  title = title
    .replace(
      new RegExp(
        `\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}(?:日|号)?(?:的?(?:${DAY_WORD_TEXT}))?(?:[ T]?\\s*${TIME_TEXT_PATTERN})?`,
        'g'
      ),
      ' '
    )
    .replace(
      new RegExp(`\\d{1,2}月\\d{1,2}[日号](?:的?(?:${DAY_WORD_TEXT}))?(?:\\s*${TIME_TEXT_PATTERN})?`, 'g'),
      ' '
    )
    .replace(new RegExp(`(?:${DAY_OR_PERIOD_TEXT})(?:\\s*${CLOCK_TEXT_PATTERN})?`, 'g'), ' ')
    .replace(
      new RegExp(`(?:下周|本周|这周|周|星期)[一二三四五六日天](?:\\s*${TIME_TEXT_PATTERN})?`, 'g'),
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
  for (const token of projectMatch.unmatchedTokens) {
    const label = truncateHintText(token, DRAFT_MAX_MENTION_LENGTH);
    hints.push(`未找到项目「${label}」，已忽略 @ 标记`);
  }

  const dueAt = parseLocalDueAt(raw, now);
  if (!dueAt && /今天|明天|后天|本周|下周|周[一二三四五六日天]|星期|上午|下午|晚上/.test(raw)) {
    hints.push('日期表达无法解析，未设置截止时间');
  }

  const normalizedTitle = title.replace(/\s+/g, ' ').trim().slice(0, DRAFT_MAX_TITLE_LENGTH);
  return {
    title: normalizedTitle.length > 0 ? normalizedTitle : raw.trim().slice(0, DRAFT_MAX_TITLE_LENGTH),
    description: null,
    priority,
    dueAt,
    projectId: projectMatch.projectId,
    suggestedAgentId: null,
    acceptanceCriteria: [],
    subtasks: [],
    hints: normalizeHints(hints)
  };
}

export function buildFallbackDraft(
  raw: string,
  context: DraftContext,
  llm: DraftLlmMeta
): TaskDraft {
  const local = buildLocalDraftFields(raw, context);
  const hints = [...local.hints];
  if (llm.status === 'skipped' && llm.message) hints.push(llm.message);
  if (llm.status === 'failed') hints.push(llm.message ?? '模型调用失败，已使用本地规则草稿');
  return {
    rawText: raw.trim(),
    title: local.title,
    description: local.description,
    priority: local.priority,
    dueAt: local.dueAt,
    projectId: local.projectId,
    suggestedAgentId: local.suggestedAgentId,
    acceptanceCriteria: local.acceptanceCriteria,
    subtasks: local.subtasks,
    confidence: local.dueAt || local.projectId ? 'medium' : 'low',
    hints: normalizeHints(hints),
    source: 'fallback',
    llm
  };
}

export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? (fenced[1] ?? '').trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error('LLM 返回内容不是合法 JSON');
  }
}

export function mergeLlmDraft(
  raw: string,
  context: DraftContext,
  output: LlmDraftOutput
): TaskDraft {
  const local = buildLocalDraftFields(raw, context);
  const hints = [...local.hints];
  const projectIds = new Set(context.projects.map((project) => project.id));
  const agentIds = new Set(context.agents.map((agent) => agent.id));

  const title = (output.title ?? '').trim().slice(0, DRAFT_MAX_TITLE_LENGTH) || local.title;
  let description: string | null = local.description;
  if (output.description !== undefined && output.description !== null) {
    const trimmed = output.description.trim();
    description = trimmed.length > 0 ? trimmed.slice(0, 8000) : null;
  }

  let dueAt = local.dueAt;
  if (output.dueAt !== undefined && output.dueAt !== null) {
    const trimmed = output.dueAt.trim();
    if (trimmed.length === 0) {
      dueAt = local.dueAt;
    } else {
      const timestamp = Date.parse(trimmed);
      if (Number.isNaN(timestamp)) {
        hints.push('模型返回的截止时间无效，已忽略');
      } else {
        dueAt = new Date(timestamp).toISOString();
      }
    }
  }

  let projectId = local.projectId;
  if (output.projectId !== undefined && output.projectId !== null) {
    if (output.projectId.trim().length === 0) {
      projectId = local.projectId;
    } else if (projectIds.has(output.projectId)) {
      projectId = output.projectId;
    } else {
      hints.push('模型建议的项目不在当前工作区，已忽略');
    }
  }

  let suggestedAgentId: string | null = local.suggestedAgentId;
  if (output.suggestedAgentId !== undefined && output.suggestedAgentId !== null) {
    if (output.suggestedAgentId.trim().length === 0) {
      suggestedAgentId = local.suggestedAgentId;
    } else if (agentIds.has(output.suggestedAgentId)) {
      suggestedAgentId = output.suggestedAgentId;
    } else {
      hints.push('模型建议的智能体不在当前工作区，已忽略');
    }
  }

  const cleanList = (values: readonly string[] | null | undefined): string[] =>
    (values ?? []).map((value) => value.trim()).filter((value) => value.length > 0).slice(0, 30);

  const acceptanceCriteria = output.acceptanceCriteria
    ? cleanList(output.acceptanceCriteria)
    : local.acceptanceCriteria;
  const subtasks = output.subtasks ? cleanList(output.subtasks) : local.subtasks;
  const modelHints = normalizeHints(output.hints ?? []);

  return {
    rawText: raw.trim(),
    title,
    description,
    priority: output.priority ?? local.priority,
    dueAt,
    projectId,
    suggestedAgentId,
    acceptanceCriteria,
    subtasks,
    confidence: output.confidence ?? 'medium',
    hints: normalizeHints([...hints, ...modelHints]),
    source: 'llm',
    llm: { status: 'ok', message: null }
  };
}

export const CAPTURE_METADATA_KEYS = {
  captureMethod: 'captureMethod',
  draftId: 'draftId',
  subtasks: 'subtasks',
  llmSource: 'llmSource'
} as const;

export function captureCreatedBy(method: TaskCaptureMethod): Record<string, unknown> {
  return { type: 'user', [CAPTURE_METADATA_KEYS.captureMethod]: method };
}

export function captureSourceRef(
  method: TaskCaptureMethod,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return { [CAPTURE_METADATA_KEYS.captureMethod]: method, ...extra };
}

export function describeDraftDate(iso: string | null, now: Date = new Date()): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diff = Math.round((startTarget - startToday) / 86_400_000);
  if (diff === 0) return `今天 ${time}`;
  if (diff === 1) return `明天 ${time}`;
  if (diff === 2) return `后天 ${time}`;
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`;
}
