import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect } from '@playwright/test';
import { startMockServices } from '../../mock-services/src/index.js';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const desktopRequire = createRequire(path.resolve(projectRoot, 'apps/desktop/package.json'));
const electronExecutablePath = desktopRequire('electron');
const mainEntry = path.resolve(projectRoot, 'apps/desktop/out/main/index.js');
const mockAgentPath = path.resolve(projectRoot, 'tests/mock-acp-agent/src/index.js');
const outputDir = path.resolve(projectRoot, 'docs/screenshots');

const VIEWPORT = { width: 1440, height: 900 };
const SCREENSHOT_OPTIONS = { animations: 'disabled', caret: 'hide' };
const APPEARANCE_STORAGE_KEY = 'cotask.appearance.v1';
const LIGHT = { mode: 'light', accent: 'jade' };
const HOUR_MS = 3_600_000;

function buildEnv(dataDir, extraEnv = {}) {
  const env = {};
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

function controlledQoderEnv(root, fixturePrefix, extra = {}) {
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows';
  const home = path.join(root, 'home');
  const appData = path.join(root, 'appdata');
  const localAppData = path.join(root, 'localappdata');
  const config = path.join(root, 'qoder-config');
  for (const dir of [home, appData, localAppData, config]) {
    mkdirSync(dir, { recursive: true });
  }
  const pathParts = [fixturePrefix, path.join(systemRoot, 'System32'), systemRoot].filter(
    (entry) => entry !== null && entry !== undefined && entry !== ''
  );
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    QODERCN_CONFIG_DIR: config,
    PATH: pathParts.join(path.delimiter),
    QODERCN_CLI_BIN: '',
    CODEBUDDY_CLI_BIN: '',
    CODEBUDDY_AUTH_FILE_PATH: '',
    CODEBUDDY_INTERNET_ENVIRONMENT: '',
    CODEBUDDY_INTERNET_ENVIROMENT: '',
    CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT: '',
    CODEBUDDY_ACP_SERVER_BIN: '',
    CODEBUDDY_IS_SANDBOX: '',
    ACC_PRODUCT_CONFIG_V3: '',
    DOUBAO_CLI_BIN: '',
    DOUBAO_CLI_UPDATE_DISABLED: '',
    COTASK_DISABLE_EXTERNAL_AGENTS_STARTUP: '1',
    COTASK_LOG_LEVEL: 'silent',
    ...extra
  };
}

function createQoderFixture(root) {
  const version = '1.2.6';
  const prefix = path.join(root, 'qoder-prefix');
  const packageRoot = path.join(prefix, 'node_modules', '@qodercn-ai', 'qoderclicn');
  const bundleDir = path.join(packageRoot, 'bundle');
  mkdirSync(bundleDir, { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@qodercn-ai/qoderclicn', version }),
    'utf8'
  );
  const logPath = path.join(root, 'qoder-invocations.log');
  const configDir = path.join(root, 'qoder-config');
  const authDir = path.join(configDir, '.auth');
  const userFile = path.join(authDir, 'user');
  mkdirSync(authDir, { recursive: true });
  writeFileSync(userFile, 'fixture-secret-user', 'utf8');
  const entryPath = path.join(bundleDir, 'qodercn-npm-dispatcher.cjs');
  writeFileSync(
    entryPath,
    [
      `const fs = require('node:fs');`,
      `const { spawn } = require('node:child_process');`,
      `const args = process.argv.slice(2);`,
      `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ args }) + '\\n');`,
      `if (args.includes('--version')) { process.stdout.write('qodercn ${version}\\n'); process.exit(0); }`,
      `if (args.includes('status')) {`,
      `  const loggedIn = fs.existsSync(${JSON.stringify(userFile)});`,
      `  process.stdout.write(JSON.stringify({ logged_in: loggedIn, username: 'fixture-account', email: 'fixture@example.test' }));`,
      `  process.exit(0);`,
      `}`,
      `if (args.includes('--acp')) {`,
      `  const env = Object.assign({}, process.env, { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1' });`,
      `  const child = spawn(process.execPath, [${JSON.stringify(mockAgentPath)}, '--profile', 'full'], { stdio: 'inherit', env });`,
      `  child.on('exit', (code) => process.exit(code ?? 0));`,
      `  process.on('SIGTERM', () => { try { child.kill(); } catch {} });`,
      `  return;`,
      `}`,
      `process.stderr.write('unexpected args: ' + args.join(' '));`,
      `process.exit(1);`
    ].join('\n'),
    'utf8'
  );
  const shimPath = path.join(prefix, 'qodercn.cmd');
  writeFileSync(
    shimPath,
    [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%dp0%\\node.exe"  "%dp0%\\node_modules\\@qodercn-ai\\qoderclicn\\bundle\\qodercn-npm-dispatcher.cjs" %*'
    ].join('\r\n'),
    'utf8'
  );
  return { prefix };
}

function createWorkBuddyScreenshotFixture(root) {
  const version = '2.192.0';
  const packageRoot = path.join(
    root,
    'workbuddy-prefix',
    'node_modules',
    '@tencent-ai',
    'codebuddy-code'
  );
  const binDir = path.join(packageRoot, 'bin');
  mkdirSync(binDir, { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@tencent-ai/codebuddy-code', version }),
    'utf8'
  );
  const entryPath = path.join(binDir, 'codebuddy');
  writeFileSync(
    entryPath,
    [
      `#!/usr/bin/env node`,
      `const args = process.argv.slice(2);`,
      `if (args.includes('--version')) { process.stdout.write('codebuddy ${version}\\n'); process.exit(0); }`,
      `process.stderr.write('unexpected workbuddy args: ' + args.join(' '));`,
      `process.exit(2);`
    ].join('\n'),
    'utf8'
  );
  const authDir = path.join(
    root,
    'home',
    'AppData',
    'Local',
    'CodeBuddyExtension',
    'Data',
    'Public',
    'auth'
  );
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, 'Tencent-Cloud.coding-copilot.info'),
    'fixture-workbuddy-login',
    'utf8'
  );
  return { entryPath };
}

