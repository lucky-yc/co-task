# @cotask/plugin-sdk

Publishable CoTask data-source plugin SDK: frozen v1 contract, egress guard, sync orchestration and backoff helpers (M4). Published as `@cotask/plugin-sdk@1.0.0`, `apiVersion: 1`, license Apache-2.0 (provisional — pending demand-side confirmation of SDK license and repository ownership; see ADR-0003).

- ESM + NodeNext TypeScript, Node 24 builtins only (plus `zod`).
- Contains: contracts (manifest / `InboxItem` / runtime plugin interfaces / errors), egress guard, sync orchestration, backoff helpers.
- Does **not** contain: Electron `utilityProcess` worker wiring, credential storage/decryption (`safeStorage`/`secrets`), plugin installation/signing, or external writeback. Those belong to the plugin-host (M4) and P1.

## Contracts (`src/contracts.ts`)

### `DataSourceManifest` (frozen v1)

Validated by `DataSourceManifestSchema` (zod v4, strict — unknown top-level keys are rejected):

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `string` | lowercase (`^[a-z0-9][a-z0-9._-]*$`), unique per plugin |
| `name`, `version` | `string` | non-empty |
| `apiVersion` | `1` | frozen via `PLUGIN_API_VERSION`; incompatible plugins are rejected |
| `entry` | `string` | relative path without leading slash or `..` (e.g. `dist/index.js`) |
| `description` | `string?` | optional |
| `readOnly` | `true` | sources are read-only |
| `poll.minIntervalSec` | integer ≥ 1 | minimum allowed poll interval |
| `poll.defaultIntervalSec` | integer ≥ `minIntervalSec` | default poll interval |
| `permissions.network` | `string[]` | egress allowlist patterns; may reference `$config.<field>` (e.g. `"$config.baseUrl"`) |
| `permissions.secrets` | `string[]` | config keys that hold secrets; must match the `secret: true` properties exactly |
| `capabilities.incremental` | `boolean` | supports `mode: 'incremental'` |
| `capabilities.pagination` | `'page' \| 'cursor' \| 'link'` | how `nextCursor` is produced |
| `capabilities.auth` | `'token' \| 'oauth_app' \| 'pat'` | credential style |
| `configSchema` | object | `{ type: 'object', required: string[], properties: Record<key, property> }`; property = `{ type: 'string' \| 'number' \| 'boolean', title, description?, format?: 'uri', secret?: boolean, placeholder?, default? }` |

Additional manifest constraints enforced by `DataSourceManifestSchema`:

- config keys match `^[A-Za-z_][A-Za-z0-9_]*$`;
- every `configSchema.required` key must exist in `properties`;
- every property with `secret: true` must be listed in `permissions.secrets`, and every entry in `permissions.secrets` must reference a `secret: true` property.

### Validation helpers

- `validateDataSourceManifest(input: unknown): DataSourceManifest` — returns the parsed manifest or throws `PluginError('schema_mismatch', ...)`.
- `assertDataSourcePlugin(input: unknown): DataSourcePlugin` — validates the manifest and requires `testConnection` + `pull` functions; `getItem` is optional (must be a function when present).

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

### `PluginContext`, `PullOptions`, `PullResult`, `DataSourcePlugin`

```ts
interface PluginContext {
  config: Record<string, unknown>;   // validated config (secrets already injected by host)
  fetch: typeof fetch;               // egress-guarded fetch — plugins MUST use only this
  now(): Date;
  logger: { info(msg): void; warn(msg): void; error(msg): void };
  signal: AbortSignal;               // aborted by host on per-call timeout / cancel
}

interface PullOptions {
  mode: 'full' | 'incremental';
  since?: string;
  cursor?: string;
  pageSize?: number;
}

interface RateLimitInfo {
  remaining: number;                 // integer >= 0
  resetAt?: string;                  // ISO-8601 with offset
}

interface PullResult {
  items: InboxItem[];
  nextCursor?: string;
  hasMore: boolean;
  rateLimit?: RateLimitInfo;
}

interface TestConnectionResult {
  ok: boolean;
  message?: string;
}

interface DataSourcePlugin {
  manifest: DataSourceManifest;
  testConnection(ctx: PluginContext): Promise<TestConnectionResult>; // required
  pull(ctx: PluginContext, options: PullOptions): Promise<PullResult>; // one page per call, required
  getItem?(ctx: PluginContext, externalId: string): Promise<InboxItem | null>; // optional
}
```

`pull` returns **one page** per call; `runPluginSync` loops over `hasMore`/`nextCursor`. Cursor values are opaque strings produced by the plugin (page number, `page_token`, next `Link` URL, ...). Plugins should cooperate with `ctx.signal` (pass it to guarded fetch / long operations).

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

`createEgressGuard({ manifest, config, allowLoopbackForTests?, timeoutMs?, maxResponseBytes?, resolveHostForTests? })` → `{ fetch, assertUrl }`.

Rules enforced for **every request and every redirect hop**:

