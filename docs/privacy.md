# CoTask 隐私与数据说明（M7 内测版 + M8 增量）

CoTask 是本地优先桌面应用：默认不联网、不注册账号、不采集遥测；所有任务、会话、导入副本、用量统计与设置保存在本机 SQLite 数据库。以下按数据类型与网络行为说明（M8 增量：Qoder CN、WorkBuddy 国内版与 Doubao CLI 外部智能体，以及禅道 REST API v1 只读数据源）。

## 1. 本地保存的数据

位置：系统用户数据目录（Windows 默认 `%APPDATA%\CoTask`），含 `cotask.db`（SQLite WAL + FTS5）、`backups/` 与窗口/托盘状态；未打包开发/测试可用 `COTASK_DATA_DIR` 覆盖，打包应用忽略该变量。

| 数据 | 内容 | 说明 |
|---|---|---|
| 任务与项目 | 标题、描述、优先级、截止时间、验收标准、来源关联、审计 | 仅本机 |
| 会话与转录 | 会话元数据、事件/消息、工具调用卡片（脱敏后）、权限决策、主动建任务审计 | 仅本机；重启后保留 |
| 数据源配置 | 非敏感配置明文（含禅道地址、认证方式、禅道账号、执行 ID、每页数量、回环/私网开关）、密钥仅以 Electron `safeStorage` 密文保存 | 安全存储不可用或 Linux `basic_text` 后端时拒绝写入明文；禅道密码与 API Token（可粘贴或登录换取）均仅以密文保存 |
| 外部智能体检测状态 | Qoder CN、WorkBuddy 与 Doubao 的检测状态、可执行路径/启动器描述、版本、安装通道、`loggedIn` 布尔值、更新检查结果与时间、最近错误 | 仅本机；账号展示名不落库/不展示（`account_label` 恒为空）；检测与退出登录不读取或保存任何提供方的凭据文件内容（退出登录仅按精确路径删除或调用提供方 CLI 退出，不读取/展示内容）；WorkBuddy 不触碰同目录既有 `workbuddy-desktop.info`；Doubao 探测输出仅按退出码判定并丢弃原始输出；禁用仅置 `enabled=false`，不删除行 |
| 外部智能体额度快照 | provider、厂商单位、总积分、剩余积分、剩余百分比、是否可用/原因、更新时间 | 仅在内存中按 60 秒缓存，不写入数据库/日志/本地文件；只返回聚合额度与状态，不返回账号 ID、邮箱、token 或原始响应。Qoder CN 通过本机 CLI 的 SDK 协议 `daemon.get_usage_info` 只读查询（使用 CLI 自身登录态，不读取凭据文件；剔除 SDK auth payload/access token 环境变量）；WorkBuddy 由主进程在内存中读取其认证目录内 `.info` 的 `accessToken` 后向白名单国内官方主机 `https://www.workbuddy.cn` / `https://www.codebuddy.cn` 的只读账单汇总接口 `POST /billing/meter/get-user-resource-summary` 查询（8 秒超时、拒绝重定向、响应上限 512KB），token 不落库/不写日志/不出现在 IPC 返回；Doubao 暂未提供额度接口，如实返回不可用原因；仅对已在设置中启用且已安装的提供方查询 |
| 收件箱与映射 | 数据源条目快照、GitHub Issues 字段映射、来源关联、未信任标记 | 仅本机；禅道不提供字段映射配置 |
| 导入的厂商会话副本 | 经 `session/load` 回放导入的消息、截断/告警元数据、投影 | 按 Agent 与工作区隔离；移除不影响原厂商会话 |
| 使用统计 | `usage_records`、模型单价表、上报/估算费用、币种、覆盖率 | 仅本机，仅作参考，不作账单 |
| 设置 | 外观、待办窗状态/位置、引导完成状态、实验性明细开关、单价与保留期 | 仅本机 |

## 2. 网络访问与数据外发

