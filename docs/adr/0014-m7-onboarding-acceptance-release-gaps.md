# ADR-0014：M7 首次引导、8.4 验收矩阵与 RC 缺口决策

- 状态：已接受（2026-12-26，M7；带缺口里程碑，不可发布）
- 相关：方案书 §4.6.6 / §8.4 / §7.2、批准计划 M7、ADR-0003、ADR-0004、ADR-0006、ADR-0013、`docs/plan/m7-acceptance-matrix.md`、`docs/release/release-checklist.md`

## 背景

M7 需要交付首次引导、§8.4 验收矩阵 E2E、最终安全/性能、用户/安装/隐私/SDK 文档与 RC 判定。按既定「Mock 先行，真实联调后补」口径，外部真实输入（2 个真实 ACP Agent、真实三源账号、Windows 签名证书、Apple Developer ID + 公证、macOS 13+、真实 staging、Beta 遥测）仍未提供。本 ADR 固化 M7 的实现选择、验证结果与不打 RC 的决策。

## 决策

### 1. 首次引导与免配置可用

- 新增严格 schema `onboarding.state`（`completed`、`widgetEnabled`、`completedAt`，`.strict()`），保存在设置表；默认 `{ completed: false, widgetEnabled: true, completedAt: null }`；重复完成保留首次 `completedAt`；持久化失败不修改内存状态；读取返回副本。
- 渲染进程引导为 5 步、不可误关（Escape/点外不关闭）：外观（复用 `useTheme` 即时生效）→ 模型状态（只读展示环境变量是否配置，不持久化密钥，明确可跳过）→ 智能体（列表/探测/添加自定义命令，可跳过）→ 待办窗开关 → 一句话创建第一个任务或稍后创建。键盘 radiogroup、aria-live、reduced-motion、焦点样式沿用现有设计。
- `onboarding:get` / `onboarding:complete` 仅主窗口通道（widget 拒绝）；完成时 `applyWidgetPreference(widgetEnabled)` 启动/显示或隐藏待办窗。主进程启动仅在 `completed && widgetEnabled` 时创建待办窗；否则托盘「显示待办窗」按需懒启动。
- `startWidgetRuntime` 改为幂等（`widgetRuntime` + `widgetRuntimePromise` 单飞），避免启动与托盘/引导完成并发创建重复 runtime；修复了 E2E 重启时 helper 与主进程启动竞态。
- E2E helper 默认自动完成引导并启用待办窗以保持既有用例语义；引导专项用例显式继续首次引导流程。

### 2. 自定义智能体安全创建

- 新增 IPC `agents:create`（仅主窗口）与输入 schema：名称 1–64 字符去空白；命令 1–2048 字符且禁止 NUL/CR/LF。
- 主进程 `parseAgentCommandLine` 自行按空白/单双引号/双引号内反斜杠转义切分，**不调用系统 shell**；拒绝未闭合引号、空命令、单命令 >1024 或单 token >2048、token 数 >64。分号等按普通参数保留（无 shell 解释）。
- 创建复用 `createAgentRecord`（工作区作用域）并限制每工作区最多 50 个；创建后广播 `agents`；widget 拒绝该通道。安全测试覆盖命令解析/拒绝/输入校验与通道白名单。

### 3. §8.4 验收矩阵

- 新增 `docs/plan/m7-acceptance-matrix.md` 逐条映射 §8.4 #1–#11 与非功能项到命令、用例与证据，明确「通过（本机/mock）/部分/未验证」及缺口。
- 新增 `tests/e2e/specs/m7-acceptance-matrix.spec.ts`：
  - `§8.4 #2`：手动创建任务在总览计数、桌面待办面板、看板与独立待办窗一致，且 `sourceType: manual`；
  - `§8.4 #3`：mock ACP 会话 `ping`/`pong` 完成后关闭并重启应用，从会话列表重新打开仍保留用户与 Agent 转录。
- 既有 E2E（27 项）已覆盖 M1–M6 主链路；新增后完整 E2E 为 29 项（最终结果见状态账本验证记录）。

### 4. 最终安全与性能

