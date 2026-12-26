# CoTast 发布检查表（M7 / RC 门槛）

- 评估日期：2026-12-26
- 版本/分支：0.0.1，`main`（M7 后补验之三已合并 `a8669fb`，性能基准补测，ADR-0017；M7 后补验之四在分支 `feat/m7-replay-import-perf` 初审修复后复跑通过、待复审合并，ADR-0018；`milestone-m7` tag 保持原位未移动）
- 依据：方案书 §8.4 / §7.2、批准计划 M7 门禁、`docs/plan/m7-acceptance-matrix.md`、ADR-0015、ADR-0016、ADR-0017、ADR-0018
- **总体结论：未通过，不可发布；不打 `v1.0.0-rc.1`。** 允许按计划打「带缺口里程碑」tag `milestone-m7`（已打并保持不动）；M7 后补验（ADR-0015）关闭「打包应用内 bridge→主进程 RPC 回环」缺口，M7 后补验之二（ADR-0016）关闭「核心页面键盘可达缺自动化证据」缺口（含独立待办窗 token 修复），M7 后补验之三（ADR-0017，已合并 main `a8669fb` 并完成主线复跑）补齐 ACP 更新上屏延迟与 10k 事件滚动基准，M7 后补验之四（ADR-0018，分支初审修复后待复审合并）补齐 2,000 条回放导入端到端时长与导入期间 UI 可交互（均为本机自动化范围）；仍余真实 Agent/账号/签名/公证/macOS/staging/升级安装/待办窗空闲创建/严格内存/崩溃率缺口，下一步由用户决定补齐外部输入或明确接受缺口。

## 1. 发布门槛核对

