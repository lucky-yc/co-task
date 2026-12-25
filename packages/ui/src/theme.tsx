import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react';

export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export const ACCENTS = ['jade', 'amber', 'ink', 'crimson', 'violet'] as const;
export type Accent = (typeof ACCENTS)[number];

export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'cotast.appearance.v1';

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

export interface ThemeContextValue extends AppearanceState {
  resolvedTheme: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  setAccent: (accent: Accent) => void;
  toggleTheme: () => void;
}

const DEFAULT_APPEARANCE: AppearanceState = { mode: 'system', accent: 'jade' };

function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value);
}

function isAccent(value: unknown): value is Accent {
  return typeof value === 'string' && (ACCENTS as readonly string[]).includes(value);
}

/** Read persisted appearance; falls back to light/system defaults when storage is unavailable. */
export function readStoredAppearance(): AppearanceState {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_APPEARANCE;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as Record<string, unknown>;
      return {
        mode: isThemeMode(record['mode']) ? record['mode'] : DEFAULT_APPEARANCE.mode,
        accent: isAccent(record['accent']) ? record['accent'] : DEFAULT_APPEARANCE.accent
      };
    }
  } catch {
    // Ignore malformed or unavailable storage and use defaults.
  }
  return DEFAULT_APPEARANCE;
}

function writeStoredAppearance(state: AppearanceState): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Persistence is best-effort for the prototype.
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
}

export function ThemeProvider({ children }: ThemeProviderProps) {
  const [appearance, setAppearance] = useState<AppearanceState>(() => readStoredAppearance());
  const [systemDark, setSystemDark] = useState<boolean>(() => readSystemDark());

  const resolvedTheme: ResolvedTheme = appearance.mode === 'system' ? (systemDark ? 'dark' : 'light') : appearance.mode;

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

  // Persist and broadcast to other windows (main window <-> todo widget).
  useEffect(() => {
    writeStoredAppearance(appearance);
  }, [appearance]);

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== THEME_STORAGE_KEY || event.newValue === null) {
        return;
      }
      try {
        const parsed: unknown = JSON.parse(event.newValue);
        if (typeof parsed !== 'object' || parsed === null) {
          return;
        }
        const record = parsed as Record<string, unknown>;
        setAppearance((prev) => ({
          mode: isThemeMode(record['mode']) ? record['mode'] : prev.mode,
          accent: isAccent(record['accent']) ? record['accent'] : prev.accent
        }));
      } catch {
        // Ignore malformed payloads from other windows.
      }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setMode = useCallback((mode: ThemeMode): void => {
    setAppearance((prev) => ({ ...prev, mode }));
  }, []);

  const setAccent = useCallback((accent: Accent): void => {
    setAppearance((prev) => ({ ...prev, accent }));
  }, []);

  const toggleTheme = useCallback((): void => {
    setAppearance((prev) => {
      const current: ResolvedTheme =
        prev.mode === 'system' ? (readSystemDark() ? 'dark' : 'light') : prev.mode;
      return { ...prev, mode: current === 'dark' ? 'light' : 'dark' };
    });
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ ...appearance, resolvedTheme, setMode, setAccent, toggleTheme }),
    [appearance, resolvedTheme, setMode, setAccent, toggleTheme]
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
