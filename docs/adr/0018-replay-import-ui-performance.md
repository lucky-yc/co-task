# ADR-0018：M7 性能补验——2,000 条回放导入端到端时长与导入期间 UI 可交互

- 状态：已接受（2026-12-26，M7 后补验；初审 1 P2 + 4 P3 修复，复审关闭；已合并 main `d2aa2e3` 并完成主线复跑；不改变带缺口里程碑结论）
- 相关：方案书 §7.2、批准计划 §5、ADR-0006（mock 口径）、ADR-0017（性能基准补测）、`tests/e2e/specs/perf-replay-import.spec.ts`、`tests/mock-acp-agent/README.md`、`docs/plan/m7-acceptance-matrix.md`、`docs/release/release-checklist.md`

## 背景

验收矩阵 §2 将「2,000 条回放导入 ≤5s、原子投影重建 ≤300ms、不阻塞 UI」记录为**部分**：后端 `@perf` 已证明数据库事务与投影重建在预算内（ADR-0017），但「导入期间界面保持可交互」只有主进程同步事务约 0.28s 的推断，没有 E2E 计时证据。发布检查表第 15 项因此继续保持未关闭。

该缺口不依赖外部证书或真实账号：可用现有 mock ACP Agent 的 `session/load` 回放路径，在隔离数据目录中导入一个包含 2,000 条批量消息的厂商会话，并在导入未完成时用真实 UI 操作检验渲染进程是否仍可响应。本补验仅新增 mock 夹具开关、`@perf` 用例与文档，不改动生产代码；`SessionsPage` 时间线仍一次性渲染，未做虚拟化。

## 决策

### 1. mock ACP Agent 增加大回放夹具开关

- 新增环境变量 `MOCK_ACP_REPLAY_EXTRA_MESSAGES`（整数 `0`–`50000`，默认 `0`；非法值写 stderr 并以退出码 `2` 退出）。`full` profile 的 `session/load` 回放会在原有 10 条更新之后、可选 Draft `token_usage` 与未知 `vendor_future_update` 之前，追加 N 条 `agent_message_chunk`：`messageId: replay-bulk-msg-1..N`，文本 `批量回放消息 1..N`，每条消息独立 `messageId`、单块文本。
- 环境变量名不含 token/secret/password 等敏感词且不以 `COTAST_` 开头，可经宿主 `buildSanitizedEnv` 传入 mock 子进程；默认 `0` 时既有回放输出与契约测试不变。mock 单测新增 `MOCK_ACP_REPLAY_EXTRA_MESSAGES=4` 用例，断言回放长度与 4 条批量消息的 ID/类型/文本；并新增非法值 `-1`/`50001`/`abc` 用例（退出码 `2`、无 stdout、stderr 含 `Invalid MOCK_ACP_REPLAY_EXTRA_MESSAGES`）。README 记录新变量与回放顺序。
- 环境隔离（初审修复）：E2E 公共 `buildElectronEnv` 与 mock 测试 `spawnCli`/`helpers.mjs` 默认剔除继承的 `MOCK_ACP_REPLAY_EXTRA_MESSAGES`，仅显式 `extraEnv` 可注入，避免开发机环境变量污染其他 E2E/回放用例。

### 2. 新增 `@perf` 用例 `tests/e2e/specs/perf-replay-import.spec.ts`

用例位于 `@perf` Playwright 项目（`corepack pnpm perf` 运行，不进入常规 `test:e2e`），隔离数据目录启动未打包 Electron，窗口内容尺寸 1440×900，启动环境为 `MOCK_ACP_PROFILE=full`、`MOCK_ACP_REPLAY_EXTRA_MESSAGES=2000`。

1. 进入「会话」页，通过 `window.api.sessions.discover({ agentId: 'agent_mock' })` 读取 `mock-session-1` 的候选字段（`sessionId`/`cwd`/`title`/`updatedAt`），构造与同步对话框一致的选择对象。
2. 调用共享 `focusMainWindow`（主窗口 `show()`/`focus()` + `page.bringToFront()`）后，在渲染页面记录 `startedAt`、安装 `requestAnimationFrame` 探针，并调用 `window.api.sessions.importSelected({ agentId: 'agent_mock', selections: [selection] })`；Promise 完成时记录 `finishedAt` 并清除 `pending`，失败时同样记录并抛出。
3. 在 Promise 尚未完成时用 Playwright 执行真实 UI 交互：点击主导航「任务」并断言一级标题出现；读取 `pending`；点击「新建任务」并断言创建弹窗可见；再次读取 `pending`；按 `Escape` 关闭弹窗并断言隐藏；记录交互耗时。三次 `pending` 读取分别对应导入开始、导航后、弹窗打开后。
4. 等待导入 Promise 完成，再等 250ms 停止 rAF 探针；计算导入时长（`finishedAt - startedAt`）与导入期间（`startedAt` 到 `finishedAt` 内）的帧间隔。随后切回「会话」，搜索并打开导入副本 `M0 评审待办梳理`，记录打开耗时与 `.timeline .tl-row` 数量。
5. 断言：
   - 导入结果 `status === 'imported'`、`truncated === false`，`replayedEvents` 与 `storedItems` 均 ≥2000；
   - `importDurationMs ≤ 5000`；
   - `pendingAtStart === true`（导入在交互开始前尚未完成），且真实切页 + 打开/关闭新建任务弹窗耗时 `interactionDurationMs ≤ 2000ms`；
   - 导入期间帧间隔样本数 >0；p95 帧间隔 ≤ `1000/30 ≈ 33.33ms`（60Hz 下约 2 帧预算）；最大帧间隔与 >100ms 长帧数仅记录、不设硬断言（初审修复：避免单帧偶发抖动导致误报，p95 已覆盖持续卡顿）；
   - 导入后打开会话，时间线行数 ≥2000。
