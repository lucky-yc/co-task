import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionImportResultDto, SessionImportSelection, WorkspaceChangeScope } from '@cotask/core';
import { openAppDatabase, requireDb, type AppDatabase } from '../../src/main/db/database';
import { ensureCollaborationSeed } from '../../src/main/db/seed';
import {
  createAgentRecord,
  getAgentDto,
  updateAgentPermissionRecord
} from '../../src/main/db/repos/agents';
import { createSession, getSession } from '../../src/main/db/repos/sessions';
import { listSessionImportRunRecords } from '../../src/main/db/repos/session-imports';
import { createWorkspace } from '../../src/main/db/repos/workspaces';
import {
  sessionEvents,
  sessionImportRuns,
  sessionUsage,
  transcriptItems
} from '../../src/main/db/schema';
import {
  SessionSyncService,
  type SessionSyncServiceOptions
} from '../../src/main/services/collaboration/session-sync-service';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const MOCK_AGENT_PATH = path.join(REPO_ROOT, 'tests', 'mock-acp-agent', 'src', 'index.js');
const SCRIPTED_AGENT_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'scripted-acp-agent.mjs'
);
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

interface LogEntry {
  type?: string;
  method?: string;
  pid?: number;
  sessionId?: string;
  count?: number;
  [key: string]: unknown;
}

interface ScriptedAgentHandle {
  agentId: string;
  configPath: string;
  logPath: string;
  writeConfig(patch: Record<string, unknown>): void;
  readLog(): LogEntry[];
  clearLog(): void;
}

interface Harness {
  tempRoot: string;
  projectDir: string;
  dataDir: string;
  appDb: AppDatabase;
  workspaceId: string;
  projectId: string;
  mockAgentId: string;
  changes: WorkspaceChangeScope[][];
  clock: { now: () => Date; advance(ms: number): void };
  workspaceRootForAgent(agentId: string): string;
  makeService(overrides?: Partial<SessionSyncServiceOptions>): SessionSyncService;
  addMockAgent(id: string, profile: string, allowedRoots?: string[]): string;
  addScriptedAgent(
    id: string,
    config: Record<string, unknown>,
    allowedRoots?: string[]
  ): ScriptedAgentHandle;
  allowProjectRoot(agentId: string): void;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (!cleanup) continue;
    try {
      await cleanup();
    } catch {
      // Best effort teardown.
    }
  }
});