function createDoubaoScreenshotFixture(root) {
  const version = '2.42.1';
  const packageRoot = path.join(
    root,
    'doubao-prefix',
    'node_modules',
    '@bytedance',
    'doubao-cli'
  );
  const scriptsDir = path.join(packageRoot, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@bytedance/doubao-cli', version }),
    'utf8'
  );
  const entryPath = path.join(scriptsDir, 'run.cjs');
  writeFileSync(
    entryPath,
    [
      `const args = process.argv.slice(2);`,
      `if (args.includes('--version')) { process.stdout.write('doubao ${version}\\n'); process.exit(0); }`,
      `if (args.includes('auth') && args.includes('status')) { process.exit(4); }`,
      `process.stderr.write('unexpected doubao args: ' + args.join(' '));`,
      `process.exit(2);`
    ].join('\n'),
    'utf8'
  );
  return { entryPath };
}

async function resizeContent(app, width, height) {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => candidate.getTitle() === 'CoTask');
      if (!win) throw new Error('main window not found');
      win.setContentSize(size.width, size.height);
    },
    { width, height }
  );
}

async function launchApp(dataDir, extraEnv) {
  const app = await electron.launch({
    executablePath: electronExecutablePath,
    args: [mainEntry],
    env: buildEnv(dataDir, extraEnv)
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => Boolean(globalThis.api?.onboarding));
  const completed = await page.evaluate((widgetEnabled) =>
    globalThis.api.onboarding.get().then(async (state) => {
      if (state.completed) return true;
      await globalThis.api.onboarding.complete({ widgetEnabled });
      return false;
    }), true);
  if (!completed) {
    await page.reload({ waitUntil: 'domcontentloaded' });
  }
  await resizeContent(app, VIEWPORT.width, VIEWPORT.height);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  return { app, page };
}

async function quitApp(app) {
  if (!app) return;
  try {
    await app.evaluate(({ app: electronApp }) => {
      electronApp.quit();
    });
  } catch {
    // 进程在回包前退出属于正常情况
  }
  await app.close().catch(() => {});
}

async function bootAt(page, appearance, hash) {
  await page.evaluate(
    async ({ storageKey, payload, nextHash }) => {
      const bridge = globalThis.api?.appearance;
      if (bridge) {
        await bridge.set(payload);
      } else {
        globalThis.localStorage.setItem(storageKey, JSON.stringify(payload));
      }
      globalThis.location.hash = nextHash;
    },
    { storageKey: APPEARANCE_STORAGE_KEY, payload: appearance, nextHash: hash }
  );
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', appearance.mode);
  await expect(html).toHaveAttribute('data-accent', appearance.accent);
  await expect(page.locator('[data-testid$="-db-indicator"]')).toContainText('数据库正常');
}

async function freezeViewport(page) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => {
    const scrollers = globalThis.document.querySelectorAll(
      '.app-content, .settings-main, .source-drawer, .timeline, .session-list'
    );
    for (const el of Array.from(scrollers)) {
      el.scrollTop = 0;
    }
    globalThis.document.activeElement?.blur();
  });
}

async function dismissToasts(page) {
  const closeButtons = page.locator('.toast-viewport .toast__close');
  let guard = 0;
  while ((await closeButtons.count()) > 0 && guard < 12) {
    await closeButtons.first().click();
    guard += 1;
  }
  await expect(page.locator('.toast-viewport .toast')).toHaveCount(0);
}

