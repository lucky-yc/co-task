# @cotask/mock-services

内置于一个 Node `http` 进程的 mock HTTP 服务集合：ZenTao、飞书多维表格（Feishu Bitable）、GitHub Issues、
OpenAI 兼容 LLM，以及测试控制端点（reset / mutate）。仅使用 Node 24 内置模块（纯 ESM `.js/.mjs`），
不访问外部网络，所有响应确定性（时间戳均为固定常量，不用 `Date.now()`），日志写 stderr。

> 背景与契约来源：`docs/adr/0003-plugin-sdk-host-egress.md`（内置数据源、统一错误模型、mock 先行）、
> `docs/adr/0006-mock-first-m0-smoke.md`（M0 以 mock 验证首轮/增量/分页/去重/401/429/schema 错误）。

## 运行

```bash
# 仓库根目录启动（监听 127.0.0.1，端口 0 表示随机空闲端口）
node tests/mock-services/src/index.js --port 0
# stdout 只输出一行：
# MOCK_SERVICES_READY {"port":54321,"url":"http://127.0.0.1:54321"}
# stderr 输出请求日志；SIGINT / SIGTERM / SIGBREAK 时关闭服务并退出。
```

在测试代码中（`vitest`、smoke 脚本）直接使用工厂函数：

```js
import { startMockServices } from '../src/index.js';

const service = await startMockServices({ port: 0 }); // 可选 { log: true } 记录请求日志
console.log(service.port, service.url); // service.url === `http://127.0.0.1:${service.port}`
// ... 发请求 ...
await service.close(); // 关闭监听并销毁 keep-alive 连接
```

- `startMockServices({ port = 0, log = false })` 每次返回**独立状态**的实例（互不影响）。
- 仅监听 `127.0.0.1`；所有响应都是 `application/json; charset=utf-8`（304 除外，无响应体）。
- 未知路由 → `404 { "error": "not_found", "method": "<METHOD>", "path": "<path>" }`；
  已知路径但方法不匹配 → `405 { "error": "method_not_allowed", "allow": "<METHOD>" }` + `Allow` 头。
- 请求体解析失败 → `400 { "error": "invalid_json" }`；超过 1 MiB → `413 { "error": "payload_too_large" }`。
- 内部异常 → `500 { "error": "internal_error" }`（堆栈写 stderr）。

## 控制端点

| 方法与路径 | 说明 | 响应 |
| --- | --- | --- |
| `POST /__control/reset` | 重置所有数据集、GitHub ETag 版本与 mutation 计数（请求体忽略） | `{ "ok": true, "reset": true }` |
| `POST /__control/mutate` | 追加/更新已知记录，供“增量拉取”验证；请求体可选 `{ "source": "zentao" \| "feishu" \| "github" \| "all" }`（默认 `all`） | `{ "ok": true, "mutation": <n>, "timestamp": "<ISO>", "mutated": { ... } }` |

`mutate` 的确定性规则：

- mutation 编号 `n` 在实例内从 1 自增（`reset` 后归零）；变更时间 = `2026-12-10T12:00:00.000Z + (n - 1) 分钟`。
- `zentao`：新增任务 `id = 101 + 当前任务数`（首次 108，name `增量任务 #<n>`，status `wait`，负责人 dev1/张三，
  `lastEditedDate` 为 UTC 格式 `YYYY-MM-DD HH:mm:ss`）；更新任务 102：`name = 修复登录页偶发白屏（已更新 #<n>）`
  并刷新 `lastEditedDate`。
- `feishu`：新增 `rec<6 位补零>`（首次 `rec006`，Title `增量多维表格记录 #<n>`，`last_modified_time` 为变更时刻的 epoch 毫秒字符串）；
  更新 `rec001` 的 Title（追加 `（已更新 #<n>）`）与 `last_modified_time`。
- `github`：新增 issue `number = 当前条数 + 1`（首次 7，`id = 1000 + number`，title `增量 Issue #<n>`，`updated_at` 为
  `2026-12-10T12:00:00Z` 形式）；更新 #2 的 title（追加 `（已更新 #<n>）`）与 `updated_at`；
  GitHub 数据版本 +1，使 ETag 变为 `"mock-etag-2"`、`"mock-etag-3"`……
