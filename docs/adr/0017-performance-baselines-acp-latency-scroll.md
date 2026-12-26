# ADR-0017：M7 性能补测基准——ACP 更新上屏延迟与 10k 事件会话滚动

- 状态：已接受（2026-12-26，M7 后补验；不改变带缺口里程碑结论）
- 相关：方案书 §7.2、批准计划 §5、ADR-0006（mock 口径）、ADR-0013（M6 性能差距）、`tests/e2e/specs/perf-latency-scroll.spec.ts`、`docs/plan/m7-acceptance-matrix.md`、`docs/release/release-checklist.md`

## 背景

M6/M7 验收矩阵 §2 将「ACP 更新 → 界面 ≤100ms + 1 frame」与「10k 事件滚动 ≥55fps」记录为**无基准 / 未验证**，发布检查表第 15 项因此保持未关闭。两项指标不依赖外部证书或真实账号，可用现有 mock ACP Agent 与隔离数据目录在本机自动化补齐基线，但需明确测量边界与数据形态，不能把有限基准写成全场景达标。

本补验仅新增 `@perf` 测试与文档，不改动生产代码；`SessionsPage` 时间线仍未虚拟化。

## 决策

### 1. 新增 `@perf` 用例 `tests/e2e/specs/perf-latency-scroll.spec.ts`

用例位于 `@perf` Playwright 项目（`pnpm perf` 运行，不进入 `pnpm test:e2e` 的 33 项常规回归），用隔离数据目录启动未打包 Electron 应用，窗口内容尺寸 1440×900。每项在隔离目录内启动/清理，不写入用户数据。两项测量开始前均通过共享 `focusMainWindow` 执行主窗口 `show()`/`focus()` 与 `page.bringToFront()`，降低窗口被遮挡或失焦导致 rAF 节流的风险。

### 2. ACP 更新上屏延迟基准

- 创建 `agent_mock` 任务并启动会话，聚焦主窗口后，在渲染页面安装 `MutationObserver`；当 `.tl-bubble--agent` 文本包含 `pong` 时，在下一个 `requestAnimationFrame` 回调记录 `Date.now()` 作为该序号气泡的上屏时刻（每序号只记首次）。
- 顺序发送 8 次 `ping`，每次等待 `turn-footer-*` 数量增加且 `.session-head` 回到「空闲」。mock ACP Agent 的 `ping` 回合只产生一个 `agent_message_chunk`（文本 `pong`）与回合结束，不触发权限确认。
- 结束后经既有 `window.api.sessions.list()` / `window.api.sessions.get()` 读取持久化事件，按顺序筛选 `message.delta` 且 `payload.role === 'agent'`、`payload.delta === 'pong'` 的事件；延迟 = 上屏标记时间 − 事件 `createdAt`。
- 断言 8 个样本均非负，且中位数与最大值均 ≤ `100ms + 1000/60ms`（目标 100ms 加 1 个 60Hz 渲染帧预算，约 116.67ms）。日志输出 `metric: "acp-update-to-screen"`、`frameBudgetMs: 16.67`、样本与统计值。

测量边界：`createdAt` 由主进程 `appendSessionEvents` 在写入事件时生成（`session-events.ts`，事务内、插入前）；此时 ACP 传输、SDK 解析与 `AcpEventMapper` 映射均已完成，因此计时**包含**事件落库、主进程 IPC 发送、渲染端事件映射与 React DOM 更新，直到首个 rAF 回调；**不包含** mock Agent 发送、主进程 ACP 客户端接收/解析、`AcpEventMapper` 映射及之前的耗时，也不包含浏览器合成器实际 present/像素上屏。仅覆盖简单单块 `ping`/`pong` 回合，不代表流式长文本、工具卡或批量写入路径。

### 3. 10,000 条事件会话滚动基准

- 先启动并关闭一次应用以初始化隔离 `cotast.db`，再用 Node 内置 `node:sqlite` 的 `DatabaseSync` 打开该库，在一个 `BEGIN IMMEDIATE` 事务中写入会话 `perf_scroll_session_10k` 及 10,000 条 `message.completed` 用户消息事件（payload `role: 'user'`、文本 `性能滚动消息 N`，时间戳间隔 10ms）。
- 重新启动应用，进入「会话」页，搜索并打开该会话，等待 `.timeline .tl-row` 数量达到 10,000；聚焦主窗口后，在页面内将 `.timeline` 的 `scrollTop` 每帧增加 60px，持续 2.5s，用 `requestAnimationFrame` 时间戳统计帧数、FPS、p95/最大帧时长与 >25ms 长帧数，并记录 `scrollCoverage`。
- 断言 `scrollHeight > clientHeight`、`finalScrollTop > 7000`、FPS ≥55，并输出 `metric: "session-10k-scroll"` 及测量数据。

测量边界：该数据为 10,000 条轻量用户文本气泡（`.tl-row`），不包含 Agent Markdown、工具卡、权限卡、图片或混合事件。2.5s 程序化滚动约 9,060px，仅占 863,960px 滚动高度的约 1.05%，未滚动完整时间线；FPS 仅反映主线程 rAF 节拍，程序化 `scrollTop` 可能由合成器处理，不能证明实际像素 present 或零掉帧。测量的是已加载完成后的滚动，不是首屏挂载/水合耗时，也不是真实滚轮/触控板输入或内存占用。时间线当前仍一次性渲染全部行，未做虚拟化；若后续引入重型事件，需补充对应形态基准。

