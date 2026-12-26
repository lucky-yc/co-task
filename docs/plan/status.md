# CoTast 执行状态账本

- 更新时间：2026-12-26
- 当前阶段：M7 内测与 RC 门槛完成（带缺口里程碑；审查关闭，合并 main 并打 `milestone-m7`；**不可发布，不打 `v1.0.0-rc.1`**），并完成 M7 后补验：打包应用内 bridge→主进程 RPC 回环冒烟端到端通过（ADR-0015，`feat/m7-bridge-loopback` 合并 main；`milestone-m7` 保持原位），以及 M7 后补验之二：核心页面键盘可达自动化、13 处外部状态弹窗焦点归还修复与独立待办窗 token 修复（ADR-0016，`feat/m7-keyboard-a11y` 已合并 main（`d2327f6`）；`milestone-m7` 保持原位），以及 M7 后补验之三：ACP 更新上屏延迟与 10k 事件会话滚动性能基准补测（ADR-0017，`feat/m7-perf-baselines` 初审修复后待复审并合并 main；`milestone-m7` 保持原位）。§8.4 #3 真实 2 个 ACP Agent、#11 Authenticode/Apple 签名公证/macOS 13+/真实 staging 与升级安装、真实三源账号及部分 §7.2 差距（待办窗空闲创建 529ms > 500ms、严格 RSS 内存、回放 UI 不阻塞无计时）/崩溃率缺口未关闭，详见「M7 验证记录」「M7 后补验记录」「M7 后补验记录之二」「M7 后补验记录之三」与 `docs/plan/m7-acceptance-matrix.md`
- 计划文件：`C:\Users\JCraft\.qoder-cn\plans\tidal-stream-lark.md`

## 里程碑账本

| 里程碑 | 工作包 | 状态 | tag | 验证摘要 | 缺口 / 待补 |
|---|---|---|---|---|---|
| M0 W1–2 | E0 预研与原型 | 完成（审查关闭、mock 级六项通过） | `milestone-m0` | `pnpm verify`、`pnpm test:security`、`pnpm test:db`、`pnpm test:e2e`、`pnpm test:visual`、`pnpm m0:smoke` 全绿（6/6 冒烟区域、161 项主检查 + 3 项 worker 辅助检查；单测 38 文件 315 项） | 真实 2 Agent、三源账号、签名证书、Apple 公证、macOS 13+、升级安装/卸载、真实 staging 待补；GitHub ETag 持久化延期 M4；perf 基准延期 M5/M6 |
| M1 W3–4 | E1 底座 | 完成（审查关闭、门禁全绿并合并 main） | `milestone-m1` | `pnpm verify`（typecheck/lint；vitest 41 文件 346 项；契约 3 项；递归构建）、`pnpm test:security` 6 文件 40 项、`pnpm test:db` 33 项（Electron 内 6 项 SQLite + 27 项 DB-smoke）、`pnpm test:e2e` 6/6、`pnpm test:visual` 9/9（设置页 2 张基线更新）；审查次要项修复后复验 `verify`/安全 40/E2E 6 通过 | 真实 2 Agent、三源账号、签名/公证/macOS 13+、崩溃率未验证；设置页 V1 仅外观（无快捷键/通知/数据与隐私）；打包冒烟钩子残余风险；视觉基线仅 Windows 11；`fs.*`/`terminal.*` 事件类型延期 M2 |
| M2 W5–7 | E2 主干 + E3 | 完成（带缺口；mock 主线通过、审查关闭并合并 main） | `milestone-m2` | `pnpm verify`（typecheck/lint；vitest 49 文件 413 项；契约 3 项；递归构建）、`pnpm test:security` 7 文件 45 项、`pnpm test:db` 38 项、`pnpm test:e2e` 12/12、`pnpm test:visual` 9/9；审查 2 严重 + 4 次要 + 4 细节修复后复验 | 会话/权限/MCP 链路全部由 mock ACP Agent 驱动，未与真实 2 个 ACP Agent 联调（§8.4 #3）；打包路径下 mcp-bridge 真实主进程 RPC 联动未单独验证；收件箱/数据源/待办/用量与统计仍为原型 fixture（M3/M4 接入）；真实三源账号、Windows 签名/Apple 公证/macOS 13+、崩溃率未验证；视觉基线仅 Windows 11 |
| M3 W8–9 | E2 完 + E4 + E3 尾 | 完成（带缺口；mock 主线通过、审查关闭并合并 main） | `milestone-m3` | `pnpm verify`（typecheck/lint；vitest 59 文件 490 项；契约 7 项；递归构建）、`pnpm test:security` 7 文件 45 项、`pnpm test:db` 39 项、`pnpm test:e2e` 19/19、`pnpm test:visual` 9/9（9 张 Windows 基线因 M3 实时空态/移除 fixture 徽标刷新，且 `sessions-light` 因等你回复任务计入待办窗数量二次刷新并人工检查）、`pnpm m0:smoke` 6/6（widget 16 项；证据文件恢复已提交版本）；审查 2 严重 + 4 次要 + 1 细节修复后完整复验 | LLM 仅用本地 mock OpenAI 兼容服务验证，未联调真实模型服务商；真实 2 个 ACP Agent（§8.4 #3）、真实三源账号（§8.4 #4）、Windows 签名/Apple 公证/macOS 13+（§8.4 #11）、崩溃率 ≥99.5% 未验证；物理全局快捷键触发/系统通知点击、真实多显示器热插拔未自动化；系统通知不随待办窗隐私模式隐藏（已知边界）；ACP 会话同步仅提供 host API 未接桌面会话中心（M5）；plugin-sdk 许可证/仓库归属待用户确认；session-import 仅冻结契约类型未接桌面导入（M4/M5）；视觉基线仅 Windows 11 |
| M4 W10–11 | E5 主干 + E6 后端 | 完成（带缺口；mock 主线通过、审查关闭并合并 main） | `milestone-m4` | `pnpm verify`（typecheck/lint；vitest 72 文件 586 项；契约 7 项；递归构建）、`pnpm test:security` 8 文件 53 项、`pnpm test:db` 通过、`pnpm test:e2e` 20/20、`pnpm test:visual` 9/9（空收件箱实时基线刷新并人工检查）、`pnpm m0:smoke` 6/6（plugins 17/17；证据文件恢复）；审查 1 P1 + 4 P2 + 4 P3 修复后复验 | 三源仅本地 mock GitHub 回环 + 适配器单测验证，真实账号兼容性（§8.4 #4/#6）未验证：禅道/飞书真实 REST 版本、鉴权、字段、路径、多仓库范围与真实 ETag/304 待补；真实 2 个 ACP Agent（§8.4 #3）未联调；Windows 签名/Apple 公证/macOS 13+（§8.4 #11）、崩溃率 ≥99.5%、Linux keyring/Electron 46 异步 safeStorage 实机、断电/崩溃遗留 syncing 恢复端到端、性能基准未验证；会话中心 UI/续聊/上下文包/用量统计属 M5；plugin-sdk 许可证/仓库归属待用户确认；视觉基线仅 Windows 11；系统通知不随待办窗隐私模式隐藏（M3 已知边界） |
| M5 W12–13 | E6 完 + E9 | 完成（带缺口；mock 主线通过、审查关闭并合并 main） | `milestone-m5` | `pnpm verify`（typecheck/lint；vitest 78 文件 624 项；契约 2 文件 8 项；递归构建）、`pnpm test:security` 9 文件 59 项、`pnpm test:db` 通过、`pnpm test:e2e` 25/25（含审查修复后的上下文包编辑/多选筛选/单价搜索/待办窗拦截）、`pnpm test:visual` 11/11（新增未上报/低覆盖 2 张、深色统计空态基线刷新、3 张统计基线随筛选工具栏更新并人工检查）、`pnpm perf` 1 项（100k 用量 30 天聚合复测中位数 1634.7 ms，目标 ≤300 ms 未达）、mock ACP Agent 5 文件 45 项、`pnpm m0:smoke` 6/6（证据文件恢复）；审查 3 P2 + 5 P3 全部关闭后完整复验 | 真实 2 个 ACP Agent（§8.4 #3）、真实三源账号（§8.4 #4/#6）、Windows 签名/Apple 公证/macOS 13+（§8.4 #11）、崩溃自由会话率 ≥99.5% 未验证；100k 用量 30 天聚合复测中位数 1634.7 ms（1574.1–1797.7 ms；首测 1351.4 ms）超出 §7.2 ≤300 ms 目标，列为 M6 性能优化任务；plugin-sdk 许可证/仓库归属待用户确认；视觉基线仅 Windows 11；系统通知不随待办窗隐私模式隐藏（M3 已知边界）；M5 仅「带缺口里程碑」，不构成可发布结论 |
| M6 W13–14 | E7 + 安全/性能/可访问性加固 | 已合并 main 并打 tag（带缺口；不可发布；M7 已完整复跑门禁） | `milestone-m6` | `pnpm verify`（typecheck/lint；contrast 通过；vitest 80 文件 639 项；契约 2 文件 8 项；递归构建）、`pnpm test:security` 11 文件 71 项、`pnpm test:db` 通过、`pnpm test:e2e` 25/25、`pnpm test:visual` 11/11、`pnpm perf`（后端 2 文件 4 项 + 桌面 1 项通过：冷启动 1032ms/热启动 1005ms、缓存待办窗切换 1.46ms、空闲私有字节 176.57MB、单批 1.80ms、回放 commit 275.48ms、100k 用量聚合 217.1ms）、发布冒烟 15/15（v0.0.1-r7/v0.0.2-r6，Fuses 前 8 字节/内置 bridge 独立握手/打包 sqlite/更新 feed）；审查修复后复验 `pnpm verify` + `pnpm test:security`（71 项）；M7 期间完整复跑结果见下方 M7 记录 | 真实 2 个 ACP Agent（§8.4 #3）、真实三源账号（§8.4 #4/#6）、Windows 签名/Apple 公证/macOS 13+（§8.4 #11）、崩溃自由会话率 ≥99.5% 未验证；§7.2 未关闭差距：待办窗未创建创建耗时 527–578ms（目标 ≤500ms，本机渲染进程冷启动基线约 486ms）、严格 RSS/workingSetSize 累加内存 651MB/1511MB 超 350MB 目标（私有字节口径 176.57MB/全进程 340.55MB 仅作辅助，不等于 RSS）、回放导入 UI 交互性无 E2E 计时（主进程事务约 0.28s）、ACP 更新→界面与 10k 滚动无基准（现有实现无虚拟化/每事件全量映射）、核心页面键盘可达性无 DOM/自动化验证（仅对比度 token 审计与视觉回归）；打包应用内 bridge→主进程 RPC 回环联动未端到端验证（仅独立握手+单测）；CI 工作流未实际执行（macOS 为占位）；M6 仅「带缺口里程碑」，不构成可发布结论 |
| M7 W14–15 | E8 内测与 RC | 完成（带缺口；审查关闭并合并 main；不可发布）；M7 后补验关闭打包回环缺口（ADR-0015），键盘无障碍自动化与弹窗焦点归还补验（ADR-0016，范围见矩阵 §2），性能基准补测（ADR-0017，`feat/m7-perf-baselines` 初审修复后待复审合并；范围见矩阵 §2/ADR-0017） | `milestone-m7`（保持原位） | 详见下方「M7 验证记录」「M7 后补验记录」「M7 后补验记录之二」与「M7 后补验记录之三」：`verify`（typecheck/lint/contrast/vitest 81 文件 648 项/契约 2 文件 8 项/构建）、安全 12 文件 80 项、`test:db` 通过、`test:visual` 11/11、`test:e2e` 33/33（新增键盘无障碍 4 项）、`perf`（ADR-0017 审查修复后复跑 7 项：后端 2 文件 4 项 + 桌面 3 项，含 ACP 中位数 8.5ms/最大 21ms 与 10k 滚动 60.01fps 新基准通过；待办窗空闲创建 529ms 与严格内存 682.81/1548.11MB 等差距保留）、`m0:smoke` 6/6（release 17/17 重新打包 r8/r7，含打包应用内 bridge→主进程 RPC 回环与无效 token 401）、审查 P0/P1 无、P2 5 项关闭 | 真实 2 个 ACP Agent（§8.4 #3，阻塞 RC）、真实三源账号（§8.4 #6 兼容性）、Windows 签名证书/Apple 公证/macOS 13+（§8.4 #11，阻塞 RC）、真实 staging 自动更新与 `quitAndInstall` 升级安装/卸载；Beta 崩溃自由会话率 ≥99.5% 无样本；§7.2 未关闭差距：待办窗空闲创建中位数 529ms（目标 ≤500ms，历史 533ms/569ms）、严格 workingSetSize 作用域 682.81MB/全进程 1548.11MB 超 350MB（privateBytes 209.4MB 仅辅助）、回放 UI 不阻塞无计时；ACP 上屏延迟（中位数 8.5ms/最大 21ms）与 10k 滚动（60.01fps）已由 ADR-0017 补测通过，但仅本机轻量场景（8 个 ping/pong 简单回合、10k 轻量用户消息且滚动覆盖约 1.05%、FPS 仅 rAF 节拍），键盘可达性由 ADR-0016 补验（自动化范围限制见矩阵 §2）；`@cotast/plugin-sdk` 许可证与仓库归属待确认（暂按 Apache-2.0、V1 留 monorepo）；M7 仅「带缺口里程碑」，**不构成可发布结论，不打 `v1.0.0-rc.1`** |

