import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  normalizeQuotaUnit,
  parseQoderCnUsageResponse,
  parseWorkBuddyResourceSummary,
  probeDoubaoQuota,
  probeQoderCnQuota,
  probeWorkBuddyQuota
} from '../../src/main/services/external-agents/quota';
import type { ExternalAgentLauncher } from '../../src/main/services/external-agents/qodercn-detector';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch (error) {
        if (attempt === 19) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
});

describe('external agent quota parsing', () => {
  it('parses Qoder CN SDK usage across plan and add-on buckets', () => {
    const result = parseQoderCnUsageResponse({
      usage: {
        userId: 'secret-account-id',
        userType: 'personal_standard',
        totalUsagePercentage: 100,
        isQuotaExceeded: true,
        usageType: 'credits',
        userQuota: { total: 0, used: 0, remaining: 0, percentage: 0, unit: 'credits' },
        addOnQuota: { total: 950, used: 950, remaining: 0, percentage: 100, unit: 'credits' }
      },
      session: { total_credits: 12 }
    });
    expect(result).toEqual({
      unit: 'Credits',
      total: 950,
      remaining: 0,
      remainingPercent: 0,
      status: 'available',
      reason: null
    });
    expect(JSON.stringify(result)).not.toContain('secret-account-id');
  });

  it('sums Qoder CN buckets and derives remaining amounts from used when needed', () => {
    const result = parseQoderCnUsageResponse({
      usage: {
        userQuota: { total: 500, used: 120, remaining: 380, unit: 'credits' },
        addOnQuota: { total: 100, used: 20, unit: 'credits' }
      }
    });
    expect(result.status).toBe('available');
    expect(result.total).toBe(600);
    expect(result.remaining).toBe(460);
    expect(result.remainingPercent).toBe(76.67);
    expect(result.unit).toBe('Credits');
  });

  it('falls back to usage percentage when Qoder CN omits bucket amounts', () => {
    const result = parseQoderCnUsageResponse({ usage: { totalUsagePercentage: 35 } });
    expect(result).toMatchObject({
      status: 'available',
      total: null,
      remaining: null,
      remainingPercent: 65,
      unit: 'Credits'
    });
  });

  it('reports unavailable for malformed Qoder CN usage payloads', () => {
    expect(parseQoderCnUsageResponse(null).status).toBe('unavailable');
    expect(parseQoderCnUsageResponse({ usage: {} }).status).toBe('unavailable');
    expect(parseQoderCnUsageResponse({ usage_error: 'boom' }).reason).toBe(
      '无法读取 Qoder CN 额度'
    );
  });

  it('parses WorkBuddy resource summary totals and remaining credits', () => {
    const result = parseWorkBuddyResourceSummary({
      code: 0,
      msg: 'OK',
      data: {
        TotalCredits: 2607.78,
        SubscriptionPackageName: '体验版',
        CreditGroups: [
          { Name: '套餐基础积分', CycleTotalCapacity: '500', CycleRemainCapacity: '499.78' },
          { Name: '购买积分', CycleTotalCapacity: '0', CycleRemainCapacity: '0' },
          { Name: '平台奖励积分', CycleTotalCapacity: '2108', CycleRemainCapacity: '2108' }
        ],
        Packages: [
          { PackageCode: 'a', CycleTotalCapacity: '608' },
          { PackageCode: 'b', CycleTotalCapacity: '500' },
          { PackageCode: 'c', CycleTotalCapacity: '1500' }
        ]
      }
    });
    expect(result).toEqual({
      unit: '积分',
      total: 2608,
      remaining: 2607.78,
      remainingPercent: 99.99,
      status: 'available',
      reason: null
    });
  });

  it('falls back to package totals and handles auth failures in WorkBuddy summaries', () => {
    const fallback = parseWorkBuddyResourceSummary({
      code: 0,
      data: {
        TotalCredits: 120,
        Packages: [
          { CycleTotalCapacity: '100' },
          { CycleTotalCapacity: '100' }
        ]
      }
    });
    expect(fallback).toMatchObject({
      status: 'available',
      total: 200,
      remaining: 120,
      remainingPercent: 60
    });
    expect(parseWorkBuddyResourceSummary({ code: 401, msg: 'unauthorized' })).toMatchObject({
      status: 'unavailable',
      reason: 'WorkBuddy 登录已失效，请重新登录'
    });
    expect(parseWorkBuddyResourceSummary({ code: 0, data: {} }).status).toBe('unavailable');
    expect(parseWorkBuddyResourceSummary({ code: 0, data: null }).status).toBe('unavailable');
  });

  it('normalizes vendor quota units', () => {
    expect(normalizeQuotaUnit('qoder-cn', 'credits')).toBe('Credits');
    expect(normalizeQuotaUnit('qoder-cn', '')).toBe('Credits');
    expect(normalizeQuotaUnit('workbuddy', null)).toBe('积分');
    expect(normalizeQuotaUnit('doubao', '')).toBe('积分');
  });
});

