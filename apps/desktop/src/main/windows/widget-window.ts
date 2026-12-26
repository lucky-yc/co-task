import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { BrowserWindow, globalShortcut, ipcMain, screen, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { SECURE_WEB_PREFERENCES } from '../security-core';
import {
  WIDGET_RESTORE_ACCELERATORS,
  clampAlpha,
  defaultWidgetState,
  normalizeWidgetState,
  revalidateWidgetRect,
  resolveInitialPlacement,
  widgetSize,
  type WidgetDisplay,
  type WidgetState,
  type WidgetStateStore
} from './widget-geometry';

export {
  clampPositionToWorkArea,
  WIDGET_FOLDED_HEIGHT,
  WIDGET_FOLDED_WIDTH,
  WIDGET_HEIGHT,
  WIDGET_MAX_ALPHA,
  WIDGET_MIN_ALPHA,
  WIDGET_RESTORE_ACCELERATOR,
  WIDGET_RESTORE_ACCELERATORS,
  WIDGET_WIDTH,
  clampAlpha,
  defaultWidgetState,
  normalizeWidgetState,
  resolveInitialPlacement,
  revalidateWidgetRect,
  widgetSize
} from './widget-geometry';
export type { DisplayWorkArea, WidgetDisplay, WidgetState, WidgetStateStore } from './widget-geometry';

export interface WidgetOpenTarget {
  taskId?: string;
  sessionId?: string;
}

export interface WidgetWindowOptions {
  preloadPath: string;
  widgetUrl: string;
  statePath?: string;
  stateStore?: WidgetStateStore;
  onOpenTask?: (target: WidgetOpenTarget) => void;
  onHide?: () => void;
  onStateChange?: (state: WidgetState) => void;
  shouldAllowClose?: () => boolean;
}

export interface WidgetController {
  readonly window: BrowserWindow;
  getState(): WidgetState;
  isVisible(): boolean;
  isRestoreShortcutRegistered(): boolean;
  getRestoreAccelerator(): string | null;
  setAlpha(alpha: number): void;
  setWindowOpacity(value: number): void;
  setFolded(folded: boolean): void;
  setPrivacy(privacy: boolean): void;
  setClickThrough(enabled: boolean): void;
  setAlwaysOnTop(enabled: boolean): void;
  restoreFromClickThrough(): void;
  show(): void;
  hide(): void;
  persistState(): void;
  destroy(): void;
}

export function createFileWidgetStateStore(statePath: string): WidgetStateStore {
  return {
    load: () => {
      if (!existsSync(statePath)) return null;
      return JSON.parse(readFileSync(statePath, 'utf8')) as unknown;
    },
    save: (state: WidgetState) => {
      saveWidgetState(statePath, state);
    }
  };
}

export function loadWidgetState(statePath: string): WidgetState {
  try {
    return normalizeWidgetState(createFileWidgetStateStore(statePath).load());
  } catch {
    return defaultWidgetState();
  }
}

export function saveWidgetState(statePath: string, state: WidgetState): void {
  mkdirSync(dirname(statePath), { recursive: true });
  const normalized = normalizeWidgetState({ ...state, alpha: clampAlpha(state.alpha) });
  const tmp = `${statePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(normalized, null, 2), 'utf8');
  renameSync(tmp, statePath);
}

function currentDisplays(): WidgetDisplay[] {
  return screen.getAllDisplays().map((display) => ({ id: display.id, workArea: display.workArea }));
}

function primaryDisplayId(): number {
  try {
    return screen.getPrimaryDisplay().id;
  } catch {
    return currentDisplays()[0]?.id ?? 0;
  }
}

const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,160}$/;
const openTaskSchema = z
  .object({
    taskId: z.string().regex(ID_PATTERN).optional(),
    sessionId: z.string().regex(ID_PATTERN).optional()
  })
  .strict();

export function createWidgetWindow(options: WidgetWindowOptions): Promise<WidgetController> {
  const store = options.stateStore ?? (options.statePath ? createFileWidgetStateStore(options.statePath) : null);
  if (!store) {
    return Promise.reject(new Error('Widget state store is required'));
  }

  let loadedRaw: unknown;
  try {
    loadedRaw = store.load();
  } catch {
    loadedRaw = null;
  }
  const state = normalizeWidgetState(loadedRaw);
  const displays = currentDisplays();
  const initial = resolveInitialPlacement(state, displays, primaryDisplayId());
  state.x = initial.x;
  state.y = initial.y;
  if (initial.displayId !== null) state.displayId = initial.displayId;

  const win = new BrowserWindow({
    x: initial.x,
    y: initial.y,
    width: initial.width,
    height: initial.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: state.alwaysOnTop,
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
      ...SECURE_WEB_PREFERENCES
    }
  });

  if (state.alwaysOnTop) {
    win.setAlwaysOnTop(true, 'floating');
  } else {
    win.setAlwaysOnTop(false);
  }
  try {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {
    // Not all platforms/window managers support this hint.
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const applyWindowOpacity = (value: number): void => {
    try {
      win.setOpacity(clampAlpha(value) / 100);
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

  let moveTimer: ReturnType<typeof setTimeout> | null = null;
  let displayListenersAttached = false;
  let ipcRegistered = false;
  let allowDestroy = false;
  let destroyed = false;

  const syncBoundsToState = (): void => {
    if (win.isDestroyed()) return;
    const bounds = win.getBounds();
    state.x = bounds.x;
    state.y = bounds.y;
    try {
      state.displayId = screen.getDisplayMatching(bounds).id;
    } catch {
      // keep previous display id when display lookup fails
    }
  };
  const saveState = (): void => {
    try {
      store.save({ ...state });
    } catch {
      // Persisting state is best-effort; the widget must stay usable on a readonly database.
    }
    try {
      options.onStateChange?.({ ...state });
    } catch {
      // listener failures must not break the widget
    }
  };
  const persistState = (): void => {
    syncBoundsToState();
    saveState();
  };

  const clearMoveTimer = (): void => {
    if (moveTimer) {
      clearTimeout(moveTimer);
      moveTimer = null;
    }
  };

  const controller: WidgetController = {
    window: win,
    getState: () => ({ ...state }),
    isVisible: () => !win.isDestroyed() && win.isVisible(),
    isRestoreShortcutRegistered: () => activeAccelerator !== null,
    getRestoreAccelerator: () => activeAccelerator,
    setAlpha: (alpha: number) => {
      state.alpha = clampAlpha(alpha);
      sendState();
      persistState();
    },
    setWindowOpacity: (value: number) => {
      state.windowOpacity = clampAlpha(value);
      applyWindowOpacity(state.windowOpacity);
      sendState();
      persistState();
    },
    setFolded: (folded: boolean) => {
      state.folded = folded;
      const target = widgetSize(state);
      const bounds = win.getBounds();
      const placement = revalidateWidgetRect(
        { x: bounds.x, y: bounds.y, width: target.width, height: target.height },
        state.displayId ?? null,
        currentDisplays(),
        primaryDisplayId()
      );
      win.setResizable(true);
      win.setBounds({ x: placement.x, y: placement.y, width: target.width, height: target.height });
      win.setResizable(false);
      state.x = placement.x;
      state.y = placement.y;
      if (placement.displayId !== null) state.displayId = placement.displayId;
      sendState();
      saveState();
    },
    setPrivacy: (privacy: boolean) => {
      state.privacy = privacy;
      sendState();
      persistState();
    },
    setClickThrough: (enabled: boolean) => {
      state.clickThrough = enabled;
      if (enabled) {
        win.setIgnoreMouseEvents(true, { forward: true });
        ensureRestoreShortcut();
      } else {
        unregisterRestoreShortcut();
        win.setIgnoreMouseEvents(false);
      }
      sendState();
      persistState();
    },
    setAlwaysOnTop: (enabled: boolean) => {
      state.alwaysOnTop = enabled;
      if (enabled) {
        win.setAlwaysOnTop(true, 'floating');
      } else {
        win.setAlwaysOnTop(false);
      }
      sendState();
      persistState();
    },
    restoreFromClickThrough: () => {
      unregisterRestoreShortcut();
      if (!state.clickThrough) return;
      state.clickThrough = false;
      if (!win.isDestroyed()) {
        win.setIgnoreMouseEvents(false);
        win.show();
        sendState();
        persistState();
      }
    },
    show: () => {
      if (win.isDestroyed()) return;
      if (state.clickThrough) {
        win.setIgnoreMouseEvents(true, { forward: true });
      }
      win.show();
      sendState();
    },
    hide: () => {
      if (win.isDestroyed()) return;
      win.hide();
      persistState();
      try {
        options.onHide?.();
      } catch {
        // ignore listener errors
      }
    },
    persistState: () => {
      persistState();
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      clearMoveTimer();
      try {
        persistState();
      } catch {
        // Persisting state is best-effort during teardown.
      }
      cleanupIpc();
      unregisterRestoreShortcut();
      cleanupDisplayListeners();
      if (!win.isDestroyed()) {
        allowDestroy = true;
        win.destroy();
      }
    }
  };

  const schedulePersistOnMove = (): void => {
    clearMoveTimer();
    moveTimer = setTimeout(() => {
      moveTimer = null;
      if (!destroyed && !win.isDestroyed()) persistState();
    }, 400);
    moveTimer.unref?.();
  };
  const onDisplaysChanged = (): void => {
    if (destroyed || win.isDestroyed()) return;
    const bounds = win.getBounds();
    const placement = revalidateWidgetRect(
      { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      state.displayId ?? null,
      currentDisplays(),
      primaryDisplayId()
    );
    if (placement.x !== bounds.x || placement.y !== bounds.y) {
      win.setBounds({ x: placement.x, y: placement.y, width: bounds.width, height: bounds.height });
    }
    state.x = placement.x;
    state.y = placement.y;
    if (placement.displayId !== null) state.displayId = placement.displayId;
    sendState();
    saveState();
  };
  screen.on('display-added', onDisplaysChanged);
  screen.on('display-removed', onDisplaysChanged);
  screen.on('display-metrics-changed', onDisplaysChanged);
  displayListenersAttached = true;
  function cleanupDisplayListeners(): void {
    if (!displayListenersAttached) return;
    displayListenersAttached = false;
    screen.removeListener('display-added', onDisplaysChanged);
    screen.removeListener('display-removed', onDisplaysChanged);
    screen.removeListener('display-metrics-changed', onDisplaysChanged);
  }

  win.on('move', schedulePersistOnMove);
  win.on('close', (event) => {
    if (allowDestroy || options.shouldAllowClose?.()) {
      clearMoveTimer();
      try {
        persistState();
      } catch {
        // ignore persist errors during close
      }
      return;
    }
    event.preventDefault();
    clearMoveTimer();
    try {
      persistState();
    } catch {
      // ignore persist errors while hiding
    }
    win.hide();
    try {
      options.onHide?.();
    } catch {
      // ignore listener errors
    }
  });

  const isTrustedWidgetSender = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => {
    if (event.sender !== win.webContents) return false;
    const frame = event.senderFrame;
    if (!frame || frame !== win.webContents.mainFrame) return false;
    const url = frame.url ?? '';
    return url === options.widgetUrl || url.startsWith(`${options.widgetUrl}#`) || url.startsWith(`${options.widgetUrl}?`);
  };
  const readBoolean = (value: unknown): boolean | null => {
    const parsed = z.boolean().safeParse(value);
    return parsed.success ? parsed.data : null;
  };
  const readNumber = (value: unknown): number | null => {
    const parsed = z.number().safeParse(value);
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
  const onSetAlpha = (event: IpcMainEvent, value: unknown): void => {
    if (!isTrustedWidgetSender(event)) return;
    const alpha = readNumber(value);
    if (alpha !== null) controller.setAlpha(alpha);
  };
  const onSetWindowOpacity = (event: IpcMainEvent, value: unknown): void => {
    if (!isTrustedWidgetSender(event)) return;
    const opacity = readNumber(value);
    if (opacity !== null) controller.setWindowOpacity(opacity);
  };
  const onSetAlwaysOnTop = (event: IpcMainEvent, value: unknown): void => {
    if (!isTrustedWidgetSender(event)) return;
    const enabled = readBoolean(value);
    if (enabled !== null) controller.setAlwaysOnTop(enabled);
  };
  const onHide = (event: IpcMainEvent): void => {
    if (!isTrustedWidgetSender(event)) return;
    controller.hide();
  };
  const onRestoreClickThrough = (event: IpcMainEvent): void => {
    if (!isTrustedWidgetSender(event)) return;
    controller.restoreFromClickThrough();
  };
  const onOpenTask = (event: IpcMainEvent, value: unknown): void => {
    if (!isTrustedWidgetSender(event)) return;
    const parsed = openTaskSchema.safeParse(value);
    if (!parsed.success) return;
    if (!parsed.data.taskId && !parsed.data.sessionId) return;
    try {
      options.onOpenTask?.(parsed.data);
    } catch {
      // navigation failure must not throw inside ipcMain.on
    }
  };
  const cleanupIpc = (): void => {
    if (!ipcRegistered) return;
    ipcRegistered = false;
    ipcMain.removeHandler('widget:get-state');
    ipcMain.removeListener('widget:set-folded', onSetFolded);
    ipcMain.removeListener('widget:set-privacy', onSetPrivacy);
    ipcMain.removeListener('widget:set-click-through', onSetClickThrough);
    ipcMain.removeListener('widget:set-alpha', onSetAlpha);
    ipcMain.removeListener('widget:set-window-opacity', onSetWindowOpacity);
    ipcMain.removeListener('widget:set-always-on-top', onSetAlwaysOnTop);
    ipcMain.removeListener('widget:hide', onHide);
    ipcMain.removeListener('widget:restore', onRestoreClickThrough);
    ipcMain.removeListener('widget:open-task', onOpenTask);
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
  ipcMain.on('widget:set-alpha', onSetAlpha);
  ipcMain.on('widget:set-window-opacity', onSetWindowOpacity);
  ipcMain.on('widget:set-always-on-top', onSetAlwaysOnTop);
  ipcMain.on('widget:hide', onHide);
  ipcMain.on('widget:restore', onRestoreClickThrough);
  ipcMain.on('widget:open-task', onOpenTask);
  win.once('closed', () => {
    clearMoveTimer();
    cleanupIpc();
    unregisterRestoreShortcut();
    cleanupDisplayListeners();
  });

  return new Promise<WidgetController>((resolve, reject) => {
    let settled = false;
    const failLoad = (error: Error): void => {
      if (settled) return;
      settled = true;
      controller.destroy();
      reject(error);
    };
    win.once('ready-to-show', () => {
      if (settled) return;
      applyWindowOpacity(state.windowOpacity);
      if (state.clickThrough) {
        win.setIgnoreMouseEvents(true, { forward: true });
        ensureRestoreShortcut();
      }
      win.showInactive();
      sendState();
      saveState();
      settled = true;
      resolve(controller);
    });
    win.webContents.once('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
      failLoad(new Error(`Widget failed to load (${errorCode} ${errorDescription}): ${validatedURL}`));
    });
    win.loadURL(options.widgetUrl).catch((error: unknown) => {
      failLoad(error instanceof Error ? error : new Error(String(error)));
    });
  });
}
