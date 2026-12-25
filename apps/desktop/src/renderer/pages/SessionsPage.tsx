import { useMemo, useState, type KeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import ReactMarkdown from 'react-markdown';
import {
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
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  SquareKanban,
  SquareTerminal,
  TriangleAlert,
  Wrench,
  X
} from 'lucide-react';
import { Avatar, Badge, Button, EmptyState, cn } from '@cotast/ui';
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
        {pending ? <span className="perm-card__waiting">等待你的决定</span> : null}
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
        {pending ? <span className="perm-card__waiting">待你确认</span> : null}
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
          <div className="tool-card__running">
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
                <span className="tl-streaming">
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
  task
}: {
  session: Session;
  agent?: Agent;
  task?: Task;
}) {
  const store = usePrototypeStore();
  const navigate = useNavigate();
  const [draft, setDraft] = useState('');
  const [recovering, setRecovering] = useState(false);
  const [cancelling, setCancelling] = useState(false);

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

  const handleContinue = () => {
    if (session.status === 'running') {
      store.pushToast('会话正在运行中', 'info');
      return;
    }
    if (typeof window !== 'undefined' && window.api) {
      if (session.status === 'error') {
        void handleRecover();
        return;
      }
      store.pushToast('发送消息即可继续会话', 'info');
      return;
    }
    store.pushToast('已恢复会话运行态（原型演示）', 'info');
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
            <Avatar glyph={agent?.glyph ?? '会'} tone={agent?.tone ?? 'slate'} size="lg" />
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
                {session.truncated ? <Badge tone="amber">历史已截断</Badge> : null}
                {session.importedAtLabel ? <span className="hint">{session.importedAtLabel}</span> : null}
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
            <Button
              variant="primary"
              size="sm"
              onClick={handleContinue}
            >
              <CirclePlay size={14} aria-hidden="true" />
              继续会话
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

        {session.status === 'error' ? (
          <div className="banner banner--error" role="alert" data-testid="session-error">
            <span className="banner__icon" aria-hidden="true">
              <CircleAlert size={16} />
            </span>
            <div className="banner__body">
              <div className="banner__title">会话异常</div>
              <div className="banner__text">{session.summary || '会话运行出现异常，可尝试恢复会话。'}</div>
            </div>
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
          </div>
        ) : null}

        <div className="session-usage" data-testid="session-usage">
          <div className="context-ring" title="上下文快照用量">
            <svg viewBox="0 0 36 36" width="42" height="42" aria-hidden="true">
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
            <span className="context-ring__label">{contextRatio !== null ? formatPercent(contextRatio) : '—'}</span>
          </div>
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
        </div>
      </header>

      <div className="timeline" aria-label="会话时间线">
        {timeline.length === 0 ? (
          <div className="timeline__empty">
            <EmptyState
              icon={<CircleAlert size={20} aria-hidden="true" />}
              title="还没有消息"
              description="在下方输入第一条消息开始会话；消息与工具调用记录只保存在本机。"
            />
          </div>
        ) : (
          timeline.map((item) => (
            <TimelineRow
              key={item.id}
              item={item}
              agent={agent}
              sessionId={session.id}
              onOpenDraft={() => navigate('/overview')}
            />
          ))
        )}
      </div>

      <div className="session-foot">
        {session.pendingQuestion && session.status === 'waiting_user' ? (
          <div className="question-card" data-testid="pending-question">
            <div className="question-card__head">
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

        <div className="composer">
          <textarea
            className="ui-textarea composer__input"
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={`给「${agent?.name ?? '智能体'}」发送消息（Enter 发送，Shift+Enter 换行）`}
            aria-label="发送消息"
          />
          <div className="composer__bar">
            <span className="hint">
              {pendingPermission
                ? '时间线中有待处理的权限请求；授权前智能体不会执行该操作。'
                : session.status === 'waiting_user'
                  ? quickReplies.length > 0
                    ? '智能体在等你回复；可点击快捷回复或直接输入。'
                    : '智能体在等你回复；请直接输入回复。'
                  : 'Enter 发送 · Shift+Enter 换行 · 消息仅保存在本地会话记录'}
            </span>
            {session.status === 'running' ? (
              <Button
                variant="outline-danger"
                size="sm"
                data-testid="cancel-turn"
                disabled={cancelling}
                onClick={() => void handleCancelTurn()}
              >
                停止
              </Button>
            ) : null}
            <Button variant="primary" size="sm" onClick={handleSend} disabled={!canSend}>
              <Send size={14} aria-hidden="true" />
              发送
            </Button>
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
  const defaultAgentId =
    (initialAgentId && store.agents.some((agent) => agent.id === initialAgentId) ? initialAgentId : '') ||
    store.agents.find((agent) => agent.capabilities.includes('sessionList'))?.id ||
    store.agents[0]?.id ||
    '';
  const [agentId, setAgentId] = useState(defaultAgentId);
  const [selected, setSelected] = useState<string[]>([]);
  const [starting, setStarting] = useState(false);

  const agent = store.agents.find((item) => item.id === agentId);
  const canList = Boolean(agent?.capabilities.includes('sessionList'));
  const canLoad = Boolean(agent?.capabilities.includes('loadSession'));
  const canResume = Boolean(agent?.capabilities.includes('resume'));
  const discovered = DISCOVERED_SESSIONS.filter((entry) => entry.agentId === agentId);
  const isImported = (discoveredId: string, fixtureImported: boolean) =>
    fixtureImported || store.importedDiscoveredIds.includes(discoveredId);

  const toggle = (discoveredId: string) => {
    setSelected((prev) =>
      prev.includes(discoveredId) ? prev.filter((id) => id !== discoveredId) : [...prev, discoveredId]
    );
  };

  const handleConfirm = () => {
    if (selected.length === 0) {
      return;
    }
    const created = store.importDiscoveredSessions(agentId, selected);
    const first = created[0];
    if (first) {
      onImported(first);
    }
  };

  const handleContextPack = async () => {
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

      <div className="ui-modal__body form-stack">
        <label className="field">
          <span className="field__label">选择智能体</span>
          <select
            className="ui-select"
            value={agentId}
            onChange={(event) => {
              setAgentId(event.target.value);
              setSelected([]);
            }}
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

        {!canList ? (
          <>
            <div className="callout callout--amber">
              <TriangleAlert size={16} aria-hidden="true" className="callout__icon" />
              <div className="callout__body">
                <div className="callout__title">该智能体未声明「会话列表」能力</div>
                <div className="callout__text">
                  缺少能力：<code>sessionCapabilities.list</code>。CoTast 不会读取它的本地历史文件，也不会为它编写本地适配器；
                  {canResume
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
              <Button variant="secondary" disabled={starting} onClick={() => void handleContextPack()}>
                <Sparkles size={14} aria-hidden="true" />
                用上下文包新建会话
              </Button>
            </div>
            {agent && agent.capabilities.length === 0 ? (
              <p className="hint">该智能体尚未完成握手；请先在智能体页点击「测试连接」协商能力。</p>
            ) : null}
          </>
        ) : (
          <>
            {!canLoad ? (
              <div className="callout callout--info">
                <Info size={16} aria-hidden="true" className="callout__icon" />
                <div className="callout__body">
                  <div className="callout__text">
                    该智能体声明了会话列表，但未声明 <code>sessionCapabilities.loadSession</code>，因此无法回放导入历史；
                    {canResume ? '可用 resume 续聊或改用上下文包新建会话。' : '可改用上下文包新建会话。'}
                  </div>
                </div>
              </div>
            ) : (
              <p className="hint">
                能力：session/list + {canResume ? 'session/resume（无回放续聊）' : '仅 session/load（历史回放）'}。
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
                  const selectable = canLoad && entry.supportsLoad && !imported;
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
        )}
      </div>

      <div className="ui-modal__footer">
        <span className="hint">导入副本仅在本机、仅该 Agent 分组内可见。</span>
        <div className="modal-actions">
          <Dialog.Close asChild>
            <Button variant="ghost">取消</Button>
          </Dialog.Close>
          {canList ? (
            <Button variant="primary" disabled={selected.length === 0} onClick={handleConfirm}>
              导入所选{selected.length > 0 ? `（${selected.length}）` : ''}
            </Button>
          ) : null}
        </div>
      </div>
    </>
  );
}

/* ------------------------------- Sessions page --------------------------- */

export function SessionsPage() {
  const store = usePrototypeStore();
  const [searchParams, setSearchParams] = useSearchParams();

  const [query, setQuery] = useState('');
  const [agentFilter, setAgentFilter] = useState(() => searchParams.get('agent') ?? '');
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

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return store.sessions.filter((session) => {
      if (agentFilter && session.agentId !== agentFilter) {
        return false;
      }
      if (q && !`${session.title} ${session.summary}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [store.sessions, agentFilter, query]);

  const groups = useMemo(() => {
    const order = store.agents.map((agent) => agent.id);
    const map = new Map<string, Session[]>();
    for (const session of filtered) {
      const list = map.get(session.agentId) ?? [];
      list.push(session);
      map.set(session.agentId, list);
    }
    return [...map.entries()]
      .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
      .map(([agentId, sessions]) => ({
        agentId,
        agent: store.agents.find((agent) => agent.id === agentId),
        sessions
      }));
  }, [filtered, store.agents]);

  const sessionParam = searchParams.get('session');
  const selectedId =
    sessionParam && store.sessions.some((session) => session.id === sessionParam)
      ? sessionParam
      : (filtered[0]?.id ?? null);
  const selected = selectedId ? store.sessions.find((session) => session.id === selectedId) : undefined;
  const selectedAgent = selected ? store.agents.find((agent) => agent.id === selected.agentId) : undefined;
  const selectedTask = selected?.taskId ? store.tasks.find((task) => task.id === selected.taskId) : undefined;
  const filterAgent = agentFilter ? store.agents.find((agent) => agent.id === agentFilter) : undefined;

  const changeAgentFilter = (next: string) => {
    setAgentFilter(next);
    const patch: Record<string, string | null> = { session: null, agent: next || null };
    updateParams(patch);
  };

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
    updateParams({ session: sessionId, sync: null });
  };

  return (
    <div className="page page--sessions">
      <PageHeader
        eyebrow="会话中心"
        title="会话"
        description="按 Agent 分组展示本工具创建与同步自厂商 Agent 的会话；导入副本仅在本机、仅该 Agent 分组内可见，默认不导入任何历史会话。"
        actions={
          <Button variant="secondary" onClick={() => openSync()}>
            <CloudDownload size={15} aria-hidden="true" />
            同步厂商会话
          </Button>
        }
      />

      <div className="sessions-layout">
        <aside className="session-panel" aria-label="会话列表">
          <div className="session-panel__filters">
            <input
              className="ui-input ui-input--search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索会话标题或摘要"
              aria-label="搜索会话"
            />
            <select
              className="ui-select ui-select--sm"
              value={agentFilter}
              onChange={(event) => changeAgentFilter(event.target.value)}
              aria-label="按智能体筛选会话"
            >
              <option value="">全部智能体</option>
              {store.agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
            {agentFilter ? (
              <div className="session-panel__chip">
                <span className="filter-chip">
                  智能体：{filterAgent?.name ?? agentFilter}
                  <button type="button" aria-label="清除智能体会话筛选" onClick={() => changeAgentFilter('')}>
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              </div>
            ) : null}
          </div>

          <div className="session-groups">
            {groups.length === 0 ? (
              <EmptyState
                icon={<Search size={20} aria-hidden="true" />}
                title="没有匹配的会话"
                description="调整搜索关键词或智能体筛选；也可以从右上方「同步厂商会话」导入。"
              />
            ) : (
              groups.map((group) => (
                <section key={group.agentId} className="session-group" aria-label={`${group.agent?.name ?? '未知智能体'}的会话`}>
                  <header className="session-group__head">
                    <Avatar
                      glyph={group.agent?.glyph ?? '?'}
                      tone={group.agent?.tone ?? 'slate'}
                      size="sm"
                    />
                    <span className="session-group__name">{group.agent?.name ?? '未知智能体'}</span>
                    <span className="session-group__count">{group.sessions.length}</span>
                  </header>
                  <ul className="session-list">
                    {group.sessions.map((session) => {
                      const meta = SESSION_STATUS_META[session.status];
                      return (
                        <li key={session.id}>
                          <button
                            type="button"
                            className={cn('session-item', session.id === selectedId && 'is-active')}
                            aria-current={session.id === selectedId ? 'true' : undefined}
                            aria-label={`打开会话：${session.title}`}
                            onClick={() => updateParams({ session: session.id })}
                          >
                            <span className="session-item__title">{session.title}</span>
                            <span className="session-item__meta">
                              <Badge tone={meta.tone} dot>
                                {meta.label}
                              </Badge>
                              <span className="origin-mini" data-origin={session.origin}>
                                {session.origin === 'acp_imported' ? '厂商副本' : '本工具创建'}
                              </span>
                              {session.resumeMode === 'resume' ? (
                                <span className="origin-mini" data-origin="resume">
                                  无回放续聊
                                </span>
                              ) : null}
                              <span className="session-item__time">{session.updatedLabel}</span>
                            </span>
                            <span className="session-item__summary">{session.summary}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))
            )}
          </div>
        </aside>

        <section className="session-center-panel" aria-label="会话内容">
          {selected ? (
            <SessionCenter
              key={selected.id}
              session={selected}
              agent={selectedAgent}
              task={selectedTask}
            />
          ) : (
            <div className="session-center-empty">
              <EmptyState
                icon={<Bot size={22} aria-hidden="true" />}
                title="选择一个会话开始查看"
                description="左侧按 Agent 分组列出会话；没有合适的会话时，可以新建或从「同步厂商会话」导入。"
                action={
                  <Button variant="secondary" onClick={() => openSync()}>
                    <CloudDownload size={14} aria-hidden="true" />
                    同步厂商会话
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
            <Dialog.Content className="ui-modal ui-modal--wide" data-testid="sync-dialog">
              <SyncDialog initialAgentId={syncAgentId} onImported={handleImported} />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </div>
  );
}
