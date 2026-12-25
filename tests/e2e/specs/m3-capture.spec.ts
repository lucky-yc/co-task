import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { cleanupDataDir, createIsolatedDataDir, launchElectron } from './support/launch';

interface CapturedLlmRequest {
  url: string;
  authorization: string | undefined;
  body: {
    model?: string;
    temperature?: number;
    messages?: Array<{ role: string; content: string }>;
  };
  userPayload?: {
    text?: string;
    currentTime?: string;
    timezone?: string;
    projects?: Array<{ id: string; name: string }>;
    agents?: Array<{ id: string; name: string; description: string | null }>;
  };
}

interface MockLlmServer {
  baseUrl: string;
  requests: CapturedLlmRequest[];
  close: () => Promise<void>;
}

type MockMode = 'ok' | 'fail';

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf-8');
}

async function startMockLlm(mode: MockMode, delayMs = 0): Promise<MockLlmServer> {
  const requests: CapturedLlmRequest[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      const rawBody = await readBody(request);
      let parsedBody: CapturedLlmRequest['body'];
      try {
        parsedBody = JSON.parse(rawBody) as CapturedLlmRequest['body'];
      } catch {
        parsedBody = {};
      }
      let userPayload: CapturedLlmRequest['userPayload'];
      const userMessage = parsedBody.messages?.find((message) => message.role === 'user');
      if (userMessage) {
        try {
          userPayload = JSON.parse(userMessage.content) as CapturedLlmRequest['userPayload'];
        } catch {
          userPayload = undefined;
        }
      }
      requests.push({
        url: request.url ?? '',
        authorization: request.headers.authorization,
        body: parsedBody,
        ...(userPayload ? { userPayload } : {})
      });
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      if (mode === 'fail') {
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'mock llm failure' } }));
        return;
      }
      const projectId = userPayload?.projects?.[0]?.id ?? null;
      const content = {
        title: '模型整理评审材料',
        description: '由 mock LLM 生成的草稿说明',
        priority: 'high',
        dueAt: '2027-01-02T02:00:00.000Z',
        projectId,
        suggestedAgentId: 'agent_mock',
        acceptanceCriteria: ['有明确结论', '有负责人'],
        subtasks: ['收集材料', '同步进度'],
        confidence: 'high',
        hints: ['模型建议：先确认范围']
      };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          id: 'chatcmpl-e2e',
          model: 'mock-model-e2e',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: JSON.stringify(content) },
              finish_reason: 'stop'
            }
          ],
          usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 }
        })
      );
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      })
  };
}

async function listTasks(page: Page): Promise<Array<Record<string, unknown>>> {
  return page.evaluate(async () => {
    const api = (
      globalThis as unknown as {
        api: { tasks: { list(): Promise<{ tasks: Array<Record<string, unknown>> }> } };
      }
    ).api;
    const result = await api.tasks.list();
    return result.tasks;
  });
}

async function fillQuickCapture(page: Page, text: string): Promise<void> {
  await page.getByLabel('一句话描述任务').fill(text);
  await page.getByRole('button', { name: '解析为草稿', exact: true }).click();
}

async function createDraft(page: Page): Promise<void> {
  await expect(page.getByTestId('draft-source')).toBeVisible();
  await page.getByRole('button', { name: '创建任务', exact: true }).click();
  await expect(page.getByTestId('draft-source')).toBeHidden();
}

async function expectTaskAppearsEverywhere(page: Page, title: string): Promise<void> {
  await expect(page.locator('[data-testid="metric-todo"] .metric-card__value')).toHaveText('1');
  const panel = page.getByRole('region', { name: '桌面待办' });
  await expect(panel).toContainText('1 项未完成');
  await expect(panel.locator('.mini-todo__title').filter({ hasText: title })).toBeVisible();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
  const card = page.locator('.board-col[data-status="todo"] .task-card').filter({ hasText: title });
  await expect(card).toBeVisible();
  await expect(card).toContainText('自然语言');
}

