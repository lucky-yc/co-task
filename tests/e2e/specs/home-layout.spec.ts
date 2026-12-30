import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

const LONG_PROMPT = '请帮我把登录页面的空白问题排查一下并补上回归测试用例';
const LONG_TITLE = '把登录页面的空白问题排查一下…';

interface Harness {
  app: ElectronApplication;
  page: Page;
  errors: string[];
}

function attachErrorListeners(target: Page, errors: string[]): void {
  target.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  target.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
}

async function resizeContent(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
    if (!win) throw new Error('未找到主窗口');
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

async function launchHarness(
  dataDir: string,
  extraEnv: Record<string, string> = {}
): Promise<Harness> {
  const { app, page } = await launchElectron(dataDir, extraEnv);
  const errors: string[] = [];
  attachErrorListeners(page, errors);
  await resizeContent(app, 1440, 900);
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  return { app, page, errors };
}

function isolatedExternalAgentEnv(root: string): Record<string, string> {
  const home = path.join(root, 'home');
  const appData = path.join(root, 'appdata');
  const localAppData = path.join(root, 'localappdata');
  const config = path.join(root, 'qoder-config');
  for (const dir of [home, appData, localAppData, config]) mkdirSync(dir, { recursive: true });
  const systemRoot = process.env['SystemRoot'] ?? process.env['WINDIR'] ?? 'C:\\Windows';
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    QODERCN_CONFIG_DIR: config,
    PATH: [path.join(systemRoot, 'System32'), systemRoot].join(path.delimiter),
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
    COTASK_LOG_LEVEL: 'silent'
  };
}

async function closeHarness(harness: Harness, dataDir: string): Promise<void> {
  await harness.app.close().catch(() => {});
  cleanupDataDir(dataDir);
}

async function actionLabels(scope: ReturnType<Page['locator']>): Promise<Array<string | null>> {
  const buttons = scope.locator('.sb-section__actions button');
  const labels: Array<string | null> = [];
  for (let index = 0; index < (await buttons.count()); index += 1) {
    labels.push(await buttons.nth(index).getAttribute('aria-label'));
  }
  return labels;
}

