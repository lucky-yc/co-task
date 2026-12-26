# ADR-0012: M5 会话中心、续聊、上下文包与使用统计

- 状态：Accepted
- 日期：2026-12-26
- 相关：方案书 §4.3.1、§4.4、§4.5、§5.5、§7.2、§8.2 M5、§8.4 #7/#8/#11；ADR-0002、ADR-0004、ADR-0006、ADR-0011

## 背景

M5 要将会话导入从后端能力推进到桌面会话中心，并落地本机使用统计与模型单价表：默认不导入厂商会话、显式多选导入与幂等刷新、支持 `session/resume`/`session/load` 续聊、能力缺失提示与上下文包；L1–L4 用量采集、未上报不伪造、上下文/Token 覆盖率、Agent 上报费用与本地估算按币种分离、筛选与 CSV、清空统计与保留期、模型单价表管理。真实 2 个 ACP Agent 与真实账号仍缺失，本阶段以扩展后的 scripted mock ACP Agent 驱动，继续遵守「mock 通过 ≠ 真实兼容」的诚实边界（ADR-0006）。

## 决策

1. **会话同步、续聊与上下文包**
   - `packages/core/src/session-sync.ts`、`sessions.ts`、`ipc.ts` 新增并冻结 IPC：`sessions:discover`、`sessions:import`、`sessions:import-runs`、`sessions:cancel-import`、`sessions:remove-imported`、`sessions:continue`、`sessions:manual-import`、`sessions:generate-context-pack`、`sessions:start-with-context-pack`；所有输入/输出用严格 zod 校验（`.strict()`），未知字段拒绝，会话查询强制工作区作用域。
   - `SessionSyncService`：发现仅记录元数据与运行审计，不写 transcript、不自动导入、不轮询；导入只接受用户显式多选（单批 ≤100、并发 2、单飞锁、可取消），回放经 `ReplayCollector` 收集，`commitReplayImport` 用确定性事件 id 与快照摘要幂等提交并原子重建投影；重复刷新不产生重复消息；`sessions:manual-import` 支持粘贴的外部历史（仍不可信、脱敏后保存）；移除本地导入副本时先释放该会话 live host/进程，再仅删除本工具数据，不调用厂商 `session/delete` 或 `session/set_title`。
   - 续聊（`SessionManager.continueSession`）：导入副本优先 `session/resume`，不支持时回退 `session/load` 回放（`ReplayCollector` → `onReplayCaptured` → `SessionSyncService.commitContinueReplay` → `commitReplayImport`），回放与导入均不记用量，只有后续真实回合才计入；`cwd` 位于已配置工作区根之外时必须显式 `authorizeCwd`，否则返回 `requiresAuthorization` 且不启动进程；工作目录不存在/智能体停用/缺失能力返回明确 `AppError`（含上下文包提示），不读取厂商历史文件、不引入厂商适配器。
   - `ContextPackService`：只读取会话投影中的 `user_message`/`agent_message`（不导出思考、权限原文），用 `redactText` 脱敏 token/secret/password/api_key、Bearer 与 `x-cotast-session-token` 等敏感赋值，输出带「不可信数据」声明与来源告警（根外、回放、截断等）的 Markdown，受 `maxTurns`/`maxChars` 限制；`sessions:start-with-context-pack` 创建新的本地会话/任务并注入上下文包，不覆盖原会话。
   - 渲染端会话中心：按 Agent 分组，`默认不导入`、多选导入/刷新、导入运行记录与取消、移除本地副本、能力缺失提示与上下文包入口、续聊授权确认、`session/list` 刷新幂等；时间线全部经默认 `ReactMarkdown`（未启用 `rehype-raw` 等插件、无 `dangerouslySetInnerHTML`）渲染，厂商/外部内容以转义文本显示，不可信内容仅作引用。

