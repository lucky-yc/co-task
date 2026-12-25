# ADR-0009: M2 任务状态机、ACP 会话编排、权限矩阵与 MCP 主动建任务实现决策

- 状态：Accepted
- 日期：2026-12-25
- 相关：方案书 §3.2、§3.3、§4.2.2、§4.3、§4.4、§4.5、§5、§8.2 M2、§8.4 #3/#4/#5；ADR-0002、ADR-0004、ADR-0006、ADR-0008

## 背景

M2 需要打通「任务 → ACP 会话 → 流式/权限/验收 → Agent 主动建任务」主链路：任务状态机与事件日志、会话编排（启动/发消息/取消/崩溃恢复）、权限策略矩阵与用户确认、工作区内外文件与终端守卫、MCP 桥与主进程回环 RPC、主动建任务默认关闭/审计/确认/撤销、renderer 实时数据接入。外部真实 Agent 与三源账号仍缺失，本阶段全部以 mock ACP Agent 驱动。实现过程中冻结以下约定。

## 决策

1. **任务状态机与事件**
   - `packages/core/src/tasks.ts` 定义 `TaskStatus`（`todo`/`in_progress`/`waiting_user`/`waiting_acceptance`/`done`/`canceled`）、`TaskAction`（`start`/`block`/`unblock`/`submit_acceptance`/`accept`/`reject`/`cancel`/`reopen`）与纯函数 `applyTaskTransition`：`submit_acceptance` 同时写入 `acceptanceMethod: 'manual' | 'acceptance'`；`accept`/`reject` 仅允许 `waiting_acceptance`；非法迁移抛出 `AppError('CONFLICT')`。
   - 主进程 `tasks:create`/`tasks:transition` 处理器（`collaboration-runtime.ts`）调用状态机并写入任务事件（`actor` 为用户或系统）；会话保存/等待确认等系统动作同样留事件。`tasks:list` 支持 `status`/`projectId`/`assigneeAgentId` 过滤。

2. **会话编排与权限**
   - `SessionManager`（`apps/desktop/src/main/services/collaboration/session-manager.ts`）管理 ACP host 子进程与 `@agentclientprotocol/sdk` 客户端：`startSession` 要求任务为 `todo`，以 `dataDir/agents/<agentId>` 为工作目录，通过 stdio 启动 Agent 并注入唯一的 `cotast` MCP server 条目（`ELECTRON_RUN_AS_NODE=1` + 桥 CLI + 每会话一次性 `session_token`）。Agent 进程环境使用 `buildSanitizedEnv` 脱敏（剔除 `COTAST_*` 与 secret 类变量）。
   - 权限矩阵 `decideToolAction(mode, kind, location)`：`read_only` 允许工作区内读、拒绝写/终端/区外；`ask` 自动允许读，写入/终端/区外需确认；`auto_edit` 自动允许写，终端/区外确认；`full_access` 允许工作区及 `allowedRoots` 内操作，区外仍需确认。`location` 区分 `workspace`/`allowed_root`/`outside`。
   - `PermissionBroker` 维护内存态待确认提示与会话级授权（`allow_session` 仅在本会话内生效，切换新会话或重启后不保留）；待确认 5 分钟超时自动视为取消。`allow_once` 对区外路径只附加一次性额外根；`allow_session` 区外路径加入 `sessionApprovedRoots`。`ask`/`auto_edit`/`full_access` 的区外访问与所有写/终端按矩阵走确认；`read_only` 直接拒绝并记 `denied`。
   - 任务与会话联动：首个权限请求将任务置为 `waiting_user(permission)`；`fs.read`/`fs.write`/`terminal.created`/`terminal.output`/`terminal.exited` 通过 `SessionEventEnvelope` 广播（补齐 §4.2.2 契约扩展）；消息结束由系统 actor 提交验收（`submit_acceptance`）。