## 当前 WIP（同一时刻每人一个未合并模块）

| owner | 模块 | WBS | 分支 | 状态 |
|---|---|---|---|---|
| 项目经理 / 全栈 A | M5 core 会话同步/续聊/上下文包/用量契约、UsageService（L1–L4、单价、保留期、清空、CSV）、SessionSyncService/ContextPackService 主进程、preload 窄接口、ADR-0012/状态账本 | E6/E9 | feat/m5-session-center-usage（已合并 main） | 已完成 |
| 全栈 B | 会话中心 UI（默认不导入/多选导入/幂等刷新/续聊/能力缺失提示/上下文包/移除副本）与使用统计页（未上报/覆盖率/分币种/筛选/CSV/统计设置/单价表/清空），未信任内容经默认 ReactMarkdown 转义 | E6/E9 | feat/m5-session-center-usage（已合并 main） | 已完成 |
| 全栈 C | mock ACP Agent 会话同步能力 profile（full/list-only/load-only/resume-only/unsupported）、usage_update/未知更新、受设置与客户端能力门控的 Draft token_usage 与回放 fixtures | E6 | feat/m5-session-center-usage（已合并 main） | 已完成 |
| 测试工程师 | M5 契约/单测/安全（MCP 不暴露统计与会话/上下文包脱敏/渲染源码扫描/发现结果白名单）、E2E（发现→导入→幂等→续聊/未上报/实验性明细/单价/清空）、视觉（未上报/低覆盖/空态）、100k 用量聚合基准与视觉 flaky 修复 | E6/E9 | feat/m5-session-center-usage（已合并 main） | 已完成 |
| 代码审查员 | M5 全量代码与安全基线审查 | E6/E9 | — | 见 M5 审查关闭记录 |
| 全栈 A | M6 安全审计修复（CLI-only smoke/update 钩子、IPC widget 白名单与精确 senderFrame、safeStorage Linux fail-closed、MCP RPC Host 校验与 token 摘要）、打包运行时/Fuses、CI、性能基准与文档 | E7/§7.2/§8.4 | feat/m6-release-hardening | 已完成并提交（修复 7607419/7e38bd4，复审关闭） |
| 全栈 B | M6 可访问性/对比度与视觉基线、widget 包体拆包（`@cotast/core/date-format`） | E7/§7.2 | feat/m6-release-hardening | 已完成并提交 |
| 全栈 C | M6 plugin-sdk 跨源重定向头白名单、安全测试扩展 | §8.4 | feat/m6-release-hardening | 已完成并提交，复审关闭 |
| 测试工程师 | M6 安全/单测、发布冒烟 15/15、后端与桌面性能基准、E2E/视觉回归 | E7/§7.2 | feat/m6-release-hardening | 验证完成；修复后复验 verify/security 通过，其余门禁未重跑（见 M6 审查关闭记录） |
| 代码审查员 | M6 全量与差距说明审查 | E7/§7.2 | — | 第一轮 1 项 P2 必须 + 5 项 P3；第二轮复审问题关闭，同意合并（带缺口、不可发布） |
| 项目经理 / 全栈 A | M7 core 引导状态/agents:create 契约、命令解析无 shell、IPC 主窗口通道与 widget 拒绝、待办窗 runtime 单飞、ADR-0014、发布检查表与文档/账本 | E8/§8.4 | feat/m7-onboarding | 已完成提交（`1b43039`、`e585b58` + 审查修复） |
| 全栈 B | M7 5 步首次引导向导、智能体页自定义创建、引导/外观联动与审查 P2 修复（错误展示/重试幂等） | E8/§8.4 | feat/m7-onboarding | 已完成提交 |
| 测试工程师 | M7 onboarding/验收矩阵 E2E、安全 onboarding 用例、最终安全/性能/DB/视觉/E2E/冒烟回归 | E8/§8.4/§7.2 | feat/m7-onboarding | 验证完成（带缺口诚实披露） |
| 代码审查员 | M7 代码/安全/文档审查与差距说明审查 | E8/§8.4 | — | 无 P0/P1；P2 5 项已关闭（ADR-0014） |
| 项目经理 / 全栈 A | M7 后补验：打包应用内 bridge→主进程 RPC 回环冒烟（打包态 CLI 开关、隔离 userData、运行时探针与瞬态令牌、release 冒烟两项新检查、ADR-0015、文档/证据同步） | §8.4 #11 | feat/m7-bridge-loopback（合并 main） | 审查 P3 关闭、最终门禁通过，已提交；`milestone-m7` 保持原位 |
| 项目经理 / 全栈 B / 测试工程师 | M7 后补验之二：核心页面键盘可达 E2E（引导、跳过链接/主导航/六页主内容区完整 Tab 遍历、设置单选/任务分段、任务弹窗/待办窗预览焦点归还、待办窗键盘操作）、共享 `ModalContent` 修复 13 处外部状态弹窗焦点丢失、独立待办窗导入 `@cotast/ui/tokens.css` 修复焦点/主题变量未解析、ADR-0016、验收矩阵/发布检查表/状态账本同步 | §8.4 #14 / §7.2 | feat/m7-keyboard-a11y（合并 main：`d2327f6`） | 初审 P2/P3 关闭、独立复审同意合并且无 P0/P1/P2/P3；分支全量门禁通过；main 复跑 `verify`/安全 12 文件 80/视觉 11/全量 E2E 33/33（3.9m）通过；`milestone-m7` 保持原位 |
| 项目经理 / 测试工程师 | M7 后补验之三：ACP 更新上屏延迟与 10k 事件会话滚动 `@perf` 基准（隔离数据目录、8 次 ping/pong 上屏 rAF 标记、`node:sqlite` 种子 10k 用户事件、2.5s 程序化滚动）、ADR-0017、验收矩阵/发布检查表/状态账本同步 | §7.2 / M7 后补验之三 | feat/m7-perf-baselines（初审 P2 2/P3 3 已修复，待复审合并） | 测试与文档已提交；初审修复后 `verify`、全量 `perf` 7 项通过；无生产代码改动；`milestone-m7` 保持原位 |

### M0 审查问题关闭记录（里程碑已归档）

- M0 结论「修复后通过」（P1 #1、P2 #2–#7、P3 #8–#10 已修复复验；P3 #11 GitHub ETag 延期 M4；性能基准延期 M5/M6；打包冒烟钩子残余风险登记）。

### M1 审查问题关闭记录（里程碑已归档）

- 审查结论：无阻断/严重问题。次要项：① ThemeProvider 并发保存失败回滚到最后确认状态并延迟应用待保存期间广播（`theme.tsx`）；② E2E 启动在未打包构建将 `userData` 一并重定向到隔离数据目录，避免真实 Chromium profile/单实例锁污染（`main/index.ts`、ADR-0008）；③ 设置页只读文案改为“外观修改不会保存，并会回退为已保存的设置”；④ §4.2.2 `fs.*`/`terminal.*` 事件类型登记为 M2 契约扩展（ADR-0009）；细节：安全测试新增预加载通道字面量与 core 通道一致性断言（40 项）。

### M2 审查问题关闭记录（里程碑已归档）

- 审查结论：修复后通过（无阻断；2 项严重、4 项次要、4 项细节均已在合入前处理并复验，详见 ADR-0009 审查关闭记录）。
- 严重 #1 `proactive.undo` 可把 `task_update` 审计对应的既有任务当作新建任务取消：`undo` 仅允许 `task_create`/`todo_add`，`task_update` 返回 `CONFLICT`；直接更新审计状态新增 `updated`（core 枚举/事件契约/UI 徽标同步），`proactive.test.ts` 覆盖。
- 严重 #2 `cancelSession` 未在 Agent 忽略取消时终止进程树：取消后增加宽限期（默认 2 秒，`cancelGraceMs` 可覆写），超时强制终止进程树、注销 token、释放终端并写 `cancel_forced`，会话转 `error` 可恢复；mock 新增 `/stubborn`，`session-manager.test.ts` 覆盖强制终止与恢复。
- 次要 #1 `recoverSession` 并发无互斥：按会话串行化，并发恢复返回 `CONFLICT`；测试并发调用仅一次成功。
- 次要 #2 MCP RPC 超限先销毁连接导致收不到 413：改为停止累积并返回 413（`connection: close`），`mcp-rpc.test.ts` 断言 413 与 `payload_too_large`。
- 次要 #3 `task_update` 待确认草稿仅时间线可见且按钮语义错误：纳入全局草稿/「需要我」列表，按 `tool` 显示「确认更新」/「确认创建」，仅创建类调用提供撤销。
- 次要 #4 `tasks:create` 契约带有未实现的 `idempotencyKey`：已从 `createTaskInputSchema` 移除。
- 细节 #1 ADR 动作名与实现不一致：已按 `reject_acceptance`/`complete_manually` 等实际实现更正 ADR-0009。
- 细节 #2 能力徽标判断：已核实持久化快照为布尔，并让渲染端同时兼容布尔/对象两种形态（`capabilityEnabled`）。
- 细节 #3 直接 `task_update` 审计语义：新增 `updated` 状态与「已更新」显示，不再复用 `auto_created`。
- 细节 #4 `tasks:transition` 接受客户端 `actor`：契约移除 `actor`，主进程固定写 `user`。

### M3 审查问题关闭记录（里程碑已归档）

- 审查结论：修复后通过（无阻断项；2 项严重、4 项次要、1 项细节均已在合入前处理并复验，详见 ADR-0010 审查关闭记录）。
- 严重 #1 本地日期解析无法组合星期/时段/明确日期且跨月/跨年计算错误：重写 `parseLocalDueAt` 组合解析与标题清理，真实日历进位、非法日期返回 null；`drafts.test.ts` 新增 3 项用例。
- 严重 #2 隐私模式完成后撤销条泄露任务标题：`widget.tsx` 隐私变化时清理撤销并按隐私渲染通用文案，`TodoWidget` 兜底遮罩；E2E `m3-widget.spec.ts` 新增隐私完成/撤销不泄露标题断言。
- 次要 #3 超长未知 `@项目` 提示超 schema 上限：项目名截断 80、单条 ≤300、最多 20 条，`drafts.test.ts` 校验 `taskDraftSchema`。
- 次要 #4 待办窗加载失败未销毁清理、`loadURL` 拒绝未处理：`widget-window.ts` 统一 `failLoad` 幂等销毁并清理 IPC/快捷键/显示器监听，`ready-to-show` 已失败即忽略；新增 `widget-window.test.ts` 3 项。
- 次要 #5 总览/待办预览/待办窗待办映射与排序不同源：抽取 `sortTodoItems`/`todoItemsFromTasks` 共享映射排序（`todo`/`waiting_user`/`done`、待回复 > 今日到期/逾期 > 优先级、已完成置后），store live/fixture、总览、预览、待办窗共用；`widget-live.test.ts` 增加排序断言；`sessions-light` 视觉基线随「等你回复」计入待办窗数量刷新并人工确认。
- 次要 #6 三内置适配器 `ctx.fetch` 未透传 `ctx.signal`、飞书 token 后未检查取消：4 处请求添加 `signal: ctx.signal`，飞书 token 后检查 `ctx.signal.aborted` 短路；三适配器测试新增 4 项。
- 细节 #7 `reopenTask` 对不支持状态/未找到仍提示成功：live 与 fixture 分支改为校验状态与存在性，不支持状态给 warning 提示。
- 已知边界：系统通知不随待办窗隐私模式隐藏（脱敏摘要仍在系统通知与主窗口展示）；登记于 ADR-0010。

