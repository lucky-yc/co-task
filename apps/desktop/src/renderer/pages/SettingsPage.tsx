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
  Download,
  Inbox,
  Info,
  MessagesSquare,
  Monitor,
  Moon,
  Palette,
  Plug,
  RefreshCw,
  Search,
  Sparkles,
  SquareKanban,
  StickyNote,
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
  Meter,
  Switch,
  THEME_MODES,
  THEME_MODE_META,
  cn,
  useTheme,
  type Accent,
  type ResolvedTheme,
  type ThemeMode
} from '@cotask/ui';
import type { SystemStatus, UpdateEvent } from '@cotask/core';
import { AppStatusBar, resolveDbStatus } from '../components/AppStatusBar';
import { ExternalAgentsSettings } from '../components/ExternalAgentsSettings';
import { ModelServiceConfigPanel } from '../components/ModelServiceConfigPanel';
import { WidgetPreviewPanel } from '../components/WidgetPreviewDialog';
import { usePrototypeStore } from '../store';
import '../settings-extra.css';

type SettingsGroup = '界面' | '智能体' | '扩展' | '工作区';
type SettingsSectionId = 'appearance' | 'widget' | 'external' | 'models' | 'workspace' | 'about';

interface SettingsSectionDef {
  id: SettingsSectionId;
  group: SettingsGroup;
  title: string;
  description: string;
  keywords: string;
  icon: typeof Sun;
}

const SETTINGS_GROUPS: ReadonlyArray<SettingsGroup> = ['界面', '智能体', '扩展', '工作区'];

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
    id: 'widget',
    group: '界面',
    title: '待办窗',
    description: '桌面透明待办窗 · 预览与状态',
    keywords: '待办窗 桌面 窗口 透明 待办 折叠 胶囊 隐私 点击穿透 不透明度 预览',
    icon: StickyNote
  },
  {
    id: 'external',
    group: '智能体',
    title: '外部智能体',
    description: '外部智能体的安装、登录和状态。',
    keywords: '外部智能体 外部 CLI 安装 登录 状态 检测 更新 运行 路径 可安装 目录 入口',
    icon: Plug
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
  },
  {
    id: 'about',
    group: '工作区',
    title: '检查与更新',
    description: '版本 · Beta 版本 · 在线更新',
    keywords: '检查与更新 关于 关于CoTask 版本 版本号 更新 检查更新 检测 升级 测试版 beta 预发布 不稳定 GitHub Releases CoTask about update',
    icon: RefreshCw
  }
];

const MODE_ICON: Record<ThemeMode, typeof Sun> = {
  light: Sun,
  dark: Moon,
  system: Monitor
};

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