3. **ACP 事件映射与脱敏**
   - `apps/desktop/src/main/services/collaboration/acp-mapper.ts` 将 ACP session update 映射为 `SessionEventInput`：`message.delta/completed`、`thought.delta/completed`、`tool_call.upsert`、`plan.updated`、`permission.requested/resolved`、`session.info_updated`、`usage.updated`、`turn.completed`、`fs.*`、`terminal.*`。事件信封带 `seq`、`eventId`、`origin`（`local`/`acp_live`/`acp_replay`）、`schemaVersion: 1`。
   - `redact.ts` 对审计参数与摘要做键名脱敏（token/secret/password/api_key/credential 等）与文本脱敏（`Bearer ...`、`token=...`、`x-cotast-session-token: ...`），并限制深度/数组长度/字符串长度。

4. **取消、崩溃与重启恢复**
   - `cancelSession` 结束当前 turn 并终止 Agent 进程树，事件流保留；并发 `sendMessage` 被拒绝。Agent 进程异常退出时写 `session.closed {reason:'agent_crashed'}` 并将会话置为 `error`。
   - `recoverSession` 仅允许 `error` 会话恢复：重新拉起 Agent 进程，若 Agent 声明 `sessionCapabilities.resume` 则 `resumeSession(acpSessionId)`，失败或未声明则回退 `newSession`，会话回到 `idle` 并追加 `session.resumed`，随后可继续 `sendMessage`。`reconcileStaleSessions` 在启动时处理上次残留的打开会话：置为 `error`、追加 `session.closed {reason:'app_restart'}`、将关联任务 `block(question)`，等待用户恢复。

5. **MCP 桥、回环 RPC 与主动建任务**
   - `McpRpcServer` 仅监听 `127.0.0.1` 随机端口，仅接受 `POST /rpc`，校验 `x-cotast-session-token` 头并解析为 `{sessionId, workspaceId, agentId}` 作用域（调用方无法传入或伪造）；请求体上限 64KB，超限返回 413；正文中出现 `session_token` 等禁止键返回 400；工具错误以 `{ok:false,error:{code,message}}` 返回，内部异常只回 `internal_error`。
   - `SessionTokenRegistry` 每次启动会话生成随机 token 并注册，会话关闭即注销；token 仅经环境变量传入桥进程并由桥放入 HTTP header，不进入工具参数、日志或 RPC body。
   - `ProactiveService` 工具集：`task_create`、`task_update`、`task_list`、`todo_add`、`inbox_list`、`inbox_link_task`（后两者 M2 返回 `not_implemented`，留待 M4）。默认 `canCreateTasks: false`：`task_create` 只生成 `pending_confirmation` 草稿并写 `mcp_audits`，不创建任务；开启后自动创建（`sourceType:'agent'`）并支持 `undo`（任务已启动则拒绝撤销）；用户 `confirm`/`reject`/`undo` 均校验工作区归属。`task_update` 仅允许 Agent 修改自己创建或被指派的任务，标题/截止日期变更需确认，描述/状态可直接更新；`task_list` 仅返回作用域工作区任务。每日主动创建上限默认 50（`proactiveDailyLimit`），每会话每分钟 60 次调用限流，`idempotency_key` 按会话去重。每次调用（含错误/拒绝）写审计记录。

6. **IPC、预加载与渲染进程实时接入**
   - `@cotast/core` 的 `IPC_CHANNELS`/`IPC_CONTRACTS` 新增任务 4、项目 1、智能体 3、会话 7、主动审计 4、`session:event`、`workspace:changed` 共 20 个通道；主进程 `register.ts` 新增 `broadcastSessionEvent`/`broadcastWorkspaceChanged`，写操作后按作用域广播失效通知。`window.api` 冻结暴露 `tasks`/`projects`/`agents`/`sessions`/`proactive`/`workspace` 桥，保持 `sandbox`/`contextIsolation` 与发送方校验不变。
   - 渲染进程在存在 `window.api` 时采用实时数据：任务看板/列表、任务详情与事件、会话时间线（流式增量/工具调用/计划/用量/权限卡）、智能体权限设置、项目列表、主动创建审计卡片（确认/拒绝/撤销）来自主进程 IPC；收件箱、数据源、待办、用量与统计仍为原型 fixture（M3/M4 接入）。无桥接环境（纯浏览器/Storybook 式预览）保留 fixture 回退。

