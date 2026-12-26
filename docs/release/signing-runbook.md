# 签名、公证与更新发布 Runbook（M6 更新，M7 复核，M7 后补验）

- 状态：M7 后补验（2026-12-26，ADR-0015）：打包应用内 bridge→主进程 RPC 回环已端到端验证；仍未完成真实签名/公证/macOS/staging 更新；M7 发布检查表见 `docs/release/release-checklist.md`，当前结论为不可发布、不打 RC，`milestone-m7` tag 保持原位未移动
- 日期：2026-12-26
- 相关：方案书 §8.4 #11、ADR-0003、ADR-0006、ADR-0007、ADR-0013、ADR-0015、`tests/smoke/release-smoke.mjs`

> 诚实口径：截至 M7 后补验，已验证 **Windows 未签名 NSIS 产物**、**Electron Fuses 状态**、**打包后 `better-sqlite3` 从 `app.asar.unpacked` 加载**、**打包内置 Node `mcp-bridge` 运行时握手**、**打包应用内 MCP bridge → 主进程 loopback RPC 回环（只读 `task_list` 与无效 token 401，ADR-0015）**，以及**本地 generic 更新源**（`127.0.0.1`）下的版本检测（up-to-date）与下载（sha512/size 校验）。**未验证** Authenticode 签名、Apple Developer ID 签名 / 公证 / stapling、`quitAndInstall` 升级安装/卸载、NSIS 差分更新、真实 CDN/staging、macOS 13+ 构建与运行。在这些补验完成前不得称「可发布」，不得打 `v1.0.0-rc.1`。

## 1. 产物与本地更新源布局

打包输出在仓库根 `release/`（已 gitignore），每次构建一个独立目录 `v<version>`，目录已存在或被占用时自动回退为 `v<version>-rN`。M7 后补验最近一次发布冒烟产物为 `release/v0.0.1-r8` 与 `release/v0.0.2-r7`，其文件仍为旧名产物（`CoTast-Setup-*.exe`、`win-unpacked/CoTast.exe`，证据见 `docs/evidence/m0/`）；应用名更正为 CoTask 后（ADR-0019），这些既有目录不重命名、不重新打包，下次打包起产物布局为：

```
release/v0.0.1-r8/
  CoTask-Setup-0.0.1.exe            # NSIS 一键安装包（未签名）
  CoTask-Setup-0.0.1.exe.blockmap   # NSIS 差分更新块映射
  latest.yml                        # 更新源元数据（version / path / sha512 / size / releaseDate）
  win-unpacked/
    CoTask.exe
    resources/app.asar
    resources/app.asar.unpacked/node_modules/better-sqlite3/prebuilds/win32-x64.node
    resources/mcp-bridge/
      node.exe                      # 随包 Node 运行时（与构建 Node 版本一致）
      cli.mjs                       # esbuild 打包的 MCP bridge CLI
      Node-LICENSE.txt              # Node 许可证文本
```

- 更新源是静态文件服务：`latest.yml`、安装包 exe 与 blockmap 放在同一目录；`electron-updater` 的 generic provider 读取 `<feed>/latest.yml` 后下载对应 `path` 并校验 `sha512`。
- 打包前先构建并暂存 bridge 运行时：`corepack pnpm build && corepack pnpm stage:bridge`（`scripts/stage-mcp-bridge-runtime.mjs` 输出到 `.tmp/mcp-bridge-runtime`，并自检 `cli.mjs` 握手；`.tmp/` 已 gitignore）。`package-win.mjs` / `release-smoke.mjs` 依赖该暂存目录。
- 打包命令：`node scripts/package-win.mjs --version=0.0.1`（或 `corepack pnpm package:win`，版本取 `COTASK_BUILD_VERSION` / `apps/desktop/package.json`）；脚本会临时覆盖 `apps/desktop/package.json` 的版本并在 `finally` 还原，打印 `PACKAGE_WIN_OK version=... output=release\...`。
- 冒烟命令：`node tests/smoke/release-smoke.mjs` 或 `corepack pnpm m0:smoke --only=release`（默认重新打两个版本，耗时较长）；复用已有产物时设 `COTASK_SMOKE_REUSE_RELEASE=1`，或用 `COTASK_RELEASE_DIR_V001=...` / `COTASK_RELEASE_DIR_V002=...` 指定目录。`pnpm m0:smoke` 默认复用已有产物，`--rebuild-release` 可强制重打。冒烟会重写 `docs/evidence/m0/{release-smoke,packaged-sqlite,update-up-to-date,update-downloaded}.json`，如非有意更新证据请在提交前恢复。
- 安全约束（M6，ADR-0013）：主进程仅通过显式 CLI 开关进入 sqlite/update 冒烟路径，**不读取任何 `COTASK_SMOKE_*` / `COTASK_UPDATE_SMOKE_*` 环境变量**；更新冒烟仅接受无凭据的 loopback HTTP(S) feed，输出目录必须为绝对路径，且不提供任意 feed 写入能力。`release-smoke.mjs` 仍读取 `COTASK_SMOKE_REUSE_RELEASE` / `COTASK_RELEASE_DIR_V*` 作为测试编排参数（不会传入打包应用的冒烟触发逻辑）。
- 打包应用内 RPC 回环冒烟（M7 后补验，ADR-0015）：`--cotask-smoke-bridge-out=<绝对路径>` 仅在 `app.isPackaged === true` 且路径为绝对路径时生效，不读取环境变量；应用在单实例锁前将 `userData` 重定向到 `<探针目录>/bridge-data`，在隔离数据库创建冒烟 Agent/任务/会话，写入仅本次进程有效的瞬态令牌探针（原子写、`0600`），退出时尽力清理。`release-smoke.mjs` 读取后立即删除探针，对返回值脱敏，且令牌不落日志与 `docs/evidence/`。

