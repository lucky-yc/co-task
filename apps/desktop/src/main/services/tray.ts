import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron';
import { buildTrayMenuModel, type TrayMenuAction, type TrayMenuState } from './tray-menu';

export const TRAY_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAkElEQVR42mNgGIxAqSD0Py0w0Rbrt6bRBON1CK0tJ+gIeliO7IgBsxyrI0YdMKwdAAID5gBcltPFAfgsp7kDCFlOUwcQYznNHECs5UPLAcQaSorlJIcAIcNJtZysKMBlCTmWk50G0C0j13KKEiHMUkospzgXUGr5aHU86oDB54ABb5YPio7JgHfNBkXndCAAAMSuKaDc64EJAAAAAElFTkSuQmCC';

export interface TrayServiceOptions {
  getState: () => TrayMenuState;
  onAction: (action: TrayMenuAction) => void;
}

export interface TrayService {
  refresh(): void;
  destroy(): void;
  isDestroyed(): boolean;
}

function createTrayIcon(): Electron.NativeImage {
  const image = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
  return process.platform === 'win32' ? image.resize({ width: 16, height: 16 }) : image;
}

export function createTrayService(options: TrayServiceOptions): TrayService {
  const tray = new Tray(createTrayIcon());
  tray.setToolTip('CoTast');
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
