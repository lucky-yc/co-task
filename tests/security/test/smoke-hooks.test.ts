import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isLoopbackUpdateFeed, resolveSmokeHooks } from '../../../apps/desktop/src/main/smoke-hooks';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const outDir = path.resolve('cotast-smoke-out');

describe('security: production smoke/update hooks require explicit CLI switches', () => {
  it('ignores ambient environment-only invocations', () => {
    expect(resolveSmokeHooks(['electron', 'main/index.js'])).toEqual({});
    expect(resolveSmokeHooks([])).toEqual({});
  });

  it('parses explicit db/sqlite smoke switches', () => {
    expect(
      resolveSmokeHooks(['electron', 'main/index.js', `--cotast-smoke-db-out=${outDir}`])
    ).toEqual({ dbOutPath: outDir });
    expect(
      resolveSmokeHooks(['electron', 'main/index.js', `--cotast-smoke-sqlite-out=${outDir}`])
    ).toEqual({ sqliteOutPath: outDir });
    expect(resolveSmokeHooks(['electron', '--cotast-smoke-sqlite-out='])).toEqual({});
  });

  it('parses explicit update smoke switches only for loopback absolute paths', () => {
    expect(
      resolveSmokeHooks([
        'CoTast.exe',
        '--cotast-smoke-update-feed=http://127.0.0.1:4321/',
        `--cotast-smoke-update-out=${outDir}`,
        '--cotast-smoke-update-exit',
        '--cotast-smoke-update-install'
      ])
    ).toEqual({
      update: {
        feedUrl: 'http://127.0.0.1:4321/',
        outDir,
        exitWhenDone: true,
        install: true
      }
    });
    expect(
      resolveSmokeHooks([
        'CoTast.exe',
        '--cotast-smoke-update-feed=https://evil.test/feed/',
        `--cotast-smoke-update-out=${outDir}`
      ])
    ).toEqual({});
    expect(
      resolveSmokeHooks([
        'CoTast.exe',
        '--cotast-smoke-update-feed=file:///tmp/feed',
        `--cotast-smoke-update-out=${outDir}`
      ])
    ).toEqual({});
    expect(
      resolveSmokeHooks(['CoTast.exe', '--cotast-smoke-update-feed=http://127.0.0.1:1/', '--cotast-smoke-update-out=relative'])
    ).toEqual({});
    expect(
      resolveSmokeHooks(['CoTast.exe', '--cotast-smoke-update-feed=http://127.0.0.1:1/', '--cotast-smoke-update-exit'])
    ).toEqual({});
    expect(isLoopbackUpdateFeed('http://localhost:8080/feed')).toBe(true);
    expect(isLoopbackUpdateFeed('http://[::1]:8080/feed')).toBe(true);
    expect(isLoopbackUpdateFeed('http://user:pass@127.0.0.1:8080/feed')).toBe(false);
    expect(isLoopbackUpdateFeed('ftp://127.0.0.1/feed')).toBe(false);
  });

  it('parses the bridge smoke switch only for packaged apps and absolute paths', () => {
    const outPath = path.join(outDir, 'bridge-probe.json');
    expect(
      resolveSmokeHooks(['CoTast.exe', `--cotast-smoke-bridge-out=${outPath}`], { packaged: true })
    ).toEqual({
      bridge: {
        outPath,
        dataDir: path.join(outDir, 'bridge-data')
      }
    });
    expect(
      resolveSmokeHooks(['CoTast.exe', `--cotast-smoke-bridge-out=${outPath}`])
    ).toEqual({});
    expect(
      resolveSmokeHooks(['CoTast.exe', `--cotast-smoke-bridge-out=${outPath}`], { packaged: false })
    ).toEqual({});
    expect(
      resolveSmokeHooks(['CoTast.exe', '--cotast-smoke-bridge-out=relative/bridge-probe.json'], {
        packaged: true
      })
    ).toEqual({});
    expect(resolveSmokeHooks(['CoTast.exe', '--cotast-smoke-bridge-out='], { packaged: true })).toEqual({});
  });

  it('keeps COTAST_SMOKE_*/COTAST_UPDATE_SMOKE_* environment reads out of main sources', () => {
    for (const file of [
      'index.ts',
      'update-smoke.ts',
      'smoke-hooks.ts',
      path.join('services', 'collaboration-runtime.ts')
    ]) {
      const source = readFileSync(path.join(repoRoot, 'apps', 'desktop', 'src', 'main', file), 'utf8');
      expect(source, file).not.toMatch(/COTAST_(?:SMOKE|UPDATE_SMOKE)/);
    }
  });
});
