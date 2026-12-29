# @cotask/mock-acp-agent

独立的 ACP v1（Agent Client Protocol）mock agent：通过 stdio 传输换行分隔的 JSON-RPC 2.0，
不依赖 `@agentclientprotocol/sdk`（仅参考其 2.16.1 稳定版 schema 的线上形状），
供 `tests/smoke` 等后续验收与 `acp-host` 联调使用。所有输出确定性、无外部网络、无第三方依赖
（仅 Node 24 内置模块，纯 ESM `.js/.mjs`）。

## 运行

```bash
# 在仓库根目录执行
node tests/mock-acp-agent/src/index.js --profile full
node tests/mock-acp-agent/src/index.js --profile load-only --emit-draft-token-usage
```

| 参数 / 环境变量 | 说明 |
| --- | --- |
| `--profile <name>` | `full`（默认） / `list-only` / `load-only` / `resume-only` / `unsupported` |
| `MOCK_ACP_PROFILE` | 未传 `--profile` 时的默认 profile；`--profile` 优先于环境变量 |
| `--emit-draft-token-usage` / `MOCK_ACP_EMIT_DRAFT=1`（或别名 `MOCK_ACP_DRAFT_TOKEN_USAGE=1`） | 在回合与 `session/load` 回放中追加 Draft/实验性的 `token_usage` 更新；宿主按名称脱敏含 `TOKEN` 的环境变量，经宿主启动时请用 `MOCK_ACP_EMIT_DRAFT` |
| `MOCK_ACP_DEFAULT_CWD` | `session/list` 在从未指定 `cwd` 时使用的工作目录（默认进程 cwd） |
| `MOCK_ACP_REPLAY_EXTRA_MESSAGES` | 额外追加到 `session/load` 回放的 `agent_message_chunk` 条数（整数 `0`–`50000`，默认 `0`），用于大回放性能夹具；非法值以退出码 `2` 退出 |
| `MOCK_ACP_SESSION_CONFIG_OPTIONS` | 会话配置项模式：`1` 开启 Qoder CN 风格会话配置：`session/new`、`session/load` 与 `session/resume` 返回 `model`（15 个选项，与 Qoder CN CLI 1.2.6 ACP 返回值一致）与 `thought_level`（高/最高/低/无）两个 select `configOptions`，并允许 `session/set_config_option`；`0` 关闭配置能力（`configOptions: []` 且该方法返回 `-32601`）；未设置时使用默认 mock 模型配置（`model` 单个 select、4 个模型、当前值 `dfmodel`，`session/load` 与 `session/resume` 返回 `{}`） |
| `MOCK_ACP_CONFIG_LOG` | 仅配合 `MOCK_ACP_SESSION_CONFIG_OPTIONS=1`；将每次成功 `session/set_config_option` 以 JSON 行 `{ sessionId, configId, value }` 追加到指定文件（测试日志，尽力写入，不参与协议响应） |
| `MOCK_ACP_CONFIG_REJECT_IDS` | 仅配合 `MOCK_ACP_SESSION_CONFIG_OPTIONS=1`；逗号分隔的 config id 在 `session/set_config_option` 时返回 `-32603` 且不写日志（用于测试非致命失败） |
| `MOCK_ACP_CONFIG_NULL_CATEGORY=1` | 仅配合 `MOCK_ACP_SESSION_CONFIG_OPTIONS=1`；返回的配置项 `category` 为 `null`，用于测试按 `id` 匹配 |
| `MOCK_ACP_CONFIG_MODEL_CHOICES` | 仅配合 `MOCK_ACP_SESSION_CONFIG_OPTIONS=1`；逗号分隔的模型值子集，限制 `model` 配置项暴露的选项（用于测试不匹配/缺省） |
| `MOCK_ACP_LOAD_DELAY_MS` | `session/load` 响应前延迟的毫秒数（非负整数，默认 `0`；用于测试启动超时传递到 load 回退） |
| `--auth` / `MOCK_ACP_AUTH=1` | 启用 ACP auth 面：`initialize` 返回 `authMethods: [{ id: 'internal', name: 'Login with WeChat', description: 'Mock domestic WeChat login' }]`，并挂接 `authenticate`、`auth/status`、`logout`；未启用时这三个方法返回 `-32601` |
| `MOCK_ACP_AUTH_INITIAL` | 初始登录状态：`authenticated`（默认）/ `unauthenticated` / `not_required` / `unknown` |
| `MOCK_ACP_AUTH_STATE_FILE` | 指定状态文件；存在且内容为合法状态时优先于 `MOCK_ACP_AUTH_INITIAL`，`authenticate`/`logout` 成功后写回文件 |
| `MOCK_ACP_AUTH_MODE` | `authenticate` 行为：`immediate`（默认，立即成功并置为 `authenticated`）/ `noop`（返回 `{}` 且不改状态）/ `error`（发完通知后返回 `-32603` 错误）/ `hang`（发完通知后挂起等待关闭） |
| `MOCK_ACP_AUTH_URL` | `_codebuddy.ai/authUrl` 通知中的 `authUrl`（默认 `https://www.codebuddy.cn/mock-login?code=cotask`） |

