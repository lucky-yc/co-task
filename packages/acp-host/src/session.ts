import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';
import { normalizeInitializeResponse } from './capabilities.js';
import {
  ACP_PROTOCOL_VERSION,
  DEFAULT_CLIENT_APP_NAME,
  DEFAULT_CLIENT_INFO,
  DEFAULT_MAX_FRAME_BYTES,
  DEFAULT_TERMINAL_OUTPUT_LIMIT_BYTES,
  STDERR_TAIL_LIMIT_BYTES
} from './constants.js';
import { AcpHostError, errorMessage, toSdkRequestError } from './errors.js';
import { PathGuard } from './path-guard.js';
import { buildSanitizedEnv, killProcessTree, waitForChildExit } from './process-utils.js';
import { createUpdateFilteringStream } from './stream-filter.js';
import { AcpTerminalManager } from './terminal-manager.js';
import type {
  AcpAgentCapabilitySnapshot,
  AcpAgentExitEvent,
  AcpAgentNotificationListener,
  AcpAuthState,
  AcpAuthStatus,
  AcpClientCapabilities,
  AcpClientHandlers,
  AcpElicitationDecision,
  AcpExitListener,
  AcpListSessionsParams,
  AcpListSessionsResult,
  AcpLoadSessionParams,
  AcpLoadSessionResult,
  AcpNewSessionParams,
  AcpNewSessionResult,
  AcpSessionModelInfo,
  AcpSessionModelsState,
  AcpSetConfigOptionParams,
  AcpSetConfigOptionResult,
  AcpNormalizedUpdate,
  AcpPermissionDecision,
  AcpPromptInput,
  AcpPromptResult,
  AcpRequestOptions,
  AcpResumeSessionParams,
  AcpResumeSessionResult,
  AcpSessionInfo,
  AcpUpdateListener,
  AcpUsageSnapshot,
  MaybePromise,
  SpawnAcpAgentOptions
} from './types.js';
import { normalizeSessionUpdate } from './updates.js';

interface ResolvedOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  workspaceRoot: string;
  clientInfo: acp.Implementation;
  clientCapabilities: acp.ClientCapabilities;
  handlers: Partial<AcpClientHandlers>;
  requestTimeoutMs: number | undefined;
  maxFrameBytes: number;
  maxTerminalOutputBytes: number;
  onStderr: ((chunk: string) => void) | undefined;
}

