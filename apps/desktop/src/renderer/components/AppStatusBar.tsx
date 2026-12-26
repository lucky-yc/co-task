import { useCallback, useEffect, useState } from 'react';
import type { SystemStatus } from '@cotask/core';
import { ACCENT_META, THEME_MODE_META, cn, useTheme } from '@cotask/ui';
import { PROTOTYPE_VERSION_LABEL } from '../fixtures/data';

export type StatusTone = 'green' | 'amber' | 'red' | 'neutral';

export interface DbStatusMeta {
  label: string;
  dotClass: string;
  tone: StatusTone;
  title: string;
}

export function resolveDbStatus(systemStatus: SystemStatus | null, loading: boolean): DbStatusMeta {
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

export function useSystemStatus(): {
  systemStatus: SystemStatus | null;
  statusLoading: boolean;
  retryStatus: () => void;
} {
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusAttempt, setStatusAttempt] = useState(0);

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

  const retryStatus = useCallback(() => setStatusAttempt((count) => count + 1), []);

  return { systemStatus, statusLoading, retryStatus };
}

export function AppStatusBar({
  systemStatus,
  statusLoading,
  testId = 'app-statusbar',
  indicatorTestIdPrefix = 'app',
  ariaLabel = '应用状态栏'
}: {
  systemStatus: SystemStatus | null;
  statusLoading: boolean;
  testId?: string;
  indicatorTestIdPrefix?: string;
  ariaLabel?: string;
}) {
  const { mode, accent, resolvedTheme } = useTheme();
  const dbStatus = resolveDbStatus(systemStatus, statusLoading);
  const themeLabel = resolvedTheme === 'dark' ? '深色' : '浅色';
  const accentName = ACCENT_META[accent].name;
  const dbIndicatorId = `${indicatorTestIdPrefix}-db-indicator`;
  const appearanceIndicatorId = `${indicatorTestIdPrefix}-appearance-indicator`;

  return (
    <footer className="app-statusbar" aria-label={ariaLabel} data-testid={testId}>
      <div className="app-statusbar__group">
        <span className="app-statusbar__brand">CoTask</span>
        <span className="app-statusbar__sep" aria-hidden="true" />
        <span
          className="app-statusbar__item"
          data-testid={dbIndicatorId}
          role="status"
          aria-live="polite"
          aria-label={`${dbStatus.label}：${dbStatus.title}`}
          title={dbStatus.title}
        >
          <span className={cn('dot', dbStatus.dotClass)} aria-hidden="true" />
          {dbStatus.label}
        </span>
        <span className="app-statusbar__sep app-statusbar__storage-sep" aria-hidden="true" />
        <span className="app-statusbar__item app-statusbar__item--muted app-statusbar__storage">
          本地工作区 · 无云端同步
        </span>
      </div>
      <div className="app-statusbar__group">
        <span
          className="app-statusbar__item"
          data-testid={appearanceIndicatorId}
          title={`外观模式：${THEME_MODE_META[mode].name}；配色：${accentName}`}
        >
          <span
            className="app-statusbar__swatch"
            data-theme={resolvedTheme}
            data-accent={accent}
            aria-hidden="true"
          />
          {themeLabel} · {accentName}
        </span>
        <span className="app-statusbar__sep" aria-hidden="true" />
        <span className="app-statusbar__item app-statusbar__item--muted app-statusbar__version">
          {PROTOTYPE_VERSION_LABEL}
        </span>
      </div>
    </footer>
  );
}
