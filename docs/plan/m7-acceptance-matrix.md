# M7 §8.4 验收矩阵与证据（2026-12-26；M7 后补验更新：ADR-0015 打包回环、ADR-0016 键盘无障碍、ADR-0017 性能基准补测）

- 依据：`docs/项目方案书.md` §8.4 / §7.2、ADR-0006（mock 口径）、ADR-0013（M6 差距）、ADR-0015（打包回环）、ADR-0016（键盘无障碍）、ADR-0017（性能基准补测）。
- 环境：Windows 11（本机桌面会话），Electron 45.8.2，Node 24.16.0，pnpm 12.30.1；未在 macOS / macOS 13+ 运行。
- 结论：**mock 主线功能验收 11 条均有证据；§8.4 #3（真实 2 个 ACP Agent）与 #11（签名安装包 / 公证 / macOS / staging 自动更新）未通过，按计划不得打 `v1.0.0-rc.1`**。本里程碑为「带缺口里程碑」，不构成可发布结论。键盘无障碍自动化已由 ADR-0016 补齐；ACP 上屏延迟与 10k 滚动基准已由 ADR-0017 补齐（均为本机自动化范围，限制见 §2），不改变上述 RC 结论。
- 状态口径：
  - **通过（本机/mock）**：本机自动化测试或已提交冒烟证据覆盖条款全部要点，但外部依赖为 mock 或仅单测/算法验证。
  - **部分**：条款内部分要点通过，存在未覆盖子项或仅单测/算法验证。
  - **未验证**：无运行证据或外部输入缺失。

## 1. 功能验收（§8.4 #1–#11）