### M4 审查问题关闭记录（里程碑已归档）

- 审查结论：修复后通过（1 项 P1、4 项 P2 必须项与 4 项 P3 优化项均已在合入前处理并复验，详见 ADR-0011 审查关闭记录）。
- P1 #1 主进程使用已弃用的同步 `safeStorage` API：改为 `isAsyncEncryptionAvailable`/`encryptStringAsync`/`decryptStringAsync`，`SecretCipher`/`SecretStore` 及全部调用方异步化；服务与测试新增不可用拒绝/异步用例。
- P2 #2 首次同步失败后调度永久跳过：移除 `lastSyncedAt === null && failureCount > 0` 跳过，退避到期重试；新增单测。
- P2 #3 崩溃遗留 `syncing` 状态无回收：调度启动与每轮先 `recoverStaleSyncing()` 回收为 `synced`/`idle`；新增单测。
- P2 #4 跨源重定向转发凭据：origin 变化时剥离 `authorization`/`cookie`/`proxy-authorization`，同源保留；新增安全测试（同源保留、跨端口剥离与目标回显断言）。
- P2 #5 50 页触顶丢弃 `hasMore` 且提前推进 `since` 导致漏条目：游标增加 `pendingCursor`/`pendingSince` 续传并保留已提交水位，输出 `truncated`/`warning`，toast 展示；新增单测。
- P3 #6 创建数据源丢失显式 `allowLoopback`：`createSourceRecord` 接收并持久化；新增单测。
- P3 #7 测试连接错误未脱敏且 `allowLoopbackForTests` 未门控：消息走 `sanitizePluginMessage`；默认剥离测试标志，仅服务测试选项注入 `COTAST_PLUGIN_HOST_TEST_MODE=1`，worker 双门控；冒烟宿主仅对 allowed worker 设置环境门；新增单测并回归 `m0:smoke` 插件 17/17。
- P3 #8 根目录判断未解析符号链接/junction 且失败结果丢告警：realpath 规范比较；失败结果保留 `truncated`/`warnings`；新增 junction 逃逸与超时截断告警单测。
- P3 #9 清理 `pauseSource` 死代码 `void record`。
- 已知未验证缺口：真实三源账号与真实 2 个 ACP Agent、Windows 签名/Apple 公证/macOS 13+、崩溃率、真实 ETag/304、Linux keyring 与 Electron 46 异步 safeStorage 实机、断电/崩溃遗留 syncing 恢复端到端、性能基准（M5/M6）；plugin-sdk 许可证/仓库归属待用户确认。

## 角色与共享文件 owner 表

| 范围 | owner |
|---|---|
| 根配置 / `pnpm-lock.yaml` / 迁移编号 / `packages/core` 公共契约 | 全栈 A（项目经理复核） |
| `apps/desktop` renderer / `packages/ui` / 待办窗 / 统计视图 | 全栈 B |
| `packages/plugin-sdk` / `packages/plugins/*` / `plugin-host` / `packages/session-import` | 全栈 C |
| `tests/mock-acp-agent` / `tests/mock-services` / E2E / 安全 / 性能 | 测试工程师 |
| `docs/adr` / `docs/plan` / `docs/release` | 项目经理 |

## 工作规则（摘要）

- trunk-based `main`；模块短分支 `feat/<wbs>-<slug>`，评审验证后 `--no-ff` 合入；里程碑 annotate tag `milestone-m0`…`milestone-m7`；`v1.0.0-rc.1` 仅在 8.4 全过时打。
- Conventional Commits：一个提交 = 一个可评审切片 + 同切片测试；禁止 WIP；body 引用 WBS / ADR。
- 契约先行；共享文件单 owner；并行任务独立 worktree；迁移编号串行分配。
- DoD：WBS 验收点 + `pnpm typecheck` + `pnpm lint` + 受影响单测/契约/E2E/安全 + 文档/ADR + 审查员批准 + main 绿色。
- 汇报格式：目标 / 已完成 / 命令与结果 / 未验证项 / 下一步。

## 验证记录
| 日期 | 里程碑/模块 | 命令 | 结果 | 证据 | 未覆盖 |
|---|---|---|---|---|---|
| 2026-12-25 | 环境核对 | npm view 基线版本 | 全部存在 | 终端输出 | 实际安装兼容性待 C3 |
| 2026-12-25 | 环境核对 | git config user.name/email、node/pnpm/git/python、桌面会话 | 就绪 | 终端输出 | cl/MSVC 不在 PATH，待 C3 验证 |
| 2026-12-25 | C3 工具链锁定 | `corepack pnpm verify`（typecheck/lint/test/test:contract/build）；`electron out/main/index.js` 启动 | 通过：12 包 typecheck、lint 0 错、vitest 2、契约 2、electron-vite 多入口构建；启动存活至超时（124），缺 CSP 警告属预期 | `pnpm-lock.yaml`；ADR-0005 C3 实测结果 | better-sqlite3 Electron ABI 重建筑 M0 #9；CSP 安全壳属 M0 |
| 2026-12-25 | M0 透明待办窗 | `pnpm m0:smoke --only=widget`（真实 Electron 45.8.2 窗口） | 通过 14/14：无边框/透明/置顶/不进任务栏、alpha 20–100 钳制、折叠 220×44、点击穿透 + 快捷键恢复、位置记忆、`window.api.widget` IPC 桥（getState/setFolded + DOM 同步）、CSP 内联脚本阻断、截图 | `docs/evidence/m0/widget-smoke.json`、`widget-expanded.png`、`widget-folded.png` | 物理按键触发全局快捷键；macOS 13+；异常显卡降级 |
| 2026-12-25 | M0 acp-host | `node tests/smoke/acp-smoke.mjs`；`packages/acp-host/test` | 冒烟通过 64/64：握手/流式/权限/fs/terminal/取消/list/load/resume/close/usage_update/Draft token_usage/未知 update/4 种 profile；单测全绿 | `docs/evidence/m0/acp-smoke.json` | 2 个真实 ACP Agent 能力矩阵与用量（8.4 #3） |
| 2026-12-25 | M0 mcp-bridge | `node tests/smoke/mcp-smoke.mjs`；`packages/mcp-bridge/test`（47 项）；`tests/security/test/mcp-bridge.test.ts` | 冒烟通过 20/20：stdio JSON-RPC、默认关闭 → pending/deny、开启 → task_create、`session_token` 仅经环境变量且不可伪造/仅放 header 不入 RPC body、token→session/workspace 注册表隔离、6 工具 schema 拒绝身份与 workspace 字段、401/500/业务错误透传、严格 zod 拒绝多余字段 | `docs/evidence/m0/mcp-smoke.json` | 真实 Agent 调 MCP 兼容性；真实主进程 RPC 联动（M2） |
| 2026-12-25 | M0 plugin-host + 三源 | `node tests/smoke/plugin-smoke.mjs`；`packages/plugin-sdk/test`（51 项）；`tests/security/test/egress.test.ts` | 冒烟通过 17/17 + utilityProcess 3/3（electron 45.8.2 / node 24.24.0）：三源首次/增量/分页/去重/401/429/结构异常，loopback 默认被出网守卫拦截；仅由未打包冒烟宿主按请求字段 `allowLoopbackForTests` 放行（`app.isPackaged` 拒绝、worker 不读 loopback 环境变量、环境变量白名单）；DNS 钉选与每跳重定向重校验；飞书 tenant token 跨运行缓存并过期重取 | `docs/evidence/m0/plugin-smoke.json`、`plugin-worker-smoke.json`；安全测试 22 项 | 真实账号；禅道 REST 版本/鉴权与 `+08:00` 假设；GitHub ETag 持久化延期 M4 |
| 2026-12-25 | M0 session-import | `node tests/smoke/session-smoke.mjs`；`packages/session-import/test`（34 项） | 冒烟通过 34/34：mock Agent 回放（重复 id、未知类型、工具历史）、临时 SQLite 暂存、`BEGIN IMMEDIATE` 原子替换、幂等刷新、超限截断、锁冲突与故障注入回滚 | `docs/evidence/m0/session-smoke.json` | 真实 Agent 回放时长/上限/续聊 |
| 2026-12-25 | M0 打包与更新 | `node tests/smoke/release-smoke.mjs --rebuild-release`（r5，v0.0.1-r5 / v0.0.2-r5） | 通过 12/12：未签名 NSIS v0.0.1/v0.0.2 与 `latest.yml` sha512/size 一致、打包后 better-sqlite3 从 `app.asar.unpacked` 加载且 WAL/FTS5 可用、v0.0.1 对 v0.0.1 feed 判定 up-to-date、经本地 feed 下载 v0.0.2 且 sha512 校验一致 | `docs/evidence/m0/release-smoke.json`、`packaged-sqlite.json`、`update-up-to-date.json`、`update-downloaded.json` | Authenticode 签名、Apple 签名/公证、`quitAndInstall` 升级安装、NSIS 差分、真实 staging、macOS（详见 `docs/release/signing-runbook.md`） |
| 2026-12-25 | M0 原型 E2E 与视觉 | `corepack pnpm test:e2e`；`corepack pnpm test:visual` | e2e 3/3 通过（六页导航、点击链路、收件箱/待办窗边界）；视觉正常模式 9/9 通过（Windows 11 基线，截图前指针复位并等待待办窗尺寸稳定到 340×460） | Playwright 输出；`tests/e2e/specs/visual.spec.ts-snapshots/*-win32.png` | 视觉基线仅 Windows 11；macOS/Linux 字体渲染未建立基线 |
| 2026-12-25 | M0 安全测试与 SQLite 开发环境 | `corepack pnpm test:security`；`corepack pnpm test:db` | 安全测试 5 文件 22/22 通过（CSP 与资源路径解析、PathGuard 边界/符号链接、出网 IP 分类/允许列表/DNS 重绑定/重定向、MCP bridge 配置与 schema/header-only token、Agent 进程环境变量脱敏）；test:db 6/6 通过（Electron 45.8.2 / Node 24.24.0 / modules 150 / SQLite 3.54.1，WAL、FTS5 可查询、表读写往返） | `tests/security/test/*`、`scripts/test-db.mjs`；`pnpm test:db` 输出 | 安全测试后续随 M1 起新增模块扩展；WAL/FTS5 在打包应用的验证见 release 冒烟 |
| 2026-12-25 | M0 总门禁 | `corepack pnpm verify`（typecheck/lint/test/test:contract/build）、`corepack pnpm m0:smoke` | 全部通过：全工作区 typecheck；lint 0 错；vitest 38 文件 315 项；契约 2 项；electron-vite 多入口构建；冒烟 6/6 区域、161 项主检查（另 3 项 worker 辅助检查） | `docs/evidence/m0/m0-smoke-summary.json` | 见各模块「未覆盖」与 ADR-0006 真实补验清单 |
| 2026-12-25 | M1 数据库层（E1） | `corepack pnpm test:db` | 通过 33/33：6 项 Electron SQLite（WAL/FTS5/读写）+ 27 项 DB-smoke（19 表迁移、WAL/FK、每日/迁移前/手动备份与保留 7 份、设置/工作区/会话仓储、事件顺序 seq 与 eventId 幂等/冲突、投影重建/幂等/损坏恢复/未知事件跳过、全量重建、失败迁移回滚并只读、损坏库降级、重开持久化与次日备份） | `pnpm test:db` 输出；`apps/desktop/drizzle` | 到期保留由注入时间模拟；真实长期升级路径待后续迁移；备份恢复 UI 未做 |
| 2026-12-25 | M1 IPC/外观/安全（E1） | `corepack pnpm test:security` | 通过 6 文件 39/39：新增 `ipc-foundation.test.ts` 17 项（发送方 URL/主框架信任、开发 origin 限定、路由校验/未知通道/缺处理器/AppError 序列化/内部错误脱敏/非法出参、外观服务加载/持久化/广播/校验失败/存储失败回滚、打包忽略 `COTAST_DATA_DIR`、安全 webPreferences）；原 22 项无回归 | `tests/security/test/ipc-foundation.test.ts` | `register.ts` 的 Electron 事件集成由 E2E 的渲染进程隔离与 API 调用间接覆盖，未做伪造 senderFrame 的主进程注入测试 |
| 2026-12-25 | M1 E2E 与视觉（E1） | `corepack pnpm test:e2e`；`corepack pnpm test:visual` | e2e 6/6（渲染进程无 require/process 且 `window.api` 冻结窄接口、DB 就绪、主题/配色即时切换且无刷新、nativeTheme 同步、广播至独立待办窗窗口、非法请求文案、设置页写入后重启保留、跟随系统；M0 原型 3 项无回归）；视觉 9/9（设置页 2 张基线因文案更新重新生成并人工检查，其余 7 张逐字节一致） | Playwright 输出；`tests/e2e/specs/visual.spec.ts-snapshots/*-win32.png` | 只读/不可用降级的 UI 提示未做端到端故障注入；视觉基线仅 Windows 11 |
| 2026-12-25 | M1 总门禁（E1） | `corepack pnpm verify`（typecheck/lint/test/test:contract/build） | 全部通过：全工作区 typecheck；lint 0 错；vitest 41 文件 346 项；契约 3 项；全包递归构建（core → desktop 等） | 终端输出；`docs/adr/0008-m1-foundation.md` | 真实 2 Agent、三源账号、签名/公证/macOS 13+、崩溃率见缺口清单 |
| 2026-12-25 | M2 数据库层（E2/E3） | `corepack pnpm test:db` | 通过 38/38：6 项 Electron SQLite（WAL/FTS5/读写）+ DB-smoke 32 项，含 M2 新迁移/协作表、默认项目与 `agent_mock` 幂等种子、权限与运行时状态持久化、任务状态机与事件、MCP 审计幂等与每日计数、会话事件 seq/幂等/投影重建/备份/只读降级 | `pnpm test:db` 输出；`apps/desktop/drizzle` | 到期保留与迁移路径由注入时间模拟；备份恢复 UI 未做 |
| 2026-12-25 | M2 安全测试（E2/E3） | `corepack pnpm test:security` | 通过 7 文件 45/45：新增 `collaboration-security.test.ts` 5 项（MCP RPC token 认证与作用域隔离/结构化错误、请求体 413、主动建任务默认关闭与每日上限、日志脱敏、发送方校验）；原 40 项无回归 | `tests/security/test/*` 输出 | 打包后真实 mcp-bridge → 主进程 RPC 联动未在打包环境单独验证 |
| 2026-12-25 | M2 E2E 与视觉（E2/E3） | `corepack pnpm test:e2e`；`corepack pnpm test:visual` | e2e 12/12：M0 原型 3 项 + M1 外观 3 项无回归；M2 协作闭环 6 项（任务→会话→流式→验收、ask 权限矩阵逐项确认与拒绝、主动建任务默认关闭草稿确认/撤销/忽略、开启后自动创建与审计及撤销、取消慢速回合→崩溃恢复→继续并提交验收、工作区外访问逐次确认且拒绝不落盘）；视觉 9/9（M2 期间按实时数据刷新基线并人工检查，新增实时会话基线 1 张，智能体基线经 `redactDrivePaths` 脱敏本机路径后重新生成；复审修复后全部通过） | Playwright 输出；`tests/e2e/specs/collaboration.spec.ts`；`tests/e2e/specs/visual.spec.ts-snapshots/*-win32.png` | 全部会话链路基于 mock ACP Agent；视觉基线仅 Windows 11；系统级崩溃/断电恢复未做端到端注入 |
| 2026-12-25 | M2 总门禁（E2/E3） | `corepack pnpm verify`（typecheck/lint/test/test:contract/build）；`corepack pnpm test:security`；`corepack pnpm test:db`；`corepack pnpm test:e2e`；`corepack pnpm test:visual` | 全部通过：全工作区 typecheck；lint 0 错；vitest 49 文件 413 项；契约 3 项；递归构建（core → desktop 等）；安全 45 项；DB 38 项；E2E 12/12；视觉 9/9（复审修复后完整复跑） | 终端输出；`docs/adr/0009-m2-collaboration-session-permission-proactive.md` | 真实 2 个 ACP Agent 联调（§8.4 #3）、真实三源账号、Windows 签名/Apple 公证/macOS 13+、崩溃率 ≥99.5% 未验证；收件箱/数据源/待办/用量与统计仍为 fixture（M3/M4 接入）；M2 仅“带缺口里程碑”，不构成可发布结论 |

