# @cotast/acp-host

Minimal ACP (Agent Client Protocol) v1 client package for CoTast M0. It spawns an
ACP Agent child process, speaks JSON-RPC 2.0 over NDJSON stdio, exposes typed
session methods, and provides default client-side handlers for permission
requests, filesystem access, and terminals.

- Protocol version: `ACP_PROTOCOL_VERSION = 1` (stable ACP v1 only).
- Runtime: Node.js ESM (`"type": "module"`, NodeNext, TypeScript strict).
- No Electron imports; this package is used by the desktop worker later.
- It does not depend on `tests/mock-acp-agent`; this package ships its own
  independent fake agent under `test/helpers/fake-agent.mjs`.

## Exported API

Entry point: `src/index.ts` (built to `dist/index.js` / `dist/index.d.ts`).
Relative imports inside `src/` use `.js` extensions.

### `spawnAcpAgent(options): Promise<AcpHostSession>`

Spawns the Agent process over stdio pipes and connects an ACP client. The
process is **not** initialized; call `session.initialize()` explicitly. The same
factory is available as `AcpHostSession.spawn(options)`; the constructor is
private.

```ts
import { spawnAcpAgent } from '@cotast/acp-host';

const host = await spawnAcpAgent({
  command: process.execPath,
  args: ['path/to/agent.js'],
  cwd: workspaceRoot,
  workspaceRoot,
  handlers: {
    requestPermission: (request) => ({
      outcome: { outcome: 'selected', optionId: 'allow_once' }
    })
  }
});
const capabilities = await host.initialize();
const { sessionId } = await host.newSession();
const { stopReason } = await host.prompt({ sessionId, text: 'hello' });
await host.dispose();
```

`SpawnAcpAgentOptions`:

| Field | Type | Default | Purpose |
| --- | --- | --- | --- |
| `command` | `string` | required | Executable to spawn (`shell: false`). |
| `args` | `string[]` | `[]` | Arguments passed to the Agent. |
| `cwd` | `string` | required | Agent process working directory (resolved absolute). |
| `env` | `Record<string, string>` | — | Extra env merged over `process.env` for the Agent process. |
| `workspaceRoot` | `string` | `cwd` | Root enforced by the default fs guard and terminal cwd guard. |
| `clientInfo` | `{ name; version; title? }` | `{ name: 'CoTast', version: '0.0.0' }` | Sent in `initialize.clientInfo`. |
| `clientCapabilities` | extended `ClientCapabilities` | `fs.readTextFile`, `fs.writeTextFile`, `terminal` | Merged over defaults; pass `session.tokenUsage` to opt in to the Draft capability. |
| `handlers` | `Partial<AcpClientHandlers>` | `{}` | Overrides for client-side callbacks. |
| `requestTimeoutMs` | `number` | none | Default timeout for Agent requests; per-call `timeoutMs` wins. |
| `maxFrameBytes` | `number` | `32 MiB` | Maximum size of one incoming ACP frame. |
| `maxTerminalOutputBytes` | `number` | `256 KiB` | Cap for each default terminal's output tail buffer. |
| `onStderr` | `(chunk: string) => void` | — | Observes raw Agent stderr; a 4 KiB tail is retained for crash messages. |

The default `clientCapabilities` sent in `initialize` is:

```json
{ "fs": { "readTextFile": true, "writeTextFile": true }, "terminal": true }
```

The Draft `session.tokenUsage` capability (SDK `/unstable`) is **not**
advertised by default (ADR-0002 decision 9). A caller may opt in explicitly:

```ts
clientCapabilities: { session: { tokenUsage: {} } }
```

### `AcpHostSession`

