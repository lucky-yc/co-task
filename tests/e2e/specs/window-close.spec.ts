import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  cleanupDataDir,
  createIsolatedDataDir,
  desktopRequire,
  launchElectron
} from './support/launch';

const CLOSE_DIALOG = '[data-testid="window-close-dialog"]';
const CLOSE_BEHAVIOR_KEY = 'window.close-behavior';

interface SqliteHandle {
  prepare(sql: string): { get(...params: unknown[]): unknown };
  close(): void;
}

function readSetting(dataDir: string, key: string): unknown {
  const Database = desktopRequire('better-sqlite3') as new (
    file: string,
    options?: { readonly?: boolean }
  ) => SqliteHandle;
  const db = new Database(path.join(dataDir, 'cotask.db'), { readonly: true });
  try {
    const row = db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key) as
      | { value_json: string }
      | undefined;
    return row ? JSON.parse(row.value_json) : undefined;
  } finally {
    db.close();
  }
}

interface MainWindowState {
  visible: boolean;
  minimized: boolean;
  destroyed: boolean;
}

interface ComputedStyleLike {
  backgroundColor: string;
  color: string;
}

interface StyleProbeElement {
  style: { color: string };
  remove(): void;
}

interface DialogProbeElement {
  appendChild(child: StyleProbeElement): void;
}

interface DocumentLike {
  querySelector(selector: string): DialogProbeElement | null;
  createElement(tagName: string): StyleProbeElement;
  body: DialogProbeElement;
}

interface WindowLike {
  document: DocumentLike;
  getComputedStyle(element: unknown): ComputedStyleLike;
}

async function getMainWindowId(app: ElectronApplication): Promise<number> {
  return app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
    if (!win) {
      throw new Error('main window not found');
    }
    return win.id;
  });
}

async function triggerMainWindowClose(
  app: ElectronApplication,
  windowId: number,
  options: { allowExit?: boolean } = {}
): Promise<void> {
  const operation = app.evaluate(({ BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id);
    if (!win || win.isDestroyed()) {
      throw new Error('main window unavailable');
    }
    win.close();
  }, windowId);
  if (options.allowExit) {
    await operation.catch(() => undefined);
    return;
  }
  await operation;
}

async function readMainWindowState(
  app: ElectronApplication,
  windowId: number
): Promise<MainWindowState> {
  return app.evaluate(({ BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id);
    if (!win || win.isDestroyed()) {
      return { visible: false, minimized: false, destroyed: true };
    }
    return { visible: win.isVisible(), minimized: win.isMinimized(), destroyed: false };
  }, windowId);
}

async function restoreMainWindow(app: ElectronApplication, windowId: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id);
    if (!win || win.isDestroyed()) {
      return;
    }
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
  }, windowId);
}

async function waitForMainWindowHidden(app: ElectronApplication, windowId: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const state = await readMainWindowState(app, windowId);
        return !state.destroyed && (!state.visible || state.minimized);
      },
      { timeout: 10_000 }
    )
    .toBe(true);
}

async function waitForShell(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
}