| 场景 | 何时发生 | 发送什么 | 控制 |
|---|---|---|---|
| LLM 草稿 | 用户触发一句话解析且配置了模型 | 输入文本、当前时间、时区、项目与智能体的名称/ID/描述 | 环境变量显式配置；仅请求配置的 OpenAI 兼容端点 `/chat/completions`；不发送工作区文件、会话历史或凭据；失败/未配置时本地降级 |
| ACP 智能体 | 用户启动会话、导入/续聊或使用外部智能体 ACP 登录/退出 | 任务/会话提示词与工作区上下文，由 ACP Agent 自行处理；外部智能体登录时由官方 CLI 与其服务通信 | 仅本地启动用户配置的 Agent 进程；环境变量剔除凭据与 `COTASK_*`；权限四档与工作区边界控制文件/终端访问。三个外部智能体均仅使用解析后的启动器（argv-only、无 shell、追加 `--acp`），不传 `--yolo`/`--dangerously-skip-permissions`/`--permission-mode bypassPermissions`/`--dangerously-bypass-approvals-and-sandbox`/`-y` 或 `CODEBUDDY_IS_SANDBOX=1`，复用用户既有登录态；WorkBuddy 强制国内环境变量（`CODEBUDDY_INTERNET_ENVIRONMENT` 等三项为 `internal`，并清空 `CODEBUDDY_ACP_SERVER_BIN` 与 `CODEBUDDY_IS_SANDBOX`），Doubao 不设置 `DOUBAO_CLI_ACP_LOGIN`（避免触发终端扫码登录模式） |
| 外部智能体检测与更新提示 | 启动后异步一次（或用户手动重新检测/检查更新/检测登录状态） | 本地只读 CLI 探测调用（WorkBuddy/Doubao 固定 `--version`；Qoder CN `status -o json` 仅解析登录布尔的 JSON；Doubao `auth status` 仅读取退出码并丢弃原始输出；WorkBuddy 优先包内只读 ACP `auth/status` 或凭据文件存在/标记探测，不读取文件内容）；仅 npm 通道检查更新时按提供方请求固定只读 registry URL：`https://registry.npmjs.org/@qodercn-ai/qoderclicn/latest`、`https://registry.npmjs.org/@tencent-ai/codebuddy-code/latest`、`https://registry.npmjs.org/@bytedance/doubao-cli/latest`（无凭据、5s 超时、2KB 上限、拒绝重定向） | 仅检测与提示，**绝不自动安装、升级或执行 `qodercn update`/`codebuddy update`/`doubao update`/`--service-stop`/install**；原生/手动/未知通道不联网检查更新；探测剥离敏感环境变量、无 shell、有超时/输出上限/进程树清理；不读取凭据内容、不展示账号；更新命令仅作为手动提示展示 |
| 外部智能体登录/退出 | 用户显式点击「登录」或确认「退出登录」 | Qoder CN：本地启动 `[...launcher.args, 'login']`（受控 cwd/env、10 分钟超时、输出 32KB 上限），仅从输出提取允许的 HTTPS `qoder.cn`/`qoder.com.cn` 链接；退出仅删除配置目录下 `.auth/user`、`.auth/user.daily`、`.auth/user.test`、`qoder_oauth_creds.json`。WorkBuddy：通过包内认证服务启动 ACP 会话，调用 `internal` 认证方法并仅从 `_codebuddy.ai/authUrl` 通知读取允许的国内 HTTPS 登录链接，账号/`_meta` 信息全部丢弃；退出优先调用包内 ACP `logout`，失败时仅精确删除认证文件、`.logged-out` 标记与 `.logout-origin.json`；`CODEBUDDY_AUTH_FILE_PATH` 仅接受预期认证目录内安全 `.info` 文件名且排除 `workbuddy-desktop.info`。Doubao：终端扫码/交互登录，CoTask 不启动 `doubao login`、不提供登录链接；退出调用固定 argv `[...launcher.args, 'logout']` 且仅按退出码判定 | 不自动登录/不自动打开浏览器、不拉起 `--acp`/`--yolo`/`--service-stop`/update；不读取/保存/展示账号信息或 CLI 原始输出，不记录登录 URL/凭据到日志或数据库；WorkBuddy 登录链接白名单仅腾讯国内域名（`copilot.tencent.com`、`staging-copilot.tencent.com`、`www.codebuddy.cn`、`staging.codebuddy.cn`、`www.workbuddy.cn`、`staging.workbuddy.cn` 及 `test*.workbuddy.cn`/`test*.codebuddy.cn` 测试子域，拒绝 `.ai`、HTTP、端口与用户信息）；退出不读取凭据内容、保留无关文件；WorkBuddy `workbuddy-desktop.info` 永不触碰；环境变量提供的凭据无法清除，UI 会诚实提示可能仍已登录；取消/超时/应用退出会终止登录进程树 |
| 数据源插件 | 用户配置并触发同步 | 插件按配置访问其白名单内主机 | 出网白名单 + DNS 钉选/重校验 + 重定向逐跳校验；默认阻止回环/私网/链路本地/云元数据；跨源重定向剥离凭据头。内置禅道与 GitHub Issues 数据源插件运行在独立 worker；显式登记为 GET-only 的禅道插件在 worker 层强制 GET-only（非 GET 返回 `read_only_violation`）；登录换取 Token 仅由主进程按精确端点显式 `POST /tokens`。守卫覆盖插件 `ctx.fetch` 出网路径，不宣称是恶意插件代码的完整 Node 沙箱（当前仅内置受信任插件）；`allowPrivateNetwork` 默认关闭，开启后仅放行 RFC1918 私网（回环仍仅由 `allowLoopback` 独立控制，元数据/链路本地/保留/组播/CGNAT/ULA 永拒），不跳过 TLS 校验，携带 Token 的跨源重定向直接拒绝 |
| 禅道账号登录（唯一非 GET） | 账号密码认证模式下测试连接、同步首次无 Token，或 Token 失效且开启自动刷新时由主进程自动登录（页面无独立登录按钮） | 仅一次 `POST {apiBase}/tokens`，请求体 `{account, password}` | 仅允许规范化后的精确 `/api.php/v1/tokens` 端点，拒绝重定向；每次登录失败不回显上游正文，同一调用最多强制重登一次以避免循环；密码仅在主进程内存中使用，使用后清除引用，不写入日志/错误/渲染状态，仅经 `safeStorage` 加密保存供后续自动登录；换得的 Token 同样经 `safeStorage` 加密保存；响应异常/上游错误只返回固定中文提示、不回显上游正文或凭据；HTTP 内网地址在 UI 显示明文传输警告 |
| MCP 协作桥 | Agent 在会话内调用 CoTask 工具 | 仅当前会话/工作区任务与上下文包相关内容 | 仅本机回环，绑定 `Host` 校验防 DNS rebinding；会话令牌仅通过环境变量传给 Agent、RPC 仅接受 header、不落参数/日志；工具面不含统计与会话导入接口 |
| 自动更新 | 打包应用用户点击「检查更新」/「下载更新」/「安装更新」时 | 向 GitHub Releases API（`api.github.com/repos/lucky-yc/co-task/releases`）检查版本并下载选定安装包；开启「接受Beta版本」时包含 Beta 预发布版本 | 仅请求 HTTPS GitHub 域名；安装包下载地址限定 `github.com/lucky-yc/co-task/releases/download/`；下载后按 GitHub 提供的 sha256 digest 校验完整性；不自动安装，需用户显式点击启动安装程序；开发环境不发起更新请求 |
| 遥测/崩溃上报 | **不采集** | 无 | 当前无遥测、无崩溃自动上传；Beta 崩溃自由会话率因此未验证 |

