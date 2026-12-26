# ADR-0004: 安全基线

- 状态：Accepted
- 日期：2026-12-25
- 相关：方案书 §4.2.3、§4.3、§4.7、§6、§7；WBS E1 / E3 / E5 / E6 / E9

## 背景

桌面端同时运行不可信外部内容（收件箱、导入的厂商会话、Agent 输出）、可崩溃的插件与以当前用户权限运行的 Agent 子进程；必须在渲染隔离、IPC、凭据、路径、终端、插件出网与隐私上给出默认安全基线。

## 决策

1. 渲染进程：`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`；严格 CSP；不加载远程页面、不使用 `file://`（改自定义协议）；限制导航与新窗口；preload 仅经 `contextBridge` 暴露窄 `window.api`，不暴露 `ipcRenderer`/`fs`/`child_process`；主进程校验 `event.senderFrame` 来源并用 zod 校验入参。
2. 凭据：模型 Key、插件 Token、Agent 环境密钥全部用 `safeStorage` **异步 API** 加密（Windows DPAPI / macOS Keychain / Linux libsecret）；Electron 46 起移除同步 API，从第一天只用异步；Linux 上 `basic_text`/`unknown`/无法探测后端时 fail-closed 拒绝加解密（ADR-0013）；永不下发渲染进程；日志自动脱敏；错误横幅与诊断包二次清洗。
3. Agent 权限四档：只读 / 询问（默认）/ 自动接受编辑 / 全部放行（警示色）；「本会话始终允许」仅作用于当前会话；所有 `fs/*` 与 `terminal/*` 经 `acp-host` 的 PathGuard：`realpath` 解析、拦截 `..` 与符号链接逃逸、仅允许工作区根与显式授权根、写入默认上限 5 MB/文件；终端限制 cwd、清洗环境变量（不注入应用密钥）、限制输出尾部、取消时杀进程树（Windows job/`taskkill /T`，POSIX 进程组）；默认不重定向 HOME/USERPROFILE。
4. 诚实边界：ACP 权限与路径守卫只约束「经客户端代理的操作」；Agent 子进程仍以当前用户权限运行，不是 OS 沙箱；强隔离（容器/WSL/独立用户）放 P2；不宣称「只读模式 = 绝对只读」。
5. 不可信外部内容：收件箱、导入历史与 Agent 输出进入上下文时标注来源与「不可信」边界；Markdown 净化；导入历史不自动执行工具调用；有副作用工具（外部写回、`schedule_create`、工作区外写）必须确认；MVP 不提供外部系统写回。
6. 主动建任务：默认关闭、按设备本地生效（设置位于「智能体 → 权限与工作区」）；未开启时 `task_create`/`todo_add` 转待确认草稿或拒绝；开启后仅自动放行两者，任务带来源、可撤销、受单 Agent 每日上限（默认 50）与每会话每分钟上限约束；MCP 调用携带 `session_token` 由 `acp-host` 解析 `workspace_id`/`agent_id`/`session_id`，工具入参不能伪造其他工作区；每次调用写审计记录。
7. 数据作用域：本地目录 `agents/<agentId>/{workspace,artifacts}`、`sessions`、`plugins`、`logs` 分离；Repository 层所有查询强制携带 `workspace_id`/`agent_id` 条件，禁止无作用域查询；统计仅本地、仅主窗口，不向 Agent/MCP 暴露。
8. 使用统计完整性：不估算未上报 Token；`usage_records` 不存 Prompt/响应正文与凭据，`raw_json` 脱敏；默认保留 180 天；清空统计只删用量记录。
9. Electron Fuses：关闭 `RunAsNode`、`EnableNodeOptionsEnvironmentVariable`、`EnableNodeCliInspectArguments`，启用 `EnableEmbeddedAsarIntegrityValidation` 与 `OnlyLoadAppFromAsar`；生产构建禁用未签名插件；遥测/崩溃报告默认关闭。
10. 数据完整性：事件日志 + 检查点 + 事务写入 + 每日 SQLite 在线备份（保留最近 7 份）+ 迁移前自动备份；迁移失败只读模式启动并可回滚；退出前二次确认运行中的 Agent；按进程树清理防孤儿进程。
11. 自动更新：HTTPS + 更新包签名校验 + 分阶段发布与回滚；签名证书与公证在 E7/M6 落地。

## 后果

- `pnpm test:security` 作为每里程碑门禁：IPC 非法来源/畸形入参、CSP、`sandbox`/`contextIsolation`/`nodeIntegration`、凭据不落日志/不下发渲染进程、PathGuard（`..`/符号链接/盘符/大小写）、插件出网白名单/重定向/DNS 重绑定、导入内容净化、统计页不暴露 MCP。
- 无代码签名证书前，8.4 #11 标注未验证，不称「可发布」。

## 备选

- 渲染进程开启 Node 集成：开发方便但越权面过大，否决。
- 默认开启遥测/崩溃报告：违反默认不收集内容原则，否决。
- 纯协议层宣称 OS 级只读：能力不足且会误导用户，否决（改为诚实边界声明）。
