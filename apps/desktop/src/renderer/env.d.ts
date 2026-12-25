import type { AppearancePatch, AppearanceState, SystemStatus } from '@cotast/core';

export {};

declare global {
  interface WidgetBridgeState {
    x?: number;
    y?: number;
    alpha: number;
    folded: boolean;
    privacy: boolean;
    clickThrough: boolean;
  }

  interface CotastWidgetBridge {
    getState(): Promise<WidgetBridgeState>;
    setFolded(folded: boolean): void;
    setPrivacy(privacy: boolean): void;
    setClickThrough(enabled: boolean): void;
    restore(): void;
    onState(listener: (state: WidgetBridgeState) => void): () => void;
  }

  interface CotastAppearanceBridge {
    get(): Promise<AppearanceState>;
    set(patch: AppearancePatch): Promise<AppearanceState>;
    onChanged(listener: (state: AppearanceState) => void): () => void;
  }

  interface CotastSystemBridge {
    getStatus(): Promise<SystemStatus>;
  }

  interface CotastApi {
    platform: string;
    versions: {
      electron: string;
      chrome: string;
    };
    widget: CotastWidgetBridge;
    appearance: CotastAppearanceBridge;
    system: CotastSystemBridge;
  }

  interface Window {
    api?: CotastApi;
  }
}