应用不加载远程页面：生产环境仅通过自定义 `cotask://app` 协议加载本地资源，严格 CSP，禁用 `file://` 与远程导航；渲染进程无 Node 能力（`sandbox`、`contextIsolation`、`nodeIntegration: false`，窄且冻结的 `window.api`）。

## 3. 凭据与日志保护

- LLM API Key 仅主进程读取，状态接口只返回是否配置/模型/超时与端点主机，不返回密钥。
- 数据源密钥使用 Electron 异步 `safeStorage` 加密；不可用时失败关闭，不退化为明文。禅道密码与登录响应 Token 不以 SQLite 明文存储、不写入日志/错误/IPC 返回值；验证证据不包含账号、密码、Token、请求头/体或任务内容。
- 外部智能体检测、登录/退出与额度查询隔离凭据与账号信息：检测与登录/退出不输出账号展示名，认证失败提示按提供方脱敏（Qoder CN 终端 `qodercn login` 或设置页登录、WorkBuddy 设置页登录、Doubao 终端 `doubao login`）。Qoder CN 登录子进程输出仅在内存中保留最近 32KB 用于提取允许的登录链接，不写日志/不持久化；退出登录只删除精确凭据文件（不读取内容），并立即重新用 `status -o json` 确认登录状态。WorkBuddy 通过包内认证服务与 ACP `auth/status` / `logout` 交互，仅读取 `_codebuddy.ai/authUrl` 的允许链接并丢弃账号/`_meta`，凭据文件探测仅 stat 存在/标记，退出回退只精确删除三个文件且永不触碰 `workbuddy-desktop.info`。Doubao `auth status` / `logout` 输出全部丢弃，仅按退出码判定；CoTask 不调用 `doubao login`、不展示原始输出。额度查询中：Qoder CN 仅通过 CLI SDK 协议读取聚合额度并丢弃账号标识；WorkBuddy 仅在主进程内存中使用 `.info` 认证令牌请求白名单 HTTPS 官方账单接口，不打印、不落库、不回传 token/账号标识，仅输出聚合积分；Doubao 暂未查询额度。
- 日志与审计对 token、secret、password、api key、authorization 等敏感字段/模式脱敏；会话工具输入输出与上下文包同样脱敏。
- 错误消息对数据源/插件/LLM 凭据脱敏；IPC 输出按契约校验，意外错误不回传内部细节。
- 仓库不提交证书、私钥、`.env` 或任何签名凭据。

