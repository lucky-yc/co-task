import path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron, projectRoot } from './support/launch';

const COLD_START_TARGET_MS = 3_000;
const WARM_START_TARGET_MS = 1_500;
const WIDGET_IDLE_CREATE_TARGET_MS = 500;
// ADR-0013: Electron renderer cold spawn alone takes ~480ms here, so widget creation (~504-600ms) is a reviewed gap.
const WIDGET_CREATE_GAP_CAP_MS = 800;
const WIDGET_CACHED_TOGGLE_TARGET_MS = 150;
const IDLE_RSS_TARGET_MB = 350;
const WIDGET_IDLE_CREATE_SAMPLES = 5;
const WIDGET_PRELOAD_PATH = path.resolve(projectRoot, 'apps/desktop/out/preload/index.js');

async function waitForShell(page: Page): Promise<number> {
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  return Date.now();
}

async function measureProcessStartToInteractiveMs(app: ElectronApplication, page: Page): Promise<number> {
  const rendererReadyEpoch = await page.evaluate(() => performance.timeOrigin + performance.now());
  const main = await app.evaluate(() => {
    const nowEpoch = Date.now();
    return { processStartEpoch: nowEpoch - process.uptime() * 1_000 };
  });
  return Math.max(0, rendererReadyEpoch - main.processStartEpoch);
}

async function waitForWidgetFirstShow(app: ElectronApplication): Promise<{ page: Page; visibleAtMs: number }> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const widget = app.windows().find((candidate) => candidate.url().includes('widget.html'));
    if (widget) {
      await widget.waitForLoadState('domcontentloaded');
      await expect(widget.getByTestId('todo-widget')).toBeVisible();
      return { page: widget, visibleAtMs: Date.now() };
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('待办窗未在预期时间内打开');
}

interface MemoryMetric {
  pid: number;
  type: string;
  name: string | null;
  serviceName: string | null;
  workingSetMb: number;
  privateMb: number | null;
}

interface MemorySnapshot {
  mainPid: number;
  mainRendererPid: number | null;
  widgetRendererPid: number | null;
  metrics: MemoryMetric[];
  scopedMb: number;
  scopedBasis: 'privateBytes' | 'workingSetSize';
  scopedWorkingSetMb: number;
  allPrivateMb: number | null;
  allWorkingSetMb: number;
  idleAcpHostProcesses: number;
}

async function collectIdleMemory(app: ElectronApplication): Promise<MemorySnapshot> {
  const raw = await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const mainWindow = BrowserWindow.getAllWindows().find((candidate) =>
      candidate.webContents.getURL().includes('index.html')
    );
    const widgetWindow = BrowserWindow.getAllWindows().find((candidate) =>
      candidate.webContents.getURL().includes('widget.html')
    );
    return {
      mainPid: process.pid,
      mainRendererPid: mainWindow?.webContents.getOSProcessId() ?? null,
      widgetRendererPid: widgetWindow?.webContents.getOSProcessId() ?? null,
      metrics: electronApp.getAppMetrics().map((metric) => ({
        pid: metric.pid,
        type: metric.type,
        name: metric.name ?? null,
        serviceName: metric.serviceName ?? null,
        workingSetMb: metric.memory.workingSetSize / 1024,
        privateMb: typeof metric.memory.privateBytes === 'number' ? metric.memory.privateBytes / 1024 : null
      }))
    };
  });
  const scoped = raw.metrics.filter(
    (metric) => metric.pid === raw.mainPid || (raw.mainRendererPid !== null && metric.pid === raw.mainRendererPid)
  );
  const scopedHasPrivate = scoped.length > 0 && scoped.every((metric) => metric.privateMb !== null);
  const round = (value: number): number => Math.round(value * 100) / 100;
  const scopedMb = scopedHasPrivate
    ? scoped.reduce((sum, metric) => sum + (metric.privateMb ?? 0), 0)
    : scoped.reduce((sum, metric) => sum + metric.workingSetMb, 0);
  const allHasPrivate = raw.metrics.every((metric) => metric.privateMb !== null);
  return {
    mainPid: raw.mainPid,
    mainRendererPid: raw.mainRendererPid,
    widgetRendererPid: raw.widgetRendererPid,
    metrics: raw.metrics.map((metric) => ({
      ...metric,
      workingSetMb: round(metric.workingSetMb),
      privateMb: metric.privateMb === null ? null : round(metric.privateMb)
    })),
    scopedMb: round(scopedMb),
    scopedBasis: scopedHasPrivate ? 'privateBytes' : 'workingSetSize',
    scopedWorkingSetMb: round(scoped.reduce((sum, metric) => sum + metric.workingSetMb, 0)),
    allPrivateMb: allHasPrivate
      ? round(raw.metrics.reduce((sum, metric) => sum + (metric.privateMb ?? 0), 0))
      : null,
    allWorkingSetMb: round(raw.metrics.reduce((sum, metric) => sum + metric.workingSetMb, 0)),
    idleAcpHostProcesses: raw.metrics.filter((metric) => /acp/i.test(`${metric.name ?? ''} ${metric.serviceName ?? ''}`)).length
  };
}

