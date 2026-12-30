import { sessionEventPayloadSchemas } from '@cotask/core';
import type {
  AgentCommand,
  AgentDto,
  InboxItemDto,
  McpAuditRecord,
  McpAuditStatus,
  McpToolName,
  ProjectDto,
  SessionDto,
  SessionEventEnvelope,
  SessionEventPayloads,
  SessionEventType,
  SessionStatus as CoreSessionStatus,
  SourceDto,
  TaskDto
} from '@cotask/core';
import type { AvatarTone } from '@cotask/ui';
import { formatNumber, formatTimestampLabel } from './lib/format';
import type {
  Agent,
  AuditRecord,
  CapabilityKey,
  HealthStatus,
  InboxItem,
  InboxSource,
  InboxSourceId,
  PermissionRisk,
  Priority,
  Project,
  ProactiveDraft,
  Session,
  SessionStatus,
  Task,
  TaskSourceType,
  TimelineAttachment,
  TimelineItem,
  ToolName,
  ToolStatus,
  UsageReporting
} from './fixtures/types';

const AVATAR_TONES: readonly string[] = ['jade', 'ochre', 'slate', 'plum', 'teal', 'rose'];
const TONE_ALIASES: Record<string, AvatarTone> = {
  amber: 'ochre',
  ink: 'slate',
  crimson: 'rose',
  violet: 'plum'
};

const SOURCE_IDS: readonly InboxSourceId[] = ['zentao', 'github'];

function mapInboxSourceId(sourceId: string, pluginId: string): InboxSourceId {
  if ((SOURCE_IDS as readonly string[]).includes(sourceId)) return sourceId as InboxSourceId;
  if (pluginId === 'github-issues' || pluginId === 'github') return 'github';
  return 'zentao';
}

export function describeSourceError(code: string, message?: string): string {
  const label =
    code === 'auth_expired'
      ? '认证失败，请检查账号密码或令牌后重试'
      : code === 'rate_limited'
        ? '触发限流，稍后会自动重试'
        : code === 'network'
          ? '网络不可达或出网被拦截'
          : code === 'schema_mismatch'
            ? '外部返回格式不符合预期'
            : '同步失败，请检查数据源配置';
  const detail = message && message.trim() ? `（${message.trim().slice(0, 120)}）` : '';
  return `${label}${detail} [${code}]`;
}

export function mapSourceDto(dto: SourceDto, now = Date.now()): InboxSource {
  const mapping: Record<string, string> = {};
  for (const [key, value] of Object.entries(dto.fieldMapping)) {
    if (typeof value === 'string' && value.trim()) mapping[key] = value.trim();
  }
  return {
    id: mapInboxSourceId(dto.id, dto.pluginId),
    name: dto.name,
    pluginId: dto.pluginId,
    status:
      dto.status === 'error'
        ? 'error'
        : dto.status === 'paused'
          ? 'paused'
          : dto.status === 'idle'
            ? 'idle'
            : 'synced',
    lastSyncLabel:
      dto.status === 'syncing'
        ? '同步中…'
        : dto.lastSyncAt
          ? formatRelativeLabel(dto.lastSyncAt, now)
          : '尚未同步',
    ...(dto.lastError
      ? {
          errorMessage: describeSourceError(dto.lastError.code, dto.lastError.message),
          lastErrorCode: dto.lastError.code
        }
      : {}),
    pausedFromError: dto.pausedFromError,
    config: dto.config,
    secretKeys: dto.secretKeys,
    secretConfigured: dto.secretConfigured,
    allowLoopback: dto.allowLoopback,
    allowPrivateNetwork: dto.allowPrivateNetwork,
    fieldMapping: mapping,
    pollIntervalSec: dto.pollIntervalSec
  };
}

const INBOX_ITEM_TYPES = new Set(['bug', 'story', 'issue', 'pr', 'task']);

export function mapInboxItemDto(dto: InboxItemDto, now = Date.now()): InboxItem {
  let urlLabel = '无外部链接';
  if (dto.url) {
    try {
      urlLabel = new URL(dto.url).hostname || dto.url;
    } catch {
      urlLabel = dto.url;
    }
  }
  const priority: Priority =
    dto.priority === 'high' || dto.priority === 'low' || dto.priority === 'medium' ? dto.priority : 'medium';
  return {
    id: dto.id,
    sourceId: mapInboxSourceId(dto.sourceId, dto.pluginId),
    externalId: dto.externalId,
    type: (INBOX_ITEM_TYPES.has(dto.type) ? dto.type : 'issue') as InboxItem['type'],
    title: dto.title,
    body: dto.body ?? '',
    urlLabel,
    externalStatus: dto.externalStatus ?? '未知',
    priority,
    assignees: dto.assignees,
    labels: dto.labels,
    receivedLabel: formatRelativeLabel(dto.receivedAt, now) || '刚刚',
    status: dto.ignoredAt ? 'ignored' : dto.convertedTaskId ? 'converted' : 'unread',
    ...(dto.convertedTaskId ? { convertedTaskId: dto.convertedTaskId } : {})
  };
}

export function mapProjectDto(dto: ProjectDto): Project {
  const raw = dto.color ?? '';
  const tone: AvatarTone = AVATAR_TONES.includes(raw)
    ? (raw as AvatarTone)
    : (TONE_ALIASES[raw] ?? 'jade');
  return { id: dto.id, name: dto.name, tone };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function parseTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return null;
  return new Date(timestamp);
}