- `mutated` 各字段形状：
  - `zentao`: `{ addedIds: [..], updatedIds: [..], timestamp: "YYYY-MM-DD HH:mm:ss" }`
  - `feishu`: `{ addedIds: [..], updatedIds: [..], timestamp: "<ISO>", lastModifiedTime: "<epoch ms string>" }`
  - `github`: `{ addedIds: [..], addedNumbers: [..], updatedIds: [..], updatedNumbers: [..], updatedAt: "<ISO Z>", etag: "\"mock-etag-N\"" }`
- 未知 `source` → `400 { "error": "invalid_source", "allowed": ["zentao","feishu","github","all"] }`。

`reset` 后：ZenTao 7 条、飞书 5 条、GitHub 6 条、ETag 回到 `"mock-etag-1"`、mutation 计数归零。

## ZenTao

### 认证与当前用户

- `POST /zentao/api.php/v1/tokens`：请求体 `{ "account": "mock-user", "password": "mock-pass" }` → `200 { "token": "zt-valid-token" }`；其它凭据 `401 { "error": "invalid_credentials" }`；非 `POST` → 405。
- `GET /zentao/api.php/v1/user`：需请求头 `Token`，正常返回 `{ "profile": { "id": 1, "account": "mock-user", "realname": "模拟用户" } }`；供 Token 模式未配置账号时解析当前账号。

### 任务查询

请求头 `Token: <token>`（上述两个只读端点共用同一鉴权规则）：

| Token | 结果 |
| --- | --- |
| `zt-valid-token` | `200` 正常数据 |
| `rate-limit-token` | `429`，`Retry-After: 1`，`{ "error": "rate_limited" }` |
| `schema-error-token` | `200` 结构破坏：`/tasks` 返回 `{ "tasks": "not-an-array" }`，`/user` 返回 `{ "profile": {} }` |
| 缺失 / 其它任意值 | `401`，`{ "error": "unauthorized" }` |

- 我的任务：`GET /zentao/api.php/v1/tasks?search=1&assignedTo=<account>&status=<list>&page&limit`；必须带 `search=1` 与非空 `assignedTo`，否则 `400 { "error": "invalid_query" }`；按 `assignedTo.account` 过滤。默认数据中 `mock-user` 拥有任务 `101/102/107`（共 3 条）；`dev2` 拥有 `103/104`，`dev3` 拥有 `106`，任务 `105` 的 `assignedTo` 为 `null`。
- 执行任务：`GET /zentao/api.php/v1/executions/{executionId}/tasks?status=<list>&page&limit`；无 `status` 时返回全部 7 条（`id` 101–107），`executionId` 非纯数字返回 404。
- 任务状态过滤（两端点通用）：可选 `status` 查询参数为逗号分隔的合法状态列表（`wait`/`doing`/`done`/`pause`/`cancel`/`closed`，忽略大小写与空白）；省略 `status` 等价于不过滤；空值、未知状态（如 `all`、`wait,oops`、`wait,`）返回 `400 { "error": "invalid_status" }`。状态过滤发生在 `page`/`limit` 分页与 `total` 统计之前：如执行任务 `status=wait,doing` 共 5 条（`101/102/103/106/107`），`page=2&limit=2` 返回 `[103,106]`；我的任务 `assignedTo=mock-user&status=wait,doing` 共 3 条（`101/102/107`），`status=wait` 共 2 条（`101/107`）。禅道插件固定传 `status=wait,doing`。
- 响应统一为 `{ "page": 1, "total": <n>, "limit": 20, "tasks": [...] }`，`page` 默认 1（最小值 1），`limit` 默认 20、范围 [1, 100]。任务对象含 `assignedTo: { account, realname } | null`、`assignedToRealName`、ISO UTC 的 `lastEditedDate` 等字段。
- `limit=3` 时执行任务分页为 3 页：`[101,102,103]`、`[104,105,106]`、`[107]`；超出范围的 `page` 返回 `tasks: []` 且 `total` 如实反映总数。
- `since` 查询参数被接受并忽略（任务 102 被 mutate 更新后 `lastEditedDate` 变化，插件按 `lastEditedDate` 做增量即可）。
- 业务路径非 `GET` 请求（含修改/删除类路径）统一返回 `405 { "error": "method_not_allowed", "allow": "GET" }`，并在 `/__control/zentao-audit` 记录方法与路径，不改变状态。

