export type AppShortcutId = 'quick-capture';

export interface AppShortcutSpec {
  id: AppShortcutId;
  candidates: readonly string[];
}

export const APP_SHORTCUT_SPECS: readonly AppShortcutSpec[] = [
  {
    id: 'quick-capture',
    candidates: ['CommandOrControl+Shift+Space', 'Alt+Shift+Space', 'CommandOrControl+Alt+Space']
  }
];

export interface GlobalShortcutTarget {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
  isRegistered(accelerator: string): boolean;
}

export interface AppShortcutServiceOptions {
  target: GlobalShortcutTarget;
  handlers: Record<AppShortcutId, () => void>;
  specs?: readonly AppShortcutSpec[];
  log?: (message: string) => void;
}

export interface AppShortcutService {
  getActiveAccelerator(id: AppShortcutId): string | null;
  getRegistered(): ReadonlyArray<{ id: AppShortcutId; accelerator: string }>;
  dispose(): void;
}

export function createAppShortcutService(options: AppShortcutServiceOptions): AppShortcutService {
  const specs = options.specs ?? APP_SHORTCUT_SPECS;
  const log = options.log ?? ((): void => undefined);
  const active = new Map<AppShortcutId, string>();
  const register = (spec: AppShortcutSpec): void => {
    for (const candidate of spec.candidates) {
      try {
        const registered = options.target.register(candidate, () => {
          try {
            options.handlers[spec.id]();
          } catch (error) {
            log(`shortcut handler ${spec.id} failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        });
        if (registered && options.target.isRegistered(candidate)) {
          active.set(spec.id, candidate);
          return;
        }
        if (registered) {
          options.target.unregister(candidate);
        }
      } catch (error) {
        log(
          `shortcut ${spec.id} candidate ${candidate} failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    log(`shortcut ${spec.id} could not be registered`);
  };
  for (const spec of specs) {
    register(spec);
  }
  return {
    getActiveAccelerator: (id) => active.get(id) ?? null,
    getRegistered: () =>
      [...active.entries()].map(([id, accelerator]) => ({ id, accelerator })),
    dispose: () => {
      for (const accelerator of active.values()) {
        try {
          options.target.unregister(accelerator);
        } catch {
          // Best-effort cleanup during shutdown.
        }
      }
      active.clear();
    }
  };
}
