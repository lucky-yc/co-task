import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import {
  createQoderFixture,
  readInvocations,
  releaseQoderLogin,
  setQoderLoginMode,
  type QoderFixture
} from './support/qoder-fixture';
import {
  createDoubaoFixture,
  createWorkBuddyFixture,
  credentialsSentinelSetup,
  readMultiAgentInvocations,
  setDoubaoLoggedIn,
  setWorkBuddyAuthConfig
} from './support/multi-agent-fixture';

function controlledPath(fixturePrefix: string | null): string {
  const root = process.env['SystemRoot'] ?? process.env['WINDIR'] ?? 'C:\\Windows';
  const parts = [fixturePrefix, path.join(root, 'System32'), root].filter(
    (entry): entry is string => entry !== null && entry !== ''
  );
  return parts.join(path.delimiter);
}

function isolatedDirs(root: string): Record<string, string> {
  const home = path.join(root, 'home');
  const appData = path.join(root, 'appdata');
  const localAppData = path.join(root, 'localappdata');
  const config = path.join(root, 'qoder-config');
  for (const dir of [home, appData, localAppData, config]) {
    mkdirSync(dir, { recursive: true });
  }
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    QODERCN_CONFIG_DIR: config
  };
}

function baseEnv(root: string, fixturePrefix: string | null, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...isolatedDirs(root),
    PATH: controlledPath(fixturePrefix),
    QODERCN_CLI_BIN: '',
    CODEBUDDY_CLI_BIN: '',
    DOUBAO_CLI_BIN: '',
    CODEBUDDY_AUTH_FILE_PATH: '',
    CODEBUDDY_INTERNET_ENVIRONMENT: '',
    CODEBUDDY_INTERNET_ENVIROMENT: '',
    CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: '',
    CODEBUDDY_ACP_SERVER_BIN: '',
    CODEBUDDY_IS_SANDBOX: '',
    ACC_PRODUCT_CONFIG_V3: '',
    MOCK_ACP_AUTH: '',
    MOCK_ACP_AUTH_INITIAL: '',
    MOCK_ACP_AUTH_STATE_FILE: '',
    MOCK_ACP_AUTH_MODE: '',
    MOCK_ACP_AUTH_URL: '',
    COTASK_DISABLE_EXTERNAL_AGENTS_STARTUP: '1',
    COTASK_LOG_LEVEL: 'silent',
    ...extra
  };
}

async function openExternalSettings(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
  const settingsNav = page.getByRole('navigation', { name: '设置导航' });
  await expect(settingsNav.locator('.settings-group__label')).toHaveText(['界面', '智能体', '工作区']);
  await page.getByTestId('settings-nav-external').click();
  await expect(page.getByTestId('settings-nav-external')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('settings-panel-external')).toBeVisible();
  await expect(page.getByTestId('external-agents-panel')).toBeVisible();
  const card = page.getByTestId('external-agent-card-qoder-cn');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('external-agent-settings-qoder-cn')).toBeEnabled();
}

async function openAgentDetails(card: Locator): Promise<void> {
  const details = card.locator('[data-testid^="external-agent-details-"]');
  await expect(details).not.toHaveAttribute('open', '');
  await details.locator('summary').first().click();
  await expect(details).toHaveAttribute('open', '');
}

interface UpdateServer {
  url: string;
  requests: string[];
  close: () => Promise<void>;
}

async function startUpdateServer(): Promise<UpdateServer> {
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    requests.push(`${req.method ?? ''} ${req.url ?? ''}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ version: '9.9.9' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/latest`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  };
}

