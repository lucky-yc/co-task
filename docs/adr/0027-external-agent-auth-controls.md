# ADR-0027：外部智能体（Qoder CN）登录、退出登录与登录状态检测

- 状态：已接受（2026-12-28；M8 增量；范围仅 `qoder-cn` 单个外部智能体）
- 相关：ADR-0020、ADR-0021、ADR-0025、`docs/privacy.md`、`docs/plan/status.md`、`docs/plan/m8-verification-matrix.md`

## 背景

通过 ACP 启动 Qoder CN CLI 时，若本机登录额度/积分耗尽，CLI 返回 `inference.remoteChat.stream failed (403)` 并附带 `pricingUrl`。此前 CoTask 只在「设置 → 外部智能体」展示检测到的登录布尔值，用户无法在应用内退出后重新登录，也无法在已安装状态下主动刷新登录状态；只能自行寻找终端执行 `qodercn login`（该 CLI 没有 logout 子命令）。本决策在保持「不展示账号信息、不读取凭据内容、不通过 shell、不自动安装/升级、不传危险参数」等既有约束的前提下，提供显式、可控、可取消的登录/退出与状态检测能力。

## 决策

### 1. 交互与 IPC 契约
- 「设置 → 外部智能体」已安装的 Qoder CN 展开后展示登录状态条（`已登录（不展示账号信息）` / `未登录` / `未知`），提供「检测登录状态」按钮，以及二选一的操作按钮：已登录显示「退出登录」，否则显示「登录」。
- 登录流程面板展示状态消息、只读登录链接（`<code>`）、复制链接、「打开登录页面」与「取消登录」按钮；提示“请在浏览器中完成登录；CoTask 仅显示登录链接，不会读取或展示账号信息”。退出登录先弹出确认对话框，说明只删除本机凭据文件、不读取内容，并提示环境变量凭据与已运行会话可能需要重启。
- 新增 IPC（全部仅主窗口受信帧，加入 `MAIN_WINDOW_ONLY_CHANNELS`）：
  - `external-agents:check-login`（输入/输出同外部智能体 DTO）；
  - `external-agents:start-login` / `cancel-login` / `get-login-state`（输出 `{ login: ExternalAgentLoginState }`，状态为 `idle | starting | waiting | succeeded | failed | cancelled`，`loginUrl` 仅允许 HTTPS URL 或 `null`）；
  - `external-agents:logout`（输入/输出同外部智能体 DTO）；
  - `external-agents:open-login-url`（输出 `{ opened: true }`）。
- 主进程通过 `external-agents:login-event` 广播登录状态变化；事件仅包含 providerId、状态、允许的登录链接与固定中文消息，不含 CLI 原始输出或账号信息。渲染进程收到终态后刷新外部智能体列表。

### 2. 登录状态检测
- `checkLogin` 复用只读 `status -o json` 探测（`probeQoderCnLoginStatus`）：继承检测器的受控 cwd（不可用失败关闭）、3 秒超时、4KB 输出上限、敏感环境变量剥离、`shell: false`，仅解析 `logged_in` 布尔值；不重新执行版本/ACP/更新探测。
- 结果映射：`logged_in=true` → `ready`、`false` → `needs_login`、探测失败/超时/不可用 cwd → `installed` 且 `loggedIn=null`、`lastError='无法确认登录状态（CLI 状态探测失败）'`；`accountLabel` 始终为 `null`。写入前按目标 identity 丢弃过期结果，保存后同步 `agents` 行并广播 `agents` 范围。
- 未检测到可用启动器时返回 `CONFLICT`（`未检测到可用的 Qoder CN CLI，无法…`）。

### 3. 登录流程
- 仅在用户显式点击「登录」时启动：`startLogin` 解析已持久化的受支持启动器，构造固定 argv `[...launcher.args, 'login']`（npm shim 仍为 `node <entry> login`，必要时注入 `ELECTRON_RUN_AS_NODE=1`；不通过 shell）；**不追加 `--acp`、`--yolo`、`--dangerously-skip-permissions` 或任何更新/安装命令**。
- 工作目录使用 `dataDir/cache/external-agents/login`（或注入的受控缓存目录；不可创建/非目录则失败关闭），`shell: false`、`windowsHide: true`、POSIX `detached`；环境变量过滤敏感项后保留非敏感的 `QODERCN_*` 配置（使 `QODERCN_CONFIG_DIR` 等生效）。
- 子进程 stdout/stderr 合计只保留最近 32KB，仅用于提取登录链接；不写入日志、不持久化、不回传渲染进程原始输出。提取规则严格：只接受 `https://`、无用户名/密码、无自定义端口、主机为 `qoder.cn` / `qoder.com.cn` 或其子域名的链接（规范化后 ≤4096 字符），其余 URL 忽略；未提取到允许链接前不展示任何输出。
- 提取到允许链接后状态变为 `waiting` 并展示链接；不自动拉起浏览器。「打开登录页面」通过显式 IPC 由主进程再次校验当前登录状态中的允许链接后调用 `shell.openExternal`（主进程另做 `https://` 前缀兜底）；渲染进程不直接导航、不允许 `target=_blank` 绕过。
- 流程约束：
  - 已登录（`loggedIn=true`）时 `startLogin` 直接返回 `succeeded` 并提示“当前已登录；如需切换账号，请先退出登录。”，不派生子进程；
  - 同一 provider 同时仅允许一个登录进程，并发点击返回当前状态；
  - 10 分钟超时自动终止并置为 `failed`（固定文案）；「取消登录」/退出登录/应用退出都会清理定时器并终止进程树（Windows `taskkill /T /F`，POSIX 进程组），等待退出后再继续；
  - 以 epoch 计数 + 目标 identity 保证取消/新登录/路径变更后到达的旧结果被丢弃；
  - 进程退出码 0 后重新探测登录状态并更新记录（登录态变化时清空 `acpReady`/`lastVerifiedAt`）：`true` → 状态 `succeeded` 且更新为 `ready`；`false` → `failed`（“登录未完成…”）；探测失败 → `failed`（“登录命令已结束，但无法确认登录状态…”）。非 0 退出/启动失败仅展示固定通用失败文案，不展示 CLI 原始错误或账号信息。

