# `@cotast/mcp-bridge`

CoTast 内置 MCP 工具的 stdio 桥接进程（server name: `cotast`）。ACP Agent 通过 `session/new` 的 `mcpServers` 以 stdio 方式启动它；桥接把 Agent 的工具调用经本地 RPC 转发回 CoTast 主进程 / `acp-host`。

桥接是**策略中立的受限中继**：只做参数校验与转发，不做业务决策、不落库；作用域解析、主动建任务默认关闭策略、审计、每日上限与限流全部由 CoTast 本地 RPC 负责（方案书 §4.3.1、§4.4、§6；ADR-0004 第 6 条）。

## 运行

```bash
# 先构建（dist 已忽略，不提交）
corepack pnpm --filter @cotast/mcp-bridge build

# 由 Agent 启动，或手动运行
COTAST_RPC_URL=http://127.0.0.1:43123 \
COTAST_SESSION_TOKEN=<session-token> \
node packages/mcp-bridge/dist/cli.js
```

也可以经 package `bin` 调用：`cotast-mcp-bridge`（`./dist/cli.js`，首行保留 `#!/usr/bin/env node`）。

### 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `COTAST_RPC_URL` | 是 | 本地 RPC 基址，形如 `http://127.0.0.1:<port>`（仅 `http:` / `https:`；不允许凭据、查询串、片段；末尾 `/` 会被规范化去掉，`http://127.0.0.1:1234` 与 `http://127.0.0.1:1234/` 等价）。 |
| `COTAST_SESSION_TOKEN` | 是 | 会话令牌，非空、不得含换行。只通过 RPC 请求头 `x-cotast-session-token` 发送，不写入工具参数、不写日志。 |

- 缺失或非法配置：向 **stderr** 写一行错误并以退出码 `1` 退出，stdout 不输出任何内容。
- stdout 仅承载 MCP 协议帧（换行分隔 JSON-RPC）；诊断只写 **stderr**。
- 模块导入不会自动启动；只有作为入口脚本执行时才调用 `main()`（`cli.ts` 导出 `main` / `parseBridgeEnv`）。

## 本地 RPC 契约

每个工具调用对应一次 HTTP 请求：

```http
POST <COTAST_RPC_URL>/rpc
content-type: application/json
x-cotast-session-token: <COTAST_SESSION_TOKEN>

{"tool":"task_create","arguments":{"title":"..."}}
```

- `arguments` 为经 zod schema 校验后的对象（含 schema 默认值，例如 `limit: 20`），**不包含任何 token 字段**。
- 超时默认 10 秒（`timeoutMs`），通过 `AbortSignal` 取消请求。
- 响应 JSON：

```jsonc
// 成功
{ "ok": true, "result": <unknown> }
// 业务 / 策略错误（由主 RPC 决定 code 与 message）
{ "ok": false, "error": { "code": "daily_limit_exceeded", "message": "..." } }
```

桥接对失败场景的映射（均不抛出未捕获异常）：

| 场景 | `error.code` | 说明 |
|---|---|---|
| HTTP 401 | `unauthorized` | 优先使用响应体 `error.message`，否则给出默认说明 |
| 其他非 2xx，响应体为 `{ ok:false, error }` | 透传 `error.code` / `error.message` | 例如 429 限流 |
| 其他非 2xx，非契约响应体 | `http_error` | `message` 含 HTTP 状态码 |
| 网络错误 / 连接被拒 | `network` | 含底层 cause 信息（不含 token） |
| 请求超时 | `timeout` | `RPC request timed out after <n>ms` |
| 200 但响应体不是 JSON 对象或结构不符 | `invalid_response` | |
| 其他未预期异常 | `unknown` | 兜底，保证处理器不向 SDK 抛错 |

### MCP 结果映射

- 成功：`{ content: [{ type: 'text', text: JSON.stringify(result) }] }`
- 失败：`{ content: [{ type: 'text', text: JSON.stringify({ error: { code, message } }) }], isError: true }`
- 未知工具名：由 SDK 返回 JSON-RPC 错误（`-32602`，`Tool <name> not found`），不会调用 RPC。
- 参数不符合 schema（含伪造的 `session_token` / `sessionToken` 等额外字段）：SDK 在进入处理器前拒绝，返回 `isError: true` 的工具结果；处理器与 RPC 均不会被调用。

## 工具清单（M0）

所有入参对象均为 `.strict()`（拒绝任何未声明字段，包括 `session_token`、`sessionToken`、`workspace_id` 等）。`schedule_create` 属 P1，本包未实现。

| MCP 工具 | 用途 | 入参（zod v4） | RPC `tool` |
|---|---|---|---|
| `task_create` | 在当前工作区创建任务；是否自动创建或转待确认草稿由 CoTast 策略决定 | `title: string(1..200)`；`description?: string`；`source?: 'manual' \| 'agent' \| 'inbox'`；`sourceRef?: string(min 1)`；`dedupeKey?: string(min 1)`；`priority?: 'low' \| 'medium' \| 'high'` | `task_create` |
| `task_update` | 更新任务标题、说明或状态（至少提供一项变更） | `taskId: string(min 1)`；`title?: string(1..200)`；`description?: string`；`status?: TaskStatus`（`todo` / `in_progress` / `waiting_acceptance` / `done` / `canceled`） | `task_update` |
| `task_list` | 只读查询当前工作区任务 | `status?: TaskStatus`；`limit?: integer(1..100)，默认 20` | `task_list` |
| `todo_add` | 添加个人待办，可选关联任务 | `text: string(min 1)`；`taskId?: string(min 1)` | `todo_add` |
| `inbox_list` | 只读列出已同步的外部事项摘要（不返回凭据/密文） | `source?: 'zentao' \| 'feishu-bitable' \| 'github-issues'`；`limit?: integer(1..100)，默认 20` | `inbox_list` |
| `inbox_link_task` | 把外部事项关联到任务（只写本地关联，不回写外部系统） | `inboxItemId: string(min 1)`；`taskId: string(min 1)` | `inbox_link_task` |

