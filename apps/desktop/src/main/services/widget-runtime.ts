import type { AppDatabase } from '../db/database';
import { createSettingsRepo } from '../db/repos/settings';
import {
  createWidgetWindow,
  type WidgetController,
  type WidgetOpenTarget,
  type WidgetState,
  type WidgetStateStore
} from '../windows/widget-window';

export const WIDGET_STATE_SETTING_KEY = 'widget.state';

export interface WidgetRuntimeOptions {
  appDb: AppDatabase;
  preloadPath: string;
  widgetUrl: string;
  onOpenTask?: (target: WidgetOpenTarget) => void;
  onStateChange?: (state: WidgetState) => void;
  isAppQuitting?: () => boolean;
  log?: (message: string) => void;
}

export interface WidgetRuntime {
  readonly controller: WidgetController;
  show(): void;
  hide(): void;
  toggleVisible(): void;
  isVisible(): boolean;
  setClickThrough(enabled: boolean): void;
  toggleClickThrough(): void;
  restoreFromClickThrough(): void;
  getState(): WidgetState;
  destroy(): void;
}

function createSettingsWidgetStateStore(appDb: AppDatabase): WidgetStateStore {
  const settings = createSettingsRepo(appDb);
  return {
    load: () => settings.get(WIDGET_STATE_SETTING_KEY),
    save: (state) => {
      settings.set(WIDGET_STATE_SETTING_KEY, state);
    }
  };
}

export async function createWidgetRuntime(options: WidgetRuntimeOptions): Promise<WidgetRuntime> {
  const store = createSettingsWidgetStateStore(options.appDb);
  const controller = await createWidgetWindow({
    preloadPath: options.preloadPath,
    widgetUrl: options.widgetUrl,
    stateStore: store,
    ...(options.onOpenTask ? { onOpenTask: options.onOpenTask } : {}),
    ...(options.onStateChange ? { onStateChange: options.onStateChange } : {}),
    ...(options.isAppQuitting ? { shouldAllowClose: options.isAppQuitting } : {})
  });

  return {
    controller,
    show: () => controller.show(),
    hide: () => controller.hide(),
    toggleVisible: () => {
      if (controller.isVisible()) {
        controller.hide();
      } else {
        controller.show();
      }
    },
    isVisible: () => controller.isVisible(),
    setClickThrough: (enabled: boolean) => controller.setClickThrough(enabled),
    toggleClickThrough: () => {
      if (controller.getState().clickThrough) {
        controller.restoreFromClickThrough();
      } else {
        controller.setClickThrough(true);
      }
    },
    restoreFromClickThrough: () => controller.restoreFromClickThrough(),
    getState: () => controller.getState(),
    destroy: () => {
      controller.destroy();
    }
  };
}