- **stdout**：只输出换行分隔的 JSON-RPC 2.0 帧（单行、无内嵌换行、无其它内容）。
- **stderr**：所有日志（`[mock-acp-agent] ...`）。
- stdin EOF、`SIGINT`、`SIGTERM` 时取消进行中的 turn 并以退出码 `0` 退出。
- 非法参数或非法 profile 写入 stderr 并以退出码 `2` 退出（stdout 保持为空）。

## Profile 与能力矩阵

`initialize` 响应返回 `agentCapabilities`（按 profile 精确裁剪）、`agentInfo`
（`{ name: 'cotask-mock-acp-agent', title: 'CoTask Mock ACP Agent', version: '0.0.0' }`）
以及顶层 `_meta: { cotaskMock: { profile } }`。

| profile | `loadSession` | `sessionCapabilities.list` | `.resume` | `.close` | `promptCapabilities` / `mcpCapabilities` | 允许的同步方法 |
| --- | --- | --- | --- | --- | --- | --- |
| `full` | `true` | `{}` | `{}` | `{}` | `{ image: true, audio: false, embeddedContext: true }` / `{ http: true, sse: false }` | `session/list`、`session/load`、`session/resume`、`session/close` |
| `list-only` | – | `{}` | – | – | 无（字段省略） | 仅 `session/list` |
| `load-only` | `true` | – | – | – | 无（字段省略） | 仅 `session/load` |
| `resume-only` | – | – | `{}` | – | 无（字段省略） | 仅 `session/resume` |
| `unsupported` | – | – | – | – | 无（`agentCapabilities` 为 `{}`） | 无 |

`session/new`、`session/prompt`、`session/cancel`、`initialize` 为基础 ACP，在所有 profile 下可用。

**Profile 门控策略**：被 profile 隐藏的方法返回 JSON-RPC 错误
`-32601`，`message` 为 `"Method not found": <method>`，`data` 为
`{ method, reason: 'capability_not_advertised', profile }`。
（另一种常见做法是返回 `-32000`/能力错误；本 mock 采用 JSON-RPC 标准的 `-32601`，
因为客户端本应在调用前依据 `agentCapabilities` 做降级，调用到未声明的方属于协议层“方法不存在”。）

## 会话与请求流程

固定夹具会话（`session/list` 返回，顺序固定）：

| sessionId | title | updatedAt |
| --- | --- | --- |
| `mock-session-1` | `M0 评审待办梳理` | `2026-12-01T10:00:00.000Z` |
| `mock-session-2` | `登录问题排查` | `2026-12-02T09:30:00.000Z` |
| `mock-session-3` | `发布说明草稿` | `2026-12-03T15:45:00.000Z` |

- `session/new { cwd, mcpServers }` → `{ sessionId }`，确定性自增：`mock-session-4`、`mock-session-5`……
  新会话**不会**出现在 `session/list` 中（列表只返回固定夹具）。
- 会话生命周期：`session/load` / `session/resume` / `session/new` 使会话变为 active；
  `session/close` 将其置为 closed 并取消进行中的 turn（重复 close 已知会话幂等成功）。
- `session/prompt` 只接受 active 且未 closed 的会话；对 unknown / inactive / closed 会话统一返回
  `-32002` `Resource not found`，`data: { sessionId }`（与 SDK `RequestError.sessionNotFound` 约定一致）。
  对已关闭会话再次 `session/load` 或 `session/resume` 可重新激活。
- 同一会话已有进行中的 turn 时再次 `session/prompt` → `-32603`（`data: { sessionId }`）。

### `session/prompt`（普通模式）

