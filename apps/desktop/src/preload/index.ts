import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type {
  AgentCommandsOutput,
  AgentCreateInput,
  AppInfo,
  AgentDto,
  AgentModelsOutput,
  AgentPermissionMode,
  AgentUpdateInput,
  CheckUpdateOutput,
  CreateTaskInput,
  DraftCreateTaskInput,
  DraftCreateTaskOutput,
  DraftParseInput,
  DraftParseOutput,
  ExternalAgentInput,
  ExternalAgentLoginOutput,
  ExternalAgentLoginState,
  ExternalAgentOpenLoginUrlOutput,
  ExternalAgentOutput,
  ExternalAgentSetEnabledInput,
  ExternalAgentSetExecutablePathInput,
  ExternalAgentListOutput,
  ExternalAgentModelListOutput,
  ExternalAgentQuotaListOutput,
  FilesListWorkspaceInput,
  FilesListWorkspaceOutput,
  FilesOpenInput,
  FilesOpenOutput,
  FilesPickInput,
  FilesPickOutput,
  ExternalAgentRuntimeSettingsInput,
  ExternalAgentRuntimeSettingsOutput,
  InboxConvertInput,
  InboxConvertOutput,
  InboxFieldMapping,
  InboxItemDto,
  LlmStatus,
  McpAuditRecord,
  ModelPriceDto,
  ModelPriceInput,
  OnboardingCompleteInput,
  OnboardingState,
  PermissionDecision,
  ProjectDto,
  SessionCancelImportInput,
  SessionContextPackDto,
  SessionContextPackInput,
  SessionContinueInput,
  SessionContinueOutput,
  SessionDiscoverInput,
  SessionDiscoverOutput,
  SessionDto,
  SessionEditResendInput,
  SessionEventEnvelope,
  SessionImportInput,
  SessionImportOutput,
  SessionImportResultDto,
  SessionImportRunsInput,
  SessionImportRunsOutput,
  SessionManualImportInput,
  SessionSendInput,
  SessionStartInput,
  SessionStartWithContextPackInput,
  SessionUpdateInput,
  SourceDto,
  SourceSyncMode,
  SourceSyncOutput,
  SourceUpsertInput,
  TaskDto,
  TaskEventDto,
  TaskListFilter,
  TaskTransitionInput,
  TaskEditInput,
  UpdateDownloadOutput,
  UpdateEvent,
  UpdateInstallOutput,
  UpdatePreferences,
  UsageQueryInput,
  UsageSettingsDto,
  UsageSummaryOutput,
  UsageUpdateSettingsInput,
  WindowCloseResponse,
  WorkspaceChangedEvent
} from '@cotask/core';

export interface WidgetBridgeState {
  x?: number;
  y?: number;
  displayId?: number;
  alpha: number;
  windowOpacity: number;
  folded: boolean;
  privacy: boolean;
  clickThrough: boolean;
  alwaysOnTop: boolean;
}

export interface WidgetOpenTarget {
  taskId?: string;
  sessionId?: string;
}

export type AppearanceMode = 'light' | 'dark' | 'system';
export type AppearanceAccent = 'jade' | 'amber' | 'ink' | 'crimson' | 'violet';

export interface AppearanceState {
  mode: AppearanceMode;
  accent: AppearanceAccent;
}

export interface AppearancePatch {
  mode?: AppearanceMode;
  accent?: AppearanceAccent;
}

export interface SystemStatus {
  status: 'ready' | 'readonly' | 'unavailable';
  readonly: boolean;
  message: string | null;
}

export type { AgentPermissionMode, PermissionDecision };

type IpcResult<T> =
  | {
      ok: true;
      data: T;
    }
  | {
      ok: false;
      error: { code: string; message: string; details?: Record<string, unknown> };
    };

