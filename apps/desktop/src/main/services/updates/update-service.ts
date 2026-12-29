import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import { z } from 'zod';
import {
  AppError,
  updatePreferencesSchema,
  type CheckUpdateOutput,
  type UpdateDownloadOutput,
  type UpdateEvent,
  type UpdateInstallOutput,
  type UpdatePreferences
} from '@cotask/core';
import { compareVersions, parseVersion, type ParsedVersion } from './semver';

export const UPDATE_PREFERENCES_SETTINGS_KEY = 'update.preferences';
export const UPDATE_SOURCE_OWNER = 'lucky-yc';
export const UPDATE_SOURCE_REPO = 'co-task';
export const UPDATE_RELEASES_API_URL = `https://api.github.com/repos/${UPDATE_SOURCE_OWNER}/${UPDATE_SOURCE_REPO}/releases?per_page=100`;
export const UPDATE_RELEASES_PAGE_URL = `https://github.com/${UPDATE_SOURCE_OWNER}/${UPDATE_SOURCE_REPO}/releases`;

const CHECK_TIMEOUT_MS = 15_000;
const MAX_RELEASE_NOTES_LENGTH = 6000;
const ASSET_HOST = 'github.com';
const ASSET_PATH_PREFIX = `/${UPDATE_SOURCE_OWNER}/${UPDATE_SOURCE_REPO}/releases/download/`;

export interface UpdateStore {
  get(key: string): unknown;
  set(key: string, value: unknown, now?: Date): void;
}

export interface UpdateFetchInit {
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface UpdateFetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } } | null;
  json(): Promise<unknown>;
}

export type UpdateFetch = (url: string, init?: UpdateFetchInit) => Promise<UpdateFetchResponse>;

export interface UpdateServiceOptions {
  store: UpdateStore;
  isPackaged: boolean;
  currentVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  downloadDir: string;
  openPath: (targetPath: string) => Promise<string>;
  broadcast?: (event: UpdateEvent) => void;
  fetch?: UpdateFetch;
  now?: () => Date;
  log?: (message: string) => void;
  releasesApiUrl?: string;
}

export interface UpdateService {
  getPreferences(): UpdatePreferences;
  setPreferences(input: UpdatePreferences): UpdatePreferences;
  checkForUpdates(): Promise<CheckUpdateOutput>;
  downloadUpdate(): Promise<UpdateDownloadOutput>;
  installUpdate(): Promise<UpdateInstallOutput>;
  dispose(): void;
}

const releaseAssetSchema = z.object({
  name: z.string().min(1),
  browser_download_url: z.string().min(1),
  size: z.number().int().nonnegative().optional(),
  digest: z.string().nullable().optional()
});

const releaseSchema = z.object({
  tag_name: z.string().min(1),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
  body: z.string().nullable().optional(),
  html_url: z.string().optional(),
  published_at: z.string().nullable().optional(),
  assets: z.array(releaseAssetSchema)
});

const releasesSchema = z.array(releaseSchema);

interface ReleaseCandidate {
  version: string;
  tag: string;
  isPrerelease: boolean;
  releaseNotes: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  asset: {
    name: string;
    url: string;
    size: number;
    sha256: string | null;
  };
}

interface DownloadJob {
  candidate: ReleaseCandidate;
  controller: AbortController;
}

interface DownloadedUpdate {
  version: string;
  path: string;
}

function defaultPreferences(): UpdatePreferences {
  return { allowPrerelease: false };
}

function readPreferences(store: UpdateStore): UpdatePreferences {
  const parsed = updatePreferencesSchema.safeParse(store.get(UPDATE_PREFERENCES_SETTINGS_KEY));
  return parsed.success ? parsed.data : defaultPreferences();
}

function normalizeSha256(digest: string | null | undefined): string | null {
  if (typeof digest !== 'string') return null;
  const match = /^sha256:([0-9a-fA-F]{64})$/.exec(digest.trim());
  return match ? match[1]!.toLowerCase() : null;
}

function isTrustedAssetUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.hostname !== ASSET_HOST) return false;
  if (url.username !== '' || url.password !== '' || url.port !== '') return false;
  return url.pathname.startsWith(ASSET_PATH_PREFIX);
}

function sanitizeReleaseUrl(rawUrl: string | undefined): string | null {
  if (typeof rawUrl !== 'string') return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== ASSET_HOST) return null;
  if (!url.pathname.startsWith(`/${UPDATE_SOURCE_OWNER}/${UPDATE_SOURCE_REPO}/releases`)) return null;
  return url.toString();
}

function assetPriority(name: string, platform: NodeJS.Platform, arch: string): number | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.blockmap') || lower.endsWith('.yml') || lower.endsWith('.yaml')) return null;
  let base: number;
  if (platform === 'win32') {
    if (!lower.endsWith('.exe')) return null;
    base = 0;
  } else if (platform === 'darwin') {
    if (lower.endsWith('.dmg')) base = 0;
    else if (lower.endsWith('.zip')) base = 1;
    else return null;
  } else if (platform === 'linux') {
    if (lower.endsWith('.appimage')) base = 0;
    else if (lower.endsWith('.deb')) base = 1;
    else if (lower.endsWith('.rpm')) base = 2;
    else return null;
  } else {
    return null;
  }
  const normalizedArch = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : arch;
  let archScore = 0;
  if (normalizedArch === 'arm64' && /(arm64|aarch64)/.test(lower)) archScore = -2;
  if (normalizedArch === 'x64' && /(x64|x86_64|amd64)/.test(lower)) archScore = -2;
  return base + archScore;
}

function selectAsset(
  assets: z.infer<typeof releaseAssetSchema>[],
  platform: NodeJS.Platform,
  arch: string
): { asset: ReleaseCandidate['asset']; priority: number } | null {
  const ranked = assets
    .map((asset) => ({
      asset,
      priority: assetPriority(asset.name, platform, arch)
    }))
    .filter(
      (entry): entry is { asset: z.infer<typeof releaseAssetSchema>; priority: number } =>
        entry.priority !== null && isTrustedAssetUrl(entry.asset.browser_download_url)
    )
    .sort((left, right) => left.priority - right.priority);
  const best = ranked[0];
  if (!best) return null;
  return {
    priority: best.priority,
    asset: {
      name: best.asset.name,
      url: best.asset.browser_download_url,
      size: best.asset.size ?? 0,
      sha256: normalizeSha256(best.asset.digest)
    }
  };
}

function sanitizeReleaseNotes(body: string | null | undefined): string | null {
  if (typeof body !== 'string') return null;
  const trimmed = body.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length > MAX_RELEASE_NOTES_LENGTH
    ? `${trimmed.slice(0, MAX_RELEASE_NOTES_LENGTH)}…`
    : trimmed;
}