test.describe('首页会话侧栏、新任务与对话区布局', () => {
  test('工作区/最近任务功能区、新建工作区、目录悬浮操作与分组排序菜单', async () => {
    test.setTimeout(90_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-home-sidebar');
    const demoWorkspace = path.join(dataDir, 'demo-ws');
    mkdirSync(demoWorkspace, { recursive: true });
    const harness = await launchHarness(dataDir, { COTASK_E2E: '1', COTASK_E2E_FOLDER_PICK_PATH: demoWorkspace });
    try {
      const { page, errors } = harness;
      const workspaceHead = page.getByTestId('sidebar-workspace-section');
      const recentHead = page.locator('.sb-recent__head');

      // 工作区标题：折叠箭头 + 从左至右 分组和排序 / 展开和折叠 / 新建工作区
      await expect(workspaceHead).toBeVisible();
      const workspaceToggle = workspaceHead.getByRole('button', { name: '折叠工作区', exact: true });
      await expect(workspaceToggle).toHaveAttribute('aria-expanded', 'true');
      await expect(workspaceToggle).toContainText('工作区');
      expect(await actionLabels(workspaceHead)).toEqual(['分组和排序', '展开和折叠', '新建工作区']);
      await expect(page.locator('#sidebar-workspace-tree')).toBeVisible();
      await workspaceToggle.click();
      await expect(page.locator('#sidebar-workspace-tree')).toBeHidden();
      await expect(workspaceHead.getByRole('button', { name: '展开工作区', exact: true })).toHaveAttribute(
        'aria-expanded',
        'false'
      );
      await workspaceHead.getByRole('button', { name: '展开工作区', exact: true }).click();
      await expect(page.locator('#sidebar-workspace-tree')).toBeVisible();

      // 最近任务标题：同组功能区，第三项为新建会话
      await expect(recentHead).toBeVisible();
      await expect(recentHead.getByRole('button', { name: '折叠最近任务', exact: true })).toContainText('最近任务');
      expect(await actionLabels(recentHead)).toEqual(['分组和排序', '展开和折叠', '新建会话']);
      await expect(page.locator('#sidebar-recent-tree')).toContainText('暂无最近任务');
      await recentHead.getByRole('button', { name: '折叠最近任务', exact: true }).click();
      await expect(page.locator('#sidebar-recent-tree')).toBeHidden();
      await recentHead.getByRole('button', { name: '展开最近任务', exact: true }).click();
      await expect(page.locator('#sidebar-recent-tree')).toBeVisible();

      // 新建工作区对话框
      await workspaceHead.getByRole('button', { name: '新建工作区', exact: true }).click();
      const dialog = page.locator('[data-testid="new-workspace-dialog"]');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('heading', { name: '新建工作区', exact: true })).toBeVisible();
      await dialog.getByLabel('工作区名称').fill('demo-ws');
      await expect(dialog.getByRole('button', { name: '创建工作区', exact: true })).toBeDisabled();
      await dialog.getByRole('button', { name: '选择文件夹', exact: true }).click();
      await expect(dialog.getByLabel('工作区目录路径')).toHaveValue(demoWorkspace);
      await dialog.getByRole('button', { name: '创建工作区', exact: true }).click();
      await expect(dialog).toBeHidden();
      const workspaceTree = page.locator('#sidebar-workspace-tree');
      const dirToggle = workspaceTree.getByRole('button', { name: '折叠：demo-ws', exact: true });
      await expect(dirToggle).toBeVisible();
      await expect(dirToggle).toHaveAttribute('aria-expanded', 'true');
      await expect(workspaceTree).toContainText('暂无任务 :)');

      // 目录悬浮显示更多与新建会话；点击目录展开/折叠
      const dir = workspaceTree.locator('.sb-dir').filter({ hasText: 'demo-ws' });
      const dirActions = dir.locator('.sb-dir__actions');
      await expect(dirActions).toHaveCSS('opacity', '0');
      await dir.hover();
      await expect(dirActions).toHaveCSS('opacity', '1');
      await expect(dir.getByRole('button', { name: 'demo-ws 更多操作', exact: true })).toHaveAttribute('title', '更多');
      await expect(dir.getByRole('button', { name: '在 demo-ws 新建会话', exact: true })).toHaveAttribute(
        'title',
        '新建会话'
      );
      await expect(dirActions.locator('svg.lucide-plus')).toHaveCount(1);
      await dirToggle.click();
      await expect(workspaceTree.getByRole('button', { name: '展开：demo-ws', exact: true })).toBeVisible();
      await expect(workspaceTree).not.toContainText('暂无任务 :)');
      await workspaceTree.getByRole('button', { name: '展开：demo-ws', exact: true }).click();
      await expect(workspaceTree).toContainText('暂无任务 :)');

      // 工作区“展开和折叠”按钮切换全部目录
      await workspaceHead.getByRole('button', { name: '展开和折叠', exact: true }).click();
      await expect(workspaceTree.getByRole('button', { name: '展开：demo-ws', exact: true })).toBeVisible();
      await workspaceHead.getByRole('button', { name: '展开和折叠', exact: true }).click();
      await expect(workspaceTree.getByRole('button', { name: '折叠：demo-ws', exact: true })).toBeVisible();

      // 更多菜单：新建/复制/折叠/移除
      await dir.hover();
      await dir.getByRole('button', { name: 'demo-ws 更多操作', exact: true }).click();
      const dirMenu = dir.getByRole('menu', { name: 'demo-ws 更多操作' });
      await expect(dirMenu).toBeVisible();
      await expect(dirMenu.getByRole('menuitem')).toHaveText(['新建会话', '复制路径', '折叠目录', '移除工作区']);
      await expect(dirMenu.getByRole('menuitem').nth(1)).toBeVisible();
      await dirMenu.getByRole('menuitem', { name: '移除工作区', exact: true }).click();
      await expect(page.locator('.toast').filter({ hasText: '已移除工作区记录' })).toBeVisible();
      await expect(workspaceTree.getByRole('button', { name: '折叠：demo-ws', exact: true })).toHaveCount(0);

      // 工作区分组和排序菜单
      await workspaceHead.getByRole('button', { name: '分组和排序', exact: true }).click();
      const sortMenu = workspaceHead.getByRole('menu', { name: '分组和排序' });
      await expect(sortMenu).toBeVisible();
      const sortItems = sortMenu.getByRole('menuitemradio');
      await expect(sortItems).toHaveText(['按工作区目录', '按智能体分组', '最近更新优先', '按名称排序']);
      await expect(sortItems.nth(0)).toHaveAttribute('aria-checked', 'true');
      await expect(sortItems.nth(3)).toHaveAttribute('aria-checked', 'false');
      await sortItems.nth(3).click();
      await expect(sortMenu).toBeHidden();
      await workspaceHead.getByRole('button', { name: '分组和排序', exact: true }).click();
      await expect(workspaceHead.getByRole('menu').getByRole('menuitemradio').nth(3)).toHaveAttribute(
        'aria-checked',
        'true'
      );
      await page.keyboard.press('Escape');
      await expect(workspaceHead.getByRole('menu')).toHaveCount(0);

      // 最近任务分组和排序菜单（平铺项）
      await recentHead.getByRole('button', { name: '分组和排序', exact: true }).click();
      const recentMenu = recentHead.getByRole('menu', { name: '分组和排序' });
      await expect(recentMenu).toBeVisible();
      await expect(recentMenu.getByRole('menuitemradio')).toHaveText([
        '平铺最近任务',
        '按智能体分组',
        '最近更新优先',
        '按名称排序'
      ]);
      await page.keyboard.press('Escape');
      await expect(recentMenu).toHaveCount(0);

      // 搜索入口仍位于侧栏会话区；主导航不再包含独立「会话」项与底部新建按钮
      await expect(page.getByLabel('搜索会话')).toBeVisible();
      await expect(
        page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '会话', exact: true })
      ).toHaveCount(0);
      await expect(page.locator('.sb-new-task')).toHaveCount(0);
      await expect(page.getByTestId('sidebar-new-task')).toHaveCount(0);
      await expect(
        workspaceHead.getByRole('button', { name: '新建工作区', exact: true }).locator('svg.lucide-plus')
      ).toBeVisible();
      await expect(
        recentHead.getByRole('button', { name: '新建会话', exact: true }).locator('svg.lucide-plus')
      ).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });

  test('新的任务提取 ≤15 字标题进入最近任务，对话链路默认折叠且可展开，自定义工作区建会话', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-home-layout');
    const customWorkspace = path.join(dataDir, 'custom-ws');
    mkdirSync(customWorkspace, { recursive: true });
    const harness = await launchHarness(dataDir, { COTASK_E2E: '1', COTASK_E2E_FOLDER_PICK_PATH: customWorkspace });
    try {
      const { page, errors } = harness;

      // 最近任务右侧 ＋ 打开统一的新会话页面：展示已配置外部智能体与底部对话框
      const recentHead = page.locator('.sb-recent__head');
      await recentHead.getByRole('button', { name: '新建会话', exact: true }).click();
      const newView = page.getByTestId('new-session-view');
      await expect(newView).toBeVisible();
      await expect(page.locator('.page-head')).toHaveCount(0);
      await expect(page.locator('.session-head')).toHaveCount(0);
      await expect(page.locator('.page-footnote')).toHaveCount(0);
      await expect(page.locator('.new-task-view')).toHaveCount(0);
      await expect(page.getByRole('region', { name: '已配置的外部智能体' })).toBeVisible();
      const agentCards = newView.locator('.agent-pick-card');
      await expect(agentCards.first()).toBeVisible();
      await expect(agentCards.first()).toHaveAttribute('aria-pressed', 'true');
      await expect(newView.getByLabel('发送消息')).toBeVisible();
      const submit = newView.getByRole('button', { name: '发送', exact: true });
      await expect(submit).toBeDisabled();
      const permSelect = newView.locator('.composer__select[data-kind="perm"]');
      await expect(permSelect).toBeVisible();
      await permSelect.click();
      const permList = newView.getByRole('listbox', { name: '权限模式' });
      await expect(permList.locator('.composer__panel-option-label')).toHaveText([
        '只读',
        '询问',
        '自动接受编辑',
        '全部放行'
      ]);
      await permList.getByRole('option').filter({ hasText: '询问' }).click();
      await expect(permSelect).toHaveAttribute('data-mode', 'ask');
      await expect(permSelect).toContainText('询问');
      const modelSelect = newView.locator('.composer__select[data-kind="model"]');
      await expect(modelSelect).toBeEnabled();
      await modelSelect.click();
      const modelList = newView.getByRole('listbox', { name: '选择模型' });
      await expect(modelList.getByRole('option')).toHaveCount(4);
      await modelList.getByRole('option').filter({ hasText: 'Qwen4-Max' }).click();
      await expect(modelSelect).toContainText('Qwen4-Max');
      const effortSelect = newView.locator('.composer__select[data-kind="effort"]');
      await expect(effortSelect).toBeVisible();
      await expect(effortSelect).toContainText('高');
      await effortSelect.click();
      const effortList = newView.getByRole('listbox', { name: '思考强度' });
      await expect(effortList.getByRole('option')).toHaveText(['高', '最高', '低', '无']);
      await effortList.getByRole('option').filter({ hasText: '最高' }).click();
      await expect(effortSelect).toContainText('最高');
      await expect(newView.locator('.composer__local')).toContainText('本地');
      await expect(newView.locator('.composer__hint')).toContainText('Enter 发送');
      await expect(newView.getByRole('button', { name: '添加附件', exact: true })).toBeEnabled();
      await expect(newView.getByRole('button', { name: '语音输入', exact: true })).toHaveCount(0);

      await page.getByLabel('发送消息').fill(LONG_PROMPT);
      await expect(submit).toBeEnabled();
      await submit.click();

      // 首次开始即按提问摘要生成 ≤15 字标题，并进入同一会话详情页
      await expect(page.getByRole('heading', { level: 2, name: LONG_TITLE, exact: true })).toBeVisible({
        timeout: 20_000
      });
      expect(Array.from(LONG_TITLE).length).toBeLessThanOrEqual(15);
      const agentBubble = page.locator('.tl-bubble--agent').filter({ hasText: 'mock agent 收到消息' });
      await expect(agentBubble).toBeVisible({ timeout: 20_000 });
      const userBubble = page.locator('.tl-bubble--user').filter({ hasText: LONG_PROMPT });
      await expect(userBubble).toBeVisible();
      await expect(userBubble.locator('.tl-bubble__role')).toHaveCount(0);
      expect((await userBubble.boundingBox())?.width ?? 0).toBeGreaterThan(160);
      await expect(page.locator('.session-center-panel')).toHaveCSS('border-top-width', '0px');
      expect((await page.locator('.conversation-bar').boundingBox())?.width ?? 0).toBeLessThanOrEqual(882);
      const pendingPermission = page.locator('[data-testid^="permission-card-"][data-status="pending"]');
      await expect(pendingPermission).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('session-status')).toContainText('等你回复');
      await expect(page.locator('.origin-tag')).toHaveCount(0);
      await expect(page.locator('.session-foot .composer__select[data-kind="model"]')).toContainText(
        'Qwen4-Max'
      );
      await expect(page.locator('.session-foot .composer__select[data-kind="effort"]')).toContainText(
        '最高'
      );
      await expect(agentBubble.locator('.tl-agent-meta__effort')).toHaveText('最高');
      await expect(page.locator('.session-foot .composer__select[data-kind="perm"]')).toHaveAttribute(
        'data-mode',
        'ask'
      );

      // 侧栏最近任务出现该会话并选中，工作区目录不包含它
      const recentTree = page.locator('#sidebar-recent-tree');
      const recentRow = recentTree.getByRole('button', { name: `打开会话：${LONG_TITLE}`, exact: true });
      await expect(recentRow).toBeVisible();
      await expect(recentRow).toHaveAttribute('aria-current', 'true');
      await expect(recentRow.locator('.sb-session__dot')).toBeVisible();
      await expect(recentRow.locator('[data-agent-logo]')).toHaveCount(0);
      await expect(page.locator('#sidebar-workspace-tree')).not.toContainText(LONG_TITLE);
      // 最近任务扁平列表的「展开和折叠」只折叠整个分区，再次展开后会话仍然可见
      const recentCollapseAll = recentHead.getByRole('button', { name: '展开和折叠', exact: true });
      await expect(recentCollapseAll).toHaveAttribute('title', '全部折叠');
      await recentCollapseAll.click();
      await expect(page.locator('#sidebar-recent-tree')).toBeHidden();
      await expect(recentCollapseAll).toHaveAttribute('title', '全部展开');
      await recentCollapseAll.click();
      await expect(recentRow).toBeVisible();

      // 对话区域：链路默认折叠、思考/工具在折叠体内，且位于智能体标识下方
      await expect(agentBubble.locator('.tl-agent-meta')).toBeVisible();
      const flowOrder = await agentBubble.evaluate((element) => {
        const html = element.innerHTML;
        return { meta: html.indexOf('tl-agent-meta'), flow: html.indexOf('tl-agent-flow') };
      });
      expect(flowOrder.meta).toBeGreaterThanOrEqual(0);
      expect(flowOrder.meta).toBeLessThan(flowOrder.flow);
      const chains = page.locator('details.chain-group');
      await expect(chains).toHaveCount(2);
      await expect(chains.nth(0)).toHaveJSProperty('open', false);
      await expect(chains.nth(1)).toHaveJSProperty('open', false);
      await expect(chains.nth(0).locator('.chain-group__summary')).toContainText('已处理');
      await expect(chains.nth(1).locator('.chain-group__summary')).toContainText('执行工具 1 次');
      await expect(page.locator('.timeline').getByText('记录 mock 请求', { exact: true })).toBeHidden();
      await chains.nth(1).locator('.chain-group__summary').click();
      await expect(chains.nth(1)).toHaveJSProperty('open', true);
      const toolStep = chains.nth(1).locator('.chain-step[data-kind="tool_call"]');
      await expect(toolStep.locator('.chain-step__summary')).toContainText('工具调用');
      await expect(toolStep.locator('.chain-step__summary')).toContainText('已运行');
      await expect(toolStep.locator('.chain-step__preview')).toHaveText('记录 mock 请求');
      await expect(page.locator('.timeline').getByText('记录 mock 请求', { exact: true })).toBeVisible();
      await chains.nth(0).locator('.chain-group__summary').click();
      await expect(chains.nth(0).locator('.chain-step__kind')).toHaveText('已思考');
      await chains.nth(0).locator('.chain-group__summary').click();
      await chains.nth(1).locator('.chain-group__summary').click();
      await expect(chains.nth(1)).toHaveJSProperty('open', false);
      await expect(page.locator('.timeline').getByText('记录 mock 请求', { exact: true })).toBeHidden();

      // 对话输入区卡片样式与工具栏
      const composer = page.locator('.session-foot .composer--card');
      await expect(composer.getByLabel('发送消息')).toBeVisible();
      await expect(composer.getByLabel('发送消息')).toHaveAttribute(
        'placeholder',
        '输入消息 · / 查命令，@ 添加上下文'
      );
      await expect(composer.getByRole('button', { name: '发送', exact: true })).toBeVisible();
      await expect(composer.locator('.composer__select[data-kind="perm"]')).toBeVisible();
      await expect(composer.locator('.composer__local')).toContainText('本地');

      // 自定义工作区：新建目录并从中发起会话
      const workspaceHead = page.getByTestId('sidebar-workspace-section');
      await workspaceHead.getByRole('button', { name: '新建工作区', exact: true }).click();
      const dialog = page.getByTestId('new-workspace-dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('工作区名称').fill('custom-ws');
      await dialog.getByRole('button', { name: '选择文件夹', exact: true }).click();
      await expect(dialog.getByLabel('工作区目录路径')).toHaveValue(customWorkspace);
      await dialog.getByRole('button', { name: '创建工作区', exact: true }).click();
      await expect(dialog).toBeHidden();

      const workspaceTree = page.locator('#sidebar-workspace-tree');
      const customDir = workspaceTree.locator('.sb-dir').filter({ hasText: 'custom-ws' });
      await customDir.hover();
      await customDir.getByRole('button', { name: '在 custom-ws 新建会话', exact: true }).click();
      await expect(page.getByTestId('new-session-view')).toBeVisible();
      await page.getByLabel('发送消息').fill('修复构建脚本');
      await page.getByTestId('new-session-view').getByRole('button', { name: '发送', exact: true }).click();
      await expect(page.getByRole('heading', { level: 2, name: '修复构建脚本', exact: true })).toBeVisible({
        timeout: 20_000
      });
      await expect(page.getByTestId('session-cwd')).toContainText('custom-ws');
      const workspaceRow = workspaceTree.getByRole('button', { name: '打开会话：修复构建脚本', exact: true });
      await expect(workspaceRow).toBeVisible();
      await expect(workspaceRow).toHaveAttribute('aria-current', 'true');
      await expect(customDir.locator('.sb-dir__count')).toHaveText('1');
      await expect(recentTree.getByRole('button', { name: '打开会话：修复构建脚本', exact: true })).toHaveCount(0);

      // 目录点击折叠/展开
      await workspaceTree.getByRole('button', { name: '折叠：custom-ws', exact: true }).click();
      await expect(workspaceRow).toBeHidden();
      await workspaceTree.getByRole('button', { name: '展开：custom-ws', exact: true }).click();
      await expect(workspaceRow).toBeVisible();

      // 搜索跨工作区与最近任务过滤
      const search = page.getByLabel('搜索会话');
      await search.fill('修复构建脚本');
      await expect(recentTree.getByRole('button', { name: `打开会话：${LONG_TITLE}`, exact: true })).toHaveCount(0);
      await expect(workspaceRow).toBeVisible();
      await search.fill('把登录页面');
      await expect(recentRow).toBeVisible();
      await expect(workspaceTree.getByRole('button', { name: '打开会话：修复构建脚本', exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: '清除会话搜索', exact: true }).click();
      await expect(workspaceTree.getByRole('button', { name: '打开会话：修复构建脚本', exact: true })).toBeVisible();

      // 点击最近任务中的会话切回对应对话区
      await recentTree.getByRole('button', { name: `打开会话：${LONG_TITLE}`, exact: true }).click();
      await expect(page.getByRole('heading', { level: 2, name: LONG_TITLE, exact: true })).toBeVisible();
      await expect(recentTree.getByRole('button', { name: `打开会话：${LONG_TITLE}`, exact: true })).toHaveAttribute(
        'aria-current',
        'true'
      );
      await expect(workspaceRow).not.toHaveAttribute('aria-current', 'true');

      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });

  test('外部智能体展示对应厂商图标，内置智能体保留既有头像', async () => {
    test.setTimeout(60_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-home-agent-logo');
    const harness = await launchHarness(dataDir, isolatedExternalAgentEnv(path.join(dataDir, 'env')));
    try {
      const { page, errors } = harness;
      await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '智能体', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
      const presetCard = page.getByTestId('preset-agent-card-preset-weekly');
      await expect(presetCard).toBeVisible();
      await expect(presetCard.locator('[data-agent-logo]')).toHaveCount(0);
      await expect(presetCard.locator('.ui-avatar')).toBeVisible();

      await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
      await page.getByTestId('settings-nav-external').click();
      await expect(page.getByTestId('settings-panel-external')).toBeVisible();
      const externalCard = page.getByTestId('external-agent-card-qoder-cn');
      await expect(externalCard).toBeVisible();
      const logo = page.getByTestId('external-agent-logo-qoder-cn');
      await expect(logo).toBeVisible();
      await expect(logo).toHaveAttribute('data-agent-logo', 'qoder');
      const image = logo.getByRole('img', { name: 'Qoder CN 图标', exact: true });
      await expect(image).toBeVisible();
      await expect(image).toHaveJSProperty('complete', true);
      expect(
        await image.evaluate((node) => (node as unknown as { naturalWidth: number }).naturalWidth)
      ).toBeGreaterThan(0);
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });
});
