import {
  AppError,
  appearancePatchSchema,
  DEFAULT_APPEARANCE,
  parseAppearance,
  patchAppearance,
  type AppearancePatch,
  type AppearanceState,
  type ThemeMode
} from '@cotask/core';

export const APPEARANCE_SETTINGS_KEY = 'appearance';

export interface AppearanceStore {
  get(key: string): unknown;
  set(key: string, value: unknown, now?: Date): void;
}

export interface AppearanceThemeTarget {
  setThemeSource(mode: ThemeMode): void;
}

export interface AppearanceServiceOptions {
  store: AppearanceStore;
  themeSource: AppearanceThemeTarget;
  broadcast?: (state: AppearanceState) => void;
  now?: () => Date;
}

export interface AppearanceService {
  get(): AppearanceState;
  set(patch: AppearancePatch): AppearanceState;
}

export function createAppearanceService(options: AppearanceServiceOptions): AppearanceService {
  const now = options.now ?? ((): Date => new Date());
  let current: AppearanceState = parseAppearance(options.store.get(APPEARANCE_SETTINGS_KEY));
  options.themeSource.setThemeSource(current.mode);

  return {
    get(): AppearanceState {
      return { ...current };
    },
    set(patch: AppearancePatch): AppearanceState {
      const parsed = appearancePatchSchema.safeParse(patch);
      if (!parsed.success) {
        throw new AppError('VALIDATION_FAILED', '外观设置校验失败', {
          details: {
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.map((part) => String(part)).join('.'),
              code: issue.code
            }))
          }
        });
      }
      const next = patchAppearance(current, parsed.data);
      options.store.set(APPEARANCE_SETTINGS_KEY, next, now());
      current = next;
      options.themeSource.setThemeSource(next.mode);
      options.broadcast?.({ ...next });
      return { ...next };
    }
  };
}

export { DEFAULT_APPEARANCE };
