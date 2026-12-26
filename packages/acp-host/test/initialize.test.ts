import { afterEach, describe, expect, it } from 'vitest';
import { ACP_PROTOCOL_VERSION, type AcpHostSession } from '../src/index.js';
import { startTestHost, type TestHostContext, type TestHostOptions } from './helpers/harness.js';

const contexts: TestHostContext[] = [];

async function start(options: TestHostOptions = {}): Promise<TestHostContext> {
  const context = await startTestHost(options);
  contexts.push(context);
  return context;
}

afterEach(async () => {
  while (contexts.length > 0) {
    const context = contexts.pop();
    if (context) await context.cleanup();
  }
});

interface ReceivedInitialize {
  protocolVersion: number;
  clientInfo: { name: string; version: string; title?: string | null } | null;
  clientCapabilities: {
    fs?: { readTextFile?: boolean; writeTextFile?: boolean };
    terminal?: boolean;
    session?: unknown;
  } | null;
}

function receivedInitialize(host: AcpHostSession): ReceivedInitialize {
  const snapshot = host.getCapabilities();
  if (!snapshot) throw new Error('capabilities not initialized');
  const meta = snapshot.raw._meta as { received?: ReceivedInitialize } | undefined;
  const received = meta?.received;
  if (!received) throw new Error('initialize _meta.received missing');
  return received;
}

describe('initialize', () => {
  it('returns a normalized capability snapshot and is idempotent', async () => {
    const { host } = await start({ createSession: false });

    const snapshot = host.getCapabilities();
    expect(snapshot).not.toBeNull();
    expect(snapshot?.protocolVersion).toBe(1);
    expect(snapshot?.agentInfo).toEqual({
      name: 'fake-acp-agent',
      title: 'Fake ACP Agent',
      version: '0.1.0'
    });
    expect(snapshot?.loadSession).toBe(true);
    expect(snapshot?.promptCapabilities).toEqual({
      image: false,
      audio: false,
      embeddedContext: true
    });
    expect(snapshot?.mcpCapabilities).toEqual({ http: true, sse: false });
    expect(snapshot?.sessionCapabilities).toEqual({
      list: true,
      resume: true,
      close: true,
      delete: false,
      additionalDirectories: false,
      systemPrompt: false,
      options: false,
      title: false
    });
    expect(snapshot?.authMethods.map((method) => [method.id, method.type])).toEqual([
      ['agent-login', 'agent'],
      ['terminal-login', 'terminal']
    ]);
    expect(snapshot?.authMethods[0]?.description).toBeNull();
    expect(snapshot?.authMethods[0]?.raw).toEqual({ id: 'agent-login', name: 'Agent login' });
    expect(snapshot?.authMethods[1]?.raw).toMatchObject({ type: 'terminal', args: ['--login'] });

    const received = receivedInitialize(host);
    expect(received.protocolVersion).toBe(1);
    expect(received.clientInfo).toMatchObject({ name: 'CoTask', version: '0.0.0' });
    expect(received.clientCapabilities).toEqual({
      fs: { readTextFile: true, writeTextFile: true },
      terminal: true
    });
    expect(received.clientCapabilities?.session).toBeUndefined();

    const again = await host.initialize();
    expect(again).toBe(snapshot);
    expect(ACP_PROTOCOL_VERSION).toBe(1);
  });

  it('merges custom client info and capabilities without losing defaults', async () => {
    const { host } = await start({
      createSession: false,
      clientInfo: { name: 'custom-client', version: '9.9.9', title: 'Custom' },
      clientCapabilities: {
        terminal: false,
        fs: { readTextFile: false },
        session: { tokenUsage: {} }
      }
    });

    const received = receivedInitialize(host);
    expect(received.clientInfo).toMatchObject({
      name: 'custom-client',
      version: '9.9.9',
      title: 'Custom'
    });
    expect(received.clientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: true },
      terminal: false,
      session: { tokenUsage: {} }
    });
  });

  it('rejects session requests before initialize with invalid_state', async () => {
    const { host } = await start({ initialize: false, createSession: false });

    expect(host.getCapabilities()).toBeNull();
    await expect(host.newSession()).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'invalid_state'
    });
    await expect(host.listSessions()).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'invalid_state'
    });
    await expect(
      host.prompt({ sessionId: 'fake-session-1', text: 'stream' })
    ).rejects.toMatchObject({ name: 'AcpHostError', code: 'invalid_state' });

    const snapshot = await host.initialize();
    expect(snapshot.protocolVersion).toBe(1);
    const created = await host.newSession();
    expect(created.sessionId).toMatch(/^fake-session-\d+$/);
    expect(created.raw).toEqual({ sessionId: created.sessionId });
  });
});
