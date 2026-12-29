# CoTask 安装与构建指南（M7 内测版）

> 当前仅验证 Windows 11 x64 源码运行与**未签名** NSIS 本地冒烟产物；未验证签名安装包、macOS 构建、真实 staging 自动更新。发布前检查见 `docs/release/release-checklist.md`，签名/公证/更新细节见 `docs/release/signing-runbook.md`。

## 1. 环境要求

- Windows 11 x64（已验证）；macOS 13+ 为计划支持，本阶段未构建/验证；Linux 未在支持矩阵内。
- Node.js **24.16.0**（仅在仓库内用 corepack 管理的 pnpm，避免混用全局 pnpm）。
- pnpm **12.30.1**（通过 `corepack pnpm ...` 调用）。
- 可选：Python 与 MSVC 构建工具（仅在重新编译 `better-sqlite3` 原生模块时需要）。

## 2. 从源码安装与运行

```bash
corepack pnpm install
corepack pnpm build
corepack pnpm --filter @cotask/desktop dev
```

仅运行已构建产物：

```bash
corepack pnpm --filter @cotask/desktop preview
```

开发/隔离测试可使用环境变量 `COTASK_DATA_DIR=<绝对路径>` 指定数据目录（仅未打包构建生效，打包应用忽略）。

## 3. 常用质量与验证命令

| 命令 | 作用 |
|---|---|
| `corepack pnpm verify` | 类型检查 + lint + 对比度审计 + 单测 + 契约测试 + 递归构建 |
| `corepack pnpm test:security` | 安全测试（CSP/IPC/路径/出网/凭据/脱敏/引导/命令解析） |
| `corepack pnpm test:db` | SQLite 迁移、WAL/FTS5、回放与聚合 DB 测试 |
| `corepack pnpm test:e2e` | Playwright Electron 端到端 |
| `corepack pnpm test:visual` | 视觉基线（Windows 11 基线） |
| `corepack pnpm perf` | 后端 100k 聚合/回放与桌面启动/待办窗/内存基准 |
| `corepack pnpm m0:smoke` | 六项 mock 冒烟（acp/mcp/plugins/session/widget/release） |
| `corepack pnpm package:win` | 构建未签名 Windows NSIS 安装包到 `release/` |

## 4. 打包与本地更新（当前能力）

- 构建产物：`release/v<version>-rN/CoTask-Setup-<version>.exe`、`latest.yml`、blockmap 等；`release/` 在根目录被 gitignore。
- 打包配置：`asar` + `asarUnpack` `better-sqlite3`；Electron Fuses 禁用 `RunAsNode`/`NODE_OPTIONS`/`--inspect`，启用 `EnableEmbeddedAsarIntegrityValidation` 与 `OnlyLoadAppFromAsar`（第 9 字节未配置/未断言，详见 ADR-0013）；NSIS 采用向导式安装（`oneClick: false` + `allowToChangeInstallationDirectory: true`），安装时可选择安装目录，默认当前用户安装路径为 `%LOCALAPPDATA%\Programs\CoTask`。
- 更新源：应用内「检查与更新」以 GitHub Releases（`https://github.com/lucky-yc/co-task/releases`）为更新源，通过 GitHub Releases API 检测版本、按平台下载安装包并校验 GitHub 提供的 sha256 digest，下载后由用户显式点击启动安装程序；可在设置中开启「接受Beta版本」以接收 Beta 预发布版本。`electron-builder.yml` 的 publish 配置同步为 GitHub provider（`lucky-yc/co-task`）；开发环境不发起更新请求，本地发布冒烟（`update-smoke`）仍通过显式本地 feed 执行。
- 本地发布冒烟：`node tests/smoke/release-smoke.mjs`（或 `corepack pnpm m0:smoke -- --only=release`）验证未签名 NSIS 产物、Fuses、打包 SQLite、打包内置 bridge 独立握手、打包应用内 bridge→主进程 RPC 回环（含无效 token 401）、本地 feed 版本检测与下载校验；最近一次 17/17 通过（`v0.0.1-r8`/`v0.0.2-r7`，ADR-0015），证据在 `docs/evidence/m0/`。
- 未验证：Authenticode 签名与时间戳、`quitAndInstall` 实际升级安装、卸载器、NSIS 差分更新、真实 CDN/staging、Apple Developer ID 签名/公证/stapling、macOS 13+、向导式安装界面人工点选安装路径（仅校验打包日志与生成脚本启用 assisted 安装分支）。

## 5. 签名与发布步骤（待外部输入）

1. 准备 Windows 代码签名证书（带时间戳）与 Apple Developer ID / 公证凭据；**不要将证书、私钥、`.env` 或密码提交到仓库**（`.gitignore` 已忽略 `*.pfx/*.p12/*.pem/*.key`）。
2. 按 `docs/release/signing-runbook.md` 完成 Windows 签名、macOS 构建/签名/公证、staging 更新源配置。
3. 在干净 Windows 11 虚拟机验证：安装 → 升级 → 重启版本确认 → 卸载；在 macOS 13+ 验证构建、Gatekeeper 与待办窗。
4. 逐项签署 `docs/release/release-checklist.md`；只有 §8.4 全部通过后才可打 `v1.0.0-rc.1`。

## 6. 数据、升级与卸载

- 数据目录：Windows 默认 `%APPDATA%\CoTask`（数据库、`backups/`、日志/状态）；卸载器配置 `deleteAppDataOnUninstall: false`，卸载不删除用户数据，如需清除请手动删除数据目录。
- 本地更新缓存：应用内下载的安装包缓存于系统临时目录下的 `cotask-updates/`（Windows 为 `%TEMP%\cotask-updates`）；electron-updater 冒烟缓存位于 `%LOCALAPPDATA%\@cotaskdesktop-updater\`，重复冒烟前需清理（发布冒烟脚本会自动清理并校验）。
- 卸载：使用安装目录下的卸载器或 Windows「应用和功能」；已知当前未签名版本在本地冒烟中出现过卸载器挂起（见 signing-runbook），正式发布前需在干净环境复验。

## 7. 故障排查

| 现象 | 处理 |
|---|---|
| 主窗口只读/数据库不可用 | 检查数据目录权限与磁盘空间；应用会进入只读并提示，不会覆盖数据 |
| 模型未生效 | 同时设置 `COTASK_LLM_BASE_URL`、`COTASK_LLM_API_KEY`、`COTASK_LLM_MODEL` 并重启；未配置时使用本地降级草稿 |
| Agent 无法添加/探测失败 | 使用绝对路径或当前工作目录可解析的命令；不要使用 shell 管道/`&&`；查看智能体页错误信息（已脱敏） |
| 数据源同步失败 | 检查地址是否在插件出网白名单与配置 URL 之内；私网/链路本地/云元数据始终被阻止；回环需显式允许（仅测试/本地 mock 场景） |
| 待办窗点击穿透后点不到 | 使用全局快捷键（`Ctrl/Cmd+Shift+Space`，回退 `Alt+Shift+Space` 等）或托盘菜单恢复 |
| 打包应用不识别 `COTASK_DATA_DIR` | 设计如此：该变量仅在未打包构建生效 |