`TaskStatus` 复用 `@cotast/core` 的 `TASK_STATUSES`。

## 令牌作用域与默认关闭策略

- **令牌只来自环境**：`COTAST_SESSION_TOKEN` 由 `acp-host` 在启动桥接进程时注入，绑定当前 `workspace_id` / `agent_id` / `session_id`。工具入参无法携带或覆盖令牌；带 token 字段的调用在 schema 校验阶段即被拒绝（处理器与 RPC 都不会被调用）。处理器内另有 token 字段兜底检查。
- **不可伪造作用域**：主 RPC 从请求头解析令牌并注入调用上下文，所有查询强制带 `workspace_id` / `agent_id` 条件；工具参数里没有工作区/Agent 标识字段。
- **默认关闭策略在服务端执行**：桥接不做策略判断，只原样转发结果。主动建任务（`task_create` / `todo_add`）设置默认关闭时，主 RPC 返回 `{ status: 'pending_confirmation', draftId }` 一类的待确认草稿或拒绝错误；用户为当前设备开启后才返回 `{ status: 'created', task }`。
- **审计与限额**：每次调用的审计记录、单 Agent 每日主动建任务上限（默认 50）、每会话每分钟调用上限、撤销等均由主 RPC / 桌面端实现；本桥接不落库、不计费、不持有状态。真实 `session_token` 仅存在于进程环境与请求头中，stderr 日志不打印令牌。

## 编程接口

```ts
import {
  MCP_SERVER_NAME,
  MCP_TOOL_NAMES,
  buildRpcRequest,
  createCotastMcpServer
} from '@cotast/mcp-bridge';

const server = createCotastMcpServer({
  rpcUrl: 'http://127.0.0.1:43123',
  sessionToken: process.env.COTAST_SESSION_TOKEN ?? '',
  // fetchImpl?: typeof fetch        // 测试可注入
  // timeoutMs?: number              // 默认 10000
});
```

- `createCotastMcpServer(options)` 返回已注册 6 个工具的 `McpServer`（`@modelcontextprotocol/server` 2.6.0）。
- `cli.ts` 使用 `serveStdio(() => createCotastMcpServer(config), { onerror })`（`@modelcontextprotocol/server/stdio`）服务 stdio 连接。
- 其他导出：`MCP_TOOL_NAMES`、`MCP_SERVER_NAME`、`buildRpcRequest`、`buildRpcEndpoint`、`normalizeRpcUrl`、`normalizeSessionToken`、`resolveBridgeConfig`、`BridgeConfigError`、各工具输入 schema。

## 测试

```bash
corepack pnpm exec vitest run packages/mcp-bridge
corepack pnpm --filter @cotast/mcp-bridge typecheck
corepack pnpm --filter @cotast/mcp-bridge build
corepack pnpm exec eslint packages/mcp-bridge
```

- `test/schemas.test.ts`：工具 schema 严格性（拒绝 `session_token` / `sessionToken` / 未知字段）、范围与默认值、RPC 请求构造、环境/URL/令牌校验。
- `test/server.test.ts`：经 `InMemoryTransport` 直接驱动 `createCotastMcpServer`，覆盖自定义 `fetchImpl`、超时（即使 fetch 不响应 abort 也返回 `timeout` 并 abort signal）、网络异常、RPC/HTTP 错误映射、非法 token 参数在调用 fetch 前被拒。
- `test/stdio.test.ts`：真实子进程端到端。`beforeAll` 在 `dist/cli.js` 缺失或源码更新时以 `corepack pnpm --filter @cotast/mcp-bridge build` 重新构建；随后启动本地 HTTP RPC stub（`127.0.0.1:0`）并 spawn `node dist/cli.js`，按换行分隔 JSON-RPC 完成 `initialize` → `notifications/initialized` → `tools/list` → `tools/call`（`protocolVersion: 2025-11-25`）。覆盖：6 个工具与严格 schema、默认关闭草稿/开启创建两种策略结果透传、请求头令牌与 body `{tool, arguments}`、401 `unauthorized`、伪造 token 参数被 schema 拒绝且 RPC 未收到请求、未知工具 JSON-RPC 错误、RPC/HTTP 错误与网络失败后进程存活、末尾 `/` 兼容、缺失/非法环境变量退出码 1 且仅写 stderr。
- Windows Git Bash 下构建命令用 `cmd.exe /d /s /c "corepack.cmd pnpm --filter @cotast/mcp-bridge build"` 执行；测试不依赖真实 `pnpm` 直接调用（始终 `corepack pnpm`）。

## 限制与边界

- 单用户本地桥接：假定 `COTAST_RPC_URL` 指向本机 CoTast RPC；不提供远程鉴权、TLS 终止或并发限流。
- 本包不做审计、每日上限（默认 50）、每会话限流与主动建任务审批：这些由 CoTast 主 RPC / 桌面端负责；M0 冒烟使用本地 RPC stub 验证桥接与契约，不代表最终桌面端策略实现已验收。
- 无状态：不在桥接内缓存任务、令牌映射或草稿；每次工具调用一次 RPC 请求。
- `schedule_create`（P1）与外部系统写回不在本包范围。
- 仅 M0 工具集的 JSON Schema 输出由 zod v4 + SDK 转换（`additionalProperties: false`）；`task_update` 的“至少一项变更”为运行期 refine，不在 `tools/list` 的 JSON Schema 中表达，由调用时校验强制。