function formatDateTime(date: Date, now: Date): string {
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${time}`;
}

export function formatRelativeLabel(value: string | null | undefined, now = Date.now()): string {
  const date = parseTime(value);
  if (!date) return '';
  const diff = now - date.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return formatDateTime(date, new Date(now));
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function formatDueLabel(iso: string | null | undefined, now = new Date()): string | undefined {
  const date = parseTime(iso);
  if (!date) return undefined;
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const dayDiff = Math.round((startOfDay(date) - startOfDay(now)) / 86_400_000);
  if (dayDiff === 0) return `今天 ${time}`;
  if (dayDiff === 1) return `明天 ${time}`;
  if (dayDiff === -1) return `昨天 ${time}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

export function isDueSoon(iso: string | null | undefined, now = Date.now()): boolean {
  const date = parseTime(iso);
  if (!date) return false;
  const diff = date.getTime() - now;
  return diff > 0 && diff <= 48 * 3_600_000;
}

export function parseDueLabelToIso(label: string | undefined, now = new Date()): string | undefined {
  if (!label) return undefined;
  const trimmed = label.trim();
  if (!trimmed) return undefined;
  const relative = /^(今天|明天|后天)\s*(\d{1,2})[:：](\d{2})$/.exec(trimmed);
  if (relative) {
    const offset = relative[1] === '今天' ? 0 : relative[1] === '明天' ? 1 : 2;
    const hours = Number(relative[2]);
    const minutes = Number(relative[3]);
    if (hours > 23 || minutes > 59) return undefined;
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hours, minutes, 0, 0);
    return date.toISOString();
  }
  const weekday = /^(本周|这周|下周|周|星期)([一二三四五六日天])(?:\s*(\d{1,2})[:：](\d{2}))?$/.exec(trimmed);
  if (weekday) {
    const targetMap: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
    const targetDay = targetMap[weekday[2] ?? ''];
    if (targetDay === undefined) return undefined;
    const hours = weekday[3] !== undefined ? Number(weekday[3]) : 18;
    const minutes = weekday[4] !== undefined ? Number(weekday[4]) : 0;
    if (hours > 23 || minutes > 59) return undefined;
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayMon = (today.getDay() + 6) % 7;
    const targetMon = (targetDay + 6) % 7;
    let delta = targetMon - todayMon;
    if (weekday[1] === '下周') {
      delta += 7;
    } else if (weekday[1] !== '本周' && weekday[1] !== '这周' && delta < 0) {
      delta += 7;
    }
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + delta, hours, minutes, 0, 0);
    return date.toISOString();
  }
  const absolute = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2})[:：](\d{2}))?$/.exec(trimmed);
  if (absolute) {
    const year = Number(absolute[1]);
    const month = Number(absolute[2]);
    const day = Number(absolute[3]);
    const hours = absolute[4] !== undefined ? Number(absolute[4]) : 9;
    const minutes = absolute[5] !== undefined ? Number(absolute[5]) : 0;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hours > 23 || minutes > 59) return undefined;
    const date = new Date(year, month - 1, day, hours, minutes, 0, 0);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return undefined;
    return date.toISOString();
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    return new Date(parsed).toISOString();
  }
  return undefined;
}

export function formatShortDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

const CORE_SESSION_STATUS: Record<CoreSessionStatus, SessionStatus> = {
  starting: 'starting',
  active: 'running',
  waiting_user: 'waiting_user',
  idle: 'idle',
  error: 'error',
  closed: 'completed'
};

export function mapSessionStatus(status: CoreSessionStatus): SessionStatus {
  return CORE_SESSION_STATUS[status];
}

export function mapSessionDto(dto: SessionDto, now = Date.now()): Session {
  const status = mapSessionStatus(dto.status);
  const summary = dto.summary ?? '';
  const usageIn = dto.usage;
  const configuredModel =
    typeof dto.model === 'string' && dto.model.trim().length > 0 ? dto.model.trim() : undefined;
  const model =
    configuredModel ??
    (typeof usageIn.model === 'string' && usageIn.model.trim() ? usageIn.model : undefined);
  const costs =
    usageIn.costAmount !== null && usageIn.costAmount !== undefined
      ? [{ amount: usageIn.costAmount, currency: usageIn.costCurrency ?? 'USD', source: 'agent_reported' as const }]
      : undefined;
  const tokens = usageIn.tokens
    ? {
        input: usageIn.tokens.input,
        output: usageIn.tokens.output,
        cacheRead: usageIn.tokens.cacheRead,
        cacheWrite: usageIn.tokens.cacheWrite,
        thought: usageIn.tokens.thought,
        total: usageIn.tokens.total
      }
    : undefined;
  const importedAtLabel = dto.lastImportedAt
    ? `${formatRelativeLabel(dto.lastImportedAt, now)} 导入`
    : undefined;
  const lastReplayAtLabel = dto.lastReplayAt
    ? formatRelativeLabel(dto.lastReplayAt, now)
    : undefined;
  const sourceUpdatedAtLabel = dto.sourceUpdatedAt
    ? formatRelativeLabel(dto.sourceUpdatedAt, now)
    : undefined;
  return {
    id: dto.id,
    title: dto.title.trim() || '未命名会话',
    agentId: dto.agentId ?? '',
    taskId: dto.taskId ?? undefined,
    origin: dto.origin,
    ...(dto.resumeMode ? { resumeMode: dto.resumeMode } : {}),
    status,
    permissionMode: dto.permissionMode ?? 'ask',
    cwd: dto.cwd ?? '',
    ...(dto.archived ? { archived: true } : {}),
    ...(dto.acpSessionId ? { acpSessionId: dto.acpSessionId } : {}),
    model,
    ...(dto.effort ? { effort: dto.effort } : {}),
    summary,
    updatedLabel: formatRelativeLabel(dto.updatedAt, now),
    updatedAt: Date.parse(dto.updatedAt) || now,
    ...(importedAtLabel ? { importedAtLabel } : {}),
    ...(lastReplayAtLabel ? { lastReplayAtLabel } : {}),
    ...(sourceUpdatedAtLabel ? { sourceUpdatedAtLabel } : {}),
    truncated: dto.importState.truncated,
    importState: dto.importState,
    usage: {
      contextUsed: usageIn.contextUsed ?? undefined,
      contextSize: usageIn.contextSize ?? undefined,
      costs,
      ...(tokens ? { tokens } : {}),
      ...(usageIn.tokensModel ? { tokensModel: usageIn.tokensModel } : {}),
      ...(usageIn.tokensReportedAt
        ? { tokensReportedAtLabel: formatRelativeLabel(usageIn.tokensReportedAt, now) }
        : {}),
      snapshotAtLabel: usageIn.updatedAt ? formatRelativeLabel(usageIn.updatedAt, now) : undefined
    },
    pendingQuestion:
      status === 'waiting_user' && summary.trim().length > 0
        ? { text: summary.trim(), quickReplies: [] }
        : undefined
  };
}

