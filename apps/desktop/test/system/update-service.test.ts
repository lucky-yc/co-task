import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { UpdateEvent } from '@cotask/core';
import { compareVersions, parseVersion } from '../../src/main/services/updates/semver';
import {
  UPDATE_PREFERENCES_SETTINGS_KEY,
  UPDATE_RELEASES_API_URL,
  createUpdateService,
  type UpdateFetch,
  type UpdateFetchInit,
  type UpdateFetchResponse,
  type UpdateServiceOptions,
  type UpdateStore
} from '../../src/main/services/updates/update-service';

const API_URL = UPDATE_RELEASES_API_URL;
const ASSET_BASE = 'https://github.com/lucky-yc/co-task/releases/download';

function memoryStore(initial: Record<string, unknown> = {}): UpdateStore & {
  entries: Map<string, unknown>;
} {
  const entries = new Map<string, unknown>(Object.entries(initial));
  return {
    entries,
    get(key) {
      return entries.get(key);
    },
    set(key, value) {
      entries.set(key, value);
    }
  };
}

interface FixtureAsset {
  name: string;
  url?: string;
  digest?: string | null;
  size?: number;
}

interface FixtureRelease {
  tag: string;
  draft?: boolean;
  prerelease?: boolean;
  body?: string | null;
  htmlUrl?: string;
  publishedAt?: string | null;
  assets?: FixtureAsset[];
}

function releasePayload(overrides: FixtureRelease) {
  const assets = (overrides.assets ?? [{ name: `CoTask-Setup-${overrides.tag.replace(/^[vV]/, '')}.exe` }]).map(
    (asset) => ({
      name: asset.name,
      browser_download_url: asset.url ?? `${ASSET_BASE}/${overrides.tag}/${asset.name}`,
      size: asset.size ?? 1024,
      digest: asset.digest ?? null
    })
  );
  return {
    tag_name: overrides.tag,
    draft: overrides.draft ?? false,
    prerelease: overrides.prerelease ?? false,
    body: overrides.body ?? null,
    html_url: overrides.htmlUrl ?? `https://github.com/lucky-yc/co-task/releases/tag/${overrides.tag}`,
    published_at: overrides.publishedAt ?? '2026-12-01T00:00:00Z',
    assets
  };
}

function jsonResponse(payload: unknown, status = 200): UpdateFetchResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    body: null,
    async json() {
      return payload;
    }
  };
}

function binaryResponse(content: Buffer, chunkSize = 4, headers: Record<string, string> = {}): UpdateFetchResponse {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < content.length; offset += chunkSize) {
    chunks.push(content.subarray(offset, offset + chunkSize));
  }
  let index = 0;
  return {
    ok: true,
    status: 200,
    headers: {
      get(name: string) {
        return headers[name.toLowerCase()] ?? null;
      }
    },
    body: {
      getReader() {
        return {
          async read() {
            if (index >= chunks.length) return { done: true };
            return { done: false, value: chunks[index++] };
          }
        };
      }
    },
    async json() {
      throw new Error('unexpected json');
    }
  };
}

function createFetch(
  releases: unknown,
  assetResponses: Record<string, UpdateFetchResponse | (() => UpdateFetchResponse)> = {}
): { fetch: UpdateFetch; calls: Array<{ url: string; init: UpdateFetchInit | undefined }> } {
  const calls: Array<{ url: string; init: UpdateFetchInit | undefined }> = [];
  const fetch: UpdateFetch = async (url, init) => {
    calls.push({ url, init });
    if (url === API_URL) return jsonResponse(releases);
    const handler = assetResponses[url];
    if (!handler) return jsonResponse({ message: 'not found' }, 404);
    return typeof handler === 'function' ? handler() : handler;
  };
  return { fetch, calls };
}

async function waitForEvent(
  events: UpdateEvent[],
  predicate: (event: UpdateEvent) => boolean,
  timeoutMs = 3000
): Promise<UpdateEvent> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = events.find(predicate);
    if (found) return found;
    if (Date.now() > deadline) throw new Error('timed out waiting for update event');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const tempDirs: string[] = [];

function makeDownloadDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cotask-update-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createService(overrides: Partial<UpdateServiceOptions> = {}) {
  const store = overrides.store ?? memoryStore();
  return createUpdateService({
    store,
    isPackaged: true,
    currentVersion: '0.0.1',
    platform: 'win32',
    arch: 'x64',
    downloadDir: makeDownloadDir(),
    openPath: async () => '',
    ...overrides
  });
}

describe('update semver', () => {
  it('parses tags with optional v/V prefix and build metadata', () => {
    expect(parseVersion('v0.0.1-beta.2')?.version).toBe('0.0.1-beta.2');
    expect(parseVersion('V0.0.1')?.version).toBe('0.0.1');
    expect(parseVersion('1.2.3+build.5')?.version).toBe('1.2.3');
    expect(parseVersion('release-1.2.3')).toBeNull();
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('1.2.3-beta..1')).toBeNull();
  });

  it('orders prerelease identifiers according to semver precedence', () => {
    const cmp = (left: string, right: string) =>
      compareVersions(parseVersion(left)!, parseVersion(right)!);
    expect(cmp('0.0.2', '0.0.1')).toBe(1);
    expect(cmp('0.0.1', '0.0.1')).toBe(0);
    expect(cmp('0.0.1', '0.0.1-beta.2')).toBe(1);
    expect(cmp('0.0.1-beta.2', '0.0.1-beta.1')).toBe(1);
    expect(cmp('0.0.1-beta.10', '0.0.1-beta.2')).toBe(1);
    expect(cmp('0.0.1-beta', '0.0.1-beta.1')).toBe(-1);
    expect(cmp('0.0.1-alpha', '0.0.1-beta')).toBe(-1);
    expect(cmp('0.0.1-1', '0.0.1-alpha')).toBe(-1);
  });
});

describe('update preferences', () => {
  it('defaults to stable channel and persists allowPrerelease through the store', () => {
    const store = memoryStore();
    const service = createService({ store });
    expect(service.getPreferences()).toEqual({ allowPrerelease: false });
    expect(service.setPreferences({ allowPrerelease: true })).toEqual({ allowPrerelease: true });
    expect(store.entries.get(UPDATE_PREFERENCES_SETTINGS_KEY)).toEqual({ allowPrerelease: true });

    const restarted = createService({ store });
    expect(restarted.getPreferences()).toEqual({ allowPrerelease: true });
  });

  it('rejects malformed preference input without writing', () => {
    const store = memoryStore();
    const service = createService({ store });
    expect(() => service.setPreferences({ allowPrerelease: 'yes' } as never)).toThrow('更新设置校验失败');
    expect(store.entries.has(UPDATE_PREFERENCES_SETTINGS_KEY)).toBe(false);
  });
});

