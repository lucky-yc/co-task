import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';

export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export const ACCENTS = ['jade', 'amber', 'ink', 'crimson', 'violet'] as const;
export type Accent = (typeof ACCENTS)[number];

export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'cotask.appearance.v1';

export interface AccentMeta {
  id: Accent;
  name: string;
  description: string;
}

/** Accent palette names (proposal §4.6.4). Colors live in tokens.css. */
export const ACCENT_META: Record<Accent, AccentMeta> = {
  jade: { id: 'jade', name: '松绿', description: '默认 · 安静的纸面与松针绿' },
  amber: { id: 'amber', name: '琥珀', description: '温暖、偏桌面便签的琥珀色' },
  ink: { id: 'ink', name: '墨蓝', description: '克制的墨色与靛蓝' },
  crimson: { id: 'crimson', name: '绯红', description: '低饱和的朱砂红' },
  violet: { id: 'violet', name: '紫檀', description: '沉静的紫檀木色' }
};

export const THEME_MODE_META: Record<ThemeMode, { name: string; description: string }> = {
  light: { name: '浅色', description: '暖白纸面' },
  dark: { name: '深色', description: '墨色纸面' },
  system: { name: '跟随系统', description: '随系统外观切换' }
};

export interface AppearanceState {
  mode: ThemeMode;
  accent: Accent;
}

export interface ThemePersistence {
  load(): Promise<AppearanceState>;
  save(patch: Partial<AppearanceState>): Promise<AppearanceState>;
  subscribe?(listener: (state: AppearanceState) => void): () => void;
}

export interface ThemeContextValue extends AppearanceState {
  resolvedTheme: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  setAccent: (accent: Accent) => void;
  toggleTheme: () => void;
  syncError: string | null;
}

const DEFAULT_APPEARANCE: AppearanceState = { mode: 'system', accent: 'jade' };

function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value);
}

function isAccent(value: unknown): value is Accent {
  return typeof value === 'string' && (ACCENTS as readonly string[]).includes(value);
}

function sanitizeAppearance(raw: unknown, fallback: AppearanceState): AppearanceState {
  if (typeof raw !== 'object' || raw === null) {
    return fallback;
  }
  const record = raw as Record<string, unknown>;
  return {
    mode: isThemeMode(record['mode']) ? record['mode'] : fallback.mode,
    accent: isAccent(record['accent']) ? record['accent'] : fallback.accent
  };
}

/** Read cached appearance; falls back to defaults when storage is unavailable. */
export function readStoredAppearance(): AppearanceState {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_APPEARANCE;
    }
    return sanitizeAppearance(JSON.parse(raw), DEFAULT_APPEARANCE);
  } catch {
    // Ignore malformed or unavailable storage and use defaults.
  }
  return DEFAULT_APPEARANCE;
}

function writeStoredAppearance(state: AppearanceState): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // The cached copy is best-effort; the main process holds the authoritative value.
  }
}

function readSystemDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function applyDomAppearance(resolvedTheme: ResolvedTheme, accent: Accent): void {
  if (typeof document === 'undefined') {
    return;
  }
  const root = document.documentElement;
  root.dataset['theme'] = resolvedTheme;
  root.dataset['accent'] = accent;
  root.style.colorScheme = resolvedTheme;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  children: ReactNode;
  persistence?: ThemePersistence;
}

