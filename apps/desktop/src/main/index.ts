import { join } from 'node:path';
import { app, BrowserWindow, session } from 'electron';
import { registerAppProtocol } from './protocol';
import { installNavigationGuards, installSecurityPolicy } from './security';
import { createMainWindow } from './windows/main-window';

const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
const isDev = !app.isPackaged && Boolean(rendererUrl);
const rendererDir = join(__dirname, '../renderer');
const preloadPath = join(__dirname, '../preload/index.js');
const migrationsFolder = join(__dirname, '../../drizzle');

app.setName('CoTast');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.cotast.app');
}

installNavigationGuards(isDev ? rendererUrl : undefined);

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
    registerAppProtocol(rendererDir);
    installSecurityPolicy(session.defaultSession, { isDev, rendererUrl });
    createMainWindow({ isDev, rendererUrl, preloadPath });
    const updateSmokeFeed = process.env['COTAST_UPDATE_SMOKE_FEED'];
    if (updateSmokeFeed) {
      void import('./update-smoke').then(({ runUpdateSmoke }) => runUpdateSmoke(updateSmokeFeed));
    }
    const sqliteSmokeOut = process.env['COTAST_SMOKE_SQLITE_OUT'];
    if (sqliteSmokeOut) {
      void import('./sqlite-smoke').then(({ runSqliteSmoke }) => runSqliteSmoke(sqliteSmokeOut));
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow({ isDev, rendererUrl, preloadPath });
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
