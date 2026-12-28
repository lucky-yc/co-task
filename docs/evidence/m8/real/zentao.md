# M8.3 禅道 REST API v1 真实只读联调证据（脱敏）

- 日期：2026-12-26
- 目标地址：`http://10.10.0.66/zentao/api.php/v1`（规范化后）。
- 出网与只读配置：`allowPrivateNetwork: true`、`allowLoopback: false`、`readOnlyOnly: true`、`rejectRedirects: true`；登录与业务请求均经过 `createEgressGuard`，业务通道强制 GET-only。
- 安全边界：凭据仅在进程内存中读取/使用，未写入脚本、配置、数据库、日志或证据；密码在换取 Token 后立即清除；证据不记录账号、密码、Token、Authorization/Token 请求头、请求体、响应体原文、任务标题或指派人。临时探针脚本已删除。

## 1. 登录与只读联调审计

| 步骤 | 方法 | 路径 | 状态码 | 说明 |
|---|---|---|---|---|
| 用户显式触发登录 | POST | `/zentao/api.php/v1/tokens` | 201 | 唯一允许的非 GET 请求，精确匹配规范化 `/tokens` 端点；响应含 Token（未记录值） |
| 执行列表探测 | GET | `/zentao/api.php/v1/executions?limit=100` | 200 | 响应包含 `page`/`total`/`limit`/`executions`；`total: 187`，本次返回 100 条（仅记录数量） |
| 任务只读拉取 | GET | `/zentao/api.php/v1/executions/335/tasks?page=1&limit=20` | 200 | 使用生产禅道插件 `pull` 解析（`executionId: 335`，`pageSize: 20`） |

最终审计摘要：

- `methodsAfterLogin: ["GET"]`（登录之后仅出现 GET）。
- `auditContainsSecrets: false`（审计不包含凭据、请求头或响应体）。
- 最终请求集合仅包含上表 3 条；未访问任何创建、修改、删除类接口。

补充只读探测（同一只读约束下的早期发现请求，均为 GET 且返回 200）：`GET /zentao/api.php/v1/projects?limit=100`（返回 39 个项目）、`GET /zentao/api.php/v1/projects/1/executions?limit=100`（0 条执行）。未记录项目/执行名称。

## 2. 生产插件拉取结果

- 调用生产 `packages/plugins/zentao` 适配器 `pull(ctx, { pageSize: 20 })`，目标执行 ID `335`。
- 返回条目数：`2`；`hasMore: false`。
- 规范化校验：`normalizedValid: true`（`externalId` 为 `zentao:task:*` 形式、`title` 为字符串、`updatedAt` 可解析）。
- 任务内容、标题、指派人、项目/执行名称等业务字段未摘录到证据中。

## 3. 与计划要求的对照与限制

- 已验证：真实目标下 `allowPrivateNetwork` 放行 RFC1918 私网（`allowLoopback: false`）；仅一次精确 `POST /tokens` 登录后所有业务请求均为 GET；生产适配器能从真实 v1 接口拉取并规范化任务；审计未包含凭据。
- 限制：
  1. 仅实际拉取了执行 ID `335` 的第一页任务（2 条，`hasMore: false`），未穷举 187 个执行或更后分页；未验证不同执行类型/自定义字段差异。
  2. 目标为 HTTP 明文（内网），由用户显式开启 `allowPrivateNetwork` 并在 UI 显示告警；未在此真实目标验证 HTTPS/TLS 形态。
  3. 未测试真实服务端的 Token 过期/撤销、限流（429）与 403 场景（对应映射由单测与 mock 覆盖）；未执行任何写接口（含修改、删除、创建任务等），也不尝试探测其存在。
  4. 真实只读联调由 Node 侧探针调用生产出网守卫与禅道插件完成；桌面 UI 登录/同步/转任务/审计/明文扫描由 mock 服务 E2E 覆盖（见 `docs/evidence/m8/mock/`）。

## 4. 2026-12-28 配置改版后复测记录（登录未通过）

- 目标地址：`http://192.168.2.211/zentao/api.php/v1`（规范化后）。
- 出网与只读约束：`allowPrivateNetwork: true`、`allowLoopback: false`；业务通道强制 GET-only；仅按用户提供的测试凭据执行登录尝试，账号、密码与 Token 未写入脚本、配置、日志或证据。
- 审计结果：

| 步骤 | 方法 | 路径 | 状态码 | 说明 |
|---|---|---|---|---|
| 账号密码登录换取 Token | POST | `/zentao/api.php/v1/tokens` | 400 | 上游返回登录失败提示（用户名或密码不正确）；未记录账号/密码/请求体/响应体原文 |

- 结论：登录未取得 Token，未重试以避免账号锁定风险，未发起任何业务 GET 请求，也未执行任何写接口；本次未能完成最新配置改版后的真实数据对接测试，真实同步仍需在确认账号/密码或账号状态后复测。桌面 UI 的默认账号密码登录、自动换取 Token、Token 模式、执行 ID 与多执行游标、字段映射移除及明文凭据扫描由单元测试与 mock E2E 覆盖。
