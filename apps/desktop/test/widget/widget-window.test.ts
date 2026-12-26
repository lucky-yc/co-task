import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void;

  class Emitter {
    private listeners = new Map<string, Array<{ fn: Handler; once: boolean }>>();
    on(event: string, fn: Handler) {
      const list = this.listeners.get(event) ?? [];
      list.push({ fn, once: false });
      this.listeners.set(event, list);
      return this;
    }
    once(event: string, fn: Handler) {
      const list = this.listeners.get(event) ?? [];
      list.push({ fn, once: true });
      this.listeners.set(event, list);
      return this;
    }
    removeListener(event: string, fn: Handler) {
      this.listeners.set(
        event,
        (this.listeners.get(event) ?? []).filter((entry) => entry.fn !== fn)
      );
      return this;
    }
    listenerCount(event: string) {
      return (this.listeners.get(event) ?? []).length;
    }
    emit(event: string, ...args: unknown[]) {
      const list = [...(this.listeners.get(event) ?? [])];
      for (const entry of list) {
        if (entry.once) this.removeListener(event, entry.fn);
        entry.fn(...args);
      }
      return list.length > 0;
    }
  }

  class FakeWebContents extends Emitter {
    send = vi.fn();
    setWindowOpenHandler = vi.fn();
    mainFrame: { url: string; parent: null } = { url: 'app://widget/index.html', parent: null };
  }

  class FakeBrowserWindow extends Emitter {
    static instances: FakeBrowserWindow[] = [];
    static nextLoadBehavior: 'resolve' | 'reject' = 'resolve';
    webContents = new FakeWebContents();
    destroyed = false;
    visible = false;
    bounds = { x: 100, y: 100, width: 340, height: 460 };
    opacity = 1;
    constructor() {
      super();
      FakeBrowserWindow.instances.push(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit('closed');
    }
    show() {
      this.visible = true;
    }
    showInactive() {
      this.visible = true;
    }
    hide() {
      this.visible = false;
    }
    setOpacity(value: number) {
      this.opacity = value;
    }
    setAlwaysOnTop = vi.fn();
    setVisibleOnAllWorkspaces = vi.fn();
    setIgnoreMouseEvents = vi.fn();
    setResizable = vi.fn();
    getBounds() {
      return { ...this.bounds };
    }
    setBounds(next: typeof this.bounds) {
      this.bounds = next;
    }
    loadURL(_url: string) {
      if (FakeBrowserWindow.nextLoadBehavior === 'reject') {
        return Promise.reject(new Error('loadURL rejected'));
      }
      return Promise.resolve();
    }
  }

  const ipcHandlers = new Map<string, unknown>();
  const ipcListeners = new Map<string, Set<Handler>>();
  const ipcMain = {
    handle: vi.fn((channel: string, fn: unknown) => {
      ipcHandlers.set(channel, fn);
    }),
    removeHandler: vi.fn((channel: string) => {
      ipcHandlers.delete(channel);
    }),
    on: vi.fn((channel: string, fn: Handler) => {
      const set = ipcListeners.get(channel) ?? new Set<Handler>();
      set.add(fn);
      ipcListeners.set(channel, set);
    }),
    removeListener: vi.fn((channel: string, fn: Handler) => {
      ipcListeners.get(channel)?.delete(fn);
    })
  };

  const display = { id: 7, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const screen = Object.assign(new Emitter(), {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getDisplayMatching: () => display
  });

  const globalShortcut = {
    register: vi.fn(() => true),
    unregister: vi.fn(),
    isRegistered: vi.fn(() => false)
  };

  return {
    FakeBrowserWindow,
    ipcHandlers,
    ipcListeners,
    ipcMain,
    screen,
    globalShortcut
  };
});

vi.mock('electron', () => ({
  BrowserWindow: harness.FakeBrowserWindow,
  ipcMain: harness.ipcMain,
  screen: harness.screen,
  globalShortcut: harness.globalShortcut
}));

import { createWidgetWindow } from '../../src/main/windows/widget-window';

function createStore() {
  return { load: () => null, save: vi.fn() };
}

function createOptions() {
  return {
    preloadPath: 'preload.js',
    widgetUrl: 'app://widget/index.html',
    stateStore: createStore()
  };
}

