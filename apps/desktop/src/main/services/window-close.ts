import { z } from 'zod';

export const WINDOW_CLOSE_BEHAVIOR_SETTINGS_KEY = 'window.close-behavior';

const rememberedCloseActionSchema = z.enum(['minimize-to-tray', 'quit']);
export type RememberedWindowCloseAction = z.infer<typeof rememberedCloseActionSchema>;
export type SavedWindowCloseIntent = RememberedWindowCloseAction | 'prompt';

export interface WindowCloseStore {
  get(key: string): unknown;
  set(key: string, value: unknown, now?: Date): void;
}

export function readWindowCloseBehavior(store: WindowCloseStore): RememberedWindowCloseAction | null {
  const parsed = rememberedCloseActionSchema.safeParse(store.get(WINDOW_CLOSE_BEHAVIOR_SETTINGS_KEY));
  return parsed.success ? parsed.data : null;
}

export function rememberWindowCloseBehavior(
  store: WindowCloseStore,
  action: RememberedWindowCloseAction,
  now: Date = new Date()
): void {
  store.set(WINDOW_CLOSE_BEHAVIOR_SETTINGS_KEY, action, now);
}

export function resolveWindowCloseIntent(
  behavior: RememberedWindowCloseAction | null,
  trayAvailable: boolean
): SavedWindowCloseIntent {
  if (behavior === 'quit') return 'quit';
  if (behavior === 'minimize-to-tray' && trayAvailable) return 'minimize-to-tray';
  return 'prompt';
}