`params: { sessionId, prompt: [{ type: 'text', text }] }`，文本块以 `\n` 拼接。

按顺序经 `session/update` 通知流式发送（`params: { sessionId, update }`）：

1. `agent_thought_chunk`：`messageId: mock-turn-<N>-thought`，文本 `正在分析请求并准备 mock 响应。`
2. `agent_message_chunk` × 3（同一 `messageId: mock-turn-<N>-agent`）：
   `mock agent 收到消息：`、用户原文、`\n（mock-agent 已完成模拟处理）`
3. `tool_call`：`toolCallId: mock-tool-<N>`，`title: 记录 mock 请求`，`name: mock_echo`，
   `kind: other`，`status: in_progress`，`content: [{ type: 'content', content: { type: 'text', text: '准备执行 mock 工具' } }]`，`rawInput: { text }`
4. `tool_call_update`：同一 `toolCallId`，`status: completed`，`rawOutput: { ok: true, echo: text }`
5. `plan`：3 条 entries（`接收并理解请求`/`执行 mock 工具`/`返回响应`，priority `high`/`medium`/`low`，status `completed`/`completed`/`in_progress`）
6. `usage_update` 快照（精确 v1 形状，**不是累计值**）：`{ used: 420, size: 128000, cost: { amount: 0.0042, currency: 'USD' } }`
7. `vendor_future_update`：未知的未来更新 `{ vendorField: 'preserve-me', nested: { foo: 'bar', items: [1, 2, 3] } }`

随后仅在 `full` profile 下依次向客户端发起反向请求（请求 id 为数字，从 1 递增）：

| 顺序 | 方法 | 触发条件 | 参数与行为 |
| --- | --- | --- | --- |
| 1 | `session/request_permission` | 总是 | `toolCall: { toolCallId: 'mock-perm-<N>', title: '写入 mock-agent-output.txt', kind: 'edit', status: 'pending', locations: [{ path: <cwd>/mock-agent-output.txt }], rawInput: { path, content: 'mock write ok' }, ... }`；`options`: `allow-once`/`allow-always`/`reject-once`，kind 分别为 `allow_once`/`allow_always`/`reject_once`。 |
| 2 | `fs/read_text_file` | `clientCapabilities.fs.readTextFile === true` | `{ sessionId, path: <cwd>/mock-agent-readme.txt }`。 |
| 3 | `fs/write_text_file` | `clientCapabilities.fs.writeTextFile === true` | `{ sessionId, path: <cwd>/mock-agent-output.txt, content: 'mock write ok' }`。 |
| 4 | `terminal/create` | `clientCapabilities.terminal === true` | `{ sessionId, command: process.execPath, args: ['-e', "console.log('mock-terminal-ok')"], cwd }`。返回 `terminalId` 后依次：`terminal/wait_for_exit` → `terminal/output` → `terminal/release`（同一 `terminalId`）。 |
| 5 | 响应 | — | `{ stopReason: 'end_turn' }`。 |

行为规则：

- 权限结果 `{ outcome: { outcome: 'selected', optionId } }` 且 option 的 kind 为 `allow_once`/`allow_always` → 继续；
  `reject_once`、`{ outcome: { outcome: 'cancelled' } }`、未知 `optionId`/未知 outcome、或权限请求本身返回 JSON-RPC 错误
  → 不再发起后续客户端请求，立即响应 `{ stopReason: 'refusal' }`。
- 未声明的 fs/terminal 能力：跳过对应请求并写 stderr 日志。
- 客户端对 `fs/read_text_file`、`fs/write_text_file`、`terminal/wait_for_exit`、`terminal/output`、`terminal/release`
  返回 JSON-RPC 错误时：记录 stderr 并继续（`terminal/create` 失败则跳过后续 wait/output/release）。
- 非 `full` profile：跳过所有客户端能力演练，流式更新结束后直接 `{ stopReason: 'end_turn' }`。

### `session/prompt`（slow 模式）与取消

提示文本中任意文本块包含 `slow`（不区分大小写）时进入 slow 模式：

1. 发送 `agent_thought_chunk`（`slow 模式：每 150ms 输出一块，直到收到 session/cancel。`）
2. 等待约 1200ms（思考阶段可观察窗口，期间 `session/cancel` 仍可立即结束回合）
3. 发送 `agent_message_chunk`：`mock agent 收到慢速请求：<text>`
4. 每约 150ms 追加一块 `agent_message_chunk`（` …处理中 <i>`，同一 `messageId: mock-turn-<N>-slow`），
   **不会自动结束**，也不发起权限/fs/terminal 请求。