2. **使用统计（L1–L4 与费用语义）**
   - 统一落在既有 `usage_records`：L1 `turn_meta` 始终由 acp-host 回合事件记录（状态、stopReason、耗时、TTFT、工具调用、权限请求、`raw.contextObserved`）；L2 `app_llm` 由任务助手草稿调用记录（仅 `purpose=task_draft` 计入助手采纳）；L3 `session_snapshot` 按会话保留范围窗口内最新一条快照，用于上下文快照覆盖率与 Agent 上报费用；L4 实验性 Draft `token_usage` 仅在用户开启 `usage.tokenUsageDraft` 且启动 Agent 时显式声明 `clientCapabilities.session.tokenUsage` 才采集（`SessionManager` 注入能力，`UsageService.recordTokenUsage` 二次检查设置），存为 `source='acp_token_usage_draft'`，Draft id 幂等去重；`agent_extension` 与 `app_llm` 的 Token 明细按相同 turnId 归并。
   - 聚合在 `UsageService.getSummary` 完成：Token 总量只来自已上报明细，未上报时 `summary.tokens=null` 且 UI 显示「未上报」，绝不按 0 计；输出上下文快照覆盖率与 Token 明细覆盖率（<50% 以琥珀色提示）；Agent 上报费用（仅合法 ISO 币种、`costSource!=='none'`）与本地估算费用按币种分别汇总，不做汇率换算、不混加；估算费用在查询时按用户维护的 `model_prices`（取 `effectiveFrom <= 今天` 的最新记录）计算，不落盘、不内置价格；支持按时间（今日/近 7 天/近 30 天）、Agent、项目、模型筛选、助手采纳与系统调用排除；暂停/回放/续聊回放不产生回合用量，避免双计。
   - 统计设置与保留：`usage.retentionDays` 默认 180 天（7–3650），启动与更新设置时 `pruneExpired` 只清理过期 `usage_records`；`usage:clear` 仅删除当前工作区的 `usage_records`，不影响会话、任务、导入副本与单价表；单价表支持列表/按 ID 增改删/导入 JSON/导出 JSON/添加示例单价（示例不含真实价格承诺，仅用户显式添加）。
   - CSV 导出（`usage:export-csv`）：只导出聚合摘要与指标列（按总量/按日/按 Agent/按项目/按模型/按会话等），不含消息正文、标题原文外的会话内容或提示词；`csvCell` 对 `= + - @ \t \r` 开头字段加前导单引号，引号双写转义，防止电子表格公式注入。
   - 渲染端统计页接入实时数据：覆盖未上报/低覆盖/空态、筛选与刷新、CSV 导出、统计设置（保留期与实验性明细开关）、模型单价表抽屉（增改删/导入导出/示例）、清空统计确认；会话详情展示上下文快照、已上报费用与 Token 未上报状态。
   - 安全与边界：MCP 工具表面保持 6 个办公工具不变，统计/会话同步/上下文包工具不在 MCP 暴露且 RPC 拒绝未知工具；日志不打印密钥/Token/内容；主进程不新增外部写回；预加载 `window.api.usage`/`sessions` 方法纳入冻结窄接口并经过 senderFrame + zod 校验。

3. **Mock ACP Agent 与测试**
   - scripted mock ACP Agent 增加会话同步能力 profile（`full`/`list-only`/`load-only`/`resume-only`/`unsupported`，可用 `--profile` 或 `MOCK_ACP_PROFILE`），普通回合发 `usage_update`（used/size/cost）与未知厂商更新；当以 `--emit-draft-token-usage`、`MOCK_ACP_EMIT_DRAFT=1` 或 `MOCK_ACP_DRAFT_TOKEN_USAGE=1` 启动且客户端声明 `clientCapabilities.session.tokenUsage` 时发 Draft `token_usage`（其中 `MOCK_ACP_DRAFT_TOKEN_USAGE` 含敏感词会被宿主环境脱敏过滤，故测试优先用 `--emit-draft-token-usage`/`MOCK_ACP_EMIT_DRAFT`）；`session/load` 回放含 usage_update 与可选 Draft token_usage 的历史。
   - 测试：`packages/core`/`tests/contract` 契约；`usage-service.test.ts`、`runtime-m5-ipc.test.ts`、`context-pack.test.ts`、`markdown-sanitize.test.ts`、`session-manager.test.ts`、`session-sync-service.test.ts` 覆盖 L1–L4、未上报、覆盖率、分币种、单价、清空/保留、回放不双计、幂等刷新、续聊与能力路由；`tests/security/test/session-usage-security.test.ts` 5 项覆盖 MCP 工具白名单与 RPC 拒绝、上下文包脱敏/不可信告警、ReactMarkdown 渲染约束源码扫描、发现结果白名单与原型污染/上限；`tests/e2e/specs/m5-sessions-usage.spec.ts` 5 项覆盖发现→多选导入→幂等刷新→续聊/根外授权/不支持能力提示→未上报与实验性明细→单价→清空统计；视觉新增 `visual-stats.spec.ts` 覆盖未上报/低覆盖状态（`stats-unreported-light.png`、`stats-low-coverage-light.png`），`overview-stats-dark.png` 更新为实时空态基线并显式断言「暂无用量记录」；修复 `sessions-light` 因异步 toast 造成的基线漂移（截图前关闭 toast）。
   - 性能基准：新增 `tests/perf`（`@cotast/perf-tests`）与根脚本 `pnpm perf`，构造 100,000 条 `usage_records`（70k turn_meta、20k token 明细、9.5k app_llm、500 快照）调用 `UsageService.getSummary({ range: 'month' })`。M5 首测中位数 1351.4 ms（范围 1247.5–1552.5 ms），审查修复后复测中位数 1634.7 ms（范围 1574.1–1797.7 ms），均高于 §7.2 的 ≤300 ms 目标；按计划 M5 只建立基准并记录差距，SQL 聚合/投影优化列入 M6 性能任务，当前不宣称达标。

