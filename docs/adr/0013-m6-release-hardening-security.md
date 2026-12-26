# ADR-0013: M6 发布加固、安全审计修复与性能/可访问性

- 状态：Accepted（随 M6 推进补充；2026-12-26 第二轮复审关闭）
- 日期：2026-12-26
- 相关：方案书 §5、§7.2、§8.2 M6、§8.4；ADR-0003、ADR-0004、ADR-0007、ADR-0011、ADR-0012

## 背景

M6 目标是在 mock 主线已闭环（M5）的基础上完成发布前加固：打包运行时可执行、Electron Fuses、发布冒烟、CI 矩阵、性能基准与优化、可访问性/视觉验证、安全审计修复与签名/发布文档。M6 仍不满足 §8.4 的真实环境门槛（真实 2 个 ACP Agent、真实三源账号、Windows 签名/Apple 公证/macOS 13+、崩溃自由会话率 ≥99.5%），因此 M6 只能标记为「带缺口里程碑」，不得宣称可发布。

## 决策

### 1. 安全审计修复（2026-12-26）

1. **smoke/update 钩子仅 CLI 显式开关**：`apps/desktop/src/main/smoke-hooks.ts` 解析 `process.argv`；彻底移除 `COTAST_SMOKE_SQLITE_OUT`、`COTAST_SMOKE_DB_OUT`、`COTAST_UPDATE_SMOKE_*` 环境变量入口。更新冒烟额外要求 feed 为无凭据的 loopback HTTP(S)、输出目录为绝对路径；`tests/smoke/release-smoke.mjs` 与 `scripts/test-db.mjs` 改为传 CLI 开关。安全测试新增 `smoke-hooks.test.ts`（含主进程源码禁止读取该组环境变量的扫描）。
2. **IPC 信任收紧**：`apps/desktop/src/main/ipc/trust.ts` 增加显式 `WIDGET_ALLOWED_CHANNELS` 白名单（仅 appearance get/set、tasks list/transition、agents list、draft parse/createTask）；widget frame 只能访问该白名单，其余通道一律要求主窗口顶层 frame；`widget-window.ts` 的 `isTrustedWidgetSender` 要求 `event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame` 且 frame URL 精确匹配 widget URL（允许 `?`/`#` 后缀），不再仅做前缀判断。安全/单测覆盖 widget 通道允许/拒绝矩阵与子 frame/外来 webContents 拒绝。
3. **跨源重定向请求头收紧**：`packages/plugin-sdk/src/host.ts` 在 origin 变化的重定向后不再只删除 `authorization`/`cookie`/`proxy-authorization`，而是仅保留跨源安全头白名单 `accept`、`accept-language`、`user-agent`、`content-type`，清除 `token`、`x-api-key` 等自定义凭据头；同源重定向保留调用方全部请求头。安全测试断言同源保留自定义 Token、跨源仅 `accept` 存活且全部凭据头为空。
4. **MCP RPC 防 DNS 重绑定与令牌比较加固**：`apps/desktop/src/main/services/collaboration/mcp-rpc.ts` 构造时拒绝非 loopback 绑定地址；启动后仅接受当前监听地址对应的 Host 头（本地回环别名 `127.0.0.1`/`localhost`/`::1` 加实际端口），否则 403 `forbidden_host`；`SessionTokenRegistry` 仅保存 SHA-256 摘要，使用 `timingSafeEqual` 遍历全部条目（不提前返回），拒绝空白令牌。安全测试新增伪造 Host 403、合法 Host 200、非 loopback 构造拒绝与注册表生命周期用例。
5. **safeStorage Linux 后端 fail-closed**：新增 `apps/desktop/src/main/services/inbox/safe-storage-cipher.ts`，仅使用 Electron 异步 API；Linux 上要求 `getSelectedStorageBackend()` 返回 `gnome_libsecret`/`kwallet`/`kwallet5`/`kwallet6` 之一，`basic_text`、`unknown`、缺失或抛错均视为不可用并拒绝加解密。`main/index.ts` 改用该工厂；安全测试覆盖不可用/非 Linux 往返/Linux 安全与不安全后端。