### 1.1 本机构建注意事项

- `apps/desktop/electron-builder.yml` 设 `npmRebuild: false`：本机没有 Visual Studio / MSVC，不能现场重建原生模块；`better-sqlite3@13.2.0` 已随包提供 Electron 45.8.2（Node modules ABI 150）的 win32-x64 预编译，并由 `asarUnpack` 解到 `app.asar.unpacked`。`packaged-sqlite.json` 冒烟验证了打包后能真实打开数据库、`sqlite_version()` 与 `ENABLE_FTS5` 可用且 `app.isPackaged === true`。
- `electron-builder.yml` 已配置 `icon: resources/icon.png`（M6 加入）与 `electronFuses`（关闭 `runAsNode`、`enableNodeOptionsEnvironmentVariable`、`enableNodeCliInspectArguments`、`loadBrowserProcessSpecificV8Snapshot`、`grantFileProtocolExtraPrivileges`；开启 `enableCookieEncryption`、`enableEmbeddedAsarIntegrityValidation`、`onlyLoadAppFromAsar`）。`release-smoke.json` 的 `electron-fuses-*` 检查断言打包 exe 中 fuse wire 前 8 项状态字节与配置一致（当前观察到长度 9、状态 `[48,49,48,48,49,49,48,48,49]`；第 9 字节 49 不在 `@electron/fuses` 1.8.0 的 `FuseV1Options` 枚举内，未配置也不作为断言项）。
- `scripts/package-win.mjs` 先把 electron 发行目录复制到 `.tmp/electron-dist` 并移除 `default_app.asar`，再通过 `--config.electronDist` 指向它，以绕开本机 DLP 对新建 `.asar` 的瞬时锁定（`EBUSY`）。`.tmp/` 已 gitignore。
- `win-unpacked` 是未签名可执行文件，测试前请关闭 Windows Defender/SmartScreen 对本地构建的误报提示；正式签名后不再有此问题。

### 1.2 M7 后补验发布冒烟结果（2026-12-26，本机 Windows 11）

> 本节及 `docs/evidence/m0/` 记录的是改名 CoTask 之前的实际运行结果与旧名产物（`CoTast` / `--cotast-smoke-*` 等），按 ADR-0019 保留原样；下次打包/冒烟将按新名称重写证据。

`RELEASE_SMOKE {"passed":true,"total":17,"failed":[]}`，17 项检查全部通过（重新打包 `v0.0.1-r8` / `v0.0.2-r7`；`corepack pnpm m0:smoke` 全量复跑 6/6）：

- `package-win-0.0.1` / `package-win-0.0.2`（v0.0.1-r8 / v0.0.2-r7）；
- `artifacts-present-*`（exe、blockmap、latest.yml、win-unpacked exe、asar、unpacked better-sqlite3、`mcp-bridge` node/cli/license）；
- `electron-fuses-*`（fuse 前 8 字节与配置一致；第 9 字节未配置也不断言）；
- `latest-yml-matches-artifact-*`（version/path/sha512/size 一致）；
- `bundled-mcp-bridge-handshake-0.0.1`（独立运行打包内置 Node 的 `cli.mjs`，对 stub RPC URL 完成 stdio 握手与工具列表）；
- `packaged-mcp-bridge-rpc-loopback`（启动打包应用并传入 `--cotask-smoke-bridge-out`，由打包内置 `node.exe cli.mjs` 对应用主进程 loopback RPC 完成 `initialize` + `tools/call task_list`，断言含 `auditId` 且任务数 ≥1）；
- `packaged-mcp-bridge-rejects-invalid-token`（对同一 loopback RPC 端点携带无效会话令牌返回 HTTP 401）；
- `packaged-better-sqlite3-loads`（打包应用内加载 `better-sqlite3`，WAL/FTS5）；
- `update-feed-up-to-date` 与 `update-feed-up-to-date-requests`（v0.0.1 对 v0.0.1 feed 判定无需更新，确有请求）；
- `updater-cache-cleared-before-download`、`update-feed-detects-and-downloads-0.0.2`、`update-feed-requests-latest-yml-and-exe`（清缓存后从本地回环 feed 下载 v0.0.2 并校验 sha512）。

