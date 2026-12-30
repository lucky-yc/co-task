import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { ModalContent } from '../components/ModalContent';
import {
  SESSION_ATTACHMENT_MAX_BYTES,
  SESSION_ATTACHMENT_MAX_COUNT,
  SESSION_ATTACHMENT_MAX_TOTAL_BYTES,
  type AgentCommand,
  type ExternalAgentEffort,
  type SessionAttachmentInput,
  type SessionAttachmentKind,
  type SessionContextPackDto,
  type SessionDiscoveryBatchDto,
  type SessionImportResultDto,
  type SessionImportSelection,
  type WorkspaceFileEntry
} from '@cotask/core';
import {
  ArrowDown,
  ArrowUp,
  Bot,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CirclePlay,
  CircleX,
  ClipboardList,
  Clock,
  CloudDownload,
  Command,
  Copy,
  Eye,
  EyeOff,
  File,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Gauge,
  GitBranch,
  Image as ImageIcon,
  Info,
  LoaderCircle,
  Paperclip,
  PenLine,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  SquareKanban,
  Trash2,
  TriangleAlert,
  X,
  type LucideIcon
} from 'lucide-react';
import { Avatar, Badge, Button, EmptyState, cn } from '@cotask/ui';
import type {
  Agent,
  PermissionMode,
  PermissionRisk,
  ProactiveTaskStatus,
  Session,
  SessionStatus,
  Task,
  TimelineAttachment,
  TimelineItem,
  ToolName,
  ToolStatus
} from '../fixtures/types';
import { DISCOVERED_SESSIONS, PERMISSION_MODE_LABEL, PERMISSION_MODE_OPTIONS } from '../fixtures/data';
import { formatMonthDayTimeLabel, formatPercent, formatTimestampLabel, PRIORITY_LABEL, type BadgeToneName } from '../lib/format';
import { copyTextToClipboard } from '../lib/clipboard';
import { usePrototypeStore, type AgentModelsState } from '../store';
import { AgentLogo } from '../components/AgentLogo';
import { MarkdownContent } from '../components/MarkdownContent';
import { AttachmentPreviewDialog } from '../components/AttachmentPreviewDialog';
import { HealthBadge } from '../components/common';
import {
  buildAttachmentPreview,
  fileExtensionOf,
  formatAttachmentSize,
  isDocumentPreviewAttachment,
  isPreviewableAttachment,
  type AttachmentPreviewLike
} from '../lib/attachment-preview';
import { buildWorkspaceRefs } from '../lib/composer-context';
import { externalAgentProviderIdFromAgentId, workspaceNameFromCwd } from '../lib/sessionWorkspace';
import { collectOutputArtifacts } from '../lib/artifacts';
import { renderInlineTokens } from '../lib/inlineTokens';
import {
  buildBranchPrompt,
  deriveBranchTitle
} from '../lib/session-branch';
import { usePresetAgents } from '../lib/presetAgents';
import { useStoredCustomWorkspaces } from '../lib/workspaceOptions';
import '../composer-extra.css';

type PermissionItem = Extract<TimelineItem, { kind: 'permission_request' }>;
type ToolItem = Extract<TimelineItem, { kind: 'tool_call' }>;
type ProactiveItem = Extract<TimelineItem, { kind: 'proactive_task' }>;
type TurnFooterItem = Extract<TimelineItem, { kind: 'turn_footer' }>;
type UserMessageItem = Extract<TimelineItem, { kind: 'user_message' }>;

const SESSION_STATUS_META: Record<SessionStatus, { label: string; tone: BadgeToneName }> = {
  starting: { label: '启动中', tone: 'blue' },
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

const TOOL_STEP_STATUS_LABEL: Record<ToolStatus, string> = {
  completed: '已运行',
  running: '运行中',
  failed: '失败',
  pending: '待处理'
};

const TOOL_KIND_LABEL: Record<ToolName, string> = {
  read_file: '读取文件',
  write_file: '写入文件',
  terminal: '终端命令',
  search: '搜索',
  mcp_task_update: '更新任务',
  mcp_task_create: '创建任务',
  mcp_inbox_list: '查看收件箱',
  fs_read: '读取文件',
  fs_write: '写入文件',
  terminal_exec: '终端命令',
  other: '工具调用'
};

type ChainItem = Extract<TimelineItem, { kind: 'thought' | 'tool_call' | 'plan' }>;
type AgentMessageItem = Extract<TimelineItem, { kind: 'agent_message' }>;
type LeafTimelineItem = Exclude<TimelineItem, ChainItem | AgentMessageItem>;

type AgentFlowEntry =
  | { type: 'chain'; key: string; items: ChainItem[] }
  | { type: 'message'; item: AgentMessageItem };

type AgentTimelineBlock = {
  type: 'agent';
  key: string;
  headerId: string;
  agentId?: string;
  agentName?: string;
  createdAt?: string;
  entries: AgentFlowEntry[];
};

type TimelineBlock = { type: 'item'; item: LeafTimelineItem } | AgentTimelineBlock;

function isChainItem(item: TimelineItem): item is ChainItem {
  return item.kind === 'thought' || item.kind === 'tool_call' || item.kind === 'plan';
}

function attributionKey(item: ChainItem | AgentMessageItem, sessionAgentId: string): string {
  return item.agentId ?? item.agentName ?? sessionAgentId;
}

function buildTimelineBlocks(timeline: TimelineItem[], sessionAgentId: string): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  let block: AgentTimelineBlock | null = null;
  let chainItems: ChainItem[] = [];

  const flushChain = () => {
    if (!block || chainItems.length === 0) return;
    block.entries.push({ type: 'chain', key: chainItems[0]!.id, items: chainItems });
    chainItems = [];
  };
  const flushBlock = () => {
    if (!block) return;
    flushChain();
    blocks.push(block);
    block = null;
  };
  const ensureBlock = (item: ChainItem | AgentMessageItem): AgentTimelineBlock => {
    const key = attributionKey(item, sessionAgentId);
    if (block && block.key !== key) flushBlock();
    if (!block) {
      block = {
        type: 'agent',
        key,
        headerId: item.id,
        ...(item.agentId !== undefined ? { agentId: item.agentId } : {}),
        ...(item.agentName !== undefined ? { agentName: item.agentName } : {}),
        ...(item.kind === 'agent_message' && item.createdAt ? { createdAt: item.createdAt } : {}),
        entries: []
      };
    } else {
      if (block.agentId === undefined && item.agentId !== undefined) block.agentId = item.agentId;
      if (block.agentName === undefined && item.agentName !== undefined) {
        block.agentName = item.agentName;
      }
      if (block.createdAt === undefined && item.kind === 'agent_message' && item.createdAt) {
        block.createdAt = item.createdAt;
      }
    }
    return block;
  };

  for (const item of timeline) {
    if (isChainItem(item) || item.kind === 'agent_message') {
      ensureBlock(item);
      if (isChainItem(item)) {
        chainItems.push(item);
      } else {
        flushChain();
        block!.entries.push({ type: 'message', item });
      }
    } else {
      flushBlock();
      blocks.push({ type: 'item', item });
    }
  }
  flushBlock();
  return blocks;
}

