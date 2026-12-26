import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  cleanupDataDir,
  createIsolatedDataDir,
  launchElectron,
  projectRoot
} from './support/launch';

interface OnboardingStateSnapshot {
  completed: boolean;
  widgetEnabled: boolean;
  completedAt: string | null;
}

interface RendererSurface {
  api: {
    onboarding: { get(): Promise<OnboardingStateSnapshot> };
    agents: { list(): Promise<{ agents: Array<{ name: string }> }> };
  };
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

async function expectNoWidgetWindow(app: ElectronApplication, page: Page): Promise<void> {
  await page.waitForTimeout(600);
  const urls = app.windows().map((candidate) => candidate.url());
  expect(urls.some((url) => url.includes('widget.html'))).toBe(false);
}

test.describe('M7 首次启动引导', () => {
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

  test('5 步引导完成外观、可选配置、待办窗与第一个任务，重启后保留', async () => {
    test.setTimeout(120_000);
    dataDir = createIsolatedDataDir('cotast-e2e-m7-onboarding');
    const launched = await launchElectron(dataDir, {}, { completeOnboarding: false });
    app = launched.app;
    const page = launched.page;
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const wizard = page.getByTestId('onboarding-wizard');
    await expect(wizard).toBeVisible();
    await expect(wizard.getByRole('heading', { name: '选择外观' })).toBeVisible();

    await page.getByTestId('onboarding-theme-mode-dark').click();
    await page.getByTestId('onboarding-accent-amber').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'amber');

    await page.getByTestId('onboarding-next').click();
    await expect(page.getByTestId('onboarding-step-1')).toBeVisible();
    await expect(page.getByTestId('onboarding-llm-status')).toContainText('尚未配置模型服务');

    await page.getByTestId('onboarding-next').click();
    await expect(page.getByTestId('onboarding-step-2')).toBeVisible();
    const mockTest = page.getByTestId('onboarding-agent-test-agent_mock');
    await expect(mockTest).toBeVisible();
    await mockTest.click();
    await expect(
      page.locator('.onboarding-agent').filter({ hasText: '本地 Mock ACP 智能体' }).getByRole('status')
    ).toContainText('连接正常', { timeout: 20_000 });

    const customName = '自定义 Mock ACP';
    const mockScript = path.resolve(projectRoot, 'tests/mock-acp-agent/src/index.js');
    await page.getByTestId('onboarding-add-agent-name').fill(customName);
    await page.getByTestId('onboarding-add-agent-command').fill(`"${process.execPath}" "${mockScript}"`);
    await page.getByTestId('onboarding-add-agent-submit').click();
    const customRow = page.locator('.onboarding-agent').filter({ hasText: customName });
    await expect(customRow).toBeVisible();
    await customRow.getByRole('button', { name: '测试连接' }).click();
    await expect(customRow.getByRole('status')).toContainText('连接正常', { timeout: 20_000 });

    await page.getByTestId('onboarding-next').click();
    await expect(page.getByTestId('onboarding-step-3')).toBeVisible();
    const widgetToggle = page.getByRole('switch', { name: '启动后显示桌面待办窗' });
    await expect(widgetToggle).toHaveAttribute('aria-checked', 'true');

    await page.getByTestId('onboarding-next').click();
    await expect(page.getByTestId('onboarding-step-4')).toBeVisible();
    await page.getByTestId('onboarding-first-task').fill('明天 10 点 提交首周周报');
    await page.getByTestId('onboarding-finish-create').click();
    await expect(wizard).toBeHidden({ timeout: 20_000 });
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();

    const widget = await waitForWidgetPage(app);
    widget.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(widget.locator('.widget-item__title').filter({ hasText: '周报' })).toBeVisible();

    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
    await expect(page.locator('.task-card').filter({ hasText: '周报' }).first()).toBeVisible();

    const state = await page.evaluate(() =>
      (globalThis as unknown as RendererSurface).api.onboarding.get()
    );
    expect(state).toMatchObject({ completed: true, widgetEnabled: true });
    expect(state.completedAt).toEqual(expect.any(String));
    expect(pageErrors).toEqual([]);

    await app.close();
    app = undefined;

    const restarted = await launchElectron(dataDir, {}, { completeOnboarding: false });
    app = restarted.app;
    restarted.page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(restarted.page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await expect(restarted.page.getByTestId('onboarding-wizard')).toHaveCount(0);
    await expect(restarted.page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(restarted.page.locator('html')).toHaveAttribute('data-accent', 'amber');
    const restartedWidget = await waitForWidgetPage(restarted.app);
    restartedWidget.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(
      restarted.page.evaluate(() => (globalThis as unknown as RendererSurface).api.agents.list())
    ).resolves.toEqual({ agents: expect.arrayContaining([expect.objectContaining({ name: customName })]) });
    expect(pageErrors).toEqual([]);
  });

  test('引导中选择关闭桌面待办后不会自动创建待办窗', async () => {
    dataDir = createIsolatedDataDir('cotast-e2e-m7-onboarding-nowidget');
    const launched = await launchElectron(dataDir, {}, { completeOnboarding: false });
    app = launched.app;
    const page = launched.page;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(page.getByTestId('onboarding-wizard')).toBeVisible();
    for (let index = 0; index < 3; index += 1) {
      await page.getByTestId('onboarding-next').click();
    }
    await expect(page.getByTestId('onboarding-step-3')).toBeVisible();
    const toggle = page.getByRole('switch', { name: '启动后显示桌面待办窗' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await page.getByTestId('onboarding-next').click();
    await page.getByTestId('onboarding-finish-skip').click();
    await expect(page.getByTestId('onboarding-wizard')).toBeHidden();
    await expectNoWidgetWindow(app, page);
    expect(
      await page.evaluate(() => (globalThis as unknown as RendererSurface).api.onboarding.get())
    ).toMatchObject({
      completed: true,
      widgetEnabled: false
    });

    await app.close();
    app = undefined;
    const restarted = await launchElectron(dataDir, {}, { completeOnboarding: false });
    app = restarted.app;
    restarted.page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(restarted.page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await expect(restarted.page.getByTestId('onboarding-wizard')).toHaveCount(0);
    await expectNoWidgetWindow(restarted.app, restarted.page);
    expect(pageErrors).toEqual([]);
  });
});
