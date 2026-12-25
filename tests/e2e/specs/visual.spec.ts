import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const desktopRequire = createRequire(path.resolve(projectRoot, 'apps/desktop/package.json'));
const electronExecutablePath = desktopRequire('electron') as string;
const mainEntry = path.resolve(projectRoot, 'apps/desktop/out/main/index.js');

const VIEWPORT = { width: 1440, height: 900 } as const;
const APPEARANCE_STORAGE_KEY = 'cotast.appearance.v1';

type AppearanceMode = 'light' | 'dark';
type AppearanceAccent = 'jade' | 'amber';
interface Appearance {
  mode: AppearanceMode;
  accent: AppearanceAccent;
}

let app: ElectronApplication;
let page: Page;

/** 以下类型只在 page.evaluate 回调内使用，编译后被擦除，不依赖 DOM lib。 */
interface BrowserSurface {
  document: {
    activeElement: { blur(): void } | null;
    querySelectorAll(selector: string): ArrayLike<{ scrollTop: number }>;
  };
  localStorage: { setItem(key: string, value: string): void };
  location: { hash: string };
}

async function resizeContent(width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    const [win] = BrowserWindow.getAllWindows();
    if (!win) {
      throw new Error('未找到主窗口');
    }
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

/**
 * 以确定性的外观与路由重启界面：
 * 写入 localStorage 的外观偏好（避免受宿主系统深浅色影响），设置 hash 后整页刷新，
 * 并等待 data-theme / data-accent 生效。
 */
async function bootAt(appearance: Appearance, hash: string): Promise<void> {
  await page.evaluate(
    ({ storageKey, payload, nextHash }) => {
      const surface = globalThis as unknown as BrowserSurface;
      surface.localStorage.setItem(storageKey, JSON.stringify(payload));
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
}

/** 复位滚动位置、移走焦点与合成指针，避免悬停/焦点环与滚动偏移进入基线。 */
async function freezeViewport(): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    const surface = globalThis as unknown as BrowserSurface;
    const scrollers = surface.document.querySelectorAll('.app-content, .timeline, .session-list');
    for (const el of Array.from(scrollers)) {
      el.scrollTop = 0;
    }
    surface.document.activeElement?.blur();
  });
}

const SCREENSHOT_OPTIONS = { animations: 'disabled', caret: 'hide' } as const;

test.describe('@visual 原型页面视觉基线', () => {
  test.beforeAll(async () => {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') {
        env[key] = value;
      }
    }
    app = await electron.launch({
      executablePath: electronExecutablePath,
      args: [mainEntry],
      env
    });
    page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await resizeContent(VIEWPORT.width, VIEWPORT.height);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  });

  test.afterAll(async () => {
    await app?.close();
  });

  test('浅色主题：总览（现在）', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/overview');
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await expect(page.getByTestId('metric-needs')).toBeVisible();
    await freezeViewport();
    await expect(page).toHaveScreenshot('overview-light.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：任务看板', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/tasks');
    await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
    await expect(page.getByTestId('task-board')).toBeVisible();
    await freezeViewport();
    await expect(page).toHaveScreenshot('tasks-light.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：收件箱', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/inbox');
    await expect(page.getByRole('heading', { level: 1, name: '收件箱', exact: true })).toBeVisible();
    await expect(page.getByTestId('source-error-feishu')).toBeVisible();
    await freezeViewport();
    await expect(page).toHaveScreenshot('inbox-light.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：智能体', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/agents');
    await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
    await expect(page.getByTestId('agent-card-agent_research')).toBeVisible();
    await freezeViewport();
    await expect(page).toHaveScreenshot('agents-light.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：会话（选取无运行中动画的会话）', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/sessions?session=s_contracts');
    await expect(
      page.getByRole('heading', { level: 2, name: '核对 Q4 客户续约名单与折扣审批', exact: true })
    ).toBeVisible();
    await expect(page.getByTestId('permission-card-perm_contracts_1')).toBeVisible();
    await freezeViewport();
    await expect(page).toHaveScreenshot('sessions-light.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：设置（默认墨绿）', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/settings');
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    await expect(page.getByTestId('accent-option-jade')).toHaveAttribute('aria-checked', 'true');
    await freezeViewport();
    await expect(page).toHaveScreenshot('settings-light.png', SCREENSHOT_OPTIONS);
  });

  test('深色主题：总览统计', async () => {
    await bootAt({ mode: 'dark', accent: 'jade' }, '#/overview?view=stats');
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await expect(page.locator('.stats-view')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: '按日 Token 趋势', exact: true })).toBeVisible();
    await freezeViewport();
    await expect(page).toHaveScreenshot('overview-stats-dark.png', SCREENSHOT_OPTIONS);
  });

  test('换色主题：设置（琥珀）', async () => {
    await bootAt({ mode: 'light', accent: 'amber' }, '#/settings');
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    await expect(page.getByTestId('accent-option-amber')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('preview-amber')).toBeVisible();
    await freezeViewport();
    await expect(page).toHaveScreenshot('settings-amber.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：待办窗预览（340×460）', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/overview');
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await freezeViewport();
    await page.getByRole('button', { name: '待办窗', exact: true }).click();
    const dialog = page.getByTestId('widget-preview-dialog');
    await expect(dialog).toBeVisible();
    const frame = page.getByTestId('widget-preview-frame');
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute('data-folded', 'false');
    await expect
      .poll(async () => {
        const current = await frame.boundingBox();
        return current ? `${Math.round(current.width)}x${Math.round(current.height)}` : '';
      })
      .toBe('340x460');
    const box = await frame.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.width).toBe(340);
    expect(box?.height).toBe(460);
    await expect(frame).toHaveScreenshot('widget-340x460.png', SCREENSHOT_OPTIONS);
  });
});