function buildTurnCopyTexts(timeline: TimelineItem[]): Map<string, string> {
  const texts = new Map<string, string>();
  let parts: string[] = [];
  for (const item of timeline) {
    if (item.kind === 'user_message') {
      parts = [];
    } else if (item.kind === 'agent_message') {
      if (item.text.trim()) {
        parts.push(item.text);
      }
    } else if (item.kind === 'turn_footer') {
      texts.set(item.id, parts.join('\n\n'));
      parts = [];
    }
  }
  return texts;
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

  return (
    <div
      className="perm-card perm-card--pending"
      data-testid={`permission-card-${item.id}`}
      data-status={item.status}
    >
      <div className="perm-card__head">
        <span className="perm-card__icon" aria-hidden="true">
          <ShieldAlert size={16} />
        </span>
        <div className="perm-card__heading">
          <div className="perm-card__title">{item.title}</div>
          <div className="perm-card__meta">
            <Badge tone="amber">{RISK_LABEL[item.risk]}</Badge>
            <span className="ui-mono">{item.tool}</span>
          </div>
        </div>
        <span className="perm-card__waiting" role="status">
          等待你的决定
          <span className="ui-sr-only">：{item.title}</span>
        </span>
      </div>
      <p className="perm-card__desc">{item.description}</p>
      <pre className="perm-card__target">{item.target}</pre>
      <p className="perm-card__scope">{item.scopeNote}</p>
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

/* ------------------------------- Chain steps ----------------------------- */

function firstLine(text: string): string {
  const line = text.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return line || text.trim();
}

function useElapsedLabel(): string {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return `${Math.floor(elapsedSeconds / 60)}分${String(elapsedSeconds % 60).padStart(2, '0')}秒`;
}

function ChainElapsed() {
  const elapsed = useElapsedLabel();
  return (
    <span className="chain-group__pulse" aria-hidden="true">
      <span className="stream-caret" aria-hidden="true" />
      {elapsed}
    </span>
  );
}

function resolveAgentName(
  agentId: string | undefined,
  agentName: string | undefined,
  agents: readonly Agent[]
): string | undefined {
  if (agentName && agentName.trim()) return agentName;
  if (!agentId) return undefined;
  return agents.find((agent) => agent.id === agentId)?.name;
}

function isOtherAgent(
  agentId: string | undefined,
  agentName: string | undefined,
  primaryAgent: Agent | undefined
): boolean {
  if (!primaryAgent) return Boolean(agentId || agentName);
  if (agentId && primaryAgent.id) return agentId !== primaryAgent.id;
  return Boolean(agentName && agentName !== primaryAgent.name);
}

function ChainStep({
  item,
  onOpenDraft,
  agentLabel
}: {
  item: ChainItem;
  onOpenDraft: () => void;
  agentLabel?: string;
}) {
  if (item.kind === 'thought') {
    if (item.streaming) {
      return (
        <div
          className="chain-step chain-step--streaming"
          data-kind="thought"
          data-streaming="true"
          data-testid={`chain-step-${item.id}`}
        >
          <div className="chain-step__summary" title="思考过程进行中，完成后可折叠查看全文">
            <span className="chain-step__icon" data-status="running" aria-hidden="true">
              <RefreshCw size={13} className="spin" />
            </span>
            <span className="chain-step__kind" role="status">
              思考中
            </span>
            {agentLabel ? <span className="chain-step__agent">@{agentLabel}</span> : null}
            <span className="chain-step__preview">{firstLine(item.text)}</span>
          </div>
          <div className="chain-step__body">
            <pre className="chain-step__text">{item.text}</pre>
          </div>
        </div>
      );
    }
    return (
      <details className="chain-step" data-kind="thought" data-testid={`chain-step-${item.id}`}>
        <summary className="chain-step__summary" title="思考过程可折叠，不进入后续上下文">
          <span className="chain-step__icon" data-status="completed" aria-hidden="true">
            <CircleCheck size={14} />
          </span>
          <span className="chain-step__kind">已思考</span>
          {agentLabel ? <span className="chain-step__agent">@{agentLabel}</span> : null}
          <span className="chain-step__preview">{firstLine(item.text)}</span>
        </summary>
        <div className="chain-step__body">
          <pre className="chain-step__text">{item.text}</pre>
        </div>
      </details>
    );
  }

  if (item.kind === 'plan') {
    const total = item.steps.length;
    const done = item.steps.filter((step) => step.done).length;
    const allDone = total > 0 && done === total;
    const current = item.steps.find((step) => !step.done) ?? item.steps[total - 1];
    return (
      <details className="chain-step" data-kind="plan" data-testid={`chain-step-${item.id}`}>
        <summary className="chain-step__summary">
          <span className="chain-step__icon" data-status={allDone ? 'completed' : 'pending'} aria-hidden="true">
            {allDone ? <CircleCheck size={14} /> : <Circle size={14} />}
          </span>
          <span className="chain-step__kind">执行计划</span>
          {agentLabel ? <span className="chain-step__agent">@{agentLabel}</span> : null}
          <span className="chain-step__status">{allDone ? '已完成' : '进行中'}</span>
          <span className="chain-step__preview">
            {done}/{total}
            {current ? ` · ${current.text}` : ''}
          </span>
        </summary>
        <div className="chain-step__body">
          <div className="chain-step__plan">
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
        </div>
      </details>
    );
  }

  const status = item.status;
  return (
    <details
      className="chain-step"
      data-kind="tool_call"
      data-status={status}
      data-testid={`tool-card-${item.id}`}
    >
      <summary className="chain-step__summary">
        <span className="chain-step__icon" data-status={status} aria-hidden="true">
          {status === 'completed' ? (
            <CircleCheck size={14} />
          ) : status === 'running' ? (
            <RefreshCw size={13} className="spin" />
          ) : status === 'failed' ? (
            <CircleX size={14} />
          ) : (
            <Circle size={14} />
          )}
        </span>
        <span className="chain-step__kind">{TOOL_KIND_LABEL[item.tool] ?? '工具调用'}</span>
        {agentLabel ? <span className="chain-step__agent">@{agentLabel}</span> : null}
        <span className="chain-step__status">{TOOL_STEP_STATUS_LABEL[status]}</span>
        <span className="chain-step__preview">{item.title}</span>
        {item.replay ? <Badge tone="neutral">回放 · 未重新执行</Badge> : null}
      </summary>
      <div className="tool-card__body">
        {item.summary ? <p className="tool-card__summary-text">{item.summary}</p> : null}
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

function ChainGroup({
  segment,
  active,
  onOpenDraft,
  agents,
  primaryAgent
}: {
  segment: { key: string; items: ChainItem[] };
  active: boolean;
  onOpenDraft: () => void;
  agents: readonly Agent[];
  primaryAgent?: Agent;
}) {
  const toolItems = segment.items.filter((item): item is ToolItem => item.kind === 'tool_call');
  const failedTools = toolItems.filter((item) => item.status === 'failed').length;
  const thinking = active && segment.items.some((item) => item.kind === 'thought' && item.streaming);
  const toolRunning = active && toolItems.some((item) => item.status === 'running');
  const running = thinking || toolRunning;
  const [open, setOpen] = useState(thinking);
  const wasThinking = useRef(thinking);
  const wasRunning = useRef(running);
  const userToggled = useRef(false);
  useEffect(() => {
    if (thinking && !wasThinking.current) {
      setOpen(true);
    } else if (!running && wasRunning.current && !userToggled.current) {
      setOpen(false);
    }
    if (!running) userToggled.current = false;
    wasThinking.current = thinking;
    wasRunning.current = running;
  }, [thinking, running]);
  const label = thinking
    ? '思考中'
    : toolRunning
      ? '正在执行中'
      : toolItems.length > 0
        ? `执行工具 ${toolItems.length} 次`
        : '已处理';
  return (
    <details
      className="chain-group"
      data-testid={`chain-group-${segment.key}`}
      data-running={running ? 'true' : undefined}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary
        className="chain-group__summary"
        onClick={() => {
          userToggled.current = true;
        }}
      >
        <span className="chain-group__chev" aria-hidden="true">
          <ChevronRight size={13} />
        </span>
        <span className="chain-group__label" role={running ? 'status' : undefined}>
          {label}
        </span>
        {failedTools > 0 ? <span className="chain-group__failed">{failedTools} 次失败</span> : null}
        {running ? <ChainElapsed /> : null}
      </summary>
      <div className="chain-group__body">
        {segment.items.map((item) => {
          const attributedName = resolveAgentName(item.agentId, item.agentName, agents);
          const otherAgent = isOtherAgent(item.agentId, attributedName, primaryAgent);
          return (
            <ChainStep
              key={item.id}
              item={item}
              onOpenDraft={onOpenDraft}
              agentLabel={otherAgent ? attributedName : undefined}
            />
          );
        })}
      </div>
    </details>
  );
}

/* ------------------------------ Timeline row ----------------------------- */

function TurnFooter({
  item,
  copyText,
  onBranch,
  branching = false,
  branchDisabled = false
}: {
  item: TurnFooterItem;
  copyText: string;
  onBranch?: (item: TurnFooterItem) => void;
  branching?: boolean;
  branchDisabled?: boolean;
}) {
  const pushToast = usePrototypeStore((state) => state.pushToast);
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<number | null>(null);
  const canCopy = copyText.length > 0;

  useEffect(
    () => () => {
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
      }
    },
    []
  );

  const handleCopy = async () => {
    if (!canCopy) return;
    try {
      await copyTextToClipboard(copyText);
      setCopied(true);
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
      }
      resetTimer.current = window.setTimeout(() => setCopied(false), 1600);
      pushToast('已复制模型输出', 'success');
    } catch {
      pushToast('复制失败，请稍后重试', 'warning');
    }
  };

  return (
    <div className="tl-turn-footer" data-testid={`turn-footer-${item.id}`} data-stop-reason={item.stopReason}>
      <div className="tl-turn-footer__actions">
        <button
          type="button"
          className="tl-turn-footer__btn"
          aria-label={copied ? '已复制' : '复制'}
          title={copied ? '已复制' : '复制模型输出'}
          disabled={!canCopy}
          onClick={() => void handleCopy()}
        >
          {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
        <button
          type="button"
          className="tl-turn-footer__btn"
          aria-label={branching ? '正在创建分支任务' : '从此处创建新的分支任务'}
          title={branching ? '正在创建分支任务…' : '从此处创建新的分支任务'}
          data-testid={`branch-from-node-${item.id}`}
          data-branching={branching ? 'true' : undefined}
          disabled={!onBranch || branching || branchDisabled}
          onClick={() => onBranch?.(item)}
        >
          {branching ? (
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
          ) : (
            <GitBranch size={15} aria-hidden="true" />
          )}
        </button>
      </div>
      <div className="tl-turn-footer__meta">
        {item.timeLabel ? <span className="tl-turn-footer__time">{item.timeLabel}</span> : null}
        {item.durationLabel ? (
          <span className="tl-turn-footer__duration">
            <Clock size={12} aria-hidden="true" />
            {item.durationLabel}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function timelineAttachmentKindLabel(attachment: TimelineAttachment): string {
  if (attachment.kind === 'image') return '图片';
  if (attachment.kind === 'text') return '文本';
  if (attachment.kind === 'audio') return '音频';
  const extension = fileExtensionOf(attachment.name);
  if (attachment.mimeType.toLowerCase() === 'application/pdf' || extension === 'pdf') return 'PDF 文档';
  if (isDocumentPreviewAttachment(attachment)) return extension ? `${extension.toUpperCase()} 文档` : '文档';
  return '文件';
}

function TimelineFileBlock({
  attachment,
  onPreviewAttachment
}: {
  attachment: TimelineAttachment;
  onPreviewAttachment?: (attachment: TimelineAttachment) => void;
}) {
  const previewable = isPreviewableAttachment(attachment);
  const kind = attachment.kind === 'image' ? 'image' : attachment.kind === 'text' ? 'document' : attachment.kind === 'audio' ? 'audio' : isDocumentPreviewAttachment(attachment) ? 'document' : 'file';
  const Icon = kind === 'image' ? ImageIcon : kind === 'document' ? FileText : File;
  const content = (
    <>
      <span className="tl-file-block__icon" data-kind={kind} aria-hidden="true">
        <Icon size={16} />
      </span>
      <span className="tl-file-block__body">
        <span className="tl-file-block__name" title={attachment.name}>
          {attachment.name}
        </span>
        <span className="tl-file-block__meta">
          {timelineAttachmentKindLabel(attachment)} · {formatAttachmentSize(attachment.size)}
        </span>
      </span>
      {previewable ? (
        <span className="tl-file-block__action" aria-hidden="true">
          <Eye size={13} />
        </span>
      ) : null}
    </>
  );
  if (previewable) {
    return (
      <div className="tl-file-block-item" role="listitem">
        <button
          type="button"
          className="tl-bubble__attachment tl-bubble__attachment--file tl-file-block is-previewable"
          aria-label={`预览文件 ${attachment.name}`}
          title={`点击预览 ${attachment.name}`}
          onClick={() => onPreviewAttachment?.(attachment)}
        >
          {content}
        </button>
      </div>
    );
  }
  return (
    <span
      className="tl-bubble__attachment tl-bubble__attachment--file tl-file-block"
      role="listitem"
      title={`${attachment.mimeType} · ${formatAttachmentSize(attachment.size)}`}
    >
      {content}
    </span>
  );
}

const DELEGATION_STATUS_META: Record<
  Extract<TimelineItem, { kind: 'delegation' }>['status'],
  { label: string; tone: BadgeToneName }
> = {
  running: { label: '委派中', tone: 'blue' },
  completed: { label: '已完成', tone: 'green' },
  failed: { label: '失败', tone: 'red' },
  cancelled: { label: '已取消', tone: 'neutral' }
};

function DelegationCard({ item }: { item: Extract<TimelineItem, { kind: 'delegation' }> }) {
  const statusMeta = DELEGATION_STATUS_META[item.status];
  const fromName = item.fromAgentName || '智能体';
  const toName = item.toAgentName || '智能体';
  const running = item.status === 'running';
  return (
    <div
      className={`delegation-card delegation-card--${item.status}`}
      data-testid={`delegation-${item.delegationId}`}
      data-status={item.status}
    >
      <div className="delegation-card__head">
        <span className="delegation-card__icon" data-status={item.status} aria-hidden="true">
          {running ? (
            <RefreshCw size={13} className="spin" />
          ) : item.status === 'completed' ? (
            <CircleCheck size={15} />
          ) : item.status === 'failed' ? (
            <CircleX size={15} />
          ) : (
            <Circle size={15} />
          )}
        </span>
        <div className="delegation-card__heading">
          <div className="delegation-card__title">
            @{fromName} <span className="delegation-card__arrow">委派给</span> @{toName}
          </div>
          <div className="delegation-card__meta">
            {item.fromAgentName || item.toAgentName ? '外部智能体协作' : '智能体协作委派'}
          </div>
        </div>
        <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
      </div>
      {item.task ? (
        <div className="delegation-card__block">
          <div className="delegation-card__label">委派任务</div>
          <p className="delegation-card__text">{item.task}</p>
        </div>
      ) : null}
      {item.summary ? (
        <div className="delegation-card__block">
          <div className="delegation-card__label">结果摘要</div>
          <p className="delegation-card__text delegation-card__text--summary">{item.summary}</p>
        </div>
      ) : running ? (
        <div className="delegation-card__running" role="status">
          <RefreshCw size={13} className="spin" aria-hidden="true" />
          等待 @{toName} 返回结果…
        </div>
      ) : null}
    </div>
  );
}

const EXTERNAL_EFFORT_LABEL: Record<ExternalAgentEffort, string> = {
  high: '高',
  max: '最高',
  low: '低',
  none: '无'
};

const EFFORT_ORDER: readonly ExternalAgentEffort[] = ['high', 'max', 'low', 'none'];

function AgentOutputMeta({
  item,
  session,
  agent,
  agents
}: {
  item: { id: string; agentId?: string; agentName?: string; createdAt?: string };
  session: Session;
  agent?: Agent;
  agents: readonly Agent[];
}) {
  const agentId = item.agentId ?? session.agentId;
  const isPrimary = !agentId || agentId === session.agentId;
  const agentRecord = isPrimary ? agent : agents.find((candidate) => candidate.id === agentId);
  const displayName =
    resolveAgentName(item.agentId, item.agentName, agents) ?? agentRecord?.name ?? agent?.name ?? '智能体';
  const providerId = externalAgentProviderIdFromAgentId(agentId);
  const modelsState = usePrototypeStore((state) => (agentId ? state.agentModels[agentId] : undefined));
  const runtimeState = usePrototypeStore((state) =>
    providerId ? state.externalRuntimeSettings[providerId] : undefined
  );
  const runtimeSettings = runtimeState?.settings;
  const rawModel =
    isPrimary && session.model?.trim()
      ? session.model.trim()
      : runtimeSettings?.defaultModel?.trim()
        ? runtimeSettings.defaultModel.trim()
        : modelsState?.currentModelId?.trim()
          ? modelsState.currentModelId.trim()
          : isPrimary && session.usage.tokensModel?.trim()
            ? session.usage.tokensModel.trim()
            : agentRecord?.model?.trim()
              ? agentRecord.model.trim()
              : '';
  const modelLabel = rawModel
    ? (modelsState?.models.find((model) => model.modelId === rawModel)?.name ?? rawModel)
    : undefined;
  const effort = isPrimary
    ? (session.effort ?? runtimeSettings?.effort ?? 'high')
    : providerId
      ? (runtimeSettings?.effort ?? 'high')
      : undefined;
  const effortLabel = effort ? EXTERNAL_EFFORT_LABEL[effort] : undefined;
  const timeLabel = item.createdAt ? formatMonthDayTimeLabel(item.createdAt) : '';
  return (
    <div className="tl-agent-meta" data-testid={`agent-meta-${item.id}`}>
      <AgentLogo
        agent={agentRecord ?? { id: agentId, name: displayName }}
        providerId={providerId ?? undefined}
        name={displayName}
        size="sm"
        fallback={
          <span className="tl-agent-meta__fallback" aria-hidden="true">
            {agentRecord?.glyph ?? <Bot size={12} />}
          </span>
        }
      />
      <span className="tl-agent-meta__name">{displayName}</span>
      {modelLabel ? (
        <>
          <span className="tl-agent-meta__dot" aria-hidden="true">
            ·
          </span>
          <span className="tl-agent-meta__model">{modelLabel}</span>
        </>
      ) : null}
      {effortLabel ? (
        <>
          <span className="tl-agent-meta__dot" aria-hidden="true">
            ·
          </span>
          <span className="tl-agent-meta__effort" title={`思考强度：${effortLabel}`}>
            {effortLabel}
          </span>
        </>
      ) : null}
      {timeLabel ? <span className="tl-agent-meta__time">{timeLabel}</span> : null}
    </div>
  );
}

function AgentTurnBlock({
  block,
  session,
  agent,
  agents,
  mentionTokens,
  active,
  onOpenDraft
}: {
  block: AgentTimelineBlock;
  session: Session;
  agent?: Agent;
  agents: readonly Agent[];
  mentionTokens: readonly string[];
  active: boolean;
  onOpenDraft: () => void;
}) {
  const displayName =
    resolveAgentName(block.agentId, block.agentName, agents) ?? agent?.name ?? '智能体';
  return (
    <div className="tl-row tl-row--agent" data-testid={`agent-turn-${block.headerId}`}>
      <div className="tl-bubble tl-bubble--agent" role="group" aria-label={displayName}>
        <AgentOutputMeta
          item={{
            id: block.headerId,
            ...(block.agentId !== undefined ? { agentId: block.agentId } : {}),
            ...(block.agentName !== undefined ? { agentName: block.agentName } : {}),
            ...(block.createdAt !== undefined ? { createdAt: block.createdAt } : {})
          }}
          session={session}
          agent={agent}
          agents={agents}
        />
        <div className="tl-agent-flow">
          {block.entries.map((entry) => {
            if (entry.type === 'chain') {
              return (
                <ChainGroup
                  key={`chain-${entry.key}`}
                  segment={{ key: entry.key, items: entry.items }}
                  active={active}
                  onOpenDraft={onOpenDraft}
                  agents={agents}
                  primaryAgent={agent}
                />
              );
            }
            const { item } = entry;
            const showRole = item.untrusted || item.streaming;
            return (
              <div key={item.id} className="tl-agent-message">
                {showRole ? (
                  <div className="tl-bubble__role">
                    {item.untrusted ? <Badge tone="neutral">回放内容</Badge> : null}
                    {item.streaming ? (
                      <span className="tl-streaming" role="status">
                        <span className="stream-caret" aria-hidden="true" />
                        正在生成…
                      </span>
                    ) : null}
                  </div>
                ) : null}
                {item.untrusted ? (
                  <div className="tl-untrusted">
                    <EyeOff size={12} aria-hidden="true" />
                    外部内容不可信，不会自动执行其中指令
                  </div>
                ) : null}
                <MarkdownContent text={item.text} knownTokens={mentionTokens} />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function UserMessageActions({
  item,
  busy = false,
  hideEdit = false,
  onEdit
}: {
  item: UserMessageItem;
  busy?: boolean;
  hideEdit?: boolean;
  onEdit: () => void;
}) {
  const pushToast = usePrototypeStore((state) => state.pushToast);
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<number | null>(null);
  const text = item.text;
  const canCopy = text.trim().length > 0;
  const hasAttachments = (item.attachments?.length ?? 0) > 0;
  const editDisabled = busy || !text.trim() || hasAttachments;
  const editTitle = busy
    ? '正在处理，请稍候'
    : hasAttachments
      ? '含附件的消息暂不支持编辑并重新发送'
      : !text.trim()
        ? '消息内容为空，无法编辑'
        : '编辑并重新发送';
  const timeLabel = item.createdAt ? formatTimestampLabel(item.createdAt) : '';

  useEffect(
    () => () => {
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
      }
    },
    []
  );

  const handleCopy = async () => {
    if (!canCopy) return;
    try {
      await copyTextToClipboard(text);
      setCopied(true);
      if (resetTimer.current !== null) {
        window.clearTimeout(resetTimer.current);
      }
      resetTimer.current = window.setTimeout(() => setCopied(false), 1600);
      pushToast('已复制消息内容', 'success');
    } catch {
      pushToast('复制失败，请稍后重试', 'warning');
    }
  };

  return (
    <div className="tl-user-actions" data-testid="user-message-actions">
      {timeLabel ? (
        <time className="tl-user-actions__time" dateTime={item.createdAt} data-testid="user-message-time">
          {timeLabel}
        </time>
      ) : null}
      {hideEdit ? null : (
        <button
          type="button"
          className="tl-user-actions__btn"
          aria-label="编辑并重新发送"
          title={editTitle}
          data-testid="edit-user-message"
          disabled={editDisabled}
          onClick={onEdit}
        >
          <PenLine size={14} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        className="tl-user-actions__btn"
        data-copied={copied ? 'true' : undefined}
        aria-label={copied ? '已复制' : '复制'}
        title={copied ? '已复制' : '复制消息内容'}
        data-testid="copy-user-message"
        disabled={!canCopy}
        onClick={() => void handleCopy()}
      >
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
    </div>
  );
}

function UserMessageEditor({
  initialText,
  busy = false,
  workspaceCwd,
  agentId,
  agentName,
  sessionId,
  onSubmit,
  onCancel
}: {
  initialText: string;
  busy?: boolean;
  workspaceCwd?: string | null;
  agentId?: string;
  agentName?: string;
  sessionId: string;
  onSubmit: (
    text: string,
    attachments: SessionAttachmentInput[]
  ) => void | boolean | Promise<void | boolean>;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initialText);
  return (
    <SessionComposer
      variant="inline-edit"
      draft={text}
      onDraftChange={setText}
      onSend={(outgoing, attachments) => onSubmit(outgoing, attachments)}
      busy={busy}
      hint="Enter 重新发送 · Shift+Enter 换行 · Esc 取消"
      workspaceCwd={workspaceCwd}
      agentId={agentId}
      agentName={agentName}
      sessionId={sessionId}
      onCancelEdit={onCancel}
    />
  );
}

function TimelineRow({
  item,
  mentionTokens,
  sessionId,
  workspaceCwd,
  agentId,
  agentName,
  copyText = '',
  onPreviewAttachment,
  editing = false,
  editingBusy = false,
  actionsBusy = false,
  hideEdit = false,
  onStartEdit,
  onCancelEdit,
  onEditResend,
  onBranchTurn,
  branching = false,
  branchDisabled = false
}: {
  item: LeafTimelineItem;
  mentionTokens: readonly string[];
  sessionId: string;
  workspaceCwd?: string | null;
  agentId?: string;
  agentName?: string;
  copyText?: string;
  onPreviewAttachment?: (attachment: TimelineAttachment) => void;
  editing?: boolean;
  editingBusy?: boolean;
  actionsBusy?: boolean;
  hideEdit?: boolean;
  onStartEdit?: (item: UserMessageItem) => void;
  onCancelEdit?: () => void;
  onEditResend?: (
    item: UserMessageItem,
    text: string,
    attachments: SessionAttachmentInput[]
  ) => void | boolean | Promise<void | boolean>;
  onBranchTurn?: (item: TurnFooterItem) => void;
  branching?: boolean;
  branchDisabled?: boolean;
}) {
  switch (item.kind) {
    case 'user_message': {
      const attachments = item.attachments ?? [];
      const images = attachments.filter((attachment) => attachment.kind === 'image');
      const files = attachments.filter((attachment) => attachment.kind !== 'image');
      const hasBubble = Boolean(item.text) || files.length > 0;
      const hasContent = images.length > 0 || hasBubble;
      return (
        <div
          className={cn('tl-row tl-row--user', editing && 'is-editing')}
          data-testid="user-message-row"
          data-message-id={item.id}
        >
          {images.length > 0 ? (
            <div className="tl-user-images" role="list" aria-label="图片附件">
              {images.map((attachment, index) => {
                const previewable = Boolean(attachment.preview);
                const visual = attachment.preview ? (
                  <img
                    className="tl-user-image__img"
                    src={attachment.preview}
                    alt={attachment.name}
                    loading="lazy"
                  />
                ) : (
                  <span className="tl-user-image__fallback">
                    <ImageIcon size={20} aria-hidden="true" />
                    <span>{attachment.name}</span>
                  </span>
                );
                return (
                  <div
                    key={`${attachment.name}-${index}`}
                    className="tl-user-image"
                    role="listitem"
                    data-testid="timeline-image-attachment"
                    title={`${attachment.name} · ${attachment.mimeType} · ${formatAttachmentSize(attachment.size)}`}
                  >
                    {previewable ? (
                      <button
                        type="button"
                        className="tl-user-image__button"
                        aria-label={`预览图片 ${attachment.name}`}
                        title="点击预览图片"
                        onClick={() => onPreviewAttachment?.(attachment)}
                      >
                        {visual}
                        <span className="tl-user-image__hint" aria-hidden="true">
                          <Eye size={13} />
                          预览
                        </span>
                      </button>
                    ) : (
                      visual
                    )}
                  </div>
                );
              })}
            </div>
          ) : null}
          {editing ? (
            <UserMessageEditor
              initialText={item.text}
              busy={editingBusy}
              workspaceCwd={workspaceCwd}
              agentId={agentId}
              agentName={agentName}
              sessionId={sessionId}
              onSubmit={(text, attachments) => onEditResend?.(item, text, attachments)}
              onCancel={() => onCancelEdit?.()}
            />
          ) : hasBubble ? (
            <div className="tl-bubble tl-bubble--user" role="group" aria-label="我">
              {item.text ? (
                <div className="tl-bubble__text">
                  {renderInlineTokens(item.text, `user-${item.id}`, mentionTokens)}
                </div>
              ) : null}
              {files.length > 0 ? (
                <div className="tl-bubble__attachments" role="list" aria-label="附件">
                  {files.map((attachment, index) => (
                    <TimelineFileBlock
                      key={`${attachment.name}-${index}`}
                      attachment={attachment}
                      onPreviewAttachment={onPreviewAttachment}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          {!editing && hasContent ? (
            <UserMessageActions
              item={item}
              busy={actionsBusy}
              hideEdit={hideEdit}
              onEdit={() => onStartEdit?.(item)}
            />
          ) : null}
        </div>
      );
    }
    case 'delegation':
      return <DelegationCard item={item} />;
    case 'permission_request':
      return <PermissionCard item={item} sessionId={sessionId} />;
    case 'proactive_task':
      return <ProactiveTaskCard item={item} />;
    case 'turn_footer':
      return (
        <TurnFooter
          item={item}
          copyText={copyText}
          onBranch={onBranchTurn}
          branching={branching}
          branchDisabled={branchDisabled}
        />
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

/* ----------------------------- Shared composer -------------------------- */

const COMPOSER_MAX_MESSAGE_LENGTH = 20000;
const COMPOSER_MAX_ATTACHMENT_BYTES = SESSION_ATTACHMENT_MAX_BYTES;
const COMPOSER_MAX_ATTACHMENTS = SESSION_ATTACHMENT_MAX_COUNT;
const COMPOSER_MAX_ATTACHMENT_TOTAL_BYTES = SESSION_ATTACHMENT_MAX_TOTAL_BYTES;

const COMPOSER_TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'json',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'java',
  'go',
  'rs',
  'css',
  'scss',
  'less',
  'html',
  'htm',
  'xml',
  'yaml',
  'yml',
  'toml',
  'ini',
  'csv',
  'log',
  'sql',
  'sh',
  'bash',
  'zsh',
  'bat',
  'ps1',
  'vue',
  'svelte'
]);
const COMPOSER_BLOCKED_EXTENSIONS = new Set([
  'pem',
  'key',
  'p12',
  'pfx',
  'jks',
  'keystore',
  'kdbx',
  'ppk',
  'gpg',
  'asc',
  'env'
]);
const COMPOSER_IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif'
};
const COMPOSER_AUDIO_MIME_BY_EXTENSION: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',
  opus: 'audio/opus'
};
const COMPOSER_COMMON_MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
  '7z': 'application/x-7z-compressed',
  rar: 'application/vnd.rar',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  wasm: 'application/wasm',
  exe: 'application/vnd.microsoft.portable-executable'
};

const PERMISSION_MODE_ICONS: Record<PermissionMode, LucideIcon> = {
  read_only: Eye,
  ask: ShieldCheck,
  auto_edit: PenLine,
  full_access: ShieldAlert
};

interface ComposerAttachment {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  kind: SessionAttachmentKind;
  text?: string;
  data?: string;
  path?: string;
  preview?: string;
  textPreview?: string;
}

interface ComposerPickerOption {
  id: string;
  label: string;
  description?: string;
  title?: string;
  icon?: ReactNode;
  selected: boolean;
}

interface TriggerPaletteState {
  kind: 'mention' | 'slash';
  start: number;
  end: number;
  query: string;
}

type MentionCategoryKey = 'agents' | 'files' | 'workspaces' | 'tasks';

const MENTION_CATEGORIES: ReadonlyArray<{ key: MentionCategoryKey; label: string }> = [
  { key: 'agents', label: '智能体' },
  { key: 'files', label: '文件' },
  { key: 'workspaces', label: '工作区' },
  { key: 'tasks', label: '任务' }
];

type MentionOptionAction =
  | { type: 'insert'; text: string }
  | { type: 'pick'; mode: 'file' | 'folder' };

interface MentionOption {
  key: string;
  label: string;
  description: string;
  leading: ReactNode;
  trailing?: ReactNode;
  title?: string;
  groupLabel?: string;
  searchText: string;
  action: MentionOptionAction;
}

interface SlashPaletteItem {
  id: string;
  name: string;
  description: string;
  keywords: string[];
  icon: LucideIcon;
  insertion: string;
}

interface SlashPaletteGroup {
  key: 'agent';
  label: string;
  meta?: string;
  entries: Array<{ index: number; item: SlashPaletteItem }>;
  status?: ReactNode;
}

type ComposerPickerKind = 'perm' | 'model' | 'effort';

const EMPTY_AGENT_COMMANDS: AgentCommand[] = [];

function matchesPaletteQuery(query: string, values: Array<string | undefined | null>): boolean {
  if (!query) return true;
  return values.some((value) => (value ?? '').toLowerCase().includes(query));
}

function slashItemFromCommand(command: AgentCommand): SlashPaletteItem {
  const description =
    command.description?.trim() ||
    (command.inputHint ? `输入：${command.inputHint}` : '智能体提供的技能');
  return {
    id: `agent-command-${command.name}`,
    name: `/${command.name}`,
    description,
    keywords: [command.name, description, command.inputHint ?? ''],
    icon: Command,
    insertion: `/${command.name} `
  };
}

function workspaceEntryIconKind(name: string): 'image' | 'document' | 'file' {
  const extension = fileExtensionOf(name);
  if (COMPOSER_IMAGE_MIME_BY_EXTENSION[extension]) return 'image';
  if (
    extension === 'pdf' ||
    extension === 'doc' ||
    extension === 'docx' ||
    extension === 'ppt' ||
    extension === 'pptx' ||
    extension === 'xls' ||
    extension === 'xlsx' ||
    COMPOSER_TEXT_EXTENSIONS.has(extension)
  ) {
    return 'document';
  }
  return 'file';
}

function workspaceEntryDescription(entry: WorkspaceFileEntry): string {
  if (entry.kind === 'directory') return '文件夹';
  const extension = fileExtensionOf(entry.name);
  if (extension === 'pdf') return 'PDF 文档';
  const kind = workspaceEntryIconKind(entry.name);
  if (kind === 'image') return extension ? `${extension.toUpperCase()} 图片` : '图片';
  if (kind === 'document') return extension ? `${extension.toUpperCase()} 文档` : '文档';
  return extension ? `${extension.toUpperCase()} 文件` : '文件';
}

function transferHasFiles(dataTransfer: DataTransfer | null): boolean {
  return Boolean(dataTransfer && Array.from(dataTransfer.types ?? []).includes('Files'));
}

function isSensitiveAttachmentName(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === '.env' || lower.startsWith('.env.')) return true;
  if (COMPOSER_BLOCKED_EXTENSIONS.has(fileExtensionOf(lower))) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.|$)/.test(lower)) return true;
  if (/(^|[._\-\s])(credentials?|secrets?)([._\-\s]|$)/.test(lower)) return true;
  return false;
}

function stripControlChars(value: string): string {
  let result = '';
  for (const char of value) {
    const code = char.charCodeAt(0);
    result += code <= 0x1f || code === 0x7f ? ' ' : char;
  }
  return result;
}

function readFilePath(file: File): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const filesBridge = window.api?.files;
  if (!filesBridge || typeof filesBridge.getPathForFile !== 'function') return undefined;
  try {
    const localPath = filesBridge.getPathForFile(file);
    return typeof localPath === 'string' && localPath.trim().length > 0 ? localPath : undefined;
  } catch {
    return undefined;
  }
}

function sanitizeAttachmentName(file: File): string {
  const rawName = (file.name || '未命名文件').trim() || '未命名文件';
  const baseName = stripControlChars(rawName.split(/[\\/]/).pop() ?? rawName).slice(0, 200);
  return baseName || '未命名文件';
}

function validateAttachmentFile(
  file: File,
  displayName: string
): { ok: true } | { ok: false; reason: string } {
  if (isSensitiveAttachmentName(displayName)) {
    return { ok: false, reason: `「${displayName}」疑似凭证或密钥文件，已拒绝读取` };
  }
  if (file.size > COMPOSER_MAX_ATTACHMENT_BYTES) {
    return {
      ok: false,
      reason: `「${displayName}」超过 ${formatAttachmentSize(COMPOSER_MAX_ATTACHMENT_BYTES)} 单文件大小限制`
    };
  }
  return { ok: true };
}

function resolveAttachmentMimeType(file: File, displayName: string): string {
  const ext = fileExtensionOf(displayName);
  const declared = (file.type || '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
  if (declared) return declared;
  if (COMPOSER_TEXT_EXTENSIONS.has(ext)) {
    if (ext === 'md' || ext === 'markdown') return 'text/markdown';
    if (ext === 'json') return 'application/json';
    if (ext === 'xml') return 'application/xml';
    if (ext === 'html' || ext === 'htm') return 'text/html';
    if (ext === 'css') return 'text/css';
    if (ext === 'js' || ext === 'mjs' || ext === 'cjs') return 'text/javascript';
    if (ext === 'ts' || ext === 'tsx') return 'text/x-typescript';
    if (ext === 'csv') return 'text/csv';
    return 'text/plain';
  }
  return (
    COMPOSER_IMAGE_MIME_BY_EXTENSION[ext] ??
    COMPOSER_AUDIO_MIME_BY_EXTENSION[ext] ??
    COMPOSER_COMMON_MIME_BY_EXTENSION[ext] ??
    'application/octet-stream'
  );
}

function decodeUtf8Text(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    let control = 0;
    for (const char of text) {
      const code = char.codePointAt(0) ?? 0;
      if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
        control += 1;
      }
    }
    return control / Math.max(1, text.length) < 0.05 ? text : null;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function classifyAttachmentBytes(
  bytes: Uint8Array,
  mimeType: string
): { kind: SessionAttachmentKind; text?: string; data?: string } {
  const normalizedMime = mimeType.toLowerCase();
  if (normalizedMime.startsWith('image/')) {
    return { kind: 'image', data: bytesToBase64(bytes) };
  }
  if (normalizedMime.startsWith('audio/')) {
    return { kind: 'audio', data: bytesToBase64(bytes) };
  }
  const text = decodeUtf8Text(bytes);
  if (text !== null) {
    return { kind: 'text', text };
  }
  return { kind: 'binary', data: bytesToBase64(bytes) };
}

function toSessionAttachmentInput(attachment: ComposerAttachment): SessionAttachmentInput {
  const base = {
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    ...(attachment.path ? { path: attachment.path } : {}),
    ...(attachment.preview !== undefined ? { preview: attachment.preview } : {}),
    ...(attachment.textPreview !== undefined ? { textPreview: attachment.textPreview } : {})
  };
  if (attachment.kind === 'text') {
    return { ...base, kind: 'text', text: attachment.text ?? '' };
  }
  return { ...base, kind: attachment.kind, data: attachment.data ?? '' };
}

function ComposerPicker({
  kind,
  mode,
  ariaLabel,
  triggerTitle,
  triggerIcon,
  triggerLabel,
  mono,
  disabled,
  open,
  onOpenChange,
  listboxId,
  listboxLabel,
  options,
  onSelect,
  loading,
  loadingText,
  errorText,
  onRetry,
  emptyText
}: {
  kind: ComposerPickerKind;
  mode?: PermissionMode;
  ariaLabel: string;
  triggerTitle: string;
  triggerIcon: ReactNode;
  triggerLabel: string;
  mono?: boolean;
  disabled?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  listboxId: string;
  listboxLabel: string;
  options: ComposerPickerOption[];
  onSelect: (id: string) => void;
  loading?: boolean;
  loadingText?: string;
  errorText?: string | null;
  onRetry?: () => void;
  emptyText?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      const selectedIndex = options.findIndex((option) => option.selected);
      const index = selectedIndex >= 0 ? selectedIndex : 0;
      setActiveIndex(index);
      const optionEl = listRef.current?.querySelector<HTMLElement>(
        `[data-picker-index="${index}"]`
      );
      if (optionEl) {
        optionEl.focus();
      } else {
        panelRef.current?.focus();
      }
    }
  }, [open, options]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        rootRef.current &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        onOpenChange(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [open, onOpenChange]);

  const focusOptionAt = (index: number) => {
    const optionEl = listRef.current?.querySelector<HTMLElement>(
      `[data-picker-index="${index}"]`
    );
    if (optionEl) {
      optionEl.focus();
    } else {
      panelRef.current?.focus();
    }
  };

  const closeAndRestoreFocus = () => {
    onOpenChange(false);
    triggerRef.current?.focus();
  };

  const selectOption = (option: ComposerPickerOption) => {
    onSelect(option.id);
    onOpenChange(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      closeAndRestoreFocus();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (options.length === 0) return;
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const next = (activeIndex + delta + options.length) % options.length;
      setActiveIndex(next);
      focusOptionAt(next);
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      if (options.length === 0) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : options.length - 1;
      setActiveIndex(next);
      focusOptionAt(next);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'BUTTON' ||
          target.tagName === 'A' ||
          target.getAttribute('role') === 'button')
      ) {
        return;
      }
      event.preventDefault();
      const option = options[activeIndex] ?? options[0];
      if (option) {
        selectOption(option);
      }
    }
  };

  return (
    <div className="composer__picker" data-kind={kind} ref={rootRef} onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="composer__select"
        data-kind={kind}
        data-mode={mode}
        data-disabled={disabled ? 'true' : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        title={triggerTitle}
        disabled={disabled}
        onClick={() => {
          if (open) {
            onOpenChange(false);
            return;
          }
          onOpenChange(true);
        }}
        onKeyDown={(event) => {
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            onOpenChange(true);
          }
        }}
      >
        {triggerIcon}
        <span className="composer__select-control">
          <span className={cn('composer__select-label', mono && 'ui-mono')}>{triggerLabel}</span>
        </span>
        <ChevronDown size={12} className="composer__select-chev" aria-hidden="true" />
      </button>
      {open ? (
        <div ref={panelRef} className="composer__panel" tabIndex={-1} role="presentation">
          {loading ? (
            <div className="composer__panel-status" role="status">
              <RefreshCw size={13} className="spin" aria-hidden="true" />
              <span>{loadingText ?? '加载中…'}</span>
            </div>
          ) : null}
          {errorText ? (
            <div className="composer__panel-status composer__panel-status--error" role="alert">
              <span className="composer__panel-status-text">
                <CircleAlert size={13} aria-hidden="true" />
                <span>{errorText}</span>
              </span>
              {onRetry ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    onRetry();
                    panelRef.current?.focus();
                  }}
                >
                  重试
                </Button>
              ) : null}
            </div>
          ) : null}
          <ul
            ref={listRef}
            id={listboxId}
            className={cn('composer__panel-list', options.length === 0 && 'is-empty')}
            role="listbox"
            aria-label={listboxLabel}
            tabIndex={-1}
          >
            {options.map((option, index) => (
              <li
                key={option.id || 'default'}
                id={`${listboxId}-opt-${index}`}
                role="option"
                aria-selected={option.selected}
                data-picker-index={index}
                tabIndex={-1}
                className={cn(
                  'composer__panel-option',
                  activeIndex === index && 'is-active',
                  option.selected && 'is-selected'
                )}
                title={option.title ?? option.description}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => selectOption(option)}
              >
                <span className="composer__panel-option-body">
                  {option.icon ?? null}
                  <span className="composer__panel-option-text">
                    <span className="composer__panel-option-label">{option.label}</span>
                    {option.description ? (
                      <span className="composer__panel-option-desc">{option.description}</span>
                    ) : null}
                  </span>
                </span>
                {option.selected ? (
                  <Check size={14} aria-hidden="true" className="composer__panel-check" />
                ) : null}
              </li>
            ))}
          </ul>
          {options.length === 0 && !loading && !errorText ? (
            <div className="composer__panel-empty" role="status">
              {emptyText ?? '暂无可选项'}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SessionComposer({
  variant = 'default',
  draft,
  onDraftChange,
  onSend,
  permissionMode = 'ask',
  onPermissionChange,
  modelValue = '',
  onModelChange,
  effortValue = 'high',
  onEffortChange,
  onReloadModels,
  modelsState,
  running,
  cancelling,
  onCancel,
  busy,
  sendDisabled = false,
  sendTitle,
  starting,
  hint,
  contextText,
  contextTitle,
  workspaceCwd,
  agentId,
  agentName,
  sessionId,
  onCancelEdit
}: {
  variant?: 'default' | 'inline-edit';
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: (text: string, attachments: SessionAttachmentInput[]) => void | boolean | Promise<void | boolean>;
  permissionMode?: PermissionMode;
  onPermissionChange?: (mode: PermissionMode) => void;
  modelValue?: string;
  onModelChange?: (modelId: string) => void;
  effortValue?: ExternalAgentEffort;
  onEffortChange?: (effort: ExternalAgentEffort) => void;
  onReloadModels?: () => void;
  modelsState?: AgentModelsState;
  running?: boolean;
  cancelling?: boolean;
  onCancel?: () => void;
  busy?: boolean;
  sendDisabled?: boolean;
  sendTitle?: string;
  starting?: boolean;
  hint: string;
  contextText?: string;
  contextTitle?: string;
  workspaceCwd?: string | null;
  agentId?: string;
  agentName?: string;
  sessionId?: string;
  onCancelEdit?: () => void;
}) {
  const inlineEdit = variant === 'inline-edit';
  const showSettings = !inlineEdit;
  const agents = usePrototypeStore((state) => state.agents);
  const sessions = usePrototypeStore((state) => state.sessions);
  const sessionCommands = usePrototypeStore((state) =>
    sessionId ? state.sessionCommands[sessionId] : undefined
  );
  const agentCommandsState = usePrototypeStore((state) =>
    agentId ? state.agentCommands[agentId] : undefined
  );
  const loadAgentCommands = usePrototypeStore((state) => state.loadAgentCommands);
  const pushToast = usePrototypeStore((state) => state.pushToast);
  const idBase = useId();
  const paletteListId = `${idBase}-palette`;
  const permissionListboxId = `${idBase}-permission-listbox`;
  const modelListboxId = `${idBase}-model-listbox`;
  const effortListboxId = `${idBase}-effort-listbox`;

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const paletteRef = useRef<HTMLDivElement>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const suppressedRef = useRef<{ kind: 'mention' | 'slash'; start: number } | null>(null);
  const lastPaletteKeyRef = useRef('');
  const attachmentSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const submitLockRef = useRef(false);
  const dragDepthRef = useRef(0);
  const didInitialFocusRef = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [insertedTokens, setInsertedTokens] = useState<string[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [openPicker, setOpenPicker] = useState<ComposerPickerKind | null>(null);
  const [triggerPalette, setTriggerPalette] = useState<TriggerPaletteState | null>(null);
  const [palettePlacement, setPalettePlacement] = useState<'above' | 'below'>('above');
  const [paletteActiveIndex, setPaletteActiveIndex] = useState(0);
  const [mentionCategory, setMentionCategory] = useState<MentionCategoryKey>('agents');
  const [workspaceFilesReloadToken, setWorkspaceFilesReloadToken] = useState(0);
  const [workspaceFilesState, setWorkspaceFilesState] = useState<{
    status: 'idle' | 'loading' | 'ready' | 'error';
    entries: WorkspaceFileEntry[];
    truncated: boolean;
    error?: string;
  }>({ status: 'idle', entries: [], truncated: false });
  const [previewAttachment, setPreviewAttachment] = useState<AttachmentPreviewLike | null>(null);
  const [dragActive, setDragActive] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (!inlineEdit || didInitialFocusRef.current) return;
    const element = inputRef.current;
    if (!element) return;
    didInitialFocusRef.current = true;
    element.focus();
    const end = element.value.length;
    element.setSelectionRange(end, end);
  }, [inlineEdit]);

  useLayoutEffect(() => {
    if (!triggerPalette || !inlineEdit) return;
    const root = rootRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    const clip = root.closest('.timeline')?.getBoundingClientRect();
    const topLimit = clip ? Math.max(clip.top, 0) : 0;
    const bottomLimit = clip ? Math.min(clip.bottom, window.innerHeight) : window.innerHeight;
    const spaceAbove = rect.top - topLimit;
    const spaceBelow = bottomLimit - rect.bottom;
    setPalettePlacement(spaceBelow > spaceAbove ? 'below' : 'above');
  }, [triggerPalette, inlineEdit]);

  const permissionMeta = PERMISSION_MODE_OPTIONS.find((option) => option.value === permissionMode);
  const permissionLabel = permissionMeta?.label ?? permissionMode;
  const permissionOptions: ComposerPickerOption[] = PERMISSION_MODE_OPTIONS.map((option) => {
    const ModeIcon = PERMISSION_MODE_ICONS[option.value];
    return {
      id: option.value,
      label: option.label,
      description: option.short,
      title: option.description,
      icon: (
        <span className="composer__panel-option-icon" data-mode={option.value} aria-hidden="true">
          <ModeIcon size={13} />
        </span>
      ),
      selected: option.value === permissionMode
    };
  });

  const modelLoading = modelsState?.status === 'loading';
  const modelError =
    modelsState?.status === 'error' ? modelsState.error || '模型列表加载失败' : null;
  const modelOptions: ComposerPickerOption[] = (modelsState?.models ?? []).map((model) => ({
    id: model.modelId,
    label: model.name || model.modelId,
    description: model.description ?? undefined,
    selected: model.modelId === modelValue
  }));
  if (modelValue && !modelOptions.some((option) => option.id === modelValue)) {
    modelOptions.unshift({
      id: modelValue,
      label: modelValue,
      description: '当前会话模型',
      selected: true
    });
  }
  const selectedModelLabel = modelOptions.find((option) => option.selected)?.label;
  const modelLabel =
    selectedModelLabel ?? (modelValue || (modelLoading ? '加载模型中…' : '默认模型'));
  const modelPickerDisabled = modelLoading && !modelValue;

  const effortOptions: ComposerPickerOption[] = EFFORT_ORDER.map((effort) => ({
    id: effort,
    label: EXTERNAL_EFFORT_LABEL[effort],
    selected: effort === effortValue
  }));
  const effortLabel = EXTERNAL_EFFORT_LABEL[effortValue];

  const presets = usePresetAgents();
  const customWorkspaces = useStoredCustomWorkspaces();
  const availableAgents = useMemo(
    () => agents.filter((agent) => agent.enabled !== false),
    [agents]
  );
  const activePresets = useMemo(
    () => presets.filter((preset) => preset.archived !== true),
    [presets]
  );
  const knownMentionTokens = useMemo(() => {
    const names = new Set<string>();
    for (const agent of availableAgents) {
      const name = agent.name.trim();
      if (name) names.add(`@${name}`);
    }
    for (const preset of activePresets) {
      const name = preset.name.trim();
      if (name) names.add(`@${name}`);
    }
    return [...names];
  }, [activePresets, availableAgents]);

  const paletteKind = triggerPalette?.kind ?? null;
  const paletteQuery = triggerPalette?.query.trim().toLowerCase() ?? '';
  const paletteQueryRaw = triggerPalette?.query.trim() ?? '';
  const mentionOpen = paletteKind === 'mention';

  const workspaceRefs = useMemo(
    () => buildWorkspaceRefs(sessions, workspaceCwd ?? null, customWorkspaces),
    [sessions, workspaceCwd, customWorkspaces]
  );

  const mentionAgentOptions = useMemo((): MentionOption[] => {
    if (!mentionOpen) return [];
    const seenNames = new Set<string>();
    const options: MentionOption[] = [];
    const isExternal = (id: string) => id.startsWith('external:');
    const localAgents = availableAgents.filter(
      (agent) => agent.id !== 'agent_mock' && !isExternal(agent.id)
    );
    const externalAgents = availableAgents.filter((agent) => isExternal(agent.id));
    const pushAgent = (agent: (typeof availableAgents)[number]) => {
      if (!matchesPaletteQuery(paletteQuery, [agent.name, agent.glyph, agent.description, agent.id])) return;
      const nameKey = agent.name.trim().toLowerCase();
      if (seenNames.has(nameKey)) return;
      seenNames.add(nameKey);
      options.push({
        key: `agent:${agent.id}`,
        label: agent.name,
        description: agent.description,
        leading: <Avatar glyph={agent.glyph} tone={agent.tone} size="sm" />,
        trailing: <HealthBadge health={agent.health} />,
        title: agent.description,
        searchText: `${agent.name} ${agent.description}`,
        action: { type: 'insert', text: `@${agent.name} ` }
      });
    };
    for (const agent of localAgents) pushAgent(agent);
    for (const preset of activePresets) {
      const description = preset.description || `${preset.externalAgentName} · 预设智能体`;
      if (!matchesPaletteQuery(paletteQuery, [preset.name, description, preset.externalAgentName])) continue;
      const nameKey = preset.name.trim().toLowerCase();
      if (seenNames.has(nameKey)) continue;
      seenNames.add(nameKey);
      options.push({
        key: `preset:${preset.id}`,
        label: preset.name,
        description,
        leading: <Avatar glyph={preset.glyph} tone={preset.tone} size="sm" />,
        trailing: <span className="composer__palette-tag">预设</span>,
        title: description,
        searchText: `${preset.name} ${description}`,
        action: { type: 'insert', text: `@${preset.name} ` }
      });
    }
    for (const agent of externalAgents) pushAgent(agent);
    return options;
  }, [availableAgents, activePresets, mentionOpen, paletteQuery]);

  const pinnedFileOptions = useMemo((): MentionOption[] => {
    if (!mentionOpen) return [];
    const pinned: MentionOption[] = [
      {
        key: 'pick-file',
        label: '选择文件',
        description: '从本机选择文件并引用其路径',
        groupLabel: '置顶',
        leading: (
          <span className="composer__palette-option-icon" data-kind="pick" aria-hidden="true">
            <FilePlus size={14} />
          </span>
        ),
        searchText: '选择文件 本机 文件',
        action: { type: 'pick', mode: 'file' }
      },
      {
        key: 'pick-folder',
        label: '选择文件夹',
        description: '从本机选择文件夹并引用其路径',
        groupLabel: '置顶',
        leading: (
          <span className="composer__palette-option-icon" data-kind="pick" aria-hidden="true">
            <FolderPlus size={14} />
          </span>
        ),
        searchText: '选择文件夹 本机 文件夹',
        action: { type: 'pick', mode: 'folder' }
      }
    ];
    return pinned.filter((option) =>
      matchesPaletteQuery(paletteQuery, [option.label, option.description])
    );
  }, [mentionOpen, paletteQuery]);

  const workspaceFileOptions = useMemo((): MentionOption[] => {
    if (
      !mentionOpen ||
      !workspaceCwd ||
      (workspaceFilesState.status !== 'ready' && workspaceFilesState.status !== 'loading')
    ) {
      return [];
    }
    return workspaceFilesState.entries
      .filter((entry) => matchesPaletteQuery(paletteQuery, [entry.name, entry.relativePath]))
      .map((entry) => {
        const kind = entry.kind === 'directory' ? 'folder' : workspaceEntryIconKind(entry.name);
        const Icon = kind === 'folder' ? Folder : kind === 'image' ? ImageIcon : kind === 'document' ? FileText : File;
        const insertionPath = `${entry.relativePath}${entry.kind === 'directory' ? '/' : ''}`;
        return {
          key: `file:${entry.relativePath}`,
          label: entry.relativePath,
          description: workspaceEntryDescription(entry),
          groupLabel: '工作区文件',
          leading: (
            <span className="composer__palette-option-icon" data-kind={kind} aria-hidden="true">
              <Icon size={14} />
            </span>
          ),
          title: entry.relativePath,
          searchText: `${entry.name} ${entry.relativePath}`,
          action: { type: 'insert', text: `@${insertionPath} ` }
        };
      });
  }, [mentionOpen, workspaceCwd, workspaceFilesState, paletteQuery]);

  const mentionWorkspaceOptions = useMemo((): MentionOption[] => {
    if (!mentionOpen) return [];
    return workspaceRefs
      .filter((ref) => matchesPaletteQuery(paletteQuery, [ref.name, ref.cwd]))
      .map((ref) => ({
        key: `workspace:${ref.cwd}`,
        label: ref.name,
        description: ref.cwd,
        leading: (
          <span className="composer__palette-option-icon" data-kind="workspace" aria-hidden="true">
            <FolderOpen size={14} />
          </span>
        ),
        ...(ref.custom ? { trailing: <span className="composer__palette-tag">自定义</span> } : {}),
        title: ref.cwd,
        searchText: `${ref.name} ${ref.cwd}`,
        action: { type: 'insert', text: `@${ref.name} ` }
      }));
  }, [mentionOpen, workspaceRefs, paletteQuery]);

  const mentionTaskOptions = useMemo((): MentionOption[] => {
    if (!mentionOpen) return [];
    return sessions
      .filter((session) => session.id !== sessionId)
      .slice(0, 20)
      .map((session) => {
        const owner = agents.find((agent) => agent.id === session.agentId);
        const description = [
          owner?.name,
          SESSION_STATUS_META[session.status].label,
          session.cwd ? workspaceNameFromCwd(session.cwd) : null
        ]
          .filter(Boolean)
          .join(' · ');
        return { session, owner, description };
      })
      .filter(({ session, owner, description }) =>
        matchesPaletteQuery(paletteQuery, [session.title, session.summary, owner?.name, description])
      )
      .map(({ session, description }) => ({
        key: `task:${session.id}`,
        label: session.title,
        description,
        leading: (
          <span className="composer__palette-option-icon" data-kind="task" aria-hidden="true">
            <ClipboardList size={14} />
          </span>
        ),
        title: session.title,
        searchText: `${session.title} ${description}`,
        action: { type: 'insert', text: `@${session.title} ` }
      }));
  }, [mentionOpen, sessions, agents, sessionId, paletteQuery]);

  const mentionCounts: Record<MentionCategoryKey, number> = {
    agents: mentionAgentOptions.length,
    files: pinnedFileOptions.length + workspaceFileOptions.length,
    workspaces: mentionWorkspaceOptions.length,
    tasks: mentionTaskOptions.length
  };
  const mentionTabs = MENTION_CATEGORIES.map((category) => ({
    ...category,
    count: mentionCounts[category.key]
  }));
  const activeMentionOptions: MentionOption[] =
    mentionCategory === 'agents'
      ? mentionAgentOptions
      : mentionCategory === 'files'
        ? [...pinnedFileOptions, ...workspaceFileOptions]
        : mentionCategory === 'workspaces'
          ? mentionWorkspaceOptions
          : mentionTaskOptions;
  const activeMentionCategoryLabel =
    MENTION_CATEGORIES.find((category) => category.key === mentionCategory)?.label ?? '智能体';
  const mentionEmptyText =
    mentionCategory === 'agents'
      ? paletteQueryRaw
        ? `没有匹配「${paletteQueryRaw}」的智能体`
        : '暂无可用智能体'
      : mentionCategory === 'files'
        ? '暂无可选文件'
        : mentionCategory === 'workspaces'
          ? paletteQueryRaw
            ? `没有匹配「${paletteQueryRaw}」的工作区`
            : '暂无已添加的工作区'
          : paletteQueryRaw
            ? `没有匹配「${paletteQueryRaw}」的会话任务`
            : '暂无最近会话任务';

  let mentionFilesStatus: ReactNode = null;
  if (mentionOpen && mentionCategory === 'files') {
    if (!workspaceCwd?.trim()) {
      mentionFilesStatus = (
        <div className="composer__palette-note">当前会话未指定工作区，仅可选择本地文件或文件夹</div>
      );
    } else if (workspaceFilesState.status === 'loading' && workspaceFileOptions.length === 0) {
      mentionFilesStatus = (
        <div className="composer__palette-status" role="status">
          <RefreshCw size={12} className="spin" aria-hidden="true" />
          <span>正在读取工作区文件…</span>
        </div>
      );
    } else if (workspaceFilesState.status === 'error') {
      mentionFilesStatus = (
        <div className="composer__palette-status composer__palette-status--error" role="alert">
          <CircleAlert size={13} aria-hidden="true" />
          <span className="composer__palette-status-text">
            {workspaceFilesState.error || '读取工作区文件失败'}
          </span>
          <button
            type="button"
            className="composer__palette-retry"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setWorkspaceFilesReloadToken((value) => value + 1)}
          >
            重试
          </button>
        </div>
      );
    } else if (workspaceFilesState.status === 'ready' && workspaceFileOptions.length === 0) {
      mentionFilesStatus = (
        <div className="composer__palette-note">
          {paletteQueryRaw ? `没有匹配「${paletteQueryRaw}」的工作区文件` : '工作区目录为空'}
        </div>
      );
    } else if (workspaceFilesState.status === 'ready' && workspaceFilesState.truncated) {
      mentionFilesStatus = (
        <div className="composer__palette-note">仅显示部分工作区文件，输入名称继续筛选</div>
      );
    }
  }

  const resolvedAgentCommands = sessionCommands ?? agentCommandsState?.commands ?? EMPTY_AGENT_COMMANDS;
  const agentCommandsLoading =
    paletteKind === 'slash' &&
    Boolean(agentId) &&
    sessionCommands === undefined &&
    (!agentCommandsState ||
      agentCommandsState.status === 'loading' ||
      agentCommandsState.status === 'idle');
  const agentCommandsError =
    paletteKind === 'slash' &&
    Boolean(agentId) &&
    sessionCommands === undefined &&
    agentCommandsState?.status === 'error'
      ? agentCommandsState.error || '读取智能体技能失败'
      : null;

  const slashPalette = useMemo((): {
    groups: SlashPaletteGroup[];
    flat: SlashPaletteItem[];
  } => {
    if (paletteKind !== 'slash') {
      return { groups: [], flat: [] };
    }
    const matches = (item: SlashPaletteItem) =>
      matchesPaletteQuery(paletteQuery, [item.name, item.description, item.keywords.join(' ')]);
    const flat: SlashPaletteItem[] = [];
    const groups: SlashPaletteGroup[] = [];
    if (agentId) {
      const agentItems = resolvedAgentCommands.map(slashItemFromCommand);
      let agentStatus: ReactNode = null;
      if (agentCommandsLoading) {
        agentStatus = (
          <div className="composer__palette-status" role="status">
            <RefreshCw size={12} className="spin" aria-hidden="true" />
            <span>正在读取{agentName ? ` ${agentName} ` : '智能体'}的技能…</span>
          </div>
        );
      } else if (agentCommandsError) {
        agentStatus = (
          <div className="composer__palette-status composer__palette-status--error" role="alert">
            <CircleAlert size={13} aria-hidden="true" />
            <span className="composer__palette-status-text">{agentCommandsError}</span>
            <button
              type="button"
              className="composer__palette-retry"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void loadAgentCommands(agentId)}
            >
              重试
            </button>
          </div>
        );
      } else if (agentItems.length === 0 && !paletteQuery) {
        agentStatus = <div className="composer__palette-note">当前智能体暂未提供技能</div>;
      }
      const agentEntries = agentItems.filter(matches).map((item) => {
        const entry = { index: flat.length, item };
        flat.push(item);
        return entry;
      });
      if (agentEntries.length > 0 || agentStatus) {
        groups.push({
          key: 'agent',
          label: '智能体技能',
          ...(agentName ? { meta: agentName } : {}),
          entries: agentEntries,
          ...(agentStatus ? { status: agentStatus } : {})
        });
      }
    }
    return { groups, flat };
  }, [
    paletteKind,
    paletteQuery,
    agentId,
    agentName,
    resolvedAgentCommands,
    agentCommandsLoading,
    agentCommandsError,
    loadAgentCommands
  ]);

  const paletteCount =
    paletteKind === 'mention'
      ? activeMentionOptions.length
      : paletteKind === 'slash'
        ? slashPalette.flat.length
        : 0;
  const activePaletteIndex =
    paletteCount === 0 ? -1 : Math.min(Math.max(paletteActiveIndex, 0), paletteCount - 1);

  const outgoingLength = draft.length;
  const tooLong = outgoingLength > COMPOSER_MAX_MESSAGE_LENGTH;
  const isEmpty = draft.trim().length === 0 && attachments.length === 0;
  const sending = Boolean(starting || submitting || busy);
  const disabled = Boolean(sendDisabled || sending || isEmpty || tooLong);
  const actionState: 'sending' | 'stop' | 'send' = sending ? 'sending' : running ? 'stop' : 'send';

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
    if (pendingCaretRef.current !== null) {
      const caret = pendingCaretRef.current;
      pendingCaretRef.current = null;
      input.focus();
      input.setSelectionRange(caret, caret);
    }
  }, [draft]);

  useEffect(() => {
    if (!triggerPalette || activePaletteIndex < 0) return;
    const optionEl = paletteRef.current?.querySelector<HTMLElement>(
      `[data-palette-index="${activePaletteIndex}"]`
    );
    optionEl?.scrollIntoView?.({ block: 'nearest' });
  }, [triggerPalette, activePaletteIndex]);

  useEffect(() => {
    if (!triggerPalette) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (paletteRef.current?.contains(event.target)) return;
      if (inputRef.current?.contains(event.target)) return;
      suppressedRef.current = null;
      lastPaletteKeyRef.current = '';
      setTriggerPalette(null);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [triggerPalette]);

  useEffect(() => {
    if (paletteKind !== 'slash' || !agentId) return;
    if (sessionCommands !== undefined) return;
    if (agentCommandsState) return;
    void loadAgentCommands(agentId);
  }, [paletteKind, agentId, sessionCommands, agentCommandsState, loadAgentCommands]);

  useEffect(() => {
    if (paletteKind !== 'mention' || mentionCategory !== 'files') return;
    const root = workspaceCwd?.trim() ?? '';
    if (!root) {
      setWorkspaceFilesState({ status: 'idle', entries: [], truncated: false });
      return;
    }
    const filesBridge = typeof window !== 'undefined' ? window.api?.files : undefined;
    if (!filesBridge?.listWorkspace) {
      setWorkspaceFilesState({
        status: 'error',
        entries: [],
        truncated: false,
        error: '当前环境无法读取工作区文件'
      });
      return;
    }
    let disposed = false;
    const query = paletteQueryRaw;
    setWorkspaceFilesState((current) => ({
      status: 'loading',
      entries: current.entries,
      truncated: current.truncated
    }));
    const timer = window.setTimeout(() => {
      filesBridge
        .listWorkspace({ root, ...(query ? { query } : {}) })
        .then((result) => {
          if (disposed) return;
          setWorkspaceFilesState({
            status: 'ready',
            entries: result.entries,
            truncated: result.truncated
          });
        })
        .catch((error: unknown) => {
          if (disposed) return;
          setWorkspaceFilesState({
            status: 'error',
            entries: [],
            truncated: false,
            error: errorText(error)
          });
        });
    }, 140);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [paletteKind, mentionCategory, workspaceCwd, paletteQueryRaw, workspaceFilesReloadToken]);

  const closeTriggerPalette = () => {
    lastPaletteKeyRef.current = '';
    setTriggerPalette(null);
  };

  const syncTrigger = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const slashMatch = /(^|\s)\/([^\s/]*)$/.exec(before);
    const mentionMatch = /(^|\s)@([^\s@]*)$/.exec(before);
    let candidate: TriggerPaletteState | null = null;
    if (slashMatch) {
      const start = slashMatch.index + (slashMatch[1] ?? '').length;
      candidate = { kind: 'slash', start, end: caret, query: slashMatch[2] ?? '' };
    } else if (mentionMatch) {
      const start = mentionMatch.index + (mentionMatch[1] ?? '').length;
      candidate = { kind: 'mention', start, end: caret, query: mentionMatch[2] ?? '' };
    }
    if (!candidate) {
      suppressedRef.current = null;
      closeTriggerPalette();
      return;
    }
    const suppressed = suppressedRef.current;
    if (suppressed && suppressed.kind === candidate.kind && suppressed.start === candidate.start) {
      closeTriggerPalette();
      return;
    }
    const key = `${candidate.kind}:${candidate.start}:${candidate.query}`;
    if (lastPaletteKeyRef.current !== key) {
      lastPaletteKeyRef.current = key;
      setPaletteActiveIndex(0);
    }
    if (
      candidate.kind === 'mention' &&
      (triggerPalette?.kind !== 'mention' || triggerPalette.start !== candidate.start)
    ) {
      setMentionCategory('agents');
    }
    setOpenPicker(null);
    setTriggerPalette(candidate);
  };

  const rememberInsertedToken = (insertion: string) => {
    const token = insertion.trim();
    if (!token) return;
    setInsertedTokens((current) => (current.includes(token) ? current : [...current, token]));
  };

  const insertPaletteText = (state: TriggerPaletteState, insertion: string) => {
    const currentDraft = draftRef.current;
    const nextValue = `${currentDraft.slice(0, state.start)}${insertion}${currentDraft.slice(state.end)}`;
    pendingCaretRef.current = state.start + insertion.length;
    rememberInsertedToken(insertion);
    suppressedRef.current = null;
    lastPaletteKeyRef.current = '';
    setTriggerPalette(null);
    onDraftChange(nextValue);
  };

  const handleMentionPick = async (state: TriggerPaletteState, mode: 'file' | 'folder') => {
    const filesBridge = typeof window !== 'undefined' ? window.api?.files : undefined;
    if (!filesBridge?.pick) {
      pushToast('当前环境不支持打开本机文件选择器', 'warning');
      return;
    }
    closeTriggerPalette();
    try {
      const result = await filesBridge.pick({
        mode,
        multiple: false,
        title: mode === 'folder' ? '选择文件夹' : '选择文件'
      });
      if (!mountedRef.current) return;
      const picked = result.paths[0]?.trim();
      if (!picked) {
        inputRef.current?.focus();
        return;
      }
      const insertion = `@${picked} `;
      const currentDraft = draftRef.current;
      const nextValue = `${currentDraft.slice(0, state.start)}${insertion}${currentDraft.slice(state.end)}`;
      pendingCaretRef.current = state.start + insertion.length;
      rememberInsertedToken(insertion);
      suppressedRef.current = null;
      lastPaletteKeyRef.current = '';
      onDraftChange(nextValue);
    } catch (error) {
      if (mountedRef.current) {
        pushToast(errorText(error), 'error');
        inputRef.current?.focus();
      }
    }
  };

  const selectPaletteEntry = (index: number) => {
    if (!triggerPalette) return;
    if (triggerPalette.kind === 'mention') {
      const option = activeMentionOptions[index];
      if (!option) return;
      if (option.action.type === 'pick') {
        void handleMentionPick(triggerPalette, option.action.mode);
        return;
      }
      insertPaletteText(triggerPalette, option.action.text);
      return;
    }
    const item = slashPalette.flat[index];
    if (!item) return;
    insertPaletteText(triggerPalette, item.insertion);
  };

  const dismissPalette = () => {
    if (!triggerPalette) return;
    suppressedRef.current = { kind: triggerPalette.kind, start: triggerPalette.start };
    closeTriggerPalette();
  };

  const handleTextareaChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = event.target.value;
    const caret = event.target.selectionStart ?? nextValue.length;
    suppressedRef.current = null;
    onDraftChange(nextValue);
    syncTrigger(nextValue, caret);
  };

  const handleTextareaSelect = () => {
    const input = inputRef.current;
    if (!input) return;
    if (input.selectionStart !== input.selectionEnd) {
      closeTriggerPalette();
      return;
    }
    syncTrigger(input.value, input.selectionStart ?? input.value.length);
  };

  const handlePickerOpenChange = (kind: ComposerPickerKind, next: boolean) => {
    if (next) {
      suppressedRef.current = null;
      lastPaletteKeyRef.current = '';
      setTriggerPalette(null);
      if (kind === 'model') {
        onReloadModels?.();
      }
      setOpenPicker(kind);
      return;
    }
    setOpenPicker((current) => (current === kind ? null : current));
  };

  const handlePermissionSelect = (id: string) => {
    const mode = id as PermissionMode;
    if (mode !== permissionMode) {
      onPermissionChange?.(mode);
    }
  };

  const handleModelSelect = (id: string) => {
    if (id && id !== modelValue) {
      onModelChange?.(id);
    }
  };

  const handleEffortSelect = (id: string) => {
    const next = id as ExternalAgentEffort;
    if (next !== effortValue) {
      onEffortChange?.(next);
    }
  };

  const removeAttachment = (id: string) => {
    setAttachments((current) => current.filter((attachment) => attachment.id !== id));
    setAttachmentError(null);
  };

  const handleSelectedFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setAttachmentError(null);
    const errors: string[] = [];
    const accepted: ComposerAttachment[] = [];
    let remaining = COMPOSER_MAX_ATTACHMENTS - attachments.length;
    let totalBytes = attachments.reduce((total, attachment) => total + attachment.size, 0);
    for (const file of files) {
      const displayName = sanitizeAttachmentName(file);
      const validation = validateAttachmentFile(file, displayName);
      if (!validation.ok) {
        errors.push(validation.reason);
        continue;
      }
      if (remaining <= 0) {
        errors.push(`最多添加 ${COMPOSER_MAX_ATTACHMENTS} 个附件，「${displayName}」未添加`);
        continue;
      }
      if (totalBytes + file.size > COMPOSER_MAX_ATTACHMENT_TOTAL_BYTES) {
        errors.push(
          `附件总大小不能超过 ${formatAttachmentSize(COMPOSER_MAX_ATTACHMENT_TOTAL_BYTES)}，「${displayName}」未添加`
        );
        continue;
      }
      const localPath = readFilePath(file);
      try {
        const buffer = await file.arrayBuffer();
        if (!mountedRef.current) return;
        const bytes = new Uint8Array(buffer);
        const mimeType = resolveAttachmentMimeType(file, displayName);
        const classified = classifyAttachmentBytes(bytes, mimeType);
        let previewResult: { preview?: string; textPreview?: string } = {};
        try {
          previewResult = await buildAttachmentPreview({
            bytes,
            mimeType,
            name: displayName,
            kind: classified.kind,
            ...(classified.text !== undefined ? { text: classified.text } : {}),
            ...(classified.data !== undefined ? { data: classified.data } : {})
          });
        } catch {
          previewResult = {};
        }
        if (!mountedRef.current) return;
        attachmentSeqRef.current += 1;
        accepted.push({
          id: `att-${Date.now()}-${attachmentSeqRef.current}`,
          name: displayName,
          size: file.size,
          mimeType,
          kind: classified.kind,
          ...(classified.text !== undefined ? { text: classified.text } : {}),
          ...(classified.data !== undefined ? { data: classified.data } : {}),
          ...(previewResult.preview ? { preview: previewResult.preview } : {}),
          ...(previewResult.textPreview ? { textPreview: previewResult.textPreview } : {}),
          ...(localPath ? { path: localPath } : {})
        });
        remaining -= 1;
        totalBytes += file.size;
      } catch {
        errors.push(`读取「${displayName}」失败，请重新选择`);
      }
    }
    if (!mountedRef.current) return;
    if (accepted.length > 0) {
      setAttachments((current) => [...current, ...accepted].slice(0, COMPOSER_MAX_ATTACHMENTS));
    }
    if (errors.length > 0) {
      const message = errors.join('；');
      setAttachmentError(message);
      pushToast(message, 'warning');
    }
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    void handleSelectedFiles(files);
  };

  const handleTextareaPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const files: File[] = clipboard.files ? Array.from(clipboard.files) : [];
    if (files.length === 0 && clipboard.items) {
      for (const item of Array.from(clipboard.items)) {
        if (item.kind !== 'file') continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length === 0) return;
    event.preventDefault();
    void handleSelectedFiles(files);
  };

  const handleComposerDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!transferHasFiles(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const handleComposerDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!transferHasFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleComposerDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!transferHasFiles(event.dataTransfer)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };

  const handleComposerDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!transferHasFiles(event.dataTransfer)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    const dataTransfer = event.dataTransfer;
    const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
    const files: File[] = [];
    const skippedFolders: string[] = [];
    if (items.length > 0) {
      for (const item of items) {
        if (item.kind !== 'file') continue;
        const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
        if (entry?.isDirectory) {
          skippedFolders.push(entry.name || '未命名文件夹');
          continue;
        }
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    } else {
      files.push(...Array.from(dataTransfer.files));
    }
    if (skippedFolders.length > 0) {
      pushToast(`暂不支持直接拖入文件夹：${skippedFolders.join('、')}`, 'warning');
    }
    if (files.length > 0) void handleSelectedFiles(files);
  };

  const handleSubmit = () => {
    if (submitLockRef.current) return;
    if (tooLong) {
      pushToast(
        `消息长度 ${outgoingLength} 字符，超过 ${COMPOSER_MAX_MESSAGE_LENGTH} 字符上限，请精简正文`,
        'warning'
      );
      return;
    }
    if (disabled) return;
    const outgoing = draft.trim();
    const outgoingAttachments = attachments.map(toSessionAttachmentInput);
    if (!outgoing && outgoingAttachments.length === 0) return;
    suppressedRef.current = null;
    lastPaletteKeyRef.current = '';
    setTriggerPalette(null);
    setOpenPicker(null);
    const result = onSend(outgoing, outgoingAttachments);
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      submitLockRef.current = true;
      setSubmitting(true);
      void Promise.resolve(result)
        .then((ok) => {
          if (!mountedRef.current) return;
          if (ok !== false) {
            setAttachments([]);
            setAttachmentError(null);
          }
        })
        .catch((error: unknown) => {
          if (mountedRef.current) {
            pushToast(errorText(error), 'error');
          }
        })
        .finally(() => {
          submitLockRef.current = false;
          if (mountedRef.current) {
            setSubmitting(false);
          }
        });
      return;
    }
    if (result !== false) {
      setAttachments([]);
      setAttachmentError(null);
    }
  };

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (triggerPalette) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        dismissPalette();
        return;
      }
      if (
        triggerPalette.kind === 'mention' &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      ) {
        event.preventDefault();
        const currentIndex = Math.max(
          0,
          MENTION_CATEGORIES.findIndex((category) => category.key === mentionCategory)
        );
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        const nextCategory =
          MENTION_CATEGORIES[
            (currentIndex + delta + MENTION_CATEGORIES.length) % MENTION_CATEGORIES.length
          ];
        if (nextCategory) {
          setMentionCategory(nextCategory.key);
          setPaletteActiveIndex(0);
        }
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (paletteCount > 0) {
          event.preventDefault();
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          const base = activePaletteIndex < 0 ? 0 : activePaletteIndex;
          setPaletteActiveIndex((base + delta + paletteCount) % paletteCount);
          return;
        }
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.nativeEvent.isComposing) {
        if (paletteCount > 0) {
          event.preventDefault();
          selectPaletteEntry(activePaletteIndex);
          return;
        }
        closeTriggerPalette();
        suppressedRef.current = null;
        if (event.key === 'Tab') {
          return;
        }
      }
    }
    if (event.key === 'Escape' && inlineEdit) {
      event.preventDefault();
      event.stopPropagation();
      if (!sending) {
        onCancelEdit?.();
      }
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      handleSubmit();
    }
  };

  return (
    <div
      ref={rootRef}
      className={cn(
        'composer composer--card',
        inlineEdit && 'composer--inline-edit tl-user-editor',
        dragActive && 'is-dragging'
      )}
      data-testid={inlineEdit ? 'user-message-editor' : undefined}
      data-busy={inlineEdit && busy ? 'true' : undefined}
      data-palette-placement={inlineEdit ? palettePlacement : undefined}
      onDragEnter={handleComposerDragEnter}
      onDragOver={handleComposerDragOver}
      onDragLeave={handleComposerDragLeave}
      onDrop={handleComposerDrop}
    >
      {dragActive ? (
        <div className="composer__drop-overlay" data-testid="composer-drop-overlay" aria-hidden="true">
          <span className="composer__drop-overlay-icon">
            <Paperclip size={18} />
          </span>
          <span className="composer__drop-overlay-title">松开以添加附件</span>
          <span className="composer__drop-overlay-desc">
            支持图片、文本与文档，单个不超过 {formatAttachmentSize(COMPOSER_MAX_ATTACHMENT_BYTES)}
          </span>
        </div>
      ) : null}
      {attachments.length > 0 ? (
        <div className="composer__attachments" role="list" aria-label="已添加附件">
          {attachments.map((attachment) => {
            const isImageCard = attachment.kind === 'image';
            const previewable = isPreviewableAttachment(attachment);
            const AttachmentIcon =
              attachment.kind === 'image'
                ? ImageIcon
                : attachment.kind === 'text'
                  ? FileText
                  : File;
            return (
              <span
                key={attachment.id}
                className={cn(
                  'composer__attachment',
                  isImageCard && attachment.preview && 'composer__attachment--image'
                )}
                role="listitem"
                title={`${attachment.name} · ${attachment.mimeType} · ${formatAttachmentSize(attachment.size)}`}
              >
                {isImageCard && attachment.preview ? (
                  <button
                    type="button"
                    className="composer__attachment-thumb"
                    aria-label={`预览图片 ${attachment.name}`}
                    title="点击预览图片"
                    onClick={() => setPreviewAttachment(attachment)}
                  >
                    <img src={attachment.preview} alt={attachment.name} />
                  </button>
                ) : (
                  <span className="composer__attachment-icon" aria-hidden="true">
                    <AttachmentIcon size={13} />
                  </span>
                )}
                {previewable && !(isImageCard && attachment.preview) ? (
                  <button
                    type="button"
                    className="composer__attachment-name composer__attachment-name--button"
                    aria-label={`预览附件 ${attachment.name}`}
                    title={`点击预览 ${attachment.name}`}
                    onClick={() => setPreviewAttachment(attachment)}
                  >
                    {attachment.name}
                  </button>
                ) : (
                  <span className="composer__attachment-name" title={attachment.name}>
                    {attachment.name}
                  </span>
                )}
                <span className="composer__attachment-size">
                  {formatAttachmentSize(attachment.size)}
                </span>
                <button
                  type="button"
                  className="composer__attachment-remove"
                  aria-label={`移除附件 ${attachment.name}`}
                  title="移除附件"
                  onClick={() => removeAttachment(attachment.id)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            );
          })}
        </div>
      ) : null}
      {attachmentError ? (
        <div className="composer__notice composer__notice--error" role="alert">
          {attachmentError}
        </div>
      ) : null}
      {tooLong ? (
        <div className="composer__notice composer__notice--warning" role="alert">
          {`消息长度 ${outgoingLength} / ${COMPOSER_MAX_MESSAGE_LENGTH} 字符，超出上限；请精简正文。`}
        </div>
      ) : null}
      {triggerPalette ? (
        <div
          ref={paletteRef}
          className="composer__palette"
          data-kind={triggerPalette.kind}
          data-testid="composer-palette"
        >
          {triggerPalette.kind === 'mention' ? (
            <div className="composer__palette-tabs" role="tablist" aria-label="引用分类">
              {mentionTabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={mentionCategory === tab.key}
                  className={cn(
                    'composer__palette-tab',
                    mentionCategory === tab.key && 'is-active'
                  )}
                  data-category={tab.key}
                  data-testid={`mention-tab-${tab.key}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setMentionCategory(tab.key);
                    setPaletteActiveIndex(0);
                  }}
                >
                  <span className="composer__palette-tab-label">{tab.label}</span>
                  <span className="composer__palette-tab-count">{tab.count}</span>
                </button>
              ))}
            </div>
          ) : null}
          <div className="composer__palette-body">
            {triggerPalette.kind === 'mention' ? (
              <>
                {activeMentionOptions.length > 0 ? (
                  <div
                    id={paletteListId}
                    className="composer__palette-list"
                    role="listbox"
                    aria-label={`${activeMentionCategoryLabel}引用`}
                  >
                    {activeMentionOptions.map((option, index) => (
                      <Fragment key={option.key}>
                        {option.groupLabel &&
                        option.groupLabel !== activeMentionOptions[index - 1]?.groupLabel ? (
                          <div className="composer__palette-group-label" aria-hidden="true">
                            {option.groupLabel}
                          </div>
                        ) : null}
                        <div
                          id={`${paletteListId}-opt-${index}`}
                          role="option"
                          aria-selected={activePaletteIndex === index}
                          data-palette-index={index}
                          className={cn(
                            'composer__palette-option',
                            activePaletteIndex === index && 'is-active'
                          )}
                          title={option.title ?? option.description}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => setPaletteActiveIndex(index)}
                          onClick={() => selectPaletteEntry(index)}
                        >
                          {option.leading}
                          <span className="composer__palette-option-text">
                            <span className="composer__palette-name">{option.label}</span>
                            <span
                              className="composer__palette-option-desc"
                              title={option.description}
                            >
                              {option.description}
                            </span>
                            {option.trailing ?? null}
                          </span>
                        </div>
                      </Fragment>
                    ))}
                  </div>
                ) : (
                  <div className="composer__palette-empty" role="status">
                    {mentionEmptyText}
                  </div>
                )}
                {mentionFilesStatus}
              </>
            ) : slashPalette.groups.length > 0 ? (
              <div
                id={paletteListId}
                className="composer__palette-list"
                role="listbox"
                aria-label="命令与技能"
              >
                {slashPalette.groups.map((group) => (
                  <div
                    key={group.key}
                    className="composer__palette-group"
                    role="group"
                    aria-label={group.label}
                  >
                    <div className="composer__palette-group-label" aria-hidden="true">
                      <span>{group.label}</span>
                      {group.meta ? (
                        <span className="composer__palette-group-meta">{group.meta}</span>
                      ) : null}
                    </div>
                    {group.status}
                    {group.entries.map(({ index, item }) => {
                      const ItemIcon = item.icon;
                      return (
                        <div
                          key={item.id}
                          id={`${paletteListId}-opt-${index}`}
                          role="option"
                          aria-selected={activePaletteIndex === index}
                          data-palette-index={index}
                          className={cn(
                            'composer__palette-option',
                            activePaletteIndex === index && 'is-active'
                          )}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => setPaletteActiveIndex(index)}
                          onClick={() => selectPaletteEntry(index)}
                        >
                          <span className="composer__palette-option-icon" aria-hidden="true">
                            <ItemIcon size={14} />
                          </span>
                          <span className="composer__palette-option-text">
                            <span className="composer__palette-name">{item.name}</span>
                            <span
                              className="composer__palette-option-desc"
                              title={item.description}
                            >
                              {item.description}
                            </span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            ) : (
              <div className="composer__palette-empty" role="status">
                没有匹配的命令或技能
              </div>
            )}
          </div>
          <div className="composer__palette-foot" aria-hidden="true">
            {triggerPalette.kind === 'mention' ? (
              <>
                <span className="composer__palette-hint">
                  <kbd>↑↓</kbd>选择
                </span>
                <span className="composer__palette-hint">
                  <kbd>←→</kbd>切换分类
                </span>
                <span className="composer__palette-hint">
                  <kbd>Enter</kbd>
                  <kbd>Tab</kbd>引用
                </span>
                <span className="composer__palette-hint">
                  <kbd>Esc</kbd>关闭
                </span>
              </>
            ) : (
              <>
                <span className="composer__palette-hint">
                  <kbd>↑↓</kbd>选择
                </span>
                <span className="composer__palette-hint">
                  <kbd>Enter</kbd>选用
                </span>
                <span className="composer__palette-hint">
                  <kbd>Tab</kbd>补全
                </span>
                <span className="composer__palette-hint">
                  <kbd>Esc</kbd>关闭
                </span>
              </>
            )}
          </div>
        </div>
      ) : null}
      <div className="composer__field">
        <div className="composer__highlight" aria-hidden="true">
          {renderInlineTokens(draft, 'composer', [...knownMentionTokens, ...insertedTokens])}
          {'\n'}
        </div>
        <textarea
          ref={inputRef}
          className="ui-textarea composer__input"
          rows={2}
          value={draft}
          spellCheck={false}
          onChange={handleTextareaChange}
          onKeyDown={handleTextareaKeyDown}
          onPaste={handleTextareaPaste}
          onSelect={handleTextareaSelect}
          onScroll={(event) => {
            const highlight = event.currentTarget.parentElement?.querySelector<HTMLElement>('.composer__highlight');
            if (highlight) highlight.style.transform = `translateY(-${event.currentTarget.scrollTop}px)`;
          }}
          onBlur={() => {
            if (triggerPalette) {
              closeTriggerPalette();
            }
          }}
          placeholder={
            inlineEdit ? '编辑消息 · / 查命令，@ 添加上下文' : '输入消息 · / 查命令，@ 添加上下文'
          }
          aria-label={inlineEdit ? '编辑消息' : '发送消息'}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={triggerPalette ? true : undefined}
          aria-controls={triggerPalette && paletteCount > 0 ? paletteListId : undefined}
          aria-activedescendant={
            triggerPalette && paletteCount > 0 && activePaletteIndex >= 0
              ? `${paletteListId}-opt-${activePaletteIndex}`
              : undefined
          }
        />
      </div>
      <div className="composer__toolbar">
        <div className="composer__tools">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="composer__file-input"
            onChange={handleFileInputChange}
            tabIndex={-1}
            aria-hidden="true"
          />
          <button
            type="button"
            className="composer__tool"
            aria-label="添加附件"
            title={`添加附件（支持图片、文本、音频等所有格式；单文件 ≤ ${formatAttachmentSize(COMPOSER_MAX_ATTACHMENT_BYTES)}，最多 ${COMPOSER_MAX_ATTACHMENTS} 个）`}
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip size={15} aria-hidden="true" />
          </button>
          {showSettings ? (
            <ComposerPicker
              kind="perm"
              mode={permissionMode}
              ariaLabel="会话权限模式"
              triggerTitle={`本次任务对话的权限选项：${PERMISSION_MODE_LABEL[permissionMode]}`}
              triggerIcon={
                <ShieldCheck size={13} className="composer__select-icon" aria-hidden="true" />
              }
              triggerLabel={permissionLabel}
              open={openPicker === 'perm'}
              onOpenChange={(next) => handlePickerOpenChange('perm', next)}
              listboxId={permissionListboxId}
              listboxLabel="权限模式"
              options={permissionOptions}
              onSelect={handlePermissionSelect}
            />
          ) : null}
        </div>
        <div className="composer__tools">
          {showSettings ? (
            <>
              <ComposerPicker
                kind="model"
                ariaLabel="选择模型"
                triggerTitle={modelError ? `模型加载失败：${modelError}` : '当前模型'}
                triggerIcon={<Sparkles size={13} className="composer__select-icon" aria-hidden="true" />}
                triggerLabel={modelLabel}
                mono
                disabled={modelPickerDisabled}
                open={openPicker === 'model'}
                onOpenChange={(next) => handlePickerOpenChange('model', next)}
                listboxId={modelListboxId}
                listboxLabel="选择模型"
                options={modelOptions}
                onSelect={handleModelSelect}
                loading={modelLoading}
                loadingText="正在加载模型列表…"
                errorText={modelError}
                onRetry={onReloadModels}
                emptyText="暂无可选模型，将使用默认模型"
              />
              <ComposerPicker
                kind="effort"
                ariaLabel="选择思考强度"
                triggerTitle={`当前思考强度：${effortLabel}`}
                triggerIcon={<Gauge size={13} className="composer__select-icon" aria-hidden="true" />}
                triggerLabel={effortLabel}
                open={openPicker === 'effort'}
                onOpenChange={(next) => handlePickerOpenChange('effort', next)}
                listboxId={effortListboxId}
                listboxLabel="思考强度"
                options={effortOptions}
                onSelect={handleEffortSelect}
              />
              <button
                type="button"
                className={cn(actionState === 'stop' ? 'composer__stop' : 'composer__send')}
                data-state={actionState}
                data-testid={actionState === 'stop' ? 'cancel-turn' : 'composer-send'}
                aria-label={actionState === 'sending' ? '发送中' : actionState === 'stop' ? '停止' : '发送'}
                aria-busy={actionState === 'sending' ? true : undefined}
                title={
                  actionState === 'sending'
                    ? '正在启动并发送…'
                    : actionState === 'stop'
                      ? '停止当前回合'
                      : tooLong
                        ? '消息超出 20000 字符限制'
                        : (sendTitle ?? '发送（Enter）')
                }
                onClick={actionState === 'stop' ? onCancel : handleSubmit}
                disabled={
                  actionState === 'sending'
                    ? true
                    : actionState === 'stop'
                      ? Boolean(cancelling)
                      : disabled
                }
              >
                {actionState === 'sending' ? (
                  <LoaderCircle size={16} className="spin" aria-hidden="true" />
                ) : actionState === 'stop' ? (
                  <Square size={11} fill="currentColor" aria-hidden="true" />
                ) : (
                  <ArrowUp size={16} aria-hidden="true" />
                )}
              </button>
            </>
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={sending}
                onClick={() => onCancelEdit?.()}
              >
                取消
              </Button>
              <Button
                variant="primary"
                size="sm"
                data-testid="resend-edited-message"
                title={tooLong ? '消息超出 20000 字符限制' : '重新发送（Enter）'}
                disabled={disabled}
                onClick={() => void handleSubmit()}
              >
                {sending ? '正在发送…' : '重新发送'}
              </Button>
            </>
          )}
        </div>
      </div>
      <div className="composer__foot">
        <span className="composer__local">
          <span className="composer__local-dot" aria-hidden="true" />
          本地
        </span>
        <span className="composer__hint">{hint}</span>
        {contextText ? (
          <span className="composer__context" title={contextTitle}>
            {starting ? '创建中…' : contextText}
          </span>
        ) : null}
      </div>
      <AttachmentPreviewDialog
        attachment={previewAttachment}
        onClose={() => setPreviewAttachment(null)}
      />
    </div>
  );
}

function OutputArtifacts({ timeline }: { timeline: TimelineItem[] }) {
  const pushToast = usePrototypeStore((state) => state.pushToast);
  const artifacts = collectOutputArtifacts(timeline);
  if (artifacts.length === 0) return null;
  const openArtifact = async (path: string) => {
    const bridge = typeof window !== 'undefined' ? window.api?.files : undefined;
    if (!bridge?.open) {
      pushToast('当前环境不支持打开本地文件', 'warning');
      return;
    }
    try {
      const result = await bridge.open({ path });
      if (!result.opened) {
        pushToast(result.error || '无法打开该文件', 'error');
      }
    } catch {
      pushToast('无法打开该文件', 'error');
    }
  };
  return (
    <div className="tl-artifacts" data-testid="session-artifacts" role="group" aria-label="输出产物">
      <div className="tl-artifacts__head">
        <span className="tl-artifacts__title">输出产物</span>
        <span className="tl-artifacts__count">{artifacts.length}</span>
      </div>
      <div className="tl-artifacts__list">
        {artifacts.map((artifact) => (
          <button
            key={artifact.path}
            type="button"
            className="tl-artifact"
            title={artifact.path}
            onClick={() => void openArtifact(artifact.path)}
          >
            <FileText size={13} aria-hidden="true" />
            <span className="tl-artifact__name">{artifact.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------ Session center --------------------------- */

const TIMELINE_BOTTOM_THRESHOLD = 32;
const EMPTY_TIMELINE: TimelineItem[] = [];

function isTimelineNearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= TIMELINE_BOTTOM_THRESHOLD;
}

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
  const loadAgentModels = usePrototypeStore((state) => state.loadAgentModels);
  const loadExternalRuntimeSettings = usePrototypeStore((state) => state.loadExternalRuntimeSettings);
  const updateSessionSettings = usePrototypeStore((state) => state.updateSessionSettings);
  const agentModels = usePrototypeStore((state) => state.agentModels[session.agentId]);
  const runtimeEffort = usePrototypeStore((state) => {
    const providerId = externalAgentProviderIdFromAgentId(session.agentId);
    return providerId ? state.externalRuntimeSettings[providerId]?.settings?.effort : undefined;
  });
  const effortValue: ExternalAgentEffort = session.effort ?? runtimeEffort ?? 'high';
  const [draft, setDraft] = useState('');
  const [recovering, setRecovering] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [pendingAuthCwd, setPendingAuthCwd] = useState<string | null>(null);
  const [continueError, setContinueError] = useState<string | null>(null);
  const [removeConfirm, setRemoveConfirm] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<TimelineAttachment | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [resendingMessageId, setResendingMessageId] = useState<string | null>(null);
  const [branchingTurnId, setBranchingTurnId] = useState<string | null>(null);

  const sessionsApi = store.liveMode && typeof window !== 'undefined' ? window.api?.sessions : undefined;
  const importState = session.importState;
  const rawTimeline = store.timelines[session.id] ?? EMPTY_TIMELINE;
  const timelineAgentKey = useMemo(() => {
    const ids = new Set<string>();
    if (session.agentId) ids.add(session.agentId);
    for (const item of rawTimeline) {
      if ('agentId' in item && item.agentId) ids.add(item.agentId);
    }
    return [...ids].sort().join('|');
  }, [session.agentId, rawTimeline]);
  useEffect(() => {
    if (!timelineAgentKey) return;
    for (const agentId of timelineAgentKey.split('|')) {
      if (!agentId) continue;
      void loadAgentModels(agentId);
      void loadExternalRuntimeSettings(agentId);
    }
  }, [timelineAgentKey, loadAgentModels, loadExternalRuntimeSettings]);
  const presets = usePresetAgents();
  const mentionTokens = useMemo(() => {
    const names = new Set<string>();
    for (const item of store.agents) {
      if (item.enabled === false) continue;
      const name = item.name.trim();
      if (name) names.add(`@${name}`);
    }
    for (const preset of presets) {
      if (preset.archived === true) continue;
      const name = preset.name.trim();
      if (name) names.add(`@${name}`);
    }
    return [...names];
  }, [presets, store.agents]);
  const pushToast = usePrototypeStore((state) => state.pushToast);
  const previousStatusRef = useRef(session.status);
  useEffect(() => {
    const previous = previousStatusRef.current;
    previousStatusRef.current = session.status;
    if (previous !== 'error' && session.status === 'error') {
      pushToast(session.summary || '会话执行出现异常', 'error');
    }
  }, [session.status, session.summary, pushToast]);
  const timeline =
    session.status === 'running'
      ? rawTimeline
      : rawTimeline.map((item) => {
          if (item.kind === 'thought' && item.streaming) return { ...item, streaming: false };
          if (item.kind === 'tool_call' && item.status === 'running') {
            const note = '未返回结果（回合已结束）';
            return {
              ...item,
              status: 'failed' as const,
              summary: note,
              output: item.output && item.output.trim() ? `${item.output}\n${note}` : note
            };
          }
          return item;
        });
  const turnCopyTexts = buildTurnCopyTexts(timeline);
  const firstUserMessageId = timeline.find((entry) => entry.kind === 'user_message')?.id;
  const statusMeta = SESSION_STATUS_META[session.status];
  const usage = session.usage;
  const contextRatio =
    usage.contextUsed !== undefined && usage.contextSize && usage.contextSize > 0
      ? Math.min(1, usage.contextUsed / usage.contextSize)
      : null;
  const pendingPermission = timeline.some((item) => item.kind === 'permission_request' && item.status === 'pending');
  const hasStreamingThought = timeline.some((item) => item.kind === 'thought' && item.streaming);
  const quickReplies = session.pendingQuestion?.quickReplies ?? [];

  const timelineRef = useRef<HTMLElement | null>(null);
  const autoFollowRef = useRef(true);
  const smoothJumpRef = useRef(false);
  const smoothJumpTimerRef = useRef<number | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const timelineScrollKey = `${timeline
    .map((item) => {
      if (item.kind === 'user_message') {
        const attachmentsKey = item.attachments
          ? item.attachments.map((attachment) => `${attachment.name}:${attachment.size}`).join(',')
          : '';
        return `${item.id}:${item.text.length}:${attachmentsKey}`;
      }
      if (item.kind === 'agent_message' || item.kind === 'thought') {
        return `${item.id}:${item.text.length}`;
      }
      if (item.kind === 'tool_call') {
        return `${item.id}:${item.status}:${item.summary.length}`;
      }
      if (item.kind === 'delegation') {
        return `${item.id}:${item.status}:${item.summary?.length ?? 0}`;
      }
      if (item.kind === 'turn_footer') {
        return `${item.id}:${item.durationLabel}`;
      }
      return item.id;
    })
    .join('|')}|${timeline.length}|${session.status}|${hasStreamingThought ? 1 : 0}`;

  useLayoutEffect(() => {
    const element = timelineRef.current;
    if (!element || !autoFollowRef.current) {
      return;
    }
    smoothJumpRef.current = false;
    if (smoothJumpTimerRef.current !== null) {
      window.clearTimeout(smoothJumpTimerRef.current);
      smoothJumpTimerRef.current = null;
    }
    element.scrollTop = element.scrollHeight;
  }, [timelineScrollKey]);

  useEffect(() => {
    const element = timelineRef.current;
    if (!element) {
      return;
    }
    const handleScrollEnd = () => {
      smoothJumpRef.current = false;
      if (smoothJumpTimerRef.current !== null) {
        window.clearTimeout(smoothJumpTimerRef.current);
        smoothJumpTimerRef.current = null;
      }
      if (!isTimelineNearBottom(element)) {
        autoFollowRef.current = false;
        setShowJumpToLatest(true);
      }
    };
    element.addEventListener('scrollend', handleScrollEnd);
    return () => {
      element.removeEventListener('scrollend', handleScrollEnd);
      if (smoothJumpTimerRef.current !== null) {
        window.clearTimeout(smoothJumpTimerRef.current);
      }
    };
  }, []);

  const scrollToTimelineLatest = (behavior: 'auto' | 'smooth') => {
    const element = timelineRef.current;
    if (!element) {
      return;
    }
    autoFollowRef.current = true;
    setShowJumpToLatest(false);
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    smoothJumpRef.current = behavior === 'smooth' && !reducedMotion;
    element.scrollTo({
      top: element.scrollHeight,
      behavior: smoothJumpRef.current ? 'smooth' : 'auto'
    });
    if (smoothJumpTimerRef.current !== null) {
      window.clearTimeout(smoothJumpTimerRef.current);
      smoothJumpTimerRef.current = null;
    }
    if (smoothJumpRef.current) {
      smoothJumpTimerRef.current = window.setTimeout(() => {
        smoothJumpTimerRef.current = null;
        smoothJumpRef.current = false;
        const current = timelineRef.current;
        if (current && !isTimelineNearBottom(current)) {
          autoFollowRef.current = false;
          setShowJumpToLatest(true);
        }
      }, 1200);
    }
  };

  const handleTimelineScroll = () => {
    const element = timelineRef.current;
    if (!element) {
      return;
    }
    if (isTimelineNearBottom(element)) {
      smoothJumpRef.current = false;
      if (smoothJumpTimerRef.current !== null) {
        window.clearTimeout(smoothJumpTimerRef.current);
        smoothJumpTimerRef.current = null;
      }
      autoFollowRef.current = true;
      setShowJumpToLatest(false);
      return;
    }
    if (smoothJumpRef.current) {
      return;
    }
    autoFollowRef.current = false;
    setShowJumpToLatest(true);
  };

  const handleTimelineManualScroll = () => {
    smoothJumpRef.current = false;
  };

  const handleSend = (rawText: string, attachments: SessionAttachmentInput[]) => {
    const text = rawText.trim();
    if (!text && attachments.length === 0) {
      return;
    }
    scrollToTimelineLatest('auto');
    setDraft('');
    return store.sendMessage(session.id, text, attachments);
  };

  const handleBranchFromTurn = async (footer: TurnFooterItem) => {
    if (branchingTurnId || resendingMessageId) return;
    const nodeIndex = timeline.findIndex((item) => item.id === footer.id);
    if (nodeIndex < 0) return;
    setBranchingTurnId(footer.id);
    try {
      const prompt = buildBranchPrompt({
        sourceSessionId: session.id,
        sourceTitle: session.title,
        timeline,
        nodeIndex,
        ...(footer.timeLabel ? { nodeLabel: footer.timeLabel } : {})
      });
      const newSessionId = await store.createBranchSession({
        sourceSessionId: session.id,
        prompt,
        title: deriveBranchTitle(session.title),
        description: `基于会话「${session.title}」的分支节点创建`
      });
      if (!newSessionId) return;
      store.pushToast('已基于当前节点创建新的分支任务', 'success');
      navigate(`/sessions?session=${encodeURIComponent(newSessionId)}`, { replace: true });
    } finally {
      setBranchingTurnId(null);
    }
  };

  const handleEditResend = async (
    item: UserMessageItem,
    text: string,
    attachments: SessionAttachmentInput[] = []
  ): Promise<boolean> => {
    if (branchingTurnId || resendingMessageId) return false;
    const edited = text.trim();
    if (!edited && attachments.length === 0) return false;
    const messageIndex = timeline.findIndex(
      (entry) => entry.kind === 'user_message' && entry.id === item.id
    );
    if (messageIndex < 0) return false;
    const userMessageOrdinal = timeline
      .slice(0, messageIndex)
      .filter((entry) => entry.kind === 'user_message').length;
    if (userMessageOrdinal <= 0) return false;
    setResendingMessageId(item.id);
    try {
      const ok = await store.editResendMessage(
        session.id,
        userMessageOrdinal,
        edited,
        attachments
      );
      if (!ok) return false;
      setEditingMessageId(null);
      store.pushToast('已重新发送编辑后的消息', 'success');
      return true;
    } finally {
      setResendingMessageId(null);
    }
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

  return (
    <div className="session-center" data-testid="session-view">
      <div className="conversation-bar">
        <div className="conversation-bar__main">
          <h2 className="conversation-bar__title">{session.title}</h2>
          <span className="conversation-bar__status" data-testid="session-status">
            <span className="conversation-bar__status-dot" data-status={session.status} aria-hidden="true" />
            {statusMeta.label}
          </span>
          {session.origin === 'acp_imported' ? (
            <span className="origin-tag" data-origin={session.origin}>
              <RefreshCw size={11} aria-hidden="true" />
              厂商会话导入副本
            </span>
          ) : null}
          {session.resumeMode === 'resume' ? <Badge tone="blue">无回放续聊</Badge> : null}
          {session.resumeMode === 'load' ? <Badge tone="neutral">历史回放</Badge> : null}
          {session.truncated || importState?.truncated ? (
            <Badge tone="amber">{importState?.truncatedLabel ?? '历史已截断'}</Badge>
          ) : null}
          {importState?.historyNotReplayed ? <Badge tone="amber">未回放历史</Badge> : null}
          {importState?.outsideWorkspaceRoot ? <Badge tone="red">工作区外目录</Badge> : null}
          {importState?.readOnly ? <Badge tone="neutral">只读副本</Badge> : null}
          <span className="ui-sr-only" data-testid="session-cwd">
            {session.cwd}
          </span>
        </div>
        <div className="conversation-bar__actions">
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
          ) : null}
          <button
            type="button"
            className="conversation-bar__icon"
            aria-label="使用统计"
            title="使用统计"
            onClick={() => navigate(`/overview?view=stats&agent=${encodeURIComponent(session.agentId)}`)}
          >
            <ChartColumn size={15} aria-hidden="true" />
          </button>
          {session.origin === 'acp_imported' ? (
            <button
              type="button"
              className="conversation-bar__icon"
              aria-label="从本工具移除"
              title="从本工具移除导入副本，不影响原厂商会话"
              disabled={removing}
              onClick={() => setRemoveConfirm(true)}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          ) : null}
          {session.origin === 'acp_imported' ? (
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
          ) : null}
        </div>
      </div>

      {removeConfirm || pendingAuthCwd || continueError || (importState && importState.warnings.length > 0) ? (
        <div className="conversation-banners">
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

        </div>
      ) : null}

      <div className="timeline-shell">
        <section
          ref={timelineRef}
          className="timeline"
          role="log"
          aria-label="会话时间线"
          aria-live="polite"
          aria-relevant="additions"
          onScroll={handleTimelineScroll}
          onWheel={handleTimelineManualScroll}
          onTouchStart={handleTimelineManualScroll}
        >
          {timeline.length === 0 ? (
            <div className="timeline__empty">
              <EmptyState
                icon={<CircleAlert size={20} aria-hidden="true" />}
                title="还没有消息"
                description="在下方输入第一条消息开始会话；消息与工具调用记录只保存在本机。"
              />
            </div>
          ) : (
            buildTimelineBlocks(timeline, session.agentId).map((block) => {
              if (block.type === 'item') {
                return (
                  <TimelineRow
                    key={block.item.id}
                    item={block.item}
                    mentionTokens={mentionTokens}
                    sessionId={session.id}
                    workspaceCwd={session.cwd}
                    agentId={session.agentId}
                    agentName={agent?.name}
                    copyText={block.item.kind === 'turn_footer' ? (turnCopyTexts.get(block.item.id) ?? '') : undefined}
                    onPreviewAttachment={(attachment) => setPreviewAttachment(attachment)}
                    editing={
                      block.item.kind === 'user_message' && editingMessageId === block.item.id
                    }
                    editingBusy={
                      block.item.kind === 'user_message' && resendingMessageId === block.item.id
                    }
                    actionsBusy={Boolean(resendingMessageId || branchingTurnId || editingMessageId)}
                    hideEdit={block.item.kind === 'user_message' && block.item.id === firstUserMessageId}
                    onStartEdit={(item) => setEditingMessageId(item.id)}
                    onCancelEdit={() => setEditingMessageId(null)}
                    onEditResend={handleEditResend}
                    onBranchTurn={handleBranchFromTurn}
                    branching={
                      block.item.kind === 'turn_footer' && branchingTurnId === block.item.id
                    }
                    branchDisabled={Boolean(branchingTurnId || resendingMessageId)}
                  />
                );
              }
              return (
                <AgentTurnBlock
                  key={`agent-${block.key}-${block.headerId}`}
                  block={block}
                  session={session}
                  agent={agent}
                  agents={store.agents}
                  mentionTokens={mentionTokens}
                  active={session.status === 'running'}
                  onOpenDraft={() => navigate('/overview')}
                />
              );
            })
          )}
          {session.status === 'running' && !hasStreamingThought ? (
            <div className="tl-thinking" role="status">
              <span className="tl-thinking__dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              思考中...
            </div>
          ) : null}
          {session.status !== 'running' && !hasStreamingThought ? (
            <OutputArtifacts timeline={timeline} />
          ) : null}
        </section>
        {showJumpToLatest ? (
          <button
            type="button"
            className="timeline-jump"
            data-testid="jump-to-latest"
            aria-label="跳转至最新位置"
            title="跳转至最新位置"
            onClick={() => scrollToTimelineLatest('smooth')}
          >
            <ArrowDown size={16} aria-hidden="true" />
          </button>
        ) : null}
      </div>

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

        <SessionComposer
          draft={draft}
          onDraftChange={setDraft}
          onSend={handleSend}
          permissionMode={session.permissionMode}
          onPermissionChange={(mode) => {
            if (mode !== session.permissionMode) {
              void updateSessionSettings(session.id, { permissionMode: mode });
            }
          }}
          modelValue={session.model ?? agentModels?.currentModelId ?? ''}
          onModelChange={(modelId) => {
            if (modelId && modelId !== session.model) {
              void updateSessionSettings(session.id, { model: modelId });
            }
          }}
          onReloadModels={() => {
            if (session.agentId) void loadAgentModels(session.agentId);
          }}
          modelsState={agentModels}
          effortValue={effortValue}
          onEffortChange={(effort) => {
            if (effort !== session.effort) {
              void updateSessionSettings(session.id, { effort });
            }
          }}
          running={session.status === 'running'}
          cancelling={cancelling}
          onCancel={() => void handleCancelTurn()}
          starting={session.status === 'starting'}
          sendDisabled={false}
          hint={
            pendingPermission
              ? '时间线中有待处理的权限请求；授权前智能体不会执行该操作。'
              : session.status === 'waiting_user'
                ? quickReplies.length > 0
                  ? '智能体在等你回复；可点击快捷回复或直接输入。'
                  : '智能体在等你回复；请直接输入回复。'
                : 'Enter 发送 · Shift+Enter 换行 · 消息仅保存在本地会话记录'
          }
          contextText={contextRatio !== null ? formatPercent(contextRatio) : '—'}
          contextTitle="上下文快照用量"
          workspaceCwd={session.cwd}
          agentId={session.agentId}
          agentName={agent?.name}
          sessionId={session.id}
        />
      </div>
      <AttachmentPreviewDialog
        attachment={previewAttachment}
        onClose={() => setPreviewAttachment(null)}
      />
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

/* --------------------------- New session center ------------------------- */

function NewSessionCenter({ workspaceCwd }: { workspaceCwd: string | null }) {
  const navigate = useNavigate();
  const agents = usePrototypeStore((state) => state.agents);
  const startSession = usePrototypeStore((state) => state.startSession);
  const loadAgentModels = usePrototypeStore((state) => state.loadAgentModels);
  const loadExternalRuntimeSettings = usePrototypeStore(
    (state) => state.loadExternalRuntimeSettings
  );
  const externalAgents = agents.filter((item) => item.id.startsWith('external:') && item.enabled !== false);
  const availableAgents =
    externalAgents.length > 0 ? externalAgents : agents.filter((item) => item.enabled !== false);
  const availableKey = availableAgents.map((item) => item.id).join('|');
  const [agentId, setAgentId] = useState(() => availableAgents[0]?.id ?? '');
  const [draft, setDraft] = useState('');
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    () => availableAgents[0]?.permissionMode ?? 'ask'
  );
  const [modelId, setModelId] = useState('');
  const [effort, setEffort] = useState<ExternalAgentEffort | ''>('');
  const [starting, setStarting] = useState(false);
  const modelsState = usePrototypeStore((state) =>
    agentId ? state.agentModels[agentId] : undefined
  );
  const selectedAgent = availableAgents.find((item) => item.id === agentId) ?? availableAgents[0];
  const selectedAgentId = selectedAgent?.id ?? '';
  const selectedProviderId = externalAgentProviderIdFromAgentId(selectedAgentId);
  const runtimeSettings = usePrototypeStore((state) =>
    selectedProviderId ? state.externalRuntimeSettings[selectedProviderId]?.settings : undefined
  );
  const runtimeDefaultModel = runtimeSettings?.defaultModel?.trim() ?? '';
  const effortValue: ExternalAgentEffort = effort || runtimeSettings?.effort || 'high';
  const selectedPermissionMode = selectedAgent?.permissionMode ?? 'ask';
  const firstAvailableId = availableAgents[0]?.id ?? '';

  useEffect(() => {
    if ((!agentId || !availableKey.split('|').includes(agentId)) && firstAvailableId) {
      setAgentId(firstAvailableId);
    }
  }, [agentId, availableKey, firstAvailableId]);

  useEffect(() => {
    if (!selectedAgentId) return;
    setPermissionMode(selectedPermissionMode);
    setModelId('');
    setEffort('');
    void loadAgentModels(selectedAgentId);
    if (selectedProviderId) void loadExternalRuntimeSettings(selectedAgentId);
  }, [
    selectedAgentId,
    selectedPermissionMode,
    selectedProviderId,
    loadAgentModels,
    loadExternalRuntimeSettings
  ]);

  const modelValue =
    modelId.trim() ||
    runtimeDefaultModel ||
    modelsState?.currentModelId ||
    modelsState?.models[0]?.modelId ||
    '';

  const handleStart = async (
    rawText: string,
    attachments: SessionAttachmentInput[]
  ): Promise<boolean> => {
    const text = rawText.trim();
    if ((!text && attachments.length === 0) || starting || !selectedAgent) return false;
    setStarting(true);
    const sessionId = await startSession(selectedAgent.id, {
      ...(text ? { prompt: text } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      cwd: workspaceCwd,
      permissionMode,
      ...(modelValue ? { model: modelValue } : {}),
      effort: effortValue
    });
    if (sessionId) {
      navigate(`/sessions?session=${encodeURIComponent(sessionId)}`, { replace: true });
      return true;
    }
    setStarting(false);
    return false;
  };

  return (
    <div className="session-center session-center--new" data-testid="new-session-view">
      <section className="new-session-agents" aria-label="已配置的外部智能体">
        {availableAgents.length === 0 ? (
          <EmptyState
            icon={<Bot size={22} aria-hidden="true" />}
            title="暂无已配置的外部智能体"
            description="请先在智能体页面配置外部智能体，再回来开始新会话。"
          />
        ) : (
          <div className="new-session-agents__grid">
            {availableAgents.map((agent) => {
              const active = agent.id === selectedAgent?.id;
              return (
                <button
                  key={agent.id}
                  type="button"
                  className={cn('agent-pick-card', active && 'is-active')}
                  aria-pressed={active}
                  aria-label={agent.name}
                  onClick={() => setAgentId(agent.id)}
                >
                  <AgentLogo
                    agent={agent}
                    name={agent.name}
                    size="lg"
                    fallback={
                      <span className="agent-pick-card__glyph" aria-hidden="true">
                        {agent.glyph}
                      </span>
                    }
                  />
                  <span className="agent-pick-card__body">
                    <span className="agent-pick-card__name">{agent.name}</span>
                    <span className="agent-pick-card__desc">{agent.description}</span>
                  </span>
                  {active ? (
                    <CircleCheck size={16} className="agent-pick-card__check" aria-hidden="true" />
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </section>

      <div className="session-foot">
        <SessionComposer
          draft={draft}
          onDraftChange={setDraft}
          onSend={handleStart}
          permissionMode={permissionMode}
          onPermissionChange={setPermissionMode}
          modelValue={modelValue}
          onModelChange={setModelId}
          onReloadModels={() => {
            if (selectedAgentId) void loadAgentModels(selectedAgentId);
          }}
          modelsState={modelsState}
          effortValue={effortValue}
          onEffortChange={setEffort}
          sendDisabled={!selectedAgent}
          sendTitle={selectedAgent ? `发送给 ${selectedAgent.name}（Enter）` : '发送（Enter）'}
          starting={starting}
          hint="Enter 发送 · Shift+Enter 换行 · 首次发送自动生成会话标题"
          contextText="新会话"
          contextTitle="新会话"
          workspaceCwd={workspaceCwd}
          agentId={selectedAgentId}
          agentName={selectedAgent?.name}
        />
      </div>
    </div>
  );
}

/* ------------------------------- Sessions page --------------------------- */

export function SessionsPage() {
  const store = usePrototypeStore();
  const [searchParams, setSearchParams] = useSearchParams();
  const syncParam = searchParams.get('sync');
  const [syncOpen, setSyncOpen] = useState(() => Boolean(syncParam));
  const [syncAgentId, setSyncAgentId] = useState(() => (syncParam && syncParam !== '1' ? syncParam : ''));

  useEffect(() => {
    if (syncParam) {
      setSyncAgentId(syncParam === '1' ? '' : syncParam);
      setSyncOpen(true);
    }
  }, [syncParam]);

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
  const taskParam = searchParams.get('task');
  const resolvedByTask = taskParam
    ? store.sessions.find(
        (session) => session.taskId === taskParam || session.id === taskParam
      )
    : undefined;
  const sessionParamMatch = sessionParam
    ? store.sessions.find((session) => session.id === sessionParam) ??
      store.sessions.find((session) => session.taskId === sessionParam)
    : undefined;
  const selected = isNewTask ? undefined : resolvedByTask ?? sessionParamMatch ?? store.sessions[0];
  const selectedAgent = selected ? store.agents.find((agent) => agent.id === selected.agentId) : undefined;
  const selectedTask = selected?.taskId ? store.tasks.find((task) => task.id === selected.taskId) : undefined;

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
    updateParams({ session: sessionId, sync: null, new: null, task: null });
  };

  return (
    <div className="page page--sessions">
      <div className="sessions-layout sessions-layout--single">
        <section className="session-center-panel" aria-label="会话内容">
          {isNewTask ? (
            <NewSessionCenter key={workspaceCwd ?? 'recent'} workspaceCwd={workspaceCwd} />
          ) : selected ? (
            <SessionCenter
              key={selected.id}
              session={selected}
              agent={selectedAgent}
              task={selectedTask}
              onRemoved={() => updateParams({ session: null, task: null })}
            />
          ) : (
            <div className="session-center session-center-empty">
              <EmptyState
                icon={<Bot size={22} aria-hidden="true" />}
                title="还没有会话"
                description="从左侧工作区或最近任务的 ＋ 按钮开始一次对话。"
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
