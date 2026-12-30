import { z } from 'zod';
import {
  agentCommandsInputSchema,
  agentCommandsOutputSchema,
  agentCreateInputSchema,
  agentDtoSchema,
  agentModelsInputSchema,
  agentModelsOutputSchema,
  agentProbeInputSchema,
  agentUpdateInputSchema
} from './agents.js';
import {
  filesListWorkspaceInputSchema,
  filesListWorkspaceOutputSchema,
  filesOpenInputSchema,
  filesOpenOutputSchema,
  filesPickInputSchema,
  filesPickOutputSchema
} from './files.js';
import { appearancePatchSchema, appearanceStateSchema } from './appearance.js';
import {
  externalAgentInputSchema,
  externalAgentListOutputSchema,
  externalAgentLoginOutputSchema,
  externalAgentLoginStateSchema,
  externalAgentModelListOutputSchema,
  externalAgentOpenLoginUrlOutputSchema,
  externalAgentOutputSchema,
  externalAgentQuotaListOutputSchema,
  externalAgentRuntimeSettingsInputSchema,
  externalAgentRuntimeSettingsOutputSchema,
  externalAgentSetEnabledInputSchema,
  externalAgentSetExecutablePathInputSchema
} from './external-agents.js';
import { onboardingCompleteInputSchema, onboardingStateSchema } from './onboarding.js';
import type { IpcErrorPayload } from './errors.js';
import {
  proactiveDecisionInputSchema,
  mcpAuditRecordSchema
} from './mcp-tools.js';
import {
  permissionRespondInputSchema,
  sessionDtoSchema,
  sessionGetInputSchema,
  sessionIdInputSchema,
  sessionSendInputSchema,
  sessionEditResendInputSchema,
  sessionStartInputSchema,
  sessionUpdateInputSchema
} from './sessions.js';
import {
  createTaskInputSchema,
  getTaskInputSchema,
  listTasksInputSchema,
  projectDtoSchema,
  taskDtoSchema,
  taskEventDtoSchema,
  taskTransitionInputSchema,
  taskEditInputSchema,
  workspaceChangedEventSchema
} from './tasks.js';
import { sessionEventEnvelopeSchema } from './session-events.js';
import {
  draftCreateTaskInputSchema,
  draftCreateTaskOutputSchema,
  draftParseInputSchema,
  draftParseOutputSchema,
  llmStatusSchema
} from './drafts.js';
import {
  sessionCancelImportInputSchema,
  sessionCancelImportOutputSchema,
  sessionDiscoverInputSchema,
  sessionDiscoverOutputSchema,
  sessionImportInputSchema,
  sessionImportOutputSchema,
  sessionImportRunsInputSchema,
  sessionImportRunsOutputSchema,
  sessionRemoveImportedInputSchema,
  sessionRemoveImportedOutputSchema,
  sessionContinueInputSchema,
  sessionContinueOutputSchema,
  sessionManualImportInputSchema,
  sessionManualImportOutputSchema,
  sessionContextPackInputSchema,
  sessionContextPackOutputSchema,
  sessionStartWithContextPackInputSchema,
  sessionStartWithContextPackOutputSchema
} from './session-sync.js';
import {
  modelPriceAddSamplesOutputSchema,
  modelPriceExportOutputSchema,
  modelPriceImportInputSchema,
  modelPriceImportOutputSchema,
  modelPriceInputSchema,
  modelPriceListOutputSchema,
  modelPriceRemoveInputSchema,
  modelPriceRemoveOutputSchema,
  modelPriceUpsertOutputSchema,
  usageClearInputSchema,
  usageClearOutputSchema,
  usageExportCsvOutputSchema,
  usageGetSettingsOutputSchema,
  usageQueryInputSchema,
  usageSummaryOutputSchema,
  usageUpdateSettingsInputSchema,
  usageUpdateSettingsOutputSchema
} from './usage.js';
import {
  inboxConvertInputSchema,
  inboxConvertOutputSchema,
  inboxItemIdInputSchema,
  inboxItemOutputSchema,
  inboxItemsListInputSchema,
  inboxItemDtoSchema,
  sourceDtoSchema,
  sourceIdInputSchema,
  sourceSyncInputSchema,
  sourceSyncOutputSchema,
  zentaoLoginInputSchema,
  zentaoLoginOutputSchema,
  sourceUpdateFieldMappingInputSchema,
  sourceUpdateFieldMappingOutputSchema,
  sourceUpsertInputSchema
} from './inbox.js';