证据：`docs/evidence/m0/release-smoke.json`、`packaged-sqlite.json`、`update-up-to-date.json`、`update-downloaded.json`（探针令牌未写入证据）。未验证项见下文第 4 节 `unverifiedGaps`。

## 2. Windows 代码签名（待提供证书，M6/M7 补验）

1. 证书准备：OV/EV 代码签名证书的 `.pfx`（或 Azure Trusted Signing / 云 HSM 方案），**不要**把证书、密码、`CSC_LINK`、`CSC_KEY_PASSWORD` 写入仓库或提交历史；由用户本机环境变量或 CI secrets 注入。
2. 在 `electron-builder.yml` 增加 `win.certificateFile`（推荐读取环境变量）或依赖 `CSC_LINK` / `CSC_KEY_PASSWORD`；配置 RFC 3161 时间戳服务（如 `http://timestamp.digicert.com`）。
3. 签名覆盖：`win-unpacked/CoTask.exe`、`elevate.exe`、NSIS 卸载器、`CoTask-Setup-<ver>.exe`。electron-builder 在打包流程内完成；若手工二次签名安装包，必须重新生成 `latest.yml` 的 `sha512` 与 `size`，否则更新校验失败。启用 Fuses/asar 完整性校验后，仍需确认签名与 `EnableEmbeddedAsarIntegrityValidation` 的构建顺序兼容（以真实签名产物复验为准）。
4. 验证：
   - `signtool verify /pa /v release/v<ver>/CoTask-Setup-<ver>.exe` 与 `win-unpacked/CoTask.exe`；
   - PowerShell `Get-AuthenticodeSignature` 应显示 `Valid` 且带时间戳；
   - 更新源冒烟需在签名后的产物上重跑，`release-smoke.json` 的 `signed` 字段应改为 `true` 并记录证书主题（不记录私钥信息）。
5. 记录：签名后的 `latest.yml` 摘要、签名验证输出路径（证据放 `docs/evidence/`，不要放证书文件）。

## 3. macOS 签名与公证（未验证，缺 macOS 13+ 机器与 Apple 证书）

1. 构建机：macOS 13+（Ventura 及以上）真机或 CI runner；本仓库当前只在 Windows 11 上执行过构建与冒烟。`.github/workflows/ci.yml` 的 `macos-14` job 仅做依赖安装、verify/security/db 与构建占位检查，未实现打包/签名/公证，且该工作流尚未在本地或远端实际执行。
2. 证书：Apple Developer ID Application 证书（登录钥匙串或 CI 注入 `CSC_LINK`/`CSC_KEY_PASSWORD` 的 base64 p12）。启用 hardened runtime，按需提供 entitlements；不启用 `com.apple.security.cs.disable-library-validation` 等宽泛豁免，除非有明确最小化理由。
3. 签名：electron-builder `mac.identity` + `mac.hardenedRuntime: true`，产物为 dmg/zip 与 `latest-mac.yml`（URL 需与更新源一致）。`stage-mcp-bridge-runtime.mjs` 在非 Windows 平台会复制 `node` 运行时；macOS 需确认随包 Node 与校验签名/公证兼容。
4. 公证与 stapling：`xcrun notarytool submit --wait`（App Store Connect API key 或 app-specific password 存 CI secrets），成功后 `xcrun stapler staple`，再用 `spctl -a -vvv -t install` 验证。`gatekeeper` 校验与 `electron-updater` 的 zip 更新签名校验都要在真机验证。
5. 透明待办窗（`transparent: true`、`alwaysOnTop`、`skipTaskbar`、点击穿透 + 全局快捷键）在 macOS 13+ 的行为、多显示器与权限提示均未验证，必须纳入后续补验。
6. 产物布局：`latest-mac.yml`、dmg/zip 与 blockmap；发布前按 §1 的方式在真机用本地静态源完成一次更新下载验证。

## 4. 更新冒烟协议（M6 CLI 开关，含 M7 后补验 bridge 开关）

