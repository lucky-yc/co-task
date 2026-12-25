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

const NAV_ITEMS: ReadonlyArray<{ label: string; heading: string }> = [
  { label: '总览', heading: '总览' },
  { label: '任务', heading: '任务' },
  { label: '收件箱', heading: '收件箱' },
  { label: '智能体', heading: '智能体' },
  { label: '会话', heading: '会话' },
  { label: '设置', heading: '设置' }
];

let app: ElectronApplication;
let page: Page;
const consoleErrors: string[] = [];

function attachErrorListeners(target: Page): void {
  target.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(`console.error: ${message.text()}`);
    }
  });
  target.on('pageerror', (error) => {
    consoleErrors.push(`pageerror: ${error.message}`);
  });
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

test.describe('CoTast M0 原型端到端走查', () => {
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
    await resizeContent(1440, 900);
    attachErrorListeners(page);
    // 重新加载一次，确保初始渲染期间的控制台错误也能被完整捕获。
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  });

  test.afterEach(() => {
    expect(consoleErrors, '渲染进程不应输出控制台错误或未捕获异常').toEqual([]);
  });

  test.afterAll(async () => {
    await app?.close();
  });

  test('打开应用并切换六个主导航页面', async () => {
    await expect(page).toHaveTitle('CoTast');
    const nav = page.getByRole('navigation', { name: '主导航' });

    for (const item of NAV_ITEMS) {
      await nav.getByRole('link', { name: item.label, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: item.heading, exact: true })).toBeVisible();
    }
  });

  test('点击链路：总览 → 看板 → 任务 → 会话权限卡 → 统计 → 主题 → 配色 → 待办窗', async () => {
    const nav = page.getByRole('navigation', { name: '主导航' });
    const html = page.locator('html');

    await nav.getByRole('link', { name: '总览', exact: true }).click();
    await expect(page.getByTestId('metric-needs')).toBeVisible();

    // 总览 → 看板
    await page.getByRole('button', { name: '打开看板', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
    await expect(page.getByTestId('task-board')).toBeVisible();
    await expect(page.locator('.board-col')).toHaveCount(5);
    await expect(page.locator('.board-col[data-status="canceled"]')).toBeVisible();
    await expect(page.locator('.board-col[data-status="in_progress"] .task-card--blocked')).toHaveCount(2);

    // 看板 → 任务详情
    await page.getByTestId('task-card-task_contracts').click();
    const taskDialog = page.getByTestId('task-detail-dialog');
    await expect(taskDialog).toBeVisible();
    await expect(
      taskDialog.getByRole('heading', { name: '核对 Q4 客户续约名单与折扣审批', exact: true })
    ).toBeVisible();

    // 任务详情 → 会话
    await taskDialog.getByRole('button', { name: '打开会话', exact: true }).click();
    await expect(taskDialog).toBeHidden();
    await expect(
      page.getByRole('heading', { level: 2, name: '核对 Q4 客户续约名单与折扣审批', exact: true })
    ).toBeVisible();

    // 会话权限卡：允许一次后，任务仍等待用户回复
    const permissionCard = page.getByTestId('permission-card-perm_contracts_1');
    await expect(permissionCard).toBeVisible();
    await expect(permissionCard).toContainText('等待你的决定');
    await permissionCard.getByRole('button', { name: '允许一次', exact: true }).click();
    await expect(page.getByTestId('permission-card-perm_contracts_1')).toHaveAttribute('data-status', 'allowed_once');
    await expect(permissionCard.getByRole('button', { name: '允许一次', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('pending-question')).toContainText('智能体正在等你回复');

    // 会话 → 使用统计（带智能体筛选下钻）
    await page.getByRole('button', { name: '使用统计', exact: true }).click();
    await expect(page.locator('.stats-view')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: '按日 Token 趋势', exact: true })).toBeVisible();
    await expect(page.getByLabel('筛选智能体')).toHaveValue('agent_research');

    // 统计 → 主题切换
    const themeBefore = await html.getAttribute('data-theme');
    expect(themeBefore === 'light' || themeBefore === 'dark').toBe(true);
    await page.getByRole('button', { name: '切换主题', exact: true }).click();
    await expect(html).toHaveAttribute('data-theme', themeBefore === 'dark' ? 'light' : 'dark');

    // 设置 → 更换配色（实时预览随之更新）
    await nav.getByRole('link', { name: '设置', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    await page.getByTestId('accent-option-amber').click();
    await expect(html).toHaveAttribute('data-accent', 'amber');
    await expect(page.getByTestId('preview-amber')).toBeVisible();
    await expect(page.getByTestId('accent-option-amber')).toHaveAttribute('aria-checked', 'true');

    // 待办窗入口：展开 ↔ 折叠胶囊
    await page.getByRole('button', { name: '待办窗', exact: true }).click();
    const widgetDialog = page.getByTestId('widget-preview-dialog');
    await expect(widgetDialog).toBeVisible();
    await expect(widgetDialog.getByRole('heading', { name: '待办窗预览', exact: true })).toBeVisible();
    const frame = page.getByTestId('widget-preview-frame');
    await expect(frame).toHaveAttribute('data-folded', 'false');
    await frame.getByRole('button', { name: '折叠为胶囊', exact: true }).click();
    await expect(frame).toHaveAttribute('data-folded', 'true');
    await expect(frame).toContainText('项待办');
    await frame.getByRole('button', { name: '展开待办窗', exact: true }).click();
    await expect(frame).toHaveAttribute('data-folded', 'false');
    await widgetDialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(widgetDialog).toBeHidden();
  });

  test('收件箱与待办窗边界状态：数据源错误、转任务、隐私模式与点击穿透', async () => {
    const nav = page.getByRole('navigation', { name: '主导航' });
    await nav.getByRole('link', { name: '收件箱', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '收件箱', exact: true })).toBeVisible();

    const errorBanner = page.getByTestId('source-error-feishu');
    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toContainText('invalid_token');
    await expect(page.locator('.inbox-item')).toHaveCount(7);

    const inboxItem = page.getByTestId('inbox-item-in_zt_4827');
    await expect(inboxItem).toHaveAttribute('data-status', 'unread');
    await inboxItem.getByRole('button', { name: '转为任务', exact: true }).click();
    const convertDialog = page.getByTestId('convert-dialog');
    await expect(convertDialog).toBeVisible();
    await convertDialog.getByRole('button', { name: '转为任务', exact: true }).click();
    await expect(convertDialog).toBeHidden();
    await expect(inboxItem).toHaveAttribute('data-status', 'converted');
    await expect(
      page.locator('.toast').filter({ hasText: '已转为任务并保留来源关联：禅道 #4827' })
    ).toBeVisible();

    // 待办窗：隐私遮蔽 + 点击穿透恢复提示
    await page.getByRole('button', { name: '待办窗', exact: true }).click();
    const widgetDialog = page.getByTestId('widget-preview-dialog');
    await expect(widgetDialog).toBeVisible();
    const frame = page.getByTestId('widget-preview-frame');
    const toggles = widgetDialog.locator('.widget-preview-toggles');

    await toggles.getByRole('button', { name: '隐私模式', exact: true }).click();
    await expect(frame).toContainText('隐私模式：标题与详情已隐藏，仅显示数量');
    await expect(frame.getByRole('checkbox', { name: '完成待办（标题已隐藏）' }).first()).toBeVisible();
    await expect(frame.getByText('••••••••••••').first()).toBeVisible();

    await toggles.getByRole('button', { name: '点击穿透', exact: true }).click();
    await expect(frame).toContainText('点击穿透已开启 · Ctrl+Alt+Shift+P 恢复鼠标交互');

    await toggles.getByRole('button', { name: '折叠为胶囊', exact: true }).click();
    await expect(frame).toHaveAttribute('data-folded', 'true');
    await expect(frame).toContainText('项待办');
    await toggles.getByRole('button', { name: '折叠为胶囊', exact: true }).click();
    await expect(frame).toHaveAttribute('data-folded', 'false');

    await widgetDialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(widgetDialog).toBeHidden();
  });
});
