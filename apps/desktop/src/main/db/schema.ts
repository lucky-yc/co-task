import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

const jsonText = <T>(name: string) => text(name, { mode: 'json' }).$type<T>();

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: jsonText<unknown>('value_json').notNull(),
  updatedAt: text('updated_at').notNull()
});

export const workspaces = sqliteTable('workspaces', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind').notNull(),
  createdAt: text('created_at').notNull()
});

export const projects = sqliteTable(
  'projects',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    rootPath: text('root_path'),
    color: text('color'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [index('projects_workspace_idx').on(table.workspaceId)]
);

export const agents = sqliteTable(
  'agents',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    avatarSeed: text('avatar_seed'),
    command: text('command').notNull(),
    argsJson: jsonText<unknown[]>('args_json').notNull(),
    envRefsJson: jsonText<unknown[]>('env_refs_json').notNull(),
    capabilitiesJson: jsonText<Record<string, unknown> | null>('capabilities_json'),
    health: text('health'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [index('agents_workspace_idx').on(table.workspaceId)]
);

export const agentPermissions = sqliteTable('agent_permissions', {
  agentId: text('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  mode: text('mode').notNull(),
  canCreateTasks: integer('can_create_tasks', { mode: 'boolean' }).notNull(),
  allowedRootsJson: jsonText<string[]>('allowed_roots_json').notNull(),
  proactiveDailyLimit: integer('proactive_daily_limit').notNull(),
  updatedAt: text('updated_at').notNull()
});

export const tasks = sqliteTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status').notNull(),
    blockReason: text('block_reason'),
    priority: text('priority'),
    dueAt: text('due_at'),
    assigneeAgentId: text('assignee_agent_id').references(() => agents.id, { onDelete: 'set null' }),
    workspaceCwd: text('workspace_cwd'),
    model: text('model'),
    sessionId: text('session_id'),
    sourceType: text('source_type'),
    sourceRefJson: jsonText<Record<string, unknown> | null>('source_ref_json'),
    createdByJson: jsonText<Record<string, unknown> | null>('created_by_json'),
    acceptanceCriteria: text('acceptance_criteria'),
    acceptanceMethod: text('acceptance_method'),
    sortOrder: integer('sort_order'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [index('tasks_workspace_status_due_idx').on(table.workspaceId, table.status, table.dueAt)]
);

export const taskEvents = sqliteTable(
  'task_events',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    actorJson: jsonText<Record<string, unknown>>('actor_json').notNull(),
    type: text('type').notNull(),
    dataJson: jsonText<Record<string, unknown>>('data_json').notNull(),
    createdAt: text('created_at').notNull()
  },
  (table) => [index('task_events_task_idx').on(table.taskId)]
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    taskId: text('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    cwd: text('cwd'),
    acpSessionId: text('acp_session_id'),
    origin: text('origin').notNull(),
    resumeMode: text('resume_mode'),
    importStateJson: jsonText<Record<string, unknown> | null>('import_state_json'),
    status: text('status').notNull(),
    permissionMode: text('permission_mode'),
    modelModeJson: jsonText<Record<string, unknown> | null>('model_mode_json'),
    sourceUpdatedAt: text('source_updated_at'),
    lastImportedAt: text('last_imported_at'),
    lastReplayAt: text('last_replay_at'),
    summary: text('summary'),
    archivedAt: text('archived_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [index('sessions_workspace_idx').on(table.workspaceId), index('sessions_agent_idx').on(table.agentId)]
);

export const sessionEvents = sqliteTable(
  'session_events',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    eventId: text('event_id').notNull(),
    origin: text('origin').notNull(),
    type: text('type').notNull(),
    payloadJson: jsonText<unknown>('payload_json').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    createdAt: text('created_at').notNull()
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.seq] }),
    uniqueIndex('session_events_event_id_uq').on(table.eventId),
    index('session_events_session_type_idx').on(table.sessionId, table.type)
  ]
);

export const sessionParticipants = sqliteTable(
  'session_participants',
  {
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    acpSessionId: text('acp_session_id'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.agentId] }),
    index('session_participants_session_idx').on(table.sessionId)
  ]
);

export const transcriptItems = sqliteTable(
  'transcript_items',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    kind: text('kind').notNull(),
    refId: text('ref_id').notNull(),
    text: text('text').notNull(),
    dataJson: jsonText<Record<string, unknown>>('data_json').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [
    uniqueIndex('transcript_items_session_kind_ref_uq').on(table.sessionId, table.kind, table.refId),
    index('transcript_items_session_seq_idx').on(table.sessionId, table.seq)
  ]
);

export const permissionRequests = sqliteTable(
  'permission_requests',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id')
      .notNull()
      .references(() => sessions.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    title: text('title').notNull(),
    toolCallId: text('tool_call_id'),
    status: text('status').notNull(),
    optionsJson: jsonText<unknown[]>('options_json').notNull(),
    rawInputJson: jsonText<unknown>('raw_input_json'),
    requestedSeq: integer('requested_seq').notNull(),
    resolvedSeq: integer('resolved_seq'),
    requestedAt: text('requested_at').notNull(),
    resolvedAt: text('resolved_at')
  },
  (table) => [uniqueIndex('permission_requests_session_request_uq').on(table.sessionId, table.requestId)]
);

