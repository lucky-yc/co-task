import { useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  Bot,
  CircleCheck,
  CircleX,
  Inbox,
  Info,
  LayoutDashboard,
  MessagesSquare,
  Moon,
  PanelLeft,
  PanelLeftClose,
  Settings,
  SquareKanban,
  StickyNote,
  Sun,
  TriangleAlert,
  X
} from 'lucide-react';
import { Avatar, Button, cn, useTheme } from '@cotask/ui';
import type { OnboardingState } from '@cotask/core';
import { PROTOTYPE_VERSION_LABEL } from './fixtures/data';
import { hydrateFromIpc, selectSidebarCounts, teardownIpcSubscriptions, usePrototypeStore } from './store';
import type { ToastMessage } from './store';
import { WIDGET_PREVIEW_EVENT } from './lib/widgetPreview';
import { WidgetPreviewDialog } from './components/WidgetPreviewDialog';
import { OnboardingWizard } from './components/OnboardingWizard';
import { OverviewPage } from './pages/OverviewPage';
import { TasksPage } from './pages/TasksPage';
import { InboxPage } from './pages/InboxPage';
import { AgentsPage } from './pages/AgentsPage';
import { SessionsPage } from './pages/SessionsPage';
import { SettingsPage } from './pages/SettingsPage';

const PAGE_LABELS: Record<string, string> = {
  '/overview': '总览',
  '/tasks': '任务',
  '/inbox': '收件箱',
  '/agents': '智能体',
  '/sessions': '会话',
  '/settings': '设置'
};

type NavCountKey = 'needs' | 'tasks' | 'inbox' | 'agents' | 'todos' | null;

const MAIN_NAV: ReadonlyArray<{ to: string; label: string; icon: typeof LayoutDashboard; countKey: NavCountKey }> = [
  { to: '/overview', label: '总览', icon: LayoutDashboard, countKey: 'needs' },
  { to: '/tasks', label: '任务', icon: SquareKanban, countKey: 'tasks' },
  { to: '/inbox', label: '收件箱', icon: Inbox, countKey: 'inbox' },
  { to: '/agents', label: '智能体', icon: Bot, countKey: 'agents' },
  { to: '/sessions', label: '会话', icon: MessagesSquare, countKey: null }
];

const TOAST_DURATION_MS = 4200;

function ToastItem({ toast, onDismiss }: { toast: ToastMessage; onDismiss: (toastId: string) => void }) {
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef(TOAST_DURATION_MS);
  const startedRef = useRef(0);

  useEffect(() => {
    if (paused) {
      return;
    }
    startedRef.current = Date.now();
    const timer = window.setTimeout(() => onDismiss(toast.id), remainingRef.current);
    return () => {
      window.clearTimeout(timer);
      remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedRef.current));
    };
  }, [onDismiss, paused, toast.id]);

  const ToneIcon =
    toast.tone === 'success'
      ? CircleCheck
      : toast.tone === 'warning'
        ? TriangleAlert
        : toast.tone === 'error'
          ? CircleX
          : Info;

  return (
    <div
      className={cn('toast', `toast--${toast.tone}`)}
      role={toast.tone === 'error' ? 'alert' : 'status'}
      aria-atomic="true"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setPaused(false);
        }
      }}
    >
      <ToneIcon size={16} aria-hidden="true" className="toast__icon" />
      <span className="toast__text">{toast.text}</span>
      <button
        type="button"
        className="toast__close"
        aria-label="关闭通知"
        onClick={() => onDismiss(toast.id)}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

function countKeyLabel(key: NavCountKey): string {
  switch (key) {
    case 'needs':
      return '项待处理';
    case 'tasks':
      return '项未完成任务';
    case 'inbox':
      return '条未读事项';
    case 'agents':
      return '个智能体';
    default:
      return '项';
  }
}

function ToastViewport() {
  const toasts = usePrototypeStore((state) => state.toasts);
  const dismissToast = usePrototypeStore((state) => state.dismissToast);

  return (
    <div className="toast-viewport">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={dismissToast} />
      ))}
    </div>
  );
}

