# ADR-0028：多外部智能体接入（WorkBuddy 国内版与 Doubao CLI）

- 状态：已接受（2026-12-28；M8 增量；在 ADR-0020/0021/0025/0027 基础上扩展为 3 个外部智能体提供方：`qoder-cn`、`workbuddy`、`doubao`）
- 相关：ADR-0020、ADR-0021、ADR-0025、ADR-0027、`docs/privacy.md`、`docs/user-guide.md`、`docs/plan/status.md`、`docs/plan/m8-verification-matrix.md`、`docs/evidence/m8/mock/README.md`

## 背景

CoTask 已通过 ACP v1 接入 Qoder CN，并具备外部智能体检测、更新只读提示、设置页卡片、运行设置与显式登录/退出登录能力（ADR-0020/0021/0025/0027）。本次需要在独立分支 `feat/external-agents-workbuddy-doubao` 上将两个新的外部智能体接入同一框架：

1. 腾讯 WorkBuddy（CodeBuddy CLI 国内版，npm 包 `@tencent-ai/codebuddy-code`，调研版本 2.192.0）；
2. 字节豆包 Doubao CLI（npm 包 `@bytedance/doubao-cli`，调研版本 2.42.1）。

关键约束：CodeBuddy CLI 必须走**国内版**环境、国内登录链接与国内凭据路径，不能落到国际版 `codebuddy.ai`；两个 CLI 都必须保持 argv-only、无 shell、环境净化、受控工作目录、超时与进程树清理；不自动安装/升级；不读取或展示账号信息与凭据内容；Doubao 登录必须为终端扫码/交互登录，不提供 HTTPS 登录链接；绝不传递 `--yolo`、`--dangerously-skip-permissions`、`--permission-mode bypassPermissions`、`--dangerously-bypass-approvals-and-sandbox`、`-y` 或 `CODEBUDDY_IS_SANDBOX=1`；绝不执行 `codebuddy update` / `doubao update` / `--service-stop`，也不信任 `CODEBUDDY_ACP_SERVER_BIN`。

## 决策

### 1. 提供方注册表与契约扩展
- `packages/core/src/external-agents.ts` 将 `EXTERNAL_AGENT_PROVIDER_IDS` 扩展为 `['qoder-cn', 'workbuddy', 'doubao']`，新增 `loginMode: 'browser' | 'terminal'`、`logoutMode: 'delete_credentials' | 'cli'`、`loginCommand`、`logoutCommand` 字段，严格 DTO 校验不允许意外字段。
- `apps/desktop/src/main/services/external-agents/registry.ts` 为三个提供方定义名称、说明、npm 包名/入口、npm shim 名、原生二进制名、配置目录、环境变量覆盖名、版本校验模式、安装指引、更新命令提示、登录/退出模式与登录/退出命令。WorkBuddy 使用国内文档链接 `https://cnb.cool/codebuddy/codebuddy-code` 与 `https://cnb.cool/codebuddy/codebuddy-code/-/blob/main/docs`；Doubao 使用 npm 包页面 `https://www.npmjs.com/package/@bytedance/doubao-cli`；安装命令 `npm install -g @bytedance/doubao-cli --foreground-scripts`。
- 新增 `externalAgentProviderEnv(providerId)`：
  - `workbuddy`：`CODEBUDDY_INTERNET_ENVIRONMENT=internal`、`CODEBUDDY_INTERNET_ENVIROMENT=internal`（兼容历史拼写）、`CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT=internal`，并显式置空 `CODEBUDDY_ACP_SERVER_BIN`（不信任外部覆盖该二进制路径）与 `CODEBUDDY_IS_SANDBOX`（避免宿主环境透传为 `1`）；
  - `doubao`：`{}`（不设置 `DOUBAO_CLI_ACP_LOGIN`：真实 CLI 2.42.1 实测该变量会把 `--acp` 切到终端扫码登录模式并以退出码 3 报 `auth_unavailable`，即使是已登录账号）；
  - `qoder-cn`：`{}`。
