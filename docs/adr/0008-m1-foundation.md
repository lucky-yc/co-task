# ADR-0008: M1 底座 IPC、数据库、事件投影与外观持久化实现决策

- 状态：Accepted
- 日期：2026-12-25
- 相关：方案书 §3.5、§4.2.2、§4.6.4、§4.6.5、§5、§8.2 M1；ADR-0003、ADR-0004、ADR-0006、ADR-0007

## 背景

M1 需要落地可复用的应用底座：契约化 IPC 与错误模型、SQLite 迁移/备份/只读降级、多张业务表与仓储、追加式会话事件日志与投影重建、主进程权威外观设置与主题即时切换，以及覆盖这些能力的自动化验证。实现过程中形成以下需要冻结的约定，供 M2 起的任务、会话、同步与设置模块沿用。

## 决策

1. **IPC 契约、错误模型与路由**
   - 公共契约位于 `packages/core/src/ipc.ts` 与 `errors.ts`：`IPC_CHANNELS`（`appearance:get`、`appearance:set`、`appearance:changed`、`system:get-status`）、`IPC_CONTRACTS`（zod strict 入参/出参）、`IpcResult`、`AppError` 与 `APP_ERROR_CODES`（`VALIDATION_FAILED`、`UNTRUSTED_SENDER`、`NOT_FOUND`、`CONFLICT`、`DB_READ_ONLY`、`DB_UNAVAILABLE`、`UNSUPPORTED`、`INTERNAL`）、`serializeAppError` 与固定 `INTERNAL_ERROR_MESSAGE`。
   - 主进程路由 `apps/desktop/src/main/ipc/router.ts` 与 Electron 解耦：未知通道或未注册处理器返回 `UNSUPPORTED`；入参或处理器出参校验失败不暴露 zod 文案，入参仅回传 `{channel, issues:[{path, code}]}`；未预期异常与非法出参统一回传 `INTERNAL` 通用文案，并通过 `onInternalError` 交由主进程记录（仅记录通道与错误名），不向渲染进程泄露异常消息或堆栈；`AppError`（如 `DB_READ_ONLY`）原样序列化。
   - 预加载 `apps/desktop/src/preload/index.ts` 解包 `IpcResult`，失败时以 `Error(result.error.message)` 拒绝；Electron `contextBridge` 跨桥传递被拒绝的 `Error` 时只保留 `message`/`stack`，因此渲染进程以 `message` 作为用户提示来源，错误码保留在主进程与测试层。预加载通道字符串与 `@cotast/core` 契约一致，由安全测试与 E2E 校验。