async function redactSessionPaths(page, dir) {
  await page.evaluate((value) => {
    const walker = globalThis.document.createTreeWalker(globalThis.document.body, 4);
    let node = walker.nextNode();
    while (node) {
      const text = node.textContent ?? '';
      if (text.includes(value)) {
        node.textContent = text.split(value).join('C:\\Users\\demo\\cotask-data');
      }
      node = walker.nextNode();
    }
  }, dir);
}

async function redactDrivePaths(page) {
  await page.evaluate(() => {
    const walker = globalThis.document.createTreeWalker(globalThis.document.body, 4);
    let node = walker.nextNode();
    while (node) {
      const text = node.textContent ?? '';
      const redacted = text.replace(/[A-Za-z]:\\[^\s]*/g, 'C:\\Users\\demo\\cotask');
      if (redacted !== text) {
        node.textContent = redacted;
      }
      node = walker.nextNode();
    }
  });
}

async function scrollTimelineToBottom(page) {
  await page.evaluate(() => {
    for (const el of Array.from(globalThis.document.querySelectorAll('.timeline'))) {
      el.scrollTop = el.scrollHeight;
    }
  });
}

async function capture(page, name) {
  await page.screenshot({ path: path.join(outputDir, name), ...SCREENSHOT_OPTIONS });
  console.log(`已生成 docs/screenshots/${name}`);
}

