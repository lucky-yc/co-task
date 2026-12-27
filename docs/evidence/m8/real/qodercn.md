# M8.2 Qoder CN 真机验证证据（脱敏）

- 日期：2026-12-26（2026-12-27 补测真实模型列表读取）
- 环境：Windows 11，Node 24.16.0，pnpm 12.30.1；本机已安装 Qoder CN（原生 CLI `qoderclicn.exe` 1.2.1；npm 全局包 `@qodercn-ai/qoderclicn` 1.2.6，提供 `qodercn.cmd` / `qoderclicn.cmd`）。
- 被测生产路径：`detectExternalAgent`、`buildQoderCnSpawnSpec`、`spawnAcpAgent` / `AcpHost`（与桌面 `SessionManager` 相同的 ACP 宿主）、`checkQoderCnUpdate`、`isQoderCnAuthError` / `withQoderCnAuthHint`。
- 安全边界：未读取 `~/.qoder-cn/.auth/`；未输出账号、邮箱、Token、会话 ID 或含用户名的绝对路径；未传入 `--yolo` 或危险权限参数；未自动安装、升级或修改 CLI；未改变用户既有登录态。所有探测脚本与临时工作区仅在运行期使用并在验证后删除，仓库与证据中不含凭据。
- 方法说明：矩阵由 Node 侧探针脚本调用上述生产模块完成，使用隔离临时工作区；桌面 UI 的真实 ACP 使用路径与探针共享 `spawnAcpAgent` 宿主，但未在 Electron 界面内对真实 Qoder 进程逐项点击验证（界面流程由 mock ACP fixture E2E 覆盖，见 `docs/evidence/m8/mock/`）。

## 1. 自动检测、版本与安装通道

| 场景 | 检测结果（脱敏） | 备注 |
|---|---|---|
| 默认探测（无配置路径） | `status: ready`，`version: 1.2.1`，`loggedIn: true`，`installChannel: native`，`launcher.kind: native`，命令基名 `qoderclicn.exe`，`args: []`，无错误 | 默认优先原生 CLI；未读取 `.auth`，登录态仅来自只读状态探测 |
| 手动路径覆盖 `<NPM_SHIM>\qodercn.cmd` | `status: ready`，`version: 1.2.6`，`loggedIn: true`，`installChannel: manual`，`launcher.kind: node`，命令基名 `node.exe`，1 个入口参数（`.cjs`），入口存在 | `buildQoderCnSpawnSpec` 追加 `--acp`；额外环境仅注入 `ELECTRON_RUN_AS_NODE=1`（Node 入口路径与 `process.execPath` 相同时） |
| 手动路径覆盖 `<NPM_SHIM>\qoderclicn.cmd` | `status: ready`，`version: 1.2.6`，`loggedIn: true`，`installChannel: manual`，`launcher.kind: node`，入口扩展名 `.js` | 同上，argv-only、无 shell |

说明：本机默认探测到原生 1.2.1，而 npm 全局包为 1.2.6；两份 CLI 均可用。为避免误改用户默认安装，完整 ACP 矩阵通过手动路径覆盖 npm 1.2.6 执行，同时对默认原生 1.2.1 执行了基础握手/提示词探针。真实桌面自动检测与手动覆盖的持久化交互由 mock CLI E2E 覆盖。

## 2. 真实 ACP 能力矩阵（npm 1.2.6，临时工作区）

