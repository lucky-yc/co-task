import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ExternalAgentQuotaStatus, ExternalAgentProviderId } from '@cotask/core';
import { killProcessTree } from '@cotask/acp-host';
import {
  buildSanitizedCommandEnv,
  launcherSpawnEnv,
  resolveExternalAgentProbeCwd,
  type ExternalAgentLauncher
} from './qodercn-detector';
import { externalAgentProviderEnv } from './registry';
import { resolveWorkBuddyCredentialPaths } from './workbuddy-credentials';

export interface ExternalAgentQuotaProbeResult {
  unit: string;
  total: number | null;
  remaining: number | null;
  remainingPercent: number | null;
  status: ExternalAgentQuotaStatus;
  reason: string | null;
}

export function unavailableQuota(unit: string, reason: string): ExternalAgentQuotaProbeResult {
  return {
    unit,
    total: null,
    remaining: null,
    remainingPercent: null,
    status: 'unavailable',
    reason: reason.slice(0, 200)
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function finiteNonNegative(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return round2(value);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed >= 0) return round2(parsed);
  }
  return null;
}

function clampPercent(value: number): number {
  return round2(Math.min(100, Math.max(0, value)));
}

function computeRemainingPercent(
  total: number | null,
  remaining: number | null
): number | null {
  if (total === null || remaining === null) return null;
  if (total > 0) return clampPercent((remaining / total) * 100);
  return remaining === 0 ? 0 : null;
}

export function normalizeQuotaUnit(
  providerId: ExternalAgentProviderId,
  rawUnit: string | null | undefined
): string {
  const unit = typeof rawUnit === 'string' ? rawUnit.trim() : '';
  if (providerId === 'qoder-cn') {
    if (unit === '' || unit.toLowerCase() === 'credits' || unit.toLowerCase() === 'credit') {
      return 'Credits';
    }
    return unit.slice(0, 32);
  }
  return unit === '' ? '积分' : unit.slice(0, 32);
}

interface QoderQuotaBucket {
  total: number | null;
  remaining: number | null;
  unit: string | null;
}

function pickNumber(record: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = finiteNonNegative(record[key]);
    if (value !== null) return value;
  }
  return null;
}

function normalizeQoderBucket(raw: unknown): QoderQuotaBucket | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const total = pickNumber(record, ['total', 'cap', 'limit', 'size']);
  const used = pickNumber(record, ['used']);
  let remaining = pickNumber(record, ['remaining']);
  if (remaining === null && total !== null && used !== null) {
    remaining = round2(Math.max(0, total - used));
  }
  const normalizedTotal =
    total === null && remaining !== null && used !== null ? round2(remaining + used) : total;
  if (normalizedTotal === null && remaining === null) return null;
  const unit = typeof record['unit'] === 'string' ? record['unit'].trim() : null;
  return { total: normalizedTotal, remaining, unit: unit && unit.length > 0 ? unit : null };
}

function collectQoderBuckets(usage: Record<string, unknown>): QoderQuotaBucket[] {
  const buckets: QoderQuotaBucket[] = [];
  for (const key of ['userQuota', 'addOnQuota', 'orgResourcePackage'] as const) {
    const bucket = normalizeQoderBucket(usage[key]);
    if (bucket) buckets.push(bucket);
  }
  return buckets;
}

function collectDedicatedQoderBuckets(raw: unknown): QoderQuotaBucket[] {
  if (!Array.isArray(raw)) return [];
  const buckets: QoderQuotaBucket[] = [];
  for (const item of raw.slice(0, 20)) {
    const bucket = normalizeQoderBucket(item);
    if (bucket) buckets.push(bucket);
  }
  return buckets;
}

/**
 * Parses the `daemon.get_usage_info` response from Qoder CN CLI SDK mode.
 * Only quota aggregates are kept; account identifiers returned by the CLI are discarded.
 */
