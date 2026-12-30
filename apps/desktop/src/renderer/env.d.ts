import type {
  AgentCommandsOutput,
  AgentCreateInput,
  AgentDto,
  AgentModelsOutput,
  AgentUpdateInput,
  AppInfo,
  AppearancePatch,
  AppearanceState,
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
  SessionAttachmentInput,
  SessionCancelImportInput,
  SessionContextPackDto,
  SessionContextPackInput,
  SessionContinueInput,
  SessionContinueOutput,
  SessionDiscoverInput,
  SessionDiscoverOutput,
  SessionDto,
  SessionEventEnvelope,
  SessionImportInput,
  SessionImportOutput,
  SessionStartInput,
  SessionStartWithContextPackInput,
  SessionImportResultDto,
  SessionUpdateInput,
  SessionImportRunsInput,
  SessionImportRunsOutput,
  SessionManualImportInput,
  SourceDto,
  SourceSyncMode,
  SourceSyncOutput,
  SourceUpsertInput,
  SystemStatus,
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

export {};

declare global {
  interface WidgetBridgeState {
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

  interface WidgetOpenTarget {
    taskId?: string;
    sessionId?: string;
  }

  interface CotaskWidgetBridge {
    getState(): Promise<WidgetBridgeState>;
    setFolded(folded: boolean): void;
    setPrivacy(privacy: boolean): void;
    setClickThrough(enabled: boolean): void;
    setAlpha(alpha: number): void;
    setWindowOpacity(opacity: number): void;
    setAlwaysOnTop(enabled: boolean): void;
    hide(): void;
    openTask(target: WidgetOpenTarget): void;
    restore(): void;
    onState(listener: (state: WidgetBridgeState) => void): () => void;
  }

  interface CotaskAppearanceBridge {
    get(): Promise<AppearanceState>;
    set(patch: AppearancePatch): Promise<AppearanceState>;
    onChanged(listener: (state: AppearanceState) => void): () => void;
  }

  interface CotaskOnboardingBridge {
    get(): Promise<OnboardingState>;
    complete(input: OnboardingCompleteInput): Promise<OnboardingState>;
  }

  interface CotaskSystemBridge {
    getStatus(): Promise<SystemStatus>;
    getAppInfo(): Promise<AppInfo>;
    getUpdatePreferences(): Promise<UpdatePreferences>;
    setUpdatePreferences(input: UpdatePreferences): Promise<UpdatePreferences>;
    checkUpdate(): Promise<CheckUpdateOutput>;
    downloadUpdate(): Promise<UpdateDownloadOutput>;
    installUpdate(): Promise<UpdateInstallOutput>;
    onUpdateEvent(listener: (event: UpdateEvent) => void): () => void;
    onNavigate(listener: (path: string) => void): () => void;
  }

  interface CotaskTasksBridge {
    list(input?: TaskListFilter): Promise<{ tasks: TaskDto[] }>;
    get(input: { taskId: string }): Promise<{ task: TaskDto; events: TaskEventDto[] }>;
    create(input: CreateTaskInput): Promise<{ task: TaskDto }>;
    transition(input: TaskTransitionInput): Promise<{ task: TaskDto }>;
    update(input: TaskEditInput): Promise<{ task: TaskDto }>;
  }

  interface CotaskProjectsBridge {
    list(): Promise<{ projects: ProjectDto[] }>;
  }

  interface CotaskAgentsBridge {
    list(): Promise<{ agents: AgentDto[] }>;
    create(input: AgentCreateInput): Promise<{ agent: AgentDto }>;
    update(input: AgentUpdateInput): Promise<{ agent: AgentDto }>;
    probe(input: { agentId: string }): Promise<{ agent: AgentDto }>;
    models(input: { agentId: string }): Promise<AgentModelsOutput>;
    commands(input: { agentId: string }): Promise<AgentCommandsOutput>;
  }

  interface CotaskExternalAgentsBridge {
    list(): Promise<ExternalAgentListOutput>;
    detect(input: ExternalAgentInput): Promise<ExternalAgentOutput>;
    checkUpdates(input: ExternalAgentInput): Promise<ExternalAgentOutput>;
    setEnabled(input: ExternalAgentSetEnabledInput): Promise<ExternalAgentOutput>;
    setExecutablePath(input: ExternalAgentSetExecutablePathInput): Promise<ExternalAgentOutput>;
    resetExecutablePath(input: ExternalAgentInput): Promise<ExternalAgentOutput>;
    verify(input: ExternalAgentInput): Promise<ExternalAgentOutput>;
    listModels(input: ExternalAgentInput): Promise<ExternalAgentModelListOutput>;
    getQuotas(): Promise<ExternalAgentQuotaListOutput>;
    getRuntimeSettings(input: ExternalAgentInput): Promise<ExternalAgentRuntimeSettingsOutput>;
    setRuntimeSettings(input: ExternalAgentRuntimeSettingsInput): Promise<ExternalAgentRuntimeSettingsOutput>;
    checkLogin(input: ExternalAgentInput): Promise<ExternalAgentOutput>;
    startLogin(input: ExternalAgentInput): Promise<ExternalAgentLoginOutput>;
    cancelLogin(input: ExternalAgentInput): Promise<ExternalAgentLoginOutput>;
    getLoginState(input: ExternalAgentInput): Promise<ExternalAgentLoginOutput>;
    logout(input: ExternalAgentInput): Promise<ExternalAgentOutput>;
    openLoginUrl(input: ExternalAgentInput): Promise<ExternalAgentOpenLoginUrlOutput>;
    onLoginEvent(listener: (state: ExternalAgentLoginState) => void): () => void;
  }

  interface CotaskSessionsBridge {
    list(): Promise<{ sessions: SessionDto[] }>;
    get(input: { sessionId: string }): Promise<{ session: SessionDto; events: SessionEventEnvelope[] }>;
    start(input: SessionStartInput): Promise<{ session: SessionDto }>;
    update(input: SessionUpdateInput): Promise<{ session: SessionDto }>;
    remove(input: { sessionId: string }): Promise<{ deleted: true }>;
    send(input: { sessionId: string; text: string; attachments?: SessionAttachmentInput[] }): Promise<{ session: SessionDto }>;
    editResend(input: {
      sessionId: string;
      userMessageOrdinal: number;
      text: string;
      attachments?: SessionAttachmentInput[];
    }): Promise<{ session: SessionDto }>;
    cancel(input: { sessionId: string }): Promise<{ session: SessionDto }>;
    recover(input: { sessionId: string }): Promise<{ session: SessionDto }>;
    respondPermission(input: {
      sessionId: string;
      requestId: string;
      decision: PermissionDecision;
    }): Promise<{ session: SessionDto }>;
    discover(input: SessionDiscoverInput): Promise<SessionDiscoverOutput>;
    importSelected(input: SessionImportInput): Promise<SessionImportOutput>;
    importRuns(input?: SessionImportRunsInput): Promise<SessionImportRunsOutput>;
    cancelImport(input: SessionCancelImportInput): Promise<{ cancelled: boolean }>;
    removeImported(input: { sessionId: string }): Promise<{ removed: boolean; sessionId: string }>;
    continueSession(input: SessionContinueInput): Promise<SessionContinueOutput>;
    manualImportSession(input: SessionManualImportInput): Promise<{ result: SessionImportResultDto }>;
    generateContextPack(input: SessionContextPackInput): Promise<{ pack: SessionContextPackDto }>;
    startWithContextPack(input: SessionStartWithContextPackInput): Promise<{ session: SessionDto }>;
    onEvent(listener: (envelope: SessionEventEnvelope) => void): () => void;
  }

  interface CotaskProactiveBridge {
    list(): Promise<{ records: McpAuditRecord[] }>;
    confirm(input: { auditId: string }): Promise<{ record: McpAuditRecord; task: TaskDto | null }>;
    reject(input: { auditId: string }): Promise<{ record: McpAuditRecord }>;
    undo(input: { auditId: string }): Promise<{ record: McpAuditRecord }>;
  }

  interface CotaskDraftsBridge {
    parse(input: DraftParseInput): Promise<DraftParseOutput>;
    createTask(input: DraftCreateTaskInput): Promise<DraftCreateTaskOutput>;
  }

  interface CotaskLlmBridge {
    getStatus(): Promise<LlmStatus>;
  }

  interface CotaskUsageBridge {
    getSummary(input: UsageQueryInput): Promise<UsageSummaryOutput>;
    exportCsv(input: UsageQueryInput): Promise<{ filename: string; csv: string; notice: string; rowCount: number }>;
    pricesList(): Promise<{ prices: ModelPriceDto[] }>;
    pricesUpsert(input: ModelPriceInput): Promise<{ price: ModelPriceDto; prices: ModelPriceDto[] }>;
    pricesRemove(input: { id: string }): Promise<{ removed: boolean; prices: ModelPriceDto[] }>;
    pricesAddSamples(): Promise<{ added: number; prices: ModelPriceDto[] }>;
    pricesExport(): Promise<{ filename: string; json: string; notice: string }>;
    pricesImport(input: { json: string }): Promise<{ imported: number; skipped: number; prices: ModelPriceDto[] }>;
    clear(input: { confirm: true }): Promise<{ deleted: number; remaining: number }>;
    getSettings(): Promise<{ settings: UsageSettingsDto }>;
    updateSettings(input: UsageUpdateSettingsInput): Promise<{ settings: UsageSettingsDto; pruned: number }>;
  }

  interface CotaskSourcesBridge {
    list(): Promise<{ sources: SourceDto[] }>;
    upsert(input: SourceUpsertInput): Promise<{ source: SourceDto }>;
    test(input: { sourceId: string }): Promise<{ ok: boolean; message?: string }>;
    zentaoLogin(input: { sourceId: string; account: string; password: string }): Promise<{ ok: true }>;
    sync(input: { sourceId: string; mode?: SourceSyncMode }): Promise<SourceSyncOutput>;
    pause(input: { sourceId: string }): Promise<{ source: SourceDto }>;
    resume(input: { sourceId: string }): Promise<{ source: SourceDto }>;
    updateFieldMapping(input: {
      sourceId: string;
      fieldMapping: InboxFieldMapping;
    }): Promise<{ source: SourceDto; remappedItems: number }>;
  }

  interface CotaskInboxBridge {
    list(input?: { sourceId?: string; includeIgnored?: boolean }): Promise<{ items: InboxItemDto[] }>;
    convert(input: InboxConvertInput): Promise<InboxConvertOutput>;
    ignore(input: { itemId: string }): Promise<{ item: InboxItemDto }>;
    restore(input: { itemId: string }): Promise<{ item: InboxItemDto }>;
  }

  interface CotaskWorkspaceBridge {
    onChanged(listener: (event: WorkspaceChangedEvent) => void): () => void;
  }

  interface CotaskWindowCloseBridge {
    onRequest(listener: () => void): () => void;
    respond(response: WindowCloseResponse): Promise<WindowCloseResponse>;
  }

  interface CotaskFilesBridge {
    getPathForFile(file: File): string;
    listWorkspace(input: FilesListWorkspaceInput): Promise<FilesListWorkspaceOutput>;
    pick(input: FilesPickInput): Promise<FilesPickOutput>;
    open(input: FilesOpenInput): Promise<FilesOpenOutput>;
  }

  interface CotaskApi {
    platform: string;
    versions: {
      electron: string;
      chrome: string;
    };
    widget: CotaskWidgetBridge;
    appearance: CotaskAppearanceBridge;
    onboarding: CotaskOnboardingBridge;
    system: CotaskSystemBridge;
    tasks: CotaskTasksBridge;
    projects: CotaskProjectsBridge;
    agents: CotaskAgentsBridge;
    externalAgents: CotaskExternalAgentsBridge;
    sessions: CotaskSessionsBridge;
    proactive: CotaskProactiveBridge;
    drafts: CotaskDraftsBridge;
    llm: CotaskLlmBridge;
    usage: CotaskUsageBridge;
    sources: CotaskSourcesBridge;
    inbox: CotaskInboxBridge;
    workspace: CotaskWorkspaceBridge;
    windowClose: CotaskWindowCloseBridge;
    files: CotaskFilesBridge;
  }

  interface Window {
    api?: CotaskApi;
  }
}