const TASK_SOURCE_LABEL: Record<TaskSourceType, string> = {
  manual: '手动创建',
  nl: '自然语言',
  inbox: '收件箱',
  agent: '智能体主动创建',
  proactive: '智能体主动创建'
};

export interface TaskMapContext {
  agents: Agent[];
  sessions: Session[];
  defaultProjectId: string;
  now?: number;
}

function mapCreatedByLabel(dto: TaskDto, agents: Agent[]): string {
  const createdBy = dto.createdBy;
  const fromCreatedBy =
    createdBy && typeof createdBy['type'] === 'string' && createdBy['type'] === 'agent';
  const createdByAgentId =
    createdBy && typeof createdBy['agentId'] === 'string' && createdBy['agentId'] ? createdBy['agentId'] : undefined;
  const fromSource = dto.sourceType === 'agent' || dto.sourceType === 'proactive';
  if (!createdByAgentId && !fromCreatedBy && !fromSource) {
    return '我';
  }
  const agentId = createdByAgentId ?? dto.assigneeAgentId ?? undefined;
  const agent = agentId ? agents.find((item) => item.id === agentId) : undefined;
  return agent?.name ?? '智能体';
}

function mapAcceptanceMethod(method: TaskDto['acceptanceMethod']): string | undefined {
  if (method === 'acceptance') return '验收通过';
  if (method === 'manual') return '手动完成';
  return undefined;
}

export function mapTaskDto(dto: TaskDto, ctx: TaskMapContext): Task {
  const now = ctx.now ?? Date.now();
  const session = dto.sessionId ? ctx.sessions.find((item) => item.id === dto.sessionId) : undefined;
  let waitingFor: string | undefined;
  if (dto.blockReason === 'question') {
    const summary = session?.summary.trim();
    waitingFor = summary && summary.length > 0 ? summary : '等待你的回复';
  }
  const dueLabel = formatDueLabel(dto.dueAt, new Date(now));
  const task: Task = {
    id: dto.id,
    title: dto.title,
    description: dto.description ?? '',
    status: dto.status,
    blockReason: dto.blockReason,
    priority: dto.priority,
    projectId: dto.projectId ?? ctx.defaultProjectId,
    agentId: dto.assigneeAgentId ?? undefined,
    ...(dto.workspaceCwd ? { workspaceCwd: dto.workspaceCwd } : {}),
    ...(dto.model ? { model: dto.model } : {}),
    sessionId: dto.sessionId ?? undefined,
    dueLabel,
    dueSoon: isDueSoon(dto.dueAt, now),
    sourceType: dto.sourceType,
    sourceLabel: TASK_SOURCE_LABEL[dto.sourceType],
    createdByLabel: mapCreatedByLabel(dto, ctx.agents),
    acceptanceCriteria: dto.acceptanceCriteria,
    acceptanceMethod: mapAcceptanceMethod(dto.acceptanceMethod),
    updatedLabel: formatRelativeLabel(dto.updatedAt, now),
    waitingFor,
    sortOrder: dto.sortOrder
  };
  return task;
}

const USAGE_CAPABILITY_KEYS = [
  'usageUpdate',
  'usage_update',
  'usageReporting',
  'usage_reporting'
];

function hasUsageCapability(snapshot: Record<string, unknown> | null): boolean {
  if (!snapshot) return false;
  for (const key of USAGE_CAPABILITY_KEYS) {
    const value = snapshot[key];
    if (value === true || value === 'usage_update') return true;
  }
  for (const nestedKey of ['promptCapabilities', 'sessionCapabilities', 'agentCapabilities']) {
    const nested = snapshot[nestedKey];
    if (!isRecord(nested)) continue;
    for (const key of USAGE_CAPABILITY_KEYS) {
      const value = nested[key];
      if (value === true || value === 'usage_update') return true;
    }
  }
  return false;
}

function capabilityEnabled(value: unknown): boolean {
  return value === true || (typeof value === 'object' && value !== null);
}

function mapAgentVersion(snapshot: Record<string, unknown> | null): string {
  if (!snapshot) return 'ACP v1 · 待检测';
  const protocolVersion = typeof snapshot['protocolVersion'] === 'number' ? snapshot['protocolVersion'] : null;
  const agentInfo = isRecord(snapshot['agentInfo']) ? snapshot['agentInfo'] : null;
  const version =
    agentInfo && typeof agentInfo['version'] === 'string' && agentInfo['version'].trim()
      ? agentInfo['version'].trim()
      : null;
  const parts: string[] = [];
  if (protocolVersion !== null) parts.push(`ACP v${protocolVersion}`);
  if (version !== null) parts.push(version);
  if (parts.length === 0) return 'ACP v1 · 待检测';
  return parts.join(' · ');
}