### 2. 打包运行时与 Fuses

- 打包产物通过 `scripts/stage-mcp-bridge-runtime.mjs` 将 Node 可执行文件、esbuild 打包的 `cli.mjs` 与 Node 许可证放入 `resources/mcp-bridge`；`collaboration-runtime.ts` 在打包态优先使用该运行时，避免依赖系统 Node。
- `electron-builder.yml` 开启 Electron Fuses（ADR-0004 第 9 项）：禁用 `RunAsNode`、`EnableNodeOptionsEnvironmentVariable`、`EnableNodeCliInspectArguments`、`LoadBrowserProcessSpecificV8Snapshot`、`GrantFileProtocolExtraPrivileges`，启用 `EnableCookieEncryption`、`EnableEmbeddedAsarIntegrityValidation` 与 `OnlyLoadAppFromAsar`；打包后由 `release-smoke.mjs` 校验 fuse sentinel 状态。
- `scripts/package-win.mjs` 输出 NSIS 未签名产物；发布冒烟验证更新 feed、打包后 better-sqlite3 加载与运行时布局。
- 2026-12-26 本机发布冒烟（`node tests/smoke/release-smoke.mjs`，v0.0.1-r7 / v0.0.2-r6）15/15 通过：两版本产物含 exe/blockmap/latest.yml/win-unpacked/asar/unpacked better-sqlite3/`mcp-bridge/{node.exe,cli.mjs,Node-LICENSE.txt}`；fuse wire 长度 9、状态字节 `[48,49,48,48,49,49,48,48,49]`，前 8 字节（`@electron/fuses` 1.8.0 的 `FuseV1Options` 0–7）与配置一致，第 9 字节 49 超出该版本枚举范围、未配置也不断言；`latest.yml` 的 sha512/size 与安装包一致；打包后的 `mcp-bridge` 以独立 `node.exe cli.mjs` + stub RPC URL 完成 stdio 握手并列出工具；打包后 `better-sqlite3` 从 `app.asar.unpacked` 加载且 WAL/FTS5 可用；对 v0.0.1 feed 判定 up-to-date；清空 updater 缓存后经本地回环 generic feed 下载 v0.0.2 且校验通过。证据见 `docs/evidence/m0/release-smoke.json` 等。
- 仍未验证（见 `docs/release/signing-runbook.md`）：Windows Authenticode 签名、Apple Developer ID 签名/公证/stapling、`quitAndInstall` 升级安装/卸载、NSIS 差分（blockmap）更新、真实 staging/CDN、macOS 13+ 打包与待办窗行为；以及**打包应用内 MCP bridge → 主进程 RPC 回环联动**未做端到端验证（冒烟只独立运行内置 bridge 握手并指向 stub RPC URL，主进程 RPC 仅由单测覆盖；该回环缺口已由 M7 后补验 ADR-0015 关闭）。

### 3. 性能优化与基准（§7.2）

基准环境为当前开发机（Windows 11、Electron 45.8.2、Node 24.16.0、SQLite 3.54.1），未固定参考机型号；`corepack pnpm perf` 执行后端 vitest（`tests/perf`）与桌面 Playwright `@perf`（`tests/e2e/specs/perf.spec.ts`）。2026-12-26 实测如下（同机多轮有波动，数值为最近一轮）：

