# @cotast/plugin-sdk

Plugin SDK contract and minimal plugin-host runtime for CoTast data sources (M0).

- ESM + NodeNext TypeScript, Node 24 builtins only (plus `zod`).
- Contains: contracts (manifest / `InboxItem` / errors), egress guard, sync orchestration, backoff helpers.
- Does **not** contain: Electron `utilityProcess` worker wiring, credential storage/decryption (`safeStorage`/`secrets`), plugin installation/signing, or external writeback. Those belong to the plugin-host (M4) and P1.

## Contracts (`src/contracts.ts`)

### `DataSourceManifest`

Validated by `DataSourceManifestSchema` (zod v4):

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `string` | lowercase (`^[a-z0-9][a-z0-9._-]*$`), unique per plugin |
| `name`, `version` | `string` | non-empty |
| `contractVersion` | `1` | must be `1`; incompatible plugins must be rejected by the host |
| `description` | `string?` | optional |
| `readOnly` | `true` | M0 sources are read-only |
| `capabilities.incremental` | `boolean` | supports `mode: 'incremental'` |
| `capabilities.pagination` | `'page' \| 'cursor' \| 'link'` | how `nextCursor` is produced |
| `capabilities.auth` | `'token' \| 'oauth_app' \| 'pat'` | credential style |
| `capabilities.egress` | `string[]` | allowlist patterns; may reference `$config.<field>` (e.g. `"$config.baseUrl"`) |
| `configFields` | `Array<{ key, label, type, required, placeholder? }>` | `type`: `'string' \| 'secret' \| 'url' \| 'number'` |

### `InboxItem`

Validated by `InboxItemSchema`:

```ts
{
  sourceId: string;
  externalId: string;        // deterministic, e.g. "zentao:101"
  fingerprint: string;       // sha256 hex over stable key fields
  title: string;
  status: 'open' | 'closed' | 'unknown';
  assignee?: string;
  url?: string;
  updatedAt: string;         // ISO-8601 (validated with z.iso.datetime({ offset: true }))
  description?: string;
  raw?: unknown;             // original payload for details/debugging
}
```

Helpers:

- `dedupeKey(item)` → `` `${sourceId}:${externalId}:${fingerprint}` ``.
- `fingerprintOf(parts: unknown[])` → sha256 hex over a stable serialization (object keys sorted, `undefined` object values skipped, array order preserved). Deterministic across runs and key order.

### `PluginContext`, `FetchItemsOptions`, `FetchItemsResult`, `DataSourcePlugin`

```ts
interface PluginContext {
  config: Record<string, unknown>;   // validated config (secrets already injected by host)
  fetch: typeof fetch;               // egress-guarded fetch — plugins MUST use only this
  now(): Date;
  logger: { info(msg): void; warn(msg): void; error(msg): void };
}

interface FetchItemsOptions {
  mode: 'full' | 'incremental';
  since?: string;
  cursor?: string;
  pageSize?: number;
}

interface FetchItemsResult {
  items: InboxItem[];
  nextCursor?: string;
  hasMore: boolean;
}

interface DataSourcePlugin {
  manifest: DataSourceManifest;
  fetchItems(ctx: PluginContext, options: FetchItemsOptions): Promise<FetchItemsResult>; // one page per call
  resolveCursor?(ctx, options): Promise<string | undefined>; // optional, reserved
  testConnection?(ctx): Promise<{ ok: boolean; message?: string }>; // optional
}
```

`fetchItems` returns **one page** per call; `runPluginSync` loops over `hasMore`/`nextCursor`. Cursor values are opaque strings produced by the plugin (page number, `page_token`, next `Link` URL, ...).

### Errors

`INBOX_ERROR_CODES`: `'auth_expired' | 'rate_limited' | 'network' | 'schema_mismatch' | 'unknown'`.

