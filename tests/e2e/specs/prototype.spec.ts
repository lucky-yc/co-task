import {
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

const NAV_ITEMS: ReadonlyArray<{ label: string; heading: string }> = [
  { label: '总览', heading: '总览' },
  { label: '任务', heading: '任务' },
  { label: '收件箱', heading: '收件箱' },
  { label: '智能体', heading: '智能体' },
  { label: '设置', heading: '设置' }
];

let app: ElectronApplication;
let page: Page;
let dataDir: string;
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
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
    if (!win) throw new Error('main window not found');
    if (!win) {
      throw new Error('未找到主窗口');
    }
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

test.describe('CoTask M0 原型端到端走查', () => {
  test.beforeAll(async () => {
    dataDir = createIsolatedDataDir('cotask-e2e-prototype');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    page = launched.page;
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
    if (dataDir) cleanupDataDir(dataDir);
  });

  test('打开应用并切换主导航页面', async () => {
    await expect(page).toHaveTitle('CoTask');
    const nav = page.getByRole('navigation', { name: '主导航' });

    for (const item of NAV_ITEMS.slice(0, -1)) {
      await nav.getByRole('link', { name: item.label, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: item.heading, exact: true })).toBeVisible();
    }

    // 设置页为独立两栏工作区：主导航让位于设置侧栏，「返回」回到进入前的页面
    await nav.getByRole('link', { name: '设置', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    await expect(page.getByRole('navigation', { name: '主导航' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '设置导航' })).toBeVisible();
    await page.getByTestId('settings-back').click();
    await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
  });

  test('隐藏应用菜单栏', async () => {
    test.skip(process.platform === 'darwin', 'macOS 使用系统菜单栏');
    const hidden = await app.evaluate(({ BrowserWindow, Menu }) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
      return Menu.getApplicationMenu() === null && Boolean(win) && !win?.isMenuBarVisible();
    });
    expect(hidden).toBe(true);
  });

  test('点击链路：总览 → 看板 → 新建任务 → 启动会话 → 流式回复 → 验收 → 统计 → 配色 → 待办窗', async () => {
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

    // 看板 → 新建任务
    await page.getByRole('button', { name: '新建任务', exact: true }).click();
    const createDialog = page.getByTestId('create-task-dialog');
    await expect(createDialog).toBeVisible();
    await createDialog.getByLabel('任务标题').fill('原型走查任务');
    const agentSelect = createDialog.getByLabel('负责智能体');
    await expect(agentSelect.locator('option[value="agent_mock"]')).toHaveCount(1);
    await agentSelect.selectOption('agent_mock');
    await createDialog.getByRole('button', { name: '创建任务', exact: true }).click();
    await expect(createDialog).toBeHidden();
    const todoCard = page.locator('.board-col[data-status="todo"] .task-card').filter({ hasText: '原型走查任务' });
    await expect(todoCard).toBeVisible();

    // 任务卡 → 任务详情 → 启动会话
    await todoCard.click();
    const taskDialog = page.getByTestId('task-detail-dialog');
    await expect(taskDialog).toBeVisible();
    await expect(taskDialog.getByRole('heading', { name: '原型走查任务', exact: true })).toBeVisible();
    await taskDialog.getByRole('button', { name: '开始执行', exact: true }).click();
    const openSessionButton = taskDialog.getByRole('button', { name: '打开会话', exact: true });
    await expect(openSessionButton).toBeVisible({ timeout: 20_000 });
    await openSessionButton.click();
    await expect(taskDialog).toBeHidden();
    await expect(page.getByRole('heading', { level: 2, name: '原型走查任务', exact: true })).toBeVisible();

    // 会话 → 发送 ping（mock ACP Agent）→ pong
    await page.getByLabel('发送消息').fill('ping');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.locator('.tl-bubble--agent').filter({ hasText: 'pong' })).toBeVisible({ timeout: 20_000 });
    await expect(
      page.locator('[data-testid^="turn-footer-"][data-stop-reason="end_turn"]')
    ).toBeVisible();

    // 会话 → 使用统计（M5 起为实时统计：刚完成的回合立即计入）
    await page.getByRole('button', { name: '使用统计', exact: true }).click();
    await expect(page.locator('.stats-view')).toBeVisible();
    await expect(page.getByLabel('筛选智能体')).toBeVisible();
    await expect(page.locator('.kpi-card').filter({ hasText: '总回合数' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: '按日 Token 趋势', exact: true })).toBeVisible();

    // 统计 → 任务验收（回合结束后任务进入待验收）
    await nav.getByRole('link', { name: '任务', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
    const waitingCard = page
      .locator('.board-col[data-status="waiting_acceptance"] .task-card')
      .filter({ hasText: '原型走查任务' });
    await expect(waitingCard).toBeVisible({ timeout: 15_000 });
    await waitingCard.click();
    await expect(taskDialog).toBeVisible();
    await taskDialog.getByRole('button', { name: '验收通过', exact: true }).click();
    await expect(taskDialog).toContainText('已完成');
    await expect(
      page.locator('.board-col[data-status="done"] .task-card').filter({ hasText: '原型走查任务' })
    ).toBeVisible();
    await taskDialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(taskDialog).toBeHidden();

    // 设置 → 更换配色（实时预览随之更新）
    await nav.getByRole('link', { name: '设置', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    await page.getByTestId('accent-option-amber').click();
    await expect(html).toHaveAttribute('data-accent', 'amber');
    await expect(page.getByTestId('preview-amber')).toBeVisible();
    await expect(page.getByTestId('accent-option-amber')).toHaveAttribute('aria-checked', 'true');

    // 设置是独立工作区，「返回」回到任务页后再打开待办窗入口
    await page.getByTestId('settings-back').click();
    await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();

    // 待办窗入口已融入设置左侧导航：展开 ↔ 折叠胶囊
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true }).click();
    await page.getByTestId('settings-nav-widget').click();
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

    // 返回主工作区，保持与后续用例的页面起点一致
    await page.getByTestId('settings-back').click();
    await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
  });

  test('收件箱空状态与待办窗边界状态：隐私模式与点击穿透', async () => {
    const nav = page.getByRole('navigation', { name: '主导航' });
    await nav.getByRole('link', { name: '收件箱', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '收件箱', exact: true })).toBeVisible();

    await expect(page.locator('.source-card')).toHaveCount(2);
    await expect(page.locator('.source-card[data-source="zentao"]')).toHaveCount(1);
    await expect(page.locator('.source-card[data-source="github"]')).toHaveCount(1);
    await expect(page.locator('.source-card[data-source="feishu"]')).toHaveCount(0);
    await expect(page.locator('.inbox-item')).toHaveCount(0);
    await expect(page.locator('.panel').filter({ hasText: '没有符合条件的事项' })).toBeVisible();

    // 待办窗：隐私遮蔽 + 点击穿透恢复提示
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true }).click();
    await page.getByTestId('settings-nav-widget').click();
    const widgetDialog = page.getByTestId('widget-preview-dialog');
    await expect(widgetDialog).toBeVisible();
    const frame = page.getByTestId('widget-preview-frame');
    const toggles = widgetDialog.locator('.widget-preview-toggles');

    await frame.getByLabel('添加待办').fill('验证隐私模式待办');
    await frame.getByLabel('添加待办').press('Enter');
    await expect(frame.locator('.widget-item').filter({ hasText: '验证隐私模式待办' })).toBeVisible();

    await toggles.getByRole('button', { name: '隐私模式', exact: true }).click();
    await expect(frame).toContainText('隐私模式：标题与详情已隐藏，仅显示数量');
    await expect(frame.getByRole('checkbox', { name: '完成待办（标题已隐藏）' }).first()).toBeVisible();
    await expect(frame.getByText('••••••••••••').first()).toBeVisible();

    await toggles.getByRole('button', { name: '点击穿透', exact: true }).click();
    await expect(frame).toContainText('点击穿透已开启 · Ctrl+Alt+P 恢复鼠标交互');

    await toggles.getByRole('button', { name: '折叠为胶囊', exact: true }).click();
    await expect(frame).toHaveAttribute('data-folded', 'true');
    await expect(frame).toContainText('项待办');
    await toggles.getByRole('button', { name: '折叠为胶囊', exact: true }).click();
    await expect(frame).toHaveAttribute('data-folded', 'false');

    await widgetDialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(widgetDialog).toBeHidden();
  });
});
