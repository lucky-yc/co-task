import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

interface RendererSurface {
  location: { hash: string };
}

async function currentHash(page: Page): Promise<string> {
  return page.evaluate(() => (globalThis as unknown as RendererSurface).location.hash);
}

async function resizeContent(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
      if (!win) throw new Error('主窗口未找到');
      win.setContentSize(size.width, size.height);
    },
    { width, height }
  );
}

async function openAgents(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: '智能体', exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
}

async function launchHarness(prefix: string): Promise<{ app: ElectronApplication; page: Page; dataDir: string }> {
  const dataDir = createIsolatedDataDir(prefix);
  const { app, page } = await launchElectron(dataDir);
  await resizeContent(app, 1440, 900);
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  return { app, page, dataDir };
}

async function createPreset(
  page: Page,
  input: {
    name: string;
    description: string;
    instructions: string;
    modelId?: string;
    permission?: 'read_only' | 'ask' | 'auto_edit' | 'full_access';
  }
): Promise<void> {
  await page.getByTestId('new-preset-agent').click();
  await expect(page.getByRole('heading', { level: 1, name: '新建智能体', exact: true })).toBeVisible();
  await expect.poll(() => currentHash(page)).toBe('#/agents/new');
  await page.getByLabel('智能体名称').fill(input.name);
  await page.getByLabel('调用说明').fill(input.description);
  await page.getByRole('textbox', { name: '工作指令（提示词）' }).fill(input.instructions);
  const agentSelect = page.getByLabel(/^外部智能体/);
  await agentSelect.selectOption('agent_mock');
  const modelSelect = page.locator('#preset-model');
  await expect(modelSelect).toBeEnabled();
  if (input.modelId) {
    await expect(modelSelect.locator(`option[value="${input.modelId}"]`)).toHaveCount(1);
    await modelSelect.selectOption(input.modelId);
  }
  if (input.permission) {
    await page.getByTestId(`permission-option-${input.permission}`).click();
  }
  await page.getByTestId('preset-save').click();
  await expect.poll(() => currentHash(page)).toBe('#/agents');
  await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
}

