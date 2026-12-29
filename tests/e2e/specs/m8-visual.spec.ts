import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import { createQoderFixture, type QoderFixture } from './support/qoder-fixture';

const VIEWPORT = { width: 1440, height: 900 } as const;
const APPEARANCE_STORAGE_KEY = 'cotask.appearance.v1';

type AppearanceMode = 'light' | 'dark';
type AppearanceAccent = 'jade' | 'amber';
interface Appearance {
  mode: AppearanceMode;
  accent: AppearanceAccent;
}

interface BrowserSurface {
  document: {
    activeElement: { blur(): void } | null;
    querySelectorAll(selector: string): ArrayLike<{ scrollTop: number; scrollHeight: number }>;
  };
  localStorage: { setItem(key: string, value: string): void };
  location: { hash: string };
  api?: {
    appearance?: {
      set(patch: Appearance): Promise<Appearance>;
    };
  };
}

interface RedactSurface {
  document: {
    body: unknown;
    createTreeWalker(root: unknown, whatToShow: number): { nextNode(): { textContent: string | null } | null };
  };
}

const SCREENSHOT_OPTIONS = { animations: 'disabled', caret: 'hide' } as const;

function controlledPath(fixturePrefix: string | null): string {
  const root = process.env['SystemRoot'] ?? process.env['WINDIR'] ?? 'C:\\Windows';
  const parts = [fixturePrefix, path.join(root, 'System32'), root].filter(
    (entry): entry is string => entry !== null && entry !== ''
  );
  return parts.join(path.delimiter);
}

function isolatedDirs(root: string): Record<string, string> {
  const home = path.join(root, 'home');
  const appData = path.join(root, 'appdata');
  const localAppData = path.join(root, 'localappdata');
  const config = path.join(root, 'qoder-config');
  for (const dir of [home, appData, localAppData, config]) {
    mkdirSync(dir, { recursive: true });
  }
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    QODERCN_CONFIG_DIR: config
  };
}

function controlledEnv(root: string, fixturePrefix: string | null): Record<string, string> {
  return {
    ...isolatedDirs(root),
    PATH: controlledPath(fixturePrefix),
    QODERCN_CLI_BIN: '',
    CODEBUDDY_CLI_BIN: '',
    DOUBAO_CLI_BIN: '',
    CODEBUDDY_AUTH_FILE_PATH: '',
    CODEBUDDY_INTERNET_ENVIRONMENT: '',
    CODEBUDDY_INTERNET_ENVIROMENT: '',
    CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: '',
    CODEBUDDY_ACP_SERVER_BIN: '',
    CODEBUDDY_IS_SANDBOX: '',
    ACC_PRODUCT_CONFIG_V3: '',
    MOCK_ACP_AUTH: '',
    MOCK_ACP_AUTH_INITIAL: '',
    MOCK_ACP_AUTH_STATE_FILE: '',
    MOCK_ACP_AUTH_MODE: '',
    MOCK_ACP_AUTH_URL: '',
    COTASK_DISABLE_EXTERNAL_AGENTS_STARTUP: '1',
    COTASK_LOG_LEVEL: 'silent'
  };
}

