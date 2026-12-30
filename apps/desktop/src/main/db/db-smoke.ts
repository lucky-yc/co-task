import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app } from 'electron';
import Database from 'better-sqlite3';
import {
  AppError,
  applyTaskTransition,
  isUuidV7,
  type SessionEventInput
} from '@cotask/core';
import {
  appendSessionEvents,
  BACKUP_RETENTION,
  createBackup,
  countProactiveCallsSince,
  countUnreadNotifications,
  createSession,
  createSettingsRepo,
  createTaskRecord,
  ensureCollaborationSeed,
  findMcpCallBySessionToolKey,
  getAgentDto,
  getTaskRecord,
  insertMcpCall,
  insertNotification,
  listAgentDtos,
  listMcpCalls,
  listNotifications,
  listProjectDtos,
  markAllNotificationsRead,
  markNotificationRead,
  listTaskEventRecords,
  listTaskRecords,
  updateAgentPermissionRecord,
  updateAgentRuntimeRecord,
  updateMcpCall,
  updateTaskRecord,
  ensureDailyBackup,
  ensureDefaultWorkspace,
  getSession,
  getSessionProjections,
  listBackups,
  listSessionEvents,
  listSessionParticipants,
  openAppDatabase,
  rebuildAllProjections,
  rebuildSessionProjections,
  saveSessionParticipant
} from './index';

interface SmokeCheck {
  name: string;
  passed: boolean;
  detail?: unknown;
}

function errorCode(fn: () => unknown): string {
  try {
    fn();
  } catch (caught) {
    if (caught instanceof AppError) return caught.code;
    if (caught instanceof Error) return `ERROR:${caught.name}`;
    return 'ERROR:unknown';
  }
  return 'NO_ERROR';
}

