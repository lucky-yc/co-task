import { BrowserWindow } from 'electron';

export interface MainWindowOptions {
  isDev: boolean;
  rendererUrl?: string;
  preloadPath: string;
}

export function createMainWindow(options: MainWindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    backgroundColor: '#101114',
    title: 'CoTast',
    webPreferences: {
      preload: options.preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false
    }
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  if (options.isDev && options.rendererUrl) {
    void win.loadURL(options.rendererUrl);
  } else {
    void win.loadURL('cotast://app/index.html');
  }

  return win;
}
