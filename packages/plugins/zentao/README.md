# @cotast/plugin-zentao

Read-only ZenTao (禅道) data source plugin. M0: minimal adapter pinned to the mock contract (`tests/mock-services`); real ZenTao REST version/auth is verified later (ADR-0006).

Exports: `PLUGIN_ID` (`"zentao"`), `manifest` (`DataSourceManifest`), `plugin` (`DataSourcePlugin`, implementing `testConnection` + `pull`). Manifest declares `permissions.network: ['$config.baseUrl']` and `permissions.secrets: ['token']`.

## Config

| Key | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `baseUrl` | `string` (`format: uri`) | yes | — | http/https; trailing slashes stripped; also the egress allowlist source (`$config.baseUrl`) |
| `token` | `string` (`secret: true`) | yes | — | sent as `Token: <token>` header |
| `pageSize` | `number` | no | `20` | 1..100; `options.pageSize` overrides |

## Requests

`GET {baseUrl}/api.php/v1/my-tasks?page={page}&limit={limit}` with headers `Token: {token}` and `Accept: application/json`.

Cursor is the 1-based page number (`nextCursor = String(page + 1)` when more pages remain). `hasMore` is derived from `pager.pageCount` (`page < pageCount`), else `pager.total` (`page * pager.limit < total`), else `tasks.length >= limit`. All requests use the host-injected egress-guarded `ctx.fetch`.

## Normalization

| `InboxItem` field | Source |
| --- | --- |
| `sourceId` | `"zentao"` |
| `externalId` | `zentao:${id}` |
| `title` | `name` |
| `status` | `status` (string or `{ code, name }`, code preferred): closed set `closed/done/cancel/cancelled/canceled/rejected/已完成/已关闭/已取消/关闭` → `closed`; open set `open/wait/doing/pause/paused/active/unstarted/进行中/未开始/待处理/待办/未完成` → `open`; else `unknown` |
| `assignee` | `assignedTo.realname` else `assignedTo.account` (empty strings ignored) |
| `url` | `url` (passed through as-is if present) |
| `updatedAt` | `lastEditedDate` → ISO-8601 UTC |
| `fingerprint` | `fingerprintOf([idString, name, statusText, status, assignee ?? null, updatedAt])` |
| `raw` | parsed task object |

### Date assumption

ZenTao `lastEditedDate` without a timezone (e.g. `"2026-12-20 10:30:00"`, space or `T` separator) is assumed to be wall-clock time in **+08:00 (Asia/Shanghai)** and converted to UTC (`2026-12-20T02:30:00.000Z`). Zoned ISO-8601 strings and `YYYY-MM-DD` dates are parsed as-is. **Missing or unparseable dates map to `schema_mismatch`** (chosen to surface bad data instead of silently fabricating an epoch timestamp).

## Incremental mode

ZenTao's mock endpoint has no server-side `since` filter, so `mode: 'incremental'` with `since` filters **client-side**: items with `Date.parse(updatedAt) > Date.parse(since)` are kept (boundary equal is excluded). Pagination still walks every page. Invalid `since` → `unknown`.

## Error mapping

| Condition | `PluginError.code` |
| --- | --- |
| HTTP 401 | `auth_expired` |
| HTTP 403 | `auth_expired` |
| HTTP 429 | `rate_limited` (with `retryAfterMs` from `Retry-After`) |
| Invalid JSON / wrong envelope / bad task shape / bad date | `schema_mismatch` |
| Other non-2xx | `unknown` |
| Egress / network / timeout | `network` |
| Invalid config or cursor | `unknown` |

## Assumptions / uncertainties for real ZenTao

- `GET /api.php/v1/my-tasks` with `Token` header is the M0 mock contract. Real ZenTao versions differ (session cookie / `zentaosid`, `/api.php/v1/tasks`, `x-zentao-token`, product/project/execution scoped endpoints); the adapter layer is isolated in `src/adapter.ts` for W1/real-account verification.
- `pager.pageCount`/`total`/`limit` are accepted as numbers or numeric strings; real pager fields may differ.
- `lastEditedDate` timezone: real instances configured with another timezone will need a configurable offset.
- Status vocabularies vary by ZenTao version and customization; unknown values fall back to `unknown`.
- M0 reads only "my tasks"; the proposal's broader scope (requirements/tasks/bugs under product/project/execution) is not implemented yet.
- No writeback.
