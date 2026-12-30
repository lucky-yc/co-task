import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentDto } from '@cotask/core';
import { openAppDatabase, type AppDatabase } from '../../src/main/db/database';
import { ensureCollaborationSeed } from '../../src/main/db/seed';
import { ExternalAgentService } from '../../src/main/services/external-agents/service';
import type {
  DetectExternalAgentOptions,
  ExternalAgentDetection
} from '../../src/main/services/external-agents/qodercn-detector';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFakeQoderSdk(dir: string): string {
  const script = path.join(dir, 'fake-qoder-sdk.cjs');
  writeFileSync(
    script,
    [
      `const readline = require('node:readline');`,
      `const rl = readline.createInterface({ input: process.stdin });`,
      `rl.on('line', (line) => {`,
      `  let msg;`,
      `  try { msg = JSON.parse(line); } catch { return; }`,
      `  if (!msg || msg.type !== 'control_request') return;`,
      `  const subtype = msg.request && msg.request.subtype;`,
      `  if (subtype === 'daemon.initialize') {`,
      `    process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { daemon_protocol_version: 2 } } }) + '\\n');`,
      `  } else if (subtype === 'daemon.get_usage_info') {`,
      `    process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { usage: { userQuota: { total: 1000, used: 250, remaining: 750, unit: 'credits' } } } } }) + '\\n');`,
      `  }`,
      `});`,
      `rl.on('close', () => process.exit(0));`
    ].join('\n'),
    'utf8'
  );
  return script;
}

describe('ExternalAgentService.getQuotas', () => {
  let appDb: AppDatabase;
  let workspaceId: string;
  let tempDir: string;
  let clock: Date;
  let service: ExternalAgentService | null = null;

  beforeEach(() => {
    tempDir = makeTempDir('cotask-quota-service-');
    appDb = openAppDatabase({ dataDir: path.join(tempDir, 'data'), migrationsFolder });
    workspaceId = ensureCollaborationSeed(appDb).workspaceId;
    clock = new Date('2026-12-30T05:00:00.000Z');
  });

  afterEach(async () => {
    service?.dispose();
    service = null;
    appDb.close();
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

  it('returns quota snapshots for enabled installed providers and honors enable toggles and cache TTL', async () => {
    const home = path.join(tempDir, 'home');
    const authDir = path.join(
      home,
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
      JSON.stringify({
        account: { uid: 'u-1' },
        auth: { accessToken: 'test-token', domain: 'www.workbuddy.cn' }
      }),
      'utf8'
    );
    const sdkScript = writeFakeQoderSdk(tempDir);
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            TotalCredits: 120,
            CreditGroups: [{ CycleTotalCapacity: '200', CycleRemainCapacity: '120' }]
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const detect = async (options: DetectExternalAgentOptions): Promise<ExternalAgentDetection> => {
      const launcher =
        options.providerId === 'qoder-cn'
          ? {
              kind: 'node' as const,
              command: process.execPath,
              args: [sdkScript],
              installChannel: 'manual' as const
            }
          : {
              kind: 'node' as const,
              command: process.execPath,
              args: ['unused.cjs'],
              installChannel: 'manual' as const
            };
      return {
        status: 'ready',
        executablePath: launcher.command,
        launcher,
        version: '1.0.0',
        installChannel: 'manual',
        loggedIn: true,
        lastError: null,
        detectedAt: clock.toISOString()
      };
    };
    service = new ExternalAgentService({
      appDb,
      workspaceId,
      probeAgent: vi.fn(async () => ({}) as AgentDto),
      detect,
      env: { USERPROFILE: home, HOME: home, LOCALAPPDATA: path.join(home, 'AppData', 'Local') },
      platform: 'win32',
      now: () => clock,
      fetchImpl,
      quotaCacheTtlMs: 60_000,
      startupDelayMs: 100_000,
      cacheDir: path.join(tempDir, 'cache'),
      log: () => undefined
    });

    await service.detect('qoder-cn', { force: true });
    await service.detect('workbuddy', { force: true });
    await service.detect('doubao', { force: true });

    const first = await service.getQuotas();
    expect(first.quotas.map((quota) => quota.providerId)).toEqual([
      'qoder-cn',
      'workbuddy',
      'doubao'
    ]);
    expect(first.quotas[0]).toMatchObject({
      unit: 'Credits',
      total: 1000,
      remaining: 750,
      remainingPercent: 75,
      status: 'available',
      reason: null
    });
    expect(first.quotas[1]).toMatchObject({
      unit: '积分',
      total: 200,
      remaining: 120,
      remainingPercent: 60,
      status: 'available'
    });
    expect(first.quotas[2]).toMatchObject({
      unit: '积分',
      total: null,
      remaining: null,
      remainingPercent: null,
      status: 'unavailable',
      reason: '豆包 CLI 暂未提供额度查询接口'
    });
    expect(JSON.stringify(first)).not.toContain('test-token');

    const callsAfterFirst = fetchImpl.mock.calls.length;
    expect(callsAfterFirst).toBe(1);
    await service.getQuotas();
    expect(fetchImpl.mock.calls.length).toBe(1);

    clock = new Date(clock.getTime() + 61_000);
    await service.getQuotas();
    expect(fetchImpl.mock.calls.length).toBe(2);

    await service.setEnabled('qoder-cn', false);
    const disabled = await service.getQuotas();
    expect(disabled.quotas.map((quota) => quota.providerId)).toEqual(['workbuddy', 'doubao']);

    await service.setEnabled('qoder-cn', true);
    const enabled = await service.getQuotas();
    expect(enabled.quotas.map((quota) => quota.providerId)).toEqual([
      'qoder-cn',
      'workbuddy',
      'doubao'
    ]);
    expect(enabled.quotas[0]?.status).toBe('available');
  });
});