function safeInstallerName(assetName: string, version: string): string {
  const base = basename(assetName).replace(/[^A-Za-z0-9._-]/g, '_');
  if (base.length > 0 && base !== '.' && base !== '..') return base;
  const extension = assetName.includes('.') ? assetName.slice(assetName.lastIndexOf('.')).replace(/[^A-Za-z0-9.]/g, '') : '';
  const safeExtension = extension.length > 1 ? extension : '.bin';
  return `CoTask-${version.replace(/[^A-Za-z0-9._-]/g, '_')}${safeExtension}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createUpdateService(options: UpdateServiceOptions): UpdateService {
  const now = options.now ?? ((): Date => new Date());
  const fetchImpl: UpdateFetch =
    options.fetch ??
    ((url, init) => fetch(url, init as RequestInit) as unknown as Promise<UpdateFetchResponse>);
  const log = options.log ?? (() => undefined);
  const releasesApiUrl = options.releasesApiUrl ?? UPDATE_RELEASES_API_URL;
  const downloadDir = resolve(options.downloadDir);
  const current = parseVersion(options.currentVersion);

  let preferences: UpdatePreferences = readPreferences(options.store);
  let candidate: ReleaseCandidate | null = null;
  let downloadJob: DownloadJob | null = null;
  let downloaded: DownloadedUpdate | null = null;
  let checkSequence = 0;

  const broadcast = (event: UpdateEvent): void => {
    try {
      options.broadcast?.(event);
    } catch {
      // broadcast is best-effort; update results still return over IPC
    }
  };

  const resolveInstallerPath = (entry: ReleaseCandidate): string => {
    const filename = safeInstallerName(entry.asset.name, entry.version);
    const target = resolve(downloadDir, filename);
    if (!target.startsWith(`${downloadDir}${sep}`)) {
      throw new AppError('VALIDATION_FAILED', '更新包文件名不合法');
    }
    return target;
  };

  const matchesDownloadedFile = async (entry: ReleaseCandidate, target: string): Promise<boolean> => {
    try {
      const info = await stat(target);
      if (!info.isFile()) return false;
      if (entry.asset.size > 0 && info.size !== entry.asset.size) return false;
      if (entry.asset.sha256) {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(target)) {
          hash.update(chunk as Buffer);
        }
        return hash.digest('hex').toLowerCase() === entry.asset.sha256;
      }
      return info.size > 0;
    } catch {
      return false;
    }
  };

  const runDownload = async (entry: ReleaseCandidate, controller: AbortController): Promise<void> => {
    const target = resolveInstallerPath(entry);
    const partPath = `${target}.part`;
    try {
      await mkdir(downloadDir, { recursive: true });
      const response = await fetchImpl(entry.asset.url, {
        headers: {
          Accept: 'application/octet-stream',
          'User-Agent': `CoTask/${options.currentVersion}`
        },
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`下载失败（HTTP ${response.status}）`);
      }
      const responseBody = response.body;
      if (!responseBody) throw new Error('更新服务器未返回文件内容');
      const contentLengthHeader = response.headers.get('content-length');
      const contentLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
      const total =
        entry.asset.size > 0
          ? entry.asset.size
          : Number.isFinite(contentLength) && contentLength > 0
            ? contentLength
            : 0;
      const reader = responseBody.getReader();
      const hash = createHash('sha256');
      const handle = await open(partPath, 'w');
      let transferred = 0;
      let lastPercent = -1;
      let lastEmitAt = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.length === 0) continue;
          const chunk = Buffer.from(value);
          transferred += chunk.length;
          if (total > 0 && transferred > total) {
            throw new Error('更新包大小与发布信息不一致');
          }
          hash.update(chunk);
          await handle.write(chunk);
          const percent = total > 0 ? Math.min(100, Math.round((transferred / total) * 100)) : null;
          const nowMs = Date.now();
          if (percent === null) {
            if (nowMs - lastEmitAt >= 200) {
              lastEmitAt = nowMs;
              broadcast({
                type: 'download-progress',
                version: entry.version,
                percent: null,
                transferred,
                total: null,
                message: null
              });
            }
          } else if (percent !== lastPercent && (percent === 0 || percent === 100 || nowMs - lastEmitAt >= 200 || percent - lastPercent >= 2)) {
            lastPercent = percent;
            lastEmitAt = nowMs;
            broadcast({
              type: 'download-progress',
              version: entry.version,
              percent,
              transferred,
              total,
              message: null
            });
          }
        }
      } finally {
        await handle.close();
      }
      if (transferred === 0) throw new Error('更新包内容为空');
      if (total > 0 && transferred !== total) {
        throw new Error('更新包大小校验失败');
      }
      const actualSha256 = hash.digest('hex').toLowerCase();
      if (entry.asset.sha256 && actualSha256 !== entry.asset.sha256) {
        throw new Error('更新包完整性校验失败，请重新下载');
      }
      await rm(target, { force: true });
      await rename(partPath, target);
      downloaded = { version: entry.version, path: target };
      broadcast({
        type: 'download-complete',
        version: entry.version,
        percent: 100,
        transferred,
        total: total > 0 ? total : transferred,
        message: null
      });
    } catch (error) {
      await rm(partPath, { force: true }).catch(() => undefined);
      const aborted = controller.signal.aborted;
      const message = aborted
        ? '下载已取消'
        : error instanceof Error && error.message
          ? error.message
          : '下载更新失败，请检查网络后重试';
      log(`update download failed: ${errorMessage(error)}`);
      broadcast({
        type: 'download-error',
        version: entry.version,
        percent: null,
        transferred: null,
        total: null,
        message
      });
    } finally {
      if (downloadJob?.controller === controller) {
        downloadJob = null;
      }
    }
  };

  const checkForUpdates = async (): Promise<CheckUpdateOutput> => {
    const unavailable = (status: 'not-available' | 'error' | 'disabled', message: string): CheckUpdateOutput => ({
      status,
      version: null,
      message,
      releaseNotes: null,
      releaseUrl: null,
      publishedAt: null
    });
    if (!options.isPackaged) {
      candidate = null;
      return {
        status: 'disabled',
        version: null,
        message: '开发环境未启用自动更新检查',
        releaseNotes: null,
        releaseUrl: null,
        publishedAt: null
      };
    }
    if (!current) {
      candidate = null;
      return unavailable('error', '无法识别当前版本号');
    }
    const sequence = ++checkSequence;
    candidate = null;
    let response: UpdateFetchResponse;
    try {
      response = await fetchImpl(releasesApiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `CoTask/${options.currentVersion}`
        },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
      });
    } catch (error) {
      log(`update check request failed: ${errorMessage(error)}`);
      return unavailable('error', '检查更新失败，请检查网络后重试');
    }
    if (!response.ok) {
      if (response.status === 403 || response.status === 429) {
        return unavailable('error', '更新服务请求过于频繁，请稍后重试');
      }
      return unavailable('error', `检查更新失败（HTTP ${response.status}）`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return unavailable('error', '更新源返回的数据无法解析');
    }
    const parsed = releasesSchema.safeParse(payload);
    if (!parsed.success) {
      return unavailable('error', '更新源返回的数据无法解析');
    }
    const allowPrerelease = preferences.allowPrerelease;
    const candidates: Array<{ candidate: ReleaseCandidate; parsed: ParsedVersion }> = [];
    for (const release of parsed.data) {
      if (release.draft) continue;
      const parsedVersion = parseVersion(release.tag_name);
      if (!parsedVersion) continue;
      const isPrerelease = parsedVersion.prerelease.length > 0 || release.prerelease === true;
      if (isPrerelease && !allowPrerelease) continue;
      if (compareVersions(parsedVersion, current) <= 0) continue;
      const selected = selectAsset(release.assets, options.platform, options.arch);
      if (!selected) continue;
      candidates.push({
        parsed: parsedVersion,
        candidate: {
          version: parsedVersion.version,
          tag: release.tag_name,
          isPrerelease,
          releaseNotes: sanitizeReleaseNotes(release.body),
          releaseUrl: sanitizeReleaseUrl(release.html_url),
          publishedAt: release.published_at ?? null,
          asset: selected.asset
        }
      });
    }
    candidates.sort((left, right) => compareVersions(right.parsed, left.parsed));
    const best = candidates[0]?.candidate ?? null;
    if (sequence === checkSequence) {
      candidate = best;
    }
    if (!best) {
      return {
        status: 'not-available',
        version: current.version,
        message: '当前已是最新版本',
        releaseNotes: null,
        releaseUrl: null,
        publishedAt: null
      };
    }
    return {
      status: 'available',
      version: best.version,
      message: best.isPrerelease ? '发现新的测试版本' : '发现新版本',
      releaseNotes: best.releaseNotes,
      releaseUrl: best.releaseUrl,
      publishedAt: best.publishedAt
    };
  };

  const downloadUpdate = async (): Promise<UpdateDownloadOutput> => {
    if (!options.isPackaged) {
      return { status: 'error', version: null, message: '开发环境未启用自动更新检查' };
    }
    const active = candidate;
    if (!active) {
      return { status: 'error', version: null, message: '请先检查更新' };
    }
    if (downloadJob) {
      if (downloadJob.candidate.version === active.version) {
        return { status: 'started', version: active.version, message: '正在下载更新' };
      }
      return { status: 'error', version: null, message: '已有其他版本正在下载' };
    }
    const controller = new AbortController();
    const job: DownloadJob = { candidate: active, controller };
    downloadJob = job;
    try {
      if (downloaded?.version === active.version && (await matchesDownloadedFile(active, downloaded.path))) {
        downloadJob = null;
        return { status: 'downloaded', version: active.version, message: '更新包已下载' };
      }
      const target = resolveInstallerPath(active);
      if (await matchesDownloadedFile(active, target)) {
        downloaded = { version: active.version, path: target };
        downloadJob = null;
        return { status: 'downloaded', version: active.version, message: '更新包已下载' };
      }
      void runDownload(active, controller);
      return { status: 'started', version: active.version, message: '开始下载更新' };
    } catch (error) {
      if (downloadJob === job) downloadJob = null;
      log(`update download prepare failed: ${errorMessage(error)}`);
      return { status: 'error', version: active.version, message: '无法准备更新下载，请稍后重试' };
    }
  };

  const installUpdate = async (): Promise<UpdateInstallOutput> => {
    if (!options.isPackaged) {
      return { status: 'error', version: null, message: '开发环境未启用自动更新检查' };
    }
    if (!candidate || !downloaded || downloaded.version !== candidate.version) {
      return { status: 'error', version: null, message: '尚未下载更新包' };
    }
    const resolvedPath = resolve(downloaded.path);
    if (!resolvedPath.startsWith(`${downloadDir}${sep}`)) {
      return { status: 'error', version: downloaded.version, message: '更新包路径不合法' };
    }
    try {
      const info = await stat(resolvedPath);
      if (!info.isFile()) {
        return { status: 'error', version: downloaded.version, message: '更新包不存在，请重新下载' };
      }
      const openError = await options.openPath(resolvedPath);
      if (typeof openError === 'string' && openError.trim().length > 0) {
        return {
          status: 'error',
          version: downloaded.version,
          message: `无法启动安装程序：${openError.trim()}`
        };
      }
      return {
        status: 'started',
        version: downloaded.version,
        message: '已启动安装程序，请按提示完成安装'
      };
    } catch (error) {
      log(`update install failed: ${errorMessage(error)}`);
      return { status: 'error', version: downloaded.version, message: '无法启动安装程序，请稍后重试' };
    }
  };

  return {
    getPreferences(): UpdatePreferences {
      return { ...preferences };
    },
    setPreferences(input: UpdatePreferences): UpdatePreferences {
      const parsed = updatePreferencesSchema.safeParse(input);
      if (!parsed.success) {
        throw new AppError('VALIDATION_FAILED', '更新设置校验失败', {
          details: {
            issues: parsed.error.issues.map((issue) => ({
              path: issue.path.map((part) => String(part)).join('.'),
              code: issue.code
            }))
          }
        });
      }
      const next: UpdatePreferences = { allowPrerelease: parsed.data.allowPrerelease };
      options.store.set(UPDATE_PREFERENCES_SETTINGS_KEY, next, now());
      if (next.allowPrerelease !== preferences.allowPrerelease) {
        candidate = null;
      }
      preferences = next;
      return { ...next };
    },
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    dispose(): void {
      checkSequence += 1;
      downloadJob?.controller.abort();
    }
  };
}