- 该提供方环境并入所有相关进程：`buildProviderCommandSpec` / `buildProviderAcpSpawnSpec`（ACP 启动与 WorkBuddy 登录）、检测与登录状态/退出探测、`SessionManager.spawnHostFor` / `probeAgent` / `listAgentModels`、`SessionSyncService.spawnHost`。用户环境中的敏感变量仍按既有环境净化规则过滤。

### 2. ACP Host 认证面扩展
- `packages/acp-host` 新增 `AcpHostSession.authenticate(methodId, options?)`、`authStatus(options?)`、`logout(options?)` 与通配通知监听 `onAgentNotification(listener)`，并导出 `AcpAgentNotification`、`AcpAuthStatus`、`AcpAuthState` 类型。
- `authStatus()` 仅保留 `state`，将未知值规范化为 `unknown`，显式丢弃响应中的账号列表与 `_meta`（包括 `codebuddy.ai/userinfo` 等）字段；`authenticate('')` / 空白 methodId 直接拒绝；通知监听器异常被隔离，不影响其他监听器与协议分发。
- 本节能力为通用 ACP 扩展，mock ACP Agent 通过 opt-in 环境变量提供对应认证/状态/退出行为与通知，供单测与 E2E 使用。

### 3. WorkBuddy（CodeBuddy CLI 国内版）
- **启动器与检测**：复用 provider 感知检测器，严格校验 npm shim（`.cmd` 模板或包内入口脚本真实路径与 `package.json` 包名一致），支持无扩展名 Node shebang 入口（`bin/codebuddy`）并校验扩展名/包归属；拒绝包外脚本与伪造 shim，不回退 shell。支持 `CODEBUDDY_CLI_BIN` 与设置页手动路径覆盖/恢复自动。
- **ACP 与登录/退出模式**：
  - `loginMode=browser`、`logoutMode=cli`。登录通过启动 `[...launcher.args, '--acp']` 的 ACP 会话完成：`initialize` 后查找 `id === 'internal'` 的认证方法（国内微信登录）并调用 `authenticate('internal')`；监听通知 `_codebuddy.ai/authUrl`，仅读取并规范化 `params.authUrl`，其余字段（尤其 `_meta` / 账号信息）全部丢弃。
  - 登录链接白名单：必须为 `https:`、无用户名/密码、无自定义端口、长度 ≤4096；主机仅允许精确匹配 `copilot.tencent.com`、`staging-copilot.tencent.com`、`www.codebuddy.cn`、`staging.codebuddy.cn`、`www.workbuddy.cn`、`staging.workbuddy.cn`，或匹配 `/^test[a-z0-9-]*\.(?:workbuddy\.cn|codebuddy\.cn)$/` 的测试子域；拒绝 `.ai` 域、HTTP、带端口/用户信息、任意其他子域。未获允许链接前不展示任何输出；不自动拉起浏览器，用户显式点击「打开登录页面」时主进程再次按同一白名单校验后打开。
  - 登录沿用统一状态机（`idle/starting/waiting/succeeded/failed/cancelled`）、单飞、10 分钟超时、取消/退出登录/应用退出时终止进程树、epoch + targetIdentity 丢弃过期结果；收尾探测期间（登录进程结束后的状态探测窗口）取消、退出登录或销毁服务会递增 epoch 并清除 `starting`/`waiting` 状态与旧登录链接，探测返回后不再写库或发事件；结束后重新探测登录状态并更新记录。
  - 退出登录优先通过包内认证服务执行 ACP `logout`，全部认证服务失败时回退为删除精确凭据文件；删除/操作后立即重新探测并如实提示仍已登录或无法确认。