| 项目 | 结果 |
|---|---|
| `initialize` | 协议版本 1；`agentInfo`：`name: qoder-cli-cn`、`version: 1.2.6`、带标题；支持 `loadSession`；认证方式 1 个（未记录内容） |
| 提示能力（prompt capabilities） | `image: true`、`audio: false`、`embeddedContext: true` |
| MCP 能力 | `http: true`、`sse: true` |
| 会话能力 | `list`/`resume`/`close`/`delete`/`additionalDirectories` 为 `true`；`systemPrompt`/`options`/`title` 为 `false` |
| `newSession` | 返回会话 ID（长度 36，不记录值）；可选模型 15 个；存在当前模型；`configOptions` 3 项（`model` select 15 项详情见 §2.1） |
| 普通提示词流式 | `stopReason: end_turn`，约 3.7s；更新类型含 `available_commands_update`、`agent_thought_chunk`、`agent_message_chunk`；收到期望文本 `COTASK_ACP_OK`（agent 文本块 1、思考块 2） |
| 权限询问 · 允许 | 收到 1 次 `requestPermission`（`toolKind: execute`，选项 `allow_always`/`allow_once`/`reject_once`，标题为写入 `permission-allow.txt` 的 echo 命令）；选择允许后文件创建成功且内容匹配 `COTASK_ALLOW_OK`；`stopReason: end_turn`；共 16 条更新 |
| 权限询问 · 拒绝 | 收到 1 次权限请求；选择拒绝后文件未创建；`stopReason: end_turn`；文本包含 `Permission denied by the ACP client` |
| 取消 | 长任务提示词发出后 1500ms 发送 `cancel`；约 1.53s 内以 `stopReason: cancelled` 结束；2 条更新；未产生流式文本 |
| 重启后恢复 | 首次会话写入识别词 `COTASK_RESUME_742`；销毁宿主并等待 800ms 后在同一临时工作区新建宿主；`resumeSession` 成功，新提示词召回该识别词且 `stopReason: end_turn` |
| 认证失败提示 | 使用隔离临时配置目录（覆盖 `HOME`/`USERPROFILE`/`QODERCN_CONFIG_DIR`/`APPDATA`/`LOCALAPPDATA`）启动 1.2.6，得到 `Authentication required: Authentication is required.`；分类为认证错误且附加 `qodercn login` 提示；未触碰真实登录状态 |

### 默认原生 1.2.1 基础探针

- `initialize`：协议版本 1；`agentInfo`：`qoder-cli-cn` 1.2.1（带标题）；`loadSession: true`；提示能力 `image: true`/`audio: false`/`embeddedContext: true`；MCP `http`/`sse` 为 `true`；会话能力与 1.2.6 一致；认证方式 1 个。
- `newSession`：会话 ID 存在（长度 36，不记录值）；模型 15 个；当前模型存在；`configOptions` 3 项。
- 普通提示词：`stopReason: end_turn`，约 4.6s；更新类型含 `available_commands_update`、`agent_thought_chunk`、`agent_message_chunk`；返回期望文本 `COTASK_ACP_OK`；权限请求 0 次。

## 2.1 真实模型列表读取（2026-12-27 补测）

- 被测路径：本机原生 CLI `qoderclicn.exe --version` 输出 1.2.6；使用 `initialize` + `session/new`（临时工作区）读取真实模型列表，与 `ExternalAgentService.listModels` 的读取逻辑一致。未读取 `~/.qoder-cn/.auth/`，未输出会话 ID 或账号信息。
- `session/new` 返回 `configOptions` 含 `model` select（`category: model`、`currentValue: dfmodel`）与 `thought_level` select（`currentValue: high`，选项 `high/max/low/none` 展示名 `高/最高/低/无`）；`models.availableModels` 返回相同 15 项。
- `model` select 选项按真实顺序（value / name / description）：

| # | value | name | description |
|---|---|---|---|
| 1 | `auto` | Auto (default) | Reasoning · Vision · 0.30x Credit |
| 2 | `qmodel_latest` | Qwen4-Max | Reasoning · Vision · New · 0.40x Credit |
| 3 | `qmodel_38max` | Qwen3.8-Max | Reasoning · Vision · New · 0.50x Credit |
| 4 | `qfmodel` | Qwen3.8-Flash | Reasoning · Vision · New · 0.10x Credit |
| 5 | `jmodel` | Step-5 | Reasoning · Vision · New · 0.18x Credit |
| 6 | `gmodel_latest` | GLM-5.4 | Reasoning · Vision · New · 0.80x Credit |
| 7 | `gmodel` | GLM-5.3 | Reasoning · Vision · New · 0.80x Credit |
| 8 | `gfmodel` | GLM-5.3-Flash | Reasoning · Vision · New · 0.10x Credit |
| 9 | `kmodel_latest` | Kimi-K3.1-Pro | Reasoning · Vision · New · 1.00x Credit |
| 10 | `kmodel` | Kimi-K3.2-Flash | Reasoning · Vision · New · 0.10x Credit |
| 11 | `dmodel` | DeepSeek-V4-Pro | Reasoning · Vision · New · 0.50x Credit |
| 12 | `dfmodel` | DeepSeek-Flash | Reasoning · Vision · New · 0.10x Credit |
| 13 | `mmodel_latest` | MiniMax-M4 | Reasoning · Vision · New · 0.20x Credit |
| 14 | `mmodel` | MiniMax-M3.1-Flash | Reasoning · Vision · New · 0.10x Credit |
| 15 | `xmodel` | MiMo-V2.6-Pro | Reasoning · Vision · New · 0.10x Credit |