## Feishu（飞书多维表格）

### 获取 tenant_access_token

`POST /feishu/auth/v3/tenant_access_token/internal`，请求体 `{ "app_id": "...", "app_secret": "<secret>" }`。

| `app_secret` | 结果 |
| --- | --- |
| `valid-secret` | `200` `{ "code": 0, "msg": "ok", "tenant_access_token": "t-mock-valid", "expire": 7200 }` |
| `rate-limit-secret` | `429`，`Retry-After: 1`，`{ "code": 99991400, "msg": "rate limited" }` |
| 其它 / 缺失 | `401`，`{ "code": 99991663, "msg": "invalid app_secret" }` |

非法 JSON 请求体 → `400 { "error": "invalid_json" }`。

### 搜索记录

`POST /feishu/bitable/v1/apps/{appToken}/tables/{tableId}/records/search?page_size&page_token`，
请求头 `Authorization: Bearer <tenant_access_token>`；可选 `X-Mock-Mode: rate-limit`。请求体被读取但忽略（可为空）。

检查顺序：**认证 → 限流 → `bad-table` 404 → `t-schema-error` → `page_token`/`page_size` → 正常**。

| 条件 | 结果 |
| --- | --- |
| 缺失 / 非 `Bearer` / `t-expired` / 其它未知 token | `401`，`{ "code": 99991663, "msg": "token expired" }` |
| Bearer 为 `t-rate-limit`，或 `X-Mock-Mode: rate-limit`（需已认证 token） | `429`，`Retry-After: 1`，`{ "code": 1254290, "msg": "too many requests" }` |
| `tableId === "bad-table"` | `404`，`{ "code": 1254040, "msg": "table not found" }` |
| Bearer 为 `t-schema-error` | `200`，`{ "code": 0, "data": { "items": "oops" } }` |
| `page_token` 非空且不匹配 `pt-<n>`（`n >= 2`） | `400`，`{ "code": 1254000, "msg": "invalid page_token" }` |
| 正常 | `200`，见下 |

正常响应：

```json
{
  "code": 0,
  "msg": "ok",
  "data": {
    "items": [
      {
        "record_id": "rec001",
        "fields": {
          "Title": "整理本周评审待办",
          "Status": "待处理",
          "Assignee": [{ "name": "李四", "id": "ou_1" }],
          "DueDate": 1798761600000,
          "Link": { "link": "https://example.feishu.cn/record/rec001", "text": "查看" }
        },
        "last_modified_time": "1796083200000"
      }
    ],
    "has_more": true,
    "page_token": "pt-2",
    "total": 5
  }
}
```

- 默认 5 条：`rec001`..`rec005`（Title 依次为 `整理本周评审待办`、`修复登录页偶发白屏`、`补充回归测试用例`、
  `更新发布说明`、`优化任务看板加载速度`；Status 为 `待处理`/`进行中`/`已完成`；`Assignee` 为 `[{ name, id }]` 数组；
  `DueDate` 为 epoch 毫秒数字；`last_modified_time` 为 epoch 毫秒**字符串**，从 `1796083200000`（2026-12-01T00:00:00Z）
  到 `1796428800000`（2026-12-05T00:00:00Z））。
- 分页：`page_size` 默认 2，范围 [1, 2]（超出则夹取）；`page_token` 形如 `pt-<页码>`，首页省略表示第 1 页；
  `has_more=false` 时响应中**不含** `page_token` 字段。
- 默认每页 2 条：`pt-2` → `rec003,rec004`（`page_token: "pt-3"`）；`pt-3` → `rec005`（`has_more: false`）。
- `appToken` 不做校验（任意值均接受）；`tableId` 仅特殊处理 `bad-table`。

## GitHub Issues

`GET /github/repos/{owner}/{repo}/issues?state&per_page&page&since`，
请求头 `Authorization: Bearer <pat>`、`Accept: application/vnd.github+json`。

