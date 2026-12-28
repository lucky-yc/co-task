import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  Menu,
  nativeTheme,
  Notification as ElectronNotification,
  safeStorage,
  session,
  shell
} from 'electron';
import { autoUpdater } from 'electron-updater';
import {
  IPC_CHANNELS,
  type AppInfo,
  type AppearancePatch,
  type CheckUpdateOutput,
  type OnboardingState,
  type SystemStatus
} from '@cotask/core';
import { resolveAppIconPath } from './app-icon';
import { createSettingsRepo, openAppDatabase, type AppDatabase } from './db';
import {
  broadcastAppearance,
  broadcastExternalAgentLoginEvent,
  broadcastSessionEvent,
  broadcastWorkspaceChanged,
  registerIpcHandlers
} from './ipc/register';
import type { IpcHandlers } from './ipc/router';
import { resolveDataDir } from './paths';
import { registerAppProtocol } from './protocol';
import { installNavigationGuards, installSecurityPolicy } from './security';
import { resolveSmokeHooks } from './smoke-hooks';
import { createAppearanceService } from './services/appearance';
import { createAppShortcutService, type AppShortcutService } from './services/app-shortcuts';
import { createCollaborationRuntime, type CollaborationRuntime } from './services/collaboration-runtime';
import { createSafeStorageCipher } from './services/inbox/safe-storage-cipher';
import { createNotificationService, type NotificationService, type SystemNotificationPayload } from './services/notifications/notification-service';
import { createDbNotificationStore } from './services/notifications/notification-store';
import { createOnboardingService, type OnboardingService } from './services/onboarding';
import { createQuitGuard, type QuitGuard } from './services/quit-guard';
import { createTrayService, type TrayService } from './services/tray';
import type { TrayMenuAction, TrayMenuState } from './services/tray-menu';
import { createWidgetRuntime, type WidgetRuntime } from './services/widget-runtime';
import { createMainWindow } from './windows/main-window';
import type { WidgetOpenTarget } from './windows/widget-window';

const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
const isDev = !app.isPackaged && Boolean(rendererUrl);

function resolveAppVersion(): string {
  try {
    const raw = readFileSync(join(__dirname, '../../package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim() !== '') {
      return parsed.version.trim();
    }
  } catch {
    // Fall back to Electron's app metadata when the manifest is unavailable.
  }
  return app.getVersion();
}

const appVersion = resolveAppVersion();
const rendererDir = join(__dirname, '../renderer');
const preloadPath = join(__dirname, '../preload/index.js');
const migrationsFolder = join(__dirname, '../../drizzle');
const appIconPath = resolveAppIconPath({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  mainDir: __dirname
});

let appDb: AppDatabase | null = null;
let onboardingService: OnboardingService | null = null;
let collaborationRuntime: CollaborationRuntime | null = null;
let widgetRuntime: WidgetRuntime | null = null;
let widgetRuntimePromise: Promise<void> | null = null;
let notificationService: NotificationService | null = null;
let trayService: TrayService | null = null;
let appShortcuts: AppShortcutService | null = null;
let quitGuard: QuitGuard | null = null;
let mainWindow: BrowserWindow | null = null;
let quitDisposing = false;
let appQuitting = false;

app.setName('CoTask');
if (!app.isPackaged) {
  const isolatedDataDir = process.env['COTASK_DATA_DIR']?.trim();
  if (isolatedDataDir) {
    const resolved = resolve(isolatedDataDir);
    mkdirSync(resolved, { recursive: true });
    app.setPath('userData', resolved);
  }
}
const smokeHooks = resolveSmokeHooks(process.argv, { packaged: app.isPackaged });
if (smokeHooks.bridge) {
  mkdirSync(smokeHooks.bridge.dataDir, { recursive: true });
  app.setPath('userData', smokeHooks.bridge.dataDir);
}
if (process.platform === 'win32') {
  app.setAppUserModelId('com.cotask.app');
}

installNavigationGuards(isDev ? rendererUrl : undefined);

function showMainWindow(): BrowserWindow {
  const win = openMainWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return win;
}

function navigateMain(path: string): void {
  const win = showMainWindow();
  const send = (): void => {
    if (!win.isDestroyed()) {
      win.webContents.send('app:navigate', path);
    }
  };
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', send);
  } else {
    send();
  }
}