describe('update check against GitHub releases', () => {
  it('is disabled in development without calling the network', async () => {
    const { fetch, calls } = createFetch([]);
    const service = createService({ isPackaged: false, fetch });
    await expect(service.checkForUpdates()).resolves.toEqual({
      status: 'disabled',
      version: null,
      message: '开发环境未启用自动更新检查',
      releaseNotes: null,
      releaseUrl: null,
      publishedAt: null
    });
    expect(calls).toEqual([]);
    await expect(service.downloadUpdate()).resolves.toMatchObject({ status: 'error' });
    await expect(service.installUpdate()).resolves.toMatchObject({ status: 'error' });
  });

  it('skips beta releases by default and selects the highest stable release', async () => {
    const releases = [
      releasePayload({ tag: 'v0.3.0-beta.1', prerelease: true }),
      releasePayload({ tag: 'v0.2.0', body: 'Stable notes', publishedAt: '2026-12-02T00:00:00Z' }),
      releasePayload({ tag: 'V0.0.1' })
    ];
    const { fetch, calls } = createFetch(releases);
    const service = createService({ fetch });
    const result = await service.checkForUpdates();
    expect(result).toEqual({
      status: 'available',
      version: '0.2.0',
      message: '发现新版本',
      releaseNotes: 'Stable notes',
      releaseUrl: 'https://github.com/lucky-yc/co-task/releases/tag/v0.2.0',
      publishedAt: '2026-12-02T00:00:00Z'
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(API_URL);
    expect(calls[0]!.init?.headers?.Accept).toBe('application/vnd.github+json');
  });

  it('selects beta releases after enabling prerelease updates', async () => {
    const releases = [
      releasePayload({ tag: 'v0.2.0' }),
      releasePayload({ tag: 'v0.3.0-beta.2', prerelease: true, body: 'Beta notes' })
    ];
    const { fetch } = createFetch(releases);
    const service = createService({ fetch });
    service.setPreferences({ allowPrerelease: true });
    const result = await service.checkForUpdates();
    expect(result).toMatchObject({
      status: 'available',
      version: '0.3.0-beta.2',
      message: '发现新的测试版本',
      releaseNotes: 'Beta notes'
    });
  });

  it('offers the stable release when the current build is a beta', async () => {
    const releases = [releasePayload({ tag: 'v0.0.1' })];
    const { fetch } = createFetch(releases);
    const service = createService({ fetch, currentVersion: '0.0.1-beta.2' });
    await expect(service.checkForUpdates()).resolves.toMatchObject({
      status: 'available',
      version: '0.0.1'
    });
  });

  it('ignores drafts, untrusted asset urls, older tags and releases without matching assets', async () => {
    const releases = [
      releasePayload({ tag: 'v0.0.2', draft: true }),
      releasePayload({
        tag: 'v0.1.0',
        assets: [{ name: 'CoTask-Setup-0.1.0.exe', url: 'https://evil.example/CoTask-Setup-0.1.0.exe' }]
      }),
      releasePayload({
        tag: 'v0.2.0',
        assets: [{ name: 'CoTask-Setup-0.2.0.exe', url: 'http://github.com/lucky-yc/co-task/releases/download/v0.2.0/a.exe' }]
      }),
      releasePayload({ tag: 'v0.3.0', assets: [{ name: 'CoTask-0.3.0.AppImage' }] }),
      releasePayload({ tag: 'not-a-version', assets: [{ name: 'CoTask-Setup.exe' }] }),
      releasePayload({ tag: 'v0.0.1' }),
      releasePayload({ tag: 'v0.0.0' })
    ];
    const { fetch } = createFetch(releases);
    const service = createService({ fetch });
    const result = await service.checkForUpdates();
    expect(result).toEqual({
      status: 'not-available',
      version: '0.0.1',
      message: '当前已是最新版本',
      releaseNotes: null,
      releaseUrl: null,
      publishedAt: null
    });
  });

  it('reports network, rate limit and malformed payload errors', async () => {
    const offline = createService({
      fetch: async () => {
        throw new Error('offline');
      }
    });
    await expect(offline.checkForUpdates()).resolves.toMatchObject({
      status: 'error',
      message: '检查更新失败，请检查网络后重试'
    });

    const limited = createService({
      fetch: async () => jsonResponse({ message: 'rate limit' }, 403)
    });
    await expect(limited.checkForUpdates()).resolves.toMatchObject({
      status: 'error',
      message: '更新服务请求过于频繁，请稍后重试'
    });

    const malformed = createService({
      fetch: async () => jsonResponse({ not: 'an array' })
    });
    await expect(malformed.checkForUpdates()).resolves.toMatchObject({
      status: 'error',
      message: '更新源返回的数据无法解析'
    });
  });
});

describe('update download and install', () => {
  it('downloads progress events, verifies sha256, reuses the installer and opens it', async () => {
    const content = Buffer.from('fake-installer-content-with-digest');
    const digest = createHash('sha256').update(content).digest('hex');
    const assetUrl = `${ASSET_BASE}/v0.2.0/CoTask-Setup-0.2.0.exe`;
    const releases = [
      releasePayload({
        tag: 'v0.2.0',
        assets: [{ name: 'CoTask-Setup-0.2.0.exe', digest: `sha256:${digest}`, size: content.length }]
      })
    ];
    const { fetch } = createFetch(releases, {
      [assetUrl]: () => binaryResponse(content, 5, { 'content-length': String(content.length) })
    });
    const events: UpdateEvent[] = [];
    const opened: string[] = [];
    const downloadDir = makeDownloadDir();
    const service = createService({
      fetch,
      downloadDir,
      broadcast: (event) => events.push(event),
      openPath: async (target) => {
        opened.push(target);
        return '';
      }
    });

    await expect(service.downloadUpdate()).resolves.toMatchObject({
      status: 'error',
      message: '请先检查更新'
    });
    await service.checkForUpdates();
    await expect(service.downloadUpdate()).resolves.toEqual({
      status: 'started',
      version: '0.2.0',
      message: '开始下载更新'
    });
    const complete = await waitForEvent(events, (event) => event.type === 'download-complete');
    expect(complete).toEqual({
      type: 'download-complete',
      version: '0.2.0',
      percent: 100,
      transferred: content.length,
      total: content.length,
      message: null
    });
    const progress = events.find((event) => event.type === 'download-progress');
    expect(progress).toMatchObject({ version: '0.2.0', total: content.length });
    expect(events.some((event) => event.type === 'download-error')).toBe(false);

    const expectedPath = join(downloadDir, 'CoTask-Setup-0.2.0.exe');
    expect(readFileSync(expectedPath)).toEqual(content);
    expect(existsSync(`${expectedPath}.part`)).toBe(false);

    await expect(service.downloadUpdate()).resolves.toEqual({
      status: 'downloaded',
      version: '0.2.0',
      message: '更新包已下载'
    });
    await expect(service.installUpdate()).resolves.toEqual({
      status: 'started',
      version: '0.2.0',
      message: '已启动安装程序，请按提示完成安装'
    });
    expect(opened).toEqual([expectedPath]);
  });

  it('rejects an installer whose sha256 digest does not match and removes partial files', async () => {
    const content = Buffer.from('tampered-installer');
    const wrongDigest = createHash('sha256').update('expected-installer').digest('hex');
    const assetUrl = `${ASSET_BASE}/v0.2.0/CoTask-Setup-0.2.0.exe`;
    const releases = [
      releasePayload({
        tag: 'v0.2.0',
        assets: [{ name: 'CoTask-Setup-0.2.0.exe', digest: `sha256:${wrongDigest}`, size: content.length }]
      })
    ];
    const { fetch } = createFetch(releases, {
      [assetUrl]: () => binaryResponse(content, content.length)
    });
    const events: UpdateEvent[] = [];
    const downloadDir = makeDownloadDir();
    const service = createService({
      fetch,
      downloadDir,
      broadcast: (event) => events.push(event)
    });
    await service.checkForUpdates();
    await service.downloadUpdate();
    const failed = await waitForEvent(events, (event) => event.type === 'download-error');
    expect(failed).toMatchObject({
      type: 'download-error',
      version: '0.2.0',
      message: '更新包完整性校验失败，请重新下载'
    });
    const expectedPath = join(downloadDir, 'CoTask-Setup-0.2.0.exe');
    expect(existsSync(expectedPath)).toBe(false);
    expect(existsSync(`${expectedPath}.part`)).toBe(false);
    await expect(service.installUpdate()).resolves.toEqual({
      status: 'error',
      version: null,
      message: '尚未下载更新包'
    });
  });

  it('reports installer launch failures and download http errors', async () => {
    const content = Buffer.from('installer');
    const assetUrl = `${ASSET_BASE}/v0.2.0/CoTask-Setup-0.2.0.exe`;
    const releases = [
      releasePayload({
        tag: 'v0.2.0',
        assets: [{ name: 'CoTask-Setup-0.2.0.exe', digest: null, size: content.length }]
      })
    ];
    const events: UpdateEvent[] = [];
    const { fetch } = createFetch(releases, { [assetUrl]: () => binaryResponse(content) });
    const service = createService({
      fetch,
      broadcast: (event) => events.push(event),
      openPath: async () => 'launch blocked'
    });
    await service.checkForUpdates();
    await service.downloadUpdate();
    await waitForEvent(events, (event) => event.type === 'download-complete');
    await expect(service.installUpdate()).resolves.toEqual({
      status: 'error',
      version: '0.2.0',
      message: '无法启动安装程序：launch blocked'
    });

    const failingEvents: UpdateEvent[] = [];
    const failingFetch = createFetch(releases, {
      [assetUrl]: () => jsonResponse({ message: 'gone' }, 404)
    });
    const failing = createService({
      fetch: failingFetch.fetch,
      broadcast: (event) => failingEvents.push(event)
    });
    await failing.checkForUpdates();
    await failing.downloadUpdate();
    const failed = await waitForEvent(failingEvents, (event) => event.type === 'download-error');
    expect(failed.message).toContain('HTTP 404');
  });
});
