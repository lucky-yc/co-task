import type { AppDatabase } from './database';
import {
  createAgentRecord,
  ensureDefaultProject,
  getAgentDto,
  listAgentDtos
} from './repos/agents';
import { ensureDefaultWorkspace } from './repos/workspaces';

export interface MockAgentSeed {
  id: string;
  name: string;
  command: string;
  args: string[];
  avatarSeed?: string;
}

export interface CollaborationSeedResult {
  workspaceId: string;
  projectId: string;
  mockAgentId: string | null;
}

export function ensureCollaborationSeed(
  appDb: AppDatabase,
  options: { mockAgent?: MockAgentSeed | null; now?: Date } = {}
): CollaborationSeedResult {
  const now = options.now ?? new Date();
  const workspace = ensureDefaultWorkspace(appDb, now);
  if (appDb.status !== 'ready') {
    return { workspaceId: workspace.id, projectId: '', mockAgentId: null };
  }
  const project = ensureDefaultProject(appDb, workspace.id, now);
  let mockAgentId: string | null = null;
  if (options.mockAgent) {
    const existing = getAgentDto(appDb, options.mockAgent.id);
    if (existing) {
      mockAgentId = existing.id;
    } else if (listAgentDtos(appDb, workspace.id).length === 0) {
      const created = createAgentRecord(
        appDb,
        {
          id: options.mockAgent.id,
          workspaceId: workspace.id,
          name: options.mockAgent.name,
          avatarSeed: options.mockAgent.avatarSeed ?? null,
          command: options.mockAgent.command,
          args: options.mockAgent.args
        },
        now
      );
      mockAgentId = created.id;
    }
  }
  return { workspaceId: workspace.id, projectId: project.id, mockAgentId };
}
