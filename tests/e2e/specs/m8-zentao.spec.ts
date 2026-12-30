import { readdirSync, statSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron, projectRoot } from './support/launch';

interface MockServicesModule {
  startMockServices: (options?: { port?: number; log?: boolean }) => Promise<{
    port: number;
    url: string;
    close: () => Promise<void>;
  }>;
}

interface AuditEntry {
  method: string;
  path: string;
}

const MOCK_ACCOUNT = 'mock-user';
const MOCK_PASSWORD = 'mock-pass';
const MOCK_TOKEN = 'zt-valid-token';
const MY_TASKS_PATH = '/zentao/api.php/v1/tasks';
const EXECUTION_TASKS_PATH = '/zentao/api.php/v1/executions/1/tasks';
const TOKENS_PATH = '/zentao/api.php/v1/tokens';

interface ApiSurface {
  inbox: {
    list(input: Record<string, unknown>): Promise<{ items: Array<Record<string, unknown>> }>;
  };
  tasks: {
    list(): Promise<{ tasks: Array<Record<string, unknown>> }>;
  };
}

async function listInboxItems(page: Page): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(async () => {
    const api = (globalThis as unknown as { api: ApiSurface }).api;
    const result = await api.inbox.list({ includeIgnored: true });
    return result.items;
  });
}

async function listTasks(page: Page): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(async () => {
    const api = (globalThis as unknown as { api: ApiSurface }).api;
    const result = await api.tasks.list();
    return result.tasks;
  });
}

function collectTreeBytes(root: string): Buffer {
  const chunks: Buffer[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else chunks.push(readFileSync(full));
    }
  };
  walk(root);
  return Buffer.concat(chunks);
}

