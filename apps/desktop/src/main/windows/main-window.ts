import { BrowserWindow } from 'electron';
import { SECURE_WEB_PREFERENCES } from '../security-core';

export interface MainWindowOptions {
  isDev: boolean;
  rendererUrl?: string;
  preloadPath: string;
  iconPath?: string | null;
}

export function createMainWindow(options: MainWindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    backgroundColor: '#101114',
    title: 'CoTask',
    ...(options.iconPath ? { icon: options.iconPath } : {}),
    webPreferences: {
      preload: options.preloadPath,
      ...SECURE_WEB_PREFERENCES
    }
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  if (options.isDev && options.rendererUrl) {
    void win.loadURL(options.rendererUrl);
  } else {
    void win.loadURL('cotask://app/index.html');
  }

  return win;
}
