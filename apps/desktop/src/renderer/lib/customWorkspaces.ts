export interface CustomWorkspaceEntry {
  cwd: string;
  name: string;
}

export const WORKSPACE_PREFS_KEY = 'cotask.sidebar.workspacePrefs.v1';
export const CUSTOM_WORKSPACES_EVENT = 'cotask:custom-workspaces-changed';

function normalizeCustomWorkspaces(value: unknown): CustomWorkspaceEntry[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: CustomWorkspaceEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as { cwd?: unknown; name?: unknown };
    if (typeof record.cwd !== 'string' || !record.cwd.trim()) continue;
    const cwd = record.cwd.trim();
    const key = cwd.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ cwd, name: typeof record.name === 'string' ? record.name.trim() : '' });
  }
  return result;
}

function hasStorage(): boolean {
  return typeof localStorage !== 'undefined';
}

export function readStoredCustomWorkspaces(): CustomWorkspaceEntry[] {
  if (!hasStorage()) return [];
  try {
    const raw = localStorage.getItem(WORKSPACE_PREFS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return [];
    return normalizeCustomWorkspaces((parsed as { customWorkspaces?: unknown }).customWorkspaces);
  } catch {
    return [];
  }
}

function emit(list: CustomWorkspaceEntry[]): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<CustomWorkspaceEntry[]>(CUSTOM_WORKSPACES_EVENT, { detail: list }));
}

export function publishCustomWorkspaces(next: CustomWorkspaceEntry[]): void {
  emit(normalizeCustomWorkspaces(next));
}

export function writeStoredCustomWorkspaces(next: CustomWorkspaceEntry[]): CustomWorkspaceEntry[] {
  const normalized = normalizeCustomWorkspaces(next);
  if (hasStorage()) {
    try {
      const raw = localStorage.getItem(WORKSPACE_PREFS_KEY);
      let prefs: Record<string, unknown> = {};
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          prefs = parsed as Record<string, unknown>;
        }
      }
      localStorage.setItem(WORKSPACE_PREFS_KEY, JSON.stringify({ ...prefs, customWorkspaces: normalized }));
    } catch {
      // localStorage 不可用时仅保留内存与事件通知。
    }
  }
  emit(normalized);
  return normalized;
}

export function addCustomWorkspace(entry: CustomWorkspaceEntry): CustomWorkspaceEntry[] {
  const cwd = entry.cwd.trim();
  const name = entry.name.trim();
  if (!cwd) return readStoredCustomWorkspaces();
  const existing = readStoredCustomWorkspaces();
  const duplicate = existing.find((item) => item.cwd.toLowerCase() === cwd.toLowerCase());
  if (duplicate) {
    return writeStoredCustomWorkspaces(
      existing.map((item) =>
        item.cwd.toLowerCase() === cwd.toLowerCase() ? { cwd: item.cwd, name: name || item.name } : item
      )
    );
  }
  return writeStoredCustomWorkspaces([...existing, { cwd, name }]);
}

export function subscribeCustomWorkspaces(listener: (list: CustomWorkspaceEntry[]) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onCustom = (event: Event) => {
    listener(normalizeCustomWorkspaces((event as CustomEvent<CustomWorkspaceEntry[]>).detail));
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === WORKSPACE_PREFS_KEY) {
      listener(readStoredCustomWorkspaces());
    }
  };
  window.addEventListener(CUSTOM_WORKSPACES_EVENT, onCustom as EventListener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CUSTOM_WORKSPACES_EVENT, onCustom as EventListener);
    window.removeEventListener('storage', onStorage);
  };
}
