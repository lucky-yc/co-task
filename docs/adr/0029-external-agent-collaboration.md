# ADR-0029：同一会话内多外部智能体协同（@ 委派与共享会话上下文）

- 状态：已实现（2026-12-30；分支 `feat/external-agent-collaboration`，基于 `main` `f69661a`，未提交；mock/自动化验证范围）
- 相关：ADR-0020、ADR-0021、ADR-0025、ADR-0027、ADR-0028、`docs/privacy.md`、`docs/plan/status.md`

## 背景

CoTask 已接入提示词型本地智能体与三个 ACP 外部智能体（Qoder CN、WorkBuddy、Doubao），但每个外部智能体都是独立的 CLI 进程与独立的 ACP 会话上下文。产品需要：

1. 在同一 CoTask 会话中通过 `@` 指令让一个外部智能体委派另一个外部智能体（例如 Qoder CN 委派 WorkBuddy / 豆包），也支持用户首条消息用 `@智能体` 指定根执行者，再由其反向委派其他外部智能体；
2. 多个外部智能体虽然 CLI 侧上下文彼此独立，但能在 CoTask 会话上下文中完成工作任务——委派方看得到共享会话记录，被委派方也能拿到会话背景，结果回到委派方并继续同一任务；
3. 不破坏既有单智能体会话、事件契约与权限边界；所有新增持久化与事件保持严格校验。

## 决策

### 1. 混合多参与者会话模型（一个 CoTask 会话，多个按需 ACP 会话）
- 一个 CoTask `sessions` 行与一个主 `LiveSession` 仍是唯一会话主体；被委派或被首条 `@` 选中的外部智能体按需惰性创建 `LiveSession`，挂在 `primary.delegates`（按 `agentId` 索引），与主会话共享 `sessionId`、`workspaceRoot`、`sessionApprovedRoots`、MCP token 注册表与权限中介（broker），不新建会话或工作区。
- 委派方或根智能体若不在 `LiveSession` 集合中，通过 `ensureDelegate` 创建上下文：外部智能体按 `agentId` 解析，先 `assertAgentRunnable` 预检（失败立即置智能体运行时 `health: 'error'` 并广播 `agents`，再抛出）；预检通过后按 ACP 能力尝试恢复持久化 ACP 会话，能力缺失或恢复失败时回退新建 ACP 会话。
- 新增迁移 `0006_session_participants.sql` 与 `session_participants(session_id, agent_id, acp_session_id, created_at, updated_at)` 表（主键 `(session_id, agent_id)`，外键级联删除，按会话索引），仓储 `apps/desktop/src/main/db/repos/session-participants.ts` 提供 `listSessionParticipants` / `getSessionParticipant` / `saveSessionParticipant`；upsert 在传入 `acpSessionId` 为空时保留既有值，避免异步落库清掉已恢复会话 ID。DB smoke 增加参与者 upsert/list 检查。
- 委派上下文随主会话关闭/退出/销毁释放；同一 `agentId` 在单会话内只保留一个委派上下文，忙碌时拒绝并发委派。