export function mapAgentDto(dto: AgentDto): Agent {
  const name = dto.name.trim() || '智能体';
  const glyph = Array.from(name)[0] ?? '智';
  const snapshot = isRecord(dto.capabilitiesSnapshot) ? dto.capabilitiesSnapshot : null;
  const capabilities: CapabilityKey[] = [];
  if (capabilityEnabled(snapshot?.['loadSession'])) capabilities.push('loadSession');
  const sessionCaps = snapshot && isRecord(snapshot['sessionCapabilities']) ? snapshot['sessionCapabilities'] : null;
  if (capabilityEnabled(sessionCaps?.['list'])) capabilities.push('sessionList');
  if (capabilityEnabled(sessionCaps?.['resume'])) capabilities.push('resume');
  const usageReporting: UsageReporting = hasUsageCapability(snapshot) ? 'usage_update' : 'none';
  const health: HealthStatus = dto.health;
  const agent: Agent = {
    id: dto.id,
    name,
    glyph,
    tone: 'teal',
    kind: dto.id === 'agent_mock' ? 'builtin' : 'configured',
    enabled: dto.enabled,
    description: dto.id === 'agent_mock' ? '内置 Mock ACP 智能体' : 'ACP v1 智能体',
    command: [dto.command, ...dto.args].join(' '),
    health,
    capabilities,
    usageReporting,
    permissionMode: dto.permission.mode,
    canCreateTasks: dto.permission.canCreateTasks,
    proactiveDailyLimit: dto.permission.proactiveDailyLimit,
    version: mapAgentVersion(snapshot)
  };
  return agent;
}

function normalizePriority(value: unknown): Priority | undefined {
  return value === 'high' || value === 'medium' || value === 'low' ? value : undefined;
}

function mapAuditResult(status: McpAuditStatus): AuditRecord['result'] {
  switch (status) {
    case 'auto_created':
    case 'updated':
      return 'auto_allowed';
    case 'pending_confirmation':
      return 'draft_pending';
    case 'confirmed':
      return 'confirmed';
    case 'rejected':
      return 'rejected';
    case 'undone':
      return 'undone';
    case 'denied':
      return 'denied';
    case 'error':
      return 'error';
  }
}

export interface ProactiveMapContext {
  defaultProjectId: string;
  now?: number;
}

export function mapProactiveRecords(
  records: McpAuditRecord[],
  ctx: ProactiveMapContext
): { drafts: ProactiveDraft[]; audits: AuditRecord[] } {
  const now = ctx.now ?? Date.now();
  const drafts: ProactiveDraft[] = [];
  const audits: AuditRecord[] = [];
  for (const record of records) {
    const params = isRecord(record.params) ? record.params : {};
    const tool = record.tool as McpToolName;
    let paramsSummary = record.paramsSummary;
    if (record.status === 'error' && record.errorCode && !paramsSummary.includes(record.errorCode)) {
      paramsSummary = paramsSummary ? `${paramsSummary} · ${record.errorCode}` : record.errorCode;
    }
    audits.push({
      id: record.id,
      agentId: record.agentId,
      sessionId: record.sessionId ?? undefined,
      tool,
      paramsSummary,
      result: mapAuditResult(record.status),
      atLabel: formatRelativeLabel(record.decidedAt ?? record.createdAt, now)
    });
    if (record.status !== 'pending_confirmation') continue;
    if (record.tool !== 'task_create' && record.tool !== 'todo_add' && record.tool !== 'task_update') {
      continue;
    }
    const title =
      (typeof params['title'] === 'string' && params['title'].trim()) ||
      (typeof params['text'] === 'string' && params['text'].trim()) ||
      record.paramsSummary ||
      '智能体建议创建任务';
    const projectId =
      typeof params['project_id'] === 'string' && params['project_id'].trim()
        ? params['project_id']
        : ctx.defaultProjectId;
    drafts.push({
      id: record.id,
      agentId: record.agentId,
      sessionId: record.sessionId ?? undefined,
      tool: record.tool,
      title,
      description: typeof params['description'] === 'string' ? params['description'] : '',
      priority: normalizePriority(params['priority']) ?? 'medium',
      projectId,
      createdAtLabel: formatRelativeLabel(record.createdAt, now)
    });
  }
  return { drafts, audits };
}

/* ------------------------------ Timeline ------------------------------ */

type TimelineItemOf<K extends TimelineItem['kind']> = Extract<TimelineItem, { kind: K }>;

function payloadOf<K extends SessionEventType>(
  event: SessionEventEnvelope,
  type: K
): SessionEventPayloads[K] | null {
  if (event.type !== type) return null;
  const parsed = sessionEventPayloadSchemas[type].safeParse(event.payload);
  if (!parsed.success) return null;
  return parsed.data as SessionEventPayloads[K];
}

function asKind<K extends TimelineItem['kind']>(
  item: TimelineItem | undefined,
  kind: K
): TimelineItemOf<K> | undefined {
  if (!item || item.kind !== kind) return undefined;
  return item as TimelineItemOf<K>;
}

const MAX_SUMMARY = 160;
const MAX_OUTPUT = 1200;

function truncateText(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function stringifyUnknown(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

function extractContentText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const entry of content) {
    if (typeof entry === 'string') {
      parts.push(entry);
      continue;
    }
    if (!isRecord(entry)) continue;
    if (typeof entry['text'] === 'string') {
      parts.push(entry['text']);
      continue;
    }
    const inner = entry['content'];
    if (isRecord(inner) && typeof inner['text'] === 'string') {
      parts.push(inner['text']);
      continue;
    }
    if (typeof inner === 'string') {
      parts.push(inner);
      continue;
    }
    const serialized = stringifyUnknown(entry);
    if (serialized) parts.push(serialized);
  }
  return parts.join('\n');
}

function toolResultText(rawOutput: unknown, content: unknown): string {
  const contentText = extractContentText(content);
  if (contentText.trim()) return contentText;
  return stringifyUnknown(rawOutput);
}