7. **Mock 优先与诚实边界**
   - 会话链路的自动化验证全部由 `tests/mock-acp-agent` 驱动：支持 `ping` 即时回复、`/slow` 慢流（取消测试）、`/crash` 进程崩溃、`/outside` 工作区外读写、`mcp:<tool> [json]` 经桥调用 MCP 工具（覆盖 4 种 profile）。上述结果仅证明编排、权限、审计与恢复逻辑，不等于与真实 ACP Agent 的兼容性（§8.4 #3 仍待真实 Agent 补验）。
   - 打包形态下 mock Agent 不随包内置（`isPackaged` 时仅种子占位、无 command），`mcp-bridge` 打包资源路径 `resources/mcp-bridge/cli.js` 仅完成配置与构建校验，未在打包应用内做端到端实测；未打包主路径以真实 Electron 冒烟与 E2E 验证。
   - 真实三源账号（§8.4 #4）、Windows 签名/Apple 公证/macOS 13+（§8.4 #11）、崩溃率 ≥99.5% 均未验证；M2 仅可声明「mock 主线通过」。

## 后果

- 所有会话事件必须先在 `packages/core/src/session-events.ts` 注册 schema 并同步 `reduceSessionEvents` 投影归约，再在主进程发送；`fs.*`/`terminal.*`/`proactive.task` 已成为正式事件类型。
- 权限判断只能经 `decideToolAction` 与 `PermissionBroker`，不得在调用点旁路；会话级授权不持久化，不要将其写入数据库或跨会话复用。
- MCP 工具扩展必须同步 `packages/core/src/mcp-tools.ts` 的严格 schema（`.strict()`）与 `ProactiveService` 策略，并补充安全测试；`inbox_*` 工具在 M4 实现前保持 `not_implemented`。
- 渲染进程实时数据依赖 `session:event`/`workspace:changed` 广播与 IPC 重新拉取；新增写操作须广播对应作用域。实时模式下的 fixture 残留（收件箱/数据源/待办/用量/模型价格/统计）在接入前不得被当作真实数据展示给用户判断（界面需保持原型定位或在 M3/M4 替换）。
- 后续里程碑需补验：真实 2 个 ACP Agent 会话链、打包应用内 MCP 桥与 Agent 启动、macOS 13+ 行为、三源真实账号。

## 审查关闭记录

- 待 M2 代码审查后补充。

## 备选

- 将会话事件直接以渲染进程事件对象透传：契约分散且无法做 schema 版本管理与投影归约，改为 core 统一信封与 zod schema，否决。
- 权限矩阵放在 Agent 进程内或仅靠 ACP 请求提示：无法保证 `read_only` 与区外访问的统一拒绝与审计，改为主进程 `PermissionBroker` 统一决策，否决。
- 主动建任务默认开启：违背方案书「默认关闭、用户确认」的边界，且真实 Agent 误建任务代价高，保持默认 `canCreateTasks: false`，开启后仍有每日上限/限流/审计/撤销，否决默认开启。
- 为每个 Agent 常驻单个长连接进程：M2 先按会话启停简化生命周期与权限隔离，崩溃恢复以新进程 + `resumeSession` 兜底；常驻复用留待 M3/M5 按性能与真实 Agent 行为评估。
- 渲染进程实时接入时重写全部页面数据源：范围过大且收件箱/数据源/统计属 M3/M4，保留 fixture 回退并明确标注，避免阻塞 M2 主线。
