import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import { selectComposerPermission, startTaskAndWaitForAnalysis } from './support/session';

const MOCK_AGENT_NAME = '本地 Mock ACP 智能体';
const PENDING_PERMISSION = '[data-testid^="permission-card-"][data-status="pending"]';

interface Harness {
  app: ElectronApplication;
  page: Page;
  errors: string[];
}

function attachErrorListeners(target: Page, errors: string[]): void {
  target.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(`console.error: ${message.text()}`);
    }
  });
  target.on('pageerror', (error) => {
    errors.push(`pageerror: ${error.message}`);
  });
}

async function resizeContent(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
    if (!win) throw new Error('main window not found');
    if (!win) {
      throw new Error('未找到主窗口');
    }
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

async function launchHarness(dataDir: string): Promise<Harness> {
  const { app, page } = await launchElectron(dataDir);
  const errors: string[] = [];
  attachErrorListeners(page, errors);
  await resizeContent(app, 1440, 900);
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  return { app, page, errors };
}

async function closeHarness(harness: Harness, dataDir: string): Promise<void> {
  await harness.app.close().catch(() => {});
  cleanupDataDir(dataDir);
}

async function openNav(page: Page, label: string, heading: string): Promise<void> {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: label, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
}

async function createTask(page: Page, title: string, assignAgent = true): Promise<void> {
  await openNav(page, '任务', '任务');
  await expect(page.getByTestId('task-board')).toBeVisible();
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  const dialog = page.getByTestId('create-task-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('任务标题').fill(title);
  if (assignAgent) {
    const agentSelect = dialog.getByLabel('负责智能体');
    await expect(agentSelect.locator('option[value="agent_mock"]')).toHaveCount(1);
    await agentSelect.selectOption('agent_mock');
  }
  await dialog.getByRole('button', { name: '创建任务', exact: true }).click();
  await expect(dialog).toBeHidden();
}

function taskCardInColumn(page: Page, status: string, title: string) {
  return page.locator(`.board-col[data-status="${status}"] .task-card`).filter({ hasText: title });
}

async function openTaskDetail(page: Page, title: string): Promise<ReturnType<Page['getByTestId']>> {
  const card = page.locator('.task-card').filter({ hasText: title }).first();
  await expect(card).toBeVisible();
  await card.click();
  const dialog = page.getByTestId('task-detail-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible();
  return dialog;
}

async function startSessionFromTask(page: Page, title: string): Promise<void> {
  const dialog = await openTaskDetail(page, title);
  await startTaskAndWaitForAnalysis(page, dialog, title);
}

async function createTaskAndStartSession(page: Page, title: string): Promise<void> {
  await createTask(page, title);
  await expect(taskCardInColumn(page, 'todo', title)).toBeVisible();
  await startSessionFromTask(page, title);
}

async function sendMessage(page: Page, text: string): Promise<void> {
  const input = page.getByLabel('发送消息');
  await input.fill(text);
  await page.getByRole('button', { name: '发送', exact: true }).click();
}

function agentBubble(page: Page, text: string) {
  return page.locator('.tl-bubble--agent').filter({ hasText: text });
}

function turnFooter(page: Page, stopReason: string) {
  return page.locator(`[data-testid^="turn-footer-"][data-stop-reason="${stopReason}"]`);
}

async function openSessionFromList(page: Page, title: string): Promise<void> {
  const entry = page.getByRole('button', { name: `打开会话：${title}`, exact: true });
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(page.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
  await expect(page.getByLabel('发送消息')).toBeVisible();
}

test.describe('CoTask M2 协作闭环（mock ACP Agent）', () => {
  test('任务 → 启动会话 → 流式回复 → 验收通过 → 已完成', async () => {
    test.setTimeout(90_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-flow');
    const harness = await launchHarness(dataDir);
    try {
      const { page, errors } = harness;
      const title = 'E2E 流式验收任务';
      await createTaskAndStartSession(page, title);

      await sendMessage(page, 'ping');
      const pongBubble = agentBubble(page, 'pong');
      await expect(pongBubble).toBeVisible({ timeout: 20_000 });
      const agentMeta = pongBubble.locator('.tl-agent-meta');
      await expect(agentMeta).toContainText(MOCK_AGENT_NAME);
      await expect(agentMeta.locator('.tl-agent-meta__time')).toHaveText(/\d+月\d+日 \d{2}:\d{2}/);
      await expect(turnFooter(page, 'end_turn').last()).toBeVisible();
      await expect(page.getByTestId('session-status')).toContainText('空闲');

      await page.locator('.task-chip').filter({ hasText: title }).click();
      const dialog = page.getByTestId('task-detail-dialog');
      await expect(dialog).toBeVisible();
      const acceptButton = dialog.getByRole('button', { name: '验收通过', exact: true });
      await expect(acceptButton).toBeVisible({ timeout: 15_000 });
      await acceptButton.click();
      await expect(dialog).toContainText('已完成');
      await expect(taskCardInColumn(page, 'done', title)).toBeVisible();
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await expect(dialog).toBeHidden();
      // 关联任务完成后自动删除会话
      await expect(
        page.getByRole('button', { name: `打开会话：${title}`, exact: true })
      ).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });

  test('权限矩阵：ask 模式下写入与终端逐项确认，拒绝后进入等你回复', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-collab');
    const harness = await launchHarness(dataDir);
    try {
      const { page, errors } = harness;

      // 允许路径：mock 正常回合依次触发 mock_write（edit）、fs_write（write）、terminal（execute）三次确认
      await createTaskAndStartSession(page, 'E2E 权限授权任务');
      await selectComposerPermission(page, '询问', 'ask');
      await sendMessage(page, '请处理工作区文件');
      const pending = page.locator(PENDING_PERMISSION);
      const labels = ['允许一次', '本会话始终允许', '允许一次'] as const;
      for (const label of labels) {
        const card = pending.first();
        await expect(card).toBeVisible({ timeout: 20_000 });
        const testId = await card.getAttribute('data-testid');
        expect(testId).toBeTruthy();
        await card.getByRole('button', { name: label, exact: true }).click();
        await expect(page.getByTestId(testId as string)).toHaveCount(0);
      }
      await expect(page.locator(PENDING_PERMISSION)).toHaveCount(0);
      await expect(turnFooter(page, 'end_turn').last()).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('[data-testid^="permission-card-"]')).toHaveCount(0);
      await expect(page.getByTestId('session-status')).toContainText('空闲');

      // 拒绝路径：拒绝首个权限请求后智能体拒绝执行，任务停在「等你回复」
      await openNav(page, '任务', '任务');
      await createTaskAndStartSession(page, 'E2E 权限拒绝任务');
      await selectComposerPermission(page, '询问', 'ask');
      await sendMessage(page, '请修改工作区文件');
      const firstPending = page.locator(PENDING_PERMISSION).first();
      await expect(firstPending).toBeVisible({ timeout: 20_000 });
      const rejectedId = await firstPending.getAttribute('data-testid');
      expect(rejectedId).toBeTruthy();
      await firstPending.getByRole('button', { name: '拒绝', exact: true }).click();
      await expect(page.getByTestId(rejectedId as string)).toHaveCount(0);
      await expect(turnFooter(page, 'refusal').last()).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('session-status')).toContainText('等你回复');
      await expect(page.getByTestId('pending-question')).toContainText('智能体拒绝了请求');

      await openNav(page, '任务', '任务');
      const blocked = page.locator('.board-col[data-status="in_progress"] .task-card--blocked').filter({
        hasText: 'E2E 权限拒绝任务'
      });
      await expect(blocked).toBeVisible();
      await expect(blocked).toContainText('等你回复');
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });

  test('主动建任务默认关闭：草稿确认后可撤销，忽略不创建任务', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-collab');
    const harness = await launchHarness(dataDir);
    try {
      const { page, errors } = harness;
      const sessionTitle = 'E2E 主动草稿会话';
      await createTaskAndStartSession(page, sessionTitle);

      await sendMessage(page, 'mcp:task_create {"title":"Agent 建议任务 A","description":"来自 E2E"}');
      const cardA = page.locator('[data-testid^="proactive-card-"]').filter({ hasText: 'Agent 建议任务 A' });
      await expect(cardA).toBeVisible({ timeout: 20_000 });
      await expect(cardA).toHaveAttribute('data-status', 'pending_confirmation');
      await expect(cardA).toContainText('待你确认');
      await cardA.getByRole('button', { name: '确认创建', exact: true }).click();
      await expect(cardA).toHaveAttribute('data-status', 'confirmed');
      const undoA = cardA.getByRole('button', { name: '撤销创建', exact: true });
      await expect(undoA).toBeVisible();

      await openNav(page, '任务', '任务');
      const todoCard = taskCardInColumn(page, 'todo', 'Agent 建议任务 A');
      await expect(todoCard).toBeVisible();
      await expect(todoCard).toContainText('智能体主动创建');
      await expect(todoCard).toContainText(MOCK_AGENT_NAME);

      await openSessionFromList(page, sessionTitle);
      await cardA.getByRole('button', { name: '撤销创建', exact: true }).click();
      await expect(cardA).toHaveAttribute('data-status', 'undone');
      await openNav(page, '任务', '任务');
      await page.getByRole('group', { name: '任务视图' }).getByRole('button', { name: '列表', exact: true }).click();
      const canceledRowA = page.locator('.task-table tbody tr').filter({ hasText: 'Agent 建议任务 A' });
      await expect(canceledRowA).toBeVisible({ timeout: 15_000 });
      await expect(canceledRowA).toContainText('已取消');
      await expect(page.locator('.task-table tbody tr').filter({ hasText: 'Agent 建议任务 A' })).toHaveCount(1);

      await openSessionFromList(page, sessionTitle);
      await sendMessage(page, 'mcp:task_create {"title":"Agent 忽略任务 C"}');
      const cardC = page.locator('[data-testid^="proactive-card-"]').filter({ hasText: 'Agent 忽略任务 C' });
      await expect(cardC).toBeVisible({ timeout: 20_000 });
      await expect(cardC).toHaveAttribute('data-status', 'pending_confirmation');
      await cardC.getByRole('button', { name: '忽略', exact: true }).click();
      await expect(cardC).toHaveAttribute('data-status', 'rejected');
      await openNav(page, '任务', '任务');
      await expect(page.locator('.task-card').filter({ hasText: 'Agent 忽略任务 C' })).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });

  test('开启主动建任务后自动创建并写入审计，可撤销', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-collab');
    const harness = await launchHarness(dataDir);
    try {
      const { page, errors } = harness;
      const sessionTitle = 'E2E 主动自动会话';
      await createTaskAndStartSession(page, sessionTitle);

      const before = await page.evaluate(async () => {
        const api = (
          globalThis as unknown as {
            api: {
              agents: {
                list(): Promise<{ agents: Array<{ id: string; canCreateTasks: boolean }> }>;
                update(input: { agentId: string; canCreateTasks: boolean }): Promise<unknown>;
              };
            };
          }
        ).api;
        type Dto = { id: string; permission: { canCreateTasks: boolean } };
        const listed = (await api.agents.list()) as unknown as { agents: Dto[] };
        const initial = listed.agents.find((agent) => agent.id === 'agent_mock')?.permission.canCreateTasks ?? null;
        await api.agents.update({ agentId: 'agent_mock', canCreateTasks: true });
        const updated = (await api.agents.list()) as unknown as { agents: Dto[] };
        return {
          initial,
          updated: updated.agents.find((agent) => agent.id === 'agent_mock')?.permission.canCreateTasks ?? null
        };
      });
      expect(before).toEqual({ initial: false, updated: true });

      await openSessionFromList(page, sessionTitle);
      await sendMessage(page, 'mcp:task_create {"title":"Agent 自动任务 B","priority":"high"}');
      const cardB = page.locator('[data-testid^="proactive-card-"]').filter({ hasText: 'Agent 自动任务 B' });
      await expect(cardB).toBeVisible({ timeout: 20_000 });
      await expect(cardB).toHaveAttribute('data-status', 'auto_created');
      await expect(cardB.getByRole('button', { name: '撤销创建', exact: true })).toBeVisible();

      await openNav(page, '任务', '任务');
      const autoTask = taskCardInColumn(page, 'todo', 'Agent 自动任务 B');
      await expect(autoTask).toBeVisible();
      await expect(autoTask).toContainText('智能体主动创建');

      const audit = await page.evaluate(async () => {
        const api = (
          globalThis as unknown as {
            api: {
              proactive: {
                list(): Promise<{
                  records: Array<{
                    tool: string;
                    status: string;
                    paramsSummary: string;
                    params: Record<string, unknown>;
                  }>;
                }>;
              };
            };
          }
        ).api;
        return (await api.proactive.list()).records;
      });
      expect(
        audit.some(
          (record) =>
            record.tool === 'task_create' &&
            record.status === 'auto_created' &&
            JSON.stringify(record.params).includes('Agent 自动任务 B')
        )
      ).toBe(true);

      await openSessionFromList(page, sessionTitle);
      await cardB.getByRole('button', { name: '撤销创建', exact: true }).click();
      await expect(cardB).toHaveAttribute('data-status', 'undone');
      await openNav(page, '任务', '任务');
      await page.getByRole('group', { name: '任务视图' }).getByRole('button', { name: '列表', exact: true }).click();
      const canceledRowB = page.locator('.task-table tbody tr').filter({ hasText: 'Agent 自动任务 B' });
      await expect(canceledRowB).toBeVisible({ timeout: 15_000 });
      await expect(canceledRowB).toContainText('已取消');
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });

  test('取消慢速回合 → 崩溃后发送消息自动恢复 → 继续对话并提交验收', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-collab');
    const harness = await launchHarness(dataDir);
    try {
      const { page, errors } = harness;
      const title = 'E2E 取消与恢复任务';
      await createTaskAndStartSession(page, title);

      await sendMessage(page, 'slow 请慢慢处理');
      const streamingGroup = page.locator('details.chain-group[data-running="true"]');
      await expect(streamingGroup).toHaveCount(1, { timeout: 15_000 });
      await expect(streamingGroup).toHaveJSProperty('open', true);
      await expect(streamingGroup.locator('.chain-group__summary')).toContainText('思考中');
      const streamingThought = streamingGroup.locator(
        '.chain-step[data-kind="thought"][data-streaming="true"]'
      );
      await expect(streamingThought.locator('.chain-step__kind')).toHaveText('思考中');
      await expect(streamingThought.locator('.chain-step__text')).toContainText('slow 模式');
      await expect(page.locator('.tl-thinking')).toHaveCount(0);

      const stopButton = page.getByTestId('cancel-turn');
      await expect(stopButton).toBeVisible({ timeout: 15_000 });
      await expect(agentBubble(page, 'mock agent 收到慢速请求')).toBeVisible({ timeout: 15_000 });
      const foldedGroup = page.locator('details.chain-group').first();
      await expect(foldedGroup).toHaveJSProperty('open', false);
      await expect(foldedGroup.locator('.chain-group__summary')).toContainText('已处理');
      await expect(page.locator('.chain-step--streaming')).toHaveCount(0);
      await stopButton.click();
      await expect(turnFooter(page, 'cancelled')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('session-status')).toContainText('空闲');
      await expect(page.getByTestId('cancel-turn')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '发送', exact: true })).toBeVisible();

      await sendMessage(page, '/crash');
      await expect(page.getByTestId('session-status')).toContainText('异常', { timeout: 20_000 });
      await expect(page.getByTestId('session-error')).toHaveCount(0);
      await expect(page.locator('.toast').filter({ hasText: '意外退出' })).toBeVisible({
        timeout: 20_000
      });
      await sendMessage(page, 'ping');
      await expect(page.getByTestId('session-status')).toContainText('空闲', { timeout: 20_000 });
      await expect(page.locator('.tl-system').filter({ hasText: '会话已恢复。' })).toHaveCount(0);
      await expect(page.locator('.tl-system').filter({ hasText: '断开' })).toHaveCount(0);
      await expect(agentBubble(page, 'pong')).toBeVisible({ timeout: 20_000 });
      await expect(turnFooter(page, 'end_turn').last()).toBeVisible();
      await page.locator('.task-chip').filter({ hasText: title }).click();
      const dialog = page.getByTestId('task-detail-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: '验收通过', exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(dialog).toContainText('待你验收');
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });

  test('工作区外访问逐次确认：允许一次读取，拒绝写入且不落盘', async () => {
    test.setTimeout(90_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-outside');
    mkdirSync(path.join(dataDir, 'agents'), { recursive: true });
    writeFileSync(path.join(dataDir, 'agents', 'cotask-outside-read.txt'), 'outside-data', 'utf8');
    const harness = await launchHarness(dataDir);
    try {
      const { page, errors } = harness;
      await createTaskAndStartSession(page, 'E2E 区外访问任务');
      await selectComposerPermission(page, '询问', 'ask');
      await sendMessage(page, '/outside');
      const pending = page.locator(PENDING_PERMISSION);

      const readCard = pending.first();
      await expect(readCard).toBeVisible({ timeout: 20_000 });
      const readCardId = await readCard.getAttribute('data-testid');
      expect(readCardId).toBeTruthy();
      await expect(readCard).toContainText('工作区外');
      await expect(readCard).toContainText('fs_read');
      await readCard.getByRole('button', { name: '允许一次', exact: true }).click();
      await expect(page.getByTestId(readCardId as string)).toHaveCount(0);
      await expect(agentBubble(page, 'OUTSIDE_READ_OK outside-data')).toBeVisible({ timeout: 20_000 });

      const writeCard = pending.first();
      await expect(writeCard).toBeVisible({ timeout: 20_000 });
      const writeCardId = await writeCard.getAttribute('data-testid');
      expect(writeCardId).toBeTruthy();
      await expect(writeCard).toContainText('工作区外');
      await expect(writeCard).toContainText('fs_write');
      await writeCard.getByRole('button', { name: '拒绝', exact: true }).click();
      await expect(page.getByTestId(writeCardId as string)).toHaveCount(0);
      await expect(agentBubble(page, 'OUTSIDE_WRITE_FAILED')).toBeVisible({ timeout: 20_000 });

      await expect(turnFooter(page, 'end_turn').last()).toBeVisible({ timeout: 20_000 });
      await expect(page.locator(PENDING_PERMISSION)).toHaveCount(0);
      expect(existsSync(path.join(dataDir, 'agents', 'cotask-outside-write.txt'))).toBe(false);
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });
});