export const IPC_CHANNELS = {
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
  sessionEvent: 'session:event',
  workspaceChanged: 'workspace:changed'
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export const DB_STATUSES = ['ready', 'readonly', 'unavailable'] as const;
export type DbStatus = (typeof DB_STATUSES)[number];

export const systemStatusSchema = z
  .object({
    status: z.enum(DB_STATUSES),
    readonly: z.boolean(),
    message: z.string().nullable()
  })
  .strict();

export type SystemStatus = z.infer<typeof systemStatusSchema>;

export const appInfoSchema = z
  .object({
    version: z.string().min(1)
  })
  .strict();
export type AppInfo = z.infer<typeof appInfoSchema>;

export const updatePreferencesSchema = z
  .object({
    allowPrerelease: z.boolean()
  })
  .strict();
export type UpdatePreferences = z.infer<typeof updatePreferencesSchema>;

export const checkUpdateOutputSchema = z
  .object({
    status: z.enum(['available', 'not-available', 'error', 'disabled']),
    version: z.string().nullable(),
    message: z.string().nullable(),
    releaseNotes: z.string().nullable(),
    releaseUrl: z.string().nullable(),
    publishedAt: z.string().nullable()
  })
  .strict();
export type CheckUpdateOutput = z.infer<typeof checkUpdateOutputSchema>;

export const updateDownloadOutputSchema = z
  .object({
    status: z.enum(['started', 'downloaded', 'error']),
    version: z.string().nullable(),
    message: z.string().nullable()
  })
  .strict();
export type UpdateDownloadOutput = z.infer<typeof updateDownloadOutputSchema>;

export const updateInstallOutputSchema = z
  .object({
    status: z.enum(['started', 'error']),
    version: z.string().nullable(),
    message: z.string().nullable()
  })
  .strict();
export type UpdateInstallOutput = z.infer<typeof updateInstallOutputSchema>;

export const updateEventSchema = z
  .object({
    type: z.enum(['download-progress', 'download-complete', 'download-error']),
    version: z.string().nullable(),
    percent: z.number().min(0).max(100).nullable(),
    transferred: z.number().int().nonnegative().nullable(),
    total: z.number().int().nonnegative().nullable(),
    message: z.string().nullable()
  })
  .strict();
export type UpdateEvent = z.infer<typeof updateEventSchema>;

export const WINDOW_CLOSE_ACTIONS = ['cancel', 'minimize-to-tray', 'quit'] as const;
export const windowCloseActionSchema = z.enum(WINDOW_CLOSE_ACTIONS);
export type WindowCloseAction = z.infer<typeof windowCloseActionSchema>;

export const windowCloseResponseSchema = z
  .object({
    action: windowCloseActionSchema,
    remember: z.boolean()
  })
  .strict();
export type WindowCloseResponse = z.infer<typeof windowCloseResponseSchema>;

export const IPC_CONTRACTS = {
  [IPC_CHANNELS.appearanceGet]: { input: z.undefined(), output: appearanceStateSchema },
  [IPC_CHANNELS.appearanceSet]: { input: appearancePatchSchema, output: appearanceStateSchema },
  [IPC_CHANNELS.onboardingGet]: { input: z.undefined(), output: onboardingStateSchema },
  [IPC_CHANNELS.onboardingComplete]: {
    input: onboardingCompleteInputSchema,
    output: onboardingStateSchema
  },
  [IPC_CHANNELS.systemGetStatus]: { input: z.undefined(), output: systemStatusSchema },
  [IPC_CHANNELS.systemGetAppInfo]: { input: z.undefined(), output: appInfoSchema },
  [IPC_CHANNELS.systemGetUpdatePreferences]: {
    input: z.undefined(),
    output: updatePreferencesSchema
  },
  [IPC_CHANNELS.systemSetUpdatePreferences]: {
    input: updatePreferencesSchema,
    output: updatePreferencesSchema
  },
  [IPC_CHANNELS.systemCheckUpdate]: { input: z.undefined(), output: checkUpdateOutputSchema },
  [IPC_CHANNELS.systemDownloadUpdate]: {
    input: z.undefined(),
    output: updateDownloadOutputSchema
  },
  [IPC_CHANNELS.systemInstallUpdate]: {
    input: z.undefined(),
    output: updateInstallOutputSchema
  },
  [IPC_CHANNELS.windowCloseRespond]: {
    input: windowCloseResponseSchema,
    output: windowCloseResponseSchema
  },
  [IPC_CHANNELS.tasksList]: {
    input: listTasksInputSchema,
    output: z.object({ tasks: z.array(taskDtoSchema) }).strict()
  },
  [IPC_CHANNELS.tasksGet]: {
    input: getTaskInputSchema,
    output: z.object({ task: taskDtoSchema, events: z.array(taskEventDtoSchema) }).strict()
  },
  [IPC_CHANNELS.tasksCreate]: {
    input: createTaskInputSchema,
    output: z.object({ task: taskDtoSchema }).strict()
  },
  [IPC_CHANNELS.tasksTransition]: {
    input: taskTransitionInputSchema,
    output: z.object({ task: taskDtoSchema }).strict()
  },
  [IPC_CHANNELS.tasksUpdate]: {
    input: taskEditInputSchema,
    output: z.object({ task: taskDtoSchema }).strict()
  },
  [IPC_CHANNELS.projectsList]: {
    input: z.undefined(),
    output: z.object({ projects: z.array(projectDtoSchema) }).strict()
  },
  [IPC_CHANNELS.agentsList]: {
    input: z.undefined(),
    output: z.object({ agents: z.array(agentDtoSchema) }).strict()
  },
  [IPC_CHANNELS.agentsCreate]: {
    input: agentCreateInputSchema,
    output: z.object({ agent: agentDtoSchema }).strict()
  },
  [IPC_CHANNELS.agentsUpdate]: {
    input: agentUpdateInputSchema,
    output: z.object({ agent: agentDtoSchema }).strict()
  },
  [IPC_CHANNELS.agentsProbe]: {
    input: agentProbeInputSchema,
    output: z.object({ agent: agentDtoSchema }).strict()
  },
  [IPC_CHANNELS.agentsModels]: {
    input: agentModelsInputSchema,
    output: agentModelsOutputSchema
  },
  [IPC_CHANNELS.agentsCommands]: {
    input: agentCommandsInputSchema,
    output: agentCommandsOutputSchema
  },
  [IPC_CHANNELS.filesListWorkspace]: {
    input: filesListWorkspaceInputSchema,
    output: filesListWorkspaceOutputSchema
  },
  [IPC_CHANNELS.filesPick]: {
    input: filesPickInputSchema,
    output: filesPickOutputSchema
  },
  [IPC_CHANNELS.filesOpen]: {
    input: filesOpenInputSchema,
    output: filesOpenOutputSchema
  },
  [IPC_CHANNELS.externalAgentsList]: {
    input: z.undefined(),
    output: externalAgentListOutputSchema
  },
  [IPC_CHANNELS.externalAgentsDetect]: {
    input: externalAgentInputSchema,
    output: externalAgentOutputSchema
  },
  [IPC_CHANNELS.externalAgentsCheckUpdates]: {
    input: externalAgentInputSchema,
    output: externalAgentOutputSchema
  },
  [IPC_CHANNELS.externalAgentsSetEnabled]: {
    input: externalAgentSetEnabledInputSchema,
    output: externalAgentOutputSchema
  },
  [IPC_CHANNELS.externalAgentsSetExecutablePath]: {
    input: externalAgentSetExecutablePathInputSchema,
    output: externalAgentOutputSchema
  },
  [IPC_CHANNELS.externalAgentsResetExecutablePath]: {
    input: externalAgentInputSchema,
    output: externalAgentOutputSchema
  },
  [IPC_CHANNELS.externalAgentsVerify]: {
    input: externalAgentInputSchema,
    output: externalAgentOutputSchema
  },
  [IPC_CHANNELS.externalAgentsListModels]: {
    input: externalAgentInputSchema,
    output: externalAgentModelListOutputSchema
  },
  [IPC_CHANNELS.externalAgentsGetQuotas]: {
    input: z.undefined(),
    output: externalAgentQuotaListOutputSchema
  },
  [IPC_CHANNELS.externalAgentsGetRuntimeSettings]: {
    input: externalAgentInputSchema,
    output: externalAgentRuntimeSettingsOutputSchema
  },
  [IPC_CHANNELS.externalAgentsSetRuntimeSettings]: {
    input: externalAgentRuntimeSettingsInputSchema,
    output: externalAgentRuntimeSettingsOutputSchema
  },
  [IPC_CHANNELS.externalAgentsCheckLogin]: {
    input: externalAgentInputSchema,
    output: externalAgentOutputSchema
  },
  [IPC_CHANNELS.externalAgentsStartLogin]: {
    input: externalAgentInputSchema,
    output: externalAgentLoginOutputSchema
  },
  [IPC_CHANNELS.externalAgentsCancelLogin]: {
    input: externalAgentInputSchema,
    output: externalAgentLoginOutputSchema
  },
  [IPC_CHANNELS.externalAgentsGetLoginState]: {
    input: externalAgentInputSchema,
    output: externalAgentLoginOutputSchema
  },
  [IPC_CHANNELS.externalAgentsLogout]: {
    input: externalAgentInputSchema,
    output: externalAgentOutputSchema
  },
  [IPC_CHANNELS.externalAgentsOpenLoginUrl]: {
    input: externalAgentInputSchema,
    output: externalAgentOpenLoginUrlOutputSchema
  },
  [IPC_CHANNELS.sessionsList]: {
    input: z.undefined(),
    output: z.object({ sessions: z.array(sessionDtoSchema) }).strict()
  },
  [IPC_CHANNELS.sessionsGet]: {
    input: sessionGetInputSchema,
    output: z
      .object({ session: sessionDtoSchema, events: z.array(sessionEventEnvelopeSchema) })
      .strict()
  },
  [IPC_CHANNELS.sessionsStart]: {
    input: sessionStartInputSchema,
    output: z.object({ session: sessionDtoSchema }).strict()
  },
  [IPC_CHANNELS.sessionsUpdate]: {
    input: sessionUpdateInputSchema,
    output: z.object({ session: sessionDtoSchema }).strict()
  },
  [IPC_CHANNELS.sessionsDelete]: {
    input: sessionIdInputSchema,
    output: z.object({ deleted: z.literal(true) }).strict()
  },
  [IPC_CHANNELS.sessionsSend]: {
    input: sessionSendInputSchema,
    output: z.object({ session: sessionDtoSchema }).strict()
  },
  [IPC_CHANNELS.sessionsEditResend]: {
    input: sessionEditResendInputSchema,
    output: z.object({ session: sessionDtoSchema }).strict()
  },
  [IPC_CHANNELS.sessionsCancel]: {
    input: sessionIdInputSchema,
    output: z.object({ session: sessionDtoSchema }).strict()
  },
  [IPC_CHANNELS.sessionsRecover]: {
    input: sessionIdInputSchema,
    output: z.object({ session: sessionDtoSchema }).strict()
  },
  [IPC_CHANNELS.sessionsRespondPermission]: {
    input: permissionRespondInputSchema,
    output: z.object({ session: sessionDtoSchema }).strict()
  },
  [IPC_CHANNELS.sessionsDiscover]: {
    input: sessionDiscoverInputSchema,
    output: sessionDiscoverOutputSchema
  },
  [IPC_CHANNELS.sessionsImport]: {
    input: sessionImportInputSchema,
    output: sessionImportOutputSchema
  },
  [IPC_CHANNELS.sessionsImportRuns]: {
    input: sessionImportRunsInputSchema,
    output: sessionImportRunsOutputSchema
  },
  [IPC_CHANNELS.sessionsCancelImport]: {
    input: sessionCancelImportInputSchema,
    output: sessionCancelImportOutputSchema
  },
  [IPC_CHANNELS.sessionsRemoveImported]: {
    input: sessionRemoveImportedInputSchema,
    output: sessionRemoveImportedOutputSchema
  },
  [IPC_CHANNELS.sessionsContinue]: {
    input: sessionContinueInputSchema,
    output: sessionContinueOutputSchema
  },
  [IPC_CHANNELS.sessionsManualImport]: {
    input: sessionManualImportInputSchema,
    output: sessionManualImportOutputSchema
  },
  [IPC_CHANNELS.sessionsGenerateContextPack]: {
    input: sessionContextPackInputSchema,
    output: sessionContextPackOutputSchema
  },
  [IPC_CHANNELS.sessionsStartWithContextPack]: {
    input: sessionStartWithContextPackInputSchema,
    output: sessionStartWithContextPackOutputSchema
  },
  [IPC_CHANNELS.proactiveList]: {
    input: z.undefined(),
    output: z.object({ records: z.array(mcpAuditRecordSchema) }).strict()
  },
  [IPC_CHANNELS.proactiveConfirm]: {
    input: proactiveDecisionInputSchema,
    output: z.object({ record: mcpAuditRecordSchema, task: taskDtoSchema.nullable() }).strict()
  },
  [IPC_CHANNELS.proactiveReject]: {
    input: proactiveDecisionInputSchema,
    output: z.object({ record: mcpAuditRecordSchema }).strict()
  },
  [IPC_CHANNELS.proactiveUndo]: {
    input: proactiveDecisionInputSchema,
    output: z.object({ record: mcpAuditRecordSchema }).strict()
  },
  [IPC_CHANNELS.draftParse]: {
    input: draftParseInputSchema,
    output: draftParseOutputSchema
  },
  [IPC_CHANNELS.draftCreateTask]: {
    input: draftCreateTaskInputSchema,
    output: draftCreateTaskOutputSchema
  },
  [IPC_CHANNELS.llmGetStatus]: {
    input: z.undefined(),
    output: llmStatusSchema
  },
  [IPC_CHANNELS.sourcesList]: {
    input: z.undefined(),
    output: z.object({ sources: z.array(sourceDtoSchema) }).strict()
  },
  [IPC_CHANNELS.sourcesUpsert]: {
    input: sourceUpsertInputSchema,
    output: z.object({ source: sourceDtoSchema }).strict()
  },
  [IPC_CHANNELS.sourcesTest]: {
    input: sourceIdInputSchema,
    output: z.object({ ok: z.boolean(), message: z.string().optional() }).strict()
  },
  [IPC_CHANNELS.sourcesZentaoLogin]: {
    input: zentaoLoginInputSchema,
    output: zentaoLoginOutputSchema
  },
  [IPC_CHANNELS.sourcesSync]: {
    input: sourceSyncInputSchema,
    output: sourceSyncOutputSchema
  },
  [IPC_CHANNELS.sourcesPause]: {
    input: sourceIdInputSchema,
    output: z.object({ source: sourceDtoSchema }).strict()
  },
  [IPC_CHANNELS.sourcesResume]: {
    input: sourceIdInputSchema,
    output: z.object({ source: sourceDtoSchema }).strict()
  },
  [IPC_CHANNELS.sourcesUpdateFieldMapping]: {
    input: sourceUpdateFieldMappingInputSchema,
    output: sourceUpdateFieldMappingOutputSchema
  },
  [IPC_CHANNELS.inboxList]: {
    input: inboxItemsListInputSchema,
    output: z.object({ items: z.array(inboxItemDtoSchema) }).strict()
  },
  [IPC_CHANNELS.inboxConvert]: {
    input: inboxConvertInputSchema,
    output: inboxConvertOutputSchema
  },
  [IPC_CHANNELS.inboxIgnore]: {
    input: inboxItemIdInputSchema,
    output: inboxItemOutputSchema
  },
  [IPC_CHANNELS.inboxRestore]: {
    input: inboxItemIdInputSchema,
    output: inboxItemOutputSchema
  },
  [IPC_CHANNELS.usageGetSummary]: {
    input: usageQueryInputSchema,
    output: usageSummaryOutputSchema
  },
  [IPC_CHANNELS.usageExportCsv]: {
    input: usageQueryInputSchema,
    output: usageExportCsvOutputSchema
  },
  [IPC_CHANNELS.usagePricesList]: {
    input: z.undefined(),
    output: modelPriceListOutputSchema
  },
  [IPC_CHANNELS.usagePricesUpsert]: {
    input: modelPriceInputSchema,
    output: modelPriceUpsertOutputSchema
  },
  [IPC_CHANNELS.usagePricesRemove]: {
    input: modelPriceRemoveInputSchema,
    output: modelPriceRemoveOutputSchema
  },
  [IPC_CHANNELS.usagePricesAddSamples]: {
    input: z.undefined(),
    output: modelPriceAddSamplesOutputSchema
  },
  [IPC_CHANNELS.usagePricesExport]: {
    input: z.undefined(),
    output: modelPriceExportOutputSchema
  },
  [IPC_CHANNELS.usagePricesImport]: {
    input: modelPriceImportInputSchema,
    output: modelPriceImportOutputSchema
  },
  [IPC_CHANNELS.usageClear]: {
    input: usageClearInputSchema,
    output: usageClearOutputSchema
  },
  [IPC_CHANNELS.usageGetSettings]: {
    input: z.undefined(),
    output: usageGetSettingsOutputSchema
  },
  [IPC_CHANNELS.usageUpdateSettings]: {
    input: usageUpdateSettingsInputSchema,
    output: usageUpdateSettingsOutputSchema
  }
} as const;

export const IPC_BROADCAST_SCHEMAS = {
  [IPC_CHANNELS.sessionEvent]: sessionEventEnvelopeSchema,
  [IPC_CHANNELS.workspaceChanged]: workspaceChangedEventSchema,
  [IPC_CHANNELS.externalAgentsLoginEvent]: externalAgentLoginStateSchema,
  [IPC_CHANNELS.systemUpdateEvent]: updateEventSchema,
  [IPC_CHANNELS.windowCloseRequest]: z.null()
} as const;

export type IpcInvokeChannel = keyof typeof IPC_CONTRACTS;
export type IpcInput<C extends IpcInvokeChannel> = z.input<(typeof IPC_CONTRACTS)[C]['input']>;
export type IpcOutput<C extends IpcInvokeChannel> = z.output<(typeof IPC_CONTRACTS)[C]['output']>;

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcErrorPayload };

export function isIpcInvokeChannel(channel: string): channel is IpcInvokeChannel {
  return Object.prototype.hasOwnProperty.call(IPC_CONTRACTS, channel);
}