5. 客户端发送通知 `session/cancel { sessionId }`（或会话被 close、stdin EOF）：停止输出并响应
   `{ stopReason: 'cancelled' }`。

取消同样适用于普通模式：若取消发生在等待客户端反向请求（权限/fs/terminal）期间，待处理的客户端请求被内部丢弃，
prompt 响应 `{ stopReason: 'cancelled' }`；客户端之后补发的响应会被忽略（仅记录 stderr）。

### `session/prompt` 触发指令（用于协作运行时/端到端测试）

以下指令在**所有 profile** 下生效，且优先于 slow/普通模式（不发起权限/fs/terminal 演练）：

| 提示文本（去除首尾空白后） | 行为 |
| --- | --- |
| `ping`（不区分大小写） | 只发送一条 `agent_message_chunk`（`messageId: mock-turn-<N>-ping`，文本 `pong`），随后 `{ stopReason: 'end_turn' }`。用于验证崩溃恢复后的会话可用性。 |
| `/crash` | 发送一条 `agent_message_chunk`（`messageId: mock-turn-<N>-crash`，文本 `mock agent 即将崩溃`），约 20ms 后 `process.exit(1)` 退出进程（不返回 prompt 响应），模拟智能体进程崩溃。 |
| `mcp:<tool> [<json>]` | 通过 `session/new`（或 `session/resume|load`）传入的 `mcpServers` 中名为 `cotask` 的条目（缺省取第一项）启动 `args[0]` 指向的 MCP bridge（`process.execPath` 执行，环境变量合并 `server.env`），先 `initialize` 再 `tools/call { name: <tool>, arguments: <json> }`。结果以 `agent_message_chunk`（`messageId: mock-turn-<N>-mcp`）输出：成功为 `MCP_RESULT <json>`，失败为 `MCP_ERROR <json>`（错误码如 `mcp_not_configured` / `invalid_json_arguments` / `bridge_failed` 或 bridge 返回的错误体）。随后 `{ stopReason: 'end_turn' }`。无 `mcpServers` 时输出 `MCP_ERROR {"code":"mcp_not_configured","tool":...}`；参数不是 JSON 对象时输出 `invalid_json_arguments`。 |
| `/outside`（不区分大小写） | 依次请求 `fs/read_text_file` 读取 `<cwd 的父目录>/cotask-outside-read.txt` 与 `fs/write_text_file` 写入 `<cwd 的父目录>/cotask-outside-write.txt`（内容 `outside write ok`），并在 `agent_message_chunk`（`messageId: mock-turn-<N>-outside-read|write`）中输出 `OUTSIDE_READ_OK <content>` / `OUTSIDE_READ_FAILED <error>`、`OUTSIDE_WRITE_OK` / `OUTSIDE_WRITE_FAILED <error>`；客户端拒绝时继续下一项并 `{ stopReason: 'end_turn' }`。 |

### `session/list`

`params: { cwd?, cursor? }` → `{ sessions: [{ sessionId, cwd, title, updatedAt }] }`。
始终返回 3 个固定夹具会话；`cursor` 被忽略（无分页，响应中不含 `nextCursor`）。
若传入 `cwd`，返回的夹具会以该 `cwd` 作用域化并记住它（见“假设与偏差”）。

### `session/load`

`params: { sessionId, cwd, mcpServers }`。在返回 `{}` **之前**按顺序回放以下 `session/update`：