const CHANNELS = {
  appearanceGet: 'appearance:get',
  appearanceSet: 'appearance:set',
  appearanceChanged: 'appearance:changed',
  onboardingGet: 'onboarding:get',
  onboardingComplete: 'onboarding:complete',
  systemGetStatus: 'system:get-status',
  systemGetAppInfo: 'system:get-app-info',
  systemGetUpdatePreferences: 'system:get-update-preferences',
  systemSetUpdatePreferences: 'system:set-update-preferences',
  systemCheckUpdate: 'system:check-update',
  systemDownloadUpdate: 'system:download-update',
  systemInstallUpdate: 'system:install-update',
  systemUpdateEvent: 'system:update-event',
  windowCloseRequest: 'window:close-request',
  windowCloseRespond: 'window:close-respond',
  tasksList: 'tasks:list',
  tasksGet: 'tasks:get',
  tasksCreate: 'tasks:create',
  tasksTransition: 'tasks:transition',
  tasksUpdate: 'tasks:update',
  projectsList: 'projects:list',
  agentsList: 'agents:list',
  agentsCreate: 'agents:create',
  agentsUpdate: 'agents:update',
  agentsProbe: 'agents:probe',
  agentsModels: 'agents:models',
  agentsCommands: 'agents:commands',
  filesListWorkspace: 'files:list-workspace',
  filesPick: 'files:pick',
  filesOpen: 'files:open',
  externalAgentsList: 'external-agents:list',
  externalAgentsDetect: 'external-agents:detect',
  externalAgentsCheckUpdates: 'external-agents:check-updates',
  externalAgentsSetEnabled: 'external-agents:set-enabled',
  externalAgentsSetExecutablePath: 'external-agents:set-executable-path',
  externalAgentsResetExecutablePath: 'external-agents:reset-executable-path',
  externalAgentsVerify: 'external-agents:verify',
  externalAgentsListModels: 'external-agents:list-models',
  externalAgentsGetQuotas: 'external-agents:get-quotas',
  externalAgentsGetRuntimeSettings: 'external-agents:get-runtime-settings',
  externalAgentsSetRuntimeSettings: 'external-agents:set-runtime-settings',
  externalAgentsCheckLogin: 'external-agents:check-login',
  externalAgentsStartLogin: 'external-agents:start-login',
  externalAgentsCancelLogin: 'external-agents:cancel-login',
  externalAgentsGetLoginState: 'external-agents:get-login-state',
  externalAgentsLogout: 'external-agents:logout',
  externalAgentsOpenLoginUrl: 'external-agents:open-login-url',
  externalAgentsLoginEvent: 'external-agents:login-event',
  sessionsList: 'sessions:list',
  sessionsGet: 'sessions:get',
  sessionsStart: 'sessions:start',
  sessionsUpdate: 'sessions:update',
  sessionsDelete: 'sessions:delete',
  sessionsSend: 'sessions:send',
  sessionsEditResend: 'sessions:edit-resend',
  sessionsCancel: 'sessions:cancel',
  sessionsRecover: 'sessions:recover',
  sessionsRespondPermission: 'sessions:respond-permission',
  sessionsDiscover: 'sessions:discover',
  sessionsImport: 'sessions:import',
  sessionsImportRuns: 'sessions:import-runs',
  sessionsCancelImport: 'sessions:cancel-import',
  sessionsRemoveImported: 'sessions:remove-imported',
  sessionsContinue: 'sessions:continue',
  sessionsManualImport: 'sessions:manual-import',
  sessionsGenerateContextPack: 'sessions:generate-context-pack',
  sessionsStartWithContextPack: 'sessions:start-with-context-pack',
  proactiveList: 'proactive:list',
  proactiveConfirm: 'proactive:confirm',
  proactiveReject: 'proactive:reject',
  proactiveUndo: 'proactive:undo',
  draftParse: 'draft:parse',
  draftCreateTask: 'draft:create-task',
  llmGetStatus: 'llm:get-status',
  usageGetSummary: 'usage:get-summary',
  usageExportCsv: 'usage:export-csv',
  usagePricesList: 'usage:prices-list',
  usagePricesUpsert: 'usage:prices-upsert',
  usagePricesRemove: 'usage:prices-remove',
  usagePricesAddSamples: 'usage:prices-add-samples',
  usagePricesExport: 'usage:prices-export',
  usagePricesImport: 'usage:prices-import',
  usageClear: 'usage:clear',
  usageGetSettings: 'usage:get-settings',
  usageUpdateSettings: 'usage:update-settings',
  sourcesList: 'sources:list',
  sourcesUpsert: 'sources:upsert',
  sourcesTest: 'sources:test',
  sourcesZentaoLogin: 'sources:zentaoLogin',
  sourcesSync: 'sources:sync',
  sourcesPause: 'sources:pause',
  sourcesResume: 'sources:resume',
  sourcesUpdateFieldMapping: 'sources:update-field-mapping',
  inboxList: 'inbox:list',
  inboxConvert: 'inbox:convert',
  inboxIgnore: 'inbox:ignore',
  inboxRestore: 'inbox:restore',
  sessionEvent: 'session:event',
  workspaceChanged: 'workspace:changed',
  appNavigate: 'app:navigate'
} as const;

