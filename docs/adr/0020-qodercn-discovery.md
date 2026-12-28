# ADR-0020：Qoder CN 外部智能体发现、安装指引与只读更新检测

- 状态：已接受（2026-12-26；M8 紧急任务；范围仅 `qoder-cn` 单个外部智能体；WorkBuddy/CodeBuddy 与自定义智能体暂缓）
- 相关：批准计划 `windy-crest-perch.md`、ADR-0021、`docs/plan/status.md`、`docs/plan/m8-verification-matrix.md`、`docs/privacy.md`

## 背景

紧急任务要求自动发现本机外部智能体、在启动时提示更新、对未安装的用户展示安装指引，并优先接入 Qoder CN（`qodercn` / 原生 `qoderclicn`）的真实 ACP。官方没有“仅检查更新”命令（`qodercn update` 会实际安装），且 Windows 官方安装脚本生成的 `.cmd` 包装器需要 shell/PowerShell 转调，直接执行会扩大命令注入面。本机实测为 npm 全局 `qodercn@1.2.6`（包 `@qodercn-ai/qoderclicn`，入口 `bundle/qodercn-npm-dispatcher.cjs`），`qodercn status -o json` 顶层字段包含 `logged_in`、`version`、`username` 等。

## 决策

### 1. 单 provider 注册表
- 仅在主进程注册 `qoder-cn`。静态元数据（名称、文档、安装/更新命令、候选可执行名、npm 包名、ACP 参数 `--acp`）保存在代码中，不做远程下载。
- 外部 Agent 使用确定性 ID `external:qoder-cn`，复用现有 `agents`/`agent_permissions` 表；首次检测成功时 upsert，禁用只置 `enabled=false`，卸载后保留行并提示，不删除历史会话关联。
- 新表 `external_agents` 持久化检测结果、启动器 JSON、登录状态、更新检查结果与最后错误（迁移 `0004`）。

### 2. 定位优先级与安全解析
1. 用户手动覆盖路径（保存在本机 settings，可重置）；
2. 环境变量 `QODERCN_CLI_BIN`（仅当为允许的启动器形态）；
3. 原生可执行文件：PATH 与配置目录（`~/.qoder-cn/bin`、`%APPDATA%/.qoder-cn/bin` 或 `QODERCN_CONFIG_DIR/bin`）中的 `qoderclicn(.exe)`、`qodercn(.exe)`，其中 Windows 优先原生 `.exe`；
4. Windows PATH 中 npm shim `qodercn.cmd`（或 `qoderclicn.cmd`）。
- Windows 只接受原生命令或严格匹配 npm cmd-shim 模板的 shim；不执行需要 PowerShell/shell 的官方 `.cmd` 包装器，识别到则状态 `unsupported` 并引导选择原生 `.exe`。
- npm shim 严格解析：匹配模板并提取相对 JS 入口，`realpath` 后必须位于同一 npm 前缀的 `node_modules/@qodercn-ai/qoderclicn/` 内；校验 `package.json.name` 为 `@qodercn-ai/qoderclicn`、入口存在且在包目录内。任何不匹配（自定义 `.cmd`、包名不符、越界、入口缺失）→ `unsupported`，绝不回退 shell。
- 启动始终使用 `spawn(command, argv, { shell: false })`：原生 exe 直接执行；npm shim 转为 `node <entryJs>`（优先 PATH 中绝对 `node.exe`，否则 `process.execPath` + `ELECTRON_RUN_AS_NODE=1`）。
- 非 Windows 候选 `qoderclicn`/`qodercn` 需可执行并通过 `--help` 校验（退出码 0、未超时且输出包含 `qoder` 标识，不依赖 shell）；未通过则跳过该候选且 `unsupported`，不执行 `--version`/`status`。

