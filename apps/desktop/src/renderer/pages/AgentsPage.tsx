import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { ExternalAgentDto } from '@cotask/core';
import { useNavigate, useSearchParams } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { ModalContent } from '../components/ModalContent';
import {
  CircleAlert,
  CircleCheck,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Info,
  KeySquare,
  LogIn,
  MessagesSquare,
  Plug,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  TriangleAlert,
  X
} from 'lucide-react';
import { Avatar, Badge, Button, EmptyState, Segmented, Switch } from '@cotask/ui';
import type { Agent, CapabilityKey, PermissionMode } from '../fixtures/types';
import { PERMISSION_MODE_OPTIONS } from '../fixtures/data';
import { formatCurrencySums, formatPercent } from '../lib/format';
import { summarizeAgentWeek } from '../lib/stats';
import { usePrototypeStore } from '../store';
import { HealthBadge, PageHeader } from '../components/common';
import { AgentLogo } from '../components/AgentLogo';

const CAPABILITY_KEYS: CapabilityKey[] = ['sessionList', 'loadSession', 'resume', 'usageUpdate', 'tokenUsageDraft'];

const CAPABILITY_META: Record<CapabilityKey, { label: string; title: string }> = {
  sessionList: { label: '会话列表', title: 'session/list：可列出厂商 Agent 本地会话，由你多选导入' },
  loadSession: { label: '历史回放', title: 'session/load：导入时回放历史消息，生成只读副本' },
  resume: { label: '无回放续聊', title: 'session/resume：不导入历史，仅恢复会话上下文继续对话' },
  usageUpdate: { label: '用量上报', title: 'usage_update：上下文快照 / Token 草稿 / 上报费用' },
  tokenUsageDraft: { label: 'Token 草稿', title: 'token_usage_draft：Turn 级 Token 明细' }
};

const AUDIT_RESULT_META = {
  auto_allowed: { label: '自动放行', tone: 'green' as const },
  draft_pending: { label: '待确认草稿', tone: 'amber' as const },
  confirmed: { label: '已确认创建', tone: 'accent' as const },
  rejected: { label: '已拒绝', tone: 'neutral' as const },
  undone: { label: '已撤销', tone: 'neutral' as const },
  denied: { label: '已拒绝', tone: 'red' as const },
  error: { label: '执行失败', tone: 'red' as const }
};

const AUDIT_TOOL_LABEL: Record<string, string> = {
  task_create: '创建任务',
  task_update: '更新任务',
  task_list: '查询任务',
  todo_add: '添加待办',
  inbox_list: '读取收件箱',
  inbox_link_task: '关联任务'
};

function weekLine(agent: Agent, summary: ReturnType<typeof summarizeAgentWeek>): string {
  if (agent.usageReporting === 'none') {
    return '近 7 日：未上报任何用量（不估算，也不按 0 计）';
  }
  if (agent.usageReporting === 'metadata_only') {
    return `近 7 日：${summary.turns} 回合 · 仅元数据（Token 与费用未上报）`;
  }
  const parts = [`近 7 日：${summary.turns} 回合`, `上下文快照 ${formatPercent(summary.contextCoverage)}`];
  if (summary.hasTokens) {
    parts.push(`Token 明细覆盖 ${formatPercent(summary.tokenCoverage)}`);
  } else {
    parts.push('Token 未上报');
  }
  if (summary.reportedCosts.length > 0) {
    parts.push(`上报费用 ${formatCurrencySums(summary.reportedCosts)}`);
  }
  return parts.join(' · ');
}

function AddAgentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const store = usePrototypeStore();
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const reset = () => {
    setName('');
    setCommand('');
    setError('');
    setSaving(false);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!command.trim()) {
      setError('请填写 ACP 启动命令');
      return;
    }
    setSaving(true);
    const agentId = await store.addCustomAgent(name, command);
    setSaving(false);
    if (!agentId) {
      return;
    }
    reset();
    onOpenChange(false);
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          reset();
        }
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="ui-overlay" />
        <ModalContent className="ui-modal" data-testid="add-agent-dialog">
          <form onSubmit={handleSubmit}>
            <div className="ui-modal__header">
              <div>
                <div className="ui-modal__eyebrow">自定义接入</div>
                <Dialog.Title className="ui-modal__title">添加自定义 ACP 命令</Dialog.Title>
                <Dialog.Description className="ui-modal__desc">
                  保存后先进行 ACP v1 握手：能力按握手结果协商，未声明能力不会显示为可用；默认权限模式为「询问」，主动建任务默认关闭。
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
                <span className="field__label">显示名称</span>
                <input
                  className="ui-input"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="例如：文档校对助手"
                  aria-label="智能体名称"
                  autoFocus
                />
              </label>
              <label className="field">
                <span className="field__label">
                  启动命令 <span className="field__required">必填</span>
                </span>
                <input
                  className="ui-input ui-mono"
                  value={command}
                  onChange={(event) => {
                    setCommand(event.target.value);
                    setError('');
                  }}
                  placeholder="例如：my-agent --acp --stdio"
                  aria-label="启动命令"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'add-agent-error' : undefined}
                />
                {error ? (
                  <span className="field__error" id="add-agent-error" role="alert">
                    {error}
                  </span>
                ) : null}
                <span className="hint">命令在当前用户的本地环境中运行；子进程不视为 OS 沙箱，权限模式仅约束经客户端代理的操作。</span>
              </label>
            </div>
            <div className="ui-modal__footer">
              <span className="hint">添加后不会自动登录，需先「测试连接」。</span>
              <div className="modal-actions">
                <Dialog.Close asChild>
                  <Button variant="ghost">取消</Button>
                </Dialog.Close>
                <Button type="submit" variant="primary" disabled={saving}>
                  {saving ? '正在添加…' : '添加智能体'}
                </Button>
              </div>
            </div>
          </form>
        </ModalContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function AuditDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const audits = usePrototypeStore((state) => state.audits);
  const agents = usePrototypeStore((state) => state.agents);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="ui-overlay" />
        <ModalContent className="ui-modal ui-modal--wide" data-testid="audit-dialog">
          <div className="ui-modal__header">
            <div>
              <div className="ui-modal__eyebrow">智能体 · 主动建任务</div>
              <Dialog.Title className="ui-modal__title">审计记录</Dialog.Title>
              <Dialog.Description className="ui-modal__desc">
                所有 MCP 工具调用（创建/更新/查询任务、添加待办、读取收件箱、关联任务）都会写入本地审计记录；此处展示最近几条。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
                <X size={16} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>
          <div className="ui-modal__body">
            <ul className="audit-list">
              {audits.map((audit) => {
                const agent = agents.find((item) => item.id === audit.agentId);
                const resultMeta = AUDIT_RESULT_META[audit.result];
                return (
                  <li key={audit.id} className="audit-row">
                    <Avatar glyph={agent?.glyph ?? '审'} tone={agent?.tone ?? 'slate'} size="sm" />
                    <div className="audit-row__main">
                      <div className="audit-row__title">
                        {agent?.name ?? audit.agentId}
                        <span className="audit-row__tool ui-mono" title={audit.tool}>
                          {AUDIT_TOOL_LABEL[audit.tool] ?? audit.tool} · {audit.tool}
                        </span>
                      </div>
                      <div className="audit-row__params">{audit.paramsSummary}</div>
                      <div className="audit-row__meta">
                        {audit.atLabel}
                        {audit.sessionId ? ` · 会话 ${audit.sessionId}` : ''}
                      </div>
                    </div>
                    <Badge tone={resultMeta.tone}>{resultMeta.label}</Badge>
                  </li>
                );
              })}
            </ul>
            <div className="callout callout--info">
              <Info size={15} aria-hidden="true" className="callout__icon" />
              <div className="callout__body">
                <div className="callout__text">
                  主动建任务默认关闭、按设备本地生效。未开启时请求只生成待确认草稿；开启后自动放行，但每次调用都会写审计记录，并受每日上限（默认 50 条）约束。
                </div>
              </div>
            </div>
          </div>
          <div className="ui-modal__footer">
            <span className="hint">审计记录仅存本机，随任务与会话保留。</span>
            <Dialog.Close asChild>
              <Button variant="secondary">关闭</Button>
            </Dialog.Close>
          </div>
        </ModalContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function AgentsTab() {
  const store = usePrototypeStore();
  const navigate = useNavigate();
  const [addOpen, setAddOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [startingAgentId, setStartingAgentId] = useState<string | null>(null);

  const healthCounts = useMemo(() => {
    let connected = 0;
    let auth = 0;
    let stopped = 0;
    let starting = 0;
    let error = 0;
    let unknown = 0;
    for (const agent of store.agents) {
      if (agent.health === 'connected') {
        connected += 1;
      } else if (agent.health === 'auth_required') {
        auth += 1;
      } else if (agent.health === 'stopped') {
        stopped += 1;
      } else if (agent.health === 'starting') {
        starting += 1;
      } else if (agent.health === 'error') {
        error += 1;
      } else {
        unknown += 1;
      }
    }
    return { connected, auth, stopped, starting, error, unknown };
  }, [store.agents]);

  const proactiveOn = store.agents.filter((agent) => agent.canCreateTasks).length;

  const handleNewSession = async (agent: Agent) => {
    if (startingAgentId) {
      return;
    }
    setStartingAgentId(agent.id);
    const sessionId = await store.startSession(agent.id);
    setStartingAgentId(null);
    if (sessionId) {
      navigate(`/sessions?session=${sessionId}`);
    }
  };

  return (
    <>
      <div className="agent-summary">
        <span className="agent-summary__item">
          <strong>已配置 {store.agents.length} 个智能体</strong>
        </span>
        <span className="agent-summary__item">
          <span className="dot dot--green" aria-hidden="true" />
          已连接 {healthCounts.connected}
        </span>
        {healthCounts.auth > 0 ? (
          <span className="agent-summary__item">
            <span className="dot dot--amber" aria-hidden="true" />
            需认证 {healthCounts.auth}
          </span>
        ) : null}
        {healthCounts.stopped > 0 ? (
          <span className="agent-summary__item">
            <span className="dot dot--neutral" aria-hidden="true" />
            未启动 {healthCounts.stopped}
          </span>
        ) : null}
        {healthCounts.starting > 0 ? (
          <span className="agent-summary__item">
            <span className="dot dot--blue" aria-hidden="true" />
            连接中 {healthCounts.starting}
          </span>
        ) : null}
        {healthCounts.error > 0 ? (
          <span className="agent-summary__item">
            <span className="dot dot--red" aria-hidden="true" />
            连接异常 {healthCounts.error}
          </span>
        ) : null}
        {healthCounts.unknown > 0 ? (
          <span className="agent-summary__item">
            <span className="dot dot--neutral" aria-hidden="true" />
            待检测 {healthCounts.unknown}
          </span>
        ) : null}
        <span className="agent-summary__item">允许主动建任务 {proactiveOn} 个</span>
        <span className="agent-summary__hint">
          <Info size={13} aria-hidden="true" />
          能力徽章只展示握手声明支持的能力；不支持的能力不渲染，也不会调用。
        </span>
      </div>

      {store.agents.length === 0 ? (
        <section className="panel" aria-label="尚无智能体">
          <EmptyState
            icon={<Server size={20} aria-hidden="true" />}
            title="还没有配置智能体"
            description="添加自定义 ACP 命令或启用内置模板后，可在这里管理连接、权限与主动建任务；能力以握手结果为准。"
            action={
              <Button variant="primary" onClick={() => setAddOpen(true)}>
                <Plus size={15} aria-hidden="true" />
                添加智能体
              </Button>
            }
          />
        </section>
      ) : null}

      <div className="agent-grid">
        {store.agents.map((agent) => {
          const modeMeta = PERMISSION_MODE_OPTIONS.find((option) => option.value === agent.permissionMode);
          const missing = CAPABILITY_KEYS.filter((key) => !agent.capabilities.includes(key));
          const week = summarizeAgentWeek(store.usageRecords, agent.id);
          return (
            <article key={agent.id} className="agent-card" data-testid={`agent-card-${agent.id}`} data-health={agent.health}>
              <header className="agent-card__head">
                <AgentLogo
                  agent={agent}
                  size="lg"
                  fallback={<Avatar glyph={agent.glyph} tone={agent.tone} size="lg" />}
                />
                <div className="agent-card__identity">
                  <div className="agent-card__name-row">
                    <h2 className="agent-card__name">{agent.name}</h2>
                    <Badge tone={agent.kind === 'builtin' ? 'accent' : 'outline'}>
                      {agent.kind === 'builtin' ? '内置模板' : '自定义命令'}
                    </Badge>
                    <HealthBadge health={agent.health} />
                  </div>
                  <div className="agent-card__command ui-mono" title={agent.command}>
                    {agent.command}
                  </div>
                </div>
              </header>

              <p className="agent-card__desc">{agent.description}</p>

              <div className="agent-card__caps">
                <div className="agent-card__caps-title">已声明能力</div>
                <div className="cap-row">
                  {agent.capabilities.length === 0 ? (
                    <span className="hint">尚未协商能力（首次连接时握手）</span>
                  ) : (
                    agent.capabilities.map((key) => (
                      <span key={key} className="cap-badge" title={CAPABILITY_META[key].title}>
                        <CircleCheck size={12} aria-hidden="true" />
                        {CAPABILITY_META[key].label}
                      </span>
                    ))
                  )}
                </div>
                {missing.length > 0 ? (
                  <div className="agent-card__missing">
                    未声明：{missing.map((key) => CAPABILITY_META[key].label).join(' / ')}（不显示为可用）
                  </div>
                ) : null}
              </div>

              <div className="agent-card__week">
                <span className="agent-card__week-label">用量</span>
                <span>{weekLine(agent, week)}</span>
              </div>

              <div className="agent-card__setting">
                <label className="agent-card__setting-row" htmlFor={`perm-${agent.id}`}>
                  <span className="agent-card__setting-title">权限模式</span>
                  <select
                    id={`perm-${agent.id}`}
                    className="ui-select ui-select--sm"
                    value={agent.permissionMode}
                    onChange={(event) => void store.setAgentPermission(agent.id, event.target.value as PermissionMode)}
                    aria-label={`权限模式：${agent.name}`}
                  >
                    {PERMISSION_MODE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label} · {option.short}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="agent-card__mode-desc">
                  {modeMeta?.description ?? ''}
                  {agent.permissionMode === 'full_access' ? (
                    <span className="warn-inline">
                      <TriangleAlert size={13} aria-hidden="true" />
                      全部放行会跳过写入与终端确认，仅用于受信任项目。
                    </span>
                  ) : null}
                </p>
                <p className="hint">ACP 权限只约束经客户端代理的操作；Agent 子进程不是 OS 沙箱。</p>
              </div>

              <div className="agent-card__setting agent-card__setting--proactive">
                <div className="agent-card__setting-row">
                  <span className="agent-card__setting-title">
                    允许主动建任务
                    <Badge tone={agent.canCreateTasks ? 'amber' : 'neutral'}>
                      {agent.canCreateTasks ? '已开启 · 仅本设备' : '默认关闭'}
                    </Badge>
                  </span>
                  <Switch
                    checked={agent.canCreateTasks}
                    onChange={(next) => void store.setAgentCanCreateTasks(agent.id, next)}
                    label={`允许主动建任务：${agent.name}`}
                    tone={agent.canCreateTasks ? 'warning' : 'default'}
                  />
                </div>
                <p className="agent-card__mode-desc">
                  开启后仅自动放行 task_create / todo_add；每次调用写入审计记录；单 Agent 每日上限{' '}
                  {agent.proactiveDailyLimit} 条。未开启时请求会转为待确认草稿。
                </p>
                {agent.canCreateTasks ? (
                  <div className="warn-inline warn-inline--block">
                    <ShieldAlert size={13} aria-hidden="true" />
                    已开启：主动创建的任务带「智能体主动创建」来源标记，可撤销，并受每日上限约束。
                  </div>
                ) : null}
                <button type="button" className="link-btn agent-card__audit" onClick={() => setAuditOpen(true)}>
                  <FileText size={13} aria-hidden="true" />
                  查看审计记录
                </button>
              </div>

              <footer className="agent-card__foot">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={startingAgentId === agent.id}
                  onClick={() => void handleNewSession(agent)}
                >
                  <MessagesSquare size={14} aria-hidden="true" />
                  新建会话
                </Button>
                <Button variant="secondary" size="sm" onClick={() => navigate(`/sessions?sync=${agent.id}`)}>
                  <RefreshCw size={14} aria-hidden="true" />
                  同步厂商会话
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => store.testAgentConnection(agent.id)}
                  title="探测 ACP v1 握手与能力"
                >
                  <Plug size={14} aria-hidden="true" />
                  测试连接
                </Button>
              </footer>
            </article>
          );
        })}

        <button type="button" className="agent-add-card" onClick={() => setAddOpen(true)}>
          <span className="agent-add-card__icon" aria-hidden="true">
            <Plus size={20} />
          </span>
          <span className="agent-add-card__title">添加自定义 ACP 命令</span>
          <span className="agent-add-card__desc">
            按需启动本地 Agent 子进程；能力在握手后协商，未声明能力不渲染。
          </span>
        </button>
      </div>

      <p className="page-footnote">
        <ShieldAlert size={13} aria-hidden="true" /> 权限与主动建任务配置按设备本地保存；Agent 子进程与任务助手 API Key 由主进程管理，渲染进程不直接持有凭据。
      </p>

      <AddAgentDialog open={addOpen} onOpenChange={setAddOpen} />
      <AuditDialog open={auditOpen} onOpenChange={setAuditOpen} />
    </>
  );
}