1. `user_message_chunk`：`messageId: replay-msg-user-1`，`请帮我整理本周评审待办`
2. `agent_thought_chunk`：`messageId: replay-thought-1`，`先读取评审记录，再整理待办。`
3. `agent_message_chunk`：`messageId: replay-msg-agent-1`，`好的，我来整理本周评审待办。`
4. `tool_call`：`toolCallId: replay-tool-1`，`title: 读取评审记录`，`name: mock_read`，`kind: read`，`status: in_progress`，`locations: [{ path: <cwd>/mock-agent-readme.txt }]`
5. `tool_call_update`：同一 `toolCallId: replay-tool-1`，`status: completed`，`rawOutput: { ok: true }`
6. `agent_message_chunk`：`messageId: replay-msg-agent-1`，`已整理出 3 条待办：① 修复登录问题；② 补充回归测试；③ 更新发布说明。`，`_meta: { mockEventId: 'replay-evt-dup-1' }`
7. **重复投递**：与第 6 条完全一致（同 `messageId`、同 `_meta.mockEventId`、同内容），模拟真实后端的重复事件
8. `plan`：3 条 entries（`读取评审记录` completed / `整理待办清单` completed / `同步给团队` pending）
9. `usage_update` 快照：`{ used: 1200, size: 128000, cost: { amount: 0.0123, currency: 'USD' } }`
10. （可选）`MOCK_ACP_REPLAY_EXTRA_MESSAGES=N` 时追加 N 条 `agent_message_chunk`：`messageId: replay-bulk-msg-1..N`，文本 `批量回放消息 1..N`
11. （可选，Draft）`token_usage`：`{ usage: { totalTokens: 150, inputTokens: 100, outputTokens: 50 }, model: 'mock-model' }`
12. `vendor_future_update`（同 prompt 的未知更新）

回放后返回 `{}`；会话被置为 active。未知 `sessionId` → `-32002`。

**Draft / 实验性 `token_usage` 门控**：对应 unstable schema 中 `clientCapabilities.session.tokenUsage` 的
Draft 能力，mock 不检查客户端能力，仅当启动时传入 `--emit-draft-token-usage` 或
`MOCK_ACP_EMIT_DRAFT=1` / `MOCK_ACP_DRAFT_TOKEN_USAGE=1` 时才发送；默认不发送。
`usage_update` 始终为快照（不随 `token_usage` 累加）。

### `session/resume`

`params: { sessionId, cwd, mcpServers }` → `{}`，**不回放**任何更新；会话置为 active。未知 `sessionId` → `-32002`。

### `session/close`

`params: { sessionId }` → `{}`。取消进行中的 turn 并置为 closed；未知 `sessionId` → `-32002`。

### `session/set_config_option`

- 未设置 `MOCK_ACP_SESSION_CONFIG_OPTIONS` 或取其它值时为默认模式：`session/new` 的 `configOptions` 为单个 `model` select（4 个 mock 模型 `auto` / `qmodel_latest` / `dfmodel` / `mmodel_latest`，当前值 `dfmodel`），`models` 同步返回；`session/set_config_option` 仅接受 `configId=model` 与合法模型值并返回 `{ configOptions }`，未知 `configId` 返回 `-32601`；`session/load` 与 `session/resume` 返回 `{}`。既有测试依赖此行为。
- 显式设置 `MOCK_ACP_SESSION_CONFIG_OPTIONS=0` 时关闭配置能力：`session/new` 的 `configOptions` 为 `[]`，`session/set_config_option` 返回 `-32601`。
- 设置 `MOCK_ACP_SESSION_CONFIG_OPTIONS=1` 时 `session/new` 的 `configOptions` 为两个 select 选项：`model`（15 个选项，当前值 `auto`，值与展示名依次为 `auto` / `qmodel_latest` / `qmodel_38max` / `qfmodel` / `jmodel` / `gmodel_latest` / `gmodel` / `gfmodel` / `kmodel_latest` / `kmodel` / `dmodel` / `dfmodel` / `mmodel_latest` / `mmodel` / `xmodel`，并带 `description` 字段，与 Qoder CN CLI 1.2.6 的真实 ACP 返回一致）与 `thought_level`（`high` / `max` / `low` / `none`，展示名 `高` / `最高` / `低` / `无`，当前值 `high`）；`models` 仍为 `{ availableModels: [], currentModelId: 'auto' }`。
- `params: { sessionId, configId, value }`：会话必须存在且 active/closed 均可；未知 `configId` 或不在选项内的 `value` 返回 `-32602`；命中 `MOCK_ACP_CONFIG_REJECT_IDS` 时返回 `-32603`；成功时更新该会话当前值、返回 `{ configOptions }` 并在配置了 `MOCK_ACP_CONFIG_LOG` 时追加一行 `{ sessionId, configId, value }`。
- 同一开关开启时，`session/load` 与 `session/resume` 也返回该会话的 `configOptions`（夹具会话初始为 `model=auto`、`thought_level=high`）；`MOCK_ACP_CONFIG_NULL_CATEGORY=1` 时两个配置项的 `category` 为 `null`，`MOCK_ACP_CONFIG_MODEL_CHOICES` 可裁剪模型选项。
- 测试位于 `test/session-config.test.mjs`；`test/helpers.mjs` 启动子进程前会清除继承的 `MOCK_ACP_SESSION_CONFIG_OPTIONS`、`MOCK_ACP_CONFIG_LOG`、`MOCK_ACP_CONFIG_REJECT_IDS`、`MOCK_ACP_CONFIG_NULL_CATEGORY`、`MOCK_ACP_CONFIG_MODEL_CHOICES` 与 `MOCK_ACP_LOAD_DELAY_MS`，避免宿主机环境污染。