| 条款 | 验收要点 | 证据（命令 / 用例 / 文档） | 状态与缺口 |
|---|---|---|---|
| #1 引导 | 全新安装 → ≤5 分钟完成主题选择、创建第一个任务；不配置模型与 Agent 也能使用任务管理 | `corepack pnpm test:e2e`：`m7-onboarding.spec.ts`（全新数据目录启动 5 步引导：外观即时生效、跳过模型与 Agent、待办窗开关、一句话创建任务、重启不重复引导、已配置 Agent 可探测；首启完成时长未单独计时）；`m3-capture.spec.ts`（无模型本地降级建任务）；`tests/security/test/onboarding.test.ts`（状态校验/持久化/只读副本） | **通过（本机/mock）**；真实全新安装包流程归 #11 未验证 |
| #2 任务创建与三处一致 | 手动、一句话 + LLM、无 LLM 降级建任务正常；总览 / 看板 / 待办窗状态一致 | `test:e2e`：`m7-acceptance-matrix.spec.ts`（手动创建 → 总览计数/桌面待办/看板/待办窗四处一致，`sourceType: manual`）；`m3-capture.spec.ts`（无 LLM 本地草稿、本地 mock OpenAI 兼容服务 LLM 草稿、HTTP 500 自动降级，均校验总览/看板/待办面板）；`m3-widget.spec.ts`（待办窗快速添加/勾选/撤销与主窗口实时同步）；`m3-system.spec.ts`（快捷键/新建任务入口）；`prototype.spec.ts`（总览→看板→新建→会话→验收链路） | **通过（本机/mock）**；LLM 仅本地 mock 服务，未联调真实模型服务商 |
| #3 ACP Agent 协作 | 至少 2 个不同真实 Agent：握手/能力/新会话/流式/工具卡/权限/拒绝/取消/重启后转录保留/崩溃恢复；声明时 `session/list|load|resume|close` 与 `usage_update` 可用，未声明 UI 不显示 | E2E：`collaboration.spec.ts`（任务→会话→流式→验收；权限 ask 逐项确认/拒绝；取消→崩溃恢复→续聊；工作区外读写确认）；`m7-acceptance-matrix.spec.ts`（应用重启后 ping/pong 转录保留）；`m5-sessions-usage.spec.ts`（不支持会话同步的 Agent 显示缺失能力与上下文包入口）；单测：`session-manager.test.ts`（握手、四档策略、工具卡 `.tool-card`/`tool_call.upsert`、拒绝、取消/强杀、崩溃恢复、重启后清理遗留会话、能力 profile 降级、`session/list/load/resume/close`、`usage_update`/实验性 `token_usage`、回放不重复计数）；mock Agent 契约与 `acp-smoke` 64/64 | **部分**：仅 mock ACP Agent + 单测；**2 个真实 ACP Agent 未联调（阻塞 RC）**；工具卡以单测与组件渲染覆盖，未单独 E2E 截图断言 |
| #4 权限与路径 | 四档生效；工作区外读写与符号链接逃逸拒绝；「本会话始终允许」仅当前会话 | 单测：`policy-redact.test.ts`（read_only/ask/auto_edit/full_access）；`session-manager.test.ts`（拒绝转拒绝、read_only 自动拒、会话授权不跨会话、工作区外确认、allowedRoots、read_only 拒外部）；安全：`path-guard.test.ts`（词法/符号链接逃逸、终端目录、字节上限）；`session-sync-service.test.ts`（符号链接/junction 工作目录判为工作区外）；E2E：`collaboration.spec.ts`（ask 确认/拒绝、工作区外允许一次读/拒绝写不落盘） | **通过（本机/mock，算法+单测+E2E 组合）**；无真实 Agent 实测 |
| #5 主动建任务 | 默认关闭；未开启 `task_create`/`todo_add` 转草稿或拒绝；每设备手动开启后可自动创建并显示来源/撤销；不可读其他工作区 | E2E：`collaboration.spec.ts`（默认关闭→草稿确认/撤销/忽略；开启后自动创建+审计+撤销）；单测：`proactive.test.ts`（默认草稿、开启自动创建、启动后不可撤销、每日 50 上限、跨工作区拒绝、只列本工作区任务、审计脱敏、限流）；安全：`collaboration-security.test.ts`（token scope 隔离、过期/伪造 scope 拒绝、MCP 仅限当前工作区、每日上限）；`mcp-bridge.test.ts`（拒绝携带 token/workspace 字段，token 仅 header） | **通过（本机/mock）**；真实 Agent MCP 兼容性待补验（见 §6） |
| #6 三内置数据源 | 禅道、飞书多维表格、GitHub Issues（mock）首次/增量同步、去重、手动同步、认证失败恢复提示、转任务保留关联、字段映射可调 | E2E：`m4-sources.spec.ts`（GitHub 本地回环 mock 服务：配置/同步去重/字段映射/转任务保留来源/认证失败脱敏）；插件单测：`packages/plugins/zentao|feishu-bitable|github-issues/test/*.test.ts`（清单契约、分页、增量 since、去重、错误映射、ETag/304、凭据不泄漏）；`inbox-convert.test.ts`（转任务来源关联/幂等/跨工作区项目与 Agent 拒绝/未信任内容标记）；`field-mapping.test.ts`、`sources-service.test.ts`（同步/错误恢复/重试/崩溃遗留 syncing 回收/分页游标续传/单飞）；契约：`plugin-contract.test.ts`；`m0:smoke` plugins 17/17 + worker 3/3 | **通过（mock 服务，符合条款）**；真实三源账号兼容性（禅道/飞书真实 REST 版本、鉴权、字段、多仓库）未验证 |
| #7 厂商会话同步 | 默认不导入；显式多选导入 `session/list`→`session/load` 回放；无后台轮询；可查看检索；刷新幂等；支持 load/resume 续聊；不支持显示缺失能力与上下文包入口、不读本地历史、不做适配器；副本按 Agent 隔离；移除不影响原厂商会话 | E2E：`m5-sessions-usage.spec.ts`（发现默认不勾选、多选导入、幂等刷新/重复提示、续聊、移除副本；不支持 Agent 显示缺失能力与上下文包入口；load 回放续聊与工作区外目录显式授权）；单测：`session-sync-service.test.ts`（发现/能力降级/多选顺序/截断告警/只读外部目录/符号链接越界/超时回滚/取消/单飞锁/移除副本不调用厂商删除/版本化刷新/手工会话 ID/续聊幂等）；`session-import-projection.test.ts`（回放投影原子重建、冲突双保留、跨会话事件冲突回滚）；`session-manager.test.ts`（load/resume 续聊不重复计数、resume 失败回退 load/外部目录显式授权） | **通过（本机/mock）**；真实 Agent 回放时长/上限与真实会话兼容性待补验 |
| #8 使用统计 | 直接 LLM 与 mock ACP `usage_update`/`token_usage`（实验开关）采集；未上报不伪造 0；覆盖率；上报费用与本地估算分离按币种；筛选与 CSV；回放/续聊不重复；清空统计不影响会话/任务/导入副本 | E2E：`m5-sessions-usage.spec.ts`（默认关闭明细：上报快照/费用、Token 显示未上报、CSV 不含正文；开启实验性明细：`token_usage`、单价增删改导入导出、估算费用、清空统计；回放不重复计数见同步续聊用例）；单测：`usage-service.test.ts`（L1–L4、未上报为 null 不按 0、币种与歧义未定价、CSV 公式注入防护、清空仅删除用量保留会话/任务/导入副本、保留期、100k 聚合）；`session-manager.test.ts`（每回合一条、Draft 开关门控、回放/续聊不重复计数）；安全：`session-usage-security.test.ts`（统计与会话工具不暴露给 MCP、上下文包脱敏与未信任标记） | **通过（本机/mock）**；真实 Agent `usage_update` 语义与真实模型账单差异未验证；`raw_json` 依赖 drizzle 写入不变量（ADR-0013） |
| #9 透明待办窗 | 无边框透明、置顶、不透明度 20–100% 实时生效并持久化、点击穿透+全局快捷键恢复、折叠、快速添加、勾选完成、隐私模式、多显示器位置恢复 | E2E：`m3-widget.spec.ts`（快速添加/勾选/撤销/打开详情/同步；双不透明度/隐私/折叠/点击穿透恢复/设置持久化/置顶）；`prototype.spec.ts`（边界空态/隐私/点击穿透）；`m7-onboarding.spec.ts`（关闭待办后不自动创建、重启不创建）；单测：`widget-geometry.test.ts`（alpha 20–100、默认位置、记忆显示器夹取、显示器断开回退、相交重校验）、`widget-window.test.ts`（加载失败清理/受信 frame）、`widget-live.test.ts`（排序/截止标记）；`m0:smoke` widget 16/16 | **通过（本机 Windows 11，多显示器算法单测）**；真实多显示器热插拔/物理快捷键未自动化，macOS 未验证；系统通知不随隐私模式隐藏（M3 已知边界） |
| #10 设置与外观 | 设置页只有外观；浅/深/跟随系统与 5 套配色即时生效、重启保留、主窗口与待办窗一致 | E2E：`appearance.spec.ts`（主题/配色即时切换、`nativeTheme` 同步、广播待办窗、非法值拒绝且不改状态、重启保留、设置页交互写库）；`SettingsPage.tsx` 仅「主题模式/配色/实时预览」三个区块；`m7-onboarding.spec.ts`（引导内外观选择重启保留）；自动化对比度 `pnpm check:contrast`；视觉基线 `test:visual` 11 项（浅/深/琥珀/换色、待办窗预览、统计） | **通过（本机 Windows 11）**；视觉基线仅 Win32 |
| #11 安装、更新与安全 | 安装包已签名并可自动更新（staging）；渲染进程无 Node；CSP/IPC 来源/凭据加密/日志脱敏测试；导入净化与统计页不暴露 MCP | 安全测试 12 文件 80 项：`csp.test.ts`（5）、`ipc-foundation.test.ts`（20：生产/开发 frame、widget 白名单、输出校验、CSP/加固 webPreferences、受信 preload 通道覆盖）、`safe-storage.test.ts`（5：异步 API、Linux fail-closed）、`path-guard.test.ts`（5）、`process-env.test.ts`（2）、`sources-security.test.ts`（8：出网白名单/重定向/DNS/凭据剥离）、`egress.test.ts`（6）、`session-usage-security.test.ts`（5：MCP 不暴露统计/会话、导入净化/未信任标记）、`collaboration-security.test.ts`（7）、`mcp-bridge.test.ts`（4）、`onboarding.test.ts`（8：引导与 Agent 命令解析无 shell）、`smoke-hooks.test.ts`（5：CLI-only 开关、更新 feed 限回环、bridge 开关仅打包态绝对路径）；E2E `appearance.spec.ts`（渲染进程无 Node、`window.api` 冻结、待办窗拒绝受限通道）；`m0:smoke` release 17/17（重新打包 `v0.0.1-r8`/`v0.0.2-r7`：未签名 NSIS、本地回环更新源、Fuses 前 8 字节、打包 SQLite、打包内置 bridge 独立握手、打包应用内 bridge→主进程 RPC 回环 `task_list` 与无效 token 401，ADR-0015）；文档 `docs/release/signing-runbook.md` | **部分 / 未通过关键门槛**：未签名 NSIS + 本地回环更新源 + 打包应用内 bridge→主进程 RPC 回环通过；**Authenticode、Apple Developer ID 签名/公证/stapling、macOS 13+ 构建、`quitAndInstall` 升级安装/卸载、真实 staging 自动更新未验证** |

