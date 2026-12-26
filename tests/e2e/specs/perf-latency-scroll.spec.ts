import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

const LATENCY_TARGET_MS = 100;
const FRAME_BUDGET_MS = 1000 / 60;
const LATENCY_SAMPLES = 8;
const SCROLL_EVENT_COUNT = 10_000;
const SCROLL_TARGET_FPS = 55;
const SCROLL_MEASURE_MS = 2_500;
const SEEDED_SESSION_ID = 'perf_scroll_session_10k';
const SEEDED_TITLE = '性能滚动 10,000 条事件';

interface PerfMarksSurface {
  __cotaskPerf?: {
    marks: Record<number, number>;
  };
}

interface SessionEventForPerf {
  type: string;
  createdAt: string;
  payload: { role?: string; delta?: string };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

async function resizeContent(app: ElectronApplication, width: number, height: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
    if (!win) throw new Error('未找到主窗口');
    win.setContentSize(size.width, size.height);
  }, { width, height });
}

async function focusMainWindow(app: ElectronApplication, page: Page): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
    win?.show();
    win?.focus();
  });
  await page.bringToFront();
}

async function openNav(page: Page, label: string, heading: string): Promise<void> {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: label, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
}

async function createTaskAndStartSession(page: Page, title: string): Promise<void> {
  await openNav(page, '任务', '任务');
  await expect(page.getByTestId('task-board')).toBeVisible();
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  const dialog = page.getByTestId('create-task-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('任务标题').fill(title);
  const agentSelect = dialog.getByLabel('负责智能体');
  await expect(agentSelect.locator('option[value="agent_mock"]')).toHaveCount(1);
  await agentSelect.selectOption('agent_mock');
  await dialog.getByRole('button', { name: '创建任务', exact: true }).click();
  await expect(dialog).toBeHidden();

  const card = page.locator('.board-col[data-status="todo"] .task-card').filter({ hasText: title });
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

async function installPongBubbleMarks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const surface = globalThis as unknown as {
      document: {
        querySelectorAll(selector: string): ArrayLike<{ textContent: string | null }>;
        body: unknown;
      };
      MutationObserver: new (
        callback: () => void
      ) => { observe(target: unknown, options: { childList: boolean; subtree: boolean; characterData: boolean }): void };
      requestAnimationFrame(callback: (time: number) => void): number;
    } & PerfMarksSurface;
    const state = { marks: {} as Record<number, number> };
    surface.__cotaskPerf = state;
    const scheduleMarks = () => {
      const bubbles = surface.document.querySelectorAll('.tl-bubble--agent');
      let pongCount = 0;
      for (let index = 0; index < bubbles.length; index += 1) {
        if ((bubbles[index]!.textContent ?? '').includes('pong')) {
          pongCount += 1;
        }
      }
      for (let index = 0; index < pongCount; index += 1) {
        if (state.marks[index] !== undefined) continue;
        surface.requestAnimationFrame(() => {
          if (state.marks[index] === undefined) {
            state.marks[index] = Date.now();
          }
        });
      }
    };
    const observer = new surface.MutationObserver(scheduleMarks);
    observer.observe(surface.document.body, { childList: true, subtree: true, characterData: true });
  });
}

