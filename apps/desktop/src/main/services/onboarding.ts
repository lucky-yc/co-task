import {
  AppError,
  ONBOARDING_SETTINGS_KEY,
  onboardingCompleteInputSchema,
  onboardingStateSchema,
  type OnboardingCompleteInput,
  type OnboardingState
} from '@cotast/core';

export interface OnboardingStore {
  get(key: string): unknown;
  set(key: string, value: unknown, now?: Date): void;
}

export interface OnboardingServiceOptions {
  store: OnboardingStore;
  now?: () => Date;
}

export interface OnboardingService {
  get(): OnboardingState;
  complete(input: OnboardingCompleteInput): OnboardingState;
}

function defaultState(): OnboardingState {
  return { completed: false, widgetEnabled: true, completedAt: null };
}

function readState(store: OnboardingStore): OnboardingState {
  const parsed = onboardingStateSchema.safeParse(store.get(ONBOARDING_SETTINGS_KEY));
  return parsed.success ? parsed.data : defaultState();
}

export function createOnboardingService(options: OnboardingServiceOptions): OnboardingService {
  const now = options.now ?? ((): Date => new Date());
  let current = readState(options.store);

  return {
    get(): OnboardingState {
      return { ...current };
    },
    complete(input: OnboardingCompleteInput): OnboardingState {
      const parsed = onboardingCompleteInputSchema.safeParse(input);
      if (!parsed.success) {
        throw new AppError('VALIDATION_FAILED', '首次引导设置校验失败', {
          details: {
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.map((part) => String(part)).join('.'),
              code: issue.code
            }))
          }
        });
      }
      const next: OnboardingState = {
        completed: true,
        widgetEnabled: parsed.data.widgetEnabled,
        completedAt: current.completedAt ?? now().toISOString()
      };
      options.store.set(ONBOARDING_SETTINGS_KEY, next, now());
      current = next;
      return { ...next };
    }
  };
}