### 4. 验证结果（2026-12-26，审查修复后分支最终复跑）

分支 `feat/m7-perf-baselines`（提交 `ec9c7ae`、`9628566`、`93db33d` 及文档提交）：

- `corepack pnpm verify`：通过（typecheck/lint；contrast 79 enforced pairs / 4 waived / 0 failure；vitest 81 文件 648 项；契约 2 文件 8 项；递归构建）。
- 全量 `corepack pnpm perf`：**7 项通过**（后端 2 文件 4 项 + 桌面 3 项）。
  - 新增 ACP 延迟：中位数 **8.5ms**、最大 **21ms**、最小 5ms，样本 `[9, 9, 7, 21, 5, 8, 9, 6]`，帧预算 16.67ms（总上限约 116.67ms，通过）。
  - 新增 10k 滚动：10,000 行，151 帧 / 2516.2ms，**60.01fps**，p95 16.9ms、最大 21.1ms、>25ms 长帧 0，`finalScrollTop` 9060，`scrollHeight` 863960，`clientHeight` 244，`scrollCoverage` 0.0105（目标 ≥55fps，通过）。
  - 既有桌面项复跑：冷启动 1707ms（≤3.0s）、热启动 1387ms（≤1.5s；harness 到可交互 2238/2015ms）、待办窗启动首次显示 32ms（页面加载 480ms）、空闲未创建中位数 **529ms**（样本 515/552/529/501/533；目标 ≤500ms 仍未达标，低于评审差距上限 800ms）、缓存切换 0.97ms（≤150ms）；空闲 privateBytes 209.4MB（辅助口径），严格 workingSetSize 作用域 682.81MB / 全进程 1548.11MB（全进程 privateBytes 406.85MB；仍超 350MB），空闲 acp-host 0。
  - 既有后端项复跑：单批 10 事件中位数 2.48ms（≤10ms）；2,000 条回放 ingest 267.27ms、重建 60.36ms、原子提交 297.65ms；100k 用量 30 天聚合中位数 252.5ms（样本 200.1–291.4ms，≤300ms）。
- 日志（未入库）：`.tmp/perf-fix-run1.log`、`.tmp/verify-perf-baselines-fix.log`。
- 合并 `main`（`a8669fb`）后主线复跑：`corepack pnpm verify` 通过；全量 `corepack pnpm perf` 首次运行新增 2 项通过（ACP 中位数 14.5ms/最大 20ms、滚动 60.07fps），但既有桌面启动项因热启动 1519.9ms > 1500ms 失败（超出 19.9ms；同次冷启动 2125ms、严格 workingSetSize 685.47/1551.11MB 等其余差距仍在）；单独重跑 `perf.spec.ts` 通过（热启动 1099ms、空闲创建 528ms、严格 workingSetSize 683.3/1548.78MB），随后全量 `perf` 重跑 **7 项通过**：ACP 延迟中位数 11.5ms、最大 19ms、最小 5ms（样本 `[9, 8, 19, 14, 17, 19, 8, 5]`）；10k 滚动 151 帧/2515.8ms、60.02fps、p95 16.8ms、最大 17.6ms、长帧 0、`finalScrollTop` 9060、`scrollCoverage` 0.0105；后端单批 1.65ms、回放 ingest 243.24ms/rebuild 61.01ms/commit 277.26ms、100k 聚合中位数 232.5ms（205.4–266.2ms）；桌面冷启动 2119ms、热启动 1063ms（harness 可达交互 2943/1629ms）、待办窗启动首次显示 37ms（页面加载 609ms）、空闲创建中位数 520ms（552/546/487/520/515ms；仍 >500ms）、缓存切换 1.32ms；空闲 privateBytes 204.05MB、严格 workingSetSize 678.43MB / 全进程 1547.61MB（全进程 privateBytes 393.05MB；仍超 350MB）、空闲 acp-host 0。日志（未入库）：`.tmp/verify-perf-baselines-main.log`、`.tmp/perf-baselines-main.log`、`.tmp/perf-desktop-main-rerun.log`、`.tmp/perf-baselines-main-rerun.log`。首次热启动超阈值为本机近阈波动（分支 1387ms、既有记录 1065ms 等），未修改阈值或测试条件，如实记录。

## 后果

- 验收矩阵 §2 的「ACP 更新 → 界面」与「10k 事件滚动」从**未验证**更新为**通过（本机 Windows 11 自动化范围，限制如上）**；发布检查表第 15 项仍为**未关闭**，因为待办窗空闲创建 529ms > 500ms、严格 RSS 内存 682.81MB/1548.11MB > 350MB、2,000 条回放导入 UI 不阻塞无 E2E 计时等差距仍在，且本基准仅覆盖轻量 mock 回合与用户消息形态。
- 未发现需要改动生产代码的回归；`.timeline` 未虚拟化。若后续基准扩展到混合/重型事件而低于 55fps，再评估虚拟化或增量渲染优化。
- 外部阻塞与 RC 结论不变：§8.4 #3 真实 2 个 ACP Agent、§8.4 #11 签名/公证/macOS 13+/真实 staging 与升级安装、真实三源账号、Beta 崩溃自由会话率 ≥99.5% 仍未验证。`milestone-m7` 保持原位，不创建 `v1.0.0-rc.1`。