function ModelsTab() {
  const store = usePrototypeStore();
  const navigate = useNavigate();
  const [baseUrl, setBaseUrl] = useState('https://api.example.com/v1');
  const [model, setModel] = useState('qwen-plus');
  const [tested, setTested] = useState(false);

  return (
    <div className="models-grid">
      <section className="panel" aria-label="模型服务配置">
        <div className="panel__head">
          <div className="panel__titles">
            <h2 className="panel__title">模型服务（OpenAI 兼容）</h2>
            <p className="panel__sub">仅用于任务助手（一句话生成草稿）与上下文摘要；不转售额度、不内置固定价格。</p>
          </div>
        </div>
        <div className="form-stack">
          <label className="field">
            <span className="field__label">服务名称</span>
            <input className="ui-input" value="通义千问（示例）" readOnly aria-label="模型服务名称" />
          </label>
          <div className="form-row">
            <label className="field">
              <span className="field__label">Base URL</span>
              <input
                className="ui-input ui-mono"
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                  setTested(false);
                }}
                aria-label="模型服务 Base URL"
              />
            </label>
            <label className="field">
              <span className="field__label">默认模型</span>
              <input
                className="ui-input ui-mono"
                value={model}
                onChange={(event) => {
                  setModel(event.target.value);
                  setTested(false);
                }}
                aria-label="默认模型"
              />
            </label>
          </div>
          <label className="field">
            <span className="field__label">
              API Key
              <span className="field__suffix">
                <KeySquare size={12} aria-hidden="true" />
                系统安全存储加密
              </span>
            </span>
            <input
              className="ui-input ui-mono"
              value="sk-••••••••••••3f2a"
              readOnly
              aria-label="API Key（已脱敏）"
            />
            <span className="hint">密钥由主进程经 safeStorage 加密保存，永不下发到渲染进程；日志自动脱敏。</span>
          </label>
          <div className="model-actions">
            <Button
              variant="primary"
              onClick={() => {
                setTested(true);
                store.pushToast('模型服务连接正常（延迟 412 毫秒，原型演示）', 'success');
              }}
            >
              <Plug size={15} aria-hidden="true" />
              测试连接
            </Button>
            {tested ? (
              <span className="model-status">
                <CircleCheck size={14} aria-hidden="true" />
                已连通 · {model}
              </span>
            ) : (
              <span className="hint">未测试。测试连接会发起一次最小补全请求，不发送任何本地数据。</span>
            )}
          </div>
        </div>
      </section>

      <div className="models-side">
        <section className="panel" aria-label="数据流向">
          <div className="panel__head">
            <div className="panel__titles">
              <h2 className="panel__title">数据流向与降级</h2>
            </div>
          </div>
          <ul className="spec-list">
            <li>任务助手只请求你配置的服务端点，不经过 CoTask 中转。</li>
            <li>发送内容限于：原文、当前时间与时区、项目列表与智能体列表摘要。</li>
            <li>超时 4 秒或请求失败时，自动降级为本地规则草稿，不阻塞创建任务。</li>
            <li>模型单价表由你手动维护；未配置单价时估算费用显示「未配置单价」。</li>
            <li>本原型不发起真实网络请求；这里是配置与状态示意。</li>
          </ul>
        </section>

        <section className="panel" aria-label="相关入口">
          <div className="panel__head">
            <div className="panel__titles">
              <h2 className="panel__title">相关入口</h2>
              <p className="panel__sub">设置页展示只读概况与入口；以下能力位于各自归属页面。</p>
            </div>
          </div>
          <div className="link-cards">
            <button type="button" className="link-card" onClick={() => navigate('/overview?view=stats')}>
              <span className="link-card__icon" aria-hidden="true">
                <Server size={16} />
              </span>
              <span className="link-card__text">
                <span className="link-card__title">模型单价表与清空统计</span>
                <span className="link-card__desc">总览 → 统计</span>
              </span>
            </button>
            <button type="button" className="link-card" onClick={() => navigate('/inbox')}>
              <span className="link-card__icon" aria-hidden="true">
                <CircleAlert size={16} />
              </span>
              <span className="link-card__text">
                <span className="link-card__title">数据源配置与同步</span>
                <span className="link-card__desc">收件箱 → 数据源管理</span>
              </span>
            </button>
            <button type="button" className="link-card" onClick={() => navigate('/settings')}>
              <span className="link-card__icon" aria-hidden="true">
                <CircleCheck size={16} />
              </span>
              <span className="link-card__text">
                <span className="link-card__title">主题与配色</span>
                <span className="link-card__desc">设置 → 外观</span>
              </span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}


