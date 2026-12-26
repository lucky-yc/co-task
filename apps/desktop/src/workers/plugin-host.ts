import {
  PluginError,
  runPluginSync,
  runPluginTestConnection,
  type DataSourcePlugin,
  type TestConnectionResult,
  type RunPluginSyncResult
} from '@cotask/plugin-sdk';
import { PLUGIN_ID as ZENTAO_ID, plugin as zentaoPlugin } from '@cotask/plugin-zentao';
import { PLUGIN_ID as FEISHU_ID, plugin as feishuPlugin } from '@cotask/plugin-feishu-bitable';
import { PLUGIN_ID as GITHUB_ID, plugin as githubPlugin } from '@cotask/plugin-github-issues';

const parentPort = process.parentPort;

const plugins = new Map<string, DataSourcePlugin>([
  [ZENTAO_ID, zentaoPlugin],
  [FEISHU_ID, feishuPlugin],
  [GITHUB_ID, githubPlugin]
]);

// manifest.readOnly 表示“无外部写回”，不等于 HTTP GET-only：飞书需要 POST 获取 tenant token 与检索记录。
const GET_ONLY_PLUGIN_IDS = new Set<string>([ZENTAO_ID]);

export function isGetOnlyPlugin(plugin: Pick<DataSourcePlugin, 'manifest'>): boolean {
  return plugin.manifest.readOnly === true && GET_ONLY_PLUGIN_IDS.has(plugin.manifest.id);
}

interface HostOptionsPayload {
  allowLoopbackForTests?: boolean;
  allowLoopback?: boolean;
  allowPrivateNetwork?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRequestsPerSecond?: number;
}

interface BaseRequest {
  id?: unknown;
  pluginId: string;
  config: Record<string, unknown>;
  hostOptions?: HostOptionsPayload;
  allowLoopbackForTests?: boolean;
  allowLoopback?: boolean;
  allowPrivateNetwork?: boolean;
  maxRequestsPerSecond?: number;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

interface SyncRequest extends BaseRequest {
  type: 'sync';
  mode: 'full' | 'incremental';
  since?: string;
  cursor?: string;
  pageSize?: number;
  etag?: string;
}

interface TestConnectionRequest extends BaseRequest {
  type: 'test-connection';
}

const TEST_MODE_ENABLED = process.env['COTASK_PLUGIN_HOST_TEST_MODE'] === '1';

export function workerHostOptions(request: BaseRequest, readOnlyOnly: boolean) {
  const extra = request.hostOptions ?? {};
  const allowLoopbackForTests =
    TEST_MODE_ENABLED && (extra.allowLoopbackForTests === true || request.allowLoopbackForTests === true);
  const allowLoopback = extra.allowLoopback === true || request.allowLoopback === true;
  const allowPrivateNetwork =
    extra.allowPrivateNetwork === true || request.allowPrivateNetwork === true;
  const maxRequestsPerSecond = extra.maxRequestsPerSecond ?? request.maxRequestsPerSecond;
  const timeoutMs = extra.timeoutMs ?? request.timeoutMs;
  const maxResponseBytes = extra.maxResponseBytes ?? request.maxResponseBytes;
  return {
    ...(allowLoopbackForTests ? { allowLoopbackForTests: true } : {}),
    ...(allowLoopback ? { allowLoopback: true } : {}),
    ...(allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
    readOnlyOnly,
    ...(typeof maxRequestsPerSecond === 'number' ? { maxRequestsPerSecond } : {}),
    ...(typeof timeoutMs === 'number' ? { timeoutMs } : {}),
    ...(typeof maxResponseBytes === 'number' ? { maxResponseBytes } : {})
  };
}

function serializeError(error: unknown): { code: string; message: string; retryAfterMs?: number; status?: number } {
  if (error instanceof PluginError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
      ...(error.status !== undefined ? { status: error.status } : {})
    };
  }
  return { code: 'unknown', message: error instanceof Error ? error.message : String(error) };
}

if (parentPort) {
  parentPort.on('message', (event) => {
    const data = event.data as { id?: unknown; type?: unknown } | null;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'ping') {
      parentPort.postMessage({ id: data.id, type: 'pong', service: 'plugin-host' });
      return;
    }
    if (data.type === 'sync') {
      const request = data as unknown as SyncRequest;
      const plugin = plugins.get(request.pluginId);
      const reply = (payload: Record<string, unknown>): void => {
        parentPort.postMessage({ id: request.id, type: 'sync-result', ...payload });
      };
      if (!plugin) {
        reply({ ok: false, error: { code: 'unknown', message: `Unknown plugin: ${request.pluginId}` } });
        return;
      }
      void runPluginSync(plugin, {
        config: request.config,
        mode: request.mode,
        ...(request.since !== undefined ? { since: request.since } : {}),
        ...(request.cursor !== undefined ? { cursor: request.cursor } : {}),
        ...(request.pageSize !== undefined ? { pageSize: request.pageSize } : {}),
        ...(request.etag !== undefined ? { etag: request.etag } : {}),
        hostOptions: workerHostOptions(request, isGetOnlyPlugin(plugin))
      } satisfies Parameters<typeof runPluginSync>[1])
        .then((result: RunPluginSyncResult) => reply({ ok: true, result }))
        .catch((error: unknown) => reply({ ok: false, error: serializeError(error) }));
      return;
    }
    if (data.type === 'test-connection') {
      const request = data as unknown as TestConnectionRequest;
      const plugin = plugins.get(request.pluginId);
      const reply = (payload: Record<string, unknown>): void => {
        parentPort.postMessage({ id: request.id, type: 'test-result', ...payload });
      };
      if (!plugin) {
        reply({ ok: false, error: { code: 'unknown', message: `Unknown plugin: ${request.pluginId}` } });
        return;
      }
      void runPluginTestConnection(plugin, {
        config: request.config,
        hostOptions: workerHostOptions(request, isGetOnlyPlugin(plugin))
      })
        .then((result: TestConnectionResult) => reply({ ok: true, result }))
        .catch((error: unknown) => reply({ ok: false, error: serializeError(error) }));
    }
  });
}
