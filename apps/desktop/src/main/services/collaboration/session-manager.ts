import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  AppError,
  applySessionRewinds,
  applySessionRewindsWithEpoch,
  applyTaskTransition,
  canApplyTaskAction,
  deriveSessionTitle,
  isPlaceholderSessionTitle,
  type AgentCommand,
  type AgentCommandsOutput,
  type AgentDto,
  type AgentHealthStatus,
  type AgentModelOption,
  type AgentPermissionMode,
  type ExternalAgentEffort,
  type ExternalAgentRuntimeSettings,
  type PermissionDecision,
  type PermissionOption,
  type SessionAttachmentInput,
  type SessionAttachmentMeta,
  type SessionContinueOutput,
  type SessionDto,
  type SessionEventEnvelope,
  type SessionEventInput,
  type SessionResumeMode,
  type SessionStatus,
  type TaskAction,
  type TaskDto,
  type TaskTransitionOptions,
  type TokenCountsDto,
  type WorkspaceChangeScope
} from '@cotask/core';
import {
  AcpHostError,
  AcpTerminalManager,
  PathGuard,
  createSessionSync,
  isPathInside,
  type AcpAgentCapabilitySnapshot,
  type AcpClientHandlers,
  type AcpHostSession,
  type AcpDraftTokenUsageUpdate,
  type AcpNormalizedUpdate,
  type AcpPermissionDecision,
  type CreateTerminalRequest,
  type CreateTerminalResponse,
  type KillTerminalRequest,
  type ReadTextFileRequest,
  type ReadTextFileResponse,
  type ReleaseTerminalRequest,
  type RequestPermissionRequest,
  type TerminalOutputRequest,
  type TerminalOutputResponse,
  type WaitForTerminalExitRequest,
  type WaitForTerminalExitResponse,
  type WriteTextFileRequest
} from '@cotask/acp-host';
import {
  REPLAY_TIMEOUT_MS,
  ReplayCollector,
  type ReplayCollectorSummary,
  type ReplayConflict
} from '@cotask/session-import';
import type { SessionUsageRecorder } from '../usage/usage-service';
import { AcpEventMapper, normalizeAvailableCommands } from './acp-event-mapper';
import { buildPromptContentBlocks, promptCapabilitiesFromSnapshot } from './prompt-content';
import {
  parseDelegationDirectives,
  resolveLeadingAgentMention,
  type DelegationDirective
} from './agent-mentions';
import {
  buildEditResendContextPreamble,
  buildSharedSessionPrompt
} from './shared-context';
import { withExternalAgentAuthHint } from '../external-agents/qodercn-acp';
import { spawnProviderAcpAgent } from '../external-agents/workbuddy-refresh-guard';
import {
  externalAgentProviderEnv,
  findExternalAgentProviderByAgentId
} from '../external-agents/registry';
import {
  EXTERNAL_AGENT_SETTINGS_HINT,
  isExternalAgentId,
  type ExternalAgentPreflightResult
} from '../external-agents/preflight';
import { SessionTokenRegistry } from './mcp-rpc';
import {
  PermissionBroker,
  type PermissionPromptResult,
  type PermissionRisk
} from './permission-broker';
import { decideToolAction, type ToolActionKind, type ToolActionLocation } from './policy';
import type { ProactiveTaskEvent, ProactiveTaskPatch } from './proactive';

const MAX_EVENT_OUTPUT_CHARS = 64 * 1024;
const AGENT_COMMANDS_PROBE_TIMEOUT_MS = 1200;
const ATTRIBUTED_EVENT_TYPES = new Set([
  'message.delta',
  'message.completed',
  'thought.delta',
  'thought.completed',
  'tool_call.upsert',
  'plan.updated',
  'permission.requested',
  'permission.resolved',
  'session.commands_updated',
  'usage.updated',
  'turn.completed',
  'fs.read',
  'fs.write',
  'terminal.created',
  'terminal.output',
  'terminal.exited'
]);

function attachmentMetaList(attachments: readonly SessionAttachmentInput[]): SessionAttachmentMeta[] {
  return attachments.map((attachment) => ({
    kind: attachment.kind,
    name: attachment.name,
    mimeType: attachment.mimeType,
    size: attachment.size,
    ...(attachment.preview !== undefined ? { preview: attachment.preview } : {}),
    ...(attachment.textPreview !== undefined ? { textPreview: attachment.textPreview } : {})
  }));
}

function deriveTurnTitleSource(text: string, attachments: readonly SessionAttachmentInput[]): string {
  const trimmed = text.trim();
  if (trimmed.length > 0) return trimmed;
  const first = attachments[0];
  if (!first) return '';
  return attachments.length > 1
    ? `${first.name} 等 ${attachments.length} 个附件`
    : first.name;
}

function collectVisibleUserMessages(
  events: readonly SessionEventEnvelope[]
): Array<{ seq: number }> {
  const visible = applySessionRewindsWithEpoch(events);
  const messages = new Map<string, { seq: number; text: string; hasAttachments: boolean }>();
  for (const { event, epoch } of visible) {
    if (event.type !== 'message.delta' && event.type !== 'message.completed') continue;
    const payload =
      event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
        ? (event.payload as Record<string, unknown>)
        : null;
    if (!payload || payload['role'] !== 'user') continue;
    const messageId = typeof payload['messageId'] === 'string' ? payload['messageId'] : '';
    if (!messageId) continue;
    const key = `${epoch}:${messageId}`;
    let entry = messages.get(key);
    if (!entry) {
      entry = { seq: event.seq, text: '', hasAttachments: false };
      messages.set(key, entry);
    }
    if (event.type === 'message.delta' && typeof payload['delta'] === 'string') {
      entry.text += payload['delta'];
    }
    if (event.type === 'message.completed') {
      if (typeof payload['text'] === 'string') entry.text = payload['text'];
      if (Array.isArray(payload['attachments']) && payload['attachments'].length > 0) {
        entry.hasAttachments = true;
      }
    }
  }
  return [...messages.values()]
    .filter((entry) => entry.text.trim().length > 0 || entry.hasAttachments)
    .sort((left, right) => left.seq - right.seq)
    .map((entry) => ({ seq: entry.seq }));
}

export interface CreateCollabSessionInput {
  workspaceId: string;
  projectId: string | null;
  agentId: string;
  taskId: string;
  title: string;
  cwd: string | null;
  status: SessionStatus;
  permissionMode: AgentPermissionMode | null;
  modelModeJson?: Record<string, unknown> | null;
}

export interface SessionStatusPatch {
  status?: SessionStatus;
  title?: string;
  acpSessionId?: string | null;
  summary?: string | null;
  permissionMode?: AgentPermissionMode | null;
  modelModeJson?: Record<string, unknown> | null;
  projectId?: string | null;
  taskId?: string | null;
  cwd?: string | null;
  resumeMode?: SessionResumeMode | null;
  importStateJson?: Record<string, unknown> | null;
  sourceUpdatedAt?: string | null;
  lastImportedAt?: string | null;
  lastReplayAt?: string | null;
  archived?: boolean;
}

export interface SessionTaskPatch extends ProactiveTaskPatch {
  sessionId?: string | null;
}

export type SessionNoticeKind = 'permission' | 'waiting_user' | 'acceptance' | 'error';

export interface SessionNotice {
  kind: SessionNoticeKind;
  sessionId: string;
  taskId: string | null;
  title: string;
  detail?: string | null;
}

export interface SessionParticipantRecord {
  sessionId: string;
  agentId: string;
  acpSessionId: string | null;
  createdAt?: string;
  updatedAt?: string;
}

const MAX_DELEGATION_DEPTH = 3;
const MAX_DELEGATIONS_PER_TURN = 6;
const MAX_PARTICIPANT_ROUNDS = 3;
const DELEGATION_RESULT_MAX_CHARS = 2000;
const DELEGATION_EVENT_SUMMARY_MAX_CHARS = 4000;

interface DelegationBudget {
  used: number;
  max: number;
}

interface ParticipantTurnOptions {
  depth: number;
  ancestry: string[];
  attachments: readonly SessionAttachmentInput[];
  state: RootTurnState;
  isRoot: boolean;
  forceContext: boolean;
}

interface RootTurnState {
  live: LiveSession;
  originalText: string;
  budget: DelegationBudget;
}

interface PromptRoundResult {
  stopReason: string | null;
  finalText: string;
  durationMs: number;
  errorMessage?: string;
}

interface ParticipantTurnResult {
  stopReason: string | null;
  finalText: string;
  errorMessage?: string;
}

export interface SessionManagerStore {
  getAgent(agentId: string): AgentDto | null;
  listAgents(workspaceId: string): AgentDto[];
  updateAgentRuntime(
    agentId: string,
    patch: { health?: AgentHealthStatus; capabilitiesSnapshot?: Record<string, unknown> | null }
  ): AgentDto;
  getTask(taskId: string, workspaceId: string): TaskDto | null;
  updateTask(
    taskId: string,
    workspaceId: string,
    patch: SessionTaskPatch,
    event?: ProactiveTaskEvent
  ): TaskDto;
  createSession(input: CreateCollabSessionInput): SessionDto;
  getSession(sessionId: string): SessionDto | null;
  updateSession(sessionId: string, patch: SessionStatusPatch): SessionDto;
  listOpenSessions(workspaceId: string): SessionDto[];
  appendEvents(sessionId: string, inputs: readonly SessionEventInput[]): SessionEventEnvelope[];
  deleteSession?(sessionId: string): boolean;
  listSessionEvents?(sessionId: string): SessionEventEnvelope[];
  listSessionParticipants?(sessionId: string): SessionParticipantRecord[];
  saveSessionParticipant?(sessionId: string, agentId: string, acpSessionId: string | null): void;
}

export interface SessionReplayCapture {
  existing: SessionDto;
  agentId: string;
  acpSessionId: string;
  cwd: string;
  supportResume: boolean;
  outsideWorkspaceRoot: boolean;
  collected: ReturnType<ReplayCollector['events']>;
  summary: ReplayCollectorSummary;
  conflicts: ReplayConflict[];
  now: Date;
}

export interface SessionManagerOptions {
  store: SessionManagerStore;
  workspaceId: string;
  rpcUrl: string;
  bridgeCliPath: string;
  bridgeNodePath?: string;
  registry: SessionTokenRegistry;
  workspaceRootForAgent: (agentId: string) => string;
  usageRecorder?: SessionUsageRecorder;
  onReplayCaptured?: (input: SessionReplayCapture) => void;
  onSessionEvent?: (envelope: SessionEventEnvelope) => void;
  onWorkspaceChanged?: (scopes: WorkspaceChangeScope[]) => void;
  onNotice?: (notice: SessionNotice) => void;
  onLog?: (message: string) => void;
  permissionTimeoutMs?: number;
  cancelGraceMs?: number;
  replayTimeoutMs?: number;
  externalAgentPreflight?: (agent: AgentDto) => ExternalAgentPreflightResult;
  externalAgentRuntime?: (agentId: string) => ExternalAgentRuntimeSettings | null;
  now?: () => Date;
}

interface LiveSession {
  sessionId: string;
  workspaceId: string;
  projectId: string | null;
  agentId: string;
  taskId: string | null;
  workspaceRoot: string;
  acpSessionId: string | null;
  host: AcpHostSession | null;
  mapper: AcpEventMapper;
  unsubUpdate: () => void;
  unsubExit: () => void;
  rpcToken: string | null;
  busy: boolean;
  turnStartMs: number;
  turnId: string | null;
  turnFirstContentAt: number | null;
  turnToolCalls: Set<string>;
  turnPermissionCount: number;
  turnContextObserved: boolean;
  turnTokens: TokenCountsDto | null;
  turnTokenModel: string | null;
  turnTokenSeq: number;
  usageRecordedForTurn: boolean;
  crashed: boolean;
  closing: boolean;
  sessionApprovedRoots: string[];
  terminalManagers: Map<string, AcpTerminalManager>;
  terminalExited: Set<string>;
  pendingTitle: boolean;
  modelConfigId: string | null;
  thoughtLevelConfigId: string | null;
  agentName: string | null;
  delegates: Map<string, LiveSession>;
  promptActive: boolean;
  cancelRequested: boolean;
  turnOutputText: string;
}

function draftTokenCounts(usage: AcpDraftTokenUsageUpdate['usage']): TokenCountsDto | null {
  if (!usage) return null;
  const n = (value: number | null): number =>
    value !== null && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  const input = n(usage.inputTokens);
  const output = n(usage.outputTokens);
  const cacheRead = n(usage.cachedReadTokens);
  const cacheWrite = n(usage.cachedWriteTokens);
  const thought = n(usage.thoughtTokens);
  let total = n(usage.totalTokens);
  if (total === 0) total = input + output + cacheRead + cacheWrite + thought;
  if (total === 0) return null;
  return { input, output, cacheRead, cacheWrite, thought, total };
}

function statusForStopReason(stopReason: string | null): 'ok' | 'failed' | 'cancelled' {
  if (!stopReason) return 'ok';
  const normalized = stopReason.toLowerCase();
  if (normalized === 'cancelled' || normalized === 'cancel_forced') return 'cancelled';
  if (normalized === 'refusal' || normalized === 'error' || normalized === 'crashed') return 'failed';
  return 'ok';
}

function existingDirectory(raw: string): boolean {
  try {
    return statSync(raw).isDirectory();
  } catch {
    return false;
  }
}

const EXTERNAL_EFFORT_LABELS: Record<string, string[]> = {
  high: ['high', '高'],
  max: ['max', '最高'],
  low: ['low', '低'],
  none: ['none', '无']
};

function findSelectConfigOption(
  options: Array<Record<string, unknown>> | null,
  category: 'model' | 'thought_level'
): Record<string, unknown> | null {
  if (!options) return null;
  for (const option of options) {
    if (option.type !== 'select') continue;
    if (option.category === category) return option;
    if (option.category == null && option.id === category) return option;
  }
  return null;
}

function listSelectChoices(option: Record<string, unknown>): Array<{ value: string; name: string }> {
  const raw = Array.isArray(option.options) ? option.options : [];
  const choices: Array<{ value: string; name: string }> = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    if (Array.isArray(record.options)) {
      for (const nested of record.options) {
        if (typeof nested !== 'object' || nested === null) continue;
        const choice = nested as Record<string, unknown>;
        if (typeof choice.value === 'string') {
          choices.push({
            value: choice.value,
            name: typeof choice.name === 'string' ? choice.name : choice.value
          });
        }
      }
      continue;
    }
    if (typeof record.value === 'string') {
      choices.push({
        value: record.value,
        name: typeof record.name === 'string' ? record.name : record.value
      });
    }
  }
  return choices;
}

function matchSelectChoice(option: Record<string, unknown>, candidates: string[]): string | null {
  const wanted = candidates
    .map((candidate) => candidate.trim().toLowerCase())
    .filter((candidate) => candidate.length > 0);
  if (wanted.length === 0) return null;
  const choices = listSelectChoices(option);
  for (const choice of choices) {
    if (wanted.includes(choice.value.trim().toLowerCase())) return choice.value;
  }
  for (const choice of choices) {
    if (wanted.includes(choice.name.trim().toLowerCase())) return choice.value;
  }
  return null;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function persistableCapabilities(snapshot: AcpAgentCapabilitySnapshot): Record<string, unknown> {
  return {
    protocolVersion: snapshot.protocolVersion,
    agentInfo: snapshot.agentInfo,
    loadSession: snapshot.loadSession,
    promptCapabilities: snapshot.promptCapabilities,
    mcpCapabilities: snapshot.mcpCapabilities,
    sessionCapabilities: snapshot.sessionCapabilities,
    authMethods: snapshot.authMethods.map((method) => ({
      id: method.id,
      name: method.name,
      description: method.description,
      type: method.type
    }))
  };
}

function toolKindToAction(kind: string | null | undefined): ToolActionKind {
  if (kind === 'edit' || kind === 'delete' || kind === 'move') return 'write';
  if (kind === 'execute') return 'terminal';
  if (
    kind === 'read' ||
    kind === 'search' ||
    kind === 'think' ||
    kind === 'fetch' ||
    kind === 'switch_mode' ||
    kind === 'other'
  ) {
    return 'read';
  }
  return 'write';
}

function permissionRiskLabel(risk: PermissionRisk): string {
  switch (risk) {
    case 'read':
      return '读取';
    case 'write':
      return '写入';
    case 'terminal':
      return '执行终端命令';
    case 'outside':
      return '访问工作区外的路径';
  }
}

function firstLocationPath(locations: unknown): string | null {
  if (!Array.isArray(locations)) return null;
  for (const entry of locations) {
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
      const candidate = (entry as Record<string, unknown>)['path'];
      if (typeof candidate === 'string' && candidate.length > 0) return candidate;
    }
  }
  return null;
}

function resolveModelConfigId(configOptions: Array<Record<string, unknown>> | null): string | null {
  if (!configOptions) return null;
  for (const option of configOptions) {
    const id = typeof option['id'] === 'string' ? option['id'] : null;
    if (!id) continue;
    if (option['category'] === 'model' || id === 'model') return id;
  }
  return null;
}

function resolveThoughtLevelConfigId(
  configOptions: Array<Record<string, unknown>> | null
): string | null {
  const option = findSelectConfigOption(configOptions, 'thought_level');
  return option && typeof option['id'] === 'string' && option['id'].length > 0
    ? option['id']
    : null;
}