export function ThemeProvider({ children, persistence }: ThemeProviderProps) {
  const [appearance, setAppearance] = useState<AppearanceState>(() => readStoredAppearance());
  const [systemDark, setSystemDark] = useState<boolean>(() => readSystemDark());
  const [syncError, setSyncError] = useState<string | null>(null);
  const appearanceRef = useRef(appearance);
  const confirmedRef = useRef<AppearanceState>(appearance);
  const deferredBroadcastRef = useRef<AppearanceState | null>(null);
  const revisionRef = useRef(0);
  const pendingSavesRef = useRef(0);

  const resolvedTheme: ResolvedTheme = appearance.mode === 'system' ? (systemDark ? 'dark' : 'light') : appearance.mode;

  const commitAppearance = useCallback((next: AppearanceState): void => {
    appearanceRef.current = next;
    setAppearance(next);
    writeStoredAppearance(next);
  }, []);

  const commitConfirmed = useCallback(
    (next: AppearanceState): void => {
      confirmedRef.current = next;
      commitAppearance(next);
    },
    [commitAppearance]
  );

  // Follow OS appearance changes while mode === 'system'.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent): void => {
      setSystemDark(event.matches);
    };
    query.addEventListener('change', onChange);
    return () => {
      query.removeEventListener('change', onChange);
    };
  }, []);

  // Apply to <html> before paint so theme changes do not flash.
  useLayoutEffect(() => {
    applyDomAppearance(resolvedTheme, appearance.accent);
  }, [resolvedTheme, appearance.accent]);

  // Main-process persistence: authoritative load + broadcast subscription.
  useEffect(() => {
    if (!persistence) {
      return undefined;
    }
    let cancelled = false;
    const unsubscribe = persistence.subscribe?.((incoming) => {
      if (cancelled) {
        return;
      }
      if (pendingSavesRef.current > 0) {
        deferredBroadcastRef.current = incoming;
        return;
      }
      const next = sanitizeAppearance(incoming, appearanceRef.current);
      revisionRef.current += 1;
      commitConfirmed(next);
      setSyncError(null);
    });
    const revisionAtStart = revisionRef.current;
    void persistence
      .load()
      .then((loaded) => {
        if (cancelled || revisionRef.current !== revisionAtStart) {
          return;
        }
        commitConfirmed(sanitizeAppearance(loaded, appearanceRef.current));
      })
      .catch(() => {
        // Keep the cached appearance when the main process is unreachable.
      });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [persistence, commitConfirmed]);

  // Fallback without a preload bridge: follow localStorage updates from other windows.
  useEffect(() => {
    if (persistence) {
      return undefined;
    }
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== THEME_STORAGE_KEY || event.newValue === null) {
        return;
      }
      try {
        const parsed: unknown = JSON.parse(event.newValue);
        commitAppearance(sanitizeAppearance(parsed, appearanceRef.current));
      } catch {
        // Ignore malformed payloads from other windows.
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, [persistence, commitAppearance]);

  const applyPatch = useCallback(
    (patch: Partial<AppearanceState>): void => {
      const previous = appearanceRef.current;
      const next: AppearanceState = {
        mode: patch.mode ?? previous.mode,
        accent: patch.accent ?? previous.accent
      };
      if (next.mode === previous.mode && next.accent === previous.accent) {
        return;
      }
      const revision = revisionRef.current + 1;
      revisionRef.current = revision;
      commitAppearance(next);
      setSyncError(null);
      if (!persistence) {
        return;
      }
      pendingSavesRef.current += 1;
      void persistence
        .save(patch)
        .then((savedRaw) => {
          if (revisionRef.current !== revision) {
            return;
          }
          const saved = sanitizeAppearance(savedRaw, next);
          revisionRef.current += 1;
          commitConfirmed(saved);
          setSyncError(null);
        })
        .catch((error: unknown) => {
          if (revisionRef.current !== revision) {
            return;
          }
          revisionRef.current += 1;
          commitAppearance(confirmedRef.current);
          setSyncError(error instanceof Error && error.message ? error.message : '外观设置保存失败，请稍后重试');
        })
        .finally(() => {
          pendingSavesRef.current = Math.max(0, pendingSavesRef.current - 1);
          const deferred = deferredBroadcastRef.current;
          if (pendingSavesRef.current === 0 && deferred !== null) {
            deferredBroadcastRef.current = null;
            revisionRef.current += 1;
            commitConfirmed(sanitizeAppearance(deferred, confirmedRef.current));
          }
        });
    },
    [persistence, commitAppearance, commitConfirmed]
  );

  const setMode = useCallback(
    (mode: ThemeMode): void => {
      applyPatch({ mode });
    },
    [applyPatch]
  );

  const setAccent = useCallback(
    (accent: Accent): void => {
      applyPatch({ accent });
    },
    [applyPatch]
  );

  const toggleTheme = useCallback((): void => {
    const current = appearanceRef.current;
    const resolved: ResolvedTheme =
      current.mode === 'system' ? (readSystemDark() ? 'dark' : 'light') : current.mode;
    applyPatch({ mode: resolved === 'dark' ? 'light' : 'dark' });
  }, [applyPatch]);

  const value = useMemo<ThemeContextValue>(
    () => ({ ...appearance, resolvedTheme, setMode, setAccent, toggleTheme, syncError }),
    [appearance, resolvedTheme, setMode, setAccent, toggleTheme, syncError]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used inside <ThemeProvider>');
  }
  return context;
}