interface PendingEntry {
  reject: (error: AcpHostError) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

function resolvePositiveInt(value: number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return fallback;
}

function mergeClientCapabilities(
  extended: AcpClientCapabilities | undefined,
  supportsElicitation: boolean
): acp.ClientCapabilities {
  const base: AcpClientCapabilities = {
    fs: { readTextFile: true, writeTextFile: true },
    terminal: true
  };
  if (!extended) {
    const defaults: AcpClientCapabilities = {
      ...base,
      ...(supportsElicitation ? { elicitation: { form: {} } } : {})
    };
    return defaults as unknown as acp.ClientCapabilities;
  }
  const merged: AcpClientCapabilities = {
    ...base,
    ...extended,
    fs: { ...(base.fs ?? {}), ...(extended.fs ?? {}) },
    ...(extended.elicitation !== undefined
      ? { elicitation: extended.elicitation }
      : supportsElicitation
        ? { elicitation: { form: {} } }
        : {})
  };
  return merged as unknown as acp.ClientCapabilities;
}

function normalizeAuthState(value: unknown): AcpAuthState {
  if (
    value === 'authenticated' ||
    value === 'unauthenticated' ||
    value === 'not_required' ||
    value === 'unknown'
  ) {
    return value;
  }
  return 'unknown';
}

function normalizeSessionModels(raw: Record<string, unknown>): AcpSessionModelsState | null {
  const models = isRecord(raw.models) ? raw.models : null;
  const list = Array.isArray(models?.availableModels)
    ? models.availableModels
    : Array.isArray(raw.availableModels)
      ? raw.availableModels
      : null;
  if (!list) return null;
  const availableModels: AcpSessionModelInfo[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const modelId =
      typeof item.modelId === 'string'
        ? item.modelId
        : typeof item.id === 'string'
          ? item.id
          : null;
    if (!modelId) continue;
    availableModels.push({
      modelId,
      name: typeof item.name === 'string' && item.name.length > 0 ? item.name : modelId,
      description: typeof item.description === 'string' ? item.description : null
    });
  }
  const current =
    typeof models?.currentModelId === 'string'
      ? models.currentModelId
      : typeof raw.currentModelId === 'string'
        ? raw.currentModelId
        : null;
  return { availableModels, currentModelId: current };
}

function normalizeConfigOptions(value: unknown): Array<Record<string, unknown>> | null {
  if (!Array.isArray(value)) return null;
  return value.filter((item): item is Record<string, unknown> => isRecord(item));
}

function normalizeElicitationDecision(decision: AcpElicitationDecision): acp.CreateElicitationResponse {
  if (!isRecord(decision)) return { action: 'decline' };
  if (decision.action === 'accept') {
    const content = isRecord(decision.content) ? decision.content : undefined;
    return content === undefined ? { action: 'accept' } : { action: 'accept', content };
  }
  if (decision.action === 'cancel') return { action: 'cancel' };
  return { action: 'decline' };
}

function resolveOptions(options: SpawnAcpAgentOptions): ResolvedOptions {
  if (typeof options.command !== 'string' || options.command.trim().length === 0) {
    throw new AcpHostError('spawn_failed', 'spawnAcpAgent requires a non-empty command');
  }
  if (typeof options.cwd !== 'string' || options.cwd.trim().length === 0) {
    throw new AcpHostError('spawn_failed', 'spawnAcpAgent requires a non-empty cwd');
  }
  const cwd = path.resolve(options.cwd);
  const workspaceRoot =
    options.workspaceRoot === undefined ? cwd : path.resolve(options.workspaceRoot);

  const env = buildSanitizedEnv(
    options.env
      ? Object.entries(options.env).map(([name, value]) => ({ name, value }))
      : null
  );

  const info = options.clientInfo ?? DEFAULT_CLIENT_INFO;
  const clientInfo: acp.Implementation = { name: info.name, version: info.version };
  const infoTitle = 'title' in info ? info.title : undefined;
  if (infoTitle !== undefined) clientInfo.title = infoTitle;

  return {
    command: options.command,
    args: options.args ? [...options.args] : [],
    cwd,
    env,
    workspaceRoot,
    clientInfo,
    clientCapabilities: mergeClientCapabilities(
      options.clientCapabilities,
      typeof options.handlers?.createElicitation === 'function'
    ),
    handlers: options.handlers ?? {},
    requestTimeoutMs: options.requestTimeoutMs,
    maxFrameBytes: resolvePositiveInt(options.maxFrameBytes, DEFAULT_MAX_FRAME_BYTES),
    maxTerminalOutputBytes: resolvePositiveInt(
      options.maxTerminalOutputBytes,
      DEFAULT_TERMINAL_OUTPUT_LIMIT_BYTES
    ),
    onStderr: options.onStderr
  };
}

async function spawnAgentProcess(options: ResolvedOptions): Promise<ChildProcess> {
  let child: ChildProcess;
  try {
    child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32'
    });
  } catch (error) {
    throw new AcpHostError(
      'spawn_failed',
      `Failed to spawn ACP agent '${options.command}': ${errorMessage(error)}`,
      { cause: error }
    );
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onSpawn = (): void => {
      if (settled) return;
      settled = true;
      child.removeListener('spawn', onSpawn);
      resolve();
    };
    const onError = (error: Error): void => {
      if (settled) return;
      settled = true;
      child.removeListener('spawn', onSpawn);
      reject(
        new AcpHostError(
          'spawn_failed',
          `Failed to spawn ACP agent '${options.command}': ${error.message}`,
          { cause: error }
        )
      );
    };
    child.once('spawn', onSpawn);
    child.once('error', onError);
  });
  return child;
}

function normalizePermissionDecision(
  decision: AcpPermissionDecision
): acp.RequestPermissionResponse {
  if (isRecord(decision)) {
    const outcome = decision.outcome;
    if (typeof outcome === 'object' && outcome !== null) {
      return decision as unknown as acp.RequestPermissionResponse;
    }
  }
  return { outcome: decision as unknown as acp.RequestPermissionOutcome };
}