- **包验证与认证服务解析**（`workbuddy-acp.ts`）：仅接受真实路径位于 `@tencent-ai/codebuddy-code` 包根内、`package.json` 包名匹配且文件大小 ≤64KB 的启动器；解析候选顺序为包内 `harness/bin/agent-harness-node.mjs --acp-version v1`，再回退 `bin/codebuddy-acp-server`，均要求 realpath 仍在包根内；使用受控缓存 cwd、净化环境（合并提供方国内环境）、显式声明 `elicitation: { form: {}, url: {} }` 能力并安全拒绝 elicitation/权限请求，超时 5s（退出 8s）。探测与退出会按顺序尝试候选：解析失败或运行期失败（启动/`initialize`/`authStatus`/`logout` 失败或状态未知）都会继续尝试下一个候选，全部不可用或失败后才回退文件路径。
- **凭据路径**（`workbuddy-credentials.ts`）：基础目录按平台解析——Windows `<home>/AppData/Local/CodeBuddyExtension`、macOS `<home>/Library/Application Support/CodeBuddyExtension`、Linux `<home>/.local/share/CodeBuddyExtension`；认证目录为 `<base>/Data/Public/auth`，默认认证文件 `Tencent-Cloud.coding-copilot.info`，并识别 `${authFile}.logged-out` 标记与 `${authFile}.logout-origin.json`。`CODEBUDDY_AUTH_FILE_PATH` 仅在为绝对路径、basename 匹配 `^[A-Za-z0-9._-]+\.info$`、不是 `workbuddy-desktop.info`、父目录严格等于预期认证目录时生效，否则忽略并回退默认。CoTask 只探测文件存在/标记，绝不读取凭据内容，绝不触碰同目录既有 `workbuddy-desktop.info` 或其他文件；退出文件回退只精确删除上述三个路径。
- **文件登录态探测**：`.logged-out` 标记存在 → 未登录；认证文件不存在 → 未登录；认证文件存在且无标记 → 已登录；stat 出错 → 未知。优先使用 ACP `auth/status`（`authenticated`/`not_required` → 已登录，`unauthenticated` → 未登录，其他/失败 → 未知），依次尝试 harness 与 wrapper；全部不可用或返回未知时回退文件探测。

### 4. Doubao CLI
- **启动器与检测**：严格解析 `@bytedance/doubao-cli` npm shim 与包内 `scripts/run.cjs`（校验 realpath 与包名），支持 `DOUBAO_CLI_BIN` 与手动路径覆盖；版本探测使用固定 `--version`，输出仅解析 semver。
- **登录态检测**（`probeDoubaoLoginStatus`）：运行 `[...launcher.args, 'auth', 'status']`，仅依据退出码判定——`0` 为已登录、`4` 为 `login_required`（未登录）、超时/其他退出码为未知；**不解析、不记录、不暴露 stdout/stderr 原始输出**（输出上限 4KB，仅丢弃）。探测使用受控 cwd、净化环境、无 shell（不设置 `DOUBAO_CLI_ACP_LOGIN`）。
- **登录模式**：`loginMode=terminal`，CoTask 不启动 `doubao login`、不提供登录链接（`normalizeAllowedExternalAgentLoginUrl('doubao', ...)` 恒为 `null`）；`startLogin` 返回固定 `CONFLICT` 中文提示“请在终端运行 doubao login 完成登录”；设置页显示禁用态“终端登录”按钮与终端命令提示，用户手动完成登录后点击「检测登录状态」刷新。`loginCommand='doubao login'`、`logoutCommand='doubao logout'`。
- **退出登录**：`logoutDoubaoAccount` 运行固定 argv `[...launcher.args, 'logout']`（5s 超时、输出丢弃），仅退出码 `0` 视为成功；失败返回固定中文错误且不回显 CLI 输出。成功后重新探测登录状态并如实提示仍已登录/无法确认。
- **ACP 启动**：固定追加 `--acp`，不设置 `DOUBAO_CLI_ACP_LOGIN`；绝不调用 `update`、`--service-stop` 或任何安装/权限绕过参数。

