import type {
  AuthMethod,
  ClientCapabilities,
  ClientSessionCapabilities,
  ContentBlock,
  CreateElicitationRequest,
  CreateElicitationResponse,
  CreateTerminalRequest,
  CreateTerminalResponse,
  InitializeResponse,
  KillTerminalRequest,
  KillTerminalResponse,
  ListSessionsResponse,
  LoadSessionResponse,
  NewSessionResponse,
  PromptResponse,
  ReadTextFileRequest,
  ReadTextFileResponse,
  ReleaseTerminalRequest,
  ReleaseTerminalResponse,
  RequestPermissionOutcome,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ResumeSessionResponse,
  SessionInfo,
  TerminalOutputRequest,
  TerminalOutputResponse,
  WaitForTerminalExitRequest,
  WaitForTerminalExitResponse,
  WriteTextFileRequest,
  WriteTextFileResponse
} from '@agentclientprotocol/sdk';

export type MaybePromise<T> = T | Promise<T>;

export interface AcpClientInfo {
  name: string;
  title?: string;
  version: string;
}

/**
 * Client capabilities accepted by `spawnAcpAgent`. The default host advertises
 * `fs.readTextFile`, `fs.writeTextFile` and `terminal` support. The extended
 * `session.tokenUsage` Draft capability (SDK `/unstable`) is NOT advertised by
 * default; callers may opt in explicitly via `clientCapabilities`.
 */
export type AcpClientCapabilities = Omit<ClientCapabilities, 'session'> & {
  session?: (ClientSessionCapabilities & { tokenUsage?: Record<string, never> | null }) | null;
};

export interface AcpClientHandlerContext {
  method: string;
  signal: AbortSignal;
}

export type AcpPermissionDecision = RequestPermissionResponse | RequestPermissionOutcome;

export type AcpElicitationDecision = CreateElicitationResponse;

/**
 * Overrideable client-side handlers. Each method gets the validated Agent
 * request params plus a context with the SDK method name and abort signal.
 */
export interface AcpClientHandlers {
  createElicitation(
    request: CreateElicitationRequest,
    context: AcpClientHandlerContext
  ): MaybePromise<AcpElicitationDecision>;
  requestPermission(
    request: RequestPermissionRequest,
    context: AcpClientHandlerContext
  ): MaybePromise<AcpPermissionDecision>;
  readTextFile(
    request: ReadTextFileRequest,
    context: AcpClientHandlerContext
  ): MaybePromise<ReadTextFileResponse>;
  writeTextFile(
    request: WriteTextFileRequest,
    context: AcpClientHandlerContext
  ): MaybePromise<WriteTextFileResponse | void>;
  createTerminal(
    request: CreateTerminalRequest,
    context: AcpClientHandlerContext
  ): MaybePromise<CreateTerminalResponse>;
  terminalOutput(
    request: TerminalOutputRequest,
    context: AcpClientHandlerContext
  ): MaybePromise<TerminalOutputResponse>;
  waitForExit(
    request: WaitForTerminalExitRequest,
    context: AcpClientHandlerContext
  ): MaybePromise<WaitForTerminalExitResponse>;
  killTerminal(
    request: KillTerminalRequest,
    context: AcpClientHandlerContext
  ): MaybePromise<KillTerminalResponse | void>;
  releaseTerminal(
    request: ReleaseTerminalRequest,
    context: AcpClientHandlerContext
  ): MaybePromise<ReleaseTerminalResponse | void>;
}

export interface SpawnAcpAgentOptions {
  /** Executable to launch (for local Node fake/real agents, pass `process.execPath`). */
  command: string;
  args?: string[];
  /** Working directory for the Agent process. */
  cwd: string;
  /** Extra environment variables merged over `process.env` for the Agent process. */
  env?: Record<string, string>;
  /** Root directory used by the default fs guard and terminal cwd guard. Defaults to `cwd`. */
  workspaceRoot?: string;
  clientInfo?: AcpClientInfo;
  clientCapabilities?: AcpClientCapabilities;
  handlers?: Partial<AcpClientHandlers>;
  /** Default timeout in ms for Agent requests (not applied when a call specifies its own). */
  requestTimeoutMs?: number;
  /** Max size in bytes of a single incoming JSON-RPC frame. */
  maxFrameBytes?: number;
  /** Global cap in bytes for the default terminal output tail buffer. */
  maxTerminalOutputBytes?: number;
  /** Optional hook receiving raw Agent stderr chunks. */
  onStderr?: (chunk: string) => void;
}

