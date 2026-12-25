# @cotast/plugin-github-issues

Read-only GitHub Issues data source plugin. M0: minimal adapter pinned to the mock contract (`tests/mock-services`); real GitHub API behavior is verified later (ADR-0006).

Exports: `PLUGIN_ID` (`"github-issues"`), `manifest` (`DataSourceManifest`), `plugin` (`DataSourcePlugin`).

## Config

| Key | Type | Required | Default | Notes |
| --- | --- | --- | --- | --- |
| `baseUrl` | `url` | no | `https://api.github.com` | also the egress allowlist source (`$config.baseUrl`); set for GitHub Enterprise |
| `token` | `secret` | yes | — | sent as `Authorization: Bearer <token>` |
| `owner` | `string` | yes | — | repository owner |
| `repo` | `string` | yes | — | repository name |
| `includePullRequests` | `boolean` \| `string` | no | `false` | not declared in `configFields` (M0 manifest field types only cover `string`/`secret`/`url`/`number`); accepts `true`/`"true"`/`"1"`/`"yes"` |
| `perPage` | `number` | no | `30` | 1..100; `options.pageSize` overrides |

## Requests

`GET {baseUrl}/repos/{owner}/{repo}/issues?state=open&per_page={perPage}[&since={since}][&page={n}]`

Headers: `Authorization: Bearer {token}`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: cotast-github-issues-plugin`.

- **Pagination (`link`)**: parses the `Link` response header for `rel="next"` (absolute or relative, resolved against the request URL) and returns it as `nextCursor` with `hasMore: true`. On resume, `options.cursor` is treated as the next request URL (resolved against `baseUrl`). The host bounds pagination to 50 pages.
- **Incremental**: `mode: 'incremental'` passes `since` to the API (server-side filtering). Invalid `since` is left to GitHub (`422` → `unknown`).
- **304 Not Modified**: returns `{ items: [], hasMore: false }`. M0 does not persist/send `ETag` (`If-None-Match`), so conditional requests only occur if a caller supplies them later; ETag storage is M4 host/DB work.
- **PR exclusion**: items containing `pull_request` are skipped unless `includePullRequests` is enabled.

## Normalization

| `InboxItem` field | Source |
| --- | --- |
| `sourceId` | `"github-issues"` |
| `externalId` | `github:${id}` (numeric issue id, not `number`) |
| `title` | `title` |
| `status` | `state === "open"` → `open`, else `closed` |
| `assignee` | `assignee.login` (if non-empty) |
| `url` | `html_url` |
| `updatedAt` | `updated_at` (must be ISO-8601) → ISO UTC |
| `fingerprint` | `fingerprintOf([number, state, updatedAt, title])` |
| `raw` | original issue object (includes `labels`, `pull_request`, ...) |

## Error mapping

| Condition | `PluginError.code` |
| --- | --- |
| HTTP 401 | `auth_expired` |
| HTTP 403 without rate-limit headers | `auth_expired` |
| HTTP 403 with `x-ratelimit-remaining: 0` (or `Retry-After`) | `rate_limited` (`retryAfterMs` from `Retry-After` or `X-RateLimit-Reset`) |
| HTTP 429 | `rate_limited` (`Retry-After` or `X-RateLimit-Reset`) |
| Non-array JSON / item shape / invalid `updated_at` / bad `Link` next URL | `schema_mismatch` |
| Other non-2xx | `unknown` |
| Egress / network / timeout | `network` |
| Invalid config / cursor | `unknown` |

## Assumptions / uncertainties for real GitHub

- PAT scope: fine-grained PAT with **Issues: Read** (and Metadata: Read, required for private repos) on the target repository; classic PAT `repo` for private repos. Only read permissions are used; no writeback.
- `state=open` is always requested in M0 (closed issues are still normalized to `closed` if the server returns them).
- GitHub Enterprise Server may require `baseUrl = https://host/api/v3`; `Link` next URLs are followed only if their origin passes the egress allowlist (same origin as `baseUrl`).
- `includePullRequests` is configurable via config JSON but not yet rendered by `configFields` (manifest schema lacks a boolean field type in M0).
- ETag/`If-None-Match` persistence and `X-RateLimit-Remaining` proactive throttling are not implemented in M0; rate limiting relies on 403/429 responses with retry hints.
- M0 reads one repository's issues; the proposal's "repository list + Issues" multi-repo selection is not implemented yet.
