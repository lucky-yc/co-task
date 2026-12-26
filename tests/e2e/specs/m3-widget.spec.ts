import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

interface WidgetBridgeStateSnapshot {
  x?: number;
  y?: number;
  displayId?: number;
  alpha: number;
  windowOpacity: number;
  folded: boolean;
  privacy: boolean;
  clickThrough: boolean;
  alwaysOnTop: boolean;
}

interface WidgetWindowInfo {
  visible: boolean;
  opacity: number;
  alwaysOnTop: boolean;
  bounds: { x: number; y: number; width: number; height: number };
}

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

async function readWidgetState(widget: Page): Promise<WidgetBridgeStateSnapshot> {
  return widget.evaluate(async () => {
    const api = (
      globalThis as unknown as {
        api: { widget: { getState(): Promise<WidgetBridgeStateSnapshot> } };
      }
    ).api;
    return api.widget.getState();
  });
}

async function readWidgetWindowInfo(app: ElectronApplication): Promise<WidgetWindowInfo | null> {
  return app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask 待办');
    if (!win) return null;
    return {
      visible: win.isVisible(),
      opacity: win.getOpacity(),
      alwaysOnTop: win.isAlwaysOnTop(),
      bounds: win.getBounds()
    };
  });
}

async function setRangeValue(page: Page, label: string, value: number): Promise<void> {
  await page.getByLabel(label, { exact: true }).fill(String(value));
}

