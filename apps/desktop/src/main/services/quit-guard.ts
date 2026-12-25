export interface QuitGuardOptions {
  hasRunningAgents(): boolean;
  confirm(): boolean | Promise<boolean>;
  onQuit(): void;
}

export interface QuitGuard {
  hasRunningAgents(): boolean;
  isQuitAllowed(): boolean;
  requestQuit(): Promise<boolean>;
}

export function createQuitGuard(options: QuitGuardOptions): QuitGuard {
  let allowed = false;
  let prompting = false;
  return {
    hasRunningAgents: () => options.hasRunningAgents(),
    isQuitAllowed: () => allowed,
    async requestQuit(): Promise<boolean> {
      if (allowed) {
        options.onQuit();
        return true;
      }
      if (prompting) return false;
      if (!options.hasRunningAgents()) {
        allowed = true;
        options.onQuit();
        return true;
      }
      prompting = true;
      try {
        const confirmed = await options.confirm();
        if (!confirmed) return false;
        allowed = true;
        options.onQuit();
        return true;
      } finally {
        prompting = false;
      }
    }
  };
}
