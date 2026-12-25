# ADR-0006: Mock 先行口径、M0 六项冒烟与真实补验清单

- 状态：Accepted
- 日期：2026-12-25
- 相关：方案书 §8.2、§8.4、§9；WBS E0

## 背景

需求方已确认外部依赖「Mock 先行，真实联调后补」。当前无真实 ACP Agent、无三源测试账号、无代码签名证书、无 macOS 机器。

## 决策

1. M0 及后续模块以 mock 与契约测试打通主线；真实环境验证作为后续补验；**不得用 mock 结果冒充真实兼容性结论**。
2. `tests/mock-acp-agent` 用独立 JSON-RPC over stdio 实现（不复用官方 SDK 服务端，避免同源盲区），提供能力配置（完整 / 仅 list / 仅 load / 仅 resume / 不支持）、`usage_update`、Draft `token_usage`、未知 `sessionUpdate` 变体与错误帧；契约测试用官方 SDK 客户端驱动。
3. `tests/mock-services` 提供禅道、飞书多维表格、GitHub Issues 与 OpenAI-compatible 的本地 mock 服务（分页、增量、去重、401/429、结构异常）。mock 依据官方 schema/文档并记录假设。
4. M0 六项冒烟统一由 `pnpm m0:smoke` 运行，证据（日志/截图/基线/摘要 JSON）存 `docs/evidence/m0/`：
   1. 透明窗体：Electron Windows 11 原型（无边框/透明/置顶/不进任务栏、背景 alpha 20–100、折叠、点击穿透 + 全局快捷键恢复、位置记忆），截图/录屏证据；
   2. ACP：mock-acp-agent + 官方 SDK 客户端跑通握手、流式、权限、fs/terminal、取消、`session/list|load|resume|close`、用量变体；
   3. MCP 建任务：mock Agent 经 `mcp-bridge` stdio 调用本地 RPC stub `task_create`：默认关闭转待确认/拒绝、开启后自动创建、`session_token` 作用域不可伪造；
   4. 插件宿主 + 三源：plugin-host utilityProcess + 出网白名单代理 + 三源最小适配器对本地 mock 服务验证首次/增量/分页/去重/401/429/结构异常 + 清单契约；
   5. 厂商会话回放导入：mock Agent `list → 多选 → load` 回放（重复 id、未知类型、工具历史），临时 SQLite 验证暂存、成功后原子替换、重复刷新幂等、超限截断；
   6. 签名/更新：Windows 未签名 NSIS 包 + 本地更新源 v0.0.1→v0.0.2 冒烟，形成签名/公证 runbook。
5. 真实补验清单（不阻塞 M0–M5 mock 主线）：
   - 2 个真实 ACP Agent：握手/流式/权限/取消/终端/压缩重连、`session/list|load|resume|close`、`usage_update`/`token_usage` 实测（8.4 #3 硬门槛）；
   - 禅道、飞书多维表格、GitHub Issues 测试账号与真实鉴权/限流联调；禅道目标版本 REST 与鉴权假设；
   - Windows 代码签名证书、Apple Developer ID + 公证、macOS 13+ 机器与真实 staging 更新（8.4 #11 与 macOS 验证）；
   - 镜像/代理/管理员或开发者模式权限（如工具链/原生模块需要）；
   - 开放插件 SDK 许可证与独立仓库归属（M0 汇报时确认；建议 Apache-2.0、V1 暂留 monorepo）。
6. 缺口口径：M6/M7 在 8.4 #3、#11 与 macOS 未补验时只能标为带缺口的里程碑，不称「可发布」，不打 `v1.0.0-rc.1`；是否接受预发布由需求方决定。汇报必须区分单测/mock/真实、Windows/macOS、自动/人工；未运行直接写「未验证」及影响。

## 后果

- mock 需按官方 schema 持续维护并记录假设与保真边界；真实输入到位后插入补验任务，不返工架构。
- 8.4 验收矩阵每条需标注证据类型与验证环境。

## 备选

- 等待真实凭据再开工：阻塞主线，否决。
- 用 mock 结果替代真实验收：误导决策，否决。