## 限制与未验证

- 仅在当前 Windows 11 开发机（未固定参考硬件型号）运行；不同运行存在波动（如 ACP 中位数 8.5ms、最大 21ms；滚动 p95 16.9ms、最大 21.1ms；待办窗空闲创建历史 569ms/529ms）。
- ACP 基准仅 8 个简单 `ping`/`pong` 回合：不覆盖真实 2 个 ACP Agent 的传输/解析耗时、长流式分片、权限弹窗、工具卡、取消/崩溃恢复或批量写入；起止边界见决策 2。
- 10k 滚动基准仅 10,000 条轻量用户消息事件、只滚动约 1.05% 内容：不覆盖 Agent Markdown/工具卡/权限卡/混合事件、长文本排版、图片、首屏挂载耗时、全量滚动、真实输入设备与内存/CPU；FPS 为主线程 rAF 节拍而非合成器 present 指标；DOM 仍为 10,000 行。
- 不覆盖 2,000 条回放导入时的 UI 不阻塞计时、Beta 崩溃自由会话率、macOS 13+、签名与自动更新。

## 备选

- **预先把 `.timeline` 改为虚拟列表**：暂不做；本基准在轻量用户消息形态下已达 60fps，改动会扩大范围并影响滚动定位、截图与既有 E2E；先记录混合/富内容形态缺口，出现低于 55fps 的基准后再优化。
- **用 mock Agent 发送时间或跨进程 `performance.now()` 计时**：拒绝；跨进程时钟需额外同步且会改动 mock/协议；采用持久化事件 `createdAt` 并明确披露边界，保持测试只读生产路径。
- **新增生产端埋点记录上屏时间**：拒绝；会引入运行时开销与额外 IPC 面，且无必要；E2E 用现有 `window.api` 与 DOM/rAF 观察即可。
- **用 jsdom/单测模拟 10k 行滚动**：拒绝；无法反映 Electron 渲染进程布局、合成与 rAF 真实帧间隔。

## 审查与关闭

- 初审（软件开发专家团 · 代码审查员，2026-12-26，基于静态检查与日志核对，未复跑测试）：**同意合并**，无 P0/P1。P2：① `FRAME_BUDGET_MS` 33ms 约等于 60Hz 下 2 帧，117–133ms 会被误判满足「100ms + 1 frame」；② ACP 用例未像滚动用例一样显示/聚焦主窗口，失焦或被遮挡时 rAF 节流可能使标记延迟/超时。P3：① ADR 中「不含…映射之前耗时」措辞易误解为包含映射耗时；② 应引用最终验证日志；③ 滚动 FPS 仅为主线程 rAF 节拍，程序化 `scrollTop` 可能由合成器处理，不能证明实际 present/掉帧，且 2.5s 仅滚动约 1% 内容、`finalScrollTop > 2000` 断言偏弱。非阻断建议：60Hz 下 55fps 余量窄可预热、`earlyRows` 仅记录未断言。
- 已修复（提交 `93db33d` 与本轮文档更新）：帧预算改为 `1000/60 ≈ 16.67ms`；新增共享 `focusMainWindow` 并在 ACP 与滚动两项测量前调用；滚动断言收紧为 `finalScrollTop > 7000` 并记录 `scrollCoverage`（实测 0.0105）；修正 ACP 计时边界措辞（明确排除 Agent 传输、SDK 解析、`AcpEventMapper` 映射及之前耗时与合成器 present）、补充滚动 rAF/present 与 1.05% 覆盖边界、更新日志引用；修复后 `verify` 与全量 `perf` 复跑通过（数值见上）。
- 复审（软件开发专家团 · 代码审查员，2026-12-26，基于 `095d6d9..HEAD` 静态审查与日志核对，未复跑测试）：**同意以 `--no-ff` 合并 main**，无 P0/P1/P2/P3；核实初审 2 项 P2（`1000/60` 帧预算与断言上限约 116.67ms；共享 `focusMainWindow` 在两项测量前调用）与 3 项 P3（计时边界明确排除 Agent 传输/SDK 解析/`AcpEventMapper` 映射及之前耗时与合成器 present；4 份文档日志引用与实际值一致；滚动记录 `scrollCoverage` 且断言 `finalScrollTop > 7000`）全部关闭；文档无过度声明，RC 结论仍为不可发布，`milestone-m7` 未移动，工作树仅 5 个既有用户图标改动。非阻断建议：合并后更新“待复审/待补录”措辞（本次已更新）。
- 已合并 `main`（`a8669fb`，`--no-ff`）；主线 `verify` 与全量 `perf` 重跑结果见上。`milestone-m7` 保持原位，未创建 `v1.0.0-rc.1`。
