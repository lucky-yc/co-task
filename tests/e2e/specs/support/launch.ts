import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';

export const projectRoot = fileURLToPath(new URL('../../../../', import.meta.url));
export const desktopRequire = createRequire(path.resolve(projectRoot, 'apps/desktop/package.json'));
export const electronExecutablePath = desktopRequire('electron') as string;
export const mainEntry = path.resolve(projectRoot, 'apps/desktop/out/main/index.js');

export function createIsolatedDataDir(prefix = 'cotask-e2e'): string {
  return mkdtempSync(path.join(tmpdir(), `${prefix}-`));
}

export function cleanupDataDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows 下 SQLite/日志句柄释放可能有延迟，临时目录清理失败不影响验收结果。
  }
}

export function buildElectronEnv(
  dataDir: string,
  extraEnv: Record<string, string> = {}
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value !== undefined &&
      key !== 'ELECTRON_RENDERER_URL' &&
      key !== 'COTASK_LLM_BASE_URL' &&
      key !== 'COTASK_LLM_API_KEY' &&
      key !== 'COTASK_LLM_MODEL' &&
      key !== 'COTASK_LLM_TIMEOUT_MS' &&
      key !== 'MOCK_ACP_REPLAY_EXTRA_MESSAGES'
    ) {
      env[key] = value;
    }
  }
  env.COTASK_DATA_DIR = dataDir;
  env.COTASK_DISABLE_EXTERNAL_AGENTS_STARTUP = '1';
  Object.assign(env, extraEnv);
  return env;
}

export interface LaunchElectronOptions {
  completeOnboarding?: boolean;
  widgetEnabled?: boolean;
}

export async function launchElectron(
  dataDir: string,
  extraEnv: Record<string, string> = {},
  options: LaunchElectronOptions = {}
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    executablePath: electronExecutablePath,
    args: [mainEntry],
    env: buildElectronEnv(dataDir, extraEnv)
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  if (options.completeOnboarding !== false) {
    await page.waitForFunction(() => {
      const api = (globalThis as unknown as { api?: { onboarding?: unknown } }).api;
      return Boolean(api?.onboarding);
    });
    const completed = await page.evaluate(
      (widgetEnabled) => {
        const api = (
          globalThis as unknown as {
            api: {
              onboarding: {
                get(): Promise<{ completed: boolean }>;
                complete(input: { widgetEnabled: boolean }): Promise<unknown>;
              };
            };
          }
        ).api;
        return api.onboarding.get().then(async (state) => {
          if (state.completed) return true;
          await api.onboarding.complete({ widgetEnabled });
          return false;
        });
      },
      options.widgetEnabled ?? true
    );
    if (!completed) {
      await page.reload({ waitUntil: 'domcontentloaded' });
    }
  }
  return { app, page };
}
