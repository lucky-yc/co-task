# @cotask/plugin-zentao

Read-only ZenTao (禅道) REST API v1 task data source plugin (`0.3.3`). The plugin adapter only performs GET requests; optional account/password login is handled by the desktop main process with one explicit `POST {apiBase}/tokens` call and is not part of the adapter.

Exports: `PLUGIN_ID` (`"zentao"`), `manifest` (`DataSourceManifest`), `plugin` (`DataSourcePlugin`, implementing `testConnection` + `pull`), `normalizeZentaoApiBaseUrl`.

Manifest declares `permissions.network: ['$config.baseUrl']` and `permissions.secrets: ['password', 'token']`. Only `baseUrl` is marked as required in the manifest because `authMode` selects between account/password (default) and API Token; the desktop main process resolves the effective auth mode and supplies the adapter config (`baseUrl`, `token`, optional `account`, optional `executionId`, optional `pageSize`).

## Config

| Key | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `baseUrl` | `string` (`format: uri`) | yes | — | http/https site address or `{siteRoot}/api.php/v1`; normalized to `{origin}{siteRoot}/api.php/v1`; also the egress allowlist source (`$config.baseUrl`) |
| `authMode` | `string` | no | `password` | `password` (custom account/password login, default) or `token` (API Token) |
| `account` | `string` | password mode (optional in token mode) | — | ZenTao account used by the desktop main process to obtain a Token and, when `executionId` is empty, by the adapter to query tasks assigned to that account; if omitted in token mode the adapter resolves it via `GET /user` |
| `password` | `string` (`secret: true`) | password mode | — | Stored encrypted by desktop `safeStorage`; used only to exchange for a Token |
| `autoRefreshToken` | `boolean` | no | `true` | When enabled, the desktop main process automatically re-logs in with the saved account/password after `auth_expired` |
| `token` | `string` (`secret: true`) | token mode | — | Sent as `Token: <token>`; in password mode this is obtained by login and stored encrypted |
| `executionId` | `string` | no | — | Optional execution ID list separated by `,` or `，`; each ID must be numeric; empty means fetch tasks assigned to the current account. Only `wait`/`doing` tasks are synced |
| `pageSize` | `number` | no | `20` | 1..100; `options.pageSize` overrides |

The desktop data source does not expose field mapping for ZenTao; `updateFieldMapping` rejects it with `禅道数据源不支持字段映射配置`.

## Requests

Every adapter request is `GET` with headers `Token: {token}` and `Accept: application/json`:

- Empty `executionId`: if `account` is absent (typical when only an API Token is configured), first `GET {apiBase}/user` and read `profile.account`; then `GET {apiBase}/tasks?search=1&assignedTo={encodeURIComponent(account)}&status=wait,doing&page={page}&limit={limit}` for tasks assigned to that account.
- One or more `executionId` values: `GET {apiBase}/executions/{executionId}/tasks?status=wait,doing&page={page}&limit={limit}` for each execution in order.

Status filter:

- Both task endpoints always request `status=wait,doing` (unstarted and in-progress) so ZenTao filters before pagination and `total` reflects only synced tasks. Server-side comma-separated `status` lists were verified against ZenTao 23.0 source (`api/v1/entries/tasks.php` search branch maps `status` to a comma-separated status list; execution tasks pass the list to `in()`/`helper::dbIN()`).
- As a safety net (e.g. a deployment ignoring the filter), `pull` validates and normalizes each returned task and drops any status other than `wait`/`doing` (object `{ code, name }` uses `code`, then `name`; `未开始`/`进行中` are also accepted). Dropped rows do not affect `total`/pagination advertised by the server; `hasMore` still follows the response pager.

`search=1&assignedTo=<account>` is used instead of the legacy `type=assignedTo` shortcut because ZenTao 23.0 routes the latter through `my/task` with an argument-order TypeError under `strict_types=1`, producing a 2xx empty response body (`schema_mismatch: ZenTao 我的任务: empty response body`). The search branch is present in ZenTao 18.5, 18.12, 20.0, 21.7.9 and 23.0 and returns the standard `{page,total,limit,tasks}` envelope with `assignedTo` as a user object or `null` and `lastEditedDate` as UTC ISO time; the adapter accepts both.

Credential exchange (desktop main process only, not the adapter):

- `POST {apiBase}/tokens` with JSON body `{ account, password }` returns `{ token }`. Redirects are rejected, the exact normalized `/api.php/v1/tokens` endpoint is required, and requests go through the same egress guard.
- In password mode, Test Connection / Sync automatically logs in when no cached Token exists; when `autoRefreshToken` is enabled, an `auth_expired` result triggers at most one forced re-login and retry. Changing account or password clears the cached Token.

