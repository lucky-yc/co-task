import { EXTERNAL_AGENT_PROVIDER_IDS, type ExternalAgentProviderId } from '@cotask/core';
import type { Session } from '../fixtures/types';

export interface WorkspaceGroup {
  cwd: string;
  name: string;
  sessions: Session[];
}

const EXTERNAL_WORKSPACE_LABELS: Record<string, string> = {
  'external:qoder-cn': 'Qoder CN',
  'external:workbuddy': 'WorkBuddy',
  'external:doubao': '豆包'
};

function safeDecodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function externalAgentProviderIdFromAgentId(
  agentId: string | undefined | null
): ExternalAgentProviderId | null {
  if (!agentId || !agentId.startsWith('external:')) return null;
  const candidate = agentId.slice('external:'.length);
  return (EXTERNAL_AGENT_PROVIDER_IDS as readonly string[]).includes(candidate)
    ? (candidate as ExternalAgentProviderId)
    : null;
}

export function isAgentScratchWorkspaceCwd(cwd: string): boolean {
  const trimmed = cwd.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return false;
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  if (parts.length < 2) return false;
  const parent = (parts[parts.length - 2] ?? '').toLowerCase();
  if (parent !== 'agents') return false;
  const leaf = safeDecodeSegment(parts[parts.length - 1] ?? '');
  return leaf === 'agent_mock' || leaf.startsWith('external:');
}

export function workspaceNameFromCwd(cwd: string): string {
  const trimmed = cwd.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  const base = safeDecodeSegment(parts[parts.length - 1] ?? trimmed);
  if (EXTERNAL_WORKSPACE_LABELS[base]) return EXTERNAL_WORKSPACE_LABELS[base] ?? base;
  if (base.startsWith('external:') && base.length > 'external:'.length) {
    return base.slice('external:'.length);
  }
  return base;
}

export function sessionWorkspaceName(session: Session): string {
  return workspaceNameFromCwd(session.cwd);
}

export function hasWorkspaceDirectory(session: Session): boolean {
  const cwd = session.cwd.trim();
  return cwd.length > 0 && !isAgentScratchWorkspaceCwd(cwd);
}

function activityTime(session: Session): number {
  return typeof session.updatedAt === 'number' && Number.isFinite(session.updatedAt) ? session.updatedAt : 0;
}

export function latestSessionActivity(sessions: Session[]): number {
  let latest = 0;
  for (const session of sessions) {
    const value = activityTime(session);
    if (value > latest) latest = value;
  }
  return latest;
}

export function sortSessions(sessions: Session[], sortMode: 'recent' | 'name'): Session[] {
  if (sortMode === 'name') {
    return [...sessions].sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  }
  return [...sessions].sort((a, b) => activityTime(b) - activityTime(a));
}

export function groupSessionsByWorkspace(
  sessions: Session[],
  sortMode: 'recent' | 'name' = 'recent'
): WorkspaceGroup[] {
  const map = new Map<string, Session[]>();
  for (const session of sessions) {
    if (!hasWorkspaceDirectory(session)) continue;
    const list = map.get(session.cwd) ?? [];
    list.push(session);
    map.set(session.cwd, list);
  }
  const groups = [...map.entries()].map(([cwd, list]) => ({
    cwd,
    name: workspaceNameFromCwd(cwd) || cwd,
    sessions: sortSessions(list, sortMode)
  }));
  if (sortMode === 'name') {
    groups.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  } else {
    groups.sort((a, b) => latestSessionActivity(b.sessions) - latestSessionActivity(a.sessions));
  }
  return groups;
}