| 2026-12-25 | M3 数据库/通知（E3/E4） | `corepack pnpm test:db` | 通过 39/39：Electron SQLite 冒烟（6 项，WAL/FTS5/读写）+ DB-smoke 32 项（含 M3 新增通知持久化/未读标记/非法输入校验）+ 外层完成标记；原迁移/备份/投影/只读降级无回归 | `pnpm test:db` 输出；`apps/desktop/src/main/db/repos/notifications.ts` | 到期保留与迁移路径由注入时间模拟；通知未做导出/清理 UI |
| 2026-12-25 | M3 安全测试（E2/E4） | `corepack pnpm test:security` | 通过 7 文件 45/45：M3 未新增安全测试文件，原有 CSP/IPC/PathGuard/egress/MCP/协作安全全部无回归；`egress.test.ts` 的 manifest fixture 随 plugin-sdk v1（`permissions.network`）更新 | `tests/security/test/*` 输出 | 打包后真实 mcp-bridge → 主进程 RPC 联动未在打包环境单独验证 |
| 2026-12-25 | M3 单测与契约（E2/E4/E5） | `corepack pnpm verify`（typecheck/lint/test/test:contract/build）；`corepack pnpm exec vitest run packages/session-import` | 通过：全工作区 typecheck；lint 0 错；vitest 59 文件 490 项（含 drafts 草稿解析/降级/组合日期/hint 截断、LLM 客户端、DraftService、widget 几何/实时/排序/窗口生命周期、托盘/快捷键/通知/退出确认、ACP session-sync、plugin-sdk v1、三适配器 signal 透传、session-import 契约、协作与会话回归）；契约 7 项；递归构建 | 终端输出；`docs/adr/0010-m3-capture-todo-widget-contracts.md` | 真实 LLM/ACP Agent/三源账号未覆盖（见缺口） |
| 2026-12-25 | M3 E2E 与视觉（E2/E4） | `corepack pnpm test:e2e`；`corepack pnpm test:visual`（更新基线后复跑） | e2e 19/19：M0 原型 3 + M1 外观 3 + M2 协作 6 无回归；M3 新增 7 项（无配置本地草稿建任务并同步总览/看板、mock LLM 最小上下文草稿建任务、模型 500 自动降级建任务、快速捕获快捷键注册与主窗口 Ctrl+N、会话等待授权/验收通知持久化脱敏、待办窗快速添加/勾选撤销/打开详情/主窗口同步、双不透明度/隐私（含完成/撤销不泄露标题）/折叠/点击穿透恢复/置顶/重启持久化与关闭）；视觉 9/9（9 张 Windows 基线按实时空态/移除 fixture 徽标刷新，`sessions-light` 因等你回复任务计入待办窗数量再次刷新并人工检查） | Playwright 输出；`tests/e2e/specs/m3-capture.spec.ts`、`m3-widget.spec.ts`、`m3-system.spec.ts`；`tests/e2e/specs/visual.spec.ts-snapshots/*-win32.png` | 物理全局快捷键触发/系统通知点击/真实多显示器热插拔未自动化；视觉基线仅 Windows 11；LLM 为本地 mock |
| 2026-12-25 | M3 冒烟回归（M0） | `corepack pnpm m0:smoke` | 通过 6/6：widget 16/16（较 M0 增加 2 项）、acp 64/64、mcp 20/20、plugins 17/17、session 34/34、release 12/12；冒烟重写的 `docs/evidence/m0/*` 已恢复为已提交版本 | 终端输出（日志 `.tmp/m3-m0-smoke.log`，未入库） | 同 M0 未覆盖项；真实签名/公证/macOS/升级安装仍待补 |
| 2026-12-25 | M4 数据库/收件箱迁移（E5） | `corepack pnpm test:db` | 通过（退出码 0，`passed:true`）：Electron SQLite 冒烟（WAL/FTS5/读写）+ DB-smoke 全量检查含迁移 0002（`inbox_sources` 字段映射/回环/失败退避列，`inbox_items.due_at`，`session_import_runs.details_json`）、备份/投影/只读降级无回归 | `pnpm test:db` 输出；`apps/desktop/drizzle/0002_inbox.sql` | 到期保留与迁移路径由注入时间模拟；生产崩溃遗留 syncing 仅单测模拟，无真实断电/进程终止注入 |
| 2026-12-25 | M4 单测与契约（E5/E6） | `corepack pnpm typecheck`；`corepack pnpm build`；`corepack pnpm test`；`corepack pnpm test:contract`；`corepack pnpm lint` | 通过：全工作区 typecheck；lint 0 错；vitest 72 文件 586 项（新增数据源密钥异步存储/回环持久化/首次失败退避重试/stale syncing 回收/游标续传、收件箱转任务与不可信提示、会话导入 19 项含 junction 逃逸与超时截断告警、plugin-host 脱敏/门控、plugin-sdk 重定向跨源凭据剥离、三适配器游标/ETag/错误映射与协作会话回归）；契约 7 项；全包构建 | 终端输出；`docs/adr/0011-m4-datasources-session-import.md` | 三源与 ACP 导入均为 mock/scripted 级，真实服务与真实 Agent 未覆盖 |
| 2026-12-25 | M4 安全测试（E5/E6） | `corepack pnpm test:security` | 通过 8 文件 53/53：新增 `sources-security.test.ts` 8 项（loopback 显式授权、私网/链路本地/元数据/保留段永久拦截、DNS 重绑定、重定向上限与逐跳校验、同源保留 Authorization 与跨源剥离 authorization/cookie/proxy-authorization、worker 环境变量白名单与测试模式门控、错误脱敏）；原 45 项无回归 | `tests/security/test/sources-security.test.ts`、`tests/security/test/*` 输出 | 真实账号凭据与真实网络重绑定环境未验证；Linux keyring/Electron 46 异步 API 实机未验证 |
| 2026-12-25 | M4 E2E 与视觉（E5） | `corepack pnpm test:e2e`；`corepack pnpm test:visual` | e2e 20/20：M0 原型 3 + M1 外观 3 + M2 协作 6 + M3 捕获/待办窗/系统 7 无回归；M4 新增 `m4-sources.spec.ts` 1 项（配置 GitHub 本地回环源、连接测试、首次与增量同步去重、字段映射、不可信内容纯文本渲染、忽略/恢复、转任务来源关联、401 失败脱敏）；视觉 9/9（收件箱等 8 张 Windows 基线按实时空收件箱/待同步状态刷新并人工检查） | Playwright 输出；`tests/e2e/specs/m4-sources.spec.ts`；`tests/e2e/specs/visual.spec.ts-snapshots/*-win32.png` | 真实三源账号与真实 ACP Agent 未在 E2E 覆盖；视觉基线仅 Windows 11；同步截断告警 toast 分支未做 E2E 注入（有单测与契约） |
| 2026-12-25 | M4 冒烟回归（M0） | `corepack pnpm m0:smoke` | 通过 6/6：widget 16/16、acp 64/64、mcp 20/20、plugins 17/17（测试用 loopback 门控在冒烟宿主修复后回归）、session 34/34、release 12/12；冒烟重写的 `docs/evidence/m0/*` 已恢复为已提交版本 | 终端输出 | 真实账号/真实 Agent/签名/公证/macOS 仍待补（同 M0 清单） |
| 2026-12-25 | M4 总门禁与审查关闭（E5/E6） | `corepack pnpm verify` 等价单项（typecheck/lint/test/test:contract/build）；`corepack pnpm test:security`；`corepack pnpm test:db`；`corepack pnpm test:e2e`；`corepack pnpm test:visual`；`corepack pnpm m0:smoke` | 全部通过（审查修复后完整复验）：单测 72 文件 586 项、契约 7 项、安全 53 项、DB 通过、构建通过、E2E 20/20、视觉 9/9、冒烟 6/6；1 P1 + 4 P2 + 4 P3 全部关闭 | 终端输出；`docs/adr/0011-m4-datasources-session-import.md` 审查关闭记录 | 真实三源账号（§8.4 #4/#6）、真实 2 个 ACP Agent（§8.4 #3）、Windows 签名/Apple 公证/macOS 13+（§8.4 #11）、崩溃率 ≥99.5% 与性能基准未验证；M4 仅“带缺口里程碑”，不构成可发布结论 |
| 2026-12-26 | M5 单测与契约（E6/E9） | `corepack pnpm verify`（typecheck/lint/test/test:contract/build） | 通过：全工作区 typecheck；lint 0 错；vitest 78 文件 624 项（含 usage-service L1–L4/未上报/覆盖率/分币种/最新模型归属/币种单价、runtime-m5-ipc 含上下文包任务回滚、context-pack 脱敏与不可信告警、markdown-sanitize、session-sync-service 发现/多选导入/幂等/取消/手动导入/并发锁、session-manager 续聊/load 回退/根外授权/回放不双计/移除副本）；契约 2 文件 8 项；全包构建含新增 `@cotast/perf-tests` | 终端输出；`docs/adr/0012-m5-session-center-usage.md` | 真实 2 个 ACP Agent 能力/用量联调未覆盖（§8.4 #3） |
| 2026-12-26 | M5 安全测试（E6/E9） | `corepack pnpm test:security` | 通过 9 文件 59/59：新增 `session-usage-security.test.ts` 5 项（MCP 工具仅 6 个办公工具且 RPC 拒绝 usage/stats/price/session 工具、上下文包凭据脱敏与不可信引用告警、渲染端无 `dangerouslySetInnerHTML`/`rehypePlugins` 且时间线经默认 `ReactMarkdown`、发现结果字段白名单/批次上限/原型污染防护）；`ipc-foundation.test.ts` 19 项新增受限通道只允许主窗口 `index.html`（待办窗/子 frame/生产与开发 URL 校验）；原 53 项无回归 | `tests/security/test/session-usage-security.test.ts`、`ipc-foundation.test.ts` 输出 | 真实厂商会话内容与真实 Agent 异常输出未验证；渲染端源码扫描仅防护已知危险模式 |
| 2026-12-26 | M5 DB 与 mock Agent（E6） | `corepack pnpm test:db`；`corepack pnpm --dir tests/mock-acp-agent test` | DB 通过（`passed:true`，Electron SQLite WAL/FTS5/迁移/备份/投影/只读降级无回归）；mock ACP Agent 5 文件 45 项通过（能力 profile、load/resume 回放、usage_update、Draft token_usage 仅 `--emit-draft-token-usage`/`MOCK_ACP_EMIT_DRAFT=1`/`MOCK_ACP_DRAFT_TOKEN_USAGE=1` 且客户端声明能力时发出） | `pnpm test:db`、mock Agent 输出；`tests/mock-acp-agent/README.md` | 真实 Agent 能力矩阵与真实 Draft token_usage 兼容性待补 |
| 2026-12-26 | M5 E2E 与视觉（E6/E9） | `corepack pnpm test:e2e`；`corepack pnpm test:visual` | e2e 25/25（审查修复后完整复跑）：M0 3 + M1 3 + M2 6 + M3 7 + M4 1 无回归；M5 `m5-sessions-usage.spec.ts` 5 项（发现默认不勾选/多选导入/幂等刷新与重复导入/续聊/移除副本不影响厂商、能力缺失提示与上下文包编辑后启动、load 回放续聊与根外目录显式授权、默认未开启明细时 Token 未上报且 CSV 不含正文、开启实验性明细后 token_usage/单价搜索与增删改导入导出/估算费用/清空统计）；`appearance.spec.ts` 验证待办窗调用受限统计/会话接口被拒绝；视觉 11/11（新增 `stats-unreported-light.png`、`stats-low-coverage-light.png`、`overview-stats-dark.png` 实时空态与 2 张统计工具栏基线随多选筛选按钮更新并人工检查；`sessions-light.png` 通过截图前关闭 toast 消除时序漂移） | Playwright 输出；`tests/e2e/specs/m5-sessions-usage.spec.ts`、`visual-stats.spec.ts`、`tests/e2e/specs/visual.spec.ts-snapshots/*-win32.png` | 会话同步/续聊/用量均基于 mock ACP Agent 与本地种子数据；视觉基线仅 Windows 11 |
| 2026-12-26 | M5 性能基准（E6/§7.2） | `corepack pnpm perf` | 1/1 执行通过：构造 100,000 条 `usage_records`（70k turn_meta + 20k token 明细 + 9.5k app_llm + 500 快照）执行 `UsageService.getSummary({range:'month'})`，5 次采样；首测 1247.5–1552.5 ms（中位数 1351.4 ms），审查修复后复测 1574.1–1797.7 ms（中位数 1634.7 ms）；聚合正确性断言通过（79,500 回合） | `tests/perf/usage-aggregation.perf.ts`、`tests/perf/vitest.config.mts` | 未达到 §7.2 ≤300 ms 目标，属已知差距，M6 性能优化任务处理；基准机为当前开发机（未固定参考机型号） |
| 2026-12-26 | M5 冒烟回归（M0） | `corepack pnpm m0:smoke` | 通过 6/6：widget 16/16、acp 64/64、mcp 20/20、plugins 17/17、session 34/34、release 12/12；冒烟重写的 `docs/evidence/m0/*` 已恢复为已提交版本 | 终端输出（日志 `.tmp/m5-m0-smoke.log`，未入库） | 真实账号/真实 Agent/签名/公证/macOS 仍待补（同 M0 清单） |
| 2026-12-26 | M6 安全审计修复与静态门禁（E7/§8.4） | `corepack pnpm verify`（typecheck/lint/contrast/test/contract/build）；`corepack pnpm test:security` | 通过：全工作区 typecheck；lint 0 错；对比度审计通过；vitest 80 文件 639 项（含 widget-window 精确 senderFrame/白名单、安全测试扩展）；契约 2 文件 8 项；递归构建；安全 11 文件 71 项（smoke-hooks 4、safe-storage 5、collaboration-security 7、ipc-foundation 20、sources-security 8 等） | 终端输出；`docs/adr/0013-m6-release-hardening-security.md` | 真实签名/公证/macOS、真实 Agent/账号、崩溃率未验证；CI 未执行 |
| 2026-12-26 | M6 数据库与 E2E/视觉回归（E7） | `corepack pnpm test:db`；`corepack pnpm test:e2e`；`corepack pnpm test:visual` | DB 通过（Electron SQLite WAL/FTS5/迁移/备份/投影/只读降级，`passed:true`）；E2E 25/25；视觉 11/11（Windows 11 基线，人工检查后无变化） | 终端输出；`tests/e2e/specs/*`、`visual.spec.ts-snapshots/*-win32.png` | E2E/视觉仅 Windows 11、会话基于 mock Agent |
| 2026-12-26 | M6 性能基准（§7.2） | `corepack pnpm perf` | 通过：后端 `tests/perf` 2 文件 4 项（单批 10 事件中位数 1.80ms ≤10ms；2,000 条回放追加 250.16ms、投影重建 67.46ms、真实 `commitReplayImport` 事务 275.48ms；100k 用量 30 天聚合中位数 217.1ms ≤300ms）；桌面 `@perf` 1 项（冷启动 1032ms/热启动 1005ms，进程启动→主窗口标题可见；含 Playwright 开销 1574/1535ms；待办窗启动首次显示 527ms、空闲新建中位数 535ms ≤800ms 差距上限（目标 500ms 未达）；缓存切换 1.46ms ≤150ms；仅 privateBytes 口径 176.57MB 低于 350MB（不等于 RSS），严格 workingSetSize 累加 651.07MB/全进程 1511.13MB 超目标；空闲 acp-host 0） | 终端输出；`docs/adr/0013-m6-release-hardening-security.md` §3 | 待办窗未创建创建耗时、严格 RSS/workingSetSize 累加内存、回放导入 UI 交互性（无 E2E 计时）、ACP 更新→界面、10k 滚动、核心页面键盘可达性、崩溃自由会话率未达标/未验证（已披露差距说明）；基准机为当前开发机 |
| 2026-12-26 | M6 发布冒烟与打包（E7/§8.4 #11） | `node tests/smoke/release-smoke.mjs`（v0.0.1-r7 / v0.0.2-r6，CLI-only smoke/update 开关） | 通过 15/15：两版本产物齐全（含 `mcp-bridge/{node.exe,cli.mjs,Node-LICENSE.txt}`）、fuse 状态 `[48,49,48,48,49,49,48,48,49]` 前 8 字节与 `@electron/fuses` 1.8.0 配置一致（第 9 字节未配置/未断言）、`latest.yml` sha512/size 一致、打包内置 bridge 独立 stdio 握手（stub RPC URL）成功、打包后 better-sqlite3 WAL/FTS5 可用、v0.0.1 判定 up-to-date、清缓存后从本地回环 feed 下载 v0.0.2 校验通过 | `docs/evidence/m0/release-smoke.json`、`packaged-sqlite.json`、`update-up-to-date.json`、`update-downloaded.json` | 签名/公证/macOS 13+、`quitAndInstall` 安装/卸载、NSIS 差分、真实 staging、打包应用内 bridge→主进程 RPC 回环联动未验证（见 `docs/release/signing-runbook.md`） |
| 2026-12-26 | M6 审查修复复验（E7） | `git diff --check`；`corepack pnpm verify`；`corepack pnpm test:security` | 通过：全工作区 typecheck/lint/contrast/vitest 80 文件 639 项/契约 2 文件 8 项/构建；安全 11 文件 71 项（ipc-foundation 20 项含 root/裸 root dev URL 与 widget allowlist 断言）；`usage-service.ts` 与测试回退至 HEAD 无 diff | 终端输出；`docs/adr/0013-m6-release-hardening-security.md` 审查关闭记录 | 修复后未重跑 `test:db`、`test:e2e`、`test:visual`、桌面 `@perf`、完整 `release-smoke`/`m0:smoke`（不阻断依据见 M6 审查关闭记录；M7 前或发布前应完整复跑） |
| 2026-12-26 | M7 安全与性能最终复跑（E8/§8.4/§7.2） | `corepack pnpm test:security`；`corepack pnpm perf` | 安全通过 12 文件 79 项；性能通过（后端 2 文件 4 项 + 桌面 1 项）：单批 10 事件中位数 3.15ms、2,000 条回放 ingest 308.19ms/rebuild 61.76ms/commit 293.11ms、100k 用量 30 天聚合中位数 257.8ms（样本 225.4–335ms，单次最大超 300ms 已披露）；桌面冷启动 1826ms、热启动 1043ms、待办窗启动首次显示 40ms、空闲未创建中位数 569ms（样本 486–616ms，目标 500ms 未达，测试上限 800ms）、缓存切换 1.12ms、空闲 privateBytes 207.3MB/严格 workingSetSize 作用域 682.28MB/全进程 1548.46MB（目标 350MB 未达）、空闲 acp-host 0 | 终端输出（`.tmp/perf-final.log`，未入库）；`docs/plan/m7-acceptance-matrix.md` §2 | 性能采集在审查 P2 修复前（修复仅引导错误/重试分支）；ACP 延迟/10k 滚动/回放 UI 不阻塞/崩溃自由会话率未验证；严格内存与待办窗空闲创建差距保留 |
| 2026-12-26 | M7 全量门禁与审查修复复验（E8/§8.4） | `corepack pnpm verify`；`corepack pnpm test:security`；`corepack pnpm test:db`；`corepack pnpm test:visual`；`corepack pnpm test:e2e` | 通过：typecheck/lint/contrast（79 enforced pairs、4 waived、0 failure）/vitest 81 文件 647 项/契约 2 文件 8 项/递归构建；安全 12 文件 79 项；DB 通过（Electron SQLite WAL/FTS5/迁移/备份/投影/只读降级无回归）；视觉 11/11；E2E 29/29（含 `m7-onboarding.spec.ts` 2 项、`m7-acceptance-matrix.spec.ts` 2 项，完整复跑 3.6m） | 终端输出（`.tmp/verify-m7-final.log`、`.tmp/gates-m7-final.log`，未入库）；`tests/e2e/specs/*`、`tests/security/test/*` | 真实 2 Agent/三源账号/签名公证/macOS/崩溃率未验证；E2E/视觉仅 Win11 与 mock Agent |
| 2026-12-26 | M7 冒烟回归（M0） | `corepack pnpm m0:smoke` | 通过 6/6：widget 16/16、acp 64/64、mcp 20/20、plugins 17/17、session 34/34、release 15/15（默认复用 M6 产物 `v0.0.1-r7`/`v0.0.2-r6`，仅验证冒烟与产物回归，打包产物不含 M7 代码）；冒烟重写的 `docs/evidence/m0/*` 已恢复为已提交版本 | 终端输出（`.tmp/gates-m7-final.log`，未入库）；`docs/evidence/m0/`（已恢复） | 打包产物为 M6 构建；真实账号/真实 Agent/签名/公证/macOS/升级安装仍待补 |
| 2026-12-26 | M7 审查关闭（E8） | 代码审查员审查 M7 三提交 vs `63c30ec`；修复后复验见上 | 审查无 P0/P1；P2 5 项全部关闭：隐私文案更正、账本补录、矩阵移除未计时 <10s 表述、引导完成/关闭错误在各步可见、相同首任务文本重试复用幂等键；渲染错误/重试分支未做故障注入 E2E | `docs/adr/0014-m7-onboarding-acceptance-release-gaps.md`「审查与关闭」；`git diff --check` | 未做外部渗透测试与真实环境补验 |
| 2026-12-26 | M7 后补验：打包回环冒烟与全量门禁（§8.4 #11，ADR-0015） | `node tests/smoke/m0-smoke.mjs --only=release --rebuild-release`；`corepack pnpm m0:smoke`；`corepack pnpm verify`；`corepack pnpm test:security` | 通过（审查 P3 修复后最终复跑）：重新打包 `release/v0.0.1-r8`/`v0.0.2-r7`，release 17/17（169.7s；新增 `packaged-mcp-bridge-rpc-loopback`：打包内置 bridge→应用主进程 RPC `task_list` 返回 `auditId` 且任务数 1；`packaged-mcp-bridge-rejects-invalid-token`：无效 token 401）；全量 `m0:smoke` 6/6（widget 16/16、acp 64/64、mcp 20/20、plugins 17/17、session 34/34、release 17/17，复用 r8/r7，8.0s）；`verify`（typecheck/lint/contrast/vitest 81 文件 648 项/契约 2 文件 8 项/递归构建）；安全 12 文件 80 项；证据 `docs/evidence/m0/` 更新且无令牌写入 | 终端输出（`.tmp/release-loopback2.log`、`.tmp/m0-smoke-loopback2.log`、`.tmp/verify-loopback2.log`、`.tmp/security-loopback2.log`，未入库）；`docs/evidence/m0/`；ADR-0015 | 本次补验未重跑 `test:db`/`test:visual`/`test:e2e`/`perf`（改动仅打包态 smoke 钩子、主进程运行时探针与冒烟脚本，不触及渲染 UI、DB 迁移或性能路径）；只读 `task_list` 回环，写工具由 mcp-smoke/单测/安全测试覆盖；签名/公证/macOS/staging/升级安装/真实 Agent/账号/崩溃率仍待补 |
| 2026-12-26 | M7 后补验之二：键盘无障碍自动化、弹窗焦点归还与待办窗 token 修复（§8.4 #14/§7.2，ADR-0016） | `corepack pnpm test:e2e`；定向 `specs/keyboard-a11y.spec.ts`；`corepack pnpm verify`；`corepack pnpm test:security`；`corepack pnpm test:visual` | 通过（初审 P2/P3 修复后最终复跑）：全量 E2E 33/33（3.8m；新增 `keyboard-a11y.spec.ts` 4 项，原 29 项无回归）；定向复跑 4/4（13.1s）；`verify`（typecheck/lint/contrast 79 enforced/4 waived/0 failure/vitest 81 文件 648 项/契约 2 文件 8 项/递归构建）；安全 12 文件 80 项；视觉 11/11（无基线变化） | 终端输出（`.tmp/e2e-keyboard-fix.log`、`.tmp/keyboard-a11y-fix.log`、`.tmp/verify-keyboard-fix.log`、`.tmp/security-keyboard-fix.log`、`.tmp/visual-keyboard-fix.log`，未入库）；`tests/e2e/specs/keyboard-a11y.spec.ts`；`apps/desktop/src/renderer/components/ModalContent.tsx`；`apps/desktop/src/renderer/widget.tsx`；ADR-0016 | 未重跑 `test:db`/`perf`/`m0:smoke`（改动仅渲染层弹窗包装、待办窗入口样式导入、E2E 用例与文档，未重新打包验证）；未做屏幕阅读器/无障碍树、其余 11 处弹窗逐一焦点归还断言（其中 analyze/add-agent 无既有 E2E）、局部对比度人工审计与 macOS 验证；真实 Agent/三源账号/签名公证/staging/升级安装/崩溃率与部分 §7.2 差距仍待补 |
| 2026-12-26 | M7 后补验之二主线合并复跑（ADR-0016） | `corepack pnpm verify`；`corepack pnpm test:security`；`corepack pnpm test:visual`；`corepack pnpm test:e2e` | 通过：`verify`（typecheck/lint/contrast 79 enforced/4 waived/0 failure/vitest 81 文件 648 项/契约 2 文件 8 项/递归构建）；安全 12 文件 80 项；视觉 11/11（无基线变化）；全量 E2E 33/33（3.9m，含 `keyboard-a11y.spec.ts` 4 项） | 终端输出（`.tmp/verify-keyboard-main.log`、`.tmp/security-keyboard-main.log`、`.tmp/visual-keyboard-main.log`、`.tmp/e2e-keyboard-main.log`，未入库）；`main` 合并提交 `d2327f6` | 未重跑 `test:db`/`perf`/`m0:smoke`（合并仅新增渲染层补验与文档，未触及主进程/DB/性能/打包配置）；`milestone-m7` 保持原位，不创建 RC |
| 2026-12-26 | M7 后补验之三：性能基准补测（§7.2/ADR-0017） | `corepack pnpm verify`；`corepack pnpm perf` | 通过（初审 P2 2/P3 3 修复后最终复跑）：`verify`（typecheck/lint/contrast 79 enforced/4 waived/0 failure/vitest 81 文件 648 项/契约 2 文件 8 项/递归构建）；全量 `perf` 7 项（后端 4：单批 2.48ms、回放 ingest 267.27ms/rebuild 60.36ms/commit 297.65ms、100k 聚合中位数 252.5ms；桌面 3：新增 ACP 中位数 8.5ms/最大 21ms（帧预算 16.67ms）、新增 10k 滚动 60.01fps/p95 16.9ms/最大 21.1ms/长帧 0/finalScrollTop 9060/scrollCoverage 1.05%；既有冷启动 1707ms/热启动 1387ms/待办窗启动 32ms/空闲创建 529ms/缓存切换 0.97ms/privateBytes 209.4MB/严格 workingSetSize 682.81MB/全进程 1548.11MB） | 终端输出（`.tmp/verify-perf-baselines-fix.log`、`.tmp/perf-fix-run1.log`，未入库）；`tests/e2e/specs/perf-latency-scroll.spec.ts`；ADR-0017 | 仅本机轻量场景，ACP 计时边界（不含 Agent 传输/SDK 解析/映射与合成器 present）、10k 用户消息/1.05% 滚动覆盖/rAF 局限见 ADR-0017；未重跑安全/DB/视觉/全量 E2E/冒烟（新增用例仅 @perf 运行，无生产代码改动）；未关闭差距（待办窗空闲创建 >500ms、严格内存 >350MB、回放 UI 不阻塞无计时）与真实环境缺口仍保留 |