export const sessionUsage = sqliteTable('session_usage', {
  sessionId: text('session_id')
    .primaryKey()
    .references(() => sessions.id, { onDelete: 'cascade' }),
  contextUsed: integer('context_used'),
  contextSize: integer('context_size'),
  costAmount: real('cost_amount'),
  costCurrency: text('cost_currency'),
  model: text('model'),
  lastTurnJson: jsonText<Record<string, unknown> | null>('last_turn_json'),
  updatedSeq: integer('updated_seq').notNull(),
  updatedAt: text('updated_at').notNull()
});

export const sessionImportRuns = sqliteTable(
  'session_import_runs',
  {
    id: text('id').primaryKey(),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    acpSessionId: text('acp_session_id'),
    mode: text('mode').notNull(),
    startedAt: text('started_at').notNull(),
    finishedAt: text('finished_at'),
    status: text('status').notNull(),
    replayedEvents: integer('replayed_events'),
    storedItems: integer('stored_items'),
    truncated: integer('truncated', { mode: 'boolean' }).notNull(),
    errorJson: jsonText<Record<string, unknown> | null>('error_json'),
    detailsJson: jsonText<Record<string, unknown> | null>('details_json')
  },
  (table) => [index('session_import_runs_session_idx').on(table.sessionId)]
);