test.describe('M8 禅道 v1 只读数据源', () => {
  let app: ElectronApplication | undefined;
  let dataDir = '';
  let mockServer: { url: string; close: () => Promise<void> } | undefined;

  test.afterEach(async () => {
    await app?.close().catch(() => {});
    app = undefined;
    if (mockServer) {
      await mockServer.close();
      mockServer = undefined;
    }
    if (dataDir) {
      cleanupDataDir(dataDir);
      dataDir = '';
    }
  });

  async function openZentaoDrawer(page: Page): Promise<void> {
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '收件箱', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '收件箱', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '数据源管理', exact: true }).click();
    const drawer = page.getByTestId('source-drawer');
    await expect(drawer).toBeVisible();
    const card = drawer.getByTestId('source-config-zentao');
    await expect(card).toBeVisible();
    await card.getByText('配置', { exact: true }).click();
    await expect(card.getByLabel('禅道 禅道 API 地址')).toBeVisible();
  }

  async function readAudit(baseUrl: string): Promise<{ requests: AuditEntry[]; text: string }> {
    const response = await fetch(`${baseUrl}/__control/zentao-audit`);
    const text = await response.text();
    const body = JSON.parse(text) as { requests: AuditEntry[] };
    return { requests: body.requests, text };
  }

  function launchEnv(): Record<string, string> {
    return {
      COTASK_DISABLE_EXTERNAL_AGENTS_STARTUP: '1',
      COTASK_LOG_LEVEL: 'silent'
    };
  }

  test('默认账号密码登录：留空执行 ID 拉取我负责的任务、只读同步、转任务，审计仅 POST /tokens 与 GET tasks 且无明文凭据', async () => {
    const mod = (await import(
      pathToFileURL(path.resolve(projectRoot, 'tests/mock-services/src/index.js')).href
    )) as MockServicesModule;
    mockServer = await mod.startMockServices();
    const baseUrl = mockServer.url;
    dataDir = createIsolatedDataDir('cotask-e2e-m8-zentao-login');
    const launched = await launchElectron(dataDir, launchEnv());
    app = launched.app;
    const page = launched.page;
    await openZentaoDrawer(page);

    const card = page.getByTestId('source-config-zentao');
    const drawer = page.getByTestId('source-drawer');
    await expect(drawer.getByTestId('zentao-http-warning')).toHaveCount(0);
    await expect(card.getByLabel('禅道 认证方式')).toHaveValue('password');
    await expect(card.getByLabel('禅道 禅道账号')).toBeVisible();
    await expect(card.getByLabel('禅道 禅道密码')).toBeVisible();
    await expect(card.getByRole('checkbox', { name: /自动刷新 Token/ })).toBeChecked();
    await expect(card.getByLabel('禅道 API Token', { exact: true })).toHaveCount(0);
    await expect(card.getByTestId('source-field-mapping-zentao')).toHaveCount(0);

    await card.getByLabel('禅道 禅道 API 地址').fill(`${baseUrl}/zentao/api.php/v1`);
    await expect(drawer.getByTestId('zentao-http-warning')).toBeVisible();
    await expect(drawer.getByTestId('zentao-http-warning')).toContainText('仅内网 HTTP 明文传输，请确认网络可信；不会跳过 TLS 校验。');
    await expect(card.getByLabel(/禅道 执行 ID/)).toHaveValue('');
    await card.getByLabel('禅道 每页数量（默认 20）').fill('20');
    await card.getByLabel('禅道 允许本机回环地址').check();
    await card.getByLabel('禅道 允许 RFC1918 内网地址').check();
    await card.getByLabel('禅道 禅道账号').fill(MOCK_ACCOUNT);
    await card.getByLabel('禅道 禅道密码').fill(MOCK_PASSWORD);
    await expect(card.getByLabel('禅道 禅道密码')).toHaveAttribute('type', 'password');
    expect(await drawer.innerText()).not.toContain(MOCK_PASSWORD);

    await card.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(page.locator('.toast').filter({ hasText: '数据源配置已保存' }).last()).toBeVisible();
    await expect(card).toContainText(`禅道 API 地址：${baseUrl}/zentao/api.php/v1`);
    await expect(card).toContainText('认证方式：账号密码登录（默认）');
    await expect(card).toContainText(`禅道账号：${MOCK_ACCOUNT}`);
    await expect(card).toContainText('禅道密码：已保存到系统安全存储（safeStorage）');
    await expect(card).toContainText('自动刷新 Token：开启');
    await expect(card).toContainText('API Token（自动获取）：登录后自动保存');
    await expect(card).toContainText('执行 ID：未填写（默认拉取我负责的任务）');
    await expect(card).toContainText('传输安全：仅内网 HTTP 明文传输，请确认网络可信');
    await expect(card).toContainText('出网策略：允许本机回环与RFC1918 私网地址（仅本地联调/受信任内网）');
    await expect(card.getByLabel('禅道 禅道密码')).toHaveValue('');
    const drawerText = await drawer.innerText();
    expect(drawerText).not.toContain(MOCK_PASSWORD);
    expect(drawerText).not.toContain(MOCK_TOKEN);
    expect((await readAudit(baseUrl)).requests).toEqual([]);

    await card.getByRole('button', { name: '测试连接', exact: true }).click();
    await expect(page.locator('.toast').filter({ hasText: '「禅道」连接正常（插件宿主应答）' }).last()).toBeVisible({
      timeout: 15_000
    });
    let audit = await readAudit(baseUrl);
    expect(audit.requests).toEqual([
      { method: 'POST', path: TOKENS_PATH },
      { method: 'GET', path: MY_TASKS_PATH }
    ]);
    expect(audit.text).not.toContain(MOCK_PASSWORD);
    expect(audit.text).not.toContain(MOCK_TOKEN);
    expect(audit.text).not.toContain(MOCK_ACCOUNT);

    await card.getByRole('button', { name: '立即同步', exact: true }).click();
    await expect(
      page.locator('.toast').filter({ hasText: '「禅道」同步完成：获取 3 条，新增 3 条，去重 0 条' }).last()
    ).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText('API Token（自动获取）：已保存到系统安全存储（safeStorage）');
    await expect(page.locator('.toast').filter({ hasText: '「禅道」同步完成' }).last()).toBeHidden({ timeout: 8_000 });
    const synced = await listInboxItems(page);
    expect(synced).toHaveLength(3);
    expect(synced.map((item) => item['externalId']).sort()).toEqual(
      [101, 102, 107].map((id) => `zentao:task:${id}`).sort()
    );
    const first = synced.find((item) => item['externalId'] === 'zentao:task:101');
    expect(first).toMatchObject({
      sourceId: 'zentao',
      title: '整理本周评审待办',
      type: 'task',
      externalStatus: 'open'
    });
    expect(first?.['assignees']).toEqual(['张三']);

    await card.getByRole('button', { name: '立即同步', exact: true }).click();
    await expect(
      page.locator('.toast').filter({ hasText: '「禅道」同步完成：获取 0 条，新增 0 条，去重 0 条' }).last()
    ).toBeVisible({ timeout: 15_000 });
    expect(await listInboxItems(page)).toHaveLength(3);

    audit = await readAudit(baseUrl);
    expect(audit.requests.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      `POST ${TOKENS_PATH}`,
      `GET ${MY_TASKS_PATH}`,
      `GET ${MY_TASKS_PATH}`,
      `GET ${MY_TASKS_PATH}`
    ]);
    for (const entry of audit.requests) {
      expect(entry.method === 'GET' || (entry.method === 'POST' && entry.path === TOKENS_PATH)).toBe(true);
      expect([TOKENS_PATH, MY_TASKS_PATH]).toContain(entry.path);
    }
    expect(audit.text).not.toContain(MOCK_PASSWORD);
    expect(audit.text).not.toContain(MOCK_TOKEN);
    expect(audit.text).not.toContain(MOCK_ACCOUNT);

    await drawer.getByRole('button', { name: '关闭弹窗', exact: true }).click();
    await expect(drawer).toBeHidden();
    await expect(page.locator('.inbox-item')).toHaveCount(3);
    const item = page.locator('.inbox-item').filter({ hasText: '整理本周评审待办' });
    await expect(item).toBeVisible();
    await expect(item.locator('.source-tag')).toContainText('禅道');
    await expect(item.locator('.inbox-item__title')).toHaveText('整理本周评审待办');
    await expect(
      item.locator('.inbox-item__body, .inbox-item__untrusted, .prio-mark, .inbox-item__status')
    ).toHaveCount(0);
    await item.getByRole('button', { name: '转为任务', exact: true }).click();
    const convertDialog = page.getByTestId('convert-dialog');
    await expect(convertDialog).toBeVisible();
    await expect(convertDialog.getByLabel('转任务标题')).toHaveValue('整理本周评审待办');
    await convertDialog.getByRole('button', { name: '转为任务', exact: true }).click();
    await expect(convertDialog).toBeHidden();
    await expect(item).toHaveAttribute('data-status', 'converted');
    await expect(
      page.locator('.toast').filter({ hasText: '已转为任务并保留来源关联：禅道 #zentao:task:101' }).last()
    ).toBeVisible();
    const tasks = await listTasks(page);
    const converted = tasks.find((task) => task['title'] === '整理本周评审待办');
    expect(converted?.['sourceRef']).toMatchObject({
      kind: 'inbox',
      sourceId: 'zentao',
      pluginId: 'zentao',
      externalId: 'zentao:task:101'
    });

    const finalAudit = await readAudit(baseUrl);
    expect(finalAudit.requests.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      `POST ${TOKENS_PATH}`,
      `GET ${MY_TASKS_PATH}`,
      `GET ${MY_TASKS_PATH}`,
      `GET ${MY_TASKS_PATH}`
    ]);

    await app?.close();
    app = undefined;
    const bytes = collectTreeBytes(dataDir);
    expect(bytes.includes(Buffer.from(MOCK_PASSWORD))).toBe(false);
    expect(bytes.includes(Buffer.from(MOCK_TOKEN))).toBe(false);
  });

  test('支持切换 API Token 认证并填写执行 ID，不触发登录接口，出网策略默认仅回环', async () => {
    const mod = (await import(
      pathToFileURL(path.resolve(projectRoot, 'tests/mock-services/src/index.js')).href
    )) as MockServicesModule;
    mockServer = await mod.startMockServices();
    const baseUrl = mockServer.url;
    dataDir = createIsolatedDataDir('cotask-e2e-m8-zentao-token');
    const launched = await launchElectron(dataDir, launchEnv());
    app = launched.app;
    const page = launched.page;
    await openZentaoDrawer(page);

    const card = page.getByTestId('source-config-zentao');
    const drawer = page.getByTestId('source-drawer');
    await expect(card.getByLabel('禅道 认证方式')).toHaveValue('password');
    await expect(card.getByLabel('禅道 API Token', { exact: true })).toHaveCount(0);
    await card.getByLabel('禅道 认证方式').selectOption('token');
    await expect(card.getByLabel('禅道 禅道账号')).toHaveCount(0);
    await expect(card.getByLabel('禅道 禅道密码')).toHaveCount(0);
    await expect(card.getByRole('checkbox', { name: /自动刷新 Token/ })).toHaveCount(0);
    await expect(card.getByLabel('禅道 API Token', { exact: true })).toBeVisible();

    await card.getByLabel('禅道 禅道 API 地址').fill(`${baseUrl}/zentao/api.php/v1`);
    await expect(drawer.getByTestId('zentao-http-warning')).toBeVisible();
    await card.getByLabel(/禅道 执行 ID/).fill('1');
    await card.getByLabel('禅道 API Token', { exact: true }).fill(MOCK_TOKEN);
    await card.getByLabel('禅道 允许本机回环地址').check();
    await expect(card.getByLabel('禅道 允许 RFC1918 内网地址')).not.toBeChecked();
    await card.getByRole('button', { name: '保存配置', exact: true }).click();
    await expect(page.locator('.toast').filter({ hasText: '数据源配置已保存' }).last()).toBeVisible();
    await expect(card).toContainText('认证方式：API Token');
    await expect(card).toContainText('API Token：已保存到系统安全存储（safeStorage）');
    await expect(card).toContainText('执行 ID：1');
    await expect(card).not.toContainText('禅道账号：');
    await expect(card).not.toContainText('自动刷新 Token：');
    await expect(card).toContainText('出网策略：允许本机回环地址（仅本地联调/受信任内网）');
    await expect(card.getByLabel('禅道 API Token', { exact: true })).toHaveValue('');
    expect(await drawer.innerText()).not.toContain(MOCK_TOKEN);

    await card.getByRole('button', { name: '测试连接', exact: true }).click();
    await expect(page.locator('.toast').filter({ hasText: '「禅道」连接正常（插件宿主应答）' }).last()).toBeVisible({
      timeout: 15_000
    });
    let audit = await readAudit(baseUrl);
    expect(audit.requests).toEqual([{ method: 'GET', path: EXECUTION_TASKS_PATH }]);
    expect(audit.text).not.toContain(MOCK_TOKEN);

    await card.getByRole('button', { name: '立即同步', exact: true }).click();
    await expect(
      page.locator('.toast').filter({ hasText: '「禅道」同步完成：获取 5 条，新增 5 条，去重 0 条' }).last()
    ).toBeVisible({ timeout: 15_000 });
    audit = await readAudit(baseUrl);
    expect(audit.requests).toEqual([
      { method: 'GET', path: EXECUTION_TASKS_PATH },
      { method: 'GET', path: EXECUTION_TASKS_PATH }
    ]);
    expect((await listInboxItems(page)).length).toBe(5);
  });
});