function ModelsSection() {
  return (
    <div className="settings-view" data-testid="settings-panel-models">
      <header className="settings-view__head">
        <div className="settings-view__titles">
          <h2 className="settings-view__title">模型服务</h2>
          <p className="settings-view__desc">
            任务助手（一句话生成任务草稿）使用的 OpenAI 兼容模型服务。在此调整服务端点与默认模型，API Key 由主进程经 safeStorage 加密保存。
          </p>
        </div>
      </header>

      <section
        className="settings-card settings-model-config"
        aria-labelledby="settings-model-config-heading"
        data-testid="settings-model-config"
      >
        <div className="settings-card__head">
          <div>
            <h3 id="settings-model-config-heading">模型服务配置</h3>
            <p>调整任务助手使用的服务端点与默认模型；API Key 不会在此页展示，密钥由主进程经 safeStorage 加密保存。</p>
          </div>
        </div>
        <div className="settings-model-config__panel">
          <ModelServiceConfigPanel />
        </div>
      </section>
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
          <span className="settings-stat__hint">已接入的 ACP 智能体</span>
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
                  <span className="link-card__desc">配置禅道 / GitHub Issues 同步</span>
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
                  <Bot size={15} />
                </span>
                <span className="link-card__text">
                  <span className="link-card__title">预置提示词智能体</span>
                  <span className="link-card__desc">常用工作指令、外部智能体与模型预设</span>
                </span>
                <ArrowUpRight size={14} aria-hidden="true" className="settings-link-arrow" />
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function WidgetSection({ pendingTodos }: { pendingTodos: number }) {
  return (
    <div className="settings-view" data-testid="settings-panel-widget">
      <header className="settings-view__head">
        <div className="settings-view__titles">
          <h2 className="settings-view__title">待办窗</h2>
          <p className="settings-view__desc">
            桌面透明待办窗与主窗口共享同一份待办数据。折叠胶囊、隐私模式、点击穿透与不透明度可直接在下方预览中联调。
          </p>
        </div>
        <Badge tone="neutral" dot data-testid="settings-widget-pending-badge">
          未完成待办 {pendingTodos}
        </Badge>
      </header>

      <section
        className="settings-card settings-widget-preview-card"
        aria-labelledby="settings-widget-preview-heading"
      >
        <div className="settings-card__head">
          <div>
            <h3 id="settings-widget-preview-heading">待办窗预览</h3>
            <p>直接体验展开视图与折叠胶囊的切换、隐私遮蔽、点击穿透、不透明度与置顶等渲染层状态。</p>
          </div>
        </div>
        <div className="widget-preview-body settings-widget-preview">
          <WidgetPreviewPanel />
        </div>
      </section>
    </div>
  );
}

type UpdateCheckState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | {
      kind: 'result';
      status: 'available' | 'not-available' | 'error' | 'disabled';
      version: string | null;
      message: string | null;
      releaseNotes: string | null;
      releaseUrl: string | null;
      publishedAt: string | null;
    };

type UpdateDownloadState =
  | { kind: 'idle' }
  | { kind: 'starting'; version: string }
  | {
      kind: 'downloading';
      version: string;
      percent: number | null;
      transferred: number | null;
      total: number | null;
    }
  | { kind: 'downloaded'; version: string; message: string | null }
  | { kind: 'error'; version: string | null; message: string | null };

type UpdateInstallState =
  | { kind: 'idle' }
  | { kind: 'starting'; version: string | null }
  | { kind: 'started'; version: string | null; message: string | null }
  | { kind: 'error'; version: string | null; message: string | null };

function describeUpdateState(
  state: UpdateCheckState,
  available: boolean
): { text: string; tone: 'neutral' | 'success' | 'error' } | null {
  if (!available) {
    return { text: '本地演示模式，不检查更新。', tone: 'neutral' };
  }
  if (state.kind === 'idle') {
    return null;
  }
  if (state.kind === 'checking') {
    return { text: '正在检查更新…', tone: 'neutral' };
  }
  if (state.status === 'available') {
    return {
      text: `发现新版本${state.version ? ` ${state.version}` : ''}`,
      tone: 'success'
    };
  }
  if (state.status === 'not-available') {
    return {
      text: `当前已是最新版本${state.version ? `（${state.version}）` : ''}`,
      tone: 'neutral'
    };
  }
  if (state.status === 'disabled') {
    return {
      text: `未启用更新检查${state.message ? `：${state.message}` : ''}`,
      tone: 'neutral'
    };
  }
  return {
    text: `检查更新失败${state.message ? `：${state.message}` : ''}`,
    tone: 'error'
  };
}

function formatByteSize(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function describeDownloadProgress(state: UpdateDownloadState): string | null {
  if (state.kind === 'starting') return '正在准备下载…';
  if (state.kind === 'downloading') {
    if (state.percent !== null) {
      const size =
        state.transferred !== null && state.total !== null && state.total > 0
          ? `（${formatByteSize(state.transferred)} / ${formatByteSize(state.total)}）`
          : '';
      return `正在下载 ${state.percent}%${size}`;
    }
    if (state.transferred !== null) {
      return `正在下载 ${formatByteSize(state.transferred)}`;
    }
    return '正在下载更新…';
  }
  if (state.kind === 'downloaded') return '更新包已下载，可以安装';
  return null;
}

function formatPublishedAt(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' }).format(date);
}

function AboutSection() {
  const system = typeof window !== 'undefined' ? window.api?.system : undefined;
  const [version, setVersion] = useState<string | null>(null);
  const [versionState, setVersionState] = useState<'loading' | 'ready' | 'error' | 'unavailable'>(
    system ? 'loading' : 'unavailable'
  );
  const [allowPrerelease, setAllowPrerelease] = useState(false);
  const [prefsState, setPrefsState] = useState<'loading' | 'ready' | 'error' | 'unavailable'>(
    system ? 'loading' : 'unavailable'
  );
  const [prefsSaving, setPrefsSaving] = useState(false);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [updateState, setUpdateState] = useState<UpdateCheckState>({ kind: 'idle' });
  const [downloadState, setDownloadState] = useState<UpdateDownloadState>({ kind: 'idle' });
  const [installState, setInstallState] = useState<UpdateInstallState>({ kind: 'idle' });
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!system) {
      setVersionState('unavailable');
      return undefined;
    }
    let active = true;
    setVersionState('loading');
    void system
      .getAppInfo()
      .then((info) => {
        if (!active) return;
        setVersion(info.version);
        setVersionState('ready');
      })
      .catch(() => {
        if (!active) return;
        setVersionState('error');
      });
    return () => {
      active = false;
    };
  }, [system]);

  useEffect(() => {
    if (!system) {
      setPrefsState('unavailable');
      return undefined;
    }
    let active = true;
    setPrefsState('loading');
    void system
      .getUpdatePreferences()
      .then((prefs) => {
        if (!active) return;
        setAllowPrerelease(prefs.allowPrerelease);
        setPrefsState('ready');
      })
      .catch(() => {
        if (!active) return;
        setPrefsState('error');
        setPrefsError('读取更新设置失败，请稍后重试');
      });
    return () => {
      active = false;
    };
  }, [system]);

  useEffect(() => {
    if (!system) return undefined;
    return system.onUpdateEvent((event: UpdateEvent) => {
      if (!mountedRef.current) return;
      if (event.type === 'download-progress') {
        const eventVersion = event.version ?? '';
        setDownloadState((previous) => {
          if (
            previous.kind === 'error' ||
            (previous.kind !== 'idle' && previous.version !== eventVersion)
          ) {
            return previous;
          }
          return {
            kind: 'downloading',
            version: eventVersion,
            percent: event.percent,
            transferred: event.transferred,
            total: event.total
          };
        });
        return;
      }
      if (event.type === 'download-complete') {
        setDownloadState({
          kind: 'downloaded',
          version: event.version ?? '',
          message: null
        });
        setInstallState({ kind: 'idle' });
        return;
      }
      if (event.type === 'download-error') {
        setDownloadState({
          kind: 'error',
          version: event.version,
          message: event.message ?? '下载更新失败，请稍后重试'
        });
      }
    });
  }, [system]);

  const handleTogglePrerelease = async (next: boolean) => {
    if (!system || prefsState !== 'ready' || prefsSaving) return;
    setPrefsSaving(true);
    setPrefsError(null);
    try {
      const saved = await system.setUpdatePreferences({ allowPrerelease: next });
      if (!mountedRef.current) return;
      setAllowPrerelease(saved.allowPrerelease);
      setUpdateState({ kind: 'idle' });
      setDownloadState({ kind: 'idle' });
      setInstallState({ kind: 'idle' });
    } catch (error) {
      if (!mountedRef.current) return;
      setPrefsError(
        `保存更新设置失败${error instanceof Error && error.message ? `：${error.message}` : '，请稍后重试'}`
      );
    } finally {
      if (mountedRef.current) setPrefsSaving(false);
    }
  };

  const handleCheckUpdate = async () => {
    if (!system || updateState.kind === 'checking') return;
    setUpdateState({ kind: 'checking' });
    setDownloadState({ kind: 'idle' });
    setInstallState({ kind: 'idle' });
    try {
      const result = await system.checkUpdate();
      if (!mountedRef.current) return;
      setUpdateState({
        kind: 'result',
        status: result.status,
        version: result.version,
        message: result.message,
        releaseNotes: result.releaseNotes,
        releaseUrl: result.releaseUrl,
        publishedAt: result.publishedAt
      });
    } catch (error) {
      if (!mountedRef.current) return;
      setUpdateState({
        kind: 'result',
        status: 'error',
        version: null,
        message: error instanceof Error ? error.message : '检查更新失败，请稍后重试',
        releaseNotes: null,
        releaseUrl: null,
        publishedAt: null
      });
    }
  };

  const handleDownloadUpdate = async () => {
    if (!system || downloadBusy || installState.kind === 'starting') return;
    const versionHint = updateState.kind === 'result' && updateState.version ? updateState.version : '';
    setDownloadState({ kind: 'starting', version: versionHint });
    setInstallState({ kind: 'idle' });
    try {
      const result = await system.downloadUpdate();
      if (!mountedRef.current) return;
      if (result.status === 'downloaded') {
        setDownloadState({ kind: 'downloaded', version: result.version ?? versionHint, message: null });
        return;
      }
      if (result.status === 'error') {
        setDownloadState({
          kind: 'error',
          version: result.version,
          message: result.message ?? '下载更新失败，请稍后重试'
        });
        return;
      }
      const resultVersion = result.version ?? versionHint;
      setDownloadState((previous) => {
        if (
          (previous.kind === 'downloading' || previous.kind === 'downloaded') &&
          previous.version === resultVersion
        ) {
          return previous;
        }
        return { kind: 'downloading', version: resultVersion, percent: null, transferred: null, total: null };
      });
    } catch (error) {
      if (!mountedRef.current) return;
      setDownloadState({
        kind: 'error',
        version: null,
        message: error instanceof Error ? error.message : '下载更新失败，请稍后重试'
      });
    }
  };

  const handleInstallUpdate = async () => {
    if (!system || installState.kind === 'starting') return;
    const versionHint = downloadState.kind === 'downloaded' ? downloadState.version : null;
    setInstallState({ kind: 'starting', version: versionHint });
    try {
      const result = await system.installUpdate();
      if (!mountedRef.current) return;
      if (result.status === 'started') {
        setInstallState({
          kind: 'started',
          version: result.version ?? versionHint,
          message: result.message
        });
      } else {
        setInstallState({
          kind: 'error',
          version: result.version,
          message: result.message ?? '无法启动安装程序，请稍后重试'
        });
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setInstallState({
        kind: 'error',
        version: versionHint,
        message: error instanceof Error ? error.message : '无法启动安装程序，请稍后重试'
      });
    }
  };

  const versionLabel =
    versionState === 'ready' && version
      ? version
      : versionState === 'loading'
        ? '读取中…'
        : versionState === 'error'
          ? '读取失败'
          : '0.0.1';
  const checking = updateState.kind === 'checking';
  const updateStatus = describeUpdateState(updateState, Boolean(system));
  const downloadBusy = downloadState.kind === 'starting' || downloadState.kind === 'downloading';
  const downloading = downloadState.kind === 'downloading';
  const downloaded = downloadState.kind === 'downloaded';
  const installing = installState.kind === 'starting';
  const installStarted = installState.kind === 'started';
  const updateLocked = downloadBusy || installing;
  const availableResult =
    updateState.kind === 'result' && updateState.status === 'available' ? updateState : null;
  const prereleaseCandidate = availableResult?.version?.includes('-') ?? false;
  const publishedLabel = availableResult ? formatPublishedAt(availableResult.publishedAt) : null;
  const downloadProgressText = describeDownloadProgress(downloadState);
  const downloadErrorText =
    downloadState.kind === 'error'
      ? downloadState.message ?? '下载更新失败，请稍后重试'
      : null;
  const installMessage =
    installState.kind === 'started' || installState.kind === 'error'
      ? installState.message ??
        (installState.kind === 'started' ? '已启动安装程序，请按提示完成安装' : '无法启动安装程序，请稍后重试')
      : null;
  const installError = installState.kind === 'error';
  const progressPercent = downloading ? downloadState.percent ?? 0 : 0;

  return (
    <div className="settings-view" data-testid="settings-panel-about">
      <header className="settings-view__head">
        <div className="settings-view__titles">
          <h2 className="settings-view__title">检查与更新</h2>
          <p className="settings-view__desc">
            检查并安装 GitHub Releases 上的新版本；可按需接受 Beta 版本，提前验证新功能。
          </p>
        </div>
      </header>

      <section className="settings-card" aria-label="版本与更新">
        <div className="settings-card__head">
          <div>
            <h3>版本与更新</h3>
            <p>更新源为 GitHub Releases（lucky-yc/co-task），检查到新版本后可下载并启动安装程序。</p>
          </div>
        </div>
        <dl className="settings-kv settings-about-kv">
          <div>
            <dt>当前版本</dt>
            <dd className="ui-mono" data-testid="settings-about-version">
              {versionLabel}
            </dd>
          </div>
          <div>
            <dt>检查更新</dt>
            <dd className="settings-about-update">
              <Button
                variant="secondary"
                size="sm"
                disabled={!system || checking || updateLocked}
                aria-busy={checking}
                onClick={() => void handleCheckUpdate()}
                data-testid="settings-about-check-update"
              >
                <RefreshCw
                  size={14}
                  aria-hidden="true"
                  className={cn(checking && 'spin')}
                />
                {checking ? '检查中…' : '检查更新'}
              </Button>
              {updateStatus ? (
                <span
                  className={`settings-about-update__status settings-about-update__status--${updateStatus.tone}`}
                  role="status"
                  aria-live="polite"
                  data-testid="settings-about-update-status"
                >
                  {updateStatus.text}
                </span>
              ) : null}
            </dd>
          </div>
          <div className="settings-about-beta-row">
            <dt className="settings-about-beta__text">
              <span>接受Beta版本</span>
              <span className="settings-about-beta__hint" data-testid="settings-about-beta-hint">
                测试版用于提前验证新功能，可能包含缺陷、兼容性问题或数据异常。
              </span>
            </dt>
            <dd className="settings-about-beta">
              <Switch
                checked={allowPrerelease}
                disabled={!system || prefsState !== 'ready' || prefsSaving || updateLocked}
                label="接受Beta版本"
                onChange={(next) => void handleTogglePrerelease(next)}
              />
              {prefsError ? (
                <div
                  className="settings-about-beta__error"
                  role="alert"
                  data-testid="settings-about-prefs-error"
                >
                  {prefsError}
                </div>
              ) : null}
            </dd>
          </div>
          <div>
            <dt>更新源</dt>
            <dd>
              <span className="ui-mono">github.com/lucky-yc/co-task/releases</span>
            </dd>
          </div>
        </dl>

        {availableResult ? (
          <div className="settings-update-result" data-testid="settings-about-update-result">
            <div className="settings-update-result__head">
              <div className="settings-update-result__titles">
                <div className="settings-update-result__title">
                  <span>新版本 {availableResult.version}</span>
                  {prereleaseCandidate ? <Badge tone="amber">测试版</Badge> : null}
                </div>
                {publishedLabel ? (
                  <span className="settings-update-result__meta">发布于 {publishedLabel}</span>
                ) : null}
              </div>
            </div>
            {availableResult.releaseNotes ? (
              <div className="settings-update-result__notes">
                <div className="settings-update-result__notes-label">更新说明</div>
                <div
                  className="settings-update-result__notes-body"
                  data-testid="settings-about-release-notes"
                >
                  {availableResult.releaseNotes}
                </div>
              </div>
            ) : (
              <div className="settings-update-result__no-notes">该版本未提供更新说明。</div>
            )}

            <div className="settings-update-result__actions">
              {downloaded ? (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={installing || installStarted}
                  aria-busy={installing}
                  onClick={() => void handleInstallUpdate()}
                  data-testid="settings-about-install-update"
                >
                  <Download size={14} aria-hidden="true" />
                  {installing ? '正在启动…' : installStarted ? '安装程序已启动' : '安装更新'}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={downloadBusy || installing}
                  aria-busy={downloadBusy}
                  onClick={() => void handleDownloadUpdate()}
                  data-testid="settings-about-download-update"
                >
                  <Download size={14} aria-hidden="true" />
                  {downloadState.kind === 'starting'
                    ? '准备下载…'
                    : downloading
                      ? '下载中…'
                      : downloadState.kind === 'error'
                        ? '重试下载'
                        : '下载更新'}
                </Button>
              )}
              {downloadProgressText ? (
                <div
                  className="settings-update-progress"
                  data-testid="settings-about-download-progress"
                >
                  {downloadBusy ? (
                    <Meter
                      value={progressPercent}
                      label="更新包下载进度"
                      className="settings-update-progress__meter"
                    />
                  ) : null}
                  <span
                    className={cn(
                      'settings-update-progress__text',
                      downloaded && 'settings-update-progress__text--success'
                    )}
                    role="status"
                    aria-live="polite"
                  >
                    {downloadProgressText}
                  </span>
                </div>
              ) : null}
            </div>

            {downloadErrorText ? (
              <div className="settings-update-result__status settings-update-result__status--error" role="alert">
                {downloadErrorText}
              </div>
            ) : null}
            {installMessage ? (
              <div
                className={cn(
                  'settings-update-result__status',
                  installError
                    ? 'settings-update-result__status--error'
                    : 'settings-update-result__status--success'
                )}
                role="status"
                aria-live="polite"
                data-testid="settings-about-install-status"
              >
                {installMessage}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}

export interface SettingsPageProps {
  mainRef: RefObject<HTMLElement | null>;
  hydrateError: string | null;
  hydrating: boolean;
  onRetryHydrate: () => void;
  systemStatus: SystemStatus | null;
  statusLoading: boolean;
  onRetryStatus: () => void;
}

export function SettingsPage({
  mainRef,
  hydrateError,
  hydrating,
  onRetryHydrate,
  systemStatus,
  statusLoading,
  onRetryStatus
}: SettingsPageProps) {
  const navigate = useNavigate();
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<SettingsSectionId>('appearance');

  const agents = usePrototypeStore((state) => state.agents);
  const tasks = usePrototypeStore((state) => state.tasks);
  const sessions = usePrototypeStore((state) => state.sessions);
  const sources = usePrototypeStore((state) => state.sources);
  const todosCount = usePrototypeStore((state) => state.todos.filter((todo) => !todo.done).length);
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
          onRetryStatus={onRetryStatus}
        />
      );
    } else if (visibleActiveId === 'widget') {
      panel = <WidgetSection pendingTodos={todosCount} />;
    } else if (visibleActiveId === 'external') {
      panel = <ExternalAgentsSettings />;
    } else if (visibleActiveId === 'models') {
      panel = <ModelsSection />;
    } else if (visibleActiveId === 'workspace') {
      panel = (
        <WorkspaceSection
          activeTasks={activeTasks}
          sessionsCount={sessions.length}
          agentsCount={agents.length}
          sourcesCount={sources.length}
          systemStatus={systemStatus}
          statusLoading={statusLoading}
          onRetryStatus={onRetryStatus}
          onOpenStats={() => navigate('/overview?view=stats')}
          onOpenInbox={() => navigate('/inbox')}
          onOpenAgents={() => navigate('/agents')}
        />
      );
    } else if (visibleActiveId === 'about') {
      panel = <AboutSection />;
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
              placeholder="搜索设置..."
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
                            <Icon size={18} />
                          </span>
                          <span className="settings-nav__title">{section.title}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </nav>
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
      <AppStatusBar
        systemStatus={systemStatus}
        statusLoading={statusLoading}
        testId="settings-statusbar"
        indicatorTestIdPrefix="settings"
        ariaLabel="设置状态栏"
      />
    </div>
  );
}