| §7.2 指标 | 目标 | 实测 | 结论 |
|---|---|---|---|
| 冷启动 | ≤3.0s | 1032ms（进程启动→主窗口标题可见；含 Playwright 启动开销为 1574ms） | 达标（本机） |
| 热启动 | ≤1.5s | 1005ms（同口径；含 Playwright 开销为 1535ms） | 达标（本机） |
| 待办窗首次显示（未创建） | ≤500ms | 主窗口壳出现后首次显示 527ms；空闲新建 5 次中位数 535ms（样本 550/535/507/520/549ms） | 未达，列为未关闭差距（见下），不宣称达标 |
| 待办窗缓存隐藏/切换 | ≤150ms | 7 次 `hide()` + `showInactive()` 中位数 1.46ms | 达标 |
| ACP 更新到界面 | ≤100ms + 帧（批量 33ms） | 未建立基准 | 未验证/差距说明，不宣称达标 |
| 10,000 事件滚动 | ≥55fps | 未建立基准 | 未验证/差距说明，不宣称达标 |
| 空闲 RSS（主进程 + 主窗口 + 空闲 acp-host） | ≤350MB | 私有字节口径 176.57MB（Browser 125.18MB + 主窗口 Tab 51.39MB；空闲 acp-host 0 个）；全进程私有字节 340.55MB；简单累加 workingSetSize：2 进程 651.07MB、全进程 1511.13MB | 仅 privateBytes 口径低于 350MB；严格 RSS/workingSetSize 累加口径超目标，列为未关闭差距（见下），不宣称达标 |
| 单批 10 事件写入 | ≤10ms | 25 次中位数 1.80ms（1.46–2.99ms） | 达标 |
| 2,000 条回放导入 | ≤5s + UI 保持可交互 + 原子投影重建 ≤300ms | `appendSessionEvents` 250.16ms；`rebuildSessionProjections` 67.46ms；真实 `commitReplayImport` 单事务 275.48ms（stored/transcriptItems 均 2,000） | DB 耗时达标；「UI 保持可交互」未做 E2E 验证，列为未关闭差距（见下），不宣称完整达标 |
| 100k `usage_records` 30 天聚合 | ≤300ms | 5 次采样中位数 217.1ms（182.4–256.6ms） | 达标（本机） |
| 崩溃自由会话率 | ≥99.5%（Beta） | 无真实遥测样本（遥测默认关闭） | 未验证 |

