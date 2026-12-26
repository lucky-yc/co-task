import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject
} from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Bot,
  ChartColumn,
  Check,
  Database,
  Inbox,
  Info,
  MessagesSquare,
  Monitor,
  Moon,
  Palette,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  SquareKanban,
  Sun,
  X
} from 'lucide-react';
import {
  ACCENTS,
  ACCENT_META,
  Avatar,
  Badge,
  Button,
  EmptyState,
  THEME_MODES,
  THEME_MODE_META,
  cn,
  useTheme,
  type Accent,
  type ResolvedTheme,
  type ThemeMode
} from '@cotask/ui';
import type { LlmStatus, SystemStatus } from '@cotask/core';
import { PERMISSION_MODE_LABEL, PROTOTYPE_VERSION_LABEL } from '../fixtures/data';
import type { Agent } from '../fixtures/types';
import { HealthBadge } from '../components/common';
import { usePrototypeStore } from '../store';

type SettingsGroup = '界面' | '智能体' | '工作区';
type SettingsSectionId = 'appearance' | 'agents' | 'models' | 'workspace';

interface SettingsSectionDef {
  id: SettingsSectionId;
  group: SettingsGroup;
  title: string;
  description: string;
  keywords: string;
  icon: typeof Sun;
}

const SETTINGS_GROUPS: ReadonlyArray<SettingsGroup> = ['界面', '智能体', '工作区'];

const SETTINGS_SECTIONS: ReadonlyArray<SettingsSectionDef> = [
  {
    id: 'appearance',
    group: '界面',
    title: '外观',
    description: '主题模式 · 配色 · 实时预览',
    keywords: '外观 界面 主题 模式 浅色 深色 跟随系统 配色 强调色 松绿 琥珀 墨蓝 绯红 紫檀 预览 对比 数据库 同步',
    icon: Palette
  },
  {
    id: 'agents',
    group: '智能体',
    title: '智能体',
    description: 'ACP 连接 · 权限模式 · 主动建任务',
    keywords: '智能体 Agent ACP 连接 权限 模式 主动建任务 审计 能力 认证 内置 自定义',
    icon: Bot
  },
  {
    id: 'models',
    group: '智能体',
    title: '模型服务',
    description: '任务助手 · 服务端点 · 超时',
    keywords: '模型 服务 OpenAI 任务助手 草稿 端点 服务商 超时 provider model endpoint API',
    icon: Sparkles
  },
  {
    id: 'workspace',
    group: '工作区',
    title: '工作区与数据',
    description: '本地存储 · 备份 · 数据概况',
    keywords: '工作区 数据 数据库 SQLite 备份 存储 本地 任务 会话 数据源 统计 版本 关于 同步',
    icon: Database
  }
];

const MODE_ICON: Record<ThemeMode, typeof Sun> = {
  light: Sun,
  dark: Moon,
  system: Monitor
};

type Tone = 'green' | 'amber' | 'red' | 'neutral';

interface DbStatusMeta {
  label: string;
  dotClass: string;
  tone: Tone;
  title: string;
}

function resolveDbStatus(systemStatus: SystemStatus | null, loading: boolean): DbStatusMeta {
  if (loading) {
    return {
      label: '数据库检测中',
      dotClass: 'dot--neutral',
      tone: 'neutral',
      title: '正在读取本机数据库状态'
    };
  }
  if (!systemStatus) {
    return {
      label: '本地预览',
      dotClass: 'dot--neutral',
      tone: 'neutral',
      title: '未检测到桌面桥接，当前显示演示数据'
    };
  }
  if (systemStatus.status === 'ready') {
    return {
      label: '数据库正常',
      dotClass: 'dot--green',
      tone: 'green',
      title: '本机 SQLite 数据库可读写'
    };
  }
  if (systemStatus.status === 'readonly') {
    return {
      label: '数据库只读',
      dotClass: 'dot--amber',
      tone: 'amber',
      title: systemStatus.message ?? '本机数据库处于只读模式'
    };
  }
  return {
    label: '数据库不可用',
    dotClass: 'dot--red',
    tone: 'red',
    title: systemStatus.message ?? '本机数据库暂时不可用'
  };
}

function handleRadiogroupKeyDown<T>(
  event: ReactKeyboardEvent<HTMLButtonElement>,
  values: readonly T[],
  onSelect: (value: T) => void
) {
  const key = event.key;
  if (
    key !== 'ArrowRight' &&
    key !== 'ArrowDown' &&
    key !== 'ArrowLeft' &&
    key !== 'ArrowUp' &&
    key !== 'Home' &&
    key !== 'End'
  ) {
    return;
  }
  const group = event.currentTarget.parentElement;
  if (!group) {
    return;
  }
  const radios = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
  const currentIndex = radios.indexOf(event.currentTarget);
  if (currentIndex < 0 || radios.length === 0) {
    return;
  }
  event.preventDefault();
  let nextIndex = currentIndex;
  if (key === 'ArrowRight' || key === 'ArrowDown') {
    nextIndex = (currentIndex + 1) % radios.length;
  } else if (key === 'ArrowLeft' || key === 'ArrowUp') {
    nextIndex = (currentIndex - 1 + radios.length) % radios.length;
  } else if (key === 'Home') {
    nextIndex = 0;
  } else if (key === 'End') {
    nextIndex = radios.length - 1;
  }
  const nextValue = values[nextIndex];
  radios[nextIndex]?.focus();
  if (nextValue !== undefined) {
    onSelect(nextValue);
  }
}

