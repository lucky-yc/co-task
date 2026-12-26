import { spawn } from 'node:child_process';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AgentProcess,
  CLI_PATH,
  TEST_CWD,
  createDefaultClientHandlers,
  startInitialized
} from './helpers.mjs';

/** @type {AgentProcess[]} */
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

function spawnCli(args, env = {}) {
  const childEnv = { ...process.env };
  delete childEnv.MOCK_ACP_PROFILE;
  delete childEnv.MOCK_ACP_DRAFT_TOKEN_USAGE;
  delete childEnv.MOCK_ACP_DEFAULT_CWD;
  delete childEnv.MOCK_ACP_REPLAY_EXTRA_MESSAGES;
  Object.assign(childEnv, env);
  return spawn(process.execPath, [CLI_PATH, ...args], {
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe']
  });
}

function collectExit(child, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`CLI did not exit in time; stderr:\n${stderr}`));
    }, timeoutMs);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

const PROFILES = [
  {
    name: 'full',
    capabilities: {
      loadSession: true,
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      mcpCapabilities: { http: true, sse: false },
      sessionCapabilities: { list: {}, resume: {}, close: {} }
    },
    allowed: { list: true, load: true, resume: true, close: true }
  },
  {
    name: 'list-only',
    capabilities: { sessionCapabilities: { list: {} } },
    allowed: { list: true, load: false, resume: false, close: false }
  },
  {
    name: 'load-only',
    capabilities: { loadSession: true },
    allowed: { list: false, load: true, resume: false, close: false }
  },
  {
    name: 'resume-only',
    capabilities: { sessionCapabilities: { resume: {} } },
    allowed: { list: false, load: false, resume: true, close: false }
  },
  {
    name: 'unsupported',
    capabilities: {},
    allowed: { list: false, load: false, resume: false, close: false }
  }
];

describe('initialize: protocol negotiation and capability matrix', () => {
  for (const profile of PROFILES) {
    it(`profile "${profile.name}" advertises exactly its capabilities and _meta marker`, async () => {
      const agent = track(new AgentProcess({ profile: profile.name, clientHandler: createDefaultClientHandlers() }));
      const init = await agent.initialize();

      expect(init.protocolVersion).toBe(1);
      expect(init.agentInfo).toEqual({
        name: 'cotask-mock-acp-agent',
        title: 'CoTask Mock ACP Agent',
        version: '0.0.0'
      });
      expect(init._meta).toEqual({ cotaskMock: { profile: profile.name } });
      expect(init.agentCapabilities).toEqual(profile.capabilities);
      expect(agent.stdoutNoise).toEqual([]);
    });
  }

  it('defaults to the full profile when neither --profile nor MOCK_ACP_PROFILE is set', async () => {
    const agent = track(new AgentProcess());
    const init = await agent.initialize();
    expect(init._meta).toEqual({ cotaskMock: { profile: 'full' } });
    expect(init.agentCapabilities.loadSession).toBe(true);
  });

  it('honors MOCK_ACP_PROFILE from the environment', async () => {
    const agent = track(new AgentProcess({ env: { MOCK_ACP_PROFILE: 'load-only' } }));
    const init = await agent.initialize();
    expect(init._meta).toEqual({ cotaskMock: { profile: 'load-only' } });
    expect(init.agentCapabilities).toEqual({ loadSession: true });
  });

  it('lets --profile override MOCK_ACP_PROFILE', async () => {
    const agent = track(
      new AgentProcess({ profile: 'unsupported', env: { MOCK_ACP_PROFILE: 'full' } })
    );
    const init = await agent.initialize();
    expect(init._meta).toEqual({ cotaskMock: { profile: 'unsupported' } });
    expect(init.agentCapabilities).toEqual({});
  });

  it('rejects an unsupported protocolVersion with -32022 and keeps serving', async () => {
    const agent = track(new AgentProcess());
    await expect(agent.initialize({ protocolVersion: 2 })).rejects.toMatchObject({
      code: -32022,
      data: { requested: 2, supported: [1] }
    });
    // Connection is still usable with a supported version.
    const init = await agent.initialize({ protocolVersion: 1 });
    expect(init.protocolVersion).toBe(1);
  });

  it('rejects initialize without a numeric protocolVersion with -32602', async () => {
    const agent = track(new AgentProcess());
    await expect(agent.request('initialize', { clientCapabilities: {} })).rejects.toMatchObject({
      code: -32602
    });
  });

  it('rejects an unknown --profile CLI value with exit code 2 and no stdout', async () => {
    const result = await collectExit(spawnCli(['--profile', 'bogus']));
    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Invalid profile');
  });

  for (const value of ['-1', '50001', 'abc']) {
    it(`rejects invalid MOCK_ACP_REPLAY_EXTRA_MESSAGES=${value} with exit code 2 and no stdout`, async () => {
      const result = await collectExit(spawnCli([], { MOCK_ACP_REPLAY_EXTRA_MESSAGES: value }));
      expect(result.code).toBe(2);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('Invalid MOCK_ACP_REPLAY_EXTRA_MESSAGES');
    });
  }
});