export function parseQoderCnUsageResponse(raw: unknown): ExternalAgentQuotaProbeResult {
  const root =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
  if (!root) return unavailableQuota('Credits', '无法读取 Qoder CN 额度');
  const directUsage =
    root['userQuota'] !== undefined || root['addOnQuota'] !== undefined ? root : null;
  const wrappedUsage =
    root['usage'] && typeof root['usage'] === 'object' && !Array.isArray(root['usage'])
      ? (root['usage'] as Record<string, unknown>)
      : null;
  const usage = directUsage ?? wrappedUsage;
  if (!usage) return unavailableQuota('Credits', '无法读取 Qoder CN 额度');

  let buckets = collectQoderBuckets(usage);
  if (buckets.length === 0) {
    buckets = collectDedicatedQoderBuckets(usage['dedicatedResourcePackages']);
  }

  let total: number | null = null;
  let remaining: number | null = null;
  let rawUnit: string | null = null;
  for (const bucket of buckets) {
    if (bucket.total !== null) total = round2((total ?? 0) + bucket.total);
    if (bucket.remaining !== null) remaining = round2((remaining ?? 0) + bucket.remaining);
    if (!rawUnit && bucket.unit) rawUnit = bucket.unit;
  }

  const usedPercent = finiteNonNegative(usage['totalUsagePercentage']);
  let remainingPercent = computeRemainingPercent(total, remaining);
  if (remainingPercent === null && usedPercent !== null) {
    remainingPercent = clampPercent(100 - usedPercent);
  }
  if (total === null && remaining === null && remainingPercent === null) {
    return unavailableQuota('Credits', '未获取到 Qoder CN 额度数据');
  }
  return {
    unit: normalizeQuotaUnit('qoder-cn', rawUnit),
    total,
    remaining,
    remainingPercent,
    status: 'available',
    reason: null
  };
}

const QODER_SDK_PROTOCOL_VERSION = 2;
const QODER_SDK_CAPABILITY = 'multi_session_v2';
const QODER_SDK_CLIENT_VERSION = '0.0.1';
const QODER_QUOTA_TIMEOUT_MS = 12_000;
const QODER_QUOTA_STDOUT_CAP = 256 * 1024;

export interface QoderCnQuotaProbeOptions {
  launcher: ExternalAgentLauncher;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  cwd?: string;
  timeoutMs?: number;
}

function qoderProbeEnv(
  launcher: ExternalAgentLauncher,
  env: NodeJS.ProcessEnv
): Record<string, string> {
  const sanitized = buildSanitizedCommandEnv(env, {
    ...launcherSpawnEnv(launcher),
    ...externalAgentProviderEnv('qoder-cn')
  });
  // A parent desktop process may inject a temporary SDK auth payload path; the
  // quota probe uses the CLI's own local login instead.
  for (const key of Object.keys(sanitized)) {
    if (/SDK_AUTH_PAYLOAD_FILE$/i.test(key) || /SDK_ACCESS_TOKEN$/i.test(key)) {
      delete sanitized[key];
    }
  }
  return sanitized;
}

function ensureProbeCwd(cwd: string): string | null {
  try {
    mkdirSync(cwd, { recursive: true });
    return statSync(cwd).isDirectory() ? cwd : null;
  } catch {
    return null;
  }
}

function qoderErrorReason(code: unknown): string {
  if (typeof code !== 'string') return '暂时无法获取 Qoder CN 额度';
  switch (code) {
    case 'AUTH_REQUIRED':
    case 'AUTH_PAYLOAD_REQUIRED':
    case 'auth_payload_invalid':
      return '请先登录 Qoder CN';
    case 'PROTOCOL_VERSION_UNSUPPORTED':
      return '当前 Qoder CN CLI 版本暂不支持额度查询';
    case 'DAEMON_NOT_INITIALIZED':
    case 'ALREADY_INITIALIZING':
    case 'ALREADY_INITIALIZED':
    case 'INVALID_REQUEST':
      return 'Qoder CN 额度接口初始化失败';
    default:
      return '暂时无法获取 Qoder CN 额度';
  }
}

/**
 * Queries Qoder CN account quota through the CLI's own SDK protocol, which
 * reuses the existing local login without reading credential files.
 */
