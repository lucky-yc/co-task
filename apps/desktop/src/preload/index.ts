import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

export interface WidgetBridgeState {
  x?: number;
  y?: number;
  alpha: number;
  folded: boolean;
  privacy: boolean;
  clickThrough: boolean;
}

const widget = Object.freeze({
  getState: (): Promise<WidgetBridgeState> => ipcRenderer.invoke('widget:get-state') as Promise<WidgetBridgeState>,
  setFolded: (folded: boolean): void => {
    ipcRenderer.send('widget:set-folded', folded);
  },
  setPrivacy: (privacy: boolean): void => {
    ipcRenderer.send('widget:set-privacy', privacy);
  },
  setClickThrough: (enabled: boolean): void => {
    ipcRenderer.send('widget:set-click-through', enabled);
  },
  restore: (): void => {
    ipcRenderer.send('widget:restore');
  },
  onState: (listener: (state: WidgetBridgeState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: WidgetBridgeState): void => {
      listener(state);
    };
    ipcRenderer.on('widget:state', handler);
    return () => {
      ipcRenderer.removeListener('widget:state', handler);
    };
  }
});

const api = Object.freeze({
  platform: process.platform,
  versions: Object.freeze({
    electron: process.versions.electron,
    chrome: process.versions.chrome
  }),
  widget
});

contextBridge.exposeInMainWorld('api', api);