6. 日志输出 `metric: "session-replay-import"`、目标值、阈值、导入时长、事件/存储/转录计数、`pendingAtStart` 及观察到的 `pendingAfterNavigation`/`pendingAfterDialog`（仅记录，不作为断言；初审修复：消除与导入完成时序的竞争）、交互耗时、帧间隔统计、打开会话耗时与时间线行数。

### 3. 测量边界

- **触发路径**：通过 `window.api.sessions.importSelected` 直接触发与同步对话框相同的主进程导入链路（`session-sync-service` 启动 mock Agent、`session/load` 回放收集、去重、`commitReplayImport` 持久化与投影重建）。未点击同步对话框的「开始导入」按钮：该弹窗在导入中禁用取消/关闭并遮挡主导航，无法同时验证页面导航；`discover`、候选列表渲染、弹窗状态与按钮点击耗时不计入 5s 目标。
- **数据形态**：Session/load 共回放 2,010 条更新 = 原 10 条基线更新（含一条重复投递、工具卡、计划、用量、未知厂商更新）+ 2,000 条独立 `messageId` 的单块 agent 文本增量。不是单条长流式分片，也不包含每条消息的工具卡/图片/二进制/富 Markdown；mock Agent 为本地 stdio 进程。
- **导入口径**：`importDurationMs` 从渲染进程调用 RPC 前开始，到 Promise 返回（结果已落库并返回计数）结束；包含 mock Agent 启动、`session/load` 请求与回放、主进程导入收集/去重/数据库事务/投影重建与 IPC 响应；不包含 `discover`、窗口启动，也不包含导入完成后打开并渲染 2,002 行时间线的耗时（`openSessionDurationMs` 单独记录，不计入 5s 判定）。
- **交互性口径**：以 Playwright 真实点击/键盘操作与 rAF 帧间隔作为「UI 可交互」代理；rAF 帧间隔反映渲染进程主线程节拍，不测量合成器 present/像素上屏、输入事件到响应延迟、真实滚轮/触控，也未覆盖导入中取消、大量并发写入或真实 Agent 网络/进程行为。p95 ≤33.33ms 与交互耗时 ≤2000ms 是本用例定义的可交互阈值，不是方案书 §7.2 明示指标；目标是证明导入期间页面可完成真实导航与弹窗交互且渲染线程未冻结。最大帧间隔仅作信息记录。
- **数据库预算**：原子投影重建 ≤300ms 仍由既有后端 `@perf` 用例覆盖（`tests/perf/db-replay.perf.ts`），本用例不重复断言 DB 子阶段耗时。

## 验证结果（2026-12-26，初审修复 `4a7e99a` 后分支最终复跑）

分支 `feat/m7-replay-import-perf`（`2105ecf` mock 夹具、`aecd7f2` `@perf` 用例、`3cee086` 文档、`4a7e99a` 审查修复）：