export function probeQoderCnQuota(
  options: QoderCnQuotaProbeOptions
): Promise<ExternalAgentQuotaProbeResult> {
  if (options.launcher.kind === 'unsupported') {
    return Promise.resolve(unavailableQuota('Credits', 'Qoder CN 启动器不受支持'));
  }
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const resolvedCwd = ensureProbeCwd(
    options.cwd?.trim()
      ? path.resolve(options.cwd.trim())
      : resolveExternalAgentProbeCwd(env, platform)
  );
  if (!resolvedCwd) {
    return Promise.resolve(unavailableQuota('Credits', '探测工作目录不可用'));
  }
  const timeoutMs = options.timeoutMs ?? QODER_QUOTA_TIMEOUT_MS;

  return new Promise<ExternalAgentQuotaProbeResult>((resolve) => {
    let settled = false;
    let stage: 'init' | 'usage' = 'init';
    let stdoutBuffer = '';
    let stdoutBytes = 0;
    let child: ReturnType<typeof spawn> | null = null;

    const finish = (result: ExternalAgentQuotaProbeResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child?.stdin?.end();
      } catch {
        // Stdin may already be closed.
      }
      if (child && child.pid !== undefined) {
        const target = child;
        const targetPid = child.pid;
        void killProcessTree(targetPid, target).catch(() => {
          try {
            target.kill('SIGKILL');
          } catch {
            // Already exited.
          }
        });
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish(unavailableQuota('Credits', stage === 'init' ? 'Qoder CN 额度接口连接超时' : '查询 Qoder CN 额度超时'));
    }, timeoutMs);
    timer.unref?.();

    const send = (message: Record<string, unknown>): void => {
      try {
        child?.stdin?.write(`${JSON.stringify(message)}\n`);
      } catch {
        finish(unavailableQuota('Credits', 'Qoder CN 额度接口不可用'));
      }
    };

    const sendUsageRequest = (): void => {
      stage = 'usage';
      send({
        type: 'control_request',
        request_id: 'quota-usage',
        request: { subtype: 'daemon.get_usage_info' }
      });
    };

    try {
      child = spawn(options.launcher.command, [...options.launcher.args, '--sdk'], {
        env: qoderProbeEnv(options.launcher, env),
        cwd: resolvedCwd,
        detached: platform !== 'win32',
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch {
      finish(unavailableQuota('Credits', '无法启动 Qoder CN 额度查询'));
      return;
    }

    child.once('error', () => {
      finish(unavailableQuota('Credits', '无法启动 Qoder CN 额度查询'));
    });
    child.once('exit', () => {
      if (!settled) {
        finish(unavailableQuota('Credits', 'Qoder CN 额度查询已中止'));
      }
    });
    child.stdin?.on('error', () => {
      // Surfaced by the exit handler.
    });
    child.stderr?.on('data', () => {
      // CLI diagnostics are intentionally ignored to avoid leaking account data.
    });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (settled) return;
      stdoutBytes += Buffer.byteLength(chunk, 'utf8');
      if (stdoutBytes > QODER_QUOTA_STDOUT_CAP) {
        finish(unavailableQuota('Credits', 'Qoder CN 额度响应过大'));
        return;
      }
      stdoutBuffer += chunk;
      let newlineIndex = stdoutBuffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = stdoutBuffer.slice(0, newlineIndex).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
        if (line !== '') {
          let message: Record<string, unknown> | null = null;
          try {
            const parsed = JSON.parse(line) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              message = parsed as Record<string, unknown>;
            }
          } catch {
            message = null;
          }
          if (message && message['type'] === 'control_response') {
            const response =
              message['response'] && typeof message['response'] === 'object'
                ? (message['response'] as Record<string, unknown>)
                : null;
            const requestId = typeof response?.['request_id'] === 'string' ? response['request_id'] : '';
            const subtype = response?.['subtype'];
            if (stage === 'init' && requestId === 'quota-init') {
              if (subtype === 'success') {
                sendUsageRequest();
              } else {
                finish(unavailableQuota('Credits', qoderErrorReason(response?.['code'])));
                return;
              }
            } else if (stage === 'usage' && requestId === 'quota-usage') {
              if (subtype === 'success') {
                finish(parseQoderCnUsageResponse(response?.['response']));
              } else {
                finish(unavailableQuota('Credits', qoderErrorReason(response?.['code'])));
              }
              return;
            }
          }
        }
        if (settled) return;
        newlineIndex = stdoutBuffer.indexOf('\n');
      }
    });

    send({
      type: 'control_request',
      request_id: 'quota-init',
      request: {
        subtype: 'daemon.initialize',
        daemon_protocol_version: QODER_SDK_PROTOCOL_VERSION,
        sdk_version: QODER_SDK_CLIENT_VERSION,
        sdk_language: 'typescript',
        capabilities: [QODER_SDK_CAPABILITY],
        auth: { type: 'qodercli' }
      }
    });
  });
}

