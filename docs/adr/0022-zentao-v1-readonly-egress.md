# ADR-0022：禅道 REST API v1 只读数据源、受控登录与私网出网策略

- 状态：已接受（2026-12-26；M8 紧急任务；业务接口严格只读）
- 相关：ADR-0020、`docs/privacy.md`、`docs/plan/m8-verification-matrix.md`、官方 v1 文档（`/book/api/664.html`、`/book/api/715.html`）

## 背景

用户提供禅道地址 `http://10.10.0.66/zentao/api.php/v1`（内网 HTTP + REST API v1），要求仅只读调试，**严禁访问创建、修改、删除类接口**。现有 SDK egress guard 默认拒绝私网/回环解析，且未强制所有插件请求 GET-only；既有禅道适配器使用契约阶段的 `/api.php/v1/my-tasks`（非真实 v1）。真实 v1 认证为 `POST /api.php/v1/tokens`（`{account,password}` → `{token}`），后续请求头 `Token`；任务列表为 `GET /api.php/v1/executions/{executionId}/tasks`，响应 `{page,total,limit,tasks}`。

## 决策

### 1. 只读硬守卫（GET-only）
- `packages/plugin-sdk/src/host.ts` 的 egress guard 增加 `readOnlyOnly?: boolean`；发网前校验方法只能是 `GET`，否则抛出错误码 `read_only_violation`（现有 `INBOX_ERROR_CODES` 同步扩展并在 `PluginHostService` 白名单校验）。
- **适用范围修正**：manifest v1 冻结契约中的 `readOnly: true` 表示“插件无外部写回”，不等价于 HTTP GET-only（飞书多维表格需要 `POST` 获取 tenant access token 并 `POST .../records/search`，GitHub 也非显式 GET-only）。`apps/desktop/src/workers/plugin-host.ts` 仅对显式登记的 GET-only 插件（`GET_ONLY_PLUGIN_IDS = { zentao }`，且 `manifest.readOnly === true`）强制启用 `readOnlyOnly`；主进程/请求无法覆盖该布尔值。
- 禅道的业务同步与测试连接经 worker 只能走 GET-only 通道；所有重定向跳同样仅允许 GET。
- **守卫边界（诚实声明）**：该守卫拦截通过插件 `ctx.fetch`/egress guard 发出的请求。Electron utilityProcess 不是针对恶意插件代码的完整 Node 沙箱，插件代码理论上仍可直接调用全局 `fetch`/`http` 等绕过 `ctx.fetch`；当前 worker 只加载内置受信任的一等插件（禅道/飞书/GitHub），且没有动态加载第三方插件的入口。若未来允许第三方插件，需要进程/OS 级网络隔离或代码签名/权限审查，不能仅依赖本守卫。

### 2. 私网出网 `allowPrivateNetwork`
- `EgressGuardOptions` / worker / `PluginHostService` / `runPluginSync` / `runPluginTestConnection` 增加 `allowPrivateNetwork?: boolean`（默认 false），按源显式持久化（`inbox_sources.allow_private_network`）。
- 仅允许 allowlist 主机解析到 **RFC1918 IPv4 私网**（10/8、172.16/12、192.168/16）；回环（localhost/127/8/::1）仍只由 `allowLoopback` 单独控制；链路本地（169.254/16、fe80::/10，含云元数据 169.254.169.254）、保留段、未指定、组播、IPv6 ULA 等始终拦截。
- 保留 DNS 解析全量校验与首地址钉选，重定向逐跳复验与重新钉选；携带认证头（`Token`、`Authorization`、`Cookie` 等）的请求遇到跨源重定向直接拒绝，不转发认证头；不跳过 TLS 校验。