### 2. `@` 路由与顺序委派协议
- `agent-mentions.ts` 提供两套解析：
  - `resolveLeadingAgentMention`：仅解析用户首条消息开头的 `@名称`，名称大小写不敏感、支持最长匹配、ASCII 边界 `[A-Za-z0-9_-]` 限制，并剥离紧随的分隔符（空白、全角空格、`:`、`：`、`,`、`，`、`、`、`-`、`—`）；只匹配已启用智能体。用户原始消息事件仍保存完整原文；发给根智能体的当前请求体去掉前缀提及。
  - `parseDelegationDirectives`：从已完成智能体输出中寻找独立成行的 `@名称 任务说明`，忽略围栏代码块（```` ``` ```` / `~~~`）；每行最多一个委派指令，支持带引号名称。
- 委派按顺序逐个执行（不做并发/后台任务），每个委派产生严格的 `delegation.requested` / `delegation.completed` 追加事件：请求携带 `delegationId`、`fromAgentId/Name`、`toAgentId/Name`、`task`；完成事件携带 `delegationId`、`status`（`running | completed | failed | cancelled`）、可选摘要；`@cotask/core` 严格 Zod schema 校验，既不进入对话记录 reducer，也不参与共享上下文转录。
- 被委派智能体收到的请求体为 `【来自 @委派方 的委派任务】\n任务\n请完成该任务，并用最终回复给出可供委派方使用的结果摘要。`；完成后把结果以 `【委派结果】` 回到委派方，标注 `已完成` / `失败` / `已取消` 与截断后的摘要（`DELEGATION_RESULT_MAX_CHARS`），然后继续委派方同一回合。
- 护栏：禁止委派自己、禁止委派祖先链（防环）、最大深度 `MAX_DELEGATION_DEPTH = 3`、每回合最多 `MAX_DELEGATIONS_PER_TURN = 6` 次委派、同一参与者最多 `MAX_PARTICIPANT_ROUNDS = 3` 轮、同一委派方/目标/任务文本去重；缺失/禁用/其他工作区/已忙碌目标会被跳过；被委派方崩溃、拒绝（`stopReason: 'refusal'`）等失败转为 `failed` 委派结果回传，不改变根回合失败/取消语义。慢速被委派方被取消时写入 `cancelled` 结果，主会话可继续后续消息。

### 3. 共享会话上下文桥接
- `shared-context.ts` 从追加事件中提取可共享转录：合并同一 `messageId` 的 `delta` 与 `completed`（用户按 `user:${messageId}`，智能体按 `agent:${agentId}:${messageId}` 或名称/空身份区分），按 `seq` 排序并丢弃空文本；不读取/暴露 ACP 内部私有上下文或凭据。
- `buildSharedContextPreamble` 默认限制 `maxChars = 6000`、`maxMessages = 10`、`maxMessageChars = 1200`，逐条与整体截断并追加 `…`，文本经既有 `redactText` 脱敏。前导块以 `【CoTask 共享会话上下文】` 开头，包含会话/任务/查看者/协作者信息与安全规则，随后在 `--- 共享记录开始 ---` / `--- 共享记录结束 ---` 之间列出最近转录（说话人标为 `用户` 或 `@名称`）。
- `buildSharedSessionPrompt` 在共享前导块后追加 `\n\n【当前请求】\n${body}`。仅当存在其他已启用协作者/已有委派上下文，或显式 `forceContext` 时才注入前导块，避免单智能体会话提示词回归；根回合通过 `skipMessageId` 排除当前用户消息，避免重复。mock ACP Agent 以最后一个 `【当前请求】\n` 之后文本作为请求正文，兼容旧提示词；委派前导块与请求体同样注入被委派方。

### 4. 事件归属、渲染端隔离与协作 UI
- `packages/core/src/session-events.ts` 为归属事件类型增加可选 `agentId` / `agentName` 字段（严格 schema），并定义 `ATTRIBUTED_EVENT_TYPES`（消息/思考/工具/计划/权限/命令/用量/回合/文件/终端等 ACP 事件）。`acp-event-mapper` 接受归属参数；`SessionManager.appendEvents` 在 `live.agentName` 存在时自动补齐归属（跳过用户消息、已有 `agentId`、broker 与委派事件），保证事件可追溯到具体外部智能体且旧事件无需迁移。
- 核心 reducer 使用 `attributedRefId`：仅带归属的事件引用 ID 加 `${agentId}:` 前缀，保持既有未归属事件行为不变；计划 ID 归属时变为 `plan:${agentId}`。
- 渲染层 `live.ts` 对带归属的 `message` / `thought` / `tool_call` / `plan` 引用加 `agentId` 命名空间，避免不同外部智能体复用相同 fallback ID（如 `agent-message`、`same-tool`）时互相覆盖；新增 `delegation` 时间线叶子项，把 `delegation.requested` / `delegation.completed` 合并为委派卡片。
- UI：`SessionsPage.tsx` 新增 `DelegationCard`（展示委派方、目标、状态徽标、委派任务与结果摘要/等待态）、智能体输出元信息头（`AgentOutputMeta`：外部智能体/主智能体图标、名称、当前模型、外部智能体思考强度与 `M月D日 HH:mm` 时间；时间取自 `agent_message.createdAt`，模型按会话覆盖、外部运行设置默认模型、模型探测与历史用量优先级解析，思考强度按需读取并缓存外部智能体运行设置）与 `.chain-step__agent` 步骤归属标签；输入框 `@` 面板纳入已启用智能体。样式追加到 `app.css`，不改既有规则。

### 5. mock 与测试夹具
- `tests/mock-acp-agent/src/agent.js` 增加 `MOCK_ACP_PROMPT_LOG` JSONL 日志（`sessionId`、原始 `prompt`、提取后的 `requestText`），供断言共享上下文/请求剥离；新增 `MOCK_DELEGATE @目标 任务`（支持引号目标名称）、`MOCK_CRASH`、`MOCK_REFUSE` 指令与慢速回合取消测试；mock 会话 ID 从 `mock-session-4` 起递增，避免与既有历史夹具冲突。
- 测试运行时存储 `apps/desktop/test/collaboration/runtime-store.ts` 增加参与者 Map 与持久化读写，供 `session-manager.test.ts` 验证参与者落库与恢复。

## 影响与限制
- 本次仅完成 mock/自动化级验证；真实 Qoder CN / WorkBuddy / Doubao 三个 CLI 账号下的多智能体 ACP 联合调度、真实上下文兼容性与真实 ACP resume 行为未验证，不改变 §8.4 #3 与既有 RC 未通过结论。
- 委派为串行执行，深度/预算/轮次护栏为固定常量；被委派方输出中的委派指令只在独立行且不在代码块时生效，复杂自然语言委派仍依赖模型遵循提示词。共享上下文受 6000 字符/10 条消息/单条 1200 字符截断与既有脱敏限制，超长会话不会完整透传；敏感信息仍以脱敏为边界而非强隔离，不应让不可信外部输出直接驱动高权限操作。
- 委派参与者持久化的 `acp_session_id` 仅在 ACP `resume` 能力可用且恢复成功时复用；恢复失败回退新建 ACP 会话并在后续调用继续更新，因此 CLI 侧自身历史可能不连续。委派上下文与主会话共享工作区/权限审批，权限请求仍按既有 broker 规则逐个确认或会话内授权。
- 事件新增字符字段均为可选，未归属事件、旧事件回放与单智能体时间线保持兼容；渲染端对未归属事件不加命名空间，仅在带 `agentId` 时隔离。
- 视觉回归：`corepack pnpm test:visual` 本分支结果 8 通过 / 8 失败，均与本次改动无关且未刷新基线：5 张设置/外部智能体页面基线差异仅来自工作区既有未提交 `SettingsPage.tsx` 删除“扩展/插件与扩展”侧栏分组；`sessions-light` 差异来自 `main` `f69661a`（工作区选择器、760px 会话列、Markdown inline token）后基线未同步；2 张统计基线因“近 7 天”窗口随当前日期漂移（12-22 vs 12-24）及最近任务排序并列漂移。本分支不修改这些基线，以免掩盖既有差异。

## 测试与证据
- 单元/回归（`corepack pnpm verify` 通过）：`apps/desktop/test/collaboration/agent-mentions.test.ts` 7 项（首条 `@` 解析、分隔符/边界/大小写、禁用/未知、委派指令、代码块忽略、引号名称等）；`shared-context.test.ts` 8 项（delta/completed 合并、按序、空消息丢弃、脱敏、截断、前导块与当前请求拼接、`currentRequestBody` 提取）；`mapper-broker.test.ts` 8 项（归属注入/跳过用户与既有、broker 无归属）；`renderer-live-timeline.test.ts` 10 项（跨智能体同 fallback ID 隔离、归属消息/思考/工具、委派卡片合并、消息时间戳与 `M月D日 HH:mm` 格式化）；`renderer-session-workspace.test.ts` 7 项（含外部智能体 provider 解析）；`packages/core/test/session-events.test.ts` 9 项（严格委派/归属 schema、reducer 命名空间与忽略委派）；`apps/desktop/test/collaboration/session-manager.test.ts` 61 项，其中新增 7 项外部智能体协同场景：正向委派+共享上下文、三智能体链式委派、首条 `@WorkBuddy` 反向委派回 Qoder CN、自委派/祖先环/禁用护栏、被委派方崩溃/拒绝失败回传、预检/启动失败处理、慢速被委派方取消后可继续使用。
- 全量门禁结果：`corepack pnpm verify` 通过（typecheck/lint/contrast/Vitest 110 文件 927 项/契约 2 文件 10 项/递归构建）；`corepack pnpm test:db` 通过（`passed:true`，含 `session_participants` upsert/list）；定向 E2E `collaboration.spec.ts` + `session-timeline.spec.ts` 7/7 通过（1.3m），外部智能体会话头部 E2E（`m8-external-agents.spec.ts`：Qoder 图标/名称/模型/思考强度/时间）通过；`corepack pnpm test:visual` 8/16 通过，失败项分类见上节。
- 未覆盖：真实三厂商 CLI 多智能体联调与真实账号；视觉基线未刷新；全量 E2E 与性能基准未在本分支重跑；macOS/Linux 未验证。

## 修订记录
- **2026-12-30 初版**：基于 `feat/external-agent-collaboration` 实现与 mock/自动化验证记录新增。