## ACP auth（opt-in）

仅当传入 `--auth` 或 `MOCK_ACP_AUTH=1` 时启用，供 `acp-host` 与外部智能体登录/登出流程联调：

- `initialize` 额外返回 `authMethods`（`internal`）。
- `auth/status {}` 返回 `{ state, accounts: [...], _meta: { 'codebuddy.ai/userinfo': ... } }`；
  `accounts` 与 `_meta` 是**故意附带的敏感元数据**，CoTask 消费端必须丢弃且不得展示。
- `authenticate { methodId }` 仅接受 `internal`（空/非字符串/其它值返回 `-32602`），
  立即发送 `_codebuddy.ai/authUrl` 通知：
  `{ authUrl, provider: 'external', account: 'mock-account', email: 'mock@example.test' }`；
  其中 `provider` 故意固定为 `external`（即使 `methodId=internal`），`account`/`email` 为敏感字段，
  消费端只能读取并校验 `authUrl`。`immediate`/`error` 响应中的 `_meta['codebuddy.ai/userinfo']`
  同样为敏感元数据，消费端必须丢弃。
- `logout {}` 将状态置为 `unauthenticated` 并返回 `{}`。
- 测试位于 `test/auth.test.mjs`；`test/helpers.mjs` 启动子进程前会清除继承的
  `MOCK_ACP_AUTH`、`MOCK_ACP_AUTH_INITIAL`、`MOCK_ACP_AUTH_STATE_FILE`、`MOCK_ACP_AUTH_MODE`
  与 `MOCK_ACP_AUTH_URL`，避免宿主机环境污染。

## 错误矩阵

| 场景 | code | message | data |
| --- | --- | --- | --- |
| 非法 JSON 行（含缺少 `jsonrpc` 之外的解析失败） | `-32700` | `Parse error` | –（`id: null`） |
| 批量数组 / 非对象 JSON / 非法 `id` 类型 | `-32600` | `Invalid request...` | –（`id: null`） |
| 未 `initialize` 就调用其它请求 | `-32600` | `Invalid request: ACP connection must be initialized before '<method>'` | – |
| 未知方法 | `-32601` | `"Method not found": <method>` | `{ method }` |
| profile 未声明的方法（list/load/resume/close） | `-32601` | `"Method not found": <method>` | `{ method, reason: 'capability_not_advertised', profile }` |
| 参数缺失/类型错误（如缺少 `cwd`/`sessionId`/`prompt` 数组、`protocolVersion` 非数字） | `-32602` | `Invalid params: ...` | 视情况 |
| 不支持的 `protocolVersion`（≠ 1） | `-32022` | `Unsupported protocol version` | `{ requested, supported: [1] }` |
| unknown / inactive / closed 会话上的 `prompt`，或 unknown 会话上的 `load`/`resume`/`close` | `-32002` | `Resource not found` | `{ sessionId }` |
| 同一会话并发 `session/prompt` | `-32603` | `Internal error: session already has an active prompt turn` | `{ sessionId }` |
| 未启用 `--auth`/`MOCK_ACP_AUTH=1` 时调用 `auth/status`/`authenticate`/`logout` | `-32601` | `"Method not found": <method>` | `{ method }` |
| `authenticate` 参数非对象/缺少非空 `methodId`/未知 `methodId` | `-32602` | `Invalid params: ...` | 视情况 |
| `MOCK_ACP_AUTH_MODE=error` 的 `authenticate` | `-32603` | `mock authenticate failed for mock@example.test` | – |

通知（无 `id`）出错不会产生响应；未知通知被忽略并记录 stderr；`session/cancel` 对空闲会话是安全的 no-op。

## 假设与已知偏差（供团队负责人 / `acp-host` 参考）