export function extractSessionModelOptions(
  result: {
    models?: { availableModels?: Array<{ modelId: string; name: string; description: string | null }>; currentModelId?: string | null } | null;
    configOptions?: Array<Record<string, unknown>> | null;
  }
): { models: AgentModelOption[]; currentModelId: string | null } {
  const fromModels = result.models?.availableModels ?? [];
  if (fromModels.length > 0) {
    return {
      models: fromModels.map((item) => ({
        modelId: item.modelId,
        name: item.name || item.modelId,
        description: item.description ?? null
      })),
      currentModelId: result.models?.currentModelId ?? null
    };
  }
  const configOptions = result.configOptions ?? [];
  const modelOption =
    configOptions.find((option) => option['category'] === 'model') ??
    configOptions.find((option) => option['id'] === 'model') ??
    null;
  if (!modelOption) return { models: [], currentModelId: null };
  const rawOptions = Array.isArray(modelOption['options']) ? modelOption['options'] : [];
  const models: AgentModelOption[] = [];
  for (const entry of rawOptions) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (Array.isArray(record['options'])) {
      for (const nested of record['options']) {
        if (typeof nested !== 'object' || nested === null || Array.isArray(nested)) continue;
        const item = nested as Record<string, unknown>;
        const value = typeof item['value'] === 'string' ? item['value'] : null;
        if (!value) continue;
        models.push({
          modelId: value,
          name: typeof item['name'] === 'string' && item['name'].length > 0 ? item['name'] : value,
          description: typeof item['description'] === 'string' ? item['description'] : null
        });
      }
      continue;
    }
    const value = typeof record['value'] === 'string' ? record['value'] : null;
    if (!value) continue;
    models.push({
      modelId: value,
      name: typeof record['name'] === 'string' && record['name'].length > 0 ? record['name'] : value,
      description: typeof record['description'] === 'string' ? record['description'] : null
    });
  }
  const current = modelOption['currentValue'];
  return { models, currentModelId: typeof current === 'string' ? current : null };
}

export interface CotaskMcpServerConfigInput {
  command: string;
  bridgeCliPath: string;
  bridgeNodePath?: string;
  rpcUrl: string;
  token: string;
  systemEnv?: NodeJS.ProcessEnv;
}

const MCP_SYSTEM_ENV_KEYS = new Set([
  'systemroot',
  'windir',
  'systemdrive',
  'comspec',
  'pathext',
  'path',
  'temp',
  'tmp',
  'tmpdir',
  'userprofile',
  'homedrive',
  'homepath',
  'appdata',
  'localappdata',
  'programdata',
  'home',
  'user',
  'username',
  'logname',
  'lang',
  'lc_all'
]);

function inheritedMcpSystemEnv(
  env: NodeJS.ProcessEnv
): Array<{ name: string; value: string }> {
  const entries: Array<{ name: string; value: string }> = [];
  for (const [name, value] of Object.entries(env)) {
    if (typeof value !== 'string' || value.length === 0) continue;
    if (!MCP_SYSTEM_ENV_KEYS.has(name.toLowerCase())) continue;
    entries.push({ name, value });
  }
  return entries;
}

export function buildCotaskMcpServerConfig(input: CotaskMcpServerConfigInput): {
  name: 'cotask';
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
} {
  const baseEnv = [
    { name: 'COTASK_RPC_URL', value: input.rpcUrl },
    { name: 'COTASK_SESSION_TOKEN', value: input.token },
    ...inheritedMcpSystemEnv(input.systemEnv ?? process.env)
  ];
  if (input.bridgeNodePath) {
    return {
      name: 'cotask',
      command: input.bridgeNodePath,
      args: [input.bridgeCliPath],
      env: baseEnv
    };
  }
  return {
    name: 'cotask',
    command: input.command,
    args: [input.bridgeCliPath],
    env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }, ...baseEnv]
  };
}

/**
 * Owns live ACP agent processes, their MCP RPC tokens, permission prompts,
 * client-side fs/terminal handlers and task/session state transitions.
 */
export class SessionManager {
  private readonly store: SessionManagerStore;
  private readonly workspaceId: string;
  private readonly rpcUrl: string;
  private readonly bridgeCliPath: string;
  private readonly bridgeNodePath: string | undefined;
  private readonly registry: SessionTokenRegistry;
  private readonly workspaceRootForAgent: (agentId: string) => string;
  private readonly onSessionEvent: ((envelope: SessionEventEnvelope) => void) | undefined;
  private readonly onWorkspaceChanged: ((scopes: WorkspaceChangeScope[]) => void) | undefined;
  private readonly onNotice: ((notice: SessionNotice) => void) | undefined;
  private readonly onLog: ((message: string) => void) | undefined;
  private readonly usageRecorder: SessionUsageRecorder | undefined;
  private readonly onReplayCaptured: ((input: SessionReplayCapture) => void) | undefined;
  private readonly externalAgentPreflight:
    | ((agent: AgentDto) => ExternalAgentPreflightResult)
    | undefined;
  private readonly externalAgentRuntime:
    | ((agentId: string) => ExternalAgentRuntimeSettings | null)
    | undefined;
  private readonly now: () => Date;
  private readonly cancelGraceMs: number;
  private readonly replayTimeoutMs: number;
  private readonly live = new Map<string, LiveSession>();
  private readonly startingTasks = new Set<string>();
  private readonly recovering = new Set<string>();
  private readonly rewriting = new Set<string>();
  private readonly broker: PermissionBroker;
  private shutDown = false;

  constructor(options: SessionManagerOptions) {
    this.store = options.store;
    this.workspaceId = options.workspaceId;
    this.rpcUrl = options.rpcUrl;
    this.bridgeCliPath = options.bridgeCliPath;
    this.bridgeNodePath = options.bridgeNodePath;
    this.registry = options.registry;
    this.workspaceRootForAgent = options.workspaceRootForAgent;
    this.onSessionEvent = options.onSessionEvent;
    this.onWorkspaceChanged = options.onWorkspaceChanged;
    this.onNotice = options.onNotice;
    this.onLog = options.onLog;
    this.usageRecorder = options.usageRecorder;
    this.onReplayCaptured = options.onReplayCaptured;
    this.externalAgentPreflight = options.externalAgentPreflight;
    this.externalAgentRuntime = options.externalAgentRuntime;
    this.now = options.now ?? ((): Date => new Date());
    this.cancelGraceMs = options.cancelGraceMs ?? 2000;
    this.replayTimeoutMs =
      options.replayTimeoutMs !== undefined && options.replayTimeoutMs > 0
        ? options.replayTimeoutMs
        : REPLAY_TIMEOUT_MS;
    this.broker = new PermissionBroker({
      emit: (input, sessionId) => this.handleBrokerEmit(sessionId, input),
      ...(options.permissionTimeoutMs !== undefined
        ? { timeoutMs: options.permissionTimeoutMs }
        : {})
    });
  }

  hasLiveSession(sessionId: string): boolean {
    const live = this.live.get(sessionId);
    return Boolean(live && !live.crashed);
  }

  isSessionRecovering(sessionId: string): boolean {
    return this.recovering.has(sessionId);
  }

  releaseLiveSession(sessionId: string): boolean {
    const live = this.live.get(sessionId);
    if (!live) return false;
    this.live.delete(sessionId);
    live.closing = true;
    live.crashed = true;
    live.busy = false;
    live.promptActive = false;
    this.disposeDelegates(live);
    live.unsubUpdate();
    live.unsubExit();
    this.broker.clearSession(sessionId);
    if (live.rpcToken) {
      this.registry.unregister(live.rpcToken);
      live.rpcToken = null;
    }
    for (const manager of live.terminalManagers.values()) {
      void manager.releaseSession(live.acpSessionId ?? '').catch(() => undefined);
    }
    live.terminalManagers.clear();
    live.terminalExited.clear();
    const host = live.host;
    live.host = null;
    if (host) {
      void host.dispose().catch(() => undefined);
    }
    return true;
  }

  hasRunningAgents(): boolean {
    if (this.startingTasks.size > 0 || this.recovering.size > 0) return true;
    for (const live of this.live.values()) {
      if (!live.crashed && !live.closing) return true;
    }
    return false;
  }

  private emitNotice(kind: SessionNoticeKind, live: LiveSession, detail?: string | null): void {
    if (!this.onNotice) return;
    try {
      const session = this.store.getSession(live.sessionId);
      this.onNotice({
        kind,
        sessionId: live.sessionId,
        taskId: live.taskId,
        title: session?.title ?? '智能体会话',
        ...(detail ? { detail } : {})
      });
    } catch (error) {
      this.onLog?.(`session notice failed: ${describeError(error)}`);
    }
  }

  async startSession(input: {
    taskId: string;
    agentId?: string;
    prompt?: string;
    attachments?: readonly SessionAttachmentInput[];
    cwd?: string | null;
    permissionMode?: AgentPermissionMode;
    model?: string;
    effort?: ExternalAgentEffort;
  }): Promise<SessionDto> {
    const task = this.store.getTask(input.taskId, this.workspaceId);
    if (!task) {
      throw new AppError('NOT_FOUND', '任务不存在');
    }
    if (task.status !== 'todo') {
      throw new AppError('CONFLICT', '只有未执行的任务可以启动会话');
    }
    if (this.startingTasks.has(task.id)) {
      throw new AppError('CONFLICT', '任务正在启动会话');
    }
    this.startingTasks.add(task.id);
    try {
      return await this.doStartSession(
        task,
        input.agentId,
        input.prompt,
        input.cwd,
        input.permissionMode,
        input.model,
        input.attachments,
        input.effort
      );
    } finally {
      this.startingTasks.delete(task.id);
    }
  }

  private async doStartSession(
    task: TaskDto,
    agentIdInput: string | undefined,
    prompt: string | undefined,
    cwdInput?: string | null,
    permissionModeInput?: AgentPermissionMode,
    modelInput?: string,
    attachmentsInput?: readonly SessionAttachmentInput[],
    effortInput?: ExternalAgentEffort
  ): Promise<SessionDto> {
    const attachments = attachmentsInput ?? [];
    const agent = this.resolveAgent(agentIdInput, task);
    const defaultWorkspaceRoot = path.resolve(this.workspaceRootForAgent(agent.id));
    let workspaceRoot = defaultWorkspaceRoot;
    let persistedCwd: string | null = defaultWorkspaceRoot;
    if (cwdInput === null) {
      persistedCwd = null;
      mkdirSync(workspaceRoot, { recursive: true });
    } else if (cwdInput !== undefined) {
      if (!path.isAbsolute(cwdInput)) {
        throw new AppError('VALIDATION_FAILED', '工作区目录必须是绝对路径', { details: { field: 'cwd' } });
      }
      const resolvedCwd = path.resolve(cwdInput);
      if (!existsSync(resolvedCwd) || !statSync(resolvedCwd).isDirectory()) {
        throw new AppError('VALIDATION_FAILED', '工作区目录不存在或不是目录', { details: { field: 'cwd' } });
      }
      workspaceRoot = resolvedCwd;
      persistedCwd = resolvedCwd;
    } else {
      mkdirSync(workspaceRoot, { recursive: true });
    }
    const promptText = prompt?.trim() ?? '';
    const turnTitleSource = deriveTurnTitleSource(promptText, attachments);
    const sessionTitle =
      isPlaceholderSessionTitle(task.title) && turnTitleSource.length > 0
        ? deriveSessionTitle(turnTitleSource)
        : task.title;
    const session = this.store.createSession({
      workspaceId: this.workspaceId,
      projectId: task.projectId,
      agentId: agent.id,
      taskId: task.id,
      title: sessionTitle,
      cwd: persistedCwd,
      status: 'starting',
      permissionMode: permissionModeInput ?? agent.permission.mode,
      modelModeJson:
        modelInput || effortInput
          ? {
              ...(modelInput ? { model: modelInput } : {}),
              ...(effortInput ? { effort: effortInput } : {})
            }
          : null
    });
    try {
      this.store.updateTask(task.id, this.workspaceId, { sessionId: session.id });
    } catch (error) {
      this.onLog?.(`link task session failed: ${describeError(error)}`);
    }
    this.transitionTask(task.id, 'start', { reason: '启动智能体会话' });

    const live = this.createLiveSession({
      sessionId: session.id,
      workspaceId: this.workspaceId,
      projectId: task.projectId,
      agentId: agent.id,
      taskId: task.id,
      workspaceRoot,
      acpSessionId: null
    });
    live.pendingTitle = turnTitleSource.length === 0 && isPlaceholderSessionTitle(task.title);

    try {
      const host = await this.spawnHostFor(live, agent);
      live.host = host;
      this.attachHost(live, host);
      const snapshot = await host.initialize(this.startupOptionsFor(agent.id));
      this.store.updateAgentRuntime(agent.id, {
        health: 'connected',
        capabilitiesSnapshot: persistableCapabilities(snapshot)
      });
      const mcpServers = this.buildMcpServers(live);
      const created = await host.newSession({
        cwd: workspaceRoot,
        mcpServers,
        ...this.startupOptionsFor(agent.id)
      });
      await this.applyExternalRuntimeSettings(
        host,
        agent.id,
        created.sessionId,
        created.configOptions
      );
      live.acpSessionId = created.sessionId;
      live.modelConfigId = resolveModelConfigId(created.configOptions);
      live.thoughtLevelConfigId = resolveThoughtLevelConfigId(created.configOptions);
      if (modelInput) {
        await host.setConfigOption({
          sessionId: created.sessionId,
          configId: live.modelConfigId ?? 'model',
          value: modelInput
        });
      }
      if (effortInput) {
        await this.applySessionEffortOption(
          host,
          live,
          created.sessionId,
          agent.id,
          effortInput,
          'start'
        );
      }
      this.live.set(session.id, live);
      this.setSession(live, { status: 'idle', acpSessionId: created.sessionId, summary: null });
      this.broadcast(['tasks', 'sessions', 'agents']);
      if (promptText.length > 0 || attachments.length > 0) {
        return this.beginTurn(live, prompt ?? '', attachments) ?? this.requireSession(session.id);
      }
      return this.requireSession(session.id);
    } catch (error) {
      const message = `启动智能体会话失败：${this.withAgentAuthHint(agent.id, describeError(error))}`;
      const crashed = live.crashed;
      this.cleanupLive(live);
      if (!crashed) {
        this.setSession(live, { status: 'error', summary: message });
        this.appendEvents(live, [
          { origin: 'acp_live', type: 'session.closed', payload: { reason: 'start_failed' } }
        ]);
        this.transitionTask(task.id, 'block', { blockReason: 'question', reason: message });
        this.emitNotice('error', live, message);
      }
      try {
        this.store.updateAgentRuntime(agent.id, { health: 'error' });
      } catch {
        // Agent row may be missing if the database is read-only.
      }
      this.broadcast(['tasks', 'sessions', 'agents']);
      throw new AppError('INTERNAL', message, { cause: error });
    }
  }

  async sendMessage(
    sessionId: string,
    text: string,
    attachmentsInput?: readonly SessionAttachmentInput[]
  ): Promise<SessionDto> {
    const existing = this.requireSession(sessionId);
    const attachments = attachmentsInput ?? [];
    if (text.trim().length === 0 && attachments.length === 0) {
      throw new AppError('VALIDATION_FAILED', '消息不能为空');
    }
    if (this.shutDown) {
      throw new AppError('NOT_FOUND', '会话不存在或尚未启动');
    }
    if (existing.status === 'starting' || (existing.taskId && this.startingTasks.has(existing.taskId))) {
      throw new AppError('CONFLICT', '会话正在启动中，请稍候');
    }
    if (this.recovering.has(sessionId) || this.rewriting.has(sessionId)) {
      throw new AppError('CONFLICT', '会话正在恢复中，请稍候');
    }
    const currentLive = this.live.get(sessionId);
    if (currentLive?.busy) {
      throw new AppError('CONFLICT', '当前会话正在执行中');
    }
    const connected =
      currentLive !== undefined &&
      !currentLive.crashed &&
      !currentLive.closing &&
      currentLive.host !== null &&
      currentLive.acpSessionId !== null &&
      existing.status !== 'error';
    const live = connected
      ? currentLive
      : await this.reconnectSessionForSend(existing, currentLive);
    if (!live) {
      throw new AppError('CONFLICT', '会话尚未就绪');
    }
    return this.beginTurn(live, text, attachments) ?? this.requireSession(sessionId);
  }

