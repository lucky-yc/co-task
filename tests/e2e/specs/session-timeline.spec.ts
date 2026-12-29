import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import { selectComposerPermission, waitForSessionTurns } from './support/session';

async function resizeWindow(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows()[0];
      win?.setContentSize(size.width, size.height);
    },
    { width, height }
  );
}

interface TimelineMetrics {
  top: number;
  clientHeight: number;
  scrollHeight: number;
  distance: number;
}

async function timelineMetrics(page: Page): Promise<TimelineMetrics> {
  return page.locator('.timeline').evaluate((element) => ({
    top: element.scrollTop,
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    distance: element.scrollHeight - element.scrollTop - element.clientHeight
  }));
}

async function waitForStableScrollTop(page: Page): Promise<TimelineMetrics> {
  let previous = await timelineMetrics(page);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await page.waitForTimeout(80);
    const current = await timelineMetrics(page);
    if (Math.abs(current.top - previous.top) < 1) {
      return current;
    }
    previous = current;
  }
  return previous;
}

async function wheelTimeline(page: Page, deltaY: number): Promise<void> {
  const timelineBox = await page.locator('.timeline').boundingBox();
  if (!timelineBox) {
    throw new Error('时间线区域不可见');
  }
  await page.mouse.move(
    timelineBox.x + timelineBox.width / 2,
    timelineBox.y + timelineBox.height / 2
  );
  await page.mouse.wheel(0, deltaY);
}

test.describe('会话区渲染与滚动', () => {
  test('Markdown 表格与代码块复制、自动跟随滚动及跳转至最新位置', async () => {
    test.setTimeout(150_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-session-timeline');
    const { app, page } = await launchElectron(dataDir);
    try {
      await resizeWindow(app, 1440, 900);

      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await page.locator('.sb-recent__head').getByRole('button', { name: '新建会话', exact: true }).click();
      const view = page.getByTestId('new-session-view');
      await expect(view).toBeVisible();
      await selectComposerPermission(page, '全部放行', 'full_access');

      const markdownPrompt = [
        '请输出对比内容：',
        '',
        '| 对比 | JavaScript | TypeScript |',
        '| --- | --- | --- |',
        '| 类型 | 动态类型 | 静态类型 |',
        '| 编译 | 运行时解释 | 编译期检查 |',
        '',
        '```ts',
        'const sum = (a: number, b: number) => a + b;',
        'console.log(sum(1, 2));',
        '```'
      ].join('\n');
      await view.getByLabel('发送消息').fill(markdownPrompt);
      await view.getByRole('button', { name: '发送', exact: true }).click();
      await waitForSessionTurns(page, 1);

      const agentBubble = page.locator('.tl-bubble--agent').first();
      const table = agentBubble.locator('.md-table table');
      await expect(table).toBeVisible();
      await expect(table.locator('th')).toHaveCount(3);
      await expect(table.locator('th').nth(1)).toHaveText('JavaScript');
      await expect(table.locator('tbody tr')).toHaveCount(2);
      await expect(table.locator('td').nth(2)).toHaveText('静态类型');
      await expect(agentBubble.locator('.tl-markdown')).not.toContainText('| --- |');

      const codeBlock = agentBubble.locator('.md-code');
      await expect(codeBlock).toBeVisible();
      await expect(codeBlock.locator('.md-code__lang')).toHaveText('ts');
      await expect(codeBlock.locator('pre code')).toContainText('const sum = (a: number, b: number) => a + b;');
      const copyButton = codeBlock.getByRole('button', { name: '复制代码', exact: true });
      await copyButton.click();
      await expect(codeBlock.locator('.md-code__copy')).toHaveAttribute('data-copied', 'true');
      await expect(codeBlock.getByRole('button', { name: '已复制代码', exact: true })).toBeVisible();
      const clipboardText = await app.evaluate(({ clipboard }) => clipboard.readText());
      expect(clipboardText.replace(/\r\n/g, '\n')).toBe(
        'const sum = (a: number, b: number) => a + b;\nconsole.log(sum(1, 2));'
      );

      const slowPrompt = [
        'slow 请持续输出用于验证滚动行为',
        ...Array.from(
          { length: 60 },
          (_, index) => `第 ${index + 1} 行：用于撑开会话时间线以便验证自动滚动、手动上滚与跳转至最新位置。`
        )
      ].join('\n');
      await page.getByLabel('发送消息').fill(slowPrompt);
      await page.getByRole('button', { name: '发送', exact: true }).click();

      const slowBubble = page.locator('.tl-bubble--agent').last();
      await expect(slowBubble).toContainText('mock agent 收到慢速请求', { timeout: 15_000 });
      await expect(page.getByTestId('jump-to-latest')).toHaveCount(0);
      await expect
        .poll(async () => {
          const metrics = await timelineMetrics(page);
          return metrics.scrollHeight > metrics.clientHeight + 200 && metrics.distance <= 32;
        }, { timeout: 10_000 })
        .toBe(true);

      await wheelTimeline(page, -600);
      const jumpButton = page.getByTestId('jump-to-latest');
      await expect(jumpButton).toBeVisible();
      await expect(jumpButton).toHaveAttribute('aria-label', '跳转至最新位置');
      const afterManualScroll = await waitForStableScrollTop(page);
      expect(afterManualScroll.distance).toBeGreaterThan(200);
      const textBeforeGrowth = (await slowBubble.textContent()) ?? '';

      await expect
        .poll(async () => (await slowBubble.textContent())?.length ?? 0, { timeout: 10_000 })
        .toBeGreaterThan(textBeforeGrowth.length + 40);
      await page.waitForTimeout(500);
      const whileStreaming = await timelineMetrics(page);
      expect(whileStreaming.top).toBeLessThanOrEqual(afterManualScroll.top + 40);
      expect(whileStreaming.distance).toBeGreaterThan(200);
      await expect(jumpButton).toBeVisible();

      await jumpButton.click();
      await expect(jumpButton).toHaveCount(0);
      await expect
        .poll(async () => (await timelineMetrics(page)).distance, { timeout: 5_000 })
        .toBeLessThanOrEqual(32);

      await page.getByTestId('cancel-turn').click();
      await expect(page.locator('[data-testid^="turn-footer-"]')).toHaveCount(2, { timeout: 20_000 });
      await expect(page.getByTestId('session-status')).toContainText('空闲');

      await wheelTimeline(page, -600);
      await expect(jumpButton).toBeVisible();
      await waitForStableScrollTop(page);
      await page.getByLabel('发送消息').fill('ping');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect(jumpButton).toHaveCount(0);
      await expect
        .poll(async () => (await timelineMetrics(page)).distance, { timeout: 5_000 })
        .toBeLessThanOrEqual(32);
      await waitForSessionTurns(page, 3);
      await expect(page.locator('.tl-bubble--agent').last()).toContainText('pong');
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
