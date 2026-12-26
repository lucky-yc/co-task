# ADR-0022：禅道 REST API v1 只读数据源、受控登录与私网出网策略

- 状态：已接受（2026-12-26；M8 紧急任务；业务接口严格只读）
- 相关：ADR-0020、`docs/privacy.md`、`docs/plan/m8-verification-matrix.md`、官方 v1 文档（`/book/api/664.html`、`/book/api/715.html`）

## 背景

用户提供禅道地址 `http://10.10.0.66/zentao/api.php/v1`（内网 HTTP + REST API v1），要求仅只读调试，**严禁访问创建、修改、删除类接口**。现有 SDK egress guard 默认拒绝私网/回环解析，且未强制所有插件请求 GET-only；既有禅道适配器使用契约阶段的 `/api.php/v1/my-tasks`（非真实 v1）。真实 v1 认证为 `POST /api.php/v1/tokens`（`{account,password}` → `{token}`），后续请求头 `Token`；任务列表为 `GET /api.php/v1/executions/{executionId}/tasks`，响应 `{page,total,limit,tasks}`。

## 决策

### 1. 只读硬守卫（GET-only）
- `packages/plugin-sdk/src/host.ts` 的 egress guard 增加 `readOnlyOnly?: boolean`；发网前校验方法只能是 `GET`，否则抛出错误码 `read_only_violation`（现有 `INBOX_ERROR_CODES` 同步扩展并在 `PluginHostService` 白名单校验）。
- `apps/desktop/src/workers/plugin-host.ts` 对 `manifest.readOnly === true` 的插件**强制**启用 `readOnlyOnly`；主进程只透传源配置类选项，渲染进程/插件无法关闭该守卫；插件绕过 manifest 也无法发送非 GET。
- 业务同步与测试连接只能走插件 worker 的 GET-only 通道；所有重定向跳同样仅允许 GET。

### 2. 私网出网 `allowPrivateNetwork`
- `EgressGuardOptions` / worker / `PluginHostService` / `runPluginSync` / `runPluginTestConnection` 增加 `allowPrivateNetwork?: boolean`（默认 false），按源显式持久化（`inbox_sources.allow_private_network`）。
- 仅允许 allowlist 主机解析到 **RFC1918 IPv4 私网**（10/8、172.16/12、192.168/16）；回环（localhost/127/8/::1）仍只由 `allowLoopback` 单独控制；链路本地（169.254/16、fe80::/10，含云元数据 169.254.169.254）、保留段、未指定、组播、IPv6 ULA 等始终拦截。
- 保留 DNS 解析全量校验与首地址钉选，重定向逐跳复验与重新钉选；携带认证头（`Token`、`Authorization`、`Cookie` 等）的请求遇到跨源重定向直接拒绝，不转发认证头；不跳过 TLS 校验。

### 3. 禅道 v1 适配器
- 适配器升级 `0.2.0`，manifest 保持 `readOnly: true`、`permissions.network: ['$config.baseUrl']`、`secrets: ['token']`；新增必填 `executionId`（纯数字），可选 `pageSize`（默认 20，上限 100）。
- `baseUrl` 规范化：仅 http/https，拒绝 userinfo/query/hash；支持填写 `http://host/zentao/api.php/v1` 或 `http://host/zentao`，统一补全为 `{siteRoot}/api.php/v1`，保留子路径。
- `pull` 仅 GET `{apiBase}/executions/{executionId}/tasks?page=&limit=`，头 `Accept: application/json`、`Token: <token>`；响应 `{page,total,limit,tasks}`，`hasMore = page * limit < total`（缺失 total 时 `tasks.length >= limit`），`nextCursor = String(page+1)`；401 → `auth_expired`，429 → `rate_limited`，结构/时间非法 → `schema_mismatch`，403 给出权限提示。
- 字段映射：`externalId = zentao:task:{id}`、`title=name`、`assignee=assignedToRealName || assignedTo.realname || assignedTo.account`、`description=desc`、`updatedAt=parseZentaoDate(lastEditedDate)`（支持 +08 无时区与 ISO Z）；`raw` 保留原始字段并加 `itemType:'task'`。不信任响应中的任意 URL（本次不生成详情链接）。
- `sources-service.ts#sourceTypeFor` 优先读取 `raw.itemType`，再兼容旧的 `raw.type`，避免 Bug 的 `type` 字段误判。
- 增量 `since` 仅做客户端过滤，不阻断游标推进；`testConnection` 为轻量 GET。

### 4. 受控登录换 Token（唯一非 GET 白名单）
- 新增 `apps/desktop/src/main/services/inbox/zentao-auth.ts` 与 IPC `sources:zentaoLogin`；仅当用户显式点击登录时调用。
- 输入 `sourceId/account/password`（密码仅在单次 IPC 内存中），`baseUrl`/`allowLoopback`/`allowPrivateNetwork` 取自已保存源配置；规范化后请求地址必须精确等于 `{apiBase}/tokens`；复用 egress guard（关闭 redirects）且只允许该路径 `POST`，不跨源/不跟随重定向。
- 请求体 `{account,password}`，响应必须含非空字符串 `token`；通过 `safeStorage` 加密写入 secrets（ref `source:<sourceId>:token`），立即释放密码/响应引用；IPC 只返回 `{ok:true}`，不含 Token、不回显错误体细节、不自动重试、不落盘/日志/worker/证据。错误统一中文提示（凭据错误/接口未开启/网络不可达等）。
- 也支持直接粘贴 Token 保存。

### 5. UI 与真实联调口径
- `InboxPage` 禅道表单增加执行 ID、每页数量、账号密码一次登录换 Token 可选方式、`allowLoopback` 与 `allowPrivateNetwork` 分开展示；`http://` 地址显示“仅内网 HTTP 明文传输，请确认网络可信”警告；凭据保存后不回显。源列表摘要显示禅道 v1 配置（不含 Token）。
- mock：`tests/mock-services` 提供 v1 `/tokens` 与 `/executions/:id/tasks`，非 GET 业务请求 405 并记录，断言同步期间除显式登录外只有 GET、零业务写触达。
- 真实只读联调目标 `http://10.10.0.66/zentao/api.php/v1`；凭据仅运行期使用，不写入任何文件；记录方法+路径审计（无 header/body/token）。网络不可达、凭据/执行 ID 缺失或接口未开启时如实登记阻塞，不绕过安全控制，不调用任何业务写接口。

## 影响与权衡
- 所有内置数据源插件因 `readOnly: true` 均受 GET-only 硬守卫约束；现有 feishu/github/zentao 仅使用 GET，无回归。
- 私网放行按源显式开启且仅 RFC1918，内网 HTTP 明文风险由 UI 显式警告；不提供跳过 TLS 校验选项。
- 任务主链路优先；需求/Bug 等 v1 端点仅在真机只读验证与时间允许时追加，未验证不启用。
