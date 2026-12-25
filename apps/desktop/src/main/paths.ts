import { resolve } from 'node:path';

export interface ResolveDataDirOptions {
  isPackaged: boolean;
  userDataDir: string;
  envDataDir?: string;
}

export function resolveDataDir(options: ResolveDataDirOptions): string {
  if (!options.isPackaged) {
    const override = options.envDataDir?.trim();
    if (override) {
      return resolve(override);
    }
  }
  return options.userDataDir;
}