- 主进程 `apps/desktop/src/main/smoke-hooks.ts` 仅从 `process.argv` 解析显式开关；普通启动不会因环境变量进入冒烟路径：
  - `--cotask-smoke-sqlite-out=<file>`：运行打包 SQLite 冒烟并写出结果后退出（`release-smoke.mjs` 使用）；
  - `--cotask-smoke-db-out=<file>`：运行 DB 冒烟并写出结果后退出（`scripts/test-db.mjs` 通过 Electron 传参使用）；
  - `--cotask-smoke-update-feed=<loopback http(s) URL>` + `--cotask-smoke-update-out=<absolute dir>`：启用更新冒烟；
  - `--cotask-smoke-update-exit`：写完后退出；`--cotask-smoke-update-install`：下载后请求 `quitAndInstall(true, true)`；
  - `--cotask-smoke-bridge-out=<absolute file>`：仅打包态生效；重定向 `userData` 到探针目录旁的 `bridge-data` 并写出含 loopback RPC URL 与瞬态令牌的探针，供 `release-smoke.mjs` 完成打包应用内 bridge→主进程 RPC 回环验证后立即删除（ADR-0015）。
- 仅当 `--cotask-smoke-update-feed` 与 `--cotask-smoke-update-out` 同时提供、feed 为无凭据的 `127.0.0.1` / `localhost` / `::1` HTTP(S)、输出目录为绝对路径时才启用更新冒烟；否则忽略更新开关。`apps/desktop/src/main/update-smoke.ts` 把结果（含 `appVersion`、`feedUrl`、`status`、`events`、`newVersion`、`downloadedFile`、`error`）写入输出目录的 `update-smoke.json`（同时写 `update-events.jsonl`）。
- `electron-updater` 会把下载缓存与元数据放在 `%LOCALAPPDATA%\@cotaskdesktop-updater\`（`pending/`、`installer.exe`、`current.blockmap`、`update-info.json`）。**重复冒烟前必须清掉这些文件**，否则可能复用旧缓存而不向本地 feed 请求 exe；`tests/smoke/release-smoke.mjs` 已在下载前清理并检查 `updater-cache-cleared-before-download`。
- M7 后补验已验证：打包应用内 MCP bridge → 主进程 loopback RPC 回环（`task_list`、`auditId`、无效令牌 401），见 ADR-0015 与 `packaged-mcp-bridge-rpc-loopback` / `packaged-mcp-bridge-rejects-invalid-token`。
- 已知未验证项（`release-smoke.json` 的 `unverifiedGaps`）：
  - Windows Authenticode 签名未验证（未签名，需用户证书）；
  - Apple Developer ID 签名 + 公证 + stapling 未验证（缺 macOS 13+ 机器/Apple 证书）；
  - `quitAndInstall(true, true)` 在本环境本地尝试时进程退出但未完成安装（原因未定位，可能与本机安装位置/权限/卸载器行为有关）；
  - 手动静默安装 `/S` 曾成功安装到 `%LOCALAPPDATA%\Programs\@cotastdesktop`（旧名时期记录；改名后预期安装目录为 `@cotaskdesktop`，尚未重新打包验证），但卸载器 `Un_A.exe` 挂起，需手动清理；
  - NSIS 差分（blockmap）更新与真实 CDN/对象存储 staging 未验证；本地 feed 仅验证了版本检测与下载校验。
- 正式发布前（M7/补验）在干净的 Windows 11 虚拟机依次验证：未安装 → 安装 v0.0.1 → 通过本地/测试更新源升级到 v0.0.2 → 重启后版本为 0.0.2 → 卸载干净。

## 5. 发布前检查清单（M6/M7 门槛，当前未全部满足）

- [ ] 方案书 §8.4 全部条目通过（含 #3 两个真实 ACP Agent、#4/#6 真实三源账号、#11 签名/更新与 macOS 验证）。
- [ ] Windows 安装包与 exe 的 Authenticode 签名有效且带时间戳；`latest.yml` 与最终产物 sha512/size 一致。
- [ ] macOS 构建、签名、公证、staple 与 Gatekeeper 验证通过；透明待办窗在 macOS 13+ 实测通过。
- [ ] 干净环境安装 → 升级 → 卸载通过；更新源为计划内的测试 staging（不直连生产）。
- [ ] 性能验收的未关闭差距（见 ADR-0013 §3）有处置结论或经评审接受；崩溃自由会话率 ≥99.5% 有真实 Beta 遥测证据。
- [ ] 证据归档到 `docs/evidence/`，汇报明确区分 mock / 真实、Windows / macOS、自动 / 人工。
- [ ] 仓库中不存在证书、私钥、密码、`.env` 或任何签名凭据。