2. **发送方可信校验与窗口加固**
   - `apps/desktop/src/main/ipc/trust.ts` 仅接受 `cotast://app` 下主文档 `/index.html` 或 `/widget.html`（允许 query/hash），开发态额外接受 `ELECTRON_RENDERER_URL` 精确 origin；`file:`、`https:`、`data:`、`javascript:`、其他路径及格式错误 URL 一律拒绝。
   - `apps/desktop/src/main/ipc/register.ts` 要求 `event.senderFrame` 存在且等于 `event.sender.mainFrame`，否则返回 `UNTRUSTED_SENDER`；返回的注销函数移除全部通道处理器。
   - `security-core.ts` 导出 `SECURE_WEB_PREFERENCES`（`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`webSecurity: true`、`webviewTag: false`），主窗口与待办窗共用；`window.api` 通过 `contextBridge` 暴露冻结的 `platform`、`versions`、`widget`、`appearance`、`system`，不暴露 `ipcRenderer`。

3. **数据库启动、迁移、备份与只读降级**
   - `apps/desktop/src/main/db/database.ts` 的 `openAppDatabase` 在可写打开时设置 `journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`、`synchronous=NORMAL`；通过 drizzle `migrate` 应用 `apps/desktop/drizzle`（构建与 electron-builder 均包含 `drizzle/**/*`）。
   - 若已存在的数据库有未应用迁移，先创建 `premigrate` 备份（`VACUUM INTO ?`）；每日首次启动尽力创建 `cotast-YYYYMMDD-daily.db`，备份保留最近 7 份（按文件名排序裁剪）。启动失败时关闭连接、仅记录错误名，以只读连接重开并返回 `readonly` 与统一文案「数据库迁移失败，已以只读模式启动」；只读打开失败返回 `unavailable`。写操作经 `assertWritable` 抛出 `DB_READ_ONLY` / `DB_UNAVAILABLE`。
   - `apps/desktop/src/main/paths.ts` 的 `resolveDataDir`：打包构建忽略 `COTAST_DATA_DIR` 并固定使用 `app.getPath('userData')`；未打包构建允许以非空（去首尾空白并 resolve）的 `COTAST_DATA_DIR` 覆盖，用于 E2E 与本地开发隔离数据目录。
   - `db-smoke.ts` 在真实 Electron 内运行（`pnpm test:db`），覆盖 19 张表、设置/工作区/会话仓储、事件追加与投影重建、备份与保留策略、待应用迁移前备份、失败迁移回滚与只读降级、损坏库降级等 26 项检查。

4. **追加式事件日志与投影重建**
   - `appendSessionEvents` 在事务内校验输入（调用 `@cotast/core` 的 `parseSessionEventInput`）、校验会话存在、按 `max(seq)+1` 串行分配序号；以 `eventId` 幂等：同会话重复追加返回原信封，跨会话复用 `eventId` 报 `CONFLICT`。
   - `rebuildSessionProjections` / `rebuildAllProjections` 以 `reduceSessionEvents` 为唯一归约实现，在事务内重建 `transcript_items`、`permission_requests`、`session_usage` 并同步会话标题/更新时间；未知事件类型计入 `skippedEvents` 而不中断；重建幂等且可修复被破坏的投影表。

5. **外观设置权威与主题同步**
   - 主进程为外观唯一权威：`createAppearanceService` 以 `settings` 表 `appearance` 键读写，初始化时读取（非法/缺失回退默认 `{mode:'system', accent:'jade'}`）并同步 `nativeTheme.themeSource`；`set(patch)` 先校验 `appearancePatchSchema`，再持久化（失败则状态、`nativeTheme`、广播均不变），随后更新内存状态与 `nativeTheme`，并向全部存活 `BrowserWindow` 广播 `appearance:changed`。
   - `ThemeProvider` 在无 `persistence` 时保持 localStorage/存储事件回退；提供 `persistence` 时通过 `window.api.appearance` 加载主进程状态并订阅广播，采用乐观更新 + revision 计数 + 待保存计数避免并发竞态：仅以最后一次主进程确认的状态作为回滚基线，保存失败回滚到该确认状态并设置 `syncError`；待保存期间收到的广播延后到保存全部落定后应用，广播与保存结果只在仍为最新 revision 时覆盖本地状态。
   - 设置页仍仅含外观分类；新增 `system:get-status` 展示只读/不可用提示与保存失败提示，不引入模型、智能体或数据源配置。

6. **E2E 与视觉基线隔离**
   - 所有 Playwright Electron 启动通过 `tests/e2e/specs/support/launch.ts` 注入每次运行独立的临时 `COTAST_DATA_DIR`，关闭后清理；未打包主进程在申请单实例锁前将 `app.setPath('userData')` 指向同一目录，使 SQLite、Chromium profile/缓存与单实例锁都按次隔离；打包构建仍忽略该变量。避免污染真实用户数据目录并让持久化测试可重复。
   - 视觉基线 `bootAt` 通过 `window.api.appearance.set` 写入主进程后再刷新（仅在无桥接环境中回退 localStorage），等待 `data-theme`/`data-accent` 生效。因设置页文案更新，重新生成并人工检查了 `settings-light` 与 `settings-amber` 两张 Windows 11 基线（其余 7 张逐字节一致）。
   - 新增 `tests/e2e/specs/appearance.spec.ts` 覆盖：渲染进程无 `require`/`process` 且 `window.api` 冻结窄接口、即时切换主题/配色不刷新页面并同步 `nativeTheme`、广播到独立待办窗窗口、非法请求错误文案、设置页写入后重启保留与「跟随系统」。

## 后果

- 后续 IPC 必须先在 `@cotast/core` 声明契约（zod strict 入参/出参），再在主进程 `createIpcRouter` 注册处理器；不得绕过发送方可信校验或直接向渲染进程暴露 `ipcRenderer`。
- 渲染进程只能依赖 IPC 失败消息做用户提示；需要按错误码分支时应扩展契约返回结构化结果，而不是依赖跨 contextBridge 的自定义 Error 字段。
- 数据库状态可能为 `ready`/`readonly`/`unavailable`；所有写路径必须经仓储层 `assertWritable`/仓储校验，UI 以 `system:get-status` 提示降级，不得假设数据库始终可写。
- 会话投影可由事件日志完整重建，M2 会话流与 M3 待办窗读取投影时不得把投影表当作唯一事实源；新增会话事件类型须同步更新 `@cotast/core` 归约器与投影重建。
- 外观主题在窗口创建前由主进程初始化 `nativeTheme.themeSource`；新增窗口必须使用同一 preload/窄桥并参与外观广播。
- 未验证缺口保持不变：真实 2 个 ACP Agent（§8.4 #3）、真实三源账号、Windows 签名/Apple 公证/macOS 13+（§8.4 #11）、崩溃率 ≥99.5%；打包应用仍保留 `COTAST_SMOKE_*` 冒烟钩子风险；视觉基线仅 Windows 11。

## 审查关闭记录

- 代码审查结论：无阻断/严重问题；4 项次要问题与 1 项细节已处理——并发保存失败回滚基线、E2E `userData` 隔离、设置页只读文案、预加载通道字面量安全断言；§4.2.2 的 `fs.*`/`terminal.*` 事件类型登记为 M2 会话事件契约扩展项（ADR-0009）。

## 备选

- 让 `ThemeProvider` 继续以 localStorage 为权威、主进程只做镜像：与「主进程统一管理主题与窗口偏好」目标冲突，且多窗口/待办窗一致性差，否决。
- 预加载把所有 IPC 以返回值 `IpcResult` 暴露给渲染进程、由 UI 逐处判定：调用方样板多且易漏判错误，改用统一解包并抛出 `Error(message)`，否决前者。
- 数据库迁移失败时直接退出应用：用户无法查看已有数据与调整外观，且不利于排障，改为只读降级并在设置页明确提示，否决退出方案。
- 事件日志每次读取时临时归约、不落投影表：会话列表与统计读取成本高，且方案书要求投影可重建，改为事务重建并保留全量重建入口。
- E2E 共用真实 `userData` 目录：测试相互污染且写入开发者真实配置，改为每次运行临时 `COTAST_DATA_DIR` 并在结束后清理。
