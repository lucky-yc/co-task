import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import {
  cleanupDataDir,
  createIsolatedDataDir,
  desktopRequire,
  launchElectron
} from './support/launch';

const PENDING_PERMISSION = '[data-testid^="permission-card-"][data-status="pending"]';
const QUICK_CAPTURE_CANDIDATES = [
  'CommandOrControl+Shift+Space',
  'Alt+Shift+Space',
  'CommandOrControl+Alt+Space'
];

interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string | null;
  read: number;
  target_route: string | null;
  created_at: string;
}

interface SqliteHandle {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
  close(): void;
}

function readNotifications(dataDir: string): NotificationRow[] {
  const Database = desktopRequire('better-sqlite3') as new (
    file: string,
    options?: { readonly?: boolean }
  ) => SqliteHandle;
  const db = new Database(path.join(dataDir, 'cotask.db'), { readonly: true });
  try {
    return db
      .prepare(
        'SELECT id, type, title, body, read, target_route, created_at FROM notifications ORDER BY created_at ASC, id ASC'
      )
      .all() as NotificationRow[];
  } finally {
    db.close();
  }
}

async function createTaskAndStartSession(page: Page, title: string): Promise<void> {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  const dialog = page.getByTestId('create-task-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('负责智能体').locator('option[value="agent_mock"]')).toHaveCount(1);
  await dialog.getByLabel('任务标题').fill(title);
  await dialog.getByLabel('负责智能体').selectOption('agent_mock');
  await dialog.getByRole('button', { name: '创建任务', exact: true }).click();
  await expect(dialog).toBeHidden();
  const card = page.locator('.board-col[data-status="todo"] .task-card').filter({ hasText: title });
  await expect(card).toBeVisible();
  await card.click();
  const detail = page.getByTestId('task-detail-dialog');
  await expect(detail).toBeVisible();
  await detail.getByRole('button', { name: '开始执行', exact: true }).click();
  const openButton = detail.getByRole('button', { name: '打开会话', exact: true });
  await expect(openButton).toBeVisible({ timeout: 20_000 });
  await openButton.click();
  await expect(detail).toBeHidden();
  await expect(page.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible();
  await expect(page.getByLabel('发送消息')).toBeVisible();
}

test.describe('M3 托盘、快捷键与通知', () => {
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

  test('启动后注册快速捕获全局快捷键，主窗口 Ctrl+N 打开新建任务', async () => {
    dataDir = createIsolatedDataDir('cotask-e2e-m3-system');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    const main = launched.page;
    main.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(main.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();

    await expect
      .poll(
        async () =>
          app!.evaluate(({ globalShortcut }, candidates) => {
            return candidates.filter((accelerator) => globalShortcut.isRegistered(accelerator));
          }, QUICK_CAPTURE_CANDIDATES),
        { timeout: 15_000 }
      )
      .not.toEqual([]);

    await main.keyboard.press('Control+N');
    const dialog = main.getByTestId('create-task-dialog');
    await expect(dialog).toBeVisible();
    await expect(main).toHaveURL(/\/tasks/);
    await main.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await main.keyboard.press('Control+N');
    await expect(dialog).toBeVisible();
    await main.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(pageErrors).toEqual([]);
  });

  test('会话等待授权与等待验收时持久化通知，且不写入原始提示词', async () => {
    test.setTimeout(120_000);
    dataDir = createIsolatedDataDir('cotask-e2e-m3-notify');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    const main = launched.page;
    main.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(main.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();

    const title = 'E2E 系统通知任务';
    await createTaskAndStartSession(main, title);
    await main.getByLabel('发送消息').fill('请处理工作区文件');
    await main.getByRole('button', { name: '发送', exact: true }).click();

    const pending = main.locator(PENDING_PERMISSION);
    const choices = ['allowed_once', 'allowed_session', 'allowed_once'] as const;
    const labels = ['允许一次', '本会话始终允许', '允许一次'] as const;
    const cardIds: string[] = [];
    for (const [index, choice] of choices.entries()) {
      const card = pending.first();
      await expect(card).toBeVisible({ timeout: 20_000 });
      const testId = await card.getAttribute('data-testid');
      expect(testId).toBeTruthy();
      cardIds.push(testId as string);
      if (index === 0) {
        await expect
          .poll(() => readNotifications(dataDir).filter((row) => row.type === 'permission').length, {
            timeout: 10_000
          })
          .toBeGreaterThanOrEqual(1);
      }
      await card.getByRole('button', { name: labels[index] ?? '', exact: true }).click();
      await expect(main.getByTestId(cardIds[index] ?? '')).toHaveAttribute('data-status', choice);
    }
    await expect(main.locator(PENDING_PERMISSION)).toHaveCount(0);
    await expect(main.locator('[data-testid^="turn-footer-"]').filter({ hasText: 'stopReason: end_turn' })).toBeVisible({
      timeout: 20_000
    });
    await expect(main.getByTestId('session-status')).toContainText('空闲');

    await expect
      .poll(() => readNotifications(dataDir).filter((row) => row.type === 'acceptance').length, {
        timeout: 10_000
      })
      .toBeGreaterThanOrEqual(1);

    const rows = readNotifications(dataDir);
    const permissionRows = rows.filter((row) => row.type === 'permission');
    expect(permissionRows.length).toBeGreaterThanOrEqual(3);
    for (const row of permissionRows) {
      expect(row.title).toBe('需要你的授权');
      expect(row.body).toContain(title);
      expect(row.body).toContain('正在等待你确认权限');
      expect(row.body).not.toContain('请处理工作区文件');
      expect(row.target_route).toMatch(/^\/sessions\?session=/);
      expect(row.read).toBe(0);
      expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }
    const acceptance = rows.find((row) => row.type === 'acceptance');
    expect(acceptance).toMatchObject({ title: '任务等待验收', read: 0 });
    expect(acceptance?.body).toContain(title);
    expect(acceptance?.body).toContain('等待你验收');
    expect(acceptance?.target_route).toMatch(/^\/sessions\?session=/);
    expect(pageErrors).toEqual([]);
  });
});