function firstLine(text: string, max = MAX_SUMMARY): string {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';
  const line = normalized.split('\n').find((part) => part.trim().length > 0) ?? normalized;
  return truncateText(line, max);
}

function mapToolName(kind: string | null | undefined, name: string | null | undefined): ToolName {
  const k = (kind ?? '').toLowerCase();
  const n = (name ?? '').toLowerCase();
  if (k === 'read' || k === 'search_read' || n === 'read' || n.includes('read_file') || n === 'fs_read') {
    return 'read_file';
  }
  if (
    k === 'edit' ||
    k === 'delete' ||
    k === 'move' ||
    n === 'write' ||
    n === 'edit' ||
    n.includes('write_file') ||
    n.includes('edit') ||
    n === 'fs_write'
  ) {
    return 'write_file';
  }
  if (k === 'execute' || n.includes('terminal') || n.includes('bash') || n.includes('shell')) {
    return 'terminal';
  }
  if (k === 'search' || k === 'fetch' || k === 'think' || n.includes('search') || n.includes('grep')) {
    return 'search';
  }
  if (n.includes('task_update')) return 'mcp_task_update';
  if (n.includes('task_create')) return 'mcp_task_create';
  if (n.includes('inbox')) return 'mcp_inbox_list';
  return 'other';
}

function collectArtifactPaths(
  locations: unknown[] | null | undefined,
  rawInput: unknown
): string[] {
  const paths: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed && !paths.includes(trimmed)) paths.push(trimmed);
    }
  };
  if (Array.isArray(locations)) {
    for (const entry of locations) {
      if (typeof entry === 'string') push(entry);
      else if (entry && typeof entry === 'object') {
        const record = entry as Record<string, unknown>;
        push(record['path']);
        push(record['file_path']);
      }
    }
  }
  const input =
    typeof rawInput === 'string'
      ? (() => {
          try {
            return JSON.parse(rawInput) as unknown;
          } catch {
            return undefined;
          }
        })()
      : rawInput;
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    for (const key of ['path', 'file_path', 'filePath', 'file', 'target']) {
      push(record[key]);
    }
  }
  return paths;
}

function closeDanglingToolCalls(map: Map<string, TimelineItem>): void {
  const note = '未返回结果（回合已结束）';
  for (const item of map.values()) {
    if (item.kind !== 'tool_call' || item.status !== 'running') continue;
    item.status = 'failed';
    item.summary = note;
    item.output = item.output && item.output.trim() ? `${item.output}\n${note}` : note;
  }
}

function mapToolCallStatus(value: string | null | undefined): ToolStatus | undefined {
  switch (value) {
    case 'pending':
    case 'in_progress':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
    case 'cancelled':
      return 'failed';
    default:
      return undefined;
  }
}

function mapPermissionRisk(value: unknown): PermissionRisk | undefined {
  return value === 'read' || value === 'write' || value === 'terminal' || value === 'outside'
    ? value
    : undefined;
}

function upsertToolCall(
  map: Map<string, TimelineItem>,
  id: string,
  build: (existing: TimelineItemOf<'tool_call'> | undefined) => TimelineItemOf<'tool_call'>
): void {
  const existing = asKind(map.get(id), 'tool_call');
  map.set(id, build(existing));
}

function attributionFields(source: { agentId?: string; agentName?: string }): {
  agentId?: string;
  agentName?: string;
} {
  const fields: { agentId?: string; agentName?: string } = {};
  if (source.agentId !== undefined) fields.agentId = source.agentId;
  if (source.agentName !== undefined) fields.agentName = source.agentName;
  return fields;
}

function agentScope(agentId: string | undefined): string {
  return agentId ? `${agentId}:` : '';
}

function sortEvents(events: SessionEventEnvelope[]): SessionEventEnvelope[] {
  return [...events].sort((a, b) => a.seq - b.seq || a.eventId.localeCompare(b.eventId));
}

const THOUGHT_INDEPENDENT_EVENTS = new Set<string>([
  'thought.delta',
  'thought.completed',
  'usage.updated',
  'session.info_updated',
  'session.commands_updated',
  'session.unknown_update',
  'delegation.requested',
  'delegation.completed'
]);

function mapAttachmentMeta(attachment: {
  kind: TimelineAttachment['kind'];
  name: string;
  mimeType: string;
  size: number;
  preview?: string;
  textPreview?: string;
}): TimelineAttachment {
  return {
    kind: attachment.kind,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    ...(attachment.preview !== undefined ? { preview: attachment.preview } : {}),
    ...(attachment.textPreview !== undefined ? { textPreview: attachment.textPreview } : {})
  };
}

/**
 * Returns the latest agent-advertised command/skill list for a session, or
 * null when the session never received `available_commands_update`.
 */
export function extractSessionCommands(events: SessionEventEnvelope[]): AgentCommand[] | null {
  let latest: AgentCommand[] | null = null;
  for (const event of sortEvents(events)) {
    if (event.type !== 'session.commands_updated') continue;
    const parsed = payloadOf(event, 'session.commands_updated');
    if (parsed) latest = parsed.commands;
  }
  return latest;
}

