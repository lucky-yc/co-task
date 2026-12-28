import { expect, type Locator, type Page } from '@playwright/test';

export async function waitForSessionTurns(page: Page, turnCount: number, timeout = 25_000): Promise<void> {
  await expect(page.locator('[data-testid^="turn-footer-"]')).toHaveCount(turnCount, { timeout });
  await expect(page.getByTestId('session-status')).toContainText('空闲', { timeout });
}

export async function selectComposerPermission(
  page: Page,
  label: '只读' | '询问' | '自动接受编辑' | '全部放行',
  mode: 'read_only' | 'ask' | 'auto_edit' | 'full_access'
): Promise<void> {
  const trigger = page.locator('.composer__select[data-kind="perm"]');
  await expect(trigger).toBeVisible();
  await trigger.click();
  const listbox = page.getByRole('listbox', { name: '权限模式' });
  await expect(listbox).toBeVisible();
  await listbox.getByRole('option').filter({ hasText: label }).click();
  await expect(trigger).toHaveAttribute('data-mode', mode);
}

export async function startTaskAndWaitForAnalysis(
  page: Page,
  detail: Locator,
  title: string
): Promise<void> {
  await detail.getByRole('button', { name: '开始执行', exact: true }).click();
  await expect(detail).toBeHidden({ timeout: 20_000 });
  await expect(page.getByRole('heading', { level: 2, name: title, exact: true })).toBeVisible({
    timeout: 20_000
  });
  await expect(page.getByLabel('发送消息')).toBeVisible();
  await waitForSessionTurns(page, 1);
}