const WORKBUDDY_AUTH_FILE_CAP = 256 * 1024;
const WORKBUDDY_QUOTA_RESPONSE_CAP = 512 * 1024;
const WORKBUDDY_QUOTA_TIMEOUT_MS = 8000;
const WORKBUDDY_ALLOWED_DOMAINS = new Set(['www.workbuddy.cn', 'www.codebuddy.cn']);

/**
 * Parses `POST /billing/meter/get-user-resource-summary`.
 */
export function parseWorkBuddyResourceSummary(
  document: unknown
): ExternalAgentQuotaProbeResult {
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    return unavailableQuota('积分', '无法读取 WorkBuddy 额度');
  }
  const root = document as Record<string, unknown>;
  const code = root['code'];
  if (code !== undefined && code !== 0 && code !== '0') {
    if (code === 401 || code === 403 || code === '401' || code === '403') {
      return unavailableQuota('积分', 'WorkBuddy 登录已失效，请重新登录');
    }
    return unavailableQuota('积分', 'WorkBuddy 额度接口返回异常');
  }
  const payload =
    root['data'] && typeof root['data'] === 'object' && !Array.isArray(root['data'])
      ? (root['data'] as Record<string, unknown>)
      : null;
  if (!payload) return unavailableQuota('积分', 'WorkBuddy 额度数据为空');

  const groups = Array.isArray(payload['CreditGroups']) ? payload['CreditGroups'] : [];
  let sumTotal: number | null = null;
  let sumRemaining: number | null = null;
  for (const group of groups) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
    const record = group as Record<string, unknown>;
    const total = pickNumber(record, ['CycleTotalCapacity', 'TotalCapacity', 'total']);
    const remaining = pickNumber(record, ['CycleRemainCapacity', 'TotalRemainCapacity', 'remaining']);
    if (total !== null) sumTotal = round2((sumTotal ?? 0) + total);
    if (remaining !== null) sumRemaining = round2((sumRemaining ?? 0) + remaining);
  }

  let remaining = pickNumber(payload, ['TotalCredits', 'totalCredits']);
  if (remaining === null) remaining = sumRemaining;
  if (remaining === null) {
    return unavailableQuota('积分', '未获取到 WorkBuddy 积分数据');
  }
  let total: number | null = sumTotal;
  if (total === null || total === 0) {
    const packages = Array.isArray(payload['Packages']) ? payload['Packages'] : [];
    let packageTotal: number | null = null;
    for (const pkg of packages) {
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) continue;
      const record = pkg as Record<string, unknown>;
      const value = pickNumber(record, ['CycleTotalCapacity', 'TotalCapacity', 'total']);
      if (value !== null) packageTotal = round2((packageTotal ?? 0) + value);
    }
    if (packageTotal !== null && (packageTotal > 0 || total === null)) {
      total = packageTotal;
    }
  }

  return {
    unit: '积分',
    total,
    remaining,
    remainingPercent: computeRemainingPercent(total, remaining),
    status: 'available',
    reason: null
  };
}

export interface WorkBuddyQuotaProbeOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Optional loopback base URL used only by local E2E fixtures. */
  baseUrl?: string;
}

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Queries WorkBuddy credits through the vendor billing summary endpoint using
 * the CLI login session in `%LOCALAPPDATA%\\CodeBuddyExtension\\Data\\Public\\auth`.
 * The token never leaves this function and is never returned to callers.
 */