### 3. 探测防护与状态读取
- 固定 argv `['--version']` 与只读 `['status', '-o', 'json']`；3 秒超时；stdout/stderr 各 4KB 上限；剥离敏感环境变量（复用 `@cotask/acp-host` 的 `buildSanitizedEnv`；ADR-0027 起统一经 `buildSanitizedCommandEnv` 过滤敏感项并保留非敏感 `QODERCN_*` 配置，使受控 `QODERCN_CONFIG_DIR` 等在探测/登录子进程中生效）；cwd 使用受控的应用缓存目录（运行时 `dataDir/cache/external-agents`，检测器支持 `COTASK_DATA_DIR` 与 `COTASK_EXTERNAL_AGENTS_CACHE_DIR` 回退）；POSIX 下以独立进程组（`detached`）启动，超时/取消时终止进程树。**探测工作目录不可创建/不可用时失败关闭**：不派生子进程（不回退到继承的进程 cwd），检测结果为 `unsupported` 且无启动器。
- 从 `--version` 输出解析 semver；无法解析时记录错误但不伪造版本。登录状态仅从 `status -o json` 解析 `logged_in` 布尔值；**不读取、不保存、不输出 `username`/`email` 等账号展示名（`accountLabel` 恒为空）**，不读取 `~/.qoder-cn/.auth/` 凭据内容（ADR-0027 起退出登录仅按精确路径删除凭据文件，同样不读取内容）；status 失败降级为 `loggedIn=null`，不阻塞检测。检测过程抛异常时状态记录为 `unsupported`（无启动器），不会把失败标记为已安装。
- 检测结果写库并广播；手动“重新检测”单飞 + 5 秒冷却；启动后延迟异步检测一次，不阻塞首屏。异步检测、更新检查与 ACP 验证写库前均读取最新记录合并状态，并按目标配置/路径丢弃过期结果，避免覆盖并发的启用切换或路径覆盖。

### 4. 更新检测（只读提示，不自动更新）
- 每进程首屏就绪后延迟约 3 秒自动检查一次，也可手动触发。
- 仅当安装渠道确认为 npm（严格 shim 解析命中预期包）时，`GET https://registry.npmjs.org/@qodercn-ai/qoderclicn/latest`（固定 URL、无凭据、5 秒超时、2KB 响应上限），解析 `version` 并与已安装版本做 semver 比较，结果为 `up_to_date | update_available | unknown | check_failed`。仅 E2E 测试夹具在 `COTASK_E2E=1` 且目标为回环 HTTP（无凭据）时可通过 `COTASK_QODERCN_UPDATE_URL` 指向本地更新服务；生产路径始终使用固定 registry URL。
- 原生/手动/未知渠道返回 `unknown`，展示可复制的手动更新命令与官方文档。
- 永不执行安装/更新命令；网络失败映射为 `check_failed` 提示，不阻断 UI、不自动重试。

### 5. 安装指引与 IPC/UI
- 未安装时展示官方脚本命令（Windows PowerShell `irm https://static.qoder.com.cn/qoder-cli-cn/install.ps1 | iex`；macOS/Linux `curl -fsSL https://static.qoder.com.cn/qoder-cli-cn/install.sh | bash`）与 npm 备选 `npm install -g @qodercn-ai/qoderclicn`，每行可复制并附官方文档链接。
- 新增 IPC：`externalAgents:list/detect/checkUpdates/setEnabled/setExecutablePath/resetPath/verify`，全部限制为主窗口受信帧；设置路径/启用状态仅主进程改库。ADR-0027 起新增 `checkLogin/startLogin/cancelLogin/getLoginState/logout/openLoginUrl` 与 `loginEvent` 广播，同样仅主窗口可调用。
- `AgentsPage` 新增「外部智能体」页签，明确文案“仅检测与提示更新，不会自动安装或升级”。（后续变更见 ADR-0025：外部智能体设置已迁入「设置 → 智能体 → 外部智能体」，`AgentsPage` 不再保留该页签。）

## 影响与取舍
- 兼容官方原生二进制与 npm 全局安装；不支持 shell 包装器，牺牲极少见安装方式换取无 shell 注入面。
- 更新检测仅 npm 渠道可自动比对，原生渠道诚实显示“无法自动检查”，不伪造新版本。
- 不修改现有 Agent 手动命令行为；外部 Agent 仅多出一个确定性行和检测表。

## 验证
- 单元/安全测试：定位优先级、shim 正常/伪造包名/路径越界/缺失入口/非模板 `.cmd`、敏感环境剥离、超时/输出上限、semver、status 解析与降级、更新比较与非 npm `unknown`、从不调用 update/install。
- 真机证据见 `docs/evidence/m8/real/`；mock 证据见 `docs/evidence/m8/mock/`。
