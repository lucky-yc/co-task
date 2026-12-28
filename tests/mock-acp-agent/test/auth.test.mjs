import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentProcess, startInitialized } from './helpers.mjs';

/** @type {AgentProcess[]} */
const agents = [];
/** @type {string[]} */
const tempDirs = [];

function track(agent) {
  agents.push(agent);
  return agent;
}

function stateDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cotask-mock-auth-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (agents.length > 0) {
    await agents.pop().close();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('mock ACP auth surface', () => {
  it('is disabled by default and returns method-not-found without advertising authMethods', async () => {
    const { agent, init } = await startInitialized({ profile: 'full' });
    track(agent);
    expect(init.authMethods).toBeUndefined();
    await expect(agent.request('auth/status', {})).rejects.toMatchObject({
      code: -32601,
      data: { method: 'auth/status' }
    });
    await expect(agent.request('authenticate', { methodId: 'internal' })).rejects.toMatchObject({
      code: -32601,
      data: { method: 'authenticate' }
    });
    await expect(agent.request('logout', {})).rejects.toMatchObject({
      code: -32601,
      data: { method: 'logout' }
    });
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('advertises authMethods with --auth and exposes extra account data that consumers must discard', async () => {
    const { agent, init } = await startInitialized({
      profile: 'full',
      args: ['--auth'],
      env: { MOCK_ACP_AUTH_INITIAL: 'unauthenticated' }
    });
    track(agent);
    expect(init.authMethods).toEqual([
      { id: 'internal', name: 'Login with WeChat', description: 'Mock domestic WeChat login' }
    ]);
    const status = await agent.request('auth/status', {});
    expect(status).toEqual({
      state: 'unauthenticated',
      accounts: [{ id: 'mock-account', email: 'mock@example.test', label: 'Mock Account' }],
      _meta: {
        'codebuddy.ai/userinfo': { name: 'mock-account', email: 'mock@example.test' }
      }
    });
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('supports env opt-in, state file persistence, authenticate notification, and logout', async () => {
    const dir = stateDir();
    const stateFile = path.join(dir, 'auth-state.txt');
    writeFileSync(stateFile, 'unauthenticated\n', 'utf8');
    const { agent, init } = await startInitialized({
      profile: 'full',
      env: { MOCK_ACP_AUTH: '1', MOCK_ACP_AUTH_STATE_FILE: stateFile }
    });
    track(agent);
    expect(init.authMethods).toHaveLength(1);
    expect((await agent.request('auth/status', {})).state).toBe('unauthenticated');

    const result = await agent.request('authenticate', { methodId: 'internal' });
    expect(result).toEqual({
      _meta: { 'codebuddy.ai/userinfo': { name: 'mock-account', email: 'mock@example.test' } }
    });
    const notifications = agent.notifications('_codebuddy.ai/authUrl');
    expect(notifications).toHaveLength(1);
    expect(notifications[0].params).toEqual({
      authUrl: 'https://www.codebuddy.cn/mock-login?code=cotask',
      provider: 'external',
      account: 'mock-account',
      email: 'mock@example.test'
    });
    expect(readFileSync(stateFile, 'utf8').trim()).toBe('authenticated');
    expect((await agent.request('auth/status', {})).state).toBe('authenticated');

    await agent.request('logout', {});
    expect(readFileSync(stateFile, 'utf8').trim()).toBe('unauthenticated');
    expect((await agent.request('auth/status', {})).state).toBe('unauthenticated');
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('validates authenticate params and supports noop/error/hang modes', async () => {
    const { agent } = await startInitialized({
      profile: 'full',
      args: ['--auth'],
      env: { MOCK_ACP_AUTH_MODE: 'noop' }
    });
    track(agent);
    await expect(agent.request('authenticate', {})).rejects.toMatchObject({ code: -32602 });
    await expect(agent.request('authenticate', { methodId: '' })).rejects.toMatchObject({
      code: -32602
    });
    await expect(agent.request('authenticate', { methodId: 'external' })).rejects.toMatchObject({
      code: -32602
    });
    await expect(agent.request('authenticate', { methodId: 'internal' })).resolves.toEqual({});
    expect((await agent.request('auth/status', {})).state).toBe('authenticated');

    const errorAgent = track(
      new AgentProcess({
        profile: 'full',
        args: ['--auth'],
        env: { MOCK_ACP_AUTH_MODE: 'error' }
      })
    );
    await errorAgent.initialize();
    await expect(
      errorAgent.request('authenticate', { methodId: 'internal' })
    ).rejects.toMatchObject({
      code: -32603,
      message: expect.stringContaining('mock@example.test')
    });
    expect(errorAgent.notifications('_codebuddy.ai/authUrl')).toHaveLength(1);

    const hangAgent = track(
      new AgentProcess({
        profile: 'full',
        args: ['--auth'],
        env: { MOCK_ACP_AUTH_MODE: 'hang' }
      })
    );
    await hangAgent.initialize();
    await expect(
      hangAgent.request('authenticate', { methodId: 'internal' }, { timeoutMs: 200 })
    ).rejects.toThrow(/timeout waiting for response to authenticate/);
    expect(hangAgent.notifications('_codebuddy.ai/authUrl')).toHaveLength(1);
    expect(agent.stdoutNoise).toEqual([]);
    expect(errorAgent.stdoutNoise).toEqual([]);
    expect(hangAgent.stdoutNoise).toEqual([]);
  });

  it('accepts custom authUrl and not_required/unknown state file values', async () => {
    const dir = stateDir();
    const stateFile = path.join(dir, 'auth-state.txt');
    writeFileSync(stateFile, 'not_required\n', 'utf8');
    const customUrl = 'https://www.codebuddy.cn/custom?x=1';
    const { agent } = await startInitialized({
      profile: 'full',
      args: ['--auth'],
      env: {
        MOCK_ACP_AUTH_STATE_FILE: stateFile,
        MOCK_ACP_AUTH_URL: customUrl
      }
    });
    track(agent);
    expect((await agent.request('auth/status', {})).state).toBe('not_required');
    writeFileSync(stateFile, 'unknown\n', 'utf8');
    expect((await agent.request('auth/status', {})).state).toBe('unknown');
    await agent.request('logout', {});
    expect((await agent.request('authenticate', { methodId: 'internal' }))._meta).toBeDefined();
    expect(agent.notifications('_codebuddy.ai/authUrl')[0].params.authUrl).toBe(customUrl);
    expect(agent.stdoutNoise).toEqual([]);
  });
});
