import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import { controlledQoderEnv, createQoderFixture } from './support/qoder-fixture';

/** 以下类型只在 page.evaluate 回调内使用，编译后被擦除，不依赖 DOM lib。 */
interface RendererSurface {
  innerWidth: number;
  innerHeight: number;
  history: { replaceState(data: unknown, unused: string, url?: string | URL | null): void };
  location: { hash: string };
  document: {
    documentElement: { scrollWidth: number; clientWidth: number };
    querySelector(selector: string): { scrollWidth: number; clientWidth: number } | null;
  };
  api: {
    appearance: {
      get(): Promise<{ mode: string; accent: string }>;
    };
  };
}

async function resizeContent(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
      if (!win) throw new Error('未找到主窗口');
      win.setContentSize(size.width, size.height);
    },
    { width, height }
  );
}

async function openSettingsFromNav(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
}

async function waitForDbReady(page: Page): Promise<void> {
  await expect(page.getByTestId('settings-db-indicator')).toContainText('数据库正常');
}

async function currentHash(page: Page): Promise<string> {
  return page.evaluate(() => (globalThis as unknown as RendererSurface).location.hash);
}

async function layoutMetrics(
  page: Page
): Promise<{ viewportWidth: number; viewportHeight: number; docOverflow: number; mainOverflow: number }> {
  return page.evaluate(() => {
    const surface = globalThis as unknown as RendererSurface;
    const main = surface.document.querySelector('#main-content');
    return {
      viewportWidth: surface.innerWidth,
      viewportHeight: surface.innerHeight,
      docOverflow: surface.document.documentElement.scrollWidth - surface.innerWidth,
      mainOverflow: main ? main.scrollWidth - main.clientWidth : 0
    };
  });
}