### 5. 更新提示与认证提示
- 更新检查保持只读 npm `latest` GET（5s 超时、2KB 上限、拒绝重定向），按提供方使用各自固定 registry URL：`@qodercn-ai/qoderclicn`、`@tencent-ai/codebuddy-code`、`@bytedance/doubao-cli`；仅 npm 通道联网比较，原生/手动/未知通道返回 `unknown`；只展示手动升级命令，绝不自动执行 `qodercn update` / `codebuddy update` / `doubao update`。
- 认证错误提示按提供方区分：Qoder CN 保留 `qodercn login` 提示；WorkBuddy 指引前往「设置 → 外部智能体」点击登录；Doubao 指引在终端运行 `doubao login`。预检（preflight）对未登录状态按 `loginMode`/`loginCommand` 给出对应中文指引。

### 6. 设置页与静态可安装目录
- `ExternalAgentsSettings` 展示三个提供方卡片；每个已安装提供方展开后均有登录状态条、检测登录状态、按 `loggedIn` 显示「退出登录」或登录操作（浏览器登录为「登录」，Doubao 为禁用态「终端登录」+ 终端提示），Details 区域按提供方显示登录命令/登录方式；退出确认弹窗按 `logoutMode` 区分“仅删除凭据文件”与“调用 CLI 退出（WorkBuddy 必要时回退精确文件删除）”，均提示环境变量凭据无法清除、已运行会话需重启。
- 静态可安装目录移除已接入的 WorkBuddy，保留 6 项静态目录（Codex、Cursor、OpenCode、Pi、DeepSeek Harness、Antigravity，标注“待接入”）；目录说明动态列出当前检测到的已接入提供方名称。Doubao 从一开始就不在静态目录中。
- 视觉回归基线（Win32）因新增提供方卡片与目录文案刷新并人工检查。

## 影响与限制
- 真实 WorkBuddy/CodeBuddy 国内账号与真实 Doubao 账号的登录、退出与 ACP 会话未在自动化或证据中执行；本次自动化使用隔离 `HOME`/`APPDATA`/`LOCALAPPDATA` 的本地夹具模拟 CLI 与状态化凭据/登录流程，不触碰宿主机既有 `CodeBuddyExtension` 目录或真实 `workbuddy-desktop.info`。
- 真实 CLI 的国内环境变量优先级（`CODEBUDDY_INTERNET_ENVIRONMENT` > 历史拼写 `CODEBUDDY_INTERNET_ENVIROMENT` > `CODEBUDDY_COPILOT_INTERNET_ENVIRONMENT`）依据包内实现调研，CoTask 三者同时设置为 `internal` 以覆盖不同版本；未在真实国内账号流程中逐项验证登录完成与退出。
- WorkBuddy 认证服务依赖包内 harness/wrapper 路径；若未来 CLI 升级改动目录结构或两者运行期均失败，会回退到文件探测/精确删除，可能导致无法通过 ACP 退出而退化为文件清理；`CODEBUDDY_AUTH_FILE_PATH` 仅支持预期认证目录内的安全 `.info` 文件名，跨目录覆盖会被忽略。
- WorkBuddy 登录态探测启动包内 ACP 认证服务并通过 stdio 握手，不使用通用命令探测桩 `runCommand`（`runCommand` 仅用于 Qoder CN/Doubao 的命令式探测）；该路径由隔离夹具进程的单测与 E2E 覆盖，不新增测试专用注入接口。
- Doubao 终端登录依赖用户在终端完成交互，CoTask 不捕获、不展示、不转发其登录输出；`doubao auth status` 仅解析退出码，CLI 若改变退出码约定会落到“未知”并诚实提示。
- 均为 mock/自动化验证（Windows 11 本机），macOS/Linux 凭据路径逻辑仅有单测覆盖，未在真实 macOS/Linux 运行验证；真实 ACP 能力/会话同步/用量上报与真实账号兼容性仍待补验，不改变 §8.4 #3 与 RC 未通过结论。
- 不自动安装/升级、不读取/展示账号信息、不写入仓库凭据；所有新增子进程仍为 argv-only、`shell: false`、环境净化、受控 cwd、超时与进程树清理。

