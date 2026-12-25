# CoTast 执行状态账本

- 更新时间：2026-12-25
- 当前阶段：M3 已关闭（带缺口；mock 主线通过、审查关闭）并合并 main（`milestone-m3`）；下一步 M4（E5 主干 + E6 后端：收件箱/数据源/同步引擎/会话导入）
- 计划文件：`C:\Users\JCraft\.qoder-cn\plans\tidal-stream-lark.md`

## 里程碑账本

| 里程碑 | 工作包 | 状态 | tag | 验证摘要 | 缺口 / 待补 |
|---|---|---|---|---|---|
| M0 W1–2 | E0 预研与原型 | 完成（审查关闭、mock 级六项通过） | `milestone-m0` | `pnpm verify`、`pnpm test:security`、`pnpm test:db`、`pnpm test:e2e`、`pnpm test:visual`、`pnpm m0:smoke` 全绿（6/6 冒烟区域、161 项主检查 + 3 项 worker 辅助检查；单测 38 文件 315 项） | 真实 2 Agent、三源账号、签名证书、Apple 公证、macOS 13+、升级安装/卸载、真实 staging 待补；GitHub ETag 持久化延期 M4；perf 基准延期 M5/M6 |
| M1 W3–4 | E1 底座 | 完成（审查关闭、门禁全绿并合并 main） | `milestone-m1` | `pnpm verify`（typecheck/lint；vitest 41 文件 346 项；契约 3 项；递归构建）、`pnpm test:security` 6 文件 40 项、`pnpm test:db` 33 项（Electron 内 6 项 SQLite + 27 项 DB-smoke）、`pnpm test:e2e` 6/6、`pnpm test:visual` 9/9（设置页 2 张基线更新）；审查次要项修复后复验 `verify`/安全 40/E2E 6 通过 | 真实 2 Agent、三源账号、签名/公证/macOS 13+、崩溃率未验证；设置页 V1 仅外观（无快捷键/通知/数据与隐私）；打包冒烟钩子残余风险；视觉基线仅 Windows 11；`fs.*`/`terminal.*` 事件类型延期 M2 |
| M2 W5–7 | E2 主干 + E3 | 完成（带缺口；mock 主线通过、审查关闭并合并 main） | `milestone-m2` | `pnpm verify`（typecheck/lint；vitest 49 文件 413 项；契约 3 项；递归构建）、`pnpm test:security` 7 文件 45 项、`pnpm test:db` 38 项、`pnpm test:e2e` 12/12、`pnpm test:visual` 9/9；审查 2 严重 + 4 次要 + 4 细节修复后复验 | 会话/权限/MCP 链路全部由 mock ACP Agent 驱动，未与真实 2 个 ACP Agent 联调（§8.4 #3）；打包路径下 mcp-bridge 真实主进程 RPC 联动未单独验证；收件箱/数据源/待办/用量与统计仍为原型 fixture（M3/M4 接入）；真实三源账号、Windows 签名/Apple 公证/macOS 13+、崩溃率未验证；视觉基线仅 Windows 11 |
| M3 W8–9 | E2 完 + E4 + E3 尾 | 完成（带缺口；mock 主线通过、审查关闭并合并 main） | `milestone-m3` | `pnpm verify`（typecheck/lint；vitest 59 文件 490 项；契约 7 项；递归构建）、`pnpm test:security` 7 文件 45 项、`pnpm test:db` 39 项、`pnpm test:e2e` 19/19、`pnpm test:visual` 9/9（9 张 Windows 基线因 M3 实时空态/移除 fixture 徽标刷新，且 `sessions-light` 因等你回复任务计入待办窗数量二次刷新并人工检查）、`pnpm m0:smoke` 6/6（widget 16 项；证据文件恢复已提交版本）；审查 2 严重 + 4 次要 + 1 细节修复后完整复验 | LLM 仅用本地 mock OpenAI 兼容服务验证，未联调真实模型服务商；真实 2 个 ACP Agent（§8.4 #3）、真实三源账号（§8.4 #4）、Windows 签名/Apple 公证/macOS 13+（§8.4 #11）、崩溃率 ≥99.5% 未验证；物理全局快捷键触发/系统通知点击、真实多显示器热插拔未自动化；系统通知不随待办窗隐私模式隐藏（已知边界）；ACP 会话同步仅提供 host API 未接桌面会话中心（M5）；plugin-sdk 许可证/仓库归属待用户确认；session-import 仅冻结契约类型未接桌面导入（M4/M5）；视觉基线仅 Windows 11 |
| M4 W10–11 | E5 主干 + E6 后端 | 待开始 | — | — | — |
| M5 W12–13 | E6 完 + E9 | 待开始 | — | — | — |
| M6 W13–14 | E7 + 安全/性能/可访问性加固 | 待开始 | — | — | — |
| M7 W14–15 | E8 内测与 RC | 待开始 | — | — | — |

