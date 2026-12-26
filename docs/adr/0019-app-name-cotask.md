# ADR-0019：应用名称更正 CoTast → CoTask

- 状态：已接受（2026-12-26；全量重命名完成并通过门禁；已合并 main（`14dcd5a`）并完成主线复跑；独立审查 P3 1 项已修复；不移动里程碑 tag、不改变带缺口里程碑与 RC 缺口结论，不构成可发布结论）
- 相关：方案书 V1.2、ADR-0001（内部包 scope 原记录 `@cotast/*`）、`README.md`、`docs/user-guide.md`、`docs/install.md`、`docs/privacy.md`、`docs/sdk.md`、`docs/plan/m7-acceptance-matrix.md`、`docs/release/release-checklist.md`、`docs/release/signing-runbook.md`、`.github/workflows/ci.yml`、`pnpm-lock.yaml`

## 背景

应用名称应为 **CoTask**，但自初始提交（`fce5b88`）起，方案书 V1.2 项目代号、README、UI 文案、npm 包 scope、appId、自定义协议、环境变量、数据库与备份文件名、打包可执行文件/安装包名等被统一误写为 **CoTast**。若不纠正，错误名称会继续扩散到代码、打包产物、自动化与文档。

## 决策

### 1. 品牌与用户可见名称

`CoTast` → `CoTask`：方案书 V1.2（项目代号、修订注记、产品命名与图标决策）、README、用户指南/安装/隐私/插件 SDK/发布检查表/签名 Runbook、侧边栏品牌名与窗口标题、引导向导、会话/智能体/收件箱文案中的产品名、托盘 tooltip 与退出菜单、退出确认弹窗、系统通知默认标题、上下文包标题 `# CoTask 上下文包`、LLM 任务草稿解析 system prompt、ACP `clientInfo`（`DEFAULT_CLIENT_INFO.name` / `APP_NAME`）、主进程日志前缀 `[cotask]`、对比度脚本输出。

### 2. 技术标识（全量重命名）