| Member | Behavior |
| --- | --- |
| `initialize(options?: { timeoutMs? }): Promise<AcpAgentCapabilitySnapshot>` | Sends `initialize` with `protocolVersion: 1`; caches the normalized snapshot. Idempotent and single-flight: concurrent callers share one request; repeated calls return the cached snapshot. |
| `getCapabilities(): AcpAgentCapabilitySnapshot \| null` | Last normalized initialize snapshot, or `null` before initialize. |
| `newSession(params?: { cwd?; mcpServers?; timeoutMs? }): Promise<{ sessionId; raw }>` | Sends `session/new`. `cwd` defaults to `workspaceRoot`; relative `cwd` resolves against `workspaceRoot`; `mcpServers` defaults to `[]`. Remembers the session cwd. |
| `prompt(input): Promise<{ stopReason; raw }>` | Accepts `{ sessionId, text }` or `{ sessionId, prompt: ContentBlock[] }` plus optional `timeoutMs`. Sends `session/prompt`. If a prompt times out, a best-effort `session/cancel` notification is sent. |
| `cancel(sessionId): Promise<void>` | Sends the `session/cancel` notification (client to Agent). |
| `listSessions(params?: { cwd?; cursor?; timeoutMs? }): Promise<{ sessions; nextCursor?; raw }>` | Sends `session/list`; normalizes each `SessionInfo` to `{ sessionId, cwd, title, updatedAt, additionalDirectories, raw }`. `nextCursor` is omitted when the Agent returns `null`/absent. |
| `loadSession(params: { sessionId; cwd?; mcpServers?; timeoutMs? }): Promise<void>` | Sends `session/load`; replayed `session/update` notifications flow through `onUpdate` before the promise resolves. `cwd` defaults to the remembered/workspace root. |
| `resumeSession(params: { sessionId; cwd?; mcpServers?; timeoutMs? }): Promise<void>` | Sends `session/resume`. |
| `closeSession(sessionId, options?: { timeoutMs? }): Promise<void>` | Sends `session/close`; a `-32002` (session not found) response is treated as success. Always releases that session's terminals and forgets its cached cwd. |
| `getLastUsage(sessionId?): AcpUsageSnapshot \| null` | Latest `usage_update` snapshot overall (no argument) or for one session. Replaced, never accumulated. |
| `onUpdate(listener): () => void` | Subscribes to normalized updates; returns an unsubscribe function. Listener exceptions are isolated from the protocol stream. |
| `onExit(listener): () => void` | Subscribes to Agent process exit events `{ code, signal, expected, reason }`; returns an unsubscribe function. |
| `dispose(): Promise<void>` | Idempotent (same promise returned). Rejects pending requests with `disposed`, closes the connection, kills and removes all terminals, ends stdin, and kills the Agent process tree: `taskkill /pid <pid> /T /F` on Windows, `SIGTERM` then `SIGKILL` fallback on POSIX. |
| `pid` | Child process id, when available. |

State rules:

- Every session method except `initialize()` requires `initialize()` to have
  completed; otherwise the returned promise rejects with `AcpHostError` code
  `invalid_state`.
- After `dispose()`, every call rejects with code `disposed`.
- If the Agent exits unexpectedly, in-flight requests reject with code
  `agent_crashed`, `onExit` fires with `{ expected: false, reason: 'unexpected_exit' }`,
  and later calls fail fast with `agent_crashed`.
- `closeSession` treats `-32002` as success via the SDK's
  `treatSessionNotFoundAsSuccess` behavior.

### Capability-gated session sync: `AcpSessionSync`

`session/list`, `session/load`, `session/resume` and `session/close` are
optional ACP capabilities. `AcpSessionSync` (exported with
`createSessionSync`, `getSessionSyncSupport` and `resolveSessionSyncPlan`)
wraps those raw host methods and never assumes a capability is present. Raw
`AcpHostSession` methods keep sending protocol requests directly.

```ts
const sync = createSessionSync(host);
const plan = sync.getPlan();
if (plan.path === 'context-pack') {
  // Explain plan.unsupported and offer a context-pack new session entry.
}
const listed = await sync.listAllSessions({ cwd: workspaceRoot });
await sync.openSession({ sessionId });
await sync.closeSession(sessionId);
```