export interface AcpAgentInfo {
  name: string;
  title: string | null;
  version: string;
}

export interface AcpAuthMethodInfo {
  id: string;
  name: string;
  description: string | null;
  type: 'agent' | 'terminal' | string;
  raw: AuthMethod;
}

/**
 * Normalized view of the Agent's `initialize` response. Capability flags follow
 * ACP's convention: omitted/`null` means unsupported, non-null (usually `{}`)
 * means supported.
 */
export interface AcpAgentCapabilitySnapshot {
  protocolVersion: number;
  agentInfo: AcpAgentInfo | null;
  loadSession: boolean;
  promptCapabilities: {
    image: boolean;
    audio: boolean;
    embeddedContext: boolean;
  };
  mcpCapabilities: {
    http: boolean;
    sse: boolean;
  };
  sessionCapabilities: {
    list: boolean;
    resume: boolean;
    close: boolean;
    delete: boolean;
    additionalDirectories: boolean;
    systemPrompt: boolean;
    options: boolean;
    title: boolean;
  };
  authMethods: AcpAuthMethodInfo[];
  raw: InitializeResponse;
}

export interface AcpCost {
  amount: number;
  currency: string;
}

export interface AcpUsageSnapshot {
  sessionId: string;
  used: number;
  size: number;
  cost: AcpCost | null;
  /** Present when the Agent sends unstable `cumulativeUsage`; passed through unmodified. */
  cumulativeUsage?: unknown;
  raw: unknown;
  receivedAt: number;
}

export interface AcpPlanEntry {
  content: string;
  priority: string | null;
  status: string | null;
}

export interface AcpTokenCounts {
  totalTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  thoughtTokens: number | null;
  cachedReadTokens: number | null;
  cachedWriteTokens: number | null;
}

interface AcpNormalizedUpdateBase {
  sessionId: string;
  raw: unknown;
}

export interface AcpMessageChunkUpdate extends AcpNormalizedUpdateBase {
  kind: 'agent_message_chunk' | 'user_message_chunk' | 'agent_thought_chunk';
  content: unknown;
  text: string | null;
  messageId: string | null;
}

export interface AcpToolCallUpdate extends AcpNormalizedUpdateBase {
  kind: 'tool_call' | 'tool_call_update';
  toolCallId: string;
  title: string | null;
  name: string | null;
  toolKind: string | null;
  status: string | null;
  content: unknown[] | null;
  locations: unknown[] | null;
  rawInput: unknown;
  rawOutput: unknown;
}

export interface AcpPlanUpdate extends AcpNormalizedUpdateBase {
  kind: 'plan';
  entries: AcpPlanEntry[];
}

export interface AcpAvailableCommandsUpdate extends AcpNormalizedUpdateBase {
  kind: 'available_commands_update';
  availableCommands: unknown[];
}

export interface AcpCurrentModeUpdate extends AcpNormalizedUpdateBase {
  kind: 'current_mode_update';
  currentModeId: string | null;
}

export interface AcpUsageUpdate extends AcpNormalizedUpdateBase {
  kind: 'usage_update';
  used: number;
  size: number;
  cost: AcpCost | null;
  /** Always true: `usage_update` carries window state, not a delta to accumulate. */
  snapshot: true;
  cumulativeUsage?: unknown;
}

export interface AcpDraftTokenUsageUpdate extends AcpNormalizedUpdateBase {
  kind: 'draft_token_usage';
  /** Always true: `token_usage` is only defined in the SDK `/unstable` schema. */
  draft: true;
  model: string | null;
  usage: AcpTokenCounts | null;
}

export interface AcpUnknownUpdate extends AcpNormalizedUpdateBase {
  kind: 'unknown';
  sessionUpdate: string | null;
  /** True when the tag is only known to the SDK `/unstable` schema. */
  draft: boolean;
}

export type AcpNormalizedUpdate =
  | AcpMessageChunkUpdate
  | AcpToolCallUpdate
  | AcpPlanUpdate
  | AcpAvailableCommandsUpdate
  | AcpCurrentModeUpdate
  | AcpUsageUpdate
  | AcpDraftTokenUsageUpdate
  | AcpUnknownUpdate;