## 4. 外部内容与提示注入边界

- 收件箱来源与导入的厂商会话内容标注为**未信任**；上下文包会脱敏并提示未信任来源。
- 导入回放不会自动执行工具调用；时间线 Markdown 默认转义原始 HTML 并移除不安全链接协议。
- 主动建任务默认关闭；未开启时 Agent 创建请求转为待确认草稿，开启后记录审计并支持撤销，受工作区与每日 50 条上限约束。
- 统计与用量接口不暴露给 MCP 工具；数据源与插件为只读，MVP 无外部写回。

## 5. 用户控制与删除

- **清空统计**：只删除用量记录，不删除会话、任务或导入副本；支持按保留期清理。
- **移除导入副本**：只删除本工具本地副本，不调用厂商删除/改标题接口，不影响原厂商会话。
- **卸载**：NSIS 配置 `deleteAppDataOnUninstall: false`，卸载保留用户数据；如需彻底删除请同时删除数据目录。备份文件位于数据目录 `backups/`，由用户自行保管。
- **模型/智能体**：不配置模型与 Agent 时任务管理完全可用；自定义智能体配置保存在本机数据库，当前版本未提供移除界面，可在删除数据目录时一并清除（数据向量见设置与数据库）。外部智能体设置位于「设置 → 外部智能体」：可查看 Qoder CN、WorkBuddy 与 Doubao 的检测/登录/ACP 验证状态、按需「检测登录状态」、按提供方在设置页内「登录 / 退出登录」（Qoder CN 精确删除凭据文件；WorkBuddy 优先 ACP 退出、必要时仅删除精确凭据文件；Doubao 仅终端登录、退出调用 `doubao logout`；退出后均重新检测，环境变量凭据无法清除）、启用/禁用、手动覆盖 CLI 路径或恢复自动检测，并配置仅在 CoTask 内生效的运行设置（默认模型、思考强度、启动超时，保存在本机数据库）；禁用不删除历史检测行，不触发安装/升级，不读取或展示账号。默认模型与思考强度在新建、恢复与继续会话时，仅当该外部智能体在 ACP 会话中声明对应 select 配置项才会发送 `session/set_config_option`，不修改该工具的本地配置文件；设置弹窗打开时会在本机启动一次短暂的该外部智能体 ACP 临时会话以读取其声明的模型列表（不调用远程模型列表服务、不上传数据，也不读写该工具本地配置文件）；模型列表读取失败不阻止保存思考强度、启动超时或默认项。
- **禅道凭据**：默认使用账号密码登录自动换取 Token，也可切换为 API Token 认证（二者必选其一）；默认开启 Token 自动刷新，失效时用保存的账号密码重新登录一次。保存/连接测试仅显示“已保存到系统安全存储”，不回显密码或 Token；更换账号/密码会清除旧 Token 缓存；禅道配置变更会重置同步游标；应用不提供禅道写回操作，业务同步仅 GET，唯一非 GET 为精确登录端点 `POST /tokens`。
- **待办窗隐私模式**：隐藏待办内容；注意系统通知当前不随隐私模式隐藏（已知边界）。