async function runHandler<T>(fn: () => MaybePromise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw toSdkRequestError(error);
  }
}

/**
 * Minimal ACP v1 client session managing one Agent child process over stdio.
 * Obtain instances via `spawnAcpAgent`.
 */
export class AcpHostSession {
  private readonly options: ResolvedOptions;
  private readonly child: ChildProcess;
  private readonly pathGuard: PathGuard;
  private readonly terminalManager: AcpTerminalManager;
  private readonly exitHandled: Promise<void>;
  private readonly resolveExitHandled: () => void;
  private readonly pending = new Set<PendingEntry>();
  private readonly updateListeners = new Set<AcpUpdateListener>();
  private readonly exitListeners = new Set<AcpExitListener>();
  private readonly agentNotificationListeners = new Set<AcpAgentNotificationListener>();
  private readonly knownCwds = new Map<string, string>();
  private readonly lastUsageBySession = new Map<string, AcpUsageSnapshot>();
  private connection: acp.ClientConnection | null = null;
  private agent: acp.ClientContext | null = null;
  private capabilities: AcpAgentCapabilitySnapshot | null = null;
  private initialized = false;
  private initializing: Promise<AcpAgentCapabilitySnapshot> | null = null;
  private lastUsage: AcpUsageSnapshot | null = null;
  private exited = false;
  private disposing = false;
  private disposePromise: Promise<void> | null = null;
  private exitReason: AcpHostError | null = null;
  private stderrTail = '';