test.describe('M8 外部智能体（Qoder CN / WorkBuddy / Doubao）检测与 ACP 验证', () => {
  let app: ElectronApplication | undefined;
  let dataDir = '';
  let fixtureRoot = '';
  let updateServer: UpdateServer | undefined;

  test.afterEach(async () => {
    await app?.close().catch(() => {});
    app = undefined;
    if (updateServer) {
      await updateServer.close();
      updateServer = undefined;
    }
    if (dataDir) {
      cleanupDataDir(dataDir);
      dataDir = '';
    }
    if (fixtureRoot) {
      rmSync(fixtureRoot, { recursive: true, force: true });
      fixtureRoot = '';
    }
  });

  test('设置页框架与静态可安装目录：目录不含已接入的 WorkBuddy 与 Doubao', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-none-'));
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-none-data');
    const launched = await launchElectron(dataDir, baseEnv(fixtureRoot, null));
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const panel = page.getByTestId('settings-panel-external');
    await expect(panel.getByRole('heading', { level: 2, name: '外部智能体', exact: true })).toBeVisible();
    await expect(panel.locator('.settings-view__desc')).toHaveCount(0);
    await expect(
      panel.getByRole('heading', { level: 3, name: '这台电脑上的外部智能体', exact: true })
    ).toBeVisible();
    await expect(page.getByRole('group', { name: '配置类型' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '安装', exact: true })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: '代理', exact: true })).toHaveCount(0);

    const redetect = page.getByTestId('external-agents-redetect');
    await expect(redetect).toHaveText('重新检测');
    await expect(redetect).toBeEnabled({ timeout: 15_000 });

    const catalog = page.getByTestId('external-catalog');
    await expect(catalog).toHaveAttribute('open', '');
    await expect(page.getByTestId('external-catalog-count')).toHaveText('6');
    await expect(catalog).toContainText('目录为静态展示，检测与安装接入将在后续版本提供');
    await expect(catalog).toContainText('当前 Qoder CN、WorkBuddy、Doubao 支持检测与运行');
    await expect(page.getByTestId('external-catalog-card-workbuddy')).toHaveCount(0);
    await expect(page.getByTestId('external-catalog-card-doubao')).toHaveCount(0);

    const codex = page.getByTestId('external-catalog-card-codex');
    await expect(codex).toContainText('Codex');
    await expect(codex).toContainText('待接入');
    await expect(codex).toContainText('npm install -g @openai/codex');
    await expect(codex.getByRole('button', { name: '复制 Codex 安装命令', exact: true })).toBeVisible();

    const cursor = page.getByTestId('external-catalog-card-cursor');
    await expect(cursor).toContainText('cursor.com/docs/cli/installation');
    const opencode = page.getByTestId('external-catalog-card-opencode');
    await expect(opencode).toContainText('npm install -g @opencode/cli');
    const pi = page.getByTestId('external-catalog-card-pi');
    await expect(pi).toContainText('npm install -g @earendil-works/pi-coding-agent');
    const deepseek = page.getByTestId('external-catalog-card-deepseek-harness');
    await expect(deepseek).toContainText('DeepSeek Harness');
    await expect(deepseek).toContainText('待后续版本支持检测与启动');
    const antigravity = page.getByTestId('external-catalog-card-antigravity');
    await expect(antigravity).toContainText('Antigravity');
    await expect(antigravity).toContainText('待后续版本支持检测与启动');
  });

  test('未安装：展示安装指引且禁用验证与更新，不自动安装', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-none-'));
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-none-data');
    const launched = await launchElectron(dataDir, baseEnv(fixtureRoot, null));
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('未安装', { timeout: 15_000 });
    await expect(page.getByTestId('external-installed-count')).toHaveText('0');
    await expect(card).toContainText('CLI 路径：未检测到 CLI');
    const panel = page.getByTestId('external-agents-panel');
    await expect(panel).toContainText(
      '仅检测与提示更新，不会自动安装或升级 CLI；检测与退出登录均不读取凭据内容，退出登录按提供方清除本机凭据或调用 CLI 退出后重新检测。'
    );
    await expect(card.getByRole('button', { name: '检查更新', exact: true })).toBeDisabled();
    await expect(card.getByRole('button', { name: '验证 ACP', exact: true })).toBeDisabled();
    const details = page.getByTestId('external-agent-details-qoder-cn');
    await expect(details).toHaveAttribute('open', '');
    await expect(details).toContainText('未检测到 CLI');
    const install = page.getByTestId('external-agent-install-qoder-cn');
    await expect(install).toHaveAttribute('open', '');
    await expect(install).toContainText('irm https://static.qoder.com.cn/qoder-cli-cn/install.ps1 | iex');
    await expect(install).toContainText('npm install -g @qodercn-ai/qoderclicn');
    await expect(install).toContainText('未检测到 Qoder CN CLI。可手动安装后点击「重新检测」，CoTask 不会自动安装或升级。');
    await expect(page.getByTestId('external-agents-redetect')).toBeEnabled({ timeout: 15_000 });

    const workbuddyCard = page.getByTestId('external-agent-card-workbuddy');
    await expect(workbuddyCard.getByTestId('external-status-workbuddy')).toHaveText('未安装', {
      timeout: 15_000
    });
    await expect(workbuddyCard).toContainText('CLI 路径：未检测到 CLI');
    await expect(workbuddyCard).toContainText('未检测到 WorkBuddy CLI');
    await expect(workbuddyCard).toContainText('npm install -g @tencent-ai/codebuddy-code');
    await expect(workbuddyCard).not.toContainText('codebuddy.ai');
    await expect(
      workbuddyCard.getByRole('link', { name: /安装文档/ })
    ).toHaveAttribute('href', 'https://cnb.cool/codebuddy/codebuddy-code');
    await expect(workbuddyCard).toContainText('codebuddy update');

    const doubaoCard = page.getByTestId('external-agent-card-doubao');
    await expect(doubaoCard.getByTestId('external-status-doubao')).toHaveText('未安装', {
      timeout: 15_000
    });
    await expect(doubaoCard).toContainText('CLI 路径：未检测到 CLI');
    await expect(doubaoCard).toContainText('未检测到 Doubao CLI');
    await expect(doubaoCard).toContainText(
      'npm install -g @bytedance/doubao-cli --foreground-scripts'
    );
    await expect(doubaoCard).toContainText('doubao update');
    await expect(
      doubaoCard.getByRole('link', { name: /安装文档/ })
    ).toHaveAttribute('href', 'https://www.npmjs.com/package/@bytedance/doubao-cli');
  });

  test('启动器不受支持：拒绝包外脚本并可恢复自动检测', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-bad-'));
    const fixture = createQoderFixture(fixtureRoot);
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-bad-data');
    const launched = await launchElectron(dataDir, baseEnv(fixtureRoot, null));
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('未安装', { timeout: 15_000 });
    await card.getByLabel('Qoder CN 手动 CLI 路径').fill(fixture.registryShimPath);
    await card.getByRole('button', { name: '保存路径', exact: true }).click();
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('启动器不受支持', {
      timeout: 15_000
    });
    await expect(card.getByTestId('external-agent-error-qoder-cn')).toContainText(
      '脚本不属于 @qodercn-ai/qoderclicn 包，已拒绝使用'
    );
    await expect(card).toContainText('脚本不属于 @qodercn-ai/qoderclicn 包，已拒绝使用');
    await expect(card.getByRole('button', { name: '检查更新', exact: true })).toBeDisabled();
    await expect(card.getByRole('button', { name: '验证 ACP', exact: true })).toBeDisabled();
    await card.getByRole('button', { name: '恢复自动检测', exact: true }).click();
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('未安装', { timeout: 15_000 });
    await expect(card.getByRole('button', { name: '恢复自动检测', exact: true })).toBeDisabled();
    expect(readInvocations(fixture)).toEqual([]);
  });

  test('未登录：折叠状态提示 qodercn login 且不回显账号信息', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-login-'));
    const fixture = createQoderFixture(fixtureRoot, { loggedIn: false });
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-login-data');
    const launched = await launchElectron(
      dataDir,
      baseEnv(fixtureRoot, null, { QODERCN_CLI_BIN: fixture.entryPath })
    );
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('需要登录', {
      timeout: 15_000
    });
    await expect(page.getByTestId('external-installed-count')).toHaveText('1');
    await expect(card).toContainText('登录状态：未登录');
    await expect(card.getByTestId('external-agent-login-qoder-cn')).toContainText('登录');
    await expect(card).toContainText('1.2.6');
    await expect(card).not.toContainText('fixture-account');
    await expect(card).not.toContainText('fixture@example.test');
    await openAgentDetails(card);
    await expect(card).toContainText('登录状态：未登录，请在终端运行 qodercn login');
    await expect(card).toContainText('在终端执行 qodercn login');
    await expect(card.getByRole('button', { name: '验证 ACP', exact: true })).toBeEnabled();
    const invocations = readInvocations(fixture);
    expect(invocations.map((entry) => entry.args)).toEqual(
      expect.arrayContaining([['--version'], ['status', '-o', 'json']])
    );
  });

  test('已安装未登录：检测登录状态并支持退出登录且仅删除凭据文件', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-auth-'));
    const fixture = createQoderFixture(fixtureRoot, { loggedIn: false });
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-auth-data');
    const launched = await launchElectron(
      dataDir,
      baseEnv(fixtureRoot, null, { QODERCN_CLI_BIN: fixture.entryPath })
    );
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('需要登录', {
      timeout: 15_000
    });
    const auth = card.getByTestId('external-agent-auth-qoder-cn');
    await expect(auth).toBeVisible();
    await expect(auth).toContainText('登录状态：未登录');
    const checkLogin = card.getByTestId('external-agent-check-login-qoder-cn');
    await expect(checkLogin).toHaveText('检测登录状态');
    await expect(checkLogin).toBeEnabled();
    await expect(card.getByTestId('external-agent-login-qoder-cn')).toBeEnabled();
    await expect(card.getByTestId('external-agent-logout-qoder-cn')).toHaveCount(0);
    await expect(card).not.toContainText('fixture-account');
    await expect(card).not.toContainText('fixture@example.test');

    // 登录状态探测只调用 status，不重新执行版本探测
    const beforeCheck = readInvocations(fixture).length;
    await checkLogin.click();
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('需要登录', {
      timeout: 15_000
    });
    await expect
      .poll(() => readInvocations(fixture).length, { timeout: 15_000 })
      .toBeGreaterThan(beforeCheck);
    const afterCheck = readInvocations(fixture).slice(beforeCheck).map((entry) => entry.args);
    expect(afterCheck).toEqual([['status', '-o', 'json']]);

    // 模拟用户在终端或其他方式完成登录后，点击「检测登录状态」刷新为已就绪
    writeFileSync(fixture.userFile, 'fixture-secret-user', 'utf8');
    writeFileSync(path.join(fixture.authDir, 'user.daily'), 'secret-daily', 'utf8');
    writeFileSync(path.join(fixture.authDir, 'user.test'), 'secret-test', 'utf8');
    writeFileSync(path.join(fixture.configDir, 'qoder_oauth_creds.json'), 'secret-oauth', 'utf8');
    writeFileSync(path.join(fixture.authDir, 'machine_id'), 'machine-123', 'utf8');
    writeFileSync(path.join(fixture.authDir, '.credential-transaction-abc'), 'tx', 'utf8');
    writeFileSync(path.join(fixture.configDir, 'settings.json'), '{"theme":"dark"}', 'utf8');
    await checkLogin.click();
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('已就绪', {
      timeout: 15_000
    });
    await expect(card).not.toContainText('fixture-account');
    await expect(card).not.toContainText('fixture@example.test');

    const toggle = card.getByTestId('external-agent-toggle-qoder-cn');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(card.getByTestId('external-agent-auth-qoder-cn')).toContainText(
      '登录状态：已登录（不展示账号信息）'
    );
    await expect(card.getByTestId('external-agent-logout-qoder-cn')).toBeVisible();
    await expect(card.getByTestId('external-agent-login-qoder-cn')).toHaveCount(0);

    await card.getByTestId('external-agent-logout-qoder-cn').click();
    const dialog = page.getByTestId('external-logout-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '退出 Qoder CN 登录', exact: true })).toBeVisible();
    await expect(dialog).toContainText('将删除本机登录凭据文件并重新检测登录状态');
    await expect(dialog).toContainText('只删除文件，不读取凭据内容');
    await expect(dialog).toContainText('如果 CLI 通过环境变量提供凭据，退出后可能仍显示已登录');
    await dialog.getByTestId('external-logout-cancel').click();
    await expect(dialog).toBeHidden();
    expect(existsSync(fixture.userFile)).toBe(true);

    await card.getByTestId('external-agent-logout-qoder-cn').click();
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('external-logout-confirm').click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('需要登录', {
      timeout: 15_000
    });
    await expect(card.getByTestId('external-agent-auth-qoder-cn')).toContainText('登录状态：未登录');
    await expect(card.getByTestId('external-agent-login-qoder-cn')).toBeVisible();
    await expect(card.getByTestId('external-agent-logout-qoder-cn')).toHaveCount(0);
    await expect(card).not.toContainText('fixture-account');
    await expect(card).not.toContainText('fixture@example.test');

    expect(existsSync(fixture.userFile)).toBe(false);
    expect(existsSync(path.join(fixture.authDir, 'user.daily'))).toBe(false);
    expect(existsSync(path.join(fixture.authDir, 'user.test'))).toBe(false);
    expect(existsSync(path.join(fixture.configDir, 'qoder_oauth_creds.json'))).toBe(false);
    expect(readFileSync(path.join(fixture.authDir, 'machine_id'), 'utf8')).toBe('machine-123');
    expect(readFileSync(path.join(fixture.authDir, '.credential-transaction-abc'), 'utf8')).toBe('tx');
    expect(readFileSync(path.join(fixture.configDir, 'settings.json'), 'utf8')).toBe(
      '{"theme":"dark"}'
    );
  });

  test('未登录：登录面板显示链接、可取消并在完成后更新为已就绪', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-loginflow-'));
    const fixture = createQoderFixture(fixtureRoot, { loggedIn: false });
    setQoderLoginMode(fixture, 'hang');
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-loginflow-data');
    const launched = await launchElectron(
      dataDir,
      baseEnv(fixtureRoot, null, { QODERCN_CLI_BIN: fixture.entryPath })
    );
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('需要登录', {
      timeout: 15_000
    });
    await card.getByTestId('external-agent-login-qoder-cn').click();
    const panel = card.getByTestId('external-agent-login-panel-qoder-cn');
    await expect(panel).toBeVisible({ timeout: 15_000 });
    const url = card.getByTestId('external-agent-login-url-qoder-cn');
    await expect(url).toHaveText('https://qoder.com.cn/device/selectAccounts?code=cotask-e2e-login', {
      timeout: 15_000
    });
    await expect(panel).toContainText('请在浏览器中打开登录链接完成登录，完成后会自动检测登录状态。');
    await expect(panel).toContainText('请在浏览器中完成登录');
    await expect(panel).toContainText('不会读取或展示账号信息');
    await expect(panel.getByRole('button', { name: '复制链接', exact: true })).toBeVisible();
    await expect(card.getByTestId('external-agent-open-login-qoder-cn')).toBeVisible();
    await expect(card.getByTestId('external-agent-cancel-login-qoder-cn')).toBeVisible();
    await expect(card).not.toContainText('fixture-account');
    await expect(card).not.toContainText('fixture@example.test');
    expect(existsSync(fixture.loginPidPath)).toBe(true);
    const hangPid = Number.parseInt(readFileSync(fixture.loginPidPath, 'utf8'), 10);
    expect(hangPid).toBeGreaterThan(0);

    await card.getByTestId('external-agent-cancel-login-qoder-cn').click();
    await expect(panel).toContainText('已取消登录。', { timeout: 15_000 });
    await expect(card.getByTestId('external-agent-cancel-login-qoder-cn')).toHaveCount(0);
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('需要登录');
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    await expect.poll(() => alive(hangPid), { timeout: 5000 }).toBe(false);

    setQoderLoginMode(fixture, 'wait');
    await card.getByTestId('external-agent-login-qoder-cn').click();
    await expect(url).toHaveText('https://qoder.com.cn/device/selectAccounts?code=cotask-e2e-login', {
      timeout: 15_000
    });
    releaseQoderLogin(fixture);
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('已就绪', {
      timeout: 15_000
    });
    expect(existsSync(fixture.userFile)).toBe(true);

    const toggle = card.getByTestId('external-agent-toggle-qoder-cn');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(card.getByTestId('external-agent-login-panel-qoder-cn')).toContainText(
      '登录成功，已更新登录状态。'
    );
    await expect(card.getByTestId('external-agent-auth-qoder-cn')).toContainText(
      '登录状态：已登录（不展示账号信息）'
    );
    await expect(card.getByTestId('external-agent-logout-qoder-cn')).toBeVisible();
    await expect(card).not.toContainText('fixture-account');
    await expect(card).not.toContainText('fixture@example.test');

    const loginInvocations = readInvocations(fixture).filter((entry) => entry.args.includes('login'));
    expect(loginInvocations.length).toBeGreaterThanOrEqual(2);
    const allArgs = readInvocations(fixture).flatMap((entry) => entry.args);
    for (const forbidden of ['--yolo', '--dangerously-skip-permissions', 'update', 'install']) {
      expect(allArgs).not.toContain(forbidden);
    }
    expect(JSON.stringify(readInvocations(fixture))).not.toContain('fixture@example.test');
  });

  test('已就绪：折叠/展开、详情、更新提示、重新检测、启用开关、验证 ACP 与路径覆盖', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-ready-'));
    const fixture: QoderFixture = createQoderFixture(fixtureRoot);
    updateServer = await startUpdateServer();
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-ready-data');
    const launched = await launchElectron(
      dataDir,
      baseEnv(fixtureRoot, fixture.prefix, {
        COTASK_E2E: '1',
        COTASK_QODERCN_UPDATE_URL: updateServer.url
      })
    );
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('已就绪', {
      timeout: 15_000
    });
    await expect(page.getByTestId('external-installed-count')).toHaveText('1');
    await expect(card).toContainText('1.2.6');

    // 已就绪条目默认折叠，展开后展示环境状态与「详情」折叠项
    const toggle = card.getByTestId('external-agent-toggle-qoder-cn');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(card.locator('#external-agent-body-qoder-cn')).toHaveCount(0);
    await expect(card.getByTestId('external-agent-details-qoder-cn')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(card.locator('.settings-external-env')).toHaveCount(0);
    await expect(card.locator('#external-agent-body-qoder-cn')).toBeVisible();

    await openAgentDetails(card);
    await expect(card).toContainText('npm 全局');
    await expect(card).toContainText(`CLI 路径：${fixture.shimPath}`);
    await expect(card.getByText(/^启动命令：/)).toBeVisible();
    await expect(card.getByText(/--acp/)).toBeVisible();
    await expect(card).toContainText('登录状态：已登录（不展示账号信息）');
    await expect(card).not.toContainText('fixture-account');
    await expect(card).not.toContainText('fixture@example.test');
    await expect(card).toContainText('更新状态：尚未检查更新');
    await expect(card).toContainText('尚未验证 ACP');

    await card.getByRole('button', { name: '检查更新', exact: true }).click();
    await expect(card).toContainText('更新状态：发现新版本 9.9.9', { timeout: 15_000 });
    await expect(card).toContainText('发现新版本 9.9.9，可运行 qodercn update 手动升级');
    await expect(card).toContainText('手动升级命令：qodercn update（CoTask 不会自动执行）');
    expect(updateServer.requests).toEqual(['GET /latest']);

    await card.getByRole('button', { name: '验证 ACP', exact: true }).click();
    await expect(card).toContainText('ACP 握手成功 ·', { timeout: 20_000 });
    await expect(card.getByText(/ACP 握手失败/)).toHaveCount(0);

    const enableSwitch = card.getByRole('switch', { name: '启用 Qoder CN' });
    await expect(enableSwitch).toHaveAttribute('aria-checked', 'true');
    await enableSwitch.click();
    await expect(enableSwitch).toHaveAttribute('aria-checked', 'false');
    await enableSwitch.click();
    await expect(enableSwitch).toHaveAttribute('aria-checked', 'true');

    const pathInput = card.getByLabel('Qoder CN 手动 CLI 路径');
    await expect(card.getByRole('button', { name: '恢复自动检测', exact: true })).toBeDisabled();
    await pathInput.fill(fixture.entryPath);
    await card.getByRole('button', { name: '保存路径', exact: true }).click();
    await expect(card.getByText('手动指定', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText(`CLI 路径：${fixture.entryPath}`);
    await expect(card.getByRole('button', { name: '恢复自动检测', exact: true })).toBeEnabled();
    await expect(card).toContainText('尚未验证 ACP');

    await card.getByRole('button', { name: '恢复自动检测', exact: true }).click();
    await expect(card.getByText('npm 全局', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText(`CLI 路径：${fixture.shimPath}`);
    await expect(card.getByRole('button', { name: '恢复自动检测', exact: true })).toBeDisabled();

    const beforeRedetect = readInvocations(fixture).length;
    const redetect = page.getByTestId('external-agents-redetect');
    await expect(redetect).toBeEnabled({ timeout: 15_000 });
    await redetect.click();
    await expect
      .poll(() => readInvocations(fixture).length, { timeout: 15_000 })
      .toBeGreaterThan(beforeRedetect);
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('已就绪');
    await expect(redetect).toBeEnabled({ timeout: 15_000 });

    const args = readInvocations(fixture).flatMap((entry) => entry.args);
    expect(args).toContain('--acp');
    for (const forbidden of ['update', 'install', '--yolo', '--dangerously-skip-permissions']) {
      expect(args).not.toContain(forbidden);
    }
    expect(JSON.stringify(readInvocations(fixture))).not.toContain('fixture-account');

    // 原「智能体」页不再保留外部智能体页签，只展示预置提示词智能体
    await page.getByTestId('settings-back').click();
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible();
    await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '智能体', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
    await expect(page.getByTestId('preset-agent-card-preset-weekly')).toBeVisible();
    await expect(page.getByRole('button', { name: '外部智能体', exact: true })).toHaveCount(0);
    await expect(page.getByRole('group', { name: '配置类型' })).toHaveCount(0);
  });

  test('WorkBuddy 登录与退出：国内环境变量覆盖、登录链接白名单、不回显账号且保留桌面凭据哨兵', async () => {
    test.setTimeout(120_000);
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-workbuddy-'));
    const fixture = createWorkBuddyFixture(fixtureRoot, { initialState: 'unauthenticated' });
    credentialsSentinelSetup(fixture);
    dataDir = createIsolatedDataDir('cotask-e2e-m8-workbuddy-data');
    const launched = await launchElectron(
      dataDir,
      baseEnv(fixtureRoot, null, {
        CODEBUDDY_CLI_BIN: fixture.entryPath,
        CODEBUDDY_INTERNET_ENVIRONMENT: 'public',
        CODEBUDDY_INTERNET_ENVIROMENT: 'public',
        CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: 'public',
        CODEBUDDY_ACP_SERVER_BIN: 'C:\\evil\\codebuddy-acp-server'
      })
    );
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const card = page.getByTestId('external-agent-card-workbuddy');
    await expect(card.getByTestId('external-status-workbuddy')).toHaveText('需要登录', {
      timeout: 15_000
    });
    await expect(page.getByTestId('external-installed-count')).toHaveText('1');
    await expect(card).toContainText('2.192.0');
    const auth = card.getByTestId('external-agent-auth-workbuddy');
    await expect(auth).toBeVisible();
    await expect(auth).toContainText('登录状态：未登录');
    const loginButton = card.getByTestId('external-agent-login-workbuddy');
    await expect(loginButton).toBeEnabled();
    await expect(loginButton).toHaveText('登录');
    await expect(card.getByTestId('external-agent-logout-workbuddy')).toHaveCount(0);
    await expect(card).not.toContainText('mock@example.test');
    await expect(card).not.toContainText('mock-account');

    // 非白名单 .ai 登录链接不会进入等待状态，也不会展示在界面中
    setWorkBuddyAuthConfig(fixture, {
      mode: 'hang',
      url: 'https://www.codebuddy.ai/mock-login?code=bad'
    });
    await loginButton.click();
    const loginPanel = card.getByTestId('external-agent-login-panel-workbuddy');
    await expect(loginPanel).toContainText('正在启动登录流程…', { timeout: 15_000 });
    await page.waitForTimeout(600);
    await expect(card.getByTestId('external-agent-login-url-workbuddy')).toHaveCount(0);
    await expect(card).not.toContainText('codebuddy.ai');
    await expect(card.getByTestId('external-agent-cancel-login-workbuddy')).toBeVisible();
    await card.getByTestId('external-agent-cancel-login-workbuddy').click();
    await expect(loginPanel).toContainText('已取消登录。', { timeout: 15_000 });
    await expect(card.getByTestId('external-agent-cancel-login-workbuddy')).toHaveCount(0);
    await expect(card.getByTestId('external-status-workbuddy')).toHaveText('需要登录');

    // 国内白名单链接进入等待状态，可取消
    setWorkBuddyAuthConfig(fixture, {
      mode: 'hang',
      url: 'https://www.codebuddy.cn/mock-login?code=cotask'
    });
    await loginButton.click();
    const url = card.getByTestId('external-agent-login-url-workbuddy');
    await expect(url).toHaveText('https://www.codebuddy.cn/mock-login?code=cotask', {
      timeout: 15_000
    });
    await expect(loginPanel).toContainText(
      '请在浏览器中打开登录链接完成登录，完成后会自动检测登录状态。'
    );
    await expect(loginPanel).toContainText('不会读取或展示账号信息');
    await expect(card).not.toContainText('mock@example.test');
    await expect(card).not.toContainText('mock-account');
    await card.getByTestId('external-agent-cancel-login-workbuddy').click();
    await expect(loginPanel).toContainText('已取消登录。', { timeout: 15_000 });

    // 立即完成登录后状态更新为已就绪
    setWorkBuddyAuthConfig(fixture, {
      mode: 'immediate',
      url: 'https://www.codebuddy.cn/mock-login?code=cotask'
    });
    await loginButton.click();
    await expect(card.getByTestId('external-status-workbuddy')).toHaveText('已就绪', {
      timeout: 15_000
    });
    expect(readFileSync(fixture.stateFile, 'utf8').trim()).toBe('authenticated');
    const toggle = card.getByTestId('external-agent-toggle-workbuddy');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(card.getByTestId('external-agent-login-panel-workbuddy')).toContainText(
      '登录成功，已更新登录状态。'
    );
    await expect(card.getByTestId('external-agent-auth-workbuddy')).toContainText(
      '登录状态：已登录（不展示账号信息）'
    );
    await expect(card.getByTestId('external-agent-logout-workbuddy')).toBeVisible();
    await expect(card.getByTestId('external-agent-login-workbuddy')).toHaveCount(0);
    await expect(card).not.toContainText('mock@example.test');
    await expect(card).not.toContainText('mock-account');

    // 退出登录走 WorkBuddy ACP 退出并保留桌面客户端哨兵文件
    await card.getByTestId('external-agent-logout-workbuddy').click();
    const dialog = page.getByTestId('external-logout-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '退出 WorkBuddy 登录', exact: true })).toBeVisible();
    await expect(dialog).toContainText('将通过 WorkBuddy CLI 退出登录');
    await expect(dialog).toContainText('必要时清除本机精确命名的登录凭据文件');
    await expect(dialog).toContainText('CoTask 不读取凭据内容或账号信息');
    await dialog.getByTestId('external-logout-confirm').click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(card.getByTestId('external-status-workbuddy')).toHaveText('需要登录', {
      timeout: 15_000
    });
    await expect(card.getByTestId('external-agent-auth-workbuddy')).toContainText('登录状态：未登录');
    await expect(card.getByTestId('external-agent-login-workbuddy')).toBeEnabled();
    await expect(card.getByTestId('external-agent-logout-workbuddy')).toHaveCount(0);
    expect(readFileSync(fixture.stateFile, 'utf8').trim()).toBe('unauthenticated');
    expect(existsSync(fixture.sentinelFile)).toBe(true);
    expect(readFileSync(fixture.sentinelFile, 'utf8')).toBe('sentinel-workbuddy-desktop');
    expect(existsSync(fixture.siblingFile)).toBe(true);
    await expect(card).not.toContainText('mock@example.test');
    await expect(card).not.toContainText('mock-account');

    const invocations = readMultiAgentInvocations(fixture.logPath);
    expect(invocations.some((entry) => entry.kind === 'entry' && entry.args.includes('--version'))).toBe(true);
    expect(invocations.some((entry) => entry.kind === 'entry' && entry.args.includes('--acp'))).toBe(true);
    expect(
      invocations.some(
        (entry) =>
          entry.kind === 'harness' && entry.args.join(' ') === '--acp-version v1'
      )
    ).toBe(true);
    for (const invocation of invocations) {
      expect(invocation.env['CODEBUDDY_INTERNET_ENVIRONMENT']).toBe('internal');
      expect(invocation.env['CODEBUDDY_INTERNET_ENVIROMENT']).toBe('internal');
      expect(invocation.env['CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT']).toBe('internal');
      expect(invocation.env['CODEBUDDY_ACP_SERVER_BIN']).toBe('');
      expect(invocation.env['CODEBUDDY_IS_SANDBOX']).toBe('');
      expect(JSON.parse(invocation.env['ACC_PRODUCT_CONFIG_V3'] ?? '{}')).toEqual({
        endpoint: 'https://www.workbuddy.cn'
      });
      expect(invocation.env['ELECTRON_RUN_AS_NODE']).toBe('1');
      for (const forbidden of [
        '--yolo',
        '--dangerously-skip-permissions',
        '--permission-mode',
        '--dangerously-bypass-approvals-and-sandbox',
        '-y',
        'update',
        'install',
        'login',
        '--service-stop'
      ]) {
        expect(invocation.args).not.toContain(forbidden);
      }
    }
    const serialized = JSON.stringify(invocations);
    expect(serialized).not.toContain('mock@example.test');
    expect(serialized).not.toContain('mock-account');
  });

  test('WorkBuddy 凭据文件回退：退出登录仅删除精确命名的凭据文件并保留其他文件', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-workbuddy-files-'));
    const fixture = createWorkBuddyFixture(fixtureRoot, {
      includeHarness: false,
      initialState: 'authenticated'
    });
    credentialsSentinelSetup(fixture);
    writeFileSync(fixture.authFile, 'fixture-secret-auth', 'utf8');
    writeFileSync(`${fixture.authFile}.logout-origin.json`, '{"origin":"fixture"}', 'utf8');
    dataDir = createIsolatedDataDir('cotask-e2e-m8-workbuddy-files-data');
    const launched = await launchElectron(
      dataDir,
      baseEnv(fixtureRoot, null, { CODEBUDDY_CLI_BIN: fixture.entryPath })
    );
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const card = page.getByTestId('external-agent-card-workbuddy');
    await expect(card.getByTestId('external-status-workbuddy')).toHaveText('已就绪', {
      timeout: 15_000
    });
    await expect(card).toContainText('2.192.0');
    await expect(card).not.toContainText('fixture-secret-auth');
    const toggle = card.getByTestId('external-agent-toggle-workbuddy');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(card.getByTestId('external-agent-auth-workbuddy')).toContainText(
      '登录状态：已登录（不展示账号信息）'
    );
    const fileInvocations = readMultiAgentInvocations(fixture.logPath);
    expect(fileInvocations.length).toBeGreaterThan(0);
    expect(
      fileInvocations.every((entry) => entry.kind === 'entry' && entry.args.join(' ') === '--version')
    ).toBe(true);

    await card.getByTestId('external-agent-logout-workbuddy').click();
    const dialog = page.getByTestId('external-logout-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('external-logout-confirm').click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(card.getByTestId('external-status-workbuddy')).toHaveText('需要登录', {
      timeout: 15_000
    });
    await expect(card.getByTestId('external-agent-auth-workbuddy')).toContainText('登录状态：未登录');
    expect(existsSync(fixture.authFile)).toBe(false);
    expect(existsSync(`${fixture.authFile}.logout-origin.json`)).toBe(false);
    expect(readFileSync(fixture.sentinelFile, 'utf8')).toBe('sentinel-workbuddy-desktop');
    expect(existsSync(fixture.siblingFile)).toBe(true);
    expect(
      readMultiAgentInvocations(fixture.logPath).every((entry) => entry.kind === 'entry')
    ).toBe(true);
  });

  test('Doubao 终端登录与退出：状态探测不回显原始输出，ACP 握手不携带 DOUBAO_CLI_ACP_LOGIN', async () => {
    test.setTimeout(120_000);
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-doubao-'));
    const fixture = createDoubaoFixture(fixtureRoot, { loggedIn: false });
    dataDir = createIsolatedDataDir('cotask-e2e-m8-doubao-data');
    const launched = await launchElectron(
      dataDir,
      baseEnv(fixtureRoot, null, {
        DOUBAO_CLI_BIN: fixture.entryPath
      })
    );
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const card = page.getByTestId('external-agent-card-doubao');
    await expect(card.getByTestId('external-status-doubao')).toHaveText('需要登录', {
      timeout: 15_000
    });
    await expect(page.getByTestId('external-installed-count')).toHaveText('1');
    await expect(card).toContainText('2.42.1');
    const auth = card.getByTestId('external-agent-auth-doubao');
    await expect(auth).toBeVisible();
    await expect(auth).toContainText('登录状态：未登录');
    const loginButton = card.getByTestId('external-agent-login-doubao');
    await expect(loginButton).toBeDisabled();
    await expect(loginButton).toHaveText('终端登录');
    const terminalHint = card.getByTestId('external-agent-terminal-login-doubao');
    await expect(terminalHint).toContainText('doubao login');
    await expect(terminalHint).toContainText('检测登录状态');
    await expect(card.getByTestId('external-agent-login-panel-doubao')).toHaveCount(0);
    await expect(card.getByTestId('external-agent-open-login-doubao')).toHaveCount(0);
    await expect(card).not.toContainText('raw-secret-doubao-account@example.test');
    await expect(card).not.toContainText('raw-secret-doubao-stderr');

    const checkLogin = card.getByTestId('external-agent-check-login-doubao');
    const beforeCheck = readMultiAgentInvocations(fixture.logPath).length;
    await checkLogin.click();
    await expect(card.getByTestId('external-status-doubao')).toHaveText('需要登录', {
      timeout: 15_000
    });
    await expect
      .poll(() => readMultiAgentInvocations(fixture.logPath).length, { timeout: 15_000 })
      .toBeGreaterThan(beforeCheck);
    const afterCheck = readMultiAgentInvocations(fixture.logPath)
      .slice(beforeCheck)
      .map((entry) => entry.args);
    expect(afterCheck).toEqual([['auth', 'status']]);

    // 用户在终端完成 doubao login 后，点击“检测登录状态”刷新为已就绪
    setDoubaoLoggedIn(fixture, true);
    await checkLogin.click();
    await expect(card.getByTestId('external-status-doubao')).toHaveText('已就绪', {
      timeout: 15_000
    });
    const toggle = card.getByTestId('external-agent-toggle-doubao');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(card.getByTestId('external-agent-auth-doubao')).toContainText(
      '登录状态：已登录（不展示账号信息）'
    );
    await expect(card.getByTestId('external-agent-logout-doubao')).toBeVisible();
    await expect(card.getByTestId('external-agent-login-doubao')).toHaveCount(0);
    await expect(card.getByTestId('external-agent-terminal-login-doubao')).toHaveCount(0);
    await expect(card).not.toContainText('raw-secret-doubao-account@example.test');
    await expect(card).not.toContainText('raw-secret-doubao-stderr');

    // ACP 握手不得携带 DOUBAO_CLI_ACP_LOGIN，否则真实 CLI 会进入终端扫码登录模式并以退出码 3 失败
    await openAgentDetails(card);
    await card.getByRole('button', { name: '验证 ACP', exact: true }).click();
    await expect(card).toContainText('ACP 握手成功 ·', { timeout: 20_000 });
    const acpInvocations = readMultiAgentInvocations(fixture.logPath).filter((entry) =>
      entry.args.includes('--acp')
    );
    expect(acpInvocations.length).toBeGreaterThanOrEqual(1);
    expect(acpInvocations.at(-1)?.env['DOUBAO_CLI_ACP_LOGIN']).toBeUndefined();
    expect(acpInvocations.at(-1)?.env['ELECTRON_RUN_AS_NODE']).toBe('1');

    await card.getByTestId('external-agent-logout-doubao').click();
    const dialog = page.getByTestId('external-logout-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '退出 Doubao 登录', exact: true })).toBeVisible();
    await expect(dialog).toContainText('将通过 doubao logout 退出登录');
    await expect(dialog).toContainText('CoTask 不读取凭据内容或账号信息');
    await dialog.getByTestId('external-logout-confirm').click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(card.getByTestId('external-status-doubao')).toHaveText('需要登录', {
      timeout: 15_000
    });
    await expect(card.getByTestId('external-agent-auth-doubao')).toContainText('登录状态：未登录');
    await expect(card.getByTestId('external-agent-login-doubao')).toBeDisabled();
    await expect(card.getByTestId('external-agent-terminal-login-doubao')).toBeVisible();
    expect(existsSync(fixture.loginFlagPath)).toBe(false);

    const invocations = readMultiAgentInvocations(fixture.logPath);
    expect(invocations.map((entry) => entry.args)).toEqual(
      expect.arrayContaining([['--version'], ['auth', 'status'], ['logout']])
    );
    for (const invocation of invocations) {
      expect(invocation.env['DOUBAO_CLI_ACP_LOGIN']).toBeUndefined();
      expect(invocation.env['ELECTRON_RUN_AS_NODE']).toBe('1');
      for (const forbidden of [
        'login',
        'update',
        'install',
        '--service-stop',
        '--yolo',
        '--dangerously-skip-permissions',
        '--permission-mode'
      ]) {
        expect(invocation.args).not.toContain(forbidden);
      }
    }
    const pageText = await page.locator('body').innerText();
    expect(pageText).not.toContain('raw-secret-doubao-account@example.test');
    expect(pageText).not.toContain('raw-secret-doubao-stderr');
  });

  test('运行设置弹窗：模型搜索与思考强度联动、超时校验、保存及刷新后保持', async () => {
    test.setTimeout(120_000);
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-runtime-'));
    const fixture = createQoderFixture(fixtureRoot);
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-runtime-data');
    const launched = await launchElectron(dataDir, baseEnv(fixtureRoot, fixture.prefix));
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('已就绪', {
      timeout: 15_000
    });

    const settingsButton = card.getByTestId('external-agent-settings-qoder-cn');
    await expect(settingsButton).toBeEnabled({ timeout: 15_000 });
    await expect(settingsButton).toHaveAttribute('title', '运行设置');
    await settingsButton.click();

    let dialog = page.getByTestId('external-runtime-settings-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Qoder CN 运行设置', exact: true })).toBeVisible();
    await expect(dialog).toContainText(
      '选择默认模型与思考强度，设置启动超时、权限模式与主动创建任务；仅在 CoTask 内生效。'
    );
    const permissionSelect = dialog.getByTestId('external-permission-mode');
    await expect(permissionSelect).toBeEnabled({ timeout: 15_000 });
    const permissionLabels = await permissionSelect.locator('option').allTextContents();
    expect(permissionLabels).toEqual(['只读', '询问', '自动接受编辑', '全部放行']);
    const proactiveSwitch = dialog.getByRole('switch', { name: '允许主动创建任务：Qoder CN' });
    await expect(proactiveSwitch).toHaveAttribute('aria-checked', 'false');
    await expect(
      dialog.getByText(
        '仅在 CoTask 内对新对话、委派和任务生效，不修改该工具的本地配置；需智能体通过 ACP 声明对应选项。'
      )
    ).toBeVisible();
    const trigger = dialog.getByTestId('external-model-trigger');
    await expect(trigger).toContainText('默认 · 高');
    const timeoutInput = dialog.getByLabel('启动超时');
    await expect(timeoutInput).toHaveValue('');
    await expect(timeoutInput).toHaveAttribute('placeholder', '默认');
    await expect(dialog).toContainText('留空用默认值，本机启动慢时调大。');
    await expect(dialog.getByText('秒', { exact: true })).toBeVisible();

    await trigger.click();
    const modelPanel = dialog.getByTestId('external-model-panel');
    await expect(modelPanel).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(trigger).toHaveAttribute('aria-controls', 'external-model-listbox');
    const modelSearch = modelPanel.getByPlaceholder('搜索模型...');
    await expect(modelSearch).toBeVisible();
    await expect(modelSearch).toBeFocused();
    await expect(modelSearch).toHaveAttribute('role', 'combobox');
    await expect(modelSearch).toHaveAttribute('aria-expanded', 'true');
    await expect(modelSearch).toHaveAttribute('aria-controls', 'external-model-listbox');
    await expect(modelSearch).toHaveAttribute('aria-activedescendant', 'external-model-option-default');
    const modelListbox = modelPanel.getByRole('listbox', { name: '默认模型' });
    await expect(modelListbox.getByRole('option')).toHaveCount(16);
    await expect(dialog.getByTestId('external-model-option-default')).toContainText('默认');
    await expect(dialog.getByTestId('external-model-option-auto')).toContainText('Auto (default)');
    await expect(dialog.getByTestId('external-model-option-auto')).toContainText(
      'Reasoning · Vision · 0.30x Credit'
    );
    await expect(dialog.getByTestId('external-model-option-dfmodel')).toContainText('DeepSeek-Flash');
    await expect(dialog.getByTestId('external-model-option-qmodel_latest')).toContainText('Qwen4-Max');
    const effortGroup = modelPanel.getByRole('group', { name: '思考强度' });
    await expect(effortGroup.getByRole('button', { name: '高', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(effortGroup.getByRole('button')).toHaveText(['高', '最高', '低', '无']);

    // Escape 在触发按钮上只关闭下拉，不关闭弹窗且焦点回到触发按钮
    await trigger.focus();
    await trigger.press('Escape');
    await expect(modelPanel).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(trigger).toBeFocused();

    // 键盘打开：ArrowDown 打开并聚焦搜索框，方向键移动活动选项，Enter 选中并归还焦点
    await trigger.press('ArrowDown');
    await expect(modelPanel).toBeVisible();
    await expect(modelSearch).toBeFocused();
    await modelSearch.press('ArrowDown');
    await expect(modelSearch).toHaveAttribute('aria-activedescendant', 'external-model-option-auto');
    await modelSearch.press('Enter');
    await expect(modelPanel).toBeHidden();
    await expect(trigger).toContainText('Auto (default) · 高');
    await expect(trigger).toBeFocused();

    await trigger.press('ArrowDown');
    await expect(modelPanel).toBeVisible();
    await expect(modelSearch).toBeFocused();
    await expect(modelSearch).toHaveValue('');
    await modelSearch.press('Escape');
    await expect(modelPanel).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(trigger).toBeFocused();
    await expect(trigger).toContainText('Auto (default) · 高');

    await trigger.click();
    await expect(modelPanel).toBeVisible();
    await modelSearch.fill('deepseek');
    await expect(dialog.getByTestId('external-model-option-dfmodel')).toBeVisible();
    await expect(dialog.getByTestId('external-model-option-dmodel')).toBeVisible();
    await expect(dialog.getByTestId('external-model-option-qmodel_latest')).toHaveCount(0);
    await modelSearch.fill('没有这个模型');
    await expect(modelPanel.getByText('没有匹配的模型', { exact: true })).toBeVisible();
    await modelSearch.fill('deepseek');
    await dialog.getByTestId('external-model-option-dfmodel').click();
    await expect(modelPanel).toBeHidden();
    await expect(trigger).toContainText('DeepSeek-Flash · 高');

    await trigger.click();
    await expect(modelPanel).toBeVisible();
    await effortGroup.getByRole('button', { name: '最高', exact: true }).click();
    await expect(effortGroup.getByRole('button', { name: '最高', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(trigger).toContainText('DeepSeek-Flash · 最高');
    // 焦点在面板内思考强度按钮时，Escape 同样只关闭下拉并归还焦点
    await effortGroup.getByRole('button', { name: '最高', exact: true }).focus();
    await page.keyboard.press('Escape');
    await expect(modelPanel).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(trigger).toBeFocused();
    await expect(trigger).toContainText('DeepSeek-Flash · 最高');

    await timeoutInput.fill('1e2');
    await dialog.getByTestId('external-runtime-save').click();
    await expect(dialog.getByRole('alert')).toHaveText('请输入 1–600 的整数秒，或留空使用默认值');
    await timeoutInput.fill('0');
    await dialog.getByTestId('external-runtime-save').click();
    await expect(dialog.getByRole('alert')).toHaveText('请输入 1–600 的整数秒，或留空使用默认值');
    await expect(dialog).toBeVisible();
    await timeoutInput.fill('abc');
    await dialog.getByTestId('external-runtime-save').click();
    await expect(dialog.getByRole('alert')).toHaveText('请输入 1–600 的整数秒，或留空使用默认值');
    await timeoutInput.fill('45');
    await permissionSelect.selectOption('auto_edit');
    await proactiveSwitch.click();
    await expect(proactiveSwitch).toHaveAttribute('aria-checked', 'true');
    await dialog.getByTestId('external-runtime-save').click();
    await expect(dialog).toBeHidden();
    await expect(settingsButton).toBeFocused();

    await settingsButton.click();
    dialog = page.getByTestId('external-runtime-settings-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('external-model-trigger')).toContainText('DeepSeek-Flash · 最高');
    await expect(dialog.getByLabel('启动超时')).toHaveValue('45');
    await expect(dialog.getByTestId('external-permission-mode')).toHaveValue('auto_edit');
    await expect(
      dialog.getByRole('switch', { name: '允许主动创建任务：Qoder CN' })
    ).toHaveAttribute('aria-checked', 'true');
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(settingsButton).toBeFocused();

    // 刷新渲染进程后从主进程设置表重新读取，确认运行设置已持久化
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
    await page.getByTestId('settings-nav-external').click();
    const reloadedCard = page.getByTestId('external-agent-card-qoder-cn');
    await expect(reloadedCard.getByTestId('external-status-qoder-cn')).toHaveText('已就绪', {
      timeout: 15_000
    });
    const reloadedSettings = reloadedCard.getByTestId('external-agent-settings-qoder-cn');
    await expect(reloadedSettings).toBeEnabled({ timeout: 15_000 });
    await reloadedSettings.click();
    const reloadedDialog = page.getByTestId('external-runtime-settings-dialog');
    await expect(reloadedDialog).toBeVisible();
    await expect(reloadedDialog.getByTestId('external-model-trigger')).toContainText(
      'DeepSeek-Flash · 最高'
    );
    await expect(reloadedDialog.getByLabel('启动超时')).toHaveValue('45');
    await expect(reloadedDialog.getByTestId('external-permission-mode')).toHaveValue('auto_edit');
    await expect(
      reloadedDialog.getByRole('switch', { name: '允许主动创建任务：Qoder CN' })
    ).toHaveAttribute('aria-checked', 'true');
    await reloadedDialog.getByRole('button', { name: '关闭弹窗', exact: true }).click();
    await expect(reloadedDialog).toBeHidden();

    // 新建会话选择该外部智能体时，默认模型与思考强度取自运行设置
    await page.getByTestId('settings-back').click();
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await page.locator('.sb-recent__head').getByRole('button', { name: '新建会话', exact: true }).click();
    await expect(page.getByTestId('new-session-view')).toBeVisible();
    const qoderCard = page.getByRole('button', { name: 'Qoder CN', exact: true });
    await expect(qoderCard).toBeVisible({ timeout: 15_000 });
    await qoderCard.click();
    const modelSelect = page.locator('.composer__select[data-kind="model"]');
    await expect(modelSelect).toBeEnabled({ timeout: 15_000 });
    await expect(modelSelect).toContainText('DeepSeek-Flash');
    const effortSelect = page.locator('.composer__select[data-kind="effort"]');
    await expect(effortSelect).toContainText('最高');
  });

  test('外部智能体会话输出头部显示图标、名称、当前模型、思考强度与时间', async () => {
    test.setTimeout(120_000);
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-header-'));
    const fixture = createQoderFixture(fixtureRoot);
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-header-data');
    const launched = await launchElectron(dataDir, baseEnv(fixtureRoot, fixture.prefix));
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);
    const qoderEntry = page.getByTestId('external-agent-card-qoder-cn');
    await expect(qoderEntry.getByTestId('external-status-qoder-cn')).toHaveText('已就绪', {
      timeout: 15_000
    });
    await page.getByTestId('settings-back').click();
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await page.locator('.sb-recent__head').getByRole('button', { name: '新建会话', exact: true }).click();
    await expect(page.getByTestId('new-session-view')).toBeVisible();
    const qoderCard = page.getByRole('button', { name: 'Qoder CN', exact: true });
    await expect(qoderCard).toBeVisible({ timeout: 15_000 });
    await qoderCard.click();
    const effortSelect = page.locator('.composer__select[data-kind="effort"]');
    await expect(effortSelect).toBeVisible();
    await expect(effortSelect).toContainText('高');
    await effortSelect.click();
    await page
      .getByRole('listbox', { name: '思考强度' })
      .getByRole('option')
      .filter({ hasText: '最高' })
      .click();
    await expect(effortSelect).toContainText('最高');
    await page.getByLabel('发送消息').fill('ping');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const bubble = page.locator('.tl-bubble--agent').filter({ hasText: 'pong' });
    await expect(bubble).toBeVisible({ timeout: 20_000 });
    const meta = bubble.locator('.tl-agent-meta');
    await expect(meta.locator('[data-agent-logo]')).toHaveAttribute('data-agent-logo', 'qoder');
    await expect(meta.locator('.tl-agent-meta__name')).toHaveText('Qoder CN');
    await expect(meta.locator('.tl-agent-meta__model')).toHaveText('Auto (default)');
    await expect(meta.locator('.tl-agent-meta__effort')).toHaveText('最高');
    await expect(meta.locator('.tl-agent-meta__time')).toHaveText(/\d+月\d+日 \d{2}:\d{2}/);
  });

  test('首页底部展示已启用外部智能体额度卡片，停用后隐藏', async () => {
    test.setTimeout(120_000);
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-footer-quota-'));
    const fixture = createQoderFixture(fixtureRoot);
    dataDir = createIsolatedDataDir('cotask-e2e-m8-footer-quota-data');
    const launched = await launchElectron(dataDir, baseEnv(fixtureRoot, fixture.prefix));
    app = launched.app;
    const page = launched.page;
    await openExternalSettings(page);
    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByTestId('external-status-qoder-cn')).toHaveText('已就绪', {
      timeout: 15_000
    });

    const settingsFoot = page.getByTestId('settings-statusbar');
    await expect(settingsFoot).not.toContainText('本地工作区 · 无云端同步');
    const settingsChip = page.getByTestId('settings-agent-quota-qoder-cn');
    await expect(settingsChip).toBeVisible({ timeout: 15_000 });
    await expect(settingsChip).toContainText('75%');

    await page.getByTestId('settings-back').click();
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    const homeFoot = page.getByTestId('app-statusbar');
    await expect(homeFoot).not.toContainText('本地工作区 · 无云端同步');
    const chip = page.getByTestId('app-agent-quota-qoder-cn');
    await expect(chip).toBeVisible({ timeout: 15_000 });
    await expect(chip).toContainText('Qoder CN');
    await expect(chip).toContainText('75%');
    await expect(chip.locator('.agent-logo')).toBeVisible();

    await chip.hover();
    const quotaCard = page.getByTestId('agent-quota-card-qoder-cn');
    await expect(quotaCard).toBeVisible();
    await expect(quotaCard).toContainText('Qoder CN');
    await expect(quotaCard).toContainText('Credits');
    await expect(quotaCard).toContainText('总积分');
    await expect(quotaCard).toContainText('1,000 Credits');
    await expect(quotaCard).toContainText('剩余积分');
    await expect(quotaCard).toContainText('750 Credits');
    await expect(quotaCard).toContainText('75%');
    await expect(quotaCard.locator('.agent-logo')).toBeVisible();
    await page.mouse.move(10, 10);
    await expect(quotaCard).toHaveCount(0);

    await page
      .getByRole('navigation', { name: '主导航' })
      .getByRole('link', { name: '设置', exact: true })
      .click();
    await page.getByTestId('settings-nav-external').click();
    const toggle = page.getByRole('switch', { name: '启用 Qoder CN' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 15_000 });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('settings-agent-quota-qoder-cn')).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('settings-agent-quota-qoder-cn')).toBeVisible({
      timeout: 15_000
    });
    await expect(page.locator('body')).not.toContainText('fixture-secret-user-id');
  });
});