## 6. 已知限制与待补验

- 未做独立第三方隐私影响评估/渗透测试；安全结论来自自动化测试与审计（见 `docs/plan/m7-acceptance-matrix.md` 与 `docs/plan/m8-verification-matrix.md`）。
- WorkBuddy（CodeBuddy CLI 国内版）、Doubao CLI 与 Qoder CN、禅道实例的数据处理行为由对应第三方决定。已完成的外部智能体真机矩阵仅覆盖 Qoder CN 单外部智能体（Node 探针调用生产 ACP/检测模块，非 Electron 界面逐项点击）与历史禅道单实例只读联调（单执行第一页任务），不代表最新配置改版后的真实账号验证；2026-12-28 对新的测试实例登录请求返回 HTTP 400，未取得 Token、未发起业务 GET，真实数据联调仍待凭据/账号确认后复测；真实在线 npm 更新比较在本机因 TLS 吊销检查离线返回 `check_failed`，桌面未提供 `elicitation/create` 表单 UI（默认安全拒绝）；Qoder CN、WorkBuddy 与 Doubao 的登录/退出与登录状态检测由隔离配置目录/家目录的 mock CLI 夹具与单测/E2E 覆盖，未在真实 Qoder CN、WorkBuddy 国内或 Doubao 账号上自动化执行；若通过环境变量提供凭据，退出登录后 CLI 仍可能保持已登录（UI 如实提示），已运行会话需重启以应用新的登录态；真实 GitHub 账号、其他 ACP Agent 与真实模型服务商仍未联调验证；飞书多维表格已从桌面内置数据源移除。
- 自定义智能体管理、禅道需求/Bug 资源未实现或暂缓（见 `docs/plan/status.md`）。设置页「可安装」目录中的 Codex、Cursor、OpenCode、Pi、DeepSeek Harness、Antigravity 仅为静态说明与安装指引（标注“待接入”；Cursor 为不可复制的文字指引），不执行检测、安装或启动；当前实际接入检测、登录与 ACP 的外部智能体为 Qoder CN、WorkBuddy 与 Doubao 三个，已接入的 WorkBuddy 与 Doubao 不在静态目录中。WorkBuddy/Doubao 的 macOS/Linux 凭据路径仅单测覆盖，未在真实 macOS/Linux 运行验证；真实国内账号登录/退出与 ACP 会话未验证。
- Beta 崩溃自由会话率无遥测样本；若后续启用遥测，应提供明确开关、最小化字段与独立隐私评审后再上线。
- 多设备同步、云备份、团队共享不在 MVP 范围内。
- 详细威胁模型与基线见 `docs/adr/0003-plugin-sdk-host-egress.md`、`docs/adr/0004-security-baseline.md`、`docs/adr/0013-m6-release-hardening-security.md`、`docs/adr/0020-qodercn-discovery.md`、`docs/adr/0021-qodercn-acp.md`、`docs/adr/0022-zentao-v1-readonly-egress.md`、`docs/adr/0025-external-agents-settings-ui.md`、`docs/adr/0027-external-agent-auth-controls.md`、`docs/adr/0028-external-agents-workbuddy-doubao.md`。
