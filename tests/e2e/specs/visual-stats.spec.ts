import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import { seedUsageFixture } from './support/seed-usage';

const VIEWPORT = { width: 1440, height: 900 } as const;
const SCREENSHOT_OPTIONS = { animations: 'disabled', caret: 'hide' } as const;

interface Surface {
  api?: {
    appearance?: {
      set(patch: { mode: 'light' | 'dark'; accent: 'jade' | 'amber' }): Promise<unknown>;
    };
  };
  location: { hash: string };
  document: {
    activeElement: { blur(): void } | null;
    querySelectorAll(selector: string): ArrayLike<{ scrollTop: number }>;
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

async function showStats(app: ElectronApplication, page: Page, mode: 'light' | 'dark'): Promise<void> {
  await page.evaluate(async (nextMode) => {
    const surface = globalThis as unknown as Surface;
    await surface.api?.appearance?.set({ mode: nextMode, accent: 'jade' });
    surface.location.hash = '#/overview?view=stats';
  }, mode);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
  await expect(page.locator('[data-testid$="-db-indicator"]')).toContainText('数据库正常');
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  await expect(page.locator('.stats-view')).toBeVisible();
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    const surface = globalThis as unknown as Surface;
    for (const el of Array.from(surface.document.querySelectorAll('.app-content, .timeline, .session-list'))) {
      el.scrollTop = 0;
    }
    surface.document.activeElement?.blur();
  });
  await resizeContent(app, VIEWPORT.width, VIEWPORT.height);
}

async function launchWithFixture(
  prefix: string,
  fixture: Parameters<typeof seedUsageFixture>[1]
): Promise<{ app: ElectronApplication; page: Page; dataDir: string }> {
  const dataDir = createIsolatedDataDir(prefix);
  const initial = await launchElectron(dataDir);
  try {
    await expect(initial.page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  } finally {
    await initial.app.close().catch(() => {});
  }
  seedUsageFixture(dataDir, fixture);
  const launched = await launchElectron(dataDir);
  await resizeContent(launched.app, VIEWPORT.width, VIEWPORT.height);
  await launched.page.emulateMedia({ reducedMotion: 'reduce' });
  return { ...launched, dataDir };
}

test.describe('@visual 使用统计状态基线', () => {
  test('浅色主题：统计未上报状态', async () => {
    const { app, page, dataDir } = await launchWithFixture('cotask-e2e-visual-unreported', 'unreported');
    try {
      await showStats(app, page, 'light');
      const tokenCard = page.locator('.kpi-card').filter({ hasText: '已上报 Token' });
      await expect(tokenCard).toContainText('未上报');
      const costCard = page.locator('.kpi-card').filter({ hasText: '已上报费用' });
      await expect(costCard).toContainText('未上报');
      await expect(page.getByText('所选范围内没有已上报的 Token 明细')).toBeVisible();
      const coverage = page.locator('.coverage-row').filter({ hasText: 'Token 明细覆盖率' });
      await expect(coverage).toContainText('0%');
      await expect(page).toHaveScreenshot('stats-unreported-light.png', SCREENSHOT_OPTIONS);
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('浅色主题：统计低覆盖状态', async () => {
    const { app, page, dataDir } = await launchWithFixture('cotask-e2e-visual-low-coverage', 'low-coverage');
    try {
      await showStats(app, page, 'light');
      await expect(page.locator('.kpi-card').filter({ hasText: '总回合数' })).toContainText('5');
      const tokenCoverage = page.locator('.coverage-row').filter({ hasText: 'Token 明细覆盖率' });
      await expect(tokenCoverage).toContainText('20%');
      const contextCoverage = page.locator('.coverage-row').filter({ hasText: '上下文快照覆盖率' });
      await expect(contextCoverage).toContainText('20%');
      await expect(page.getByRole('heading', { level: 2, name: '按日 Token 趋势', exact: true })).toBeVisible();
      await expect(page).toHaveScreenshot('stats-low-coverage-light.png', SCREENSHOT_OPTIONS);
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