### M7 验证记录（里程碑归档）

- 交付提交：`1b43039` 首次引导 5 步与自定义 Agent 创建；`2b282b9` §8.4 验收矩阵 E2E 与缺口追踪；`e585b58` 用户/安装/隐私/SDK/发布检查表与 ADR-0014；审查修复提交见 `git log --grep "M7"`。
- `corepack pnpm verify`：通过（typecheck/lint；contrast 79 enforced pairs、4 waived、0 failure；vitest 81 文件 647 项；契约 2 文件 8 项；递归构建）。
- `corepack pnpm test:security`：12 文件 79 项通过。
- `corepack pnpm test:db`：通过（`passed:true`）。
- `corepack pnpm test:visual`：11/11 通过（Windows 11 基线）。
- `corepack pnpm test:e2e`：29/29 通过（3.6m；含 `m7-onboarding.spec.ts` 2 项、`m7-acceptance-matrix.spec.ts` 2 项）。
- `corepack pnpm perf`：后端 2 文件 4 项 + 桌面 1 项通过；指标与未关闭差距见 `docs/plan/m7-acceptance-matrix.md` §2（待办窗空闲创建中位数 569ms > 500ms、严格 workingSetSize 682.28MB/1548.46MB > 350MB、回放 UI 不阻塞无计时、ACP 延迟与 10k 滚动无基准、崩溃自由会话率无样本）。
- `corepack pnpm m0:smoke`：通过 6/6（release 复用 M6 产物，`docs/evidence/m0` 已恢复已提交版本）。
- 审查：无 P0/P1，P2 5 项关闭（详见 ADR-0014「审查与关闭」）。
- **RC 结论**：§8.4 #3（真实 2 个 ACP Agent）与 #11（签名安装包/公证/macOS 13+/staging 自动更新）未通过，真实三源账号兼容性、Beta 崩溃自由会话率与部分 §7.2 差距未关闭；发布检查表未签署通过，**当前不可发布，不打 `v1.0.0-rc.1`**；仅按计划打带缺口 `milestone-m7`，由用户决定补验或明确接受缺口。