test.describe('主窗口关闭确认', () => {
  let app: ElectronApplication | undefined;
  let dataDir = '';

  test.afterEach(async () => {
    await app?.close().catch(() => undefined);
    app = undefined;
    if (dataDir) {
      cleanupDataDir(dataDir);
      dataDir = '';
    }
  });

  test('弹出关闭确认，取消、Esc 与未勾选的托盘最小化都不会被记住', async () => {
    dataDir = createIsolatedDataDir('cotask-e2e-window-close');
    const launched = await launchElectron(dataDir, {}, { widgetEnabled: false });
    app = launched.app;
    const page = launched.page;
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
    });
    page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
    await waitForShell(page);
    const windowId = await getMainWindowId(app);

    const dialog = page.locator(CLOSE_DIALOG);
    await triggerMainWindowClose(app, windowId);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '关闭 CoTask 窗口？' })).toBeVisible();
    await expect(dialog).toContainText(
      '最小化到托盘后，智能体和后台任务会继续运行；退出应用会停止正在进行的工作。'
    );
    await expect(dialog.getByTestId('window-close-cancel')).toHaveText('取消');
    await expect(dialog.getByTestId('window-close-quit')).toHaveText('退出应用');
    await expect(dialog.getByTestId('window-close-minimize')).toHaveText('最小化到托盘');
    await expect(dialog.getByTestId('window-close-remember')).not.toBeChecked();
    await expect(dialog.getByTestId('window-close-minimize')).toBeFocused();

    await dialog.getByText('不再询问', { exact: true }).click();
    await expect(dialog.getByTestId('window-close-remember')).toBeChecked();
    await dialog.getByTestId('window-close-cancel').click();
    await expect(dialog).toHaveCount(0);
    expect((await readMainWindowState(app, windowId)).visible).toBe(true);
    expect(readSetting(dataDir, CLOSE_BEHAVIOR_KEY)).toBeUndefined();

    await triggerMainWindowClose(app, windowId);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('window-close-remember')).not.toBeChecked();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect((await readMainWindowState(app, windowId)).visible).toBe(true);
    expect(readSetting(dataDir, CLOSE_BEHAVIOR_KEY)).toBeUndefined();

    await triggerMainWindowClose(app, windowId);
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('window-close-minimize').click();
    await expect(dialog).toHaveCount(0);
    await waitForMainWindowHidden(app, windowId);
    const hiddenState = await readMainWindowState(app, windowId);
    expect(hiddenState.destroyed).toBe(false);
    expect(readSetting(dataDir, CLOSE_BEHAVIOR_KEY)).toBeUndefined();

    await restoreMainWindow(app, windowId);
    await triggerMainWindowClose(app, windowId);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('window-close-remember')).not.toBeChecked();
    await dialog.getByTestId('window-close-cancel').click();
    await expect(dialog).toHaveCount(0);
    expect(await app.evaluate(() => process.versions.electron)).toBeTruthy();
    expect(errors).toEqual([]);
  });

  test('勾选不再询问并最小化到托盘后，后续关闭直接隐藏且重启后仍然生效', async () => {
    dataDir = createIsolatedDataDir('cotask-e2e-window-close-tray');
    const launched = await launchElectron(dataDir, {}, { widgetEnabled: false });
    app = launched.app;
    const page = launched.page;
    await waitForShell(page);
    const windowId = await getMainWindowId(app);
    const dialog = page.locator(CLOSE_DIALOG);

    await triggerMainWindowClose(app, windowId);
    await expect(dialog).toBeVisible();
    await dialog.getByText('不再询问', { exact: true }).click();
    await expect(dialog.getByTestId('window-close-remember')).toBeChecked();
    await dialog.getByTestId('window-close-minimize').click();
    await expect(dialog).toHaveCount(0);
    await waitForMainWindowHidden(app, windowId);
    const firstState = await readMainWindowState(app, windowId);
    expect(firstState.destroyed).toBe(false);
    const hidToTray = !firstState.visible && !firstState.minimized;
    expect(readSetting(dataDir, CLOSE_BEHAVIOR_KEY)).toBe('minimize-to-tray');

    await restoreMainWindow(app, windowId);
    await triggerMainWindowClose(app, windowId);
    if (hidToTray) {
      await expect(dialog).toHaveCount(0);
      await waitForMainWindowHidden(app, windowId);
      expect((await readMainWindowState(app, windowId)).destroyed).toBe(false);
      await restoreMainWindow(app, windowId);
    } else {
      await expect(dialog).toBeVisible();
      await dialog.getByTestId('window-close-cancel').click();
      await expect(dialog).toHaveCount(0);
    }

    await app.close().catch(() => undefined);
    app = undefined;

    const second = await launchElectron(dataDir, {}, { widgetEnabled: false });
    app = second.app;
    await waitForShell(second.page);
    const secondWindowId = await getMainWindowId(app);
    const secondDialog = second.page.locator(CLOSE_DIALOG);
    await triggerMainWindowClose(app, secondWindowId);
    if (hidToTray) {
      await expect(secondDialog).toHaveCount(0);
      await waitForMainWindowHidden(app, secondWindowId);
      expect((await readMainWindowState(app, secondWindowId)).destroyed).toBe(false);
      await restoreMainWindow(app, secondWindowId);
    } else {
      await expect(secondDialog).toBeVisible();
      await secondDialog.getByTestId('window-close-cancel').click();
      await expect(secondDialog).toHaveCount(0);
    }
  });

  test('勾选不再询问并退出应用后立即退出，重启再次关闭直接退出', async () => {
    dataDir = createIsolatedDataDir('cotask-e2e-window-close-quit');
    const launched = await launchElectron(dataDir, {}, { widgetEnabled: false });
    app = launched.app;
    const page = launched.page;
    await waitForShell(page);
    const windowId = await getMainWindowId(app);
    const dialog = page.locator(CLOSE_DIALOG);

    await triggerMainWindowClose(app, windowId);
    await expect(dialog).toBeVisible();
    await dialog.getByText('不再询问', { exact: true }).click();
    await expect(dialog.getByTestId('window-close-remember')).toBeChecked();

    const closed = app.waitForEvent('close');
    await dialog
      .getByTestId('window-close-quit')
      .evaluate((button) => {
        (button as unknown as { click(): void }).click();
      })
      .catch(() => undefined);
    await closed;
    app = undefined;
    expect(readSetting(dataDir, CLOSE_BEHAVIOR_KEY)).toBe('quit');

    const second = await launchElectron(dataDir, {}, { widgetEnabled: false });
    app = second.app;
    await waitForShell(second.page);
    const secondWindowId = await getMainWindowId(app);
    const closedAgain = app.waitForEvent('close');
    await triggerMainWindowClose(app, secondWindowId, { allowExit: true });
    await closedAgain;
    app = undefined;
  });

  test('弹窗配色随浅色/深色主题和强调色 token 联动', async () => {
    dataDir = createIsolatedDataDir('cotask-e2e-window-close-theme');
    const launched = await launchElectron(dataDir, {}, { widgetEnabled: false });
    app = launched.app;
    const page = launched.page;
    await waitForShell(page);
    const windowId = await getMainWindowId(app);
    const dialog = page.locator(CLOSE_DIALOG);

    const combos = [
      { mode: 'light', accent: 'jade' },
      { mode: 'dark', accent: 'crimson' },
      { mode: 'light', accent: 'violet' },
      { mode: 'dark', accent: 'amber' }
    ] as const;

    for (const combo of combos) {
      await page.evaluate(
        (patch) =>
          (
            globalThis as unknown as {
              api: { appearance: { set(input: unknown): Promise<unknown> } };
            }
          ).api.appearance.set(patch),
        combo
      );
      await expect(page.locator('html')).toHaveAttribute('data-theme', combo.mode);
      await expect(page.locator('html')).toHaveAttribute('data-accent', combo.accent);

      await triggerMainWindowClose(app, windowId);
      await expect(dialog).toBeVisible();
      const palette = await page.evaluate(() => {
        const { document, getComputedStyle } = globalThis as unknown as WindowLike;
        const dialogEl = document.querySelector('[data-testid="window-close-dialog"]')!;
        const quit = document.querySelector('[data-testid="window-close-quit"]')!;
        const minimize = document.querySelector('[data-testid="window-close-minimize"]')!;
        const cancel = document.querySelector('[data-testid="window-close-cancel"]')!;
        const probe = document.createElement('span');
        document.body.appendChild(probe);
        const resolve = (token: string): string => {
          probe.style.color = `var(${token})`;
          return getComputedStyle(probe).color;
        };
        const result = {
          dialogBg: getComputedStyle(dialogEl).backgroundColor,
          dialogColor: getComputedStyle(dialogEl).color,
          cancelBg: getComputedStyle(cancel).backgroundColor,
          quitBg: getComputedStyle(quit).backgroundColor,
          quitColor: getComputedStyle(quit).color,
          minimizeBg: getComputedStyle(minimize).backgroundColor,
          minimizeColor: getComputedStyle(minimize).color,
          expected: {
            surface: resolve('--bg-surface'),
            textPrimary: resolve('--text-primary'),
            subtle: resolve('--bg-subtle'),
            redSoft: resolve('--status-red-soft'),
            redInk: resolve('--status-red-ink'),
            greenSoft: resolve('--status-green-soft'),
            greenInk: resolve('--status-green-ink')
          }
        };
        probe.remove();
        return result;
      });
      expect(palette.dialogBg).toBe(palette.expected.surface);
      expect(palette.dialogColor).toBe(palette.expected.textPrimary);
      expect(palette.cancelBg).toBe(palette.expected.subtle);
      expect(palette.quitBg).toBe(palette.expected.redSoft);
      expect(palette.quitColor).toBe(palette.expected.redInk);
      expect(palette.minimizeBg).toBe(palette.expected.greenSoft);
      expect(palette.minimizeColor).toBe(palette.expected.greenInk);

      await dialog.getByTestId('window-close-cancel').click();
      await expect(dialog).toHaveCount(0);
    }
  });
});
