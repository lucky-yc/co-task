# CoTast 数据源插件 SDK 指南

`@cotast/plugin-sdk@1.0.0` 是 CoTast 的只读数据源插件开发包，冻结 `apiVersion: 1`，提供清单校验、收件箱条目契约、带出网防护的 `fetch`、同步分页/去重编排与退避工具。完整字段、错误模型与示例说明见 [`packages/plugin-sdk/README.md`](../packages/plugin-sdk/README.md)，可复制示例见 `packages/plugin-sdk/example/demo-source-plugin.ts`。

> 许可证状态：`Apache-2.0` 为暂定默认（`packages/plugin-sdk/LICENSE` 与 `package.json#license`），**最终许可证与独立仓库归属待用户确认**（ADR-0003）。V1 暂留 monorepo；如确认不同许可证，仅需更新 `LICENSE` 与 `package.json#license`。

## 1. 运行环境与包内容

- ESM + NodeNext TypeScript，Node >= 24，唯一运行时依赖 `zod@4.6.7`。
- 提供：`DataSourceManifest` / `InboxItem` 契约、`validateDataSourceManifest`、`assertDataSourcePlugin`、`dedupeKey`、`fingerprintOf`、`createEgressGuard`、`runPluginSync`、`nextBackoffMs`、`SyncFailureTracker`、`PluginError` 与错误归一化。
- 不提供：Electron `utilityProcess` 宿主接线、凭据存储/解密、插件安装/签名、`.appplugin` 打包、外部写回（均为宿主职责或 P1）。

## 2. 最小插件骨架

```ts
import {
  InboxItemSchema,
  PluginError,
  fingerprintOf,
  httpResponseError,
  readJsonBody,
  type DataSourcePlugin,
  type PluginContext,
  type PullOptions,
  type PullResult,
  type TestConnectionResult
} from '@cotast/plugin-sdk';

export const plugin: DataSourcePlugin = {
  manifest: {
    id: 'demo.source',
    name: 'Demo Source',
    version: '1.0.0',
    apiVersion: 1,
    entry: 'dist/index.js',
    readOnly: true,
    poll: { minIntervalSec: 60, defaultIntervalSec: 300 },
    permissions: { network: ['$config.baseUrl'], secrets: ['token'] },
    capabilities: { incremental: true, pagination: 'page', auth: 'token' },
    configSchema: {
      type: 'object',
      required: ['baseUrl', 'token'],
      properties: {
        baseUrl: { type: 'string', title: 'Base URL', format: 'uri' },
        token: { type: 'string', title: 'Token', secret: true }
      }
    }
  },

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
    if (!response.ok) throw httpResponseError(response, 'Demo source');
    const payload = await readJsonBody(response, 'Demo source');
    if (typeof payload !== 'object' || payload === null) {
      throw new PluginError('schema_mismatch', 'Demo source returned a non-object payload');
    }
    const data = payload as { items?: Array<Record<string, unknown>>; hasMore?: boolean };
    const items = (data.items ?? []).map((record) =>
      InboxItemSchema.parse({
        sourceId: 'demo.source',
        externalId: `demo:${String(record['id'])}`,
        fingerprint: fingerprintOf([record['id'], record['title'], record['updatedAt']]),
        title: String(record['title']),
        status: 'open',
        updatedAt: new Date(String(record['updatedAt'])).toISOString(),
        raw: record
      })
    );
    return {
      items,
      hasMore: data.hasMore === true,
      ...(data.hasMore === true ? { nextCursor: String(page + 1) } : {})
    };
  }
};
```

> 完整可运行示例见 `packages/plugin-sdk/example/demo-source-plugin.ts`；`pull` 必须使用 `ctx.fetch`（宿主注入的出网守卫），不得直接调用全局 `fetch`/`http`，并应转发 `ctx.signal`。

## 3. 清单与安全约束

- `apiVersion` 固定为 `1`；未知顶层字段、非法 `id`、入口路径逃逸、`readOnly !== true` 均拒绝。
- `permissions.network` 是白名单模式，可引用 `$config.<field>`；默认阻止回环、私网、链路本地、云元数据与保留地址；私网/元数据无豁免；回环仅通过显式 `allowLoopbackForTests` 测试开关放开，**生产配置不得开启**。
- DNS 解析结果逐个校验并钉选连接地址（防 DNS rebinding）；最多 3 次重定向，每跳重新校验白名单/DNS/IP；跨源重定向不转发凭据头。
- 单请求默认 15s 超时、响应体上限 5 MiB；`permissions.secrets` 必须与 `secret: true` 配置项完全一致；拒绝将 secret 写入日志或错误消息。
- 宿主的 `utilityProcess` worker 只接收白名单环境变量；测试专用回环需服务测试选项 + `COTAST_PLUGIN_HOST_TEST_MODE=1` + 请求字段三重门控。

## 4. 同步与退避

`runPluginSync(plugin, { config, mode, since?, cursor?, pageSize? })`：

- 循环调用 `pull`，跟随 `nextCursor` 直到 `hasMore: false` 或 50 页上限；
- 按 `dedupeKey(item) = sourceId:externalId:fingerprint` 去重（保留首次出现）；
- 校验 `PullResult` 与每个 `InboxItem` 形状，非法即 `schema_mismatch`；
- 50 页触顶时返回 `hasMore`/告警，由宿主保留水位并续传；
- 失败不返回部分结果，统一抛 `PluginError`（`network`/`auth_expired`/`rate_limited`/`schema_mismatch` 等）。

退避：`nextBackoffMs` 为 1/2/4/8/16/32/60 分钟；`SyncFailureTracker` 默认连续 5 次失败后 `autoPaused=true`，成功或重置后恢复；重试调度与持久化由宿主/SQLite 负责。

## 5. 宿主集成与测试

宿主位于 `apps/desktop/src/main/services/plugins`（`utilityProcess` worker、同步调度、错误脱敏、与收件箱/字段映射/转任务衔接）。内置三源实现可参考：

- `packages/plugins/zentao`
- `packages/plugins/feishu-bitable`
- `packages/plugins/github-issues`

本地验证：

```bash
corepack pnpm --filter @cotast/plugin-sdk build
corepack pnpm exec vitest run packages/plugin-sdk packages/plugins
corepack pnpm test:contract
corepack pnpm test:security
```

契约测试会同时校验 SDK 示例与三个内置插件符合冻结的 v1 清单/插件契约。第三方插件安装、`.appplugin` 打包、发布者签名与生产禁用未签名插件属于 P1（ADR-0003）。

## 6. 发布状态

- 当前包在 monorepo 内以 workspace 引用并通过构建/类型检查/契约测试；`publishConfig` 已设为 public，但尚未实际发布到 npm registry，仓库归属与最终许可证待确认。
- 冻结契约的破坏性变更必须提升 `apiVersion` 并发布新的主版本。