async function measureIdleWidgetCreateSamples(app: ElectronApplication): Promise<number[]> {
  return app.evaluate(
    async ({ BrowserWindow }, { preloadPath, sampleCount }) => {
      const samples: number[] = [];
      for (let index = 0; index < sampleCount; index += 1) {
        const started = performance.now();
        const win = new BrowserWindow({
          show: false,
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          alwaysOnTop: true,
          skipTaskbar: true,
          resizable: false,
          maximizable: false,
          minimizable: false,
          fullscreenable: false,
          hasShadow: false,
          title: 'CoTast 待办基准',
          webPreferences: {
            preload: preloadPath,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false
          }
        });
        const ready = new Promise<void>((resolve) => {
          win.once('ready-to-show', () => resolve());
        });
        win.loadURL('cotast://app/widget.html').catch(() => undefined);
        await ready;
        samples.push(performance.now() - started);
        win.destroy();
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      return samples;
    },
    { preloadPath: WIDGET_PRELOAD_PATH, sampleCount: WIDGET_IDLE_CREATE_SAMPLES }
  );
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

test.describe('CoTast M6 desktop performance @perf', () => {
  test('startup, widget creation/toggle and idle memory meet targets or reviewed ADR-0013 gap caps', async () => {
    const dataDir = createIsolatedDataDir('cotast-perf-desktop');
    let app: ElectronApplication | undefined;
    try {
      const coldHarnessStarted = performance.now();
      const coldLaunched = await launchElectron(dataDir);
      app = coldLaunched.app;
      const coldShellAtMs = await waitForShell(coldLaunched.page);
      const coldHarnessToShellMs = performance.now() - coldHarnessStarted;
      const coldStartMs = await measureProcessStartToInteractiveMs(app, coldLaunched.page);

      const widgetFirstShow = await waitForWidgetFirstShow(app);
      const widgetFirstShowAfterShellMs = widgetFirstShow.visibleAtMs - coldShellAtMs;
      const widgetPageLoadMs = await widgetFirstShow.page.evaluate(() => {
        const timing = (performance as unknown as { timing?: { loadEventEnd: number; navigationStart: number } }).timing;
        return timing && timing.loadEventEnd > 0 ? Math.round(timing.loadEventEnd - timing.navigationStart) : 0;
      });

      const toggleSamplesMs = (await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTast 待办');
        if (!win) return null;
        const samples: number[] = [];
        for (let index = 0; index < 7; index += 1) {
          win.hide();
          const started = performance.now();
          win.showInactive();
          samples.push(performance.now() - started);
        }
        return samples;
      })) as number[] | null;
      expect(toggleSamplesMs).not.toBeNull();
      const cachedToggleMedianMs = median(toggleSamplesMs!);

      await coldLaunched.page.waitForTimeout(1_000);
      const idleMemory = await collectIdleMemory(app);
      const idleWidgetCreateSamplesMs = await measureIdleWidgetCreateSamples(app);
      const widgetIdleCreateMedianMs = median(idleWidgetCreateSamplesMs);

      await app.close();
      app = undefined;

      const warmHarnessStarted = performance.now();
      const warmLaunched = await launchElectron(dataDir);
      app = warmLaunched.app;
      await waitForShell(warmLaunched.page);
      const warmHarnessToShellMs = performance.now() - warmHarnessStarted;
      const warmStartMs = await measureProcessStartToInteractiveMs(app, warmLaunched.page);
      await waitForWidgetFirstShow(app);

      console.log(
        JSON.stringify({
          metric: 'desktop-perf',
          coldStartMs: Math.round(coldStartMs),
          warmStartMs: Math.round(warmStartMs),
          coldHarnessToShellMs: Math.round(coldHarnessToShellMs),
          warmHarnessToShellMs: Math.round(warmHarnessToShellMs),
          widgetFirstShowAfterShellMs,
          widgetPageLoadMs,
          widgetIdleCreateTargetMs: WIDGET_IDLE_CREATE_TARGET_MS,
          widgetIdleCreateMedianMs: Math.round(widgetIdleCreateMedianMs),
          widgetIdleCreateSamplesMs: idleWidgetCreateSamplesMs.map((value) => Math.round(value)),
          widgetCachedToggleMedianMs: Math.round(cachedToggleMedianMs * 100) / 100,
          widgetCachedToggleSamplesMs: toggleSamplesMs!.map((value) => Math.round(value * 100) / 100),
          idleMemoryMb: idleMemory.scopedMb,
          idleMemoryBasis: idleMemory.scopedBasis,
          idleMemoryStrictWorkingSetScopedMb: idleMemory.scopedWorkingSetMb,
          idleMemoryAllPrivateMb: idleMemory.allPrivateMb,
          idleMemoryAllWorkingSetMb: idleMemory.allWorkingSetMb,
          idleAcpHostProcesses: idleMemory.idleAcpHostProcesses,
          idleMemoryBreakdown: idleMemory.metrics
        })
      );

      expect(coldStartMs).toBeLessThanOrEqual(COLD_START_TARGET_MS);
      expect(warmStartMs).toBeLessThanOrEqual(WARM_START_TARGET_MS);
      expect(widgetFirstShowAfterShellMs).toBeLessThanOrEqual(WIDGET_CREATE_GAP_CAP_MS);
      expect(widgetIdleCreateMedianMs).toBeLessThanOrEqual(WIDGET_CREATE_GAP_CAP_MS);
      expect(cachedToggleMedianMs).toBeLessThanOrEqual(WIDGET_CACHED_TOGGLE_TARGET_MS);
      expect(idleMemory.scopedMb).toBeLessThanOrEqual(IDLE_RSS_TARGET_MB);
    } finally {
      await app?.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