test.describe('CoTask 设置页独立工作区', () => {
  test('独立两栏布局、分组侧栏与状态栏展示真实本机状态，返回回退到总览', async () => {
    const dataDir = createIsolatedDataDir('cotask-e2e-settings-layout');
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();

      // 以无历史栈的入口直达设置，验证「返回」在没有上一页时回退到总览
      await page.evaluate(() => {
        const surface = globalThis as unknown as RendererSurface;
        surface.history.replaceState(null, '', '#/settings');
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
      await waitForDbReady(page);

      await expect(page.getByRole('navigation', { name: '主导航' })).toHaveCount(0);
      const sidebar = page.getByRole('complementary', { name: '设置侧栏' });
      await expect(sidebar).toBeVisible();
      const settingsNav = page.getByRole('navigation', { name: '设置导航' });
      await expect(settingsNav.locator('.settings-group__label')).toHaveText(['界面', '智能体', '工作区']);
      await expect(page.getByTestId('settings-nav-appearance')).toHaveAttribute('aria-current', 'page');
      for (const id of ['widget', 'agents', 'external', 'models', 'workspace']) {
        await expect(page.getByTestId(`settings-nav-${id}`)).toBeVisible();
      }
      await expect(page.getByPlaceholder('搜索设置...')).toBeVisible();

      const statusbar = page.getByTestId('settings-statusbar');
      await expect(statusbar).toBeVisible();
      await expect(statusbar).toContainText('数据库正常');
      await expect(statusbar).toContainText('本地工作区 · 无云端同步');
      await expect(statusbar).toContainText('M0 原型 · 本地演示数据');
      const resolvedTheme = await page.locator('html').getAttribute('data-theme');
      expect(resolvedTheme === 'light' || resolvedTheme === 'dark').toBe(true);
      const themeLabel = resolvedTheme === 'dark' ? '深色' : '浅色';
      const appearanceIndicator = page.getByTestId('settings-appearance-indicator');
      await expect(appearanceIndicator).toContainText(`${themeLabel} · 松绿`);
      await expect(appearanceIndicator.locator('.app-statusbar__swatch')).toHaveAttribute(
        'data-theme',
        resolvedTheme ?? ''
      );
      await expect(appearanceIndicator.locator('.app-statusbar__swatch')).toHaveAttribute(
        'data-accent',
        'jade'
      );

      // 默认窗口宽度下为两栏：左侧设置侧栏 → 右侧主内容；外观为控件列 + 预览列
      const sidebarBox = await sidebar.boundingBox();
      const mainBox = await page.locator('#main-content').boundingBox();
      expect(sidebarBox).not.toBeNull();
      expect(mainBox).not.toBeNull();
      expect(sidebarBox!.x + sidebarBox!.width).toBeLessThanOrEqual(mainBox!.x + 1);
      const controlsBox = await page.locator('.settings-appearance__controls').boundingBox();
      const previewBox = await page.locator('.settings-preview').boundingBox();
      expect(controlsBox).not.toBeNull();
      expect(previewBox).not.toBeNull();
      expect(controlsBox!.x + controlsBox!.width).toBeLessThanOrEqual(previewBox!.x + 1);
      const statusBox = await statusbar.boundingBox();
      expect(statusBox).not.toBeNull();
      expect(statusBox!.y + statusBox!.height).toBeGreaterThanOrEqual(mainBox!.y + mainBox!.height - 1);
      const normalizeText = (value: string) => value.replace(/\s+/g, ' ').trim();
      const settingsStatusText = normalizeText(await statusbar.innerText());

      // 待办窗入口融入设置左侧导航，点击即打开预览弹窗
      await page.getByTestId('settings-nav-widget').click();
      const widgetDialog = page.getByTestId('widget-preview-dialog');
      await expect(widgetDialog).toBeVisible();
      await expect(widgetDialog.getByRole('heading', { name: '待办窗预览', exact: true })).toBeVisible();
      await widgetDialog.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(widgetDialog).toBeHidden();
      await expect(page.getByTestId('settings-nav-widget')).toHaveAttribute('aria-current', 'page');
      await expect(page.getByTestId('settings-panel-widget')).toBeVisible();
      await expect(page.getByTestId('settings-widget-pending-badge')).toHaveText(/^未完成待办 \d+$/);
      await expect(page.getByTestId('settings-open-widget')).toBeVisible();
      await page.getByTestId('settings-open-widget').click();
      await expect(widgetDialog).toBeVisible();
      await expect(widgetDialog.getByRole('heading', { name: '待办窗预览', exact: true })).toBeVisible();
      await widgetDialog.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(widgetDialog).toBeHidden();

      await page.getByTestId('settings-back').click();
      await expect.poll(() => currentHash(page)).toBe('#/overview');
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();

      // 首页底部状态栏与设置页 footer 同步；侧栏底部仅保留设置入口
      const homeStatusbar = page.getByTestId('app-statusbar');
      await expect(homeStatusbar).toBeVisible();
      await expect(page.getByTestId('app-db-indicator')).toContainText('数据库正常');
      await expect(homeStatusbar).toContainText('本地工作区 · 无云端同步');
      await expect(homeStatusbar).toContainText('M0 原型 · 本地演示数据');
      const homeAppearance = page.getByTestId('app-appearance-indicator');
      await expect(homeAppearance).toContainText(`${themeLabel} · 松绿`);
      await expect(homeAppearance.locator('.app-statusbar__swatch')).toHaveAttribute(
        'data-theme',
        resolvedTheme ?? ''
      );
      await expect(homeAppearance.locator('.app-statusbar__swatch')).toHaveAttribute('data-accent', 'jade');
      const homeStatusBox = await homeStatusbar.boundingBox();
      expect(homeStatusBox).not.toBeNull();
      expect(homeStatusBox!.width).toBe(statusBox!.width);
      expect(homeStatusBox!.height).toBe(statusBox!.height);
      expect(normalizeText(await homeStatusbar.innerText())).toBe(settingsStatusText);
      const homeFoot = page.locator('.sidebar__foot');
      await expect(homeFoot.getByRole('link')).toHaveCount(1);
      await expect(homeFoot.getByRole('link', { name: '设置', exact: true })).toBeVisible();
      await expect(homeFoot).toHaveText('设置');
      await expect(page.locator('.sidebar')).not.toContainText('桌面与偏好');
      const sidebarItems = page.locator('.sidebar__nav-list > *');
      await expect(sidebarItems).toHaveCount(5);
      for (const [index, label] of ['总览', '任务', '收件箱', '智能体'].entries()) {
        await expect(sidebarItems.nth(index)).toHaveAttribute('aria-label', label);
      }
      await expect(sidebarItems.nth(4)).toHaveClass(/sidebar__section-label/);
      await expect(sidebarItems.nth(4)).toHaveText('工作区');
      await expect(
        page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '会话', exact: true })
      ).toHaveCount(0);
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('外观变更即时应用到预览与状态栏，可对比默认松绿并写入主进程', async () => {
    const dataDir = createIsolatedDataDir('cotask-e2e-settings-appearance');
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await openSettingsFromNav(page);
      await waitForDbReady(page);
      const html = page.locator('html');
      const indicator = page.getByTestId('settings-appearance-indicator');
      const swatch = indicator.locator('.app-statusbar__swatch');
      const meta = page.locator('.settings-view__meta');

      const compareToggle = page.getByTestId('compare-default-toggle');
      await expect(html).toHaveAttribute('data-accent', 'jade');
      await expect(page.getByTestId('preview-jade')).toBeVisible();
      await expect(compareToggle).toBeDisabled();
      await expect(compareToggle).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('preview-jade')).toHaveCount(1);
      await expect(indicator).toContainText('松绿');
      await expect(meta).toContainText('松绿');

      await page.getByTestId('accent-option-amber').click();
      await expect(html).toHaveAttribute('data-accent', 'amber');
      await expect(page.getByTestId('preview-amber')).toBeVisible();
      await expect(page.getByTestId('preview-jade')).toHaveCount(0);
      await expect(compareToggle).toBeEnabled();
      await expect(indicator).toContainText('琥珀');
      await expect(meta).toContainText('琥珀');
      await expect(swatch).toHaveAttribute('data-accent', 'amber');

      await page.getByTestId('theme-option-dark').click();
      await expect(html).toHaveAttribute('data-theme', 'dark');
      await expect(page.getByTestId('preview-amber')).toHaveAttribute('data-theme', 'dark');
      await expect(swatch).toHaveAttribute('data-theme', 'dark');
      await expect(indicator).toContainText('深色 · 琥珀');
      await expect(meta).toContainText('深色 · 琥珀');

      await expect(compareToggle).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('preview-jade')).toHaveCount(0);
      await compareToggle.click();
      await expect(compareToggle).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('preview-amber')).toBeVisible();
      const defaultPreview = page.getByTestId('preview-jade');
      await expect(defaultPreview).toBeVisible();
      await expect(defaultPreview).toHaveAttribute('data-accent', 'jade');
      await expect(defaultPreview).toHaveAttribute('data-theme', 'dark');
      await expect(page.locator('.preview-col__label').filter({ hasText: '默认 · 松绿' })).toContainText('对比');
      await compareToggle.click();
      await expect(compareToggle).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByTestId('preview-jade')).toHaveCount(0);

      await expect
        .poll(() =>
          page.evaluate(() => (globalThis as unknown as RendererSurface).api.appearance.get())
        )
        .toEqual({ mode: 'dark', accent: 'amber' });

      // 外观变更同步到首页底部 footer
      await page.getByTestId('settings-back').click();
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      const homeAppearance = page.getByTestId('app-appearance-indicator');
      await expect(homeAppearance).toContainText('深色 · 琥珀');
      await expect(homeAppearance.locator('.app-statusbar__swatch')).toHaveAttribute('data-theme', 'dark');
      await expect(homeAppearance.locator('.app-statusbar__swatch')).toHaveAttribute('data-accent', 'amber');
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('设置搜索支持多关键词、自动切换、回车定位、Esc 清空与空态重置', async () => {
    const dataDir = createIsolatedDataDir('cotask-e2e-settings-search');
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await openSettingsFromNav(page);
      const search = page.getByLabel('搜索设置');
      const nav = page.getByRole('navigation', { name: '设置导航' });
      const searchStatus = page.locator('.settings-sidebar').getByRole('status');
      await expect(nav.getByRole('button')).toHaveCount(6);

      await search.fill('待办窗');
      await expect(nav.getByRole('button')).toHaveCount(1);
      await expect(page.getByTestId('settings-nav-widget')).toBeVisible();
      await expect(page.getByTestId('settings-panel-widget')).toBeVisible();
      await expect(searchStatus).toHaveText('找到 1 项设置');
      // 搜索回车只定位面板，不触发待办窗预览弹窗
      await search.press('Enter');
      await expect(search).toBeFocused();
      await expect(page.getByTestId('settings-nav-widget')).toHaveAttribute('aria-current', 'page');
      await expect(page.getByTestId('settings-panel-widget')).toBeVisible();
      await expect(page.getByTestId('widget-preview-dialog')).toBeHidden();

      await search.fill('模型');
      await expect(nav.getByRole('button')).toHaveCount(1);
      await expect(page.getByTestId('settings-nav-models')).toBeVisible();
      await expect(page.getByTestId('settings-panel-models')).toBeVisible();
      await expect(searchStatus).toHaveText('找到 1 项设置');

      await search.fill('数据库 备份');
      await expect(nav.getByRole('button')).toHaveCount(1);
      await expect(page.getByTestId('settings-nav-workspace')).toBeVisible();
      await expect(page.getByTestId('settings-panel-workspace')).toBeVisible();
      await expect(searchStatus).toHaveText('找到 1 项设置');

      await search.fill('不存在词');
      await expect(nav.getByRole('button')).toHaveCount(0);
      await expect(nav).toContainText('没有匹配的设置项');
      const empty = page.getByTestId('settings-search-empty');
      await expect(empty).toBeVisible();
      await expect(empty).toContainText('没有与「不存在词」匹配的设置项');
      await expect(searchStatus).toHaveText('没有找到匹配的设置');

      await page.getByTestId('settings-search-reset').click();
      await expect(search).toHaveValue('');
      await expect(nav.getByRole('button')).toHaveCount(6);
      await expect(page.getByTestId('settings-panel-workspace')).toBeVisible();

      // 当前停留在工作区；「同步」同时命中外观与工作区，回车定位到第一项外观
      await search.fill('同步');
      await expect(nav.getByRole('button')).toHaveCount(2);
      await expect(page.getByTestId('settings-panel-workspace')).toBeVisible();
      await search.press('Enter');
      await expect(page.getByTestId('settings-panel-appearance')).toBeVisible();
      await expect(page.getByTestId('settings-nav-appearance')).toHaveAttribute('aria-current', 'page');

      await search.press('Escape');
      await expect(search).toHaveValue('');
      await expect(search).toBeFocused();
      await expect(nav.getByRole('button')).toHaveCount(6);
      await expect(page.getByTestId('settings-search-clear')).toHaveCount(0);

      await search.fill('模型');
      await expect(page.getByTestId('settings-panel-models')).toBeVisible();
      await page.getByTestId('settings-search-clear').click();
      await expect(search).toHaveValue('');
      await expect(search).toBeFocused();
      await expect(nav.getByRole('button')).toHaveCount(6);
      await expect(page.getByTestId('settings-panel-models')).toBeVisible();

      await search.fill('外部智能体');
      await expect(nav.getByRole('button')).toHaveCount(1);
      await expect(page.getByTestId('settings-nav-external')).toBeVisible();
      await expect(page.getByTestId('settings-panel-external')).toBeVisible();
      await expect(searchStatus).toHaveText('找到 1 项设置');
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('智能体、模型服务与工作区读取本机真实概况并保留跳转入口', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-settings-sections');
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await openSettingsFromNav(page);
      await waitForDbReady(page);

      await page.getByTestId('settings-nav-agents').click();
      const agentsPanel = page.getByTestId('settings-panel-agents');
      await expect(agentsPanel).toBeVisible();
      await expect(agentsPanel.getByRole('heading', { level: 2, name: '智能体', exact: true })).toBeVisible();
      const agentCard = agentsPanel.getByTestId('agent-card-agent_mock');
      await expect(agentCard).toBeVisible();
      await expect(agentCard).toContainText('本地 Mock ACP 智能体');
      await expect(agentCard).toContainText('内置模板');
      await expect(agentCard).toContainText('权限模式');
      await expect(agentCard).toContainText('允许主动建任务');
      await expect(agentCard).toContainText('默认关闭');
      await expect(page.getByTestId('settings-agent-total').locator('.settings-stat__value')).toHaveText('1');
      await expect(page.getByTestId('settings-agent-connected').locator('.settings-stat__value')).toHaveText('0');
      await expect(page.getByTestId('settings-agent-proactive').locator('.settings-stat__value')).toHaveText('0');
      await expect.poll(() => currentHash(page)).toBe('#/settings');
      await expect(page.getByTestId('settings-open-agents')).toHaveCount(0);
      await expect(page.getByTestId('settings-open-models')).toHaveCount(0);

      await page.getByTestId('settings-nav-models').click();
      const modelsPanel = page.getByTestId('settings-panel-models');
      await expect(modelsPanel).toBeVisible();
      await expect(page.getByTestId('settings-model-status')).toHaveText('未配置');
      await expect(modelsPanel).toContainText('任务助手模型');
      await expect(modelsPanel).toContainText('服务商');
      await expect(modelsPanel).toContainText('请求超时');
      await expect(modelsPanel).toContainText('4 秒');
      await expect(page.getByTestId('settings-model-description')).toContainText('本地规则草稿');
      await expect(modelsPanel).toContainText('API Key 不会在此页展示');
      const modelConfig = page.getByTestId('settings-model-config');
      await expect(modelConfig).toBeVisible();
      await expect(modelConfig.getByRole('heading', { level: 3, name: '模型服务配置', exact: true })).toBeVisible();
      await expect(
        modelConfig.getByRole('heading', { level: 2, name: '模型服务（OpenAI 兼容）', exact: true })
      ).toBeVisible();
      await expect(modelConfig.getByLabel('模型服务 Base URL')).toHaveValue('https://api.example.com/v1');
      await modelConfig.getByRole('button', { name: '测试连接', exact: true }).click();
      await expect(modelConfig).toContainText('已连通 · qwen-plus');
      await expect(page.locator('.toast-viewport .toast')).toContainText('模型服务连接正常');
      await expect.poll(() => currentHash(page)).toBe('#/settings');

      await page.getByTestId('settings-nav-workspace').click();
      const workspacePanel = page.getByTestId('settings-panel-workspace');
      await expect(workspacePanel).toBeVisible();
      await expect(page.getByTestId('settings-count-tasks').locator('.settings-stat__value')).toHaveText('0');
      await expect(page.getByTestId('settings-count-sessions').locator('.settings-stat__value')).toHaveText('0');
      await expect(page.getByTestId('settings-count-agents').locator('.settings-stat__value')).toHaveText('1');
      await expect(page.getByTestId('settings-count-sources').locator('.settings-stat__value')).toHaveText('2');
      await expect(page.getByTestId('settings-workspace-db-badge')).toHaveText('数据库正常');
      await expect(workspacePanel).toContainText('SQLite · WAL');
      await expect(workspacePanel).toContainText('每日启动备份 · 备份目录最多保留 7 份');
      await expect(workspacePanel).toContainText('未启用（仅本机）');
      await expect(workspacePanel).toContainText('M0 原型 · 本地演示数据');

      await page.getByTestId('settings-open-stats').click();
      await expect.poll(() => currentHash(page)).toBe('#/overview?view=stats');
      await expect(page.locator('.stats-view')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();

      await openSettingsFromNav(page);
      await page.getByTestId('settings-nav-workspace').click();
      await page.getByTestId('settings-open-inbox').click();
      await expect.poll(() => currentHash(page)).toBe('#/inbox');
      await expect(page.getByRole('heading', { level: 1, name: '收件箱', exact: true })).toBeVisible();

      await openSettingsFromNav(page);
      await page.getByTestId('settings-nav-workspace').click();
      await page.getByTestId('settings-open-agents-from-workspace').click();
      await expect.poll(() => currentHash(page)).toBe('#/agents');
      await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('最小窗口 1080×680 下保持两栏骨架、预览纵向堆叠且无横向溢出', async () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-settings-narrow-fixture-'));
    const fixture = createQoderFixture(fixtureRoot);
    const dataDir = createIsolatedDataDir('cotask-e2e-settings-narrow');
    const { app, page } = await launchElectron(dataDir, controlledQoderEnv(fixtureRoot, fixture.prefix));
    try {
      await resizeContent(app, 1080, 680);
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await openSettingsFromNav(page);
      await waitForDbReady(page);

      const sidebarBox = await page.getByRole('complementary', { name: '设置侧栏' }).boundingBox();
      const mainBox = await page.locator('#main-content').boundingBox();
      expect(sidebarBox).not.toBeNull();
      expect(mainBox).not.toBeNull();
      expect(sidebarBox!.x + sidebarBox!.width).toBeLessThanOrEqual(mainBox!.x + 1);

      const controlsBox = await page.locator('.settings-appearance__controls').boundingBox();
      const previewBox = await page.locator('.settings-preview').boundingBox();
      expect(controlsBox).not.toBeNull();
      expect(previewBox).not.toBeNull();
      expect(previewBox!.y).toBeGreaterThan(controlsBox!.y + controlsBox!.height - 1);

      const metrics = await layoutMetrics(page);
      expect(metrics.viewportWidth).toBe(1080);
      expect(metrics.viewportHeight).toBe(680);
      expect(metrics.docOverflow).toBeLessThanOrEqual(0);
      expect(metrics.mainOverflow).toBeLessThanOrEqual(0);

      // 外部智能体面板在最小窗口下同样无横向溢出，目录保持双列卡片
      await page.getByTestId('settings-nav-external').click();
      const externalPanel = page.getByTestId('settings-panel-external');
      await expect(externalPanel).toBeVisible();
      await expect(page.getByTestId('external-catalog-card-codex')).toBeVisible();
      const externalMetrics = await layoutMetrics(page);
      expect(externalMetrics.viewportWidth).toBe(1080);
      expect(externalMetrics.docOverflow).toBeLessThanOrEqual(0);
      expect(externalMetrics.mainOverflow).toBeLessThanOrEqual(0);
      const codexBox = await page.getByTestId('external-catalog-card-codex').boundingBox();
      const cursorBox = await page.getByTestId('external-catalog-card-cursor').boundingBox();
      expect(codexBox).not.toBeNull();
      expect(cursorBox).not.toBeNull();
      expect(Math.abs(codexBox!.y - cursorBox!.y)).toBeLessThanOrEqual(1);
      expect(codexBox!.x + codexBox!.width).toBeLessThanOrEqual(cursorBox!.x + 1);

      // 最小窗口下运行设置弹窗与展开的模型下拉同样不横向溢出
      const externalSettings = page.getByTestId('external-agent-settings-qoder-cn');
      await expect(externalSettings).toBeEnabled({ timeout: 15_000 });
      await externalSettings.click();
      const runtimeDialog = page.getByTestId('external-runtime-settings-dialog');
      await expect(runtimeDialog).toBeVisible();
      const runtimeBox = await runtimeDialog.boundingBox();
      expect(runtimeBox).not.toBeNull();
      expect(runtimeBox!.x).toBeGreaterThanOrEqual(0);
      expect(runtimeBox!.x + runtimeBox!.width).toBeLessThanOrEqual(1081);
      await runtimeDialog.getByTestId('external-model-trigger').click();
      await expect(runtimeDialog.getByTestId('external-model-panel')).toBeVisible();
      await expect(
        runtimeDialog.getByRole('listbox', { name: '默认模型' }).getByRole('option')
      ).toHaveCount(16);
      const runtimeMetrics = await layoutMetrics(page);
      expect(runtimeMetrics.docOverflow).toBeLessThanOrEqual(0);
      expect(runtimeMetrics.mainOverflow).toBeLessThanOrEqual(0);
      const runtimePanelBox = await runtimeDialog
        .getByTestId('external-model-panel')
        .boundingBox();
      expect(runtimePanelBox).not.toBeNull();
      expect(runtimePanelBox!.x + runtimePanelBox!.width).toBeLessThanOrEqual(
        runtimeBox!.x + runtimeBox!.width + 1
      );
      await runtimeDialog.getByRole('button', { name: '取消', exact: true }).click();
      await expect(runtimeDialog).toBeHidden();

      const statusbar = page.getByTestId('settings-statusbar');
      const statusBox = await statusbar.boundingBox();
      expect(statusBox).not.toBeNull();
      expect(statusBox!.height).toBeLessThanOrEqual(40);
      expect(statusBox!.y + statusBox!.height).toBeGreaterThanOrEqual(679);
      await expect(statusbar).toContainText('数据库正常');
      await expect(statusbar).toContainText('M0 原型 · 本地演示数据');

      // 高度受限（类似打开开发者工具挤压内容区）时侧栏搜索框不被压缩，侧栏改为滚动。
      // 窗口有最小高度限制，用 CDP 覆盖视口高度模拟渲染区被挤压。
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1080,
          height: 300,
          deviceScaleFactor: 1,
          mobile: false
        });
        const searchBox = await page.locator('.settings-search').boundingBox();
        expect(searchBox).not.toBeNull();
        expect(searchBox!.height).toBeGreaterThanOrEqual(34);
        const sidebarScroll = await page.locator('.settings-sidebar').evaluate((el) => ({
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight
        }));
        expect(sidebarScroll.scrollHeight).toBeGreaterThan(sidebarScroll.clientHeight);
      } finally {
        await cdp.send('Emulation.clearDeviceMetricsOverride');
      }
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });
});