4. **诚实边界与缺口**
   - 所有会话同步/续聊/统计链路由 scripted mock ACP Agent 与本地数据驱动，未与真实 2 个 ACP Agent 联调（§8.4 #3 未验证）；真实 Agent 的 `session/list` 字段差异、回放时长/上限、resume 行为与 `usage_update`/Draft token_usage 兼容性待真实环境补验。
   - 真实三源账号（§8.4 #4/#6）、Windows 代码签名/Apple 公证/macOS 13+（§8.4 #11）、崩溃自由会话率 ≥99.5%、真实性能目标均未验证；`plugin-sdk` 许可证与仓库归属仍待用户确认。
   - 因此 M5 仅声明「带缺口里程碑」，不构成可发布结论，不创建 `v1.0.0-rc.1`。

## 后果

- 会话导入、续聊与上下文包只能由显式用户动作触发；禁止后台轮询/自动导入/读取厂商历史文件/调用厂商写接口；移除本地副本必须先释放 live 进程且仅删除本地数据。新增厂商会话能力需同步 `session-import` 能力路由、`SessionManager` 续聊路径与安全测试。
- 未上报的 Token 永远保持「未上报」（`null`/空），任何新 UI 或导出不得用 0 或估算值替代；费用必须按币种分列；估算费用只能查询时由 `model_prices` 计算，不得持久化或与上报费用混加。新增用量来源必须定义唯一幂等键并证明回放/续聊不双计。
- 实验性 Draft `token_usage` 必须同时受用户设置与客户端能力声明门控；关闭设置时不得采集；新增敏感环境变量名需检查 `packages/acp-host/src/process-utils.ts` 脱敏模式，不能为测试削弱脱敏。
- 文本/CSV 导出与上下文包必须保持脱敏与不可信标记；新增渲染路径不得引入 `dangerouslySetInnerHTML`、`rehype-raw` 或 `rehypePlugins`，安全测试会扫描渲染端源码。
- 100k 用量聚合当前超出 §7.2 目标（实测中位数 ~1.35–1.63 s vs ≤300 ms），M6 必须优化 `Summary` 聚合（下推 SQL/物化/分桶）并复测达标，或给出经评审的差距说明。
- 视觉基线新增 2 张使用统计状态基线并刷新深色统计空态基线；`sessions-light` 在截图前关闭 toast 以消除时序漂移。基线仍仅 Windows 11，UI 变更需人工检查并更新。
- 后续改动不得修改 MCP 工具表面以暴露统计/会话能力；若确需新增，必须先更新安全基线 ADR 并通过安全审查。

## 备选

- 把会话历史自动/定时导入：违背默认不导入与用户显式选择要求，并放大真实 Agent 回放风险；保持发现仅元数据、导入显式多选，否决轮询导入。
- 直接读取厂商本地历史文件或适配器解析：无法跨 Agent 兼容且易泄露/误解析厂商格式；采用 ACP `session/list`/`session/load`/`session/resume` 协议路径，不支持时提供上下文包，否决文件解析。
- 续聊只支持 `session/resume` 或只支持 `session/load`：真实 Agent 能力不一；两者能力路由并优先 resume、回退 load 且回放不计用量，否决单一路径。
- 未上报 Token 按 0 计算或用单价估算补全：会误导用户且混淆事实与估算；保持 `null`/「未上报」并单列覆盖率与估算费用，否决伪造 0。
- 在入库时持久化估算费用或把不同币种折算合并：会随价格表变化失真且引入隐式汇率；改为查询时估算、分币种汇总，否决持久化与混币。
- 在 M5 即重写 100k 聚合 SQL：需要额外迁移/索引设计与充分回归，M5 目标要求先建立可复现基准；M5 记录差距并在 M6 性能任务集中优化，否决在功能窗口内仓促改表。
- 使用同步 `safeStorage` 或把实验性 token_usage 默认开启：违背 ADR-0004 异步基线与最小采集原则；保持异步存储与显式双层门控，否决默认采集。