function expectResourcesCleaned(): void {
  expect(harness.ipcHandlers.size).toBe(0);
  for (const listeners of harness.ipcListeners.values()) {
    expect(listeners.size).toBe(0);
  }
  expect(harness.screen.listenerCount('display-added')).toBe(0);
  expect(harness.screen.listenerCount('display-removed')).toBe(0);
  expect(harness.screen.listenerCount('display-metrics-changed')).toBe(0);
}

describe('desktop: widget window lifecycle', () => {
  beforeEach(() => {
    harness.FakeBrowserWindow.instances = [];
    harness.FakeBrowserWindow.nextLoadBehavior = 'resolve';
    harness.ipcHandlers.clear();
    harness.ipcListeners.clear();
    harness.globalShortcut.register.mockClear();
    harness.globalShortcut.unregister.mockClear();
  });

  it('destroys the window and cleans up when loading fails with did-fail-load', async () => {
    const options = createOptions();
    const promise = createWidgetWindow(options);
    const win = harness.FakeBrowserWindow.instances[0];
    expect(win).toBeDefined();
    await Promise.resolve();

    win?.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', options.widgetUrl);

    await expect(promise).rejects.toThrow('Widget failed to load');
    expect(win?.destroyed).toBe(true);
    expectResourcesCleaned();
  });

  it('rejects and cleans up when loadURL rejects, ignoring a later ready-to-show', async () => {
    harness.FakeBrowserWindow.nextLoadBehavior = 'reject';
    const options = createOptions();
    const promise = createWidgetWindow(options);
    const win = harness.FakeBrowserWindow.instances[0];

    await expect(promise).rejects.toThrow('loadURL rejected');
    expect(win?.destroyed).toBe(true);
    expectResourcesCleaned();

    const saveCalls = options.stateStore.save.mock.calls.length;
    win?.emit('ready-to-show');
    expect(win?.visible).toBe(false);
    expect(options.stateStore.save).toHaveBeenCalledTimes(saveCalls);
  });

  it('resolves on ready-to-show and releases resources on destroy', async () => {
    const options = createOptions();
    const promise = createWidgetWindow(options);
    const win = harness.FakeBrowserWindow.instances[0];
    expect(win).toBeDefined();
    expect(harness.ipcHandlers.size).toBeGreaterThan(0);

    win?.emit('ready-to-show');
    const controller = await promise;
    expect(win?.visible).toBe(true);
    expect(options.stateStore.save).toHaveBeenCalledTimes(1);

    controller.destroy();
    expect(win?.destroyed).toBe(true);
    expectResourcesCleaned();
  });

  it('accepts widget IPC only from the trusted top-level widget frame', async () => {
    const options = createOptions();
    const promise = createWidgetWindow(options);
    const win = harness.FakeBrowserWindow.instances[0]!;
    win.emit('ready-to-show');
    const controller = await promise;
    const webContents = win.webContents;
    webContents.mainFrame.url = `${options.widgetUrl}?transparent=1`;
    const handler = harness.ipcHandlers.get('widget:get-state') as (event: unknown) => unknown;

    expect(handler({ sender: webContents, senderFrame: webContents.mainFrame })).toMatchObject({
      folded: false
    });
    expect(() => handler({ sender: webContents, senderFrame: { url: options.widgetUrl } })).toThrow(
      /untrusted sender/
    );
    expect(() => handler({ sender: {}, senderFrame: webContents.mainFrame })).toThrow(
      /untrusted sender/
    );
    expect(() =>
      handler({ sender: webContents, senderFrame: { url: `${options.widgetUrl}.evil` } })
    ).toThrow(/untrusted sender/);

    const setFolded = [...(harness.ipcListeners.get('widget:set-folded') ?? [])][0]!;
    const savesBefore = options.stateStore.save.mock.calls.length;
    setFolded({ sender: webContents, senderFrame: { url: options.widgetUrl } }, true);
    expect(controller.getState().folded).toBe(false);
    expect(options.stateStore.save).toHaveBeenCalledTimes(savesBefore);

    setFolded({ sender: webContents, senderFrame: webContents.mainFrame }, true);
    expect(controller.getState().folded).toBe(true);
    expect(options.stateStore.save).toHaveBeenCalledTimes(savesBefore + 1);

    controller.destroy();
  });
});