1. Scheme must be `http:` or `https:` (`file:`, `ftp:`, ... rejected). Credentials in the URL (`user:pass@`) are rejected.
2. Host must match the allowlist derived from `manifest.permissions.network`; **default deny** (empty/unresolvable list denies everything):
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
4. `assertUrl(url)` performs the synchronous static checks (scheme, credentials, allowlist, IP literal / loopback hostname) and returns the parsed `URL`. `fetch` resolves hostnames with `node:dns/promises.lookup(host, { all: true })` before connecting, validates every returned address, and pins the chosen address for the actual connection (`lookup` override on `http`/`https` request), preventing DNS-rebinding between validation and connect.
5. Redirects are followed manually (`redirect: 'manual'`), up to **3** hops. Each `Location` is resolved against the current URL, re-validated (allowlist + DNS + IP) before connecting. `303` (and `301`/`302` for `POST`) switch to `GET` and drop the body.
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
  rateLimit?: RateLimitInfo; // latest valid hint reported by the plugin
}>
```

Behavior:

- Validates the plugin shape (`assertDataSourcePlugin`) and manifest (`validateDataSourceManifest`), then builds a guarded `PluginContext` (config copy, guarded `fetch`, clock, logger).
- Calls `plugin.pull` repeatedly with `{ mode, since, cursor, pageSize }`, following `nextCursor` while `hasMore` is true, bounded to **50 pages**.
- Each `pull` call gets a fresh `AbortSignal` and a **15 000 ms** default timeout (`hostOptions.timeoutMs`); on timeout the signal is aborted and the call rejects with `PluginError('network', ... timed out ...)`.
- Dedupes by `(sourceId, externalId, fingerprint)` keeping the first occurrence (same `externalId` with a different `fingerprint` counts as a new item).
- Validates the returned `PullResult` shape (`items` array + boolean `hasMore`) and optional `rateLimit` (`RateLimitInfoSchema`); invalid shapes → `schema_mismatch`.
- Validates every returned item with `InboxItemSchema`; invalid shapes → `schema_mismatch`. Non-`PluginError` thrown errors are normalized via `toInboxError`.
- Safety: `hasMore: true` with an unchanged cursor → `schema_mismatch`; `hasMore: true` without `nextCursor` → logs a warning and stops (reported `hasMore` stays as returned).
- Throws `PluginError` on failure (no partial results).
- **Not implemented here:** cross-run dedupe / fingerprint update semantics, cursor/ETag persistence, retry scheduling — caller/DB responsibility (M4).

## Backoff and auto-pause

- `nextBackoffMs(consecutiveFailures)` → 1, 2, 4, 8, 16, 32, 60, 60, ... minutes in ms, capped at 60 minutes (`consecutiveFailures` is 1-based; values < 1 are treated as 1).
- `SyncFailureTracker`: `recordFailure()` increments and sets `autoPaused = true` at 5 consecutive failures (threshold configurable in constructor); `recordSuccess()` / `reset()` clears failures and pause state; `snapshot()` returns `{ consecutiveFailures, autoPaused }`; `backoffMs()` returns the next wait (0 when no failures). The host decides when to schedule the next run and when to notify the user.

## Scope and limitations

- No `utilityProcess` wiring in this package; the plugin-host worker (M4) imports `runPluginSync` / `createEgressGuard` and owns IPC.
- No credential storage or decryption; `config` is passed in already-injected by the host. Plugins must never log secrets.
- Read-only sources only; no writeback.
- No plugin installation, signing, or `.appplugin` packaging (P1).
- Cross-run dedupe / cursor / ETag persistence lives in the caller / SQLite layer (M4).
- The contract is frozen for v1; breaking changes require a new `apiVersion`.

## Tests

```bash
corepack pnpm --filter @cotask/plugin-sdk build
corepack pnpm exec vitest run packages/plugin-sdk packages/plugins
corepack pnpm test:contract
corepack pnpm test:security
```

Tests cover manifest schema validation (including secret/permission constraints), plugin shape validation, `dedupeKey`/`fingerprintOf`, `PluginError` mapping, the egress guard against local `node:http` servers (loopback/metadata/private blocks, allowlist patterns, redirects, DNS pinning/rebinding, size limit, timeout), `runPluginSync` pagination/dedupe/AbortSignal timeout/`rateLimit` hints, and backoff/auto-pause.


## Publishing and versioning (M4)

- Package: `@cotask/plugin-sdk@1.0.0`, ESM only, Node >= 24, dependency `zod@4.6.7`. Published files: `dist/`, `example/`, `README.md`, `LICENSE` (`publishConfig.access = public`).
- `apiVersion` is frozen at `1` (`PLUGIN_API_VERSION`). Manifests with any other `apiVersion` are rejected by `validateDataSourceManifest` / `assertDataSourcePlugin`; bumping the contract requires a new major SDK release.
- License: `Apache-2.0` is the provisional default pending user confirmation of the SDK license and repository ownership (ADR-0003). If the decision differs, only `LICENSE` and `package.json#license` need updating.
- Example plugin: `example/demo-source-plugin.ts` shows a complete read-only `DataSourcePlugin` (manifest, guarded `testConnection`, paginated `pull`, stable fingerprints, host error mapping). It imports the published package name so consumers can copy it into their own plugin repository.
- Contract tests: `tests/contract/test/plugin-contract.test.ts` validates the three built-in plugins plus the example plugin against the v1 manifest/plugin contract; `packages/plugin-sdk/test/*.test.ts` cover manifest rules, egress/SSRF/redirect/DNS rebinding, sync pagination/dedupe/timeouts and backoff.
- Third-party installation, `.appplugin` packaging, publisher signatures and disabling unsigned local plugins in production remain P1 (ADR-0003).
