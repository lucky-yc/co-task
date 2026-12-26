import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { ModalContent } from '../components/ModalContent';
import ReactMarkdown from 'react-markdown';
import type {
  SessionContextPackDto,
  SessionDiscoveryBatchDto,
  SessionImportResultDto,
  SessionImportSelection
} from '@cotask/core';
import {
  ArrowUp,
  Bot,
  ChartColumn,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CirclePlay,
  CircleX,
  Clock,
  CloudDownload,
  EyeOff,
  FileEdit,
  FileText,
  Info,
  Inbox,
  ListChecks,
  Mic,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  SquareKanban,
  SquareTerminal,
  Trash2,
  TriangleAlert,
  Wrench,
  X
} from 'lucide-react';
import { Avatar, Badge, Button, EmptyState, cn } from '@cotask/ui';
import type {
  Agent,
  PermissionRisk,
  PermissionStatus,
  ProactiveTaskStatus,
  Session,
  SessionStatus,
  Task,
  TimelineItem,
  ToolName,
  ToolStatus
} from '../fixtures/types';
import { DISCOVERED_SESSIONS, PERMISSION_MODE_LABEL } from '../fixtures/data';
import {
  formatCurrencySums,
  formatNumber,
  formatPercent,
  groupCosts,
  PRIORITY_LABEL,
  type BadgeToneName
} from '../lib/format';
import { usePrototypeStore } from '../store';
import { PageHeader } from '../components/common';
import { AgentLogo } from '../components/AgentLogo';
import { workspaceNameFromCwd } from '../lib/sessionWorkspace';

type PermissionItem = Extract<TimelineItem, { kind: 'permission_request' }>;
type ToolItem = Extract<TimelineItem, { kind: 'tool_call' }>;
type ProactiveItem = Extract<TimelineItem, { kind: 'proactive_task' }>;

const SESSION_STATUS_META: Record<SessionStatus, { label: string; tone: BadgeToneName }> = {
  running: { label: '执行中', tone: 'blue' },
  waiting_user: { label: '等你回复', tone: 'amber' },
  idle: { label: '空闲', tone: 'neutral' },
  completed: { label: '已完成', tone: 'green' },
  error: { label: '异常', tone: 'red' }
};

const RISK_LABEL: Record<PermissionRisk, string> = {
  read: '读取文件',
  write: '写入文件',
  terminal: '终端命令',
  outside: '工作区外路径'
};

const RESOLVED_PERMISSION_LABEL: Record<Exclude<PermissionStatus, 'pending'>, string> = {
  allowed_once: '已允许一次',
  allowed_session: '已在本会话允许',
  rejected: '已拒绝',
  auto_allowed: '已自动放行',
  auto_denied: '已自动拒绝',
  cancelled: '已取消'
};

const PROACTIVE_STATUS_META: Record<ProactiveTaskStatus, { label: string; tone: BadgeToneName }> = {
  pending_confirmation: { label: '待确认', tone: 'amber' },
  auto_created: { label: '已自动创建', tone: 'green' },
  updated: { label: '已更新', tone: 'green' },
  confirmed: { label: '已确认', tone: 'green' },
  rejected: { label: '已忽略', tone: 'neutral' },
  undone: { label: '已撤销', tone: 'neutral' },
  denied: { label: '已拒绝', tone: 'red' },
  error: { label: '失败', tone: 'red' }
};

const TOOL_STATUS_META: Record<ToolStatus, { label: string; tone: BadgeToneName }> = {
  completed: { label: '已完成', tone: 'green' },
  running: { label: '运行中', tone: 'blue' },
  failed: { label: '失败', tone: 'red' },
  pending: { label: '待处理', tone: 'amber' }
};

const TOOL_ICON: Record<ToolName, typeof FileText> = {
  read_file: FileText,
  write_file: FileEdit,
  terminal: SquareTerminal,
  search: Search,
  mcp_task_update: Wrench,
  mcp_task_create: Sparkles,
  mcp_inbox_list: Inbox,
  fs_read: FileText,
  fs_write: FileEdit,
  terminal_exec: SquareTerminal,
  other: Wrench
};

type ChainItem = Extract<TimelineItem, { kind: 'thought' | 'tool_call' | 'plan' }>;

type TimelineSegment =
  | { type: 'item'; item: TimelineItem }
  | { type: 'chain'; key: string; items: ChainItem[] };

function isChainItem(item: TimelineItem): item is ChainItem {
  return item.kind === 'thought' || item.kind === 'tool_call' || item.kind === 'plan';
}

function buildTimelineSegments(timeline: TimelineItem[]): TimelineSegment[] {
  const segments: TimelineSegment[] = [];
  let run: ChainItem[] = [];
  const flush = () => {
    const first = run[0];
    if (!first) return;
    segments.push({ type: 'chain', key: first.id, items: run });
    run = [];
  };
  for (const item of timeline) {
    if (isChainItem(item)) {
      run.push(item);
    } else {
      flush();
      segments.push({ type: 'item', item });
    }
  }
  flush();
  return segments;
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  if (typeof error === 'string' && error) {
    return error;
  }
  return '操作失败，请稍后重试';
}

function importStatusLabel(status: SessionImportResultDto['status']): string {
  switch (status) {
    case 'imported':
      return '已导入';
    case 'idempotent':
      return '已存在副本（幂等）';
    case 'truncated_imported':
      return '已导入（历史已截断）';
    case 'unsupported':
      return '缺少能力，未导入';
    case 'cancelled':
      return '已取消';
    case 'timeout':
      return '回放超时';
    case 'failed':
      return '导入失败';
  }
}

/* ---------------------------- Permission card --------------------------- */

function PermissionCard({ item, sessionId }: { item: PermissionItem; sessionId: string }) {
  const resolvePermission = usePrototypeStore((state) => state.resolvePermission);
  const pending = item.status === 'pending';
  const failed = item.status === 'rejected' || item.status === 'auto_denied' || item.status === 'cancelled';
  const title = item.status === 'pending' ? item.title : RESOLVED_PERMISSION_LABEL[item.status];
  const note =
    item.status === 'allowed_once'
      ? '仅本次有效；后续同类请求仍会再次询问。'
      : item.status === 'rejected'
        ? '已拒绝该请求，智能体不会执行此操作。'
        : item.status === 'auto_allowed'
          ? '该请求符合当前权限策略，已自动放行。'
          : item.status === 'auto_denied'
            ? '该请求不符合当前权限策略，已自动拒绝。'
            : item.status === 'cancelled'
              ? '该请求已取消（可能因会话结束或超时）。'
              : '同一会话内相同范围的请求将按该决定处理。';

  return (
    <div
      className={cn('perm-card', pending ? 'perm-card--pending' : 'perm-card--resolved')}
      data-testid={`permission-card-${item.id}`}
      data-status={item.status}
    >
      <div className="perm-card__head">
        <span className="perm-card__icon" aria-hidden="true">
          {pending ? <ShieldAlert size={16} /> : failed ? <CircleX size={16} /> : <CircleCheck size={16} />}
        </span>
        <div className="perm-card__heading">
          <div className="perm-card__title">{title}</div>
          <div className="perm-card__meta">
            <Badge tone={pending ? 'amber' : failed ? 'red' : 'green'}>{RISK_LABEL[item.risk]}</Badge>
            <span className="ui-mono">{item.tool}</span>
          </div>
        </div>
        {pending ? (
          <span className="perm-card__waiting" role="status">
            等待你的决定
            <span className="ui-sr-only">：{title}</span>
          </span>
        ) : null}
      </div>
      <p className="perm-card__desc">{item.description}</p>
      <pre className="perm-card__target">{item.target}</pre>
      <p className="perm-card__scope">{item.scopeNote}</p>
      {pending ? (
        <div className="perm-card__actions">
          <Button variant="primary" size="sm" onClick={() => resolvePermission(sessionId, item.id, 'allowed_once')}>
            允许一次
          </Button>
          <Button variant="secondary" size="sm" onClick={() => resolvePermission(sessionId, item.id, 'allowed_session')}>
            本会话始终允许
          </Button>
          <Button variant="outline-danger" size="sm" onClick={() => resolvePermission(sessionId, item.id, 'rejected')}>
            拒绝
          </Button>
        </div>
      ) : (
        <div className="perm-card__note">{note}</div>
      )}
    </div>
  );
}

/* ---------------------------- Proactive card ---------------------------- */