export const usageRecords = sqliteTable(
  'usage_records',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    taskId: text('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
    source: text('source').notNull(),
    kind: text('kind').notNull(),
    purpose: text('purpose'),
    turnId: text('turn_id'),
    provider: text('provider'),
    model: text('model'),
    currency: text('currency'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cacheReadTokens: integer('cache_read_tokens'),
    cacheWriteTokens: integer('cache_write_tokens'),
    thoughtTokens: integer('thought_tokens'),
    totalTokens: integer('total_tokens'),
    costAmount: real('cost_amount'),
    costSource: text('cost_source'),
    contextUsed: integer('context_used'),
    contextSize: integer('context_size'),
    durationMs: integer('duration_ms'),
    ttftMs: integer('ttft_ms'),
    stopReason: text('stop_reason'),
    status: text('status').notNull(),
    recordedAt: text('recorded_at').notNull(),
    schemaVersion: integer('schema_version').notNull(),
    rawJson: jsonText<Record<string, unknown> | null>('raw_json')
  },
  (table) => [
    index('usage_records_workspace_recorded_idx').on(table.workspaceId, table.recordedAt),
    index('usage_records_agent_recorded_idx').on(table.agentId, table.recordedAt),
    index('usage_records_session_idx').on(table.sessionId),
    index('usage_records_model_idx').on(table.model),
    index('usage_records_turn_idx').on(table.turnId),
    index('usage_records_turn_summary_idx')
      .on(
        table.workspaceId,
        table.recordedAt,
        table.agentId,
        table.sessionId,
        table.projectId,
        table.model,
        table.status,
        table.durationMs,
        table.ttftMs,
        table.turnId,
        table.purpose,
        table.source,
        table.rawJson
      )
      .where(sql`kind = 'turn_meta'`),
    index('usage_records_token_summary_idx')
      .on(
        table.workspaceId,
        table.source,
        table.recordedAt,
        table.turnId,
        table.id,
        table.model,
        table.inputTokens,
        table.outputTokens,
        table.cacheReadTokens,
        table.cacheWriteTokens,
        table.thoughtTokens,
        table.totalTokens,
        table.agentId,
        table.sessionId,
        table.projectId,
        table.status,
        table.purpose,
        table.durationMs,
        table.ttftMs
      )
      .where(sql`kind = 'llm_call' AND source IN ('acp_token_usage_draft', 'agent_extension')`),
    index('usage_records_appllm_summary_idx')
      .on(
        table.workspaceId,
        table.recordedAt,
        table.status,
        table.model,
        table.purpose,
        table.durationMs,
        table.inputTokens,
        table.outputTokens,
        table.cacheReadTokens,
        table.cacheWriteTokens,
        table.thoughtTokens,
        table.totalTokens,
        table.projectId,
        table.sessionId,
        table.ttftMs,
        table.rawJson
      )
      .where(sql`kind = 'llm_call' AND source = 'app_llm'`),
    index('usage_records_snapshot_summary_idx')
      .on(table.workspaceId, table.recordedAt, table.id)
      .where(sql`kind = 'session_snapshot'`),
    index('usage_records_workspace_model_idx').on(table.workspaceId, table.model),
    index('usage_records_workspace_currency_idx').on(table.workspaceId, table.currency),
    index('usage_records_workspace_session_recorded_idx').on(
      table.workspaceId,
      table.sessionId,
      table.recordedAt,
      table.id,
      table.model,
      table.kind
    )
  ]
);

export const modelPrices = sqliteTable(
  'model_prices',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    currency: text('currency').notNull(),
    inputPerMtok: real('input_per_mtok'),
    outputPerMtok: real('output_per_mtok'),
    cacheReadPerMtok: real('cache_read_per_mtok'),
    cacheWritePerMtok: real('cache_write_per_mtok'),
    effectiveFrom: text('effective_from').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [index('model_prices_provider_model_idx').on(table.provider, table.model)]
);

export const inboxSources = sqliteTable(
  'inbox_sources',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    pluginId: text('plugin_id').notNull(),
    name: text('name').notNull(),
    configJson: jsonText<Record<string, unknown>>('config_json').notNull(),
    secretRefsJson: jsonText<Record<string, unknown>>('secret_refs_json').notNull(),
    pollInterval: integer('poll_interval').notNull(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull(),
    cursorJson: jsonText<Record<string, unknown> | null>('cursor_json'),
    status: text('status').notNull(),
    lastErrorJson: jsonText<Record<string, unknown> | null>('last_error_json'),
    lastSyncedAt: text('last_synced_at'),
    fieldMappingJson: jsonText<Record<string, string> | null>('field_mapping_json'),
    allowLoopback: integer('allow_loopback', { mode: 'boolean' }).notNull().default(false),
    allowPrivateNetwork: integer('allow_private_network', { mode: 'boolean' }).notNull().default(false),
    failureCount: integer('failure_count').notNull().default(0),
    nextRetryAt: text('next_retry_at'),
    pausedFromError: integer('paused_from_error', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [index('inbox_sources_workspace_idx').on(table.workspaceId)]
);

export const inboxItems = sqliteTable(
  'inbox_items',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id')
      .notNull()
      .references(() => inboxSources.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    fingerprint: text('fingerprint').notNull(),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    url: text('url'),
    externalStatus: text('external_status'),
    priority: text('priority'),
    assigneesJson: jsonText<unknown[]>('assignees_json').notNull(),
    labelsJson: jsonText<unknown[]>('labels_json').notNull(),
    rawJson: jsonText<Record<string, unknown> | null>('raw_json'),
    dueAt: text('due_at'),
    convertedTaskId: text('converted_task_id').references(() => tasks.id, { onDelete: 'set null' }),
    ignoredAt: text('ignored_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [
    uniqueIndex('inbox_items_source_external_fingerprint_uq').on(table.sourceId, table.externalId, table.fingerprint),
    index('inbox_items_source_idx').on(table.sourceId)
  ]
);

export const secrets = sqliteTable('secrets', {
  ref: text('ref').primaryKey(),
  scope: text('scope').notNull(),
  ciphertext: text('ciphertext').notNull(),
  keyVersion: integer('key_version').notNull(),
  updatedAt: text('updated_at').notNull()
});

export const notifications = sqliteTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    title: text('title').notNull(),
    body: text('body'),
    read: integer('read', { mode: 'boolean' }).notNull(),
    targetRoute: text('target_route'),
    createdAt: text('created_at').notNull(),
    readAt: text('read_at')
  },
  (table) => [index('notifications_created_idx').on(table.createdAt)]
);

export const mcpToolCalls = sqliteTable(
  'mcp_tool_calls',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    agentId: text('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => sessions.id, { onDelete: 'set null' }),
    tool: text('tool').notNull(),
    idempotencyKey: text('idempotency_key'),
    paramsJson: jsonText<Record<string, unknown>>('params_json').notNull(),
    paramsSummary: text('params_summary').notNull(),
    status: text('status').notNull(),
    autoAllowed: integer('auto_allowed', { mode: 'boolean' }).notNull(),
    resultJson: jsonText<Record<string, unknown> | null>('result_json'),
    taskId: text('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    createdAt: text('created_at').notNull(),
    decidedAt: text('decided_at')
  },
  (table) => [
    index('mcp_tool_calls_workspace_created_idx').on(table.workspaceId, table.createdAt),
    index('mcp_tool_calls_agent_created_idx').on(table.agentId, table.createdAt),
    index('mcp_tool_calls_session_idx').on(table.sessionId),
    uniqueIndex('mcp_tool_calls_idempotency_uq').on(table.sessionId, table.tool, table.idempotencyKey)
  ]
);

export const externalAgents = sqliteTable(
  'external_agents',
  {
    providerId: text('provider_id').primaryKey(),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    configuredPath: text('configured_path'),
    status: text('status').notNull().default('not_installed'),
    executablePath: text('executable_path'),
    launcherJson: jsonText<Record<string, unknown> | null>('launcher_json'),
    version: text('version'),
    installChannel: text('install_channel').notNull().default('unknown'),
    loggedIn: integer('logged_in', { mode: 'boolean' }),
    accountLabel: text('account_label'),
    latestVersion: text('latest_version'),
    updateStatus: text('update_status').notNull().default('unknown'),
    updateCheckedAt: text('update_checked_at'),
    updateMessage: text('update_message'),
    detectedAt: text('detected_at'),
    lastVerifiedAt: text('last_verified_at'),
    acpReady: integer('acp_ready', { mode: 'boolean' }),
    lastError: text('last_error'),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [index('external_agents_status_idx').on(table.status)]
);