function ThemePreviewMock({ variant, accent }: { variant: ThemeMode; accent: Accent }) {
  if (variant === 'system') {
    return (
      <span className="settings-theme-preview settings-theme-preview--split" aria-hidden="true">
        <span className="settings-theme-preview__half" data-theme="light" data-accent={accent}>
          <span className="settings-theme-preview__bar settings-theme-preview__bar--accent" />
          <span className="settings-theme-preview__bar" />
          <span className="settings-theme-preview__bar settings-theme-preview__bar--short" />
        </span>
        <span className="settings-theme-preview__half" data-theme="dark" data-accent={accent}>
          <span className="settings-theme-preview__bar settings-theme-preview__bar--accent" />
          <span className="settings-theme-preview__bar" />
          <span className="settings-theme-preview__bar settings-theme-preview__bar--short" />
        </span>
      </span>
    );
  }
  return (
    <span className="settings-theme-preview" data-theme={variant} data-accent={accent} aria-hidden="true">
      <span className="settings-theme-preview__side" />
      <span className="settings-theme-preview__body">
        <span className="settings-theme-preview__bar settings-theme-preview__bar--accent" />
        <span className="settings-theme-preview__bar" />
        <span className="settings-theme-preview__bar settings-theme-preview__bar--short" />
      </span>
    </span>
  );
}