test.describe('M3 一句话创建与降级', () => {
  let app: ElectronApplication | undefined;
  let dataDir = '';
  let server: MockLlmServer | undefined;
  const pageErrors: string[] = [];

  test.afterEach(async () => {
    await app?.close().catch(() => {});
    app = undefined;
    if (server) {
      await server.close();
      server = undefined;
    }
    if (dataDir) {
      cleanupDataDir(dataDir);
      dataDir = '';
    }
    pageErrors.length = 0;
  });

  test('未配置模型时用本地规则草稿创建任务并同步总览/看板', async () => {
    dataDir = createIsolatedDataDir('cotast-e2e-m3-fallback');
    const launched = await launchElectron(dataDir);
    app = launched.app;
    const page = launched.page;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await expect(page.getByTestId('llm-status')).toContainText('未配置模型');
    await expect(page.locator('[data-testid="metric-todo"] .metric-card__value')).toHaveText('0');

    await fillQuickCapture(page, '明天 10:00 写周报 @默认项目 !高');
    await expect(page.getByTestId('draft-source')).toContainText('本地降级草稿');
    await expect(page.getByTestId('draft-hints')).toContainText('未配置模型');
    await expect(page.getByLabel('草稿标题')).toHaveValue('写周报');
    await expect(page.getByLabel('草稿优先级')).toHaveValue('high');
    await expect(page.getByLabel('草稿项目')).toHaveValue(/proj_/);
    await expect(page.getByLabel('草稿截止时间')).not.toHaveValue('');

    await createDraft(page);
    await expect(page.getByText('已创建任务「写周报」，放入「未执行」')).toBeVisible();
    await expectTaskAppearsEverywhere(page, '写周报');

    const tasks = await listTasks(page);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      title: '写周报',
      priority: 'high',
      status: 'todo',
      sourceType: 'nl',
      createdBy: { type: 'user', captureMethod: 'nl' }
    });
    expect(tasks[0]?.['sourceRef']).toMatchObject({ captureMethod: 'nl', llmSource: 'fallback' });
    expect(typeof tasks[0]?.['dueAt']).toBe('string');
    expect(tasks[0]?.['projectId']).toMatch(/^proj_/);
    expect(pageErrors).toEqual([]);
  });

  test('配置模型时发送最小上下文并创建 LLM 草稿任务', async () => {
    server = await startMockLlm('ok');
    dataDir = createIsolatedDataDir('cotast-e2e-m3-llm');
    const launched = await launchElectron(dataDir, {
      COTAST_LLM_BASE_URL: server.baseUrl,
      COTAST_LLM_API_KEY: 'e2e-llm-key',
      COTAST_LLM_MODEL: 'mock-model-e2e',
      COTAST_LLM_TIMEOUT_MS: '2000'
    });
    app = launched.app;
    const page = launched.page;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
    await expect(page.getByTestId('llm-status')).toContainText('模型已配置：mock-model-e2e');
    await expect(page.getByTestId('llm-status')).toContainText('2000ms 超时');

    await fillQuickCapture(page, '明天整理评审材料 @默认项目');
    await expect(page.getByTestId('draft-source')).toContainText('模型草稿');
    await expect(page.getByLabel('草稿标题')).toHaveValue('模型整理评审材料');
    await expect(page.getByLabel('草稿描述')).toHaveValue('由 mock LLM 生成的草稿说明');
    await expect(page.getByLabel('草稿验收标准')).toHaveValue('有明确结论\n有负责人');
    await expect(page.getByLabel('草稿子任务')).toHaveValue('收集材料\n同步进度');
    await expect(page.getByTestId('draft-hints')).toContainText('模型建议：先确认范围');
    await expect(page.getByLabel('草稿智能体')).toHaveValue('agent_mock');
    await expect(page.getByLabel('草稿项目')).toHaveValue(/proj_/);

    expect(server.requests).toHaveLength(1);
    const request = server.requests[0]!;
    expect(request.url).toBe('/v1/chat/completions');
    expect(request.authorization).toBe('Bearer e2e-llm-key');
    expect(request.body.model).toBe('mock-model-e2e');
    expect(request.userPayload?.text).toBe('明天整理评审材料 @默认项目');
    expect(Object.keys(request.userPayload ?? {}).sort()).toEqual([
      'agents',
      'currentTime',
      'projects',
      'text',
      'timezone'
    ]);
    expect(request.userPayload?.projects).toEqual([{ id: expect.stringMatching(/^proj_/), name: '默认项目' }]);
    expect(request.userPayload?.agents?.[0]).toMatchObject({ id: 'agent_mock', name: '本地 Mock ACP 智能体' });

    await createDraft(page);
    await expect(page.getByText('已创建任务「模型整理评审材料」，放入「未执行」')).toBeVisible();
    await expectTaskAppearsEverywhere(page, '模型整理评审材料');

    const tasks = await listTasks(page);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      title: '模型整理评审材料',
      description: '由 mock LLM 生成的草稿说明\n\n子任务：\n- 收集材料\n- 同步进度',
      priority: 'high',
      dueAt: '2027-01-02T02:00:00.000Z',
      assigneeAgentId: 'agent_mock',
      acceptanceCriteria: ['有明确结论', '有负责人'],
      createdBy: { type: 'user', captureMethod: 'nl' }
    });
    expect(tasks[0]?.['sourceRef']).toMatchObject({
      captureMethod: 'nl',
      llmSource: 'llm',
      subtasks: ['收集材料', '同步进度']
    });
    expect(pageErrors).toEqual([]);
  });

  test('模型失败时自动降级为本地草稿并可创建任务', async () => {
    server = await startMockLlm('fail');
    dataDir = createIsolatedDataDir('cotast-e2e-m3-fail');
    const launched = await launchElectron(dataDir, {
      COTAST_LLM_BASE_URL: server.baseUrl,
      COTAST_LLM_API_KEY: 'e2e-llm-key',
      COTAST_LLM_MODEL: 'mock-model-e2e'
    });
    app = launched.app;
    const page = launched.page;
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();

    await fillQuickCapture(page, '明天交周报 !高 @默认项目');
    await expect(page.getByTestId('draft-source')).toContainText('本地降级草稿');
    await expect(page.getByTestId('draft-hints')).toContainText('HTTP 500');
    await expect(page.getByLabel('草稿标题')).toHaveValue('交周报');
    await page.getByLabel('草稿标题').fill('降级后的周报任务');
    await createDraft(page);
    await expect(page.getByText('已创建任务「降级后的周报任务」，放入「未执行」')).toBeVisible();
    await expectTaskAppearsEverywhere(page, '降级后的周报任务');

    const tasks = await listTasks(page);
    expect(tasks[0]?.['sourceRef']).toMatchObject({ captureMethod: 'nl', llmSource: 'fallback' });
    expect(pageErrors).toEqual([]);
  });
});