## 审查关闭记录

- 审查结论：修复后通过（无 P1/阻断项；3 项 P2 与 5 项 P3 全部在合入前关闭；100k 聚合性能差距按计划登记 M6，不宣称达标）。
- P2 #1 上下文包预览只读、无法在启动前编辑：`SessionsPage` 将上下文包预览改为可编辑文本框（`context-pack-editor`），切换智能体或包来源时重置，启动时校验裁剪并发送编辑后的文本；`m5-sessions-usage.spec.ts` 编辑并追加标记后启动会话，断言用户气泡包含该标记。
- P2 #2 待办窗渲染进程可调用统计/会话中心受限通道：`trust.ts` 新增 `MAIN_WINDOW_ONLY_CHANNELS`、`isMainWindowSenderUrl/Frame` 与 `isChannelAllowedForFrame`，`register.ts` 改为按通道和 frame 判定（仅可信顶层主窗口 `index.html` 可调用，`widget.html` 与子 frame 拒绝）；安全测试增至 9 文件 59 项（`ipc-foundation.test.ts` 19 项覆盖生产/开发 URL、主窗/待办窗/子框架）；`appearance.spec.ts` E2E 断言待办窗调用 `usage.getSummary` 与 `sessions.discover` 被拒绝。
- P2 #3 快照回退模型归属取了会话最早而非最新模型：`UsageService` 按记录倒序仅保留每个会话最新回合模型；`usage-service.test.ts` 新增「attributes snapshot fallback model to the latest session turn model」验证旧回合不计新模型费用、新回合归属正确。
- P3 模型单价币种歧义：`UsageService` 按模型聚合所有生效单价并依据会话快照上报币种选择匹配价，无法判定币种时不估算并计入 `unpricedTokenTurns`；新增双币种测试（CNY 会话估算 CNY 20，歧义会话不计价）。
- P3 续聊回退 `session/load` 时 `resumeMode`/采集标记不准确：`SessionManager` 在 load 回退路径以 `supportResume=false` 捕获回放并把实际 `resumeMode` 记为 `load`；mock ACP Agent 新增 `--fail-resume`，`session-manager.test.ts` 新增强制 resume 失败回退测试。
- P3 移除副本与续聊/恢复竞态、手动 resume-only 并发缺少锁：`SessionManager.isSessionRecovering` 接入 `SessionSyncService.removeImportedSession` 拒绝恢复中的移除；手动 resume-only 导入纳入会话导入单飞锁并二次检查已导入副本，失败写 `manual_lock` 审计；`session-sync-service.test.ts` 新增恢复中拒绝移除与并发手动导入幂等（仅一条运行记录）测试。
- P3 `sessions:start-with-context-pack` 启动失败遗留未关联任务：新增 `deleteUnlinkedTaskRecord`（仅删除无 sessionId 且无关联会话的任务及事件），`collaboration-runtime` 在 `startSession` 失败时回滚并广播任务刷新；`runtime-m5-ipc.test.ts` 新增启动前失败回滚测试。
- P3 统计页筛选与单价管理可用性：Agent 筛选改为可多选浮层（专有助手与指定智能体互斥）、单价抽屉新增按模型搜索与空态提示；`m5-sessions-usage.spec.ts` 覆盖多选切换与搜索/清空，视觉基线随工具栏更新并人工检查。
- 修复后复验：`corepack pnpm verify`（typecheck/lint 0 错；vitest 78 文件 624 项；契约 2 文件 8 项；全包构建）、`corepack pnpm test:security`（9 文件 59 项）、`corepack pnpm test:db`（通过）、`corepack pnpm --dir tests/mock-acp-agent test`（5 文件 45 项）、`corepack pnpm test:e2e`（25/25）、`corepack pnpm test:visual`（11/11，3 张统计相关基线随工具栏更新并人工确认）、`corepack pnpm perf`（100k 用量 30 天聚合中位数 1634.7 ms，目标 ≤300 ms 未达，登记 M6）、`corepack pnpm m0:smoke`（6/6，证据文件恢复为已提交版本）。