## 当前 WIP（同一时刻每人一个未合并模块）

| owner | 模块 | WBS | 分支 | 状态 |
|---|---|---|---|---|
| 项目经理 / 全栈 A | M3 草稿/降级契约、LLM provider 与用量记录、托盘/快捷键/通知/退出确认、ACP session sync、plugin-sdk 与 session-import 契约冻结、ADR-0010/状态账本 | E2/E4/E5 | feat/m3-capture-todo（已合并 main） | 已完成 |
| 全栈 B | 总览一句话创建与「需要我」/实时待办、透明待办窗多入口/双不透明度/穿透/折叠/隐私/多屏恢复、主窗口与待办窗实时同步 | E2/E4 | feat/m3-capture-todo（已合并 main） | 已完成 |
| 全栈 C | plugin-sdk v1 契约与三内置适配器迁移、session-import 暂存契约类型与哈希前缀冻结 | E4/E5 | feat/m3-capture-todo（已合并 main） | 已完成 |
| 测试工程师 | M3 E2E（LLM mock/降级、待办窗、系统集成）、widget 几何/实时与通知单测、视觉基线刷新 | E2/E4 | feat/m3-capture-todo（已合并 main） | 已完成 |
| 代码审查员 | M3 全量代码与安全基线审查 | E2/E4 | — | 见 M3 审查关闭记录 |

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
| 2026-12-25 | M3 总门禁（E2/E4/E5） | `corepack pnpm verify`；`corepack pnpm test:security`；`corepack pnpm test:db`；`corepack pnpm test:e2e`；`corepack pnpm test:visual`；`corepack pnpm m0:smoke` | 全部通过（审查修复后完整复验）：单测 59 文件 490 项、契约 7 项、安全 45 项、DB 39 项、E2E 19/19、视觉 9/9、冒烟 6/6 | 终端输出；`docs/adr/0010-m3-capture-todo-widget-contracts.md` | 真实 LLM 服务商、真实 2 个 ACP Agent（§8.4 #3）、真实三源账号（§8.4 #4）、Windows 签名/Apple 公证/macOS 13+（§8.4 #11）、崩溃率 ≥99.5% 与性能基准未验证；系统通知不随待办窗隐私模式隐藏（已知边界）；M3 仅“带缺口里程碑”，不构成可发布结论 |

## M0 冒烟与真实补验清单

| # | 冒烟项 | mock 状态 | 真实待补 |
|---|---|---|---|
| 1 | 透明窗体 | 通过 14/14（Windows 11 真实窗口，截图 `widget-expanded.png` / `widget-folded.png`）；M3 回归 16/16 | macOS 13+、物理快捷键按键、异常显卡降级实测 |
| 2 | ACP（握手/流式/权限/取消/list/load/resume/close/用量） | 通过 64/64（独立 mock Agent + 官方 SDK 客户端） | 2 个真实 ACP Agent 能力矩阵与用量实测（8.4 #3） |
| 3 | MCP 建任务（默认关闭/开启/作用域） | 通过 20/20（mcp-bridge stdio + 本地 RPC stub：token→session/workspace 注册表、6 工具、仅 header token） | 真实 Agent 调 MCP 兼容性；真实主进程 RPC（M2） |
| 4 | 插件宿主 + 三源（mock 服务） | 通过 17/17 + worker 3/3（utilityProcess + 出网白名单 + DNS 钉选/重定向重校验；loopback 仅未打包冒烟宿主按请求放行） | 真实账号；禅道 REST 版本与鉴权假设 |
| 5 | 厂商会话回放导入（暂存/原子替换/幂等/截断） | 通过 34/34（mock Agent load 回放 + 真实 SQLite 文件） | 真实 Agent 回放时长/上限/续聊 |
| 6 | 签名 / 更新（未签名 NSIS + 本地更新源） | 通过 12/12（未签名；本地 generic feed；打包后 SQLite WAL/FTS5 可用） | Windows 签名证书、Apple 公证、`quitAndInstall` 升级安装/卸载、真实 staging、macOS |

## 阻塞 / 待用户确认

- 插件 SDK 许可证与仓库归属（M0 汇报时确认；建议 Apache-2.0、V1 暂留 monorepo）。
- 残余风险：打包应用仍可由 `COTAST_SMOKE_SQLITE_OUT` / `COTAST_UPDATE_SMOKE_FEED` 触发冒烟钩子（打包冒烟所需），待 M3/M6 加固评估移除或限制。
- 延期登记：GitHub ETag/304 持久化 → M4 同步引擎；`tests/perf` 基准与 `pnpm perf` → M5/M6。
- 真实 2 个 ACP Agent、禅道/飞书多维表格/GitHub Issues 测试账号、Windows 签名证书、Apple Developer ID + 公证、macOS 13+ 机器（不阻塞 M0–M5 的 mock 主线）。
