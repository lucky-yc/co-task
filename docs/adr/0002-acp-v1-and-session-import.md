# ADR-0002: ACP v1 接入与厂商会话导入边界

- 状态：Accepted
- 日期：2026-12-25
- 相关：方案书 §4.2、§4.3、§4.7、§11 决策 1/9；WBS E3 / E6 / E9

## 背景

需要以厂商中立方式接入多智能体；ACP v1 为当前稳定协议（含 `session/list`、`session/load`/`session/resume`/`session/close`、`usage_update`），v2 仍为 Preview，`token_usage` 仍在 Draft RFD。需求方已决策：会话同步仅限「厂商 Agent 会话同步至本工具」，默认不导入任何会话，不做跨设备同步与厂商本地历史适配器。

## 决策

1. 只依赖官方 `@agentclientprotocol/sdk` 2.16.1 与 ACP 稳定协议 v1；v2 仅在 `acp-host` 内以 `AcpProtocolAdapter` 预留 opt-in，不进业务层。
2. `acp-host` 运行在 utilityProcess，负责：Agent 子进程生命周期、stdio 换行分隔 JSON-RPC 帧（单帧上限、stderr 独立日志）、`initialize` 能力协商、`session/new|list|load|resume|close|prompt`、权限与 PathGuard、`fs/*` 与 `terminal/*` handler、事件归一化与用量回传；不直接写业务 DB。
3. 会话导入边界：仅本地副本；不跨设备/云端；不读取厂商本地历史文件、不做本地历史适配器（决策 #9）。
4. 默认不导入、不后台轮询：仅用户在会话中心进入「同步厂商会话」并显式多选后导入；发现批次写 `session_import_runs`，不落转录。
5. 导入流程：`session/load(sessionId, cwd, mcpServers: [])`，回放期间 `session/update` 全部进入暂存区按 `origin=acp_replay` 归一化；成功后单 SQLite 事务原子重建转录投影并写导入记录；按能力调用 `session/close`；单会话超时约 120 秒；单飞锁；默认上限 20,000 条或 20 MB，超出截断并标注 `truncated`。
6. 能力驱动降级：`list` + `loadSession` → 可导入并续聊；仅 `resume` → 仅手动 `sessionId` 直接续聊并标注历史未回放；仅 `list` → 仅元数据；能力缺失 → 直接提示原因并引导「上下文包新建会话」（路径 C），不显示无意义导入按钮。
7. 续聊：优先 `session/resume`（带应用 MCP 桥），仅支持 `loadSession` 时用 `session/load`（带 MCP 桥）并幂等重建；续聊实时事件 `origin=acp_live`；从不调用 `session/delete`/`session/set_title`，不向厂商写回；「从本工具移除」只删本地副本。
8. 幂等与冲突：回放快照 + 本地增量；冲突项双保留并分别标注「厂商记录 / 本工具记录」；未知 `sessionUpdate` 保留原始 payload 并显示「不支持的更新类型」。
9. 用量：默认不声明 Draft `clientCapabilities.session.tokenUsage`，仅在用户开启实验开关后声明并采集；`usage_update` 作为快照写入 `session_usage` 与 `usage_records(kind=session_snapshot)`，不按回合累加；回放不计用量。
10. 导入内容视为不可信外部内容：Markdown 净化、不自动执行历史工具调用、不作为系统指令；`cwd` 必须为绝对路径且存在，越出已配置工作区根时导入仅只读展示，继续会话前需显式确认授权。

## 后果

- CI 依赖独立实现的 `tests/mock-acp-agent`（完整/仅 list/仅 load/仅 resume/不支持等能力配置，`usage_update`、Draft `token_usage`、未知 update 与错误帧）做契约测试。
- 真实 2 个 ACP Agent 的能力矩阵与用量实测为 8.4 #3 硬门槛，待需求方提供后补验；能力矩阵仅用于 UI 提示与降级，不作为兼容性承诺。
- 相关数据模型：`sessions.origin(local/acp_imported)`、`resume_mode(load/resume)`、`import_state_json`；`session_events.origin(local/acp_live/acp_replay)`。

## 备选

- 各厂商私有 SDK/适配器：绑定厂商、维护成本高，否决。
- 跨设备同步与 E2E 加密：移出 V1（P2 如确有需要再重新设计），否决。
- 厂商本地历史只读适配器：需求方决策 #9 移除；P2 仅保留「如届时确有需要」的评估项。
- 后台轮询自动导入厂商会话：违反默认不导入与最小权限原则，否决。