function createHarness(): Harness {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'cotask-session-sync-'));
  const projectDir = path.join(tempRoot, 'project');
  const dataDir = path.join(tempRoot, 'data');
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  let currentMs = Date.parse('2026-12-25T09:00:00.000Z');
  const clock = {
    now: () => new Date(currentMs),
    advance: (ms: number) => {
      currentMs += ms;
    }
  };
  const appDb = openAppDatabase({ dataDir, migrationsFolder, now: clock.now });
  const seed = ensureCollaborationSeed(appDb, {
    mockAgent: {
      id: 'agent_mock',
      name: 'Mock Agent',
      command: process.execPath,
      args: [MOCK_AGENT_PATH]
    },
    now: clock.now()
  });
  const services: SessionSyncService[] = [];
  const changes: WorkspaceChangeScope[][] = [];
  const workspaceRootForAgent = (agentId: string): string =>
    path.join(dataDir, 'agents', agentId);

  cleanups.push(() => {
    for (const service of services) service.dispose();
  });
  cleanups.push(() => {
    appDb.close();
  });
  cleanups.push(() => {
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const harness: Harness = {
    tempRoot,
    projectDir,
    dataDir,
    appDb,
    workspaceId: seed.workspaceId,
    projectId: seed.projectId,
    mockAgentId: seed.mockAgentId ?? 'agent_mock',
    changes,
    clock,
    workspaceRootForAgent,
    makeService(overrides = {}) {
      const service = new SessionSyncService({
        appDb,
        workspaceId: seed.workspaceId,
        projectId: seed.projectId,
        workspaceRootForAgent,
        onWorkspaceChanged: (scopes) => changes.push(scopes),
        now: clock.now,
        ...overrides
      });
      services.push(service);
      return service;
    },
    addMockAgent(id, profile, allowedRoots = [projectDir]) {
      const dto = createAgentRecord(
        appDb,
        {
          id,
          workspaceId: seed.workspaceId,
          name: id,
          command: process.execPath,
          args: [MOCK_AGENT_PATH, '--profile', profile]
        },
        clock.now()
      );
      if (allowedRoots.length > 0) {
        updateAgentPermissionRecord(appDb, { agentId: dto.id, allowedRoots }, clock.now());
      }
      return dto.id;
    },
    addScriptedAgent(id, initialConfig, allowedRoots = [projectDir]) {
      const configPath = path.join(tempRoot, `${id}.config.json`);
      const logPath = path.join(tempRoot, `${id}.log.jsonl`);
      let currentConfig: Record<string, unknown> = { ...initialConfig, logFile: logPath };
      const writeConfig = (patch: Record<string, unknown> = {}): void => {
        currentConfig = { ...currentConfig, ...patch };
        writeFileSync(configPath, JSON.stringify(currentConfig), 'utf8');
      };
      writeConfig();
      const dto = createAgentRecord(
        appDb,
        {
          id,
          workspaceId: seed.workspaceId,
          name: id,
          command: process.execPath,
          args: [SCRIPTED_AGENT_PATH, configPath]
        },
        clock.now()
      );
      if (allowedRoots.length > 0) {
        updateAgentPermissionRecord(appDb, { agentId: dto.id, allowedRoots }, clock.now());
      }
      const readLog = (): LogEntry[] => {
        if (!existsSync(logPath)) return [];
        const raw = readFileSync(logPath, 'utf8');
        return raw
          .split('\n')
          .filter((line) => line.trim().length > 0)
          .map((line) => JSON.parse(line) as LogEntry);
      };
      return {
        agentId: dto.id,
        configPath,
        logPath,
        writeConfig,
        readLog,
        clearLog: () => writeFileSync(logPath, '', 'utf8')
      };
    },
    allowProjectRoot(agentId) {
      updateAgentPermissionRecord(appDb, { agentId, allowedRoots: [projectDir] }, clock.now());
    }
  };
  return harness;
}

function first<T>(items: readonly T[]): T {
  if (items.length === 0) throw new Error('Expected at least one item');
  return items[0] as T;
}

function eventRows(h: Harness, sessionId: string) {
  return requireDb(h.appDb)
    .select()
    .from(sessionEvents)
    .where(eq(sessionEvents.sessionId, sessionId))
    .orderBy(asc(sessionEvents.seq))
    .all();
}

function transcriptRows(h: Harness, sessionId: string) {
  return requireDb(h.appDb)
    .select()
    .from(transcriptItems)
    .where(eq(transcriptItems.sessionId, sessionId))
    .orderBy(asc(transcriptItems.seq))
    .all();
}

function secondService(
  h: Harness,
  workspaceId: string,
  projectId: string | null = null
): SessionSyncService {
  return new SessionSyncService({
    appDb: h.appDb,
    workspaceId,
    projectId,
    workspaceRootForAgent: h.workspaceRootForAgent,
    onWorkspaceChanged: (scopes) => h.changes.push(scopes),
    now: h.clock.now
  });
}

async function waitFor<T>(
  probe: () => T | null | undefined | false,
  label: string,
  timeoutMs = 8000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const USER_TEXT_UPDATE = {
  sessionUpdate: 'user_message_chunk',
  messageId: 'm-user-1',
  content: { type: 'text', text: '你好' }
};

function agentTextUpdate(messageId: string, text: string): Record<string, unknown> {
  return {
    sessionUpdate: 'agent_message_chunk',
    messageId,
    content: { type: 'text', text }
  };
}

const USAGE_UPDATE = {
  sessionUpdate: 'usage_update',
  used: 120,
  size: 1000,
  cost: { amount: 0.001, currency: 'USD' }
};

describe('SessionSyncService', () => {
  let h: Harness;

  beforeEach(() => {
    h = createHarness();
  });

  it('discovers vendor sessions and persists capabilities and run details', async () => {
    const service = h.makeService();
    const output = await service.discoverSessions({ agentId: h.mockAgentId });

    expect(output.batch.capability).toMatchObject({
      state: 'import_resume',
      canDiscover: true,
      canImport: true,
      canResume: true,
      canOpenExisting: true,
      manualSessionId: false,
      contextPackAvailable: true,
      missing: [],
      support: { list: true, load: true, resume: true, close: true }
    });
    expect(output.batch.candidates.map((item) => item.sessionId)).toEqual([
      'mock-session-3',
      'mock-session-2',
      'mock-session-1'
    ]);
    expect(output.batch.candidates.map((item) => item.title)).toEqual([
      '发布说明草稿',
      '登录问题排查',
      'M0 评审待办梳理'
    ]);
    expect(output.batch.candidates.every((item) => item.imported === false)).toBe(true);
    expect(output.batch.candidates.every((item) => item.importedAt === null)).toBe(true);
    expect(
      output.batch.candidates.every(
        (item) => item.cwd === path.resolve(h.workspaceRootForAgent(h.mockAgentId))
      )
    ).toBe(true);
    expect(output.batch.total).toBe(3);
    expect(output.batch.skippedCount).toBe(0);
    expect(output.batch.truncated).toBe(false);
    expect(output.batch.discoveredAt).toBe(h.clock.now().toISOString());

    const run = first(
      listSessionImportRunRecords(h.appDb).filter((item) => item.id === output.runId)
    );
    expect(run).toMatchObject({
      agentId: h.mockAgentId,
      acpSessionId: null,
      sessionId: null,
      mode: 'discover',
      status: 'completed',
      replayedEvents: null,
      storedItems: 0,
      truncated: false,
      errorJson: null
    });
    expect(run.finishedAt).toBe(h.clock.now().toISOString());
    expect(run.detailsJson).toMatchObject({
      pages: 1,
      listed: 3,
      candidateCount: 3,
      total: 3,
      truncated: false,
      capabilityState: 'import_resume'
    });

    const agent = getAgentDto(h.appDb, h.mockAgentId);
    expect(agent?.health).toBe('connected');
    expect(agent?.capabilitiesSnapshot).not.toBeNull();
    expect(h.changes.some((scopes) => scopes.includes('agents'))).toBe(true);
    expect(existsSync(h.workspaceRootForAgent(h.mockAgentId))).toBe(true);
  });

  it('degrades discovery per capability profile and validates cwdFilter', async () => {
    const service = h.makeService();
    const listOnly = h.addMockAgent('agent_list_only', 'list-only');
    const loadOnly = h.addMockAgent('agent_load_only', 'load-only');
    const resumeOnly = h.addMockAgent('agent_resume_only', 'resume-only');
    const unsupported = h.addMockAgent('agent_unsupported', 'unsupported');

    const listOnlyResult = await service.discoverSessions({ agentId: listOnly });
    expect(listOnlyResult.batch.capability.state).toBe('metadata_only');
    expect(listOnlyResult.batch.capability).toMatchObject({
      canDiscover: true,
      canImport: false,
      canResume: false,
      canOpenExisting: false,
      manualSessionId: false,
      missing: ['load', 'resume']
    });
    expect(listOnlyResult.batch.candidates).toHaveLength(3);
    expect(
      first(listSessionImportRunRecords(h.appDb).filter((run) => run.id === listOnlyResult.runId))
        .status
    ).toBe('completed');

    const loadOnlyResult = await service.discoverSessions({ agentId: loadOnly });
    expect(loadOnlyResult.batch.capability).toMatchObject({
      state: 'import_resume',
      canDiscover: false,
      canImport: true,
      manualSessionId: true,
      missing: ['list']
    });
    expect(loadOnlyResult.batch.candidates).toEqual([]);
    const loadOnlyRun = first(
      listSessionImportRunRecords(h.appDb).filter((run) => run.id === loadOnlyResult.runId)
    );
    expect(loadOnlyRun.status).toBe('unsupported');
    expect(loadOnlyRun.errorJson).toMatchObject({ code: 'unsupported_capability' });
    expect(loadOnlyRun.detailsJson).toMatchObject({ capabilityState: 'import_resume', canDiscover: false });

    const resumeOnlyResult = await service.discoverSessions({ agentId: resumeOnly });
    expect(resumeOnlyResult.batch.capability).toMatchObject({
      state: 'resume_only',
      canDiscover: false,
      canImport: false,
      canResume: true,
      canOpenExisting: true,
      manualSessionId: true,
      missing: ['load', 'list']
    });
    expect(resumeOnlyResult.batch.candidates).toEqual([]);
    expect(
      first(listSessionImportRunRecords(h.appDb).filter((run) => run.id === resumeOnlyResult.runId))
        .status
    ).toBe('unsupported');

    const unsupportedResult = await service.discoverSessions({ agentId: unsupported });
    expect(unsupportedResult.batch.capability).toMatchObject({
      state: 'unsupported',
      canDiscover: false,
      canImport: false,
      canResume: false,
      canOpenExisting: false,
      manualSessionId: false,
      missing: ['list', 'load', 'resume']
    });
    expect(unsupportedResult.batch.candidates).toEqual([]);
    expect(
      first(listSessionImportRunRecords(h.appDb).filter((run) => run.id === unsupportedResult.runId))
        .status
    ).toBe('unsupported');

    const runsBefore = listSessionImportRunRecords(h.appDb).length;
    await expect(
      service.discoverSessions({ agentId: h.mockAgentId, cwdFilter: 'relative/path' })
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.discoverSessions({
        agentId: h.mockAgentId,
        cwdFilter: path.join(h.tempRoot, 'missing-dir')
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(listSessionImportRunRecords(h.appDb)).toHaveLength(runsBefore);

    const filtered = await service.discoverSessions({
      agentId: h.mockAgentId,
      cwdFilter: h.projectDir
    });
    expect(filtered.batch.candidates).toHaveLength(3);
    expect(
      filtered.batch.candidates.every((item) => item.cwd === path.resolve(h.projectDir))
    ).toBe(true);
  }, 20_000);

  it('imports a replayed vendor session and rebuilds the transcript projection', async () => {
    h.allowProjectRoot(h.mockAgentId);
    const service = h.makeService();
    const output = await service.importSelected({
      agentId: h.mockAgentId,
      selections: [
        {
          sessionId: 'mock-session-1',
          cwd: h.projectDir,
          title: 'M0 评审待办梳理',
          updatedAt: '2026-12-01T10:00:00.000Z'
        }
      ]
    });
    const result = first(output.results);
    expect(result).toMatchObject({
      sessionId: 'mock-session-1',
      status: 'imported',
      session: null,
      replayedEvents: 10,
      storedItems: 9,
      transcriptItems: 6,
      truncated: false,
      error: null
    });
    expect(result.localSessionId).not.toBeNull();
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('不支持的更新类型');

    const localId = result.localSessionId as string;
    const session = getSession(h.appDb, localId);
    expect(session).not.toBeNull();
    expect(session).toMatchObject({
      workspaceId: h.workspaceId,
      projectId: h.projectId,
      agentId: h.mockAgentId,
      taskId: null,
      title: 'M0 评审待办梳理',
      cwd: path.resolve(h.projectDir),
      acpSessionId: 'mock-session-1',
      origin: 'acp_imported',
      resumeMode: 'resume',
      status: 'closed',
      permissionMode: null,
      sourceUpdatedAt: '2026-12-01T10:00:00.000Z',
      lastImportedAt: h.clock.now().toISOString(),
      lastReplayAt: h.clock.now().toISOString(),
      summary: '厂商会话副本'
    });
    const state = session?.importStateJson ?? {};
    expect(state).toMatchObject({
      truncated: false,
      truncatedMarker: null,
      droppedCount: 0,
      duplicateCount: 1,
      unknownCount: 1,
      conflictCount: 0,
      replayedEvents: 10,
      storedEvents: 9,
      transcriptItems: 6,
      outsideWorkspaceRoot: false,
      readOnly: false,
      requiresResumeAuthorization: false,
      sourceLabel: '厂商记录',
      localSourceLabel: '本工具记录'
    });
    expect(typeof state['snapshotDigest']).toBe('string');
    expect((state['snapshotDigest'] as string).length).toBe(64);
    expect(state['replayEventPrefix']).toMatch(/^replay:[0-9a-f]{32}:$/);
    const prefix = state['replayEventPrefix'] as string;

    const events = eventRows(h, localId);
    expect(events).toHaveLength(9);
    expect(events.every((event) => event.origin === 'acp_replay')).toBe(true);
    expect(events.every((event) => event.eventId.startsWith(prefix))).toBe(true);
    expect(new Set(events.map((event) => event.eventId)).size).toBe(9);
    expect(events.map((event) => event.type)).toEqual([
      'message.delta',
      'thought.delta',
      'message.delta',
      'tool_call.upsert',
      'tool_call.upsert',
      'message.delta',
      'plan.updated',
      'usage.updated',
      'session.unknown_update'
    ]);
    const unknownEvent = events.find((event) => event.type === 'session.unknown_update');
    expect(unknownEvent?.payloadJson).toMatchObject({
      sessionUpdate: 'vendor_future_update',
      raw: {
        sessionUpdate: 'vendor_future_update',
        vendorField: 'preserve-me',
        nested: { foo: 'bar', items: [1, 2, 3] }
      }
    });

    const items = transcriptRows(h, localId);
    expect(items).toHaveLength(6);
    expect(items.map((item) => item.kind)).toEqual([
      'user_message',
      'thought',
      'tool_call',
      'agent_message',
      'plan',
      'unsupported_update'
    ]);
    expect(items.every((item) => item.dataJson['provenance'] === 'vendor')).toBe(true);
    expect(items.every((item) => item.dataJson['sourceLabel'] === '厂商记录')).toBe(true);
    expect(items.every((item) => item.dataJson['untrusted'] === true)).toBe(true);
    expect(items.every((item) => item.dataJson['conflict'] === undefined)).toBe(true);
    const byKind = new Map(items.map((item) => [item.kind, item]));
    expect(byKind.get('user_message')).toMatchObject({
      refId: 'replay-msg-user-1',
      text: '请帮我整理本周评审待办'
    });
    expect(byKind.get('agent_message')).toMatchObject({
      refId: 'replay-msg-agent-1',
      text: '好的，我来整理本周评审待办。已整理出 3 条待办：① 修复登录问题；② 补充回归测试；③ 更新发布说明。'
    });
    expect(byKind.get('tool_call')).toMatchObject({
      refId: 'replay-tool-1',
      text: '读取评审记录'
    });
    expect(byKind.get('tool_call')?.dataJson).toMatchObject({
      status: 'completed',
      rawInput: { path: path.join(h.projectDir, 'mock-agent-readme.txt') },
      rawOutput: { ok: true }
    });
    expect(byKind.get('unsupported_update')).toMatchObject({
      refId: `unknown:${unknownEvent?.eventId}`,
      text: '不支持的更新类型'
    });
    expect(byKind.get('unsupported_update')?.dataJson).toMatchObject({
      sessionUpdate: 'vendor_future_update',
      rawPayload: { vendorField: 'preserve-me' }
    });

    const usage = requireDb(h.appDb)
      .select()
      .from(sessionUsage)
      .where(eq(sessionUsage.sessionId, localId))
      .get();
    expect(usage).toMatchObject({
      sessionId: localId,
      contextUsed: 1200,
      contextSize: 128000,
      costAmount: 0.0123,
      costCurrency: 'USD'
    });

    const run = first(
      listSessionImportRunRecords(h.appDb).filter(
        (item) => item.mode === 'import' && item.acpSessionId === 'mock-session-1'
      )
    );
    expect(run).toMatchObject({
      sessionId: localId,
      agentId: h.mockAgentId,
      status: 'imported',
      replayedEvents: 10,
      storedItems: 9,
      truncated: false,
      errorJson: null
    });
    expect(run.detailsJson).toMatchObject({
      idempotent: false,
      snapshotDigest: state['snapshotDigest'],
      storedEvents: 9,
      transcriptItems: 6
    });
    expect(h.changes.some((scopes) => scopes.includes('sessions'))).toBe(true);
  });

  it('treats an identical refresh as idempotent', async () => {
    h.allowProjectRoot(h.mockAgentId);
    const service = h.makeService();
    const selection: SessionImportSelection = {
      sessionId: 'mock-session-1',
      cwd: h.projectDir,
      title: 'M0 评审待办梳理',
      updatedAt: '2026-12-01T10:00:00.000Z'
    };
    const firstOutput = await service.importSelected({
      agentId: h.mockAgentId,
      selections: [selection]
    });
    const firstResult = first(firstOutput.results);
    const localId = firstResult.localSessionId as string;
    const initialSession = getSession(h.appDb, localId);
    const initialEvents = eventRows(h, localId);
    const initialItems = transcriptRows(h, localId);
    const changesBefore = h.changes.length;

    h.clock.advance(1000);
    const secondOutput = await service.importSelected({
      agentId: h.mockAgentId,
      selections: [selection]
    });
    const secondResult = first(secondOutput.results);
    expect(secondResult).toMatchObject({
      sessionId: 'mock-session-1',
      localSessionId: localId,
      status: 'idempotent',
      replayedEvents: 10,
      storedItems: 0,
      transcriptItems: 6,
      truncated: false,
      error: null
    });
    expect(secondResult.warnings).toEqual(firstResult.warnings);
    expect(eventRows(h, localId)).toEqual(initialEvents);
    expect(transcriptRows(h, localId)).toEqual(initialItems);

    const afterSession = getSession(h.appDb, localId);
    expect(afterSession?.lastImportedAt).toBe(initialSession?.lastImportedAt);
    expect(afterSession?.updatedAt).toBe(initialSession?.updatedAt);
    expect(afterSession?.lastReplayAt).toBe(h.clock.now().toISOString());
    expect(afterSession?.importStateJson).toEqual(initialSession?.importStateJson);

    const importRuns = listSessionImportRunRecords(h.appDb).filter(
      (item) => item.mode === 'import' && item.acpSessionId === 'mock-session-1'
    );
    const latestRun = first(importRuns);
    expect(latestRun).toMatchObject({
      sessionId: localId,
      status: 'idempotent',
      replayedEvents: 10,
      storedItems: 0,
      truncated: false,
      errorJson: null
    });
    expect(latestRun.detailsJson).toMatchObject({
      idempotent: true,
      transcriptItems: 6
    });
    const newChanges = h.changes.slice(changesBefore);
    expect(newChanges.some((scopes) => scopes.includes('sessions'))).toBe(false);
  });

  it('imports multiple selections in input order', async () => {
    h.allowProjectRoot(h.mockAgentId);
    const service = h.makeService();
    const output = await service.importSelected({
      agentId: h.mockAgentId,
      selections: [
        { sessionId: 'mock-session-1', cwd: h.projectDir, title: '会话一' },
        { sessionId: 'mock-session-2', cwd: h.projectDir, title: '会话二' }
      ]
    });
    expect(output.results.map((item) => item.sessionId)).toEqual([
      'mock-session-1',
      'mock-session-2'
    ]);
    expect(output.results.map((item) => item.status)).toEqual(['imported', 'imported']);
    const [firstResult, secondResult] = output.results as [
      SessionImportResultDto,
      SessionImportResultDto
    ];
    expect(firstResult.localSessionId).not.toBe(secondResult.localSessionId);
    expect(getSession(h.appDb, firstResult.localSessionId as string)?.title).toBe('会话一');
    expect(getSession(h.appDb, secondResult.localSessionId as string)?.title).toBe('会话二');
    expect(eventRows(h, firstResult.localSessionId as string)).toHaveLength(9);
    expect(eventRows(h, secondResult.localSessionId as string)).toHaveLength(9);
    expect(transcriptRows(h, firstResult.localSessionId as string)).toHaveLength(6);
    expect(transcriptRows(h, secondResult.localSessionId as string)).toHaveLength(6);
  });

  it('truncates oversized replays with a marker and warning', async () => {
    h.allowProjectRoot(h.mockAgentId);
    const service = h.makeService({ limits: { maxEvents: 3 } });
    const output = await service.importSelected({
      agentId: h.mockAgentId,
      selections: [{ sessionId: 'mock-session-1', cwd: h.projectDir }]
    });
    const result = first(output.results);
    expect(result).toMatchObject({
      status: 'truncated_imported',
      replayedEvents: 10,
      storedItems: 3,
      transcriptItems: 3,
      truncated: true,
      error: null
    });
    expect(result.warnings.some((warning) => warning.includes('已截断'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('丢弃 7'))).toBe(true);
    const localId = result.localSessionId as string;
    const session = getSession(h.appDb, localId);
    expect(session?.summary).toBe('厂商会话副本（内容已截断）');
    expect(session?.importStateJson).toMatchObject({
      truncated: true,
      truncatedMarker: '内容超出上限，已截断',
      droppedCount: 7,
      storedEvents: 3
    });
    expect(eventRows(h, localId)).toHaveLength(3);
    expect(transcriptRows(h, localId)).toHaveLength(3);
    const run = first(
      listSessionImportRunRecords(h.appDb).filter(
        (item) => item.mode === 'import' && item.acpSessionId === 'mock-session-1'
      )
    );
    expect(run).toMatchObject({ status: 'truncated_imported', truncated: true, storedItems: 3 });
  });

  it('marks sessions outside configured workspace roots as read-only', async () => {
    const service = h.makeService();
    const output = await service.importSelected({
      agentId: h.mockAgentId,
      selections: [{ sessionId: 'mock-session-1', cwd: h.projectDir }]
    });
    const result = first(output.results);
    expect(result.status).toBe('imported');
    expect(result.warnings.some((warning) => warning.includes('只读展示'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('显式授权'))).toBe(true);
    const localId = result.localSessionId as string;
    const session = getSession(h.appDb, localId);
    expect(session?.summary).toBe('厂商会话副本（工作区外只读）');
    expect(session?.importStateJson).toMatchObject({
      outsideWorkspaceRoot: true,
      readOnly: true,
      requiresResumeAuthorization: true
    });
    const items = transcriptRows(h, localId);
    expect(items).toHaveLength(6);
    expect(items.every((item) => item.dataJson['untrusted'] === true)).toBe(true);
  });

  it('treats a symlinked or junctioned cwd escaping configured roots as outside', async () => {
    const service = h.makeService();
    const outside = path.join(h.tempRoot, 'outside-target');
    mkdirSync(outside, { recursive: true });
    const link = path.join(h.projectDir, 'escape-link');
    symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    const output = await service.importSelected({
      agentId: h.mockAgentId,
      selections: [{ sessionId: 'mock-session-2', cwd: link }]
    });
    const result = first(output.results);
    expect(result.status).toBe('imported');
    expect(result.warnings.some((warning) => warning.includes('只读展示'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('显式授权'))).toBe(true);
    const session = getSession(h.appDb, result.localSessionId as string);
    expect(session?.importStateJson).toMatchObject({
      outsideWorkspaceRoot: true,
      readOnly: true,
      requiresResumeAuthorization: true
    });
  });

  it('returns unsupported and invalid-cwd failures without creating sessions', async () => {
    const service = h.makeService();
    const listOnly = h.addMockAgent('agent_list_only', 'list-only');
    const unsupportedOutput = await service.importSelected({
      agentId: listOnly,
      selections: [{ sessionId: 'mock-session-1', cwd: h.projectDir }]
    });
    const unsupportedResult = first(unsupportedOutput.results);
    expect(unsupportedResult).toMatchObject({
      sessionId: 'mock-session-1',
      localSessionId: null,
      session: null,
      status: 'unsupported',
      replayedEvents: 0,
      storedItems: 0,
      transcriptItems: 0,
      truncated: false
    });
    expect(unsupportedResult.error?.code).toBe('unsupported_capability');
    expect(unsupportedResult.error?.hint).toContain('上下文包');
    const unsupportedRun = first(
      listSessionImportRunRecords(h.appDb).filter(
        (item) => item.mode === 'import' && item.agentId === listOnly
      )
    );
    expect(unsupportedRun).toMatchObject({ status: 'unsupported', storedItems: 0 });
    expect(unsupportedRun.errorJson).toMatchObject({ code: 'unsupported_capability' });

    const invalidSelections: Array<{ label: string; selection: SessionImportSelection }> = [
      { label: 'relative', selection: { sessionId: 'mock-session-1', cwd: 'relative/path' } },
      {
        label: 'missing',
        selection: { sessionId: 'mock-session-1', cwd: path.join(h.tempRoot, 'missing-dir') }
      },
      { label: 'absent', selection: { sessionId: 'mock-session-1' } }
    ];
    for (const item of invalidSelections) {
      h.clock.advance(10);
      const output = await service.importSelected({
        agentId: h.mockAgentId,
        selections: [item.selection]
      });
      const result = first(output.results);
      expect(result.status, item.label).toBe('failed');
      expect(result.localSessionId, item.label).toBeNull();
      expect(result.error?.code, item.label).toBe('invalid_cwd');
      expect(result.error?.hint, item.label).toBeTruthy();
      expect(result.replayedEvents, item.label).toBe(0);
    }
    const failedRuns = listSessionImportRunRecords(h.appDb).filter(
      (item) => item.mode === 'import' && item.agentId === h.mockAgentId
    );
    expect(failedRuns).toHaveLength(3);
    expect(failedRuns.every((item) => item.status === 'failed')).toBe(true);
    expect(failedRuns.every((item) => item.errorJson?.['code'] === 'invalid_cwd')).toBe(true);
    expect(getSession(h.appDb, 'mock-session-1')).toBeNull();
    expect(
      transcriptRows(h, 'mock-session-1')
    ).toEqual([]);
  });

  it('maps auth expiry to actionable guidance and spawn failures to agent_unavailable', async () => {
    const scripted = h.addScriptedAgent('agent_auth', {
      sessions: [],
      loadError: { code: -32000, message: 'Unauthorized: token expired' }
    });
    const service = h.makeService();
    const authOutput = await service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-auth', cwd: h.projectDir }]
    });
    const authResult = first(authOutput.results);
    expect(authResult.status).toBe('failed');
    expect(authResult.localSessionId).toBeNull();
    expect(authResult.error?.code).toBe('auth_expired');
    expect(authResult.error?.hint).toContain('重新登录');
    expect(authResult.storedItems).toBe(0);
    const authRun = first(
      listSessionImportRunRecords(h.appDb).filter(
        (item) => item.mode === 'import' && item.agentId === scripted.agentId
      )
    );
    expect(authRun.status).toBe('failed');
    expect(authRun.errorJson).toMatchObject({ code: 'auth_expired' });
    expect(getAgentDto(h.appDb, scripted.agentId)?.health).toBe('connected');
    expect(
      scripted.readLog().some((entry) => entry.method === 'session/load')
    ).toBe(true);

    const missingAgent = createAgentRecord(
      h.appDb,
      {
        id: 'agent_missing_binary',
        workspaceId: h.workspaceId,
        name: 'missing binary',
        command: path.join(h.tempRoot, 'no-such-binary.exe'),
        args: []
      },
      h.clock.now()
    );
    const spawnOutput = await service.importSelected({
      agentId: missingAgent.id,
      selections: [{ sessionId: 's-spawn', cwd: h.projectDir }]
    });
    const spawnResult = first(spawnOutput.results);
    expect(spawnResult.status).toBe('failed');
    expect(spawnResult.error?.code).toBe('agent_unavailable');
    expect(spawnResult.error?.hint).toBeTruthy();
    expect(spawnResult.localSessionId).toBeNull();
    const spawnRun = first(
      listSessionImportRunRecords(h.appDb).filter(
        (item) => item.mode === 'import' && item.agentId === missingAgent.id
      )
    );
    expect(spawnRun.status).toBe('failed');
    expect(spawnRun.errorJson).toMatchObject({ code: 'agent_unavailable' });
    expect(getAgentDto(h.appDb, missingAgent.id)?.health).toBe('error');

    await expect(
      service.discoverSessions({ agentId: missingAgent.id })
    ).rejects.toMatchObject({ code: 'INTERNAL' });
    const discoverFailure = first(
      listSessionImportRunRecords(h.appDb).filter(
        (item) => item.mode === 'discover' && item.agentId === missingAgent.id
      )
    );
    expect(discoverFailure.status).toBe('failed');
    expect(discoverFailure.errorJson).toMatchObject({ code: 'discover_failed' });
  });

  it('preserves truncation and warning metadata when a replay times out before commit', async () => {
    const scripted = h.addScriptedAgent('agent_timeout_truncated', {
      loadUpdates: [
        USER_TEXT_UPDATE,
        agentTextUpdate('m-agent-1', 'v1'),
        agentTextUpdate('m-agent-2', 'v2')
      ],
      loadDelayMs: 4000
    });
    const service = h.makeService({ replayTimeoutMs: 250, limits: { maxEvents: 1 } });
    const output = await service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-timeout-truncated', cwd: h.projectDir }]
    });
    const result = first(output.results);
    expect(result.status).toBe('timeout');
    expect(result.localSessionId).toBeNull();
    expect(result.replayedEvents).toBe(3);
    expect(result.truncated).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('已截断'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('丢弃 2'))).toBe(true);
    const run = first(
      listSessionImportRunRecords(h.appDb).filter(
        (item) => item.mode === 'import' && item.agentId === scripted.agentId
      )
    );
    expect(run).toMatchObject({ status: 'timeout', truncated: true, replayedEvents: 3, storedItems: 0 });
  });

  it('times out a hanging replay and keeps the existing local copy', async () => {
    const scripted = h.addScriptedAgent('agent_timeout', {
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', 'v1')],
      loadDelayMs: 0
    });
    const fastService = h.makeService();
    const initialOutput = await fastService.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-timeout', cwd: h.projectDir, title: '初始标题' }]
    });
    const initial = first(initialOutput.results);
    expect(initial.status).toBe('imported');
    const localId = initial.localSessionId as string;
    const beforeSession = getSession(h.appDb, localId);
    const beforeEvents = eventRows(h, localId);
    const beforeItems = transcriptRows(h, localId);

    h.clock.advance(1000);
    scripted.writeConfig({
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', 'v2')],
      loadDelayMs: 4000
    });
    const slowService = h.makeService({ replayTimeoutMs: 250 });
    const startedAt = Date.now();
    const timeoutOutput = await slowService.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-timeout', cwd: h.projectDir, title: '超时标题' }]
    });
    const elapsed = Date.now() - startedAt;
    const timedOut = first(timeoutOutput.results);
    expect(elapsed).toBeLessThan(3000);
    expect(timedOut.status).toBe('timeout');
    expect(timedOut.localSessionId).toBe(localId);
    expect(timedOut.error?.code).toBe('timeout');
    expect(timedOut.error?.hint).toContain('已有本地副本保持不变');
    expect(timedOut.storedItems).toBe(0);
    expect(getSession(h.appDb, localId)).toEqual(beforeSession);
    expect(eventRows(h, localId)).toEqual(beforeEvents);
    expect(transcriptRows(h, localId)).toEqual(beforeItems);
    const timeoutRun = first(
      listSessionImportRunRecords(h.appDb).filter(
        (item) => item.mode === 'import' && item.agentId === scripted.agentId
      )
    );
    expect(timeoutRun.status).toBe('timeout');
    expect(timeoutRun.sessionId).toBe(localId);
    expect(timeoutRun.storedItems).toBe(0);
    expect(timeoutRun.errorJson).toMatchObject({ code: 'timeout' });

    scripted.writeConfig({ loadDelayMs: 0 });
    const retryOutput = await fastService.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-timeout', cwd: h.projectDir, title: '重试标题' }]
    });
    const retried = first(retryOutput.results);
    expect(retried.status).toBe('imported');
    expect(retried.localSessionId).toBe(localId);
    expect(eventRows(h, localId).length).toBe(beforeEvents.length + 2);
    expect(transcriptRows(h, localId).map((item) => item.text)).toContain('v2');
  });

  it('cancels an in-flight import, discards staging and releases the lock', async () => {
    const scripted = h.addScriptedAgent('agent_cancel', {
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', 'v1')],
      loadDelayMs: 0
    });
    const service = h.makeService();
    const initialOutput = await service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-cancel', cwd: h.projectDir, title: '原始标题' }]
    });
    const localId = first(initialOutput.results).localSessionId as string;
    const beforeSession = getSession(h.appDb, localId);
    const beforeEvents = eventRows(h, localId);
    const beforeItems = transcriptRows(h, localId);
    scripted.clearLog();

    h.clock.advance(1000);
    scripted.writeConfig({
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', 'v2-cancelled')],
      loadDelayMs: 6000
    });
    const pending = service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-cancel', cwd: h.projectDir, title: '取消标题' }]
    });
    const sent = await waitFor(
      () => scripted.readLog().find((entry) => entry.type === 'updates-sent'),
      'replay updates to be sent'
    );
    expect(sent.count).toBe(2);
    const loadPid = scripted.readLog().find((entry) => entry.type === 'started')?.pid as number;
    expect(isProcessAlive(loadPid)).toBe(true);

    expect(service.cancelImport({ agentId: scripted.agentId, sessionId: 's-cancel' })).toEqual({
      cancelled: true
    });
    const cancelOutput = await pending;
    const cancelled = first(cancelOutput.results);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.localSessionId).toBe(localId);
    expect(cancelled.error?.code).toBe('cancelled');
    expect(cancelled.storedItems).toBe(0);
    expect(service.cancelImport({ agentId: scripted.agentId, sessionId: 's-cancel' })).toEqual({
      cancelled: false
    });
    expect(getSession(h.appDb, localId)).toEqual(beforeSession);
    expect(eventRows(h, localId)).toEqual(beforeEvents);
    expect(transcriptRows(h, localId)).toEqual(beforeItems);
    const cancelRun = first(
      listSessionImportRunRecords(h.appDb).filter(
        (item) => item.mode === 'import' && item.agentId === scripted.agentId
      )
    );
    expect(cancelRun.status).toBe('cancelled');
    expect(cancelRun.errorJson).toMatchObject({ code: 'cancelled' });
    await waitFor(() => !isProcessAlive(loadPid), 'agent process to be terminated');

    scripted.writeConfig({ loadDelayMs: 0 });
    const retryOutput = await service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-cancel', cwd: h.projectDir, title: '取消后重试' }]
    });
    const retried = first(retryOutput.results);
    expect(retried.status).toBe('imported');
    expect(retried.localSessionId).toBe(localId);
    expect(transcriptRows(h, localId).map((item) => item.text)).toContain('v2-cancelled');
  });

  it('enforces a single-flight lock per workspace, agent and session', async () => {
    const scripted = h.addScriptedAgent('agent_lock', {
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', 'lock')],
      loadDelayMs: 300
    });
    const service = h.makeService();
    const firstPromise = service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-lock', cwd: h.projectDir, title: 'first' }]
    });
    const secondPromise = service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-lock', cwd: h.projectDir, title: 'second' }]
    });
    const [firstOutput, secondOutput] = await Promise.all([firstPromise, secondPromise]);
    const firstResult = first(firstOutput.results);
    const secondResult = first(secondOutput.results);
    expect(firstResult.status).toBe('imported');
    expect(secondResult).toMatchObject({
      status: 'failed',
      localSessionId: null,
      replayedEvents: 0,
      storedItems: 0
    });
    expect(secondResult.error?.code).toBe('lock_failed');
    expect(secondResult.error?.hint).toContain('稍后重试');
    const lockRun = first(
      listSessionImportRunRecords(h.appDb).filter(
        (item) =>
          item.mode === 'import' &&
          item.agentId === scripted.agentId &&
          item.status === 'failed'
      )
    );
    expect(lockRun.errorJson).toMatchObject({ code: 'lock_failed' });
    expect(lockRun.detailsJson).toMatchObject({ stage: 'lock' });

    scripted.writeConfig({ loadDelayMs: 0 });
    const thirdOutput = await service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-lock', cwd: h.projectDir, title: 'third' }]
    });
    expect(first(thirdOutput.results).status).toBe('idempotent');
    expect(first(thirdOutput.results).localSessionId).toBe(firstResult.localSessionId);

    const secondAgent = h.addScriptedAgent('agent_lock_peer', {
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', 'peer')],
      loadDelayMs: 300
    });
    const [peerA, peerB] = await Promise.all([
      service.importSelected({
        agentId: scripted.agentId,
        selections: [{ sessionId: 's-shared', cwd: h.projectDir }]
      }),
      service.importSelected({
        agentId: secondAgent.agentId,
        selections: [{ sessionId: 's-shared', cwd: h.projectDir }]
      })
    ]);
    expect(first(peerA.results).status).toBe('imported');
    expect(first(peerB.results).status).toBe('imported');
    expect(first(peerA.results).localSessionId).not.toBe(first(peerB.results).localSessionId);
  });

  it('scopes import runs to the workspace and filters by agent or session', async () => {
    h.allowProjectRoot(h.mockAgentId);
    const service = h.makeService();
    const discover = await service.discoverSessions({ agentId: h.mockAgentId });
    const firstImport = await service.importSelected({
      agentId: h.mockAgentId,
      selections: [{ sessionId: 'mock-session-1', cwd: h.projectDir, title: '一' }]
    });
    h.clock.advance(10);
    const secondImport = await service.importSelected({
      agentId: h.mockAgentId,
      selections: [{ sessionId: 'mock-session-2', cwd: h.projectDir, title: '二' }]
    });
    const firstLocal = first(firstImport.results).localSessionId as string;
    const secondLocal = first(secondImport.results).localSessionId as string;

    const all = service.listImportRuns({});
    expect(all.runs).toHaveLength(3);
    expect(all.runs.map((run) => run.id)).toContain(discover.runId);
    expect(service.listImportRuns({ agentId: h.mockAgentId }).runs).toHaveLength(3);
    const bySession = service.listImportRuns({ sessionId: firstLocal });
    expect(bySession.runs).toHaveLength(1);
    expect(bySession.runs[0]).toMatchObject({
      sessionId: firstLocal,
      acpSessionId: 'mock-session-1',
      mode: 'import',
      status: 'imported'
    });
    expect(service.listImportRuns({ limit: 1 }).runs).toHaveLength(1);
    expect(service.listImportRuns({ sessionId: secondLocal }).runs).toHaveLength(1);

    const otherWorkspace = createWorkspace(h.appDb, { name: '其他工作区' }, h.clock.now());
    const otherConfig = path.join(h.tempRoot, 'agent_other_ws.config.json');
    writeFileSync(
      otherConfig,
      JSON.stringify({
        sessions: [{ sessionId: 'other-session', title: '外部会话', cwd: h.projectDir }],
        loadUpdates: [USER_TEXT_UPDATE],
        loadDelayMs: 0
      }),
      'utf8'
    );
    const otherAgent = createAgentRecord(
      h.appDb,
      {
        id: 'agent_other_ws',
        workspaceId: otherWorkspace.id,
        name: 'other',
        command: process.execPath,
        args: [SCRIPTED_AGENT_PATH, otherConfig]
      },
      h.clock.now()
    );
    updateAgentPermissionRecord(
      h.appDb,
      { agentId: otherAgent.id, allowedRoots: [h.projectDir] },
      h.clock.now()
    );
    const otherService = secondService(h, otherWorkspace.id, null);
    const otherDiscover = await otherService.discoverSessions({ agentId: otherAgent.id });
    const otherImport = await otherService.importSelected({
      agentId: otherAgent.id,
      selections: [{ sessionId: 'other-session', cwd: h.projectDir }]
    });
    expect(first(otherImport.results).status).toBe('imported');
    expect(otherService.listImportRuns({}).runs).toHaveLength(2);
    expect(otherService.listImportRuns({}).runs.map((run) => run.id)).toContain(
      otherDiscover.runId
    );
    expect(service.listImportRuns({}).runs.map((run) => run.id)).not.toContain(
      otherDiscover.runId
    );
    for (const run of service.listImportRuns({}).runs) {
      expect(run.agentId).not.toBe(otherAgent.id);
    }
    expect(() => service.listImportRuns({ agentId: otherAgent.id })).toThrowError(
      expect.objectContaining({ code: 'NOT_FOUND' })
    );
    const otherLocal = first(otherImport.results).localSessionId as string;
    expect(() => service.listImportRuns({ sessionId: otherLocal })).toThrowError(
      expect.objectContaining({ code: 'NOT_FOUND' })
    );
  });

  it('removes only the local imported copy and refuses live or active sessions', async () => {
    const scripted = h.addScriptedAgent('agent_remove', {
      loadUpdates: [
        USER_TEXT_UPDATE,
        agentTextUpdate('m-agent-1', 'v1'),
        {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-remove',
          title: '工具',
          status: 'in_progress'
        },
        USAGE_UPDATE
      ],
      loadDelayMs: 0
    });
    const service = h.makeService();
    await service.discoverSessions({ agentId: scripted.agentId }).catch(() => undefined);
    const output = await service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-remove', cwd: h.projectDir, title: '待移除' }]
    });
    const result = first(output.results);
    expect(result.status).toBe('imported');
    const localId = result.localSessionId as string;
    expect(transcriptRows(h, localId).length).toBeGreaterThan(0);
    const usage = requireDb(h.appDb)
      .select()
      .from(sessionUsage)
      .where(eq(sessionUsage.sessionId, localId))
      .get();
    expect(usage).toBeDefined();
    const methodsBeforeRemove = scripted.readLog().filter((entry) => entry.type === 'request');
    const changesBefore = h.changes.length;

    expect(service.removeImportedSession(localId)).toEqual({ removed: true, sessionId: localId });
    expect(getSession(h.appDb, localId)).toBeNull();
    expect(eventRows(h, localId)).toHaveLength(0);
    expect(transcriptRows(h, localId)).toHaveLength(0);
    expect(
      requireDb(h.appDb).select().from(sessionUsage).where(eq(sessionUsage.sessionId, localId)).all()
    ).toHaveLength(0);
    expect(
      requireDb(h.appDb)
        .select()
        .from(sessionImportRuns)
        .where(eq(sessionImportRuns.sessionId, localId))
        .all()
    ).toHaveLength(0);
    expect(
      h.changes.slice(changesBefore).some((scopes) => scopes.includes('sessions'))
    ).toBe(true);
    expect(scripted.readLog().filter((entry) => entry.type === 'request')).toEqual(
      methodsBeforeRemove
    );
    expect(() => service.removeImportedSession(localId)).toThrowError(
      expect.objectContaining({ code: 'NOT_FOUND' })
    );

    const localSession = createSession(
      h.appDb,
      { workspaceId: h.workspaceId, title: '本地会话', origin: 'local' },
      h.clock.now()
    );
    expect(() => service.removeImportedSession(localSession.id)).toThrowError(
      expect.objectContaining({ code: 'CONFLICT' })
    );

    const secondOutput = await service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-remove-active', cwd: h.projectDir }]
    });
    const activeLocal = first(secondOutput.results).localSessionId as string;
    scripted.writeConfig({ loadDelayMs: 6000 });
    const pending = service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-remove-active', cwd: h.projectDir }]
    });
    await waitFor(
      () => scripted.readLog().filter((entry) => entry.type === 'updates-sent').length >= 2,
      'second replay to start'
    );
    expect(() => service.removeImportedSession(activeLocal)).toThrowError(
      expect.objectContaining({ code: 'CONFLICT' })
    );
    expect(service.cancelImport({ agentId: scripted.agentId, sessionId: 's-remove-active' })).toEqual({
      cancelled: true
    });
    const cancelled = first((await pending).results);
    expect(cancelled.status).toBe('cancelled');
    expect(service.removeImportedSession(activeLocal)).toEqual({
      removed: true,
      sessionId: activeLocal
    });
  });

  it('rejects removing an imported copy while the session is recovering', () => {
    const h = createHarness();
    const importing = createSession(
      h.appDb,
      {
        workspaceId: h.workspaceId,
        projectId: h.projectId,
        title: '恢复中的导入副本',
        agentId: h.mockAgentId,
        acpSessionId: 'mock-session-1',
        cwd: h.projectDir,
        origin: 'acp_imported'
      },
      h.clock.now()
    );
    const service = h.makeService({ isSessionRecovering: (id) => id === importing.id });
    expect(() => service.removeImportedSession(importing.id)).toThrowError(
      expect.objectContaining({ code: 'CONFLICT' })
    );
    expect(getSession(h.appDb, importing.id)).not.toBeNull();
  });

  it('releases a live local host before removing its imported copy', () => {
    const h = createHarness();
    const liveSession = createSession(
      h.appDb,
      {
        workspaceId: h.workspaceId,
        projectId: h.projectId,
        title: '运行中的导入副本',
        agentId: h.mockAgentId,
        acpSessionId: 'mock-session-1',
        cwd: h.projectDir,
        origin: 'acp_imported'
      },
      h.clock.now()
    );
    const blocking = h.makeService({ isSessionLive: (id) => id === liveSession.id });
    expect(() => blocking.removeImportedSession(liveSession.id)).toThrowError(
      expect.objectContaining({ code: 'CONFLICT' })
    );
    const released: string[] = [];
    const releasing = h.makeService({
      isSessionLive: (id) => id === liveSession.id,
      releaseLiveSession: (id) => {
        released.push(id);
      }
    });
    expect(releasing.removeImportedSession(liveSession.id)).toEqual({
      removed: true,
      sessionId: liveSession.id
    });
    expect(released).toEqual([liveSession.id]);
    expect(getSession(h.appDb, liveSession.id)).toBeNull();
  });

  it('never invokes vendor delete or set_title and closes only when supported', async () => {
    const withClose = h.addScriptedAgent('agent_close', {
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', 'close')],
      loadDelayMs: 0
    });
    const service = h.makeService();
    const closedOutput = await service.importSelected({
      agentId: withClose.agentId,
      selections: [{ sessionId: 's-close', cwd: h.projectDir }]
    });
    expect(first(closedOutput.results).status).toBe('imported');
    const closedMethods = withClose
      .readLog()
      .filter((entry) => entry.type === 'request')
      .map((entry) => entry.method);
    expect(closedMethods).toEqual(['initialize', 'session/load', 'session/close']);
    expect(closedMethods).not.toContain('session/delete');
    expect(closedMethods).not.toContain('session/set_title');

    const withoutClose = h.addScriptedAgent('agent_no_close', {
      capabilities: {
        loadSession: true,
        sessionCapabilities: { list: {}, resume: {} }
      },
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', 'no-close')],
      loadDelayMs: 0
    });
    const noCloseOutput = await service.importSelected({
      agentId: withoutClose.agentId,
      selections: [{ sessionId: 's-no-close', cwd: h.projectDir }]
    });
    expect(first(noCloseOutput.results).status).toBe('imported');
    const noCloseMethods = withoutClose
      .readLog()
      .filter((entry) => entry.type === 'request')
      .map((entry) => entry.method);
    expect(noCloseMethods).toEqual(['initialize', 'session/load']);

    const listOnly = h.addScriptedAgent('agent_no_load', {
      capabilities: { sessionCapabilities: { list: {} } },
      sessions: [{ sessionId: 's-list', title: '仅列表', cwd: h.projectDir }],
      loadUpdates: [USER_TEXT_UPDATE]
    });
    const unsupportedOutput = await service.importSelected({
      agentId: listOnly.agentId,
      selections: [{ sessionId: 's-list', cwd: h.projectDir }]
    });
    expect(first(unsupportedOutput.results).status).toBe('unsupported');
    const listOnlyMethods = listOnly
      .readLog()
      .filter((entry) => entry.type === 'request')
      .map((entry) => entry.method);
    expect(listOnlyMethods).toEqual(['initialize']);
  });

  it('appends changed refresh snapshots and preserves local increments and conflicts', async () => {
    const scripted = h.addScriptedAgent('agent_refresh', {
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', '旧回答')],
      loadDelayMs: 0
    });
    const service = h.makeService();
    const initialOutput = await service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-refresh', cwd: h.projectDir, title: '标题' }]
    });
    const initial = first(initialOutput.results);
    expect(initial.status).toBe('imported');
    const localId = initial.localSessionId as string;
    const initialPrefix = getSession(h.appDb, localId)?.importStateJson?.[
      'replayEventPrefix'
    ] as string;
    expect(transcriptRows(h, localId).map((item) => item.text)).toEqual(['你好', '旧回答']);

    const db = requireDb(h.appDb);
    const appendLocal = (eventId: string, messageId: string, text: string, seq: number): void => {
      db.insert(sessionEvents)
        .values({
          sessionId: localId,
          seq,
          eventId,
          origin: 'acp_live',
          type: 'message.delta',
          payloadJson: { role: 'agent', messageId, delta: text },
          schemaVersion: 1,
          createdAt: h.clock.now().toISOString()
        })
        .run();
    };
    appendLocal('local-live-1', 'local-msg-1', '本地追加', 3);

    h.clock.advance(1000);
    scripted.writeConfig({
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', '新回答')]
    });
    const refreshOutput = await service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-refresh', cwd: h.projectDir, title: '标题' }]
    });
    const refreshed = first(refreshOutput.results);
    expect(refreshed.status).toBe('imported');
    expect(refreshed.localSessionId).toBe(localId);
    const refreshedSession = getSession(h.appDb, localId);
    const secondPrefix = refreshedSession?.importStateJson?.['replayEventPrefix'] as string;
    expect(secondPrefix).not.toBe(initialPrefix);
    const eventsAfterRefresh = eventRows(h, localId);
    expect(eventsAfterRefresh).toHaveLength(5);
    expect(eventsAfterRefresh.filter((event) => event.eventId.startsWith(initialPrefix))).toHaveLength(2);
    expect(
      eventsAfterRefresh.filter((event) => event.eventId.startsWith(secondPrefix))
    ).toHaveLength(2);
    const itemsAfterRefresh = transcriptRows(h, localId);
    expect(itemsAfterRefresh.map((item) => item.text)).toEqual(['你好', '新回答', '本地追加']);
    expect(itemsAfterRefresh.map((item) => item.dataJson['provenance'])).toEqual([
      'vendor',
      'vendor',
      'local'
    ]);
    expect(itemsAfterRefresh[2]?.dataJson).toMatchObject({ sourceLabel: '本工具记录' });
    expect(itemsAfterRefresh[2]?.dataJson['untrusted']).toBeUndefined();
    expect(itemsAfterRefresh.some((item) => item.text === '旧回答')).toBe(false);

    appendLocal('local-conflict-1', 'm-agent-1', '本工具冲突内容', 6);
    h.clock.advance(1000);
    scripted.writeConfig({
      loadUpdates: [USER_TEXT_UPDATE, agentTextUpdate('m-agent-1', '厂商新版')]
    });
    const conflictOutput = await service.importSelected({
      agentId: scripted.agentId,
      selections: [{ sessionId: 's-refresh', cwd: h.projectDir, title: '标题' }]
    });
    expect(first(conflictOutput.results).status).toBe('imported');
    const conflictItems = transcriptRows(h, localId);
    const agentItems = conflictItems.filter((item) => item.kind === 'agent_message');
    const vendorItem = agentItems.find((item) => item.refId === 'm-agent-1');
    const localItem = agentItems.find((item) => item.refId === 'local-conflict:m-agent-1');
    expect(vendorItem).toMatchObject({ text: '厂商新版' });
    expect(vendorItem?.dataJson).toMatchObject({
      provenance: 'vendor',
      sourceLabel: '厂商记录',
      untrusted: true,
      conflict: true
    });
    expect(localItem).toMatchObject({ text: '本工具冲突内容' });
    expect(localItem?.dataJson).toMatchObject({
      provenance: 'local',
      sourceLabel: '本工具记录',
      conflict: true
    });
    expect(localItem?.dataJson['untrusted']).toBeUndefined();
  });
  it('applies session_info_update title and updatedAt over selection metadata', async () => {
    const scripted = h.addScriptedAgent('agent_info', {
      loadUpdates: [
        USER_TEXT_UPDATE,
        agentTextUpdate('m-agent-1', '回答'),
        {
          sessionUpdate: 'session_info_update',
          title: '厂商标题',
          updatedAt: '2026-12-20T08:00:00.000Z'
        }
      ],
      loadDelayMs: 0
    });
    const service = h.makeService();
    const output = await service.importSelected({
      agentId: scripted.agentId,
      selections: [
        {
          sessionId: 's-info',
          cwd: h.projectDir,
          title: '传入标题',
          updatedAt: '2026-12-01T00:00:00.000Z'
        }
      ]
    });
    const result = first(output.results);
    expect(result.status).toBe('imported');
    const session = getSession(h.appDb, result.localSessionId as string);
    expect(session?.title).toBe('厂商标题');
    expect(session?.sourceUpdatedAt).toBe('2026-12-20T08:00:00.000Z');
    expect(transcriptRows(h, result.localSessionId as string)).toHaveLength(2);
    expect(
      scripted.readLog().filter((entry) => entry.type === 'request').map((entry) => entry.method)
    ).toEqual(['initialize', 'session/load', 'session/close']);
  });

  it('imports manually supplied session ids across load, resume-only and unsupported agents', async () => {
    const outDir = path.join(h.tempRoot, 'outside');
    mkdirSync(outDir, { recursive: true });
    h.allowProjectRoot(h.mockAgentId);
    const service = h.makeService();

    const firstLoad = await service.manualImportSession({
      agentId: h.mockAgentId,
      sessionId: 'mock-session-2',
      cwd: h.projectDir,
      title: '手工导入'
    });
    expect(firstLoad.result.status).toBe('imported');
    expect(firstLoad.result.localSessionId).not.toBeNull();
    expect(firstLoad.result.transcriptItems).toBeGreaterThan(0);
    const loadedId = firstLoad.result.localSessionId as string;
    expect(getSession(h.appDb, loadedId)?.acpSessionId).toBe('mock-session-2');
    expect(transcriptRows(h, loadedId).length).toBe(firstLoad.result.transcriptItems);

    const repeatLoad = await service.manualImportSession({
      agentId: h.mockAgentId,
      sessionId: 'mock-session-2',
      cwd: h.projectDir
    });
    expect(repeatLoad.result.status).toBe('idempotent');
    expect(repeatLoad.result.localSessionId).toBe(loadedId);
    expect(transcriptRows(h, loadedId).length).toBe(firstLoad.result.transcriptItems);

    const resumeOnly = h.addMockAgent('agent_manual_resume', 'resume-only');
    const resumeImport = await service.manualImportSession({
      agentId: resumeOnly,
      sessionId: 'vendor-resume-1',
      cwd: outDir,
      title: '仅续聊导入'
    });
    expect(resumeImport.result.status).toBe('imported');
    expect(resumeImport.result.replayedEvents).toBe(0);
    expect(resumeImport.result.transcriptItems).toBe(0);
    expect(resumeImport.result.warnings.join('\n')).toContain('仅支持 session/resume');
    expect(resumeImport.result.warnings.join('\n')).toContain('工作目录位于已配置工作区根之外');
    const resumeLocalId = resumeImport.result.localSessionId as string;
    const resumeSession = getSession(h.appDb, resumeLocalId);
    expect(resumeSession).toMatchObject({
      origin: 'acp_imported',
      resumeMode: 'resume',
      acpSessionId: 'vendor-resume-1',
      cwd: path.resolve(outDir)
    });
    expect(resumeSession?.importStateJson).toMatchObject({
      historyNotReplayed: true,
      outsideWorkspaceRoot: true,
      requiresResumeAuthorization: true
    });
    expect(transcriptRows(h, resumeLocalId)).toHaveLength(0);

    const repeatResume = await service.manualImportSession({
      agentId: resumeOnly,
      sessionId: 'vendor-resume-1',
      cwd: outDir
    });
    expect(repeatResume.result.status).toBe('idempotent');
    expect(repeatResume.result.localSessionId).toBe(resumeLocalId);
    expect(requireDb(h.appDb).select().from(sessionImportRuns).all()).toHaveLength(3);

    const unsupported = h.addMockAgent('agent_manual_unsupported', 'unsupported');
    const unsupportedOut = await service.manualImportSession({
      agentId: unsupported,
      sessionId: 'vendor-none'
    });
    expect(unsupportedOut.result.status).toBe('unsupported');
    expect(unsupportedOut.result.localSessionId).toBeNull();
    expect(unsupportedOut.result.error?.code).toBe('unsupported_capability');
    expect(unsupportedOut.result.error?.hint).toContain('上下文包');
    expect(service.listImportRuns({ agentId: unsupported }).runs[0]?.status).toBe('unsupported');

    await expect(
      service.manualImportSession({ agentId: h.mockAgentId, sessionId: '   ' })
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      service.manualImportSession({
        agentId: h.mockAgentId,
        sessionId: 'relative-cwd',
        cwd: 'relative/path'
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('serializes concurrent manual resume-only imports idempotently', async () => {
    const h = createHarness();
    const service = h.makeService();
    const resumeOnly = h.addMockAgent('agent_manual_resume_race', 'resume-only');
    const [a, b] = await Promise.all([
      service.manualImportSession({ agentId: resumeOnly, sessionId: 'vendor-race-1' }),
      service.manualImportSession({ agentId: resumeOnly, sessionId: 'vendor-race-1' })
    ]);
    const statuses = [a.result.status, b.result.status].sort();
    expect(statuses).toEqual(['idempotent', 'imported']);
    expect(a.result.localSessionId).toBe(b.result.localSessionId);
    expect(
      requireDb(h.appDb)
        .select()
        .from(sessionImportRuns)
        .where(eq(sessionImportRuns.agentId, resumeOnly))
        .all()
        .filter((run) => run.acpSessionId === 'vendor-race-1')
    ).toHaveLength(1);
  });

  it('commits continue replay idempotently without duplicate messages', async () => {
    const existingRecord = createSession(
      h.appDb,
      {
        workspaceId: h.workspaceId,
        projectId: h.projectId,
        title: '已有副本',
        agentId: h.mockAgentId,
        cwd: path.resolve(h.projectDir),
        acpSessionId: 'mock-session-1',
        origin: 'acp_imported',
        resumeMode: 'resume',
        status: 'closed'
      },
      h.clock.now()
    );
    const existing = getSession(h.appDb, existingRecord.id);
    expect(existing).not.toBeNull();
    const service = h.makeService();
    const collected = [
      { sessionId: 'mock-session-1', update: USER_TEXT_UPDATE, timestamp: '2026-12-10T00:00:00.000Z' },
      { sessionId: 'mock-session-1', update: agentTextUpdate('m-agent-1', '续聊回放回答'), timestamp: '2026-12-10T00:00:01.000Z' }
    ];
    const capture = {
      existing: existing as NonNullable<typeof existing>,
      agentId: h.mockAgentId,
      acpSessionId: 'mock-session-1',
      cwd: path.resolve(h.projectDir),
      supportResume: false,
      outsideWorkspaceRoot: false,
      collected,
      summary: {
        receivedCount: 2,
        storedCount: 2,
        byteCount: 200,
        duplicateCount: 0,
        unknownCount: 0,
        droppedCount: 0,
        truncated: false,
        conflictCount: 0
      },
      conflicts: [],
      now: h.clock.now()
    };
    service.commitContinueReplay(capture);
    const firstSession = getSession(h.appDb, existingRecord.id);
    expect(firstSession).toMatchObject({ origin: 'acp_imported', resumeMode: 'load' });
    expect(firstSession?.lastReplayAt).toBe(h.clock.now().toISOString());
    expect(transcriptRows(h, existingRecord.id).map((item) => item.text)).toEqual([
      '你好',
      '续聊回放回答'
    ]);
    expect(eventRows(h, existingRecord.id)).toHaveLength(2);
    const runCountAfterFirst = requireDb(h.appDb).select().from(sessionImportRuns).all().length;

    h.clock.advance(1000);
    service.commitContinueReplay(capture);
    expect(transcriptRows(h, existingRecord.id).map((item) => item.text)).toEqual([
      '你好',
      '续聊回放回答'
    ]);
    expect(eventRows(h, existingRecord.id)).toHaveLength(2);
    expect(requireDb(h.appDb).select().from(sessionImportRuns).all().length).toBe(runCountAfterFirst + 1);

    h.clock.advance(1000);
    service.commitContinueReplay({
      ...capture,
      supportResume: true,
      outsideWorkspaceRoot: true,
      collected: [
        ...collected,
        {
          sessionId: 'mock-session-1',
          update: agentTextUpdate('m-agent-2', '授权后继续'),
          timestamp: '2026-12-10T00:00:02.000Z'
        }
      ],
      summary: { ...capture.summary, receivedCount: 3, storedCount: 3 },
      now: h.clock.now()
    });
    const finalSession = getSession(h.appDb, existingRecord.id);
    expect(finalSession?.resumeMode).toBe('resume');
    expect(finalSession?.summary).toContain('工作区外已授权继续');
    expect(transcriptRows(h, existingRecord.id).map((item) => item.text)).toContain('授权后继续');
    expect(requireDb(h.appDb).select().from(sessionImportRuns).all().length).toBe(runCountAfterFirst + 2);
  });
});