function showSystemNotification(payload: SystemNotificationPayload): void {
  if (BrowserWindow.getFocusedWindow()) return;
  if (!ElectronNotification.isSupported()) return;
  try {
    const notification = new ElectronNotification({
      title: payload.title,
      ...(payload.body.length > 0 ? { body: payload.body } : {})
    });
    notification.on('click', () => {
      if (payload.targetRoute) {
        navigateMain(payload.targetRoute);
      } else {
        showMainWindow();
      }
    });
    notification.show();
  } catch (error) {
    console.warn(`[cotask] system notification failed: ${error instanceof Error ? error.name : 'unknown error'}`);
  }
}

function trayState(): TrayMenuState {
  const widgetState = widgetRuntime?.getState();
  return {
    widgetVisible: widgetRuntime?.isVisible() ?? false,
    folded: widgetState?.folded ?? false,
    clickThrough: widgetState?.clickThrough ?? false,
    runningAgents: collaborationRuntime?.hasRunningAgents() ?? false
  };
}

function handleTrayAction(action: TrayMenuAction): void {
  switch (action) {
    case 'show-main':
      showMainWindow();
      break;
    case 'toggle-widget':
      if (widgetRuntime) {
        widgetRuntime.toggleVisible();
        trayService?.refresh();
      } else {
        void startWidgetRuntime().then(() => {
          widgetRuntime?.show();
          trayService?.refresh();
        });
      }
      break;
    case 'toggle-fold':
      if (widgetRuntime) {
        widgetRuntime.controller.setFolded(!widgetRuntime.getState().folded);
      }
      trayService?.refresh();
      break;
    case 'toggle-click-through':
      widgetRuntime?.setClickThrough(true);
      trayService?.refresh();
      break;
    case 'restore-click-through':
      widgetRuntime?.restoreFromClickThrough();
      trayService?.refresh();
      break;
    case 'quick-capture':
      navigateMain('/overview?capture=1');
      break;
    case 'new-task':
      navigateMain('/tasks?new=1');
      break;
    case 'quit':
      void quitGuard?.requestQuit();
      break;
  }
}

function startDesktopIntegrations(): void {
  if (appQuitting || quitDisposing || trayService || appShortcuts) return;
  try {
    appShortcuts = createAppShortcutService({
      target: globalShortcut,
      handlers: {
        'quick-capture': () => navigateMain('/overview?capture=1')
      },
      log: (message) => console.warn(`[cotask] ${message}`)
    });
  } catch (error) {
    console.error(
      `[cotask] app shortcuts failed to start: ${error instanceof Error ? error.name : 'unknown error'}`
    );
  }
  try {
    trayService = createTrayService({
      getState: trayState,
      onAction: handleTrayAction,
      iconPath: appIconPath
    });
  } catch (error) {
    console.error(`[cotask] tray failed to start: ${error instanceof Error ? error.name : 'unknown error'}`);
  }
}

function disposeDesktopIntegrations(): void {
  if (trayService) {
    try {
      trayService.destroy();
    } catch {
      // tray teardown is best-effort during quit
    }
    trayService = null;
  }
  if (appShortcuts) {
    try {
      appShortcuts.dispose();
    } catch {
      // shortcut teardown is best-effort during quit
    }
    appShortcuts = null;
  }
}

function createAppQuitGuard(): QuitGuard {
  return createQuitGuard({
    hasRunningAgents: () => collaborationRuntime?.hasRunningAgents() ?? false,
    confirm: async () => {
      const options: Electron.MessageBoxOptions = {
        type: 'warning',
        buttons: ['取消', '仍要退出'],
        defaultId: 0,
        cancelId: 0,
        title: '仍有智能体在运行',
        message: '仍有智能体正在运行',
        detail: '退出将中断正在运行的会话，确定要退出 CoTask 吗？'
      };
      const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      return result.response === 1;
    },
    onQuit: () => {
      appQuitting = true;
      app.quit();
    }
  });
}

