import type {
  AgentCreateInput,
  AgentDto,
  AgentUpdateInput,
  AppearancePatch,
  AppearanceState,
  CreateTaskInput,
  DraftCreateTaskInput,
  DraftCreateTaskOutput,
  DraftParseInput,
  DraftParseOutput,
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
  SessionEventEnvelope,
  SessionImportInput,
  SessionImportOutput,
  SessionStartWithContextPackInput,
  SessionImportResultDto,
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
  UsageQueryInput,
  UsageSettingsDto,
  UsageSummaryOutput,
  UsageUpdateSettingsInput,
  WorkspaceChangedEvent
} from '@cotast/core';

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

  interface CotastWidgetBridge {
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

  interface CotastAppearanceBridge {
    get(): Promise<AppearanceState>;
    set(patch: AppearancePatch): Promise<AppearanceState>;
    onChanged(listener: (state: AppearanceState) => void): () => void;
  }

  interface CotastOnboardingBridge {
    get(): Promise<OnboardingState>;
    complete(input: OnboardingCompleteInput): Promise<OnboardingState>;
  }

  interface CotastSystemBridge {
    getStatus(): Promise<SystemStatus>;
    onNavigate(listener: (path: string) => void): () => void;
  }

  interface CotastTasksBridge {
    list(input?: TaskListFilter): Promise<{ tasks: TaskDto[] }>;
    get(input: { taskId: string }): Promise<{ task: TaskDto; events: TaskEventDto[] }>;
    create(input: CreateTaskInput): Promise<{ task: TaskDto }>;
    transition(input: TaskTransitionInput): Promise<{ task: TaskDto }>;
  }

  interface CotastProjectsBridge {
    list(): Promise<{ projects: ProjectDto[] }>;
  }

  interface CotastAgentsBridge {
    list(): Promise<{ agents: AgentDto[] }>;
    create(input: AgentCreateInput): Promise<{ agent: AgentDto }>;
    update(input: AgentUpdateInput): Promise<{ agent: AgentDto }>;
    probe(input: { agentId: string }): Promise<{ agent: AgentDto }>;
  }

  interface CotastSessionsBridge {
    list(): Promise<{ sessions: SessionDto[] }>;
    get(input: { sessionId: string }): Promise<{ session: SessionDto; events: SessionEventEnvelope[] }>;
    start(input: { taskId: string; agentId?: string; prompt?: string }): Promise<{ session: SessionDto }>;
    send(input: { sessionId: string; text: string }): Promise<{ session: SessionDto }>;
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

  interface CotastProactiveBridge {
    list(): Promise<{ records: McpAuditRecord[] }>;
    confirm(input: { auditId: string }): Promise<{ record: McpAuditRecord; task: TaskDto | null }>;
    reject(input: { auditId: string }): Promise<{ record: McpAuditRecord }>;
    undo(input: { auditId: string }): Promise<{ record: McpAuditRecord }>;
  }

  interface CotastDraftsBridge {
    parse(input: DraftParseInput): Promise<DraftParseOutput>;
    createTask(input: DraftCreateTaskInput): Promise<DraftCreateTaskOutput>;
  }

  interface CotastLlmBridge {
    getStatus(): Promise<LlmStatus>;
  }

  interface CotastUsageBridge {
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

  interface CotastSourcesBridge {
    list(): Promise<{ sources: SourceDto[] }>;
    upsert(input: SourceUpsertInput): Promise<{ source: SourceDto }>;
    test(input: { sourceId: string }): Promise<{ ok: boolean; message?: string }>;
    sync(input: { sourceId: string; mode?: SourceSyncMode }): Promise<SourceSyncOutput>;
    pause(input: { sourceId: string }): Promise<{ source: SourceDto }>;
    resume(input: { sourceId: string }): Promise<{ source: SourceDto }>;
    updateFieldMapping(input: {
      sourceId: string;
      fieldMapping: InboxFieldMapping;
    }): Promise<{ source: SourceDto; remappedItems: number }>;
  }

  interface CotastInboxBridge {
    list(input?: { sourceId?: string; includeIgnored?: boolean }): Promise<{ items: InboxItemDto[] }>;
    convert(input: InboxConvertInput): Promise<InboxConvertOutput>;
    ignore(input: { itemId: string }): Promise<{ item: InboxItemDto }>;
    restore(input: { itemId: string }): Promise<{ item: InboxItemDto }>;
  }

  interface CotastWorkspaceBridge {
    onChanged(listener: (event: WorkspaceChangedEvent) => void): () => void;
  }

  interface CotastApi {
    platform: string;
    versions: {
      electron: string;
      chrome: string;
    };
    widget: CotastWidgetBridge;
    appearance: CotastAppearanceBridge;
    onboarding: CotastOnboardingBridge;
    system: CotastSystemBridge;
    tasks: CotastTasksBridge;
    projects: CotastProjectsBridge;
    agents: CotastAgentsBridge;
    sessions: CotastSessionsBridge;
    proactive: CotastProactiveBridge;
    drafts: CotastDraftsBridge;
    llm: CotastLlmBridge;
    usage: CotastUsageBridge;
    sources: CotastSourcesBridge;
    inbox: CotastInboxBridge;
    workspace: CotastWorkspaceBridge;
  }

  interface Window {
    api?: CotastApi;
  }
}