- **npm 包与 scope**：`@cotast/*` → `@cotask/*`。涉及根包 `cotask`、`@cotask/desktop`、`@cotask/core`、`@cotask/ui`、`@cotask/acp-host`、`@cotask/mcp-bridge`、`@cotask/session-import`、`@cotask/plugin-sdk`、`@cotask/plugin-zentao`、`@cotask/plugin-feishu-bitable`、`@cotask/plugin-github-issues`、`@cotask/contract-tests`、`@cotask/security-tests`、`@cotask/e2e`、`@cotask/perf-tests`、`@cotask/mock-acp-agent`、`@cotask/mock-services`；全部 import、tsconfig/vitest 配置、根 `package.json` 脚本、`pnpm --filter` 与 CI 同步。`pnpm-lock.yaml` 通过离线 `pnpm install` 重算，仅 15 处 workspace importer 键变化，外部依赖版本无变化。
- **应用标识与协议**：appId 与 `app.setAppUserModelId` `com.cotast.app` → `com.cotask.app`；`app.setName('CoTask')`；自定义协议 `cotast:` / `cotast://app` → `cotask:` / `cotask://app`（`APP_SCHEME`、`APP_ORIGIN`、信任校验、CSP/导航守卫与 E2E 同步）。
- **运行时文件与存储键**：数据库 `cotast.db` → `cotask.db`；备份前缀 `cotask-<date>-daily.db`、`cotask-<timestamp>-<kind>.db`；用量导出 `cotask-usage-summary-<range>.csv`、`cotask-model-prices.json`；渲染层 localStorage 键 `cotask.appearance.v1`；会话导入去重键前缀 `cotask:import:v1`；数据库类型/函数名（`CoTaskDb`、`CotaskMcpServerConfig` 等）。
- **环境变量、MCP 桥与 CLI**：`COTAST_*` → `COTASK_*`，含 `COTASK_DATA_DIR`、`COTASK_LLM_BASE_URL/API_KEY/MODEL/TIMEOUT_MS`、`COTASK_SMOKE_REUSE_RELEASE`、`COTASK_RELEASE_DIR_V*`、`COTASK_BUILD_VERSION`、`COTASK_EVIDENCE_DIR`、`COTASK_MOCK_SERVICES_URL`、`COTASK_WIDGET_STATE_PATH`、`COTASK_PLUGIN_HOST_TEST_MODE`、`COTASK_RPC_URL`、`COTASK_SESSION_TOKEN`；MCP 桥 server name `cotask`、CLI bin `cotask-mcp-bridge`、RPC 请求头 `x-cotask-session-token`（含脱敏规则）；打包态冒烟 CLI 开关 `--cotask-smoke-{db,sqlite,update,bridge}-*`；测试夹具/临时目录命名（`cotask-e2e-*`、`cotask-mock-acp-agent`、`cotask-demo` 等）同步。
- **打包与更新**：`productName`/`shortcutName` `CoTask`、版权声明、可执行文件 `CoTask.exe`、安装包 `CoTask-Setup-<version>.exe`、electron-updater 缓存目录 `%LOCALAPPDATA%\@cotaskdesktop-updater\`、用户数据目录 `%APPDATA%\CoTask`、CI 产物 `cotask-windows-release` 及上传路径。
- **测试与视觉基线**：单测/契约/安全/E2E/性能/冒烟脚本的期望字符串与夹具名同步更新；10 张页面视觉基线（8 张原型/会话页面 + 2 张统计状态，均含侧边栏品牌名）因品牌末字母 t→k 与页面内提及产品名而重新生成（初跑差异 23–498 像素，报告 ratio 0.01，仅限品牌相关文本；待办窗基线无品牌名，未变化）。

### 3. 保留的历史记录（不重写）

- `docs/adr/0001`–`0018`、`docs/plan/status.md`、`docs/plan/m0-mock-matrix.md`、`docs/evidence/m0/*` 以及被 gitignore 的 `release/` 下既有产物保持旧名（`CoTast` / `cotast` / `COTAST`）与当时实际命令、路径、结果；其中出现的旧 scope、环境变量、CLI 开关与 `CoTast.exe` 等均视为历史名称。ADR-0001 第 4 条记录的内部包 scope 由本文变更为 `@cotask/*`。
- 图标仍在设计中，未纳入本次重命名：`apps/desktop/resources/icon.png`（本地已修改）与 `apps/desktop/src/renderer/favicon.svg`（本地已修改，含 `aria-label="CoTast"`），以及未跟踪的 `icon-v1..v3.png`、`favicon-v2.svg`；待图标定稿时一并更新 SVG 的 `aria-label`。
  - 后续（2026-12-26）：上述图标文件已单独提交（`apps/desktop/resources/icon.png`、`icon-v1..v3.png`、`apps/desktop/src/renderer/favicon.svg`、`favicon-v2.svg`），两个 SVG 的 `aria-label` 已同步为 `CoTask`；图标设计仍为暂定，最终视觉以定稿为准。
- 本次不重新打包、不重跑 `m0:smoke` / release 冒烟（按当时决定保留历史产物与证据）；下次 `package:win` 与冒烟将按新名称产出并重写证据文件。在此之前，打包证据仍是 CoTast 时期（commit `bc43c62` 及之前）的结果。

### 4. 兼容性影响

应用尚未发布（mock-first，无真实用户数据、无已发布 npm 包）：不提供旧数据目录、旧数据库/备份、旧 localStorage 键、旧协议或旧环境变量的迁移/兼容层。本机遗留的 `%APPDATA%\CoTast`、旧 `cotast.db`、旧 `%LOCALAPPDATA%\@cotastdesktop-updater\` 与 `release/v*` 产物需手动清理或重新打包。`@cotask/plugin-sdk@1.0.0` 的许可证与仓库归属仍待确认（结论不变）。未移动 `milestone-m0`…`milestone-m7`；§8.4 #3/#11 等 RC 阻塞项不变，不得打 `v1.0.0-rc.1`。

## 验证结果（2026-12-26，分支 `chore/rename-cotask`）

- `corepack pnpm verify`：通过（typecheck/lint；contrast 79 enforced pairs / 4 waived / 0 failure；vitest 81 文件 **652 项**；契约 2 文件 8 项；递归构建）。
- `corepack pnpm test:security`：12 文件 **80 项**通过。
- `corepack pnpm test:db`：通过（备份/数据库断言使用新名 `cotask-20261225-daily.db` 等）。
- `corepack pnpm --filter @cotask/mock-acp-agent test`：5 文件通过。
- `corepack pnpm stage:bridge`：`STAGE_MCP_BRIDGE_OK`（打包桥运行时就绪）。
- `corepack pnpm test:visual`：初跑 10 项因品牌文本变化失败；`--update-snapshots` 更新后复跑 **11/11** 通过。
- `corepack pnpm test:e2e`：**33/33** 通过（3.7m）。
- `corepack pnpm perf`：**8 项**通过（后端 4 + 桌面 4；回放导入 1,116ms / p95 16.9ms、ACP 上屏中位数 8.5ms / 最大 18ms、10k 滚动 60.01fps、待办窗空闲创建中位数 507ms、严格 workingSetSize 678.96/1547.29MB 等；既有 §7.2 差距结论不变）。
- 未重跑：`m0:smoke`、`package:win`、release 打包冒烟（见决策第 3 节）。
- 独立代码审查：P0/P1/P2 0 项，P3 1 项已修复——`docs/release/signing-runbook.md` 把两处历史事实（`%LOCALAPPDATA%\Programs\@cotastdesktop` 安装位置、既有 `release/` 产物名）误替换为新名；已恢复旧名并标注「旧名时期」，同时为 §1.2 历史冒烟结果加注「保留旧名与旧 CLI 开关原样」。

主线复跑（`main` 合并提交 `14dcd5a`，合并树与分支提交 `a99197e` 一致）：

- `corepack pnpm verify`：通过（typecheck/lint；contrast 79 enforced pairs / 4 waived / 0 failure；vitest 81 文件 652 项；契约 2 文件 8 项；递归构建）。其余门禁（安全、DB、mock ACP、视觉、E2E、perf、`stage:bridge`）在树内容完全一致的分支提交上通过，未在主线重复执行。
