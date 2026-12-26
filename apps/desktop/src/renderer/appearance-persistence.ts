import type { ThemePersistence } from '@cotask/ui';

export function createAppearancePersistence(): ThemePersistence | undefined {
  const bridge = typeof window !== 'undefined' ? window.api?.appearance : undefined;
  if (!bridge) {
    return undefined;
  }
  return {
    load: () => bridge.get(),
    save: (patch) => bridge.set(patch),
    subscribe: (listener) => bridge.onChanged(listener)
  };
}