- 结论：模型列表接口为 ACP `session/new` 返回的 `configOptions`（模型 select，回退 `models.availableModels`）；`qoderclicn --list-models` 仅输出去空白后的展示名（MODEL 表头），不含 ACP 选项 value 与 description，不能作为持久化默认模型值的来源。本次据此移除旧硬编码预设，mock ACP agent 的模型选项同步为以上 15 项。
- 限制：仅读取列表并核对字段，未在该探针中调用 `session/set_config_option` 修改真实会话模型（真实会话应用由 mock ACP + 单测覆盖）。

## 3. 只读更新检查

| 场景 | 结果 |
|---|---|
| 原生 1.2.1 / `installChannel: native` | `updateStatus: unknown`，`latestVersion: null`，`updateMessage: 非 npm 安装的 CLI 不执行在线版本比较`（无网络请求） |
| npm 1.2.6 / `installChannel: manual` | 同上，`unknown`，无网络请求 |
| npm 1.2.6 / `installChannel: npm`（真实只读 npm registry GET） | `updateStatus: check_failed`，`latestVersion: null`，`updateMessage: 版本服务响应无法解析` |

限制与环境记录：本机对 `https://registry.npmjs.org/@qodercn-ai/qoderclicn/latest` 的 `curl` 只读请求因 Windows schannel 吊销检查离线失败（`CRYPT_E_REVOCATION_OFFLINE`）；生产检查器对该环境的响应落为 `check_failed`，未绕过 TLS 或网络控制。`update_available`/`up_to_date` 判定与超时/HTTP 错误/非法版本/畸形响应分支由 mock 与单测覆盖（`apps/desktop/test/external-agents/qodercn.test.ts`、`external-agent-service.test.ts`）。因此“真实在线更新提示”在本环境未验证，如实登记为缺口。

## 4. 与计划要求的对照与限制

- 已真机验证：自动检测/版本/登录态、原生与 npm 通道、手动路径覆盖、安装通道与 spawn 参数（无 `--yolo`、无 shell）、ACP 握手/能力/新会话/流式/权限允许与拒绝/取消/重启恢复/认证失败提示、模型列表读取（15 个真实 value/name/description）、非 npm 安装不联网检查更新。
- 未验证/限制：
  1. 真实在线 npm 版本比较受本机 TLS 吊销检查离线影响返回 `check_failed`；更新可用/已最新提示仅 mock/单测覆盖。
  2. 桌面目前不提供 `elicitation/create` 表单 UI，也不注册 `createElicitation` 处理器；`acp-host` 对该协议方法的表单能力与默认安全拒绝由单测覆盖（`packages/acp-host/test/elicitation-models.test.ts`），桌面未声明该能力并默认拒绝。真实 Qoder 流程若依赖表单 elicitation 未验证。
  3. 以上矩阵由调用生产 ACP/检测模块的探针完成，未在 Electron 渲染界面中对真实 Qoder 逐项点击；桌面 UI 交互由 mock fixture E2E 覆盖。
  4. 未安装/升级/修改 Qoder CN，未读取 `.auth/`，未验证真实交互式登录流程本身（仅验证认证失败提示使用隔离配置目录）。
