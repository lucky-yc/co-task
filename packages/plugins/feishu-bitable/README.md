# @cotask/plugin-feishu-bitable

Read-only Feishu (飞书) Bitable data source plugin. M4: adapter pinned to the mock contract (`tests/mock-services`) and hosted by the plugin-host utility process; real Feishu tenant token / search behavior is verified later (ADR-0006 honesty boundary).

Exports: `PLUGIN_ID` (`"feishu-bitable"`), `manifest` (`DataSourceManifest`), `plugin` (`DataSourcePlugin`, implementing `testConnection` + `pull`). Manifest declares `permissions.network: ['$config.baseUrl']` and `permissions.secrets: ['appSecret']`.

## Config

| Key | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `baseUrl` | `string` (`format: uri`) | yes | — | e.g. `https://open.feishu.cn`; also the egress allowlist source (`$config.baseUrl`) |
| `appId` | `string` | yes | — | self-built app `app_id` |
| `appSecret` | `string` (`secret: true`) | yes | — | `app_secret` |
| `appToken` | `string` | yes | — | bitable app token (from the `/base/` URL) |
| `tableId` | `string` | yes | — | `tbl...` |
| `pageSize` | `number` | no | `100` | 1..500 (Feishu max 500); `options.pageSize` overrides |

## Requests

1. **Tenant token**: `POST {baseUrl}/auth/v3/tenant_access_token/internal` JSON `{ app_id, app_secret }` → `{ code, msg?, tenant_access_token?, expire? }`.
   - Cached **in the plugin-host worker process** (module-level, max 16 entries) keyed by a SHA-256 fingerprint of `[baseUrl, appId, appSecret]`, with expiry `now + expire - min(60s, 10% of expire)`; default TTL 7200 s if `expire` is missing. Credentials are never stored in the cache key in clear text.
   - `code !== 0` or non-2xx: HTTP 401 / code `99991663` → `auth_expired`; HTTP 429 / code `1254290` or `99991400` → `rate_limited` (Retry-After); other non-zero code → `unknown`; missing `tenant_access_token` → `schema_mismatch`.
2. **Records search**: `POST {baseUrl}/bitable/v1/apps/{appToken}/tables/{tableId}/records/search?page_size={size}[&page_token={token}]`, header `Authorization: Bearer {tenant_access_token}`, JSON body `{ page_size: size }`.
   - Response `{ code, msg?, data?: { items, has_more?, page_token?, total? } }`.
   - HTTP 401 / code `99991663` → `auth_expired`; HTTP 429 / code `1254290` / `99991400` → `rate_limited`; other non-zero `code`, missing `data.items`, invalid JSON or bad record shape → `schema_mismatch`; `has_more=true` without `page_token` → `schema_mismatch`.

Cursor is `page_token`; `hasMore = data.has_more === true`; `nextCursor = data.page_token`. The host (`runPluginSync`) bounds pagination to 50 pages and applies a token-bucket outbound budget (default 20 req/s via the egress guard), which covers Feishu's 20 req/s limit in mock-first mode.

## Normalization

| `InboxItem` field | Source |
| --- | --- |
| `sourceId` | `"feishu-bitable"` |
| `externalId` | `feishu:${record_id}` |
| `title` | `fields.Title ?? "(无标题)"` |
| `status` | `fields.Status` trimmed/lowercased: `已完成`/`done` → `closed`; `待处理`/`进行中`/`open` → `open`; else `unknown` |
| `assignee` | first `Assignee` entry's `name`, falling back to its `id` if `name` is empty |
| `url` | `fields.Link.link` (if non-empty) |
| `updatedAt` | `last_modified_time` (ms epoch number or numeric string) → ISO-8601 UTC |
| `fingerprint` | `fingerprintOf([record_id, title, status, assignee ?? null, url ?? null, updatedAt])` |
| `raw` | original record object |

**Strict timestamps:** `last_modified_time` must be present and a valid millisecond epoch (string or number). Missing/invalid values map to `schema_mismatch` (determinism over fabricating "now" or an epoch fallback).

## Incremental mode

`mode: 'incremental'` with `since` filters **client-side** on `last_modified_time > Date.parse(since)` (boundary equal excluded); all `page_token` pages are still walked. Invalid `since` → `unknown`. In production, `automatic_fields`/filter views should push this filter server-side.

## Error mapping

As above; plus invalid config → `unknown`, egress/network/timeout → `network`. Unknown non-zero Feishu error codes on `records/search` map to `schema_mismatch` (M0 contract), while on the token endpoint they map to `unknown`.

## Assumptions / uncertainties for real Feishu

- Real `records/search` has no dedicated `/bitable/...` path prefix without `/open-apis`; mock uses `{baseUrl}/bitable/...` (real usage: `baseUrl = https://open.feishu.cn/open-apis` or an adapter path fix in real integration).
- Real field values are typed by field type: `Title`/`Status` may be rich-text arrays or single-select objects rather than plain strings; the M0 schema accepts strings/null. Real field mapping needs per-table field types.
- `last_modified_time` is assumed to be ms epoch (per mock contract); real search responses expose it under `automatic_fields`/record metadata.
- `/wiki/` links are not resolved to `obj_token` in M0 (proposal notes knowledge-space node API resolution).
- Feishu rate limit is ~20 req/s; M0 relies on `Retry-After` when 429 arrives and does not throttle proactively.
- App must be added as a collaborator of the bitable with read/search record permission; advanced permissions may return empty results.
- No writeback; OAuth `user_access_token` is P1.