## 2. 非功能验收

| 项目 | 目标 | 最终实测（2026-12-26 分支审查修复后 `corepack pnpm perf`；main 合并后复跑见 §4） | 判定 |
|---|---|---|---|
| 冷启动 | ≤3.0s | 冷启动 1707ms；harness 到可交互 2238ms（历史 M7 1826ms，M6 1032ms） | 达标（本机波动记录） |
| 热启动 | ≤1.5s | 热启动 1387ms；harness 2015ms（历史 M7 1043ms，M6 1005ms） | 达标 |
| 待办窗首次显示 | ≤500ms | 启动首次显示 32ms（页面加载 480ms）；空闲未创建中位数 529ms，样本 515/552/529/501/533ms（历史 533ms、569ms） | **差距未关闭**：空闲创建超 500ms（测试上限 800ms `WIDGET_CREATE_GAP_CAP_MS`） |
| 待办窗缓存切换 | ≤150ms | 中位数 0.97ms | 达标 |
| ACP 更新 → 界面 | ≤100ms + 1 frame | 中位数 8.5ms、最大 21ms（样本 9/9/7/21/5/8/9/6；帧预算 16.67ms ≈ `1000/60`，目标 100ms + 1 帧，ADR-0017） | **通过（本机/mock，范围受限）**：仅 8 个简单 `ping`/`pong` 回合；计时从主进程写入 `message.delta` 的 `createdAt` 到文本出现后的首个 rAF，不含 Agent 传输、SDK 解析、`AcpEventMapper` 映射及之前耗时与合成器 present，不代表真实 Agent/重型流式 |
| 10k 事件滚动 | ≥55fps | 10,000 行用户消息、151 帧/2516.2ms、60.01fps，p95 16.9ms、最大 21.1ms、无 >25ms 长帧，`scrollCoverage` 1.05%（ADR-0017）；`SessionsPage` 未虚拟化 | **通过（本机自动化范围，形态受限）**：仅 10,000 条轻量 `message.completed` 用户消息、已挂载后的程序化滚动（约 1.05% 内容；FPS 仅主线程 rAF 节拍，不证明合成器 present/掉帧）；未覆盖 Markdown/工具卡/混合事件、首屏挂载耗时与真实输入设备 |
| 空闲内存 | ≤350MB | privateBytes 口径 209.4MB（辅助）；严格 workingSetSize 作用域 682.81MB / 全进程 1548.11MB（全进程 privateBytes 406.85MB；历史 M7 682.28/1548.46MB） | **差距未关闭**：严格 RSS 口径超目标，不宣称达标 |
| 单批写 10 事件 | ≤10ms | 中位数 2.48ms | 达标 |
| 2,000 条回放导入 | ≤5s、原子投影重建 ≤300ms、不阻塞 UI | ingest 267.27ms、rebuild 60.36ms、事务 commit 297.65ms（数据库达标）；UI 交互性无 E2E 计时（主进程同步事务约 0.28s 阻塞 IPC） | **部分**：DB 达标，UI 不阻塞未验证 |
| 100k 用量 30 天聚合 | ≤300ms | 中位数 252.5ms（样本 200.1–291.4ms；历史曾出现单次 335ms，波动披露） | 达标（中位数；单次波动披露） |
| 崩溃自由会话 | Beta ≥99.5% | 无真实遥测/上报，未采集 | 未验证 |
| 无 P0/P1 安全问题 | 无 | 安全套件 12 文件 80 项通过；M7 新增面审计：onboarding 通道仅主窗口、widget 拒绝 onboarding/agentsCreate、Agent 命令解析无 shell 且限长限 token、zod 严格校验、Agent 数量上限 50、IPC senderFrame + 输出校验；M7 后补验 bridge 冒烟钩子仅打包态 CLI 绝对路径、用户目录隔离、瞬态令牌不落日志/证据 | 自动测试与审计范围内无 P0/P1（无外部渗透/真实 Agent 攻击测试） |
| 键盘可达与对比度 | 核心页面键盘可达；自动对比度通过 | `check:contrast` 通过（79 enforced pairs / 4 waived / 0 failure）；`test:e2e` `keyboard-a11y.spec.ts` 4 项（ADR-0016）：① 引导向导 radiogroup 键盘切换与 5 步 Enter 推进、首任务键盘创建；② 跳过链接、主导航、六页（任务/收件箱/智能体/会话/设置/总览）主内容区从入口逐次 Tab 遍历至离开主内容区（每停靠点可见、有名称、计算轮廓非 none 且宽度 > 0）；③ 设置页主题/配色键盘切换与 `dark:amber` 持久化、任务视图分段 `ArrowLeft/Right`、新建任务弹窗自动聚焦与 Escape 归还焦点/可见轮廓、待办窗预览弹窗 Tab 回绕焦点陷阱与 Escape 归还；④ 待办窗菜单 Tab/Arrow/Escape、Tab 遍历至快速添加输入框（每步可见轮廓）、快速添加、空格完成与撤销恢复；`ModalContent` 修复 13 处外部状态弹窗焦点丢失，`widget.tsx` 导入 `@cotast/ui/tokens.css` 修复独立待办窗缺少 token 导致焦点轮廓/主题变量未解析 | **通过（本机 Windows 11 自动化范围）**；仅初始状态逐页 Tab 遍历，13 处弹窗未逐一断言焦点归还（仅任务新建与待办窗预览强断言；其余 11 处中 `analyze-dialog`（InboxPage）与 `add-agent-dialog`（AgentsPage）无既有 E2E 覆盖，其余 9 处有既有打开/关闭引用）；未做屏幕阅读器/无障碍树、焦点语义顺序、局部对比度人工审计与 macOS 验证 |

