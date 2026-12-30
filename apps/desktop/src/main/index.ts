import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, resolve } from 'node:path';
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
import {
  FILE_PICK_MAX_PATHS,
  IPC_CHANNELS,
  type AppInfo,
  type AppearancePatch,
  type OnboardingState,
  type SystemStatus,
  type UpdatePreferences,
  type WindowCloseResponse
} from '@cotask/core';
import { resolveAppIconPath } from './app-icon';
import { createSettingsRepo, openAppDatabase, type AppDatabase, type SettingsRepo } from './db';
import {
  broadcastAppearance,
  broadcastExternalAgentLoginEvent,
  broadcastSessionEvent,
  broadcastUpdateEvent,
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
import { createUpdateService } from './services/updates/update-service';
import { createWidgetRuntime, type WidgetRuntime } from './services/widget-runtime';
import {
  readWindowCloseBehavior,
  rememberWindowCloseBehavior,
  resolveWindowCloseIntent
} from './services/window-close';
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
let closeBehaviorStore: SettingsRepo | null = null;
let closePromptPending = false;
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

function hasTrayService(): boolean {
  return Boolean(trayService && !trayService.isDestroyed());
}

function minimizeMainWindowToTray(): void {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (!win) return;
  if (!hasTrayService()) {
    startDesktopIntegrations();
  }
  if (hasTrayService()) {
    win.hide();
    return;
  }
  if (!win.isMinimized()) win.minimize();
}

function sendWindowCloseRequest(win: BrowserWindow): void {
  if (win.isDestroyed() || win.webContents.isDestroyed()) {
    closePromptPending = false;
    appQuitting = true;
    app.quit();
    return;
  }
  closePromptPending = true;
  win.webContents.send(IPC_CHANNELS.windowCloseRequest);
}

function handleMainWindowClose(win: BrowserWindow, event: Electron.Event): void {
  if (process.platform === 'darwin' || appQuitting || !quitGuard) return;
  const behavior = closeBehaviorStore ? readWindowCloseBehavior(closeBehaviorStore) : null;
  const intent = resolveWindowCloseIntent(behavior, hasTrayService());
  if (intent === 'quit') {
    event.preventDefault();
    appQuitting = true;
    app.quit();
    return;
  }
  if (intent === 'minimize-to-tray') {
    event.preventDefault();
    minimizeMainWindowToTray();
    return;
  }
  event.preventDefault();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  sendWindowCloseRequest(win);
}

function handleWindowCloseResponse(response: WindowCloseResponse): void {
  if (response.action === 'cancel') {
    closePromptPending = false;
    return;
  }
  closePromptPending = false;
  if (response.remember && closeBehaviorStore) {
    try {
      rememberWindowCloseBehavior(closeBehaviorStore, response.action);
    } catch (error) {
      console.warn(
        `[cotask] failed to save window close behavior: ${error instanceof Error ? error.name : 'unknown error'}`
      );
    }
  }
  if (response.action === 'minimize-to-tray') {
    minimizeMainWindowToTray();
    return;
  }
  appQuitting = true;
  app.quit();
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
      appQuitting = true;
      app.quit();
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
  closeBehaviorStore = settingsRepo;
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
  const updateService = createUpdateService({
    store: settingsRepo,
    isPackaged: app.isPackaged,
    currentVersion: appVersion,
    platform: process.platform,
    arch: process.arch,
    downloadDir: join(app.getPath('temp'), 'cotask-updates'),
    openPath: (targetPath) => shell.openPath(targetPath),
    broadcast: broadcastUpdateEvent,
    log: (message) => console.warn(`[cotask] ${message}`)
  });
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
    [IPC_CHANNELS.systemGetUpdatePreferences]: () => updateService.getPreferences(),
    [IPC_CHANNELS.systemSetUpdatePreferences]: (input: UpdatePreferences) =>
      updateService.setPreferences(input),
    [IPC_CHANNELS.systemCheckUpdate]: () => updateService.checkForUpdates(),
    [IPC_CHANNELS.systemDownloadUpdate]: () => updateService.downloadUpdate(),
    [IPC_CHANNELS.systemInstallUpdate]: () => updateService.installUpdate(),
    [IPC_CHANNELS.windowCloseRespond]: (input): WindowCloseResponse => {
      handleWindowCloseResponse(input);
      return input;
    },
    [IPC_CHANNELS.filesOpen]: async (input) => {
      const target = input.path.trim();
      if (!isAbsolute(target) || target.includes('\0')) {
        return { opened: false, error: '仅支持打开本机文件。' };
      }
      const blocked = new Set([
        '.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.ps1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.lnk', '.reg', '.dll', '.sh'
      ]);
      if (blocked.has(extname(target).toLowerCase())) {
        return { opened: false, error: '出于安全考虑，不能直接打开可执行文件。' };
      }
      try {
        const stats = statSync(target);
        if (!stats.isFile()) {
          return { opened: false, error: '请选择一个文件。' };
        }
      } catch {
        return { opened: false, error: '文件不存在或已被移动。' };
      }
      const failure = await shell.openPath(target);
      return failure ? { opened: false, error: '无法用系统默认应用打开该文件。' } : { opened: true };
    },
    [IPC_CHANNELS.filesPick]: async (input) => {
      if (process.env['COTASK_E2E'] === '1') {
        const override = process.env['COTASK_E2E_FOLDER_PICK_PATH'];
        if (input.mode === 'folder' && override) {
          return { paths: [override] };
        }
        if (input.mode === 'folder') {
          return { paths: [] };
        }
      }
      const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> =
        input.mode === 'folder'
          ? input.multiple
            ? ['openDirectory', 'multiSelections']
            : ['openDirectory']
          : input.multiple
            ? ['openFile', 'multiSelections']
            : ['openFile'];
      const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const options: Electron.OpenDialogOptions = {
        properties,
        ...(input.title ? { title: input.title } : {})
      };
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options);
      return { paths: result.canceled ? [] : result.filePaths.slice(0, FILE_PICK_MAX_PATHS) };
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
    handleMainWindowClose(win, event);
  });
  win.webContents.on('did-finish-load', () => {
    if (closePromptPending && mainWindow === win) {
      sendWindowCloseRequest(win);
    }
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