## 测试与证据
- 单元测试：`packages/acp-host/test/auth.test.ts`（4 项：状态归一化/账号与 `_meta` 丢弃及 authenticate/logout 状态流转、`not_required`/未知状态归一化与空 methodId 拒绝、通知监听隔离与通配认证通知、未启用认证时方法不存在）；`apps/desktop/test/external-agents/multi-provider.test.ts`（10 项：注册表元数据与提供方环境、凭据路径解析与 `CODEBUDDY_AUTH_FILE_PATH` 限制、文件探测与精确删除、登录 URL 国内白名单、按提供方认证提示、更新 URL 与手动命令、WorkBuddy 包验证/harness 优先级与清除 `CODEBUDDY_ACP_SERVER_BIN`、WorkBuddy shim 检测与文件登录态探测、Doubao shim 检测与 `auth status` 退出码映射、Doubao status/logout argv 与提供方环境）；`apps/desktop/test/external-agents/multi-provider-service.test.ts`（7 项：WorkBuddy ACP internal 登录/国内 URL 白名单/丢弃账号 `_meta`、非白名单 URL 与错误/超时/取消、WorkBuddy ACP 退出与精确文件回退、harness 运行期失败回退 wrapper、收尾探测窗口的取消/退出/销毁竞态、Doubao 终端登录限制与 CLI 状态/退出、提供方更新 URL 与认证提示）；既有 `external-agent-service.test.ts`（33 项）、`preflight.test.ts`、`session-manager.test.ts` 补充多提供方环境注入、预检与提示回归；`packages/core/test/collaboration-contracts.test.ts` 补充新提供方与 DTO 字段契约校验。
- mock ACP Agent：`tests/mock-acp-agent/test/auth.test.mjs` 与 opt-in 认证面覆盖 `auth/status`、`authenticate`、`logout`、通知与状态文件；mock 套件共 60 项。
- E2E：`tests/e2e/specs/m8-external-agents.spec.ts` 11 项（新增 WorkBuddy 国内环境变量覆盖/登录链接白名单/无账号回显/保留 `workbuddy-desktop.info` 哨兵、WorkBuddy 凭据文件回退精确删除、Doubao 终端登录提示与 CLI 状态/退出不回显原始输出、请求与响应均携带提供方环境），`tests/e2e/specs/m8-visual.spec.ts` 5 项（Win32 基线刷新后通过）；证据索引见 `docs/evidence/m8/mock/README.md`。

## 审查与关闭

独立只读代码审查（2026-12-28）结论与关闭记录：

- **P0/P1/P2**：无。核心约束均经静态审查确认有实现与测试支撑（argv-only 无 shell、环境净化、受控 cwd/超时/进程树清理、WorkBuddy 国内环境与国内链接白名单、凭据仅 stat/精确删除、账号信息与 `_meta` 丢弃、Doubao 仅终端登录与退出码判定、主窗口限定 IPC、不自动安装/升级、不传权限绕过参数）。
- **P3（已修复/处理）**：
  1. WorkBuddy harness 运行期失败原先不回退 wrapper：新增候选列表 `resolveWorkBuddyAuthServerSpecs`，探测与退出按 harness→wrapper 顺序尝试，运行期失败/未知状态继续尝试下一候选，全部失败才回退文件探测/精确删除；新增夹具 wrapper 运行期回退测试。
  2. 登录收尾探测窗口的取消/退出/销毁竞态：`cancelLogin` 无活动 run 时递增 epoch；`logout` 清理残留 `starting`/`waiting` 状态与旧登录链接；`dispose` 递增全部提供方 epoch，`finalizeLoginRun` 在探测返回后检查 `disposed` 与 epoch；新增取消/退出/销毁三类窗口回归测试。
  3. WorkBuddy 探测忽略 `runCommand`：按设计为 stdio ACP 握手，补充接口注释与 ADR 说明，由隔离夹具单测/E2E 覆盖，不新增测试专用注入接口。
  4. 低风险清理：移除未消费的 `versionArgs` 与仅测试引用的 `externalAgentPermissionPlan`；修正本 ADR 测试清单与 provider 测试标题措辞；WorkBuddy 提供方环境显式置空 `CODEBUDDY_IS_SANDBOX` 并在单测/E2E 断言。