- `corepack pnpm --filter @cotast/mock-acp-agent test`：5 文件 **49 项**通过（含批量回放用例与 3 个非法环境变量负向用例）。
- 全量 `corepack pnpm verify`：通过（typecheck/lint；contrast 79 enforced pairs / 4 waived / 0 failure；vitest 81 文件 **652 项**；契约 2 文件 8 项；递归构建）。
- 全量 `corepack pnpm perf`：**8 项通过**（后端 2 文件 4 项 + 桌面 4 项）。
  - 新增回放导入：**1,027ms**（≤5,000ms），`replayedEvents` 2,010、`storedItems` 2,009、`transcriptItems` 2,006、`truncated: false`；`pendingAtStart` true，`pendingAfterNavigation`/`pendingAfterDialog` 观察值均为 true（仅记录），交互耗时 **159ms**（≤2,000ms）；导入期间 58 帧，p95 帧间隔 **21.5ms**（≤33.33ms）、最大 **50.2ms**（仅记录）、>100ms 长帧 0；导入后打开会话 281ms，时间线 2,002 行。
  - 同次后端复跑：单批 10 事件中位数 2.01ms；2,000 条回放 ingest 277.37ms、rebuild 68.73ms、原子 commit 292.77ms；100k 用量 30 天聚合中位数 229.3ms（样本 186.6–261.4ms）。
  - 既有桌面项复跑：冷启动 1736ms、热启动 1037ms、待办窗首次显示 32ms（页面加载 507ms）、空闲创建中位数 **522ms**（493/528/506/541/522ms；仍 >500ms）、缓存切换 1.25ms、privateBytes 206.03MB、严格 workingSetSize 682.48MB / 全进程 1550.21MB（仍 >350MB）、空闲 acp-host 0；ACP 更新上屏中位数 9ms/最大 17ms（帧预算 16.67ms）；10k 滚动 60.02fps（151 帧/2516.0ms，p95 16.8ms、最大 17ms、长帧 0、scrollCoverage 1.05%）。
  - 新增用例在分支上单独/全量共运行 8 次（含初审前迭代与修复后复跑）：导入时长 1,027–1,315ms，帧 p95 16.8–21.5ms、最大 49.7–83.2ms、>100ms 长帧 0；每次 `replayedEvents` 2,010、`storedItems` 2,009、`transcriptItems` 2,006、`timelineRows` 2,002。阈值演进：开发中曾设最大帧间隔上限 100ms，一次全量 `perf` 出现 83.2ms（其余 49.7–50.2ms），先调至 150ms，初审后进一步移除最大帧硬断言（仅记录最大帧与 >100ms 长帧数），p95 ≤33.33ms 与交互耗时 ≤2000ms 硬断言保持；修复后复跑通过（上条为最终值）。
  - 日志（未入库）：`.tmp/perf-replay-import-run1.log`、`.tmp/perf-replay-import-run2.log`、`.tmp/perf-replay-import-run3.log`、`.tmp/perf-replay-import-tightened.log`、`.tmp/perf-replay-import-final-run1.log`、`.tmp/perf-replay-import-full-branch.log`、`.tmp/perf-replay-import-full-branch-final.log`、`.tmp/perf-replay-import-full-branch-fix.log`、`.tmp/verify-m7-replay-import-final.log`、`.tmp/mock-acp-replay-import-test.log`、`.tmp/mock-acp-replay-import-test-fix.log`。

主线复跑（`main` 合并提交 `d2aa2e3`）：

- `corepack pnpm verify`：通过（typecheck/lint；contrast 79 enforced pairs / 4 waived / 0 failure；vitest 81 文件 652 项；契约 2 文件 8 项；递归构建）。
- 全量 `corepack pnpm perf`：**8 项通过**（后端 4 + 桌面 4）。新增回放导入 **997ms**（≤5,000ms），`replayedEvents` 2,010、`storedItems` 2,009、`transcriptItems` 2,006、`truncated: false`；`pendingAtStart` true，`pendingAfterNavigation`/`pendingAfterDialog` 观察值均 true（仅记录），交互 161ms（≤2,000ms）；58 帧，p95 **17.1ms**（≤33.33ms）、最大 **50ms**（仅记录）、>100ms 长帧 0；导入后打开会话 214ms，时间线 2,002 行。
- 同次既有项：后端单批 1.63ms、回放 ingest 233.83ms/rebuild 62.63ms/commit 279.04ms、100k 聚合中位数 218.5ms（183.6–235.6ms）；桌面 ACP 中位数 9.5ms/最大 16ms（样本 16/10/9/8/14/10/9/8，帧预算 16.67ms）、10k 滚动 60fps（151 帧/2516.5ms，p95 16.9ms、最大 17.4ms、长帧 0、scrollCoverage 1.05%）、冷启动 1782ms/热启动 1034ms、待办窗首次显示 36ms（加载 548ms）、空闲创建中位数 522ms（522/506/529/560/513ms，仍 >500ms）、缓存切换 1.29ms、privateBytes 208.95MB、严格 workingSetSize 684.86/1552MB（仍 >350MB）、空闲 acp-host 0。
- 日志（未入库）：`.tmp/verify-m7-replay-import-main.log`、`.tmp/perf-replay-import-main.log`。

## 后果

- 验收矩阵 §2「2,000 条回放导入」的数据库指标与端到端 5s/界面可交互指标均在本机自动化范围通过；该行从**部分**更新为**通过（本机自动化范围，边界受限）**。
- 发布检查表第 15 项仍为**未关闭**：待办窗空闲创建 >500ms、严格 workingSetSize 内存 >350MB 差距仍在，且回放基准仅覆盖单块批量文本消息形态。未发现需要改动生产代码的回归。
- 外部阻塞与 RC 结论不变：§8.4 #3 真实 2 个 ACP Agent、§8.4 #11 签名/公证/macOS 13+/真实 staging 与升级安装、真实三源账号、Beta 崩溃自由会话率 ≥99.5% 仍未验证。`milestone-m7` 保持原位，不创建 `v1.0.0-rc.1`。