Pagination and cursor:

- Single scope: cursor is the 1-based page number (`nextCursor = String(page + 1)` when more pages remain).
- Multiple execution scopes: cursor is `i:{scopeIndex}:{page}` and advances through execution IDs in order.
- `hasMore` uses `total` (`page * effectiveLimit < total`), falling back to returned task count vs. effective limit; `effectiveLimit` prefers response `limit` when positive.
- All requests use the host-injected egress-guarded `ctx.fetch`; non-GET requests are rejected at the worker layer for `zentao`.

## Normalization

| `InboxItem` field | Source |
| --- | --- |
| `sourceId` | `"zentao"` |
| `externalId` | `zentao:task:${id}` |
| `title` | `name` |
| `status` | `status` (string or `{ code, name }`, code preferred): closed set `closed/done/cancel/cancelled/canceled/rejected/已完成/已关闭/已取消/关闭` → `closed`; open set `open/wait/doing/pause/paused/active/unstarted/进行中/未开始/待处理/待办/未完成` → `open`; else `unknown` |
| `assignee` | `assignedToRealName`, else `assignedTo.realname`, else `assignedTo.account` (empty strings ignored) |
| `updatedAt` | `lastEditedDate` → ISO-8601 UTC; when `lastEditedDate` is `null`/missing/empty (tasks never edited), falls back to `openedDate`, then `assignedDate`, then `startedDate` |
| `fingerprint` | `fingerprintOf([idString, name, statusText, status, assignee ?? null, updatedAt])` |
| `raw` | parsed task object with `itemType: "task"` |

### Status assumption

Only tasks whose status text (object status uses `code`, then `name`) is `wait`, `doing`, `未开始`, or `进行中` are emitted into the inbox. Other ZenTao statuses (`done`, `closed`, `pause`, `cancel`, custom/unknown) are skipped client-side as well; `pause` therefore is not synced even though it maps to `open` in the normalization table.

### Date assumption

ZenTao `lastEditedDate` without a timezone (e.g. `"2026-12-20 10:30:00"`, space or `T` separator) is assumed to be wall-clock time in **+08:00 (Asia/Shanghai)** and converted to UTC (`2026-12-20T02:30:00.000Z`). Zoned ISO-8601 strings and `YYYY-MM-DD` dates are parsed as-is. **`lastEditedDate` is `null` or absent for tasks never edited after creation; the adapter then falls back to `openedDate`, `assignedDate`, `startedDate` (first non-empty parseable value).** An explicit non-empty but unparseable `lastEditedDate`, or no usable date in any fallback field, maps to `schema_mismatch` (chosen to surface bad data instead of silently fabricating an epoch timestamp).

## Incremental mode

ZenTao's task endpoints have no server-side `since` filter, so `mode: 'incremental'` with `since` filters **client-side**: items with `Date.parse(updatedAt) > Date.parse(since)` are kept (boundary equal is excluded). Pagination still walks every scope/page. Invalid `since` → `unknown`.

## Error mapping

| Condition | `PluginError.code` |
| --- | --- |
| HTTP 401 | `auth_expired` |
| HTTP 403 | `auth_expired` (message prompts checking Token and task/execution view permission) |
| HTTP 429 | `rate_limited` (with `retryAfterMs` from `Retry-After`) |
| Invalid JSON / wrong envelope / bad task shape / bad date | `schema_mismatch` |
| `GET /user` malformed profile, missing `profile.account`, or blank account | `schema_mismatch` |
| Other non-2xx | `unknown` |
| Egress / network / timeout | `network` |
| Invalid config, invalid execution ID (non-numeric), or invalid cursor | `unknown` |

## Assumptions / uncertainties for real ZenTao

- Endpoints follow ZenTao REST API v1 (`/api.php/v1/tasks?search=1&assignedTo={account}&status=wait,doing`, `/api.php/v1/user` and `/api.php/v1/executions/{id}/tasks?status=wait,doing`); real deployments/versions may differ in auth headers, response paging fields, execution permissions, or task field names. The `GET /user` response shape (`{ profile: { account } }`) and `search=1&assignedTo` path were verified against a real ZenTao 23.0 instance on 2026-12-28 (read-only, both password and token modes); the `status=wait,doing` filter was verified against ZenTao 23.0 source but has not yet been re-tested against a live instance.
- `total`/`limit` are accepted as numbers or numeric strings; real pager fields may differ.
- `lastEditedDate` timezone: real instances configured with another timezone will need a configurable offset.
- Status vocabularies vary by ZenTao version and customization; unknown values fall back to `unknown`.
- No writeback; requirements/stories/bugs remain outside this adapter's scope.