- 安全套件 12 文件 79 项通过：新增 `onboarding.test.ts` 8 项（引导状态/校验/失败不写入/只读副本与命令解析/拒绝/输入校验），`ipc-foundation.test.ts` 更新主窗口通道与 widget 拒绝清单。M7 新增攻击面（引导状态、Agent 创建命令、主窗口通道、widget 拒绝）审查未发现 P0/P1；无外部渗透测试。
- 最终 `corepack pnpm perf` 复跑：达标项（冷启动 1826ms、热启动 1043ms、待办窗缓存切换 1.12ms、单批写 3.15ms、2,000 条回放 DB ingest 308.19ms/rebuild 61.76ms/事务 293.11ms、100k 聚合中位数 257.8ms）；未关闭差距保持如实披露：待办窗空闲创建中位数 569ms（目标 ≤500ms）、严格 workingSetSize 作用域 682.28MB / 全进程 1548.46MB 超 350MB（privateBytes 207.3MB 仅辅助）、回放 UI 不阻塞无计时、ACP 延迟与 10k 滚动无基准、键盘可达性无自动化证据、崩溃自由会话率无遥测。**不宣称 §7.2 全部达标。**

### 5. 文档

- 新增 `docs/user-guide.md`、`docs/install.md`、`docs/privacy.md`、`docs/sdk.md`、`docs/release/release-checklist.md`，并在 `README.md` 提供入口；`docs/release/signing-runbook.md` 与本 ADR 交叉引用。文档明确区分已验/未验，不将 mock 结果表述为真实兼容。
- 插件 SDK 许可证继续按 Apache-2.0 暂定、V1 留 monorepo，最终归属待用户确认（ADR-0003）。

### 6. RC 门槛决策

- 按批准计划与方案书 §8.4：**§8.4 #3（真实 2 个 ACP Agent）与 #11（签名安装包/公证/macOS/staging 自动更新）未通过，不得打 `v1.0.0-rc.1`**；Beta 崩溃自由会话率无样本、§7.2 存在未关闭差距，发布检查表签署状态为「未通过」。
- 完成后仅合并并打 annotated tag `milestone-m7`，性质为「带缺口里程碑，不可发布」，由用户决定补验或明确接受缺口。不得为赶进度缩小范围或宣称已满足发布条件。

## 审查与关闭

- M7 代码/安全/文档审查结论：未发现 P0/P1；P2 共 5 项均已在合入前处理：
  1. `docs/privacy.md` 移除「可随时移除自定义智能体配置」的不实表述，改为当前版本无移除界面、删除数据目录时一并清除。
  2. 状态账本 `docs/plan/status.md` 补齐 M6 合并/tag 记录与「M7 验证记录」。
  3. `docs/plan/m7-acceptance-matrix.md` 移除未实际计时的「首启全程 <10s」表述，改为「首启完成时长未单独计时」。
  4. `OnboardingWizard.tsx` 的完成/关闭错误提示移到各步骤共用区域，任一步骤点击关闭或完成失败均可见；编辑第一个任务可清除旧错误。
  5. `OnboardingWizard.tsx` 为相同第一个任务文本保留同一幂等键，完成失败后重试不会重复创建任务；文本变更时使用新键。
- 第 4、5 项属于渲染进程错误/重试分支，未新增故障注入 E2E；回归通过 `m7-onboarding.spec.ts` 与完整门禁复跑（结果记录在 `docs/plan/status.md`）。

## 后果与风险

- 用户可在无真实外部输入的情况下体验完整 mock 主线流程（引导、任务、协作、数据源、会话同步、统计、待办窗、外观）。
- 真实 Agent/数据源兼容性、签名与自动更新、跨平台行为、内存/待办窗创建性能与崩溃率仍是发布阻塞风险；在补验前对外分发存在兼容性与安全合规风险。
- 引导通过只读状态展示模型配置，真实模型配置体验受限；后续如引入密钥管理 UI 需单独安全设计与评审。

## 验证

- `corepack pnpm verify`、`corepack pnpm test:security`、`corepack pnpm test:db`、`corepack pnpm test:e2e`、`corepack pnpm test:visual`、`corepack pnpm perf`、`corepack pnpm m0:smoke` 的最终结果记录在 `docs/plan/status.md`「M7 验证记录」。
- 目标未达成的外部项在验收矩阵与发布检查表中逐条登记，未以 mock 证据替代。