function AppShell() {
  const store = usePrototypeStore();
  const { resolvedTheme, toggleTheme } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);
  const [widgetOpen, setWidgetOpen] = useState(false);
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null);
  const hydrateError = usePrototypeStore((state) => state.hydrateError);
  const hydrating = usePrototypeStore((state) => state.hydrating);
  const mainRef = useRef<HTMLElement>(null);
  const hasMountedRef = useRef(false);

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    mainRef.current?.focus({ preventScroll: true });
  }, [location.pathname]);

  useEffect(() => {
    const system = window.api?.system;
    if (!system?.onNavigate) {
      return;
    }
    return system.onNavigate((path) => {
      navigate(path);
    });
  }, [navigate]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key.toLowerCase() !== 'n') {
        return;
      }
      event.preventDefault();
      navigate('/tasks?new=1');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate]);

  useEffect(() => {
    const openPreview = () => setWidgetOpen(true);
    window.addEventListener(WIDGET_PREVIEW_EVENT, openPreview);
    return () => window.removeEventListener(WIDGET_PREVIEW_EVENT, openPreview);
  }, []);

  useEffect(() => {
    if (!window.api) {
      return;
    }
    void hydrateFromIpc();
    return () => teardownIpcSubscriptions();
  }, []);

  useEffect(() => {
    const bridge = window.api?.onboarding;
    if (!bridge) {
      return;
    }
    let active = true;
    void bridge
      .get()
      .then((state) => {
        if (active) setOnboarding(state);
      })
      .catch(() => {
        if (active) setOnboarding({ completed: true, widgetEnabled: true, completedAt: null });
      });
    return () => {
      active = false;
    };
  }, []);

  const isSettings = location.pathname === '/settings';

  if (isSettings) {
    return (
      <div className="settings-shell">
        <a
          className="skip-link"
          href="#main-content"
          onClick={(event) => {
            event.preventDefault();
            mainRef.current?.focus();
          }}
        >
          跳到主要内容
        </a>
        <SettingsPage
          mainRef={mainRef}
          hydrateError={hydrateError}
          hydrating={hydrating}
          onRetryHydrate={() => void hydrateFromIpc()}
        />
        <ToastViewport />
        <WidgetPreviewDialog open={widgetOpen} onOpenChange={setWidgetOpen} />
        {onboarding && !onboarding.completed ? (
          <OnboardingWizard
            initialWidgetEnabled={onboarding.widgetEnabled}
            onCompleted={() => {
              setOnboarding((prev) => (prev ? { ...prev, completed: true } : prev));
              void hydrateFromIpc();
            }}
          />
        ) : null}
      </div>
    );
  }

  const counts = selectSidebarCounts(store);
  const countFor = (key: NavCountKey): number | null => {
    if (key === null) {
      return null;
    }
    if (key === 'tasks') {
      return counts.activeTasks;
    }
    return counts[key];
  };
  const pageLabel = PAGE_LABELS[location.pathname] ?? '总览';
  const ThemeIcon = resolvedTheme === 'dark' ? Sun : Moon;

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          mainRef.current?.focus();
        }}
      >
        跳到主要内容
      </a>
      <aside className={cn('sidebar', collapsed && 'is-collapsed')} aria-label="侧边栏">
        <div className="sidebar__head">
          <div className="brand">
            <span className="brand__mark" aria-hidden="true">
              <span className="brand__mark-dot" />
            </span>
            <span className="brand__text">
              <span className="brand__name">CoTask</span>
              <span className="brand__sub">本地工作台</span>
            </span>
          </div>
        </div>

        <nav className="sidebar__nav" aria-label="主导航">
          <div className="sidebar__section-label">工作区</div>
          {MAIN_NAV.map((item) => {
            const Icon = item.icon;
            const count = countFor(item.countKey);
            const countLabel = countKeyLabel(item.countKey);
            const countId = `sidebar-count-${item.to.slice(1)}`;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                aria-label={item.label}
                aria-describedby={count !== null && count > 0 ? countId : undefined}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) => cn('nav-item', isActive && 'is-active')}
              >
                <Icon size={18} aria-hidden="true" className="nav-item__icon" />
                <span className="nav-item__label">{item.label}</span>
                {count !== null && count > 0 ? (
                  <>
                    <span id={countId} className="ui-sr-only">
                      {count} {countLabel}
                    </span>
                    <span className="nav-item__count" aria-hidden="true">
                      {count}
                    </span>
                  </>
                ) : null}
              </NavLink>
            );
          })}
          <div className="sidebar__section-label sidebar__section-label--spaced">桌面与偏好</div>
          <button
            type="button"
            className="nav-item nav-item--button"
            aria-label="待办窗"
            aria-describedby={counts.todos > 0 ? 'sidebar-count-todos' : undefined}
            title={collapsed ? '待办窗' : '打开桌面待办窗预览'}
            onClick={() => setWidgetOpen(true)}
          >
            <StickyNote size={18} aria-hidden="true" className="nav-item__icon" />
            <span className="nav-item__label">待办窗</span>
            {counts.todos > 0 ? (
              <>
                <span id="sidebar-count-todos" className="ui-sr-only">
                  {counts.todos} 项待办
                </span>
                <span className="nav-item__count nav-item__count--soft" aria-hidden="true">
                  {counts.todos}
                </span>
              </>
            ) : null}
          </button>
          <NavLink
            to="/settings"
            aria-label="设置"
            title={collapsed ? '设置' : undefined}
            className={({ isActive }) => cn('nav-item', isActive && 'is-active')}
          >
            <Settings size={18} aria-hidden="true" className="nav-item__icon" />
            <span className="nav-item__label">设置</span>
          </NavLink>
        </nav>

        <div className="sidebar__foot">
          <div className="sidebar__meta">
            <Avatar glyph="我" tone="jade" size="sm" />
            <span className="sidebar__meta-text">
              <span className="sidebar__meta-name">个人工作区</span>
              <span className="sidebar__meta-sub">{PROTOTYPE_VERSION_LABEL}</span>
            </span>
          </div>
        </div>
      </aside>

      <div className="app-body">
        <header className="topbar">
          <div className="topbar__left">
            <button
              type="button"
              className="icon-btn"
              aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
              title={collapsed ? '展开侧栏' : '折叠侧栏'}
              onClick={() => setCollapsed((prev) => !prev)}
            >
              {collapsed ? <PanelLeft size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
            </button>
            <nav className="crumbs" aria-label="当前位置">
              <span className="crumbs__root">个人工作区</span>
              <span className="crumbs__sep" aria-hidden="true">
                /
              </span>
              <span className="crumbs__current">{pageLabel}</span>
            </nav>
          </div>
          <div className="topbar__right">
            <span className="local-pill" title="原型使用本地演示数据，不发起任何网络请求">
              <span className="local-pill__dot" aria-hidden="true" />
              本地原型 · 无网络
            </span>
            <button
              type="button"
              className="icon-btn"
              aria-label="切换主题"
              title={`切换到${resolvedTheme === 'dark' ? '浅色' : '深色'}主题`}
              onClick={toggleTheme}
            >
              <ThemeIcon size={18} aria-hidden="true" />
            </button>
          </div>
        </header>

        {hydrateError ? (
          <div className="banner banner--error app-hydrate-banner" role="alert" data-testid="hydrate-error">
            <TriangleAlert size={16} aria-hidden="true" className="banner__icon" />
            <div className="banner__body">
              <span className="banner__title">本地数据未加载</span>
              <span className="banner__text">{hydrateError}</span>
            </div>
            <div className="banner__actions">
              <Button variant="secondary" size="sm" disabled={hydrating} onClick={() => void hydrateFromIpc()}>
                {hydrating ? '正在重试…' : '重试'}
              </Button>
            </div>
          </div>
        ) : null}

        <main id="main-content" ref={mainRef} tabIndex={-1} className="app-content">
          <Outlet />
        </main>
      </div>

      <ToastViewport />
      <WidgetPreviewDialog open={widgetOpen} onOpenChange={setWidgetOpen} />
      {onboarding && !onboarding.completed ? (
        <OnboardingWizard
          initialWidgetEnabled={onboarding.widgetEnabled}
          onCompleted={() => {
            setOnboarding((prev) => (prev ? { ...prev, completed: true } : prev));
            void hydrateFromIpc();
          }}
        />
      ) : null}
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Navigate to="/overview" replace />} />
        <Route path="/overview" element={<OverviewPage />} />
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/inbox" element={<InboxPage />} />
        <Route path="/agents" element={<AgentsPage />} />
        <Route path="/sessions" element={<SessionsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/overview" replace />} />
      </Route>
    </Routes>
  );
}