async function seedDemoWorkspace(page, { mockUrl, workspaceDir }) {
  return page.evaluate(
    async ({ mockUrl: baseUrl, workspaceDir: workspace }) => {
      const api = globalThis.api;
      const now = Date.now();
      const isoInHours = (hours) => new Date(now + hours * 3_600_000).toISOString();

      const { sources } = await api.sources.list();
      const zentao = sources.find((source) => source.pluginId === 'zentao');
      const github = sources.find((source) => source.pluginId === 'github-issues');
      if (!zentao || !github) throw new Error('默认数据源未初始化');

      await api.sources.upsert({
        sourceId: zentao.id,
        config: {
          baseUrl: `${baseUrl}/zentao/api.php/v1`,
          authMode: 'password',
          account: 'mock-user',
          executionId: '1',
          pageSize: 20
        },
        secrets: { password: 'mock-pass' },
        allowLoopback: true
      });
      await api.sources.upsert({
        sourceId: github.id,
        config: {
          baseUrl: `${baseUrl}/github`,
          owner: 'acme',
          repo: 'cotask-demo',
          includePullRequests: false,
          perPage: 20
        },
        secrets: { token: 'ghp_mocktoken' },
        allowLoopback: true
      });

      const zentaoSync = await api.sources.sync({ sourceId: zentao.id });
      const githubSync = await api.sources.sync({ sourceId: github.id });

      const { items } = await api.inbox.list({ includeIgnored: true });
      const byExternalId = new Map(items.map((item) => [item.externalId, item]));

      const transition = async (taskId, input) => {
        const result = await api.tasks.transition({ taskId, ...input });
        return result.task;
      };
      const convert = async (externalId, patch, actions = []) => {
        const item = byExternalId.get(externalId);
        if (!item) throw new Error(`收件箱缺少事项 ${externalId}`);
        const converted = await api.inbox.convert({ itemId: item.id, ...patch });
        let task = converted.task;
        for (const action of actions) {
          task = await transition(task.id, action);
        }
        return task;
      };

      await convert('zentao:task:101', {
        priority: 'medium',
        assigneeAgentId: 'agent_mock',
        dueAt: isoInHours(30)
      });
      await convert(
        'zentao:task:102',
        { priority: 'high', assigneeAgentId: 'agent_mock', dueAt: isoInHours(40) },
        [{ action: 'start' }, { action: 'submit_acceptance' }]
      );
      await convert(
        'zentao:task:104',
        { priority: 'medium', assigneeAgentId: 'agent_mock' },
        [{ action: 'start' }, { action: 'submit_acceptance' }, { action: 'accept' }]
      );
      await convert('zentao:task:105', { priority: 'low' }, [{ action: 'cancel' }]);
      await convert('github:1002', {
        priority: 'high',
        assigneeAgentId: 'agent_mock',
        dueAt: isoInHours(5)
      });
      await convert(
        'github:1004',
        { priority: 'medium', assigneeAgentId: 'agent_mock', dueAt: isoInHours(20) },
        [{ action: 'start' }, { action: 'submit_acceptance' }]
      );
      await convert(
        'zentao:task:107',
        { priority: 'medium', assigneeAgentId: 'agent_mock' },
        [
          { action: 'start' },
          {
            action: 'block',
            blockReason: 'question',
            reason: '请确认迭代评审的时间安排与参与人'
          }
        ]
      );

      const liveCreated = await api.tasks.create({
        title: '整理本周评审记录',
        description: '汇总本周评审会纪要，提取待办清单并写入结果文件。',
        priority: 'medium',
        assigneeAgentId: 'agent_mock'
      });
      const liveTaskId = liveCreated.task.id;
      const prompt = '请整理本周评审记录，并将待办清单写入结果文件';
      const started = await api.sessions.start({
        taskId: liveTaskId,
        agentId: 'agent_mock',
        cwd: workspace
      });
      const session = started.session;
      await api.sessions.send({ sessionId: session.id, text: prompt });

      let liveTask = null;
      for (let attempt = 0; attempt < 80; attempt += 1) {
        const detail = await api.tasks.get({ taskId: liveTaskId });
        if (detail.task.status === 'waiting_user' && detail.task.blockReason === 'permission') {
          liveTask = detail.task;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (!liveTask) throw new Error('mock ACP 会话未进入权限等待状态');

      await api.tasks.create({
        title: '起草迭代评审纪要模板',
        description: '为每轮迭代评审准备统一纪要模板，包含结论、风险与待办。',
        priority: 'low',
        sourceType: 'nl',
        sourceRef: { kind: 'nl', captureMethod: 'nl', draftId: 'readme-draft-001' },
        createdBy: { type: 'user', via: 'nl', captureMethod: 'nl' }
      });
      await api.tasks.create({
        title: '拆分权限模式验收清单',
        description: '把只读、自动编辑与完全授权三档权限的验收步骤拆成可勾选项。',
        priority: 'medium',
        assigneeAgentId: 'agent_mock',
        sourceType: 'nl',
        sourceRef: { kind: 'nl', captureMethod: 'nl', draftId: 'readme-draft-002' },
        createdBy: { type: 'user', via: 'nl', captureMethod: 'nl' }
      });

      const archived = await api.tasks.create({
        title: '归档上周评审记录',
        description: '将上周评审纪要与结论同步到项目知识库并归档。',
        priority: 'medium',
        assigneeAgentId: 'agent_mock'
      });
      await transition(archived.task.id, { action: 'complete_manually' });

      return { liveSessionId: session.id, zentaoSync, githubSync };
    },
    { mockUrl, workspaceDir }
  );
}

function seedUsageData(dataDir, liveSessionId, workspaceDir) {
  const Database = desktopRequire('better-sqlite3');
  const db = new Database(path.join(dataDir, 'cotask.db'));
  try {
    const workspace = db.prepare('SELECT id FROM workspaces LIMIT 1').get();
    const project = db
      .prepare('SELECT id FROM projects WHERE workspace_id = ? ORDER BY id LIMIT 1')
      .get(workspace?.id);
    const agent = db
      .prepare('SELECT id FROM agents WHERE workspace_id = ? ORDER BY id LIMIT 1')
      .get(workspace?.id);
    if (!workspace || !project || !agent) {
      throw new Error('数据库缺少默认工作区、项目或智能体');
    }
    const workspaceId = workspace.id;
    const projectId = project.id;
    const agentId = agent.id;
    const now = new Date();
    const nowIso = now.toISOString();
    const isoOffset = (ms) => new Date(now.getTime() - ms).toISOString();
    const localAt = (dayOffset, hour, minute) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayOffset, hour, minute, 0, 0).toISOString();

    const insertSession = db.prepare(
      'INSERT INTO sessions (id, workspace_id, project_id, agent_id, title, origin, status, created_at, updated_at, cwd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const insertPrice = db.prepare(
      `INSERT INTO model_prices (
        id, provider, model, currency, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,
        effective_from, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertUsage = db.prepare(
      `INSERT INTO usage_records (
        id, workspace_id, agent_id, session_id, project_id, source, kind, purpose, turn_id, provider, model, currency,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, thought_tokens, total_tokens,
        cost_amount, cost_source, context_used, context_size, duration_ms, ttft_ms, stop_reason, status,
        recorded_at, schema_version, raw_json
      ) VALUES (
        @id, @workspaceId, @agentId, @sessionId, @projectId, @source, @kind, @purpose, @turnId, @provider, @model, @currency,
        @inputTokens, @outputTokens, @cacheReadTokens, @cacheWriteTokens, @thoughtTokens, @totalTokens,
        @costAmount, @costSource, @contextUsed, @contextSize, @durationMs, @ttftMs, @stopReason, @status,
        @recordedAt, 1, @rawJson
      )`
    );

    const base = {
      workspaceId,
      agentId,
      projectId,
      sessionId: null,
      source: 'acp_host',
      kind: 'turn_meta',
      purpose: null,
      turnId: null,
      provider: null,
      model: null,
      currency: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      thoughtTokens: null,
      totalTokens: null,
      costAmount: null,
      costSource: 'none',
      contextUsed: null,
      contextSize: null,
      durationMs: 1200,
      ttftMs: 240,
      stopReason: 'end_turn',
      status: 'ok',
      recordedAt: null,
      rawJson: null
    };

    const seededSessions = [
      { id: 'readme_session_login', title: '登录页白屏排查', createdMs: 5 * HOUR_MS, updatedMs: 3 * HOUR_MS },
      { id: 'readme_session_tests', title: '回归测试用例梳理', createdMs: 28 * HOUR_MS, updatedMs: 26 * HOUR_MS },
      { id: 'readme_session_board', title: '看板加载性能分析', createdMs: 52 * HOUR_MS, updatedMs: 50 * HOUR_MS },
      { id: 'readme_session_plan', title: '迭代排期核对', createdMs: 76 * HOUR_MS, updatedMs: 74 * HOUR_MS },
      { id: 'readme_session_notes', title: '发布说明校对', createdMs: 100 * HOUR_MS, updatedMs: 98 * HOUR_MS }
    ];

    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM usage_records').run();
      db.prepare('DELETE FROM model_prices').run();
      db.prepare("UPDATE sessions SET status = 'closed' WHERE status NOT IN ('closed', 'error')").run();

      for (const session of seededSessions) {
        insertSession.run(
          session.id,
          workspaceId,
          projectId,
          agentId,
          session.title,
          'local',
          'closed',
          isoOffset(session.createdMs),
          isoOffset(session.updatedMs),
          workspaceDir
        );
      }

      insertPrice.run('readme_price_gpt41', 'OpenAI', 'gpt-4.1', 'USD', 2, 8, 0.5, 0.25, '2020-01-01', nowIso);
      insertPrice.run(
        'readme_price_deepseek',
        'DeepSeek',
        'deepseek-chat',
        'USD',
        0.27,
        1.1,
        0.07,
        0,
        '2020-01-01',
        nowIso
      );
      insertPrice.run('readme_price_qwen', '通义千问', 'qwen3-max', 'USD', 1.2, 6, 0.24, 0, '2020-01-01', nowIso);

      const sessionIds = [liveSessionId, ...seededSessions.map((session) => session.id)];
      const models = [
        { model: 'gpt-4.1', provider: 'OpenAI' },
        { model: 'deepseek-chat', provider: 'DeepSeek' },
        { model: 'qwen3-max', provider: '通义千问' }
      ];
      const turnDays = [0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 5, 5, 5, 6, 6, 6];
      const missingTokenTurns = new Set([8, 19]);

      for (let index = 0; index < turnDays.length; index += 1) {
        const model = models[index % models.length];
        const sessionId = sessionIds[index % sessionIds.length];
        const status = index === 5 || index === 13 ? 'failed' : index === 21 ? 'cancelled' : 'ok';
        const durationMs = 1400 + ((index * 613) % 5200);
        const ttftMs = status === 'ok' ? 180 + ((index * 97) % 520) : null;
        const recordedAt = localAt(turnDays[index], 9 + (index % 8), (index * 17) % 60);
        const turnId = `readme_turn_${index}`;

        insertUsage.run({
          ...base,
          id: `readme_turn_meta_${index}`,
          sessionId,
          turnId,
          provider: model.provider,
          model: model.model,
          durationMs,
          ttftMs,
          stopReason: status === 'ok' ? 'end_turn' : status === 'failed' ? 'refusal' : 'cancelled',
          status,
          recordedAt,
          rawJson: JSON.stringify({
            contextObserved: ![3, 14, 22].includes(index),
            toolCallCount: (index % 3) + 1,
            permissionRequestCount: index % 4 === 0 ? 1 : 0
          })
        });

        if (!missingTokenTurns.has(index)) {
          const input = 1800 + ((index * 211) % 3200);
          const output = 420 + ((index * 137) % 1100);
          const cacheRead = 600 + ((index * 89) % 900);
          const cacheWrite = index % 5 === 0 ? 120 : 0;
          const thought = 80 + ((index * 31) % 260);
          insertUsage.run({
            ...base,
            id: `readme_turn_tokens_${index}`,
            sessionId,
            turnId,
            source: 'acp_token_usage_draft',
            kind: 'llm_call',
            purpose: 'session_turn',
            provider: model.provider,
            model: model.model,
            inputTokens: input,
            outputTokens: output,
            cacheReadTokens: cacheRead,
            cacheWriteTokens: cacheWrite,
            thoughtTokens: thought,
            totalTokens: input + output + cacheRead + cacheWrite + thought,
            durationMs: 0,
            ttftMs: null,
            stopReason: null,
            status: 'ok',
            recordedAt
          });
        }
      }

      const assistantRows = [
        { id: 'readme_app_llm_1', day: 0, hour: 9, minute: 5, status: 'ok', durationMs: 620, input: 380, output: 132, total: 512, ttftMs: 180, stopReason: 'end_turn' },
        { id: 'readme_app_llm_2', day: 0, hour: 14, minute: 2, status: 'failed', durationMs: 1450, input: null, output: null, total: null, ttftMs: null, stopReason: 'error' },
        { id: 'readme_app_llm_3', day: 1, hour: 10, minute: 15, status: 'ok', durationMs: 540, input: 360, output: 128, total: 488, ttftMs: 160, stopReason: 'end_turn' },
        { id: 'readme_app_llm_4', day: 3, hour: 11, minute: 40, status: 'ok', durationMs: 710, input: 450, output: 156, total: 606, ttftMs: 205, stopReason: 'end_turn' }
      ];
      for (const row of assistantRows) {
        const hasTokens = row.input !== null;
        insertUsage.run({
          ...base,
          id: row.id,
          agentId: null,
          sessionId: null,
          source: 'app_llm',
          kind: 'llm_call',
          purpose: 'task_draft',
          provider: 'OpenAI',
          model: 'gpt-4.1',
          inputTokens: row.input,
          outputTokens: row.output,
          cacheReadTokens: hasTokens ? 0 : null,
          cacheWriteTokens: hasTokens ? 0 : null,
          thoughtTokens: hasTokens ? 0 : null,
          totalTokens: row.total,
          durationMs: row.durationMs,
          ttftMs: row.ttftMs,
          stopReason: row.stopReason,
          status: row.status,
          recordedAt: localAt(row.day, row.hour, row.minute)
        });
      }

      const snapshotAmounts = [0.42, 0.84, 0.62, 0.95, 0.48, 0.35];
      for (let index = 0; index < sessionIds.length; index += 1) {
        const model = models[index % models.length];
        insertUsage.run({
          ...base,
          id: `readme_snapshot_${index}`,
          sessionId: sessionIds[index],
          source: 'acp_usage_update',
          kind: 'session_snapshot',
          provider: model.provider,
          model: model.model,
          currency: 'USD',
          costAmount: snapshotAmounts[index],
          costSource: 'agent_reported',
          contextUsed: 18_600 + index * 6_400,
          contextSize: 128_000,
          durationMs: null,
          ttftMs: null,
          stopReason: null,
          status: 'ok',
          recordedAt: index === 0 ? isoOffset(10 * 60_000) : localAt(index, 16, 30),
          rawJson: JSON.stringify({ contextObserved: true })
        });
      }

      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

let mock = null;
let app = null;
const runRoot = mkdtempSync(path.join(tmpdir(), 'cotask-readme-shots-'));
const dataDir = path.join(runRoot, 'data');
const fixtureRoot = path.join(runRoot, 'qoder');
const workspaceDir = path.join(dataDir, 'workspace', 'cotask-demo');
mkdirSync(outputDir, { recursive: true });
mkdirSync(workspaceDir, { recursive: true });

try {
  mock = await startMockServices({ port: 0, log: false });
  const fixture = createQoderFixture(fixtureRoot);
  const workbuddyFixture = createWorkBuddyScreenshotFixture(fixtureRoot);
  const doubaoFixture = createDoubaoScreenshotFixture(fixtureRoot);
  const extraEnv = controlledQoderEnv(fixtureRoot, fixture.prefix, {
    CODEBUDDY_CLI_BIN: workbuddyFixture.entryPath,
    DOUBAO_CLI_BIN: doubaoFixture.entryPath,
    COTASK_LLM_BASE_URL: `${mock.url}/llm/v1`,
    COTASK_LLM_API_KEY: 'llm-valid-key',
    COTASK_LLM_MODEL: 'gpt-4.1'
  });

  const first = await launchApp(dataDir, extraEnv);
  app = first.app;
  const page = first.page;

  const seeded = await seedDemoWorkspace(page, { mockUrl: mock.url, workspaceDir });
  if (seeded.zentaoSync.stored !== 7) {
    throw new Error(`禅道同步入库数量异常：${seeded.zentaoSync.stored}`);
  }
  if (seeded.githubSync.stored !== 5) {
    throw new Error(`GitHub 同步入库数量异常：${seeded.githubSync.stored}`);
  }

  await bootAt(page, LIGHT, '#/overview');
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  await expect(page.locator('[data-testid="llm-status"]')).toContainText('模型已配置', { timeout: 15_000 });
  await expect(page.locator('.need-row')).toHaveCount(4, { timeout: 15_000 });
  await expect(page.locator('[data-testid="metric-needs"] .metric-card__value')).toContainText('4');
  await expect(page.locator('[data-testid="metric-todo"] .metric-card__value')).toContainText('4');
  await expect(page.locator('[data-testid="metric-in-progress"] .metric-card__value')).toContainText('2');
  await expect(page.locator('[data-testid="metric-due-soon"] .metric-card__value')).toContainText('4');
  await expect(page.locator('[data-testid="metric-unread"] .metric-card__value')).toContainText('5');
  await expect(page.locator('.mini-task')).toHaveCount(2);
  await expect(page.locator('.mini-todo')).toHaveCount(4);
  await expect(page.getByText('还有 2 项', { exact: false })).toBeVisible();
  await dismissToasts(page);
  await redactDrivePaths(page);
  await freezeViewport(page);
  await capture(page, 'overview.png');

  await page.locator('[aria-label="一句话描述任务"]').fill('明天前整理本周评审待办，并同步给评审人');
  await page.getByRole('button', { name: '解析为草稿', exact: true }).click();
  await expect(page.locator('[data-testid="draft-source"]')).toContainText('模型草稿', { timeout: 15_000 });
  await expect(page.locator('[aria-label="草稿标题"]')).toHaveValue('整理本周评审待办');
  await expect(page.locator('.capture-draft')).toContainText('尚未创建；所有字段可修改后确认');
  await freezeViewport(page);
  await capture(page, 'quick-capture.png');

  await bootAt(page, LIGHT, '#/tasks');
  await expect(page.getByRole('heading', { level: 1, name: '任务', exact: true })).toBeVisible();
  await expect(page.getByTestId('task-board')).toBeVisible();
  await expect(page.locator('.task-card')).toHaveCount(11);
  await expect(page.locator('.board-col[data-status="todo"] .task-card')).toHaveCount(4);
  await expect(page.locator('.board-col[data-status="in_progress"] .task-card')).toHaveCount(2);
  await expect(page.locator('.board-col[data-status="waiting_acceptance"] .task-card')).toHaveCount(2);
  await expect(page.locator('.board-col[data-status="done"] .task-card')).toHaveCount(2);
  await expect(page.locator('.board-col[data-status="canceled"] .task-card')).toHaveCount(1);
  await dismissToasts(page);
  await redactDrivePaths(page);
  await freezeViewport(page);
  await capture(page, 'tasks-board.png');

  await bootAt(page, LIGHT, `#/sessions?session=${encodeURIComponent(seeded.liveSessionId)}`);
  await expect(
    page.getByRole('heading', { level: 2, name: '整理本周评审记录', exact: true })
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('session-view')).toBeVisible();
  const permissionCard = page.locator('[data-testid^="permission-card-"][data-status="pending"]');
  await expect(permissionCard).toBeVisible({ timeout: 20_000 });
  await expect(permissionCard).toContainText('写入 mock-agent-output.txt');
  await expect(
    page.locator('.tl-bubble--agent').filter({
      hasText: 'mock agent 收到消息：请整理本周评审记录，并将待办清单写入结果文件'
    })
  ).toBeVisible();
  await dismissToasts(page);
  await redactSessionPaths(page, dataDir);
  await redactDrivePaths(page);
  await freezeViewport(page);
  await scrollTimelineToBottom(page);
  await capture(page, 'session-permission.png');

  await bootAt(page, LIGHT, '#/inbox');
  await expect(page.getByRole('heading', { level: 1, name: '收件箱', exact: true })).toBeVisible();
  await expect(page.locator('.source-strip .source-card')).toHaveCount(2);
  await expect(page.locator('.inbox-item')).toHaveCount(12);
  await expect(page.locator('.inbox-item[data-status="unread"]')).toHaveCount(5);
  await dismissToasts(page);
  await redactDrivePaths(page);
  await freezeViewport(page);
  await capture(page, 'inbox.png');

  await bootAt(page, LIGHT, '#/agents');
  await expect(page.getByRole('heading', { level: 1, name: '智能体', exact: true })).toBeVisible();
  await expect(page.getByTestId('preset-agent-card-preset-weekly')).toBeVisible();
  await expect(page.getByTestId('preset-agent-card-preset-requirements')).toBeVisible();
  await expect(page.getByTestId('preset-agent-card-preset-review')).toBeVisible();
  await dismissToasts(page);
  await redactDrivePaths(page);
  await freezeViewport(page);
  await capture(page, 'agents.png');

  await bootAt(page, LIGHT, '#/settings');
  await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
  await expect(page.getByTestId('settings-panel-appearance')).toBeVisible();
  await expect(page.getByTestId('accent-option-jade')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('settings-db-indicator')).toContainText('数据库正常');
  await dismissToasts(page);
  await redactDrivePaths(page);
  await freezeViewport(page);
  await capture(page, 'settings-appearance.png');

  await bootAt(page, LIGHT, '#/settings');
  await expect(page.getByRole('heading', { level: 1, name: '设置', exact: true })).toBeVisible();
  await page.getByTestId('settings-nav-external').click();
  await expect(page.getByTestId('settings-panel-external')).toBeVisible();
  await expect(page.getByTestId('external-agents-panel')).toBeVisible();
  const qoderCard = page.getByTestId('external-agent-card-qoder-cn');
  await expect(qoderCard).toBeVisible();
  await expect(page.getByTestId('external-status-qoder-cn')).toHaveText('已就绪', { timeout: 15_000 });
  await expect(page.getByTestId('external-installed-count')).toHaveText('3', { timeout: 15_000 });
  const workbuddyCard = page.getByTestId('external-agent-card-workbuddy');
  await expect(workbuddyCard).toBeVisible();
  await expect(workbuddyCard).toContainText('WorkBuddy');
  await expect(workbuddyCard).toContainText('2.192.0');
  await expect(page.getByTestId('external-status-workbuddy')).toHaveText('已就绪', { timeout: 15_000 });
  const doubaoCard = page.getByTestId('external-agent-card-doubao');
  await expect(doubaoCard).toBeVisible();
  await expect(doubaoCard).toContainText('Doubao');
  await expect(doubaoCard).toContainText('2.42.1');
  await expect(page.getByTestId('external-status-doubao')).toHaveText('需要登录', { timeout: 15_000 });
  await expect(page.getByTestId('external-agent-terminal-login-doubao')).toContainText('doubao login');
  await expect(page.getByTestId('external-agents-redetect')).toBeEnabled({ timeout: 15_000 });
  const toggle = qoderCard.getByTestId('external-agent-toggle-qoder-cn');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(qoderCard.locator('#external-agent-body-qoder-cn')).toBeVisible();
  await expect(qoderCard.locator('#external-agent-body-qoder-cn')).toContainText('CLI 路径');
  await dismissToasts(page);
  await redactDrivePaths(page);
  await freezeViewport(page);
  await capture(page, 'external-agents.png');

  await bootAt(page, LIGHT, '#/overview');
  await expect(page.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  await expect(page.locator('.need-row')).toHaveCount(4, { timeout: 15_000 });
  await freezeViewport(page);
  await page.getByRole('button', { name: '预览待办窗', exact: true }).click();
  const widgetDialog = page.getByTestId('widget-preview-dialog');
  await expect(widgetDialog).toBeVisible();
  const widgetFrame = page.getByTestId('widget-preview-frame');
  await expect(widgetFrame).toBeVisible();
  await expect(widgetFrame).toHaveAttribute('data-folded', 'false');
  await expect
    .poll(async () => {
      const box = await widgetFrame.boundingBox();
      return box ? `${Math.round(box.width)}x${Math.round(box.height)}` : '';
    })
    .toBe('340x460');
  await widgetFrame.screenshot({ path: path.join(outputDir, 'widget-todo.png'), ...SCREENSHOT_OPTIONS });
  console.log('已生成 docs/screenshots/widget-todo.png');

  await quitApp(app);
  app = null;

  seedUsageData(dataDir, seeded.liveSessionId, workspaceDir);

  const second = await launchApp(dataDir, extraEnv);
  app = second.app;
  const statsPage = second.page;
  await bootAt(statsPage, LIGHT, '#/overview?view=stats');
  await expect(statsPage.getByRole('heading', { level: 1, name: '总览', exact: true })).toBeVisible();
  await expect(statsPage.locator('.stats-view')).toBeVisible();
  await expect(statsPage.locator('.stats-view')).not.toContainText('暂无用量记录');
  await expect(statsPage.locator('.kpi-card').filter({ hasText: '总回合数' })).toContainText('28');
  await expect(statsPage.locator('.kpi-card').filter({ hasText: '已上报 Token' })).toContainText('明细覆盖');
  await expect(statsPage.getByRole('heading', { level: 2, name: '按日 Token 趋势', exact: true })).toBeVisible();
  await expect(statsPage.locator('.trend')).toBeVisible();
  await expect(statsPage.locator('.assistant-grid')).toBeVisible();
  await dismissToasts(statsPage);
  await redactDrivePaths(statsPage);
  await freezeViewport(statsPage);
  await capture(statsPage, 'usage-stats.png');

  await quitApp(app);
  app = null;
  await mock.close();
  mock = null;
  console.log(`README 截图已全部生成：${outputDir}`);
} catch (error) {
  console.error('生成 README 截图失败：', error);
  process.exitCode = 1;
} finally {
  if (app) await quitApp(app);
  if (mock) await mock.close().catch(() => {});
  try {
    rmSync(runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows 下 SQLite 句柄释放可能稍有延迟，临时目录清理失败不影响截图产物。
  }
}