test.describe('@visual M8 外部智能体与禅道配置视觉基线', () => {
  let app: ElectronApplication;
  let page: Page;
  let dataDir: string;
  let fixtureRoot: string;
  let fixture: QoderFixture;

  async function resizeContent(width: number, height: number): Promise<void> {
    await app.evaluate(({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
      if (!win) throw new Error('未找到主窗口');
      win.setContentSize(size.width, size.height);
    }, { width, height });
  }

  async function redactDrivePaths(): Promise<void> {
    await page.evaluate(() => {
      const surface = globalThis as unknown as RedactSurface;
      const walker = surface.document.createTreeWalker(surface.document.body, 4);
      let node = walker.nextNode();
      while (node) {
        const text = node.textContent ?? '';
        const redacted = text.replace(/[A-Za-z]:\\[^\s]*/g, 'C:\\Users\\demo\\cotask');
        if (redacted !== text) {
          node.textContent = redacted;
        }
        node = walker.nextNode();
      }
    });
  }

  async function freezeViewport(): Promise<void> {
    await page.mouse.move(0, 0);
    await page.evaluate(() => {
      const surface = globalThis as unknown as BrowserSurface;
      const scrollers = surface.document.querySelectorAll('.app-content, .settings-main, .source-drawer, .timeline, .session-list');
      for (const el of Array.from(scrollers)) {
        el.scrollTop = 0;
      }
      surface.document.activeElement?.blur();
    });
  }

  async function bootAt(appearance: Appearance, hash: string): Promise<void> {
    await page.evaluate(
      async ({ storageKey, payload, nextHash }) => {
        const surface = globalThis as unknown as BrowserSurface;
        const bridge = surface.api?.appearance;
        if (bridge) {
          await bridge.set(payload);
        } else {
          surface.localStorage.setItem(storageKey, JSON.stringify(payload));
        }
        surface.location.hash = nextHash;
      },
      { storageKey: APPEARANCE_STORAGE_KEY, payload: appearance, nextHash: hash }
    );
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-theme', appearance.mode);
    await expect(html).toHaveAttribute('data-accent', appearance.accent);
    await expect(page.locator('[data-testid$="-db-indicator"]')).toContainText('数据库正常');
  }

  async function waitForQoderReady(): Promise<void> {
    const status = page.getByTestId('external-status-qoder-cn');
    const redetect = page.getByTestId('external-agents-redetect');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt > 0) {
        await expect(redetect).toBeEnabled({ timeout: 15_000 });
        await redetect.click();
      }
      try {
        await expect(status).toHaveText('已就绪', { timeout: attempt === 0 ? 8_000 : 12_000 });
        return;
      } catch (error) {
        if (attempt === 1) {
          throw error;
        }
      }
    }
  }

  async function openExternalSettings(options: { expand?: boolean } = {}): Promise<void> {
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    await page.getByTestId('settings-nav-external').click();
    await expect(page.getByTestId('settings-panel-external')).toBeVisible();
    await expect(page.getByTestId('external-agents-panel')).toBeVisible();
    const card = page.getByTestId('external-agent-card-qoder-cn');
    await waitForQoderReady();
    await expect(page.getByTestId('external-agents-redetect')).toBeEnabled({ timeout: 15_000 });
    if (options.expand) {
      const toggle = card.getByTestId('external-agent-toggle-qoder-cn');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('已就绪');
    }
    await redactDrivePaths();
  }

  async function openZentaoDrawer(): Promise<void> {
    await expect(page.getByRole('heading', { level: 1, name: '收件箱', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '数据源管理', exact: true }).click();
    await expect(page.getByTestId('source-drawer')).toBeVisible();
    const card = page.getByTestId('source-config-zentao');
    await expect(card).toBeVisible();
    await card.getByText('配置', { exact: true }).click();
    await expect(card.getByLabel('禅道 禅道 API 地址')).toBeVisible();
  }

  test.beforeAll(async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-visual-'));
    fixture = createQoderFixture(fixtureRoot);
    dataDir = createIsolatedDataDir('cotask-e2e-m8-visual-data');
    const launched = await launchElectron(dataDir, controlledEnv(fixtureRoot, fixture.prefix));
    app = launched.app;
    page = launched.page;
    await resizeContent(VIEWPORT.width, VIEWPORT.height);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  });

  test.afterAll(async () => {
    await app?.close();
    if (dataDir) cleanupDataDir(dataDir);
    if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
  });

  test('浅色主题：设置页外部智能体（Qoder CN 已就绪，条目展开）', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/settings');
    await openExternalSettings({ expand: true });
    await freezeViewport();
    await expect(page).toHaveScreenshot('external-agents-light.png', SCREENSHOT_OPTIONS);
  });

  test('深色主题：设置页外部智能体（Qoder CN 已就绪，条目展开）', async () => {
    await bootAt({ mode: 'dark', accent: 'jade' }, '#/settings');
    await openExternalSettings({ expand: true });
    await freezeViewport();
    await expect(page).toHaveScreenshot('external-agents-dark.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：外部智能体运行设置弹窗（模型下拉展开）', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/settings');
    await openExternalSettings();
    const settingsButton = page.getByTestId('external-agent-settings-qoder-cn');
    await expect(settingsButton).toBeEnabled({ timeout: 15_000 });
    await settingsButton.click();
    const dialog = page.getByTestId('external-runtime-settings-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('external-model-trigger').click();
    await expect(dialog.getByTestId('external-model-panel')).toBeVisible();
    await expect(
      dialog.getByRole('listbox', { name: '默认模型' }).getByRole('option')
    ).toHaveCount(16);
    await freezeViewport();
    await expect(page).toHaveScreenshot('external-runtime-settings-light.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：禅道 v1 配置（HTTP 告警与私网选项）', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/inbox');
    await openZentaoDrawer();
    const card = page.getByTestId('source-config-zentao');
    await card.getByLabel('禅道 禅道 API 地址').fill('http://192.168.10.20/zentao/api.php/v1');
    await expect(page.getByTestId('source-drawer').getByTestId('zentao-http-warning')).toBeVisible();
    await card.getByLabel(/禅道 执行 ID/).fill('1');
    await card.getByLabel('禅道 每页数量（默认 20）').fill('20');
    await card.getByLabel('禅道 允许本机回环地址').check();
    await card.getByLabel('禅道 允许 RFC1918 内网地址').check();
    await card.getByLabel('禅道 禅道账号').fill('visual-user');
    await card.getByLabel('禅道 禅道密码').fill('visual-demo-password');
    await card.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(page.locator('.toast').filter({ hasText: '数据源配置已保存' }).last()).toBeVisible();
    await expect(card).toContainText('认证方式：账号密码登录（默认）');
    await expect(card).toContainText('禅道密码：已保存到系统安全存储（safeStorage）');
    await expect(page.locator('.toast').filter({ hasText: '数据源配置已保存' }).last()).toBeHidden({
      timeout: 10_000
    });
    await expect(page.getByTestId('source-drawer')).toBeVisible();
    await freezeViewport();
    await expect(page).toHaveScreenshot('zentao-config-light.png', SCREENSHOT_OPTIONS);
  });

  test('深色主题：禅道 v1 配置（HTTP 告警与私网选项）', async () => {
    await bootAt({ mode: 'dark', accent: 'jade' }, '#/inbox');
    await openZentaoDrawer();
    const card = page.getByTestId('source-config-zentao');
    await card.getByLabel('禅道 禅道 API 地址').fill('http://192.168.10.20/zentao/api.php/v1');
    await expect(page.getByTestId('source-drawer').getByTestId('zentao-http-warning')).toBeVisible();
    await card.getByLabel(/禅道 执行 ID/).fill('1');
    await card.getByLabel('禅道 每页数量（默认 20）').fill('20');
    await card.getByLabel('禅道 允许本机回环地址').check();
    await card.getByLabel('禅道 允许 RFC1918 内网地址').check();
    await card.getByLabel('禅道 禅道账号').fill('visual-user');
    await card.getByLabel('禅道 禅道密码').fill('visual-demo-password');
    await card.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(page.locator('.toast').filter({ hasText: '数据源配置已保存' }).last()).toBeVisible();
    await expect(card).toContainText('认证方式：账号密码登录（默认）');
    await expect(card).toContainText('禅道账号：visual-user');
    await expect(card).toContainText('禅道密码：已保存到系统安全存储（safeStorage）');
    await expect(card.getByRole('checkbox', { name: /自动刷新 Token/ })).toBeChecked();
    await expect(card.getByLabel('禅道 允许 RFC1918 内网地址')).toBeChecked();
    await expect(page.getByTestId('source-drawer').getByTestId('zentao-http-warning')).toBeVisible();
    await expect(page.locator('.toast').filter({ hasText: '数据源配置已保存' }).last()).toBeHidden({
      timeout: 10_000
    });
    await freezeViewport();
    await expect(page).toHaveScreenshot('zentao-config-dark.png', SCREENSHOT_OPTIONS);
  });
});