## 3. 缺口与 RC 决策

- **阻塞 `v1.0.0-rc.1` 的缺口**
  1. §8.4 #3：未提供/未联调 **2 个真实 ACP Agent**（能力矩阵、工具卡、重启/崩溃、`session/list|load|resume|close`、`usage_update` 实测）。
  2. §8.4 #11：**Windows 代码签名证书**、**Apple Developer ID + 公证**、**macOS 13+ 机器**、真实 staging 更新源与升级安装/卸载未验证（打包应用内 bridge→主进程 RPC 回环已由 ADR-0015 补验通过，不阻塞）。
  3. Beta 崩溃自由会话 ≥99.5% 无遥测样本；§7.2 待办窗空闲创建（529ms > 500ms）、严格 RSS 内存（682.81MB/1548.11MB > 350MB）、回放 UI 不阻塞等差距未关闭（核心页面键盘可达性自动化已由 ADR-0016 补齐；ACP 更新上屏与 10k 滚动基准已由 ADR-0017 补齐——均为本机自动化范围，限制见 §2，不再列为未验证缺口）。
  4. 真实三源账号（禅道/飞书/GitHub）兼容性待补验（§8.4 #6 条款允许 mock，但生产可用性需真实账号）。
- **不阻塞但待确认**：`@cotast/plugin-sdk` 许可证与仓库归属（暂按 Apache-2.0、V1 留 monorepo）。
- **决策**：按批准计划 M7 门槛「8.4 #3 真实 2 Agent 与 #11 签名安装包未过不得打 RC」，本阶段**只打带缺口里程碑标签 `milestone-m7`，不打 `v1.0.0-rc.1`**，由用户决定提供外部输入补验或明确接受缺口。发布检查表见 `docs/release/release-checklist.md`。

