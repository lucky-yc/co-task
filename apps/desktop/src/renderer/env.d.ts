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

  interface CotastApi {
    platform: string;
    versions: {
      electron: string;
      chrome: string;
    };
    widget: CotastWidgetBridge;
  }

  interface Window {
    api?: CotastApi;
  }
}