function PreviewPane({
  label,
  theme,
  accent,
  tone
}: {
  label: string;
  theme: ResolvedTheme;
  accent: Accent;
  tone?: 'compare';
}) {
  return (
    <div className="preview-col">
      <div className="preview-col__label">
        {label}
        {tone === 'compare' ? <span className="compare-tag">对比</span> : null}
      </div>
      <div className="preview-pane" data-theme={theme} data-accent={accent} data-testid={`preview-${accent}`}>
        <div className="preview-chat">
          <div className="preview-msg preview-msg--user">
            <span className="preview-bubble preview-bubble--user">帮我汇总本周进度并提交周报</span>
          </div>
          <div className="preview-msg preview-msg--agent">
            <Avatar glyph="周" tone="jade" size="sm" />
            <div className="preview-bubble preview-bubble--agent">
              <div className="preview-agent">周报助手 · 刚刚</div>
              <p className="preview-text">
                本周共完成 <strong>11 项</strong>任务，已按项目分组生成草稿：
              </p>
              <ul className="preview-list">
                <li>客户反馈渠道清单（已验收）</li>
                <li>归档 11 月周报（已验收）</li>
              </ul>
              <div className="preview-code ui-mono">weekly-report.md · 4 个项目 · 3 个风险项</div>
            </div>
          </div>
          <div className="preview-task">
            <div className="preview-task__top">
              <span className="preview-task__title">汇总本周进度并提交周报</span>
              <span className="preview-pill preview-pill--solid">待验收</span>
            </div>
            <div className="preview-task__meta">
              <span className="preview-pill preview-pill--soft">高优先级</span>
              <span className="preview-pill preview-pill--outline">周报自动化</span>
              <span className="preview-muted">今天 15:00</span>
            </div>
          </div>
          <div className="preview-input">
            <span className="preview-input__ph">继续输入消息…</span>
            <span className="preview-btn preview-btn--primary">发送</span>
            <span className="preview-btn">查看详情</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function AppearanceSection({
  systemStatus,
  statusLoading,
  onRetryStatus
}: {
  systemStatus: SystemStatus | null;
  statusLoading: boolean;
  onRetryStatus: () => void;
}) {
  const { mode, accent, resolvedTheme, setMode, setAccent, syncError } = useTheme();
  const [compareDefault, setCompareDefault] = useState(false);
  const compareAvailable = accent !== 'jade';
  const showCompare = compareAvailable && compareDefault;
  const accentMeta = ACCENT_META[accent];
  const modeMeta = THEME_MODE_META[mode];

  useEffect(() => {
    if (!compareAvailable) {
      setCompareDefault(false);
    }
  }, [compareAvailable]);

  return (
    <div className="settings-view" data-testid="settings-panel-appearance">
      <header className="settings-view__head">
        <div className="settings-view__titles">
          <h2 className="settings-view__title">外观</h2>
          <p className="settings-view__desc">
            主题模式、配色与实时预览；选择即应用，并由主进程保存到本机数据库。
          </p>
        </div>
        <span className="settings-view__meta">
          当前：{modeMeta.name} · {resolvedTheme === 'dark' ? '深色' : '浅色'} · {accentMeta.name}
        </span>
      </header>

      <div className="settings-appearance">
        <div className="settings-appearance__controls">
          <section className="settings-card" aria-labelledby="settings-theme-heading">
            <div className="settings-card__head">
              <div>
                <h3 id="settings-theme-heading">主题模式</h3>
                <p>实时应用到主窗口与待办窗；选择「跟随系统」时与系统外观保持一致。</p>
              </div>
              <span className="settings-card__value">当前：{resolvedTheme === 'dark' ? '深色' : '浅色'}界面</span>
            </div>
            <div className="settings-card__body">
              <div
                className="settings-choice-grid settings-choice-grid--themes"
                role="radiogroup"
                aria-label="主题模式"
              >
                {THEME_MODES.map((value) => {
                  const meta = THEME_MODE_META[value];
                  const Icon = MODE_ICON[value];
                  const selected = mode === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={selected ? 0 : -1}
                      className={cn('settings-choice settings-theme-card', selected && 'is-selected')}
                      data-testid={`theme-option-${value}`}
                      onClick={() => setMode(value)}
                      onKeyDown={(event) => handleRadiogroupKeyDown(event, THEME_MODES, setMode)}
                    >
                      <ThemePreviewMock variant={value} accent={accent} />
                      <span className="settings-theme-card__meta">
                        <span className="settings-theme-card__name-row">
                          <span className="settings-theme-card__name">
                            <Icon size={14} aria-hidden="true" />
                            {meta.name}
                          </span>
                          {selected ? (
                            <span className="settings-check" aria-hidden="true">
                              <Check size={12} strokeWidth={3} />
                            </span>
                          ) : null}
                        </span>
                        <span className="settings-theme-card__desc">{meta.description}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="settings-card" aria-labelledby="settings-accent-heading">
            <div className="settings-card__head">
              <div>
                <h3 id="settings-accent-heading">配色</h3>
                <p>五种低饱和主色，同屏切换即时生效；状态色保持固定语义，不随配色改变。</p>
              </div>
              <span className="settings-card__value">当前：{accentMeta.name}</span>
            </div>
            <div className="settings-card__body">
              <div className="settings-choice-grid settings-choice-grid--accents" role="radiogroup" aria-label="配色">
                {ACCENTS.map((id) => {
                  const meta = ACCENT_META[id];
                  const selected = accent === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={selected ? 0 : -1}
                      className={cn('settings-choice settings-accent-card', selected && 'is-selected')}
                      data-accent-preview={id}
                      data-testid={`accent-option-${id}`}
                      onClick={() => setAccent(id)}
                      onKeyDown={(event) => handleRadiogroupKeyDown(event, ACCENTS, setAccent)}
                    >
                      <span className="settings-accent-card__swatches" aria-hidden="true">
                        <span className="settings-accent-card__swatch" data-theme="light">
                          <span className="settings-accent-card__chip" />
                        </span>
                        <span className="settings-accent-card__swatch" data-theme="dark">
                          <span className="settings-accent-card__chip" />
                        </span>
                      </span>
                      <span className="settings-accent-card__name-row">
                        <span className="settings-accent-card__name">{meta.name}</span>
                        {selected ? (
                          <span className="settings-check" aria-hidden="true">
                            <Check size={12} strokeWidth={3} />
                          </span>
                        ) : null}
                      </span>
                      <span className="settings-accent-card__desc">{meta.description}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {statusLoading ? (
            <div className="settings-note" role="status" aria-busy="true" data-testid="system-db-loading">
              <Info size={15} aria-hidden="true" />
              <div>
                <div className="settings-note__title">正在检查数据库状态</div>
                <p>正在读取本机数据库状态…</p>
              </div>
            </div>
          ) : systemStatus && systemStatus.status !== 'ready' ? (
            <div className="settings-note settings-note--warning" role="status" data-testid="system-db-status">
              <AlertTriangle size={15} aria-hidden="true" />
              <div>
                <div className="settings-note__title">
                  {systemStatus.status === 'readonly' ? '数据库只读' : '数据库不可用'}
                </div>
                <p>
                  {systemStatus.message ?? '本机数据库暂时不可用'}；外观修改不会保存，并会回退为已保存的设置。
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                disabled={statusLoading}
                data-testid="system-db-retry"
                onClick={onRetryStatus}
              >
                重试
              </Button>
            </div>
          ) : null}

          {syncError ? (
            <div className="settings-note settings-note--error" role="alert" data-testid="appearance-sync-error">
              <AlertTriangle size={15} aria-hidden="true" />
              <div>
                <div className="settings-note__title">外观保存失败</div>
                <p>{syncError}</p>
              </div>
            </div>
          ) : null}

          <div className="settings-note">
            <Info size={15} aria-hidden="true" />
            <div>
              <div className="settings-note__title">保存与同步</div>
              <p>
                外观选择立即应用并由主进程写入本机数据库；重新启动后保留，主窗口与待办窗通过主进程广播保持同步。
                当前已应用：{modeMeta.name} · {resolvedTheme === 'dark' ? '深色' : '浅色'} · {accentMeta.name}。
              </p>
            </div>
          </div>
        </div>

        <aside className="settings-preview" aria-label="实时预览">
          <div className="settings-preview__head">
            <div className="settings-preview__titles">
              <h3 className="settings-preview__title">实时预览</h3>
              <p className="settings-preview__sub">
                {accentMeta.name} · {resolvedTheme === 'dark' ? '深色' : '浅色'}
              </p>
            </div>
            <Button
              variant={showCompare ? 'soft' : 'secondary'}
              size="sm"
              disabled={!compareAvailable}
              aria-pressed={showCompare}
              className="settings-preview__compare"
              data-testid="compare-default-toggle"
              title={compareAvailable ? undefined : '当前已是默认松绿'}
              onClick={() => setCompareDefault((prev) => !prev)}
            >
              <ArrowLeftRight size={13} aria-hidden="true" />
              对比默认松绿
            </Button>
          </div>
          <div className={cn('settings-preview__stack', showCompare && 'is-compare')}>
            <PreviewPane label={`当前 · ${accentMeta.name}`} theme={resolvedTheme} accent={accent} />
            {showCompare ? (
              <PreviewPane label="默认 · 松绿" theme={resolvedTheme} accent="jade" tone="compare" />
            ) : null}
          </div>
          <p className="settings-preview__foot">
            预览使用真实设计令牌：文字、按钮、卡片、状态徽标与代码块随主题和配色即时变化。
          </p>
        </aside>
      </div>
    </div>
  );
}

function AgentsSection({ agents, onOpenAgents }: { agents: Agent[]; onOpenAgents: () => void }) {
  const connected = agents.filter((agent) => agent.health === 'connected').length;
  const proactive = agents.filter((agent) => agent.canCreateTasks).length;

  return (
    <div className="settings-view" data-testid="settings-panel-agents">
      <header className="settings-view__head">
        <div className="settings-view__titles">
          <h2 className="settings-view__title">智能体</h2>
          <p className="settings-view__desc">
            查看已接入的 ACP 智能体及其权限概况。连接测试、权限模式与主动建任务开关仍在「智能体」页按设备配置。
          </p>
        </div>
      </header>

      <div className="settings-stat-grid settings-stat-grid--three">
        <div className="settings-stat" data-testid="settings-agent-total">
          <span className="settings-stat__label">
            <Bot size={14} aria-hidden="true" />
            已接入智能体
          </span>
          <strong className="settings-stat__value">{agents.length}</strong>
          <span className="settings-stat__hint">内置模板与自定义 ACP 命令</span>
        </div>
        <div className="settings-stat" data-testid="settings-agent-connected">
          <span className="settings-stat__label">
            <Server size={14} aria-hidden="true" />
            已连接
          </span>
          <strong className="settings-stat__value">{connected}</strong>
          <span className="settings-stat__hint">以最近一次 ACP 连接状态为准</span>
        </div>
        <div className="settings-stat" data-testid="settings-agent-proactive">
          <span className="settings-stat__label">
            <Sparkles size={14} aria-hidden="true" />
            允许主动建任务
          </span>
          <strong className="settings-stat__value">{proactive}</strong>
          <span className="settings-stat__hint">其余智能体默认关闭，仅生成待确认草稿</span>
        </div>
      </div>

      <section className="settings-card" aria-labelledby="settings-agents-heading">
        <div className="settings-card__head">
          <div>
            <h3 id="settings-agents-heading">ACP 连接与权限</h3>
            <p>权限模式按智能体、按设备本地生效；未声明的能力不会显示为可用。</p>
          </div>
          <Button variant="secondary" size="sm" onClick={onOpenAgents} data-testid="settings-open-agents">
            管理智能体
            <ArrowUpRight size={14} aria-hidden="true" />
          </Button>
        </div>
        {agents.length === 0 ? (
          <EmptyState
            icon={<Bot size={20} aria-hidden="true" />}
            title="还没有接入智能体"
            description="在「智能体」页添加自定义 ACP 命令或启用内置模板后，这里会显示连接与权限概况。"
            action={
              <Button variant="primary" size="sm" onClick={onOpenAgents}>
                前往智能体页
              </Button>
            }
          />
        ) : (
          <ul className="settings-agent-list">
            {agents.map((agent) => (
              <li key={agent.id} className="settings-agent-row" data-testid={`settings-agent-${agent.id}`}>
                <Avatar glyph={agent.glyph} tone={agent.tone} size="md" />
                <div className="settings-agent-row__main">
                  <div className="settings-agent-row__title">
                    <span className="settings-agent-row__name">{agent.name}</span>
                    <Badge tone={agent.kind === 'builtin' ? 'accent' : 'outline'}>
                      {agent.kind === 'builtin' ? '内置模板' : '自定义命令'}
                    </Badge>
                  </div>
                  <div className="settings-agent-row__meta">
                    <span>权限模式：{PERMISSION_MODE_LABEL[agent.permissionMode]}</span>
                    <span>
                      主动建任务：
                      {agent.canCreateTasks ? `开启 · 每日上限 ${agent.proactiveDailyLimit} 条` : '关闭'}
                    </span>
                  </div>
                </div>
                <HealthBadge health={agent.health} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="settings-note">
        <ShieldCheck size={15} aria-hidden="true" />
        <div>
          <div className="settings-note__title">权限与审计</div>
          <p>
            「全部放行」会跳过写入与终端确认，仅用于受信任项目；ACP 权限只约束经客户端代理的操作，Agent
            子进程不是 OS 沙箱。所有 MCP 工具调用都会写入审计记录。
          </p>
        </div>
      </div>
    </div>
  );
}

type ModelLoadState = 'loading' | 'ready' | 'error' | 'unavailable';

function formatTimeout(timeoutMs: number): string {
  const seconds = timeoutMs / 1000;
  return Number.isInteger(seconds) ? `${seconds} 秒` : `${seconds.toFixed(1)} 秒`;
}

function ModelsSection({ onOpenModels }: { onOpenModels: () => void }) {
  const [status, setStatus] = useState<LlmStatus | null>(null);
  const [loadState, setLoadState] = useState<ModelLoadState>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const bridge = typeof window !== 'undefined' ? window.api?.llm : undefined;
    if (!bridge) {
      setStatus(null);
      setLoadState('unavailable');
      return undefined;
    }
    setLoadState('loading');
    void bridge
      .getStatus()
      .then((next) => {
        if (active) {
          setStatus(next);
          setLoadState('ready');
        }
      })
      .catch(() => {
        if (active) {
          setStatus(null);
          setLoadState('error');
        }
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  const readyStatus = loadState === 'ready' ? status : null;
  let badgeTone: Tone = 'neutral';
  let badgeLabel = '读取中';
  let description = '正在读取主进程的模型配置状态…';
  if (readyStatus) {
    if (readyStatus.configured) {
      badgeTone = 'green';
      badgeLabel = '已配置';
      description = '主进程已读取到模型配置，任务助手会通过该服务端点生成任务草稿。';
    } else {
      badgeTone = 'neutral';
      badgeLabel = '未配置';
      description = '主进程未读取到模型配置，任务助手会降级为本地规则草稿，不发起网络请求。';
    }
  } else if (loadState === 'error') {
    badgeTone = 'red';
    badgeLabel = '读取失败';
    description = '读取模型配置状态失败，请重试。';
  } else if (loadState === 'unavailable') {
    badgeTone = 'neutral';
    badgeLabel = '不可用';
    description = '当前运行环境没有桌面桥接，无法读取模型配置；请在 CoTask 桌面端中查看。';
  }

  return (
    <div className="settings-view" data-testid="settings-panel-models">
      <header className="settings-view__head">
        <div className="settings-view__titles">
          <h2 className="settings-view__title">模型服务</h2>
          <p className="settings-view__desc">
            任务助手（一句话生成任务草稿）使用的 OpenAI 兼容模型服务。此处只读展示主进程检测结果，配置与密钥由主进程管理。
          </p>
        </div>
      </header>

      <div className="settings-model-grid">
        <section className="settings-card" aria-labelledby="settings-model-heading">
          <div className="settings-card__head">
            <div>
              <h3 id="settings-model-heading">任务助手模型</h3>
              <p>用于一句话建任务与上下文摘要；失败或超时会降级为本地规则草稿。</p>
            </div>
            <Badge tone={badgeTone} dot data-testid="settings-model-status">
              {badgeLabel}
            </Badge>
          </div>
          <dl className="settings-kv">
            <div>
              <dt>服务商</dt>
              <dd>{readyStatus?.provider ?? '—'}</dd>
            </div>
            <div>
              <dt>模型</dt>
              <dd className={readyStatus?.model ? 'ui-mono' : undefined}>{readyStatus?.model ?? '—'}</dd>
            </div>
            <div>
              <dt>端点主机</dt>
              <dd className={readyStatus?.endpointHost ? 'ui-mono' : undefined}>
                {readyStatus?.endpointHost ?? '—'}
              </dd>
            </div>
            <div>
              <dt>请求超时</dt>
              <dd>{readyStatus ? formatTimeout(readyStatus.timeoutMs) : '—'}</dd>
            </div>
          </dl>
          <div className="settings-card__foot">
            <span className="settings-model-status__desc" data-testid="settings-model-description">
              {description}
            </span>
            {loadState === 'error' ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setAttempt((count) => count + 1)}
                data-testid="settings-model-retry"
              >
                重试
              </Button>
            ) : null}
          </div>
          <div className="settings-card__actions">
            <Button variant="secondary" size="sm" onClick={onOpenModels} data-testid="settings-open-models">
              配置模型服务
              <ArrowUpRight size={14} aria-hidden="true" />
            </Button>
            <span className="hint">配置入口：智能体 → 模型服务；API Key 不会在此页展示。</span>
          </div>
        </section>

        <section className="settings-card" aria-labelledby="settings-model-boundary-heading">
          <div className="settings-card__head">
            <div>
              <h3 id="settings-model-boundary-heading">调用边界与降级</h3>
              <p>模型服务只影响任务助手草稿，不改变任务、会话与审计的本地优先策略。</p>
            </div>
          </div>
          <ul className="spec-list">
            <li>任务助手只请求你配置的服务端点，不经过 CoTask 中转。</li>
            <li>发送内容限于原文、时间与时区、项目与智能体列表摘要。</li>
            <li>请求失败或超时后降级为本地规则草稿，不阻塞创建任务。</li>
            <li>模型单价由你手动维护；统计只记录已观测或已上报的用量。</li>
          </ul>
        </section>
      </div>
    </div>
  );
}

function WorkspaceSection({
  activeTasks,
  sessionsCount,
  agentsCount,
  sourcesCount,
  systemStatus,
  statusLoading,
  onRetryStatus,
  onOpenStats,
  onOpenInbox,
  onOpenAgents
}: {
  activeTasks: number;
  sessionsCount: number;
  agentsCount: number;
  sourcesCount: number;
  systemStatus: SystemStatus | null;
  statusLoading: boolean;
  onRetryStatus: () => void;
  onOpenStats: () => void;
  onOpenInbox: () => void;
  onOpenAgents: () => void;
}) {
  const dbStatus = resolveDbStatus(systemStatus, statusLoading);

  return (
    <div className="settings-view" data-testid="settings-panel-workspace">
      <header className="settings-view__head">
        <div className="settings-view__titles">
          <h2 className="settings-view__title">工作区与数据</h2>
          <p className="settings-view__desc">
            当前工作区「个人工作区」的数据概况与本机存储状态。CoTask 默认本地优先，不提供云端同步。
          </p>
        </div>
      </header>

      <div className="settings-stat-grid">
        <div className="settings-stat" data-testid="settings-count-tasks">
          <span className="settings-stat__label">
            <SquareKanban size={14} aria-hidden="true" />
            未完成任务
          </span>
          <strong className="settings-stat__value">{activeTasks}</strong>
          <span className="settings-stat__hint">不含已完成与已取消</span>
        </div>
        <div className="settings-stat" data-testid="settings-count-sessions">
          <span className="settings-stat__label">
            <MessagesSquare size={14} aria-hidden="true" />
            会话
          </span>
          <strong className="settings-stat__value">{sessionsCount}</strong>
          <span className="settings-stat__hint">当前工作区会话记录</span>
        </div>
        <div className="settings-stat" data-testid="settings-count-agents">
          <span className="settings-stat__label">
            <Bot size={14} aria-hidden="true" />
            智能体
          </span>
          <strong className="settings-stat__value">{agentsCount}</strong>
          <span className="settings-stat__hint">内置模板与自定义命令</span>
        </div>
        <div className="settings-stat" data-testid="settings-count-sources">
          <span className="settings-stat__label">
            <Inbox size={14} aria-hidden="true" />
            数据源
          </span>
          <strong className="settings-stat__value">{sourcesCount}</strong>
          <span className="settings-stat__hint">收件箱接入配置</span>
        </div>
      </div>

      <div className="settings-workspace-grid">
        <section className="settings-card" aria-labelledby="settings-storage-heading">
          <div className="settings-card__head">
            <div>
              <h3 id="settings-storage-heading">本机存储</h3>
              <p>任务、会话、外观与审计等数据由主进程写入本机 SQLite 数据库。</p>
            </div>
            <Badge tone={dbStatus.tone} dot data-testid="settings-workspace-db-badge">
              {dbStatus.label}
            </Badge>
          </div>
          <dl className="settings-kv">
            <div>
              <dt>数据库状态</dt>
              <dd className="settings-inline-status">
                <span className={cn('dot', dbStatus.dotClass)} aria-hidden="true" />
                {dbStatus.label}
              </dd>
            </div>
            <div>
              <dt>存储引擎</dt>
              <dd>SQLite · WAL</dd>
            </div>
            <div>
              <dt>自动备份</dt>
              <dd>每日启动备份 · 备份目录最多保留 7 份</dd>
            </div>
            <div>
              <dt>数据位置</dt>
              <dd>本机应用数据目录</dd>
            </div>
            <div>
              <dt>云端同步</dt>
              <dd>未启用（仅本机）</dd>
            </div>
          </dl>
          {statusLoading ? (
            <div
              className="settings-note settings-note--inset"
              role="status"
              aria-busy="true"
              data-testid="workspace-db-loading"
            >
              <Info size={15} aria-hidden="true" />
              <div>
                <div className="settings-note__title">正在检查数据库状态</div>
                <p>正在读取本机数据库状态…</p>
              </div>
            </div>
          ) : systemStatus && systemStatus.status !== 'ready' ? (
            <div
              className="settings-note settings-note--warning settings-note--inset"
              role="status"
              data-testid="workspace-db-status"
            >
              <AlertTriangle size={15} aria-hidden="true" />
              <div>
                <div className="settings-note__title">
                  {systemStatus.status === 'readonly' ? '数据库只读' : '数据库不可用'}
                </div>
                <p>
                  {systemStatus.message ?? '本机数据库暂时不可用'}；任务、外观与审计修改不会写入数据库。
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                disabled={statusLoading}
                data-testid="workspace-db-retry"
                onClick={onRetryStatus}
              >
                重试
              </Button>
            </div>
          ) : !systemStatus ? (
            <div
              className="settings-note settings-note--inset"
              role="status"
              data-testid="workspace-db-status"
            >
              <Info size={15} aria-hidden="true" />
              <div>
                <div className="settings-note__title">本地预览</div>
                <p>未检测到桌面桥接，当前显示的是演示数据。</p>
              </div>
            </div>
          ) : null}
        </section>

        <div className="settings-workspace-side">
          <section className="settings-card" aria-labelledby="settings-links-heading">
            <div className="settings-card__head">
              <div>
                <h3 id="settings-links-heading">相关入口</h3>
                <p>模型单价、数据源同步与用量统计仍由各自页面管理，这里只提供跳转。</p>
              </div>
            </div>
            <div className="settings-card__links">
              <button
                type="button"
                className="link-card"
                onClick={onOpenStats}
                data-testid="settings-open-stats"
              >
                <span className="link-card__icon" aria-hidden="true">
                  <ChartColumn size={15} />
                </span>
                <span className="link-card__text">
                  <span className="link-card__title">使用统计与模型单价</span>
                  <span className="link-card__desc">总览 → 统计 · 导出与清空统计</span>
                </span>
                <ArrowUpRight size={14} aria-hidden="true" className="settings-link-arrow" />
              </button>
              <button
                type="button"
                className="link-card"
                onClick={onOpenInbox}
                data-testid="settings-open-inbox"
              >
                <span className="link-card__icon" aria-hidden="true">
                  <Inbox size={15} />
                </span>
                <span className="link-card__text">
                  <span className="link-card__title">收件箱与数据源</span>
                  <span className="link-card__desc">配置禅道 / 飞书 / GitHub Issues 同步</span>
                </span>
                <ArrowUpRight size={14} aria-hidden="true" className="settings-link-arrow" />
              </button>
              <button
                type="button"
                className="link-card"
                onClick={onOpenAgents}
                data-testid="settings-open-agents-from-workspace"
              >
                <span className="link-card__icon" aria-hidden="true">
                  <Server size={15} />
                </span>
                <span className="link-card__text">
                  <span className="link-card__title">智能体连接与权限</span>
                  <span className="link-card__desc">ACP 命令、能力握手与审计记录</span>
                </span>
                <ArrowUpRight size={14} aria-hidden="true" className="settings-link-arrow" />
              </button>
            </div>
          </section>

          <section className="settings-card" aria-labelledby="settings-about-heading">
            <div className="settings-card__head">
              <div>
                <h3 id="settings-about-heading">关于 CoTask</h3>
              </div>
            </div>
            <div className="settings-about">
              <div className="settings-about__brand">
                <span className="settings-about__mark" aria-hidden="true">
                  <span className="settings-about__mark-dot" />
                </span>
                <div className="settings-about__brand-text">
                  <strong>CoTask</strong>
                  <span>本地工作台 · 个人工作区</span>
                </div>
              </div>
              <dl className="settings-kv settings-kv--compact">
                <div>
                  <dt>版本</dt>
                  <dd>{PROTOTYPE_VERSION_LABEL}</dd>
                </div>
                <div>
                  <dt>定位</dt>
                  <dd>本地优先 · 厂商中立 · 以任务为轴</dd>
                </div>
              </dl>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function SettingsStatusBar({
  systemStatus,
  statusLoading
}: {
  systemStatus: SystemStatus | null;
  statusLoading: boolean;
}) {
  const { mode, accent, resolvedTheme } = useTheme();
  const dbStatus = resolveDbStatus(systemStatus, statusLoading);
  const themeLabel = resolvedTheme === 'dark' ? '深色' : '浅色';
  const accentName = ACCENT_META[accent].name;

  return (
    <footer className="settings-statusbar" aria-label="设置状态栏" data-testid="settings-statusbar">
      <div className="settings-statusbar__group">
        <span className="settings-statusbar__brand">CoTask</span>
        <span className="settings-statusbar__sep" aria-hidden="true" />
        <span
          className="settings-statusbar__item"
          data-testid="settings-db-indicator"
          title={dbStatus.title}
        >
          <span className={cn('dot', dbStatus.dotClass)} aria-hidden="true" />
          {dbStatus.label}
        </span>
        <span className="settings-statusbar__sep settings-statusbar__storage-sep" aria-hidden="true" />
        <span className="settings-statusbar__item settings-statusbar__item--muted settings-statusbar__storage">
          本地工作区 · 无云端同步
        </span>
      </div>
      <div className="settings-statusbar__group">
        <span
          className="settings-statusbar__item"
          data-testid="settings-appearance-indicator"
          title={`外观模式：${THEME_MODE_META[mode].name}；配色：${accentName}`}
        >
          <span
            className="settings-statusbar__swatch"
            data-theme={resolvedTheme}
            data-accent={accent}
            aria-hidden="true"
          />
          {themeLabel} · {accentName}
        </span>
        <span className="settings-statusbar__sep" aria-hidden="true" />
        <span className="settings-statusbar__item settings-statusbar__item--muted settings-statusbar__version">
          {PROTOTYPE_VERSION_LABEL}
        </span>
      </div>
    </footer>
  );
}

export interface SettingsPageProps {
  mainRef?: RefObject<HTMLElement | null>;
  hydrateError?: string | null;
  hydrating?: boolean;
  onRetryHydrate?: () => void;
}

export function SettingsPage({
  mainRef,
  hydrateError = null,
  hydrating = false,
  onRetryHydrate
}: SettingsPageProps = {}) {
  const navigate = useNavigate();
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<SettingsSectionId>('appearance');
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusAttempt, setStatusAttempt] = useState(0);

  const agents = usePrototypeStore((state) => state.agents);
  const tasks = usePrototypeStore((state) => state.tasks);
  const sessions = usePrototypeStore((state) => state.sessions);
  const sources = usePrototypeStore((state) => state.sources);
  const activeTasks = useMemo(
    () => tasks.filter((task) => task.status !== 'done' && task.status !== 'canceled').length,
    [tasks]
  );

  const normalizedQuery = query.trim().toLowerCase();
  const visibleSections = useMemo(() => {
    if (!normalizedQuery) {
      return SETTINGS_SECTIONS;
    }
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    return SETTINGS_SECTIONS.filter((section) => {
      const haystack = `${section.group} ${section.title} ${section.description} ${section.keywords}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [normalizedQuery]);

  const groupedSections = useMemo(
    () =>
      SETTINGS_GROUPS.map((group) => ({
        group,
        sections: visibleSections.filter((section) => section.group === group)
      })).filter((entry) => entry.sections.length > 0),
    [visibleSections]
  );

  useEffect(() => {
    if (!normalizedQuery || visibleSections.length === 0) {
      return;
    }
    if (visibleSections.some((section) => section.id === activeId)) {
      return;
    }
    const first = visibleSections[0];
    if (first) {
      setActiveId(first.id);
    }
  }, [normalizedQuery, visibleSections, activeId]);

  useEffect(() => {
    let active = true;
    const bridge = typeof window !== 'undefined' ? window.api?.system : undefined;
    if (!bridge) {
      setStatusLoading(false);
      return undefined;
    }
    setStatusLoading(true);
    void bridge
      .getStatus()
      .then((status) => {
        if (active) setSystemStatus(status);
      })
      .catch(() => {
        if (active) {
          setSystemStatus({ status: 'unavailable', readonly: true, message: '无法获取本地数据库状态' });
        }
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [statusAttempt]);

  const visibleActiveId = visibleSections.some((section) => section.id === activeId)
    ? activeId
    : visibleSections[0]?.id;

  const clearSearch = () => {
    setQuery('');
    searchRef.current?.focus();
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && normalizedQuery && visibleSections.length > 0) {
      event.preventDefault();
      const first = visibleSections[0];
      if (first) {
        setActiveId(first.id);
      }
    } else if (event.key === 'Escape' && query) {
      event.preventDefault();
      clearSearch();
    }
  };

  const goBack = () => {
    const historyState = window.history.state as { idx?: number } | null;
    if ((historyState?.idx ?? 0) > 0) {
      navigate(-1);
    } else {
      navigate('/overview', { replace: true });
    }
  };

  let panel = (
    <div className="settings-view settings-view--empty" data-testid="settings-search-empty">
      <EmptyState
        icon={<Search size={20} aria-hidden="true" />}
        title="没有找到匹配的设置"
        description={`没有与「${query.trim()}」匹配的设置项，试试「外观」「配色」「模型」「备份」等关键词。`}
        action={
          <Button variant="secondary" onClick={clearSearch} data-testid="settings-search-reset">
            重置搜索
          </Button>
        }
      />
    </div>
  );
  if (visibleSections.length > 0) {
    if (visibleActiveId === 'appearance') {
      panel = (
        <AppearanceSection
          systemStatus={systemStatus}
          statusLoading={statusLoading}
          onRetryStatus={() => setStatusAttempt((count) => count + 1)}
        />
      );
    } else if (visibleActiveId === 'agents') {
      panel = <AgentsSection agents={agents} onOpenAgents={() => navigate('/agents')} />;
    } else if (visibleActiveId === 'models') {
      panel = <ModelsSection onOpenModels={() => navigate('/agents?tab=models')} />;
    } else if (visibleActiveId === 'workspace') {
      panel = (
        <WorkspaceSection
          activeTasks={activeTasks}
          sessionsCount={sessions.length}
          agentsCount={agents.length}
          sourcesCount={sources.length}
          systemStatus={systemStatus}
          statusLoading={statusLoading}
          onRetryStatus={() => setStatusAttempt((count) => count + 1)}
          onOpenStats={() => navigate('/overview?view=stats')}
          onOpenInbox={() => navigate('/inbox')}
          onOpenAgents={() => navigate('/agents')}
        />
      );
    }
  }

  return (
    <div className="settings-page">
      <div className="settings-body">
        <aside className="settings-sidebar" aria-label="设置侧栏">
          <div className="settings-sidebar__head">
            <h1 className="settings-sidebar__title">设置</h1>
            <button type="button" className="settings-back" onClick={goBack} data-testid="settings-back">
              <ArrowLeft size={14} aria-hidden="true" />
              返回
            </button>
          </div>

          <div className="settings-search">
            <Search size={15} aria-hidden="true" className="settings-search__icon" />
            <input
              ref={searchRef}
              type="search"
              className="settings-search__input"
              placeholder="搜索设置"
              aria-label="搜索设置"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleSearchKeyDown}
              autoComplete="off"
              spellCheck={false}
            />
            {query ? (
              <button
                type="button"
                className="settings-search__clear"
                aria-label="清空搜索"
                data-testid="settings-search-clear"
                onClick={clearSearch}
              >
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <p className="ui-sr-only" role="status" aria-live="polite">
            {normalizedQuery
              ? visibleSections.length > 0
                ? `找到 ${visibleSections.length} 项设置`
                : '没有找到匹配的设置'
              : ''}
          </p>

          <nav className="settings-sidebar__nav" id="settings-nav" aria-label="设置导航">
            {groupedSections.length === 0 ? (
              <p className="settings-sidebar__empty">没有匹配的设置项</p>
            ) : (
              groupedSections.map(({ group, sections }) => (
                <div key={group} className="settings-group">
                  <div className="settings-group__label">{group}</div>
                  <div className="settings-group__items">
                    {sections.map((section) => {
                      const Icon = section.icon;
                      const active = section.id === visibleActiveId;
                      return (
                        <button
                          key={section.id}
                          type="button"
                          className={cn('settings-nav__item', active && 'is-active')}
                          aria-label={section.title}
                          aria-current={active ? 'page' : undefined}
                          data-testid={`settings-nav-${section.id}`}
                          onClick={() => setActiveId(section.id)}
                        >
                          <span className="settings-nav__icon" aria-hidden="true">
                            <Icon size={16} />
                          </span>
                          <span className="settings-nav__text">
                            <span className="settings-nav__title">{section.title}</span>
                            <span className="settings-nav__sub">{section.description}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </nav>

          <div className="settings-sidebar__foot">
            <Avatar glyph="我" tone="jade" size="sm" />
            <span className="settings-identity">
              <span className="settings-identity__name">个人工作区</span>
              <span className="settings-identity__sub">{PROTOTYPE_VERSION_LABEL}</span>
            </span>
          </div>
        </aside>

        <main id="main-content" ref={mainRef} tabIndex={-1} className="settings-main">
          <div className="settings-main__inner">
            {hydrateError ? (
              <div className="banner banner--error" role="alert" data-testid="hydrate-error">
                <AlertTriangle size={16} aria-hidden="true" className="banner__icon" />
                <div className="banner__body">
                  <span className="banner__title">本地数据未加载</span>
                  <span className="banner__text">{hydrateError}</span>
                </div>
                <div className="banner__actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={hydrating}
                    onClick={() => onRetryHydrate?.()}
                  >
                    {hydrating ? '正在重试…' : '重试'}
                  </Button>
                </div>
              </div>
            ) : null}
            {panel}
          </div>
        </main>
      </div>
      <SettingsStatusBar systemStatus={systemStatus} statusLoading={statusLoading} />
    </div>
  );
}