| # | 检查项 | 证据 | 结果 |
|---|---|---|---|
| 1 | §8.4 #1 引导与免配置任务管理 | `tests/e2e/specs/m7-onboarding.spec.ts`、`m3-capture.spec.ts` | 通过（本机/mock；真实安装包见 #11） |
| 2 | §8.4 #2 手动/一句话/LLM/降级与三处一致 | `m7-acceptance-matrix.spec.ts`、`m3-capture.spec.ts`、`m3-widget.spec.ts` | 通过（本机/mock LLM） |
| 3 | §8.4 #3 至少 2 个真实 ACP Agent 全链路 | mock `collaboration.spec.ts`、`m7-acceptance-matrix.spec.ts`、`m5-sessions-usage.spec.ts`、单测 | **未通过**：仅有 mock ACP Agent 与单测，2 个真实 Agent 未联调 |
| 4 | §8.4 #4 权限四档、工作区外与符号链接、会话级授权 | `path-guard`/`policy-redact`/`session-manager`/`collaboration` 测试 | 通过（本机/mock） |
| 5 | §8.4 #5 主动建任务默认关闭、按设备开启、审计撤销、工作区隔离 | `collaboration.spec.ts`、`proactive.test.ts`、`collaboration-security.test.ts`、`mcp-bridge.test.ts` | 通过（本机/mock） |
| 6 | §8.4 #6 三内置源（mock）同步/去重/映射/转任务/错误 | `m4-sources.spec.ts`、三插件单测、inbox/sources 单测、plugins 冒烟 17/17 | 通过（mock 服务，符合条款）；真实账号兼容性未验证 |
| 7 | §8.4 #7 厂商会话同步默认不导入/显式多选/幂等/续聊/能力降级/副本隔离 | `m5-sessions-usage.spec.ts`、`session-sync-service.test.ts`、`session-import-projection.test.ts` | 通过（本机/mock） |
| 8 | §8.4 #8 用量采集/未上报/覆盖率/分币种/筛选 CSV/清空隔离 | `m5-sessions-usage.spec.ts`、`usage-service.test.ts`、`session-usage-security.test.ts` | 通过（本机/mock） |
| 9 | §8.4 #9 透明待办窗全部交互与多显示器位置恢复 | `m3-widget.spec.ts`、`prototype.spec.ts`、`widget-geometry.test.ts`、widget 冒烟 16/16 | 通过（本机 Win11；真实多屏/macOS 未验证） |
| 10 | §8.4 #10 设置页仅外观、主题/配色/重启/双窗一致 | `appearance.spec.ts`、`m7-onboarding.spec.ts`、对比度脚本、视觉基线 11 项 | 通过（本机 Win11） |
| 11 | §8.4 #11 已签名安装包、可自动更新 staging、无 Node/CSP/IPC/凭据/脱敏/净化/统计不暴露 MCP | 安全测试 12 文件 80 项通过；未签名 NSIS + 本地回环 feed 发布冒烟 17/17（重新打包 `v0.0.1-r8`/`v0.0.2-r7`，含打包应用内 bridge→主进程 RPC 回环与无效 token 401，ADR-0015） | **未通过**：Authenticode、Apple 签名/公证/macOS 13+、staging 自动更新与升级安装/卸载未验证 |
| 12 | §8.4 #11 渲染进程无 Node、CSP、IPC 来源校验、凭据加密、日志脱敏、导入净化、统计不暴露 MCP | 安全套件 + `appearance.spec.ts` 隔离断言 | 通过（自动测试范围内） |
| 13 | 无 P0/P1 安全问题 | 安全 80 项 + M7 新增面审计（主窗口通道限定、widget 拒绝、无 shell 命令解析、限长、zod 校验）+ 补验审计（bridge 冒烟钩子仅打包态 CLI 绝对路径、用户目录隔离、瞬态令牌不落日志/证据） | 通过（无外部渗透测试） |
| 14 | 核心页面键盘可达且自动对比度通过 | `corepack pnpm check:contrast` 通过（79 enforced pairs / 4 waived / 0 failure）；`tests/e2e/specs/keyboard-a11y.spec.ts` 4 项通过（ADR-0016：引导向导键盘完成、跳过链接/主导航/六页主内容区完整 Tab 遍历且焦点可见、设置页与任务分段键盘操作、任务弹窗与待办窗预览焦点陷阱与 Escape 归还、待办窗菜单/添加/完成/撤销，含 Tab 遍历每步轮廓断言）；`ModalContent` 修复 13 处外部状态弹窗焦点丢失；`widget.tsx` 导入 `@cotast/ui/tokens.css` 修复独立待办窗缺少设计 token 导致焦点轮廓/主题变量未解析 | **通过（本机 Windows 11 自动化范围）**：初始状态逐页 Tab 遍历与关键弹窗/待办窗流程；仅任务新建与待办窗预览强断言焦点归还，其余 11 处未逐一断言（`analyze-dialog`、`add-agent-dialog` 无既有 E2E 覆盖，其余 9 处有既有打开/关闭引用）；未做屏幕阅读器/局部对比度人工审计与 macOS 验证 |
| 15 | §7.2 性能全部达标或有经评审的差距说明 | 见下方性能核对与 `m7-acceptance-matrix.md` §2；新增 ACP 上屏延迟与 10k 滚动基准（ADR-0017）及 2,000 条回放导入端到端/UI 可交互基准（ADR-0018，分支初审修复后复跑） | **未关闭**：ACP 延迟（分支中位数 9ms/最大 17ms；main 复跑 11.5ms/19ms）、10k 滚动（分支 60.02fps；main 复跑 60.02fps）与 2,000 条回放导入（分支 1,027ms、p95 21.5ms、最大 50.2ms（仅记录）、p95 断言 ≤33.33ms；范围与边界见 ADR-0017/0018）本机轻量场景基准通过；待办窗空闲创建 529ms（main 复跑 520ms、分支复跑 522ms）> 500ms、严格 RSS 682.81/1548.11MB（main 复跑 678.43/1547.61MB、分支复跑 682.48/1550.21MB）> 350MB 差距保留 |
| 16 | Beta 崩溃自由会话 ≥99.5% | 无遥测/样本 | **未验证** |
| 17 | 用户/安装/隐私/SDK 文档 | `docs/user-guide.md`、`docs/install.md`、`docs/privacy.md`、`docs/sdk.md`、`docs/release/signing-runbook.md` | 已提供 |
| 18 | 证据归档与 mock/真实口径 | `docs/plan/m7-acceptance-matrix.md`、`docs/plan/status.md`、`docs/evidence/m0/` | 已记录（区分 mock/真实、Win/macOS 未验证） |
| 19 | 仓库无证书/私钥/密码/`.env` 凭据 | `.gitignore` 忽略证书/密钥/`.env`；提交前检查 | 通过（提交内容不含证书/私钥/凭据/`.env`） |
| 20 | 发布检查表签署 | 本表 | **未签署通过**（缺口未关闭） |

