import { AppError, type ZentaoLoginInput, type ZentaoLoginOutput } from '@cotask/core';
import { createEgressGuard, validateDataSourceManifest } from '@cotask/plugin-sdk';
import { manifest as zentaoManifest, normalizeZentaoApiBaseUrl } from '@cotask/plugin-zentao';
import { updateSourceRecord } from '../../db/repos/inbox';
import type { InboxServiceLike } from './sources-service';
import { sourceSecretRef } from './secret-store';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MAX_LOGIN_RESPONSE_CHARS = 65_536;
const MAX_TOKEN_CHARS = 8_192;

function loginFailure(status: number): string {
  if (status === 401 || status === 403) {
    return '禅道账号或密码错误，或该账号无权登录';
  }
  if (status === 404 || status === 405 || status === 501) {
    return '禅道站点未开启 REST API v1 登录接口，请确认地址与站点版本';
  }
  if (status === 429) {
    return '禅道登录接口限流，请稍后重试';
  }
  return '禅道登录失败，请检查地址与接口配置';
}

export interface ZentaoTokenRequestInput {
  baseUrl: string;
  allowLoopback?: boolean;
  allowPrivateNetwork?: boolean;
  account: string;
  password: string;
}

/**
 * Exchange ZenTao account/password for an API token.
 * This is the only permitted non-GET request: one POST to the exact
 * `{apiBase}/tokens` endpoint with redirects rejected and the same egress
 * guard as business sync. Secrets stay in memory only.
 */
export async function requestZentaoToken(input: ZentaoTokenRequestInput): Promise<string> {
  const rawBaseUrl = input.baseUrl.trim();
  if (rawBaseUrl === '') {
    throw new AppError('VALIDATION_FAILED', '请先保存禅道 API 地址后再登录');
  }
  const account = input.account.trim();
  if (account === '' || input.password.length === 0) {
    throw new AppError('VALIDATION_FAILED', '请输入禅道账号和密码');
  }

  let apiBase: string;
  try {
    apiBase = normalizeZentaoApiBaseUrl(rawBaseUrl);
  } catch {
    throw new AppError('VALIDATION_FAILED', '禅道 API 地址无效，请检查后重试');
  }
  const target = `${apiBase}/tokens`;
  if (new URL(target).pathname !== `${new URL(apiBase).pathname}/tokens`) {
    throw new AppError('VALIDATION_FAILED', '禅道登录地址无效');
  }

  const guard = createEgressGuard({
    manifest: validateDataSourceManifest(zentaoManifest),
    config: { baseUrl: rawBaseUrl },
    allowLoopback: input.allowLoopback,
    allowPrivateNetwork: input.allowPrivateNetwork,
    rejectRedirects: true,
    timeoutMs: 10_000
  });
  try {
    guard.assertUrl(target);
  } catch {
    throw new AppError('VALIDATION_FAILED', '禅道 API 地址未通过出网安全校验');
  }

  const secret = { password: input.password, token: '' };
  try {
    let response: Response;
    try {
      response = await guard.fetch(target, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ account, password: secret.password }),
        signal: AbortSignal.timeout(10_000)
      });
    } catch {
      throw new AppError('VALIDATION_FAILED', '无法连接禅道登录接口，请检查地址、网络或回环/私网放行设置');
    } finally {
      secret.password = '';
    }

    if (!response.ok) {
      throw new AppError('VALIDATION_FAILED', loginFailure(response.status));
    }

    try {
      const text = await response.text();
      if (text.length > MAX_LOGIN_RESPONSE_CHARS) throw new Error('response too large');
      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed) || typeof parsed.token !== 'string') {
        throw new Error('missing token');
      }
      const token = parsed.token.trim();
      if (token === '' || token.length > MAX_TOKEN_CHARS) throw new Error('invalid token');
      secret.token = token;
    } catch {
      throw new AppError('VALIDATION_FAILED', '禅道登录响应格式异常，未获取到 Token');
    }

    return secret.token;
  } finally {
    secret.password = '';
    secret.token = '';
  }
}

/**
 * Explicit ZenTao login: exchanges the supplied account/password for a token
 * and writes only the encrypted token to the OS-backed secret store.
 */
export async function loginZentaoWithPassword(
  inboxService: InboxServiceLike,
  input: ZentaoLoginInput
): Promise<ZentaoLoginOutput> {
  const record = inboxService.getSourceRecordForWorkspace(input.sourceId);
  if (record.pluginId !== 'zentao') {
    throw new AppError('VALIDATION_FAILED', '仅禅道数据源支持账号登录');
  }
  const savedConfig = isRecord(record.configJson) ? record.configJson : {};
  const rawBaseUrl = typeof savedConfig.baseUrl === 'string' ? savedConfig.baseUrl.trim() : '';
  if (rawBaseUrl === '') {
    throw new AppError('VALIDATION_FAILED', '请先保存禅道 API 地址后再登录');
  }
  if (input.account.trim() === '' || input.password.length === 0) {
    throw new AppError('VALIDATION_FAILED', '请输入禅道账号和密码');
  }

  const token = await requestZentaoToken({
    baseUrl: rawBaseUrl,
    allowLoopback: record.allowLoopback,
    allowPrivateNetwork: record.allowPrivateNetwork,
    account: input.account,
    password: input.password
  });

  const secretStore = inboxService.getSecretStore();
  if (!(await secretStore.isAvailable())) {
    throw new AppError('INTERNAL', '系统安全存储不可用，无法保存禅道 Token');
  }
  const now = inboxService.getNow();
  const ref = sourceSecretRef(record.id, 'token');
  try {
    await secretStore.setSecret(ref, 'source', token, now);
  } catch {
    throw new AppError('INTERNAL', '无法安全保存禅道 Token');
  }
  const existingRefs = isRecord(record.secretRefsJson) ? record.secretRefsJson : {};
  const secretRefs: Record<string, string> = {};
  for (const [key, value] of Object.entries(existingRefs)) {
    if (typeof value === 'string') secretRefs[key] = value;
  }
  secretRefs.token = ref;
  updateSourceRecord(inboxService.getAppDb(), record.id, { secretRefsJson: secretRefs }, now);
  inboxService.broadcast(['inbox']);
  return { ok: true };
}