## 4. 复跑记录

- `corepack pnpm verify`：通过（typecheck/lint；contrast 79 enforced pairs / 0 failure；vitest 81 文件 648 项；契约 2 文件 8 项；递归构建；M7 后补验复跑）。
- `corepack pnpm test:security`：12 文件 80 项通过（2026-12-26；M7 后补验新增 bridge 开关测试 1 项）。
- `corepack pnpm test:db`：通过（Electron SQLite WAL/FTS5/迁移/备份/投影/只读降级无回归）。
- `corepack pnpm test:visual`：11/11 通过（Windows 11 基线）。
- `corepack pnpm test:e2e`：**33/33** 通过（分支 3.8m、合并 main 后 3.9m；含新增 `keyboard-a11y.spec.ts` 4 项；此前 M7 归档 29/29）。
- `corepack pnpm perf`：后端 2 文件 4 项 + 桌面 1 项通过（指标见第 2 节，差距保留；该次采集在审查 P2 修复前，修复仅涉及引导错误/重试分支）。
- `corepack pnpm m0:smoke`：6/6 通过（release 复用 M6 产物 v0.0.1-r7 / v0.0.2-r6，打包产物不含 M7 代码；重写的 `docs/evidence/m0` 已恢复为已提交版本）。
- M7 后补验（ADR-0015，`feat/m7-bridge-loopback`）：重新打包 `v0.0.1-r8` / `v0.0.2-r7` 后 release 冒烟 **17/17**（新增 `packaged-mcp-bridge-rpc-loopback`、`packaged-mcp-bridge-rejects-invalid-token`），全量 `m0:smoke` **6/6**（release 17/17），安全 12 文件 80 项；`docs/evidence/m0/` 已更新为本次全量证据。未移动 `milestone-m7` tag，不改变 RC 缺口结论。
- M7 后补验之二（ADR-0016，`feat/m7-keyboard-a11y`）：`keyboard-a11y.spec.ts` 4 项 + `ModalContent` 修复 13 处外部状态弹窗焦点归还 + `widget.tsx` 导入 `@cotast/ui/tokens.css` 修复独立待办窗 token；`corepack pnpm verify`（typecheck/lint；contrast 79 enforced pairs / 4 waived / 0 failure；vitest 81 文件 648 项；契约 2 文件 8 项；递归构建）、安全 12 文件 80 项、视觉 11/11、全量 E2E 33/33（3.8m）、定向复跑键盘 spec 4/4（13.1s）通过。合并 `main`（`d2327f6`）后主线复跑 `verify`、安全 12 文件 80 项、视觉 11/11、全量 E2E 33/33（3.9m）通过。未重跑 `test:db`/`perf`/`m0:smoke`（改动仅渲染层弹窗包装、待办窗入口样式导入、E2E 与文档，未触及主进程/DB 迁移/性能路径；未重新打包验证）。未移动 `milestone-m7` tag，不改变 RC 缺口结论。
- M7 后补验之三（ADR-0017，`feat/m7-perf-baselines`）：新增 `tests/e2e/specs/perf-latency-scroll.spec.ts`（`@perf`）；初审 2 项 P2（帧预算 16.67ms、共享窗口聚焦）与 3 项 P3（边界措辞、日志引用、滚动断言/覆盖）已在 `93db33d` 与文档修复；修复后 `corepack pnpm verify` 通过（typecheck/lint；contrast 79 enforced/4 waived/0 failure；vitest 81 文件 648 项；契约 2 文件 8 项；递归构建）；全量 `corepack pnpm perf` 7 项通过（后端 4 + 桌面 3：ACP 延迟中位数 8.5ms/最大 21ms；10k 滚动 60.01fps、p95 16.9ms、最大 21.1ms、长帧 0、finalScrollTop 9060、scrollCoverage 1.05%；既有待办窗空闲创建 529ms、严格 workingSetSize 682.81/1548.11MB 等差距保留）。未改动生产代码；未重跑 `test:security`/`test:db`/`test:visual`/全量 `test:e2e`/`m0:smoke`（新用例仅在 `@perf` 项目运行，不进入常规 E2E 33 项）。复审（`软件开发专家团 · 代码审查员`，基于 `095d6d9..HEAD` 静态审查与日志核对）同意合并、无 P0/P1/P2/P3，初审 2 P2/3 P3 全部核实关闭；已以 `--no-ff` 合并 `main`（`a8669fb`）。未移动 `milestone-m7` tag，不改变 RC 缺口结论。
- M7 后补验之三主线复跑（ADR-0017，`main` 合并提交 `a8669fb`）：`corepack pnpm verify` 通过（typecheck/lint；contrast 79 enforced/4 waived/0 failure；vitest 81 文件 648 项；契约 2 文件 8 项；递归构建）；全量 `corepack pnpm perf` 首次运行新增 2 项通过（ACP 中位数 14.5ms/最大 20ms、滚动 60.07fps），但既有桌面启动项热启动 1519.9ms > 1500ms 失败（超出 19.9ms）；单独重跑 `perf.spec.ts` 通过（热启动 1099ms、空闲创建 528ms），随后全量 `corepack pnpm perf` 重跑 **7 项通过**：ACP 延迟中位数 11.5ms/最大 19ms（样本 9/8/19/14/17/19/8/5，帧预算 16.67ms）；10k 滚动 151 帧/2515.8ms、60.02fps、p95 16.8ms、最大 17.6ms、长帧 0、finalScrollTop 9060、scrollCoverage 1.05%；后端单批 1.65ms、回放 ingest 243.24ms/rebuild 61.01ms/commit 277.26ms、100k 聚合中位数 232.5ms（205.4–266.2ms）；桌面冷启动 2119ms、热启动 1063ms、待办窗启动 37ms（页面加载 609ms）、空闲创建中位数 520ms（552/546/487/520/515ms，仍 >500ms）、缓存切换 1.32ms、privateBytes 204.05MB、严格 workingSetSize 678.43/1547.61MB（仍 >350MB）、空闲 acp-host 0。日志（未入库）：`.tmp/verify-perf-baselines-main.log`、`.tmp/perf-baselines-main.log`、`.tmp/perf-desktop-main-rerun.log`、`.tmp/perf-baselines-main-rerun.log`。未重跑 `test:security`/`test:db`/`test:visual`/全量 `test:e2e`/`m0:smoke`（分支仅新增 `@perf` 用例与文档，无生产代码/契约/迁移改动，未重新打包）。未移动 `milestone-m7` tag，不改变 RC 缺口结论。
- M7 审查：无 P0/P1，P2 5 项关闭（详见 ADR-0014）；审查修复后 `verify`/安全/DB/视觉/E2E/冒烟复跑结果记录在 `docs/plan/status.md`「M7 验证记录」。
