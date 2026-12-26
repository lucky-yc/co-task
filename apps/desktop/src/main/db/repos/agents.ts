import { and, asc, eq } from 'drizzle-orm';
import {
  AppError,
  DEFAULT_AGENT_PERMISSION_MODE,
  DEFAULT_PROACTIVE_DAILY_LIMIT,
  uuidv7,
  type AgentDto,
  type AgentHealthStatus,
  type AgentPermissionMode,
  type AgentUpdateInput,
  type ProjectDto
} from '@cotask/core';
import { requireDb, type AppDatabase } from '../database';
import { agentPermissions, agents, projects } from '../schema';

export type AgentRecord = typeof agents.$inferSelect;
export type AgentPermissionRecord = typeof agentPermissions.$inferSelect;
export type ProjectRecord = typeof projects.$inferSelect;

export function mapAgentRow(row: AgentRecord, permission: AgentPermissionRecord | undefined): AgentDto {
  const args = Array.isArray(row.argsJson) ? row.argsJson.filter((item): item is string => typeof item === 'string') : [];
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    avatarSeed: row.avatarSeed,
    command: row.command,
    args,
    envRefs: Array.isArray(row.envRefsJson) ? row.envRefsJson : [],
    capabilitiesSnapshot: row.capabilitiesJson ?? null,
    health: (row.health as AgentHealthStatus | null) ?? 'stopped',
    enabled: row.enabled,
    permission: {
      mode: (permission?.mode as AgentPermissionMode | undefined) ?? DEFAULT_AGENT_PERMISSION_MODE,
      canCreateTasks: permission?.canCreateTasks ?? false,
      allowedRoots: Array.isArray(permission?.allowedRootsJson) ? permission.allowedRootsJson : [],
      proactiveDailyLimit: permission?.proactiveDailyLimit ?? DEFAULT_PROACTIVE_DAILY_LIMIT
    },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

export function getAgentDto(appDb: AppDatabase, agentId: string): AgentDto | null {
  const db = requireDb(appDb);
  const row = db.select().from(agents).where(eq(agents.id, agentId)).get();
  if (!row) return null;
  const permission = db
    .select()
    .from(agentPermissions)
    .where(eq(agentPermissions.agentId, agentId))
    .get();
  return mapAgentRow(row, permission);
}

export function listAgentDtos(appDb: AppDatabase, workspaceId?: string): AgentDto[] {
  const db = requireDb(appDb);
  const rows = workspaceId
    ? db
        .select()
        .from(agents)
        .where(eq(agents.workspaceId, workspaceId))
        .orderBy(asc(agents.createdAt), asc(agents.id))
        .all()
    : db.select().from(agents).orderBy(asc(agents.createdAt), asc(agents.id)).all();
  const permissions = db.select().from(agentPermissions).all();
  const byAgent = new Map(permissions.map((perm) => [perm.agentId, perm]));
  return rows.map((row) => mapAgentRow(row, byAgent.get(row.id)));
}

export interface CreateAgentRecordInput {
  id?: string;
  workspaceId: string;
  name: string;
  avatarSeed?: string | null;
  command: string;
  args: string[];
  envRefs?: unknown[];
}

export function createAgentRecord(
  appDb: AppDatabase,
  input: CreateAgentRecordInput,
  now: Date = new Date()
): AgentDto {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const isoTimestamp = now.toISOString();
  const agentId = input.id ?? uuidv7(now.getTime());
  db.transaction((txDb) => {
    txDb
      .insert(agents)
      .values({
        id: agentId,
        workspaceId: input.workspaceId,
        name: input.name,
        avatarSeed: input.avatarSeed ?? null,
        command: input.command,
        argsJson: input.args,
        envRefsJson: input.envRefs ?? [],
        capabilitiesJson: null,
        health: 'stopped',
        enabled: true,
        createdAt: isoTimestamp,
        updatedAt: isoTimestamp
      })
      .run();
    txDb
      .insert(agentPermissions)
      .values({
        agentId,
        mode: DEFAULT_AGENT_PERMISSION_MODE,
        canCreateTasks: false,
        allowedRootsJson: [],
        proactiveDailyLimit: DEFAULT_PROACTIVE_DAILY_LIMIT,
        updatedAt: isoTimestamp
      })
      .run();
  });
  const dto = getAgentDto(appDb, agentId);
  if (!dto) {
    throw new AppError('INTERNAL', '智能体创建失败');
  }
  return dto;
}

export function updateAgentPermissionRecord(
  appDb: AppDatabase,
  input: AgentUpdateInput,
  now: Date = new Date()
): AgentDto {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const isoTimestamp = now.toISOString();
  db.transaction((txDb) => {
    const existingAgent = txDb.select().from(agents).where(eq(agents.id, input.agentId)).get();
    if (!existingAgent) {
      throw new AppError('NOT_FOUND', '智能体不存在');
    }
    const existing = txDb
      .select()
      .from(agentPermissions)
      .where(eq(agentPermissions.agentId, input.agentId))
      .get();
    const next: AgentPermissionRecord = {
      agentId: input.agentId,
      mode: input.permissionMode ?? existing?.mode ?? DEFAULT_AGENT_PERMISSION_MODE,
      canCreateTasks: input.canCreateTasks ?? existing?.canCreateTasks ?? false,
      allowedRootsJson: input.allowedRoots ?? existing?.allowedRootsJson ?? [],
      proactiveDailyLimit: input.proactiveDailyLimit ?? existing?.proactiveDailyLimit ?? DEFAULT_PROACTIVE_DAILY_LIMIT,
      updatedAt: isoTimestamp
    };
    if (existing) {
      txDb
        .update(agentPermissions)
        .set({
          mode: next.mode,
          canCreateTasks: next.canCreateTasks,
          allowedRootsJson: next.allowedRootsJson,
          proactiveDailyLimit: next.proactiveDailyLimit,
          updatedAt: next.updatedAt
        })
        .where(eq(agentPermissions.agentId, input.agentId))
        .run();
    } else {
      txDb.insert(agentPermissions).values(next).run();
    }
    txDb.update(agents).set({ updatedAt: isoTimestamp }).where(eq(agents.id, input.agentId)).run();
  });
  const dto = getAgentDto(appDb, input.agentId);
  if (!dto) {
    throw new AppError('INTERNAL', '智能体更新失败');
  }
  return dto;
}

export function updateAgentRuntimeRecord(
  appDb: AppDatabase,
  agentId: string,
  patch: { health?: AgentHealthStatus; capabilitiesSnapshot?: Record<string, unknown> | null },
  now: Date = new Date()
): AgentDto {
  appDb.assertWritable();
  const db = requireDb(appDb);
  const existing = db.select().from(agents).where(eq(agents.id, agentId)).get();
  if (!existing) {
    throw new AppError('NOT_FOUND', '智能体不存在');
  }
  db.update(agents)
    .set({
      ...(patch.health !== undefined ? { health: patch.health } : {}),
      ...(patch.capabilitiesSnapshot !== undefined
        ? { capabilitiesJson: patch.capabilitiesSnapshot }
        : {}),
      updatedAt: now.toISOString()
    })
    .where(eq(agents.id, agentId))
    .run();
  const dto = getAgentDto(appDb, agentId);
  if (!dto) {
    throw new AppError('INTERNAL', '智能体状态更新失败');
  }
  return dto;
}

export function mapProjectRow(row: ProjectRecord): ProjectDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    rootPath: row.rootPath,
    color: row.color,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

export function listProjectDtos(appDb: AppDatabase, workspaceId: string): ProjectDto[] {
  const db = requireDb(appDb);
  return db
    .select()
    .from(projects)
    .where(eq(projects.workspaceId, workspaceId))
    .orderBy(asc(projects.createdAt), asc(projects.id))
    .all()
    .map(mapProjectRow);
}

export function ensureDefaultProject(
  appDb: AppDatabase,
  workspaceId: string,
  now: Date = new Date()
): ProjectDto {
  const existing = listProjectDtos(appDb, workspaceId);
  if (existing.length > 0) {
    return existing[0]!;
  }
  appDb.assertWritable();
  const db = requireDb(appDb);
  const isoTimestamp = now.toISOString();
  const record: ProjectRecord = {
    id: `proj_${uuidv7(now.getTime())}`,
    workspaceId,
    name: '默认项目',
    rootPath: null,
    color: 'jade',
    createdAt: isoTimestamp,
    updatedAt: isoTimestamp
  };
  db.insert(projects).values(record).run();
  return mapProjectRow(record);
}

export function getProjectRecord(appDb: AppDatabase, projectId: string, workspaceId: string): ProjectDto | null {
  const db = requireDb(appDb);
  const row = db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
    .get();
  return row ? mapProjectRow(row) : null;
}

export function syncExternalAgentAgentRecord(
  appDb: AppDatabase,
  input: {
    id: string;
    workspaceId: string;
    name: string;
    command: string;
    args: string[];
    enabled: boolean;
  },
  now: Date = new Date()
): AgentDto | null {
  const db = requireDb(appDb);
  const existing = db.select().from(agents).where(eq(agents.id, input.id)).get();
  if (!existing) {
    if (!input.enabled || input.command.trim() === '') return null;
    if (!appDb.db) return null;
    appDb.assertWritable();
    const isoTimestamp = now.toISOString();
    db.transaction((txDb) => {
      txDb
        .insert(agents)
        .values({
          id: input.id,
          workspaceId: input.workspaceId,
          name: input.name,
          avatarSeed: null,
          command: input.command,
          argsJson: input.args,
          envRefsJson: [],
          capabilitiesJson: null,
          health: 'stopped',
          enabled: input.enabled,
          createdAt: isoTimestamp,
          updatedAt: isoTimestamp
        })
        .run();
      txDb
        .insert(agentPermissions)
        .values({
          agentId: input.id,
          mode: DEFAULT_AGENT_PERMISSION_MODE,
          canCreateTasks: false,
          allowedRootsJson: [],
          proactiveDailyLimit: DEFAULT_PROACTIVE_DAILY_LIMIT,
          updatedAt: isoTimestamp
        })
        .run();
    });
    return getAgentDto(appDb, input.id);
  }
  if (existing.workspaceId !== input.workspaceId) return null;
  appDb.assertWritable();
  const changed =
    existing.command !== input.command ||
    JSON.stringify(existing.argsJson) !== JSON.stringify(input.args) ||
    existing.enabled !== input.enabled ||
    existing.name !== input.name;
  if (!changed) return getAgentDto(appDb, input.id);
  db.update(agents)
    .set({
      name: input.name,
      command: input.command,
      argsJson: input.args,
      enabled: input.enabled,
      ...(input.enabled ? {} : { health: 'stopped' }),
      updatedAt: now.toISOString()
    })
    .where(eq(agents.id, input.id))
    .run();
  return getAgentDto(appDb, input.id);
}