| Member | Behavior |
| --- | --- |
| `getSupport()` / `supports(operation)` | Derives `{ list, load, resume, close }` from `loadSession` and `sessionCapabilities.{list,resume,close}`; `null` capabilities mean all unsupported. |
| `getPlan()` | Returns `{ support, path, canOpenExisting, unsupported }`; `path` is `list-load` (list+load), `manual-load` (load only), `manual-resume` (resume only), or `context-pack` (neither load nor resume; UI should show reasons and the context-pack new-session entry). |
| `listSessions(params?)` | Requires `list`; forwards `cwd`/`cursor` with a default `timeoutMs` of `15000`. |
| `listAllSessions(params?)` | Requires `list`; pages with `nextCursor`, default `maxPages = 20`, `maxSessions = 500`, `15000` per-page timeout. Rejects repeated cursors with `protocol_error`. Returns `{ sessions, pages, truncated, nextCursor? }`. |
| `loadSession(params)` / `resumeSession(params)` | Requires `load` / `resume`; default `timeoutMs` `15000`. Load replay updates still flow through `host.onUpdate`. |
| `openSession(params)` | Picks `load` or `resume` (honoring `prefer`, falling back to the other) for a manual `sessionId`; rejects with `unsupported_capability` when neither exists. Returns `{ sessionId, method }`. |
| `closeSession(sessionId, options?)` | Sends `session/close` only when `close` is supported (returns `true`); otherwise skips and returns `false`. |

Unsupported gated calls reject with `AcpHostError.code === 'unsupported_capability'`
and `details: { operation, capability }` before any JSON-RPC request is sent.
`openSession` details use `{ operation: 'open', capability: ['loadSession',
'sessionCapabilities.resume'] }`.

### Errors: `AcpHostError`

`AcpHostError extends Error` with `code: AcpHostErrorCode` and `details: unknown`.
Codes:

| Code | Meaning |
| --- | --- |
| `agent_crashed` | Agent process exited unexpectedly while a request was pending or before a later call. |
| `protocol_error` | Agent returned a JSON-RPC error (`details: { rpcCode, rpcData }`), or the transport closed/failed without a crash. |
| `fs_denied` | Default PathGuard rejection, or a handler override explicitly raised it. |
| `terminal_failed` | Default terminal manager failure (bad command, escaped cwd, unknown terminal, spawn failure). |
| `timeout` | Request exceeded `timeoutMs` / `requestTimeoutMs`. |
| `invalid_state` | Request before `initialize()`, connection not established, or invalid prompt input. |
| `spawn_failed` | Agent executable could not be spawned or options were empty. |
| `disposed` | Session is disposing or has been disposed. |
| `unsupported_capability` | `AcpSessionSync` rejected a gated call because the Agent's initialize snapshot does not advertise the required optional capability. |

When a client-side handler throws `AcpHostError`, the host converts it to an
SDK `RequestError` so the Agent receives a JSON-RPC error with `data.code`:

| `AcpHostError.code` | JSON-RPC code | `error.data` |
| --- | --- | --- |
| `fs_denied` | `-32010` | `{ code: 'fs_denied', details? }` |
| `terminal_failed` | `-32011` | `{ code: 'terminal_failed', details? }` |
| `invalid_state` | `-32012` | `{ code: 'invalid_state', details? }` |
| `timeout` | `-32013` | `{ code: 'timeout', details? }` |
| others | `-32603` | `{ code, details? }` |

Non-`AcpHostError` handler errors are passed to the SDK, which returns
`-32603` with `{ details: message }`.

Other exports: `ACP_PROTOCOL_VERSION`, `PathGuard`, `isPathInside`,
`sliceLines`, and all public types (`AcpNormalizedUpdate` variants,
`AcpAgentCapabilitySnapshot`, `AcpClientHandlers`, `AcpUsageSnapshot`,
`SpawnAcpAgentOptions`, re-exported SDK request/response shapes, etc.).

## Capability snapshot

`initialize()` normalizes the Agent's `InitializeResponse` into
`AcpAgentCapabilitySnapshot`. ACP capability convention: omitted/`null` means
unsupported, non-null (usually `{}`) means supported; the snapshot turns those
into booleans.

