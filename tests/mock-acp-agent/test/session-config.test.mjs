import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TEST_CWD, startInitialized } from './helpers.mjs';

/** @type {import('./helpers.mjs').AgentProcess[]} */
const agents = [];

function track(agent) {
  agents.push(agent);
  return agent;
}

afterEach(async () => {
  while (agents.length > 0) {
    await agents.pop().close();
  }
});

describe('env-gated session config options', () => {
  it('omits config options and rejects session/set_config_option when disabled', async () => {
    const { agent } = await startInitialized({
      profile: 'full',
      clientCapabilities: {},
      env: { MOCK_ACP_SESSION_CONFIG_OPTIONS: '0' }
    });
    track(agent);
    const created = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    expect(created.configOptions).toEqual([]);

    await expect(
      agent.request('session/set_config_option', {
        sessionId: created.sessionId,
        configId: 'model',
        value: 'qmodel_latest'
      })
    ).rejects.toMatchObject({ code: -32601 });
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('advertises select options, applies valid values, logs changes and rejects invalid ones', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cotask-mock-config-'));
    const logPath = path.join(dir, 'config.log');
    try {
      const { agent } = await startInitialized({
        profile: 'full',
        clientCapabilities: {},
        env: { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1', MOCK_ACP_CONFIG_LOG: logPath }
      });
      track(agent);

      const created = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
      expect(created.configOptions.map((option) => option.id)).toEqual(['model', 'thought_level']);
      expect(created.configOptions[0]).toMatchObject({
        type: 'select',
        currentValue: 'auto'
      });
      expect(created.configOptions[0].options).toHaveLength(15);
      expect(created.configOptions[0].options[0]).toEqual({
        value: 'auto',
        name: 'Auto (default)',
        description: 'Reasoning · Vision · 0.30x Credit'
      });
      expect(created.configOptions[0].options).toContainEqual({
        value: 'dfmodel',
        name: 'DeepSeek-Flash',
        description: 'Reasoning · Vision · New · 0.10x Credit'
      });
      expect(created.configOptions[1]).toMatchObject({
        type: 'select',
        currentValue: 'high',
        options: [
          { value: 'high', name: '高' },
          { value: 'max', name: '最高' },
          { value: 'low', name: '低' },
          { value: 'none', name: '无' }
        ]
      });

      const updatedModel = await agent.request('session/set_config_option', {
        sessionId: created.sessionId,
        configId: 'model',
        value: 'dfmodel'
      });
      expect(updatedModel.configOptions[0].currentValue).toBe('dfmodel');
      const updatedEffort = await agent.request('session/set_config_option', {
        sessionId: created.sessionId,
        configId: 'thought_level',
        value: 'max'
      });
      expect(updatedEffort.configOptions[1].currentValue).toBe('max');

      const logged = readFileSync(logPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(logged).toEqual([
        { sessionId: created.sessionId, configId: 'model', value: 'dfmodel' },
        { sessionId: created.sessionId, configId: 'thought_level', value: 'max' }
      ]);

      await expect(
        agent.request('session/set_config_option', {
          sessionId: created.sessionId,
          configId: 'model',
          value: 'not-a-model'
        })
      ).rejects.toMatchObject({ code: -32602 });
      await expect(
        agent.request('session/set_config_option', {
          sessionId: created.sessionId,
          configId: 'unknown_option',
          value: 'qmodel_latest'
        })
      ).rejects.toMatchObject({ code: -32602 });
      expect(agent.stdoutNoise).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns session config options from session/load and session/resume when enabled', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cotask-mock-config-'));
    const logPath = path.join(dir, 'config.log');
    try {
      const { agent } = await startInitialized({
        profile: 'full',
        clientCapabilities: {},
        env: { MOCK_ACP_SESSION_CONFIG_OPTIONS: '1', MOCK_ACP_CONFIG_LOG: logPath }
      });
      track(agent);

      const loaded = await agent.request('session/load', {
        sessionId: 'mock-session-1',
        cwd: TEST_CWD,
        mcpServers: []
      });
      expect(loaded.configOptions.map((option) => option.id)).toEqual(['model', 'thought_level']);
      expect(loaded.configOptions[0].currentValue).toBe('auto');
      expect(loaded.configOptions[1].currentValue).toBe('high');

      await agent.request('session/set_config_option', {
        sessionId: 'mock-session-1',
        configId: 'model',
        value: 'qmodel_latest'
      });
      const resumed = await agent.request('session/resume', {
        sessionId: 'mock-session-1',
        cwd: TEST_CWD,
        mcpServers: []
      });
      expect(resumed.configOptions[0].currentValue).toBe('qmodel_latest');
      expect(resumed.configOptions[1].currentValue).toBe('high');

      const logged = readFileSync(logPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(logged).toEqual([
        { sessionId: 'mock-session-1', configId: 'model', value: 'qmodel_latest' }
      ]);
      expect(agent.stdoutNoise).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports category null matching and filtered model choices', async () => {
    const { agent } = await startInitialized({
      profile: 'full',
      clientCapabilities: {},
      env: {
        MOCK_ACP_SESSION_CONFIG_OPTIONS: '1',
        MOCK_ACP_CONFIG_NULL_CATEGORY: '1',
        MOCK_ACP_CONFIG_MODEL_CHOICES: 'auto,qfmodel'
      }
    });
    track(agent);
    const created = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    expect(created.configOptions[0]).toMatchObject({ id: 'model', category: null });
    expect(created.configOptions[1]).toMatchObject({ id: 'thought_level', category: null });
    expect(created.configOptions[0].options.map((item) => item.value)).toEqual([
      'auto',
      'qfmodel'
    ]);

    const updated = await agent.request('session/set_config_option', {
      sessionId: created.sessionId,
      configId: 'model',
      value: 'qfmodel'
    });
    expect(updated.configOptions[0].currentValue).toBe('qfmodel');
    await expect(
      agent.request('session/set_config_option', {
        sessionId: created.sessionId,
        configId: 'model',
        value: 'dfmodel'
      })
    ).rejects.toMatchObject({ code: -32602 });
    expect(agent.stdoutNoise).toEqual([]);
  });

  it('rejects configured config ids without logging or changing session state', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cotask-mock-config-'));
    const logPath = path.join(dir, 'config.log');
    try {
      const { agent } = await startInitialized({
        profile: 'full',
        clientCapabilities: {},
        env: {
          MOCK_ACP_SESSION_CONFIG_OPTIONS: '1',
          MOCK_ACP_CONFIG_LOG: logPath,
          MOCK_ACP_CONFIG_REJECT_IDS: 'thought_level'
        }
      });
      track(agent);
      const created = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });

      await expect(
        agent.request('session/set_config_option', {
          sessionId: created.sessionId,
          configId: 'thought_level',
          value: 'max'
        })
      ).rejects.toMatchObject({ code: -32603 });

      const updated = await agent.request('session/set_config_option', {
        sessionId: created.sessionId,
        configId: 'model',
        value: 'dfmodel'
      });
      expect(updated.configOptions[0].currentValue).toBe('dfmodel');
      expect(updated.configOptions[1].currentValue).toBe('high');

      const logged = readFileSync(logPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(logged).toEqual([
        { sessionId: created.sessionId, configId: 'model', value: 'dfmodel' }
      ]);
      expect(agent.stdoutNoise).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('delays session/load when MOCK_ACP_LOAD_DELAY_MS is set', async () => {
    const { agent } = await startInitialized({
      profile: 'full',
      clientCapabilities: {},
      env: {
        MOCK_ACP_SESSION_CONFIG_OPTIONS: '1',
        MOCK_ACP_LOAD_DELAY_MS: '120'
      }
    });
    track(agent);
    const startedAt = Date.now();
    const loaded = await agent.request('session/load', {
      sessionId: 'mock-session-1',
      cwd: TEST_CWD,
      mcpServers: []
    });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(80);
    expect(loaded.configOptions.map((option) => option.id)).toEqual(['model', 'thought_level']);
    expect(agent.stdoutNoise).toEqual([]);
  });
});
