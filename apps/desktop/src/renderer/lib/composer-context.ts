import type { Session } from '../fixtures/types';
import {
  groupSessionsByWorkspace,
  isAgentScratchWorkspaceCwd,
  workspaceNameFromCwd
} from './sessionWorkspace';

export interface ComposerWorkspaceRef {
  cwd: string;
  name: string;
  custom: boolean;
  sessionCount: number;
}

export interface CustomWorkspaceEntry {
  cwd: string;
  name: string;
}

const SIDEBAR_PREFS_KEY = 'cotask.sidebar.workspacePrefs.v1';

export function loadCustomWorkspaces(): CustomWorkspaceEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SIDEBAR_PREFS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return [];
    const customWorkspaces = (parsed as { customWorkspaces?: unknown }).customWorkspaces;
    if (!Array.isArray(customWorkspaces)) return [];
    const result: CustomWorkspaceEntry[] = [];
    for (const item of customWorkspaces) {
      if (!item || typeof item !== 'object') continue;
      const record = item as { cwd?: unknown; name?: unknown };
      if (typeof record.cwd !== 'string' || !record.cwd.trim()) continue;
      const name = typeof record.name === 'string' ? record.name.trim() : '';
      result.push({ cwd: record.cwd.trim(), name });
    }
    return result;
  } catch {
    return [];
  }
}

export function buildWorkspaceRefs(
  sessions: Session[],
  currentCwd: string | null | undefined,
  customWorkspaces: CustomWorkspaceEntry[] = loadCustomWorkspaces()
): ComposerWorkspaceRef[] {
  const map = new Map<string, ComposerWorkspaceRef>();
  const upsert = (cwd: string, name: string, custom: boolean, sessionCount: number): void => {
    const trimmed = cwd.trim();
    if (!trimmed || isAgentScratchWorkspaceCwd(trimmed)) return;
    const key = trimmed.toLowerCase();
    const existing = map.get(key);
    if (existing) {
      existing.sessionCount += sessionCount;
      if (custom) {
        existing.custom = true;
        existing.name = name.trim() || existing.name;
      }
      return;
    }
    map.set(key, {
      cwd: trimmed,
      name: name.trim() || workspaceNameFromCwd(trimmed) || trimmed,
      custom,
      sessionCount
    });
  };
  for (const custom of customWorkspaces) {
    upsert(custom.cwd, custom.name, true, 0);
  }
  for (const group of groupSessionsByWorkspace(sessions, 'recent')) {
    upsert(group.cwd, group.name, false, group.sessions.length);
  }
  if (currentCwd && currentCwd.trim()) {
    upsert(currentCwd, workspaceNameFromCwd(currentCwd), false, 0);
  }
  return [...map.values()];
}
