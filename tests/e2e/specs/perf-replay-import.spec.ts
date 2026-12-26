import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

const IMPORT_TARGET_MS = 5_000;
const FRAME_P95_TARGET_MS = 1000 / 30;
const FRAME_MAX_GAP_MS = 150;
const REPLAY_EXTRA_MESSAGES = 2_000;
const IMPORTED_SESSION_TITLE = 'M0 评审待办梳理';
const IMPORTED_ACP_SESSION_ID = 'mock-session-1';

interface ImportSelection {
  sessionId: string;
  cwd?: string;
  title?: string;
  updatedAt?: string;
}

interface ImportResult {
  sessionId: string;
  localSessionId: string | null;
  status: string;
  replayedEvents: number;
  storedItems: number;
  transcriptItems: number;
  truncated: boolean;
  warnings: string[];
}

interface ReplayPerfState {
  pending: boolean;
  startedAt: number;
  finishedAt: number;
  active: boolean;
  frameTimes: number[];
  promise: Promise<{ results: ImportResult[] }>;
}

interface ReplayPerfSurface {
  __cotastReplayPerf?: ReplayPerfState;
}

async function resizeContent(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTast');
    if (!win) throw new Error('未找到主窗口');
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

async function focusMainWindow(app: ElectronApplication, page: Page): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTast');
    win?.show();
    win?.focus();
  });
  await page.bringToFront();
}

async function openNav(page: Page, label: string, heading: string): Promise<void> {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: label, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * ratio));
  return sorted[index] ?? 0;
}