test.describe('M3 透明待办窗', () => {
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

  test('待办窗快速添加、勾选完成撤销、打开详情并与主窗口实时同步', async () => {
    dataDir = createIsolatedDataDir('cotask-e2e-m3-widget-live');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    const main = launched.page;
    main.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(main.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();

    const widget = await waitForWidgetPage(launched.app);
    widget.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(widget.getByText('没有待办，享受安静的一刻')).toBeVisible();

    await widget.getByLabel('添加待办').fill('明天 10 点 提交周报');
    await widget.getByLabel('添加待办').press('Enter');
    const widgetTitle = widget.locator('.widget-item__title').filter({ hasText: '提交周报' });
    await expect(widgetTitle).toBeVisible();
    await expect(widget.locator('.widget-item__meta').filter({ hasText: '明天 10:00' })).toBeVisible();

    await expect(main.locator('[data-testid="metric-todo"] .metric-card__value')).toHaveText('1');
    await main.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务', exact: true }).click();
    const todoCard = main.locator('.board-col[data-status="todo"] .task-card').filter({ hasText: '提交周报' });
    await expect(todoCard).toBeVisible();

    const tasks = await main.evaluate(async () => {
      const api = (
        globalThis as unknown as {
          api: { tasks: { list(): Promise<{ tasks: Array<Record<string, unknown>> }> } };
        }
      ).api;
      return (await api.tasks.list()).tasks;
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      title: '提交周报',
      status: 'todo',
      sourceType: 'nl',
      createdBy: { type: 'user', captureMethod: 'widget' }
    });
    expect(tasks[0]?.['sourceRef']).toMatchObject({ captureMethod: 'widget' });
    const taskId = String(tasks[0]?.['id']);

    await widget.getByRole('checkbox', { name: '完成：提交周报' }).click();
    await expect(widgetTitle).toHaveCount(0);
    await expect(widget.getByRole('status').filter({ hasText: '已完成「提交周报」' })).toBeVisible();
    await expect(widget.getByRole('button', { name: '撤销', exact: true })).toBeVisible();
    await expect(main.locator('.board-col[data-status="done"] .task-card').filter({ hasText: '提交周报' })).toBeVisible();

    await widget.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(widgetTitle).toBeVisible();
    await expect(todoCard).toBeVisible();

    await widget.getByRole('button', { name: '打开任务：提交周报', exact: true }).click();
    const detail = main.getByTestId('task-detail-dialog');
    await expect(detail).toBeVisible();
    await expect(detail).toContainText('提交周报');
    await expect.poll(() => main.url()).toContain(`/tasks?task=${taskId}`);
    expect(pageErrors).toEqual([]);
  });

  test('双不透明度、隐私、折叠胶囊、点击穿透恢复与设置持久化', async () => {
    dataDir = createIsolatedDataDir('cotask-e2e-m3-widget-prefs');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    const electronApp = launched.app;
    const main = launched.page;
    main.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(main.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    const widget = await waitForWidgetPage(electronApp);
    widget.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(widget.getByText('没有待办，享受安静的一刻')).toBeVisible();
    await widget.getByLabel('添加待办').fill('回复客户');
    await widget.getByLabel('添加待办').press('Enter');
    await expect(widget.locator('.widget-item__title').filter({ hasText: '回复客户' })).toBeVisible();

    const initial = await readWidgetState(widget);
    expect(initial).toMatchObject({
      alpha: 88,
      windowOpacity: 100,
      folded: false,
      privacy: false,
      clickThrough: false,
      alwaysOnTop: true
    });
    const initialWindow = await readWidgetWindowInfo(electronApp);
    expect(initialWindow).toMatchObject({ visible: true, opacity: 1, alwaysOnTop: true });
    expect(initialWindow?.bounds).toMatchObject({ width: 340, height: 460 });

    await widget.getByRole('button', { name: '更多选项', exact: true }).click();
    const menu = widget.getByRole('menu', { name: '待办窗选项' });
    await expect(menu).toBeVisible();
    await setRangeValue(widget, '背景不透明度', 30);
    await expect.poll(async () => (await readWidgetState(widget)).alpha).toBe(30);
    await expect(widget.getByTestId('todo-widget')).toHaveClass(/is-low-opacity/);
    expect((await readWidgetWindowInfo(electronApp))?.opacity).toBeCloseTo(1, 2);

    await setRangeValue(widget, '整窗不透明度', 70);
    await expect.poll(async () => (await readWidgetState(widget)).windowOpacity).toBe(70);
    await expect.poll(async () => (await readWidgetWindowInfo(electronApp))?.opacity ?? 0).toBeCloseTo(0.7, 2);
    expect((await readWidgetState(widget)).alpha).toBe(30);

    await menu.getByRole('switch', { name: '隐私模式', exact: true }).click();
    await expect.poll(async () => (await readWidgetState(widget)).privacy).toBe(true);
    await expect(widget.locator('.widget-head__title')).toHaveText('•••（1 项待办）');
    await expect(widget.getByText('隐私模式：标题与详情已隐藏，仅显示数量')).toBeVisible();
    await expect(widget.getByRole('button', { name: '打开任务（标题已隐藏）', exact: true })).toBeVisible();
    await expect(widget.getByText('回复客户')).toHaveCount(0);

    await widget.getByRole('checkbox', { name: '完成待办（标题已隐藏）', exact: true }).click();
    await expect(widget.getByRole('status').filter({ hasText: '已完成一项待办' })).toBeVisible();
    await expect(widget.getByRole('status')).not.toContainText('回复客户');
    await expect(widget.getByText('回复客户')).toHaveCount(0);
    await expect(widget.locator('.widget-head__title')).toHaveText('•••（0 项待办）');
    await widget.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(widget.getByRole('status')).toHaveCount(0);
    await expect(widget.locator('.widget-head__title')).toHaveText('•••（1 项待办）');
    await expect(widget.getByRole('button', { name: '打开任务（标题已隐藏）', exact: true })).toBeVisible();
    await expect(widget.getByText('回复客户')).toHaveCount(0);

    await widget.getByRole('button', { name: '折叠为胶囊', exact: true }).click();
    await expect(widget.getByTestId('todo-widget')).toHaveAttribute('data-folded', 'true');
    await expect.poll(async () => (await readWidgetWindowInfo(electronApp))?.bounds ?? null).toMatchObject({ width: 180, height: 48 });
    await expect(widget.locator('.widget-capsule__text')).toHaveText('•••（1 项待办）');
    await widget.getByRole('button', { name: '展开待办窗', exact: true }).click();
    await expect(widget.getByTestId('todo-widget')).toHaveAttribute('data-folded', 'false');
    await expect.poll(async () => (await readWidgetWindowInfo(electronApp))?.bounds ?? null).toMatchObject({ width: 340, height: 460 });

    if ((await widget.getByRole('menu', { name: '待办窗选项' }).count()) === 0) {
      await widget.getByRole('button', { name: '更多选项', exact: true }).click();
    }
    await widget.getByRole('switch', { name: '点击穿透', exact: true }).click();
    await expect.poll(async () => (await readWidgetState(widget)).clickThrough).toBe(true);
    await expect(widget.getByText('点击穿透已开启 · Ctrl+Alt+P 恢复鼠标交互')).toBeVisible();
    expect(
      await electronApp.evaluate(({ globalShortcut }) =>
        ['CommandOrControl+Alt+P', 'Alt+Shift+P'].some((accelerator) => globalShortcut.isRegistered(accelerator))
      )
    ).toBe(true);
    await widget.evaluate(() => {
      const api = (globalThis as unknown as { api: { widget: { restore(): void } } }).api;
      api.widget.restore();
    });
    await expect.poll(async () => (await readWidgetState(widget)).clickThrough).toBe(false);
    await expect(widget.getByText('点击穿透已开启 · Ctrl+Alt+P 恢复鼠标交互')).toHaveCount(0);
    expect(
      await electronApp.evaluate(({ globalShortcut }) =>
        ['CommandOrControl+Alt+P', 'Alt+Shift+P'].some((accelerator) => globalShortcut.isRegistered(accelerator))
      )
    ).toBe(false);

    if ((await widget.getByRole('menu', { name: '待办窗选项' }).count()) === 0) {
      await widget.getByRole('button', { name: '更多选项', exact: true }).click();
    }
    await widget.getByRole('switch', { name: '窗口置顶', exact: true }).click();
    await expect.poll(async () => (await readWidgetState(widget)).alwaysOnTop).toBe(false);
    await expect.poll(async () => (await readWidgetWindowInfo(electronApp))?.alwaysOnTop ?? true).toBe(false);

    await electronApp.close();
    app = undefined;
    const relaunched = await launchElectron(dataDir);
    app = relaunched.app;
    const relaunchedApp = relaunched.app;
    const main2 = relaunched.page;
    main2.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(main2.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    const widget2 = await waitForWidgetPage(relaunchedApp);
    widget2.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(widget2.getByTestId('todo-widget')).toHaveClass(/is-low-opacity/);
    await expect.poll(async () => (await readWidgetState(widget2)).alpha).toBe(30);
    await expect.poll(async () => (await readWidgetState(widget2)).windowOpacity).toBe(70);
    const restoredState = await readWidgetState(widget2);
    expect(restoredState).toMatchObject({
      alpha: 30,
      windowOpacity: 70,
      folded: false,
      privacy: true,
      clickThrough: false,
      alwaysOnTop: false
    });
    const restoredWindow = await readWidgetWindowInfo(relaunchedApp);
    expect(restoredWindow).toMatchObject({ visible: true, alwaysOnTop: false });
    expect(restoredWindow?.opacity).toBeCloseTo(0.7, 2);
    await expect(widget2.locator('.widget-head__title')).toHaveText('•••（1 项待办）');

    await widget2.getByRole('button', { name: '关闭待办窗', exact: true }).click();
    await expect.poll(async () => (await readWidgetWindowInfo(relaunchedApp))?.visible ?? true).toBe(false);
    expect(pageErrors).toEqual([]);
  });
});