async function seedTenThousandEventSession(dataDir: string): Promise<void> {
  const databasePath = path.join(dataDir, 'cotask.db');
  const sqlite = new DatabaseSync(databasePath);
  try {
    sqlite.exec('PRAGMA busy_timeout = 5000;');
    const workspace = sqlite.prepare('SELECT id FROM workspaces ORDER BY created_at ASC LIMIT 1').get() as
      | { id?: string }
      | undefined;
    if (!workspace?.id) throw new Error('未找到默认工作区，无法写入 10k 性能会话');
    const agent = sqlite.prepare('SELECT id FROM agents ORDER BY created_at ASC LIMIT 1').get() as
      | { id?: string }
      | undefined;
    const project = sqlite.prepare('SELECT id FROM projects ORDER BY created_at ASC LIMIT 1').get() as
      | { id?: string }
      | undefined;
    const baseTime = Date.now();
    const createdAt = new Date(baseTime).toISOString();
    sqlite
      .prepare(
        `INSERT INTO sessions (id, workspace_id, project_id, agent_id, title, origin, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'local', 'idle', ?, ?)`
      )
      .run(
        SEEDED_SESSION_ID,
        workspace.id,
        project?.id ?? null,
        agent?.id ?? null,
        SEEDED_TITLE,
        createdAt,
        createdAt
      );
    const insertEvent = sqlite.prepare(
      `INSERT INTO session_events (session_id, seq, event_id, origin, type, payload_json, schema_version, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    sqlite.exec('BEGIN IMMEDIATE');
    for (let index = 0; index < SCROLL_EVENT_COUNT; index += 1) {
      insertEvent.run(
        SEEDED_SESSION_ID,
        index + 1,
        `perf_scroll_evt_${index + 1}`,
        'acp_live',
        'message.completed',
        JSON.stringify({
          role: 'user',
          messageId: `perf_scroll_msg_${index + 1}`,
          text: `性能滚动消息 ${index + 1}`
        }),
        1,
        new Date(baseTime + (index + 1) * 10).toISOString()
      );
    }
    sqlite.exec('COMMIT');
  } finally {
    sqlite.close();
  }
}

test.describe('CoTask M7 性能补测 @perf', () => {
  test('ACP 更新到文本上屏延迟满足 100ms + 1 帧目标', async () => {
    test.setTimeout(120_000);
    const dataDir = createIsolatedDataDir('cotask-perf-acp-latency');
    let app: ElectronApplication | undefined;
    try {
      const launched = await launchElectron(dataDir);
      app = launched.app;
      const page = launched.page;
      await resizeContent(app, 1440, 900);
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      const title = '性能基准 ACP 延迟任务';
      await createTaskAndStartSession(page, title);
      await focusMainWindow(app, page);

      await installPongBubbleMarks(page);

      const input = page.getByLabel('发送消息');
      const sendButton = page.getByRole('button', { name: '发送', exact: true });
      for (let index = 0; index < LATENCY_SAMPLES; index += 1) {
        await input.fill('ping');
        await sendButton.click();
        await expect(page.locator('[data-testid^="turn-footer-"]')).toHaveCount(index + 1, { timeout: 20_000 });
        await expect(page.locator('.session-head')).toContainText('空闲');
      }

      const marks = await page.evaluate(
        () => (globalThis as unknown as PerfMarksSurface).__cotaskPerf?.marks ?? {}
      );
      const events = await page.evaluate(async (taskTitle) => {
        const api = (
          globalThis as unknown as {
            api: {
              sessions: {
                list(): Promise<{ sessions: Array<{ id: string; title: string }> }>;
                get(input: { sessionId: string }): Promise<{ events: SessionEventForPerf[] }>;
              };
            };
          }
        ).api;
        const listed = await api.sessions.list();
        const matched = listed.sessions.find((session) => session.title === taskTitle);
        if (!matched) throw new Error('未找到性能基准会话');
        const detail = await api.sessions.get({ sessionId: matched.id });
        return detail.events;
      }, title);

      const deltaEvents = events.filter(
        (event) => event.type === 'message.delta' && event.payload.role === 'agent' && event.payload.delta === 'pong'
      );
      expect(deltaEvents.length, '每个 ping 回合应有一条 agent 文本增量事件').toBeGreaterThanOrEqual(LATENCY_SAMPLES);
      const samples = deltaEvents.slice(0, LATENCY_SAMPLES).map((event, index) => {
        const mark = marks[index];
        if (mark === undefined) throw new Error(`未记录到第 ${index + 1} 个 pong 的上屏时间`);
        return mark - Date.parse(event.createdAt);
      });
      const medianMs = median(samples);
      const maxMs = Math.max(...samples);
      console.log(
        JSON.stringify({
          metric: 'acp-update-to-screen',
          targetMs: LATENCY_TARGET_MS,
          frameBudgetMs: Math.round(FRAME_BUDGET_MS * 100) / 100,
          medianMs: Math.round(medianMs * 100) / 100,
          maxMs,
          minMs: Math.min(...samples),
          samplesMs: samples
        })
      );
      expect(samples.every((value) => value >= 0), `延迟样本不应为负：${JSON.stringify(samples)}`).toBe(true);
      expect(medianMs).toBeLessThanOrEqual(LATENCY_TARGET_MS + FRAME_BUDGET_MS);
      expect(maxMs).toBeLessThanOrEqual(LATENCY_TARGET_MS + FRAME_BUDGET_MS);
    } finally {
      await app?.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });

  test('10,000 条事件会话滚动帧率满足 ≥55fps 目标', async () => {
    test.setTimeout(180_000);
    const dataDir = createIsolatedDataDir('cotask-perf-scroll-10k');
    let app: ElectronApplication | undefined;
    try {
      const initial = await launchElectron(dataDir);
      app = initial.app;
      await expect(initial.page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await initial.app.close();
      app = undefined;
      await seedTenThousandEventSession(dataDir);

      const launched = await launchElectron(dataDir);
      app = launched.app;
      const page = launched.page;
      await resizeContent(app, 1440, 900);
      await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
      await openNav(page, '会话', '会话');
      await page.getByLabel('搜索会话').fill('性能滚动');
      await page.getByRole('button', { name: `打开会话：${SEEDED_TITLE}`, exact: true }).click();
      await expect(page.getByRole('heading', { level: 2, name: SEEDED_TITLE, exact: true })).toBeVisible();

      const earlyRows = await page.locator('.timeline .tl-row').count();
      await expect(page.locator('.timeline .tl-row')).toHaveCount(SCROLL_EVENT_COUNT, { timeout: 60_000 });
      await focusMainWindow(app, page);

      const measurement = await page.evaluate(async (durationMs) => {
        const surface = globalThis as unknown as {
          document: { querySelector(selector: string): unknown };
          requestAnimationFrame(callback: (time: number) => void): number;
          performance: { now(): number };
        };
        const timeline = surface.document.querySelector('.timeline') as {
          scrollTop: number;
          scrollHeight: number;
          clientHeight: number;
        };
        timeline.scrollTop = 0;
        await new Promise<void>((resolve) => {
          surface.requestAnimationFrame(() => resolve());
        });
        const frameIntervals: number[] = [];
        const started = surface.performance.now();
        let previous = started;
        let nextTop = 0;
        await new Promise<void>((resolve) => {
          const step = (now: number) => {
            frameIntervals.push(now - previous);
            previous = now;
            nextTop += 60;
            timeline.scrollTop = nextTop;
            if (now - started >= durationMs) {
              resolve();
              return;
            }
            surface.requestAnimationFrame(step);
          };
          surface.requestAnimationFrame(step);
        });
        const elapsedMs = previous - started;
        const sortedIntervals = [...frameIntervals].sort((a, b) => a - b);
        const p95Index = Math.min(sortedIntervals.length - 1, Math.floor(sortedIntervals.length * 0.95));
        return {
          frameCount: frameIntervals.length,
          elapsedMs,
          fps: (frameIntervals.length / elapsedMs) * 1000,
          p95FrameMs: sortedIntervals[p95Index] ?? 0,
          maxFrameMs: sortedIntervals[sortedIntervals.length - 1] ?? 0,
          longFrames: frameIntervals.filter((value) => value > 25).length,
          finalScrollTop: timeline.scrollTop,
          scrollHeight: timeline.scrollHeight,
          clientHeight: timeline.clientHeight,
          scrollCoverage: timeline.scrollTop / Math.max(1, timeline.scrollHeight)
        };
      }, SCROLL_MEASURE_MS);

      console.log(
        JSON.stringify({
          metric: 'session-10k-scroll',
          events: SCROLL_EVENT_COUNT,
          rowsBeforeWait: earlyRows,
          targetFps: SCROLL_TARGET_FPS,
          ...measurement,
          fps: Math.round(measurement.fps * 100) / 100,
          p95FrameMs: Math.round(measurement.p95FrameMs * 100) / 100,
          maxFrameMs: Math.round(measurement.maxFrameMs * 100) / 100,
          scrollCoverage: Math.round(measurement.scrollCoverage * 10000) / 10000
        })
      );
      expect(measurement.scrollHeight).toBeGreaterThan(measurement.clientHeight);
      expect(measurement.finalScrollTop).toBeGreaterThan(7_000);
      expect(measurement.fps).toBeGreaterThanOrEqual(SCROLL_TARGET_FPS);
    } finally {
      await app?.close().catch(() => {});
      cleanupDataDir(dataDir);
    }
  });
});