- **启动口径**：`coldStartMs`/`warmStartMs` 以主进程 `process.uptime()` 推算的进程启动时刻为起点，到渲染进程 `performance.timeOrigin + performance.now()` 时主窗口一级标题「总览」可见为止，排除 Playwright 启动 Electron 的约 0.5s 开销；含 Playwright 开销的 `harnessToShellMs` 同时记录在基准输出中。测试脚本自身构造的隐藏透明待办窗、复用同一个已结束的数据目录。
- **待办窗差距说明**：待办窗在启动时由主流程创建（`main-window` 加载完成后启动 widget runtime），用户日常唤起走缓存切换路径（1.46ms）；未创建时的创建耗时受 Electron 渲染进程冷启动支配——本机最简空 `BrowserWindow`（`data:text/html`）`ready-to-show` 基线约 486ms，空闲状态新建真实待办窗中位数约 472–535ms（本轮 535ms），启动竞争时首次显示约 504–578ms（本轮 527ms），均超过 500ms 目标。已将 `@cotast/core` 的 `describeDraftDate` 拆为独立子路径（`@cotast/core/date-format`），widget 共享 chunk 从约 876KB 降至约 647KB（移除了 zod 依赖），创建耗时仍主要由渲染进程启动基线决定；测试以 800ms 差距上限断言（`WIDGET_CREATE_GAP_CAP_MS`）并同时记录 500ms 原始目标，不宣称该项达标。
- **内存差距说明**：§7.2 目标是 RSS ≤350MB；Electron/Chromium 多进程共享 DLL 与共享内存页会被 `workingSetSize` 按进程重复计算。基准同时记录两种口径：`app.getAppMetrics()` 的 `privateBytes` 范围为主进程 + 主窗口渲染进程（空闲 176.57MB，全进程 340.55MB），严格 `workingSetSize` 累加为两进程 651.07MB、全进程 1511.13MB。`privateBytes` 不等于 RSS，且严格累加口径明显超过 350MB，因此该项列为**未关闭差距**，不宣称 §7.2 内存目标达标；需在 M7 评估是否以共享页去重口径评审接受，或降低空闲渲染/GPU 内存。空闲时无 ACP Agent 会话进程（`idleAcpHostProcesses=0`）。
- **回放导入差距说明**：数据库基准覆盖真实 `commitReplayImport` 原子事务（含事件去重、投影重建与导入记录更新）和底层追加/重建分项，DB 时间均远低于目标；但 `commitReplayImport` 目前在主进程同步执行 SQLite 事务（本轮约 0.28s），期间主进程事件循环与 IPC 会被占用，渲染/合成线程虽可继续绘制已有帧，但主进程刷新请求会等待；未实现端到端「导入期间 UI 保持可交互」自动化断言。后续建议将回放提交移入 utility worker 并补 E2E 交互性计时，本里程碑不宣称完整达标。
- **ACP 延迟与万级滚动差距说明**：未建立可重复基准，不宣称达标。当前 `handleSessionEvent` 对每个事件基于累计事件重跑 `mapSessionEvents`，会话刷新为 80ms 防抖批处理；`SessionsPage` 直接 `timeline.map` 渲染全部行（无虚拟化），万级事件下存在明显风险。列为后续优化与基准项。
- **100k 聚合优化**：迁移 `0003_usage_summary_indexes.sql` 的部分覆盖索引、按需分桶与单价缓存将 M5 的 1634.7ms 降至本轮 217.1ms，`tests/perf/usage-aggregation.perf.ts` 为硬断言 `≤300ms`（多轮在 200–233ms 间波动）。该查询使用 SQLite `json_type(raw_json, ...)` 读取回合标志，依赖 `usage_records.raw_json` 始终为合法 JSON 或 NULL 的不变量：写入统一经 drizzle `text(..., { mode: 'json' })` 序列化；外部直接写入空串或畸形 JSON 不受支持。曾尝试加 `json_valid` 前置判断，但重复解析使中位数升至约 282ms，放弃该保护并以写入不变量约束替代。
- **崩溃自由会话率**：无真实 Beta 遥测样本，遥测默认关闭，保持未验证；不得以本地测试通过替代。

### 4. 可访问性与 CI

- 对比度/焦点可见性/ARIA live region/错误与空态文案统一改进（`packages/ui` 与 renderer 页面），新增 `scripts/check-contrast.mjs` 并纳入 `pnpm verify`；视觉基线在人工检查后刷新。
- 核心页面键盘可达性未做 DOM/自动化验证：`check:contrast` 只审计设计 token 对比度（含 WAIVE 规则）且不检查 DOM 或键盘遍历，视觉回归只覆盖 Windows 11 截图；该项继续列为未验证，不宣称完整无障碍验收通过。
- CI 工作流（`.github/workflows/ci.yml`）提供 Windows 与 macOS 矩阵（Node 24.16.0 / pnpm 12.30.1、`frozen-lockfile`、原生模块重建、stage bridge、verify/security/db、Windows E2E 与发布冒烟并上传产物；macOS 仅构建与占位检查，打包/签名/公证未实现）。该工作流**尚未在本地或远端实际执行**（当前仓库远端为 Gitee，未配置 GitHub Actions 运行证据），不宣称 CI 通过。

## 后果

