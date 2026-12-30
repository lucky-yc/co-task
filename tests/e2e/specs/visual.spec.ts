import {
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import { selectComposerPermission, startTaskAndWaitForAnalysis } from './support/session';

const VIEWPORT = { width: 1440, height: 900 } as const;
const APPEARANCE_STORAGE_KEY = 'cotask.appearance.v1';

type AppearanceMode = 'light' | 'dark';
type AppearanceAccent = 'jade' | 'amber';
interface Appearance {
  mode: AppearanceMode;
  accent: AppearanceAccent;
}

let app: ElectronApplication;
let page: Page;
let dataDir: string;

/** 以下类型只在 page.evaluate 回调内使用，编译后被擦除，不依赖 DOM lib。 */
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

async function redactSessionPaths(dir: string): Promise<void> {
  await page.evaluate((value) => {
    const surface = globalThis as unknown as RedactSurface;
    const walker = surface.document.createTreeWalker(surface.document.body, 4);
    let node = walker.nextNode();
    while (node) {
      const text = node.textContent ?? '';
      if (text.includes(value)) {
        node.textContent = text.split(value).join('C:\\Users\\demo\\cotask-data');
      }
      node = walker.nextNode();
    }
  }, dir);
}

async function redactTimelineTimestamps(): Promise<void> {
  await page.evaluate(() => {
    const surface = globalThis as unknown as RedactSurface;
    const walker = surface.document.createTreeWalker(surface.document.body, 4);
    let node = walker.nextNode();
    while (node) {
      const text = node.textContent ?? '';
      const redacted = text
        .replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/g, '2026-01-01 00:00')
        .replace(/\d{1,2}月\d{1,2}日 \d{2}:\d{2}/g, '1月1日 00:00')
        .replace(/\d+(?:\.\d+)?s\b/g, '0.0s');
      if (redacted !== text) {
        node.textContent = redacted;
      }
      node = walker.nextNode();
    }
  });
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

async function resizeContent(width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
    if (!win) throw new Error('main window not found');
    if (!win) {
      throw new Error('未找到主窗口');
    }
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

/**
 * 以确定性的外观与路由重启界面：
 * 通过主进程外观接口持久化（无法访问桥接的纯浏览器环境回退 localStorage），设置 hash 后整页刷新，
 * 并等待 data-theme / data-accent 生效。
 */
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

/** 复位滚动位置、移走焦点与合成指针，避免悬停/焦点环与滚动偏移进入基线。 */
async function freezeViewport(): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    const surface = globalThis as unknown as BrowserSurface;
    const scrollers = surface.document.querySelectorAll('.app-content, .settings-main, .timeline, .session-list');
    for (const el of Array.from(scrollers)) {
      el.scrollTop = 0;
    }
    surface.document.activeElement?.blur();
  });
}

const SCREENSHOT_OPTIONS = { animations: 'disabled', caret: 'hide' } as const;

async function dismissToasts(): Promise<void> {
  await page.evaluate(() => {
    const surface = globalThis as unknown as {
      document: {
        querySelectorAll(selector: string): ArrayLike<{ click(): void }>;
      };
    };
    const closeButtons = surface.document.querySelectorAll('.toast-viewport .toast__close');
    for (const button of Array.from(closeButtons)) {
      button.click();
    }
  });
  await expect(page.locator('.toast-viewport .toast')).toHaveCount(0);
}

async function scrollTimelineToBottom(): Promise<void> {
  await page.evaluate(() => {
    const surface = globalThis as unknown as BrowserSurface;
    for (const el of Array.from(surface.document.querySelectorAll('.timeline'))) {
      el.scrollTop = el.scrollHeight;
    }
  });
}

