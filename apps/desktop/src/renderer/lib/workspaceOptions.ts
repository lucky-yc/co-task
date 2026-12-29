import { useEffect, useMemo, useState } from 'react';
import type { Session } from '../fixtures/types';
import { groupSessionsByWorkspace, isAgentScratchWorkspaceCwd, workspaceNameFromCwd } from './sessionWorkspace';
import { readStoredCustomWorkspaces, subscribeCustomWorkspaces, type CustomWorkspaceEntry } from './customWorkspaces';

export interface WorkspaceOption {
  cwd: string;
  name: string;
  custom: boolean;
  sessionCount: number;
}

export function buildWorkspaceOptions(sessions: Session[], extraCwd?: string): WorkspaceOption[] {
  const map = new Map<string, WorkspaceOption>();
  const upsert = (cwd: string, name: string, custom: boolean, sessionCount: number): void => {
    const trimmed = cwd.trim();
    if (!trimmed || isAgentScratchWorkspaceCwd(trimmed)) return;
    const key = trimmed.toLowerCase();
    const existing = map.get(key);
    if (existing) {
      existing.sessionCount += sessionCount;
      if (custom) {
        existing.custom = true;
        if (name.trim()) existing.name = name.trim();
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
  for (const custom of readStoredCustomWorkspaces()) {
    upsert(custom.cwd, custom.name, true, 0);
  }
  for (const group of groupSessionsByWorkspace(sessions, 'recent')) {
    upsert(group.cwd, group.name, false, group.sessions.length);
  }
  if (extraCwd?.trim()) {
    upsert(extraCwd, workspaceNameFromCwd(extraCwd), false, 0);
  }
  return [...map.values()];
}

export function useStoredCustomWorkspaces(): CustomWorkspaceEntry[] {
  const [entries, setEntries] = useState<CustomWorkspaceEntry[]>(readStoredCustomWorkspaces);
  useEffect(
    () =>
      subscribeCustomWorkspaces((list) => {
        setEntries(list);
      }),
    []
  );
  return entries;
}

export function useWorkspaceOptions(sessions: Session[], extraCwd?: string): WorkspaceOption[] {
  const customEntries = useStoredCustomWorkspaces();
  return useMemo(() => {
    const map = new Map<string, WorkspaceOption>();
    const upsert = (cwd: string, name: string, custom: boolean, sessionCount: number): void => {
      const trimmed = cwd.trim();
      if (!trimmed || isAgentScratchWorkspaceCwd(trimmed)) return;
      const key = trimmed.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.sessionCount += sessionCount;
        if (custom) {
          existing.custom = true;
          if (name.trim()) existing.name = name.trim();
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
    for (const custom of customEntries) {
      upsert(custom.cwd, custom.name, true, 0);
    }
    for (const group of groupSessionsByWorkspace(sessions, 'recent')) {
      upsert(group.cwd, group.name, false, group.sessions.length);
    }
    if (extraCwd?.trim()) {
      upsert(extraCwd, workspaceNameFromCwd(extraCwd), false, 0);
    }
    return [...map.values()];
  }, [customEntries, extraCwd, sessions]);
}
