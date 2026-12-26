import type { NotificationRecord } from '../../db/repos/notifications';

export type NotificationType =
  | 'permission'
  | 'waiting_user'
  | 'acceptance'
  | 'proactive'
  | 'session_error'
  | 'system';

export interface NotificationInput {
  type: NotificationType;
  title: string;
  body?: string | null;
  targetRoute?: string | null;
}

export interface NotificationStore {
  insert(
    input: { type: string; title: string; body?: string | null; targetRoute?: string | null },
    now?: Date
  ): NotificationRecord;
}

export interface SystemNotificationPayload {
  type: NotificationType;
  title: string;
  body: string;
  targetRoute: string | null;
}

export interface NotificationServiceOptions {
  store: NotificationStore;
  showSystem?: (payload: SystemNotificationPayload) => void;
  now?: () => Date;
  log?: (message: string) => void;
}

export interface NotificationService {
  notify(input: NotificationInput): NotificationRecord | null;
}

export interface SessionNoticeLike {
  kind: 'permission' | 'waiting_user' | 'acceptance' | 'error';
  sessionId: string;
  title: string;
  detail?: string | null;
}

const MAX_TITLE_CHARS = 120;
const MAX_BODY_CHARS = 280;
const MAX_ROUTE_CHARS = 512;

function isControlChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return code <= 0x1f || code === 0x7f;
}

function stripControlChars(value: string): string {
  let result = '';
  for (const ch of value) {
    result += isControlChar(ch) ? ' ' : ch;
  }
  return result;
}

export function sanitizeNotificationText(
  value: string | null | undefined,
  maxChars: number
): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = stripControlChars(value).replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) return null;
  if (cleaned.length <= maxChars) return cleaned;
  if (maxChars <= 1) return cleaned.slice(0, Math.max(maxChars, 0));
  return `${cleaned.slice(0, maxChars - 1)}…`;
}

export function sanitizeNotificationRoute(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ROUTE_CHARS) return null;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
  if (trimmed.includes('\\')) return null;
  for (const ch of trimmed) {
    if (isControlChar(ch) || /\s/.test(ch)) return null;
  }
  return trimmed;
}

function normalizeType(value: string): NotificationType {
  switch (value) {
    case 'permission':
    case 'waiting_user':
    case 'acceptance':
    case 'proactive':
    case 'session_error':
    case 'system':
      return value;
    default:
      return 'system';
  }
}

export function sessionNoticeToNotification(notice: SessionNoticeLike): NotificationInput {
  const targetRoute = `/sessions?session=${encodeURIComponent(notice.sessionId)}`;
  const title = sanitizeNotificationText(notice.title, 80) ?? '智能体会话';
  switch (notice.kind) {
    case 'permission':
      return {
        type: 'permission',
        title: '需要你的授权',
        body: `会话「${title}」正在等待你确认权限`,
        targetRoute
      };
    case 'waiting_user':
      return {
        type: 'waiting_user',
        title: '智能体需要你的回复',
        body: `会话「${title}」等待你补充说明`,
        targetRoute
      };
    case 'acceptance':
      return {
        type: 'acceptance',
        title: '任务等待验收',
        body: `会话「${title}」已完成本轮执行，等待你验收`,
        targetRoute
      };
    case 'error': {
      const detail = sanitizeNotificationText(notice.detail, 160);
      return {
        type: 'session_error',
        title: '会话异常',
        body: detail ? `会话「${title}」已中断：${detail}` : `会话「${title}」已中断`,
        targetRoute
      };
    }
  }
}

export function createNotificationService(options: NotificationServiceOptions): NotificationService {
  const now = options.now ?? ((): Date => new Date());
  const log = options.log ?? ((): void => undefined);
  return {
    notify(input: NotificationInput): NotificationRecord | null {
      const type = normalizeType(input.type);
      const title = sanitizeNotificationText(input.title, MAX_TITLE_CHARS) ?? 'CoTask 通知';
      const body = sanitizeNotificationText(input.body, MAX_BODY_CHARS);
      const targetRoute = sanitizeNotificationRoute(input.targetRoute);
      let record: NotificationRecord | null = null;
      try {
        record = options.store.insert({ type, title, body, targetRoute }, now());
      } catch (error) {
        log(`notification persist failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      try {
        options.showSystem?.({
          type,
          title,
          body: body ?? '',
          targetRoute
        });
      } catch (error) {
        log(`system notification failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      return record;
    }
  };
}