describe('Qoder CN SDK quota probe', () => {
  function writeFakeSdk(dir: string, behavior: 'ok' | 'hang' | 'error'): {
    script: string;
    log: string;
  } {
    const script = path.join(dir, `fake-qoder-sdk-${behavior}.cjs`);
    const log = path.join(dir, `fake-qoder-sdk-${behavior}.log`);
    const lines = [
      `const fs = require('node:fs');`,
      `const readline = require('node:readline');`,
      `fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), payloadEnv: process.env.QODERCN_SDK_AUTH_PAYLOAD_FILE ?? 'unset', tokenEnv: process.env.QODERCN_SDK_ACCESS_TOKEN ?? 'unset' }) + '\\n');`,
      `if (${JSON.stringify(behavior)} === 'hang') { setInterval(() => {}, 1000); return; }`,
      `const rl = readline.createInterface({ input: process.stdin });`,
      `rl.on('line', (line) => {`,
      `  let msg;`,
      `  try { msg = JSON.parse(line); } catch { return; }`,
      `  if (!msg || msg.type !== 'control_request') return;`,
      `  const subtype = msg.request && msg.request.subtype;`,
      `  if (subtype === 'daemon.initialize') {`,
      `    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ init: msg.request }) + '\\n');`,
      `    if (${JSON.stringify(behavior)} === 'error') {`,
      `      process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'denied', code: 'AUTH_REQUIRED' } }) + '\\n');`,
      `      return;`,
      `    }`,
      `    const ok = msg.request.daemon_protocol_version === 2 && msg.request.sdk_version && Array.isArray(msg.request.capabilities) && msg.request.capabilities.includes('multi_session_v2') && msg.request.auth && msg.request.auth.type === 'qodercli';`,
      `    process.stdout.write(JSON.stringify({ type: 'control_response', response: ok ? { subtype: 'success', request_id: msg.request_id, response: { daemon_protocol_version: 2 } } : { subtype: 'error', request_id: msg.request_id, error: 'bad init', code: 'INVALID_REQUEST' } }) + '\\n');`,
      `    return;`,
      `  }`,
      `  if (subtype === 'daemon.get_usage_info') {`,
      `    process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { usage: { userId: 'secret-user', totalUsagePercentage: 25, userQuota: { total: 1000, used: 250, remaining: 750, unit: 'credits' } }, session: { total_credits: 3 } } } }) + '\\n');`,
      `  }`,
      `});`
    ];
    writeFileSync(script, lines.join('\n'), 'utf8');
    return { script, log };
  }

  it('initializes the SDK daemon, queries quota, and sanitizes SDK auth env overrides', async () => {
    const dir = makeTempDir('cotask-qoder-quota-');
    const fake = writeFakeSdk(dir, 'ok');
    const launcher: ExternalAgentLauncher = {
      kind: 'node',
      command: process.execPath,
      args: [fake.script],
      installChannel: 'manual',
      entryPath: fake.script
    };
    const result = await probeQoderCnQuota({
      launcher,
      env: {
        ...process.env,
        QODERCN_SDK_AUTH_PAYLOAD_FILE: path.join(dir, 'missing-payload.json'),
        QODERCN_SDK_ACCESS_TOKEN: 'should-not-pass'
      },
      cwd: dir,
      platform: 'win32',
      timeoutMs: 5000
    });
    expect(result).toEqual({
      unit: 'Credits',
      total: 1000,
      remaining: 750,
      remainingPercent: 75,
      status: 'available',
      reason: null
    });
    const logText = readFileSync(fake.log, 'utf8');
    expect(logText).toContain('"--sdk"');
    expect(logText).toContain('"payloadEnv":"unset"');
    expect(logText).toContain('"tokenEnv":"unset"');
    expect(logText).toContain('"type":"qodercli"');
    expect(JSON.stringify(result)).not.toContain('secret-user');
  });

  it('maps SDK init auth errors to a login hint without leaking the raw error', async () => {
    const dir = makeTempDir('cotask-qoder-quota-err-');
    const fake = writeFakeSdk(dir, 'error');
    const result = await probeQoderCnQuota({
      launcher: {
        kind: 'node',
        command: process.execPath,
        args: [fake.script],
        installChannel: 'manual'
      },
      env: process.env,
      cwd: dir,
      platform: 'win32',
      timeoutMs: 5000
    });
    expect(result.status).toBe('unavailable');
    expect(result.reason).toBe('请先登录 Qoder CN');
  });

  it('times out and disposes a hanging SDK process', async () => {
    const dir = makeTempDir('cotask-qoder-quota-hang-');
    const fake = writeFakeSdk(dir, 'hang');
    const started = Date.now();
    const result = await probeQoderCnQuota({
      launcher: {
        kind: 'node',
        command: process.execPath,
        args: [fake.script],
        installChannel: 'manual'
      },
      env: process.env,
      cwd: dir,
      platform: 'win32',
      timeoutMs: 350
    });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(result.status).toBe('unavailable');
    expect(result.reason).toContain('超时');
  });
});