test.describe('CoTast M7 回放导入性能 @perf', () => {
  test('2,000 条回放事件导入满足 ≤5s 且导入期间界面保持可交互', async () => {
    test.setTimeout(180_000);
    const dataDir = createIsolatedDataDir('cotast-perf-replay-import');
    let app: ElectronApplication | undefined;
    try {
      const launched = await launchElectron(dataDir, {
        MOCK_ACP_PROFILE: 'full',
        MOCK_ACP_REPLAY_EXTRA_MESSAGES: String(REPLAY_EXTRA_MESSAGES)
      });
      app = launched.app;
      const page = launched.page;
      await resizeContent(app, 1440, 900);
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await openNav(page, '会话', '会话');

      const selection = await page.evaluate(async (acpSessionId) => {
        const api = (
          globalThis as unknown as {
            api: {
              sessions: {
                discover(input: { agentId: string }): Promise<{
                  batch: {
                    candidates: Array<{
                      sessionId: string;
                      cwd?: string;
                      title?: string;
                      updatedAt?: string;
                    }>;
                  };
                }>;
              };
            };
          }
        ).api;
        const discovery = await api.sessions.discover({ agentId: 'agent_mock' });
        const candidate = discovery.batch.candidates.find((item) => item.sessionId === acpSessionId);
        if (!candidate) throw new Error(`未发现 mock 回放会话 ${acpSessionId}`);
        const selected: ImportSelection = { sessionId: candidate.sessionId };
        if (candidate.cwd) selected.cwd = candidate.cwd;
        if (candidate.title) selected.title = candidate.title;
        if (candidate.updatedAt) selected.updatedAt = candidate.updatedAt;
        return selected;
      }, IMPORTED_ACP_SESSION_ID);

      await focusMainWindow(app, page);
      await page.evaluate((selected) => {
        const surface = globalThis as unknown as {
          api: {
            sessions: {
              importSelected(input: {
                agentId: string;
                selections: ImportSelection[];
              }): Promise<{ results: ImportResult[] }>;
            };
          };
          requestAnimationFrame(callback: (time: number) => void): number;
          performance: { now(): number };
        } & ReplayPerfSurface;
        const state: ReplayPerfState = {
          pending: true,
          startedAt: surface.performance.now(),
          finishedAt: 0,
          active: true,
          frameTimes: [],
          promise: Promise.resolve({ results: [] })
        };
        surface.__cotastReplayPerf = state;
        const step = (now: number) => {
          if (!state.active) return;
          state.frameTimes.push(now);
          surface.requestAnimationFrame(step);
        };
        surface.requestAnimationFrame(step);
        state.promise = surface.api.sessions
          .importSelected({ agentId: 'agent_mock', selections: [selected] })
          .then((response) => {
            state.finishedAt = surface.performance.now();
            state.pending = false;
            return response;
          })
          .catch((error: unknown) => {
            state.finishedAt = surface.performance.now();
            state.pending = false;
            throw error;
          });
      }, selection);

      const pendingAtStart = await page.evaluate(
        () => (globalThis as unknown as ReplayPerfSurface).__cotastReplayPerf?.pending ?? false
      );
      const interactionStartedAt = Date.now();
      await page
        .getByRole('navigation', { name: '主导航' })
        .getByRole('link', { name: '任务', exact: true })
        .click();
      await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
      const pendingAfterNavigation = await page.evaluate(
        () => (globalThis as unknown as ReplayPerfSurface).__cotastReplayPerf?.pending ?? false
      );
      await page.getByRole('button', { name: '新建任务', exact: true }).click();
      const dialog = page.getByTestId('create-task-dialog');
      await expect(dialog).toBeVisible();
      const pendingAfterDialog = await page.evaluate(
        () => (globalThis as unknown as ReplayPerfSurface).__cotastReplayPerf?.pending ?? false
      );
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      const interactionDurationMs = Date.now() - interactionStartedAt;

      const imported = await page.evaluate(async () => {
        const surface = globalThis as unknown as ReplayPerfSurface;
        const state = surface.__cotastReplayPerf;
        if (!state) throw new Error('未找到回放性能探针');
        const response = await state.promise;
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 250);
        });
        state.active = false;
        return {
          response,
          startedAt: state.startedAt,
          finishedAt: state.finishedAt,
          frameTimes: state.frameTimes.filter((time) => time <= state.finishedAt)
        };
      });

      const result = imported.response.results[0];
      expect(result).toBeDefined();
      expect(result?.status).toBe('imported');
      expect(result?.truncated).toBe(false);
      expect(result?.replayedEvents).toBeGreaterThanOrEqual(REPLAY_EXTRA_MESSAGES);
      expect(result?.storedItems).toBeGreaterThanOrEqual(REPLAY_EXTRA_MESSAGES);

      const importDurationMs = imported.finishedAt - imported.startedAt;
      const pendingGaps: number[] = [];
      let previous = imported.startedAt;
      for (const frameTime of imported.frameTimes) {
        pendingGaps.push(frameTime - previous);
        previous = frameTime;
      }
      const sortedGaps = [...pendingGaps].sort((a, b) => a - b);
      const frameMaxGapMs = sortedGaps.length > 0 ? sortedGaps[sortedGaps.length - 1]! : 0;
      const frameP95GapMs = percentile(sortedGaps, 0.95);
      const longFramesOver100Ms = pendingGaps.filter((gap) => gap > 100).length;

      await openNav(page, '会话', '会话');
      await page.getByLabel('搜索会话').fill(IMPORTED_SESSION_TITLE);
      const openButton = page.getByRole('button', { name: `打开会话：${IMPORTED_SESSION_TITLE}`, exact: true });
      await expect(openButton).toBeVisible({ timeout: 20_000 });
      const openStartedAt = Date.now();
      await openButton.click();
      await expect(page.getByRole('heading', { level: 2, name: IMPORTED_SESSION_TITLE, exact: true })).toBeVisible({
        timeout: 30_000
      });
      const openSessionDurationMs = Date.now() - openStartedAt;
      const timelineRows = await page.locator('.timeline .tl-row').count();

      console.log(
        JSON.stringify({
          metric: 'session-replay-import',
          targetMs: IMPORT_TARGET_MS,
          frameP95TargetMs: Math.round(FRAME_P95_TARGET_MS * 100) / 100,
          frameMaxGapTargetMs: FRAME_MAX_GAP_MS,
          extraMessages: REPLAY_EXTRA_MESSAGES,
          importDurationMs: Math.round(importDurationMs),
          status: result?.status,
          replayedEvents: result?.replayedEvents,
          storedItems: result?.storedItems,
          transcriptItems: result?.transcriptItems,
          truncated: result?.truncated,
          pendingAtStart,
          pendingAfterNavigation,
          pendingAfterDialog,
          interactionDurationMs,
          pendingFrameCount: pendingGaps.length,
          frameP95GapMs: Math.round(frameP95GapMs * 100) / 100,
          frameMaxGapMs: Math.round(frameMaxGapMs * 100) / 100,
          longFramesOver100Ms,
          openSessionDurationMs,
          timelineRows
        })
      );

      expect(importDurationMs).toBeLessThanOrEqual(IMPORT_TARGET_MS);
      expect(pendingAtStart).toBe(true);
      expect(pendingAfterNavigation).toBe(true);
      expect(pendingAfterDialog).toBe(true);
      expect(pendingGaps.length).toBeGreaterThan(0);
      expect(frameP95GapMs).toBeLessThanOrEqual(FRAME_P95_TARGET_MS);
      expect(frameMaxGapMs).toBeLessThanOrEqual(FRAME_MAX_GAP_MS);
      expect(timelineRows).toBeGreaterThanOrEqual(REPLAY_EXTRA_MESSAGES);
    } finally {
      await app?.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
