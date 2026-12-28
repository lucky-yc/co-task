import type { ExternalAgentProviderId, ExternalAgentUpdateStatus } from '@cotask/core';
import type { ExternalAgentLauncher } from './qodercn-detector';

export const QODERCN_LATEST_VERSION_URL =
  'https://registry.npmjs.org/@qodercn-ai/qoderclicn/latest';
export const WORKBUDDY_LATEST_VERSION_URL =
  'https://registry.npmjs.org/@tencent-ai/codebuddy-code/latest';
export const DOUBAO_LATEST_VERSION_URL =
  'https://registry.npmjs.org/@bytedance/doubao-cli/latest';

export function latestVersionUrlForProvider(providerId: ExternalAgentProviderId): string {
  if (providerId === 'workbuddy') return WORKBUDDY_LATEST_VERSION_URL;
  if (providerId === 'doubao') return DOUBAO_LATEST_VERSION_URL;
  return QODERCN_LATEST_VERSION_URL;
}
const UPDATE_TIMEOUT_MS = 5000;
const UPDATE_MAX_BYTES = 2048;

export interface UpdateCheckResult {
  updateStatus: ExternalAgentUpdateStatus;
  latestVersion: string | null;
  updateMessage: string | null;
}

export interface UpdateCheckOptions {
  currentVersion: string | null;
  launcherKind: ExternalAgentLauncher['kind'] | null;
  installChannel: string;
  fetchImpl?: typeof fetch;
  latestVersionUrl?: string;
  updateCommand?: string;
}

const VERSION_PATTERN = /"version"\s*:\s*"([^"]+)"/;
const SEMVER_STRICT = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(
  raw: string
): { major: number; minor: number; patch: number; prerelease: string | null } | null {
  const match = SEMVER_STRICT.exec(raw.trim().replace(/^v/, ''));
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null
  };
}

export function compareSemver(a: string, b: string): number | null {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return null;
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
  }
  if (left.prerelease === right.prerelease) return 0;
  if (left.prerelease === null) return 1;
  if (right.prerelease === null) return -1;
  return comparePrerelease(left.prerelease, right.prerelease);
}

function comparePrerelease(left: string, right: string): number {
  const leftIds = left.split('.');
  const rightIds = right.split('.');
  const length = Math.min(leftIds.length, rightIds.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftIds[index]!;
    const b = rightIds[index]!;
    if (a === b) continue;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      const aTrimmed = a.replace(/^0+(?=\d)/, '');
      const bTrimmed = b.replace(/^0+(?=\d)/, '');
      if (aTrimmed.length !== bTrimmed.length) return aTrimmed.length > bTrimmed.length ? 1 : -1;
      return aTrimmed > bTrimmed ? 1 : -1;
    }
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    return a > b ? 1 : -1;
  }
  if (leftIds.length === rightIds.length) return 0;
  return leftIds.length > rightIds.length ? 1 : -1;
}

export async function checkQoderCnUpdate(options: UpdateCheckOptions): Promise<UpdateCheckResult> {
  if (options.launcherKind === null || options.installChannel !== 'npm') {
    return {
      updateStatus: 'unknown',
      latestVersion: null,
      updateMessage: '非 npm 安装的 CLI 不执行在线版本比较'
    };
  }
  if (!options.currentVersion || !parseSemver(options.currentVersion)) {
    return {
      updateStatus: 'check_failed',
      latestVersion: null,
      updateMessage: '当前 CLI 版本无法识别，未执行更新比较'
    };
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPDATE_TIMEOUT_MS);
  timer.unref?.();
  try {
    const response = await fetchImpl(options.latestVersionUrl ?? QODERCN_LATEST_VERSION_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal
    });
    if (!response.ok || !response.body) {
      return {
        updateStatus: 'check_failed',
        latestVersion: null,
        updateMessage: `版本服务返回 HTTP ${response.status}`
      };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    while (bytes < UPDATE_MAX_BYTES) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const value = chunk.value;
      if (!value) continue;
      const remaining = UPDATE_MAX_BYTES - bytes;
      const slice = value.length > remaining ? value.subarray(0, remaining) : value;
      text += decoder.decode(slice, { stream: true });
      bytes += slice.length;
      if (value.length > remaining) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    const match = VERSION_PATTERN.exec(text);
    const latestVersion = match?.[1] ?? null;
    if (!latestVersion || !parseSemver(latestVersion)) {
      return {
        updateStatus: 'check_failed',
        latestVersion: null,
        updateMessage: '版本服务响应无法解析'
      };
    }
    const comparison = compareSemver(latestVersion, options.currentVersion);
    if (comparison === null) {
      return {
        updateStatus: 'check_failed',
        latestVersion,
        updateMessage: '版本号无法比较'
      };
    }
    return comparison > 0
      ? {
          updateStatus: 'update_available',
          latestVersion,
          updateMessage: `发现新版本 ${latestVersion}，可运行 ${options.updateCommand ?? 'qodercn update'} 手动升级`
        }
      : {
          updateStatus: 'up_to_date',
          latestVersion,
          updateMessage: null
        };
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    return {
      updateStatus: 'check_failed',
      latestVersion: null,
      updateMessage: aborted ? '更新检查超时' : '无法连接版本服务'
    };
  } finally {
    clearTimeout(timer);
  }
}
