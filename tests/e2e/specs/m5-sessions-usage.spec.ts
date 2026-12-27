import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

const MOCK_AGENT_NAME = '本地 Mock ACP 智能体';

interface Harness {
  app: ElectronApplication;
  page: Page;
  errors: string[];
}

function attachErrorListeners(target: Page, errors: string[]): void {
  target.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  target.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
}

async function resizeContent(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
    if (!win) throw new Error('main window not found');
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

async function launchHarness(dataDir: string, extraEnv: Record<string, string> = {}): Promise<Harness> {
  const { app, page } = await launchElectron(dataDir, extraEnv);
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

async function setMockAgentFullAccess(page: Page): Promise<void> {
  await openNav(page, '设置', '设置');
  await page.getByTestId('settings-nav-agents').click();
  const select = page.getByLabel(`权限模式：${MOCK_AGENT_NAME}`);
  await expect(select).toBeVisible();
  await select.selectOption('full_access');
  await expect(select).toHaveValue('full_access');
  await page.getByTestId('settings-back').click();
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
}

async function createTaskAndStartSession(page: Page, title: string): Promise<void> {
  await openNav(page, '任务', '任务');
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  const dialog = page.getByTestId('create-task-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('任务标题').fill(title);
  await dialog.getByLabel('负责智能体').selectOption('agent_mock');
  await dialog.getByRole('button', { name: '创建任务', exact: true }).click();
  await expect(dialog).toBeHidden();

  const card = page.locator('.task-card').filter({ hasText: title }).first();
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

async function sendMessage(page: Page, text: string): Promise<void> {
  await page.getByLabel('发送消息').fill(text);
  await page.getByRole('button', { name: '发送', exact: true }).click();
}

async function waitForTurnEnd(page: Page, turnCount: number): Promise<void> {
  await expect(page.locator('[data-testid^="turn-footer-"]')).toHaveCount(turnCount, { timeout: 25_000 });
  await expect(page.getByTestId('session-status')).toContainText('空闲', { timeout: 25_000 });
}

async function openStats(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '总览', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  const group = page.getByRole('group', { name: '总览视图' });
  const statsButton = group.getByRole('button', { name: '统计', exact: true });
  await statsButton.click();
  await expect(statsButton).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('region', { name: '统计筛选与操作' })).toBeVisible({ timeout: 15_000 });
}

function kpiCard(page: Page, label: string) {
  return page.locator('.kpi-card').filter({ hasText: label }).first();
}

function kpiValue(page: Page, label: string) {
  return kpiCard(page, label).locator('.kpi-card__value');
}

function coverageValue(page: Page, label: string) {
  return page.locator('.coverage-row').filter({ hasText: label }).locator('strong');
}

async function clearToasts(page: Page): Promise<void> {
  const closes = page.locator('.toast__close');
  for (let index = 0; index < 6; index += 1) {
    if ((await closes.count()) === 0) return;
    await closes.first().click().catch(() => undefined);
  }
}

async function reloadStats(page: Page): Promise<void> {
  await clearToasts(page);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: '已刷新用量统计' })).toBeVisible({ timeout: 10_000 });
}

function syncDialog(page: Page) {
  return page.getByTestId('sync-dialog');
}

async function openSyncDialog(page: Page) {
  await page.evaluate(() => {
    (globalThis as unknown as { location: { hash: string } }).location.hash = '#/sessions?sync=agent_mock';
  });
  const dialog = syncDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('sync-capability')).toBeVisible({ timeout: 20_000 });
  return dialog;
}

