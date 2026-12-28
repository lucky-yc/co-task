# ADR-0021：Qoder CN 真实 ACP 接入、权限映射与兼容边界

- 状态：已接受（2026-12-26；M8 紧急任务；仅 Qoder CN）
- 相关：ADR-0020、`docs/plan/status.md`、`docs/plan/m8-verification-matrix.md`

## 背景

CoTask 已具备 ACP v1 宿主（`packages/acp-host`）与会话管理器（`apps/desktop/src/main/services/collaboration/session-manager.ts`），支持握手、能力快照、流式更新、权限经纪、取消、崩溃恢复、会话同步与用量采集。需要将 Qoder CN 检测得到的真实启动器接入该宿主，保持默认登录态、不注入危险参数、并对认证失败给出可操作提示。

## 决策

### 1. 启动器映射与进程安全
- 检测器产出的 launcher 转换为固定 spawn 规格：
  - 原生/手动可执行文件：`{ command: exe, args: ['--acp'] }`；
  - npm shim：`{ command: nodeAbs, args: [entryJs, '--acp'] }`；若使用 Electron 可执行文件作为 Node，会话启动器保留 `ELECTRON_RUN_AS_NODE=1`（沿用现有机制）。
- 始终 `shell: false`，argv 固定以 `--acp` 结尾；**不注入 `--yolo`、`--dangerously-skip-permissions` 或任何默认放行参数**。
- 保留用户默认的 `QODERCN_CONFIG_DIR` / `~/.qoder-cn` 登录态；不读取、不复制、不注入 `.auth/` 凭据；不自动拉起浏览器登录。（ADR-0027 起：用户显式点击「登录」时由主进程启动 `[...launcher.args, 'login']` 并经显式 IPC 打开允许的 HTTPS 登录链接；退出登录仅删除精确凭据文件而不读取内容，认证/登录变更后仍需重启已运行会话生效。）
- 启动器写入 `agents.command/args`，现有 `SessionManager.spawnHostFor` 与 `probeAgent` 直接复用，避免第二套会话实现；会话创建/探测前 preflight 检查外部 Agent 行存在、enabled、可执行文件/入口仍存在，失败给出中文可操作提示并指向「设置 → 外部智能体」（ADR-0025 起由原「智能体 → 外部智能体」迁移）。
- 进程退出/取消/超时沿用 `@cotask/acp-host` 的进程树终止（Windows `taskkill /T /F`，POSIX 进程组信号）。

### 2. 权限映射与诚实降级
- CoTask 权限模式与 Qoder 语义：
  - 默认 `ask` 对应 Qoder ACP 默认权限请求流（`default`）；所有工具调用继续经 CoTask 权限经纪与用户确认。
  - 当前所有非 `read_only` 模式均映射为 Qoder `default`（仍由 ACP 权限请求与 CoTask 权限经纪逐次确认），不静默启用 `yolo` 或其他更宽松模式；后续仅在真机/协议确认后才考虑更细映射。
  - Qoder ACP 不提供原生只读沙箱；`read_only` 在 Qoder CN 场景**不伪称只读**：UI/文档显式提示该限制，必要时提示降级/禁用（由 CoTask 侧权限策略尽量拒绝写操作，但不作为 OS 沙箱保证）。
- 不默认、不静默使用 `yolo`。

### 3. 握手、事件与动态能力
- `probeAgent` 使用解析后的启动器执行 `initialize` 握手，按现有 `persistableCapabilities` 保存能力快照并更新 `health`，不发起 prompt、不安装/更新。
- 仅展示握手能力快照中声明的能力；`availableModels/configOptions` 动态读取允许空模型列表（免费账号可能为空）并快速返回。
- 事件流容错：`session/update` 未知类型归一化记录脱敏摘要；`session/request_permission` 走现有权限经纪；`session/cancel`、`session/resume`、MCP 服务器注入沿用现有 ACP 宿主。
- **已接受限制（elicitation）**：`@agentclientprotocol/sdk` 仅在提供处理器时声明表单 `elicitation/create` 能力；桌面当前没有表单 UI 与处理器，因此不声明该能力并对 elicitation 请求安全拒绝（decline）。真实 Qoder 若依赖表单 elicitation（如 AskUserQuestion）的流程未验证、不进入等待用户输入状态；基础 ACP 握手/会话/权限/取消/恢复不受影响。若后续需要该交互，需单独设计表单 UI 与权限/输入校验后再启用。
- 认证/登录失败（HTTP 401/authRequired/未登录错误）映射为中文提示“请先在终端运行 `qodercn login` 后重新验证”，不展示/记录敏感错误体；额度/积分耗尽（403 + pricingUrl）仍显示上游错误，用户可在「设置 → 外部智能体」退出并重新登录（ADR-0027）。

### 4. 测试与证据口径
- 单测覆盖 launcher 两种形态的 spawn 参数、无 shell、不传 `--yolo`、权限映射、认证错误映射、status 解析降级。
- mock ACP fixture 覆盖握手、新会话、流式、权限允许/拒绝、elicitation、取消、恢复、未知 update、空模型列表。
- 真机矩阵（本机 `qodercn 1.2.6`）结果脱敏记录到 `docs/evidence/m8/real/qodercn.md`；未执行或受账号/套餐限制的项如实登记，**不据此宣称 §8.4 #3（2 个真实 ACP Agent）达标**。

## 影响与限制
- 仅新增 1 个真实外部智能体，RC 的“2 个真实 ACP Agent”缺口仍存在；WorkBuddy/CodeBuddy 未实现。
- 不保证 Qoder 所有动态字段/实验特性；以握手与真机结果为准。