async function startDesktopServices(): Promise<void> {
  const dataDir = resolveDataDir({
    isPackaged: app.isPackaged,
    userDataDir: app.getPath('userData'),
    ...(process.env['COTASK_DATA_DIR'] !== undefined ? { envDataDir: process.env['COTASK_DATA_DIR'] } : {})
  });
  const database = openAppDatabase({
    dataDir,
    migrationsFolder,
    logger: { warn: (message) => console.warn(`[cotask] ${message}`) }
  });
  appDb = database;
  const settingsRepo = createSettingsRepo(database);
  const appearance = createAppearanceService({
    store: settingsRepo,
    themeSource: {
      setThemeSource: (mode) => {
        nativeTheme.themeSource = mode;
      }
    },
    broadcast: broadcastAppearance
  });
  const onboarding = createOnboardingService({ store: settingsRepo });
  onboardingService = onboarding;
  notificationService = createNotificationService({
    store: createDbNotificationStore(database),
    showSystem: showSystemNotification,
    log: (message) => console.warn(`[cotask] ${message}`)
  });
  let runtime: CollaborationRuntime | null = null;
  try {
    runtime = await createCollaborationRuntime({
      appDb: database,
      dataDir,
      isPackaged: app.isPackaged,
      mainDir: __dirname,
      ...(smokeHooks.bridge ? { smokeBridge: { outPath: smokeHooks.bridge.outPath } } : {}),
      broadcastSessionEvent,
      broadcastWorkspaceChanged,
      broadcastExternalAgentLoginEvent,
      openExternalUrl: async (url) => {
        if (!url.startsWith('https://')) {
          throw new Error('unsupported external url');
        }
        await shell.openExternal(url);
      },
      notify: (input) => {
        notificationService?.notify(input);
      },
      secretCipher: createSafeStorageCipher(safeStorage),
      log: (message) => console.warn(`[cotask] ${message}`)
    });
    collaborationRuntime = runtime;
  } catch (error) {
    console.error(
      `[cotask] collaboration runtime failed to start: ${error instanceof Error ? error.name : 'unknown error'}`
    );
  }
  const handlers: IpcHandlers = {
    [IPC_CHANNELS.appearanceGet]: () => appearance.get(),
    [IPC_CHANNELS.appearanceSet]: (patch: AppearancePatch) => appearance.set(patch),
    [IPC_CHANNELS.onboardingGet]: () => onboarding.get(),
    [IPC_CHANNELS.onboardingComplete]: async (input): Promise<OnboardingState> => {
      const state = onboarding.complete(input);
      await applyWidgetPreference(state.widgetEnabled);
      return state;
    },
    [IPC_CHANNELS.systemGetStatus]: (): SystemStatus => ({
      status: database.status,
      readonly: database.status !== 'ready',
      message: database.error
    }),
    [IPC_CHANNELS.systemGetAppInfo]: (): AppInfo => ({ version: appVersion }),
    [IPC_CHANNELS.systemCheckUpdate]: async (): Promise<CheckUpdateOutput> => {
      if (!app.isPackaged) {
        return {
          status: 'disabled',
          version: null,
          message: '开发环境未启用自动更新检查'
        };
      }
      try {
        autoUpdater.autoDownload = false;
        autoUpdater.autoInstallOnAppQuit = false;
        const result = await autoUpdater.checkForUpdates();
        const latestVersion = result?.updateInfo?.version ?? null;
        if (latestVersion && latestVersion !== appVersion) {
          return { status: 'available', version: latestVersion, message: '发现新版本' };
        }
        return { status: 'not-available', version: latestVersion, message: '当前已是最新版本' };
      } catch (error) {
        console.warn(
          `[cotask] update check failed: ${error instanceof Error ? error.name : 'unknown error'}`
        );
        return { status: 'error', version: null, message: '检查更新失败，请稍后重试' };
      }
    },
    ...(runtime ? runtime.handlers : {})
  };
  registerIpcHandlers({
    ...(isDev && rendererUrl ? { devRendererUrl: rendererUrl } : {}),
    handlers,
    onInternalError: ({ channel, error }) => {
      console.error(`[cotask] ipc ${channel} failed: ${error instanceof Error ? error.name : 'unknown error'}`);
    }
  });
}

function openMainWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow;
  }
  const win = createMainWindow({ isDev, rendererUrl, preloadPath, iconPath: appIconPath });
  mainWindow = win;
  win.on('close', (event) => {
    if (process.platform === 'darwin' || appQuitting || !quitGuard) return;
    if (quitGuard.isQuitAllowed() || !quitGuard.hasRunningAgents()) return;
    event.preventDefault();
    void quitGuard.requestQuit();
  });
  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
  return win;
}

function resolveWidgetUrl(): string {
  if (isDev && rendererUrl) {
    const base = rendererUrl.endsWith('/') ? rendererUrl : `${rendererUrl}/`;
    return new URL('widget.html', base).toString();
  }
  return 'cotask://app/widget.html';
}

async function applyWidgetPreference(enabled: boolean): Promise<void> {
  if (!appDb || appQuitting) return;
  if (enabled) {
    if (!widgetRuntime) {
      await startWidgetRuntime();
    }
    widgetRuntime?.show();
  } else {
    widgetRuntime?.hide();
  }
}

async function startWidgetRuntime(): Promise<void> {
  if (!appDb || appQuitting || widgetRuntime) return;
  if (widgetRuntimePromise) return widgetRuntimePromise;
  widgetRuntimePromise = (async () => {
    try {
      const runtime = await createWidgetRuntime({
        appDb: appDb!,
        preloadPath,
        widgetUrl: resolveWidgetUrl(),
        onOpenTask: (target: WidgetOpenTarget) => {
          if (target.taskId) {
            navigateMain(`/tasks?task=${encodeURIComponent(target.taskId)}`);
          } else if (target.sessionId) {
            navigateMain(`/sessions?session=${encodeURIComponent(target.sessionId)}`);
          }
        },
        onStateChange: () => {
          trayService?.refresh();
        },
        isAppQuitting: () => appQuitting,
        log: (message) => console.warn(`[cotask] ${message}`)
      });
      if (appQuitting) {
        runtime.destroy();
        return;
      }
      widgetRuntime = runtime;
    } catch (error) {
      console.error(`[cotask] widget runtime failed to start: ${error instanceof Error ? error.name : 'unknown error'}`);
    }
  })().finally(() => {
    widgetRuntimePromise = null;
  });
  return widgetRuntimePromise;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  void app.whenReady().then(async () => {
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null);
    }
    if (smokeHooks.dbOutPath) {
      const dbOutPath = smokeHooks.dbOutPath;
      void import('./db/db-smoke').then(({ runDbSmoke }) => runDbSmoke(dbOutPath, migrationsFolder));
      return;
    }
    if (smokeHooks.sqliteOutPath) {
      const sqliteOutPath = smokeHooks.sqliteOutPath;
      void import('./sqlite-smoke').then(({ runSqliteSmoke }) => runSqliteSmoke(sqliteOutPath));
      return;
    }
    registerAppProtocol(rendererDir);
    installSecurityPolicy(session.defaultSession, { isDev, rendererUrl });
    await startDesktopServices();
    quitGuard = createAppQuitGuard();
    const win = openMainWindow();
    win.webContents.once('did-finish-load', () => {
      const onboarding = onboardingService?.get();
      if (onboarding?.completed && onboarding.widgetEnabled) {
        void startWidgetRuntime().finally(() => {
          startDesktopIntegrations();
        });
      } else {
        startDesktopIntegrations();
      }
    });
    if (smokeHooks.update) {
      const updateConfig = smokeHooks.update;
      void import('./update-smoke').then(({ runUpdateSmoke }) => runUpdateSmoke(updateConfig));
    }
    app.on('activate', () => {
      showMainWindow();
    });
  });

  app.on('before-quit', (event) => {
    appQuitting = true;
    disposeDesktopIntegrations();
    const runtime = collaborationRuntime;
    const widget = widgetRuntime;
    if (!runtime && !widget) return;
    event.preventDefault();
    if (quitDisposing) return;
    quitDisposing = true;
    widgetRuntime = null;
    collaborationRuntime = null;
    if (widget) {
      try {
        widget.destroy();
      } catch {
        // widget teardown is best-effort during quit
      }
    }
    void (runtime ? runtime.dispose() : Promise.resolve()).catch(() => undefined).finally(() => {
      app.quit();
    });
  });

  app.on('will-quit', () => {
    disposeDesktopIntegrations();
    appDb?.close();
    appDb = null;
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