describe('profile gating of session sync methods', () => {
  for (const profile of PROFILES) {
    it(`profile "${profile.name}" gates session/list|load|resume|close per capabilities`, async () => {
      const agent = track(
        new AgentProcess({ profile: profile.name, clientHandler: createDefaultClientHandlers() })
      );
      await agent.initialize();

      const calls = {
        list: () => agent.request('session/list', {}),
        load: () =>
          agent.request('session/load', {
            sessionId: 'mock-session-1',
            cwd: TEST_CWD,
            mcpServers: []
          }),
        resume: () =>
          agent.request('session/resume', {
            sessionId: 'mock-session-2',
            cwd: TEST_CWD,
            mcpServers: []
          }),
        close: () => agent.request('session/close', { sessionId: 'mock-session-3' })
      };
      const methods = {
        list: 'session/list',
        load: 'session/load',
        resume: 'session/resume',
        close: 'session/close'
      };

      for (const key of Object.keys(calls)) {
        if (profile.allowed[key]) {
          const result = await calls[key]();
          if (key === 'list') {
            expect(result.sessions).toHaveLength(3);
          } else {
            expect(result).toEqual({});
          }
        } else {
          await expect(calls[key]()).rejects.toMatchObject({
            code: -32601,
            data: {
              method: methods[key],
              reason: 'capability_not_advertised',
              profile: profile.name
            }
          });
        }
      }

      // session/new and session/prompt are baseline ACP and work on every profile.
      const newSession = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
      expect(newSession.sessionId).toBe('mock-session-4');
      const promptResult = await agent.request('session/prompt', {
        sessionId: newSession.sessionId,
        prompt: [{ type: 'text', text: 'hi' }]
      });
      expect(promptResult.stopReason).toBe('end_turn');

      // Only the full profile exercises client capabilities.
      if (profile.name === 'full') {
        expect(agent.clientRequests.map((request) => request.method)).toEqual([
          'session/request_permission'
        ]);
      } else {
        expect(agent.clientRequests).toEqual([]);
      }
      expect(agent.stdoutNoise).toEqual([]);
    });
  }

  it('session/new allocates deterministic incremental ids and ignores extra profile limits', async () => {
    const { agent } = await startInitialized({ profile: 'unsupported' });
    track(agent);
    const first = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    const second = await agent.request('session/new', { cwd: TEST_CWD, mcpServers: [] });
    expect(first.sessionId).toBe('mock-session-4');
    expect(second.sessionId).toBe('mock-session-5');
  });

  it('session/new requires a cwd string', async () => {
    const { agent } = await startInitialized({ profile: 'full' });
    track(agent);
    await expect(agent.request('session/new', { mcpServers: [] })).rejects.toMatchObject({
      code: -32602
    });
  });
});

describe('fixture session defaults', () => {
  it('uses MOCK_ACP_DEFAULT_CWD as the default cwd for listed fixtures', async () => {
    const { agent } = await startInitialized({ profile: 'list-only' });
    track(agent);
    const result = await agent.request('session/list', {});
    expect(result.sessions.map((session) => session.sessionId)).toEqual([
      'mock-session-1',
      'mock-session-2',
      'mock-session-3'
    ]);
    for (const session of result.sessions) {
      expect(session.cwd).toBe(TEST_CWD);
      expect(path.isAbsolute(session.cwd)).toBe(true);
    }
  });
});