function ProactiveTaskCard({ item }: { item: ProactiveItem }) {
  const confirmDraft = usePrototypeStore((state) => state.confirmDraft);
  const rejectDraft = usePrototypeStore((state) => state.rejectDraft);
  const undoProactive = usePrototypeStore((state) => state.undoProactive);
  const [busy, setBusy] = useState(false);
  const pending = item.status === 'pending_confirmation';
  const isUpdate = item.tool === 'task_update';
  const canUndo = !isUpdate && (item.status === 'auto_created' || item.status === 'confirmed');
  const statusMeta = PROACTIVE_STATUS_META[item.status];
  const runAction = async (action: () => Promise<void>) => {
    if (busy) {
      return;
    }
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={cn('perm-card', pending ? 'perm-card--pending' : 'perm-card--resolved')}
      data-testid={`proactive-card-${item.auditId}`}
      data-status={item.status}
      aria-busy={busy || undefined}
    >
      <div className="perm-card__head">
        <span className="perm-card__icon" aria-hidden="true">
          <Sparkles size={16} />
        </span>
        <div className="perm-card__heading">
          <div className="perm-card__title">{item.title || '智能体建议创建任务'}</div>
          <div className="perm-card__meta">
            <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
            <Badge tone="neutral">优先级：{PRIORITY_LABEL[item.priority]}</Badge>
            <span className="ui-mono">{item.tool}</span>
          </div>
        </div>
        {pending ? (
          <span className="perm-card__waiting" role="status">
            待你确认
            <span className="ui-sr-only">：{item.title || '智能体建议创建任务'}</span>
          </span>
        ) : null}
      </div>
      {item.description ? <p className="perm-card__desc">{item.description}</p> : null}
      {item.errorCode ? <p className="perm-card__desc">错误码：{item.errorCode}</p> : null}
      {pending ? (
        <div className="perm-card__actions">
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() => void runAction(() => confirmDraft(item.auditId))}
          >
            {isUpdate ? '确认更新' : '确认创建'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => void runAction(() => rejectDraft(item.auditId))}
          >
            忽略
          </Button>
        </div>
      ) : canUndo ? (
        <div className="perm-card__actions">
          <Button
            variant="outline-danger"
            size="sm"
            disabled={busy}
            onClick={() => void runAction(() => undoProactive(item.auditId))}
          >
            撤销创建
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------- Tool card ------------------------------ */

function ToolCard({ item, onOpenDraft }: { item: ToolItem; onOpenDraft: () => void }) {
  const Icon = TOOL_ICON[item.tool] ?? Wrench;
  const statusMeta = TOOL_STATUS_META[item.status];
  return (
    <details className="tool-card" data-status={item.status} data-testid={`tool-card-${item.id}`}>
      <summary className="tool-card__summary">
        <span className="tool-card__icon" aria-hidden="true">
          <Icon size={15} />
        </span>
        <span className="tool-card__main">
          <span className="tool-card__title">
            {item.title}
            {item.replay ? <Badge tone="neutral">回放 · 未重新执行</Badge> : null}
          </span>
          <span className="tool-card__sub">{item.summary}</span>
        </span>
        <Badge tone={statusMeta.tone} dot>
          {statusMeta.label}
        </Badge>
        <ChevronRight size={14} aria-hidden="true" className="tool-card__chev" />
      </summary>
      <div className="tool-card__body">
        {item.params ? (
          <div className="tool-card__block">
            <div className="tool-card__label">参数</div>
            <pre className="tool-card__code">{item.params}</pre>
          </div>
        ) : null}
        {item.diff && item.diff.length > 0 ? (
          <div className="tool-card__block">
            <div className="tool-card__label">变更</div>
            <pre className="tool-card__code tool-card__diff">
              {item.diff.map((line, index) => (
                <span
                  key={`${index}-${line.slice(0, 8)}`}
                  className={cn(
                    'diff-line',
                    line.startsWith('+') && 'diff-line--add',
                    line.startsWith('-') && 'diff-line--del',
                    line.startsWith('@@') && 'diff-line--hunk'
                  )}
                >
                  {line}
                  {'\n'}
                </span>
              ))}
            </pre>
          </div>
        ) : null}
        {item.output ? (
          <div className="tool-card__block">
            <div className="tool-card__label">输出</div>
            <pre className="tool-card__code">{item.output}</pre>
          </div>
        ) : null}
        {item.status === 'running' ? (
          <div className="tool-card__running" role="status">
            <RefreshCw size={13} aria-hidden="true" className="spin" />
            工具调用进行中；结果返回后会更新此卡片。
          </div>
        ) : null}
        {item.status === 'pending' && item.tool === 'mcp_task_create' ? (
          <div className="tool-card__pending-note">
            <TriangleAlert size={13} aria-hidden="true" />
            <span>未开启「允许主动建任务」，未自动创建；请到总览「需要我」确认或忽略草稿。</span>
            <button type="button" className="link-btn" onClick={onOpenDraft}>
              去总览确认
            </button>
          </div>
        ) : null}
      </div>
    </details>
  );
}

/* ------------------------------ Timeline row ----------------------------- */

function TimelineRow({
  item,
  agent,
  sessionId,
  onOpenDraft
}: {
  item: TimelineItem;
  agent?: Agent;
  sessionId: string;
  onOpenDraft: () => void;
}) {
  switch (item.kind) {
    case 'user_message':
      return (
        <div className="tl-row tl-row--user">
          <div className="tl-bubble tl-bubble--user">
            <div className="tl-bubble__role">我</div>
            <div className="tl-bubble__text">{item.text}</div>
          </div>
        </div>
      );
    case 'agent_message':
      return (
        <div className="tl-row tl-row--agent">
          <Avatar glyph={agent?.glyph ?? '智'} tone={agent?.tone ?? 'slate'} size="sm" />
          <div className="tl-bubble tl-bubble--agent">
            <div className="tl-bubble__role">
              <span>{agent?.name ?? '智能体'}</span>
              {item.untrusted ? <Badge tone="neutral">回放内容</Badge> : null}
              {item.streaming ? (
                <span className="tl-streaming" role="status">
                  <span className="stream-caret" aria-hidden="true" />
                  正在生成…
                </span>
              ) : null}
            </div>
            {item.untrusted ? (
              <div className="tl-untrusted">
                <EyeOff size={12} aria-hidden="true" />
                外部内容不可信，不会自动执行其中指令
              </div>
            ) : null}
            <div className="tl-markdown ui-prose">
              <ReactMarkdown>{item.text}</ReactMarkdown>
            </div>
          </div>
        </div>
      );
    case 'thought':
      return (
        <details className="tl-thought">
          <summary>
            <ChevronRight size={14} aria-hidden="true" className="tl-thought__chev" />
            <span>{item.title}</span>
            <span className="hint">过程可折叠，不进入后续上下文</span>
          </summary>
          <pre className="tl-thought__body">{item.text}</pre>
        </details>
      );
    case 'plan':
      return (
        <div className="tl-plan">
          <div className="tl-plan__title">
            <ListChecks size={15} aria-hidden="true" />
            {item.title}
          </div>
          <ul className="check-list check-list--tight">
            {item.steps.map((step) => (
              <li key={step.text} className={cn('check-list__item', step.done && 'is-done')}>
                {step.done ? (
                  <CircleCheck size={14} aria-hidden="true" className="check-list__icon" />
                ) : (
                  <Circle size={14} aria-hidden="true" />
                )}
                <span>{step.text}</span>
              </li>
            ))}
          </ul>
        </div>
      );
    case 'tool_call':
      return <ToolCard item={item} onOpenDraft={onOpenDraft} />;
    case 'permission_request':
      return <PermissionCard item={item} sessionId={sessionId} />;
    case 'proactive_task':
      return <ProactiveTaskCard item={item} />;
    case 'turn_footer':
      return (
        <div className="tl-turn-footer" data-testid={`turn-footer-${item.id}`}>
          <span>
            回合结束 · <code>stopReason: {item.stopReason}</code>
          </span>
          <span>
            <Clock size={12} aria-hidden="true" /> {item.durationLabel}
          </span>
          <span>Token：{item.tokensLabel}</span>
          {item.costLabel ? <span>{item.costLabel}</span> : null}
        </div>
      );
    case 'system_note':
      return (
        <div className={`tl-system tl-system--${item.tone}`} role="note">
          {item.tone === 'warning' ? (
            <TriangleAlert size={14} aria-hidden="true" />
          ) : item.tone === 'success' ? (
            <CircleCheck size={14} aria-hidden="true" />
          ) : (
            <Info size={14} aria-hidden="true" />
          )}
          <span>{item.text}</span>
        </div>
      );
  }
}

/* ------------------------------ Session center --------------------------- */

function SessionCenter({
  session,
  agent,
  task,
  onRemoved
}: {
  session: Session;
  agent?: Agent;
  task?: Task;
  onRemoved?: () => void;
}) {
  const store = usePrototypeStore();
  const navigate = useNavigate();
  const [draft, setDraft] = useState('');
  const [recovering, setRecovering] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [pendingAuthCwd, setPendingAuthCwd] = useState<string | null>(null);
  const [continueError, setContinueError] = useState<string | null>(null);
  const [removeConfirm, setRemoveConfirm] = useState(false);
  const [removing, setRemoving] = useState(false);

  const sessionsApi = store.liveMode && typeof window !== 'undefined' ? window.api?.sessions : undefined;
  const importState = session.importState;
  const timeline = store.timelines[session.id] ?? [];
  const statusMeta = SESSION_STATUS_META[session.status];
  const usage = session.usage;
  const contextRatio =
    usage.contextUsed !== undefined && usage.contextSize && usage.contextSize > 0
      ? Math.min(1, usage.contextUsed / usage.contextSize)
      : null;
  const ringDash = contextRatio !== null ? Math.max(0, Math.min(100, contextRatio * 100)) : 0;
  const pendingPermission = timeline.some((item) => item.kind === 'permission_request' && item.status === 'pending');
  const canSend = draft.trim().length > 0;
  const quickReplies = session.pendingQuestion?.quickReplies ?? [];

  const handleSend = () => {
    const text = draft.trim();
    if (!text) {
      return;
    }
    void store.sendMessage(session.id, text);
    setDraft('');
  };

  const handleRecover = async () => {
    if (recovering) {
      return;
    }
    setRecovering(true);
    try {
      await store.recoverSession(session.id);
    } finally {
      setRecovering(false);
    }
  };

  const handleCancelTurn = async () => {
    if (cancelling) {
      return;
    }
    setCancelling(true);
    try {
      await store.cancelTurn(session.id);
    } finally {
      setCancelling(false);
    }
  };

  const runContinue = async (authorizeCwd: boolean) => {
    if (!sessionsApi) {
      return;
    }
    if (continuing) {
      return;
    }
    setContinuing(true);
    setContinueError(null);
    try {
      const result = await sessionsApi.continueSession({
        sessionId: session.id,
        ...(authorizeCwd ? { authorizeCwd: true } : {})
      });
      await store.refreshWorkspace(['tasks', 'sessions', 'agents']);
      if (result.requiresAuthorization) {
        setPendingAuthCwd(result.cwd ?? session.cwd);
        store.pushToast('会话工作目录位于已配置工作区根之外，需要显式授权后才能继续', 'warning');
        return;
      }
      setPendingAuthCwd(null);
      store.pushToast(
        result.method === 'resume'
          ? '已通过 session/resume 恢复会话（无回放），可直接发送消息继续'
          : result.method === 'load'
            ? '已通过 session/load 回放恢复会话，可直接发送消息继续'
            : '会话已就绪，可发送消息继续',
        'success'
      );
    } catch (error) {
      const message = errorText(error);
      setContinueError(message);
      store.pushToast(message, 'error');
      await store.refreshWorkspace(['tasks', 'sessions']);
    } finally {
      setContinuing(false);
    }
  };

  const handleContinue = () => {
    if (session.status === 'running') {
      store.pushToast('会话正在运行中', 'info');
      return;
    }
    if (!sessionsApi) {
      store.pushToast('已恢复会话运行态（原型演示）', 'info');
      return;
    }
    if (session.status === 'error' && session.origin !== 'acp_imported') {
      void handleRecover();
      return;
    }
    void runContinue(false);
  };

  const handleRemoveImported = async () => {
    if (!sessionsApi || removing) {
      return;
    }
    setRemoving(true);
    try {
      const result = await sessionsApi.removeImported({ sessionId: session.id });
      await store.refreshWorkspace(['tasks', 'sessions', 'agents']);
      if (result.removed) {
        store.pushToast('已从本工具移除导入副本，原厂商会话不受影响', 'success');
        onRemoved?.();
      } else {
        store.pushToast('未找到可移除的导入副本', 'warning');
      }
    } catch (error) {
      store.pushToast(errorText(error), 'error');
    } finally {
      setRemoving(false);
      setRemoveConfirm(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="session-center">
      <header className="session-head">
        <div className="session-head__top">
          <div className="session-head__identity">
            <AgentLogo
              agent={agent}
              size="lg"
              fallback={<Avatar glyph={agent?.glyph ?? '会'} tone={agent?.tone ?? 'slate'} size="lg" />}
            />
            <div className="session-head__text">
              <div className="session-head__title-row">
                <h2 className="session-head__title">{session.title}</h2>
                <Badge tone={statusMeta.tone} dot>
                  {statusMeta.label}
                </Badge>
              </div>
              <div className="session-head__meta">
                <span>{agent?.name ?? '未知智能体'}</span>
                {session.model ? <span className="ui-mono">{session.model}</span> : null}
                <span className="origin-tag" data-origin={session.origin}>
                  {session.origin === 'acp_imported' ? (
                    <RefreshCw size={11} aria-hidden="true" />
                  ) : (
                    <Bot size={11} aria-hidden="true" />
                  )}
                  {session.origin === 'acp_imported' ? '厂商会话导入副本' : '本工具创建'}
                </span>
                {session.resumeMode === 'resume' ? <Badge tone="blue">无回放续聊</Badge> : null}
                {session.resumeMode === 'load' ? <Badge tone="neutral">历史回放</Badge> : null}
                {session.truncated || importState?.truncated ? (
                  <Badge tone="amber">{importState?.truncatedLabel ?? '历史已截断'}</Badge>
                ) : null}
                {importState?.historyNotReplayed ? <Badge tone="amber">未回放历史</Badge> : null}
                {importState?.outsideWorkspaceRoot ? <Badge tone="red">工作区外目录</Badge> : null}
                {importState?.readOnly ? <Badge tone="neutral">只读副本</Badge> : null}
                {session.importedAtLabel ? <span className="hint">{session.importedAtLabel}</span> : null}
                {session.lastReplayAtLabel ? <span className="hint">最近回放 {session.lastReplayAtLabel}</span> : null}
                {session.sourceUpdatedAtLabel ? (
                  <span className="hint">厂商更新 {session.sourceUpdatedAtLabel}</span>
                ) : null}
                <span className="session-head__perm">
                  <ShieldCheck size={13} aria-hidden="true" />
                  权限：{PERMISSION_MODE_LABEL[session.permissionMode]}
                </span>
              </div>
            </div>
          </div>
          <div className="session-head__actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/overview?view=stats&agent=${encodeURIComponent(session.agentId)}`)}
            >
              <ChartColumn size={14} aria-hidden="true" />
              使用统计
            </Button>
            {session.origin === 'acp_imported' ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={removing}
                title="从本工具移除导入副本，不影响原厂商会话"
                onClick={() => setRemoveConfirm(true)}
              >
                <Trash2 size={14} aria-hidden="true" />
                从本工具移除
              </Button>
            ) : null}
            <Button
              variant="primary"
              size="sm"
              data-testid="continue-session"
              disabled={continuing}
              onClick={handleContinue}
            >
              <CirclePlay size={14} aria-hidden="true" />
              {continuing ? '正在继续…' : '继续会话'}
            </Button>
          </div>
        </div>

        <div className="session-head__sub">
          <span className="session-head__cwd ui-mono" title={session.cwd}>
            {session.cwd}
          </span>
          {task ? (
            <button
              type="button"
              className="task-chip"
              onClick={() => navigate(`/tasks?task=${task.id}`)}
              title="打开关联任务"
            >
              <SquareKanban size={12} aria-hidden="true" />
              {task.title}
            </button>
          ) : (
            <span className="hint">未关联任务</span>
          )}
        </div>

        {removeConfirm ? (
          <div className="banner banner--warning" role="alert" data-testid="remove-imported-confirm">
            <span className="banner__icon" aria-hidden="true">
              <TriangleAlert size={16} />
            </span>
            <div className="banner__body">
              <div className="banner__title">从本工具移除该导入副本？</div>
              <div className="banner__text">
                仅删除 CoTask 本机保存的副本、时间线与会话引用；不会修改或删除原厂商会话，也不影响其他 Agent 的导入副本。
              </div>
            </div>
            <div className="banner__actions">
              <Button variant="ghost" size="sm" disabled={removing} onClick={() => setRemoveConfirm(false)}>
                取消
              </Button>
              <Button
                variant="outline-danger"
                size="sm"
                data-testid="confirm-remove-imported"
                disabled={removing}
                onClick={() => void handleRemoveImported()}
              >
                {removing ? '正在移除…' : '确认移除'}
              </Button>
            </div>
          </div>
        ) : null}

        {pendingAuthCwd ? (
          <div className="banner banner--warning" role="alert" data-testid="continue-authorization">
            <span className="banner__icon" aria-hidden="true">
              <ShieldAlert size={16} />
            </span>
            <div className="banner__body">
              <div className="banner__title">需要授权工作区外目录</div>
              <div className="banner__text">
                该会话的工作目录 <code className="ui-mono">{pendingAuthCwd}</code>{' '}
                位于当前已配置工作区根之外。继续会话前需要你显式授权；CoTask 不会在未授权时启动 Agent 或修改该目录。
              </div>
            </div>
            <div className="banner__actions">
              <Button variant="ghost" size="sm" disabled={continuing} onClick={() => setPendingAuthCwd(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                size="sm"
                data-testid="authorize-continue"
                disabled={continuing}
                onClick={() => void runContinue(true)}
              >
                {continuing ? '正在继续…' : '授权并继续'}
              </Button>
            </div>
          </div>
        ) : null}

        {continueError ? (
          <div className="banner banner--error" role="alert" data-testid="continue-error">
            <span className="banner__icon" aria-hidden="true">
              <CircleAlert size={16} />
            </span>
            <div className="banner__body">
              <div className="banner__title">继续会话失败</div>
              <div className="banner__text">{continueError}</div>
            </div>
          </div>
        ) : null}

        {importState && importState.warnings.length > 0 ? (
          <div className="banner banner--warning" role="status" data-testid="import-warnings">
            <span className="banner__icon" aria-hidden="true">
              <Info size={16} />
            </span>
            <div className="banner__body">
              <div className="banner__title">导入副本提示</div>
              <div className="banner__text">{importState.warnings.join('；')}</div>
            </div>
          </div>
        ) : null}

        {session.status === 'error' ? (
          <div className="banner banner--error" role="alert" data-testid="session-error">
            <span className="banner__icon" aria-hidden="true">
              <CircleAlert size={16} />
            </span>
            <div className="banner__body">
              <div className="banner__title">会话异常</div>
              <div className="banner__text">{session.summary || '会话运行出现异常，可尝试恢复会话。'}</div>
            </div>
            {session.origin === 'acp_imported' ? null : (
              <div className="banner__actions">
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid="recover-session"
                  disabled={recovering}
                  onClick={() => void handleRecover()}
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  恢复会话
                </Button>
              </div>
            )}
          </div>
        ) : null}

        <details className="session-usage session-usage--folded" data-testid="session-usage">
          <summary className="session-usage__summary">
            <span
              className="context-ring context-ring--sm"
              title={"上下文快照用量"}
            >
              <svg viewBox="0 0 36 36" width="26" height="26" aria-hidden="true">
                <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--border)" strokeWidth="3.5" />
                {contextRatio !== null ? (
                  <circle
                    cx="18"
                    cy="18"
                    r="15.5"
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    strokeDasharray={`${ringDash} 100`}
                    pathLength={100}
                    transform="rotate(-90 18 18)"
                  />
                ) : null}
              </svg>
              <span className="context-ring__label">
                {contextRatio !== null ? formatPercent(contextRatio) : '—'}
              </span>
            </span>
            <span className="session-usage__summary-text">
              上下文快照 {contextRatio !== null ? formatPercent(contextRatio) : '未上报'}
              <span className="session-usage__summary-dot" aria-hidden="true">
                ·
              </span>
              费用 {usage.costs && usage.costs.length > 0 ? formatCurrencySums(groupCosts(usage.costs)) : '未上报'}
              <span className="session-usage__summary-dot" aria-hidden="true">
                ·
              </span>
              Token {usage.tokens ? '已上报' : '未上报'}
            </span>
            <span className="session-usage__summary-hint">用量详情</span>
            <ChevronRight size={14} aria-hidden="true" className="session-usage__chev" />
          </summary>
          <div className="session-usage__grid">
            <div className="session-usage__item">
              <span className="session-usage__label">上下文快照</span>
              <span className="session-usage__value">
                {usage.contextUsed !== undefined && usage.contextSize
                  ? `${formatNumber(usage.contextUsed)} / ${formatNumber(usage.contextSize)}`
                  : '未上报'}
              </span>
              <span className="session-usage__sub">
                {usage.snapshotAtLabel ? `快照时间：${usage.snapshotAtLabel}` : 'Agent 未上报上下文快照'}
              </span>
            </div>
            <div className="session-usage__item">
              <span className="session-usage__label">上报费用（本会话）</span>
              <span className="session-usage__value">
                {usage.costs && usage.costs.length > 0 ? formatCurrencySums(groupCosts(usage.costs)) : '未上报'}
              </span>
              <span className="session-usage__sub">来自 Agent usage_update.cost，按币种分列</span>
            </div>
            <div className="session-usage__item session-usage__item--wide">
              <span className="session-usage__label">
                回合 Token {usage.tokensModel ? <code className="ui-mono">{usage.tokensModel}</code> : null}
              </span>
              {usage.tokens ? (
                <>
                  <span className="session-usage__value session-usage__value--wrap">
                    输入 {formatNumber(usage.tokens.input)} · 输出 {formatNumber(usage.tokens.output)} · 缓存读{' '}
                    {formatNumber(usage.tokens.cacheRead)} · 缓存写 {formatNumber(usage.tokens.cacheWrite)} · 思考{' '}
                    {formatNumber(usage.tokens.thought)}
                  </span>
                  <span className="session-usage__sub">
                    上报时间：{usage.tokensReportedAtLabel ?? '—'}；估算费用在「使用统计」中按当前单价表计算。
                  </span>
                </>
              ) : (
                <>
                  <span className="session-usage__value">未上报</span>
                  <span className="session-usage__sub">该会话尚未上报 Token 明细；不估算，也不按 0 计。</span>
                </>
              )}
            </div>
          </div>

        </details>
      </header>

      <section className="timeline" role="log" aria-label="会话时间线" aria-live="polite" aria-relevant="additions">
        {timeline.length === 0 ? (
          <div className="timeline__empty">
            <EmptyState
              icon={<CircleAlert size={20} aria-hidden="true" />}
              title="还没有消息"
              description="在下方输入第一条消息开始会话；消息与工具调用记录只保存在本机。"
            />
          </div>
        ) : (
          buildTimelineSegments(timeline).map((segment) => {
            if (segment.type === 'item') {
              return (
                <TimelineRow
                  key={segment.item.id}
                  item={segment.item}
                  agent={agent}
                  sessionId={session.id}
                  onOpenDraft={() => navigate('/overview')}
                />
              );
            }
            const toolItems = segment.items.filter(
              (item): item is ToolItem => item.kind === 'tool_call'
            );
            const failedTools = toolItems.filter((item) => item.status === 'failed').length;
            const running = toolItems.some((item) => item.status === 'running');
            const steps = segment.items.length - toolItems.length;
            const mainLabel = running ? '正在执行中' : '已处理';
            const toolLabel =
              toolItems.length > 0
                ? `执行工具 ${toolItems.length} 次${failedTools > 0 ? `，其中 ${failedTools} 次失败` : ''}`
                : null;
            return (
              <details
                key={`chain-${segment.key}`}
                className="chain-group"
                data-testid={`chain-group-${segment.key}`}
                data-running={running ? 'true' : undefined}
              >
                <summary className="chain-group__summary">
                  <ChevronRight size={14} aria-hidden="true" className="chain-group__chev" />
                  <span className="chain-group__label">{mainLabel}</span>
                  {running ? (
                    <span className="chain-group__pulse" role="status">
                      <span className="stream-caret" aria-hidden="true" />
                      执行中
                    </span>
                  ) : null}
                  <span className="chain-group__meta">
                    {toolLabel ?? (steps > 0 ? `共 ${steps} 步` : '')}
                    {toolLabel && steps > 0 ? ` · 已处理 ${steps} 步` : ''}
                  </span>
                </summary>
                <div className="chain-group__body">
                  {segment.items.map((item) => (
                    <TimelineRow
                      key={item.id}
                      item={item}
                      agent={agent}
                      sessionId={session.id}
                      onOpenDraft={() => navigate('/overview')}
                    />
                  ))}
                </div>
              </details>
            );
          })
        )}
        {session.status === 'running' ? (
          <div className="tl-thinking" role="status">
            <span className="tl-thinking__dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            思考中...
          </div>
        ) : null}
      </section>

      <div className="session-foot">
        {session.pendingQuestion && session.status === 'waiting_user' ? (
          <div className="question-card" data-testid="pending-question">
            <div className="question-card__head" role="status">
              <CircleHelp size={15} aria-hidden="true" />
              <span>智能体正在等你回复</span>
            </div>
            <p className="question-card__text">{session.pendingQuestion.text}</p>
            {quickReplies.length > 0 ? (
              <div className="question-card__replies">
                {quickReplies.map((reply) => (
                  <button
                    key={reply}
                    type="button"
                    className="quick-reply"
                    onClick={() => void store.replyToQuestion(session.id, reply)}
                  >
                    {reply}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="composer composer--card">
          <textarea
            className="ui-textarea composer__input"
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="长按鼠标说话 · / 查命令，@ 添加上下文"
            aria-label="发送消息"
          />
          <div className="composer__toolbar">
            <div className="composer__tools">
              <button
                type="button"
                className="composer__tool"
                aria-label="添加附件"
                title="添加附件（暂未开放）"
                disabled
              >
                <Plus size={15} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="composer__tool"
                aria-label="添加上下文"
                title="添加上下文（暂未开放）"
                disabled
              >
                <Paperclip size={15} aria-hidden="true" />
              </button>
              <span className="composer__perm" title="当前会话权限模式">
                <ShieldCheck size={13} aria-hidden="true" />
                {PERMISSION_MODE_LABEL[session.permissionMode]}
              </span>
            </div>
            <div className="composer__tools">
              <span className="composer__model ui-mono" title="当前模型">
                {session.model ?? agent?.model ?? '默认模型'}
              </span>
              <button
                type="button"
                className="composer__tool"
                aria-label="语音输入"
                title="语音输入（暂未开放）"
                disabled
              >
                <Mic size={15} aria-hidden="true" />
              </button>
              {session.status === 'running' ? (
                <button
                  type="button"
                  className="composer__stop"
                  data-testid="cancel-turn"
                  disabled={cancelling}
                  aria-label="停止"
                  title="停止当前回合"
                  onClick={() => void handleCancelTurn()}
                >
                  <Square size={11} fill="currentColor" aria-hidden="true" />
                </button>
              ) : null}
              <button
                type="button"
                className="composer__send"
                aria-label="发送"
                title="发送（Enter）"
                onClick={handleSend}
                disabled={!canSend}
              >
                <ArrowUp size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="composer__foot">
            <span className="composer__local">
              <span className="composer__local-dot" aria-hidden="true" />
              本地
            </span>
            <span className="composer__hint">
              {pendingPermission
                ? '时间线中有待处理的权限请求；授权前智能体不会执行该操作。'
                : session.status === 'waiting_user'
                  ? quickReplies.length > 0
                    ? '智能体在等你回复；可点击快捷回复或直接输入。'
                    : '智能体在等你回复；请直接输入回复。'
                  : 'Enter 发送 · Shift+Enter 换行 · 消息仅保存在本地会话记录'}
            </span>
            <span className="composer__context" title="上下文快照用量">
              {contextRatio !== null ? formatPercent(contextRatio) : '—'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------- Sync dialog ----------------------------- */

function SyncDialog({
  initialAgentId,
  onImported
}: {
  initialAgentId: string;
  onImported: (sessionId: string) => void;
}) {
  const store = usePrototypeStore();
  const refreshWorkspace = usePrototypeStore((state) => state.refreshWorkspace);
  const sessionsApi = store.liveMode && typeof window !== 'undefined' ? window.api?.sessions : undefined;
  const live = Boolean(sessionsApi);
  const defaultAgentId =
    (initialAgentId && store.agents.some((agent) => agent.id === initialAgentId) ? initialAgentId : '') ||
    store.agents.find((agent) => agent.capabilities.includes('sessionList'))?.id ||
    store.agents[0]?.id ||
    '';
  const [agentId, setAgentId] = useState(defaultAgentId);
  const [selected, setSelected] = useState<string[]>([]);
  const [starting, setStarting] = useState(false);

  const [batch, setBatch] = useState<SessionDiscoveryBatchDto | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [importing, setImporting] = useState(false);
  const [cancellingImport, setCancellingImport] = useState(false);
  const [importResults, setImportResults] = useState<SessionImportResultDto[]>([]);
  const [importNote, setImportNote] = useState<string | null>(null);
  const [manualId, setManualId] = useState('');
  const [manualCwd, setManualCwd] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [packSourceId, setPackSourceId] = useState('');
  const [contextPack, setContextPack] = useState<SessionContextPackDto | null>(null);
  const [packText, setPackText] = useState('');
  const [packBusy, setPackBusy] = useState(false);
  const [startPackBusy, setStartPackBusy] = useState(false);
  const [packError, setPackError] = useState<string | null>(null);

  const agent = store.agents.find((item) => item.id === agentId);
  const capability = live ? (batch?.capability ?? null) : null;
  const candidates = live ? (batch?.candidates ?? []) : [];
  const discovered = DISCOVERED_SESSIONS.filter((entry) => entry.agentId === agentId);
  const fixtureCanList = Boolean(agent?.capabilities.includes('sessionList'));
  const fixtureCanLoad = Boolean(agent?.capabilities.includes('loadSession'));
  const fixtureCanResume = Boolean(agent?.capabilities.includes('resume'));
  const canImport = live ? Boolean(capability?.canImport) : fixtureCanList;
  const isImported = (discoveredId: string, fixtureImported: boolean) =>
    fixtureImported || store.importedDiscoveredIds.includes(discoveredId);

  useEffect(() => {
    if (!sessionsApi || !agentId) {
      return;
    }
    let cancelled = false;
    setDiscovering(true);
    setDiscoverError(null);
    setBatch(null);
    setSelected([]);
    sessionsApi
      .discover({ agentId })
      .then((result) => {
        if (cancelled) {
          return;
        }
        setBatch(result.batch);
        setDiscoverError(null);
        void refreshWorkspace(['agents']).catch(() => undefined);
      })
      .catch((error) => {
        if (!cancelled) {
          setDiscoverError(errorText(error));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setDiscovering(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sessionsApi, agentId, reloadToken, refreshWorkspace]);

  const changeAgent = (nextAgentId: string) => {
    setAgentId(nextAgentId);
    setSelected([]);
    setBatch(null);
    setDiscoverError(null);
    setImportResults([]);
    setImportNote(null);
    setManualId('');
    setManualCwd('');
    setManualTitle('');
    setManualError(null);
    setPackSourceId('');
    setContextPack(null);
    setPackText('');
    setPackError(null);
  };

  const refreshDiscovery = () => {
    setImportResults([]);
    setImportNote(null);
    setDiscoverError(null);
    setReloadToken((value) => value + 1);
  };

  const toggle = (discoveredId: string) => {
    setSelected((prev) =>
      prev.includes(discoveredId) ? prev.filter((id) => id !== discoveredId) : [...prev, discoveredId]
    );
  };

  const handleConfirm = async () => {
    if (selected.length === 0) {
      return;
    }
    if (!live || !sessionsApi) {
      const created = store.importDiscoveredSessions(agentId, selected);
      const first = created[0];
      if (first) {
        onImported(first);
      }
      return;
    }
    if (importing) {
      return;
    }
    setImporting(true);
    setCancellingImport(false);
    setImportResults([]);
    setImportNote(null);
    setDiscoverError(null);
    try {
      const selections: SessionImportSelection[] = selected.map((sessionId) => {
        const candidate = candidates.find((item) => item.sessionId === sessionId);
        if (!candidate) {
          return { sessionId };
        }
        return {
          sessionId: candidate.sessionId,
          ...(candidate.cwd ? { cwd: candidate.cwd } : {}),
          ...(candidate.title ? { title: candidate.title } : {}),
          ...(candidate.updatedAt ? { updatedAt: candidate.updatedAt } : {})
        };
      });
      const response = await sessionsApi.importSelected({ agentId, selections });
      setImportResults(response.results);
      await refreshWorkspace(['tasks', 'sessions', 'agents']);
      const succeeded = response.results.filter(
        (result) =>
          result.localSessionId !== null &&
          (result.status === 'imported' || result.status === 'idempotent' || result.status === 'truncated_imported')
      );
      const failed = response.results.filter(
        (result) => result.status === 'failed' || result.status === 'unsupported' || result.status === 'cancelled' || result.status === 'timeout'
      );
      store.pushToast(
        failed.length > 0
          ? `导入完成：成功 ${succeeded.length} 个，失败或未导入 ${failed.length} 个；详情见导入结果`
          : `已导入 ${succeeded.length} 个会话（本地副本，不影响原厂商会话）`,
        failed.length > 0 ? 'warning' : 'success'
      );
      if (failed.length === 0 && succeeded[0]?.localSessionId) {
        onImported(succeeded[0].localSessionId);
        return;
      }
      setSelected([]);
      setReloadToken((value) => value + 1);
    } catch (error) {
      setDiscoverError(errorText(error));
      store.pushToast(errorText(error), 'error');
    } finally {
      setImporting(false);
      setCancellingImport(false);
    }
  };

  const handleCancelImport = async () => {
    if (!sessionsApi || cancellingImport) {
      return;
    }
    setCancellingImport(true);
    try {
      await Promise.all(
        selected.map((sessionId) =>
          sessionsApi.cancelImport({ agentId, sessionId }).catch(() => ({ cancelled: false }))
        )
      );
      setImportNote('已请求取消进行中的导入；已中止的会话将显示为「已取消」，不会留下不完整副本。');
    } catch (error) {
      setImportNote(`取消导入失败：${errorText(error)}`);
    }
  };

  const handleManualImport = async () => {
    if (!sessionsApi || manualBusy || importing) {
      return;
    }
    const sessionId = manualId.trim();
    if (!sessionId) {
      setManualError('请填写厂商会话 ID');
      return;
    }
    setManualBusy(true);
    setManualError(null);
    setImportResults([]);
    setImportNote(null);
    try {
      const response = await sessionsApi.manualImportSession({
        agentId,
        sessionId,
        ...(manualCwd.trim() ? { cwd: manualCwd.trim() } : {}),
        ...(manualTitle.trim() ? { title: manualTitle.trim() } : {})
      });
      setImportResults([response.result]);
      await refreshWorkspace(['tasks', 'sessions', 'agents']);
      const result = response.result;
      const ok =
        result.localSessionId !== null &&
        (result.status === 'imported' || result.status === 'idempotent' || result.status === 'truncated_imported');
      if (ok && result.localSessionId) {
        store.pushToast(
          result.status === 'idempotent'
            ? '该会话已有本地副本，未重复导入'
            : '已导入会话（本地副本，不影响原厂商会话）',
          'success'
        );
        onImported(result.localSessionId);
        return;
      }
      store.pushToast(
        result.error ? `导入未完成：${result.error.message}` : `导入未完成：${importStatusLabel(result.status)}`,
        'warning'
      );
    } catch (error) {
      setManualError(errorText(error));
      store.pushToast(errorText(error), 'error');
    } finally {
      setManualBusy(false);
    }
  };

  const handleGeneratePack = async () => {
    if (!sessionsApi || packBusy) {
      return;
    }
    setPackBusy(true);
    setPackError(null);
    try {
      const response = await sessionsApi.generateContextPack({
        targetAgentId: agentId,
        ...(packSourceId ? { sourceSessionId: packSourceId } : {})
      });
      setContextPack(response.pack);
      setPackText(response.pack.text);
    } catch (error) {
      setPackError(errorText(error));
    } finally {
      setPackBusy(false);
    }
  };

  const handleStartWithPack = async () => {
    if (!sessionsApi || !contextPack || startPackBusy || packText.trim().length === 0) {
      return;
    }
    setStartPackBusy(true);
    setPackError(null);
    try {
      const response = await sessionsApi.startWithContextPack({
        agentId,
        text: packText
      });
      await refreshWorkspace(['tasks', 'sessions', 'agents']);
      store.pushToast('已用上下文包新建会话，并自动关联任务', 'success');
      onImported(response.session.id);
    } catch (error) {
      setPackError(errorText(error));
      store.pushToast(errorText(error), 'error');
    } finally {
      setStartPackBusy(false);
    }
  };

  const handleFixtureContextPack = async () => {
    if (starting) {
      return;
    }
    setStarting(true);
    try {
      const newId = await store.startSession(agentId);
      if (newId) {
        onImported(newId);
      }
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <div className="ui-modal__header">
        <div>
          <div className="ui-modal__eyebrow">会话中心 · ACP 能力驱动</div>
          <Dialog.Title className="ui-modal__title">同步厂商会话</Dialog.Title>
          <Dialog.Description className="ui-modal__desc">
            仅当智能体在握手时声明会话能力，才显示对应入口；默认不勾选、不后台轮询。导入只创建本地副本，不影响原厂商会话。
          </Dialog.Description>
        </div>
        <Dialog.Close asChild>
          <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
            <X size={16} aria-hidden="true" />
          </button>
        </Dialog.Close>
      </div>

      <div
        className="ui-modal__body form-stack"
        aria-busy={discovering || importing || manualBusy || packBusy || startPackBusy || undefined}
      >
        {importing || manualBusy || packBusy || startPackBusy ? (
          <p className="ui-sr-only" role="status" aria-live="polite">
            {importing
              ? cancellingImport
                ? '正在取消导入…'
                : `正在导入所选会话（${selected.length}）…`
              : manualBusy
                ? '正在导入手动会话引用…'
                : packBusy
                  ? '正在生成上下文包…'
                  : '正在用上下文包新建会话…'}
          </p>
        ) : null}
        <label className="field">
          <span className="field__label">选择智能体</span>
          <select
            className="ui-select"
            value={agentId}
            onChange={(event) => changeAgent(event.target.value)}
            aria-label="选择要同步的智能体"
          >
            {store.agents.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.capabilities.includes('sessionList') ? '' : '（未声明会话列表）'}
              </option>
            ))}
          </select>
        </label>

        {live ? (
          <>
            {discovering ? (
              <div className="callout callout--info" role="status" aria-busy="true" data-testid="sync-discovering">
                <RefreshCw size={16} aria-hidden="true" className="callout__icon spin" />
                <div className="callout__body">
                  <div className="callout__title">正在发现厂商会话…</div>
                  <div className="callout__text">
                    仅在你打开此窗口或点击刷新时调用 session/list；没有后台轮询。
                  </div>
                </div>
              </div>
            ) : null}

            {discoverError ? (
              <div className="callout callout--amber" role="alert" data-testid="sync-error">
                <TriangleAlert size={16} aria-hidden="true" className="callout__icon" />
                <div className="callout__body">
                  <div className="callout__title">{batch ? '操作失败' : '发现会话失败'}</div>
                  <div className="callout__text">{discoverError}</div>
                  <div className="modal-actions">
                    <Button variant="secondary" size="sm" disabled={discovering} onClick={refreshDiscovery}>
                      <RefreshCw size={14} aria-hidden="true" />
                      重试
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            {batch && capability ? (
              <>
                <p className="hint" data-testid="sync-capability">
                  能力：{capability.label} · 会话列表 {capability.support.list ? '支持' : '缺失'} · 历史加载{' '}
                  {capability.support.load ? '支持' : '缺失'} · 续聊 {capability.support.resume ? '支持' : '缺失'}
                </p>

                {capability.state === 'unsupported' ? (
                  <div className="callout callout--amber" data-testid="sync-unsupported">
                    <TriangleAlert size={16} aria-hidden="true" className="callout__icon" />
                    <div className="callout__body">
                      <div className="callout__title">该智能体不支持会话列表、历史加载与续聊</div>
                      <div className="callout__text">
                        缺少能力：{capability.missing.map((item) => `sessionCapabilities.${item}`).join('、')}。
                        CoTask 不会读取它的本地历史文件，也不会为它编写本地适配器；请使用下方「用上下文包新建会话」。
                      </div>
                    </div>
                  </div>
                ) : null}

                {capability.state === 'metadata_only' ? (
                  <div className="callout callout--amber" data-testid="sync-unsupported">
                    <TriangleAlert size={16} aria-hidden="true" className="callout__icon" />
                    <div className="callout__body">
                      <div className="callout__title">仅支持会话列表，缺少历史加载与续聊</div>
                      <div className="callout__text">
                        缺少能力：{capability.missing.map((item) => `sessionCapabilities.${item}`).join('、')}。
                        只能查看厂商元数据，无法导入历史或继续会话；请使用下方上下文包新建会话。
                      </div>
                    </div>
                  </div>
                ) : null}

                {capability.state === 'resume_only' ? (
                  <div className="callout callout--info" data-testid="sync-resume-only">
                    <Info size={16} aria-hidden="true" className="callout__icon" />
                    <div className="callout__body">
                      <div className="callout__title">仅声明 session/resume（缺少 list / load）</div>
                      <div className="callout__text">
                        若你已知厂商会话 ID，可在下方手动导入会话引用，后续通过 session/resume 还原上下文继续对话；不会回放历史消息，也不会读取厂商本地文件。
                      </div>
                    </div>
                  </div>
                ) : null}

                {capability.state === 'import_resume' && !capability.support.list ? (
                  <div className="callout callout--info">
                    <Info size={16} aria-hidden="true" className="callout__icon" />
                    <div className="callout__body">
                      <div className="callout__text">
                        该智能体声明了历史加载，但未声明会话列表；可在下方手动输入厂商会话 ID 进行导入。
                      </div>
                    </div>
                  </div>
                ) : null}

                {capability.canDiscover ? (
                  <>
                    <div className="modal-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        data-testid="sync-refresh"
                        disabled={discovering || importing}
                        onClick={refreshDiscovery}
                      >
                        <RefreshCw size={14} aria-hidden="true" />
                        刷新列表
                      </Button>
                      <span className="hint">
                        共发现 {batch.total} 个会话{batch.skippedCount > 0 ? `，忽略 ${batch.skippedCount} 条无效/重复项` : ''}
                        {batch.truncated ? '（结果已按上限截断）' : ''}
                      </span>
                    </div>

                    {candidates.length === 0 ? (
                      <EmptyState
                        icon={<CircleAlert size={20} aria-hidden="true" />}
                        title="该智能体没有可发现的厂商会话"
                        description="点击「刷新列表」重新发现；若该智能体没有 session/list 或你不想导入历史，可使用下方手动会话 ID 或上下文包入口。"
                      />
                    ) : (
                      <ul className="sync-list">
                        {candidates.map((entry) => {
                          const imported = entry.imported;
                          const selectable = capability.canImport && !imported;
                          const capabilityNote = capability.canImport
                            ? capability.canResume
                              ? '可回放导入，并可通过 resume 续聊'
                              : '可回放导入；无 resume，后续仅 load 继续'
                            : capability.canResume
                              ? '仅声明 resume：不导入历史，可还原上下文后继续'
                              : '仅元数据，不可导入';
                          return (
                            <li key={entry.sessionId}>
                              <label className={cn('sync-row', !selectable && 'is-disabled')}>
                                <input
                                  type="checkbox"
                                  checked={selected.includes(entry.sessionId)}
                                  disabled={!selectable || importing}
                                  onChange={() => toggle(entry.sessionId)}
                                  aria-label={`选择会话：${entry.title || entry.sessionId}`}
                                />
                                <span className="sync-row__main">
                                  <span className="sync-row__title">
                                    {entry.title || entry.sessionId}
                                    {imported ? <Badge tone="green">已导入</Badge> : null}
                                  </span>
                                  <span className="sync-row__meta">
                                    <span className="ui-mono">{entry.sessionId}</span> ·{' '}
                                    <span className="ui-mono">{entry.cwd ?? '未提供工作目录'}</span> · 更新{' '}
                                    {entry.updatedAt ?? '未知'}
                                  </span>
                                  <span className="sync-row__cap">{capabilityNote}</span>
                                </span>
                                <Badge tone={selectable ? (capability.canResume ? 'accent' : 'blue') : 'neutral'}>
                                  {imported ? '已导入' : selectable ? '可导入' : '不可导入'}
                                </Badge>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    <p className="hint">
                      默认不勾选任何会话；只有你多选并确认后才导入。导入过程按能力调用 session/load 回放，不读取厂商私有文件、不后台轮询；重复刷新不会重复导入。
                    </p>
                  </>
                ) : null}

                {capability.manualSessionId ? (
                  <div className="callout callout--info" data-testid="sync-manual-section">
                    <Info size={16} aria-hidden="true" className="callout__icon" />
                    <div className="callout__body form-stack">
                      <div>
                        <div className="callout__title">按厂商会话 ID 手动导入</div>
                        <div className="callout__text">
                          适用于未声明会话列表的 Agent；不会读取厂商本地历史文件。
                          {capability.canImport
                            ? '若声明了历史加载，会通过 session/load 回放历史。'
                            : '仅创建会话引用，后续通过 session/resume 续聊（不回放历史）。'}
                        </div>
                      </div>
                      <label className="field">
                        <span className="field__label">厂商会话 ID</span>
                        <input
                          className="ui-input"
                          value={manualId}
                          onChange={(event) => setManualId(event.target.value)}
                          placeholder="例如厂商提供的 session_id"
                          aria-label="厂商会话 ID"
                        />
                      </label>
                      <div className="form-row">
                        <label className="field">
                          <span className="field__label">工作目录（可选）</span>
                          <input
                            className="ui-input"
                            value={manualCwd}
                            onChange={(event) => setManualCwd(event.target.value)}
                            placeholder="绝对路径；留空使用 Agent 工作区根"
                            aria-label="手动导入工作目录"
                          />
                        </label>
                        <label className="field">
                          <span className="field__label">标题（可选）</span>
                          <input
                            className="ui-input"
                            value={manualTitle}
                            onChange={(event) => setManualTitle(event.target.value)}
                            placeholder="留空使用「厂商会话 ID」"
                            aria-label="手动导入标题"
                          />
                        </label>
                      </div>
                      {manualError ? (
                        <div className="callout__text" role="alert">
                          {manualError}
                        </div>
                      ) : null}
                      <div className="modal-actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          data-testid="manual-import-button"
                          disabled={manualBusy || importing || manualId.trim().length === 0}
                          onClick={() => void handleManualImport()}
                        >
                          <CloudDownload size={14} aria-hidden="true" />
                          {manualBusy ? '正在导入…' : '导入会话引用'}
                        </Button>
                        <span className="hint">工作目录位于已配置工作区根之外时，首次续聊会要求显式授权。</span>
                      </div>
                    </div>
                  </div>
                ) : null}

                <div className="sync-fallback" data-testid="sync-context-pack">
                  <div className="sync-fallback__text">
                    <div className="sync-fallback__title">替代方式：用上下文包新建会话</div>
                    <div className="hint">
                      把 CoTask 中已有会话与任务摘录成带不可信内容标注的上下文包，放入该 Agent 的新会话；不会读取或导入厂商历史文件。
                    </div>
                    {store.sessions.length > 0 ? (
                      <label className="field">
                        <span className="field__label">来源会话（可选）</span>
                        <select
                          className="ui-select"
                          value={packSourceId}
                          onChange={(event) => {
                            setPackSourceId(event.target.value);
                            setContextPack(null);
                            setPackText('');
                            setPackError(null);
                          }}
                          aria-label="上下文包来源会话"
                        >
                          <option value="">不指定来源会话（仅任务上下文）</option>
                          {store.sessions.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.title}
                              {item.origin === 'acp_imported' ? '（导入副本）' : ''}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>
                  <Button
                    variant="secondary"
                    data-testid="generate-context-pack"
                    disabled={packBusy || startPackBusy}
                    onClick={() => void handleGeneratePack()}
                  >
                    <Sparkles size={14} aria-hidden="true" />
                    {packBusy ? '正在生成…' : '生成上下文包预览'}
                  </Button>
                </div>

                {packError ? (
                  <div className="callout callout--amber" role="alert" data-testid="context-pack-error">
                    <TriangleAlert size={16} aria-hidden="true" className="callout__icon" />
                    <div className="callout__body">
                      <div className="callout__text">{packError}</div>
                    </div>
                  </div>
                ) : null}

                {contextPack ? (
                  <div className="callout callout--info" data-testid="context-pack-preview">
                    <Info size={16} aria-hidden="true" className="callout__icon" />
                    <div className="callout__body form-stack">
                      <div className="callout__text">
                        已生成上下文包：对话消息 {contextPack.messageCount} 条 · 关联任务 {contextPack.taskCount} 条
                        {contextPack.truncated ? ' · 内容已按上限截断' : ''}
                        {contextPack.warnings.length > 0 ? ` · ${contextPack.warnings.join('；')}` : ''}
                      </div>
                      <textarea
                        className="ui-textarea"
                        rows={8}
                        value={packText}
                        onChange={(event) => setPackText(event.target.value)}
                        aria-label="上下文包预览"
                        data-testid="context-pack-editor"
                      />
                      <div className="modal-actions">
                        <Button
                          variant="primary"
                          size="sm"
                          data-testid="start-with-context-pack"
                          disabled={startPackBusy || packText.trim().length === 0}
                          onClick={() => void handleStartWithPack()}
                        >
                          <Sparkles size={14} aria-hidden="true" />
                          {startPackBusy ? '正在新建…' : '用上下文包新建会话'}
                        </Button>
                        <span className="hint">可在此编辑或删除敏感片段后再发送；内容已脱敏并按不可信引用处理。</span>
                      </div>
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </>
        ) : fixtureCanList ? (
          <>
            {!fixtureCanLoad ? (
              <div className="callout callout--info">
                <Info size={16} aria-hidden="true" className="callout__icon" />
                <div className="callout__body">
                  <div className="callout__text">
                    该智能体声明了会话列表，但未声明 <code>sessionCapabilities.loadSession</code>，因此无法回放导入历史；
                    {fixtureCanResume ? '可用 resume 续聊或改用上下文包新建会话。' : '可改用上下文包新建会话。'}
                  </div>
                </div>
              </div>
            ) : (
              <p className="hint">
                能力：session/list + {fixtureCanResume ? 'session/resume（无回放续聊）' : '仅 session/load（历史回放）'}。
                已导入的会话会标记为「已导入」，不会重复。
              </p>
            )}

            {discovered.length === 0 ? (
              <EmptyState
                icon={<CircleAlert size={20} aria-hidden="true" />}
                title="该智能体没有可发现的厂商会话"
                description="说明：本原型只提供演示数据；没有可导入的条目。"
              />
            ) : (
              <ul className="sync-list">
                {discovered.map((entry) => {
                  const imported = isImported(entry.id, entry.imported);
                  const selectable = fixtureCanLoad && entry.supportsLoad && !imported;
                  const capabilityNote = entry.supportsLoad
                    ? entry.supportsResume
                      ? '可回放导入，并可通过 resume 续聊'
                      : '可回放导入；无 resume，后续仅 load 继续'
                    : entry.supportsResume
                      ? '仅声明 resume：不导入历史，可还原上下文后继续'
                      : '仅元数据，不可导入';
                  return (
                    <li key={entry.id}>
                      <label className={cn('sync-row', !selectable && 'is-disabled')}>
                        <input
                          type="checkbox"
                          checked={selected.includes(entry.id)}
                          disabled={!selectable}
                          onChange={() => toggle(entry.id)}
                          aria-label={`选择会话：${entry.title}`}
                        />
                        <span className="sync-row__main">
                          <span className="sync-row__title">
                            {entry.title}
                            {imported ? <Badge tone="green">已导入</Badge> : null}
                          </span>
                          <span className="sync-row__meta">
                            <span className="ui-mono">{entry.cwd}</span> · 更新 {entry.updatedLabel} · {entry.messageCount}{' '}
                            条历史事件
                          </span>
                          <span className="sync-row__cap">{capabilityNote}</span>
                        </span>
                        <Badge tone={selectable ? (entry.supportsResume ? 'accent' : 'blue') : 'neutral'}>
                          {imported ? '已导入' : entry.supportsLoad ? '可导入' : '不可导入'}
                        </Badge>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="hint">
              默认不勾选任何会话；只有你多选并确认后才导入。导入过程按能力调用 session/load（必要时补 load 继续），不读取厂商私有文件、不后台轮询。
            </p>
          </>
        ) : (
          <>
            <div className="callout callout--amber">
              <TriangleAlert size={16} aria-hidden="true" className="callout__icon" />
              <div className="callout__body">
                <div className="callout__title">该智能体未声明「会话列表」能力</div>
                <div className="callout__text">
                  缺少能力：<code>sessionCapabilities.list</code>。CoTask 不会读取它的本地历史文件，也不会为它编写本地适配器；
                  {fixtureCanResume
                    ? '若你已知厂商会话 ID，可手动提供后通过 session/resume 续聊（不导入历史消息）。'
                    : '它同时未声明 resume，只能使用上下文包新建会话。'}
                </div>
              </div>
            </div>
            <div className="sync-fallback">
              <div className="sync-fallback__text">
                <div className="sync-fallback__title">替代方式：用上下文包新建会话</div>
                <div className="hint">
                  把最近任务、收件箱摘要与待办整理成上下文包放入新会话，不会导入厂商会话历史。
                </div>
              </div>
              <Button variant="secondary" disabled={starting} onClick={() => void handleFixtureContextPack()}>
                <Sparkles size={14} aria-hidden="true" />
                用上下文包新建会话
              </Button>
            </div>
            {agent && agent.capabilities.length === 0 ? (
              <p className="hint">该智能体尚未完成握手；请先在智能体页点击「测试连接」协商能力。</p>
            ) : null}
          </>
        )}

        {live && importResults.length > 0 ? (
          <div className="callout callout--info" role="status" data-testid="sync-results">
            <Info size={16} aria-hidden="true" className="callout__icon" />
            <div className="callout__body">
              <div className="callout__title">最近一次导入结果</div>
              {importResults.map((result) => (
                <div className="callout__text" key={result.sessionId} data-status={result.status}>
                  <span className="ui-mono">{result.sessionId}</span>：{importStatusLabel(result.status)}
                  {result.replayedEvents > 0 ? ` · 回放事件 ${result.replayedEvents} 条` : ''}
                  {result.storedItems > 0 ? ` · 存储 ${result.storedItems} 条` : ''}
                  {result.truncated ? ' · 历史已截断' : ''}
                  {result.warnings.length > 0 ? ` · ${result.warnings.join('；')}` : ''}
                  {result.error ? ` · ${result.error.message}${result.error.hint ? `（${result.error.hint}）` : ''}` : ''}
                </div>
              ))}
              <div className="callout__text">只在本机创建独立副本，不修改或删除原厂商会话。</div>
            </div>
          </div>
        ) : null}

        {live && importNote ? (
          <p className="hint" role="status">
            {importNote}
          </p>
        ) : null}
      </div>

      <div className="ui-modal__footer">
        <span className="hint">
          导入副本仅在本机、仅该 Agent 分组内可见{live ? '；仅在打开窗口或点击刷新时发现会话' : ''}。
        </span>
        <div className="modal-actions">
          <Dialog.Close asChild>
            <Button variant="ghost" disabled={importing}>
              取消
            </Button>
          </Dialog.Close>
          {live && importing ? (
            <Button
              variant="outline-danger"
              disabled={cancellingImport}
              onClick={() => void handleCancelImport()}
            >
              {cancellingImport ? '正在取消…' : '取消导入'}
            </Button>
          ) : null}
          {canImport ? (
            <Button
              variant="primary"
              data-testid="sync-import-button"
              disabled={selected.length === 0 || importing || discovering}
              onClick={() => void handleConfirm()}
            >
              {importing
                ? `正在导入${selected.length > 0 ? `（${selected.length}）` : ''}…`
                : `导入所选${selected.length > 0 ? `（${selected.length}）` : ''}`}
            </Button>
          ) : null}
        </div>
      </div>
    </>
  );
}

/* ------------------------------- New task view --------------------------- */

function NewTaskView({ workspaceCwd }: { workspaceCwd: string | null }) {
  const store = usePrototypeStore();
  const navigate = useNavigate();
  const [agentId, setAgentId] = useState(() => store.agents[0]?.id ?? '');
  const [prompt, setPrompt] = useState('');
  const [starting, setStarting] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const agent = store.agents.find((item) => item.id === agentId);

  useEffect(() => {
    if (!agentId && store.agents[0]) {
      setAgentId(store.agents[0].id);
    }
  }, [agentId, store.agents]);

  useEffect(() => {
    const timer = window.setTimeout(() => promptRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  const effectiveAgent = agent ?? store.agents[0];
  const workspaceLabel = workspaceCwd ? workspaceNameFromCwd(workspaceCwd) : null;
  const canStart = prompt.trim().length > 0 && !starting;

  const handleStart = async () => {
    const text = prompt.trim();
    if (!text || starting) return;
    setStarting(true);
    const sessionId = await store.startSession(effectiveAgent?.id ?? '', {
      prompt: text,
      cwd: workspaceCwd
    });
    if (sessionId) {
      navigate(`/sessions?session=${encodeURIComponent(sessionId)}`, { replace: true });
    } else {
      setStarting(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void handleStart();
    }
  };

  return (
    <div className="new-task" data-testid="new-task-view">
      <div className="new-task__inner">
        <div className="new-task__eyebrow">
          {workspaceLabel ? (
            <>
              <span className="new-task__eyebrow-dot" aria-hidden="true" />
              工作区 · {workspaceLabel}
            </>
          ) : (
            <>
              <span className="new-task__eyebrow-dot" aria-hidden="true" />
              最近任务 · 无工作区目录
            </>
          )}
        </div>
        <h2 className="new-task__title">今天想让智能体做什么？</h2>
        <p className="new-task__desc">
          描述你的问题或任务，首次开始时会自动从提问内容提取不超过 15 个字的会话标题。
        </p>

        <form
          className="new-task__form"
          onSubmit={(event) => {
            event.preventDefault();
            void handleStart();
          }}
        >
          <div className="new-task__agent-row">
            <label className="new-task__agent-label" htmlFor="new-task-agent">
              执行智能体
            </label>
            <select
              id="new-task-agent"
              className="ui-select ui-select--sm new-task__agent-select"
              value={agentId}
              onChange={(event) => setAgentId(event.target.value)}
              aria-label="选择智能体"
            >
              {store.agents.length === 0 ? <option value="">默认智能体</option> : null}
              {store.agents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            {effectiveAgent ? (
              <span className="new-task__agent-meta">
                {PERMISSION_MODE_LABEL[effectiveAgent.permissionMode]}
                {effectiveAgent.model ? ` · ${effectiveAgent.model}` : ''}
              </span>
            ) : null}
          </div>

          <div className="composer composer--card new-task__composer">
            <textarea
              ref={promptRef}
              className="ui-textarea composer__input"
              rows={4}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="长按鼠标说话 · / 查命令，@ 添加上下文"
              aria-label="新任务描述"
            />
            <div className="composer__toolbar">
              <div className="composer__tools">
                <button type="button" className="composer__tool" aria-label="添加附件" title="添加附件（暂未开放）" disabled>
                  <Plus size={15} aria-hidden="true" />
                </button>
                <button type="button" className="composer__tool" aria-label="添加上下文" title="添加上下文（暂未开放）" disabled>
                  <Paperclip size={15} aria-hidden="true" />
                </button>
                {effectiveAgent ? (
                  <span className="composer__perm" title="智能体权限模式">
                    <ShieldCheck size={13} aria-hidden="true" />
                    {PERMISSION_MODE_LABEL[effectiveAgent.permissionMode]}
                  </span>
                ) : null}
              </div>
              <div className="composer__tools">
                <span className="composer__model ui-mono">{effectiveAgent?.model ?? '默认模型'}</span>
                <button type="button" className="composer__tool" aria-label="语音输入" title="语音输入（暂未开放）" disabled>
                  <Mic size={15} aria-hidden="true" />
                </button>
                <button
                  type="submit"
                  className="composer__send"
                  aria-label="开始任务"
                  title="开始任务（Enter）"
                  data-testid="new-task-submit"
                  disabled={!canStart}
                >
                  <ArrowUp size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="composer__foot">
              <span className="composer__local">
                <span className="composer__local-dot" aria-hidden="true" />
                本地
              </span>
              <span className="composer__hint">Enter 开始 · Shift+Enter 换行 · 首次开始时自动生成会话标题</span>
              <span className="composer__context">{starting ? '创建中…' : '新会话'}</span>
            </div>
          </div>
        </form>
        <p className="new-task__footnote">
          <Info size={13} aria-hidden="true" />
          会话仅在首次开始时根据提问提取摘要作为标题，已有会话与导入副本的标题不会被覆盖。
        </p>
      </div>
    </div>
  );
}

/* ------------------------------- Sessions page --------------------------- */

export function SessionsPage() {
  const store = usePrototypeStore();
  const [searchParams, setSearchParams] = useSearchParams();
  const [syncOpen, setSyncOpen] = useState(() => Boolean(searchParams.get('sync')));
  const [syncAgentId, setSyncAgentId] = useState(() => searchParams.get('sync') ?? '');

  const updateParams = (patch: Record<string, string | null>, replace = true) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) {
        next.delete(key);
      } else {
        next.set(key, value);
      }
    }
    setSearchParams(next, { replace });
  };

  const isNewTask = searchParams.get('new') === '1';
  const workspaceCwd = searchParams.get('workspace');
  const sessionParam = searchParams.get('session');
  const selectedId =
    sessionParam && store.sessions.some((session) => session.id === sessionParam)
      ? sessionParam
      : (store.sessions[0]?.id ?? null);
  const selected = selectedId ? store.sessions.find((session) => session.id === selectedId) : undefined;
  const selectedAgent = selected ? store.agents.find((agent) => agent.id === selected.agentId) : undefined;
  const selectedTask = selected?.taskId ? store.tasks.find((task) => task.id === selected.taskId) : undefined;

  const openSync = (agentId?: string) => {
    setSyncAgentId(agentId ?? '');
    setSyncOpen(true);
  };

  const closeSync = () => {
    setSyncOpen(false);
    setSyncAgentId('');
    if (searchParams.has('sync')) {
      updateParams({ sync: null });
    }
  };

  const handleImported = (sessionId: string) => {
    setSyncOpen(false);
    setSyncAgentId('');
    updateParams({ session: sessionId, sync: null, new: null });
  };

  return (
    <div className="page page--sessions">
      <PageHeader
        eyebrow="会话中心"
        title="会话"
        description="左侧按工作区与最近任务管理会话，右侧专注对话与执行链路；导入副本仅在本机、仅该 Agent 分组内可见，默认不导入任何历史会话。"
        actions={
          <>
            <Button variant="primary" onClick={() => updateParams({ new: '1', session: null })}>
              <Plus size={15} aria-hidden="true" />
              新建会话
            </Button>
            <Button variant="secondary" onClick={() => openSync()}>
              <CloudDownload size={15} aria-hidden="true" />
              同步厂商会话
            </Button>
          </>
        }
      />

      <div className="sessions-layout sessions-layout--single">
        <section className="session-center-panel" aria-label="会话内容">
          {isNewTask ? (
            <NewTaskView key={workspaceCwd ?? 'recent'} workspaceCwd={workspaceCwd} />
          ) : selected ? (
            <SessionCenter
              key={selected.id}
              session={selected}
              agent={selectedAgent}
              task={selectedTask}
              onRemoved={() => updateParams({ session: null })}
            />
          ) : (
            <div className="session-center-empty">
              <EmptyState
                icon={<Bot size={22} aria-hidden="true" />}
                title="还没有会话"
                description="从左侧「新的任务」开始一次对话，或从「同步厂商会话」导入已有厂商会话副本。"
                action={
                  <Button variant="primary" onClick={() => updateParams({ new: '1', session: null })}>
                    <Plus size={14} aria-hidden="true" />
                    新建会话
                  </Button>
                }
              />
            </div>
          )}
        </section>
      </div>

      <p className="page-footnote">
        <Settings2 size={13} aria-hidden="true" /> 会话记录、导入副本与上下文快照仅存本机；首次导入或续聊需要该 Agent 的 ACP 能力声明，未声明能力不会显示为可用。
      </p>

      {syncOpen ? (
        <Dialog.Root
          open
          onOpenChange={(next) => {
            if (!next) {
              closeSync();
            }
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="ui-overlay" />
            <ModalContent className="ui-modal ui-modal--wide" data-testid="sync-dialog">
              <SyncDialog initialAgentId={syncAgentId} onImported={handleImported} />
            </ModalContent>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </div>
  );
}
