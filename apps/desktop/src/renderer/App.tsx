import { useEffect, useRef, useState } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  CircleCheck,
  CircleX,
  Info,
  Moon,
  PanelLeft,
  PanelLeftClose,
  Sun,
  TriangleAlert,
  X
} from 'lucide-react';
import { Button, cn, useTheme } from '@cotask/ui';
import type { OnboardingState } from '@cotask/core';
import { hydrateFromIpc, teardownIpcSubscriptions, usePrototypeStore } from './store';
import type { ToastMessage } from './store';
import { WIDGET_PREVIEW_EVENT } from './lib/widgetPreview';
import { AppStatusBar, useSystemStatus } from './components/AppStatusBar';
import { WidgetPreviewDialog } from './components/WidgetPreviewDialog';
import { OnboardingWizard } from './components/OnboardingWizard';
import { SidebarNav } from './components/SidebarNav';
import { OverviewPage } from './pages/OverviewPage';
import { TasksPage } from './pages/TasksPage';
import { InboxPage } from './pages/InboxPage';
import { AgentsPage } from './pages/AgentsPage';
import { AgentConfigPage } from './pages/AgentConfigPage';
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
  const { resolvedTheme, toggleTheme } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);
  const [widgetOpen, setWidgetOpen] = useState(false);
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null);
  const hydrateError = usePrototypeStore((state) => state.hydrateError);
  const hydrating = usePrototypeStore((state) => state.hydrating);
  const { systemStatus, statusLoading, retryStatus } = useSystemStatus();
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

  const normalizedPath = location.pathname.replace(/\/+$/, '') || '/';
  const isSettings = normalizedPath === '/settings';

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
          systemStatus={systemStatus}
          statusLoading={statusLoading}
          onRetryStatus={retryStatus}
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

  const pageLabel =
    PAGE_LABELS[normalizedPath] ?? (normalizedPath.startsWith('/agents/') ? '智能体' : '总览');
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
      <div className="app-shell__main">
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

          <SidebarNav collapsed={collapsed} />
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

          <main
            id="main-content"
            ref={mainRef}
            tabIndex={-1}
            className={cn('app-content', normalizedPath === '/sessions' && 'app-content--sessions')}
          >
            <Outlet />
          </main>
        </div>
      </div>

      <AppStatusBar systemStatus={systemStatus} statusLoading={statusLoading} />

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
        <Route path="/agents/new" element={<AgentConfigPage />} />
        <Route path="/agents/:agentId/edit" element={<AgentConfigPage />} />
        <Route path="/sessions" element={<SessionsPage />} />
        <Route path="*" element={<Navigate to="/overview" replace />} />
      </Route>
    </Routes>
  );
}
