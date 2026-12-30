import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import { selectComposerPermission, waitForSessionTurns } from './support/session';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function buildStoredZip(entries: Array<{ name: string; content: string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(entry.content, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuffer = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuffer, eocd]);
}

interface TestDomConstructors {
  DataTransfer: new () => { items: { add(file: unknown): void } };
  File: new (parts: unknown[], name: string, options: { type: string }) => unknown;
  ClipboardEvent: new (type: string, init: Record<string, unknown>) => unknown;
  DragEvent: new (type: string, init: Record<string, unknown>) => unknown;
}

async function pasteFile(
  textarea: Locator,
  file: { name: string; type: string; base64: string }
): Promise<void> {
  await textarea.evaluate((element, payload) => {
    const dom = globalThis as unknown as TestDomConstructors;
    const bytes = Uint8Array.from(atob(payload.base64), (char) => char.charCodeAt(0));
    const transfer = new dom.DataTransfer();
    transfer.items.add(new dom.File([bytes], payload.name, { type: payload.type }));
    const event = new dom.ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: transfer
    });
    (element.dispatchEvent as (event: unknown) => boolean)(event);
  }, file);
}

async function dragFile(
  page: Page,
  target: Locator,
  file: { name: string; type: string; base64: string }
): Promise<void> {
  await target.evaluate((element, payload) => {
    const dom = globalThis as unknown as TestDomConstructors;
    const bytes = Uint8Array.from(atob(payload.base64), (char) => char.charCodeAt(0));
    const transfer = new dom.DataTransfer();
    transfer.items.add(new dom.File([bytes], payload.name, { type: payload.type }));
    const event = new dom.DragEvent('dragenter', {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer
    });
    (element.dispatchEvent as (event: unknown) => boolean)(event);
  }, file);
  await expect(page.getByTestId('composer-drop-overlay')).toBeVisible();
  await target.evaluate((element, payload) => {
    const dom = globalThis as unknown as TestDomConstructors;
    const bytes = Uint8Array.from(atob(payload.base64), (char) => char.charCodeAt(0));
    const transfer = new dom.DataTransfer();
    transfer.items.add(new dom.File([bytes], payload.name, { type: payload.type }));
    const event = new dom.DragEvent('drop', {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer
    });
    (element.dispatchEvent as (event: unknown) => boolean)(event);
  }, file);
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

test.describe('本次迭代新增与优化功能', () => {
  test('新建任务可选工作区与模型，任务详情开始执行自动发起只读研判', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-new-task');
    const workspacePath = path.join(dataDir, 'task-ws');
    mkdirSync(workspacePath, { recursive: true });
    const { app, page } = await launchElectron(dataDir, {
      COTASK_E2E: '1',
      COTASK_E2E_FOLDER_PICK_PATH: workspacePath
    });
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
      await dialog.getByLabel('工作区').click();
      await dialog.getByRole('button', { name: '新建工作区', exact: true }).click();
      await dialog.getByLabel('工作区名称').fill('task-ws');
      await dialog.getByRole('button', { name: '选择文件夹', exact: true }).click();
      await expect(dialog.getByLabel('工作区目录路径')).toHaveValue(workspacePath);
      await dialog.getByRole('button', { name: '创建工作区', exact: true }).click();
      await expect(dialog.getByLabel('工作区')).toContainText('task-ws');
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

  test('对话框支持 @ 四类引用、键盘操作、工作区文件匹配与 / 软件和智能体技能', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-mention');
    const workspacePath = path.join(dataDir, 'mention-ws');
    mkdirSync(path.join(workspacePath, 'docs'), { recursive: true });
    mkdirSync(path.join(workspacePath, 'src', 'components'), { recursive: true });
    mkdirSync(path.join(workspacePath, 'assets'), { recursive: true });
    mkdirSync(path.join(workspacePath, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(path.join(workspacePath, 'docs', 'plan.md'), '# 计划\n', 'utf8');
    writeFileSync(path.join(workspacePath, 'src', 'app.ts'), 'export {};\n', 'utf8');
    writeFileSync(
      path.join(workspacePath, 'src', 'components', 'Button.tsx'),
      'export {};\n',
      'utf8'
    );
    writeFileSync(path.join(workspacePath, 'assets', 'logo.png'), Buffer.from(PNG_BASE64, 'base64'));
    writeFileSync(path.join(workspacePath, 'assets', 'archive.bin'), Buffer.from([0, 1, 2, 3]));
    writeFileSync(path.join(workspacePath, 'notes.txt'), '工作区备注\n', 'utf8');
    writeFileSync(path.join(workspacePath, 'node_modules', 'pkg', 'index.js'), '', 'utf8');
    const { app, page } = await launchElectron(dataDir, {
      COTASK_E2E: '1',
      COTASK_E2E_FOLDER_PICK_PATH: workspacePath
    });
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await page.locator('.sb-recent__head').getByRole('button', { name: '新建会话', exact: true }).click();
      const view = page.getByTestId('new-session-view');
      await expect(view).toBeVisible();
      await selectComposerPermission(page, '全部放行', 'full_access');
      const input = view.getByLabel('发送消息');
      const palette = view.getByTestId('composer-palette');
      const agentsTab = view.getByTestId('mention-tab-agents');
      const filesTab = view.getByTestId('mention-tab-files');
      const workspacesTab = view.getByTestId('mention-tab-workspaces');
      const tasksTab = view.getByTestId('mention-tab-tasks');

      await input.fill('@');
      await expect(palette).toBeVisible();
      await expect(palette.getByRole('tablist', { name: '引用分类' })).toBeVisible();
      await expect(agentsTab).toContainText('智能体');
      await expect(agentsTab.locator('.composer__palette-tab-count')).toHaveText('3');
      await expect(filesTab.locator('.composer__palette-tab-count')).toHaveText('2');
      await expect(workspacesTab.locator('.composer__palette-tab-count')).toHaveText('0');
      await expect(tasksTab.locator('.composer__palette-tab-count')).toHaveText('0');
      const agentList = view.getByRole('listbox', { name: '智能体引用' });
      await expect(agentList).toBeVisible();
      await expect(agentList.getByRole('option')).toHaveCount(3);
      await expect(agentList.getByRole('option').first()).toContainText('周报整理');
      await expect(agentList.getByRole('option').first()).toContainText('预设');
      await expect(agentList).not.toContainText('本地 Mock ACP 智能体');
      await expect(agentList).not.toContainText('内置 Mock ACP 智能体');
      await expect(agentList).toContainText('需求拆解');
      await expect(agentList).toContainText('代码审阅');
      await expect(palette.locator('.composer__palette-hint').filter({ hasText: '切换分类' })).toBeVisible();

      await input.press('ArrowRight');
      await expect(filesTab).toHaveAttribute('aria-selected', 'true');
      const fileList = view.getByRole('listbox', { name: '文件引用' });
      await expect(fileList).toBeVisible();
      await expect(fileList.getByRole('option')).toHaveCount(2);
      await expect(fileList.getByRole('option').nth(0)).toContainText('选择文件');
      await expect(fileList.getByRole('option').nth(1)).toContainText('选择文件夹');
      await expect(fileList.locator('.composer__palette-group-label')).toHaveText('置顶');
      await expect(view.getByText('当前会话未指定工作区，仅可选择本地文件或文件夹', { exact: true })).toBeVisible();
      await expect(fileList.getByRole('option').nth(0)).toHaveAttribute('aria-selected', 'true');
      await input.press('ArrowDown');
      await expect(fileList.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
      await input.press('ArrowDown');
      await expect(fileList.getByRole('option').nth(0)).toHaveAttribute('aria-selected', 'true');
      await input.press('ArrowUp');
      await expect(fileList.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');

      await input.press('ArrowRight');
      await expect(workspacesTab).toHaveAttribute('aria-selected', 'true');
      await expect(view.locator('.composer__palette-empty')).toContainText('暂无已添加的工作区');
      await input.press('ArrowRight');
      await expect(tasksTab).toHaveAttribute('aria-selected', 'true');
      await expect(view.locator('.composer__palette-empty')).toContainText('暂无最近会话任务');
      await input.press('ArrowRight');
      await expect(agentsTab).toHaveAttribute('aria-selected', 'true');
      await input.press('Escape');
      await expect(palette).toHaveCount(0);
      await expect(input).toHaveValue('@');

      await input.fill('');
      await input.fill('@');
      await expect(view.getByRole('listbox', { name: '智能体引用' })).toBeVisible();
      await input.press('Tab');
      await expect(input).toHaveValue('@周报整理 ');
      await expect(palette).toHaveCount(0);

      await input.fill('整理发布清单');
      await view.getByRole('button', { name: '发送', exact: true }).click();
      await waitForSessionTurns(page, 1);
      await expect(
        page.getByRole('heading', { level: 2, name: '整理发布清单', exact: true })
      ).toBeVisible();

      const sessionInput = page.getByLabel('发送消息');
      await sessionInput.fill('/');
      const slashList = page.getByRole('listbox', { name: '命令与技能' });
      await expect(slashList).toBeVisible();
      await expect(slashList.getByRole('group', { name: '软件技能' })).toHaveCount(0);
      await expect(slashList.getByRole('group', { name: 'MCP 服务' })).toHaveCount(0);
      const agentSkillGroup = slashList.getByRole('group', { name: '智能体技能' });
      await expect(agentSkillGroup.getByRole('option')).toHaveCount(4, { timeout: 15_000 });
      await expect(agentSkillGroup.locator('.composer__palette-group-meta')).toContainText(
        '本地 Mock ACP 智能体'
      );
      for (const skill of ['/goal', '/review', '/quest', '/skill-creator']) {
        await expect(agentSkillGroup.getByRole('option').filter({ hasText: skill })).toBeVisible();
      }
      await expect(agentSkillGroup).toContainText('为当前会话设定要达成的目标');
      await expect(slashList.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
      await sessionInput.press('ArrowDown');
      await expect(slashList.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
      await sessionInput.press('Tab');
      await expect(sessionInput).toHaveValue('/review ');
      await expect(page.getByTestId('composer-palette')).toHaveCount(0);

      await sessionInput.fill('/quest');
      await expect(slashList).toBeVisible();
      await expect(slashList.getByRole('option')).toHaveCount(1);
      await expect(slashList.getByRole('option').first()).toContainText('/quest');
      await sessionInput.press('Enter');
      await expect(sessionInput).toHaveValue('/quest ');
      await expect(page.getByTestId('composer-palette')).toHaveCount(0);

      await sessionInput.fill('/');
      await expect(slashList).toBeVisible();
      await sessionInput.press('Escape');
      await expect(page.getByTestId('composer-palette')).toHaveCount(0);
      await expect(sessionInput).toHaveValue('/');
      await sessionInput.fill('');

      await page.getByRole('button', { name: '新建工作区', exact: true }).click();
      const workspaceDialog = page.getByTestId('new-workspace-dialog');
      await expect(workspaceDialog).toBeVisible();
      await workspaceDialog.getByLabel('工作区名称').fill('前端工作区');
      await workspaceDialog.getByRole('button', { name: '选择文件夹', exact: true }).click();
      await expect(workspaceDialog.getByLabel('工作区目录路径')).toHaveValue(workspacePath);
      await workspaceDialog.getByRole('button', { name: '创建工作区', exact: true }).click();
      await expect(workspaceDialog).toBeHidden();
      const workspaceRow = page.locator('.sb-dir').filter({ hasText: '前端工作区' });
      await workspaceRow.locator('.sb-dir__toggle').hover();
      await page.getByRole('button', { name: '在 前端工作区 新建会话', exact: true }).click();
      const workspaceView = page.getByTestId('new-session-view');
      await expect(workspaceView).toBeVisible();
      const workspaceInput = workspaceView.getByLabel('发送消息');

      await workspaceInput.fill('@');
      await expect(
        workspaceView.getByTestId('mention-tab-workspaces').locator('.composer__palette-tab-count')
      ).toHaveText('1');
      await expect(
        workspaceView.getByTestId('mention-tab-tasks').locator('.composer__palette-tab-count')
      ).toHaveText('1');
      await workspaceView.getByTestId('mention-tab-workspaces').click();
      const workspaceList = workspaceView.getByRole('listbox', { name: '工作区引用' });
      await expect(workspaceList).toBeVisible();
      const workspaceOption = workspaceList.getByRole('option').filter({ hasText: '前端工作区' });
      await expect(workspaceOption).toBeVisible();
      await expect(workspaceOption).toContainText('自定义');
      await expect(workspaceOption).toContainText(workspacePath);
      await workspaceView.getByTestId('mention-tab-tasks').click();
      const taskList = workspaceView.getByRole('listbox', { name: '任务引用' });
      await expect(taskList).toBeVisible();
      const taskOption = taskList.getByRole('option').filter({ hasText: '整理发布清单' });
      await expect(taskOption).toBeVisible();
      await expect(taskOption).toContainText('本地 Mock ACP 智能体');
      await workspaceInput.press('Enter');
      await expect(workspaceInput).toHaveValue('@整理发布清单 ');
      await expect(workspaceView.getByTestId('composer-palette')).toHaveCount(0);

      await workspaceInput.fill('@');
      await workspaceView.getByTestId('mention-tab-files').click();
      const workspaceFileList = workspaceView.getByRole('listbox', { name: '文件引用' });
      await expect(workspaceFileList.getByRole('option')).toHaveCount(12, { timeout: 10_000 });
      const rows = await workspaceFileList.locator('.composer__palette-option').evaluateAll((elements) =>
        elements.map((element) => ({
          name: element.querySelector('.composer__palette-name')?.textContent ?? '',
          kind:
            element.querySelector('.composer__palette-option-icon')?.getAttribute('data-kind') ?? ''
        }))
      );
      expect(rows).toEqual([
        { name: '选择文件', kind: 'pick' },
        { name: '选择文件夹', kind: 'pick' },
        { name: 'assets', kind: 'folder' },
        { name: 'docs', kind: 'folder' },
        { name: 'src', kind: 'folder' },
        { name: 'src/components', kind: 'folder' },
        { name: 'assets/archive.bin', kind: 'file' },
        { name: 'assets/logo.png', kind: 'image' },
        { name: 'docs/plan.md', kind: 'document' },
        { name: 'notes.txt', kind: 'document' },
        { name: 'src/app.ts', kind: 'document' },
        { name: 'src/components/Button.tsx', kind: 'document' }
      ]);
      await expect(workspaceFileList).not.toContainText('node_modules');
      await workspaceFileList
        .getByRole('option')
        .filter({ hasText: 'src/app.ts' })
        .click();
      await expect(workspaceInput).toHaveValue('@src/app.ts ');

      await workspaceInput.fill('@app');
      await workspaceView.getByTestId('mention-tab-files').click();
      await expect(workspaceView.getByTestId('mention-tab-files')).toHaveAttribute('aria-selected', 'true');
      const matchedFiles = workspaceView.getByRole('listbox', { name: '文件引用' });
      await expect(matchedFiles.getByRole('option')).toHaveCount(1, { timeout: 10_000 });
      await expect(matchedFiles.getByRole('option').first()).toContainText('src/app.ts');
      await workspaceInput.press('Enter');
      await expect(workspaceInput).toHaveValue('@src/app.ts ');

      await workspaceInput.fill('@src');
      await page.mouse.move(4, 4);
      await workspaceView.getByTestId('mention-tab-files').click();
      const srcFiles = workspaceView.getByRole('listbox', { name: '文件引用' });
      await expect(srcFiles.getByRole('option')).toHaveCount(4, { timeout: 10_000 });
      await srcFiles.getByRole('option').first().hover();
      await expect(srcFiles.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
      await workspaceInput.press('Tab');
      await expect(workspaceInput).toHaveValue('@src/ ');

      await workspaceInput.fill('@plan');
      await workspaceView.getByTestId('mention-tab-files').click();
      const planFiles = workspaceView.getByRole('listbox', { name: '文件引用' });
      const planOption = planFiles.getByRole('option').filter({ hasText: 'docs/plan.md' });
      await expect(planOption).toBeVisible({ timeout: 10_000 });
      await planOption.click();
      await expect(workspaceInput).toHaveValue('@docs/plan.md ');
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('对话框支持附件预览、粘贴与拖入，发送后图片位于气泡上方且文件为固定圆角区块', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-attachments');
    const docxBuffer = buildStoredZip([
      {
        name: 'word/document.xml',
        content:
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>发布方案正文</w:t></w:r></w:p></w:body></w:document>'
      }
    ]);
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await page.locator('.sb-recent__head').getByRole('button', { name: '新建会话', exact: true }).click();
      const view = page.getByTestId('new-session-view');
      await expect(view).toBeVisible();
      await selectComposerPermission(page, '全部放行', 'full_access');
      const input = view.getByLabel('发送消息');
      const fileInput = view.locator('input.composer__file-input');
      const dialog = page.getByTestId('attachment-preview-dialog');

      await fileInput.setInputFiles({
        name: '.env',
        mimeType: 'text/plain',
        buffer: Buffer.from('SECRET=should-not-send')
      });
      await expect(view.locator('.composer__notice--error')).toContainText('疑似凭证或密钥文件');

      await fileInput.setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('附件正文：检查登录流程缺陷')
      });
      await expect(view.getByRole('button', { name: '预览附件 notes.txt' })).toBeVisible();
      await expect(view.locator('.composer__notice--error')).toHaveCount(0);
      await view.getByRole('button', { name: '预览附件 notes.txt' }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('attachment-preview-text')).toContainText(
        '附件正文：检查登录流程缺陷'
      );
      await dialog.getByRole('button', { name: '关闭预览' }).click();
      await expect(dialog).toBeHidden();

      await fileInput.setInputFiles({
        name: 'screenshot.png',
        mimeType: 'image/png',
        buffer: Buffer.from(PNG_BASE64, 'base64')
      });
      await expect(view.getByRole('button', { name: '预览图片 screenshot.png' })).toBeVisible({
        timeout: 10_000
      });
      await expect(view.locator('.composer__attachment--image img')).toBeVisible();
      await view.getByRole('button', { name: '预览图片 screenshot.png' }).click();
      await expect(dialog).toBeVisible();
      const composerPreviewImage = dialog.getByTestId('attachment-preview-image');
      await expect(composerPreviewImage).toBeVisible();
      await expect(composerPreviewImage).toHaveAttribute('src', /^data:image\//);
      await dialog.getByRole('button', { name: '关闭预览' }).click();
      await expect(dialog).toBeHidden();

      const pdfBytes = Buffer.concat([
        Buffer.from('%PDF-1.4\n'),
        Buffer.from([0x00, 0xff, 0x10])
      ]);
      await pasteFile(input, {
        name: 'report.pdf',
        type: 'application/pdf',
        base64: pdfBytes.toString('base64')
      });
      await expect(view.locator('.composer__attachments')).toContainText('report.pdf');
      await view.getByRole('button', { name: '预览附件 report.pdf' }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('attachment-preview-pdf')).toBeVisible();
      await dialog.getByRole('button', { name: '关闭预览' }).click();
      await expect(dialog).toBeHidden();

      await dragFile(page, view.locator('.composer'), {
        name: '方案.docx',
        type: DOCX_MIME,
        base64: docxBuffer.toString('base64')
      });
      await expect(page.getByTestId('composer-drop-overlay')).toHaveCount(0);
      await expect(view.locator('.composer__attachments')).toContainText('方案.docx');
      await view.getByRole('button', { name: '预览附件 方案.docx' }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('attachment-preview-text')).toContainText('发布方案正文');
      await dialog.getByRole('button', { name: '关闭预览' }).click();
      await expect(dialog).toBeHidden();

      await fileInput.setInputFiles({
        name: 'archive.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02])
      });
      const composerAttachments = view.locator('.composer__attachments');
      await expect(composerAttachments).toContainText('archive.zip');
      await expect(view.getByRole('button', { name: '预览附件 archive.zip' })).toHaveCount(0);
      await expect(composerAttachments.getByRole('listitem')).toHaveCount(5);

      await fileInput.setInputFiles({
        name: 'extra.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('多余的附件')
      });
      await expect(view.locator('.composer__notice--error')).toContainText('最多添加 5 个附件');
      await expect(composerAttachments.getByRole('listitem')).toHaveCount(5);

      await input.evaluate((element) => {
        const dom = globalThis as unknown as TestDomConstructors;
        const transfer = new dom.DataTransfer();
        transfer.items.add(
          new dom.File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.bin', {
            type: 'application/octet-stream'
          })
        );
        const event = new dom.ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: transfer
        });
        (element.dispatchEvent as (event: unknown) => boolean)(event);
      });
      await expect(view.locator('.composer__notice--error')).toContainText(
        '超过 10.0 MB 单文件大小限制'
      );
      await expect(composerAttachments.getByRole('listitem')).toHaveCount(5);

      await input.fill('/代码审查 附件发送测试');
      await view.getByRole('button', { name: '发送', exact: true }).click();
      await waitForSessionTurns(page, 1);
      const userBubble = page.locator('.tl-bubble--user').filter({ hasText: '附件发送测试' });
      await expect(userBubble).toBeVisible();
      await expect(userBubble).toContainText('/代码审查 附件发送测试');
      await expect(userBubble).not.toContainText('附件正文：检查登录流程缺陷');
      await expect(userBubble.locator('[data-testid="timeline-image-attachment"]')).toHaveCount(0);
      const timelineImages = page.locator('.tl-user-images');
      await expect(timelineImages).toBeVisible();
      await expect(timelineImages.locator('[data-testid="timeline-image-attachment"]')).toHaveCount(1);
      await expect(page.getByRole('button', { name: '预览图片 screenshot.png' })).toBeVisible();
      const imageBox = await page.locator('[data-testid="timeline-image-attachment"]').boundingBox();
      const bubbleBox = await userBubble.boundingBox();
      expect(imageBox).not.toBeNull();
      expect(bubbleBox).not.toBeNull();
      if (imageBox && bubbleBox) {
        expect(imageBox.y + imageBox.height).toBeLessThanOrEqual(bubbleBox.y + 1);
      }
      const bubbleAttachments = userBubble.locator('.tl-bubble__attachments');
      await expect(bubbleAttachments).toContainText('notes.txt');
      await expect(bubbleAttachments).not.toContainText('screenshot.png');
      await expect(bubbleAttachments).toContainText('report.pdf');
      await expect(bubbleAttachments).toContainText('方案.docx');
      await expect(bubbleAttachments).toContainText('archive.zip');
      const fileBlocks = userBubble.locator('.tl-bubble__attachment--file');
      await expect(fileBlocks).toHaveCount(4);
      const fileBlockStyle = await fileBlocks.first().evaluate((element) => {
        const { getComputedStyle } = globalThis as unknown as {
          getComputedStyle(element: unknown): {
            width: string;
            height: string;
            borderRadius: string;
          };
        };
        const style = getComputedStyle(element);
        return { width: style.width, height: style.height, borderRadius: style.borderRadius };
      });
      expect(fileBlockStyle).toEqual({ width: '208px', height: '52px', borderRadius: '12px' });
      await expect(page.getByRole('button', { name: '预览文件 archive.zip' })).toHaveCount(0);

      await page.getByRole('button', { name: '预览图片 screenshot.png' }).click();
      await expect(dialog).toBeVisible();
      const timelinePreviewImage = dialog.getByTestId('attachment-preview-image');
      await expect(timelinePreviewImage).toBeVisible();
      await expect(timelinePreviewImage).toHaveAttribute('src', /^data:image\//);
      await dialog.getByRole('button', { name: '关闭预览' }).click();
      await expect(dialog).toBeHidden();

      await page.getByRole('button', { name: '预览文件 notes.txt' }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('attachment-preview-text')).toContainText(
        '附件正文：检查登录流程缺陷'
      );
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      await page.getByRole('button', { name: '预览文件 report.pdf' }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('attachment-preview-pdf')).toBeVisible();
      await dialog.getByRole('button', { name: '关闭预览' }).click();
      await expect(dialog).toBeHidden();

      await page.getByRole('button', { name: '预览文件 方案.docx' }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('attachment-preview-text')).toContainText('发布方案正文');
      await dialog.getByRole('button', { name: '关闭预览' }).click();
      await expect(dialog).toBeHidden();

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
      await expect(menu.getByRole('menuitem')).toHaveCount(4);
      await expect(menu.getByRole('menuitem')).toHaveText(['修改名称', '归档', '批量操作', '删除']);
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

  test('会话右键菜单与批量归档、批量删除', async () => {
    test.setTimeout(180_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-new-session-batch');
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      const tree = page.locator('#sidebar-recent-tree');
      const rowFor = (title: string) => tree.locator('.sb-session-row').filter({ hasText: title });

      const createSession = async (title: string) => {
        await page.locator('.sb-recent__head').getByRole('button', { name: '新建会话', exact: true }).click();
        await expect(page.getByTestId('new-session-view')).toBeVisible();
        await selectComposerPermission(page, '全部放行', 'full_access');
        await page.getByLabel('发送消息').fill(title);
        await page.getByTestId('new-session-view').getByRole('button', { name: '发送', exact: true }).click();
        await waitForSessionTurns(page, 1);
        await expect(tree.getByRole('button', { name: `打开会话：${title}`, exact: true })).toBeVisible();
      };

      await createSession('批量会话 A');
      await createSession('批量会话 B');
      await createSession('批量会话 C');
      await createSession('批量会话 D');

      // 右键会话行弹出与「更多」按钮相同的菜单
      await rowFor('批量会话 A').click({ button: 'right' });
      const contextMenu = tree.getByRole('menu', { name: '批量会话 A 更多操作' });
      await expect(contextMenu).toBeVisible();
      await expect(contextMenu.getByRole('menuitem')).toHaveText(['修改名称', '归档', '批量操作', '删除']);

      // 批量操作：进入选择模式，预选当前会话，可继续勾选并批量归档
      await contextMenu.getByRole('menuitem', { name: '批量操作' }).click();
      const batchBar = page.getByRole('region', { name: '批量操作' });
      await expect(batchBar).toBeVisible();
      await expect(batchBar.getByRole('status')).toHaveText('已选 1 项');
      await expect(tree.getByRole('checkbox', { name: '选择会话：批量会话 A' })).toBeChecked();
      await tree.getByRole('checkbox', { name: '选择会话：批量会话 B' }).check();
      await expect(batchBar.getByRole('status')).toHaveText('已选 2 项');
      await batchBar.getByRole('button', { name: '批量归档', exact: true }).click();
      await expect(tree.getByRole('button', { name: '打开会话：批量会话 A', exact: true })).toHaveCount(0);
      await expect(tree.getByRole('button', { name: '打开会话：批量会话 B', exact: true })).toHaveCount(0);
      await expect(page.locator('.toast').filter({ hasText: '已归档 2 个会话' })).toBeVisible();
      await expect(batchBar).toHaveCount(0);

      // 批量删除：确认弹窗后移除所选会话
      await rowFor('批量会话 C').click({ button: 'right' });
      await tree
        .getByRole('menu', { name: '批量会话 C 更多操作' })
        .getByRole('menuitem', { name: '批量操作' })
        .click();
      await expect(batchBar).toBeVisible();
      await tree.getByRole('checkbox', { name: '选择会话：批量会话 D' }).check();
      await expect(batchBar.getByRole('status')).toHaveText('已选 2 项');
      await batchBar.getByRole('button', { name: '批量删除', exact: true }).click();
      const dialog = page.getByTestId('batch-delete-session-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('2 个会话');
      await dialog.getByRole('button', { name: /确认删除/ }).click();
      await expect(dialog).toBeHidden();
      await expect(tree.getByRole('button', { name: '打开会话：批量会话 C', exact: true })).toHaveCount(0);
      await expect(tree.getByRole('button', { name: '打开会话：批量会话 D', exact: true })).toHaveCount(0);
      await expect(batchBar).toHaveCount(0);
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