## 限制与未验证

- 仅在当前 Windows 11 开发机（未固定参考硬件型号）运行；不同运行存在波动（导入 1,027–1,315ms；最大帧间隔 49.7–83.2ms）。
- 只覆盖 1 个 mock ACP Agent 的 `full` profile；2,000 条独立单块 `agent_message_chunk` 不等同于真实厂商会话的混合事件、长流式分片、工具卡、图片/富 Markdown、未知更新比例或真实传输延迟。
- 未从同步对话框按钮触发计时；未覆盖候选发现、勾选、弹窗状态切换、导入中取消/失败回滚、并发导入、20,000 条上限截断或跨工作区/符号链接导入路径（这些由功能 E2E/单测覆盖，但未纳入本性能计时）。
- 未将导入后打开并渲染 2,002 行时间线的耗时纳入 5s 判定；该值（253–479ms）仅记录，且 `SessionsPage` 时间线仍未虚拟化。
- rAF 帧间隔不证明合成器 present/掉帧；交互阈值（p95 ≤33.33ms、交互耗时 ≤2000ms）为测试自定义，最大帧间隔仅记录；`pendingAfterNavigation`/`pendingAfterDialog` 为时序观察值（实跑均为 true），不作为硬断言；未做精确实时输入延迟、CPU/GPU 占用或低配机器验证。
- 不覆盖 Beta 崩溃自由会话率、macOS 13+、签名与自动更新。

## 备选

- **在同步对话框中点击「开始导入」并测量**：未采用为交互性主证据；对话框在导入期间禁用关闭且遮挡导航，无法同时验证切页与弹窗操作，只能测弹窗内按钮响应；直接调用同一 bridge RPC 可覆盖真实导入链路并叠加真实页面交互。
- **在页面内合成 DOM 点击导航**：拒绝；会绕过 Playwright 真实输入路径与可操作性检查，弱化「界面可交互」证据。
- **直接向 SQLite 写入 2,000 条事件再打开页面**：拒绝；跳过 `session/load` 回放收集、去重与主进程导入链路，不能证明导入端到端表现（该路径已由后端 `@perf` 与 10k 滚动基准分别覆盖）。
- **在生产代码中添加导入进度/耗时埋点**：拒绝；会扩大生产 IPC 面并引入运行时开销，现有 `window.api` 返回值与探针即可测量。

## 审查与关闭

- 初审（软件开发专家团 · 代码审查员，范围 `e24d609..3cee086`）：无 P0/P1，同意 `--no-ff` 合并；提出 1 项 P2、4 项 P3：
  - P2：`pendingAfterNavigation`/`pendingAfterDialog` 断言与导入完成存在时序竞争（慢机可能导入已结束而误报失败）。修复：仅硬断言 `pendingAtStart === true` 与 `interactionDurationMs ≤ 2000ms`，后两次 pending 仅记录（`4a7e99a`）。
  - P3：验收矩阵 §2 表头与既有行数值口径不一致、矩阵 §4 仍引用旧验证日志；`buildElectronEnv` 未剔除继承的 `MOCK_ACP_REPLAY_EXTRA_MESSAGES`；缺少非法环境变量负向用例；最大帧间隔硬阈值对单帧抖动敏感。修复：矩阵/检查表/状态文档同步为分支最终值并更名日志引用；`launch.ts`、`tests/mock-acp-agent/test/helpers.mjs`、`profiles.test.mjs` 剔除继承变量并新增 `-1`/`50001`/`abc` 负向用例；移除最大帧硬断言（仅记录）并保留 p95 ≤33.33ms 硬断言（`4a7e99a` 与文档提交）。
- 修复后复跑：mock 49 项、`verify` 652 项、全量 `perf` 8 项均通过（见上节）。
- 复审（软件开发专家团 · 代码审查员，审查 `e24d609..f8a3f27` 与日志核对）：**无 P0/P1/P2/P3，同意以 `--no-ff` 合并 main**；1 P2 与 4 P3 全部核实关闭，无生产代码改动，文档与日志数值一致，`milestone-m7` 未移动、未打 RC、第 15 项保持未关闭。
- 合并与主线复跑：已以 `--no-ff` 合并 `main`（`d2aa2e3`）；`main` 上 `corepack pnpm verify` 与全量 `corepack pnpm perf` 8 项通过（回放导入 997ms、p95 17.1ms、161ms 交互、2,002 行）。`milestone-m7` 保持原位，不创建 `v1.0.0-rc.1`。