## 2. §7.2 性能核对（分支最终复跑 2026-12-26 `corepack pnpm perf`：ADR-0017 审查修复后既有 7 项 + ADR-0018 回放导入 1 项，ADR-0018 初审修复 `4a7e99a` 后 8 项全通过；main 合并后复跑记录见下方）

- 达标（本机复跑）：冷启动 1736ms（≤3.0s）、热启动 1037ms（≤1.5s）、待办窗启动首次显示 32ms（页面加载 507ms）、缓存切换中位数 1.25ms（≤150ms）、单批写 10 事件 2.01ms（≤10ms）、2,000 条回放 DB 事务 292.77ms（ingest 277.37ms / 投影重建 68.73ms）、100k 用量 30 天聚合中位数 229.3ms（样本 186.6–261.4ms；历史曾单次 335ms，波动披露）。
- 补测通过（本机自动化范围，ADR-0017 与矩阵 §2）：ACP 更新 → 界面中位数 **9ms**、最大 **17ms**（样本 9/8/7/6/17/9/10/9；8 个 `ping`/`pong` 简单回合，帧预算 16.67ms ≈ `1000/60`；计时自主进程写入事件 `createdAt` 至文本出现后的首个 rAF，不含 Agent 传输、SDK 解析、`AcpEventMapper` 映射及之前耗时与合成器 present）；10k 事件滚动 **60.02fps**（10,000 条轻量用户消息，151 帧/2516.0ms，p95 16.8ms、最大 17ms、长帧 0，`finalScrollTop` 9060 / 滚动高度 863960、`scrollCoverage` 1.05%，目标 ≥55fps；FPS 仅主线程 rAF 节拍，不证明合成器 present/掉帧；未虚拟化，未覆盖富内容/混合事件、首屏挂载与真实输入设备）。
- 补测通过（本机自动化范围，ADR-0018，分支 `feat/m7-replay-import-perf` 初审修复后全量 `corepack pnpm perf` 8 项）：2,000 条回放导入 **1,027ms**（≤5s；`replayedEvents` 2,010、`storedItems` 2,009、`transcriptItems` 2,006、无截断），导入 pending 期间真实切页与打开/关闭新建任务弹窗（交互 159ms ≤2,000ms；`pendingAtStart` 断言为 true，后两次 pending 观察值均为 true 仅记录），rAF 帧间隔 58 帧 p95 **21.5ms**（≤33.33ms 断言）、最大 **50.2ms**（仅记录，无硬上限）、>100ms 长帧 0；导入后打开副本 281ms、时间线 2,002 行；后端同次 2,000 条回放 ingest 277.37ms、rebuild 68.73ms、commit 292.77ms。边界（RPC 直接触发、单块文本消息形态、rAF 为代理、自定义交互阈值、2k 渲染与打开耗时未计入 5s）见 ADR-0018。
- 主线复跑（`main` 合并 `a8669fb`）：`corepack pnpm verify` 通过；全量 `corepack pnpm perf` 首次运行新增 2 项通过（ACP 中位数 14.5ms/最大 20ms、滚动 60.07fps），但既有桌面启动项热启动 1519.9ms > 1500ms 失败（超出 19.9ms）；单独重跑 `perf.spec.ts` 通过（热启动 1099ms、空闲创建 528ms、严格 workingSetSize 683.3/1548.78MB），随后全量 `perf` 重跑 **7 项通过**：ACP 中位数 11.5ms/最大 19ms（样本 9/8/19/14/17/19/8/5；帧预算 16.67ms）、滚动 60.02fps（151 帧/2515.8ms，p95 16.8ms、最大 17.6ms、长帧 0、finalScrollTop 9060、scrollCoverage 1.05%）；后端单批 1.65ms、回放 ingest 243.24ms/rebuild 61.01ms/commit 277.26ms、100k 聚合中位数 232.5ms（205.4–266.2ms）；桌面冷启动 2119ms、热启动 1063ms、待办窗启动 37ms（页面加载 609ms）、空闲创建中位数 520ms（552/546/487/520/515ms）、缓存切换 1.32ms、privateBytes 204.05MB、严格 workingSetSize 678.43MB / 全进程 1547.61MB（全进程 privateBytes 393.05MB）、空闲 acp-host 0。日志（未入库）：`.tmp/verify-perf-baselines-main.log`、`.tmp/perf-baselines-main.log`、`.tmp/perf-desktop-main-rerun.log`、`.tmp/perf-baselines-main-rerun.log`。
- **未关闭差距**：待办窗空闲未创建中位数 529ms（分支样本 515/552/529/501/533ms；main 复跑 520ms；ADR-0018 分支复跑 522ms，样本 493/528/506/541/522ms；目标 ≤500ms，测试上限 800ms）；空闲内存严格 workingSetSize 作用域 682.81MB / 全进程 1548.11MB 超 350MB（main 复跑 678.43/1547.61MB；privateBytes 作用域 209.4MB、全进程 406.85MB 仅辅助口径，不等于 RSS；ADR-0018 分支复跑 682.48/1550.21MB）。2,000 条回放导入 UI 可交互已由 ADR-0018 分支补测通过（限制见 ADR-0018），不再列为未关闭差距。
- 未验证：Beta 崩溃自由会话率 ≥99.5%。

