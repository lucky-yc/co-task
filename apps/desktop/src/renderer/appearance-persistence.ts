import type { ThemePersistence } from '@cotast/ui';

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