- `PluginError` extends `Error` with `code`, optional `retryAfterMs`, optional `status`, optional `cause`.
- `isPluginError(err)` type guard.
- `toInboxError(err)` normalizes any thrown value into a `PluginError`:
  - existing `PluginError` → unchanged;
  - `status`/`statusCode` 401/403 → `auth_expired`; 429 → `rate_limited` (parses `Retry-After` seconds/date, then `X-RateLimit-Reset`);
  - `AbortError` / `TimeoutError` / `TypeError` / network errno (`ECONNREFUSED`, `ENOTFOUND`, ...) → `network`;
  - `zod` `ZodError` → `schema_mismatch`;
  - everything else → `unknown`.
- `httpResponseError(response, context?)` maps a non-OK `Response` (401/403 → `auth_expired`, 429 → `rate_limited` with `Retry-After`/`X-RateLimit-Reset`, else `unknown`).
- `parseRetryAfterMs`, `retryAfterMsFromHeaders`, `rateLimitResetDelayMs` are exported for plugins with provider-specific error envelopes.
- `readJsonBody(response, context)` reads + parses JSON, mapping invalid JSON / empty body to `schema_mismatch`.
- `formatZodError(error)` renders zod issues as a compact string.

## Egress guard (`src/host.ts`)

`createEgressGuard({ manifest, config, allowLoopbackForTests?, timeoutMs?, maxResponseBytes? })` → `{ fetch, assertUrl }`.

Rules enforced for **every request and every redirect hop**:

1. Scheme must be `http:` or `https:` (`file:`, `ftp:`, ... rejected). Credentials in the URL (`user:pass@`) are rejected.
2. Host must match the allowlist derived from `manifest.capabilities.egress`; **default deny** (empty/unresolvable list denies everything):
   - `$config.<key>` references are replaced from `config`; missing/non-string config values disable that entry.
   - Full URL patterns (`https://api.github.com`, `http://host:8080`) match scheme + host + port only (path ignored).
   - Bare host patterns (`api.example.com`, `api.example.com:8443`) match any `http`/`https` and any port unless specified.
   - Wildcards (`*.example.com`) match subdomains only (`a.example.com`, `a.b.example.com`), never the apex or `evil-example.com`.
