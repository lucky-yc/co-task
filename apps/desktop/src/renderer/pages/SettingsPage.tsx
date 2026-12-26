import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AlertTriangle, Check, Info, Monitor, Moon, Palette, Sun } from 'lucide-react';
import {
  ACCENTS,
  ACCENT_META,
  Avatar,
  Button,
  Switch,
  THEME_MODES,
  THEME_MODE_META,
  cn,
  useTheme,
  type Accent,
  type ResolvedTheme,
  type ThemeMode
} from '@cotask/ui';
import type { SystemStatus } from '@cotask/core';
import { PageHeader } from '../components/common';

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
  if (key !== 'ArrowRight' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') {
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

function ThemeMock({ variant }: { variant: ThemeMode }) {
  if (variant === 'system') {
    return (
      <span className="theme-mock theme-mock--split" aria-hidden="true">
        <span className="theme-mock__half" data-theme="light">
          <span className="theme-mock__bar" />
          <span className="theme-mock__bar theme-mock__bar--short" />
          <span className="theme-mock__pill" />
        </span>
        <span className="theme-mock__half" data-theme="dark">
          <span className="theme-mock__bar" />
          <span className="theme-mock__bar theme-mock__bar--short" />
          <span className="theme-mock__pill" />
        </span>
      </span>
    );
  }
  return (
    <span className="theme-mock" data-theme={variant} aria-hidden="true">
      <span className="theme-mock__bar" />
      <span className="theme-mock__bar theme-mock__bar--short" />
      <span className="theme-mock__pill" />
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

export function SettingsPage() {
  const { mode, accent, resolvedTheme, setMode, setAccent, syncError } = useTheme();
  const [compareDefault, setCompareDefault] = useState(false);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const accentMeta = ACCENT_META[accent];
  const modeMeta = THEME_MODE_META[mode];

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

  return (
    <div className="page">
      <PageHeader
        eyebrow="偏好"
        title="设置"
        description="V1 设置页只做外观：主题模式、配色与实时预览；选择即应用，并由主进程保存到本机数据库。"
      />

      <div className="settings-layout">
        <aside className="settings-nav" aria-label="设置分类">
          <div className="settings-nav__label">设置分类</div>
          <button type="button" className="settings-nav__item is-active" aria-current="page">
            <span className="settings-nav__icon" aria-hidden="true">
              <Palette size={17} />
            </span>
            <span className="settings-nav__text">
              <span className="settings-nav__title">外观</span>
              <span className="settings-nav__sub">主题模式 · 配色 · 实时预览</span>
            </span>
          </button>
          <p className="settings-nav__note">
            更多分类（快捷键、通知、数据与隐私等）将在后续迭代按需求加入；本页不放置模型、智能体或数据源配置。
          </p>
          <div className="settings-nav__storage">
            <span className="hint">外观持久化</span>
            <code className="ui-mono">主进程 SQLite</code>
          </div>
        </aside>

        <div className="settings-main">
          <section className="panel" aria-label="主题模式">
            <div className="panel__head">
              <div className="panel__titles">
                <h2 className="panel__title">主题模式</h2>
                <p className="panel__sub">
                  实时应用到主窗口与待办窗（由主进程广播同步）；选择「跟随系统」时与系统外观保持一致。
                </p>
              </div>
              <span className="hint">当前：{resolvedTheme === 'dark' ? '深色' : '浅色'}界面</span>
            </div>
            <div className="theme-options" role="radiogroup" aria-label="主题模式">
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
                    className={cn('theme-option', selected && 'is-selected')}
                    data-testid={`theme-option-${value}`}
                    onClick={() => setMode(value)}
                    onKeyDown={(event) => handleRadiogroupKeyDown(event, THEME_MODES, setMode)}
                  >
                    <ThemeMock variant={value} />
                    <span className="theme-option__text">
                      <span className="theme-option__name">
                        <Icon size={14} aria-hidden="true" />
                        {meta.name}
                      </span>
                      <span className="theme-option__desc">{meta.description}</span>
                    </span>
                    {selected ? (
                      <span className="option-check" aria-hidden="true">
                        <Check size={13} strokeWidth={3} />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="panel" aria-label="配色">
            <div className="panel__head">
              <div className="panel__titles">
                <h2 className="panel__title">配色</h2>
                <p className="panel__sub">
                  五种低饱和主色，同屏切换即时生效；状态色（琥珀 / 蓝 / 绿 / 红）保持固定语义，不随配色改变。
                </p>
              </div>
              <span className="hint">当前：{accentMeta.name}</span>
            </div>
            <div className="accent-options" role="radiogroup" aria-label="配色">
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
                    className={cn('accent-option', selected && 'is-selected')}
                    data-accent-preview={id}
                    data-testid={`accent-option-${id}`}
                    onClick={() => setAccent(id)}
                    onKeyDown={(event) => handleRadiogroupKeyDown(event, ACCENTS, setAccent)}
                  >
                    <span className="accent-option__swatches" aria-hidden="true">
                      <span className="accent-swatch accent-swatch--light" data-theme="light">
                        <span className="accent-swatch__chip" />
                      </span>
                      <span className="accent-swatch accent-swatch--dark" data-theme="dark">
                        <span className="accent-swatch__chip" />
                      </span>
                    </span>
                    <span className="accent-option__text">
                      <span className="accent-option__name">{meta.name}</span>
                      <span className="accent-option__desc">{meta.description}</span>
                    </span>
                    {selected ? (
                      <span className="option-check" aria-hidden="true">
                        <Check size={13} strokeWidth={3} />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="panel" aria-label="实时预览">
            <div className="panel__head">
              <div className="panel__titles">
                <h2 className="panel__title">实时预览</h2>
                <p className="panel__sub">
                  预览块内使用与真实组件相同的设计令牌（文字、按钮、卡片、状态徽标、代码块），随主题与配色即时变化。
                </p>
              </div>
              <label className="switch-inline">
                <span className="switch-inline__label">对比默认松绿</span>
                <Switch checked={compareDefault} onChange={setCompareDefault} label="对比默认松绿" />
              </label>
            </div>
            <div className={cn('preview-grid', compareDefault && 'preview-grid--compare')}>
              <PreviewPane label={`当前配色 · ${accentMeta.name}（${resolvedTheme === 'dark' ? '深色' : '浅色'}）`} theme={resolvedTheme} accent={accent} />
              {compareDefault ? (
                <PreviewPane label="默认配色 · 松绿" theme={resolvedTheme} accent="jade" tone="compare" />
              ) : null}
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
                onClick={() => setStatusAttempt((count) => count + 1)}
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
      </div>
    </div>
  );
}