| 条件 | 结果 |
| --- | --- |
| Bearer 为 `rate-limit-token` | `429`，`Retry-After: 1`，`X-RateLimit-Remaining: 0`，`{ "message": "API rate limit exceeded" }` |
| Bearer 为 `schema-error-token` | `200`，`{ "oops": true }` |
| 缺失 / 非 `Bearer` / `bad-token` / 其它任意值 | `401`，`{ "message": "Bad credentials" }` |
| `owner=missing` 且 `repo=repo`（已认证后） | `404`，`{ "message": "Not Found" }` |
| `state` 不在 `open`/`closed`/`all` | `422`，`{ "message": "Validation Failed", "errors": [...] }` |
| `since` 无法被 `Date.parse` 解析 | `400`，`{ "message": "Invalid since parameter" }` |
| 正常 | `200`，JSON 数组 + `ETag`（分页时带 `Link`） |

- 默认 6 条（5 个 issue + 1 个 PR）：`#1` `修复登录页偶发白屏`（dev1，bug/p1，`2026-12-01T08:00:00Z`）、
  `#2` `补充回归测试用例`（dev2，test，`2026-12-01T12:30:00Z`）、`#3` `更新发布说明`（assignee `null`，docs，`2026-12-02T09:00:00Z`）、
  `#4` `优化任务看板加载速度`（dev3，perf/p2，`2026-12-02T15:45:00Z`）、
  `#5` `chore: 升级依赖版本`（**PR**：额外带 `"pull_request": { "url": "https://api.github.com/repos/<owner>/<repo>/pulls/5" }`，
  `html_url` 为 `https://github.com/<owner>/<repo>/pull/5`，`2026-12-03T10:00:00Z`）、
  `#6` `核对迭代排期`（dev1，planning，`2026-12-04T11:20:00Z`）。
  每个元素形状：`{ id, number, title, state, html_url, updated_at, assignee: { login } | null, labels: [{ name }], pull_request? }`。
- `state` 默认 `open`（数据集全部为 open，因此 `state=closed` 返回 `[]`，`state=all` 返回全部 6 条）。
- 分页：`per_page` 默认 30，范围 [1, 100]；`page` 默认 1。`per_page=2` → 3 页：`[#1,#2]`、`[#3,#4]`、`[#5,#6]`。
- `Link` 头：使用绝对 URL（含实际端口），形如
  `<http://127.0.0.1:<port>/github/repos/<owner>/<repo>/issues?state=open&per_page=2&page=2>; rel="next"`；
  非末页带 `rel="next"`、`rel="last"`；非首页带 `rel="prev"`、`rel="first"`；`since` 存在时原样带入链接。
  单页结果不返回 `Link` 头。
- `ETag`：`"mock-etag-1"`；GitHub 数据被 mutate 后递增为 `"mock-etag-2"` 等（仅 mutate `github` 或 `all` 时）。
  请求带 `If-None-Match` 且匹配当前 ETag（支持 `"..."`、`W/"..."`、`*`）→ `304` 空响应体 + `ETag` 头。
- `since`：按 `updated_at >= since` 过滤（闭区间；比较的是解析后的时刻）。`since` 与 `state`/分页可组合。

## LLM（OpenAI 兼容）

`POST /llm/v1/chat/completions`，请求头 `Authorization: Bearer llm-valid-key`，请求体 `{ model?, messages: [...] }`。

- 非 `llm-valid-key`（缺失/错误/非 Bearer）→ `401` `{ "error": { "message": "invalid api key", "type": "invalid_request_error" } }`。
- 合法 key 但请求体为空或非法 JSON → `400 { "error": "invalid_json" }`；请求体不是 JSON 对象 → `400` + 同类 `invalid_request_error` 对象。
- 成功响应（`model` 回显请求值，缺省为 `mock-model`）：

```json
{
  "id": "chatcmpl-mock-1",
  "object": "chat.completion",
  "created": 1798761600,
  "model": "qwen-max",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "{\"title\":\"整理本周评审待办\",\"description\":\"由 mock LLM 生成的草稿\",\"priority\":\"medium\"}"
      },
      "finish_reason": "stop"
    }
  ],
  "usage": { "prompt_tokens": 42, "completion_tokens": 18, "total_tokens": 60 }
}
```

- `content` 恒为固定 JSON 字符串 `{"title":"整理本周评审待办","description":"由 mock LLM 生成的草稿","priority":"medium"}`；
  `messages` 与 `temperature` 等字段不参与计算。
- `created` 固定 `1798761600`（2027-01-01T00:00:00Z）。
- 不模拟 LLM 的失败/限流/流式（SSE）场景。

## 错误矩阵汇总

