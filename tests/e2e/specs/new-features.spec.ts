import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import { selectComposerPermission, waitForSessionTurns } from './support/session';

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

test.describe('本次迭代新增与优化功能', () => {
  test('新建任务可选工作区与模型，任务详情开始执行自动发起只读研判', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-new-task');
    const workspacePath = path.join(dataDir, 'task-ws');
    mkdirSync(workspacePath, { recursive: true });
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务', exact: true }).click();
      await page.getByRole('button', { name: '新建任务', exact: true }).click();
      const dialog = page.getByTestId('create-task-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText('所属项目', { exact: true })).toHaveCount(0);
      await expect(dialog.getByText('截止时间', { exact: true })).toHaveCount(0);

      await dialog.getByLabel('任务标题').fill('带工作区与模型的新任务');
      await dialog.getByLabel('任务描述').fill('检查登录页面并给出只读建议');
      const modelSelect = dialog.getByLabel('模型');
      await expect(modelSelect).toBeDisabled();
      await dialog.getByLabel('负责智能体').selectOption('agent_mock');
      await expect(modelSelect).toBeEnabled();
      await expect(modelSelect.locator('option[value="qmodel_latest"]')).toHaveCount(1);
      await modelSelect.selectOption('qmodel_latest');
      await dialog.getByLabel('工作区').selectOption('__custom__');
      await dialog.getByLabel('工作区路径').fill(workspacePath);
      await dialog.getByRole('button', { name: '创建任务', exact: true }).click();
      await expect(dialog).toBeHidden();

      const card = page
        .locator('.board-col[data-status="todo"] .task-card')
        .filter({ hasText: '带工作区与模型的新任务' });
      await expect(card).toBeVisible();
      await card.click();
      const detail = page.getByTestId('task-detail-dialog');
      await expect(detail).toBeVisible();
      await expect(detail.getByLabel('智能体')).toHaveValue('agent_mock');
      await expect(detail.getByLabel('模型')).toHaveValue('qmodel_latest');

      await detail.getByRole('button', { name: '开始执行', exact: true }).click();
      await expect(detail).toBeHidden({ timeout: 20_000 });
      await expect(
        page.getByRole('heading', { level: 2, name: '带工作区与模型的新任务', exact: true })
      ).toBeVisible({ timeout: 20_000 });
      await waitForSessionTurns(page, 1);

      const userBubble = page.locator('.tl-bubble--user');
      await expect(userBubble).toContainText('请先对本任务进行只读分析');
      await expect(userBubble).toContainText('检查登录页面并给出只读建议');
      await expect(page.locator('.tl-bubble--agent')).toContainText('任务只读研判', { timeout: 20_000 });
      const composer = page.locator('.session-foot');
      await expect(composer.locator('.composer__select[data-kind="perm"]')).toHaveAttribute(
        'data-mode',
        'read_only'
      );
      await expect(composer.locator('.composer__select[data-kind="model"]')).toContainText('Qwen4-Max');
      await expect(page.getByTestId('session-cwd')).toContainText('task-ws');
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('待办窗新增待办后可在任务详情指派智能体与模型并开始执行', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-new-widget-task');
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      const widget = await waitForWidgetPage(app);
      await widget.getByLabel('添加待办').fill('待办窗执行任务');
      await widget.getByLabel('添加待办').press('Enter');
      await expect(widget.locator('.widget-item__title').filter({ hasText: '待办窗执行任务' })).toBeVisible();

      await widget.getByRole('button', { name: '打开任务：待办窗执行任务', exact: true }).click();
      const detail = page.getByTestId('task-detail-dialog');
      await expect(detail).toBeVisible();
      await expect(detail.getByRole('status')).toContainText('请先指派智能体后再开始执行');

      await detail.getByLabel('智能体').selectOption('agent_mock');
      const modelSelect = detail.getByLabel('模型');
      await expect(modelSelect).toBeEnabled();
      await expect(modelSelect.locator('option[value="qmodel_latest"]')).toHaveCount(1);
      await modelSelect.selectOption('qmodel_latest');
      await detail.getByRole('button', { name: '开始执行', exact: true }).click();

      await expect(detail).toBeHidden({ timeout: 20_000 });
      await expect(
        page.getByRole('heading', { level: 2, name: '待办窗执行任务', exact: true })
      ).toBeVisible({ timeout: 20_000 });
      await waitForSessionTurns(page, 1);
      await expect(page.locator('.tl-bubble--user')).toContainText('请先对本任务进行只读分析');
      await expect(page.locator('.tl-bubble--user')).toContainText('待办窗执行任务');
      await expect(page.locator('.tl-bubble--agent')).toContainText('任务只读研判', { timeout: 20_000 });
      const composer = page.locator('.session-foot');
      await expect(composer.locator('.composer__select[data-kind="perm"]')).toHaveAttribute(
        'data-mode',
        'read_only'
      );
      await expect(composer.locator('.composer__select[data-kind="model"]')).toContainText('Qwen4-Max');
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('对话框支持 @ 内置智能体、/ 技能与 MCP 服务并通过 ACP 发送任意格式附件', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-new-composer');
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await page.locator('.sb-recent__head').getByRole('button', { name: '新建会话', exact: true }).click();
      const view = page.getByTestId('new-session-view');
      await expect(view).toBeVisible();
      await selectComposerPermission(page, '全部放行', 'full_access');
      const input = view.getByLabel('发送消息');

      await input.fill('@');
      const agentPalette = view.getByRole('listbox', { name: '内置智能体' });
      await expect(agentPalette).toBeVisible();
      await expect(agentPalette).not.toContainText('Qoder CN');
      await expect(agentPalette.getByRole('option').first()).toBeVisible();
      await agentPalette.getByRole('option').first().click();
      await expect(input).toHaveValue(/^@.+/);

      await input.press('End');
      await input.pressSequentially('/');
      const slashPalette = view.getByRole('listbox', { name: '技能与 MCP 服务' });
      await expect(slashPalette).toBeVisible();
      await expect(view.getByRole('group', { name: '技能' }).getByRole('option')).toHaveCount(4);
      await expect(view.getByRole('group', { name: 'MCP 服务' }).getByRole('option')).toHaveCount(3);
      await slashPalette.getByRole('option').filter({ hasText: '代码审查' }).click();
      await expect(input).toHaveValue(/\/代码审查 /);

      const fileInput = view.locator('input.composer__file-input');
      await fileInput.setInputFiles({
        name: '.env',
        mimeType: 'text/plain',
        buffer: Buffer.from('SECRET=should-not-send')
      });
      const attachmentError = view.locator('.composer__notice--error');
      await expect(attachmentError).toContainText('疑似凭证或密钥文件');
      await fileInput.setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('附件正文：检查登录流程缺陷')
      });
      await fileInput.setInputFiles({
        name: 'screenshot.png',
        mimeType: 'image/png',
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
      });
      await fileInput.setInputFiles({
        name: 'report.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from([0x00, 0xff, 0x10])])
      });
      const composerAttachments = view.locator('.composer__attachments');
      await expect(composerAttachments).toContainText('notes.txt');
      await expect(composerAttachments).toContainText('screenshot.png');
      await expect(composerAttachments).toContainText('report.pdf');
      await expect(attachmentError).toHaveCount(0);

      await view.getByRole('button', { name: '发送', exact: true }).click();
      await waitForSessionTurns(page, 1);
      const userBubble = page.locator('.tl-bubble--user').filter({ hasText: '/代码审查' });
      await expect(userBubble).toBeVisible();
      await expect(userBubble).not.toContainText('附件正文：检查登录流程缺陷');
      const bubbleAttachments = userBubble.locator('.tl-bubble__attachments');
      await expect(bubbleAttachments).toContainText('notes.txt');
      await expect(bubbleAttachments).toContainText('screenshot.png');
      await expect(bubbleAttachments).toContainText('report.pdf');
      const agentBubble = page.locator('.tl-bubble--agent');
      await expect(agentBubble).toContainText('mock-agent 已接收附件', { timeout: 20_000 });
      await expect(agentBubble).toContainText('image:image/png');
      await expect(agentBubble).toContainText('resource:text/plain:text');
      await expect(agentBubble).toContainText('resource:application/pdf:blob');
      await expect(page.locator('.composer__attachments')).toHaveCount(0);
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('会话更多菜单支持修改名称、归档与删除', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-new-session-menu');
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await page.locator('.sb-recent__head').getByRole('button', { name: '新建会话', exact: true }).click();
      await expect(page.getByTestId('new-session-view')).toBeVisible();
      await selectComposerPermission(page, '全部放行', 'full_access');
      await page.getByLabel('发送消息').fill('会话管理测试');
      await page.getByTestId('new-session-view').getByRole('button', { name: '发送', exact: true }).click();
      await waitForSessionTurns(page, 1);
      await expect(page.getByRole('heading', { level: 2, name: '会话管理测试', exact: true })).toBeVisible();

      const tree = page.locator('#sidebar-recent-tree');
      await expect(tree.getByRole('button', { name: '打开会话：会话管理测试', exact: true })).toBeVisible();
      await tree.getByRole('button', { name: '会话管理测试 更多操作', exact: true }).click();
      const menu = tree.getByRole('menu', { name: '会话管理测试 更多操作' });
      await expect(menu.getByRole('menuitem')).toHaveCount(3);
      await menu.getByRole('menuitem', { name: '修改名称' }).click();
      const renameDialog = page.getByTestId('rename-session-dialog');
      await expect(page.getByRole('heading', { name: '修改会话名称', exact: true })).toBeVisible();
      await renameDialog.getByLabel('会话名称').fill('重命名后的会话');
      await renameDialog.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.getByRole('heading', { name: '修改会话名称', exact: true })).toBeHidden();
      await expect(tree.getByRole('button', { name: '打开会话：重命名后的会话', exact: true })).toBeVisible();
      await expect(
        page.getByRole('heading', { level: 2, name: '重命名后的会话', exact: true })
      ).toBeVisible();

      await tree.getByRole('button', { name: '重命名后的会话 更多操作', exact: true }).click();
      await tree
        .getByRole('menu', { name: '重命名后的会话 更多操作' })
        .getByRole('menuitem', { name: '归档' })
        .click();
      await expect(tree.getByRole('button', { name: '打开会话：重命名后的会话', exact: true })).toHaveCount(0);

      await page.locator('.sb-recent__head').getByRole('button', { name: '新建会话', exact: true }).click();
      await expect(page.getByTestId('new-session-view')).toBeVisible();
      await selectComposerPermission(page, '全部放行', 'full_access');
      await page.getByLabel('发送消息').fill('待删除会话');
      await page.getByTestId('new-session-view').getByRole('button', { name: '发送', exact: true }).click();
      await waitForSessionTurns(page, 1);
      await expect(tree.getByRole('button', { name: '打开会话：待删除会话', exact: true })).toBeVisible();
      await tree.getByRole('button', { name: '待删除会话 更多操作', exact: true }).click();
      await tree
        .getByRole('menu', { name: '待删除会话 更多操作' })
        .getByRole('menuitem', { name: '删除' })
        .click();
      const deleteDialog = page.getByTestId('delete-session-dialog');
      await expect(deleteDialog).toBeVisible();
      await expect(deleteDialog).toContainText('待删除会话');
      await deleteDialog.getByRole('button', { name: '确认删除', exact: true }).click();
      await expect(deleteDialog).toBeHidden();
      await expect(tree.getByRole('button', { name: '打开会话：待删除会话', exact: true })).toHaveCount(0);
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