### M7 后补验记录（2026-12-26，`feat/m7-bridge-loopback`，ADR-0015）

- 目标：关闭 M6 审查 P2-2 / M7 验收矩阵 #11 登记的「打包应用内 MCP bridge → 主进程 RPC 回环未端到端验证」缺口；不移动 `milestone-m7`，不改变 RC 结论。
- 实现：`smoke-hooks.ts` 新增仅打包态 + 绝对路径生效的 `--cotast-smoke-bridge-out` CLI 开关（不读环境变量）；`index.ts` 在单实例锁前重定向 `userData` 到隔离 `bridge-data`；`collaboration-runtime.ts` 在隔离数据库创建冒烟 Agent/任务/会话并写原子探针（含瞬态令牌，`0600`，仅本次进程有效，退出清理）；`release-smoke.mjs` 读取后立即删除探针、脱敏，启动打包内置 `node.exe cli.mjs` 完成 `initialize` + `tools/call task_list`，并断言无效 token 返回 401；`smoke-hooks.test.ts` 新增 1 项（安全套件 5 项）。
- `node tests/smoke/m0-smoke.mjs --only=release --rebuild-release`：通过 **17/17**（169.7s；`release/v0.0.1-r8`、`release/v0.0.2-r7`；新增两项检查均通过，`taskCount: 1`、`auditIdPresent: true`、`unauthorizedStatus: 401`）。
- `corepack pnpm m0:smoke`：通过 **6/6**（widget 16/16、acp 64/64、mcp 20/20、plugins 17/17、session 34/34、release 17/17 复用 r8/r7，8.0s）；`docs/evidence/m0/` 全量刷新并确认无令牌/64 位十六进制令牌泄漏。
- `corepack pnpm verify`：通过（typecheck/lint/contrast/vitest 81 文件 648 项/契约 2 文件 8 项/递归构建）。
- `corepack pnpm test:security`：12 文件 80 项通过。
- 未重跑：`test:db`、`test:visual`、`test:e2e`、`perf`（本次代码改动仅位于打包态冒烟开关、主进程运行时探针分支与冒烟脚本，不改变渲染 UI、IPC 契约、DB 迁移或性能路径；M7 归档结果见上）。回环端到端仅调用只读 `task_list`，写工具路径仍由 `mcp-smoke` 20/20、单测与安全测试覆盖。
- 审查：独立审查无 P0/P1/P2 阻断；P3 5 项关闭（打包应用 stdout 背压、`try/finally` 子进程清理、探针临时文件 `finally` 清理、`collaboration-runtime.ts` 纳入环境变量扫描、ADR-0013 交叉引用）；修复后 `verify`（81 文件 648 项）、安全（12 文件 80 项）、重新打包 release 17/17 与全量 `m0:smoke` 6/6 复跑通过（见 `docs/adr/0015-packaged-mcp-bridge-loopback-smoke.md`「审查与关闭」）。
- 结论：打包回环缺口从「未验证」转为「已验证（Win32 未签名产物）」。仍阻塞 `v1.0.0-rc.1`：§8.4 #3 真实 2 个 ACP Agent、真实三源账号、Windows Authenticode、Apple Developer ID 签名/公证/macOS 13+、真实 staging 自动更新与 `quitAndInstall` 升级安装/卸载、Beta 崩溃自由会话率 ≥99.5%、§7.2 未关闭差距。`milestone-m7` 保持原位，不创建 `v1.0.0-rc.1`。