export type AcpUpdateKind = AcpNormalizedUpdate['kind'];

export type AcpUpdateListener = (update: AcpNormalizedUpdate) => void;

export type AcpExitReason = 'disposed' | 'unexpected_exit';

export interface AcpAgentExitEvent {
  code: number | null;
  signal: string | null;
  expected: boolean;
  reason: AcpExitReason;
}

export type AcpExitListener = (event: AcpAgentExitEvent) => void;

export interface AcpRequestOptions {
  timeoutMs?: number;
}

export interface AcpAgentNotification {
  method: string;
  params: unknown;
}

export type AcpAgentNotificationListener = (notification: AcpAgentNotification) => void;

export type AcpAuthState = 'authenticated' | 'unauthenticated' | 'not_required' | 'unknown';

export interface AcpAuthStatus {
  state: AcpAuthState;
}

export interface AcpNewSessionParams extends AcpRequestOptions {
  cwd?: string;
  mcpServers?: unknown[];
}

export interface AcpSessionModelInfo {
  modelId: string;
  name: string;
  description: string | null;
}

export interface AcpSessionModelsState {
  availableModels: AcpSessionModelInfo[];
  currentModelId: string | null;
}

export interface AcpNewSessionResult {
  sessionId: string;
  /** Dynamic model list from `models.availableModels` (or top-level `availableModels`), may be empty. */
  models: AcpSessionModelsState | null;
  /** Dynamic session config options; an empty array is preserved. */
  configOptions: Array<Record<string, unknown>> | null;
  raw: NewSessionResponse;
}

export interface AcpSetConfigOptionParams extends AcpRequestOptions {
  sessionId: string;
  configId: string;
  value: string | boolean;
}

export interface AcpSetConfigOptionResult {
  configOptions: Array<Record<string, unknown>>;
  raw: unknown;
}

export type AcpPromptInput =
  | { sessionId: string; text: string; prompt?: never; timeoutMs?: number }
  | { sessionId: string; prompt: ContentBlock[]; text?: never; timeoutMs?: number };

export interface AcpPromptResult {
  stopReason: string;
  raw: PromptResponse;
}

export interface AcpSessionInfo {
  sessionId: string;
  cwd: string;
  title: string | null;
  updatedAt: string | null;
  additionalDirectories: string[];
  raw: SessionInfo;
}

export interface AcpListSessionsParams extends AcpRequestOptions {
  cwd?: string;
  cursor?: string;
}

export interface AcpListSessionsResult {
  sessions: AcpSessionInfo[];
  nextCursor?: string;
  raw: ListSessionsResponse;
}

export interface AcpLoadSessionParams extends AcpRequestOptions {
  sessionId: string;
  cwd?: string;
  mcpServers?: unknown[];
}

export interface AcpLoadSessionResult {
  /** Dynamic session config options returned by `session/load`; may be empty or absent. */
  configOptions: Array<Record<string, unknown>> | null;
  raw: LoadSessionResponse;
}

export interface AcpResumeSessionParams extends AcpRequestOptions {
  sessionId: string;
  cwd?: string;
  mcpServers?: unknown[];
}

export interface AcpResumeSessionResult {
  /** Dynamic session config options returned by `session/resume`; may be empty or absent. */
  configOptions: Array<Record<string, unknown>> | null;
  raw: ResumeSessionResponse;
}

/** Re-exported SDK shapes used by client handlers. */
export type {
  ContentBlock,
  CreateElicitationRequest,
  CreateElicitationResponse,
  CreateTerminalRequest,
  CreateTerminalResponse,
  InitializeResponse,
  KillTerminalRequest,
  KillTerminalResponse,
  McpServer,
  ReadTextFileRequest,
  ReadTextFileResponse,
  ReleaseTerminalRequest,
  ReleaseTerminalResponse,
  RequestPermissionOutcome,
  RequestPermissionRequest,
  RequestPermissionResponse,
  ResumeSessionResponse,
  SessionInfo,
  TerminalOutputRequest,
  TerminalOutputResponse,
  WaitForTerminalExitRequest,
  WaitForTerminalExitResponse,
  WriteTextFileRequest,
  WriteTextFileResponse
} from '@agentclientprotocol/sdk';