| 服务 | 场景 | HTTP | 响应体 / 头 |
| --- | --- | --- | --- |
| 所有 | 未知路由 | 404 | `{ error: "not_found", method, path }` |
| 所有 | 已知路径方法错误 | 405 | `{ error: "method_not_allowed", allow }` + `Allow` |
| 所有 | 非法 JSON 请求体 | 400 | `{ error: "invalid_json" }` |
| 所有 | 请求体 > 1 MiB | 413 | `{ error: "payload_too_large" }` |
| 所有 | 内部错误 | 500 | `{ error: "internal_error" }` |
| ZenTao | 缺失/无效 token | 401 | `{ error: "unauthorized" }` |
| ZenTao | `rate-limit-token` | 429 | `Retry-After: 1`，`{ error: "rate_limited" }` |
| ZenTao | `schema-error-token` | 200 | `{ tasks: "not-an-array", pager: null }` |
| Feishu | 无效 `app_secret` | 401 | `{ code: 99991663, msg: "invalid app_secret" }` |
| Feishu | `rate-limit-secret` | 429 | `Retry-After: 1`，`{ code: 99991400, msg: "rate limited" }` |
| Feishu | 缺失/过期/未知 bearer | 401 | `{ code: 99991663, msg: "token expired" }` |
| Feishu | `t-rate-limit` / `X-Mock-Mode: rate-limit` | 429 | `Retry-After: 1`，`{ code: 1254290, msg: "too many requests" }` |
| Feishu | `t-schema-error` | 200 | `{ code: 0, data: { items: "oops" } }` |
| Feishu | `tableId=bad-table` | 404 | `{ code: 1254040, msg: "table not found" }` |
| Feishu | 非法 `page_token` | 400 | `{ code: 1254000, msg: "invalid page_token" }` |
| GitHub | 缺失/错误 PAT | 401 | `{ message: "Bad credentials" }` |
| GitHub | `rate-limit-token` | 429 | `Retry-After: 1`、`X-RateLimit-Remaining: 0`，`{ message: "API rate limit exceeded" }` |
| GitHub | `schema-error-token` | 200 | `{ oops: true }` |
| GitHub | `missing/repo` | 404 | `{ message: "Not Found" }` |
| GitHub | 非法 `since` | 400 | `{ message: "Invalid since parameter" }` |
| GitHub | 非法 `state` | 422 | `{ message: "Validation Failed", errors: [...] }` |
| LLM | 无效 key | 401 | `{ error: { message: "invalid api key", type: "invalid_request_error" } }` |

## 与 ADR-0003 契约的对应（假设与约定）

- **统一错误模型映射**：`401` → `auth_expired`；`429`（含 `Retry-After`）→ `rate_limited`；
  schema 错误用 `schema-error-token` / `t-schema-error` / `schema-error-token` 返回“HTTP 200 但结构不符预期”的载荷
  → 由插件/宿主识别为 `schema_mismatch`；连接失败/超时属于 `network`（mock 不模拟，测试中可指向未监听端口）；
  其它未分类 → `unknown`。
- **ZenTao**：按 `lastEditedDate` 做增量。mock 不强制 `since` 参数，只保证 `lastEditedDate` 稳定且 `mutate` 后会变化；
  插件可在客户端侧按 `>= 上次最大 lastEditedDate` 过滤（mock 数据集 7 条便于全量断言）。
- **Feishu**：token 缓存依赖 `tenant_access_token` 响应中的 `expire`（7200 秒）；`records/search` 使用
  `page_token` 链式分页（响应 `has_more`/`page_token`/`total`），`last_modified_time` 为 epoch 毫秒字符串（需转数字比较）；
  `Assignee` 为对象数组、`Link` 为 `{ link, text }` 对象、`DueDate` 为数字（与真实 Bitable 字段类型一致）。
  mock 不模拟 20 次/秒的真实限流，只提供可注入的 429（`t-rate-limit`、`X-Mock-Mode: rate-limit`、`rate-limit-secret`）。
- **GitHub**：PAT + `since`（按 `updated_at >= since`）+ `ETag`/`If-None-Match`（304 空体）+ `Link` 分页；
  PR 通过 `pull_request` 字段标识，默认应由插件排除（mock 数据集中恰好 5 个 issue + 1 个 PR）。
  `Link` 以 `127.0.0.1:<实际端口>` 生成绝对 URL，测试可直接 `fetch(next)` 翻页。