  async editResendMessage(
    sessionId: string,
    input: {
      userMessageOrdinal: number;
      text: string;
      attachments?: readonly SessionAttachmentInput[];
    }
  ): Promise<SessionDto> {
    const existing = this.requireSession(sessionId);
    const attachments = input.attachments ?? [];
    if (input.text.trim().length === 0 && attachments.length === 0) {
      throw new AppError('VALIDATION_FAILED', '消息不能为空');
    }
    if (existing.origin !== 'local') {
      throw new AppError('CONFLICT', '导入会话暂不支持在当前会话内编辑重新发送');
    }
    if (this.shutDown) {
      throw new AppError('NOT_FOUND', '会话不存在或尚未启动');
    }
    if (
      existing.status === 'starting' ||
      (existing.taskId && this.startingTasks.has(existing.taskId))
    ) {
      throw new AppError('CONFLICT', '会话正在启动中，请稍候');
    }
    if (this.recovering.has(sessionId) || this.rewriting.has(sessionId)) {
      throw new AppError('CONFLICT', '会话正在处理中，请稍候');
    }
    const currentLive = this.live.get(sessionId);
    if (currentLive?.busy) {
      throw new AppError('CONFLICT', '当前会话正在执行中');
    }
    const ordinal = input.userMessageOrdinal;
    if (!Number.isInteger(ordinal) || ordinal < 0) {
      throw new AppError('VALIDATION_FAILED', '用户消息序号无效');
    }
    if (ordinal === 0) {
      throw new AppError('CONFLICT', '首条用户消息不可重新编辑');
    }
    const sessionEvents = this.store.listSessionEvents?.(sessionId) ?? [];
    const userMessages = collectVisibleUserMessages(sessionEvents);
    const target = userMessages[ordinal];
    if (!target) {
      throw new AppError('NOT_FOUND', '未找到要重新编辑的用户消息');
    }
    const visibleEvents = applySessionRewinds(sessionEvents);
    const prefixEvents = visibleEvents.filter((event) => event.seq < target.seq);
    const contextPreamble = buildEditResendContextPreamble({
      sessionTitle: existing.title,
      events: prefixEvents,
      requestText: input.text
    });
    this.rewriting.add(sessionId);
    try {
      await this.doRecoverSession(existing, currentLive, { fresh: true });
      const live = this.live.get(sessionId);
      if (!live || live.crashed || live.closing || !live.host || !live.acpSessionId) {
        throw new AppError('CONFLICT', '会话尚未就绪');
      }
      if (live.busy) {
        throw new AppError('CONFLICT', '当前会话正在执行中');
      }
      this.appendEvents(live, [
        {
          origin: 'acp_live',
          type: 'session.rewound',
          payload: { fromSeq: target.seq }
        }
      ]);
      return (
        this.beginTurn(live, input.text, attachments, { contextPreamble }) ??
        this.requireSession(sessionId)
      );
    } finally {
      this.rewriting.delete(sessionId);
    }
  }

  private async reconnectSessionForSend(
    existing: SessionDto,
    currentLive: LiveSession | undefined
  ): Promise<LiveSession> {
    if (existing.origin === 'acp_imported') {
      const result = await this.continueSession(existing.id);
      if (result.requiresAuthorization) {
        throw new AppError(
          'CONFLICT',
          '会话工作目录位于已配置工作区根之外，请先点击“继续会话”并完成授权后再发送消息',
          { details: { hint: 'continue', requiresAuthorization: true, cwd: result.cwd } }
        );
      }
    } else {
      if (this.recovering.has(existing.id)) {
        throw new AppError('CONFLICT', '会话正在恢复中，请稍候');
      }
      this.recovering.add(existing.id);
      try {
        await this.doRecoverSession(existing, currentLive);
      } finally {
        this.recovering.delete(existing.id);
      }
    }
    const live = this.live.get(existing.id);
    if (!live || live.crashed || live.closing || !live.host || !live.acpSessionId) {
      throw new AppError('CONFLICT', '会话尚未就绪');
    }
    return live;
  }

  async cancelSession(sessionId: string): Promise<SessionDto> {
    const live = this.requireLive(sessionId);
    if (!live.crashed && live.busy) {
      live.cancelRequested = true;
      this.broker.cancelSession(sessionId);
      const targets: LiveSession[] = [live, ...live.delegates.values()];
      for (const ctx of targets) {
        if (ctx.crashed || ctx.closing || !ctx.promptActive || !ctx.acpSessionId || !ctx.host) {
          continue;
        }
        try {
          await ctx.host.cancel(ctx.acpSessionId);
        } catch (error) {
          this.onLog?.(`session cancel failed: ${describeError(error)}`);
        }
      }
      if (!(await this.waitForTurnSettle(live))) {
        this.forceTerminate(live, 'cancel_forced', '智能体未响应取消，已强制终止进程，请恢复会话');
      }
    }
    return this.requireSession(sessionId);
  }

  respondPermission(
    sessionId: string,
    requestId: string,
    decision: PermissionDecision
  ): SessionDto {
    const live = this.requireLive(sessionId);
    if (live.crashed) {
      throw new AppError('CONFLICT', '会话已断开，请先恢复会话');
    }
    const accepted = this.broker.respond(sessionId, requestId, decision);
    if (!accepted) {
      throw new AppError('NOT_FOUND', '权限请求不存在或已处理');
    }
    return this.requireSession(sessionId);
  }

  async recoverSession(sessionId: string): Promise<SessionDto> {
    const existing = this.requireSession(sessionId);
    if (existing.origin === 'acp_imported') {
      throw new AppError('CONFLICT', '导入会话请使用“继续会话”', { details: { hint: 'continue' } });
    }
    const currentLive = this.live.get(sessionId);
    if (
      currentLive &&
      !currentLive.crashed &&
      !currentLive.closing &&
      currentLive.host &&
      existing.status !== 'error'
    ) {
      return existing;
    }
    if (this.recovering.has(sessionId) || this.rewriting.has(sessionId)) {
      throw new AppError('CONFLICT', '会话正在恢复中，请稍候');
    }
    this.recovering.add(sessionId);
    try {
      return await this.doRecoverSession(existing, currentLive);
    } finally {
      this.recovering.delete(sessionId);
    }
  }

  private async doRecoverSession(
    existing: SessionDto,
    currentLive: LiveSession | undefined,
    options: { fresh?: boolean } = {}
  ): Promise<SessionDto> {
    if (!existing.agentId) {
      throw new AppError('CONFLICT', '会话缺少关联智能体，无法恢复');
    }
    const agent = this.store.getAgent(existing.agentId);
    if (!agent || agent.workspaceId !== existing.workspaceId) {
      throw new AppError('NOT_FOUND', '智能体不存在');
    }
    this.assertAgentRunnable(agent);
    if (currentLive) {
      this.cleanupLive(currentLive);
    }
    const workspaceRoot = existing.cwd ?? path.resolve(this.workspaceRootForAgent(agent.id));
    mkdirSync(workspaceRoot, { recursive: true });
    const live = this.createLiveSession({
      sessionId: existing.id,
      workspaceId: existing.workspaceId,
      projectId: existing.projectId,
      agentId: agent.id,
      taskId: existing.taskId,
      workspaceRoot,
      acpSessionId: existing.acpSessionId
    });

    try {
      const host = await this.spawnHostFor(live, agent);
      live.host = host;
      this.attachHost(live, host);
      const snapshot = await host.initialize(this.startupOptionsFor(agent.id));
      this.store.updateAgentRuntime(agent.id, {
        health: 'connected',
        capabilitiesSnapshot: persistableCapabilities(snapshot)
      });
      const mcpServers = this.buildMcpServers(live);
      let acpSessionId: string | null = existing.acpSessionId;
      let resumed = false;
      let configOptions: Array<Record<string, unknown>> | null = null;
      if (!options.fresh && acpSessionId && snapshot.sessionCapabilities.resume) {
        try {
          const resumeResult = await host.resumeSession({
            sessionId: acpSessionId,
            cwd: workspaceRoot,
            mcpServers,
            ...this.startupOptionsFor(agent.id)
          });
          configOptions = resumeResult.configOptions;
          resumed = true;
        } catch (error) {
          this.onLog?.(`session/resume failed, creating a new ACP session: ${describeError(error)}`);
          acpSessionId = null;
        }
      } else {
        acpSessionId = null;
      }
      if (!resumed) {
        const created = await host.newSession({
          cwd: workspaceRoot,
          mcpServers,
          ...this.startupOptionsFor(agent.id)
        });
        acpSessionId = created.sessionId;
        configOptions = created.configOptions;
      }
      live.modelConfigId = resolveModelConfigId(configOptions);
      live.thoughtLevelConfigId = resolveThoughtLevelConfigId(configOptions);
      if (acpSessionId) {
        await this.applyExternalRuntimeSettings(host, agent.id, acpSessionId, configOptions);
      }
      if (existing.model && acpSessionId) {
        try {
          await host.setConfigOption({
            sessionId: acpSessionId,
            configId: live.modelConfigId ?? 'model',
            value: existing.model
          });
        } catch (error) {
          this.onLog?.(`apply session model failed after recover: ${describeError(error)}`);
        }
      }
      if (existing.effort && acpSessionId) {
        await this.applySessionEffortOption(host, live, acpSessionId, agent.id, existing.effort, 'recover');
      }
      live.acpSessionId = acpSessionId;
      this.live.set(existing.id, live);
      this.setSession(live, { status: 'idle', acpSessionId, summary: null });
      this.appendEvents(live, [{ origin: 'acp_live', type: 'session.resumed', payload: {} }]);
      const task = live.taskId ? this.store.getTask(live.taskId, live.workspaceId) : null;
      if (task) {
        if (task.status === 'waiting_user') {
          this.transitionTask(task.id, 'unblock');
        } else if (task.status === 'todo') {
          this.transitionTask(task.id, 'start', { reason: '恢复会话' });
        }
      }
      this.broadcast(['tasks', 'sessions', 'agents']);
      return this.requireSession(existing.id);
    } catch (error) {
      const message = `恢复会话失败：${this.withAgentAuthHint(agent.id, describeError(error))}`;
      this.cleanupLive(live);
      this.setSession(live, { status: 'error', summary: message });
      this.emitNotice('error', live, message);
      try {
        this.store.updateAgentRuntime(agent.id, { health: 'error' });
      } catch {
        // Agent row may be missing if the database is read-only.
      }
      this.broadcast(['tasks', 'sessions', 'agents']);
      throw new AppError('INTERNAL', message, { cause: error });
    }
  }

  async continueSession(sessionId: string, authorizeCwd = false): Promise<SessionContinueOutput> {
    const existing = this.requireSession(sessionId);
    const currentLive = this.live.get(sessionId);
    if (
      currentLive &&
      !currentLive.crashed &&
      !currentLive.closing &&
      currentLive.host &&
      currentLive.acpSessionId &&
      existing.status !== 'error'
    ) {
      return {
        session: existing,
        ready: true,
        requiresAuthorization: false,
        cwd: existing.cwd,
        method: null,
        historyReplayed: false
      };
    }
    if (existing.origin === 'local') {
      if (existing.status === 'error' && !currentLive) {
        throw new AppError('CONFLICT', '本地会话已断开，请使用“恢复会话”', {
          details: { hint: 'recover' }
        });
      }
      throw new AppError('CONFLICT', '会话尚未运行，无法继续');
    }
    if (!existing.agentId || !existing.acpSessionId) {
      throw new AppError('CONFLICT', '会话缺少关联智能体或厂商会话标识，无法继续');
    }
    if (this.recovering.has(sessionId) || this.rewriting.has(sessionId)) {
      throw new AppError('CONFLICT', '会话正在恢复中，请稍候');
    }
    const agent = this.store.getAgent(existing.agentId);
    if (!agent || agent.workspaceId !== existing.workspaceId) {
      throw new AppError('NOT_FOUND', '智能体不存在');
    }
    this.assertAgentRunnable(agent);
    const configuredRoot = path.resolve(this.workspaceRootForAgent(agent.id));
    mkdirSync(configuredRoot, { recursive: true });
    const cwd =
      existing.cwd && existing.cwd.trim().length > 0
        ? path.resolve(existing.cwd)
        : configuredRoot;
    if (!existingDirectory(cwd)) {
      throw new AppError('VALIDATION_FAILED', '会话工作目录不存在，无法继续会话', {
        details: { field: 'cwd' }
      });
    }
    const outsideWorkspaceRoot = this.isOutsideAllowedRoots(agent, configuredRoot, cwd);
    if (outsideWorkspaceRoot && !authorizeCwd) {
      return {
        session: existing,
        ready: false,
        requiresAuthorization: true,
        cwd,
        method: null,
        historyReplayed: false
      };
    }
    this.recovering.add(sessionId);
    try {
      return await this.doContinueImported(existing, agent, currentLive, cwd, outsideWorkspaceRoot);
    } finally {
      this.recovering.delete(sessionId);
    }
  }

  private async doContinueImported(
    existing: SessionDto,
    agent: AgentDto,
    currentLive: LiveSession | undefined,
    cwd: string,
    outsideWorkspaceRoot: boolean
  ): Promise<SessionContinueOutput> {
    if (currentLive) this.cleanupLive(currentLive);
    const acpSessionId = existing.acpSessionId as string;
    const live = this.createLiveSession({
      sessionId: existing.id,
      workspaceId: existing.workspaceId,
      projectId: existing.projectId,
      agentId: agent.id,
      taskId: existing.taskId,
      workspaceRoot: cwd,
      acpSessionId
    });
    let host: AcpHostSession;
    try {
      host = await this.spawnHostFor(live, agent);
      live.host = host;
      const snapshot = await host.initialize(this.startupOptionsFor(agent.id));
      this.store.updateAgentRuntime(agent.id, {
        health: 'connected',
        capabilitiesSnapshot: persistableCapabilities(snapshot)
      });
      const mcpServers = this.buildMcpServers(live);
      const supportResume = snapshot.sessionCapabilities.resume === true;
      const supportLoad = snapshot.loadSession === true;
      if (!supportResume && !supportLoad) {
        throw new AppError('CONFLICT', '该智能体不支持 load/resume，无法继续会话，请使用上下文包新建会话', {
          details: {
            hint: '该智能体不支持 load/resume，无法继续会话，请使用上下文包新建会话'
          }
        });
      }
      let method: SessionResumeMode = 'resume';
      let historyReplayed = false;
      let resumed = false;
      let configOptions: Array<Record<string, unknown>> | null = null;
      if (supportResume) {
        try {
          const resumeTimeoutMs =
            this.startupOptionsFor(agent.id).timeoutMs ?? this.replayTimeoutMs;
          const resumeResult = await this.withTimeout(
            host.resumeSession({
              sessionId: acpSessionId,
              cwd,
              mcpServers,
              timeoutMs: resumeTimeoutMs
            }),
            resumeTimeoutMs,
            '继续会话超时'
          );
          configOptions = resumeResult.configOptions;
          resumed = true;
          method = 'resume';
        } catch (error) {
          if (!supportLoad) throw error;
          this.onLog?.(`session/resume 失败，回退到 session/load：${describeError(error)}`);
        }
      }
      if (!resumed) {
        method = 'load';
        historyReplayed = true;
        configOptions = await this.captureContinueReplay(
          host,
          existing,
          agent,
          acpSessionId,
          cwd,
          mcpServers,
          false,
          outsideWorkspaceRoot
        );
      }
      const current = this.store.getSession(existing.id);
      if (!current || current.workspaceId !== this.workspaceId) {
        throw new AppError('CONFLICT', '会话已被移除，无法继续');
      }
      await this.applyExternalRuntimeSettings(host, agent.id, acpSessionId, configOptions);
      live.modelConfigId = resolveModelConfigId(configOptions);
      live.thoughtLevelConfigId = resolveThoughtLevelConfigId(configOptions);
      if (existing.model) {
        try {
          await host.setConfigOption({
            sessionId: acpSessionId,
            configId: live.modelConfigId ?? 'model',
            value: existing.model
          });
        } catch (error) {
          this.onLog?.(`apply session model failed after continue: ${describeError(error)}`);
        }
      }
      if (existing.effort) {
        await this.applySessionEffortOption(host, live, acpSessionId, agent.id, existing.effort, 'continue');
      }
      this.attachHost(live, host);
      this.live.set(existing.id, live);
      this.setSession(live, {
        status: 'idle',
        acpSessionId,
        summary: null,
        resumeMode: method
      });
      this.appendEvents(live, [{ origin: 'acp_live', type: 'session.resumed', payload: {} }]);
      this.broadcast(['sessions', 'agents']);
      return {
        session: this.requireSession(existing.id),
        ready: true,
        requiresAuthorization: false,
        cwd,
        method,
        historyReplayed
      };
    } catch (error) {
      this.cleanupLive(live);
      if (
        error instanceof AppError &&
        (error.code === 'CONFLICT' ||
          error.code === 'VALIDATION_FAILED' ||
          error.code === 'NOT_FOUND')
      ) {
        this.broadcast(['agents']);
        throw error;
      }
      const message = `继续会话失败：${this.withAgentAuthHint(agent.id, describeError(error))}`;
      this.emitNotice('error', live, message);
      try {
        this.store.updateAgentRuntime(agent.id, { health: 'error' });
      } catch {
        // Best effort only.
      }
      this.broadcast(['sessions', 'agents']);
      throw new AppError('INTERNAL', message, { cause: error });
    }
  }

  private async captureContinueReplay(
    host: AcpHostSession,
    existing: SessionDto,
    agent: AgentDto,
    acpSessionId: string,
    cwd: string,
    mcpServers: unknown[],
    supportResume: boolean,
    outsideWorkspaceRoot: boolean
  ): Promise<Array<Record<string, unknown>> | null> {
    const collector = new ReplayCollector({ sessionId: acpSessionId });
    let collectError: unknown = null;
    const unsub = host.onUpdate((normalized: AcpNormalizedUpdate) => {
      if (normalized.sessionId !== acpSessionId) return;
      try {
        collector.push({ sessionId: normalized.sessionId, update: normalized.raw });
      } catch (error) {
        collectError ??= error;
      }
    });
    const sync = createSessionSync(host);
    const replayTimeoutMs = this.startupOptionsFor(agent.id).timeoutMs ?? this.replayTimeoutMs;
    let configOptions: Array<Record<string, unknown>> | null;
    try {
      const loaded = await this.withTimeout(
        sync.loadSession({
          sessionId: acpSessionId,
          cwd,
          mcpServers: mcpServers as never[],
          timeoutMs: replayTimeoutMs
        }),
        replayTimeoutMs,
        '会话历史回放超时'
      );
      configOptions = loaded.configOptions;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    } finally {
      unsub();
    }
    if (collectError !== null) throw collectError;
    const summary = collector.summary();
    if (this.onReplayCaptured) {
      this.onReplayCaptured({
        existing,
        agentId: agent.id,
        acpSessionId,
        cwd,
        supportResume,
        outsideWorkspaceRoot,
        collected: collector.events(),
        summary,
        conflicts: collector.getConflicts(),
        now: this.now()
      });
    } else {
      this.onLog?.('未配置会话回放提交回调，继续会话的回放内容不会写入本地副本');
    }
    return configOptions;
  }

