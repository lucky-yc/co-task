import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron';
import { buildTrayMenuModel, type TrayMenuAction, type TrayMenuState } from './tray-menu';

export interface TrayServiceOptions {
  getState: () => TrayMenuState;
  onAction: (action: TrayMenuAction) => void;
  iconPath?: string | null;
}

export interface TrayService {
  refresh(): void;
  destroy(): void;
  isDestroyed(): boolean;
}

function createTrayIcon(iconPath: string | null | undefined): Electron.NativeImage {
  const image = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  if (image.isEmpty()) return image;
  const size = process.platform === 'win32' ? 16 : 32;
  return image.resize({ width: size, height: size });
}

export function createTrayService(options: TrayServiceOptions): TrayService {
  const tray = new Tray(createTrayIcon(options.iconPath));
  tray.setToolTip('CoTask');
  let state: TrayMenuState = options.getState();

  const buildTemplate = (current: TrayMenuState): MenuItemConstructorOptions[] =>
    buildTrayMenuModel(current).map((item) => {
      if (item.type === 'separator') {
        return { type: 'separator' };
      }
      const action = item.action;
      return {
        label: item.label,
        enabled: item.enabled ?? true,
        click: () => {
          if (action) options.onAction(action);
        }
      };
    });

  const refresh = (): void => {
    if (tray.isDestroyed()) return;
    state = options.getState();
    tray.setContextMenu(Menu.buildFromTemplate(buildTemplate(state)));
  };

  refresh();
  if (process.platform !== 'darwin') {
    tray.on('click', () => options.onAction('show-main'));
    tray.on('double-click', () => options.onAction('show-main'));
  }

  return {
    refresh,
    destroy: () => {
      if (!tray.isDestroyed()) tray.destroy();
    },
    isDestroyed: () => tray.isDestroyed()
  };
}
