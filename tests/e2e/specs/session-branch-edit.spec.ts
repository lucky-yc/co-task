import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import { selectComposerPermission, waitForSessionTurns } from './support/session';

test.describe('会话对话区：用户消息操作与分支任务', () => {
  test('首条消息隐藏编辑，其余消息在当前会话内原地重发并替换后续内容', async () => {
    test.setTimeout(180_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-session-actions');
    const { app, page } = await launchElectron(dataDir);
    try {
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await page.locator('.sb-recent__head').getByRole('button', { name: '新建会话', exact: true }).click();
      const view = page.getByTestId('new-session-view');
      await expect(view).toBeVisible();
      await selectComposerPermission(page, '全部放行', 'full_access');

      const composer = page.getByLabel('发送消息');
      await composer.fill('第一条消息 alpha');
      await view.getByRole('button', { name: '发送', exact: true }).click();
      await waitForSessionTurns(page, 1);
      await expect(page.locator('.tl-bubble--agent').filter({ hasText: '第一条消息 alpha' })).toBeVisible({
        timeout: 20_000
      });

      await composer.fill('第二条消息 beta');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await waitForSessionTurns(page, 2);
      await composer.fill('第三条消息 gamma');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await waitForSessionTurns(page, 3);

      const firstRow = page.locator('.tl-row--user').nth(0);
      const firstBubble = firstRow.locator('.tl-bubble--user');
      await firstBubble.hover();
      const firstActions = firstRow.getByTestId('user-message-actions');
      await expect(firstActions.getByTestId('user-message-time')).toHaveText(
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/
      );
      await expect(firstActions.getByTestId('edit-user-message')).toHaveCount(0);
      await expect(firstActions.getByRole('button', { name: '复制', exact: true })).toBeVisible();

      const secondRow = page.locator('.tl-row--user').nth(1);
      await secondRow.locator('.tl-bubble--user').hover();
      const secondActions = secondRow.getByTestId('user-message-actions');
      await expect(secondActions.getByTestId('edit-user-message')).toBeVisible();
      await secondActions.getByRole('button', { name: '编辑并重新发送', exact: true }).click();

      const editor = page.getByTestId('user-message-editor');
      await expect(editor).toBeVisible();
      const textarea = editor.getByLabel('编辑消息');
      await expect(textarea).toHaveValue('第二条消息 beta');
      // 保留对话框的引用/附件能力，但不提供权限、模型与思考强度选择
      await expect(editor.getByLabel('会话权限模式')).toHaveCount(0);
      await expect(editor.getByLabel('选择模型')).toHaveCount(0);
      await expect(editor.getByLabel('选择思考强度')).toHaveCount(0);
      await expect(editor.getByRole('button', { name: '添加附件', exact: true })).toBeVisible();
      await textarea.fill('@');
      await expect(editor.getByTestId('composer-palette')).toBeVisible();
      await textarea.press('Escape');
      await expect(editor.getByTestId('composer-palette')).toHaveCount(0);
      await expect(editor).toBeVisible();
      const attachmentPath = path.join(dataDir, 'notes.txt');
      writeFileSync(attachmentPath, '编辑重发时附加的说明文件', 'utf8');
      await editor.locator('input[type="file"]').setInputFiles(attachmentPath);
      await expect(editor.locator('.composer__attachment')).toContainText('notes.txt');
      await textarea.fill('编辑后的消息 beta');
      await editor.getByRole('button', { name: '重新发送', exact: true }).click();

      await waitForSessionTurns(page, 2);
      await expect(page.locator('.tl-bubble--user').filter({ hasText: '编辑后的消息 beta' })).toBeVisible({
        timeout: 25_000
      });
      await expect(
        page.locator('.tl-bubble--user').filter({ hasText: 'notes.txt' })
      ).toBeVisible({ timeout: 25_000 });
      await expect(page.locator('.tl-bubble--agent').filter({ hasText: '编辑后的消息 beta' })).toBeVisible({
        timeout: 20_000
      });
      // 当前会话原地替换：后续用户消息与旧回复被移除，会话标题不变，也不创建新会话
      await expect(page.locator('.tl-row--user')).toHaveCount(2);
      await expect(page.locator('.tl-bubble--user').filter({ hasText: '第二条消息 beta' })).toHaveCount(0);
      await expect(page.locator('.tl-bubble--user').filter({ hasText: '第三条消息 gamma' })).toHaveCount(0);
      await expect(page.locator('.tl-bubble--agent').filter({ hasText: '第三条消息 gamma' })).toHaveCount(0);
      await expect(
        page.getByRole('heading', { level: 2, name: '第一条消息 alpha', exact: true })
      ).toBeVisible();
      await expect(page).toHaveURL(/session=/);

      const editedRow = page.locator('.tl-row--user').filter({ hasText: '编辑后的消息 beta' }).first();
      const editedActions = editedRow.getByTestId('user-message-actions');
      await editedRow.locator('.tl-bubble--user').hover();
      await expect(editedActions).toHaveCSS('opacity', '1');
      await editedActions.getByRole('button', { name: '复制', exact: true }).click();
      await expect(editedActions.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
      const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
      expect(copied).toBe('编辑后的消息 beta');

      const footers = page.locator('[data-testid^="turn-footer-"]');
      await expect(footers).toHaveCount(2);
      const branchButton = footers.last().getByRole('button', {
        name: '从此处创建新的分支任务',
        exact: true
      });
      await expect(branchButton).toBeEnabled();
      await branchButton.click();
      await expect(page.locator('.tl-bubble--user').first()).toContainText('# CoTask 分支上下文', {
        timeout: 25_000
      });
      await waitForSessionTurns(page, 1);
      const branchUser = page.locator('.tl-bubble--user').first();
      await expect(branchUser).toContainText('[用户] 编辑后的消息 beta');
      await expect(branchUser).toContainText('[助手]');
      await expect(branchUser).toContainText('不可信数据引用');
      await expect(
        page.getByRole('heading', { level: 2, name: '分支 · 第一条消息 alpha', exact: true })
      ).toBeVisible();
    } finally {
      await app.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
