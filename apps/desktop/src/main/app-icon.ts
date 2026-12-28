import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface ResolveAppIconOptions {
  isPackaged: boolean;
  resourcesPath: string;
  mainDir: string;
}

export function resolveAppIconPath(options: ResolveAppIconOptions): string | null {
  const candidate = options.isPackaged
    ? join(options.resourcesPath, 'icon.png')
    : join(options.mainDir, '../../resources/icon.png');
  return existsSync(candidate) ? candidate : null;
}