- **待核实风险（不阻塞，已披露）**：真实 CodeBuddy CLI 的 `authenticate('internal')` 返回时机/方法 id、真实包内 harness/wrapper 结构、真实国内账号与真实 ACP 会话仍需真机补验，未在本次自动化中宣称通过。
- **修复后复验（2026-12-28）**：`pnpm verify` 通过（typecheck/lint/对比度 79 enforced/4 waived/0 failure；Vitest 100 文件 823 项；契约 2 文件 8 项；递归构建）；`pnpm test:security` 13 文件 87 项通过；`pnpm test:db` `passed:true`；mock ACP Agent 7 文件 60 项通过；`m8-external-agents.spec.ts` E2E 11/11；`m8-visual.spec.ts --project=visual` 5/5；详见 `docs/plan/status.md` 的 ADR-0028 验证记录与 `docs/plan/m8-verification-matrix.md` §3。
- **主线合并与复跑（2026-12-28）**：已在 `main` worktree（`CoTask-wt-zentao`）以 `--no-ff` 合并 `feat/external-agents-workbuddy-doubao`（`d4c6852`）生成 `87ccad8`，仅本地尚未 push；合并冲突保留禅道“我的任务”空响应修复与 ADR-0028 双方内容。主线复跑发现并修复既有测试过期/竞态：`AgentsPage.tsx` 标签键盘切换改按当前按钮推导目标标签，`settings.spec.ts` 内置数据源数量 3→2，`visual.spec.ts` toast 关闭改页面内同步点击并修正严格索引类型，`m8-visual.spec.ts` 增加 Qoder 就绪重试；刷新 3 张确定性子像素漂移视觉基线并人工核对布局无回归。主线复跑：`pnpm verify` 通过（Vitest 100 文件 827 项、契约 2 文件 8 项、对比度 79/4/0、递归构建）、安全 13 文件 87 项、DB `passed:true`、mock ACP Agent 7 文件 60 项、`m8-external-agents.spec.ts` 11/11、`m8-visual.spec.ts` 5/5、全量 E2E 58/58（6.3m）、全量视觉 16/16 连续多轮通过；一次“运行设置弹窗”模型下拉瞬态失败未复现，已披露。真实国内账号/真实 ACP/macOS/Linux 未验证，不移动 `milestone-*`、不宣称 `v1.0.0-rc.1` 或可发布；详见 `docs/plan/status.md` 主线合并复跑记录。

## 修订记录
- **2026-12-29 豆包 ACP 握手环境修复**：真机复现豆包 CLI 2.42.1 已登录时 `DOUBAO_CLI_ACP_LOGIN=1 doubao --acp` 仍以退出码 3 报 `auth_unavailable: 当前输出无法交互显示二维码...`，导致 CoTask 读取模型列表失败且会话不可用（`0` 或空字符串同样触发 `invalid_arguments` 退出 2）。确认登录态探测与 `--acp` 会话均不应携带该变量，已从 `externalAgentProviderEnv('doubao')` 移除并同步所有注入路径（模型列表、会话、探测、同步、统一探测环境）；真机验证无该变量时 `--acp` 可完成 `initialize` + `session/new` 并返回 20 个模型与模型/思考强度/权限配置项。单测与 E2E 夹具已模拟真实 CLI 对该变量的拒绝行为，并新增豆包 `listModels` 回归断言。
