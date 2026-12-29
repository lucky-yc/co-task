import { existsSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron, projectRoot } from './support/launch';

const preloadPath = path.resolve(projectRoot, 'apps/desktop/out/preload/index.js');
const WIDGET_URL = 'cotask://app/widget.html';

interface AppearanceState {
  mode: 'light' | 'dark' | 'system';
  accent: 'jade' | 'amber' | 'ink' | 'crimson' | 'violet';
}

/** 以下类型只在 page.evaluate 回调内使用，编译后被擦除，不依赖 DOM lib。 */
interface RendererSurface {
  document: { documentElement: { getAttribute(name: string): string | null } };
  matchMedia(query: string): { matches: boolean };
  api: {
    platform: string;
    versions: { electron: string; chrome: string };
    appearance: {
      get(): Promise<AppearanceState>;
      set(patch: unknown): Promise<AppearanceState>;
      onChanged(listener: (state: AppearanceState) => void): () => void;
    };
    system: { getStatus(): Promise<{ status: string; readonly: boolean; message: string | null }> };
    widget: Record<string, unknown>;
    windowClose: { onRequest: unknown; respond: unknown };
    usage: { getSummary(input: unknown): Promise<unknown> };
    sessions: { discover(input: unknown): Promise<unknown> };
  };
  require?: unknown;
  process?: unknown;
  module?: unknown;
  Buffer?: unknown;
  __cotaskNoReload?: string;
}

function attachErrorListeners(target: Page, errors: string[]): void {
  target.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(`console.error: ${message.text()}`);
    }
  });
  target.on('pageerror', (error) => {
    errors.push(`pageerror: ${error.message}`);
  });
}

async function waitForShell(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
}

async function openSettings(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
}

