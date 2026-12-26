import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';
import { createQoderFixture, readInvocations, type QoderFixture } from './support/qoder-fixture';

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
    COTASK_DISABLE_EXTERNAL_AGENTS_STARTUP: '1',
    COTASK_LOG_LEVEL: 'silent',
    ...extra
  };
}

async function openExternalTab(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '智能体', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
  await expect(page.getByTestId('agent-card-agent_mock')).toBeVisible();
  await page.getByRole('group', { name: '配置类型' }).getByRole('button', { name: '外部智能体', exact: true }).click();
  await expect(page.getByTestId('external-agents-panel')).toBeVisible();
  await expect(page.getByTestId('external-agent-card-qoder-cn')).toBeVisible();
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

test.describe('M8 外部智能体（Qoder CN）检测与 ACP 验证', () => {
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

  test('未安装：展示安装指引且禁用验证与更新，不自动安装', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-none-'));
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-none-data');
    const launched = await launchElectron(dataDir, baseEnv(fixtureRoot, null));
    app = launched.app;
    const page = launched.page;
    await openExternalTab(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByText('未安装', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText('未检测到 CLI');
    const panel = page.getByTestId('external-agents-panel');
    await expect(panel).toContainText('仅检测与提示更新，不会自动安装或升级 CLI，也不会读取 ~/.qoder-cn/.auth 目录');
    await expect(card.getByRole('button', { name: '检查更新', exact: true })).toBeDisabled();
    await expect(card.getByRole('button', { name: '验证 ACP', exact: true })).toBeDisabled();
    const install = page.getByTestId('external-agent-install-qoder-cn');
    await expect(install).toHaveAttribute('open', '');
    await expect(install).toContainText('irm https://static.qoder.com.cn/qoder-cli-cn/install.ps1 | iex');
    await expect(install).toContainText('npm install -g @qodercn-ai/qoderclicn');
    await expect(install).toContainText('未检测到 Qoder CN CLI。可手动安装后点击「重新检测」，CoTask 不会自动安装或升级。');
  });

  test('启动器不受支持：拒绝包外脚本并可恢复自动检测', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-bad-'));
    const fixture = createQoderFixture(fixtureRoot);
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-bad-data');
    const launched = await launchElectron(dataDir, baseEnv(fixtureRoot, null));
    app = launched.app;
    const page = launched.page;
    await openExternalTab(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByText('未安装', { exact: true })).toBeVisible({ timeout: 15_000 });
    await card.getByLabel('Qoder CN 手动 CLI 路径').fill(fixture.registryShimPath);
    await card.getByRole('button', { name: '保存路径', exact: true }).click();
    await expect(card.getByText('启动器不受支持', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText('脚本不属于 @qodercn-ai/qoderclicn 包，已拒绝使用');
    await expect(card.getByRole('button', { name: '检查更新', exact: true })).toBeDisabled();
    await expect(card.getByRole('button', { name: '验证 ACP', exact: true })).toBeDisabled();
    await card.getByRole('button', { name: '恢复自动检测', exact: true }).click();
    await expect(card.getByText('未安装', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(card.getByRole('button', { name: '恢复自动检测', exact: true })).toBeDisabled();
    expect(readInvocations(fixture)).toEqual([]);
  });

  test('未登录：提示 qodercn login 且不回显账号信息', async () => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'cotask-e2e-m8-qoder-login-'));
    const fixture = createQoderFixture(fixtureRoot, { loggedIn: false });
    dataDir = createIsolatedDataDir('cotask-e2e-m8-qoder-login-data');
    const launched = await launchElectron(
      dataDir,
      baseEnv(fixtureRoot, null, { QODERCN_CLI_BIN: fixture.entryPath })
    );
    app = launched.app;
    const page = launched.page;
    await openExternalTab(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByText('已安装 · 未登录', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText('登录状态：未登录，请在终端运行 qodercn login');
    await expect(card).toContainText('在终端执行 qodercn login');
    await expect(card).toContainText('v1.2.6');
    await expect(card).not.toContainText('fixture-account');
    await expect(card).not.toContainText('fixture@example.test');
    await expect(card.getByRole('button', { name: '验证 ACP', exact: true })).toBeEnabled();
    const invocations = readInvocations(fixture);
    expect(invocations.map((entry) => entry.args)).toEqual(
      expect.arrayContaining([['--version'], ['status', '-o', 'json']])
    );
  });

  test('已安装：更新提示、重新检测、启用开关、验证 ACP、路径覆盖与旧页签回归', async () => {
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
    await openExternalTab(page);

    const card = page.getByTestId('external-agent-card-qoder-cn');
    await expect(card.getByText('已安装 · 已登录', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(card).toContainText('v1.2.6');
    await expect(card).toContainText('npm 全局');
    await expect(card).toContainText(`CLI 路径：${fixture.shimPath}`);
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

    const toggle = card.getByRole('switch', { name: '启用 Qoder CN' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(card.getByText('已停用', { exact: true })).toBeVisible();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByText('已启用', { exact: true })).toBeVisible();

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
    await card.getByRole('button', { name: '重新检测', exact: true }).click();
    await expect
      .poll(() => readInvocations(fixture).length, { timeout: 15_000 })
      .toBeGreaterThan(beforeRedetect);
    await expect(card.getByText('已安装 · 已登录', { exact: true })).toBeVisible();

    const args = readInvocations(fixture).flatMap((entry) => entry.args);
    expect(args).toContain('--acp');
    for (const forbidden of ['update', 'install', '--yolo', '--dangerously-skip-permissions']) {
      expect(args).not.toContain(forbidden);
    }
    expect(JSON.stringify(readInvocations(fixture))).not.toContain('fixture-account');

    await page.getByRole('group', { name: '配置类型' }).getByRole('button', { name: '智能体', exact: true }).click();
    await expect(page.getByTestId('agent-card-agent_mock')).toBeVisible();
  });
});
