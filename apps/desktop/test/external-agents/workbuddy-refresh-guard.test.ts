import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AcpHostSession } from '@cotask/acp-host';
import { resolveWorkBuddyCredentialPaths } from '../../src/main/services/external-agents/workbuddy-credentials';
import { spawnProviderAcpAgent } from '../../src/main/services/external-agents/workbuddy-refresh-guard';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('workbuddy startup refresh guard', () => {
  const roots: string[] = [];
  const hosts: AcpHostSession[] = [];

  afterEach(async () => {
    for (const host of hosts.splice(0)) {
      await host.dispose().catch(() => undefined);
    }
    for (const root of roots.splice(0)) {
      if (process.platform === 'win32') {
        await sleep(150);
      }
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  function setup(scriptName: string) {
    const root = mkdtempSync(path.join(tmpdir(), 'cotask-workbuddy-guard-'));
    roots.push(root);
    const home = path.join(root, 'home');
    const env: NodeJS.ProcessEnv = { USERPROFILE: home, HOME: home };
    const paths = resolveWorkBuddyCredentialPaths(env, process.platform);
    mkdirSync(paths.authDir, { recursive: true });
    writeFileSync(paths.authFile, '{"fixture":true}', 'utf8');
    const stale = new Date(Date.now() - 60_000);
    utimesSync(paths.authFile, stale, stale);
    const script = path.join(root, scriptName);
    writeFileSync(script, 'setInterval(() => {}, 1000);\n', 'utf8');
    const spawn = (): Promise<AcpHostSession> =>
      spawnProviderAcpAgent('workbuddy', {
        command: process.execPath,
        args: [script, '--acp'],
        cwd: root,
        workspaceRoot: root,
        env,
        requestTimeoutMs: 500
      });
    return { paths, spawn };
  }

  it('defers disposal until the startup auth refresh writes the auth file', async () => {
    const { paths, spawn } = setup('fake-codebuddy.cjs');
    try {
      const host = await spawn();
      hosts.push(host);
      let disposed = false;
      const disposePromise = host.dispose().then(() => {
        disposed = true;
      });
      await sleep(250);
      expect(disposed).toBe(false);
      const now = new Date();
      utimesSync(paths.authFile, now, now);
      await disposePromise;
      expect(disposed).toBe(true);
    } finally {
      const now = new Date();
      utimesSync(paths.authFile, now, now);
    }
  });

  it('serializes concurrent WorkBuddy startups until the previous refresh settles', async () => {
    const { paths, spawn } = setup('fake-codebuddy.cjs');
    try {
      const first = await spawn();
      hosts.push(first);
      let secondReady = false;
      const secondPromise = spawn().then((host) => {
        secondReady = true;
        hosts.push(host);
        return host;
      });
      await sleep(300);
      expect(secondReady).toBe(false);
      const now = new Date();
      utimesSync(paths.authFile, now, now);
      const second = await secondPromise;
      expect(second).toBeTruthy();
      expect(secondReady).toBe(true);
    } finally {
      const now = new Date();
      utimesSync(paths.authFile, now, now);
    }
  });

  it('does not delay non-CodeBuddy commands when the auth file is stale', async () => {
    const { spawn } = setup('fake-agent.cjs');
    const host = await spawn();
    hosts.push(host);
    let disposed = false;
    await host.dispose().then(() => {
      disposed = true;
    });
    expect(disposed).toBe(true);
  });
});
