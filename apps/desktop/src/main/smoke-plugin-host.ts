import { app, utilityProcess, type UtilityProcess } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface PluginSyncResult {
  items: Array<{ externalId: string; sourceId: string; fingerprint: string; updatedAt: string }>;
  dedupedCount: number;
  duplicates: number;
  hasMore: boolean;
  nextCursor?: string;
  pages: number;
}

interface WorkerError {
  code: string;
  message: string;
  retryAfterMs?: number;
  status?: number;
}

interface CheckRecord {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const ENV_WHITELIST = [
  'PATH',
  'Path',
  'SYSTEMROOT',
  'SystemRoot',
  'WINDIR',
  'windir',
  'TEMP',
  'TMP',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'ComSpec',
  'COMSPEC',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'LANG',
  'LC_ALL',
  'TZ'
];

function cleanEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ENV_WHITELIST) {
    const value = process.env[key];
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

class WorkerClient {
  private readonly child: UtilityProcess;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private nextId = 1;
  private readonly stderr: string[] = [];

  private readonly allowLoopbackForTests: boolean;

  constructor(moduleName: string, options: { allowLoopbackForTests?: boolean } = {}) {
    this.allowLoopbackForTests = options.allowLoopbackForTests === true;
    this.child = utilityProcess.fork(join(__dirname, 'workers', moduleName), [], {
      env: this.allowLoopbackForTests ? { ...cleanEnv(), COTAST_PLUGIN_HOST_TEST_MODE: '1' } : cleanEnv(),
      stdio: 'pipe'
    });
    this.child.on('message', (message: unknown) => {
      const data = message as { id?: unknown; ok?: unknown; error?: unknown; type?: unknown } | null;
      if (!data || typeof data !== 'object' || typeof data.id !== 'number') return;
      const entry = this.pending.get(data.id);
      if (!entry) return;
      this.pending.delete(data.id);
      clearTimeout(entry.timer);
      if (data.type === 'pong') entry.resolve(data);
      else entry.resolve(data);
    });
    this.child.on('exit', (code) => {
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`worker exited with code ${code} while waiting for request ${id}; stderr=${this.stderr.join('').slice(-500)}`));
      }
      this.pending.clear();
    });
    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.stderr.push(chunk.toString('utf8'));
    });
  }

  request<T>(payload: Record<string, unknown>, timeoutMs = 20000): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`worker request ${String(payload['type'])} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer
      });
      this.child.postMessage({ ...payload, id });
    });
  }

  async ping(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>({ type: 'ping' }, 10000);
  }

  async sync(pluginId: string, config: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<{ ok: boolean; result?: PluginSyncResult; error?: WorkerError }> {
    const response = await this.request<{ ok: boolean; result?: PluginSyncResult; error?: WorkerError }>({
      type: 'sync',
      pluginId,
      config,
      mode: 'full',
      ...(this.allowLoopbackForTests ? { allowLoopbackForTests: true } : {}),
      ...extra
    });
    return { ok: response.ok, ...(response.result ? { result: response.result } : {}), ...(response.error ? { error: response.error } : {}) };
  }

  kill(): void {
    try {
      this.child.kill();
    } catch {
      // already gone
    }
  }
}

async function run(): Promise<void> {
  if (app.isPackaged) {
    throw new Error('smoke-plugin-host is only available in an unpackaged development build');
  }
  const evidenceDir = process.env['COTAST_EVIDENCE_DIR'] ?? join(process.cwd(), 'docs', 'evidence', 'm0');
  const mockUrl = process.env['COTAST_MOCK_SERVICES_URL'];
  if (!mockUrl) throw new Error('COTAST_MOCK_SERVICES_URL is required');
  const checks: CheckRecord[] = [];
  const record = (name: string, passed: boolean, detail?: unknown, error?: string): void => {
    checks.push({ name, passed, ...(detail !== undefined ? { detail } : {}), ...(error !== undefined ? { error } : {}) });
  };

  const allowed = new WorkerClient('plugin-host.js', { allowLoopbackForTests: true });
  const denied = new WorkerClient('plugin-host.js');
  const acp = new WorkerClient('acp-host.js');
  try {
    const [pluginPong, acpPong] = await Promise.all([allowed.ping(), acp.ping()]);
    record('worker-ping-plugin-host', pluginPong['service'] === 'plugin-host');
    record('worker-ping-acp-host', acpPong['service'] === 'acp-host' && typeof acpPong['protocolVersion'] === 'number', acpPong);

    const reset = await fetch(`${mockUrl}/__control/reset`, { method: 'POST' });
    record('mock-services-reset', reset.ok, { status: reset.status });

    const zentaoConfig = { baseUrl: `${mockUrl}/zentao`, token: 'zt-valid-token' };
    const feishuConfig = {
      baseUrl: `${mockUrl}/feishu`,
      appId: 'cli_mock_app',
      appSecret: 'valid-secret',
      appToken: 'bascnMockAppToken',
      tableId: 'tblMockTable'
    };
    const githubConfig = { baseUrl: `${mockUrl}/github`, token: 'ghp_mocktoken', owner: 'octocat', repo: 'hello-world' };

    {
      const zentao = await allowed.sync('zentao', zentaoConfig, { pageSize: 3 });
      const ids = zentao.result?.items.map((item) => item.externalId) ?? [];
      record(
        'zentao-full-paginated',
        zentao.ok && zentao.result?.pages === 3 && zentao.result?.items.length === 7 && new Set(ids).size === 7 && zentao.result?.hasMore === false,
        { pages: zentao.result?.pages, count: ids.length, ids, error: zentao.error }
      );

      const feishu = await allowed.sync('feishu-bitable', feishuConfig, { pageSize: 2 });
      const fids = feishu.result?.items.map((item) => item.externalId) ?? [];
      record(
        'feishu-full-cursor-paginated',
        feishu.ok && feishu.result?.pages === 3 && feishu.result?.items.length === 5 && new Set(fids).size === 5,
        { pages: feishu.result?.pages, count: fids.length, ids: fids, error: feishu.error }
      );

      const github = await allowed.sync('github-issues', githubConfig, { perPage: 2, pageSize: 2 });
      const gids = github.result?.items.map((item) => item.externalId) ?? [];
      record(
        'github-full-link-paginated-pr-excluded',
        github.ok && github.result?.pages === 3 && github.result?.items.length === 5 && !gids.includes('github:1005') && gids.includes('github:1006') && new Set(gids).size === 5,
        { pages: github.result?.pages, count: gids.length, ids: gids, error: github.error }
      );
    }

    {
      const mutateRes = await fetch(`${mockUrl}/__control/mutate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: 'all' })
      });
      const mutateBody = (await mutateRes.json()) as Record<string, unknown>;
      record('mock-services-mutate', mutateRes.ok && mutateBody['mutation'] === 1, mutateBody);

      const zentaoInc = await allowed.sync('zentao', zentaoConfig, {
        mode: 'incremental',
        since: '2026-12-10T03:59:00.000Z',
        pageSize: 3
      });
      const zentaoIds = zentaoInc.result?.items.map((item) => item.externalId) ?? [];
      record(
        'zentao-incremental',
        zentaoInc.ok && zentaoIds.includes('zentao:108') && zentaoIds.includes('zentao:102') && zentaoIds.length === 2,
        { ids: zentaoIds, error: zentaoInc.error, note: 'ZenTao local wall-clock assumed +08:00' }
      );

      const feishuInc = await allowed.sync('feishu-bitable', feishuConfig, {
        mode: 'incremental',
        since: '2026-12-10T11:59:00.000Z',
        pageSize: 2
      });
      const feishuIds = feishuInc.result?.items.map((item) => item.externalId) ?? [];
      record(
        'feishu-incremental',
        feishuInc.ok && feishuIds.includes('feishu:rec006') && feishuIds.includes('feishu:rec001') && feishuIds.length === 2,
        { ids: feishuIds, error: feishuInc.error }
      );

      const githubInc = await allowed.sync('github-issues', githubConfig, {
        mode: 'incremental',
        since: '2026-12-10T11:59:00.000Z',
        perPage: 2,
        pageSize: 2
      });
      const githubIds = githubInc.result?.items.map((item) => item.externalId) ?? [];
      record(
        'github-incremental',
        githubInc.ok && githubIds.includes('github:1007') && githubIds.includes('github:1002') && githubIds.length === 2,
        { ids: githubIds, error: githubInc.error }
      );
    }

    {
      const zentao401 = await allowed.sync('zentao', { ...zentaoConfig, token: 'wrong-token' });
      record('zentao-401-auth_expired', !zentao401.ok && zentao401.error?.code === 'auth_expired', zentao401.error);

      const zentao429 = await allowed.sync('zentao', { ...zentaoConfig, token: 'rate-limit-token' });
      record(
        'zentao-429-rate_limited',
        !zentao429.ok && zentao429.error?.code === 'rate_limited' && typeof zentao429.error?.retryAfterMs === 'number',
        zentao429.error
      );

      const zentaoSchema = await allowed.sync('zentao', { ...zentaoConfig, token: 'schema-error-token' });
      record('zentao-schema_mismatch', !zentaoSchema.ok && zentaoSchema.error?.code === 'schema_mismatch', zentaoSchema.error);

      const feishu429 = await allowed.sync('feishu-bitable', { ...feishuConfig, appSecret: 'rate-limit-secret' });
      record(
        'feishu-429-rate_limited',
        !feishu429.ok && feishu429.error?.code === 'rate_limited' && typeof feishu429.error?.retryAfterMs === 'number',
        feishu429.error
      );

      const github401 = await allowed.sync('github-issues', { ...githubConfig, token: 'bad-token' });
      record('github-401-auth_expired', !github401.ok && github401.error?.code === 'auth_expired', github401.error);

      const githubSchema = await allowed.sync('github-issues', { ...githubConfig, token: 'schema-error-token' });
      record('github-schema_mismatch', !githubSchema.ok && githubSchema.error?.code === 'schema_mismatch', githubSchema.error);
    }

    {
      const blocked = await denied.sync('zentao', zentaoConfig, { pageSize: 3 });
      record('loopback-blocked-without-test-flag', !blocked.ok && blocked.error?.code === 'network', blocked.error);
    }
  } finally {
    allowed.kill();
    denied.kill();
    acp.kill();
  }

  const passed = checks.every((check) => check.passed);
  mkdirSync(evidenceDir, { recursive: true });
  const output = {
    passed,
    timestamp: new Date().toISOString(),
    mockServicesUrl: mockUrl,
    workerRuntime: { electron: process.versions.electron, node: process.versions.node },
    checks
  };
  writeFileSync(join(evidenceDir, 'plugin-smoke.json'), `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  console.log(`PLUGIN_SMOKE_RESULT ${JSON.stringify({ passed, total: checks.length, failed: checks.filter((c) => !c.passed).map((c) => c.name) })}`);
}

app.on('window-all-closed', () => {});

void app.whenReady().then(async () => {
  try {
    await run();
    app.exit(0);
  } catch (error) {
    const evidenceDir = process.env['COTAST_EVIDENCE_DIR'] ?? join(process.cwd(), 'docs', 'evidence', 'm0');
    try {
      mkdirSync(evidenceDir, { recursive: true });
      writeFileSync(join(evidenceDir, 'plugin-smoke-error.log'), `${error instanceof Error ? error.stack ?? error.message : String(error)}\n`, 'utf8');
    } catch {
      // ignore
    }
    console.error('PLUGIN_SMOKE_ERROR', error);
    app.exit(1);
  }
});
