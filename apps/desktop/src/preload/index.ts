import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

export interface WidgetBridgeState {
  x?: number;
  y?: number;
  alpha: number;
  folded: boolean;
  privacy: boolean;
  clickThrough: boolean;
}

export type AppearanceMode = 'light' | 'dark' | 'system';
export type AppearanceAccent = 'jade' | 'amber' | 'ink' | 'crimson' | 'violet';

export interface AppearanceState {
  mode: AppearanceMode;
  accent: AppearanceAccent;
}

export interface AppearancePatch {
  mode?: AppearanceMode;
  accent?: AppearanceAccent;
}

export interface SystemStatus {
  status: 'ready' | 'readonly' | 'unavailable';
  readonly: boolean;
  message: string | null;
}

type IpcResult<T> =
  | {
      ok: true;
      data: T;
    }
  | {
      ok: false;
      error: { code: string; message: string; details?: Record<string, unknown> };
    };

const CHANNELS = {
  appearanceGet: 'appearance:get',
  appearanceSet: 'appearance:set',
  appearanceChanged: 'appearance:changed',
  systemGetStatus: 'system:get-status'
} as const;

async function invoke<T>(channel: string, input?: unknown): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, input)) as IpcResult<T>;
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.data;
}

const appearance = Object.freeze({
  get: (): Promise<AppearanceState> => invoke<AppearanceState>(CHANNELS.appearanceGet, undefined),
  set: (patch: AppearancePatch): Promise<AppearanceState> =>
    invoke<AppearanceState>(CHANNELS.appearanceSet, patch),
  onChanged: (listener: (state: AppearanceState) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, state: AppearanceState): void => {
      listener(state);
    };
    ipcRenderer.on(CHANNELS.appearanceChanged, handler);
    return () => {
      ipcRenderer.removeListener(CHANNELS.appearanceChanged, handler);
    };
  }
});

const system = Object.freeze({
  getStatus: (): Promise<SystemStatus> => invoke<SystemStatus>(CHANNELS.systemGetStatus, undefined)
});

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
  widget,
  appearance,
  system
});

contextBridge.exposeInMainWorld('api', api);