test.describe('CoTask M1 外观持久化与安全基线', () => {
  test('渲染进程隔离、窄接口与主进程数据库就绪', async () => {
    const dataDir = createIsolatedDataDir('cotask-e2e-security');
    const { app, page } = await launchElectron(dataDir);
    const errors: string[] = [];
    attachErrorListeners(page, errors);
    try {
      await waitForShell(page);
      const mainVersions = await app.evaluate(() => ({
        electron: process.versions.electron,
        chrome: process.versions.chrome
      }));
      const surface = await page.evaluate(() => {
        const w = globalThis as unknown as RendererSurface;
        const apiRecord = w.api as unknown as Record<string, unknown>;
        return {
          requireType: typeof w.require,
          processType: typeof w.process,
          moduleType: typeof w.module,
          bufferType: typeof w.Buffer,
          apiFrozen: Object.isFrozen(w.api),
          apiKeys: Object.keys(w.api).sort(),
          hasIpcRenderer: 'ipcRenderer' in apiRecord,
          appearanceKeys: Object.keys(w.api.appearance).sort(),
          appearanceFrozen: Object.isFrozen(w.api.appearance),
          systemKeys: Object.keys(w.api.system).sort(),
          systemFrozen: Object.isFrozen(w.api.system),
          widgetFrozen: Object.isFrozen(w.api.widget),
          windowCloseKeys: Object.keys(w.api.windowClose).sort(),
          windowCloseFrozen: Object.isFrozen(w.api.windowClose),
          usageFrozen: Object.isFrozen(w.api.usage),
          onChangedType: typeof w.api.appearance.onChanged,
          platform: w.api.platform,
          versions: w.api.versions
        };
      });
      expect(surface.requireType).toBe('undefined');
      expect(surface.processType).toBe('undefined');
      expect(surface.moduleType).toBe('undefined');
      expect(surface.bufferType).toBe('undefined');
      expect(surface.apiFrozen).toBe(true);
      expect(surface.apiKeys).toEqual([
        'agents',
        'appearance',
        'drafts',
        'externalAgents',
        'inbox',
        'llm',
        'onboarding',
        'platform',
        'proactive',
        'projects',
        'sessions',
        'sources',
        'system',
        'tasks',
        'usage',
        'versions',
        'widget',
        'windowClose',
        'workspace'
      ]);
      expect(surface.hasIpcRenderer).toBe(false);
      expect(surface.appearanceKeys).toEqual(['get', 'onChanged', 'set']);
      expect(surface.appearanceFrozen).toBe(true);
      expect(surface.systemKeys).toEqual([
        'checkUpdate',
        'downloadUpdate',
        'getAppInfo',
        'getStatus',
        'getUpdatePreferences',
        'installUpdate',
        'onNavigate',
        'onUpdateEvent',
        'setUpdatePreferences'
      ]);
      expect(surface.systemFrozen).toBe(true);
      expect(surface.widgetFrozen).toBe(true);
      expect(surface.windowCloseKeys).toEqual(['onRequest', 'respond']);
      expect(surface.windowCloseFrozen).toBe(true);
      expect(surface.usageFrozen).toBe(true);
      expect(surface.onChangedType).toBe('function');
      expect(surface.platform).toBe(process.platform);
      expect(surface.versions).toEqual(mainVersions);

      const status = await page.evaluate(() => (globalThis as unknown as RendererSurface).api.system.getStatus());
      expect(status).toEqual({ status: 'ready', readonly: false, message: null });

      expect(existsSync(path.join(dataDir, 'cotask.db'))).toBe(true);
      expect(existsSync(path.join(dataDir, 'backups'))).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('主题与配色即时切换、同步 nativeTheme 并广播到待办窗', async () => {
    const dataDir = createIsolatedDataDir('cotask-e2e-appearance');
    const { app, page } = await launchElectron(dataDir);
    const errors: string[] = [];
    attachErrorListeners(page, errors);
    let widgetId: number | null = null;
    try {
      await waitForShell(page);
      const html = page.locator('html');
      await expect(html).toHaveAttribute('data-accent', 'jade');
      await page.evaluate(() => {
        (globalThis as unknown as RendererSurface).__cotaskNoReload = 'kept';
      });
      await openSettings(page);

      await page.getByTestId('theme-option-dark').click();
      await expect(html).toHaveAttribute('data-theme', 'dark');
      await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');
      expect(
        await page.evaluate(() => (globalThis as unknown as RendererSurface).api.appearance.get())
      ).toEqual({ mode: 'dark', accent: 'jade' });

      await page.getByTestId('accent-option-amber').click();
      await expect(html).toHaveAttribute('data-accent', 'amber');
      await expect(page.getByTestId('accent-option-amber')).toHaveAttribute('aria-checked', 'true');
      await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');
      expect(
        await page.evaluate(() => (globalThis as unknown as RendererSurface).api.appearance.get())
      ).toEqual({ mode: 'dark', accent: 'amber' });

      await page.getByTestId('theme-option-system').click();
      await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('system');
      const systemResolved = await page.evaluate(() => {
        const w = globalThis as unknown as RendererSurface;
        const dark = w.matchMedia('(prefers-color-scheme: dark)').matches;
        return { expected: dark ? 'dark' : 'light', actual: w.document.documentElement.getAttribute('data-theme') };
      });
      expect(systemResolved.actual).toBe(systemResolved.expected);
      expect(
        await page.evaluate(() => (globalThis as unknown as RendererSurface).__cotaskNoReload)
      ).toBe('kept');

      const widgetWindowPromise = app.waitForEvent('window');
      widgetId = await app.evaluate(
        async ({ BrowserWindow }, options) => {
          const win = new BrowserWindow({
            width: 340,
            height: 460,
            show: false,
            webPreferences: {
              preload: options.preload,
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false
            }
          });
          await win.loadURL(options.url);
          return win.id;
        },
        { preload: preloadPath, url: WIDGET_URL }
      );
      const widgetPage = await widgetWindowPromise;
      attachErrorListeners(widgetPage, errors);
      await widgetPage.waitForLoadState('domcontentloaded');
      const widgetHtml = widgetPage.locator('html');
      await expect(widgetHtml).toHaveAttribute('data-accent', 'amber');
      await expect(widgetHtml).toHaveAttribute('data-theme', systemResolved.expected);

      const blocked = await widgetPage.evaluate(async () => {
        const api = (globalThis as unknown as RendererSurface).api;
        const attempt = async (call: () => Promise<unknown>) => {
          try {
            await call();
            return { blocked: false, message: '' };
          } catch (error) {
            const record = error as { message?: string };
            return {
              blocked: true,
              message: record.message ?? ''
            };
          }
        };
        return {
          usage: await attempt(() => api.usage.getSummary({ range: 'today' })),
          sessions: await attempt(() => api.sessions.discover({ agentId: 'agent_mock' }))
        };
      });
      expect(blocked.usage).toEqual({
        blocked: true,
        message: '拒绝来自不可信来源的请求'
      });
      expect(blocked.sessions).toEqual({
        blocked: true,
        message: '拒绝来自不可信来源的请求'
      });

      await page.evaluate(() =>
        (globalThis as unknown as RendererSurface).api.appearance.set({ mode: 'dark', accent: 'violet' })
      );
      await expect(html).toHaveAttribute('data-theme', 'dark');
      await expect(html).toHaveAttribute('data-accent', 'violet');
      await expect(widgetHtml).toHaveAttribute('data-theme', 'dark');
      await expect(widgetHtml).toHaveAttribute('data-accent', 'violet');
      await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');

      await app.evaluate(({ BrowserWindow }, id) => {
        BrowserWindow.fromId(id)?.destroy();
      }, widgetId);
      widgetId = null;

      const invalid = await page.evaluate(async () => {
        const api = (globalThis as unknown as RendererSurface).api;
        try {
          await api.appearance.set({ mode: 'neon' });
          return { threw: false, message: '' };
        } catch (error) {
          const record = error as { message?: string };
          return { threw: true, message: record.message ?? '' };
        }
      });
      expect(invalid.threw).toBe(true);
      expect(invalid.message).toBe('IPC 参数校验失败');
      expect(
        await page.evaluate(() => (globalThis as unknown as RendererSurface).api.appearance.get())
      ).toEqual({ mode: 'dark', accent: 'violet' });
      await expect(html).toHaveAttribute('data-theme', 'dark');
      await expect(html).toHaveAttribute('data-accent', 'violet');
      expect(errors).toEqual([]);
    } finally {
      if (widgetId !== null) {
        await app
          .evaluate(({ BrowserWindow }, id) => {
            BrowserWindow.fromId(id)?.destroy();
          }, widgetId)
          .catch(() => {});
      }
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('设置页交互写入主进程数据库并在重启后保留', async () => {
    const dataDir = createIsolatedDataDir('cotask-e2e-persist');
    let app: ElectronApplication | null = null;
    const errors: string[] = [];
    try {
      const first = await launchElectron(dataDir);
      app = first.app;
      attachErrorListeners(first.page, errors);
      await waitForShell(first.page);
      expect(
        await first.page.evaluate(() => (globalThis as unknown as RendererSurface).api.appearance.get())
      ).toEqual({ mode: 'system', accent: 'jade' });

      const firstHtml = first.page.locator('html');
      await openSettings(first.page);
      await first.page.getByTestId('theme-option-dark').click();
      await expect(firstHtml).toHaveAttribute('data-theme', 'dark');
      await first.page.getByTestId('accent-option-crimson').click();
      await expect(firstHtml).toHaveAttribute('data-accent', 'crimson');
      await expect.poll(() => first.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');
      await expect
        .poll(() =>
          first.page.evaluate(() => (globalThis as unknown as RendererSurface).api.appearance.get())
        )
        .toEqual({ mode: 'dark', accent: 'crimson' });

      await first.app.close();
      app = null;
      expect(existsSync(path.join(dataDir, 'cotask.db'))).toBe(true);

      const second = await launchElectron(dataDir);
      app = second.app;
      attachErrorListeners(second.page, errors);
      await waitForShell(second.page);
      const secondHtml = second.page.locator('html');
      await expect(secondHtml).toHaveAttribute('data-theme', 'dark');
      await expect(secondHtml).toHaveAttribute('data-accent', 'crimson');
      expect(
        await second.page.evaluate(() => (globalThis as unknown as RendererSurface).api.appearance.get())
      ).toEqual({ mode: 'dark', accent: 'crimson' });
      expect(await second.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark');

      await openSettings(second.page);
      await expect(second.page.getByTestId('theme-option-dark')).toHaveAttribute('aria-checked', 'true');
      await expect(second.page.getByTestId('accent-option-crimson')).toHaveAttribute('aria-checked', 'true');
      await second.page.getByTestId('theme-option-system').click();
      await expect.poll(() => second.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('system');
      await expect
        .poll(() =>
          second.page.evaluate(() => (globalThis as unknown as RendererSurface).api.appearance.get())
        )
        .toEqual({ mode: 'system', accent: 'crimson' });
      expect(errors).toEqual([]);
    } finally {
      if (app) await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
