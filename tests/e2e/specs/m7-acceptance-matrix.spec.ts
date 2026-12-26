import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

async function waitForWidgetPage(app: ElectronApplication): Promise<Page> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const widget = app.windows().find((candidate) => candidate.url().includes('widget.html'));
    if (widget) {
      await widget.waitForLoadState('domcontentloaded');
      await expect(widget.getByTestId('todo-widget')).toBeVisible();
      return widget;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('待办窗未在预期时间内打开');
}

test.describe('M7 §8.4 验收矩阵补充', () => {
  let app: ElectronApplication | undefined;
  let dataDir = '';
  const pageErrors: string[] = [];

  test.afterEach(async () => {
    await app?.close().catch(() => {});
    app = undefined;
    if (dataDir) {
      cleanupDataDir(dataDir);
      dataDir = '';
    }
    pageErrors.length = 0;
  });

  test('§8.4 #2 手动创建任务在总览、看板与待办窗三处一致', async () => {
    dataDir = createIsolatedDataDir('cotast-e2e-m7-acceptance-manual');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    const main = launched.page;
    main.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(main.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    const widget = await waitForWidgetPage(launched.app);
    widget.on('pageerror', (error) => pageErrors.push(error.message));

    await main.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务', exact: true }).click();
    await expect(main.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
    await main.getByRole('button', { name: '新建任务', exact: true }).click();
    const dialog = main.getByTestId('create-task-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('任务标题').fill('验收手动任务');
    await dialog.getByRole('button', { name: '创建任务', exact: true }).click();
    await expect(dialog).toBeHidden();

    const boardCard = main.locator('.board-col[data-status="todo"] .task-card').filter({ hasText: '验收手动任务' });
    await expect(boardCard).toBeVisible();
    await expect(boardCard).toContainText('手动创建');

    await main.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '总览', exact: true }).click();
    await expect(main.locator('[data-testid="metric-todo"] .metric-card__value')).toHaveText('1');
    await expect(main.getByRole('region', { name: '桌面待办' })).toContainText('验收手动任务');
    await expect(widget.locator('.widget-item__title').filter({ hasText: '验收手动任务' })).toBeVisible();

    const tasks = await main.evaluate(async () => {
      const api = (
        globalThis as unknown as {
          api: { tasks: { list(): Promise<{ tasks: Array<Record<string, unknown>> }> } };
        }
      ).api;
      return (await api.tasks.list()).tasks;
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ title: '验收手动任务', status: 'todo', sourceType: 'manual' });
    expect(pageErrors).toEqual([]);
  });

  test('§8.4 #3 mock ACP 会话转录在应用重启后保留', async () => {
    test.setTimeout(90_000);
    dataDir = createIsolatedDataDir('cotast-e2e-m7-acceptance-restart');
    const title = '验收重启转录任务';
    const first = await launchElectron(dataDir);
    app = first.app;
    const page = first.page;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();

    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务', exact: true }).click();
    await page.getByRole('button', { name: '新建任务', exact: true }).click();
    const createDialog = page.getByTestId('create-task-dialog');
    await createDialog.getByLabel('任务标题').fill(title);
    await createDialog.getByLabel('负责智能体').selectOption('agent_mock');
    await createDialog.getByRole('button', { name: '创建任务', exact: true }).click();
    await expect(createDialog).toBeHidden();

    const card = page.locator('.task-card').filter({ hasText: title }).first();
    await card.click();
    const detail = page.getByTestId('task-detail-dialog');
    await expect(detail).toBeVisible();
    await detail.getByRole('button', { name: '开始执行', exact: true }).click();
    const openSession = detail.getByRole('button', { name: '打开会话', exact: true });
    await expect(openSession).toBeVisible({ timeout: 20_000 });
    await openSession.click();
    await expect(detail).toBeHidden();
    await expect(page.getByLabel('发送消息')).toBeVisible();
    await page.getByLabel('发送消息').fill('ping');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.locator('.tl-bubble--agent').filter({ hasText: 'pong' })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-testid^="turn-footer-"]').filter({ hasText: 'stopReason: end_turn' })).toBeVisible();

    await app.close();
    app = undefined;

    const second = await launchElectron(dataDir);
    app = second.app;
    const restarted = second.page;
    restarted.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(restarted.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await restarted.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '会话', exact: true }).click();
    await expect(restarted.getByRole('heading', { level: 1, name: '会话', exact: true })).toBeVisible();
    await restarted.getByRole('button', { name: `打开会话：${title}`, exact: true }).click();
    await expect(restarted.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
    await expect(restarted.locator('.tl-bubble--user').filter({ hasText: 'ping' })).toBeVisible();
    await expect(restarted.locator('.tl-bubble--agent').filter({ hasText: 'pong' })).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