test.describe('CoTask 预置提示词智能体', () => {
  test('卡片列表、状态标签、搜索与键盘切换', async () => {
    const { app, page, dataDir } = await launchHarness('cotask-e2e-preset-list');
    try {
      await openAgents(page);

      await expect(page.getByTestId('new-preset-agent')).toBeVisible();
      await expect(page.getByTestId('new-preset-agent')).toHaveText('新建智能体');
      const activeTab = page.getByTestId('preset-tab-active');
      const archivedTab = page.getByTestId('preset-tab-archived');
      await expect(activeTab).toHaveAttribute('aria-selected', 'true');
      await expect(activeTab.locator('.preset-tab__count')).toHaveText('3');
      await expect(archivedTab.locator('.preset-tab__count')).toHaveText('1');
      const search = page.getByLabel('搜索智能体');
      await expect(search).toHaveAttribute('placeholder', '按名称或调用说明搜索');

      const cards = page.getByTestId('preset-grid').locator('.preset-card');
      await expect(cards).toHaveCount(3);
      const weekly = page.getByTestId('preset-agent-card-preset-weekly');
      await expect(weekly).toBeVisible();
      await expect(weekly.locator('.preset-card__icon')).toBeVisible();
      await expect(weekly.getByRole('heading', { level: 2, name: '周报整理' })).toBeVisible();
      await expect(weekly).toContainText('默认模型');
      await expect(weekly).toContainText('DeepSeek-Flash');
      await expect(weekly).toContainText('调用说明');
      await expect(weekly).toContainText('汇总本周任务进展、风险与待办');
      await expect(weekly.getByRole('button')).toHaveCount(2);
      await expect(weekly.getByRole('button', { name: '使用 周报整理 新建会话' })).toBeEnabled();
      await expect(weekly.getByRole('button', { name: '配置 周报整理' })).toHaveText('配置');

      // 搜索同时匹配名称与调用说明，支持多词与清空
      await search.fill('周报');
      await expect(cards).toHaveCount(1);
      await expect(weekly).toBeVisible();

      await search.fill('可验收');
      await expect(cards).toHaveCount(1);
      await expect(page.getByTestId('preset-agent-card-preset-requirements')).toBeVisible();

      await search.fill('回归 测试');
      await expect(cards).toHaveCount(1);
      await expect(page.getByTestId('preset-agent-card-preset-review')).toBeVisible();

      await search.fill('不存在的关键词');
      await expect(cards).toHaveCount(0);
      await expect(page.getByText('没有找到匹配的智能体', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '清空搜索', exact: true }).last().click();
      await expect(search).toHaveValue('');
      await expect(search).toBeFocused();
      await expect(cards).toHaveCount(3);

      await search.fill('回归');
      await search.press('Escape');
      await expect(search).toHaveValue('');
      await expect(cards).toHaveCount(3);

      // 已归档标签展示归档卡片并镜像到 URL
      await archivedTab.click();
      await expect.poll(() => currentHash(page)).toBe('#/agents?tab=archived');
      await expect(archivedTab).toHaveAttribute('aria-selected', 'true');
      await expect(cards).toHaveCount(1);
      const meeting = page.getByTestId('preset-agent-card-preset-meeting');
      await expect(meeting).toBeVisible();
      await expect(meeting).toContainText('会议纪要');
      await expect(meeting).toContainText('已归档');
      await expect(page.getByTestId('preset-agent-card-preset-weekly')).toHaveCount(0);

      // 键盘方向键 / Home / End 在标签间切换并保持焦点
      await activeTab.click();
      await expect(activeTab).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(archivedTab).toBeFocused();
      await expect(archivedTab).toHaveAttribute('aria-selected', 'true');
      await expect.poll(() => currentHash(page)).toBe('#/agents?tab=archived');
      await page.keyboard.press('ArrowLeft');
      await expect(activeTab).toBeFocused();
      await expect(activeTab).toHaveAttribute('aria-selected', 'true');
      await expect.poll(() => currentHash(page)).toBe('#/agents');
      await page.keyboard.press('End');
      await expect(archivedTab).toBeFocused();
      await expect(archivedTab).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('Home');
      await expect(activeTab).toBeFocused();
      await expect(activeTab).toHaveAttribute('aria-selected', 'true');
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('新建校验、配置页交互、保存编辑、归档恢复与刷新持久化', async () => {
    test.setTimeout(120_000);
    const { app, page, dataDir } = await launchHarness('cotask-e2e-preset-flow');
    try {
      await openAgents(page);

      // 新建页：必填校验、焦点归位与错误提示
      await page.getByTestId('new-preset-agent').click();
      await expect(page.getByRole('heading', { level: 1, name: '新建智能体', exact: true })).toBeVisible();
      await expect.poll(() => currentHash(page)).toBe('#/agents/new');
      const nameInput = page.getByLabel('智能体名称');
      const descriptionInput = page.getByLabel('调用说明');
      const instructionsInput = page.getByRole('textbox', { name: '工作指令（提示词）' });
      const agentSelect = page.getByLabel(/^外部智能体/);
      const modelSelect = page.locator('#preset-model');
      const preview = page.locator('.preset-card--preview');

      await expect(modelSelect).toBeDisabled();
      await expect(page.locator('.preset-inherit-field')).toContainText('跟随外部智能体');
      await expect(page.locator('.preset-inherit-field')).toContainText('技能和工具');

      await page.getByTestId('preset-save').click();
      await expect(nameInput).toBeFocused();
      await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
      const alerts = page.locator('.field__error');
      await expect(alerts.filter({ hasText: '请填写智能体名称' })).toBeVisible();
      await expect(alerts.filter({ hasText: '请选择外部智能体' })).toBeVisible();
      await expect(alerts.filter({ hasText: '请填写调用说明' })).toBeVisible();
      await expect(alerts.filter({ hasText: '请填写工作指令' })).toBeVisible();

      await nameInput.fill('发布检查');
      await descriptionInput.fill('发版前检查关键路径与回归项。');
      await instructionsInput.fill('1. 核对发布清单\n2. 标记阻塞项');
      await agentSelect.selectOption('agent_mock');
      await expect(modelSelect).toBeEnabled();
      await expect(modelSelect.locator('option[value="dfmodel"]')).toHaveCount(1);
      await modelSelect.selectOption('dfmodel');

      // 实时预览跟随输入更新
      await expect(preview).toContainText('发布检查');
      await expect(preview).toContainText('发版前检查关键路径与回归项。');
      await expect(preview).toContainText('DeepSeek-Flash');
      await expect(page.locator('.preset-selected-agent')).toContainText('本地 Mock ACP 智能体');

      // 执行权限单选组支持方向键与警示提示
      const permissionGroup = page.getByRole('radiogroup', { name: '执行权限' });
      await expect(permissionGroup).toBeVisible();
      const askOption = page.getByTestId('permission-option-ask');
      await askOption.focus();
      await page.keyboard.press('ArrowRight');
      await expect(page.getByTestId('permission-option-auto_edit')).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId('permission-option-auto_edit')).toBeFocused();
      await page.keyboard.press('End');
      await expect(page.getByTestId('permission-option-full_access')).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByText('已选择「全部放行」', { exact: true })).toBeVisible();
      await page.keyboard.press('Home');
      await expect(page.getByTestId('permission-option-read_only')).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await expect(page.getByTestId('permission-option-auto_edit')).toHaveAttribute('aria-checked', 'true');

      await page.getByTestId('preset-save').click();
      await expect.poll(() => currentHash(page)).toBe('#/agents');
      await expect(page.locator('.toast-viewport .toast')).toContainText('已创建智能体「发布检查」');
      await expect(page.getByTestId('preset-tab-active').locator('.preset-tab__count')).toHaveText('4');

      const createdCard = page.locator('.preset-card').filter({ hasText: '发布检查' });
      await expect(createdCard).toBeVisible();
      await expect(createdCard).toContainText('DeepSeek-Flash');
      await expect(createdCard).toContainText('发版前检查关键路径与回归项。');
      await expect(createdCard.getByRole('button')).toHaveCount(2);
      await expect(createdCard.getByRole('button', { name: /^使用 .+ 新建会话$/ })).toBeEnabled();

      // 重新加载后仍保留新建结果
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
      await expect(page.locator('.preset-card').filter({ hasText: '发布检查' })).toBeVisible();

      // 编辑：回填字段、保存修改
      await page.locator('.preset-card').filter({ hasText: '发布检查' }).getByRole('button', { name: /^配置 / }).click();
      await expect(page.getByRole('heading', { level: 1, name: '编辑智能体', exact: true })).toBeVisible();
      await expect.poll(() => currentHash(page)).toMatch(/^#\/agents\/preset-[^/]+\/edit$/);
      await expect(nameInput).toHaveValue('发布检查');
      await expect(descriptionInput).toHaveValue('发版前检查关键路径与回归项。');
      await expect(instructionsInput).toHaveValue('1. 核对发布清单\n2. 标记阻塞项');
      await expect(agentSelect).toHaveValue('agent_mock');
      await expect(page.locator('#preset-model')).toHaveValue('dfmodel');
      await expect(page.getByTestId('permission-option-auto_edit')).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId('preset-archive-toggle')).toHaveText('归档智能体');

      await nameInput.fill('发布检查清单');
      await descriptionInput.fill('发版前核对清单、阻塞项与回归结果。');
      await expect(page.locator('.preset-card--preview')).toContainText('发布检查清单');
      await page.getByTestId('preset-save').click();
      await expect.poll(() => currentHash(page)).toBe('#/agents');
      await expect(page.locator('.toast-viewport .toast').last()).toContainText('已保存智能体「发布检查清单」');
      const renamedCard = page.locator('.preset-card').filter({ hasText: '发布检查清单' });
      await expect(renamedCard).toBeVisible();
      await expect(renamedCard).toContainText('发版前核对清单、阻塞项与回归结果。');
      await expect(page.locator('.preset-card').filter({ hasText: '发布检查' })).toHaveCount(1);

      // 归档 → 已归档标签 → 恢复使用
      await renamedCard.getByRole('button', { name: /^配置 / }).click();
      await expect(page.getByRole('heading', { level: 1, name: '编辑智能体', exact: true })).toBeVisible();
      await page.getByTestId('preset-archive-toggle').click();
      await expect.poll(() => currentHash(page)).toBe('#/agents?tab=archived');
      await expect(page.locator('.toast-viewport .toast').last()).toContainText('已归档智能体「发布检查清单」');
      await expect(page.getByTestId('preset-tab-archived')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('preset-tab-archived').locator('.preset-tab__count')).toHaveText('2');
      await expect(page.getByTestId('preset-tab-active').locator('.preset-tab__count')).toHaveText('3');
      const archivedCard = page.locator('.preset-card').filter({ hasText: '发布检查清单' });
      await expect(archivedCard).toBeVisible();
      await expect(archivedCard).toContainText('已归档');

      await page.getByTestId('preset-tab-active').click();
      await expect(page.locator('.preset-card').filter({ hasText: '发布检查清单' })).toHaveCount(0);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
      await expect(page.locator('.preset-card').filter({ hasText: '发布检查清单' })).toHaveCount(0);
      await page.getByTestId('preset-tab-archived').click();
      const archivedAfterReload = page.locator('.preset-card').filter({ hasText: '发布检查清单' });
      await expect(archivedAfterReload).toBeVisible();
      await archivedAfterReload.getByRole('button', { name: /^配置 / }).click();
      await expect(page.getByRole('heading', { level: 1, name: '编辑智能体', exact: true })).toBeVisible();
      await expect(page.getByTestId('preset-archive-toggle')).toHaveText('恢复使用');
      await page.getByTestId('preset-archive-toggle').click();
      await expect.poll(() => currentHash(page)).toBe('#/agents');
      await expect(page.locator('.toast-viewport .toast').last()).toContainText('已恢复智能体「发布检查清单」');
      await expect(page.locator('.preset-card').filter({ hasText: '发布检查清单' })).toBeVisible();

      // 返回按钮回到列表；不存在的编辑链接给出恢复入口
      await page.locator('.preset-card').filter({ hasText: '发布检查清单' }).getByRole('button', { name: /^配置 / }).click();
      await expect(page.getByRole('heading', { level: 1, name: '编辑智能体', exact: true })).toBeVisible();
      await page.getByTestId('preset-config-back').click();
      await expect.poll(() => currentHash(page)).toBe('#/agents');
      await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();

      await page.evaluate(() => {
        (globalThis as unknown as RendererSurface).location.hash = '#/agents/preset-missing/edit';
      });
      await expect(page.getByRole('heading', { level: 1, name: '找不到这个智能体', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '返回智能体', exact: true }).click();
      await expect.poll(() => currentHash(page)).toBe('#/agents');
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('新建智能体默认保留外部默认模型与询问权限', async () => {
    const { app, page, dataDir } = await launchHarness('cotask-e2e-preset-defaults');
    try {
      await openAgents(page);
      await createPreset(page, {
        name: '默认配置',
        description: '全部使用默认选项的预置智能体。',
        instructions: '按默认权限与默认模型回复。'
      });
      const card = page.locator('.preset-card').filter({ hasText: '默认配置' });
      await expect(card).toBeVisible();
      await expect(card).toContainText('跟随默认 · DeepSeek-Flash');
      await card.getByRole('button', { name: /^配置 / }).click();
      await expect(page.getByRole('heading', { level: 1, name: '编辑智能体', exact: true })).toBeVisible();
      await expect(page.locator('#preset-model')).toHaveValue('');
      await expect(page.getByTestId('permission-option-ask')).toHaveAttribute('aria-checked', 'true');
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
