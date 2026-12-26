# ADR-0007: M0 待办窗 IPC 契约、打包与更新冒烟实现决策

- 状态：Accepted
- 日期：2026-12-25
- 相关：方案书 §4 M0、§5 验证门槛；ADR-0004、ADR-0006

## 背景

M0 需要在不依赖真实 Agent/账号/证书的前提下，验证透明待办窗、Electron 安全壳、未签名 NSIS 产物与本地更新源。实现过程中出现了若干需要冻结的约定，避免 M1 起主进程、预加载、渲染进程和测试脚本各自假设。

## 决策

1. **待办窗 IPC 桥（`window.api.widget`）**
   - 预加载脚本 `apps/desktop/src/preload/index.ts` 仅通过 `contextBridge.exposeInMainWorld('api', ...)` 暴露只读冻结对象：`platform`、`versions.{electron,chrome}` 与 `widget.{getState,setFolded,setPrivacy,setClickThrough,restore,onState}`；不暴露 `ipcRenderer` 本体。
   - 主进程 `apps/desktop/src/main/windows/widget-window.ts` 注册 `widget:get-state`（`ipcMain.handle`）与 `widget:set-folded|set-privacy|set-click-through|restore`（`ipcMain.on`）；每个处理器都校验 `event.sender === win.webContents`、`event.senderFrame === win.webContents.mainFrame` 且 frame URL 精确等于 widget URL 或其 `#`/`?` 后缀（M6 起由 `event.senderFrame.url` 前缀校验收紧）；布尔负载用 zod 校验，非法值忽略；窗口 `closed`/`destroy` 时注销全部处理器并注销全局快捷键；主窗口业务 IPC 另由 `trust.ts` 的显式 widget 通道白名单约束（见 ADR-0013）。
   - 主进程状态变更通过 `widget:state` 单向广播；渲染进程 `widget.tsx` 启动时 `getState()` 并订阅 `onState`，以主进程状态为准；在没有 `window.api.widget` 的浏览器预览里退化为 URL hash 驱动。
   - 窗口 `move` 事件经 400ms 防抖后持久化位置（`timer.unref()`）；`close` 与控制器 `destroy()` 清理定时器并立即持久化；`closed` 注销 IPC、快捷键并清理定时器。
   - CSP 构造与 `cotast://` 资源路径解析抽离到 `apps/desktop/src/main/security-core.ts`，由 `protocol.ts` 使用并由 `tests/security/test/csp.test.ts` 直接覆盖。
   - 待办窗仍为独立入口 `widget.html`（透明样式只在该入口加载），主窗口原型暂不接入业务 IPC；M1 起再按同一「窄桥 + senderFrame 校验 + zod」模式扩展主窗口 API。

2. **点击穿透恢复快捷键**
   - 首选 `CommandOrControl+Alt+Shift+P`；本机实测该快捷键可能被系统或其他应用占用导致 `globalShortcut.register` 返回 false/未注册，因此按顺序回退到 `Alt+Shift+P`，并把实际注册成功的 `activeAccelerator` 暴露给冒烟检查与 UI 文案；点击穿透状态持久化后重新创建窗口时若仍为开启则重新注册恢复快捷键。

3. **多入口与 smoke 钩子**
   - `electron-vite` 主进程多入口：`index`、`smoke-widget`、`smoke-plugin-host`、`workers/acp-host`、`workers/plugin-host`；`apps/desktop/src/main/index.ts` 仅在显式 CLI 开关（`--cotast-smoke-db-out`、`--cotast-smoke-sqlite-out`、`--cotast-smoke-update-*`）出现时动态加载对应 smoke 模块后退出，不读取任何 smoke 环境变量，不污染正常启动路径。
   - `sqlite-smoke.ts` 用打包后的 `better-sqlite3` 打开内存/临时库，输出 Electron/Node/ABI、`sqlite_version()`、WAL 日志模式、FTS5 编译选项与查询结果、表读写往返及 `app.isPackaged`；打包冒烟验证 `app.asar.unpacked` 原生模块加载，开发态由 `pnpm test:db`（`scripts/test-db.mjs`，经 Electron 运行构建产物）复验。
   - `smoke-plugin-host.ts` 仅在未打包开发构建可用（`app.isPackaged` 直接拒绝）；worker 使用环境变量白名单；`allowLoopbackForTests` 作为单次请求字段透传给 `runPluginSync`，worker 不读取任何 loopback 环境变量。
   - 残余限制（M6 已关闭）：原 `COTAST_SMOKE_SQLITE_OUT` / `COTAST_UPDATE_SMOKE_FEED` 环境变量钩子已全部移除；冒烟钩子现仅由显式 CLI 开关触发，更新冒烟要求 feed 为回环 HTTP(S) 且输出目录为绝对路径（`smoke-hooks.ts`），普通启动不会因环境变量进入冒烟路径。