### 3. 禅道 v1 适配器
- 适配器升级 `0.2.0`，manifest 保持 `readOnly: true`、`permissions.network: ['$config.baseUrl']`、`secrets: ['token']`；新增必填 `executionId`（纯数字），可选 `pageSize`（默认 20，上限 100）。
- `baseUrl` 规范化：仅 http/https，拒绝 userinfo/query/hash；支持填写 `http://host/zentao/api.php/v1` 或 `http://host/zentao`，统一补全为 `{siteRoot}/api.php/v1`，保留子路径。
- `pull` 仅 GET `{apiBase}/executions/{executionId}/tasks?page=&limit=`，头 `Accept: application/json`、`Token: <token>`；响应 `{page,total,limit,tasks}`。分页以响应中的 `limit`（为正整数时，否则回退请求 `limit`）为 `effectiveLimit`：有 `total` 时 `hasMore = page * effectiveLimit < total`，缺失 `total` 时 `hasMore = tasks.length >= effectiveLimit`，`nextCursor = String(page+1)`；401 与 403 均映射 `auth_expired`（保留 `status` 与中文权限提示），429 → `rate_limited`（含 `Retry-After`），结构/时间非法 → `schema_mismatch`。
- 字段映射：`externalId = zentao:task:{id}`、`title=name`、`assignee=assignedToRealName || assignedTo.realname || assignedTo.account`、`description=desc`、`updatedAt=parseZentaoDate(lastEditedDate)`（支持 +08 无时区与 ISO Z）；`raw` 保留原始字段并加 `itemType:'task'`。不信任响应中的任意 URL（本次不生成详情链接）。
- `sources-service.ts#sourceTypeFor` 优先读取 `raw.itemType`，再兼容旧的 `raw.type`，避免 Bug 的 `type` 字段误判。
- 增量 `since` 仅做客户端过滤，不阻断游标推进；`testConnection` 为轻量 GET。

### 4. 受控登录换 Token（唯一非 GET 白名单）
- 新增 `apps/desktop/src/main/services/inbox/zentao-auth.ts` 与 IPC `sources:zentaoLogin`；仅当用户显式点击登录时调用。
- 输入 `sourceId/account/password`（密码仅在单次 IPC 内存中），`baseUrl`/`allowLoopback`/`allowPrivateNetwork` 取自已保存源配置；规范化后请求地址必须精确等于 `{apiBase}/tokens`；复用 egress guard（关闭 redirects）且只允许该路径 `POST`，不跨源/不跟随重定向。
- 请求体 `{account,password}`，响应必须含非空字符串 `token`；通过 `safeStorage` 加密写入 secrets（ref `source:<sourceId>:token`），立即释放密码/响应引用；IPC 只返回 `{ok:true}`，不含 Token、不回显错误体细节、不自动重试、不落盘/日志/worker/证据。错误统一中文提示（凭据错误/接口未开启/网络不可达等）。
- 也支持直接粘贴 Token 保存。
- 允许“仅缺 secret 时保存非敏感配置”的待登录态仅限 `pluginId === 'zentao'`（供账号密码登录流先保存 baseUrl/executionId）；飞书/GitHub 等仍要求必填 secret 后保存。

### 5. UI 与真实联调口径
- `InboxPage` 禅道表单增加执行 ID、每页数量、账号密码一次登录换 Token 可选方式、`allowLoopback` 与 `allowPrivateNetwork` 分开展示；`http://` 地址显示“仅内网 HTTP 明文传输，请确认网络可信”警告；凭据保存后不回显。源列表摘要显示禅道 v1 配置（不含 Token）。
- mock：`tests/mock-services` 提供 v1 `/tokens` 与 `/executions/:id/tasks`，非 GET 业务请求 405 并记录，断言同步期间除显式登录外只有 GET、零业务写触达。
- 真实只读联调目标 `http://10.10.0.66/zentao/api.php/v1`；凭据仅运行期使用，不写入任何文件；记录方法+路径审计（无 header/body/token）。网络不可达、凭据/执行 ID 缺失或接口未开启时如实登记阻塞，不绕过安全控制，不调用任何业务写接口。