  private constructor(options: ResolvedOptions, child: ChildProcess) {
    this.options = options;
    this.child = child;

    let resolveExit!: () => void;
    this.exitHandled = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });
    this.resolveExitHandled = resolveExit;

    this.pathGuard = new PathGuard({ workspaceRoot: options.workspaceRoot });
    this.terminalManager = new AcpTerminalManager({
      pathGuard: this.pathGuard,
      maxOutputBytes: options.maxTerminalOutputBytes
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => this.appendStderr(chunk));
    child.stdin?.on('error', () => {
      // Write failures are surfaced through pending requests and exit handling.
    });
    child.once('exit', (code, signal) => this.handleChildExit(code, signal));
    child.once('error', (error) => {
      this.appendStderr(`[agent process error] ${error.message}\n`);
    });
    if (child.exitCode !== null || child.signalCode !== null) {
      queueMicrotask(() => this.handleChildExit(child.exitCode, child.signalCode));
    }

    try {
      this.setupConnection();
    } catch (error) {
      this.disposing = true;
      this.exitReason = new AcpHostError('disposed', 'ACP host session failed to start');
      try {
        this.child.kill();
      } catch {
        // Already gone.
      }
      throw error instanceof AcpHostError
        ? error
        : new AcpHostError(
            'spawn_failed',
            `Failed to start ACP connection: ${errorMessage(error)}`,
            { cause: error }
          );
    }
  }

  /**
   * Spawns the Agent child process and returns an uninitialized session.
   * Equivalent to the module-level `spawnAcpAgent` export.
   */
  static async spawn(options: SpawnAcpAgentOptions): Promise<AcpHostSession> {
    const resolved = resolveOptions(options);
    const child = await spawnAgentProcess(resolved);
    return new AcpHostSession(resolved, child);
  }

  /** Process id of the spawned Agent, when available. */
  get pid(): number | undefined {
    return this.child.pid;
  }

  private setupConnection(): void {
    const stdout = this.child.stdout;
    const stdin = this.child.stdin;
    if (!stdout || !stdin) {
      throw new AcpHostError('spawn_failed', 'ACP agent child process is missing stdio pipes');
    }
    const clientApp = acp.client({ name: DEFAULT_CLIENT_APP_NAME });
    this.registerHandlers(clientApp);

    const webStdout = Readable.toWeb(stdout) as ReadableStream<Uint8Array>;
    const filtered = createUpdateFilteringStream(webStdout, {
      maxFrameBytes: this.options.maxFrameBytes,
      onSessionUpdate: (sessionId, update) => this.handleSessionUpdateFrame(sessionId, update)
    });
    const webStdin = Writable.toWeb(stdin) as WritableStream<Uint8Array>;
    const stream = acp.ndJsonStream(webStdin, filtered);
    this.connection = clientApp.connect(stream);
    this.agent = this.connection.agent;
  }

  private registerHandlers(clientApp: acp.ClientApp): void {
    const overrides = this.options.handlers;
    const pathGuard = this.pathGuard;
    const terminals = this.terminalManager;

    clientApp.onNotification('*', ({ method, params }) => {
      for (const listener of [...this.agentNotificationListeners]) {
        try {
          listener({ method, params });
        } catch {
          // Listener failures must not break notification dispatch.
        }
      }
    });

    clientApp.onRequest(acp.methods.client.elicitation.create, ({ params, method, signal }) =>
      runHandler(async () => {
        if (overrides.createElicitation) {
          return normalizeElicitationDecision(
            await overrides.createElicitation(params, { method, signal })
          );
        }
        return { action: 'decline' } satisfies acp.CreateElicitationResponse;
      })
    );

    clientApp.onRequest(acp.methods.client.session.requestPermission, ({ params, method, signal }) =>
      runHandler(async () => {
        if (overrides.requestPermission) {
          return normalizePermissionDecision(
            await overrides.requestPermission(params, { method, signal })
          );
        }
        return { outcome: { outcome: 'cancelled' } } satisfies acp.RequestPermissionResponse;
      })
    );

    clientApp.onRequest(acp.methods.client.fs.readTextFile, ({ params, method, signal }) =>
      runHandler(async () => {
        if (overrides.readTextFile) {
          return await overrides.readTextFile(params, { method, signal });
        }
        return await pathGuard.readTextFile(params);
      })
    );

    clientApp.onRequest(acp.methods.client.fs.writeTextFile, ({ params, method, signal }) =>
      runHandler(async () => {
        if (overrides.writeTextFile) {
          return await overrides.writeTextFile(params, { method, signal });
        }
        return await pathGuard.writeTextFile(params);
      })
    );

    clientApp.onRequest(acp.methods.client.terminal.create, ({ params, method, signal }) =>
      runHandler(async () => {
        if (overrides.createTerminal) {
          return await overrides.createTerminal(params, { method, signal });
        }
        return await terminals.create(params);
      })
    );

    clientApp.onRequest(acp.methods.client.terminal.output, ({ params, method, signal }) =>
      runHandler(async () => {
        if (overrides.terminalOutput) {
          return await overrides.terminalOutput(params, { method, signal });
        }
        return await terminals.output(params);
      })
    );

    clientApp.onRequest(acp.methods.client.terminal.waitForExit, ({ params, method, signal }) =>
      runHandler(async () => {
        if (overrides.waitForExit) {
          return await overrides.waitForExit(params, { method, signal });
        }
        return await terminals.waitForExit(params);
      })
    );

    clientApp.onRequest(acp.methods.client.terminal.kill, ({ params, method, signal }) =>
      runHandler(async () => {
        if (overrides.killTerminal) {
          return await overrides.killTerminal(params, { method, signal });
        }
        return await terminals.kill(params);
      })
    );

    clientApp.onRequest(acp.methods.client.terminal.release, ({ params, method, signal }) =>
      runHandler(async () => {
        if (overrides.releaseTerminal) {
          return await overrides.releaseTerminal(params, { method, signal });
        }
        return await terminals.release(params);
      })
    );
  }

  private handleSessionUpdateFrame(sessionId: string, rawUpdate: Record<string, unknown>): void {
    let normalized: AcpNormalizedUpdate;
    try {
      normalized = normalizeSessionUpdate(sessionId, rawUpdate);
    } catch {
      normalized = {
        sessionId,
        kind: 'unknown',
        raw: rawUpdate,
        sessionUpdate: typeof rawUpdate.sessionUpdate === 'string' ? rawUpdate.sessionUpdate : null,
        draft: false
      };
    }

    if (normalized.kind === 'usage_update') {
      const snapshot: AcpUsageSnapshot = {
        sessionId,
        used: normalized.used,
        size: normalized.size,
        cost: normalized.cost,
        raw: normalized.raw,
        receivedAt: Date.now()
      };
      if (normalized.cumulativeUsage !== undefined) {
        snapshot.cumulativeUsage = normalized.cumulativeUsage;
      }
      this.lastUsage = snapshot;
      this.lastUsageBySession.set(sessionId, snapshot);
    }

    for (const listener of [...this.updateListeners]) {
      try {
        listener(normalized);
      } catch {
        // Listener failures must not break the protocol stream.
      }
    }
  }

  private appendStderr(chunk: string): void {
    this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL_LIMIT_BYTES);
    try {
      this.options.onStderr?.(chunk);
    } catch {
      // Best effort diagnostics.
    }
  }

  private buildCrashError(code: number | null, signal: NodeJS.Signals | null): AcpHostError {
    const stderr = this.stderrTail.trim();
    const suffix = stderr.length > 0 ? `; stderr: ${stderr.slice(-512)}` : '';
    return new AcpHostError(
      'agent_crashed',
      `ACP agent exited unexpectedly (code=${code === null ? 'null' : code}, signal=${signal === null ? 'null' : signal})${suffix}`
    );
  }

  private handleChildExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return;
    this.exited = true;
    const expected = this.disposing;
    if (this.exitReason === null) {
      this.exitReason = expected
        ? new AcpHostError('disposed', 'ACP host session was disposed')
        : this.buildCrashError(code, signal);
    }
    const event: AcpAgentExitEvent = {
      code,
      signal: signal === null ? null : String(signal),
      expected,
      reason: expected ? 'disposed' : 'unexpected_exit'
    };
    for (const listener of [...this.exitListeners]) {
      try {
        listener(event);
      } catch {
        // Listener failures are isolated.
      }
    }
    this.rejectAllPending(this.exitReason);
    this.resolveExitHandled();
  }

  private rejectAllPending(error: AcpHostError): void {
    const entries = [...this.pending];
    this.pending.clear();
    for (const entry of entries) {
      try {
        entry.reject(error);
      } catch {
        // Ignore settlement failures.
      }
    }
  }

  private assertUsable(label: string, requireInitialized: boolean): void {
    if (this.disposing || this.disposePromise) {
      throw new AcpHostError('disposed', `Cannot ${label}: ACP host session has been disposed`);
    }
    if (this.exited) {
      throw (
        this.exitReason ??
        new AcpHostError('agent_crashed', `Cannot ${label}: ACP agent process has exited`)
      );
    }
    if (!this.connection || !this.agent) {
      throw new AcpHostError('invalid_state', `Cannot ${label}: ACP connection is not established`);
    }
    if (requireInitialized && !this.initialized) {
      throw new AcpHostError(
        'invalid_state',
        `Cannot ${label}: initialize() must complete before using sessions`
      );
    }
  }

  private async classifyRequestFailure(error: unknown): Promise<AcpHostError> {
    if (error instanceof AcpHostError) return error;
    if (error instanceof acp.RequestError) {
      return new AcpHostError('protocol_error', error.message, {
        details: { rpcCode: error.code, rpcData: error.data }
      });
    }
    if (this.exitReason !== null) return this.exitReason;
    if (this.disposing) {
      return new AcpHostError('disposed', 'ACP host session has been disposed');
    }
    const childExited =
      this.exited || this.child.exitCode !== null || this.child.signalCode !== null;
    if (!childExited) {
      // Give the child's 'exit' event a chance to arrive before classifying a
      // transport failure, so a crash mid-request reports `agent_crashed`.
      await Promise.race([this.exitHandled, delay(200)]);
    }
    if (this.exitReason !== null) return this.exitReason;
    if (this.exited || this.child.exitCode !== null || this.child.signalCode !== null) {
      const crashed = this.buildCrashError(this.child.exitCode, this.child.signalCode);
      this.exitReason ??= crashed;
      return this.exitReason;
    }
    return new AcpHostError(
      'protocol_error',
      error instanceof Error ? error.message : String(error),
      { cause: error }
    );
  }

  private requestAgent<T>(
    label: string,
    call: (agent: acp.ClientContext) => Promise<T>,
    options: { timeoutMs?: number; requireInitialized?: boolean; onTimeout?: () => void } = {}
  ): Promise<T> {
    let agent: acp.ClientContext;
    try {
      this.assertUsable(label, options.requireInitialized !== false);
      if (!this.agent) {
        throw new AcpHostError('invalid_state', `Cannot ${label}: ACP connection is not established`);
      }
      agent = this.agent;
    } catch (error) {
      if (error instanceof AcpHostError) return Promise.reject(error);
      return this.classifyRequestFailure(error).then((hostError) => Promise.reject(hostError));
    }

    const timeoutMs = options.timeoutMs ?? this.options.requestTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        this.pending.delete(entry);
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        fn();
      };
      const entry: PendingEntry = {
        reject: (error: AcpHostError) => {
          finish(() => reject(error));
        }
      };
      this.pending.add(entry);

      if (timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0) {
        timer = setTimeout(() => {
          timer = undefined;
          finish(() => {
            try {
              options.onTimeout?.();
            } catch {
              // Best effort.
            }
            reject(new AcpHostError('timeout', `${label} timed out after ${timeoutMs}ms`));
          });
        }, timeoutMs);
        timer.unref();
      }

      let base: Promise<T>;
      try {
        base = call(agent);
      } catch (error) {
        void this.classifyRequestFailure(error).then((hostError) =>
          finish(() => reject(hostError))
        );
        return;
      }
      base.then(
        (value) => finish(() => resolve(value)),
        (error) => {
          void this.classifyRequestFailure(error).then((hostError) =>
            finish(() => reject(hostError))
          );
        }
      );
    });
  }

  initialize(options: AcpRequestOptions = {}): Promise<AcpAgentCapabilitySnapshot> {
    if (this.initialized && this.capabilities) {
      return Promise.resolve(this.capabilities);
    }
    if (this.initializing) {
      return this.initializing;
    }
    const request: acp.InitializeRequest = {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientInfo: this.options.clientInfo,
      clientCapabilities: this.options.clientCapabilities
    };
    const run = this.requestAgent(
      'initialize',
      (agent) => agent.request(acp.methods.agent.initialize, request),
      { requireInitialized: false, timeoutMs: options.timeoutMs }
    ).then((response) => {
      const snapshot = normalizeInitializeResponse(response);
      this.capabilities = snapshot;
      this.initialized = true;
      return snapshot;
    });
    this.initializing = run;
    const clear = (): void => {
      this.initializing = null;
    };
    run.then(clear, clear);
    return run;
  }

  getCapabilities(): AcpAgentCapabilitySnapshot | null {
    return this.capabilities;
  }

  getLastUsage(sessionId?: string): AcpUsageSnapshot | null {
    if (sessionId !== undefined) {
      return this.lastUsageBySession.get(sessionId) ?? null;
    }
    return this.lastUsage;
  }

  onUpdate(listener: AcpUpdateListener): () => void {
    this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  onExit(listener: AcpExitListener): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  onAgentNotification(listener: AcpAgentNotificationListener): () => void {
    this.agentNotificationListeners.add(listener);
    return () => {
      this.agentNotificationListeners.delete(listener);
    };
  }

  authenticate(methodId: string, options: AcpRequestOptions = {}): Promise<void> {
    if (typeof methodId !== 'string' || methodId.trim().length === 0) {
      return Promise.reject(
        new AcpHostError('invalid_state', 'authenticate requires a non-empty methodId')
      );
    }
    const request = { methodId } as acp.AuthenticateRequest;
    return this.requestAgent(
      'authenticate',
      (agent) => agent.request(acp.methods.agent.authenticate, request),
      { timeoutMs: options.timeoutMs }
    ).then(() => undefined);
  }

  authStatus(options: AcpRequestOptions = {}): Promise<AcpAuthStatus> {
    return this.requestAgent(
      'auth/status',
      (agent) => agent.request(acp.methods.agent.auth.status, {} as acp.AuthStatusRequest),
      { timeoutMs: options.timeoutMs }
    ).then((response) => ({ state: normalizeAuthState(response?.state) }));
  }

  logout(options: AcpRequestOptions = {}): Promise<void> {
    return this.requestAgent(
      'logout',
      (agent) => agent.request(acp.methods.agent.logout, {} as acp.LogoutRequest),
      { timeoutMs: options.timeoutMs }
    ).then(() => undefined);
  }

  private rememberCwd(sessionId: string, cwd: string): void {
    if (sessionId.length > 0) {
      this.knownCwds.set(sessionId, cwd);
    }
  }

  private resolveSessionCwd(sessionId: string, explicit?: string): string {
    if (explicit !== undefined && explicit !== '') {
      return path.resolve(this.options.workspaceRoot, explicit);
    }
    return this.knownCwds.get(sessionId) ?? this.options.workspaceRoot;
  }

  async newSession(params: AcpNewSessionParams = {}): Promise<AcpNewSessionResult> {
    const cwd =
      params.cwd === undefined || params.cwd === ''
        ? this.options.workspaceRoot
        : path.resolve(this.options.workspaceRoot, params.cwd);
    const request: acp.NewSessionRequest = {
      cwd,
      mcpServers: (params.mcpServers ?? []) as acp.McpServer[]
    };
    const raw = await this.requestAgent(
      'session/new',
      (agent) => agent.request(acp.methods.agent.session.new, request),
      { timeoutMs: params.timeoutMs }
    );
    this.rememberCwd(raw.sessionId, cwd);
    const rawRecord = raw as unknown as Record<string, unknown>;
    return {
      sessionId: raw.sessionId,
      models: normalizeSessionModels(rawRecord),
      configOptions: normalizeConfigOptions(rawRecord.configOptions),
      raw
    };
  }

  async setConfigOption(input: AcpSetConfigOptionParams): Promise<AcpSetConfigOptionResult> {
    const request = {
      sessionId: input.sessionId,
      configId: input.configId,
      value: input.value
    } as unknown as acp.SetSessionConfigOptionRequest;
    const raw = await this.requestAgent(
      'session/set_config_option',
      (agent) => agent.request(acp.methods.agent.session.setConfigOption, request),
      { timeoutMs: input.timeoutMs }
    );
    const rawRecord = raw as unknown as Record<string, unknown>;
    return {
      configOptions: normalizeConfigOptions(rawRecord.configOptions) ?? [],
      raw
    };
  }

  async prompt(input: AcpPromptInput): Promise<AcpPromptResult> {
    let promptBlocks: acp.ContentBlock[];
    if (typeof input.text === 'string') {
      promptBlocks = [{ type: 'text', text: input.text }];
    } else if (Array.isArray(input.prompt)) {
      promptBlocks = input.prompt;
    } else {
      throw new AcpHostError('invalid_state', 'prompt() requires text or a prompt ContentBlock[]');
    }
    const sessionId = input.sessionId;
    const request: acp.PromptRequest = { sessionId, prompt: promptBlocks };
    const raw = await this.requestAgent(
      'session/prompt',
      (agent) => agent.request(acp.methods.agent.session.prompt, request),
      {
        timeoutMs: input.timeoutMs,
        onTimeout: () => {
          void this.cancel(sessionId).catch(() => {
            // Best-effort cancellation after a prompt timeout.
          });
        }
      }
    );
    return { stopReason: raw.stopReason, raw };
  }

  async cancel(sessionId: string): Promise<void> {
    try {
      this.assertUsable('session/cancel', true);
      if (!this.agent) {
        throw new AcpHostError('invalid_state', 'Cannot session/cancel: ACP connection is gone');
      }
      await this.agent.notify(acp.methods.agent.session.cancel, { sessionId });
    } catch (error) {
      throw await this.classifyRequestFailure(error);
    }
  }

  async listSessions(params: AcpListSessionsParams = {}): Promise<AcpListSessionsResult> {
    const request: acp.ListSessionsRequest = {};
    if (params.cwd !== undefined) request.cwd = params.cwd;
    if (params.cursor !== undefined) request.cursor = params.cursor;
    const raw = await this.requestAgent(
      'session/list',
      (agent) => agent.request(acp.methods.agent.session.list, request),
      { timeoutMs: params.timeoutMs }
    );
    const sessions = raw.sessions.map((info): AcpSessionInfo => {
      this.rememberCwd(info.sessionId, info.cwd);
      return {
        sessionId: info.sessionId,
        cwd: info.cwd,
        title: info.title ?? null,
        updatedAt: info.updatedAt ?? null,
        additionalDirectories: info.additionalDirectories ?? [],
        raw: info
      };
    });
    const result: AcpListSessionsResult = { sessions, raw };
    if (raw.nextCursor !== undefined && raw.nextCursor !== null) {
      result.nextCursor = raw.nextCursor;
    }
    return result;
  }

  async loadSession(params: AcpLoadSessionParams): Promise<AcpLoadSessionResult> {
    const cwd = this.resolveSessionCwd(params.sessionId, params.cwd);
    const request: acp.LoadSessionRequest = {
      sessionId: params.sessionId,
      cwd,
      mcpServers: (params.mcpServers ?? []) as acp.McpServer[]
    };
    const raw = await this.requestAgent(
      'session/load',
      (agent) => agent.request(acp.methods.agent.session.load, request),
      { timeoutMs: params.timeoutMs }
    );
    this.rememberCwd(params.sessionId, cwd);
    const rawRecord = raw as unknown as Record<string, unknown>;
    return {
      configOptions: normalizeConfigOptions(rawRecord.configOptions),
      raw
    };
  }

  async resumeSession(params: AcpResumeSessionParams): Promise<AcpResumeSessionResult> {
    const cwd = this.resolveSessionCwd(params.sessionId, params.cwd);
    const request: acp.ResumeSessionRequest = {
      sessionId: params.sessionId,
      cwd,
      mcpServers: (params.mcpServers ?? []) as acp.McpServer[]
    };
    const raw = await this.requestAgent(
      'session/resume',
      (agent) => agent.request(acp.methods.agent.session.resume, request),
      { timeoutMs: params.timeoutMs }
    );
    this.rememberCwd(params.sessionId, cwd);
    const rawRecord = raw as unknown as Record<string, unknown>;
    return {
      configOptions: normalizeConfigOptions(rawRecord.configOptions),
      raw
    };
  }

  async closeSession(sessionId: string, options: AcpRequestOptions = {}): Promise<void> {
    try {
      await this.requestAgent(
        'session/close',
        (agent) => agent.request(acp.methods.agent.session.close, { sessionId }),
        { timeoutMs: options.timeoutMs }
      );
    } finally {
      this.knownCwds.delete(sessionId);
      await this.terminalManager.releaseSession(sessionId);
    }
  }

  private async terminateAgentProcess(): Promise<void> {
    const child = this.child;
    const pid = child.pid;
    if (pid === undefined) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Already gone.
      }
      if (!(await waitForChildExit(child, 1000))) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already gone.
        }
        await waitForChildExit(child, 1000);
      }
      return;
    }
    await killProcessTree(pid, child, { platform: process.platform });
  }

  private async performDispose(): Promise<void> {
    this.disposing = true;
    const disposedError = new AcpHostError('disposed', 'ACP host session has been disposed');
    if (this.exitReason === null) this.exitReason = disposedError;
    this.rejectAllPending(disposedError);
    try {
      this.connection?.close(disposedError);
    } catch {
      // Ignore connection close errors during teardown.
    }
    try {
      await this.terminalManager.releaseAll();
    } catch {
      // Best effort terminal cleanup.
    }
    try {
      this.child.stdin?.end();
    } catch {
      // Ignore stdin close errors during teardown.
    }
    if (!this.exited) {
      await this.terminateAgentProcess();
      if (!this.exited) {
        await Promise.race([this.exitHandled, delay(1000)]);
      }
    }
    try {
      this.child.stdout?.destroy();
      this.child.stderr?.destroy();
    } catch {
      // Ignore stream destroy errors during teardown.
    }
  }

  /** Kills the Agent process tree, releases terminals and rejects pending requests. Idempotent. */
  dispose(): Promise<void> {
    if (!this.disposePromise) {
      this.disposePromise = this.performDispose();
    }
    return this.disposePromise;
  }
}

/**
 * Spawns an ACP v1 Agent as a child process and connects a client session over
 * stdio. The Agent is not initialized until `session.initialize()` is called.
 */
export async function spawnAcpAgent(options: SpawnAcpAgentOptions): Promise<AcpHostSession> {
  return AcpHostSession.spawn(options);
}