- 打包应用不再因环境变量意外进入冒烟路径；测试/冒烟脚本必须显式传 CLI 开关。
- 待办窗若需新增业务 IPC，必须同步更新 `WIDGET_ALLOWED_CHANNELS` 与安全测试；新增 widget 事件监听同样必须通过 `isTrustedWidgetSender`（sender + mainFrame + 精确 URL）。
- 插件跨源重定向默认只透传基础请求头，依赖自定义请求头的鉴权需改为同源或显式重新附加。
- MCP RPC 仅 loopback 可用；代理/隧道场景需要显式重新评估 Host 校验。
- Linux 无安全 keyring 时凭据存储拒绝工作（fail-closed），用户需安装 gnome-keyring/KWallet 才能保存数据源密钥。
- 性能验收按 §7.2「全部达标或有经评审的差距说明」执行，本轮审查已核对并列明下列差距，但不构成发布验收通过：冷/热启动、待办窗缓存切换、单批写入、2,000 条回放 DB 事务、100k 用量聚合达标；空闲内存仅有 `privateBytes` 口径（176.57MB）低于 350MB，严格 RSS/workingSetSize 累加（651.07MB/1511.13MB）超目标，列为未关闭差距不宣称达标；待办窗未创建创建耗时、回放导入 UI 交互性、ACP 更新延迟、万级滚动帧率、核心页面键盘可达性与崩溃自由会话率作为未关闭差距/未验证项，不构成「全部达标」。这些差距需在 M7/后续安排优化与基准，发布结论必须保留此口径。

## 审查关闭记录（2026-12-26）

- 第一轮审查：未发现 P0/P1；要求修复 P2-1（dev root widget IPC 路径）后合并，P2-2（打包应用内 bridge→主进程 RPC 回环缺口）随合并补齐披露，另有 P3-3..6 建议项。
- P2-1 修复：`7607419` 增加 `devWidgetPathname`，使 `http://localhost:5173` 与带尾斜杠均解析为 `/widget.html`；安全测试覆盖 root/裸 root/hash/allowlist。
- P2-2 修复：`7e38bd4` 在 `release-smoke.mjs`、evidence、ADR、runbook、mock matrix 与 status 统一披露打包应用内 bridge → 主进程 RPC 回环未端到端验证（冒烟仅独立握手 + stub RPC URL，主进程 RPC 仅单测）。
- P3-3..6：fuse 仅配置/断言前 8 字节并说明第 9 字节未断言；移除过早“经评审”措辞并修正空闲内存口径（不宣称达标）；`json_valid` 守卫因 100k 聚合中位数回退至约 282ms 而回退，改为记录 `raw_json` 写入不变量；键盘无障碍列为未验证。
- 第二轮复审：同意关闭本轮审查问题，未发现 P0/P1/P2 新问题或代码回归；同意合并 `feat/m6-release-hardening` 并打 `milestone-m6`，保持「带缺口里程碑、不可发布、不打 `v1.0.0-rc.1`」；要求清理的文档残留已在本次提交处理。
- 修复后复验：`corepack pnpm verify` 与 `corepack pnpm test:security`（11 文件 71 项）通过；`git diff --check` 通过。修复后未重跑 `test:db`、`test:e2e`、`test:visual`、桌面 `@perf`、完整 `release-smoke`/`m0:smoke`；依据是 trust 修复仅影响未打包 dev URL（生产 `cotast://` 路径不变，E2E 剥离 `ELECTRON_RENDERER_URL`），release smoke 仅改注释与缺口字符串（`node --check` 通过，evidence 缺口字符串静态同步且保留上次运行时间戳）。相关门禁应在 M7 开始前或发布前完整复跑。

## 备选

- 保留环境变量钩子并加权限位/仅打包态判断：无法防止外部进程通过环境变量触发测试路径，且与「生产行为不依赖测试环境变量」原则冲突，否决。
- widget 仅依赖 URL 前缀校验：`cotast://app/widget.html.evil` 等前缀可被绕过，且无法阻止子 frame/其他 webContents 调用，否决。
- 跨源重定向仅黑名单三个头：自定义 `Token`/`X-Api-Key` 仍会泄露，改为白名单，否决。
- MCP RPC 明文保存 token 并逐个比较字符串：存在内存泄露与比较时序风险，改为哈希 + 定长时间比较，否决。
- Linux `safeStorage` 仅检查 `isAsyncEncryptionAvailable`：`basic_text` 后端下仍返回可用但实际近似明文，否决。