test.describe('@visual 原型页面视觉基线', () => {
  test.beforeAll(async () => {
    dataDir = createIsolatedDataDir('cotask-e2e-visual');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    page = launched.page;
    await resizeContent(VIEWPORT.width, VIEWPORT.height);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  });

  test.afterAll(async () => {
    await app?.close();
    if (dataDir) cleanupDataDir(dataDir);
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
    await expect(page.locator('.source-strip .source-card')).toHaveCount(2);
    await expect(page.locator('.panel').filter({ hasText: '没有符合条件的事项' })).toBeVisible();
    await freezeViewport();
    await expect(page).toHaveScreenshot('inbox-light.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：智能体', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/agents');
    await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
    await expect(page.getByTestId('preset-agent-card-preset-weekly')).toBeVisible();
    await expect(page.getByTestId('preset-agent-card-preset-requirements')).toBeVisible();
    await expect(page.getByTestId('preset-agent-card-preset-review')).toBeVisible();
    await redactDrivePaths();
    await freezeViewport();
    await expect(page).toHaveScreenshot('agents-light.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：设置（默认墨绿）', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/settings');
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    await expect(page.getByTestId('accent-option-jade')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('settings-db-indicator')).toContainText('数据库正常');
    await freezeViewport();
    await expect(page).toHaveScreenshot('settings-light.png', SCREENSHOT_OPTIONS);
  });

  test('深色主题：总览统计（空态）', async () => {
    await bootAt({ mode: 'dark', accent: 'jade' }, '#/overview?view=stats');
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await expect(page.locator('.stats-view')).toBeVisible();
    await expect(page.getByText('暂无用量记录', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: '按日 Token 趋势', exact: true })).toBeVisible();
    await freezeViewport();
    await expect(page).toHaveScreenshot('overview-stats-dark.png', SCREENSHOT_OPTIONS);
  });

  test('换色主题：设置（琥珀）', async () => {
    await bootAt({ mode: 'light', accent: 'amber' }, '#/settings');
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    await expect(page.getByTestId('accent-option-amber')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('preview-amber')).toBeVisible();
    await expect(page.getByTestId('settings-db-indicator')).toContainText('数据库正常');
    await freezeViewport();
    await expect(page).toHaveScreenshot('settings-amber.png', SCREENSHOT_OPTIONS);
  });

  test('浅色主题：待办窗预览（340×460）', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/overview');
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await freezeViewport();
    await page.getByRole('button', { name: '预览待办窗', exact: true }).click();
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

test.describe('@visual 实时会话页面视觉基线', () => {
  test.beforeAll(async () => {
    dataDir = createIsolatedDataDir('cotask-e2e-visual-session');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    page = launched.page;
    await resizeContent(VIEWPORT.width, VIEWPORT.height);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  });

  test.afterAll(async () => {
    await app?.close();
    if (dataDir) cleanupDataDir(dataDir);
  });

  test('浅色主题：实时会话（等待权限决定）', async () => {
    await bootAt({ mode: 'light', accent: 'jade' }, '#/tasks');
    await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '新建任务', exact: true }).click();
    const createDialog = page.getByTestId('create-task-dialog');
    await expect(createDialog).toBeVisible();
    await createDialog.getByLabel('任务标题').fill('视觉基线会话');
    const agentSelect = createDialog.getByLabel('负责智能体');
    await expect(agentSelect.locator('option[value="agent_mock"]')).toHaveCount(1);
    await agentSelect.selectOption('agent_mock');
    await createDialog.getByRole('button', { name: '创建任务', exact: true }).click();
    await expect(createDialog).toBeHidden();

    const card = page.locator('.board-col[data-status="todo"] .task-card').filter({ hasText: '视觉基线会话' });
    await expect(card).toBeVisible();
    await card.click();
    const taskDialog = page.getByTestId('task-detail-dialog');
    await expect(taskDialog).toBeVisible();
    await startTaskAndWaitForAnalysis(page, taskDialog, '视觉基线会话');
    await selectComposerPermission(page, '询问', 'ask');

    await page.getByLabel('发送消息').fill('请处理工作区文件');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const pendingPermission = page.locator('[data-testid^="permission-card-"][data-status="pending"]');
    await expect(pendingPermission).toBeVisible({ timeout: 20_000 });
    await expect(pendingPermission).toContainText('写入 mock-agent-output.txt');
    await expect(
      page.locator('.tl-bubble--agent').filter({ hasText: 'mock agent 收到消息：请处理工作区文件' })
    ).toBeVisible();

    await dismissToasts();
    await redactSessionPaths(dataDir);
    await redactTimelineTimestamps();
    await freezeViewport();
    await scrollTimelineToBottom();
    await expect(page).toHaveScreenshot('sessions-light.png', SCREENSHOT_OPTIONS);
  });
});