test.describe('M5 厂商会话同步、上下文包与用量统计', () => {
  test('M5 会话同步：发现默认不勾选、多选导入、幂等刷新与重复导入、续聊与移除副本', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-m5-sync');
    const harness = await launchHarness(dataDir, { MOCK_ACP_PROFILE: 'full' });
    try {
      const { page, errors } = harness;
      const dialog = await openSyncDialog(page);

      await expect(dialog.getByTestId('sync-capability')).toContainText('会话列表 支持');
      await expect(dialog.getByTestId('sync-capability')).toContainText('历史加载 支持');
      await expect(dialog.getByTestId('sync-capability')).toContainText('续聊 支持');

      const first = dialog.getByRole('checkbox', { name: '选择会话：M0 评审待办梳理' });
      const second = dialog.getByRole('checkbox', { name: '选择会话：登录问题排查' });
      const third = dialog.getByRole('checkbox', { name: '选择会话：发布说明草稿' });
      await expect(first).toBeVisible();
      await expect(second).toBeVisible();
      await expect(third).toBeVisible();
      await expect(first).not.toBeChecked();
      await expect(second).not.toBeChecked();
      await expect(third).not.toBeChecked();

      const importButton = dialog.getByTestId('sync-import-button');
      await expect(importButton).toBeDisabled();
      await first.check();
      await second.check();
      await expect(importButton).toContainText('导入所选（2）');
      await importButton.click();

      await expect(dialog).toBeHidden({ timeout: 20_000 });
      await expect(page.getByRole('heading', { level: 2, name: 'M0 评审待办梳理', exact: true })).toBeVisible();
      await expect(page.locator('.origin-tag')).toContainText('厂商会话导入副本');
      const agentBubbles = page.locator('.tl-bubble--agent');
      await expect(agentBubbles.filter({ hasText: '好的，我来整理本周评审待办。' })).toHaveCount(1);
      await expect(agentBubbles.filter({ hasText: '已整理出 3 条待办' })).toHaveCount(1);

      await page.getByTestId('continue-session').click();
      await expect(page.getByText('已通过 session/resume 恢复会话（无回放），可直接发送消息继续')).toBeVisible({
        timeout: 20_000
      });
      await expect(page.locator('.conversation-bar')).toContainText('无回放续聊');
      await sendMessage(page, 'ping');
      await expect(page.locator('.tl-bubble--agent').filter({ hasText: 'pong' })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('session-status')).toContainText('空闲', { timeout: 20_000 });

      await page.getByLabel('搜索会话').fill('登录问题排查');
      await expect(page.getByRole('button', { name: '打开会话：登录问题排查', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '打开会话：M0 评审待办梳理', exact: true })).toHaveCount(0);
      await page.getByLabel('搜索会话').fill('');

      const againDialog = await openSyncDialog(page);
      const importedCheckbox = againDialog.getByRole('checkbox', { name: '选择会话：M0 评审待办梳理' });
      await expect(importedCheckbox).not.toBeChecked();
      await expect(importedCheckbox).toBeDisabled();
      await expect(againDialog.getByRole('checkbox', { name: '选择会话：登录问题排查' })).toBeDisabled();
      await expect(againDialog.getByRole('checkbox', { name: '选择会话：发布说明草稿' })).not.toBeChecked();
      await expect(againDialog.getByRole('checkbox', { name: '选择会话：发布说明草稿' })).toBeEnabled();
      await againDialog.getByTestId('sync-refresh').click();
      await expect(againDialog.getByTestId('sync-refresh')).toBeEnabled({ timeout: 20_000 });
      await expect(againDialog.getByTestId('sync-capability')).toBeVisible();
      await expect(againDialog.getByRole('checkbox', { name: '选择会话：M0 评审待办梳理' })).toBeDisabled();
      await expect(againDialog.getByRole('checkbox', { name: '选择会话：登录问题排查' })).toBeDisabled();

      const reimport = await page.evaluate(async () => {
        const api = (globalThis as unknown as {
          api: {
            sessions: {
              manualImportSession(input: {
                agentId: string;
                sessionId: string;
                title: string;
              }): Promise<{ result: { status: string; localSessionId: string | null } }>;
            };
          };
        }).api;
        return api.sessions.manualImportSession({
          agentId: 'agent_mock',
          sessionId: 'mock-session-1',
          title: '重复导入'
        });
      });
      expect(reimport.result.status).toBe('idempotent');
      expect(reimport.result.localSessionId).toBeTruthy();
      await againDialog.getByRole('button', { name: '关闭弹窗', exact: true }).click();
      await expect(againDialog).toBeHidden({ timeout: 10_000 });
      await page.getByRole('button', { name: '打开会话：M0 评审待办梳理', exact: true }).click();
      await expect(page.getByRole('heading', { level: 2, name: 'M0 评审待办梳理', exact: true })).toBeVisible();
      await expect(agentBubbles.filter({ hasText: '好的，我来整理本周评审待办。' })).toHaveCount(1);
      await expect(agentBubbles.filter({ hasText: '已整理出 3 条待办' })).toHaveCount(1);

      await page.getByRole('button', { name: '从本工具移除', exact: true }).click();
      await expect(page.getByTestId('remove-imported-confirm')).toBeVisible();
      await page.getByTestId('confirm-remove-imported').click();
      await expect(page.getByText('已从本工具移除导入副本，原厂商会话不受影响')).toBeVisible();
      await expect(page.getByRole('button', { name: '打开会话：M0 评审待办梳理', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '打开会话：登录问题排查', exact: true })).toBeVisible();

      const finalDialog = await openSyncDialog(page);
      const restored = finalDialog.getByRole('checkbox', { name: '选择会话：M0 评审待办梳理' });
      await expect(restored).toBeEnabled();
      await expect(restored).not.toBeChecked();
      await expect(finalDialog.getByRole('checkbox', { name: '选择会话：登录问题排查' })).toBeDisabled();
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });

  test('M5 不支持会话同步的智能体：显示缺失能力与上下文包入口，不导入历史', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-m5-unsupported');
    const harness = await launchHarness(dataDir, { MOCK_ACP_PROFILE: 'unsupported' });
    try {
      const { page, errors } = harness;
      const discovered = await page.evaluate(async () => {
        const api = (globalThis as unknown as {
          api: {
            sessions: {
              discover(input: { agentId: string }): Promise<{
                batch: {
                  capability: { state: string; missing: string[]; support: Record<string, boolean> };
                  candidates: unknown[];
                };
              }>;
            };
          };
        }).api;
        return api.sessions.discover({ agentId: 'agent_mock' });
      });
      expect(discovered.batch.capability).toMatchObject({
        state: 'unsupported',
        support: { list: false, load: false, resume: false },
        missing: ['list', 'load', 'resume']
      });
      expect(discovered.batch.candidates).toHaveLength(0);

      const dialog = await openSyncDialog(page);
      await expect(dialog.getByTestId('sync-capability')).toContainText('会话列表 缺失');
      await expect(dialog.getByTestId('sync-capability')).toContainText('历史加载 缺失');
      await expect(dialog.getByTestId('sync-capability')).toContainText('续聊 缺失');
      const unsupported = dialog.getByTestId('sync-unsupported');
      await expect(unsupported).toBeVisible();
      await expect(unsupported).toContainText('缺少能力');
      await expect(unsupported).toContainText('不会读取它的本地历史文件');
      await expect(unsupported).toContainText('上下文包');
      await expect(dialog.getByRole('checkbox')).toHaveCount(0);
      await expect(dialog.getByTestId('sync-import-button')).toHaveCount(0);
      await expect(dialog.getByTestId('sync-manual-section')).toHaveCount(0);
      await expect(dialog.getByTestId('sync-context-pack')).toBeVisible();

      await dialog.getByTestId('generate-context-pack').click();
      const preview = dialog.getByLabel('上下文包预览');
      await expect(preview).toBeVisible();
      const packText = await preview.inputValue();
      expect(packText).toContain('# CoTask 上下文包');
      expect(packText).toContain('不可信数据');
      const editedMarker = '手工编辑标记：仅发送此脱敏片段';
      await preview.fill(`${packText}\n\n${editedMarker}`);
      await expect(preview).toHaveValue(new RegExp(editedMarker));
      await dialog.getByTestId('start-with-context-pack').click();
      await expect(dialog).toBeHidden({ timeout: 20_000 });
      await expect(page.locator('.origin-tag')).toHaveCount(0);
      await expect(page.getByText('已用上下文包新建会话，并自动关联任务')).toBeVisible();
      await expect(page.locator('.tl-bubble--user').filter({ hasText: editedMarker })).toBeVisible();
      await expect(
        page.locator('[data-testid^="turn-footer-"]').filter({ hasText: 'stopReason: end_turn' })
      ).toBeVisible({ timeout: 25_000 });
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });

  test('M5 load 回放续聊与工作区外目录显式授权', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-m5-load');
    const outsideDir = createIsolatedDataDir('cotask-e2e-m5-outside');
    const harness = await launchHarness(dataDir, { MOCK_ACP_PROFILE: 'load-only' });
    try {
      const { page, errors } = harness;
      const dialog = await openSyncDialog(page);
      await expect(dialog.getByTestId('sync-capability')).toContainText('会话列表 缺失');
      await expect(dialog.getByTestId('sync-capability')).toContainText('历史加载 支持');
      await expect(dialog.getByTestId('sync-capability')).toContainText('续聊 缺失');
      await expect(dialog.getByRole('checkbox')).toHaveCount(0);
      await expect(dialog.getByTestId('sync-manual-section')).toBeVisible();

      await dialog.getByLabel('厂商会话 ID').fill('mock-session-1');
      await dialog.getByLabel('手动导入工作目录').fill(outsideDir);
      await dialog.getByLabel('手动导入标题').fill('外部目录会话');
      await dialog.getByTestId('manual-import-button').click();
      await expect(dialog).toBeHidden({ timeout: 20_000 });
      await expect(page.getByRole('heading', { level: 2, name: '外部目录会话', exact: true })).toBeVisible();
      await expect(page.locator('.origin-tag')).toContainText('厂商会话导入副本');
      await expect(page.locator('.conversation-bar')).toContainText('工作区外目录');
      await expect(page.getByTestId('import-warnings')).toBeVisible();
      const agentBubbles = page.locator('.tl-bubble--agent');
      await expect(agentBubbles.filter({ hasText: '好的，我来整理本周评审待办。' })).toHaveCount(1);

      await page.getByTestId('continue-session').click();
      await expect(page.getByTestId('continue-authorization')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('continue-authorization')).toContainText('显式授权');
      await page.getByTestId('authorize-continue').click();
      await expect(page.getByText('已通过 session/load 回放恢复会话，可直接发送消息继续')).toBeVisible({
        timeout: 20_000
      });
      await expect(page.getByTestId('continue-authorization')).toHaveCount(0);
      await expect(page.locator('.conversation-bar')).toContainText('历史回放');
      await expect(agentBubbles.filter({ hasText: '好的，我来整理本周评审待办。' })).toHaveCount(1);
      await expect(agentBubbles.filter({ hasText: '已整理出 3 条待办' })).toHaveCount(1);
      await sendMessage(page, 'ping');
      await expect(page.locator('.tl-bubble--agent').filter({ hasText: 'pong' })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('session-status')).toContainText('空闲', { timeout: 20_000 });

      const repeatDialog = await openSyncDialog(page);
      await repeatDialog.getByLabel('厂商会话 ID').fill('mock-session-1');
      await repeatDialog.getByTestId('manual-import-button').click();
      await expect(repeatDialog).toBeHidden({ timeout: 20_000 });
      await expect(page.getByText('该会话已有本地副本，未重复导入')).toBeVisible();
      await expect(page.locator('.tl-bubble--agent').filter({ hasText: '好的，我来整理本周评审待办。' })).toHaveCount(1);
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
      cleanupDataDir(outsideDir);
    }
  });

  test('M5 默认未开启明细采集：上报快照与费用、Token 显示未上报、CSV 不含正文', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-m5-usage-default');
    const harness = await launchHarness(dataDir, {
      MOCK_ACP_PROFILE: 'full',
      MOCK_ACP_EMIT_DRAFT: '1'
    });
    try {
      const { page, errors } = harness;
      await setMockAgentFullAccess(page);
      const title = 'E2E 用量未上报任务';
      await createTaskAndStartSession(page, title);
      await sendMessage(page, '请执行用量统计回合');
      await waitForTurnEnd(page, 1);

      await openStats(page);
      await expect(kpiValue(page, '总回合数')).toHaveText('1');
      await expect(kpiValue(page, '已上报 Token')).toHaveText('未上报');
      await expect(kpiValue(page, '已上报费用')).toContainText(/USD\s*0\.0042/);
      await expect(coverageValue(page, '上下文快照覆盖率')).toHaveText('100%');
      await expect(coverageValue(page, 'Token 明细覆盖率')).toHaveText('0%');

      const summary = await page.evaluate(async () => {
        const api = (globalThis as unknown as {
          api: {
            usage: {
              getSummary(input: { range: string }): Promise<{ summary: Record<string, unknown> }>;
            };
          };
        }).api;
        return (await api.usage.getSummary({ range: 'week' })).summary;
      });
      expect(summary).toMatchObject({
        turns: 1,
        ok: 1,
        contextCoverage: 1,
        tokenCoverage: 0,
        tokens: null,
        reportedCosts: [{ currency: 'USD', amount: 0.0042 }],
        estimatedCosts: []
      });

      const csv = await page.evaluate(async () => {
        const api = (globalThis as unknown as {
          api: {
            usage: {
              exportCsv(input: { range: string }): Promise<{ filename: string; csv: string; notice: string }>;
            };
          };
        }).api;
        return api.usage.exportCsv({ range: 'week' });
      });
      expect(csv.filename).toBe('cotask-usage-summary-week.csv');
      expect(csv.csv).toContain('"section","key","name"');
      expect(csv.csv).not.toContain('请执行用量统计回合');
      expect(csv.notice).toContain('不含会话正文');

      await clearToasts(page);
      await page.getByRole('button', { name: '导出 CSV', exact: true }).click();
      await expect(
        page.locator('.toast').filter({ hasText: '已导出 cotask-usage-summary-week.csv' })
      ).toBeVisible();
      await expect(page.locator('.toast').filter({ hasText: '不含会话正文' })).toBeVisible();

      await page.getByRole('group', { name: '统计时间范围' }).getByRole('button', { name: '今日', exact: true }).click();
      await expect(
        page.getByRole('group', { name: '统计时间范围' }).getByRole('button', { name: '今日', exact: true })
      ).toHaveAttribute('aria-pressed', 'true');
      const agentFilter = page.getByLabel('筛选智能体');
      await agentFilter.click();
      await expect(page.getByRole('group', { name: '智能体多选' })).toBeVisible();
      const mockCheckbox = page.getByTestId('agent-filter-agent_mock');
      await mockCheckbox.check();
      await expect(mockCheckbox).toBeChecked();
      await agentFilter.click();
      const projectSelect = page.getByLabel('筛选项目');
      await expect(projectSelect.locator('option')).toHaveCount(2);
      const projectId = await projectSelect.locator('option').nth(1).getAttribute('value');
      expect(projectId).toBeTruthy();
      await projectSelect.selectOption(projectId as string);
      await reloadStats(page);
      await expect(kpiValue(page, '总回合数')).toHaveText('1');

      await agentFilter.click();
      const assistantCheckbox = page.getByTestId('agent-filter-assistant');
      await assistantCheckbox.check();
      await expect(assistantCheckbox).toBeChecked();
      await expect(mockCheckbox).not.toBeChecked();
      await agentFilter.click();
      await reloadStats(page);
      await expect(page.getByText('所选筛选条件下暂无用量记录')).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });

  test('M5 开启实验性明细采集：token_usage、单价增删改导入导出、估算费用与清空统计', async () => {
    test.setTimeout(150_000);
    const dataDir = createIsolatedDataDir('cotask-e2e-m5-usage-draft');
    const harness = await launchHarness(dataDir, {
      MOCK_ACP_PROFILE: 'full',
      MOCK_ACP_EMIT_DRAFT: '1'
    });
    try {
      const { page, errors } = harness;
      await setMockAgentFullAccess(page);

      await openStats(page);
      await page.getByTestId('open-usage-settings').click();
      const settingsDialog = page.getByTestId('usage-settings-dialog');
      await expect(settingsDialog).toBeVisible();
      const draftCheckbox = settingsDialog.getByLabel('启用实验性 Token 明细采集');
      await expect(draftCheckbox).not.toBeChecked();
      await draftCheckbox.check();
      await settingsDialog.getByRole('button', { name: '保存设置', exact: true }).click();
      await expect(settingsDialog).toBeHidden();
      await expect(page.locator('.toast').filter({ hasText: '统计设置已保存' })).toBeVisible();
      const settings = await page.evaluate(async () => {
        const api = (globalThis as unknown as {
          api: { usage: { getSettings(): Promise<{ settings: Record<string, unknown> }> } };
        }).api;
        return (await api.usage.getSettings()).settings;
      });
      expect(settings).toMatchObject({ tokenUsageDraftEnabled: true, retentionDays: 180 });

      const title = 'E2E 用量采集任务';
      await createTaskAndStartSession(page, title);
      await sendMessage(page, '请采集本轮 Token 与费用');
      await waitForTurnEnd(page, 1);

      await openStats(page);
      await expect(kpiValue(page, '总回合数')).toHaveText('1');
      await expect(kpiValue(page, '已上报 Token')).toHaveText('150');
      await expect(kpiCard(page, '已上报 Token')).toContainText('输入 100');
      await expect(kpiCard(page, '已上报 Token')).toContainText('输出 50');
      await expect(kpiValue(page, '已上报费用')).toContainText(/USD\s*0\.0042/);
      await expect(kpiValue(page, '估算费用')).toHaveText('未配置单价');
      await expect(coverageValue(page, '上下文快照覆盖率')).toHaveText('100%');
      await expect(coverageValue(page, 'Token 明细覆盖率')).toHaveText('100%');

      const modelSelect = page.getByLabel('筛选模型');
      await expect(modelSelect.locator('option', { hasText: 'mock-model' })).toHaveCount(1);
      await modelSelect.selectOption('mock-model');
      await reloadStats(page);
      await expect(kpiValue(page, '总回合数')).toHaveText('1');
      await modelSelect.selectOption('');

      await page.getByRole('button', { name: '模型单价表', exact: true }).click();
      const drawer = page.getByTestId('price-drawer');
      await expect(drawer).toBeVisible();
      await drawer.getByLabel('供应商').fill('Mock Provider');
      await drawer.getByLabel('模型', { exact: true }).fill('mock-model');
      await drawer.getByLabel('币种').fill('USD');
      await drawer.getByLabel('输入单价').fill('2');
      await drawer.getByLabel('输出单价').fill('4');
      await drawer.getByRole('button', { name: '添加单价', exact: true }).click();
      await expect(drawer.locator('.price-row').filter({ hasText: 'mock-model' })).toBeVisible();
      await drawer.getByRole('button', { name: '关闭弹窗', exact: true }).click();
      await expect(drawer).toBeHidden({ timeout: 10_000 });
      await clearToasts(page);
      await expect(kpiValue(page, '估算费用')).toContainText(/USD\s*0\.0004/);
      await expect(kpiCard(page, '估算费用')).toContainText('估算');

      await page.getByRole('button', { name: '模型单价表', exact: true }).click();
      await expect(drawer).toBeVisible();
      await drawer.getByRole('button', { name: '编辑 mock-model 单价', exact: true }).click();
      await drawer.getByLabel('输出单价').fill('6');
      await drawer.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(drawer.locator('.price-row').filter({ hasText: 'mock-model' })).toContainText('6');
      await drawer.getByRole('button', { name: '关闭弹窗', exact: true }).click();
      await expect(drawer).toBeHidden({ timeout: 10_000 });
      await clearToasts(page);
      await expect(kpiValue(page, '估算费用')).toContainText(/USD\s*0\.0005/);

      await page.getByRole('button', { name: '模型单价表', exact: true }).click();
      await expect(drawer).toBeVisible();
      await drawer.getByRole('button', { name: '补全示例单价', exact: true }).click();
      await expect(drawer.locator('.price-row').filter({ hasText: 'qwen-plus' })).toBeVisible();
      await expect(drawer.locator('.price-row').filter({ hasText: 'codex-mini' })).toBeVisible();
      await drawer.getByRole('button', { name: '移除 qwen-plus 单价', exact: true }).click();
      await expect(drawer.locator('.price-row').filter({ hasText: 'qwen-plus' })).toHaveCount(0);
      await drawer.getByLabel('导入单价 JSON').fill(
        JSON.stringify([
          {
            provider: 'Acme',
            model: 'acme-model',
            currency: 'CNY',
            inputPerMtok: 1,
            outputPerMtok: 2,
            cacheReadPerMtok: 0,
            cacheWritePerMtok: 0,
            effectiveFrom: '2026-12-01'
          }
        ])
      );
      await drawer.getByRole('button', { name: '导入 JSON', exact: true }).click();
      await expect(drawer.locator('.price-row').filter({ hasText: 'acme-model' })).toBeVisible();
      const priceSearch = drawer.getByLabel('按模型搜索单价');
      await priceSearch.fill('acme');
      await expect(drawer.locator('.price-row')).toHaveCount(1);
      await expect(drawer.locator('.price-row').filter({ hasText: 'acme-model' })).toBeVisible();
      await priceSearch.fill('no-such-model');
      await expect(drawer.locator('.price-row')).toHaveCount(0);
      await expect(drawer.getByText('没有匹配「no-such-model」的模型单价')).toBeVisible();
      await priceSearch.fill('');
      await expect(drawer.locator('.price-row').filter({ hasText: 'codex-mini' })).toBeVisible();
      await drawer.getByRole('button', { name: '导出单价', exact: true }).click();
      await expect(page.locator('.toast').filter({ hasText: '已导出 cotask-model-prices.json' })).toBeVisible();
      await expect(page.locator('.toast').filter({ hasText: '不包含用量记录' })).toBeVisible();
      await drawer.getByRole('button', { name: '关闭弹窗', exact: true }).click();
      await expect(drawer).toBeHidden({ timeout: 10_000 });
      await clearToasts(page);

      await clearToasts(page);
      await page.getByRole('button', { name: '清空统计', exact: true }).click();
      const clearDialog = page.getByTestId('clear-stats-dialog');
      await expect(clearDialog).toBeVisible();
      await clearDialog.getByRole('button', { name: '确认清空', exact: true }).click();
      await expect(clearDialog).toBeHidden();
      await expect(page.locator('.toast').filter({ hasText: '已清空' })).toBeVisible();
      await expect(page.getByText('暂无用量记录').first()).toBeVisible();
      const afterClear = await page.evaluate(async () => {
        const api = (globalThis as unknown as {
          api: {
            usage: {
              getSummary(input: { range: string }): Promise<{ summary: Record<string, unknown> }>;
            };
          };
        }).api;
        return (await api.usage.getSummary({ range: 'week' })).summary;
      });
      expect(afterClear).toMatchObject({ turns: 0, tokens: null, reportedCosts: [], estimatedCosts: [] });

      await expect(page.getByRole('button', { name: `打开会话：${title}`, exact: true })).toBeVisible();
      await openNav(page, '任务', '任务');
      await expect(page.locator('.task-card').filter({ hasText: title })).toBeVisible();

      await openStats(page);
      await expect(page.getByText('暂无用量记录').first()).toBeVisible();
      await page.getByRole('button', { name: '模型单价表', exact: true }).click();
      await expect(drawer).toBeVisible();
      await expect(drawer.locator('.price-row').filter({ hasText: 'mock-model' })).toBeVisible();
      await expect(drawer.locator('.price-row').filter({ hasText: 'codex-mini' })).toBeVisible();
      await expect(drawer.locator('.price-row').filter({ hasText: 'acme-model' })).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await closeHarness(harness, dataDir);
    }
  });
});
