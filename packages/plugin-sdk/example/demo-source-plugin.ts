import {
  InboxItemSchema,
  PluginError,
  fingerprintOf,
  httpResponseError,
  readJsonBody,
  type DataSourceManifest,
  type DataSourcePlugin,
  type PluginContext,
  type PullOptions,
  type PullResult,
  type TestConnectionResult
} from '@cotast/plugin-sdk';

export const DEMO_PLUGIN_ID = 'demo-source';

export const manifest: DataSourceManifest = {
  id: DEMO_PLUGIN_ID,
  name: 'Demo Source',
  version: '1.0.0',
  apiVersion: 1,
  entry: 'dist/index.js',
  description: 'Minimal read-only example plugin for the CoTast plugin SDK v1',
  readOnly: true,
  poll: { minIntervalSec: 60, defaultIntervalSec: 300 },
  permissions: { network: ['$config.baseUrl'], secrets: ['token'] },
  capabilities: { incremental: true, pagination: 'page', auth: 'token' },
  configSchema: {
    type: 'object',
    required: ['baseUrl', 'token'],
    properties: {
      baseUrl: { type: 'string', title: 'Base URL', format: 'uri', placeholder: 'https://demo.example.com' },
      token: { type: 'string', title: 'API Token', secret: true }
    }
  }
};

interface DemoRecord {
  id: string;
  title: string;
  closed?: boolean;
  updatedAt: string;
}

export const plugin: DataSourcePlugin = {
  manifest,

  async testConnection(ctx: PluginContext): Promise<TestConnectionResult> {
    const baseUrl = String(ctx.config['baseUrl'] ?? '').replace(/\/+$/, '');
    try {
      const response = await ctx.fetch(`${baseUrl}/api/items?page=1`, {
        headers: { Authorization: `Bearer ${String(ctx.config['token'] ?? '')}` },
        signal: ctx.signal
      });
      return response.ok ? { ok: true } : { ok: false, message: `HTTP ${response.status}` };
    } catch {
      return { ok: false, message: 'network' };
    }
  },

  async pull(ctx: PluginContext, options: PullOptions): Promise<PullResult> {
    const baseUrl = String(ctx.config['baseUrl'] ?? '').replace(/\/+$/, '');
    const page = options.cursor ? Number(options.cursor) : 1;
    const response = await ctx.fetch(`${baseUrl}/api/items?page=${page}`, {
      headers: { Authorization: `Bearer ${String(ctx.config['token'] ?? '')}` },
      signal: ctx.signal
    });
    if (!response.ok) {
      throw httpResponseError(response, 'Demo source');
    }
    const payload = await readJsonBody(response, 'Demo source');
    if (typeof payload !== 'object' || payload === null) {
      throw new PluginError('schema_mismatch', 'Demo source returned a non-object payload');
    }
    const data = payload as { items?: DemoRecord[]; hasMore?: boolean };
    const records = Array.isArray(data.items) ? data.items : [];
    const items = records.map((record) => {
      const status = record.closed ? 'closed' : 'open';
      return InboxItemSchema.parse({
        sourceId: DEMO_PLUGIN_ID,
        externalId: `demo:${record.id}`,
        fingerprint: fingerprintOf([record.id, record.title, status, record.updatedAt]),
        title: record.title,
        status,
        updatedAt: record.updatedAt,
        raw: record
      });
    });
    return {
      items,
      hasMore: data.hasMore === true,
      ...(data.hasMore === true ? { nextCursor: String(page + 1) } : {})
    };
  }
};