export function mapSessionEvents(sessionId: string, events: SessionEventEnvelope[]): TimelineItem[] {
  const map = new Map<string, TimelineItem>();
  const streamingThoughtIds = new Set<string>();
  let turnScope = 0;
  let turnHadAssistantContent = false;
  const beginUserTurn = () => {
    if (turnHadAssistantContent) {
      turnScope += 1;
      turnHadAssistantContent = false;
    }
  };
  const clearStreamingThoughts = () => {
    for (const id of streamingThoughtIds) {
      const item = asKind(map.get(id), 'thought');
      if (item) item.streaming = false;
    }
    streamingThoughtIds.clear();
  };
  for (const event of sortEvents(events)) {
    if (!THOUGHT_INDEPENDENT_EVENTS.has(event.type)) {
      clearStreamingThoughts();
    }
    switch (event.type) {
      case 'message.delta': {
        const p = payloadOf(event, 'message.delta');
        if (!p) break;
        const isUser = p.role === 'user';
        if (isUser) beginUserTurn();
        else turnHadAssistantContent = true;
        const id = isUser
          ? `user:${turnScope}:${p.messageId}`
          : `agent:${turnScope}:${agentScope(p.agentId)}${p.messageId}`;
        if (isUser) {
          const existing = asKind(map.get(id), 'user_message');
          if (existing) existing.text += p.delta;
          else map.set(id, { kind: 'user_message', id, text: p.delta });
        } else {
          const existing = asKind(map.get(id), 'agent_message');
          if (existing) {
            existing.text += p.delta;
            if (p.agentId !== undefined) existing.agentId = p.agentId;
            if (p.agentName !== undefined) existing.agentName = p.agentName;
          } else {
            map.set(id, {
              kind: 'agent_message',
              id,
              text: p.delta,
              streaming: true,
              ...attributionFields(p),
              createdAt: event.createdAt
            });
          }
        }
        break;
      }
      case 'message.completed': {
        const p = payloadOf(event, 'message.completed');
        if (!p) break;
        if (p.role === 'user') {
          beginUserTurn();
          const id = `user:${turnScope}:${p.messageId}`;
          const existing = asKind(map.get(id), 'user_message');
          const attachments = p.attachments;
          if (existing) {
            if (p.text !== undefined) existing.text = p.text;
            if (attachments && attachments.length > 0) {
              existing.attachments = attachments.map(mapAttachmentMeta);
            }
          } else {
            map.set(id, {
              kind: 'user_message',
              id,
              text: p.text ?? '',
              ...(attachments && attachments.length > 0
                ? {
                    attachments: attachments.map(mapAttachmentMeta)
                  }
                : {})
            });
          }
        } else {
          turnHadAssistantContent = true;
          const id = `agent:${turnScope}:${agentScope(p.agentId)}${p.messageId}`;
          const existing = asKind(map.get(id), 'agent_message');
          if (existing) {
            if (p.text !== undefined) existing.text = p.text;
            existing.streaming = false;
            if (p.agentId !== undefined) existing.agentId = p.agentId;
            if (p.agentName !== undefined) existing.agentName = p.agentName;
            if (!existing.createdAt) existing.createdAt = event.createdAt;
          } else {
            map.set(id, {
              kind: 'agent_message',
              id,
              text: p.text ?? '',
              streaming: false,
              ...attributionFields(p),
              createdAt: event.createdAt
            });
          }
        }
        break;
      }
      case 'thought.delta': {
        const p = payloadOf(event, 'thought.delta');
        if (!p) break;
        turnHadAssistantContent = true;
        const streaming = event.origin === 'acp_live';
        const id = `thought:${turnScope}:${agentScope(p.agentId)}${p.messageId}`;
        const existing = asKind(map.get(id), 'thought');
        if (existing) {
          existing.text += p.delta;
          existing.streaming = streaming;
          if (p.agentId !== undefined) existing.agentId = p.agentId;
          if (p.agentName !== undefined) existing.agentName = p.agentName;
        } else {
          map.set(id, {
            kind: 'thought',
            id,
            title: '思考过程',
            text: p.delta,
            streaming,
            ...attributionFields(p)
          });
        }
        if (streaming) streamingThoughtIds.add(id);
        else streamingThoughtIds.delete(id);
        break;
      }
      case 'thought.completed': {
        const p = payloadOf(event, 'thought.completed');
        if (!p) break;
        turnHadAssistantContent = true;
        const id = `thought:${turnScope}:${agentScope(p.agentId)}${p.messageId}`;
        const existing = asKind(map.get(id), 'thought');
        if (existing) {
          if (p.text !== undefined) existing.text = p.text;
          existing.streaming = false;
          if (p.agentId !== undefined) existing.agentId = p.agentId;
          if (p.agentName !== undefined) existing.agentName = p.agentName;
        } else {
          map.set(id, {
            kind: 'thought',
            id,
            title: '思考过程',
            text: p.text ?? '',
            streaming: false,
            ...attributionFields(p)
          });
        }
        streamingThoughtIds.delete(id);
        break;
      }
      case 'tool_call.upsert': {
        const p = payloadOf(event, 'tool_call.upsert');
        if (!p) break;
        turnHadAssistantContent = true;
        const id = p.agentId ? `${p.agentId}:${p.toolCallId}` : p.toolCallId;
        upsertToolCall(map, id, (existing) => {
          const tool = existing?.tool ?? mapToolName(p.kind, p.name);
          const title =
            (p.title && p.title.trim()) ||
            (p.name && p.name.trim()) ||
            (p.kind && p.kind.trim()) ||
            existing?.title ||
            '工具调用';
          const status = mapToolCallStatus(p.status) ?? existing?.status ?? 'running';
          const resultText = toolResultText(p.rawOutput, p.content);
          const rawInputPresent = p.rawInput !== undefined && p.rawInput !== null;
          const rawInputText = rawInputPresent ? stringifyUnknown(p.rawInput) : '';
          const params = rawInputPresent ? truncateText(rawInputText, MAX_OUTPUT) : existing?.params;
          const output = resultText.trim() ? truncateText(resultText, MAX_OUTPUT) : existing?.output;
          const summary = resultText.trim()
            ? firstLine(resultText)
            : existing?.summary ?? (rawInputText ? firstLine(rawInputText) : '');
          const artifactPaths =
            tool === 'write_file' && status === 'completed'
              ? collectArtifactPaths(p.locations, p.rawInput)
              : [];
          const mergedArtifacts =
            artifactPaths.length > 0
              ? artifactPaths
              : existing?.artifactPaths && existing.artifactPaths.length > 0
                ? existing.artifactPaths
                : undefined;
          return {
            kind: 'tool_call',
            id,
            tool,
            title,
            status,
            summary,
            params,
            output,
            ...(mergedArtifacts ? { artifactPaths: mergedArtifacts } : {}),
            ...(existing ? attributionFields(existing) : {}),
            ...attributionFields(p)
          };
        });
        break;
      }
      case 'plan.updated': {
        const p = payloadOf(event, 'plan.updated');
        if (!p) break;
        turnHadAssistantContent = true;
        const planId = p.agentId ? `plan:${p.agentId}` : 'plan';
        map.set(planId, {
          kind: 'plan',
          id: planId,
          title: '执行计划',
          steps: p.entries.map((entry) => ({ text: entry.content, done: entry.status === 'completed' })),
          ...attributionFields(p)
        });
        break;
      }
      case 'permission.requested': {
        const p = payloadOf(event, 'permission.requested');
        if (!p) break;
        turnHadAssistantContent = true;
        const id = p.requestId;
        const existing = asKind(map.get(id), 'permission_request');
        map.set(id, {
          kind: 'permission_request',
          id,
          sessionId,
          tool: p.tool && p.tool.trim() ? p.tool.trim() : existing?.tool ?? 'tool',
          risk: mapPermissionRisk(p.risk) ?? existing?.risk ?? 'write',
          title: p.title.trim() ? p.title : existing?.title ?? '请求权限',
          description: p.description ?? existing?.description ?? '',
          target: p.target ?? existing?.target ?? '',
          scopeNote: p.scopeNote || existing?.scopeNote || '仅对当前请求生效',
          status: existing?.status ?? 'pending'
        });
        break;
      }
      case 'permission.resolved': {
        const p = payloadOf(event, 'permission.resolved');
        if (!p) break;
        map.delete(p.requestId);
        break;
      }
      case 'fs.read': {
        const p = payloadOf(event, 'fs.read');
        if (!p) break;
        turnHadAssistantContent = true;
        const id = `${p.requestId}:read`;
        const allowed = p.status === 'allowed';
        map.set(id, {
          kind: 'tool_call',
          id,
          tool: 'fs_read',
          ...attributionFields(p),
          title: `读取 ${p.path}`,
          status: allowed ? 'completed' : 'failed',
          summary: allowed ? `${p.bytes ?? 0} 字节` : `已拒绝${p.reason ? `：${p.reason}` : ''}`,
          params: JSON.stringify({ path: p.path }),
          output: allowed
            ? `已读取 ${p.path}${
                p.line !== null && p.line !== undefined
                  ? `（起始行 ${p.line}${p.limit !== null && p.limit !== undefined ? `，最多 ${p.limit} 行` : ''}）`
                  : ''
              }`
            : `拒绝原因：${p.reason ?? '不允许访问该路径'}`
        });
        break;
      }
      case 'fs.write': {
        const p = payloadOf(event, 'fs.write');
        if (!p) break;
        turnHadAssistantContent = true;
        const id = `${p.requestId}:write`;
        const allowed = p.status === 'allowed';
        map.set(id, {
          kind: 'tool_call',
          id,
          tool: 'fs_write',
          ...attributionFields(p),
          title: `写入 ${p.path}`,
          status: allowed ? 'completed' : 'failed',
          summary: allowed ? `${p.bytes} 字节` : `已拒绝${p.reason ? `：${p.reason}` : ''}`,
          params: JSON.stringify({ path: p.path, bytes: p.bytes }),
          output: allowed
            ? `已写入 ${p.path}（${p.bytes} 字节）`
            : `拒绝原因：${p.reason ?? '不允许写入该路径'}`,
          ...(allowed ? { artifactPaths: [p.path] } : {})
        });
        break;
      }
      case 'terminal.created': {
        const p = payloadOf(event, 'terminal.created');
        if (!p) break;
        turnHadAssistantContent = true;
        const allowed = p.status === 'allowed';
        const commandLine = [p.command, ...p.args].join(' ').trim();
        const title = commandLine ? `终端：${commandLine}` : '终端';
        const summary = allowed
          ? p.cwd
            ? `工作目录：${p.cwd}`
            : '命令执行中'
          : `已拒绝${p.reason ? `：${p.reason}` : ''}`;
        const params = JSON.stringify({
          command: p.command,
          args: p.args,
          ...(p.cwd ? { cwd: p.cwd } : {})
        });
        upsertToolCall(map, p.terminalId, (existing) => ({
          kind: 'tool_call',
          id: p.terminalId,
          tool: 'terminal_exec',
          ...(existing ? attributionFields(existing) : {}),
          ...attributionFields(p),
          title,
          status: allowed ? existing?.status ?? 'running' : 'failed',
          summary,
          params,
          output: allowed ? existing?.output : `拒绝原因：${p.reason ?? '不允许执行该命令'}`
        }));
        break;
      }
      case 'terminal.output': {
        const p = payloadOf(event, 'terminal.output');
        if (!p) break;
        turnHadAssistantContent = true;
        const existing = asKind(map.get(p.terminalId), 'tool_call');
        if (existing) {
          existing.output = `${existing.output ?? ''}${p.output}`;
          if (p.agentId !== undefined) existing.agentId = p.agentId;
          if (p.agentName !== undefined) existing.agentName = p.agentName;
        } else {
          map.set(p.terminalId, {
            kind: 'tool_call',
            id: p.terminalId,
            tool: 'terminal_exec',
            ...attributionFields(p),
            title: '终端',
            status: 'running',
            summary: '',
            output: p.output
          });
        }
        break;
      }
      case 'terminal.exited': {
        const p = payloadOf(event, 'terminal.exited');
        if (!p) break;
        turnHadAssistantContent = true;
        const noExitInfo = p.exitCode === null && !p.signal;
        const exitLabel = p.exitCode !== null ? String(p.exitCode) : p.signal ?? '';
        const status: ToolStatus =
          p.exitCode === 0 || noExitInfo ? 'completed' : 'failed';
        const summary = noExitInfo
          ? '命令已结束'
          : `退出码：${exitLabel}${p.signal && p.exitCode !== null ? `（${p.signal}）` : ''}`;
        const line = noExitInfo
          ? '命令已结束（未返回退出码）'
          : `退出码：${exitLabel}${p.signal && p.exitCode !== null ? `（${p.signal}）` : ''}`;
        upsertToolCall(map, p.terminalId, (existing) => ({
          kind: 'tool_call',
          id: p.terminalId,
          tool: 'terminal_exec',
          ...(existing ? attributionFields(existing) : {}),
          ...attributionFields(p),
          title: existing?.title ?? '终端',
          status,
          summary,
          params: existing?.params,
          output: existing?.output ? `${existing.output}\n${line}` : line
        }));
        break;
      }
      case 'proactive.task': {
        const p = payloadOf(event, 'proactive.task');
        if (!p) break;
        turnHadAssistantContent = true;
        const id = `proactive:${p.auditId}`;
        const existing = asKind(map.get(id), 'proactive_task');
        map.set(id, {
          kind: 'proactive_task',
          id,
          auditId: p.auditId,
          tool: p.tool,
          status: p.status,
          title: p.title || existing?.title || '',
          description: p.description ?? existing?.description ?? '',
          priority: normalizePriority(p.priority) ?? existing?.priority ?? 'medium',
          taskId: p.taskId ?? existing?.taskId ?? undefined,
          autoAllowed: p.autoAllowed ?? existing?.autoAllowed,
          errorCode: p.errorCode ?? existing?.errorCode ?? undefined
        });
        break;
      }
      case 'delegation.requested': {
        const p = payloadOf(event, 'delegation.requested');
        if (!p) break;
        const id = `delegation:${p.delegationId}`;
        const existing = asKind(map.get(id), 'delegation');
        map.set(id, {
          kind: 'delegation',
          id,
          delegationId: p.delegationId,
          fromAgentId: p.fromAgentId,
          fromAgentName: p.fromAgentName,
          toAgentId: p.toAgentId,
          toAgentName: p.toAgentName,
          task: p.task,
          status: existing?.status === 'running' || !existing ? 'running' : existing.status,
          ...(existing?.summary !== undefined ? { summary: existing.summary } : {})
        });
        break;
      }
      case 'delegation.completed': {
        const p = payloadOf(event, 'delegation.completed');
        if (!p) break;
        const id = `delegation:${p.delegationId}`;
        const existing = asKind(map.get(id), 'delegation');
        const fromAgentId = p.fromAgentId ?? existing?.fromAgentId;
        const fromAgentName = p.fromAgentName ?? existing?.fromAgentName;
        const toAgentId = p.toAgentId ?? existing?.toAgentId;
        const toAgentName = p.toAgentName ?? existing?.toAgentName;
        const summary = p.summary ?? existing?.summary;
        map.set(id, {
          kind: 'delegation',
          id,
          delegationId: p.delegationId,
          ...(fromAgentId !== undefined ? { fromAgentId } : {}),
          ...(fromAgentName !== undefined ? { fromAgentName } : {}),
          ...(toAgentId !== undefined ? { toAgentId } : {}),
          ...(toAgentName !== undefined ? { toAgentName } : {}),
          ...(existing?.task !== undefined ? { task: existing.task } : {}),
          status: p.status,
          ...(summary !== undefined && summary !== null ? { summary } : {})
        });
        break;
      }
      case 'session.closed': {
        const p = payloadOf(event, 'session.closed');
        if (!p) break;
        closeDanglingToolCalls(map);
        const reason = p.reason ?? '';
        const text =
          reason === 'agent_crashed'
            ? '智能体会话意外断开，发送消息时将自动重启 CLI 继续。'
            : reason === 'app_restart'
              ? '应用重启后会话已断开，发送消息时将自动重启 CLI 继续。'
              : '会话已关闭，发送消息时将自动重启 CLI 继续。';
        const id = `system:${event.eventId}`;
        map.set(id, { kind: 'system_note', id, text, tone: 'warning' });
        break;
      }
      case 'session.resumed': {
        const id = `system:${event.eventId}`;
        map.set(id, { kind: 'system_note', id, text: '会话已恢复。', tone: 'info' });
        break;
      }
      case 'turn.completed': {
        const p = payloadOf(event, 'turn.completed');
        if (!p) break;
        closeDanglingToolCalls(map);
        const id = `turn:${p.turnId ?? event.eventId}`;
        const tokenSummary = p.tokenSummary ?? null;
        const timeLabel = formatTimestampLabel(event.createdAt);
        map.set(id, {
          kind: 'turn_footer',
          id,
          stopReason: p.stopReason ?? 'end_turn',
          durationLabel: formatShortDuration(p.durationMs),
          tokensLabel: tokenSummary
            ? `合计 ${formatNumber(tokenSummary.total)}（输入 ${formatNumber(tokenSummary.input)} · 输出 ${formatNumber(tokenSummary.output)}）`
            : '未上报',
          ...(timeLabel ? { timeLabel } : {})
        });
        turnScope += 1;
        turnHadAssistantContent = false;
        break;
      }
      case 'usage.updated':
      case 'session.info_updated':
      default:
        break;
    }
  }
  return [...map.values()];
}