function tableNames(sqlite: Database.Database): string[] {
  const rows = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

export function runDbSmoke(outPath: string, migrationsFolderArg?: string): void {
  const migrationsFolder = migrationsFolderArg ?? join(__dirname, '../../../drizzle');
  const workDir = join(tmpdir(), `cotask-db-smoke-${Date.now()}`);
  mkdirSync(workDir, { recursive: true });
  const checks: SmokeCheck[] = [];
  const addCheck = (name: string, passed: boolean, detail?: unknown): void => {
    checks.push({ name, passed, ...(detail !== undefined ? { detail } : {}) });
  };
  let error: string | undefined;

  try {
    const fixedNow = (): Date => new Date('2026-12-25T00:00:00.000Z');

    const mainDir = join(workDir, 'main');
    const appDb = openAppDatabase({ dataDir: mainDir, migrationsFolder, now: fixedNow });
    const sqlite = appDb.sqlite;
    addCheck('open-ready', appDb.status === 'ready' && appDb.error === null && sqlite !== null, {
      status: appDb.status,
      error: appDb.error
    });
    if (!sqlite) {
      throw new Error(`database not writable: ${appDb.error ?? 'unknown'}`);
    }

    const tables = tableNames(sqlite);
    const requiredTables = [
      'settings',
      'workspaces',
      'projects',
      'agents',
      'agent_permissions',
      'tasks',
      'task_events',
      'sessions',
      'session_events',
      'session_participants',
      'transcript_items',
      'permission_requests',
      'session_usage',
      'session_import_runs',
      'usage_records',
      'model_prices',
      'inbox_sources',
      'external_agents',
      'inbox_items',
      'secrets',
      'notifications',
      'mcp_tool_calls',
      '__drizzle_migrations'
    ];
    addCheck(
      'migration-creates-all-tables',
      requiredTables.every((name) => tables.includes(name)) && tables.length === requiredTables.length,
      { tables }
    );

    const journalMode = String(sqlite.pragma('journal_mode', { simple: true })).toLowerCase();
    const foreignKeys = Number(sqlite.pragma('foreign_keys', { simple: true }));
    addCheck('wal-and-foreign-keys', journalMode === 'wal' && foreignKeys === 1, { journalMode, foreignKeys });

    const initialBackups = listBackups(appDb.backupsDir);
    addCheck(
      'daily-backup-created-on-startup',
      initialBackups.length === 1 && initialBackups[0]?.name === 'cotask-20261225-daily.db',
      { backups: initialBackups.map((file) => file.name) }
    );
    addCheck(
      'second-daily-backup-skipped-same-day',
      ensureDailyBackup(sqlite, appDb.backupsDir, fixedNow()) === null && listBackups(appDb.backupsDir).length === 1
    );

    const settingsRepo = createSettingsRepo(appDb);
    settingsRepo.set('appearance', { mode: 'dark', accent: 'violet' }, new Date('2026-12-25T00:00:01.000Z'));
    const firstAppearance = settingsRepo.get('appearance');
    settingsRepo.set('appearance', { mode: 'light', accent: 'ink' }, new Date('2026-12-25T00:00:02.000Z'));
    const secondAppearance = settingsRepo.get('appearance');
    addCheck(
      'settings-set-get-upsert',
      JSON.stringify(firstAppearance) === JSON.stringify({ mode: 'dark', accent: 'violet' }) &&
        JSON.stringify(secondAppearance) === JSON.stringify({ mode: 'light', accent: 'ink' }) &&
        settingsRepo.get('missing-key') === undefined,
      { firstAppearance, secondAppearance }
    );
    addCheck(
      'settings-updated-at-persisted',
      errorCode(() => settingsRepo.set('', 1)) === 'VALIDATION_FAILED' &&
        errorCode(() => settingsRepo.set('bad', undefined)) === 'VALIDATION_FAILED',
      { emptyKey: errorCode(() => settingsRepo.set('', 1)), undefinedValue: errorCode(() => settingsRepo.set('bad', undefined)) }
    );

    const firstNotification = insertNotification(
      appDb,
      {
        type: 'permission',
        title: '需要你的授权',
        body: '会话「整理周报」正在等待你确认权限',
        targetRoute: '/sessions?session=s1'
      },
      new Date('2026-12-25T00:00:01.000Z')
    );
    const secondNotification = insertNotification(
      appDb,
      { type: 'system', title: '提示' },
      new Date('2026-12-25T00:00:02.000Z')
    );
    const listedNotifications = listNotifications(appDb);
    const limitedNotifications = listNotifications(appDb, { limit: 1 });
    const unreadBefore = countUnreadNotifications(appDb);
    const markedNotification = markNotificationRead(
      appDb,
      firstNotification.id,
      new Date('2026-12-25T00:00:03.000Z')
    );
    const markedAgain = markNotificationRead(
      appDb,
      firstNotification.id,
      new Date('2026-12-25T00:00:04.000Z')
    );
    const unreadOnly = listNotifications(appDb, { unreadOnly: true });
    const markAllCount = markAllNotificationsRead(appDb, new Date('2026-12-25T00:00:05.000Z'));
    const unreadAfterMarkAll = countUnreadNotifications(appDb);
    const missingNotification = markNotificationRead(appDb, 'notif-missing');
    const invalidNotificationCode = errorCode(() => insertNotification(appDb, { type: '', title: '缺类型' }));
    addCheck(
      'notifications-persist-read-state',
      firstNotification.read === false &&
        firstNotification.readAt === null &&
        listedNotifications.map((item) => item.id).join(',') === `${secondNotification.id},${firstNotification.id}` &&
        limitedNotifications.length === 1 &&
        unreadBefore === 2 &&
        markedNotification?.read === true &&
        markedNotification.readAt === '2026-12-25T00:00:03.000Z' &&
        markedAgain?.readAt === '2026-12-25T00:00:03.000Z' &&
        unreadOnly.length === 1 &&
        unreadOnly[0]?.id === secondNotification.id &&
        markAllCount === 1 &&
        unreadAfterMarkAll === 0 &&
        missingNotification === null &&
        invalidNotificationCode === 'VALIDATION_FAILED',
      {
        first: firstNotification,
        second: secondNotification,
        marked: markedNotification,
        unreadOnly: unreadOnly.map((item) => item.id),
        markAllCount,
        unreadAfterMarkAll,
        invalidNotificationCode
      }
    );

    const workspace = ensureDefaultWorkspace(appDb, fixedNow());
    const sameWorkspace = ensureDefaultWorkspace(appDb, fixedNow());
    addCheck(
      'default-workspace-idempotent',
      isUuidV7(workspace.id) && sameWorkspace.id === workspace.id && workspace.kind === 'personal',
      { id: workspace.id, name: workspace.name }
    );

    const acceptanceColumns = String(
      (sqlite.prepare("SELECT name FROM pragma_table_info('tasks')").all() as Array<{ name: string }>)
        .map((row) => row.name)
        .sort()
    );
    addCheck(
      'migration-adds-tasks-acceptance-method',
      acceptanceColumns.includes('acceptance_method'),
      { columns: acceptanceColumns }
    );

    const seed = ensureCollaborationSeed(appDb, {
      mockAgent: { id: 'agent_mock', name: '本地 Mock ACP 智能体', command: 'node', args: ['mock.js'] },
      now: fixedNow()
    });
    const seedAgain = ensureCollaborationSeed(appDb, {
      mockAgent: { id: 'agent_mock', name: '本地 Mock ACP 智能体', command: 'node', args: ['mock.js'] },
      now: fixedNow()
    });
    const seededAgent = seed.mockAgentId ? getAgentDto(appDb, seed.mockAgentId) : null;
    addCheck(
      'collaboration-seed-idempotent-with-defaults-off',
      seed.projectId.length > 0 &&
        seed.mockAgentId === 'agent_mock' &&
        seedAgain.projectId === seed.projectId &&
        seedAgain.mockAgentId === seed.mockAgentId &&
        listProjectDtos(appDb, workspace.id).length === 1 &&
        seededAgent !== null &&
        seededAgent.permission.mode === 'ask' &&
        seededAgent.permission.canCreateTasks === false &&
        seededAgent.permission.proactiveDailyLimit === 50 &&
        seededAgent.health === 'stopped' &&
        listAgentDtos(appDb, workspace.id).length === 1,
      { seed, agent: seededAgent }
    );

    const updatedAgent = updateAgentPermissionRecord(
      appDb,
      { agentId: 'agent_mock', permissionMode: 'auto_edit', canCreateTasks: true, proactiveDailyLimit: 3, allowedRoots: ['/tmp/root'] },
      fixedNow()
    );
    const probedAgent = updateAgentRuntimeRecord(
      appDb,
      'agent_mock',
      { health: 'connected', capabilitiesSnapshot: { protocolVersion: 1, loadSession: false } },
      fixedNow()
    );
    addCheck(
      'agent-permissions-and-runtime-persisted',
      updatedAgent.permission.mode === 'auto_edit' &&
        updatedAgent.permission.canCreateTasks === true &&
        updatedAgent.permission.proactiveDailyLimit === 3 &&
        updatedAgent.permission.allowedRoots[0] === '/tmp/root' &&
        probedAgent.health === 'connected' &&
        probedAgent.capabilitiesSnapshot?.['protocolVersion'] === 1,
      { permission: probedAgent.permission, health: probedAgent.health }
    );

    const createdTask = createTaskRecord(
      appDb,
      {
        workspaceId: workspace.id,
        projectId: seed.projectId,
        title: 'M2 任务状态机',
        description: '验证任务迁移',
        priority: 'high',
        sourceType: 'manual',
        createdBy: { type: 'user' },
        acceptanceCriteria: ['可验收']
      },
      { type: 'user' },
      fixedNow()
    );
    const started = applyTaskTransition(createdTask, 'start');
    const startedTask = updateTaskRecord(
      appDb,
      createdTask.id,
      workspace.id,
      { status: started.status, blockReason: started.blockReason, acceptanceMethod: started.acceptanceMethod },
      { actor: { type: 'user' }, type: started.eventType, data: started.eventData },
      fixedNow()
    );
    const submitted = applyTaskTransition(startedTask, 'submit_acceptance');
    const submittedTask = updateTaskRecord(
      appDb,
      createdTask.id,
      workspace.id,
      { status: submitted.status, blockReason: submitted.blockReason, acceptanceMethod: submitted.acceptanceMethod },
      { actor: { type: 'user' }, type: submitted.eventType, data: submitted.eventData },
      fixedNow()
    );
    const accepted = applyTaskTransition(submittedTask, 'accept');
    const acceptedTask = updateTaskRecord(
      appDb,
      createdTask.id,
      workspace.id,
      { status: accepted.status, blockReason: accepted.blockReason, acceptanceMethod: accepted.acceptanceMethod },
      { actor: { type: 'user' }, type: accepted.eventType, data: accepted.eventData },
      fixedNow()
    );
    let illegalCode = 'NONE';
    try {
      applyTaskTransition(acceptedTask, 'start');
    } catch (caught) {
      illegalCode = caught instanceof AppError ? caught.code : 'OTHER';
    }
    const taskEvents = listTaskEventRecords(appDb, createdTask.id);
    addCheck(
      'task-state-machine-and-events-persisted',
      createdTask.status === 'todo' &&
        getTaskRecord(appDb, createdTask.id, workspace.id)?.status === 'done' &&
        acceptedTask.acceptanceMethod === 'acceptance' &&
        acceptedTask.blockReason === null &&
        taskEvents.map((event) => event.type).join(',') === 'created,transitioned,transitioned,transitioned' &&
        taskEvents[3]?.data['from'] === 'waiting_acceptance' &&
        taskEvents[3]?.data['to'] === 'done' &&
        taskEvents[3]?.data['acceptanceMethod'] === 'acceptance' &&
        illegalCode === 'CONFLICT' &&
        listTaskRecords(appDb, workspace.id, { status: 'done' }).length === 1 &&
        listTaskRecords(appDb, workspace.id, { status: 'todo' }).length === 0 &&
        getTaskRecord(appDb, createdTask.id, 'other-workspace') === null,
      { status: acceptedTask.status, illegalCode, eventTypes: taskEvents.map((event) => event.type) }
    );

    const mcpSession = createSession(appDb, { workspaceId: workspace.id, title: 'MCP 审计会话', agentId: 'agent_mock' }, fixedNow());
    const pendingCall = insertMcpCall(
      appDb,
      {
        workspaceId: workspace.id,
        agentId: 'agent_mock',
        sessionId: mcpSession.id,
        tool: 'task_create',
        idempotencyKey: 'turn-1-task_create',
        params: { title: '主动创建任务' },
        paramsSummary: 'task_create: 主动创建任务',
        status: 'pending_confirmation',
        autoAllowed: false
      },
      fixedNow()
    );
    const duplicateLookup = findMcpCallBySessionToolKey(appDb, mcpSession.id, 'task_create', 'turn-1-task_create');
    let duplicateInsertRejected = false;
    try {
      insertMcpCall(
        appDb,
        {
          workspaceId: workspace.id,
          agentId: 'agent_mock',
          sessionId: mcpSession.id,
          tool: 'task_create',
          idempotencyKey: 'turn-1-task_create',
          params: { title: '重复' },
          paramsSummary: 'duplicate',
          status: 'pending_confirmation',
          autoAllowed: false
        },
        fixedNow()
      );
    } catch {
      duplicateInsertRejected = true;
    }
    const confirmedCall = updateMcpCall(
      appDb,
      pendingCall.id,
      { status: 'confirmed', taskId: createdTask.id, result: { deduped: false } },
      fixedNow()
    );
    const counted = countProactiveCallsSince(appDb, 'agent_mock', '2000-01-01T00:00:00.000Z');
    const listedCalls = listMcpCalls(appDb, workspace.id);
    addCheck(
      'mcp-audit-idempotency-and-daily-count',
      duplicateLookup?.id === pendingCall.id &&
        duplicateInsertRejected &&
        confirmedCall.status === 'confirmed' &&
        confirmedCall.taskId === createdTask.id &&
        confirmedCall.decidedAt !== null &&
        confirmedCall.agentName === '本地 Mock ACP 智能体' &&
        counted === 1 &&
        listedCalls.length === 1 &&
        listMcpCalls(appDb, 'other-workspace').length === 0,
      { counted, id: pendingCall.id, duplicateInsertRejected }
    );

    const session = createSession(appDb, { workspaceId: workspace.id, title: '初始标题' }, fixedNow());
    const otherSession = createSession(appDb, { workspaceId: workspace.id, title: '另一个会话' }, fixedNow());
    addCheck(
      'session-created-and-readable',
      isUuidV7(session.id) && getSession(appDb, session.id)?.title === '初始标题' && session.id !== otherSession.id,
      { sessionId: session.id }
    );

    const participantAgentId = listAgentDtos(appDb, workspace.id)[0]?.id;
    const savedParticipant = participantAgentId
      ? saveSessionParticipant(appDb, session.id, participantAgentId, 'mock-acp-1', fixedNow())
      : null;
    const updatedParticipant = participantAgentId
      ? saveSessionParticipant(appDb, session.id, participantAgentId, 'mock-acp-2', fixedNow())
      : null;
    const participantRows = listSessionParticipants(appDb, session.id);
    addCheck(
      'session-participants-upsert-and-list',
      savedParticipant?.acpSessionId === 'mock-acp-1' &&
        updatedParticipant?.acpSessionId === 'mock-acp-2' &&
        updatedParticipant.createdAt === savedParticipant.createdAt &&
        participantRows.length === 1 &&
        participantRows[0]?.agentId === participantAgentId &&
        participantRows[0]?.acpSessionId === 'mock-acp-2',
      { participantRows }
    );

    const events: SessionEventInput[] = [
      { origin: 'local', type: 'message.delta', payload: { role: 'agent', messageId: 'm1', delta: '你好' }, createdAt: '2026-12-25T00:01:00.000Z' },
      { origin: 'local', type: 'message.delta', payload: { role: 'agent', messageId: 'm1', delta: '，世界' }, createdAt: '2026-12-25T00:01:01.000Z' },
      { origin: 'local', type: 'message.completed', payload: { role: 'agent', messageId: 'm1', text: '你好，世界！', stopReason: 'end_turn' }, createdAt: '2026-12-25T00:01:02.000Z' },
      { origin: 'local', type: 'thought.delta', payload: { messageId: 't1', delta: '思考' }, createdAt: '2026-12-25T00:01:03.000Z' },
      { origin: 'local', type: 'tool_call.upsert', payload: { toolCallId: 'c1', title: '读取文件', status: 'pending', rawInput: { path: 'a.txt' } }, createdAt: '2026-12-25T00:01:04.000Z' },
      { origin: 'local', type: 'tool_call.upsert', payload: { toolCallId: 'c1', status: 'completed', rawOutput: { ok: true } }, createdAt: '2026-12-25T00:01:05.000Z' },
      { origin: 'local', type: 'plan.updated', payload: { entries: [{ content: '第一步', status: 'completed' }, { content: '第二步', status: 'pending' }] }, createdAt: '2026-12-25T00:01:06.000Z' },
      { origin: 'local', type: 'permission.requested', payload: { requestId: 'p1', title: '允许执行', toolCallId: 'c1', options: [{ optionId: 'allow', name: '允许', kind: 'allow_once' }], rawInput: { cmd: 'ls' } }, createdAt: '2026-12-25T00:01:07.000Z' },
      { origin: 'local', type: 'permission.resolved', payload: { requestId: 'p1', decision: 'allow', resolvedAt: '2026-12-25T00:01:08.000Z' }, createdAt: '2026-12-25T00:01:08.000Z' },
      { origin: 'local', type: 'session.info_updated', payload: { title: '会议纪要' }, createdAt: '2026-12-25T00:01:09.000Z' },
      { origin: 'local', type: 'usage.updated', payload: { used: 1200, size: 8000, cost: { amount: 0.01, currency: 'USD' }, model: 'mock-1' }, createdAt: '2026-12-25T00:01:10.000Z' },
      { origin: 'local', type: 'turn.completed', payload: { turnId: 'turn-1', stopReason: 'end_turn', durationMs: 1234 }, createdAt: '2026-12-25T00:01:11.000Z' }
    ];
    const appended = appendSessionEvents(appDb, session.id, events);
    addCheck(
      'append-events-sequential-seq',
      appended.length === events.length &&
        appended.every((event, index) => event.seq === index + 1 && event.sessionId === session.id) &&
        appended.every((event) => isUuidV7(event.eventId)) &&
        appended[0]?.createdAt === '2026-12-25T00:01:00.000Z',
      { seqs: appended.map((event) => event.seq) }
    );

    const fixedEvent = appendSessionEvents(appDb, session.id, [
      { origin: 'local', type: 'message.delta', payload: { role: 'user', messageId: 'u1', delta: '你好' }, eventId: 'evt-fixed-1', createdAt: '2026-12-25T00:02:00.000Z' }
    ])[0];
    const duplicateEvent = appendSessionEvents(appDb, session.id, [
      { origin: 'local', type: 'message.delta', payload: { role: 'user', messageId: 'u1', delta: '重复内容' }, eventId: 'evt-fixed-1' }
    ])[0];
    const duplicateInBatch = appendSessionEvents(appDb, session.id, [
      { origin: 'local', type: 'message.delta', payload: { role: 'user', messageId: 'u1', delta: 'x' }, eventId: 'evt-batch-dup' },
      { origin: 'local', type: 'message.delta', payload: { role: 'user', messageId: 'u1', delta: 'y' }, eventId: 'evt-batch-dup' }
    ]);
    const eventsAfterDuplicate = listSessionEvents(appDb, session.id);
    addCheck(
      'append-events-idempotent-by-event-id',
      fixedEvent?.seq === 13 &&
        duplicateEvent?.seq === 13 &&
        duplicateEvent?.eventId === 'evt-fixed-1' &&
        (duplicateEvent?.payload as { delta?: string }).delta === '你好' &&
        duplicateInBatch.length === 2 &&
        duplicateInBatch[0]?.seq === 14 &&
        duplicateInBatch[1]?.seq === 14 &&
        eventsAfterDuplicate.length === 14 &&
        eventsAfterDuplicate.every((event, index) => event.seq === index + 1),
      { fixedSeq: fixedEvent?.seq, duplicateSeq: duplicateEvent?.seq, total: eventsAfterDuplicate.length }
    );

    const invalidTypeCode = errorCode(() =>
      appendSessionEvents(appDb, session.id, [
        { origin: 'local', type: 'not.a.type' as never, payload: {} }
      ])
    );
    const invalidPayloadCode = errorCode(() =>
      appendSessionEvents(appDb, session.id, [
        { origin: 'local', type: 'message.delta', payload: { role: 'agent' } }
      ])
    );
    const conflictCode = errorCode(() =>
      appendSessionEvents(appDb, otherSession.id, [
        { origin: 'local', type: 'message.delta', payload: { role: 'agent', messageId: 'm2', delta: 'x' }, eventId: 'evt-fixed-1' }
      ])
    );
    const notFoundCode = errorCode(() =>
      appendSessionEvents(appDb, 'missing-session', [
        { origin: 'local', type: 'session.resumed', payload: {} }
      ])
    );
    addCheck(
      'append-events-validation-and-conflicts',
      invalidTypeCode === 'VALIDATION_FAILED' &&
        invalidPayloadCode === 'VALIDATION_FAILED' &&
        conflictCode === 'CONFLICT' &&
        notFoundCode === 'NOT_FOUND' &&
        listSessionEvents(appDb, session.id).length === 14 &&
        listSessionEvents(appDb, otherSession.id).length === 0,
      { invalidTypeCode, invalidPayloadCode, conflictCode, notFoundCode }
    );

    const emptyProjection = getSessionProjections(appDb, session.id);
    addCheck(
      'projections-empty-before-rebuild',
      emptyProjection.transcriptItems.length === 0 &&
        emptyProjection.permissionRequests.length === 0 &&
        emptyProjection.sessionUsage === null
    );

    const rebuild = rebuildSessionProjections(appDb, session.id);
    const snapshot = getSessionProjections(appDb, session.id);
    const agentMessage = snapshot.transcriptItems.find((item) => item.kind === 'agent_message');
    const userMessage = snapshot.transcriptItems.find((item) => item.kind === 'user_message');
    const toolCall = snapshot.transcriptItems.find((item) => item.kind === 'tool_call');
    const planItem = snapshot.transcriptItems.find((item) => item.kind === 'plan');
    const permission = snapshot.permissionRequests[0];
    addCheck(
      'projection-rebuild-reduces-events',
      rebuild.events === 14 &&
        rebuild.transcriptItems === 5 &&
        rebuild.permissionRequests === 1 &&
        rebuild.sessionUsage === true &&
        rebuild.skippedEvents === 0 &&
        snapshot.transcriptItems.length === 5 &&
        agentMessage?.text === '你好，世界！' &&
        userMessage?.text === '你好x' &&
        toolCall?.text === '读取文件' &&
        (toolCall?.data as { status?: string }).status === 'completed' &&
        planItem?.text === '第一步\n第二步' &&
        permission?.status === 'allow' &&
        permission?.resolvedSeq === 9 &&
        permission?.resolvedAt === '2026-12-25T00:01:08.000Z' &&
        snapshot.sessionUsage?.contextUsed === 1200 &&
        snapshot.sessionUsage?.costAmount === 0.01 &&
        snapshot.sessionUsage?.model === 'mock-1' &&
        (snapshot.sessionUsage?.lastTurn as { turnId?: string } | null)?.turnId === 'turn-1' &&
        getSession(appDb, session.id)?.title === '会议纪要',
      { rebuild, permission, usage: snapshot.sessionUsage, title: getSession(appDb, session.id)?.title }
    );

    const rebuildAgain = rebuildSessionProjections(appDb, session.id);
    const snapshotAgain = getSessionProjections(appDb, session.id);
    addCheck(
      'projection-rebuild-idempotent',
      rebuildAgain.transcriptItems === rebuild.transcriptItems &&
        rebuildAgain.permissionRequests === rebuild.permissionRequests &&
        JSON.stringify(snapshotAgain) === JSON.stringify(snapshot),
      { rebuildAgain }
    );

    sqlite.prepare("UPDATE permission_requests SET status = 'bogus' WHERE session_id = ?").run(session.id);
    sqlite.prepare('DELETE FROM transcript_items WHERE session_id = ? AND kind = ?').run(session.id, 'plan');
    sqlite
      .prepare(
        "INSERT INTO transcript_items (id, session_id, seq, kind, ref_id, text, data_json, created_at, updated_at) VALUES (?, ?, 99, 'agent_message', 'bogus', 'junk', '{}', ?, ?)"
      )
      .run(`${session.id}:bogus`, session.id, '2026-12-25T00:00:00.000Z', '2026-12-25T00:00:00.000Z');
    const recovered = rebuildSessionProjections(appDb, session.id);
    const snapshotRecovered = getSessionProjections(appDb, session.id);
    addCheck(
      'projection-rebuild-recovers-corrupted-tables',
      recovered.transcriptItems === 5 &&
        snapshotRecovered.transcriptItems.length === 5 &&
        snapshotRecovered.transcriptItems.every((item) => item.refId !== 'bogus') &&
        snapshotRecovered.transcriptItems.some((item) => item.kind === 'plan') &&
        snapshotRecovered.permissionRequests[0]?.status === 'allow',
      { transcriptItems: snapshotRecovered.transcriptItems.length }
    );

    sqlite
      .prepare(
        "INSERT INTO session_events (session_id, seq, event_id, origin, type, payload_json, schema_version, created_at) VALUES (?, 15, 'evt-future-1', 'local', 'future.event', '{\"x\":1}', 1, ?)"
      )
      .run(session.id, '2026-12-25T00:03:00.000Z');
    const withFuture = rebuildSessionProjections(appDb, session.id);
    const afterFuture = appendSessionEvents(appDb, session.id, [
      { origin: 'local', type: 'session.resumed', payload: {} }
    ]);
    addCheck(
      'projection-skips-unknown-events-and-seq-continues',
      withFuture.skippedEvents === 1 &&
        withFuture.transcriptItems === 5 &&
        afterFuture[0]?.seq === 16,
      { skippedEvents: withFuture.skippedEvents, nextSeq: afterFuture[0]?.seq }
    );

    const otherRebuild = rebuildSessionProjections(appDb, otherSession.id);
    const allRebuild = rebuildAllProjections(appDb);
    addCheck(
      'rebuild-all-projections',
      otherRebuild.events === 0 &&
        allRebuild.sessions === 3 &&
        allRebuild.events === 16 &&
        allRebuild.transcriptItems === 5 &&
        allRebuild.permissionRequests === 1 &&
        allRebuild.sessionUsage === 1 &&
        allRebuild.skippedEvents === 1,
      { otherRebuild, allRebuild }
    );

    const sessionNotFoundCode = errorCode(() => rebuildSessionProjections(appDb, 'missing-session'));
    addCheck('rebuild-missing-session-not-found', sessionNotFoundCode === 'NOT_FOUND', { sessionNotFoundCode });

    for (let index = 0; index < 8; index += 1) {
      createBackup(sqlite, appDb.backupsDir, 'manual', new Date(Date.UTC(2026, 11, 25, 1, 0, index)));
    }
    const prunedBackups = listBackups(appDb.backupsDir);
    const backupFiles = prunedBackups.map((file) => file.name);
    addCheck(
      'backup-retention-keeps-seven',
      prunedBackups.length === BACKUP_RETENTION &&
        backupFiles.every((name) => name.endsWith('-manual.db')) &&
        backupFiles.includes('cotask-20261225T010004000Z-manual.db') &&
        !backupFiles.includes('cotask-20261225T010000000Z-manual.db'),
      { backupFiles }
    );
    const newestBackup = prunedBackups[prunedBackups.length - 1];
    let backupReadable = false;
    let backupSettings: unknown;
    if (newestBackup) {
      const backupSqlite = new Database(newestBackup.path, { readonly: true });
      try {
        const row = backupSqlite.prepare("SELECT value_json AS valueJson FROM settings WHERE key = 'appearance'").get() as
          | { valueJson: string }
          | undefined;
        backupSettings = row ? JSON.parse(row.valueJson) : undefined;
        backupReadable = Boolean(row);
      } finally {
        backupSqlite.close();
      }
    }
    addCheck(
      'backup-is-valid-sqlite-with-data',
      backupReadable && JSON.stringify(backupSettings) === JSON.stringify({ mode: 'light', accent: 'ink' }),
      { newestBackup: newestBackup?.name, backupSettings }
    );

    appDb.close();
    const reopened = openAppDatabase({
      dataDir: mainDir,
      migrationsFolder,
      now: () => new Date('2026-12-26T00:00:00.000Z')
    });
    const reopenedEvents = listSessionEvents(reopened, session.id);
    const reopenedSettings = createSettingsRepo(reopened).get('appearance');
    const reopenedBackups = listBackups(reopened.backupsDir).map((file) => file.name);
    const appendedAfterReopen = appendSessionEvents(reopened, session.id, [
      { origin: 'local', type: 'session.resumed', payload: {} }
    ]);
    addCheck(
      'reopen-persists-data-and-creates-next-daily-backup',
      reopened.status === 'ready' &&
        reopenedEvents.length === 16 &&
        JSON.stringify(reopenedSettings) === JSON.stringify({ mode: 'light', accent: 'ink' }) &&
        reopenedBackups.includes('cotask-20261226-daily.db') &&
        appendedAfterReopen[0]?.seq === 17,
      { status: reopened.status, eventCount: reopenedEvents.length, backups: reopenedBackups }
    );
    reopened.close();

    const pendingDir = join(workDir, 'pending');
    const pendingSeed = openAppDatabase({ dataDir: pendingDir, migrationsFolder, now: fixedNow });
    pendingSeed.close();
    const pendingMigrations = join(workDir, 'pending-migrations');
    cpSync(migrationsFolder, pendingMigrations, { recursive: true });
    const baseJournal = JSON.parse(readFileSync(join(pendingMigrations, 'meta', '_journal.json'), 'utf8')) as {
      entries: Array<{ idx: number; version: string; when: number; tag: string; breakpoints: boolean }>;
    };
    const lastWhen = baseJournal.entries[baseJournal.entries.length - 1]?.when ?? 0;
    baseJournal.entries.push({
      idx: baseJournal.entries.length,
      version: '6',
      when: lastWhen + 1000,
      tag: '0002_probe',
      breakpoints: true
    });
    writeFileSync(join(pendingMigrations, 'meta', '_journal.json'), JSON.stringify(baseJournal), 'utf8');
    writeFileSync(join(pendingMigrations, '0002_probe.sql'), 'CREATE TABLE probe_marker (id TEXT PRIMARY KEY);\n', 'utf8');
    const pendingDb = openAppDatabase({ dataDir: pendingDir, migrationsFolder: pendingMigrations, now: fixedNow });
    const pendingBackups = listBackups(pendingDb.backupsDir).map((file) => file.name);
    const probeExists =
      pendingDb.sqlite
        ?.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'probe_marker'")
        .get() !== undefined;
    addCheck(
      'pending-migration-creates-premigrate-backup-and-applies',
      pendingDb.status === 'ready' &&
        probeExists === true &&
        pendingBackups.some((name) => name.endsWith('-premigrate.db')),
      { status: pendingDb.status, pendingBackups }
    );
    pendingDb.close();

    const failDir = join(workDir, 'fail');
    const failSeed = openAppDatabase({ dataDir: failDir, migrationsFolder, now: fixedNow });
    const failSeedSettings = createSettingsRepo(failSeed);
    failSeedSettings.set('appearance', { mode: 'dark', accent: 'jade' }, fixedNow());
    failSeed.close();
    const failMigrations = join(workDir, 'fail-migrations');
    cpSync(migrationsFolder, failMigrations, { recursive: true });
    const failJournal = JSON.parse(readFileSync(join(failMigrations, 'meta', '_journal.json'), 'utf8')) as typeof baseJournal;
    const failLastWhen = failJournal.entries[failJournal.entries.length - 1]?.when ?? 0;
    failJournal.entries.push({
      idx: failJournal.entries.length,
      version: '6',
      when: failLastWhen + 2000,
      tag: '0002_fail',
      breakpoints: true
    });
    writeFileSync(join(failMigrations, 'meta', '_journal.json'), JSON.stringify(failJournal), 'utf8');
    writeFileSync(
      join(failMigrations, '0002_fail.sql'),
      "CREATE TABLE half_applied (id TEXT PRIMARY KEY);\n--> statement-breakpoint\nINSERT INTO missing_table_xyz (id) VALUES ('boom');\n",
      'utf8'
    );
    const failDb = openAppDatabase({ dataDir: failDir, migrationsFolder: failMigrations, now: fixedNow });
    const failBackups = listBackups(failDb.backupsDir).map((file) => file.name);
    const halfApplied =
      failDb.sqlite
        ?.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'half_applied'")
        .get() !== undefined;
    const failReadBack = createSettingsRepo(failDb).get('appearance');
    const failWriteCode = errorCode(() => createSettingsRepo(failDb).set('probe', 1));
    addCheck(
      'failing-migration-rolls-back-and-enters-readonly',
      failDb.status === 'readonly' &&
        failDb.error !== null &&
        halfApplied === false &&
        failBackups.some((name) => name.endsWith('-premigrate.db')) &&
        JSON.stringify(failReadBack) === JSON.stringify({ mode: 'dark', accent: 'jade' }) &&
        failWriteCode === 'DB_READ_ONLY',
      { status: failDb.status, error: failDb.error, failBackups, halfApplied, failWriteCode }
    );
    failDb.close();

    const corruptDir = join(workDir, 'corrupt');
    mkdirSync(corruptDir, { recursive: true });
    writeFileSync(join(corruptDir, 'cotask.db'), Buffer.from('this is definitely not a sqlite database file'), 'utf8');
    const corruptDb = openAppDatabase({ dataDir: corruptDir, migrationsFolder, now: fixedNow });
    const corruptWriteCode = errorCode(() => corruptDb.assertWritable());
    addCheck(
      'corrupt-database-not-ready-and-write-rejected',
      corruptDb.status !== 'ready' &&
        corruptDb.error !== null &&
        ['DB_READ_ONLY', 'DB_UNAVAILABLE'].includes(corruptWriteCode),
      { status: corruptDb.status, error: corruptDb.error, corruptWriteCode }
    );
    corruptDb.close();

    addCheck(
      'packaged-migrations-folder-exists',
      existsSync(join(migrationsFolder, '0000_init.sql')) &&
        existsSync(join(migrationsFolder, '0001_collaboration.sql')) &&
        statSync(join(migrationsFolder, 'meta', '_journal.json')).size > 0
    );
  } catch (caught) {
    error = caught instanceof Error ? caught.stack ?? caught.message : String(caught);
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // Windows may keep locked files until process exit; the temp directory is disposable.
    }
  }

  const failed = checks.filter((check) => !check.passed);
  const payload = {
    ok: failed.length === 0 && error === undefined,
    electron: process.versions.electron,
    node: process.versions.node,
    checks,
    failed: failed.map((check) => check.name),
    ...(error !== undefined ? { error } : {})
  };
  try {
    writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  } catch {
    // fall through to exit code
  }
  app.exit(payload.ok ? 0 : 1);
}