type IpcBridgeError = Error & { code?: string; details?: Record<string, unknown> };

async function invoke<T>(channel: string, input?: unknown): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, input)) as IpcResult<T>;
  if (!result.ok) {
    const error = new Error(result.error.message) as IpcBridgeError;
    error.code = result.error.code;
    if (result.error.details !== undefined) error.details = result.error.details;
    throw error;
  }
  return result.data;
}

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void => {
    listener(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const appearance = Object.freeze({
  get: (): Promise<AppearanceState> => invoke<AppearanceState>(CHANNELS.appearanceGet, undefined),
  set: (patch: AppearancePatch): Promise<AppearanceState> =>
    invoke<AppearanceState>(CHANNELS.appearanceSet, patch),
  onChanged: (listener: (state: AppearanceState) => void): (() => void) =>
    subscribe<AppearanceState>(CHANNELS.appearanceChanged, listener)
});

const onboarding = Object.freeze({
  get: (): Promise<OnboardingState> => invoke<OnboardingState>(CHANNELS.onboardingGet, undefined),
  complete: (input: OnboardingCompleteInput): Promise<OnboardingState> =>
    invoke<OnboardingState>(CHANNELS.onboardingComplete, input)
});

const system = Object.freeze({
  getStatus: (): Promise<SystemStatus> => invoke<SystemStatus>(CHANNELS.systemGetStatus, undefined),
  getAppInfo: (): Promise<AppInfo> => invoke<AppInfo>(CHANNELS.systemGetAppInfo, undefined),
  getUpdatePreferences: (): Promise<UpdatePreferences> =>
    invoke<UpdatePreferences>(CHANNELS.systemGetUpdatePreferences, undefined),
  setUpdatePreferences: (input: UpdatePreferences): Promise<UpdatePreferences> =>
    invoke<UpdatePreferences>(CHANNELS.systemSetUpdatePreferences, input),
  checkUpdate: (): Promise<CheckUpdateOutput> =>
    invoke<CheckUpdateOutput>(CHANNELS.systemCheckUpdate, undefined),
  downloadUpdate: (): Promise<UpdateDownloadOutput> =>
    invoke<UpdateDownloadOutput>(CHANNELS.systemDownloadUpdate, undefined),
  installUpdate: (): Promise<UpdateInstallOutput> =>
    invoke<UpdateInstallOutput>(CHANNELS.systemInstallUpdate, undefined),
  onUpdateEvent: (listener: (event: UpdateEvent) => void): (() => void) =>
    subscribe<UpdateEvent>(CHANNELS.systemUpdateEvent, listener),
  onNavigate: (listener: (path: string) => void): (() => void) =>
    subscribe<string>(CHANNELS.appNavigate, (path) => {
      if (typeof path === 'string' && path.startsWith('/')) {
        listener(path);
      }
    })
});

const tasks = Object.freeze({
  list: (input?: TaskListFilter): Promise<{ tasks: TaskDto[] }> =>
    invoke<{ tasks: TaskDto[] }>(CHANNELS.tasksList, input),
  get: (input: { taskId: string }): Promise<{ task: TaskDto; events: TaskEventDto[] }> =>
    invoke<{ task: TaskDto; events: TaskEventDto[] }>(CHANNELS.tasksGet, input),
  create: (input: CreateTaskInput): Promise<{ task: TaskDto }> =>
    invoke<{ task: TaskDto }>(CHANNELS.tasksCreate, input),
  transition: (input: TaskTransitionInput): Promise<{ task: TaskDto }> =>
    invoke<{ task: TaskDto }>(CHANNELS.tasksTransition, input),
  update: (input: TaskEditInput): Promise<{ task: TaskDto }> =>
    invoke<{ task: TaskDto }>(CHANNELS.tasksUpdate, input)
});

const projects = Object.freeze({
  list: (): Promise<{ projects: ProjectDto[] }> =>
    invoke<{ projects: ProjectDto[] }>(CHANNELS.projectsList, undefined)
});

const agents = Object.freeze({
  list: (): Promise<{ agents: AgentDto[] }> => invoke<{ agents: AgentDto[] }>(CHANNELS.agentsList, undefined),
  create: (input: AgentCreateInput): Promise<{ agent: AgentDto }> =>
    invoke<{ agent: AgentDto }>(CHANNELS.agentsCreate, input),
  update: (input: AgentUpdateInput): Promise<{ agent: AgentDto }> =>
    invoke<{ agent: AgentDto }>(CHANNELS.agentsUpdate, input),
  probe: (input: { agentId: string }): Promise<{ agent: AgentDto }> =>
    invoke<{ agent: AgentDto }>(CHANNELS.agentsProbe, input),
  models: (input: { agentId: string }): Promise<AgentModelsOutput> =>
    invoke<AgentModelsOutput>(CHANNELS.agentsModels, input),
  commands: (input: { agentId: string }): Promise<AgentCommandsOutput> =>
    invoke<AgentCommandsOutput>(CHANNELS.agentsCommands, input)
});

const externalAgents = Object.freeze({
  list: (): Promise<ExternalAgentListOutput> =>
    invoke<ExternalAgentListOutput>(CHANNELS.externalAgentsList, undefined),
  detect: (input: ExternalAgentInput): Promise<ExternalAgentOutput> =>
    invoke<ExternalAgentOutput>(CHANNELS.externalAgentsDetect, input),
  checkUpdates: (input: ExternalAgentInput): Promise<ExternalAgentOutput> =>
    invoke<ExternalAgentOutput>(CHANNELS.externalAgentsCheckUpdates, input),
  setEnabled: (input: ExternalAgentSetEnabledInput): Promise<ExternalAgentOutput> =>
    invoke<ExternalAgentOutput>(CHANNELS.externalAgentsSetEnabled, input),
  setExecutablePath: (input: ExternalAgentSetExecutablePathInput): Promise<ExternalAgentOutput> =>
    invoke<ExternalAgentOutput>(CHANNELS.externalAgentsSetExecutablePath, input),
  resetExecutablePath: (input: ExternalAgentInput): Promise<ExternalAgentOutput> =>
    invoke<ExternalAgentOutput>(CHANNELS.externalAgentsResetExecutablePath, input),
  verify: (input: ExternalAgentInput): Promise<ExternalAgentOutput> =>
    invoke<ExternalAgentOutput>(CHANNELS.externalAgentsVerify, input),
  listModels: (input: ExternalAgentInput): Promise<ExternalAgentModelListOutput> =>
    invoke<ExternalAgentModelListOutput>(CHANNELS.externalAgentsListModels, input),
  getQuotas: (): Promise<ExternalAgentQuotaListOutput> =>
    invoke<ExternalAgentQuotaListOutput>(CHANNELS.externalAgentsGetQuotas, undefined),
  getRuntimeSettings: (input: ExternalAgentInput): Promise<ExternalAgentRuntimeSettingsOutput> =>
    invoke<ExternalAgentRuntimeSettingsOutput>(CHANNELS.externalAgentsGetRuntimeSettings, input),
  setRuntimeSettings: (
    input: ExternalAgentRuntimeSettingsInput
  ): Promise<ExternalAgentRuntimeSettingsOutput> =>
    invoke<ExternalAgentRuntimeSettingsOutput>(CHANNELS.externalAgentsSetRuntimeSettings, input),
  checkLogin: (input: ExternalAgentInput): Promise<ExternalAgentOutput> =>
    invoke<ExternalAgentOutput>(CHANNELS.externalAgentsCheckLogin, input),
  startLogin: (input: ExternalAgentInput): Promise<ExternalAgentLoginOutput> =>
    invoke<ExternalAgentLoginOutput>(CHANNELS.externalAgentsStartLogin, input),
  cancelLogin: (input: ExternalAgentInput): Promise<ExternalAgentLoginOutput> =>
    invoke<ExternalAgentLoginOutput>(CHANNELS.externalAgentsCancelLogin, input),
  getLoginState: (input: ExternalAgentInput): Promise<ExternalAgentLoginOutput> =>
    invoke<ExternalAgentLoginOutput>(CHANNELS.externalAgentsGetLoginState, input),
  logout: (input: ExternalAgentInput): Promise<ExternalAgentOutput> =>
    invoke<ExternalAgentOutput>(CHANNELS.externalAgentsLogout, input),
  openLoginUrl: (input: ExternalAgentInput): Promise<ExternalAgentOpenLoginUrlOutput> =>
    invoke<ExternalAgentOpenLoginUrlOutput>(CHANNELS.externalAgentsOpenLoginUrl, input),
  onLoginEvent: (listener: (state: ExternalAgentLoginState) => void): (() => void) =>
    subscribe<ExternalAgentLoginState>(CHANNELS.externalAgentsLoginEvent, listener)
});

const sessions = Object.freeze({
  list: (): Promise<{ sessions: SessionDto[] }> =>
    invoke<{ sessions: SessionDto[] }>(CHANNELS.sessionsList, undefined),
  get: (input: { sessionId: string }): Promise<{ session: SessionDto; events: SessionEventEnvelope[] }> =>
    invoke<{ session: SessionDto; events: SessionEventEnvelope[] }>(CHANNELS.sessionsGet, input),
  start: (input: SessionStartInput): Promise<{ session: SessionDto }> =>
    invoke<{ session: SessionDto }>(CHANNELS.sessionsStart, input),
  update: (input: SessionUpdateInput): Promise<{ session: SessionDto }> =>
    invoke<{ session: SessionDto }>(CHANNELS.sessionsUpdate, input),
  remove: (input: { sessionId: string }): Promise<{ deleted: true }> =>
    invoke<{ deleted: true }>(CHANNELS.sessionsDelete, input),
  send: (input: SessionSendInput): Promise<{ session: SessionDto }> =>
    invoke<{ session: SessionDto }>(CHANNELS.sessionsSend, input),
  editResend: (input: SessionEditResendInput): Promise<{ session: SessionDto }> =>
    invoke<{ session: SessionDto }>(CHANNELS.sessionsEditResend, input),
  cancel: (input: { sessionId: string }): Promise<{ session: SessionDto }> =>
    invoke<{ session: SessionDto }>(CHANNELS.sessionsCancel, input),
  recover: (input: { sessionId: string }): Promise<{ session: SessionDto }> =>
    invoke<{ session: SessionDto }>(CHANNELS.sessionsRecover, input),
  respondPermission: (input: {
    sessionId: string;
    requestId: string;
    decision: PermissionDecision;
  }): Promise<{ session: SessionDto }> =>
    invoke<{ session: SessionDto }>(CHANNELS.sessionsRespondPermission, input),
  discover: (input: SessionDiscoverInput): Promise<SessionDiscoverOutput> =>
    invoke<SessionDiscoverOutput>(CHANNELS.sessionsDiscover, input),
  importSelected: (input: SessionImportInput): Promise<SessionImportOutput> =>
    invoke<SessionImportOutput>(CHANNELS.sessionsImport, input),
  importRuns: (input?: SessionImportRunsInput): Promise<SessionImportRunsOutput> =>
    invoke<SessionImportRunsOutput>(CHANNELS.sessionsImportRuns, input ?? {}),
  cancelImport: (input: SessionCancelImportInput): Promise<{ cancelled: boolean }> =>
    invoke<{ cancelled: boolean }>(CHANNELS.sessionsCancelImport, input),
  removeImported: (input: { sessionId: string }): Promise<{ removed: boolean; sessionId: string }> =>
    invoke<{ removed: boolean; sessionId: string }>(CHANNELS.sessionsRemoveImported, input),
  continueSession: (input: SessionContinueInput): Promise<SessionContinueOutput> =>
    invoke<SessionContinueOutput>(CHANNELS.sessionsContinue, input),
  manualImportSession: (input: SessionManualImportInput): Promise<{ result: SessionImportResultDto }> =>
    invoke<{ result: SessionImportResultDto }>(CHANNELS.sessionsManualImport, input),
  generateContextPack: (input: SessionContextPackInput): Promise<{ pack: SessionContextPackDto }> =>
    invoke<{ pack: SessionContextPackDto }>(CHANNELS.sessionsGenerateContextPack, input),
  startWithContextPack: (input: SessionStartWithContextPackInput): Promise<{ session: SessionDto }> =>
    invoke<{ session: SessionDto }>(CHANNELS.sessionsStartWithContextPack, input),
  onEvent: (listener: (envelope: SessionEventEnvelope) => void): (() => void) =>
    subscribe<SessionEventEnvelope>(CHANNELS.sessionEvent, listener)
});

const proactive = Object.freeze({
  list: (): Promise<{ records: McpAuditRecord[] }> =>
    invoke<{ records: McpAuditRecord[] }>(CHANNELS.proactiveList, undefined),
  confirm: (input: { auditId: string }): Promise<{ record: McpAuditRecord; task: TaskDto | null }> =>
    invoke<{ record: McpAuditRecord; task: TaskDto | null }>(CHANNELS.proactiveConfirm, input),
  reject: (input: { auditId: string }): Promise<{ record: McpAuditRecord }> =>
    invoke<{ record: McpAuditRecord }>(CHANNELS.proactiveReject, input),
  undo: (input: { auditId: string }): Promise<{ record: McpAuditRecord }> =>
    invoke<{ record: McpAuditRecord }>(CHANNELS.proactiveUndo, input)
});

const drafts = Object.freeze({
  parse: (input: DraftParseInput): Promise<DraftParseOutput> =>
    invoke<DraftParseOutput>(CHANNELS.draftParse, input),
  createTask: (input: DraftCreateTaskInput): Promise<DraftCreateTaskOutput> =>
    invoke<DraftCreateTaskOutput>(CHANNELS.draftCreateTask, input)
});

const llm = Object.freeze({
  getStatus: (): Promise<LlmStatus> => invoke<LlmStatus>(CHANNELS.llmGetStatus, undefined)
});

const usage = Object.freeze({
  getSummary: (input: UsageQueryInput): Promise<UsageSummaryOutput> =>
    invoke<UsageSummaryOutput>(CHANNELS.usageGetSummary, input),
  exportCsv: (input: UsageQueryInput): Promise<{ filename: string; csv: string; notice: string; rowCount: number }> =>
    invoke<{ filename: string; csv: string; notice: string; rowCount: number }>(CHANNELS.usageExportCsv, input),
  pricesList: (): Promise<{ prices: ModelPriceDto[] }> =>
    invoke<{ prices: ModelPriceDto[] }>(CHANNELS.usagePricesList, undefined),
  pricesUpsert: (input: ModelPriceInput): Promise<{ price: ModelPriceDto; prices: ModelPriceDto[] }> =>
    invoke<{ price: ModelPriceDto; prices: ModelPriceDto[] }>(CHANNELS.usagePricesUpsert, input),
  pricesRemove: (input: { id: string }): Promise<{ removed: boolean; prices: ModelPriceDto[] }> =>
    invoke<{ removed: boolean; prices: ModelPriceDto[] }>(CHANNELS.usagePricesRemove, input),
  pricesAddSamples: (): Promise<{ added: number; prices: ModelPriceDto[] }> =>
    invoke<{ added: number; prices: ModelPriceDto[] }>(CHANNELS.usagePricesAddSamples, undefined),
  pricesExport: (): Promise<{ filename: string; json: string; notice: string }> =>
    invoke<{ filename: string; json: string; notice: string }>(CHANNELS.usagePricesExport, undefined),
  pricesImport: (input: { json: string }): Promise<{ imported: number; skipped: number; prices: ModelPriceDto[] }> =>
    invoke<{ imported: number; skipped: number; prices: ModelPriceDto[] }>(CHANNELS.usagePricesImport, input),
  clear: (input: { confirm: true }): Promise<{ deleted: number; remaining: number }> =>
    invoke<{ deleted: number; remaining: number }>(CHANNELS.usageClear, input),
  getSettings: (): Promise<{ settings: UsageSettingsDto }> =>
    invoke<{ settings: UsageSettingsDto }>(CHANNELS.usageGetSettings, undefined),
  updateSettings: (input: UsageUpdateSettingsInput): Promise<{ settings: UsageSettingsDto; pruned: number }> =>
    invoke<{ settings: UsageSettingsDto; pruned: number }>(CHANNELS.usageUpdateSettings, input)
});

const sources = Object.freeze({
  list: (): Promise<{ sources: SourceDto[] }> =>
    invoke<{ sources: SourceDto[] }>(CHANNELS.sourcesList, undefined),
  upsert: (input: SourceUpsertInput): Promise<{ source: SourceDto }> =>
    invoke<{ source: SourceDto }>(CHANNELS.sourcesUpsert, input),
  test: (input: { sourceId: string }): Promise<{ ok: boolean; message?: string }> =>
    invoke<{ ok: boolean; message?: string }>(CHANNELS.sourcesTest, input),
  zentaoLogin: (input: { sourceId: string; account: string; password: string }): Promise<{ ok: true }> =>
    invoke<{ ok: true }>(CHANNELS.sourcesZentaoLogin, input),
  sync: (input: { sourceId: string; mode?: SourceSyncMode }): Promise<SourceSyncOutput> =>
    invoke<SourceSyncOutput>(CHANNELS.sourcesSync, input),
  pause: (input: { sourceId: string }): Promise<{ source: SourceDto }> =>
    invoke<{ source: SourceDto }>(CHANNELS.sourcesPause, input),
  resume: (input: { sourceId: string }): Promise<{ source: SourceDto }> =>
    invoke<{ source: SourceDto }>(CHANNELS.sourcesResume, input),
  updateFieldMapping: (input: {
    sourceId: string;
    fieldMapping: InboxFieldMapping;
  }): Promise<{ source: SourceDto; remappedItems: number }> =>
    invoke<{ source: SourceDto; remappedItems: number }>(CHANNELS.sourcesUpdateFieldMapping, input)
});

const inbox = Object.freeze({
  list: (input?: { sourceId?: string; includeIgnored?: boolean }): Promise<{ items: InboxItemDto[] }> =>
    invoke<{ items: InboxItemDto[] }>(CHANNELS.inboxList, input),
  convert: (input: InboxConvertInput): Promise<InboxConvertOutput> =>
    invoke<InboxConvertOutput>(CHANNELS.inboxConvert, input),
  ignore: (input: { itemId: string }): Promise<{ item: InboxItemDto }> =>
    invoke<{ item: InboxItemDto }>(CHANNELS.inboxIgnore, input),
  restore: (input: { itemId: string }): Promise<{ item: InboxItemDto }> =>
    invoke<{ item: InboxItemDto }>(CHANNELS.inboxRestore, input)
});

const workspace = Object.freeze({
  onChanged: (listener: (event: WorkspaceChangedEvent) => void): (() => void) =>
    subscribe<WorkspaceChangedEvent>(CHANNELS.workspaceChanged, listener)
});

const windowClose = Object.freeze({
  onRequest: (listener: () => void): (() => void) =>
    subscribe<null>(CHANNELS.windowCloseRequest, () => listener()),
  respond: (response: WindowCloseResponse): Promise<WindowCloseResponse> =>
    invoke<WindowCloseResponse>(CHANNELS.windowCloseRespond, response)
});

const files = Object.freeze({
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  listWorkspace: (input: FilesListWorkspaceInput): Promise<FilesListWorkspaceOutput> =>
    invoke<FilesListWorkspaceOutput>(CHANNELS.filesListWorkspace, input),
  pick: (input: FilesPickInput): Promise<FilesPickOutput> =>
    invoke<FilesPickOutput>(CHANNELS.filesPick, input),
  open: (input: FilesOpenInput): Promise<FilesOpenOutput> =>
    invoke<FilesOpenOutput>(CHANNELS.filesOpen, input)
});

const widget = Object.freeze({
  getState: (): Promise<WidgetBridgeState> => ipcRenderer.invoke('widget:get-state') as Promise<WidgetBridgeState>,
  setFolded: (folded: boolean): void => {
    ipcRenderer.send('widget:set-folded', folded);
  },
  setPrivacy: (privacy: boolean): void => {
    ipcRenderer.send('widget:set-privacy', privacy);
  },
  setClickThrough: (enabled: boolean): void => {
    ipcRenderer.send('widget:set-click-through', enabled);
  },
  setAlpha: (alpha: number): void => {
    ipcRenderer.send('widget:set-alpha', alpha);
  },
  setWindowOpacity: (opacity: number): void => {
    ipcRenderer.send('widget:set-window-opacity', opacity);
  },
  setAlwaysOnTop: (enabled: boolean): void => {
    ipcRenderer.send('widget:set-always-on-top', enabled);
  },
  hide: (): void => {
    ipcRenderer.send('widget:hide');
  },
  openTask: (target: WidgetOpenTarget): void => {
    const payload: WidgetOpenTarget = {};
    if (typeof target.taskId === 'string') payload.taskId = target.taskId;
    if (typeof target.sessionId === 'string') payload.sessionId = target.sessionId;
    ipcRenderer.send('widget:open-task', payload);
  },
  restore: (): void => {
    ipcRenderer.send('widget:restore');
  },
  onState: (listener: (state: WidgetBridgeState) => void): (() => void) =>
    subscribe<WidgetBridgeState>('widget:state', listener)
});

const api = Object.freeze({
  platform: process.platform,
  versions: Object.freeze({
    electron: process.versions.electron,
    chrome: process.versions.chrome
  }),
  widget,
  appearance,
  onboarding,
  system,
  tasks,
  projects,
  agents,
  externalAgents,
  sessions,
  proactive,
  drafts,
  llm,
  usage,
  sources,
  inbox,
  workspace,
  windowClose,
  files
});

contextBridge.exposeInMainWorld('api', api);