### 4. 退出登录
- `logout` 先终止并等待进行中的登录进程，然后仅删除精确命名的本机凭据文件（不读取内容、不枚举目录、不跟随额外路径）：
  - `<configDir>/.auth/user`
  - `<configDir>/.auth/user.daily`
  - `<configDir>/.auth/user.test`
  - `<configDir>/qoder_oauth_creds.json`
- `<configDir>` 解析与 CLI 对齐：优先 `QODERCN_CONFIG_DIR`（`path.resolve`）；否则 `QODERCN_CLI_HOME` 或平台默认家目录（Windows `USERPROFILE`/`HOME`，其他 `HOME`，回退 `os.homedir()`）拼接经校验的 `QODERCN_CONFIG_DIR_NAME`（仅 `[A-Za-z0-9._-]+`、非 `.`/`..`、长度 ≤128，非法回退 `.qoder-cn`）。同一解析结果同时用于候选 `bin` 目录发现。删除保留 `.auth/machine_id`、`.auth/.credential-transaction*` 与 `settings.json` 等其他文件。
- 删除后立即重新探测登录状态并更新记录：成功退出 → `needs_login` / `loggedIn=false` / `lastError=null`；仍为已登录（如由环境变量提供凭据）→ 保持 `ready` 并记录 `lastError='已清除本机登录凭据，但检测到仍处于登录状态（可能由环境变量提供凭据）'`；无法确认 → `installed` / `loggedIn=null` 并记录对应错误。同步清空 `acpReady`、`lastVerifiedAt`，`accountLabel` 恒为 `null`，并同步内部 `agents` 行。
- 删除失败返回 `INTERNAL` 固定错误（不回显文件路径细节）；未安装/无可用启动器返回 `CONFLICT`。已在运行的会话不会热更新凭据，需要重启会话生效（退出确认对话框已提示）。

### 5. 隐私与安全边界
- 继续不读取、不保存、不输出 `username`/`email` 等账号展示名；`status` 输出仅解析布尔值，登录输出仅提取允许的登录链接，错误与日志只记录错误类型而非 CLI 内容。
- 设置页文案同步更新为诚实表述：检测不读取 `~/.qoder-cn/.auth` 目录内容；退出登录仅删除本机凭据文件；不通过 shell 执行；不自动安装/升级/更新。
- 所有新增子进程仍为 argv-only、`shell: false`、受控 cwd、环境净化、超时与进程树清理。

## 影响与限制
- 退出登录不会修改 CLI 其他配置或 TUI 侧状态；若用户通过环境变量注入凭据，CoTask 无法也不应清除，UI 会诚实提示仍已登录。
- 浏览器登录页由 Qoder 官方页面完成，CoTask 不读取其回调内容，仅依赖 CLI 退出后 `status` 重新探测确认结果。
- 仅支持已检测到的受支持 Qoder CN 启动器；未安装/启动器不受支持时禁用或返回冲突。
- 自动测试使用隔离配置目录与本地 mock CLI 夹具，不触碰真实 `~/.qoder-cn/.auth`；真实 Qoder CN 账号上的登录/退出点击流程未在自动化中执行（真实登录依赖用户账号，不纳入仓库证据）。

## 测试与证据
- 单元测试：`apps/desktop/test/external-agents/qodercn.test.ts` 覆盖配置目录解析、精确凭据文件列表、环境净化保留 `QODERCN_*` 配置、状态探测降级、登录 spec 无 `--acp`/`--yolo`、登录 URL 白名单/提取；`external-agent-service.test.ts` 覆盖按需检测登录状态、未安装冲突、已登录短路、URL/waiting/success、通用失败与未完成登录、取消/超时/退出清理进程树、退出登录精确删除与哨兵保留、环境变量仍登录/探测未知、退出时取消活跃登录；`tests/security/test/ipc-foundation.test.ts` 校验新增通道仅主窗口可调用；`packages/core/test/collaboration-contracts.test.ts` 校验新增契约与广播 schema。
- E2E：`tests/e2e/specs/m8-external-agents.spec.ts` 使用隔离 `qoder-config` 下的状态化夹具覆盖登录状态检测、登录面板/取消/完成、退出确认与凭据文件精确删除、账号信息不泄漏与禁止参数；证据索引见 `docs/evidence/m8/mock/README.md`。