describe('WorkBuddy quota probe', () => {
  function setupAuth(
    root: string,
    authFileContent: Record<string, unknown>
  ): NodeJS.ProcessEnv {
    const authDir = path.join(
      root,
      'AppData',
      'Local',
      'CodeBuddyExtension',
      'Data',
      'Public',
      'auth'
    );
    mkdirSync(authDir, { recursive: true });
    writeFileSync(
      path.join(authDir, 'Tencent-Cloud.coding-copilot.info'),
      JSON.stringify(authFileContent),
      'utf8'
    );
    return { USERPROFILE: root, HOME: root, LOCALAPPDATA: path.join(root, 'AppData', 'Local') };
  }

  const summaryBody = {
    code: 0,
    msg: 'OK',
    data: {
      TotalCredits: 2607.78,
      CreditGroups: [
        { CycleTotalCapacity: '500', CycleRemainCapacity: '499.78' },
        { CycleTotalCapacity: '2108', CycleRemainCapacity: '2108' }
      ]
    }
  };

  it('queries the billing summary with the CLI access token and never returns secrets', async () => {
    const root = makeTempDir('cotask-workbuddy-quota-');
    const env = setupAuth(root, {
      account: { uid: 'fixture-uid-9988' },
      auth: {
        accessToken: 'secret-token-abc',
        refreshToken: 'secret-refresh-xyz',
        domain: 'www.workbuddy.cn'
      }
    });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify(summaryBody), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    };
    const result = await probeWorkBuddyQuota({
      env,
      platform: 'win32',
      fetchImpl
    });
    expect(result).toEqual({
      unit: '积分',
      total: 2608,
      remaining: 2607.78,
      remainingPercent: 99.99,
      status: 'available',
      reason: null
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'https://www.workbuddy.cn/billing/meter/get-user-resource-summary'
    );
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.redirect).toBe('error');
    expect(calls[0]?.init.body).toBe('{}');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer secret-token-abc');
    expect(headers['X-User-Id']).toBe('fixture-uid-9988');
    expect(JSON.stringify(result)).not.toContain('secret-token-abc');
    expect(JSON.stringify(result)).not.toContain('fixture-uid-9988');
  });

  it('rejects non-allowlisted login domains before making a request', async () => {
    const root = makeTempDir('cotask-workbuddy-quota-domain-');
    const env = setupAuth(root, {
      account: { uid: 'u1' },
      auth: { accessToken: 'token', domain: 'evil.example.com' }
    });
    let called = false;
    const result = await probeWorkBuddyQuota({
      env,
      platform: 'win32',
      fetchImpl: async () => {
        called = true;
        return new Response('{}', { status: 200 });
      }
    });
    expect(called).toBe(false);
    expect(result.status).toBe('unavailable');
    expect(result.reason).toContain('域名');
  });

  it('maps missing credentials and 401 responses to honest login hints', async () => {
    const root = makeTempDir('cotask-workbuddy-quota-missing-');
    const missing = await probeWorkBuddyQuota({
      env: { USERPROFILE: root, HOME: root },
      platform: 'win32',
      fetchImpl: async () => new Response('{}', { status: 200 })
    });
    expect(missing.status).toBe('unavailable');
    expect(missing.reason).toBe('请先登录 WorkBuddy');

    const env = setupAuth(root, {
      account: { uid: 'u1' },
      auth: { accessToken: 'token', domain: 'www.codebuddy.cn' }
    });
    const unauthorized = await probeWorkBuddyQuota({
      env,
      platform: 'win32',
      fetchImpl: async () => new Response('{"code":401}', { status: 401 })
    });
    expect(unauthorized.status).toBe('unavailable');
    expect(unauthorized.reason).toBe('WorkBuddy 登录已失效，请重新登录');
  });

  it('supports a loopback base URL override for E2E fixtures and maps network errors', async () => {
    const root = makeTempDir('cotask-workbuddy-quota-baseurl-');
    const env = setupAuth(root, {
      account: { uid: 'u1' },
      auth: { accessToken: 'token', domain: 'www.workbuddy.cn' }
    });
    const urls: string[] = [];
    const ok = await probeWorkBuddyQuota({
      env,
      platform: 'win32',
      baseUrl: 'http://127.0.0.1:43210',
      fetchImpl: async (input) => {
        urls.push(String(input));
        return new Response(JSON.stringify(summaryBody), { status: 200 });
      }
    });
    expect(ok.status).toBe('available');
    expect(urls[0]).toBe(
      'http://127.0.0.1:43210/billing/meter/get-user-resource-summary'
    );
    const failed = await probeWorkBuddyQuota({
      env,
      platform: 'win32',
      fetchImpl: async () => {
        throw new Error('network down');
      }
    });
    expect(failed.status).toBe('unavailable');
    expect(failed.reason).toBe('暂时无法获取 WorkBuddy 额度');
  });

  it('reports Doubao quota as unavailable with a clear reason', async () => {
    const result = await probeDoubaoQuota();
    expect(result).toEqual({
      unit: '积分',
      total: null,
      remaining: null,
      remainingPercent: null,
      status: 'unavailable',
      reason: '豆包 CLI 暂未提供额度查询接口'
    });
  });
});
