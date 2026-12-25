import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { BrowserWindow, globalShortcut, ipcMain, screen, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';

export const WIDGET_WIDTH = 340;
export const WIDGET_HEIGHT = 460;
export const WIDGET_FOLDED_WIDTH = 220;
export const WIDGET_FOLDED_HEIGHT = 44;
export const WIDGET_MIN_ALPHA = 20;
export const WIDGET_MAX_ALPHA = 100;
export const WIDGET_RESTORE_ACCELERATOR = 'CommandOrControl+Alt+Shift+P';
export const WIDGET_RESTORE_ACCELERATORS = [WIDGET_RESTORE_ACCELERATOR, 'Alt+Shift+P'] as const;

const widgetStateSchema = z.object({
  x: z.number().int().optional(),
  y: z.number().int().optional(),
  alpha: z.number().default(90),
  folded: z.boolean().default(false),
  privacy: z.boolean().default(false),
  clickThrough: z.boolean().default(false)
});

export type WidgetState = {
  x?: number;
  y?: number;
  alpha: number;
  folded: boolean;
  privacy: boolean;
  clickThrough: boolean;
};

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WidgetWindowOptions {
  preloadPath: string;
  statePath: string;
  widgetUrl: string;
}

export interface WidgetController {
  readonly window: BrowserWindow;
  getState(): WidgetState;
  isRestoreShortcutRegistered(): boolean;
  getRestoreAccelerator(): string | null;
  setAlpha(alpha: number): void;
  setFolded(folded: boolean): void;
  setPrivacy(privacy: boolean): void;
  setClickThrough(enabled: boolean): void;
  restoreFromClickThrough(): void;
  persistState(): void;
  destroy(): void;
}

export function defaultWidgetState(): WidgetState {
  return { alpha: 90, folded: false, privacy: false, clickThrough: false };
}

export function clampAlpha(alpha: number): number {
  if (!Number.isFinite(alpha)) return WIDGET_MIN_ALPHA;
  return Math.min(WIDGET_MAX_ALPHA, Math.max(WIDGET_MIN_ALPHA, Math.round(alpha)));
}

export function loadWidgetState(statePath: string): WidgetState {
  try {
    if (!existsSync(statePath)) return defaultWidgetState();
    const raw: unknown = JSON.parse(readFileSync(statePath, 'utf8'));
    const parsed = widgetStateSchema.safeParse(raw);
    if (!parsed.success) return defaultWidgetState();
    const data = parsed.data;
    return {
      ...(data.x !== undefined ? { x: data.x } : {}),
      ...(data.y !== undefined ? { y: data.y } : {}),
      alpha: clampAlpha(data.alpha),
      folded: data.folded,
      privacy: data.privacy,
      clickThrough: data.clickThrough
    };
  } catch {
    return defaultWidgetState();
  }
}

export function saveWidgetState(statePath: string, state: WidgetState): void {
  mkdirSync(dirname(statePath), { recursive: true });
  const normalized: WidgetState = { ...state, alpha: clampAlpha(state.alpha) };
  const tmp = `${statePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(normalized, null, 2), 'utf8');
  renameSync(tmp, statePath);
}

export function clampPositionToWorkArea(
  x: number,
  y: number,
  width: number,
  height: number,
  workAreas: DisplayWorkArea[]
): { x: number; y: number } {
  if (workAreas.length === 0) return { x, y };
  let best = workAreas[0] as DisplayWorkArea;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const area of workAreas) {
    const cx = Math.max(area.x, Math.min(x, area.x + area.width));
    const cy = Math.max(area.y, Math.min(y, area.y + area.height));
    const dist = (cx - x) ** 2 + (cy - y) ** 2;
    if (dist < bestDist) {
      bestDist = dist;
      best = area;
    }
  }
  const maxX = best.x + Math.max(0, best.width - width);
  const maxY = best.y + Math.max(0, best.height - height);
  return {
    x: Math.min(Math.max(x, best.x), maxX),
    y: Math.min(Math.max(y, best.y), maxY)
  };
}

export function widgetSize(state: Pick<WidgetState, 'folded'>): { width: number; height: number } {
  return state.folded
    ? { width: WIDGET_FOLDED_WIDTH, height: WIDGET_FOLDED_HEIGHT }
    : { width: WIDGET_WIDTH, height: WIDGET_HEIGHT };
}

export function createWidgetWindow(options: WidgetWindowOptions): Promise<WidgetController> {
  const state = loadWidgetState(options.statePath);
  const workAreas = screen.getAllDisplays().map((display) => display.workArea);
  const size = widgetSize(state);
  const primaryArea = screen.getPrimaryDisplay().workArea;
  const defaultX = primaryArea.x + primaryArea.width - size.width - 24;
  const defaultY = primaryArea.y + primaryArea.height - size.height - 48;
  const hasSavedPosition = state.x !== undefined && state.y !== undefined;
  const position = clampPositionToWorkArea(
    hasSavedPosition ? (state.x as number) : defaultX,
    hasSavedPosition ? (state.y as number) : defaultY,
    size.width,
    size.height,
    workAreas
  );

  const win = new BrowserWindow({
    x: position.x,
    y: position.y,
    width: size.width,
    height: size.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    title: 'CoTast 待办',
    webPreferences: {
      preload: options.preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false
    }
  });

  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const applyOpacity = (alpha: number): void => {
    try {
      win.setOpacity(clampAlpha(alpha) / 100);
    } catch {
      // Opacity is best-effort on platforms/window managers that reject it.
    }
  };

  let activeAccelerator: string | null = null;
  const unregisterRestoreShortcut = (): void => {
    if (!activeAccelerator) return;
    try {
      globalShortcut.unregister(activeAccelerator);
    } catch {
      // ignore unregister failures during teardown
    }
    activeAccelerator = null;
  };
  const ensureRestoreShortcut = (): void => {
    if (activeAccelerator) return;
    for (const candidate of WIDGET_RESTORE_ACCELERATORS) {
      try {
        const registered = globalShortcut.register(candidate, () => {
          controller.restoreFromClickThrough();
        });
        if (registered && globalShortcut.isRegistered(candidate)) {
          activeAccelerator = candidate;
          return;
        }
        if (registered) {
          globalShortcut.unregister(candidate);
        }
      } catch {
        // try next candidate
      }
    }
  };

  const sendState = (): void => {
    if (!win.isDestroyed()) {
      win.webContents.send('widget:state', { ...state });
    }
  };

  const controller: WidgetController = {
    window: win,
    getState: () => ({ ...state }),
    isRestoreShortcutRegistered: () => activeAccelerator !== null,
    getRestoreAccelerator: () => activeAccelerator,
    setAlpha: (alpha: number) => {
      state.alpha = clampAlpha(alpha);
      applyOpacity(state.alpha);
      sendState();
    },
    setFolded: (folded: boolean) => {
      state.folded = folded;
      const target = widgetSize(state);
      const [currentX, currentY] = win.getPosition();
      const bounds = win.getBounds();
      const nextX = currentX ?? bounds.x;
      const nextY = currentY ?? bounds.y;
      win.setResizable(true);
      win.setBounds({ x: nextX, y: nextY, width: target.width, height: target.height });
      win.setResizable(false);
      sendState();
    },
    setPrivacy: (privacy: boolean) => {
      state.privacy = privacy;
      sendState();
    },
    setClickThrough: (enabled: boolean) => {
      state.clickThrough = enabled;
      if (enabled) {
        win.setIgnoreMouseEvents(true, { forward: true });
        ensureRestoreShortcut();
      } else {
        win.setIgnoreMouseEvents(false);
      }
      sendState();
    },
    restoreFromClickThrough: () => {
      unregisterRestoreShortcut();
      if (!state.clickThrough) return;
      state.clickThrough = false;
      if (!win.isDestroyed()) {
        win.setIgnoreMouseEvents(false);
        win.show();
        win.webContents.send('widget:state', { ...state });
      }
    },
    persistState: () => {
      if (!win.isDestroyed()) {
        const bounds = win.getBounds();
        if (!state.folded) {
          state.x = bounds.x;
          state.y = bounds.y;
        }
      }
      saveWidgetState(options.statePath, state);
    },
    destroy: () => {
      if (moveTimer) {
        clearTimeout(moveTimer);
        moveTimer = null;
      }
      try {
        controller.persistState();
      } catch {
        // Persisting state is best-effort during teardown.
      }
      cleanupIpc();
      unregisterRestoreShortcut();
      if (!win.isDestroyed()) {
        win.destroy();
      }
    }
  };

  let moveTimer: ReturnType<typeof setTimeout> | null = null;
  const schedulePersistOnMove = (): void => {
    if (moveTimer) clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      moveTimer = null;
      if (!win.isDestroyed()) controller.persistState();
    }, 400);
    moveTimer.unref?.();
  };
  win.on('move', schedulePersistOnMove);
  win.on('close', () => {
    if (moveTimer) {
      clearTimeout(moveTimer);
      moveTimer = null;
    }
    try {
      controller.persistState();
    } catch {
      // Persisting state is best-effort while closing.
    }
  });

  let ipcRegistered = false;
  const isTrustedWidgetSender = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => {
    if (event.sender !== win.webContents) return false;
    const url = event.senderFrame?.url ?? '';
    return url === options.widgetUrl || url.startsWith(`${options.widgetUrl}#`) || url.startsWith(`${options.widgetUrl}?`);
  };
  const readBoolean = (value: unknown): boolean | null => {
    const parsed = z.boolean().safeParse(value);
    return parsed.success ? parsed.data : null;
  };
  const onSetFolded = (event: IpcMainEvent, value: unknown): void => {
    if (!isTrustedWidgetSender(event)) return;
    const folded = readBoolean(value);
    if (folded !== null) controller.setFolded(folded);
  };
  const onSetPrivacy = (event: IpcMainEvent, value: unknown): void => {
    if (!isTrustedWidgetSender(event)) return;
    const privacy = readBoolean(value);
    if (privacy !== null) controller.setPrivacy(privacy);
  };
  const onSetClickThrough = (event: IpcMainEvent, value: unknown): void => {
    if (!isTrustedWidgetSender(event)) return;
    const enabled = readBoolean(value);
    if (enabled !== null) controller.setClickThrough(enabled);
  };
  const onRestoreClickThrough = (event: IpcMainEvent): void => {
    if (!isTrustedWidgetSender(event)) return;
    controller.restoreFromClickThrough();
  };
  const cleanupIpc = (): void => {
    if (!ipcRegistered) return;
    ipcRegistered = false;
    ipcMain.removeHandler('widget:get-state');
    ipcMain.removeListener('widget:set-folded', onSetFolded);
    ipcMain.removeListener('widget:set-privacy', onSetPrivacy);
    ipcMain.removeListener('widget:set-click-through', onSetClickThrough);
    ipcMain.removeListener('widget:restore', onRestoreClickThrough);
  };
  ipcRegistered = true;
  ipcMain.handle('widget:get-state', (event: IpcMainInvokeEvent) => {
    if (!isTrustedWidgetSender(event)) {
      throw new Error('widget IPC rejected: untrusted sender');
    }
    return { ...state };
  });
  ipcMain.on('widget:set-folded', onSetFolded);
  ipcMain.on('widget:set-privacy', onSetPrivacy);
  ipcMain.on('widget:set-click-through', onSetClickThrough);
  ipcMain.on('widget:restore', onRestoreClickThrough);
  win.once('closed', () => {
    if (moveTimer) {
      clearTimeout(moveTimer);
      moveTimer = null;
    }
    cleanupIpc();
    unregisterRestoreShortcut();
  });

  return new Promise<WidgetController>((resolve, reject) => {
    let settled = false;
    win.once('ready-to-show', () => {
      applyOpacity(state.alpha);
      if (state.clickThrough) {
        win.setIgnoreMouseEvents(true, { forward: true });
        ensureRestoreShortcut();
      }
      win.showInactive();
      sendState();
      if (!settled) {
        settled = true;
        resolve(controller);
      }
    });
    win.webContents.once('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
      if (!settled) {
        settled = true;
        reject(new Error(`Widget failed to load (${errorCode} ${errorDescription}): ${validatedURL}`));
      }
    });
    void win.loadURL(options.widgetUrl);
  });
}