## 影响与权衡
- GET-only 硬守卫仅作用于显式登记的禅道插件；飞书多维表格的 POST 鉴权/检索通过 worker 路径回归测试确认不受影响，避免把 `readOnly` 误当 GET-only 造成既有数据源回归。
- 守卫仅覆盖 `ctx.fetch` 出网路径，不宣称能阻止恶意插件代码直接使用全局网络 API；当前仅加载内置受信任插件。
- 私网放行按源显式开启且仅 RFC1918，内网 HTTP 明文风险由 UI 显式警告；不提供跳过 TLS 校验选项。
- 任务主链路优先；需求/Bug 等 v1 端点仅在真机只读验证与时间允许时追加，未验证不启用。

## 补充决策（2026-12-28）：禅道 23.0 下“我的任务”改用 `search=1&assignedTo`

### 根因
- 真实实例（禅道 23.0）在账号密码配置完备时，测试连接与同步均报 `外部返回格式不符合预期`，卡片错误为 `外部返回格式不符合预期（ZenTao 我的任务: empty response body）[schema_mismatch]`。
- 上游源码分析：`api/v1/entries/tasks.php` 默认“我的任务”分支路由到 `my/task` 控制器并按 `(type, order, total, limit, page)` 传参；`module/my/control.php::task(string $browseType='assignedTo', int $param=0, string $orderBy='id_desc', ...)` 在 `strict_types=1` 下把 `'id_desc'` 传给 `int $param` 触发 TypeError，接口返回 2xx 空响应体，插件 `readJsonBody` 因而映射为 `schema_mismatch`（不是认证失败或网络失败）。

### 决策
- 适配器（`0.3.1`）在 `executionId` 留空时改为 `GET {apiBase}/tasks?search=1&assignedTo={encodeURIComponent(account)}&page={page}&limit={limit}`；该 search 分支在禅道 18.5、18.12、20.0、21.7.9、23.0 的 `tasks.php` 均存在，走 `task->getListByCondition`，返回统一的 `{page,total,limit,tasks}`，其中 `assignedTo` 经 `cast('user')` 为 `{id,account,avatar,realname}` 或 `null`，`lastEditedDate` 经 `cast('time')` 为 UTC ISO 时间。
- 账号来源：账号密码模式由主进程在登录换 Token 后把 `account` 传入插件配置；Token 模式 UI 不保存账号，适配器在需要“我的任务”时先 `GET {apiBase}/user`（同样带 `Token` 头、GET-only、经过 egress guard）读取 `profile.account`，缺失或结构不符映射 `schema_mismatch`。`/user` 与 `/tasks` 同源，符合 `permissions.network: ['$config.baseUrl']` 白名单。
- 保持既有安全边界：禅道业务与测试连接仍只允许 GET；唯一非 GET 仍为显式登录的精确 `POST {apiBase}/tokens`；不新增写接口、不跳过 TLS、私网仅显式 RFC1918 放行。
- 分页游标、增量客户端 `since` 过滤、`testConnection` 轻量探测、字段规范化与错误映射保持不变；mock 服务与单测/E2E 同步覆盖 `GET /user`、`search=1&assignedTo` 与跨账号过滤，默认“我的任务”测试数据中将任务 101/102/107 归属 `mock-user`（共 3 条）。

### 验证口径
- 单测/mock/E2E 覆盖修复后的默认“我的任务”路径、Token 模式无账号时 `GET /user` 解析、GET-only 约束与错误映射。
- 2026-12-28 使用有效测试凭据在真实实例 `http://192.168.2.211/zentao/api.php/v1` 复测通过：账号密码模式与 Token 模式（无 `account`，经 `GET /user`）的测试连接均通过，只读同步均 `pages: 1`、`itemCount: 2`、`duplicates: 0`、`hasMore: false` 且规范化有效；未执行桌面 UI 逐项点击（由 mock E2E 覆盖），详见 `docs/evidence/m8/real/zentao.md` §6。

## 补充决策（2026-12-29）：收件箱仅同步未开始和进行中的任务

