import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { app, nativeTheme, session, type BrowserWindow } from 'electron';
import { IPC_CHANNELS, type AppearancePatch, type SystemStatus } from '@cotast/core';
import { createSettingsRepo, openAppDatabase, type AppDatabase } from './db';
import { broadcastAppearance, broadcastSessionEvent, broadcastWorkspaceChanged, registerIpcHandlers } from './ipc/register';
import type { IpcHandlers } from './ipc/router';
import { resolveDataDir } from './paths';
import { registerAppProtocol } from './protocol';
import { installNavigationGuards, installSecurityPolicy } from './security';
import { createAppearanceService } from './services/appearance';
import { createCollaborationRuntime, type CollaborationRuntime } from './services/collaboration-runtime';
import { createWidgetRuntime, type WidgetRuntime } from './services/widget-runtime';
import { createMainWindow } from './windows/main-window';
import type { WidgetOpenTarget } from './windows/widget-window';

const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
const isDev = !app.isPackaged && Boolean(rendererUrl);
const rendererDir = join(__dirname, '../renderer');
const preloadPath = join(__dirname, '../preload/index.js');
const migrationsFolder = join(__dirname, '../../drizzle');

let appDb: AppDatabase | null = null;
let collaborationRuntime: CollaborationRuntime | null = null;
let widgetRuntime: WidgetRuntime | null = null;
let mainWindow: BrowserWindow | null = null;
let quitDisposing = false;

app.setName('CoTast');
if (!app.isPackaged) {
  const isolatedDataDir = process.env['COTAST_DATA_DIR']?.trim();
  if (isolatedDataDir) {
    const resolved = resolve(isolatedDataDir);
    mkdirSync(resolved, { recursive: true });
    app.setPath('userData', resolved);
  }
}
if (process.platform === 'win32') {
  app.setAppUserModelId('com.cotast.app');
}

installNavigationGuards(isDev ? rendererUrl : undefined);

async function startDesktopServices(): Promise<void> {
  const dataDir = resolveDataDir({
    isPackaged: app.isPackaged,
    userDataDir: app.getPath('userData'),
    ...(process.env['COTAST_DATA_DIR'] !== undefined ? { envDataDir: process.env['COTAST_DATA_DIR'] } : {})
  });
  const database = openAppDatabase({
    dataDir,
    migrationsFolder,
    logger: { warn: (message) => console.warn(`[cotast] ${message}`) }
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
  let runtime: CollaborationRuntime | null = null;
  try {
    runtime = await createCollaborationRuntime({
      appDb: database,
      dataDir,
      isPackaged: app.isPackaged,
      mainDir: __dirname,
      broadcastSessionEvent,
      broadcastWorkspaceChanged,
      log: (message) => console.warn(`[cotast] ${message}`)
    });
    collaborationRuntime = runtime;
  } catch (error) {
    console.error(
      `[cotast] collaboration runtime failed to start: ${error instanceof Error ? error.name : 'unknown error'}`
    );
  }
  const handlers: IpcHandlers = {
    [IPC_CHANNELS.appearanceGet]: () => appearance.get(),
    [IPC_CHANNELS.appearanceSet]: (patch: AppearancePatch) => appearance.set(patch),
    [IPC_CHANNELS.systemGetStatus]: (): SystemStatus => ({
      status: database.status,
      readonly: database.status !== 'ready',
      message: database.error
    }),
    ...(runtime ? runtime.handlers : {})
  };
  registerIpcHandlers({
    ...(isDev && rendererUrl ? { devRendererUrl: rendererUrl } : {}),
    handlers,
    onInternalError: ({ channel, error }) => {
      console.error(`[cotast] ipc ${channel} failed: ${error instanceof Error ? error.name : 'unknown error'}`);
    }
  });
}

function openMainWindow(): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow;
  }
  const win = createMainWindow({ isDev, rendererUrl, preloadPath });
  mainWindow = win;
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

function navigateMain(path: string): void {
  const win = openMainWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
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

function resolveWidgetUrl(): string {
  if (isDev && rendererUrl) {
    const base = rendererUrl.endsWith('/') ? rendererUrl : `${rendererUrl}/`;
    return new URL('widget.html', base).toString();
  }
  return 'cotast://app/widget.html';
}

async function startWidgetRuntime(): Promise<void> {
  if (!appDb) return;
  try {
    widgetRuntime = await createWidgetRuntime({
      appDb,
      preloadPath,
      widgetUrl: resolveWidgetUrl(),
      onOpenTask: (target: WidgetOpenTarget) => {
        if (target.taskId) {
          navigateMain(`/tasks?task=${encodeURIComponent(target.taskId)}`);
        } else if (target.sessionId) {
          navigateMain(`/sessions?session=${encodeURIComponent(target.sessionId)}`);
        }
      },
      log: (message) => console.warn(`[cotast] ${message}`)
    });
  } catch (error) {
    console.error(`[cotast] widget runtime failed to start: ${error instanceof Error ? error.name : 'unknown error'}`);
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = openMainWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  void app.whenReady().then(async () => {
    const dbSmokeOut = process.env['COTAST_SMOKE_DB_OUT'];
    if (dbSmokeOut) {
      void import('./db/db-smoke').then(({ runDbSmoke }) => runDbSmoke(dbSmokeOut, migrationsFolder));
      return;
    }
    const sqliteSmokeOut = process.env['COTAST_SMOKE_SQLITE_OUT'];
    if (sqliteSmokeOut) {
      void import('./sqlite-smoke').then(({ runSqliteSmoke }) => runSqliteSmoke(sqliteSmokeOut));
      return;
    }
    registerAppProtocol(rendererDir);
    installSecurityPolicy(session.defaultSession, { isDev, rendererUrl });
    await startDesktopServices();
    const win = openMainWindow();
    win.webContents.once('did-finish-load', () => {
      void startWidgetRuntime();
    });
    const updateSmokeFeed = process.env['COTAST_UPDATE_SMOKE_FEED'];
    if (updateSmokeFeed) {
      void import('./update-smoke').then(({ runUpdateSmoke }) => runUpdateSmoke(updateSmokeFeed));
    }
    app.on('activate', () => {
      const current = openMainWindow();
      if (current.isMinimized()) current.restore();
      current.show();
      current.focus();
    });
  });

  app.on('before-quit', (event) => {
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
    appDb?.close();
    appDb = null;
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
