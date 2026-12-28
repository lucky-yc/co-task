import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { spawnAcpAgent, type AcpAgentNotification } from '../src/index.js';
import type { TestHostContext } from './helpers/harness.js';

const MOCK_AGENT_PATH = fileURLToPath(
  new URL('../../../tests/mock-acp-agent/src/index.js', import.meta.url)
);

const contexts: TestHostContext[] = [];
const tempDirs: string[] = [];

function makeStateDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cotask-acp-auth-'));
  tempDirs.push(dir);
  return dir;
}

async function startAuthHost(options: {
  authEnabled?: boolean;
  initialState?: string;
  mode?: string;
  authUrl?: string;
  stateFile?: string;
} = {}): Promise<TestHostContext> {
  const authEnabled = options.authEnabled ?? true;
  const env: Record<string, string> = {
    MOCK_ACP_AUTH: authEnabled ? '1' : '',
    MOCK_ACP_AUTH_INITIAL: options.initialState ?? 'unauthenticated',
    MOCK_ACP_AUTH_MODE: options.mode ?? 'immediate',
    ...(options.authUrl ? { MOCK_ACP_AUTH_URL: options.authUrl } : {}),
    ...(options.stateFile ? { MOCK_ACP_AUTH_STATE_FILE: options.stateFile } : {})
  };
  const args = [MOCK_AGENT_PATH, '--profile', 'full', ...(authEnabled ? ['--auth'] : [])];
  const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'cotask-acp-auth-cwd-'));
  tempDirs.push(workspaceRoot);
  const host = await spawnAcpAgent({
    command: process.execPath,
    args,
    cwd: workspaceRoot,
    workspaceRoot,
    env,
    requestTimeoutMs: 5000
  });
  let cleaned = false;
  const context: TestHostContext = {
    host,
    sessionId: '',
    workspaceRoot,
    async cleanup() {
      if (cleaned) return;
      cleaned = true;
      await host.dispose().catch(() => undefined);
    }
  };
  contexts.push(context);
  return context;
}

afterEach(async () => {
  while (contexts.length > 0) {
    const context = contexts.pop();
    if (context) await context.cleanup();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('ACP auth methods', () => {
  it('normalizes auth status, discards accounts and _meta, and follows authenticate/logout state', async () => {
    const dir = makeStateDir();
    const stateFile = path.join(dir, 'auth-state.txt');
    writeFileSync(stateFile, 'unauthenticated\n', 'utf8');
    const { host } = await startAuthHost({ stateFile, initialState: 'unauthenticated' });
    const snapshot = await host.initialize();
    expect(snapshot.authMethods.map((method) => [method.id, method.name])).toEqual([
      ['internal', 'Login with WeChat']
    ]);
    expect(snapshot.authMethods[0]?.description).toBe('Mock domestic WeChat login');

    const before = await host.authStatus();
    expect(before).toEqual({ state: 'unauthenticated' });
    expect(Object.keys(before)).toEqual(['state']);
    expect(JSON.stringify(before)).not.toContain('mock@example.test');
    expect(JSON.stringify(before)).not.toContain('mock-account');

    const notifications: AcpAgentNotification[] = [];
    const unsubscribe = host.onAgentNotification((notification) => notifications.push(notification));
    const authResult = await host.authenticate('internal');
    expect(authResult).toBeUndefined();
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      method: '_codebuddy.ai/authUrl',
      params: { authUrl: 'https://www.codebuddy.cn/mock-login?code=cotask' }
    });
    unsubscribe();
    expect(await host.authStatus()).toEqual({ state: 'authenticated' });
    expect(readFileSync(stateFile, 'utf8').trim()).toBe('authenticated');
    await expect(host.logout()).resolves.toBeUndefined();
    expect(await host.authStatus()).toEqual({ state: 'unauthenticated' });
  });

  it('normalizes not_required and unknown states and rejects an empty authenticate methodId', async () => {
    const dir = makeStateDir();
    const stateFile = path.join(dir, 'auth-state.txt');
    const { host } = await startAuthHost({ stateFile });
    await host.initialize();
    for (const raw of ['not_required', 'unknown']) {
      writeFileSync(stateFile, `${raw}\n`, 'utf8');
      expect(await host.authStatus()).toEqual({ state: raw });
    }
    await expect(host.authenticate('')).rejects.toMatchObject({
      message: expect.stringContaining('non-empty methodId')
    });
    await expect(host.authenticate('   ')).rejects.toMatchObject({
      message: expect.stringContaining('non-empty methodId')
    });
  });

  it('isolates notification listener errors and supports wildcard auth notifications', async () => {
    const dir = makeStateDir();
    const stateFile = path.join(dir, 'auth-state.txt');
    writeFileSync(stateFile, 'unauthenticated\n', 'utf8');
    const { host } = await startAuthHost({
      stateFile,
      authUrl: 'https://www.codebuddy.cn/login?state=fixture'
    });
    await host.initialize();
    const seen: string[] = [];
    host.onAgentNotification(() => {
      throw new Error('listener failure');
    });
    host.onAgentNotification((notification) => {
      seen.push(notification.method);
    });
    await expect(host.authenticate('internal')).resolves.toBeUndefined();
    expect(seen).toEqual(['_codebuddy.ai/authUrl']);
  });

  it('reports method-not-found when the agent does not enable auth methods', async () => {
    const { host } = await startAuthHost({ authEnabled: false });
    const snapshot = await host.initialize();
    expect(snapshot.authMethods).toEqual([]);
    await expect(host.authStatus()).rejects.toThrow();
    await expect(host.authenticate('internal')).rejects.toThrow();
    await expect(host.logout()).rejects.toThrow();
  });
});