export async function probeWorkBuddyQuota(
  options: WorkBuddyQuotaProbeOptions = {}
): Promise<ExternalAgentQuotaProbeResult> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const fetchImpl = options.fetchImpl ?? fetch;
  const paths = resolveWorkBuddyCredentialPaths(env, platform);

  let rawAuth: string;
  try {
    const stat = statSync(paths.authFile);
    if (!stat.isFile() || stat.size > WORKBUDDY_AUTH_FILE_CAP) {
      return unavailableQuota('积分', 'WorkBuddy 登录凭据文件异常');
    }
    rawAuth = readFileSync(paths.authFile, 'utf8');
  } catch {
    return unavailableQuota('积分', '请先登录 WorkBuddy');
  }

  let parsedAuth: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawAuth) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return unavailableQuota('积分', 'WorkBuddy 登录凭据无法读取');
    }
    parsedAuth = parsed as Record<string, unknown>;
  } catch {
    return unavailableQuota('积分', 'WorkBuddy 登录凭据无法读取');
  }

  const auth =
    parsedAuth['auth'] && typeof parsedAuth['auth'] === 'object'
      ? (parsedAuth['auth'] as Record<string, unknown>)
      : null;
  const account =
    parsedAuth['account'] && typeof parsedAuth['account'] === 'object'
      ? (parsedAuth['account'] as Record<string, unknown>)
      : null;
  const token = typeof auth?.['accessToken'] === 'string' ? auth['accessToken'].trim() : '';
  if (token.length === 0) {
    return unavailableQuota('积分', 'WorkBuddy 登录态暂不支持额度查询');
  }
  if (token.length > 8192 || hasControlChars(token)) {
    return unavailableQuota('积分', 'WorkBuddy 登录凭据无法读取');
  }

  let endpointBase: string;
  let requestDomain = 'www.workbuddy.cn';
  if (options.baseUrl) {
    endpointBase = options.baseUrl.replace(/\/+$/, '');
  } else {
    const rawDomain =
      typeof auth?.['domain'] === 'string' ? auth['domain'].trim().toLowerCase() : '';
    requestDomain = rawDomain === '' ? 'www.workbuddy.cn' : rawDomain;
    if (!WORKBUDDY_ALLOWED_DOMAINS.has(requestDomain)) {
      return unavailableQuota('积分', '当前 WorkBuddy 登录域名暂不支持额度查询');
    }
    endpointBase = `https://${requestDomain}`;
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-Domain': requestDomain,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
  };
  const uid = typeof account?.['uid'] === 'string' ? account['uid'].trim() : '';
  if (uid !== '' && uid.length <= 128 && !hasControlChars(uid)) {
    headers['X-User-Id'] = uid;
  }

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? WORKBUDDY_QUOTA_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchImpl(
      `${endpointBase}/billing/meter/get-user-resource-summary`,
      {
        method: 'POST',
        headers,
        body: '{}',
        redirect: 'error',
        signal: controller.signal
      }
    );
    if (response.status === 401 || response.status === 403) {
      return unavailableQuota('积分', 'WorkBuddy 登录已失效，请重新登录');
    }
    if (!response.ok) {
      return unavailableQuota('积分', '暂时无法获取 WorkBuddy 额度');
    }
    const text = await response.text();
    if (text.length > WORKBUDDY_QUOTA_RESPONSE_CAP) {
      return unavailableQuota('积分', 'WorkBuddy 额度响应过大');
    }
    let document: unknown;
    try {
      document = JSON.parse(text);
    } catch {
      return unavailableQuota('积分', '无法读取 WorkBuddy 额度');
    }
    return parseWorkBuddyResourceSummary(document);
  } catch (error) {
    const aborted =
      error instanceof Error &&
      (error.name === 'AbortError' || error.name === 'TimeoutError');
    return unavailableQuota('积分', aborted ? '查询 WorkBuddy 额度超时' : '暂时无法获取 WorkBuddy 额度');
  } finally {
    clearTimeout(timer);
  }
}

export function probeDoubaoQuota(): Promise<ExternalAgentQuotaProbeResult> {
  return Promise.resolve(unavailableQuota('积分', '豆包 CLI 暂未提供额度查询接口'));
}