### M7 后补验记录之二：键盘无障碍自动化、弹窗焦点归还与待办窗 token 修复（2026-12-26，`feat/m7-keyboard-a11y`，ADR-0016）

- 目标：关闭 M6/M7 验收矩阵登记的「核心页面键盘可达缺自动化证据」缺口（§8.4 #14 / §7.2）；不移动 `milestone-m7`，不改变 RC 结论。
- 缺陷与修复：键盘 E2E 暴露两个真实缺陷。① 应用内 13 处 Radix `Dialog.Content` 均由外部状态打开、无 `Dialog.Trigger`，Radix 关闭时阻止默认恢复并聚焦不存在的 trigger，焦点丢失；新增 `ModalContent.tsx` 在提交前用 `useState` 惰性记录打开者，关闭时 `preventDefault` 后归还焦点，打开者已卸载/不可聚焦/聚焦未生效时回退 `#main-content`，7 个文件 13 处 `Dialog.Content` 替换，弹窗 DOM 不变。② 独立待办窗入口 `widget.html` 未加载设计 token（`tokens.css` 只随主窗口 `app.css` 打包），`var(--accent)` 等未定义导致控件焦点轮廓计算为 `none`；`widget.tsx` 增加 `import '@cotast/ui/tokens.css'`，独立待办窗构建产物包含 token 定义，主窗口与视觉基线未变。
- 新增 `tests/e2e/specs/keyboard-a11y.spec.ts` 4 项：引导向导 radiogroup/5 步 Enter/首任务键盘创建；跳过链接、主导航与任务/收件箱/智能体/会话/设置/总览六页主内容区从入口完整 Tab 遍历至离开主内容区（每停靠点可见、有名称、计算轮廓非 none 且宽度 > 0，焦点快照兼容 `:focus-within` 容器外框）；设置主题/配色键盘切换并持久化 `dark:amber`、任务视图分段 Arrow 切换、新建任务弹窗自动聚焦与 Escape 归还焦点/可见轮廓、待办窗预览按 Tab 回绕至起点（上限 20 步）验证焦点陷阱并 Escape 归还；待办窗菜单 Tab/Arrow/Escape、Tab 遍历至快速添加输入框（每步轮廓可见）、快速添加、Space 完成、撤销按钮恢复且主窗口计数为 1。
- `corepack pnpm test:e2e`：**33/33** 通过（3.8m；原 29 项无回归）；定向 `specs/keyboard-a11y.spec.ts`：4/4 通过（13.1s）（待办窗 token 修复与测试加固后复跑）。
- `corepack pnpm verify`：通过（typecheck/lint；contrast 79 enforced pairs / 4 waived / 0 failure；vitest 81 文件 648 项；契约 2 文件 8 项；递归构建）。
- `corepack pnpm test:security`：12 文件 80 项通过；`corepack pnpm test:visual`：11/11 通过（无基线变化）。
- 主线合并与复跑：`d2327f6`（`--no-ff` 合并 `feat/m7-keyboard-a11y`）；main 上 `verify`（vitest 81 文件 648 项、契约 2 文件 8 项、contrast 79/4/0）、安全 12 文件 80 项、视觉 11/11、全量 E2E 33/33（3.9m）通过。`milestone-m7` 仍指向 `e8bb6c0`，未创建 `v1.0.0-rc.1`。
- 未重跑：`test:db`、`perf`、`m0:smoke`（改动仅渲染层弹窗包装、待办窗入口样式导入、E2E 用例与文档，未改动主进程/DB 迁移/性能路径；未重新打包验证）。
- 审查：初审同意合并，无 P0/P1，P2 文案过度声明与 P3（状态过早关闭、预览陷阱断言偏弱、标签回退不可达、固定 Tab 次数脆弱）已修复；独立复审（`9a9aceb..b1cb3fb`）同意合并，无 P0/P1/P2/P3，初审问题全部核实关闭，非阻断建议为测试快照祖先轮廓检查后续限定 `:focus-within`（ADR-0016「审查与关闭」）。
- 结论：「核心页面键盘可达且自动对比度通过」更新为**通过（本机 Windows 11 自动化范围）**，限制（仅初始状态逐页遍历、仅任务新建/待办窗预览强断言焦点归还、其余 11 处未逐一断言且 analyze/add-agent 无既有 E2E、无屏幕阅读器/局部对比度人工审计/macOS）已在矩阵 §2 与 ADR-0016 披露。真实 2 个 ACP Agent（§8.4 #3）、真实三源账号、签名/公证/macOS 13+（§8.4 #11）、staging/升级安装、Beta 崩溃自由会话率与 §7.2 其余性能差距仍未关闭；发布检查表未签署通过，不创建 `v1.0.0-rc.1`。

### M7 后补验记录之三：ACP 上屏延迟与 10k 事件会话滚动基准补测（2026-12-26，`feat/m7-perf-baselines`，ADR-0017）

- 目标：关闭 M6/M7 验收矩阵 §2 登记的「ACP 更新→界面」与「10k 事件滚动」无基准/未验证差距（§7.2）；不移动 `milestone-m7`，不改变 RC 结论。
- 实现：新增 `tests/e2e/specs/perf-latency-scroll.spec.ts`（`@perf` 项目，不进入常规 E2E 33 项），无生产代码改动、`SessionsPage` 时间线仍未虚拟化。① ACP 延迟：正常创建 `agent_mock` 会话，两项测量前均通过共享 `focusMainWindow` 显示/聚焦主窗口；MutationObserver 在文本 `pong` 气泡出现后的首个 rAF 记录上屏时间，与持久化 `message.delta`（agent `pong`）事件的 `createdAt` 配对，8 次 `ping` 回合，断言非负且中位数/最大值 ≤100ms + `1000/60`ms（1 个 60Hz 帧预算，约 116.67ms）。② 10k 滚动：隔离库写入 10,000 条 `message.completed` 用户消息事件，重启打开会话等待 10,000 `.tl-row`，聚焦主窗口后程序化每帧滚动 60px 持续 2.5s，统计 rAF 帧间隔与 `scrollCoverage`，断言 `finalScrollTop > 7000` 且 ≥55fps。
- 分支 `feat/m7-perf-baselines` 结果：提交 `ec9c7ae`（测试）、`9628566`（文档）、`93db33d`（初审修复）与本轮文档更新；`corepack pnpm verify` 通过（typecheck/lint；contrast 79 enforced/4 waived/0 failure；vitest 81 文件 648 项；契约 2 文件 8 项；递归构建）；全量 `corepack pnpm perf` 7 项通过（后端 4 + 桌面 3）：ACP 延迟中位数 8.5ms、最大 21ms、最小 5ms（样本 9/9/7/21/5/8/9/6；帧预算 16.67ms）；10k 滚动 10,000 行、151 帧/2516.2ms、60.01fps、p95 16.9ms、最大 21.1ms、长帧 0、finalScrollTop 9060、scrollHeight 863960、clientHeight 244、scrollCoverage 0.0105；后端单批 2.48ms、回放 ingest 267.27ms/rebuild 60.36ms/commit 297.65ms、100k 聚合中位数 252.5ms（200.1–291.4ms）；既有桌面项冷启动 1707ms/热启动 1387ms（harness 可达交互 2238/2015ms）/待办窗启动显示 32ms（页面加载 480ms）/空闲创建中位数 529ms（515/552/529/501/533ms，目标 500ms 未达，上限 800ms）/缓存切换 0.97ms/privateBytes 209.4MB/严格 workingSetSize 682.81MB 与全进程 1548.11MB（超 350MB，全进程 privateBytes 406.85MB）/空闲 acp-host 0。日志 `.tmp/verify-perf-baselines-fix.log`、`.tmp/perf-fix-run1.log`（未入库）。
- 未重跑：`test:security`、`test:db`、`test:visual`、全量 `test:e2e`、`m0:smoke`（本次仅新增 `@perf` 用例与文档，无生产代码/契约/迁移改动，未重新打包）。
- 审查：初审（软件开发专家团 · 代码审查员，基于静态检查与日志核对）同意合并，无 P0/P1；P2 2 项（33ms 帧预算约等于 2 帧导致 117–133ms 误判；ACP 用例缺窗口显示/聚焦）与 P3 3 项（边界措辞、日志引用、滚动仅 rAF 节拍/弱断言）已在 `93db33d` 与本轮文档修复；修复后 `verify` 与全量 `perf` 复跑通过；待复审确认，合并 main 与主线复跑结果待补录（ADR-0017「审查与关闭」）。
- 结论：「ACP 更新→界面」与「10k 事件滚动」从**未验证**更新为**通过（本机 Windows 11 自动化范围）**，限制（ACP 测量边界为事件 createdAt 至首个 rAF、排除 Agent 传输/SDK 解析/`AcpEventMapper` 映射及之前耗时与合成器 present；仅 8 个简单 `ping`/`pong` 回合；10k 滚动仅轻量用户消息、滚动约 1.05% 内容、FPS 仅主线程 rAF 节拍，未覆盖 Markdown/工具卡/混合事件与挂载耗时/真实输入设备）已在矩阵 §2 与 ADR-0017 披露。待办窗空闲创建 529ms > 500ms、严格 RSS 682.81/1548.11MB > 350MB、回放 UI 不阻塞无计时、Beta 崩溃自由会话率与外部阻塞仍保留；发布检查表未签署通过，不创建 `v1.0.0-rc.1`。

### M5 审查问题关闭记录（里程碑已归档）