  private observeTurnUpdate(live: LiveSession, update: AcpNormalizedUpdate): void {
    if (!live.promptActive) return;
    if (update.kind === 'agent_message_chunk' && typeof update.text === 'string' && update.text.length > 0) {
      live.turnOutputText += update.text;
    }
    if (
      update.kind === 'agent_message_chunk' ||
      update.kind === 'agent_thought_chunk' ||
      update.kind === 'tool_call' ||
      update.kind === 'tool_call_update' ||
      update.kind === 'plan'
    ) {
      if (live.turnFirstContentAt === null) {
        live.turnFirstContentAt = this.now().getTime();
      }
      if ((update.kind === 'tool_call' || update.kind === 'tool_call_update') && update.toolCallId) {
        live.turnToolCalls.add(update.toolCallId);
      }
      return;
    }
    if (update.kind === 'usage_update') {
      live.turnContextObserved = true;
      this.usageRecorder?.recordSnapshot({
        sessionId: live.sessionId,
        agentId: live.agentId,
        projectId: live.projectId,
        taskId: live.taskId,
        used: update.used,
        size: update.size,
        costAmount: update.cost?.amount ?? null,
        costCurrency: update.cost?.currency ?? null,
        model: live.turnTokenModel
      });
      return;
    }
    if (update.kind === 'draft_token_usage') {
      if (!this.usageRecorder?.isTokenUsageDraftEnabled()) return;
      const tokens = draftTokenCounts(update.usage);
      if (!tokens) return;
      live.turnTokenSeq += 1;
      if (update.model) live.turnTokenModel = update.model;
      if (!live.turnTokens) {
        live.turnTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thought: 0, total: 0 };
      }
      live.turnTokens.input += tokens.input;
      live.turnTokens.output += tokens.output;
      live.turnTokens.cacheRead += tokens.cacheRead;
      live.turnTokens.cacheWrite += tokens.cacheWrite;
      live.turnTokens.thought += tokens.thought;
      live.turnTokens.total += tokens.total;
      this.usageRecorder.recordTokenUsage({
        sessionId: live.sessionId,
        agentId: live.agentId,
        projectId: live.projectId,
        taskId: live.taskId,
        turnId: live.turnId ?? `turn_${live.turnStartMs}`,
        seq: live.turnTokenSeq,
        model: live.turnTokenModel,
        tokens
      });
    }
  }

  private recordCompletedTurn(
    live: LiveSession,
    stopReason: string | null,
    durationMs: number,
    statusOverride?: 'ok' | 'failed' | 'cancelled'
  ): {
    turnId: string | null;
    tokenSummary: (TokenCountsDto & { model: string | null }) | null;
  } {
    const turnId = live.turnId;
    const tokenSummary = live.turnTokens ? { ...live.turnTokens, model: live.turnTokenModel } : null;
    if (!live.usageRecordedForTurn) {
      live.usageRecordedForTurn = true;
      if (!this.usageRecorder) return { turnId, tokenSummary };
      const session = this.store.getSession(live.sessionId);
      const model = live.turnTokenModel ?? session?.usage.model ?? null;
      try {
        this.usageRecorder.recordTurn({
          sessionId: live.sessionId,
          agentId: live.agentId,
          projectId: live.projectId,
          taskId: live.taskId,
          turnId: turnId ?? `turn_${live.turnStartMs}`,
          status: statusOverride ?? statusForStopReason(stopReason),
          stopReason,
          durationMs: Math.max(0, durationMs),
          ttftMs:
            live.turnFirstContentAt === null
              ? null
              : Math.max(0, live.turnFirstContentAt - live.turnStartMs),
          model,
          contextObserved: live.turnContextObserved,
          toolCallCount: live.turnToolCalls.size,
          permissionRequestCount: live.turnPermissionCount
        });
      } catch (error) {
        this.onLog?.(`record turn usage failed: ${describeError(error)}`);
      }
    }
    return { turnId, tokenSummary };
  }

  private applyLiveSessionInfo(live: LiveSession, raw: unknown): void {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return;
    const record = raw as Record<string, unknown>;
    const current = this.store.getSession(live.sessionId);
    const patch: SessionStatusPatch = {};
    let changed = false;
    if (typeof record['title'] === 'string') {
      const title = record['title'].trim();
      if (title.length > 0 && title !== current?.title) {
        patch.title = title;
        changed = true;
      }
    }
    if (typeof record['updatedAt'] === 'string' && !Number.isNaN(Date.parse(record['updatedAt']))) {
      const iso = new Date(record['updatedAt']).toISOString();
      if (iso !== current?.sourceUpdatedAt) {
        patch.sourceUpdatedAt = iso;
        changed = true;
      }
    }
    if (!changed) return;
    this.setSession(live, patch);
    this.broadcast(['sessions']);
  }

  private canonicalPath(raw: string): string {
    try {
      return realpathSync.native(raw);
    } catch {
      return path.resolve(raw);
    }
  }

  private isOutsideAllowedRoots(agent: AgentDto, configuredRoot: string, cwd: string): boolean {
    const roots = [
      configuredRoot,
      ...agent.permission.allowedRoots.map((root) => path.resolve(root))
    ];
    const canonicalCwd = this.canonicalPath(cwd);
    return !roots.some((root) => isPathInside(this.canonicalPath(root), canonicalCwd));
  }

  private withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(message));
      }, timeoutMs);
      timer.unref?.();
      promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(error);
        }
      );
    });
  }

  private runtimeSettingsFor(agentId: string): ExternalAgentRuntimeSettings | null {
    if (!this.externalAgentRuntime || !isExternalAgentId(agentId)) return null;
    try {
      return this.externalAgentRuntime(agentId);
    } catch (error) {
      this.onLog?.(`read external agent runtime settings failed: ${describeError(error)}`);
      return null;
    }
  }

  private startupOptionsFor(agentId: string): { timeoutMs?: number } {
    const seconds = this.runtimeSettingsFor(agentId)?.startupTimeoutSeconds ?? null;
    return seconds !== null && seconds > 0 ? { timeoutMs: seconds * 1000 } : {};
  }

  private async applyRuntimeConfig(
    host: AcpHostSession,
    agentId: string,
    sessionId: string,
    configOptions: Array<Record<string, unknown>> | null,
    category: 'model' | 'thought_level',
    candidates: string[]
  ): Promise<void> {
    const option = findSelectConfigOption(configOptions, category);
    if (!option || typeof option.id !== 'string') return;
    const value = matchSelectChoice(option, candidates);
    if (value === null) return;
    try {
      await host.setConfigOption({
        sessionId,
        configId: option.id,
        value,
        ...this.startupOptionsFor(agentId)
      });
    } catch (error) {
      this.onLog?.(
        `apply external agent ${category} config failed (${option.id}=${value}): ${describeError(error)}`
      );
    }
  }

  private async applySessionEffortOption(
    host: AcpHostSession,
    live: LiveSession,
    sessionId: string,
    agentId: string,
    effort: ExternalAgentEffort,
    phase: string
  ): Promise<void> {
    if (!live.thoughtLevelConfigId) return;
    const runtimeEffort = this.runtimeSettingsFor(agentId)?.effort;
    if (runtimeEffort === effort) return;
    try {
      await host.setConfigOption({
        sessionId,
        configId: live.thoughtLevelConfigId,
        value: effort
      });
    } catch (error) {
      this.onLog?.(`apply session effort failed after ${phase}: ${describeError(error)}`);
    }
  }

  private async applyExternalRuntimeSettings(
    host: AcpHostSession,
    agentId: string,
    sessionId: string,
    configOptions: Array<Record<string, unknown>> | null
  ): Promise<void> {
    const settings = this.runtimeSettingsFor(agentId);
    if (!settings) return;
    if (settings.defaultModel !== null) {
      await this.applyRuntimeConfig(host, agentId, sessionId, configOptions, 'model', [
        settings.defaultModel
      ]);
    }
    const effortLabels = EXTERNAL_EFFORT_LABELS[settings.effort] ?? [settings.effort];
    await this.applyRuntimeConfig(
      host,
      agentId,
      sessionId,
      configOptions,
      'thought_level',
      effortLabels
    );
  }

  async probeAgent(agentId: string): Promise<AgentDto> {
    const agent = this.store.getAgent(agentId);
    if (!agent || agent.workspaceId !== this.workspaceId) {
      throw new AppError('NOT_FOUND', '智能体不存在');
    }
    try {
      this.assertAgentRunnable(agent);
    } catch (error) {
      try {
        this.store.updateAgentRuntime(agent.id, { health: 'error' });
      } catch {
        // Best effort only.
      }
      this.broadcast(['agents']);
      throw error;
    }
    const workspaceRoot = path.resolve(this.workspaceRootForAgent(agent.id));
    mkdirSync(workspaceRoot, { recursive: true });
    try {
      this.store.updateAgentRuntime(agent.id, { health: 'starting' });
    } catch {
      // Health update is best effort when the database is read-only.
    }
    try {
      const env: Record<string, string> = {};
      if (agent.command === process.execPath) env['ELECTRON_RUN_AS_NODE'] = '1';
      const provider = findExternalAgentProviderByAgentId(agent.id);
      if (provider) Object.assign(env, externalAgentProviderEnv(provider.id));
      const host = await spawnProviderAcpAgent(provider?.id ?? null, {
        command: agent.command,
        args: agent.args,
        cwd: workspaceRoot,
        workspaceRoot,
        env
      });
      try {
        const snapshot = await host.initialize(this.startupOptionsFor(agent.id));
        const updated = this.store.updateAgentRuntime(agent.id, {
          health: 'connected',
          capabilitiesSnapshot: persistableCapabilities(snapshot)
        });
        this.broadcast(['agents']);
        return updated;
      } finally {
        await host.dispose().catch(() => undefined);
      }
    } catch (error) {
      try {
        this.store.updateAgentRuntime(agent.id, { health: 'error' });
      } catch {
        // Best effort only.
      }
      this.broadcast(['agents']);
      throw new AppError(
        'INTERNAL',
        `连接测试失败：${this.withAgentAuthHint(agent.id, describeError(error))}`,
        { cause: error }
      );
    }
  }

  async listAgentModels(agentId: string): Promise<{
    agentId: string;
    models: AgentModelOption[];
    currentModelId: string | null;
  }> {
    const agent = this.store.getAgent(agentId);
    if (!agent || agent.workspaceId !== this.workspaceId) {
      throw new AppError('NOT_FOUND', '智能体不存在');
    }
    this.assertAgentRunnable(agent);
    const workspaceRoot = path.resolve(this.workspaceRootForAgent(agent.id));
    mkdirSync(workspaceRoot, { recursive: true });
    const env: Record<string, string> = {};
    if (agent.command === process.execPath) env['ELECTRON_RUN_AS_NODE'] = '1';
    const provider = findExternalAgentProviderByAgentId(agent.id);
    if (provider) Object.assign(env, externalAgentProviderEnv(provider.id));
    let host: AcpHostSession | null = null;
    try {
      host = await spawnProviderAcpAgent(provider?.id ?? null, {
        command: agent.command,
        args: agent.args,
        cwd: workspaceRoot,
        workspaceRoot,
        env
      });
      await host.initialize();
      const created = await host.newSession({ cwd: workspaceRoot, mcpServers: [] });
      const { models, currentModelId } = extractSessionModelOptions(created);
      return { agentId: agent.id, models, currentModelId };
    } catch (error) {
      throw new AppError(
        'INTERNAL',
        `获取模型列表失败：${this.withAgentAuthHint(agent.id, describeError(error))}`,
        { cause: error }
      );
    } finally {
      if (host) await host.dispose().catch(() => undefined);
    }
  }

  /**
   * Opens a throwaway ACP session to collect the commands/skills the agent
   * advertises through `available_commands_update`. Used for the `/` palette
   * before a session exists (or when no persisted update is available).
   */
  async listAgentCommands(agentId: string): Promise<AgentCommandsOutput> {
    const agent = this.store.getAgent(agentId);
    if (!agent || agent.workspaceId !== this.workspaceId) {
      throw new AppError('NOT_FOUND', '智能体不存在');
    }
    this.assertAgentRunnable(agent);
    const workspaceRoot = path.resolve(this.workspaceRootForAgent(agent.id));
    mkdirSync(workspaceRoot, { recursive: true });
    const env: Record<string, string> = {};
    if (agent.command === process.execPath) env['ELECTRON_RUN_AS_NODE'] = '1';
    const provider = findExternalAgentProviderByAgentId(agent.id);
    if (provider) Object.assign(env, externalAgentProviderEnv(provider.id));
    let host: AcpHostSession | null = null;
    let unsubscribe: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      host = await spawnProviderAcpAgent(provider?.id ?? null, {
        command: agent.command,
        args: agent.args,
        cwd: workspaceRoot,
        workspaceRoot,
        env
      });
      const state: { commands: AgentCommand[] | null; notify: (() => void) | null } = {
        commands: null,
        notify: null
      };
      const waitForCommands = new Promise<void>((resolve) => {
        state.notify = resolve;
      });
      unsubscribe = host.onUpdate((update: AcpNormalizedUpdate) => {
        if (update.kind !== 'available_commands_update') return;
        state.commands = normalizeAvailableCommands(update.availableCommands);
        state.notify?.();
      });
      await host.initialize();
      await host.newSession({ cwd: workspaceRoot, mcpServers: [] });
      if (state.commands === null) {
        await Promise.race([
          waitForCommands,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, AGENT_COMMANDS_PROBE_TIMEOUT_MS);
          })
        ]);
      }
      return { agentId: agent.id, commands: state.commands ?? [] };
    } catch (error) {
      throw new AppError(
        'INTERNAL',
        `读取智能体技能失败：${this.withAgentAuthHint(agent.id, describeError(error))}`,
        { cause: error }
      );
    } finally {
      if (timer) clearTimeout(timer);
      unsubscribe?.();
      if (host) await host.dispose().catch(() => undefined);
    }
  }

  async updateSessionSettings(
    sessionId: string,
    patch: {
      permissionMode?: AgentPermissionMode;
      model?: string;
      effort?: ExternalAgentEffort;
      title?: string;
      archived?: boolean;
    }
  ): Promise<SessionDto> {
    const existing = this.requireSession(sessionId);
    const live = this.live.get(sessionId);
    const modelChanged = patch.model !== undefined && patch.model !== existing.model;
    const effortChanged = patch.effort !== undefined && patch.effort !== existing.effort;
    if (patch.model !== undefined && modelChanged) {
      if (live?.busy) {
        throw new AppError('CONFLICT', '当前会话正在执行中，暂不能切换模型');
      }
      if (live && live.host && live.acpSessionId && !live.crashed) {
        try {
          await live.host.setConfigOption({
            sessionId: live.acpSessionId,
            configId: live.modelConfigId ?? 'model',
            value: patch.model
          });
        } catch (error) {
          throw new AppError(
            'INTERNAL',
            `切换模型失败：${this.withAgentAuthHint(existing.agentId ?? '', describeError(error))}`,
            { cause: error }
          );
        }
      }
    }
    if (patch.effort !== undefined && effortChanged) {
      if (live?.busy) {
        throw new AppError('CONFLICT', '当前会话正在执行中，暂不能切换思考强度');
      }
      if (live && live.host && live.acpSessionId && !live.crashed && live.thoughtLevelConfigId) {
        try {
          await live.host.setConfigOption({
            sessionId: live.acpSessionId,
            configId: live.thoughtLevelConfigId,
            value: patch.effort
          });
        } catch (error) {
          throw new AppError(
            'INTERNAL',
            `切换思考强度失败：${this.withAgentAuthHint(existing.agentId ?? '', describeError(error))}`,
            { cause: error }
          );
        }
      }
    }
    const nextModel = patch.model !== undefined ? patch.model : existing.model;
    const nextEffort = patch.effort !== undefined ? patch.effort : existing.effort;
    this.store.updateSession(sessionId, {
      ...(patch.permissionMode !== undefined ? { permissionMode: patch.permissionMode } : {}),
      ...(patch.model !== undefined || patch.effort !== undefined
        ? {
            modelModeJson: {
              ...(nextModel ? { model: nextModel } : {}),
              ...(nextEffort ? { effort: nextEffort } : {})
            }
          }
        : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.archived !== undefined ? { archived: patch.archived } : {})
    });
    this.broadcast(['sessions']);
    return this.requireSession(sessionId);
  }

  deleteSession(sessionId: string): boolean {
    this.requireSession(sessionId);
    if (!this.store.deleteSession) {
      throw new AppError('INTERNAL', '当前存储不支持删除会话');
    }
    const live = this.live.get(sessionId);
    if (live?.busy) {
      this.broker.cancelSession(sessionId);
    }
    this.releaseLiveSession(sessionId);
    const deleted = this.store.deleteSession(sessionId);
    if (deleted) this.broadcast(['sessions', 'tasks']);
    return deleted;
  }

  appendExternalEvent(sessionId: string, input: SessionEventInput): void {
    try {
      const envelopes = this.store.appendEvents(sessionId, [input]);
      for (const envelope of envelopes) this.onSessionEvent?.(envelope);
    } catch (error) {
      this.onLog?.(`external event append failed: ${describeError(error)}`);
    }
  }

  reconcileStaleSessions(): number {
    const stale = this.store
      .listOpenSessions(this.workspaceId)
      .filter((session) => !this.live.has(session.id));
    let reconciled = 0;
    for (const session of stale) {
      try {
        this.store.updateSession(session.id, {
          status: 'error',
          summary: '应用重启后会话已断开'
        });
        const envelopes = this.store.appendEvents(session.id, [
          { origin: 'local', type: 'session.closed', payload: { reason: 'app_restart' } }
        ]);
        for (const envelope of envelopes) this.onSessionEvent?.(envelope);
        if (session.taskId) {
          this.transitionTask(session.taskId, 'block', {
            blockReason: 'question',
            reason: '应用重启后会话已断开'
          });
        }
        reconciled += 1;
      } catch (error) {
        this.onLog?.(`reconcile stale session failed: ${describeError(error)}`);
      }
    }
    if (reconciled > 0) this.broadcast(['tasks', 'sessions']);
    return reconciled;
  }

  private async waitForTurnSettle(live: LiveSession): Promise<boolean> {
    const deadline = Date.now() + this.cancelGraceMs;
    while (live.busy && !live.crashed && !live.closing && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return !live.busy || live.crashed || live.closing;
  }

  private forceTerminate(live: LiveSession, reason: string, message: string): void {
    if (!live.busy || live.crashed || live.closing) return;
    const durationMs = Math.max(0, this.now().getTime() - live.turnStartMs);
    const { turnId, tokenSummary } = this.recordCompletedTurn(
      live,
      'cancel_forced',
      durationMs,
      'cancelled'
    );
    live.busy = false;
    live.promptActive = false;
    live.cancelRequested = false;
    live.crashed = true;
    this.disposeDelegates(live);
    live.unsubUpdate();
    live.unsubExit();
    this.broker.clearSession(live.sessionId);
    if (live.rpcToken) {
      this.registry.unregister(live.rpcToken);
      live.rpcToken = null;
    }
    const terminalExitEvents = this.takeLiveTerminalExitEvents(live);
    for (const manager of live.terminalManagers.values()) {
      void manager.releaseSession(live.acpSessionId ?? '').catch(() => undefined);
    }
    live.terminalManagers.clear();
    live.terminalExited.clear();
    this.appendEvents(live, [
      ...terminalExitEvents,
      {
        origin: 'acp_live',
        type: 'turn.completed',
        payload: {
          ...(turnId ? { turnId } : {}),
          stopReason: 'cancelled',
          durationMs,
          ...(tokenSummary ? { tokenSummary } : {})
        }
      },
      { origin: 'acp_live', type: 'session.closed', payload: { reason } }
    ]);
    this.setSession(live, { status: 'error', summary: message });
    this.transitionTask(live.taskId, 'block', { blockReason: 'question', reason: message });
    this.emitNotice('error', live, message);
    try {
      this.store.updateAgentRuntime(live.agentId, { health: 'error' });
    } catch {
      // Best effort only.
    }
    const host = live.host;
    live.host = null;
    if (host) {
      void host.dispose().catch(() => undefined);
    }
    this.broadcast(['tasks', 'sessions', 'agents']);
  }

  async shutdown(): Promise<void> {
    this.shutDown = true;
    const lives = [...this.live.values()];
    for (const live of lives) {
      live.closing = true;
      live.crashed = true;
    }
    this.broker.cancelAll();
    this.live.clear();
    const disposals: Promise<void>[] = [];
    for (const live of lives) {
      this.disposeDelegates(live);
      live.unsubUpdate();
      live.unsubExit();
      if (live.rpcToken) {
        this.registry.unregister(live.rpcToken);
        live.rpcToken = null;
      }
      for (const manager of live.terminalManagers.values()) {
        disposals.push(manager.releaseSession(live.acpSessionId ?? '').catch(() => undefined));
      }
      live.terminalManagers.clear();
      const host = live.host;
      live.host = null;
      if (host) disposals.push(host.dispose().catch(() => undefined));
    }
    await Promise.all(disposals);
  }

  // -------------------------------------------------------------------------
  // Live session plumbing
  // -------------------------------------------------------------------------

  private createLiveSession(input: {
    sessionId: string;
    workspaceId: string;
    projectId: string | null;
    agentId: string;
    taskId: string | null;
    workspaceRoot: string;
    acpSessionId: string | null;
  }): LiveSession {
    return {
      sessionId: input.sessionId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      agentId: input.agentId,
      taskId: input.taskId,
      workspaceRoot: input.workspaceRoot,
      acpSessionId: input.acpSessionId,
      host: null,
      mapper: new AcpEventMapper('acp_live'),
      unsubUpdate: () => undefined,
      unsubExit: () => undefined,
      rpcToken: null,
      busy: false,
      turnStartMs: 0,
      turnId: null,
      turnFirstContentAt: null,
      turnToolCalls: new Set<string>(),
      turnPermissionCount: 0,
      turnContextObserved: false,
      turnTokens: null,
      turnTokenModel: null,
      turnTokenSeq: 0,
      usageRecordedForTurn: false,
      crashed: false,
      closing: false,
      sessionApprovedRoots: [],
      terminalManagers: new Map<string, AcpTerminalManager>(),
      terminalExited: new Set<string>(),
      pendingTitle: false,
      modelConfigId: null,
      thoughtLevelConfigId: null,
      agentName: this.lookupAgentName(input.agentId),
      delegates: new Map<string, LiveSession>(),
      promptActive: false,
      cancelRequested: false,
      turnOutputText: ''
    };
  }

  private lookupAgentName(agentId: string): string | null {
    try {
      return this.store.getAgent(agentId)?.name ?? null;
    } catch {
      return null;
    }
  }

  private withAgentAuthHint(agentId: string, detail: string): string {
    const provider = findExternalAgentProviderByAgentId(agentId);
    return provider ? withExternalAgentAuthHint(provider.id, detail) : detail;
  }

  private assertAgentRunnable(agent: AgentDto): void {
    const external = isExternalAgentId(agent.id);
    if (!agent.enabled) {
      throw new AppError(
        'CONFLICT',
        external
          ? `外部智能体「${agent.name}」已停用，${EXTERNAL_AGENT_SETTINGS_HINT}启用后重试。`
          : '智能体已停用'
      );
    }
    if (!external) return;
    if (this.externalAgentPreflight) {
      const result = this.externalAgentPreflight(agent);
      if (!result.ok) {
        throw new AppError(
          result.code ?? 'CONFLICT',
          result.message ?? `外部智能体「${agent.name}」当前不可用，${EXTERNAL_AGENT_SETTINGS_HINT}检查配置后重试。`
        );
      }
      return;
    }
    const commandMissing =
      agent.command.trim() === '' || (path.isAbsolute(agent.command) && !existsSync(agent.command));
    const entryMissing =
      agent.args[0] !== undefined &&
      path.isAbsolute(agent.args[0]) &&
      /\.(?:c?js|mjs)$/i.test(agent.args[0]) &&
      !existsSync(agent.args[0]);
    if (commandMissing || entryMissing) {
      throw new AppError(
        'CONFLICT',
        `找不到外部智能体「${agent.name}」的启动文件，${EXTERNAL_AGENT_SETTINGS_HINT}检查路径覆盖或重新检测。`
      );
    }
  }

  private resolveAgent(agentId: string | undefined, task: TaskDto): AgentDto {
    const candidateId = agentId ?? task.assigneeAgentId ?? null;
    if (candidateId) {
      const agent = this.store.getAgent(candidateId);
      if (!agent || agent.workspaceId !== this.workspaceId) {
        throw new AppError('NOT_FOUND', '智能体不存在');
      }
      this.assertAgentRunnable(agent);
      return agent;
    }
    const first = this.store.listAgents(this.workspaceId).find((agent) => agent.enabled);
    if (!first) {
      throw new AppError('VALIDATION_FAILED', '请先添加并启用智能体');
    }
    this.assertAgentRunnable(first);
    return first;
  }

  private async spawnHostFor(live: LiveSession, agent: AgentDto): Promise<AcpHostSession> {
    const handlers = this.createHandlers(live);
    const env: Record<string, string> = {};
    if (agent.command === process.execPath) {
      env['ELECTRON_RUN_AS_NODE'] = '1';
    }
    const provider = findExternalAgentProviderByAgentId(agent.id);
    if (provider) {
      Object.assign(env, externalAgentProviderEnv(provider.id));
    }
    return spawnProviderAcpAgent(provider?.id ?? null, {
      command: agent.command,
      args: agent.args,
      cwd: live.workspaceRoot,
      workspaceRoot: live.workspaceRoot,
      env,
      handlers,
      ...(this.usageRecorder?.isTokenUsageDraftEnabled()
        ? { clientCapabilities: { session: { tokenUsage: {} } } }
        : {})
    });
  }

  private attachHost(live: LiveSession, host: AcpHostSession): void {
    live.unsubUpdate = host.onUpdate((update: AcpNormalizedUpdate) => {
      try {
        if (live.promptActive) this.observeTurnUpdate(live, update);
        this.appendEvents(live, live.mapper.mapUpdate(update));
        if (update.kind === 'unknown' && update.sessionUpdate === 'session_info_update') {
          this.applyLiveSessionInfo(live, update.raw);
        }
      } catch (error) {
        this.onLog?.(`map update failed: ${describeError(error)}`);
      }
    });
    live.unsubExit = host.onExit((event) => {
      if (live.closing || event.expected) return;
      this.handleCrash(live, event.code, event.signal);
    });
  }

  private buildMcpServers(live: LiveSession): unknown[] {
    const token = SessionTokenRegistry.generateToken();
    this.registry.register(token, {
      sessionId: live.sessionId,
      workspaceId: live.workspaceId,
      agentId: live.agentId
    });
    live.rpcToken = token;
    return [
      buildCotaskMcpServerConfig({
        command: process.execPath,
        bridgeCliPath: this.bridgeCliPath,
        ...(this.bridgeNodePath ? { bridgeNodePath: this.bridgeNodePath } : {}),
        rpcUrl: this.rpcUrl,
        token
      })
    ];
  }

  private disposeContextTransport(ctx: LiveSession): void {
    ctx.unsubUpdate();
    ctx.unsubExit();
    ctx.unsubUpdate = () => undefined;
    ctx.unsubExit = () => undefined;
    if (ctx.rpcToken) {
      this.registry.unregister(ctx.rpcToken);
      ctx.rpcToken = null;
    }
    for (const manager of ctx.terminalManagers.values()) {
      void manager.releaseSession(ctx.acpSessionId ?? '').catch(() => undefined);
    }
    ctx.terminalManagers.clear();
    ctx.terminalExited.clear();
    const host = ctx.host;
    ctx.host = null;
    if (host) {
      void host.dispose().catch(() => undefined);
    }
    ctx.busy = false;
    ctx.promptActive = false;
  }

  private disposeDelegates(primary: LiveSession): void {
    if (primary.delegates.size === 0) return;
    const delegates = [...primary.delegates.values()];
    primary.delegates.clear();
    for (const ctx of delegates) {
      ctx.closing = true;
      ctx.crashed = true;
      this.disposeContextTransport(ctx);
    }
  }

  private cleanupLive(live: LiveSession): void {
    this.disposeDelegates(live);
    live.unsubUpdate();
    live.unsubExit();
    live.unsubUpdate = () => undefined;
    live.unsubExit = () => undefined;
    if (live.rpcToken) {
      this.registry.unregister(live.rpcToken);
      live.rpcToken = null;
    }
    this.broker.clearSession(live.sessionId);
    if (this.live.get(live.sessionId) === live) {
      this.live.delete(live.sessionId);
    }
    const host = live.host;
    live.host = null;
    if (host) {
      void host.dispose().catch(() => undefined);
    }
    for (const manager of live.terminalManagers.values()) {
      void manager.releaseSession(live.acpSessionId ?? '').catch(() => undefined);
    }
    live.terminalManagers.clear();
    live.terminalExited.clear();
  }

  private requireLive(sessionId: string): LiveSession {
    const live = this.live.get(sessionId);
    if (!live) {
      throw new AppError('NOT_FOUND', '会话不存在或尚未启动');
    }
    return live;
  }

  private requireSession(sessionId: string): SessionDto {
    const session = this.store.getSession(sessionId);
    if (!session) {
      throw new AppError('NOT_FOUND', '会话不存在');
    }
    return session;
  }

  private currentAgent(live: LiveSession): AgentDto {
    const agent = this.store.getAgent(live.agentId);
    if (!agent) {
      throw new AppError('NOT_FOUND', '智能体不存在');
    }
    return agent;
  }

  // -------------------------------------------------------------------------
  // Turn execution
  // -------------------------------------------------------------------------

  private ensureParticipantAcpSession(sessionId: string, agentId: string): string | null {
    try {
      const record = this.store
        .listSessionParticipants?.(sessionId)
        .find((participant) => participant.agentId === agentId);
      return record?.acpSessionId ?? null;
    } catch (error) {
      this.onLog?.(`read session participants failed: ${describeError(error)}`);
      return null;
    }
  }

  private saveParticipantAcpSession(
    sessionId: string,
    agentId: string,
    acpSessionId: string | null
  ): void {
    if (!this.store.saveSessionParticipant) return;
    try {
      this.store.saveSessionParticipant(sessionId, agentId, acpSessionId);
    } catch (error) {
      this.onLog?.(`save session participant failed: ${describeError(error)}`);
    }
  }

  private async ensureDelegate(primary: LiveSession, agent: AgentDto): Promise<LiveSession> {
    if (agent.id === primary.agentId) {
      if (!primary.host || primary.crashed || primary.closing) {
        throw new AppError('CONFLICT', '会话主智能体尚未就绪');
      }
      return primary;
    }
    const existing = primary.delegates.get(agent.id);
    if (
      existing &&
      !existing.crashed &&
      !existing.closing &&
      existing.host &&
      existing.acpSessionId
    ) {
      return existing;
    }
    if (existing) {
      primary.delegates.delete(agent.id);
      existing.closing = true;
      existing.crashed = true;
      this.disposeContextTransport(existing);
    }
    if (!primary.host || primary.crashed || primary.closing) {
      throw new AppError('CONFLICT', '会话已断开，无法启动协作智能体');
    }
    if (agent.workspaceId !== this.workspaceId) {
      throw new AppError('NOT_FOUND', '智能体不存在');
    }
    try {
      this.assertAgentRunnable(agent);
    } catch (error) {
      try {
        this.store.updateAgentRuntime(agent.id, { health: 'error' });
      } catch {
        // Best effort only.
      }
      this.broadcast(['agents']);
      throw error;
    }
    const persistedAcpSessionId = this.ensureParticipantAcpSession(primary.sessionId, agent.id);
    const ctx = this.createLiveSession({
      sessionId: primary.sessionId,
      workspaceId: primary.workspaceId,
      projectId: primary.projectId,
      agentId: agent.id,
      taskId: primary.taskId,
      workspaceRoot: primary.workspaceRoot,
      acpSessionId: persistedAcpSessionId
    });
    ctx.agentName = agent.name;
    ctx.sessionApprovedRoots = primary.sessionApprovedRoots;
    try {
      const host = await this.spawnHostFor(ctx, agent);
      ctx.host = host;
      this.attachDelegateHost(primary, ctx, agent, host);
      const snapshot = await host.initialize(this.startupOptionsFor(agent.id));
      try {
        this.store.updateAgentRuntime(agent.id, {
          health: 'connected',
          capabilitiesSnapshot: persistableCapabilities(snapshot)
        });
      } catch {
        // Agent row may be missing if the database is read-only.
      }
      const mcpServers = this.buildMcpServers(ctx);
      let acpSessionId: string | null = persistedAcpSessionId;
      let resumed = false;
      let configOptions: Array<Record<string, unknown>> | null = null;
      if (acpSessionId && snapshot.sessionCapabilities.resume) {
        try {
          const resumedSession = await host.resumeSession({
            sessionId: acpSessionId,
            cwd: primary.workspaceRoot,
            mcpServers,
            ...this.startupOptionsFor(agent.id)
          });
          configOptions = resumedSession.configOptions;
          resumed = true;
        } catch (error) {
          this.onLog?.(`delegate session/resume failed, creating a new ACP session: ${describeError(error)}`);
          acpSessionId = null;
        }
      } else {
        acpSessionId = null;
      }
      if (!resumed) {
        const created = await host.newSession({
          cwd: primary.workspaceRoot,
          mcpServers,
          ...this.startupOptionsFor(agent.id)
        });
        acpSessionId = created.sessionId;
        configOptions = created.configOptions;
      }
      if (!acpSessionId) {
        throw new Error('协作智能体未返回会话 ID');
      }
      ctx.acpSessionId = acpSessionId;
      ctx.modelConfigId = resolveModelConfigId(configOptions);
      ctx.thoughtLevelConfigId = resolveThoughtLevelConfigId(configOptions);
      await this.applyExternalRuntimeSettings(host, agent.id, acpSessionId, configOptions);
      primary.delegates.set(agent.id, ctx);
      this.saveParticipantAcpSession(primary.sessionId, agent.id, acpSessionId);
      return ctx;
    } catch (error) {
      ctx.closing = true;
      ctx.crashed = true;
      this.disposeContextTransport(ctx);
      try {
        this.store.updateAgentRuntime(agent.id, { health: 'error' });
      } catch {
        // Best effort only.
      }
      throw error;
    }
  }

  private attachDelegateHost(
    primary: LiveSession,
    ctx: LiveSession,
    agent: AgentDto,
    host: AcpHostSession
  ): void {
    ctx.unsubUpdate = host.onUpdate((update: AcpNormalizedUpdate) => {
      try {
        if (ctx.promptActive) this.observeTurnUpdate(ctx, update);
        this.appendEvents(ctx, ctx.mapper.mapUpdate(update));
      } catch (error) {
        this.onLog?.(`map delegate update failed: ${describeError(error)}`);
      }
    });
    ctx.unsubExit = host.onExit((event) => {
      if (ctx.closing || event.expected) return;
      this.handleDelegateCrash(primary, ctx, agent, event.code, event.signal);
    });
  }

  private handleDelegateCrash(
    primary: LiveSession,
    ctx: LiveSession,
    agent: AgentDto,
    _code: number | null,
    _signal: string | null
  ): void {
    if (ctx.crashed || ctx.closing) return;
    const promptWasActive = ctx.promptActive;
    const durationMs = promptWasActive ? Math.max(0, this.now().getTime() - ctx.turnStartMs) : null;
    const completed =
      promptWasActive && durationMs !== null
        ? { ...this.recordCompletedTurn(ctx, 'crashed', durationMs, 'failed'), durationMs }
        : null;
    ctx.crashed = true;
    ctx.busy = false;
    ctx.promptActive = false;
    ctx.unsubUpdate();
    ctx.unsubExit();
    ctx.unsubUpdate = () => undefined;
    ctx.unsubExit = () => undefined;
    if (ctx.rpcToken) {
      this.registry.unregister(ctx.rpcToken);
      ctx.rpcToken = null;
    }
    const terminalExitEvents = this.takeLiveTerminalExitEvents(ctx);
    for (const manager of ctx.terminalManagers.values()) {
      void manager.releaseSession(ctx.acpSessionId ?? '').catch(() => undefined);
    }
    ctx.terminalManagers.clear();
    ctx.terminalExited.clear();
    this.appendEvents(ctx, [
      ...terminalExitEvents,
      {
        origin: 'acp_live',
        type: 'turn.completed',
        payload: {
          ...(completed?.turnId ? { turnId: completed.turnId } : {}),
          stopReason: 'crashed',
          ...(completed ? { durationMs: completed.durationMs } : {}),
          ...(completed?.tokenSummary ? { tokenSummary: completed.tokenSummary } : {})
        }
      }
    ]);
    ctx.turnId = null;
    if (primary.delegates.get(agent.id) === ctx) {
      primary.delegates.delete(agent.id);
    }
    const host = ctx.host;
    ctx.host = null;
    if (host) {
      void host.dispose().catch(() => undefined);
    }
    try {
      this.store.updateAgentRuntime(agent.id, { health: 'error' });
    } catch {
      // Best effort only.
    }
    this.broadcast(['agents']);
  }

  private resetRoundMetrics(ctx: LiveSession, agent: AgentDto): void {
    ctx.turnStartMs = this.now().getTime();
    ctx.turnId = `turn_${randomUUID()}`;
    ctx.turnFirstContentAt = null;
    ctx.turnToolCalls.clear();
    ctx.turnPermissionCount = 0;
    ctx.turnContextObserved = false;
    ctx.turnTokens = null;
    ctx.turnTokenModel = null;
    ctx.turnTokenSeq = 0;
    ctx.usageRecordedForTurn = false;
    ctx.turnOutputText = '';
    ctx.agentName = agent.name;
    ctx.mapper = new AcpEventMapper('acp_live', { agentId: agent.id, agentName: agent.name });
  }

  private isPrimaryContext(ctx: LiveSession): boolean {
    return this.live.get(ctx.sessionId) === ctx;
  }

  private buildPromptTextForAgent(
    ctx: LiveSession,
    agent: AgentDto,
    body: string,
    forceContext: boolean,
    skipMessageId?: string
  ): string {
    const primary = this.live.get(ctx.sessionId) ?? ctx;
    const agents = this.store.listAgents(ctx.workspaceId);
    const collaborators = agents
      .filter((candidate) => candidate.enabled && candidate.id !== agent.id)
      .map((candidate) => ({ id: candidate.id, name: candidate.name }));
    const hasOtherParticipants = collaborators.length > 0 || primary.delegates.size > 0;
    if (!forceContext && !hasOtherParticipants) return body;
    let events: SessionEventEnvelope[] = [];
    try {
      events = this.store.listSessionEvents?.(ctx.sessionId) ?? [];
    } catch (error) {
      this.onLog?.(`read session events for shared context failed: ${describeError(error)}`);
    }
    if (skipMessageId) {
      events = events.filter((event) => {
        if (event.type !== 'message.delta' && event.type !== 'message.completed') return true;
        const payload = event.payload as Record<string, unknown> | null;
        return payload?.['role'] !== 'user' || payload?.['messageId'] !== skipMessageId;
      });
    }
    let sessionTitle: string | null = null;
    let taskTitle: string | null = null;
    try {
      const session = this.store.getSession(ctx.sessionId);
      sessionTitle = session?.title ?? null;
      if (session?.taskId) {
        taskTitle = this.store.getTask(session.taskId, this.workspaceId)?.title ?? null;
      }
    } catch {
      // Context titles are optional.
    }
    return buildSharedSessionPrompt({
      sessionTitle,
      taskTitle,
      viewer: { id: agent.id, name: agent.name },
      collaborators,
      events,
      body
    });
  }

  private async runPromptRound(
    ctx: LiveSession,
    agent: AgentDto,
    body: string,
    attachments: readonly SessionAttachmentInput[],
    options: { forceContext: boolean; skipMessageId?: string; contextPreamble?: string }
  ): Promise<PromptRoundResult> {
    const host = ctx.host;
    const acpSessionId = ctx.acpSessionId;
    if (!host || !acpSessionId || ctx.crashed || ctx.closing) {
      return { stopReason: 'crashed', finalText: '', durationMs: 0, errorMessage: '智能体尚未就绪' };
    }
    const primaryContext = this.isPrimaryContext(ctx);
    ctx.busy = true;
    ctx.promptActive = true;
    this.resetRoundMetrics(ctx, agent);
    try {
      const latestAgent = this.store.getAgent(ctx.agentId) ?? agent;
      const promptBody = options.contextPreamble
        ? `${options.contextPreamble}${body}`
        : body;
      const promptText = this.buildPromptTextForAgent(
        ctx,
        latestAgent,
        promptBody,
        options.forceContext,
        options.skipMessageId
      );
      const capabilities = promptCapabilitiesFromSnapshot(latestAgent.capabilitiesSnapshot);
      const prompt = buildPromptContentBlocks({ text: promptText, attachments, capabilities });
      const result = await host.prompt({ sessionId: acpSessionId, prompt });
      if (ctx.crashed || ctx.closing) {
        return { stopReason: 'crashed', finalText: ctx.turnOutputText, durationMs: 0, errorMessage: '智能体进程意外退出' };
      }
      const duration = Math.max(0, this.now().getTime() - ctx.turnStartMs);
      const terminalExitEvents = await this.drainLiveTerminals(ctx);
      if (ctx.crashed || ctx.closing) {
        return { stopReason: 'crashed', finalText: ctx.turnOutputText, durationMs: duration, errorMessage: '智能体进程意外退出' };
      }
      const { turnId, tokenSummary } = this.recordCompletedTurn(ctx, result.stopReason, duration);
      this.appendEvents(ctx, [
        ...terminalExitEvents,
        ...ctx.mapper.completeTurn(result.stopReason, duration, { turnId, tokenSummary })
      ]);
      return { stopReason: result.stopReason, finalText: ctx.turnOutputText, durationMs: duration };
    } catch (error) {
      if (ctx.crashed || ctx.closing) {
        return { stopReason: 'crashed', finalText: ctx.turnOutputText, durationMs: 0, errorMessage: '智能体进程意外退出' };
      }
      const duration = Math.max(0, this.now().getTime() - ctx.turnStartMs);
      if (error instanceof AcpHostError && error.code === 'agent_crashed') {
        this.recordCompletedTurn(ctx, 'crashed', duration, 'failed');
        return { stopReason: 'crashed', finalText: ctx.turnOutputText, durationMs: duration, errorMessage: '智能体进程意外退出' };
      }
      const message = `执行失败：${describeError(error)}`;
      if (primaryContext) this.broker.cancelSession(ctx.sessionId);
      const terminalExitEvents = await this.drainLiveTerminals(ctx).catch(() => []);
      const { turnId, tokenSummary } = this.recordCompletedTurn(ctx, 'error', duration, 'failed');
      this.appendEvents(ctx, [
        ...terminalExitEvents,
        ...ctx.mapper.completeTurn('error', duration, { turnId, tokenSummary }),
        ...(primaryContext
          ? [{ origin: 'acp_live' as const, type: 'session.closed' as const, payload: { reason: 'prompt_failed' } }]
          : [])
      ]);
      return { stopReason: 'error', finalText: ctx.turnOutputText, durationMs: duration, errorMessage: message };
    } finally {
      ctx.promptActive = false;
      if (!primaryContext) {
        ctx.busy = false;
        ctx.turnId = null;
      } else {
        ctx.turnId = null;
      }
    }
  }

  private isTaskAnalysisPrompt(text: string): boolean {
    return text.trimStart().startsWith('请先对本任务进行只读分析');
  }

  private isCancelRequested(state: RootTurnState): boolean {
    return (
      state.live.cancelRequested ||
      state.live.crashed ||
      state.live.closing
    );
  }

  private filterDelegationDirectives(
    directives: readonly DelegationDirective<AgentDto>[],
    fromAgent: AgentDto,
    ctx: LiveSession,
    options: ParticipantTurnOptions & { executed: Set<string> }
  ): Array<{ agent: AgentDto; task: string }> {
    const primary = options.state.live;
    const accepted: Array<{ agent: AgentDto; task: string }> = [];
    for (const directive of directives) {
      if (this.isCancelRequested(options.state)) break;
      const target = directive.agent;
      if (target.id === fromAgent.id) continue;
      if (options.ancestry.includes(target.id)) continue;
      if (options.depth >= MAX_DELEGATION_DEPTH) continue;
      if (options.state.budget.used + accepted.length >= options.state.budget.max) continue;
      const key = `${fromAgent.id}:${target.id}:${directive.task.trim()}`;
      if (options.executed.has(key)) continue;
      const stored = this.store.getAgent(target.id);
      if (!stored || !stored.enabled || stored.workspaceId !== this.workspaceId) continue;
      if (stored.id === ctx.agentId) continue;
      const existing = primary.delegates.get(stored.id);
      if (existing?.busy) continue;
      accepted.push({ agent: stored, task: directive.task.trim() });
    }
    return accepted;
  }

  private buildDelegationContinuationBody(
    outcomes: ReadonlyArray<{
      toAgentId: string;
      toAgentName: string;
      status: 'completed' | 'failed' | 'cancelled';
      summary: string;
    }>
  ): string {
    const statusLabel: Record<'completed' | 'failed' | 'cancelled', string> = {
      completed: '已完成',
      failed: '失败',
      cancelled: '已取消'
    };
    const lines = ['【委派结果】'];
    outcomes.forEach((outcome, index) => {
      const rawSummary = outcome.summary.trim() || '（无输出）';
      const summary =
        rawSummary.length > DELEGATION_RESULT_MAX_CHARS
          ? `${rawSummary.slice(0, DELEGATION_RESULT_MAX_CHARS - 1)}…`
          : rawSummary;
      lines.push(`${index + 1}. @${outcome.toAgentName}（${statusLabel[outcome.status]}）：${summary}`);
    });
    lines.push('请基于以上委派结果继续完成任务；如无需继续委派，请直接给出最终答复。');
    return lines.join('\n');
  }

  private async executeDelegation(
    fromCtx: LiveSession,
    fromAgent: AgentDto,
    targetAgent: AgentDto,
    task: string,
    options: ParticipantTurnOptions
  ): Promise<{
    toAgentId: string;
    toAgentName: string;
    status: 'completed' | 'failed' | 'cancelled';
    summary: string;
  }> {
    const state = options.state;
    const primary = state.live;
    const delegationId = `dg_${randomUUID()}`;
    this.appendEvents(
      fromCtx,
      [
        {
          origin: 'acp_live',
          type: 'delegation.requested',
          payload: {
            delegationId,
            fromAgentId: fromAgent.id,
            fromAgentName: fromAgent.name,
            toAgentId: targetAgent.id,
            toAgentName: targetAgent.name,
            task
          }
        }
      ],
      false
    );
    state.budget.used += 1;
    let status: 'completed' | 'failed' | 'cancelled';
    let summary: string;
    try {
      const targetCtx = await this.ensureDelegate(primary, targetAgent);
      if (this.isCancelRequested(state)) {
        status = 'cancelled';
        summary = '委派已取消';
      } else {
        const body = `【来自 @${fromAgent.name} 的委派任务】\n${task}\n请完成该任务，并用最终回复给出可供委派方使用的结果摘要。`;
        const childResult = await this.runParticipantTurn(targetCtx, targetAgent, body, {
          depth: options.depth + 1,
          ancestry: [...options.ancestry, targetAgent.id],
          attachments: [],
          state,
          isRoot: false,
          forceContext: true
        });
        const stop = childResult.stopReason;
        if (stop === 'cancelled') {
          status = 'cancelled';
          summary = childResult.finalText || '委派已取消';
        } else if (stop === 'refusal') {
          status = 'failed';
          summary = childResult.finalText || '智能体拒绝了委派任务';
        } else if (stop === 'error' || stop === 'crashed') {
          status = 'failed';
          summary = childResult.errorMessage ?? childResult.finalText ?? '执行失败';
        } else {
          status = 'completed';
          summary = childResult.finalText;
        }
      }
    } catch (error) {
      status = this.isCancelRequested(state) ? 'cancelled' : 'failed';
      summary = this.isCancelRequested(state)
        ? '委派已取消'
        : `委派启动失败：${this.withAgentAuthHint(targetAgent.id, describeError(error))}`;
    }
    const eventSummary = summary.trim();
    this.appendEvents(
      primary,
      [
        {
          origin: 'acp_live',
          type: 'delegation.completed',
          payload: {
            delegationId,
            fromAgentId: fromAgent.id,
            fromAgentName: fromAgent.name,
            toAgentId: targetAgent.id,
            toAgentName: targetAgent.name,
            status,
            ...(eventSummary.length > 0
              ? { summary: eventSummary.slice(0, DELEGATION_EVENT_SUMMARY_MAX_CHARS) }
              : {})
          }
        }
      ],
      false
    );
    return {
      toAgentId: targetAgent.id,
      toAgentName: targetAgent.name,
      status,
      summary: eventSummary
    };
  }

  private async runParticipantTurn(
    ctx: LiveSession,
    agent: AgentDto,
    initialBody: string,
    options: ParticipantTurnOptions & {
      initialSkipMessageId?: string;
      initialContextPreamble?: string;
    }
  ): Promise<ParticipantTurnResult> {
    let body = initialBody;
    let round = 0;
    let lastResult: PromptRoundResult | null = null;
    const executed = new Set<string>();
    const executedOutcomes: Array<{
      toAgentId: string;
      toAgentName: string;
      status: 'completed' | 'failed' | 'cancelled';
      summary: string;
    }> = [];
    while (round < MAX_PARTICIPANT_ROUNDS) {
      if (this.isCancelRequested(options.state)) {
        return { stopReason: 'cancelled', finalText: lastResult?.finalText ?? '' };
      }
      const result = await this.runPromptRound(
        ctx,
        agent,
        body,
        round === 0 ? options.attachments : [],
        {
          forceContext: options.forceContext || round > 0,
          ...(round === 0 && options.initialSkipMessageId
            ? { skipMessageId: options.initialSkipMessageId }
            : {}),
          ...(round === 0 && options.initialContextPreamble
            ? { contextPreamble: options.initialContextPreamble }
            : {})
        }
      );
      lastResult = result;
      if (
        ctx.crashed ||
        ctx.closing ||
        result.stopReason === 'cancelled' ||
        result.stopReason === 'error' ||
        result.stopReason === 'crashed' ||
        this.isCancelRequested(options.state)
      ) {
        return {
          stopReason: result.stopReason,
          finalText: result.finalText,
          ...(result.errorMessage ? { errorMessage: result.errorMessage } : {})
        };
      }
      if (result.stopReason === 'refusal') {
        return { stopReason: 'refusal', finalText: result.finalText };
      }
      const directives = parseDelegationDirectives(
        result.finalText,
        this.store.listAgents(ctx.workspaceId)
      );
      const executable = this.filterDelegationDirectives(
        directives,
        agent,
        ctx,
        { ...options, executed }
      );
      if (executable.length === 0) {
        return { stopReason: result.stopReason, finalText: result.finalText };
      }
      executedOutcomes.length = 0;
      for (const directive of executable) {
        if (this.isCancelRequested(options.state)) break;
        executed.add(`${agent.id}:${directive.agent.id}:${directive.task.trim()}`);
        const outcome = await this.executeDelegation(
          ctx,
          agent,
          directive.agent,
          directive.task,
          options
        );
        executedOutcomes.push(outcome);
        if (outcome.status === 'cancelled') break;
      }
      if (this.isCancelRequested(options.state)) {
        return { stopReason: 'cancelled', finalText: lastResult.finalText };
      }
      round += 1;
      if (round >= MAX_PARTICIPANT_ROUNDS) {
        return { stopReason: result.stopReason, finalText: result.finalText };
      }
      body = this.buildDelegationContinuationBody(executedOutcomes);
    }
    return {
      stopReason: lastResult?.stopReason ?? null,
      finalText: lastResult?.finalText ?? ''
    };
  }

  private handleRootFailure(
    live: LiveSession,
    message: string,
    options: { reason: string; closedEventAppended: boolean }
  ): void {
    if (!options.closedEventAppended) {
      this.appendEvents(
        live,
        [{ origin: 'acp_live', type: 'session.closed', payload: { reason: options.reason } }],
        false
      );
    }
    this.setSession(live, { status: 'error', summary: message });
    this.transitionTask(live.taskId, 'block', { blockReason: 'question', reason: message });
    this.emitNotice('error', live, message);
    this.broadcast(['tasks', 'sessions']);
  }

  private async runRootTurn(
    live: LiveSession,
    input: {
      rootAgent: AgentDto;
      rootCtx: LiveSession | null;
      rootBody: string;
      originalText: string;
      attachments: readonly SessionAttachmentInput[];
      ancestry: string[];
      skipMessageId?: string;
      contextPreamble?: string;
    }
  ): Promise<void> {
    const state: RootTurnState = {
      live,
      originalText: input.originalText,
      budget: { used: 0, max: MAX_DELEGATIONS_PER_TURN }
    };
    let rootCtx = input.rootCtx;
    let result: ParticipantTurnResult | null = null;
    let failureMessage: string | null = null;
    let failureReason = 'prompt_failed';
    try {
      if (!rootCtx) {
        rootCtx = await this.ensureDelegate(live, input.rootAgent);
      }
      result = await this.runParticipantTurn(rootCtx, input.rootAgent, input.rootBody, {
        depth: 0,
        ancestry: input.ancestry,
        attachments: input.attachments,
        state,
        isRoot: true,
        forceContext: false,
        ...(input.skipMessageId ? { initialSkipMessageId: input.skipMessageId } : {}),
        ...(input.contextPreamble ? { initialContextPreamble: input.contextPreamble } : {})
      });
      if (result.stopReason === 'error') {
        failureMessage = this.withAgentAuthHint(
          rootCtx?.agentId ?? input.rootAgent.id,
          result.errorMessage ?? '执行失败'
        );
      } else if (result.stopReason === 'crashed') {
        if (rootCtx !== live) {
          failureReason = 'agent_crashed';
          failureMessage = result.errorMessage ?? '智能体进程意外退出';
        } else if (!live.crashed && !live.closing) {
          failureReason = 'agent_crashed';
          failureMessage = result.errorMessage ?? '智能体进程意外退出';
        }
      }
    } catch (error) {
      failureMessage = this.withAgentAuthHint(
        rootCtx?.agentId ?? input.rootAgent.id,
        `执行失败：${describeError(error)}`
      );
      failureReason = 'prompt_failed';
    }
    try {
      if (live.crashed || live.closing) {
        return;
      }
      if (failureMessage && rootCtx) {
        const closedEventAppended =
          rootCtx === live &&
          (result?.stopReason === 'error' || result?.stopReason === 'crashed');
        if (result?.stopReason === 'crashed' && rootCtx === live) {
          // Primary crash handling already emitted session.closed and status updates.
          return;
        }
        this.handleRootFailure(live, failureMessage, {
          reason: failureReason,
          closedEventAppended
        });
        return;
      }
      if (failureMessage && !rootCtx) {
        this.handleRootFailure(live, failureMessage, {
          reason: failureReason,
          closedEventAppended: false
        });
        return;
      }
      if (!result) return;
      if (result.stopReason === 'cancelled' || live.cancelRequested) {
        this.setSession(live, { status: 'idle' });
        this.broadcast(['tasks', 'sessions']);
        return;
      }
      if (result.stopReason === 'refusal') {
        const message = '智能体拒绝了请求，请补充说明后重试';
        this.setSession(live, { status: 'waiting_user', summary: message });
        this.transitionTask(live.taskId, 'block', { blockReason: 'question', reason: message });
        this.emitNotice('waiting_user', live, message);
        this.broadcast(['tasks', 'sessions']);
        return;
      }
      this.setSession(live, { status: 'idle' });
      if (!this.isTaskAnalysisPrompt(input.originalText)) {
        const accepted = this.transitionTask(live.taskId, 'submit_acceptance');
        if (accepted?.status === 'waiting_acceptance') {
          this.emitNotice('acceptance', live);
        }
      }
      this.broadcast(['tasks', 'sessions']);
    } finally {
      live.promptActive = false;
      live.busy = false;
      live.cancelRequested = false;
      live.turnId = null;
    }
  }

  private beginTurn(
    live: LiveSession,
    text: string,
    attachments: readonly SessionAttachmentInput[] = [],
    options: { contextPreamble?: string } = {}
  ): SessionDto | null {
    if (text.trim().length === 0 && attachments.length === 0) {
      throw new AppError('VALIDATION_FAILED', '消息不能为空');
    }
    if (live.busy) {
      throw new AppError('CONFLICT', '当前会话正在执行中');
    }
    if (live.crashed || !live.host) {
      throw new AppError('CONFLICT', '会话已断开，请先恢复会话');
    }
    if (!live.acpSessionId) {
      throw new AppError('CONFLICT', '会话尚未就绪');
    }
    const primaryAgent = this.currentAgent(live);
    const agents = this.store.listAgents(live.workspaceId);
    const leading = resolveLeadingAgentMention(text, agents);
    live.busy = true;
    live.promptActive = false;
    live.cancelRequested = false;
    if (live.pendingTitle) {
      live.pendingTitle = false;
      this.setSession(live, {
        status: 'active',
        summary: null,
        title: deriveSessionTitle(deriveTurnTitleSource(text, attachments))
      });
    } else {
      this.setSession(live, { status: 'active', summary: null });
    }
    this.transitionTask(live.taskId, 'unblock');
    const userEvent = new AcpEventMapper('acp_live').userMessage(
      text,
      attachmentMetaList(attachments)
    );
    const envelopes = this.appendEvents(live, [userEvent], false);
    let userMessageId: string | undefined;
    const firstEnvelope = envelopes[0];
    if (firstEnvelope && typeof firstEnvelope.payload === 'object' && firstEnvelope.payload !== null) {
      const candidate = (firstEnvelope.payload as Record<string, unknown>)['messageId'];
      if (typeof candidate === 'string') userMessageId = candidate;
    }
    this.broadcast(['tasks', 'sessions']);
    let rootCtx: LiveSession | null = live;
    let rootAgent = primaryAgent;
    let rootBody = text;
    let ancestry = [primaryAgent.id];
    if (leading) {
      const storedTarget =
        this.store.getAgent(leading.agent.id) ?? leading.agent;
      rootAgent = storedTarget;
      rootBody = leading.rest.length > 0 ? leading.rest : text;
      if (storedTarget.id !== primaryAgent.id) {
        rootCtx = null;
        ancestry = [storedTarget.id];
      }
    }
    void this.runRootTurn(live, {
      rootAgent,
      rootCtx,
      rootBody,
      originalText: text,
      attachments,
      ancestry,
      ...(userMessageId ? { skipMessageId: userMessageId } : {}),
      ...(options.contextPreamble ? { contextPreamble: options.contextPreamble } : {})
    });
    return this.store.getSession(live.sessionId);
  }

  private handleCrash(live: LiveSession, code: number | null, signal: string | null): void {
    if (live.crashed || live.closing) return;
    const wasBusy = live.busy;
    const wasPromptActive = live.promptActive;
    const durationMs = wasPromptActive
      ? Math.max(0, this.now().getTime() - live.turnStartMs)
      : wasBusy
        ? 0
        : null;
    const completed =
      wasPromptActive && durationMs !== null
        ? { ...this.recordCompletedTurn(live, 'crashed', durationMs, 'failed'), durationMs }
        : null;
    live.crashed = true;
    live.busy = false;
    live.promptActive = false;
    live.cancelRequested = false;
    this.disposeDelegates(live);
    live.unsubUpdate();
    live.unsubExit();
    this.broker.clearSession(live.sessionId);
    if (live.rpcToken) {
      this.registry.unregister(live.rpcToken);
      live.rpcToken = null;
    }
    const terminalExitEvents = this.takeLiveTerminalExitEvents(live);
    for (const manager of live.terminalManagers.values()) {
      void manager.releaseSession(live.acpSessionId ?? '').catch(() => undefined);
    }
    live.terminalManagers.clear();
    live.terminalExited.clear();
    const detail = signal ? `signal=${signal}` : `code=${code ?? 'null'}`;
    const message = `智能体进程意外退出（${detail}）`;
    this.appendEvents(live, [
      ...terminalExitEvents,
      {
        origin: 'acp_live',
        type: 'turn.completed',
        payload: {
          ...(completed?.turnId ? { turnId: completed.turnId } : {}),
          stopReason: 'crashed',
          ...(completed ? { durationMs: completed.durationMs } : {}),
          ...(completed?.tokenSummary ? { tokenSummary: completed.tokenSummary } : {})
        }
      },
      { origin: 'acp_live', type: 'session.closed', payload: { reason: 'agent_crashed' } }
    ]);
    this.setSession(live, { status: 'error', summary: message });
    this.transitionTask(live.taskId, 'block', { blockReason: 'question', reason: message });
    this.emitNotice('error', live, message);
    try {
      this.store.updateAgentRuntime(live.agentId, { health: 'error' });
    } catch {
      // Best effort only.
    }
    const host = live.host;
    live.host = null;
    if (host) {
      void host.dispose().catch(() => undefined);
    }
    this.broadcast(['tasks', 'sessions', 'agents']);
  }

  private setSession(live: LiveSession, patch: SessionStatusPatch): void {
    try {
      this.store.updateSession(live.sessionId, patch);
    } catch (error) {
      this.onLog?.(`update session failed: ${describeError(error)}`);
    }
  }

  private transitionTask(
    taskId: string | null,
    action: TaskAction,
    options: TaskTransitionOptions = {}
  ): TaskDto | null {
    if (!taskId) return null;
    try {
      const task = this.store.getTask(taskId, this.workspaceId);
      if (!task) return null;
      if (!canApplyTaskAction(task.status, action)) return null;
      const result = applyTaskTransition(
        { status: task.status, blockReason: task.blockReason, acceptanceMethod: task.acceptanceMethod },
        action,
        options
      );
      return this.store.updateTask(
        taskId,
        this.workspaceId,
        {
          status: result.status,
          blockReason: result.blockReason,
          acceptanceMethod: result.acceptanceMethod
        },
        {
          actor: { type: 'system' },
          type: 'transitioned',
          data: {
            ...result.eventData,
            ...(options.reason ? { reason: options.reason } : {})
          }
        }
      );
    } catch (error) {
      this.onLog?.(`task transition failed: ${describeError(error)}`);
      return null;
    }
  }

  private attributeInputs(
    live: LiveSession,
    inputs: readonly SessionEventInput[]
  ): SessionEventInput[] {
    if (!live.agentName) return [...inputs];
    return inputs.map((input) => {
      if (!ATTRIBUTED_EVENT_TYPES.has(input.type)) return input;
      if (typeof input.payload !== 'object' || input.payload === null || Array.isArray(input.payload)) {
        return input;
      }
      const payload = input.payload as Record<string, unknown>;
      if (payload['role'] === 'user') return input;
      if (payload['agentId'] !== undefined) return input;
      return {
        ...input,
        payload: {
          ...payload,
          agentId: live.agentId,
          agentName: live.agentName
        }
      };
    });
  }

  private appendEvents(
    live: LiveSession,
    inputs: readonly SessionEventInput[],
    attribute = true
  ): SessionEventEnvelope[] {
    if (inputs.length === 0) return [];
    if (live.promptActive) {
      for (const input of inputs) {
        if (input.type === 'permission.requested') live.turnPermissionCount += 1;
      }
    }
    try {
      const payloadInputs = attribute ? this.attributeInputs(live, inputs) : inputs;
      const envelopes = this.store.appendEvents(live.sessionId, payloadInputs);
      for (const envelope of envelopes) this.onSessionEvent?.(envelope);
      return envelopes;
    } catch (error) {
      this.onLog?.(`append session events failed: ${describeError(error)}`);
      return [];
    }
  }

  private broadcast(scopes: WorkspaceChangeScope[]): void {
    try {
      this.onWorkspaceChanged?.([...new Set(scopes)]);
    } catch (error) {
      this.onLog?.(`workspace broadcast failed: ${describeError(error)}`);
    }
  }

  // -------------------------------------------------------------------------
  // Permission events and interactive prompts
  // -------------------------------------------------------------------------

  private handleBrokerEmit(sessionId: string, input: SessionEventInput): void {
    const live = this.live.get(sessionId);
    if (live) {
      this.appendEvents(live, [input], false);
      if (!live.crashed && !live.closing) {
        if (input.type === 'permission.requested') {
          this.onPermissionPending(live);
        } else if (input.type === 'permission.resolved') {
          this.onPermissionSettled(live);
        }
      }
      return;
    }
    try {
      const envelopes = this.store.appendEvents(sessionId, [input]);
      for (const envelope of envelopes) this.onSessionEvent?.(envelope);
    } catch (error) {
      this.onLog?.(`broker event append failed: ${describeError(error)}`);
    }
  }

  private onPermissionPending(live: LiveSession): void {
    this.setSession(live, { status: 'waiting_user' });
    this.transitionTask(live.taskId, 'block', {
      blockReason: 'permission',
      reason: '等待用户授权'
    });
    this.emitNotice('permission', live);
    this.broadcast(['tasks', 'sessions']);
  }

  private onPermissionSettled(live: LiveSession): void {
    if (this.broker.pendingCount(live.sessionId) > 0) return;
    const session = this.store.getSession(live.sessionId);
    if (session?.status === 'waiting_user') {
      this.setSession(live, { status: 'active' });
    }
    if (live.taskId) {
      const task = this.store.getTask(live.taskId, live.workspaceId);
      if (task && task.status === 'waiting_user' && task.blockReason === 'permission') {
        this.transitionTask(live.taskId, 'unblock');
      }
    }
    this.broadcast(['tasks', 'sessions']);
  }

  private classifyPath(live: LiveSession, agent: AgentDto, resolvedPath: string): ToolActionLocation {
    if (isPathInside(live.workspaceRoot, resolvedPath)) return 'workspace';
    if (agent.permission.allowedRoots.some((root) => isPathInside(root, resolvedPath))) {
      return 'allowed_root';
    }
    return 'outside';
  }

  private scopeKeyFor(kind: ToolActionKind, location: ToolActionLocation, scopeDir: string): string {
    if (location === 'outside') {
      return `${kind}:outside:${path.resolve(scopeDir)}`;
    }
    return `${kind}:${location}`;
  }

  private addApprovedRoot(live: LiveSession, root: string): void {
    const resolved = path.resolve(root);
    if (!live.sessionApprovedRoots.includes(resolved)) {
      live.sessionApprovedRoots.push(resolved);
    }
  }

  private guardFor(live: LiveSession, extraRoots: readonly string[] = []): PathGuard {
    const agent = this.currentAgent(live);
    const roots = [
      ...agent.permission.allowedRoots,
      ...live.sessionApprovedRoots,
      ...extraRoots
    ].map((root) => path.resolve(root));
    return new PathGuard({
      workspaceRoot: live.workspaceRoot,
      allowedRoots: [...new Set(roots)]
    });
  }

  private effectivePermissionMode(live: LiveSession): AgentPermissionMode {
    try {
      const session = this.store.getSession(live.sessionId);
      if (session?.permissionMode) return session.permissionMode;
    } catch {
      // Fall back to agent-level permission mode.
    }
    return this.currentAgent(live).permission.mode;
  }

  private async authorize(
    live: LiveSession,
    kind: ToolActionKind,
    resolvedPath: string,
    scopeDir: string,
    prompt: { tool: string; title: string; description: string; target: string; toolCallId?: string | null }
  ): Promise<{ outcome: 'allow'; extraRoots: string[] } | { outcome: 'deny'; reason: string }> {
    const agent = this.currentAgent(live);
    const location = this.classifyPath(live, agent, resolvedPath);
    const decision = decideToolAction(this.effectivePermissionMode(live), kind, location);
    if (decision === 'deny') {
      return { outcome: 'deny', reason: 'policy' };
    }
    if (decision === 'allow') {
      return { outcome: 'allow', extraRoots: [] };
    }
    const scopeKey = this.scopeKeyFor(kind, location, scopeDir);
    if (this.broker.hasGrant(live.sessionId, scopeKey)) {
      return { outcome: 'allow', extraRoots: [] };
    }
    const risk: PermissionRisk = location === 'outside' ? 'outside' : kind;
    const result = await this.broker.request({
      sessionId: live.sessionId,
      tool: prompt.tool,
      title: prompt.title,
      description: prompt.description,
      risk,
      target: prompt.target,
      scopeKey,
      scopeNote: '允许后仅对当前会话生效，会话结束或应用重启后需重新确认',
      toolCallId: prompt.toolCallId ?? null
    });
    if (result.decision === 'reject' || result.decision === 'cancelled') {
      return { outcome: 'deny', reason: result.decision };
    }
    if (result.decision === 'allow_session') {
      if (location === 'outside') this.addApprovedRoot(live, scopeDir);
      return { outcome: 'allow', extraRoots: [] };
    }
    return { outcome: 'allow', extraRoots: location === 'outside' ? [scopeDir] : [] };
  }

  private assertAcpSession(live: LiveSession, sessionId: string): void {
    if (!live.acpSessionId || sessionId !== live.acpSessionId) {
      throw new AcpHostError('invalid_state', 'Session id does not match the active ACP session');
    }
  }

  private terminalManagerFor(live: LiveSession, terminalId: string): AcpTerminalManager {
    const manager = live.terminalManagers.get(terminalId);
    if (!manager) {
      throw new AcpHostError('terminal_failed', `Unknown terminal: ${terminalId}`);
    }
    return manager;
  }

  private terminalExitPayload(
    terminalId: string,
    exitCode: number | null,
    signal: string | null
  ): SessionEventInput {
    return {
      origin: 'acp_live',
      type: 'terminal.exited',
      payload: {
        terminalId,
        exitCode,
        signal
      }
    };
  }

  /** Emits terminal.exited for terminals that are still marked active, without awaiting process teardown. */
  private takeLiveTerminalExitEvents(live: LiveSession): SessionEventInput[] {
    const events: SessionEventInput[] = [];
    for (const terminalId of live.terminalManagers.keys()) {
      if (live.terminalExited.has(terminalId)) continue;
      live.terminalExited.add(terminalId);
      events.push(this.terminalExitPayload(terminalId, null, null));
    }
    return events;
  }

  /**
   * Closes terminals an agent left behind when its turn ends: records their real exit status
   * when already exited, otherwise terminates them and marks the result as ended without a code.
   */
  private async drainLiveTerminals(live: LiveSession): Promise<SessionEventInput[]> {
    const acpSessionId = live.acpSessionId ?? '';
    if (live.terminalManagers.size === 0) {
      live.terminalExited.clear();
      return [];
    }
    const events: SessionEventInput[] = [];
    for (const [terminalId, manager] of live.terminalManagers.entries()) {
      if (live.terminalExited.has(terminalId)) continue;
      let exitCode: number | null = null;
      let signal: string | null = null;
      if (acpSessionId) {
        try {
          const output = await manager.output({ sessionId: acpSessionId, terminalId });
          if (output.exitStatus) {
            exitCode = output.exitStatus.exitCode ?? null;
            signal = output.exitStatus.signal ?? null;
          }
        } catch {
          // Terminal already released or unavailable; report it as ended.
        }
      }
      live.terminalExited.add(terminalId);
      events.push(this.terminalExitPayload(terminalId, exitCode, signal));
    }
    const managers = [...live.terminalManagers.values()];
    live.terminalManagers.clear();
    live.terminalExited.clear();
    await Promise.allSettled(
      managers.map((manager) => manager.releaseSession(acpSessionId).catch(() => undefined))
    );
    return events;
  }

  // -------------------------------------------------------------------------
  // ACP client handlers
  // -------------------------------------------------------------------------

  private createHandlers(live: LiveSession): Partial<AcpClientHandlers> {
    return {
      requestPermission: (request) => this.handleRequestPermission(live, request),
      readTextFile: (request) => this.handleReadTextFile(live, request),
      writeTextFile: (request) => this.handleWriteTextFile(live, request),
      createTerminal: (request) => this.handleCreateTerminal(live, request),
      terminalOutput: (request) => this.handleTerminalOutput(live, request),
      waitForExit: (request) => this.handleWaitForExit(live, request),
      killTerminal: (request) => this.handleKillTerminal(live, request),
      releaseTerminal: (request) => this.handleReleaseTerminal(live, request)
    };
  }

  private emitAutoPermission(
    live: LiveSession,
    input: {
      title: string;
      toolCallId: string | null;
      options: PermissionOption[];
      tool: string;
      risk: PermissionRisk;
      description: string;
      target: string;
    },
    decision: 'auto_allowed' | 'auto_denied'
  ): void {
    const requestId = `perm_${randomUUID()}`;
    this.appendEvents(live, [
      {
        origin: 'acp_live',
        type: 'permission.requested',
        payload: {
          requestId,
          title: input.title,
          toolCallId: input.toolCallId,
          options: input.options,
          tool: input.tool,
          risk: input.risk,
          description: input.description,
          target: input.target,
          scopeNote: null
        }
      },
      {
        origin: 'acp_live',
        type: 'permission.resolved',
        payload: { requestId, decision, resolvedAt: this.now().toISOString() }
      }
    ]);
  }

  private async handleRequestPermission(
    live: LiveSession,
    request: RequestPermissionRequest
  ): Promise<AcpPermissionDecision> {
    this.assertAcpSession(live, request.sessionId);
    const agent = this.currentAgent(live);
    const toolCall = request.toolCall;
    const kind = toolKindToAction(toolCall.kind);
    const targetPath = firstLocationPath(toolCall.locations);
    const resolved = targetPath ? path.resolve(live.workspaceRoot, targetPath) : live.workspaceRoot;
    const location = this.classifyPath(live, agent, resolved);
    const scopeDir = kind === 'terminal' ? resolved : path.dirname(resolved);
    const scopeKey = this.scopeKeyFor(kind, location, scopeDir);
    const options: PermissionOption[] = request.options.map((option) => ({
      optionId: option.optionId,
      name: option.name,
      kind: option.kind ?? null
    }));
    const allowOption =
      options.find((option) => option.kind === 'allow_once') ??
      options.find((option) => option.kind?.startsWith('allow')) ??
      null;
    const allowAlwaysOption =
      options.find((option) => option.kind === 'allow_always') ?? allowOption;
    const rejectOption = options.find((option) => option.kind?.startsWith('reject')) ?? null;
    const select = (option: PermissionOption | null): AcpPermissionDecision =>
      option
        ? { outcome: { outcome: 'selected', optionId: option.optionId } }
        : { outcome: { outcome: 'cancelled' } };
    const title =
      typeof toolCall.title === 'string' && toolCall.title.length > 0
        ? toolCall.title
        : '智能体请求权限';
    const toolName = typeof toolCall.name === 'string' && toolCall.name.length > 0 ? toolCall.name : 'tool';
    const risk: PermissionRisk = location === 'outside' ? 'outside' : kind;
    const description = `智能体请求${permissionRiskLabel(risk)}：${title}`;
    const autoInput = {
      title,
      toolCallId: toolCall.toolCallId,
      options,
      tool: toolName,
      risk,
      description,
      target: targetPath ?? live.workspaceRoot
    };
    const decision = decideToolAction(this.effectivePermissionMode(live), kind, location);
    if (decision === 'allow') {
      this.emitAutoPermission(live, autoInput, 'auto_allowed');
      return select(allowOption);
    }
    if (decision === 'deny') {
      this.emitAutoPermission(live, autoInput, 'auto_denied');
      return select(rejectOption);
    }
    if (this.broker.hasGrant(live.sessionId, scopeKey)) {
      this.emitAutoPermission(live, autoInput, 'auto_allowed');
      return select(allowOption);
    }
    if (options.length === 0) {
      this.emitAutoPermission(live, autoInput, 'auto_denied');
      return { outcome: { outcome: 'cancelled' } };
    }
    const result: PermissionPromptResult = await this.broker.request({
      sessionId: live.sessionId,
      tool: toolName,
      title,
      description,
      risk,
      target: targetPath ?? live.workspaceRoot,
      scopeKey,
      scopeNote: '选择“本会话始终允许”后，相同范围的请求在本会话内不再询问；应用重启或新会话后失效',
      toolCallId: toolCall.toolCallId,
      options
    });
    if (result.decision === 'cancelled') {
      return { outcome: { outcome: 'cancelled' } };
    }
    if (result.decision === 'allow_session') {
      if (location === 'outside') this.addApprovedRoot(live, scopeDir);
      return select(allowAlwaysOption);
    }
    if (result.decision === 'allow_once') {
      return select(allowOption);
    }
    return select(rejectOption);
  }

  private async handleReadTextFile(
    live: LiveSession,
    request: ReadTextFileRequest
  ): Promise<ReadTextFileResponse> {
    this.assertAcpSession(live, request.sessionId);
    const requestId = `fsr_${randomUUID()}`;
    const resolved = path.resolve(live.workspaceRoot, request.path);
    const scopeDir = path.dirname(resolved);
    const auth = await this.authorize(live, 'read', resolved, scopeDir, {
      tool: 'fs_read',
      title: `读取 ${request.path}`,
      description: '智能体请求读取工作区文件',
      target: request.path
    });
    if (auth.outcome === 'deny') {
      this.appendEvents(live, [
        {
          origin: 'acp_live',
          type: 'fs.read',
          payload: { requestId, path: request.path, status: 'denied', reason: auth.reason }
        }
      ]);
      throw new AcpHostError('fs_denied', `读取被拒绝：${request.path}`);
    }
    try {
      const response = await this.guardFor(live, auth.extraRoots).readTextFile(request);
      const line = typeof request.line === 'number' && request.line > 0 ? request.line : undefined;
      const limit = typeof request.limit === 'number' && request.limit > 0 ? request.limit : undefined;
      this.appendEvents(live, [
        {
          origin: 'acp_live',
          type: 'fs.read',
          payload: {
            requestId,
            path: request.path,
            status: 'allowed',
            ...(line !== undefined ? { line } : {}),
            ...(limit !== undefined ? { limit } : {}),
            bytes: Buffer.byteLength(response.content)
          }
        }
      ]);
      return response;
    } catch (error) {
      this.appendEvents(live, [
        {
          origin: 'acp_live',
          type: 'fs.read',
          payload: {
            requestId,
            path: request.path,
            status: 'denied',
            reason: describeError(error)
          }
        }
      ]);
      throw error instanceof AcpHostError
        ? error
        : new AcpHostError('fs_denied', describeError(error), { cause: error });
    }
  }

  private async handleWriteTextFile(
    live: LiveSession,
    request: WriteTextFileRequest
  ): Promise<void> {
    this.assertAcpSession(live, request.sessionId);
    const requestId = `fsw_${randomUUID()}`;
    const resolved = path.resolve(live.workspaceRoot, request.path);
    const scopeDir = path.dirname(resolved);
    const bytes = Buffer.byteLength(request.content);
    const auth = await this.authorize(live, 'write', resolved, scopeDir, {
      tool: 'fs_write',
      title: `写入 ${request.path}`,
      description: '智能体请求写入工作区文件',
      target: request.path
    });
    if (auth.outcome === 'deny') {
      this.appendEvents(live, [
        {
          origin: 'acp_live',
          type: 'fs.write',
          payload: { requestId, path: request.path, bytes, status: 'denied', reason: auth.reason }
        }
      ]);
      throw new AcpHostError('fs_denied', `写入被拒绝：${request.path}`);
    }
    try {
      await this.guardFor(live, auth.extraRoots).writeTextFile(request);
      this.appendEvents(live, [
        {
          origin: 'acp_live',
          type: 'fs.write',
          payload: { requestId, path: request.path, bytes, status: 'allowed' }
        }
      ]);
    } catch (error) {
      this.appendEvents(live, [
        {
          origin: 'acp_live',
          type: 'fs.write',
          payload: {
            requestId,
            path: request.path,
            bytes,
            status: 'denied',
            reason: describeError(error)
          }
        }
      ]);
      throw error instanceof AcpHostError
        ? error
        : new AcpHostError('fs_denied', describeError(error), { cause: error });
    }
  }

  private async handleCreateTerminal(
    live: LiveSession,
    request: CreateTerminalRequest
  ): Promise<CreateTerminalResponse> {
    this.assertAcpSession(live, request.sessionId);
    const args = request.args ?? [];
    const resolvedCwd = path.resolve(live.workspaceRoot, request.cwd ?? live.workspaceRoot);
    const commandLabel = [request.command, ...args].join(' ').slice(0, 200);
    const auth = await this.authorize(live, 'terminal', resolvedCwd, resolvedCwd, {
      tool: 'terminal',
      title: `运行命令 ${request.command}`,
      description: `智能体请求在终端执行：${commandLabel}`,
      target: resolvedCwd
    });
    if (auth.outcome === 'deny') {
      this.appendEvents(live, [
        {
          origin: 'acp_live',
          type: 'terminal.created',
          payload: {
            terminalId: `term_denied_${randomUUID()}`,
            command: request.command,
            args,
            cwd: resolvedCwd,
            status: 'denied',
            reason: auth.reason
          }
        }
      ]);
      throw new AcpHostError('terminal_failed', '终端执行被拒绝');
    }
    try {
      const manager = new AcpTerminalManager({
        pathGuard: this.guardFor(live, auth.extraRoots)
      });
      const response = await manager.create(request);
      live.terminalManagers.set(response.terminalId, manager);
      this.appendEvents(live, [
        {
          origin: 'acp_live',
          type: 'terminal.created',
          payload: {
            terminalId: response.terminalId,
            command: request.command,
            args,
            cwd: resolvedCwd,
            status: 'allowed'
          }
        }
      ]);
      return response;
    } catch (error) {
      this.appendEvents(live, [
        {
          origin: 'acp_live',
          type: 'terminal.created',
          payload: {
            terminalId: `term_denied_${randomUUID()}`,
            command: request.command,
            args,
            cwd: resolvedCwd,
            status: 'denied',
            reason: describeError(error)
          }
        }
      ]);
      throw error instanceof AcpHostError
        ? error
        : new AcpHostError('terminal_failed', describeError(error), { cause: error });
    }
  }

  private async handleTerminalOutput(
    live: LiveSession,
    request: TerminalOutputRequest
  ): Promise<TerminalOutputResponse> {
    this.assertAcpSession(live, request.sessionId);
    const manager = this.terminalManagerFor(live, request.terminalId);
    const response = await manager.output(request);
    const output =
      response.output.length > MAX_EVENT_OUTPUT_CHARS
        ? response.output.slice(0, MAX_EVENT_OUTPUT_CHARS)
        : response.output;
    const exitEvents =
      response.exitStatus && !live.terminalExited.has(request.terminalId)
        ? (live.terminalExited.add(request.terminalId),
          [
            this.terminalExitPayload(
              request.terminalId,
              response.exitStatus.exitCode ?? null,
              response.exitStatus.signal ?? null
            )
          ])
        : [];
    this.appendEvents(live, [
      {
        origin: 'acp_live',
        type: 'terminal.output',
        payload: {
          terminalId: request.terminalId,
          output,
          truncated: response.truncated || output.length < response.output.length
        }
      },
      ...exitEvents
    ]);
    return response;
  }

  private async handleWaitForExit(
    live: LiveSession,
    request: WaitForTerminalExitRequest
  ): Promise<WaitForTerminalExitResponse> {
    this.assertAcpSession(live, request.sessionId);
    const manager = this.terminalManagerFor(live, request.terminalId);
    const response = await manager.waitForExit(request);
    if (!live.terminalExited.has(request.terminalId)) {
      live.terminalExited.add(request.terminalId);
      this.appendEvents(live, [
        this.terminalExitPayload(request.terminalId, response.exitCode ?? null, response.signal ?? null)
      ]);
    }
    return response;
  }

  private async handleKillTerminal(live: LiveSession, request: KillTerminalRequest): Promise<void> {
    this.assertAcpSession(live, request.sessionId);
    const manager = this.terminalManagerFor(live, request.terminalId);
    await manager.kill(request);
    if (!live.terminalExited.has(request.terminalId)) {
      let exitStatus: { exitCode?: number | null; signal?: string | null } | null = null;
      try {
        const output = await manager.output(request);
        exitStatus = output.exitStatus ?? null;
      } catch {
        // Status unavailable; still close the running card.
      }
      live.terminalExited.add(request.terminalId);
      this.appendEvents(live, [
        this.terminalExitPayload(
          request.terminalId,
          exitStatus?.exitCode ?? null,
          exitStatus?.signal ?? null
        )
      ]);
    }
  }

  private async handleReleaseTerminal(
    live: LiveSession,
    request: ReleaseTerminalRequest
  ): Promise<void> {
    this.assertAcpSession(live, request.sessionId);
    const manager = this.terminalManagerFor(live, request.terminalId);
    let exitEvent: SessionEventInput | null = null;
    if (!live.terminalExited.has(request.terminalId)) {
      let exitStatus: { exitCode?: number | null; signal?: string | null } | null = null;
      try {
        const output = await manager.output(request);
        exitStatus = output.exitStatus ?? null;
      } catch {
        // Status unavailable; still close the running card.
      }
      live.terminalExited.add(request.terminalId);
      exitEvent = this.terminalExitPayload(
        request.terminalId,
        exitStatus?.exitCode ?? null,
        exitStatus?.signal ?? null
      );
    }
    try {
      await manager.release(request);
    } finally {
      live.terminalManagers.delete(request.terminalId);
      live.terminalExited.delete(request.terminalId);
      if (exitEvent) {
        this.appendEvents(live, [exitEvent]);
      }
    }
  }
}