```json
{
  "protocolVersion": 1,
  "agentInfo": {
    "name": "fake-acp-agent",
    "title": "Fake ACP Agent",
    "version": "0.1.0"
  },
  "loadSession": true,
  "promptCapabilities": {
    "image": false,
    "audio": false,
    "embeddedContext": true
  },
  "mcpCapabilities": {
    "http": true,
    "sse": false
  },
  "sessionCapabilities": {
    "list": true,
    "resume": true,
    "close": true,
    "delete": false,
    "additionalDirectories": false,
    "systemPrompt": false,
    "options": false,
    "title": false
  },
  "authMethods": [
    {
      "id": "agent-login",
      "name": "Agent login",
      "description": null,
      "type": "agent",
      "raw": { "id": "agent-login", "name": "Agent login" }
    },
    {
      "id": "terminal-login",
      "name": "Terminal login",
      "description": null,
      "type": "terminal",
      "raw": {
        "id": "terminal-login",
        "name": "Terminal login",
        "type": "terminal",
        "args": ["--login"]
      }
    }
  ],
  "raw": { "...": "original InitializeResponse, including _meta" }
}
```

Field notes:

- `agentInfo.title` is `null` when the Agent omits it.
- `authMethods[].type` is `'terminal'` when the raw method has `type: 'terminal'`;
  otherwise it is `'agent'` (the SDK's agent auth variant has no `type` field).
- `raw` keeps the unmodified response, including `_meta`.

## Normalized updates

`session/update` notifications are parsed at the transport boundary (see
"SDK facts" below) and emitted as `AcpNormalizedUpdate` values with a common
`{ sessionId, kind, raw }` shape. `raw` is always the original `update` object,
preserved even for draft or unknown tags. Nothing is dropped and unknown tags
never crash the session.

| `kind` | Extra normalized fields |
| --- | --- |
| `agent_message_chunk`, `user_message_chunk`, `agent_thought_chunk` | `content` (raw content block or `null`), `text` (`string \| null`, set for text content), `messageId` (`string \| null`). |
| `tool_call`, `tool_call_update` | `toolCallId`, `title`, `name`, `toolKind` (from `update.kind`), `status` (nullable strings), `content` (`unknown[] \| null`), `locations` (`unknown[] \| null`), `rawInput`, `rawOutput`. |
| `plan` | `entries: Array<{ content, priority, status }>` (missing strings become `''`/`null`; non-object entries are skipped). |
| `available_commands_update` | `availableCommands` (raw array, `[]` if malformed). |
| `current_mode_update` | `currentModeId` (`string \| null`). |
| `usage_update` | `used`, `size`, `cost` (`{ amount, currency } \| null`), `snapshot: true`, optional `cumulativeUsage` (unstable passthrough). |
| `draft_token_usage` | `draft: true`, `model` (`string \| null`), `usage` (normalized `{ totalTokens, inputTokens, outputTokens, thoughtTokens, cachedReadTokens, cachedWriteTokens }` where each count is `number \| null`, or `null` if absent). |
| `unknown` | `sessionUpdate` (raw tag or `null`), `draft` (true only when the tag is one of the unstable-only tags below). |

Semantics:

- **`usage_update` is a snapshot, not a delta.** The host does not accumulate
  values. Each report replaces the last one, and `getLastUsage()` /
  `getLastUsage(sessionId)` return the replaced snapshot (`used`, `size`,
  `cost`, optional `cumulativeUsage`, `raw`, `receivedAt`).
- **Draft token usage.** The SDK `/unstable` schema defines a `token_usage`
  update. The host maps it to `kind: 'draft_token_usage'` with `draft: true`,
  the normalized counts in `usage`, `model`, and the untouched payload in `raw`.
  It is accepted if an Agent sends it, but the host does not advertise the
  matching Draft capability by default; compliant Agents must only send it to
  clients that advertised `clientCapabilities.session.tokenUsage`.
- **Unknown updates.** Any `sessionUpdate` tag not in the table above becomes
  `kind: 'unknown'` with `raw` intact. `draft` is `true` for the unstable-only
  tags `prompt_suggestions_update`, `cursor_update`, and `token_usage` (the
  latter is normally handled as `draft_token_usage`); other unknown tags have
  `draft: false`. Stable update types the host does not normalize yet (for
  example `plan_update`, `plan_removed`, `config_option_update`,
  `session_info_update`, `notice`, `compaction_update`, `subagent_update`,
  `session_message`) also arrive as `unknown` with `sessionUpdate` set and
  `raw` preserved.
- **Ordering.** Updates are emitted in wire order as stdout lines are read.
  For `loadSession`, replayed updates are emitted before the `session/load`
  response resolves.
- **Isolation.** Exceptions thrown by listeners are swallowed so one bad
  listener cannot break the protocol stream.

## Client-side handlers and defaults

Each request handler receives the SDK-validated params plus
`{ method, signal }`. Return values are `MaybePromise`.

| Handler | Default behavior |
| --- | --- |
| `requestPermission(request, ctx)` | Returns `{ outcome: { outcome: 'cancelled' } }`. An override may return either a full `RequestPermissionResponse` or a bare `RequestPermissionOutcome` (`{ outcome: 'cancelled' }` or `{ outcome: 'selected', optionId }`); the host wraps a bare outcome. |
| `readTextFile(request, ctx)` | Default `PathGuard.readTextFile`: confined to `workspaceRoot`, UTF-8, optional 1-based `line` and `limit` slicing, rejects non-files and symlink escapes (`fs_denied`). |
| `writeTextFile(request, ctx)` | Default `PathGuard.writeTextFile`: confined to `workspaceRoot`, UTF-8, creates parent directories, rejects files over 5 MiB (5,242,880 UTF-8 bytes) and symlink/nearest-ancestor escapes (`fs_denied`). |
| `createTerminal(request, ctx)` | Default `AcpTerminalManager.create`: requires a non-empty command, validates `cwd` is a directory inside `workspaceRoot` (`terminal_failed` on escape), spawns with `shell: false`, pipes stdout/stderr, keeps a bounded tail, sanitizes env. |
| `terminalOutput(request, ctx)` | Returns `{ output, truncated, exitStatus }` from the tail buffer; unknown terminal or wrong session → `terminal_failed`. |
| `waitForExit(request, ctx)` | Resolves with `{ exitCode, signal }` when the process closes; spawn failures reject with `terminal_failed`. |
| `killTerminal(request, ctx)` | Kills the terminal process tree (`taskkill /pid <pid> /T /F` on Windows; POSIX process-group `SIGTERM`, then `SIGKILL` after 1 s). |
| `releaseTerminal(request, ctx)` | Kills the process tree, removes the terminal record, and destroys its pipes. |

Default terminal details:

- **Output tail.** Each terminal buffer is capped at `min(outputByteLimit, maxTerminalOutputBytes)`
  (default 256 KiB); old bytes are dropped and `truncated` becomes `true`. A
  leading UTF-8 continuation byte left by a mid-character cut is skipped when
  decoding.
- **Environment.** `buildSanitizedEnv` starts from `process.env`, drops names
  matching `token|secret|password|passwd|passphrase|credential|api[_-]?key|access[_-]?key|private[_-]?key`
  and any `COTAST_*` variable, then applies the Agent request's `env` entries.
  `HOME`/`USERPROFILE` are never rewritten.
- **Process tree.** On Windows `taskkill /T /F` is used for Agent dispose and
  terminal kill; on POSIX terminals spawn detached and are signalled by process
  group (`-pid`). `dispose()` and `closeSession()` release owned terminals.
- **Bounds.** `outputByteLimit` smaller than the global cap is honored; larger
  values are clamped. `cwd` defaults to `workspaceRoot`.

## SDK facts discovered (`@agentclientprotocol/sdk` 2.16.1)

The installed SDK uses the **app API**, not the older
`ClientSideConnection`/`Client` classes (those are no longer exported from the
stable v1 entry). The host therefore uses the v1-compatible app path:

```ts
import * as acp from '@agentclientprotocol/sdk';
const app = acp.client({ name: 'cotast-acp-host' });
app.onRequest(acp.methods.client.fs.readTextFile, handler);
const connection = app.connect(acp.ndJsonStream(writable, readable));
const agent = connection.agent;
await agent.request(acp.methods.agent.session.new, params);
await agent.notify(acp.methods.agent.session.cancel, { sessionId });
```

All paths below are relative to
`node_modules/@agentclientprotocol/sdk/` (the package-local symlink points to
the pnpm store copy of 2.16.1).

| Symbol / behavior | Location |
| --- | --- |
| Stable v1 entry exports (`methods`, schema types, `ndJsonStream`, `RequestError`, `DEFAULT_MAX_MESSAGE_BYTES`) | `dist/v1/stable/acp.d.ts:4-7,17,30-32` |
| `methods` runtime method-name constants (agent/session/client/fs/terminal) | `dist/v1/stable/methods.js:10-64`; e.g. `initialize` :12, `session.new` :19, `session.load` :20, `session.list` :21, `session.resume` :29, `session.close` :30, `session.prompt` :33, `session.cancel` :34, `session.requestPermission` :39, `session.update` :40, `fs.writeTextFile` :43, `fs.readTextFile` :44, `terminal.create/output/release/waitForExit/kill` :47-51 |
| `client(options)` factory and `ClientApp` builder (`onRequest`, `onNotification`, `connect`) | `dist/v1/stable/bindings.d.ts:716,725,733,763-764`; implementation `dist/v1/stable/bindings.js:851,862` |
| `ClientConnection` (`.agent: ClientContext`) and `ClientContext` | `dist/v1/stable/bindings.d.ts:52,110` |
| Client request handler map (`session_request_permission`, `fs_*`, `terminal/*`) and notification map (`session_update`) | `dist/v1/stable/bindings.d.ts:519-573`; request specs `dist/v1/stable/bindings.js:571-581` |
| `ndJsonStream(output, input, options?)` and NDJSON line parsing | `dist/v1/stable/acp.d.ts:30`; `dist/core/stream.js:48` |
| `RequestError`, `errorToResult` (handler errors become JSON-RPC errors) | `dist/v1/stable/acp.d.ts:31`; `dist/core/jsonrpc.js:204,998` |
| `treatSessionNotFoundAsSuccess` (maps `-32002` on `session/close`/`session/delete` to success) | `dist/core/jsonrpc.js:9-19`; applied in `dist/v1/stable/bindings.js:191` |
| Connection shutdown error `ACP connection closed` and pending rejection | `dist/core/jsonrpc.js:626-635` |
| Stable `ClientCapabilities` / `ClientSessionCapabilities` (no `tokenUsage`) | `dist/v1/schema/types.gen.d.ts:3772,3860` |
| Stable `SessionUpdate` union, `SessionNotification`, `UsageUpdate` | `dist/v1/schema/types.gen.d.ts:2710,2683,3182` |
| **Closed** `zSessionUpdate` union and `zSessionNotification` (no catch-all) | `dist/v1/schema/zod.gen.js:1784,1850` |
| `ClientApp` constructor registers a `sessionUpdateRouter` handler first; `sessionUpdateParser` validates every `session/update` with `zSessionNotification` before app handlers run | `dist/v1/stable/bindings.js:862-873,587,666` |
| Unstable `token_usage` update, `TokenUsage`, `Usage` | `dist/v1/unstable/schema/types.gen.d.ts:3558,4674`; `dist/v1/unstable/schema/zod.gen.js:2351` |
| Unstable `ClientSessionCapabilities.tokenUsage` contract | `dist/v1/unstable/schema/types.gen.d.ts:5292,5344-5347,5553-5561` |

Consequences and how the host adapts:

1. **Unknown/draft update preservation requires transport interception.** The
   stable `zSessionUpdate` is a closed union and `ClientApp`'s static
   `sessionUpdateRouter` validates and rejects unrecognized tags (draft
   `token_usage`, `prompt_suggestions_update`, `cursor_update`, or any future
   tag) before app handlers run; replacing the handler cannot bypass it.
   `src/stream-filter.ts` therefore sits between `Readable.toWeb(child.stdout)`
   and `ndJsonStream`: it parses each NDJSON line, swallows every
   `session/update` notification whose `params` and `params.update` are
   objects, and forwards all other lines unchanged. The host normalizes and
   emits updates itself; the SDK never sees those notifications.
2. **Session-not-found on close is already success.** `closeSession` relies on
   the SDK behavior instead of reimplementing it.
3. **Stable v1 only.** The package imports `@agentclientprotocol/sdk` (stable
   entry) and never imports `/unstable`, `/experimental/v2`, NES, HTTP, or
   WebSocket entries. Unstable payloads are only recognized as raw JSON in
   `normalizeSessionUpdate`.
4. **Default max frame size.** The host mirrors the SDK's 32 MiB default so
   oversized frames error explicitly with `protocol_error` in the filter.

## Verification

```bash
corepack pnpm --filter @cotast/acp-host typecheck
corepack pnpm --filter @cotast/acp-host build
corepack pnpm exec vitest run packages/acp-host
corepack pnpm exec eslint packages/acp-host
```

Tests use `test/helpers/fake-agent.mjs` (plain Node.js JSON-RPC, no SDK) spawned
with `process.execPath`. Coverage includes initialize/capability snapshot,
streaming updates (chunks, tool calls, plan, usage snapshots, draft token usage,
unknown updates), permission allow/deny/refusal and cancellation, fs guard
escapes and handler error conversion, terminal execution, long-running kill and
process-tree cleanup, terminal cwd escape, session list pagination,
load replay, resume, close, capability-gated session sync paths/limits/cursor
guards, prompt cancel, prompt timeout, agent crash
mid-request, dispose idempotency/pending rejection/process kill, and spawn
failures.

## Limitations and assumptions (M0)

- **v1 only.** No v2 preview/experimental transports, no HTTP/WebSocket
  transport, no authentication flow (`authMethods` is exposed but
  `authenticate` is not wired as a host method).
- **M0 PathGuard is not an OS sandbox.** It performs lexical containment plus
  `realpath` checks (including the nearest existing ancestor for writes), a
  5 MiB write cap, and UTF-8 reads. There is no allowlist, no TOCTOU-proof
  openat-style API, no audit log, and no protection against a process that has
  other OS access. M2 adds the full PathGuard and permission policies.
- **Permissions deny by default.** Without an override, permission requests
  return `{ outcome: { outcome: 'cancelled' } }`; there is no policy engine,
  remember-allow store, or UI integration yet.
- **Terminal manager is in-process and minimal.** No PTY, no stdin stream,
  stdout/stderr combined into one tail buffer, heuristic env-name stripping,
  and a fixed 256 KiB default cap. It is not a sandbox; terminal cwd is only
  checked to be a directory inside `workspaceRoot`.
- **Extra Agent→client methods are unregistered.** For example
  `elicitation/create` and auth-status notifications are not handled; the SDK
  returns method-not-found for unregistered requests.
- **Host method coverage.** The host exposes initialize/new/prompt/cancel/list/
  load/resume/close and usage snapshots. `session/delete`, `session/set_mode`,
  config options, titles, and `_meta`-based extensions are not exposed yet.
- **Draft token usage.** Received and preserved when an Agent sends it, but not
  advertised by default; counts are normalized without aggregation.
- **Not yet wired into Electron.** Per the task boundary, there are no Electron
  imports and no `utilityProcess` wiring in this package; that wiring and its
  integration tests belong to the desktop app task.
- **No dependency on `tests/mock-acp-agent`.** The package test suite uses its
  own fake agent; M0's external smoke/contract tests should exercise this
  package separately.