## 3. 签字

| 角色 | 结论 | 备注 |
|---|---|---|
| 项目经理（本表维护） | 记录为「带缺口里程碑，不通过发布」 | 需用户提供真实 Agent/账号/签名证书/macOS 等外部输入，或明确接受缺口 |
| 测试工程师复跑 | 键盘无障碍补验（ADR-0016）：`verify`（typecheck/lint、contrast 79/4/0、vitest 81 文件 648 项、契约 2 文件 8 项、递归构建）、安全 12 文件 80 项、视觉 11/11、全量 E2E 33/33（含新 `keyboard-a11y.spec.ts` 4 项，3.8m；修复独立待办窗 token 与测试加固后复跑）、定向复跑 4/4（13.1s）通过；此前 M7 全量门禁 DB/视觉 11/11/E2E 29/29/性能与 M7 后补验安全 80/冒烟 6/6（release 17/17，重新打包 r8/r7）结果见 `docs/plan/status.md`；合并 main 后主线复跑 `verify`/安全 12 文件 80/视觉 11/全量 E2E 33/33（3.9m）通过；该次补验未重跑 DB/性能/冒烟（改动仅渲染层 `ModalContent`、`widget.tsx` token 导入、E2E 用例与文档，未重新打包验证） | 未有真实环境输入；性能未关闭差距保留；键盘自动化范围限制见第 14 项 |
| 测试工程师复跑（性能基准补测，ADR-0017） | 分支 `feat/m7-perf-baselines`（初审修复后）：`corepack pnpm verify` 通过（typecheck/lint、contrast 79/4/0、vitest 81 文件 648 项、契约 2 文件 8 项、递归构建）；全量 `corepack pnpm perf` 7 项通过（后端 4 + 桌面 3；ACP 中位数 8.5ms/最大 21ms，滚动 60.01fps/p95 16.9ms/最大 21.1ms/长帧 0/finalScrollTop 9060/scrollCoverage 1.05%；既有桌面项待办窗空闲创建 529ms、严格 workingSetSize 682.81/1548.11MB 等差距保留）；日志 `.tmp/perf-fix-run1.log`、`.tmp/verify-perf-baselines-fix.log`（未入库）。合并 `main`（`a8669fb`）后：`corepack pnpm verify` 通过；全量 `corepack pnpm perf` 首次运行因既有项热启动 1519.9ms > 1500ms 失败（新增 2 项通过），单独重跑 `perf.spec.ts` 通过（热启动 1099ms）后全量重跑 7 项通过（ACP 中位数 11.5ms/最大 19ms、滚动 60.02fps、空闲创建 520ms、严格 workingSetSize 678.43/1547.61MB）；日志 `.tmp/verify-perf-baselines-main.log`、`.tmp/perf-baselines-main.log`、`.tmp/perf-desktop-main-rerun.log`、`.tmp/perf-baselines-main-rerun.log`（未入库）；未重跑安全/DB/视觉/全量 E2E/冒烟（新增用例仅 `@perf` 运行，无生产代码改动，未重新打包） | 仅本机轻量场景基准；ACP 同步测量边界（不含传输/解析/映射与合成器 present）与 10k 消息/1.05% 滚动覆盖/rAF 局限见 ADR-0017；首次主线热启动超阈值为近阈波动（未改阈值），其余性能差距与真实环境输入仍缺 |
| 测试工程师复跑（回放导入性能补测，ADR-0018） | 分支 `feat/m7-replay-import-perf`（初审修复 `4a7e99a` 后）：mock ACP Agent 5 文件 49 项；`corepack pnpm verify` 通过（typecheck/lint、contrast 79/4/0、vitest 81 文件 652 项、契约 2 文件 8 项、递归构建）；全量 `corepack pnpm perf` 8 项通过（新增回放导入 1,027ms、p95 21.5ms、最大 50.2ms（仅记录）、>100ms 长帧 0、`pendingAtStart` true、后两次 pending 观察 true、交互 159ms、时间线 2,002 行；既有项见第 2 节）；日志 `.tmp/perf-replay-import-full-branch-fix.log`、`.tmp/verify-m7-replay-import-final.log`、`.tmp/mock-acp-replay-import-test-fix.log`（未入库）；待复审合并 | 仅本机自动化范围；边界（RPC 直接触发、单块文本消息形态、rAF 代理、自定义交互阈值、最大帧/后两次 pending 仅记录）见 ADR-0018；未重跑安全/DB/视觉/全量 E2E/冒烟（仅 mock 测试夹具、`@perf` 用例与文档改动） |
| 代码审查员 | M7 审查无 P0/P1，P2 5 项关闭（ADR-0014「审查与关闭」） | 不替代发布签署 |
| 代码审查员（M7 后补验） | 无 P0/P1/P2 阻断；P3 5 项全部关闭（ADR-0015「审查与关闭」） | 仅覆盖打包回环冒烟补验；不替代发布签署 |
| 代码审查员（键盘无障碍补验） | 初审同意合并，无 P0/P1；P2 文案过度声明与 P3（状态过早关闭、预览陷阱断言偏弱、标签回退不可达、固定 Tab 次数脆弱）已在 `d521c57` 与文档修复中处理。复审（审查 `9a9aceb..b1cb3fb`）同意合并，无 P0/P1/P2/P3，初审问题全部核实关闭；非阻断建议：祖先轮廓检查后续限定 `:focus-within`；已合并 main（`d2327f6`）并完成主线复跑（ADR-0016「审查与关闭」） | 仅覆盖键盘无障碍自动化与弹窗焦点/token 修复；不替代发布签署 |
| 代码审查员（性能基准补测，ADR-0017） | 初审（软件开发专家团 · 代码审查员，基于静态检查与日志核对）同意合并，无 P0/P1；P2 2 项（33ms 帧预算约等于 2 帧、ACP 测量缺窗口显示/聚焦）与 P3 3 项（边界措辞、日志引用、滚动 rAF 边界与弱断言）已在 `93db33d` 与文档修复。复审（审查 `095d6d9..HEAD` 与日志核对）同意以 `--no-ff` 合并，无 P0/P1/P2/P3，初审问题全部核实关闭；已合并 main（`a8669fb`）并完成主线 `verify`/全量 `perf` 重跑（ADR-0017「审查与关闭」） | 仅覆盖性能基准补测；不替代发布签署 |
| 代码审查员（回放导入性能补测，ADR-0018） | 初审（软件开发专家团 · 代码审查员，审查 `e24d609..3cee086`）无 P0/P1，同意 `--no-ff` 合并；P2 1 项（后两次 pending 断言时序竞争）与 P3 4 项（矩阵表头/日志引用、E2E/mock 测试环境变量隔离、缺少非法值负向测试、最大帧硬阈值脆弱）已在 `4a7e99a` 与文档修复；修复后 mock 49 项/`verify` 652 项/全量 `perf` 8 项通过；待复审 `e24d609..HEAD`（ADR-0018「审查与关闭」） | 仅覆盖回放导入性能基准与 mock 夹具；不替代发布签署 |

> 只有第 3、11、15、16 项缺口关闭或用户明确书面接受并更新本表、所有复选框通过后，才可创建 `v1.0.0-rc.1` tag。当前禁止打 RC。