- **LLM**：仅用于 M0 草稿生成链路（提取 JSON 标题/描述/优先级）；响应格式对齐 OpenAI Chat Completions 的
  非流式子集（`id`/`object`/`created`/`model`/`choices[0].message`/`usage`）。
- **控制端点**：`/__control/*` 仅供测试使用，不属于插件契约；smoke 测试应只通过公共 HTTP 端点 + 控制端点交互。

## 确定性假设与已知偏差

1. **时间戳全部固定**：ZenTao 日期为 UTC 字符串；GitHub `updated_at` 为 `YYYY-MM-DDTHH:mm:ssZ`（无毫秒）；
   Feishu `last_modified_time` 为字符串形式的 epoch 毫秒；LLM `created` 固定。mutation 时间 = `2026-12-10T12:00:00Z` 起每分钟递增。
2. **HTTP 方法校验**：mock 对已知路径的方法不匹配返回 `405`（真实服务多返回 404/405 不一，便于排查）。
3. **Feishu `page_token` 严格校验**：仅接受 `pt-<n>`（`n >= 2`），其它非空值返回 `400`；真实飞书 token 为不透明字符串。
4. **Feishu `page_size` 上限 2**：便于用小数据集验证多页；真实接口上限更高。超出范围时夹取而非报错。
5. **GitHub `state=closed` 返回空数组**：初始数据集不含 closed issue；`state` 非法返回 422（贴近 GitHub）。
6. **GitHub ETag 为整体数据集版本**：分页/过滤条件不同也共享同一 ETag（不按查询条件分别计算）；`If-None-Match`
   命中即 304，不校验其它参数。`mutate` 仅 `github` 或 `all` 时递增版本。
7. **Feishu 令牌检查在请求体 JSON 解析之前**：认证失败优先返回 401；通过认证后非法 JSON 才返回 400。
8. **LLM 请求体非法 JSON 返回 `{ error: "invalid_json" }`**（与 `invalid api key` 的错误对象形状不同），文档已注明。
9. **请求体上限 1 MiB**、只监听 IPv4 `127.0.0.1`、无 TLS、无鉴权于 `/__control/*`。
10. **`mutate` 次数上限 10000**（防御性限制），超出返回 500。

## 测试

```bash
# 仓库根目录
corepack pnpm exec vitest run tests/mock-services
# 或在包目录下
corepack pnpm --filter @cotask/mock-services test
```

测试位于 `test/*.test.mjs`，使用 `startMockServices()` + 全局 `fetch`（以及 CLI 测试启动子进程）：

- `zentao.test.mjs`：7 条数据形状、分页（limit=3 → 3 页、越界页）、401/429/schema-error、`since` 忽略、405、mutate 增量。
- `feishu.test.mjs`：token 端点三种模式、记录分页链（`pt-2`/`pt-3`、`page_size` 夹取、非法 token）、
  401（缺失/过期/未知）、429（token 与 `X-Mock-Mode`）、schema-error、`bad-table` 404、mutate 增量。
- `github.test.mjs`：6 条（含 1 个 PR）、`per_page=2` 三页与 `Link` 绝对 URL 翻页、`state`/`since`（闭区间）、
  ETag/`If-None-Match` 304、401/429（含 `X-RateLimit-Remaining: 0`）/schema-error/404、mutate 后 ETag 变化与增量查询。
- `llm.test.mjs`：响应形状、模型回显/默认 `mock-model`、401、非法请求体、405。
- `control.test.mjs`：mutate（all 与定向）、reset、非法 source、404/405 JSON、实例状态隔离。
- `cli.test.mjs`：`--port 0` 单行 `MOCK_SERVICES_READY`、可请求、stdout 纯净；非法 `--port` 退出码 2。

## 限制

- 不模拟真实飞书/GitHub/ZenTao 的写操作、webhook、OAuth 流程与流式响应（SSE）。
- 不模拟网络延迟、连接重置等 `network` 类错误（可将地址指向未监听端口触发）。
- GitHub `per_page > 100`、ZenTao `limit > 100` 均按 100 夹取，不返回 422。
- 每个实例状态仅存在于内存；没有跨进程共享或持久化。
