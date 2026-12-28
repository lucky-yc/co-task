import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveAppIconPath } from '../../src/main/app-icon';

describe('app icon path', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
    roots.length = 0;
  });

  function createWorkspace(): string {
    const root = mkdtempSync(join(tmpdir(), 'cotask-icon-'));
    roots.push(root);
    return root;
  }

  it('resolves the project icon from the desktop resources directory in development', () => {
    const root = createWorkspace();
    const mainDir = join(root, 'out', 'main');
    mkdirSync(join(root, 'resources'), { recursive: true });
    mkdirSync(mainDir, { recursive: true });
    writeFileSync(join(root, 'resources', 'icon.png'), 'png');
    expect(resolveAppIconPath({ isPackaged: false, resourcesPath: join(root, 'unused'), mainDir })).toBe(
      join(root, 'resources', 'icon.png')
    );
  });

  it('resolves the extraResources icon when packaged', () => {
    const root = createWorkspace();
    const resourcesPath = join(root, 'resources');
    mkdirSync(resourcesPath, { recursive: true });
    writeFileSync(join(resourcesPath, 'icon.png'), 'png');
    expect(
      resolveAppIconPath({ isPackaged: true, resourcesPath, mainDir: join(root, 'out', 'main') })
    ).toBe(join(resourcesPath, 'icon.png'));
  });

  it('returns null when the icon file is absent', () => {
    const root = createWorkspace();
    expect(
      resolveAppIconPath({ isPackaged: true, resourcesPath: join(root, 'resources'), mainDir: root })
    ).toBeNull();
  });
});