3. Blocked address ranges (checked for IP literals and for every address returned by DNS):
   - loopback: `127.0.0.0/8`, `::1`, `localhost` / `*.localhost`;
   - link-local: `169.254.0.0/16` (incl. `169.254.169.254` cloud metadata), `fe80::/10`;
   - private: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`;
   - unspecified: `0.0.0.0/8`, `::`;
   - multicast: `224.0.0.0/4`, `ff00::/8`;
   - reserved: `100.64.0.0/10`, `192.0.0.0/24`, `192.0.2.0/24`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `240.0.0.0/4`, `fec0::/10`, `2001:db8::/32`, `2001::/32` (Teredo), `2002::/16` (6to4), `100::/64`, `64:ff9b:1::/48`, plus IPv4-mapped/NAT64 IPv6 classified by their embedded IPv4.
   - Private RFC1918 ranges are blocked by default with no opt-out.
4. `assertUrl(url)` performs the synchronous static checks (scheme, credentials, allowlist, IP literal / loopback hostname) and returns the parsed `URL`. `fetch` additionally resolves hostnames with `node:dns/promises.lookup(host, { all: true })` before connecting. Full DNS-pinning against TOCTOU rebinding requires a custom undici dispatcher and is deferred to plugin-host hardening; every hop is re-validated.
5. Redirects are followed manually (`redirect: 'manual'`), up to **3** hops. Each `Location` is resolved against the current URL and re-validated (allowlist + IP) before connecting. `303` (and `301`/`302` for `POST`) switch to `GET` and drop the body.
6. Per-request timeout **15 000 ms** via `AbortSignal` (covers DNS + redirects + body read); override with `timeoutMs` (tests).
7. Response body limit **5 MiB** enforced by `content-length` and while streaming; override with `maxResponseBytes` (tests). The buffered response is reconstructed with original status/headers (`content-encoding`, `content-length`, `transfer-encoding` are dropped because the body is re-materialized).

Failure mapping: all egress guard failures are `PluginError` with code `network` (`"Egress guard: ..."` for policy denials, `"Request timed out ..."`, `"Response exceeds maximum size ..."`). DNS/connection failures map to `network` as well. The error model has no separate `blocked` code; hosts should surface the message via the source's error banner.

### `allowLoopbackForTests` (TEST-ONLY)

`createEgressGuard({ ..., allowLoopbackForTests: true })` (or `runPluginSync(..., { hostOptions: { allowLoopbackForTests: true } })`) relaxes **only** loopback (`127.0.0.0/8`, `::1`, `localhost`, `*.localhost`) so tests and the M0 smoke run can use local mock servers. The allowlist still applies (`$config.baseUrl` must match), and private / link-local / metadata / reserved ranges remain blocked. **Never enable this flag in production configuration.** Production callers must not forward user input into it.

## Sync orchestration: `runPluginSync`

```ts
runPluginSync(plugin, {
  config, mode, since?, cursor?, pageSize?,
  hostOptions?: { allowLoopbackForTests?, timeoutMs?, maxResponseBytes? },
  logger?, now? // optional overrides
}) => Promise<{
  items: InboxItem[];      // aggregated, deduped, first occurrence kept
  dedupedCount: number;    // items.length
  duplicates: number;      // items dropped because dedupeKey was already seen
  hasMore: boolean;        // last page reported more AND we stopped (e.g. 50-page bound)
  nextCursor?: string;
  pages: number;
}>
```

Behavior:

- Validates the manifest, builds a guarded `PluginContext` (config copy, guarded `fetch`, clock, logger).
- Calls `plugin.fetchItems` repeatedly with `{ mode, since, cursor, pageSize }`, following `nextCursor` while `hasMore` is true, bounded to **50 pages**.
- Dedupes by `(sourceId, externalId, fingerprint)` keeping the first occurrence (same `externalId` with a different `fingerprint` counts as a new item).
- Validates every returned item with `InboxItemSchema`; invalid shapes → `schema_mismatch`. Non-`PluginError` thrown errors are normalized via `toInboxError`.
- Safety: `hasMore: true` with an unchanged cursor → `schema_mismatch`; `hasMore: true` without `nextCursor` → logs a warning and stops (reported `hasMore` stays as returned).
- Throws `PluginError` on failure (no partial results).
- **Not implemented here:** cross-run dedupe / fingerprint update semantics, cursor/ETag persistence, retry scheduling — caller/DB responsibility (M4).

## Backoff and auto-pause

- `nextBackoffMs(consecutiveFailures)` → 1, 2, 4, 8, 16, 32, 60, 60, ... minutes in ms, capped at 60 minutes (`consecutiveFailures` is 1-based; values < 1 are treated as 1).
- `SyncFailureTracker`: `recordFailure()` increments and sets `autoPaused = true` at 5 consecutive failures (threshold configurable in constructor); `recordSuccess()` / `reset()` clears failures and pause state; `snapshot()` returns `{ consecutiveFailures, autoPaused }`; `backoffMs()` returns the next wait (0 when no failures). The host decides when to schedule the next run and when to notify the user.

## M0 limitations

- No `utilityProcess` wiring in this package; the plugin-host worker (M4) imports `runPluginSync` / `createEgressGuard` and owns IPC.
- No credential storage or decryption; `config` is passed in already-injected by the host. Plugins must never log secrets.
- Read-only sources only; no writeback.
- No plugin installation, signing, or `.appplugin` packaging (P1).
- Cross-run dedupe / cursor / ETag persistence lives in the caller / SQLite layer (M4).

## Tests

```bash
corepack pnpm --filter @cotast/plugin-sdk build
corepack pnpm exec vitest run packages/plugin-sdk
```

Tests cover manifest schema validation, `dedupeKey`/`fingerprintOf`, `PluginError` mapping, the egress guard against local `node:http` servers (loopback/metadata/private blocks, allowlist patterns, redirects, size limit, timeout), `runPluginSync` pagination/dedupe, and backoff/auto-pause.
