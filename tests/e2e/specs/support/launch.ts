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

export function createIsolatedDataDir(prefix = 'cotast-e2e'): string {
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
      key !== 'COTAST_LLM_BASE_URL' &&
      key !== 'COTAST_LLM_API_KEY' &&
      key !== 'COTAST_LLM_MODEL' &&
      key !== 'COTAST_LLM_TIMEOUT_MS'
    ) {
      env[key] = value;
    }
  }
  env.COTAST_DATA_DIR = dataDir;
  Object.assign(env, extraEnv);
  return env;
}

export async function launchElectron(
  dataDir: string,
  extraEnv: Record<string, string> = {}
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    executablePath: electronExecutablePath,
    args: [mainEntry],
    env: buildElectronEnv(dataDir, extraEnv)
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}