- 审查结论：修复后通过（无 P1/阻断项；3 项 P2 与 5 项 P3 全部在合入前关闭；100k 聚合性能差距按计划登记 M6，不宣称达标）。
- P2 #1 上下文包预览只读：`SessionsPage` 改为可编辑文本框并发送编辑后的文本，E2E 追加标记后断言用户气泡包含标记。
- P2 #2 待办窗可调用统计/会话中心受限接口：`trust.ts` 新增主窗口通道集合与 frame 判定，`register.ts` 按通道校验；安全测试 19 项覆盖生产/开发 URL 与待办窗/子 frame；E2E 断言待办窗调用 `usage.getSummary`/`sessions.discover` 被拒。
- P2 #3 快照回退模型取了最早回合：`UsageService` 每会话仅取最新模型，单测覆盖两回合新旧归属与费用。
- P3 其余 5 项：单价按会话上报币种解析并标记歧义未定价回合；`session/load` 回退正确记录 `resumeMode` 并以 `supportResume=false` 捕获（mock 新增 `--fail-resume`）；恢复中禁止移除副本 + 手动 resume-only 加单飞锁并幂等；`start-with-context-pack` 启动失败回滚未关联任务（新增 `deleteUnlinkedTaskRecord` 与单测）；统计页 Agent 多选筛选与单价模型搜索（E2E 与视觉基线更新）。
- 修复后复验：`corepack pnpm verify`（typecheck/lint；vitest 78 文件 624 项；契约 2 文件 8 项；构建）、`corepack pnpm test:security`（9 文件 59 项）、`corepack pnpm test:db`（通过）、mock ACP Agent（5 文件 45 项）、`corepack pnpm test:e2e`（25/25）、`corepack pnpm test:visual`（11/11）、`corepack pnpm perf`（1 项；100k 聚合复测中位数 1634.7 ms，目标 ≤300 ms 未达，登记 M6）、`corepack pnpm m0:smoke`（6/6，证据文件恢复）。

### M6 审查问题关闭记录（里程碑已归档）

- 审查结论：第二轮复审同意关闭本轮审查问题，未发现 P0/P1/P2 阻断或代码回归；同意合并 `feat/m6-release-hardening` 并打 `milestone-m6`，性质为「带缺口里程碑」，不宣称可发布、不打 `v1.0.0-rc.1`。
- P2-1 dev root widget IPC：`7607419` 新增 `devWidgetPathname`，`http://localhost:5173` 与带尾斜杠均解析为 `/widget.html`；安全测试覆盖 root/裸 root/hash/allowlist。已关闭。
- P2-2 打包应用 bridge→主进程 RPC 回环缺口：`7e38bd4` 在 release-smoke、evidence、ADR-0013、signing-runbook、m0-mock-matrix、status 统一披露未端到端验证（冒烟仅独立握手 + stub RPC URL，主进程 RPC 仅单测）。已关闭。
- P3-3 fuse 第 9 字节：脚本与文档说明仅配置/断言前 8 字节（@electron/fuses 1.8.0 枚举 0–7），第 9 字节未配置/未断言。已关闭。
- P3-4 措辞与内存口径：移除过早「经评审」表述并更新 WIP；空闲内存 privateBytes 仅作辅助口径，严格 RSS/workingSetSize 超 350MB 列为未关闭差距，不宣称达标；第二轮指出的文档残留已清理。已关闭。
- P3-5 `json_valid` 守卫：尝试后 100k 聚合中位数回退至约 282ms（最大 330.4ms），已回退；保留 drizzle JSON 写入不变量并记录。已关闭。
- P3-6 键盘无障碍：已披露仅对比度 token 审计与 Windows 视觉截图，无 DOM/键盘遍历验证。已关闭。
- 修复后复验：`corepack pnpm verify`（typecheck/lint/contrast/vitest 80 文件 639 项/契约 2 文件 8 项/构建）与 `corepack pnpm test:security`（11 文件 71 项）通过；`git diff --check` 通过；`usage-service.ts` 与测试已回退至 HEAD 无 diff。
- 未重跑项及不阻断依据：审查修复后未重跑 `test:db`、`test:e2e`、`test:visual`、桌面 `@perf`、完整 `release-smoke`/`m0:smoke`。依据：trust 修复仅改未打包 dev URL 路径（生产 `cotast://` 路径未变，E2E `tests/e2e/specs/support/launch.ts` 剥离 `ELECTRON_RENDERER_URL`）；release-smoke 仅改注释与缺口字符串，`node --check` 通过，evidence JSON 缺口字符串为静态同步且保留上次冒烟时间戳；此前完整门禁已通过（验证记录 142–145）。相关门禁在 M7 开始前或发布前需完整复跑。

## M0 冒烟与真实补验清单

| # | 冒烟项 | mock 状态 | 真实待补 |
|---|---|---|---|
| 1 | 透明窗体 | 通过 14/14（Windows 11 真实窗口，截图 `widget-expanded.png` / `widget-folded.png`）；M3 起回归 16/16（折叠 180×48） | macOS 13+、物理快捷键按键、异常显卡降级实测 |
| 2 | ACP（握手/流式/权限/取消/list/load/resume/close/用量） | 通过 64/64（独立 mock Agent + 官方 SDK 客户端） | 2 个真实 ACP Agent 能力矩阵与用量实测（8.4 #3） |
| 3 | MCP 建任务（默认关闭/开启/作用域） | 通过 20/20（mcp-bridge stdio + 本地 RPC stub：token→session/workspace 注册表、6 工具、仅 header token）；打包应用内 bridge→主进程 RPC 回环由 release 冒烟 17/17 覆盖（ADR-0015） | 真实 Agent 调 MCP 兼容性（stdio 启动/参数/认证） |
| 4 | 插件宿主 + 三源（mock 服务） | 通过 17/17 + worker 3/3（utilityProcess + 出网白名单 + DNS 钉选/重定向重校验；loopback 仅未打包冒烟宿主按请求放行） | 真实账号；禅道 REST 版本与鉴权假设 |
| 5 | 厂商会话回放导入（暂存/原子替换/幂等/截断） | 通过 34/34（mock Agent load 回放 + 真实 SQLite 文件） | 真实 Agent 回放时长/上限/续聊 |
| 6 | 签名 / 更新（未签名 NSIS + 本地更新源） | M0 12/12；M6 复验 15/15；M7 后补验 17/17（重新打包 `v0.0.1-r8`/`v0.0.2-r7`：未签名；本地回环 generic feed；Fuses 前 8 字节；打包内置 bridge 独立握手；打包应用内 bridge→主进程 RPC 回环 `task_list` 与无效 token 401；打包后 SQLite WAL/FTS5 可用） | Windows 签名证书、Apple 公证、`quitAndInstall` 升级安装/卸载、真实 staging、macOS |

## 阻塞 / 待用户确认

- 插件 SDK 许可证与仓库归属（M0 汇报时确认；建议 Apache-2.0、V1 暂留 monorepo；当前 `packages/plugin-sdk/LICENSE` 与 `package.json` 暂按 Apache-2.0 标注，最终归属/许可证待用户确认）。
- 已关闭（M6 安全加固）：打包应用不再读取 `COTAST_SMOKE_*` / `COTAST_UPDATE_SMOKE_*`；冒烟/更新钩子仅由显式 CLI 开关触发，更新 feed 限回环且输出目录必须为绝对路径（ADR-0013）。
- 已关闭（M7 后补验）：打包应用内 MCP bridge → 主进程 loopback RPC 回环已端到端验证（只读 `task_list` + `auditId` + 无效 token 401；ADR-0015）；bridge 冒烟钩子仅打包态 + 绝对路径 CLI 开关生效，不读环境变量、隔离 `userData`、瞬态令牌不落日志/证据；`milestone-m7` tag 保持原位。
- 已关闭（M6 性能）：100,000 条 `usage_records` 的 30 天聚合经部分覆盖索引/按需分桶/单价缓存优化后复测中位数 217.1ms（多轮 200–233ms），满足 §7.2 ≤300ms 硬断言；冷/热启动、待办窗缓存切换、单批写入、2,000 条回放 DB 事务达标。M6 仍保留以下未关闭差距/未验证项（审查同意以带缺口里程碑推进，不构成发布验收通过）：待办窗未创建创建耗时（目标 ≤500ms，实测 527–578ms）、空闲内存仅在 privateBytes 口径 176.57MB 低于 350MB 而严格 RSS/workingSetSize 累加 651MB/1511MB 超目标（未关闭）、回放导入 UI 交互性无 E2E 计时、ACP 更新→界面与 10k 滚动无基准/未优化、核心页面键盘可达性无 DOM/自动化验证、崩溃自由会话率未验证（详见 ADR-0013 §3/§4 与 M6 里程碑行）；`usage_records.raw_json` 依赖 drizzle JSON 写入不变量（聚合 SQL 直接 `json_type`，外部写入畸形 JSON 不受支持）。
- 已关闭（M7 后补验之二）：核心页面键盘可达自动化、13 处外部状态弹窗焦点归还与独立待办窗 token 修复（ADR-0016，`feat/m7-keyboard-a11y`）：新增 `keyboard-a11y.spec.ts` 4 项与本机 Windows 11 门禁通过；初审 P2/P3 与独立复审（同意合并，无 P0/P1/P2/P3）关闭；分支合并 main（`d2327f6`）后主线复跑 `verify`/安全 80/视觉 11/全量 E2E 33/33 通过；自动化范围与限制（仅初始状态逐页遍历、仅任务新建/待办窗预览强断言焦点归还、其余 11 处中 analyze/add-agent 无既有 E2E、无屏幕阅读器/局部对比度人工审计/macOS）已在矩阵 §2 与 ADR-0016 披露；`milestone-m7` tag 保持原位。
- 已补验（M7 后补验之三，不改变 RC 结论）：ACP 更新上屏延迟与 10k 事件会话滚动基准（ADR-0017，`feat/m7-perf-baselines`）：初审 P2 2/P3 3 修复后 `verify`、全量 `perf` 7 项通过（ACP 中位数 8.5ms/最大 21ms，帧预算 16.67ms；10k 滚动 60.01fps/p95 16.9ms/最大 21.1ms/长帧 0/scrollCoverage 1.05%；既有待办窗空闲创建 529ms 与严格内存 682.81/1548.11MB 差距保留）；仅本机轻量场景，计时边界与事件形态限制见 ADR-0017；待办窗空闲创建 >500ms、严格 RSS >350MB、回放 UI 不阻塞无计时、Beta 崩溃自由会话率与外部阻塞仍未关闭；`milestone-m7` tag 保持原位。
- 延期登记：GitHub ETag/304 透传与宿主持久化已在 M4 落地，真实 GitHub 条件请求待真实账号补验；`tests/perf` 与 `pnpm perf` 已在 M5/M6 落地；真实三源账号兼容性（禅道/飞书真实 REST 版本、鉴权、字段、路径、多仓库范围）、真实 2 个 ACP Agent、Windows 签名/Apple 公证/macOS 13+、Linux keyring 与 Electron 46 异步 safeStorage 实机、断电/崩溃遗留 syncing 恢复端到端、真实崩溃率 ≥99.5% 待补验；CI 工作流 `.github/workflows/ci.yml` 未实际执行。
- 真实 2 个 ACP Agent、禅道/飞书多维表格/GitHub Issues 测试账号、Windows 签名证书、Apple Developer ID + 公证、macOS 13+ 机器、真实 staging 更新源与 Beta 遥测样本（不阻塞 M0–M7 的 mock 主线；M7 已按计划以「带缺口里程碑」收口，但 RC 门槛未通过：§8.4 #3/#11 与部分 §7.2/崩溃率缺口未关闭，需用户提供上述外部输入补验或明确接受缺口后才可评估 `v1.0.0-rc.1`，当前不得打 RC；§7.2 未关闭差距为待办窗空闲创建 529ms > 500ms、严格 RSS 682.81/1548.11MB > 350MB、回放 UI 不阻塞无计时，ACP 上屏延迟与 10k 滚动虽已补测通过但仅覆盖本机轻量场景，见 ADR-0017）。
