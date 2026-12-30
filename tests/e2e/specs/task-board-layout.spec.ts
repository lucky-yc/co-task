import { expect, test } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

test.describe('任务看板布局', () => {
  test('移除已取消栏目，其余四列随窗体高度自适应且各自滚动', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-task-board-layout');
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await page.evaluate(async () => {
        const api = (
          globalThis as unknown as {
            api: { tasks: { create(input: Record<string, unknown>): Promise<unknown> } };
          }
        ).api;
        for (let index = 0; index < 12; index += 1) {
          await api.tasks.create({
            title: `看板滚动任务 ${index + 1}`,
            priority: 'medium',
            sourceType: 'manual'
          });
        }
      });

      await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
      await expect(page.getByTestId('task-board')).toBeVisible();
      await expect(page.locator('.board-col')).toHaveCount(4);
      await expect(page.locator('.board-col[data-status="canceled"]')).toHaveCount(0);

      const todoBody = page.locator('.board-col[data-status="todo"] .board-col__body');
      await expect(todoBody.locator('.task-card')).toHaveCount(12);
      const metrics = await todoBody.evaluate((element) => {
        const surface = globalThis as unknown as {
          getComputedStyle(el: unknown): { overflowY: string };
          document: {
            querySelector(selector: string): {
              scrollHeight: number;
              clientHeight: number;
              getBoundingClientRect(): { bottom: number };
            } | null;
          };
          innerHeight: number;
        };
        const style = surface.getComputedStyle(element);
        const content = surface.document.querySelector('.app-content');
        const board = surface.document.querySelector('[data-testid="task-board"]');
        const body = element as unknown as { scrollHeight: number; clientHeight: number };
        return {
          overflowY: style.overflowY,
          scrollHeight: body.scrollHeight,
          clientHeight: body.clientHeight,
          contentScrollable: content ? content.scrollHeight > content.clientHeight + 1 : false,
          boardBottom: board?.getBoundingClientRect().bottom ?? 0,
          viewportHeight: surface.innerHeight
        };
      });
      expect(metrics.overflowY).toBe('auto');
      expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
      expect(metrics.contentScrollable).toBe(false);
      expect(metrics.boardBottom).toBeLessThanOrEqual(metrics.viewportHeight);
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