const EXTERNAL_STATUS_META: Record<
  ExternalAgentDto['status'],
  { label: string; tone: 'green' | 'amber' | 'red' | 'neutral' | 'accent' }
> = {
  not_installed: { label: '未安装', tone: 'neutral' },
  installed: { label: '已安装 · 登录状态未知', tone: 'amber' },
  needs_login: { label: '已安装 · 未登录', tone: 'amber' },
  ready: { label: '已安装 · 已登录', tone: 'green' },
  unsupported: { label: '启动器不受支持', tone: 'red' }
};

const EXTERNAL_CHANNEL_LABEL: Record<ExternalAgentDto['installChannel'], string> = {
  native: '原生安装',
  npm: 'npm 全局',
  manual: '手动指定',
  unknown: '未知'
};

function formatExternalTime(value: string | null): string {
  if (!value) return '尚未检查';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function ExternalAgentsTab() {
  const [agents, setAgents] = useState<ExternalAgentDto[]>([]);
  const [pathDrafts, setPathDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const api = window.api?.externalAgents;

  useEffect(() => {
    let active = true;
    if (!api) {
      setError('外部智能体检测仅在桌面应用中可用');
      return;
    }
    void (async () => {
      try {
        setBusy('load');
        const loaded = await api.list();
        if (!active) return;
        setAgents(loaded.agents);
        setPathDrafts(
          Object.fromEntries(loaded.agents.map((agent) => [agent.providerId, agent.configuredPath ?? '']))
        );
        if (loaded.agents.length > 0) {
          setBusy('detect');
          const results = await Promise.all(
            loaded.agents.map((agent) => api.detect({ providerId: agent.providerId }))
          );
          if (!active) return;
          setAgents(results.map((result) => result.agent));
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : '检测外部智能体失败');
      } finally {
        if (active) setBusy(null);
      }
    })();
    return () => {
      active = false;
    };
  }, [api]);

  const replaceAgent = (agent: ExternalAgentDto) => {
    setAgents((prev) => prev.map((item) => (item.providerId === agent.providerId ? agent : item)));
  };

  const runAction = async (
    providerId: string,
    label: string,
    action: () => Promise<{ agent: ExternalAgentDto }>
  ) => {
    if (busy) return;
    setBusy(label);
    setError(null);
    try {
      const result = await action();
      replaceAgent(result.agent);
      if (label === 'path' || label === 'reset') {
        setPathDrafts((prev) => ({ ...prev, [providerId]: result.agent.configuredPath ?? '' }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(null);
    }
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((current) => (current === key ? null : current)), 1500);
    } catch {
      setError('复制失败，请手动选择命令文本');
    }
  };

  if (!api) {
    return (
      <section className="panel" aria-label="外部智能体">
        <EmptyState
          icon={<Plug size={20} aria-hidden="true" />}
          title="仅在桌面应用中可用"
          description="外部智能体检测需要访问本机 CLI 与系统进程。"
        />
      </section>
    );
  }

  const installedCount = agents.filter((agent) => agent.status !== 'not_installed').length;
  const enabledCount = agents.filter((agent) => agent.enabled && agent.status !== 'not_installed').length;

  return (
    <div data-testid="external-agents-panel">
      <div className="agent-summary">
        <span className="agent-summary__item">
          <strong>外部智能体 {agents.length} 个</strong>
        </span>
        <span className="agent-summary__item">
          <span className="dot dot--green" aria-hidden="true" />
          已安装 {installedCount}
        </span>
        <span className="agent-summary__item">已启用 {enabledCount}</span>
        <span className="agent-summary__hint">
          <Info size={13} aria-hidden="true" />
          仅检测与提示更新，不会自动安装或升级 CLI，也不会读取 ~/.qoder-cn/.auth 目录。
        </span>
      </div>

      {error ? (
        <div className="banner banner--error" role="alert">
          <CircleAlert size={18} aria-hidden="true" className="banner__icon" />
          <div className="banner__body">
            <div className="banner__title">外部智能体操作失败</div>
            <div className="banner__text">{error}</div>
          </div>
        </div>
      ) : null}

      {agents.map((agent) => {
        const statusMeta = EXTERNAL_STATUS_META[agent.status];
        const notInstalled = agent.status === 'not_installed' || agent.status === 'unsupported';
        const updateLabel =
          agent.updateStatus === 'update_available'
            ? `发现新版本 ${agent.latestVersion ?? ''}`
            : agent.updateStatus === 'up_to_date'
              ? '已是最新版本'
              : agent.updateStatus === 'check_failed'
                ? agent.updateMessage ?? '检查更新失败'
                : '尚未检查更新';
        const verifyLabel =
          agent.acpReady === true
            ? `ACP 握手成功 · ${formatExternalTime(agent.lastVerifiedAt)}`
            : agent.acpReady === false
              ? `ACP 握手失败 · ${formatExternalTime(agent.lastVerifiedAt)}`
              : '尚未验证 ACP';
        const instructions = [
          { key: 'windows', label: 'Windows（PowerShell）', command: agent.installInstructions.windowsCommand },
          { key: 'unix', label: 'macOS / Linux', command: agent.installInstructions.macosLinuxCommand },
          { key: 'npm', label: 'npm 通用方式', command: agent.installInstructions.npmCommand }
        ];
        return (
          <section
            key={agent.providerId}
            className="panel"
            aria-label={`外部智能体 ${agent.name}`}
            data-testid={`external-agent-card-${agent.providerId}`}
            style={{ marginTop: '16px' }}
          >
            <div className="panel__head">
              <div className="panel__titles">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <AgentLogo
                    providerId={agent.providerId}
                    name={agent.name}
                    size="md"
                    testId={`external-agent-logo-${agent.providerId}`}
                  />
                  <h2 className="panel__title">{agent.name}</h2>
                  <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                  {agent.version ? <Badge tone="outline">v{agent.version}</Badge> : null}
                  <Badge tone="outline">{EXTERNAL_CHANNEL_LABEL[agent.installChannel]}</Badge>
                </div>
                <p className="panel__sub">{agent.description}</p>
              </div>
              <div className="source-config__actions">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction(agent.providerId, 'detect', () =>
                      api.detect({ providerId: agent.providerId })
                    )
                  }
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  {busy === 'detect' ? '检测中…' : '重新检测'}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy !== null || notInstalled}
                  onClick={() =>
                    void runAction(agent.providerId, 'update', () =>
                      api.checkUpdates({ providerId: agent.providerId })
                    )
                  }
                >
                  <Download size={14} aria-hidden="true" />
                  {busy === 'update' ? '检查中…' : '检查更新'}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy !== null || notInstalled}
                  onClick={() =>
                    void runAction(agent.providerId, 'verify', () =>
                      api.verify({ providerId: agent.providerId })
                    )
                  }
                >
                  <ShieldAlert size={14} aria-hidden="true" />
                  {busy === 'verify' ? '握手验证中…' : '验证 ACP'}
                </Button>
                <div className="field field--checkbox" style={{ margin: 0 }}>
                  <Switch
                    checked={agent.enabled}
                    disabled={busy !== null}
                    label={`启用 ${agent.name}`}
                    onChange={(checked) => {
                      if (busy !== null) return;
                      void runAction(agent.providerId, 'enabled', () =>
                        api.setEnabled({ providerId: agent.providerId, enabled: checked })
                      );
                    }}
                  />
                  <span>{agent.enabled ? '已启用' : '已停用'}</span>
                </div>
              </div>
            </div>

            <div className="form-stack">
              <div className="agent-summary" style={{ margin: 0 }}>
                <span className="agent-summary__item">
                  <span className={`dot dot--${agent.status === 'ready' ? 'green' : agent.status === 'needs_login' ? 'amber' : notInstalled ? 'neutral' : 'blue'}`} aria-hidden="true" />
                  {agent.loggedIn === true
                    ? '登录状态：已登录（不展示账号信息）'
                    : agent.loggedIn === false
                      ? '登录状态：未登录，请在终端运行 qodercn login'
                      : '登录状态：未知'}
                </span>
                {agent.loggedIn === false ? (
                  <span className="agent-summary__item">
                    <LogIn size={13} aria-hidden="true" />
                    在终端执行 qodercn login
                  </span>
                ) : null}
                <span className="agent-summary__item">更新状态：{updateLabel}</span>
                <span className="agent-summary__item">上次检查：{formatExternalTime(agent.updateCheckedAt)}</span>
                <span className="agent-summary__item">{verifyLabel}</span>
              </div>

              <div className="field">
                <span className="field__label">检测结果</span>
                <div className="ui-mono hint">
                  {agent.executablePath ? `CLI 路径：${agent.executablePath}` : '未检测到 CLI'}
                </div>
                {agent.launchCommand ? (
                  <div className="ui-mono hint">
                    启动：{agent.launchCommand} {agent.launchArgs.join(' ')} --acp（成员会话启动时固定追加 --acp）
                  </div>
                ) : null}
                {agent.lastError ? (
                  <div className="warn-inline warn-inline--block" role="status">{agent.lastError}</div>
                ) : null}
              </div>

              <div className="field">
                <span className="field__label">手动指定 CLI 路径（优先于自动检测）</span>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <input
                    className="ui-input ui-mono"
                    style={{ flex: '1 1 320px' }}
                    value={pathDrafts[agent.providerId] ?? ''}
                    placeholder="留空使用自动检测（原生程序、受校验的 npm 脚本或包内 JS 入口）"
                    onChange={(event) =>
                      setPathDrafts((prev) => ({ ...prev, [agent.providerId]: event.target.value }))
                    }
                    aria-label={`${agent.name} 手动 CLI 路径`}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy !== null || (pathDrafts[agent.providerId] ?? '').trim() === ''}
                    onClick={() =>
                      void runAction(agent.providerId, 'path', () =>
                        api.setExecutablePath({
                          providerId: agent.providerId,
                          executablePath: (pathDrafts[agent.providerId] ?? '').trim()
                        })
                      )
                    }
                  >
                    保存路径
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null || !agent.configuredPath}
                    onClick={() =>
                      void runAction(agent.providerId, 'reset', () =>
                        api.resetExecutablePath({ providerId: agent.providerId })
                      )
                    }
                  >
                    恢复自动检测
                  </Button>
                </div>
                <span className="hint">
                  不通过 shell 执行；npm 启动脚本会校验真实路径与 package.json 包名，不读取 .auth 目录。
                </span>
              </div>

              {agent.updateMessage && agent.updateStatus === 'update_available' ? (
                <div className="banner banner--info" role="status">
                  <Download size={17} aria-hidden="true" className="banner__icon" />
                  <div className="banner__body">
                    <div className="banner__title">{agent.updateMessage}</div>
                    <div className="banner__text">
                      手动升级命令：<span className="ui-mono">{agent.updateCommand}</span>（CoTask 不会自动执行）
                    </div>
                  </div>
                </div>
              ) : null}

              <details open={notInstalled} data-testid={`external-agent-install-${agent.providerId}`}>
                <summary>安装说明与文档</summary>
                <div className="form-stack" style={{ marginTop: '10px' }}>
                  {notInstalled ? (
                    <p className="hint">未检测到 Qoder CN CLI。可手动安装后点击「重新检测」，CoTask 不会自动安装或升级。</p>
                  ) : null}
                  {instructions.map((item) => (
                    <div key={item.key} className="field">
                      <span className="field__label">{item.label}</span>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <code className="ui-mono" style={{ flex: '1 1 320px', overflowWrap: 'anywhere' }}>
                          {item.command}
                        </code>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void copyText(`${agent.providerId}-${item.key}`, item.command)}
                        >
                          {copied === `${agent.providerId}-${item.key}` ? (
                            <CircleCheck size={14} aria-hidden="true" />
                          ) : (
                            <Copy size={14} aria-hidden="true" />
                          )}
                          {copied === `${agent.providerId}-${item.key}` ? '已复制' : '复制'}
                        </Button>
                      </div>
                    </div>
                  ))}
                  <div className="source-config__actions">
                    <a href={agent.installInstructions.docsUrl} target="_blank" rel="noreferrer noopener" className="link-btn">
                      安装文档 <ExternalLink size={13} aria-hidden="true" />
                    </a>
                    <a href={agent.installInstructions.acpDocsUrl} target="_blank" rel="noreferrer noopener" className="link-btn">
                      ACP 文档 <ExternalLink size={13} aria-hidden="true" />
                    </a>
                    <span className="hint">手动升级：<span className="ui-mono">{agent.updateCommand}</span></span>
                  </div>
                </div>
              </details>
            </div>
          </section>
        );
      })}

      <p className="page-footnote">
        当前仅接入 Qoder CN 单个外部智能体；WorkBuddy / CodeBuddy 与自定义智能体生成不在本次范围。验证 ACP 会执行一次 initialize 握手，不发起对话、不修改任务。
      </p>
    </div>
  );
}

export function AgentsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const tab: 'agents' | 'models' | 'external' =
    rawTab === 'models' ? 'models' : rawTab === 'external' ? 'external' : 'agents';
  const setTab = (next: 'agents' | 'models' | 'external'): void => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'agents') {
      nextParams.delete('tab');
    } else {
      nextParams.set('tab', next);
    }
    setSearchParams(nextParams, { replace: true });
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow="智能体与模型配置"
        title="智能体"
        description="通过 ACP v1 接入本地 Agent：按需启动、能力按握手结果展示；权限模式与主动建任务按设备本地生效，所有 MCP 工具调用写入审计。"
        actions={
          <Segmented
            ariaLabel="配置类型"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'agents', label: '智能体' },
              { value: 'external', label: '外部智能体' },
              { value: 'models', label: '模型服务' }
            ]}
          />
        }
      />
      {tab === 'agents' ? <AgentsTab /> : tab === 'external' ? <ExternalAgentsTab /> : <ModelsTab />}
    </div>
  );
}