### 需求与口径
- 收件箱禅道数据源点击「立即同步」（含测试连接的轻量探测）时，只拉取禅道中状态为**未开始（`wait`）**与**进行中（`doing`）**的任务；`done`（已完成）、`closed`（已关闭）、`pause`（已暂停）、`cancel`（已取消）以及自定义/未知状态不进入收件箱。
- 分页与 `hasMore` 基于筛选后的结果：优先由禅道服务端过滤，使响应 `total` 只统计 `wait`/`doing` 任务；客户端再做状态兜底过滤。

### 决策
- 插件升级 `0.3.2`：`executionId` 留空的“我的任务”请求改为 `GET {apiBase}/tasks?search=1&assignedTo={account}&status=wait,doing&page=&limit=`；填写执行 ID 时请求 `GET {apiBase}/executions/{executionId}/tasks?status=wait,doing&page=&limit=`。manifest 描述与 `executionId` 说明同步声明仅同步 `wait`/`doing`。
- 上游源码只读核对（禅道 23.0，tag `zentaopms_23.0_20261214` 的 `api/v1/entries/tasks.php` 与 `framework/base/helper.class.php`）：`search=1` 分支把 `status` 参数转为逗号分隔的 `statusList` 并经 `isValidTaskStatus()` 校验；执行任务分支经 `execution->getTasks` → `fetchExecutionTasks` 构造 `in()` 条件并调用 `helper::dbIN()`，两处均支持 `status=wait,doing` 多状态过滤。
- 客户端兜底：`pull` 对每个任务先做结构与日期校验，再只保留状态文本（字符串或 `{ code, name }`，`code` 优先）为 `wait`/`doing`/`未开始`/`进行中` 的项，其余跳过；若远端忽略过滤，`total`/分页仍以响应为准，可能遍历无有效项的页。
- mock 服务两端点新增可选 `status` 逗号分隔列表（合法状态 `wait/doing/done/pause/cancel/closed`，忽略大小写与空白，非法或空值返回 `400 {"error":"invalid_status"}`），状态过滤在分页与 `total` 之前；默认无 `status` 时保持原行为。
- 安全边界不变：禅道业务与测试连接仍只允许 `GET`；唯一非 `GET` 仍为显式登录的精确 `POST {apiBase}/tokens`；不新增写接口、不跳过 TLS；凭据与 Token 不进入日志、数据库、证据或工作区文件。UI 文案不变以避免禅道浅/深色视觉基线漂移。

### 验证口径
- 插件单测、mock 服务单测、桌面 source 同步回归、插件宿主烟雾脚本与 mock E2E 覆盖请求携带 `status=wait,doing`、服务端过滤后 `total`/分页、客户端跳过其他状态与非法 `status` 校验。
- **未执行真实实例复测**：本轮未持有有效真实禅道凭据，不伪造真实同步结果；真实部署对 `status=wait,doing` 的实际响应仍待有凭据时只读复核，详见 `docs/evidence/m8/real/zentao.md` §7。

## 补充决策（2026-12-29）：兼容 `lastEditedDate: null`

### 根因
- 真实任务同步报 `schema_mismatch`：`ZenTao task[0] shape mismatch: lastEditedDate: Invalid input: expected string, received null`。禅道对创建后从未编辑过的任务返回 `lastEditedDate: null`，适配器原 schema 仅接受字符串导致整页同步失败。

### 决策
- 插件升级 `0.3.3`：`lastEditedDate` 允许 `null`/缺失/空串；此时 `updatedAt` 依次回退读取 `openedDate`、`assignedDate`、`startedDate` 中首个非空且可解析的时间（无时区仍按 `+08:00` 转 UTC）。
- 显式非空但无法解析的 `lastEditedDate` 仍映射 `schema_mismatch`；所有回退字段均无可用时间时同样映射 `schema_mismatch`，不伪造纪元时间；备用字段类型放宽为可选未知值以避免误伤。
- 请求、只读边界、状态过滤、分页与游标逻辑不变。

### 验证口径
- 插件单测新增 `lastEditedDate: null` 回退 `openedDate`/`assignedDate` 与全部缺失仍 `schema_mismatch` 的用例，并通过相关桌面插件/数据源回归；未在真实实例重新复测，详见 `docs/evidence/m8/real/zentao.md` §8。
