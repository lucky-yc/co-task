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
  return session.cwd.trim().length > 0;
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
    sessions: sortMode === 'name' ? [...list].sort((a, b) => a.title.localeCompare(b.title, 'zh-CN')) : list
  }));
  if (sortMode === 'name') {
    groups.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }
  return groups;
}

export function sortSessions(sessions: Session[], sortMode: 'recent' | 'name'): Session[] {
  return sortMode === 'name' ? [...sessions].sort((a, b) => a.title.localeCompare(b.title, 'zh-CN')) : sessions;
}