1. **SDK `ClientApp` 对未知 `sessionUpdate` 的处理**：`@agentclientprotocol/sdk` 2.16.1 的 `ClientApp`
   内置 `SessionUpdateRouter` 用封闭的 zod 联合解析每条 `session/update`（`sessionUpdateParser.parseAndShare`）。
   遇到 `vendor_future_update` 时，该通知被当作 `-32602 Invalid params` 处理错误并打印
   `Error handling notification { method: 'session/update', code: -32602, message: 'Invalid params' }`，
   **该更新被丢弃**（连接不中断，同一 turn 的其余更新与 `stopReason` 正常）。已用官方 SDK 2.16.1 客户端实测：
   `initialize`、`session/list`、`session/load`、`session/resume`、`session/new`、`session/prompt`（含权限/fs/terminal
   全部反向请求）、slow + `session/cancel`、`session/close` 均通过验证，仅回放与 prompt 中的 `vendor_future_update`
   各产生 1 条上述警告。若需要保留未知更新，`acp-host` 应基于原始 JSON-RPC 流（或自行校验）处理 `session/update`，
   不要依赖 SDK 的封闭校验。注意 SDK 的 `ClientContext.request()` 会把 `session/load|resume|close` 的 `-32002`
   映射为成功 `{}`（`treatSessionNotFoundAsSuccess`），直接调用 `session/prompt` 仍会收到 `-32002`。
2. **`terminal/create` 的 command**：使用 `process.execPath`（当前 Node 绝对路径）加
   `args: ['-e', "console.log('mock-terminal-ok')"]`，避免在不同 shell 下解析 `node`，并保证
   客户端真实执行时无需 PATH 查找。
3. **`session/list` 的 `cwd` 作用域**：夹具会话是静态数据，传入 `cwd` 时直接以该路径填充并记住，
   不校验目录是否真实存在（因此可用不存在的路径做确定性测试）。
4. **新会话不进入 `session/list`**：`session/new` 创建的会话用于 prompt/slow/cancel 测试，列表始终只含 3 个夹具。
5. **`session/close` 只在 `full` profile 声明**（`sessionCapabilities.close`）；其它 profile 调用返回 `-32601`。
6. **`session/load` 的 `cwd`**：未传 `cwd` 时沿用会话已有 `cwd`（来自上次 list/load/resume 或 `MOCK_ACP_DEFAULT_CWD`）。
7. **`prompt` 输入**：文本块按顺序用 `\n` 拼接；非文本块（image/audio/resource/resource_link 等）不参与命令触发判断，
   普通回复会额外输出一个 `agent_message_chunk` 汇总收到的附件类型（`（mock-agent 已接收附件：...）`），便于断言 ACP 投递。
   仅含文本块时 `agent_message_chunk` 的文本仍为三个 chunk 顺序拼接。
8. **slow 模式取消后不再发送收尾 chunk**：直接以 `{ stopReason: 'cancelled' }` 结束（规范允许“可选发送最终 chunk”）。
9. **`initialize` 可重复调用**：每次都会按当前 profile 重新返回能力并更新客户端能力记录；不做拒绝。
10. **JSON-RPC 批量请求不支持**（数组 → `-32600`）；每帧必须单行且以 `\n` 结尾。

## 测试

```bash
# 仓库根目录
corepack pnpm exec vitest run tests/mock-acp-agent
# 或在包目录下
corepack pnpm --filter @cotask/mock-acp-agent test
```

测试用例位于 `test/*.test.mjs`，通过 `process.execPath` 直接启动 `src/index.js`，
在 stdio 上收发原始换行 JSON-RPC，覆盖：profile 能力矩阵与门控、协议协商错误、prompt 全流程与
权限/fs/terminal 演练（含跳过与错误容忍）、slow 模式与取消（含等待反向请求期间取消与迟到响应）、
`session/list|load|resume|close` 与回放重复事件、Draft `token_usage` 门控、`-32700`/`-32600`/`-32601`/
`-32602`/`-32002`/`-32022` 错误、stdout 纯净性、stdin EOF 干净退出。

## 限制

- 不执行真实文件读写或终端命令（只发起反向请求，由客户端决定如何响应）。
- 不校验 `mcpServers` 内容（仅要求是数组并原样保存）；仅 `mcp:<tool>` 触发指令会启动所配置的 MCP bridge 发起工具调用。
- 无真实模型推理；LLM 语义由 `@cotask/mock-services` 的 `/llm` 端点或上游真实服务承担。
- 单连接、单进程；无持久化。