4. **打包与更新冒烟**
   - 以 `scripts/package-win.mjs` 为唯一 Windows 打包入口：读取 `--version=` 或 `COTAST_BUILD_VERSION`，临时覆盖 `apps/desktop/package.json` 版本并在 `finally` 还原；electron 发行目录先复制到 `.tmp/electron-dist`（移除 `default_app.asar`）以规避本机 DLP 对 `.asar` 的锁定；输出目录冲突时回退 `release/v<version>-rN`。
   - `electron-builder.yml` 固定 `npmRebuild: false` 与 `asarUnpack: **/better-sqlite3/**`，依赖包内 `prebuilds/win32-x64.node`（Electron 45.8.2 / ABI 150）；构建与验证细节见 `docs/release/signing-runbook.md`。
   - 更新冒烟通过显式 CLI 开关驱动：`--cotast-smoke-update-feed=<loopback http(s) URL>`（generic feed URL）、`--cotast-smoke-update-out=<absolute dir>`（写 `update-smoke.json` 的目录）、`--cotast-smoke-update-exit`（写完退出）、可选 `--cotast-smoke-update-install`；不再读取 `COTAST_UPDATE_SMOKE_*` 环境变量。`release-smoke.mjs` 在下载测试前清理 `%LOCALAPPDATA%\@cotastdesktop-updater` 下的 `pending/`、`installer.exe`、`current.blockmap`，确保下载真的经过本地静态源且 sha512 与 `latest.yml` 一致。

5. **冒烟编排与证据**
   - `pnpm m0:smoke` 入口为 `tests/smoke/m0-smoke.mjs`：按 `widget → acp → mcp → plugins → session → release` 顺序运行，运行前删除旧证据文件避免「陈旧通过」，结束后写 `docs/evidence/m0/m0-smoke-summary.json`（含范围、缺口与每项计数）。支持 `--only=` 与 `--rebuild-release`；默认复用已有 release 产物，并显式记录 `reusedReleaseBuilds`。
   - Playwright 视觉基线 `tests/e2e/specs/visual.spec.ts-snapshots/*-win32.png` 为 Windows 11 平台限定基线；macOS/其他 Linux 环境不得直接视为通过。

## 后果

- 待办窗渲染与窗口控制状态以主进程为准，M1 起数据库驱动的待办窗可以沿用该桥接模式；新增 IPC 必须同步更新 senderFrame 校验、zod 负载校验与冒烟。
- 安全基线由 `tests/security`（`pnpm test:security`）独立覆盖 CSP/路径/出网/MCP/环境变量脱敏；M1 起新模块须继续补入该套件，`pnpm verify` 不替代安全测试。
- 性能基准（`tests/perf` 与 `pnpm perf`）延期到 M5/M6 建立，当前不提供失效脚本；GitHub ETag/304 持久化延期到 M4 同步引擎。
- 本机 `npmRebuild: false` 与预编译原生模块的约束延续到 M6 打包加固；更换 Electron 版本时必须确认 `better-sqlite3` 预编译 ABI 匹配，否则需引入可重建环境。
- 签名/公证、升级安装与 macOS 验证仍是显式缺口，记录在 `release-smoke.json` 与 runbook 中；补齐前不得发布。

## 备选

- 让渲染进程直接 `ipcRenderer.invoke`：违反 ADR-0004 最小暴露面，否决。
- 忽略 `globalShortcut` 注册失败只保留单一快捷键：本机已出现冲突，导致点击穿透后无法恢复，否决。
- 在 `electron-builder` 中现场重建原生模块：本机无 MSVC，会阻塞 M0，否决；改用预编译 + 打包后加载冒烟。
- 每次 `m0:smoke` 都重新打包两个版本：单次约 2 分钟且受 DLP 锁文件影响，默认复用并在需要时 `--rebuild-release`，证据中标注复用状态。
