import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { app, BrowserWindow, nativeTheme, session } from 'electron';
import { IPC_CHANNELS, type AppearancePatch, type SystemStatus } from '@cotast/core';
import { createSettingsRepo, openAppDatabase, type AppDatabase } from './db';
import { broadcastAppearance, registerIpcHandlers } from './ipc/register';
import type { IpcHandlers } from './ipc/router';
import { resolveDataDir } from './paths';
import { registerAppProtocol } from './protocol';
import { installNavigationGuards, installSecurityPolicy } from './security';
import { createAppearanceService } from './services/appearance';
import { createMainWindow } from './windows/main-window';

const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
const isDev = !app.isPackaged && Boolean(rendererUrl);
const rendererDir = join(__dirname, '../renderer');
const preloadPath = join(__dirname, '../preload/index.js');
const migrationsFolder = join(__dirname, '../../drizzle');

let appDb: AppDatabase | null = null;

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

function startDesktopServices(): void {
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
  const handlers: IpcHandlers = {
    [IPC_CHANNELS.appearanceGet]: () => appearance.get(),
    [IPC_CHANNELS.appearanceSet]: (patch: AppearancePatch) => appearance.set(patch),
    [IPC_CHANNELS.systemGetStatus]: (): SystemStatus => ({
      status: database.status,
      readonly: database.status !== 'ready',
      message: database.error
    })
  };
  registerIpcHandlers({
    ...(isDev && rendererUrl ? { devRendererUrl: rendererUrl } : {}),
    handlers,
    onInternalError: ({ channel, error }) => {
      console.error(`[cotast] ipc ${channel} failed: ${error instanceof Error ? error.name : 'unknown error'}`);
    }
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  void app.whenReady().then(() => {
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
    startDesktopServices();
    createMainWindow({ isDev, rendererUrl, preloadPath });
    const updateSmokeFeed = process.env['COTAST_UPDATE_SMOKE_FEED'];
    if (updateSmokeFeed) {
      void import('./update-smoke').then(({ runUpdateSmoke }) => runUpdateSmoke(updateSmokeFeed));
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow({ isDev, rendererUrl, preloadPath });
      }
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
