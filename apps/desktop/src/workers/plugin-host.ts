import { PluginError, runPluginSync, type DataSourcePlugin } from '@cotast/plugin-sdk';
import { PLUGIN_ID as ZENTAO_ID, plugin as zentaoPlugin } from '@cotast/plugin-zentao';
import { PLUGIN_ID as FEISHU_ID, plugin as feishuPlugin } from '@cotast/plugin-feishu-bitable';
import { PLUGIN_ID as GITHUB_ID, plugin as githubPlugin } from '@cotast/plugin-github-issues';

const parentPort = process.parentPort;

const plugins = new Map<string, DataSourcePlugin>([
  [ZENTAO_ID, zentaoPlugin],
  [FEISHU_ID, feishuPlugin],
  [GITHUB_ID, githubPlugin]
]);

interface SyncRequest {
  id?: unknown;
  type: 'sync';
  pluginId: string;
  config: Record<string, unknown>;
  mode: 'full' | 'incremental';
  since?: string;
  cursor?: string;
  pageSize?: number;
  allowLoopbackForTests?: boolean;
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
        hostOptions: { allowLoopbackForTests: request.allowLoopbackForTests === true }
      })
        .then((result) => reply({ ok: true, result }))
        .catch((error: unknown) => reply({ ok: false, error: serializeError(error) }));
    }
  });
}
