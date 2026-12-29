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

## 5. 2026-12-28“我的任务”空响应修复记录（未重新执行真实凭据复测）

- 用户截图现象：账号密码配置完备、执行 ID 留空（默认拉取我负责的任务）时，测试连接 Toast 为 `「禅道」连接失败：外部返回格式不符合预期`；数据源卡片错误为 `外部返回格式不符合预期（ZenTao 我的任务: empty response body）[schema_mismatch]`。该错误来自 SDK `readJsonBody` 收到 2xx 空响应体，并非网络不可达或认证失败。
- 根因（基于上游源码只读分析）：目标实例运行禅道 23.0；`api/v1/entries/tasks.php` 默认“我的任务”分支调用 `my/task`，而 `module/my/control.php::task()` 在 `strict_types=1` 下把 `'id_desc'` 传入 `int $param` 触发 TypeError，上游返回 2xx 空响应体。未访问任何写接口或修改上游数据。
- 修复：插件 `0.3.1` 在 `executionId` 留空时改请求 `GET {apiBase}/tasks?search=1&assignedTo={account}&page={page}&limit={limit}`（该 search 分支在禅道 18.5、18.12、20.0、21.7.9、23.0 均存在）；账号密码模式由主进程传入账号，Token 模式无账号时先只读 `GET {apiBase}/user` 读取 `profile.account`；业务请求保持 GET-only 与同源 egress 白名单。
- 验证状态：已由 `packages/plugins/zentao/test/zentao.test.ts`、`apps/desktop/test/inbox/sources-service.test.ts`、`tests/mock-services/test/zentao.test.mjs` 与 `tests/e2e/specs/m8-zentao.spec.ts` 覆盖；**初始修复时未持有有效真实登录凭据，随后在用户提供测试凭据后完成真实复测**，结果见 §6。

## 6. 2026-12-28 修复后真实凭据复测（通过）

- 目标地址：`http://192.168.2.211/zentao/api.php/v1`（规范化后）。
- 出网与只读约束：`allowPrivateNetwork: true`、`allowLoopback: false`、`readOnlyOnly: true`、`rejectRedirects: true`；登录通道仅精确 `POST {apiBase}/tokens`，业务与测试连接通道强制 GET-only。
- 凭据处理：使用用户在本会话内提供的测试凭据，通过生产 `requestZentaoToken` 换取 Token；账号/密码/Token 仅存在于进程内存，未写入脚本、配置、数据库、日志或证据；临时验证测试文件已删除。证据未记录账号、密码、Token、请求头、响应体原文、任务标题或指派人。
- 复测结果（由 Node 侧调用生产出网守卫、登录模块与禅道插件完成，未执行桌面 UI 逐项点击；UI 流程由 mock E2E 覆盖）：
  - 账号密码模式（插件配置含 `baseUrl`、`token`、`account`、`pageSize: 20`）：`testConnection` 通过（`GET /tasks?search=1&assignedTo=<当前账号>`）；`runPluginSync` full 分页 `pages: 1`、`itemCount: 2`、`duplicates: 0`、`hasMore: false`，全部条目 `externalId` 为 `zentao:task:*` 且 `title`、`updatedAt` 规范化有效。
  - Token 模式（不传 `account`，先 `GET /user` 解析 `profile.account` 再 `GET /tasks?search=1&assignedTo=<当前账号>`）：`testConnection` 通过；`runPluginSync` full 分页同样 `pages: 1`、`itemCount: 2`、`duplicates: 0`、`hasMore: false`，全部条目规范化有效。
- 结论：2026-12-28 用户反馈的“配置完备时测试连接/同步失败（2xx 空响应体）”已在真实实例复测通过；复测期间业务与测试连接请求均经 GET-only 守卫，未执行任何业务写请求。

## 7. 2026-12-29 仅同步未开始/进行中任务（源码核对，未做真实实例复测）

- 需求：收件箱禅道数据源「立即同步」只拉取状态为未开始（`wait`）与进行中（`doing`）的任务；其他状态（`done`、`closed`、`pause`、`cancel` 等）不进入收件箱，分页与 `total` 以筛选后的结果为准。
- 上游源码只读核对（GitHub 禅道 23.0 tag `zentaopms_23.0_20261214`，未对真实实例发起任何请求）：
  - `api/v1/entries/tasks.php`：`GET /tasks` 的 `search=1` 分支将 query 的 `status` 传入任务查询并转换为逗号分隔状态列表，`isValidTaskStatus()` 接受逗号分隔的多状态值；因此“我的任务”可使用 `search=1&assignedTo={account}&status=wait,doing`。
  - 执行任务分支：`GET /executions/{executionId}/tasks` 经 `execution->getTasks` → `fetchExecutionTasks` 以 `in()` 条件构造状态过滤并调用 `helper::dbIN()`，同样支持 `status=wait,doing` 多状态过滤。
- 修复：插件 `0.3.2` 在两个任务端点固定附加 `status=wait,doing`，并在客户端兜底跳过非 `wait`/`doing` 任务（含对象形式 `{ code, name }`）；mock 服务支持并校验 `status` 列表，过滤在分页/`total` 之前；安全边界（GET-only、精确 `POST /tokens`、egress 白名单、凭据不落盘）保持不变。
- **验证状态（诚实声明）**：本轮未持有有效真实禅道凭据，**未在真实实例复测** `status=wait,doing` 的实际响应、`total` 与分页；不记录或推断真实实例结果。已由 `packages/plugins/zentao/test/zentao.test.ts`、`tests/mock-services/test/zentao.test.mjs`、`apps/desktop/test/inbox/sources-service.test.ts`、插件宿主烟雾与 `tests/e2e/specs/m8-zentao.spec.ts` 覆盖；真实实例行为待有凭据时只读复核。

## 8. 2026-12-29 `lastEditedDate: null` 兼容修复（未做真实实例复测）

- 用户报错：同步任务失败，`外部返回格式不符合预期（ZenTao task[0] shape mismatch: lastEditedDate: Invalid input: expected string, received null）[schema_mismatch]`。
- 根因：禅道对创建后从未编辑的任务返回 `lastEditedDate: null`；插件 `0.3.2` 的任务 schema 仅接受字符串，导致整页任务校验失败。
- 修复：插件 `0.3.3` 允许 `lastEditedDate` 为 `null`/缺失/空串，并按 `openedDate` → `assignedDate` → `startedDate` 顺序回退首个可解析时间作为 `updatedAt`（无时区按 `+08:00` 转 UTC）；显式非法字符串或无任何可用日期仍报 `schema_mismatch`。只读 GET-only、`status=wait,doing` 与分页逻辑不变。
- 验证状态：本轮未持有真实禅道凭据，**未在真实实例复测**；由 `packages/plugins/zentao/test/zentao.test.ts` 覆盖（含 `null` 回退与全部缺失报错用例），并运行相关桌面插件/数据源回归通过。
