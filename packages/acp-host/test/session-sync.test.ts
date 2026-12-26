import { afterEach, describe, expect, it } from 'vitest';
import {
  AcpSessionSync,
  SESSION_SYNC_TIMEOUT_MS,
  getSessionSyncSupport,
  resolveSessionSyncPlan,
  type AcpAgentCapabilitySnapshot,
  type AcpListSessionsParams,
  type AcpListSessionsResult,
  type AcpLoadSessionParams,
  type AcpNormalizedUpdate,
  type AcpRequestOptions,
  type AcpResumeSessionParams,
  type AcpSessionSyncHost,
  type AcpSessionSyncSupport
} from '../src/index.js';
import { collectUpdates, startTestHost, type TestHostContext } from './helpers/harness.js';

const contexts: TestHostContext[] = [];

afterEach(async () => {
  while (contexts.length > 0) {
    const context = contexts.pop();
    if (context) await context.cleanup();
  }
});

function capabilitySnapshot(flags: Partial<AcpSessionSyncSupport>): AcpAgentCapabilitySnapshot {
  return {
    protocolVersion: 1,
    agentInfo: null,
    loadSession: flags.load === true,
    promptCapabilities: { image: false, audio: false, embeddedContext: false },
    mcpCapabilities: { http: false, sse: false },
    sessionCapabilities: {
      list: flags.list === true,
      resume: flags.resume === true,
      close: flags.close === true,
      delete: false,
      additionalDirectories: false,
      systemPrompt: false,
      options: false,
      title: false
    },
    authMethods: [],
    raw: { protocolVersion: 1 } as AcpAgentCapabilitySnapshot['raw']
  };
}

interface StubCalls {
  list: AcpListSessionsParams[];
  load: AcpLoadSessionParams[];
  resume: AcpResumeSessionParams[];
  close: Array<{ sessionId: string; options: AcpRequestOptions | undefined }>;
}

function makeStubHost(
  capabilities: AcpSessionSyncSupport | null,
  pages: AcpListSessionsResult[] = []
): { host: AcpSessionSyncHost; calls: StubCalls } {
  const calls: StubCalls = { list: [], load: [], resume: [], close: [] };
  const snapshot = capabilities === null ? null : capabilitySnapshot(capabilities);
  let pageIndex = 0;
  const host: AcpSessionSyncHost = {
    getCapabilities: () => snapshot,
    listSessions: async (params = {}) => {
      calls.list.push(params);
      const page = pages[pageIndex];
      pageIndex += 1;
      if (!page) throw new Error('unexpected listSessions call');
      return page;
    },
    loadSession: async (params) => {
      calls.load.push(params);
      return { configOptions: null, raw: {} };
    },
    resumeSession: async (params) => {
      calls.resume.push(params);
      return { configOptions: null, raw: {} };
    },
    closeSession: async (sessionId, options) => {
      calls.close.push({ sessionId, options });
    }
  };
  return { host, calls };
}

function pageOf(
  ids: string[],
  nextCursor?: string
): AcpListSessionsResult {
  const sessions = ids.map((sessionId) => ({
    sessionId,
    cwd: '/workspace',
    title: null,
    updatedAt: null,
    additionalDirectories: [],
    raw: { sessionId, cwd: '/workspace' } as AcpListSessionsResult['raw']['sessions'][number]
  }));
  const raw = {
    sessions: sessions.map((session) => session.raw),
    ...(nextCursor !== undefined ? { nextCursor } : {})
  } as AcpListSessionsResult['raw'];
  return {
    sessions,
    ...(nextCursor !== undefined ? { nextCursor } : {}),
    raw
  };
}

describe('session sync plan', () => {
  it('derives capability support and paths from initialize snapshot', () => {
    expect(getSessionSyncSupport(null)).toEqual({
      list: false,
      load: false,
      resume: false,
      close: false
    });
    expect(resolveSessionSyncPlan(capabilitySnapshot({ list: true, load: true, resume: true, close: true }))).toEqual({
      support: { list: true, load: true, resume: true, close: true },
      path: 'list-load',
      canOpenExisting: true,
      unsupported: []
    });
    expect(resolveSessionSyncPlan(capabilitySnapshot({ load: true }))).toMatchObject({
      path: 'manual-load',
      canOpenExisting: true,
      unsupported: ['list', 'resume', 'close']
    });
    expect(resolveSessionSyncPlan(capabilitySnapshot({ resume: true }))).toMatchObject({
      path: 'manual-resume',
      canOpenExisting: true,
      unsupported: ['list', 'load', 'close']
    });
    expect(resolveSessionSyncPlan(capabilitySnapshot({ list: true }))).toMatchObject({
      support: { list: true, load: false, resume: false, close: false },
      path: 'context-pack',
      canOpenExisting: false,
      unsupported: ['load', 'resume', 'close']
    });
    expect(resolveSessionSyncPlan(capabilitySnapshot({}))).toMatchObject({
      path: 'context-pack',
      canOpenExisting: false,
      unsupported: ['list', 'load', 'resume', 'close']
    });
  });
});

describe('capability-gated session sync', () => {
  it('rejects list/load/resume with unsupported_capability without calling the host', async () => {
    const { host, calls } = makeStubHost({ list: false, load: false, resume: false, close: false });
    const sync = new AcpSessionSync(host);

    await expect(sync.listSessions()).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'unsupported_capability',
      details: { operation: 'list', capability: 'sessionCapabilities.list' }
    });
    await expect(sync.listAllSessions()).rejects.toMatchObject({
      code: 'unsupported_capability',
      details: { operation: 'list' }
    });
    await expect(sync.loadSession({ sessionId: 's-1' })).rejects.toMatchObject({
      code: 'unsupported_capability',
      details: { operation: 'load', capability: 'loadSession' }
    });
    await expect(sync.resumeSession({ sessionId: 's-1' })).rejects.toMatchObject({
      code: 'unsupported_capability',
      details: { operation: 'resume', capability: 'sessionCapabilities.resume' }
    });
    await expect(sync.closeSession('s-1')).resolves.toBe(false);
    expect(calls).toEqual({ list: [], load: [], resume: [], close: [] });
  });

  it('rejects gated calls before initialize and skips close when unsupported', async () => {
    const { host } = makeStubHost(null);
    const sync = new AcpSessionSync(host);
    expect(sync.getSupport()).toEqual({ list: false, load: false, resume: false, close: false });
    await expect(sync.listSessions()).rejects.toMatchObject({ code: 'unsupported_capability' });
    await expect(sync.closeSession('s-1')).resolves.toBe(false);
  });

  it('applies the 15s default timeout and preserves caller timeouts', async () => {
    const { host, calls } = makeStubHost(
      { list: true, load: true, resume: true, close: true },
      [pageOf(['s-1']), pageOf(['s-2'])]
    );
    const sync = new AcpSessionSync(host);

    await sync.listSessions({ cwd: '/workspace' });
    await sync.listSessions({ cwd: '/workspace', timeoutMs: 1200 });
    await sync.loadSession({ sessionId: 's-1' });
    await sync.loadSession({ sessionId: 's-2', timeoutMs: 700 });
    await sync.resumeSession({ sessionId: 's-1' });
    await sync.closeSession('s-1');
    await sync.closeSession('s-2', { timeoutMs: 900 });

    expect(calls.list).toEqual([
      { cwd: '/workspace', timeoutMs: SESSION_SYNC_TIMEOUT_MS },
      { cwd: '/workspace', timeoutMs: 1200 }
    ]);
    expect(calls.load).toEqual([
      { sessionId: 's-1', timeoutMs: SESSION_SYNC_TIMEOUT_MS },
      { sessionId: 's-2', timeoutMs: 700 }
    ]);
    expect(calls.resume).toEqual([{ sessionId: 's-1', timeoutMs: SESSION_SYNC_TIMEOUT_MS }]);
    expect(calls.close).toEqual([
      { sessionId: 's-1', options: { timeoutMs: SESSION_SYNC_TIMEOUT_MS } },
      { sessionId: 's-2', options: { timeoutMs: 900 } }
    ]);
  });

  it('paginates listAllSessions with cwd, page limits, session limits and cursor-loop guard', async () => {
    const { host, calls } = makeStubHost({ list: true, load: false, resume: false, close: false }, [
      pageOf(['s-1', 's-2'], 'cursor-2'),
      pageOf(['s-3'])
    ]);
    const sync = new AcpSessionSync(host);

    const all = await sync.listAllSessions({ cwd: '/workspace', timeoutMs: 2100 });
    expect(all.sessions.map((session) => session.sessionId)).toEqual(['s-1', 's-2', 's-3']);
    expect(all).toMatchObject({ pages: 2, truncated: false });
    expect(all.nextCursor).toBeUndefined();
    expect(calls.list).toEqual([
      { cwd: '/workspace', timeoutMs: 2100 },
      { cwd: '/workspace', cursor: 'cursor-2', timeoutMs: 2100 }
    ]);

    const pageLimited = makeStubHost({ list: true, load: false, resume: false, close: false }, [
      pageOf(['s-1', 's-2'], 'cursor-2'),
      pageOf(['s-3'])
    ]);
    const pageLimitedResult = await new AcpSessionSync(pageLimited.host).listAllSessions({ maxPages: 1 });
    expect(pageLimitedResult).toMatchObject({
      pages: 1,
      truncated: true,
      nextCursor: 'cursor-2'
    });
    expect(pageLimitedResult.sessions.map((session) => session.sessionId)).toEqual(['s-1', 's-2']);

    const boundaryLimited = makeStubHost({ list: true, load: false, resume: false, close: false }, [
      pageOf(['s-1', 's-2'], 'cursor-2'),
      pageOf(['s-3'])
    ]);
    const boundaryResult = await new AcpSessionSync(boundaryLimited.host).listAllSessions({ maxSessions: 2 });
    expect(boundaryResult).toMatchObject({ pages: 1, truncated: true, nextCursor: 'cursor-2' });
    expect(boundaryLimited.calls.list).toHaveLength(1);

    const midPageLimited = makeStubHost({ list: true, load: false, resume: false, close: false }, [
      pageOf(['s-1', 's-2'], 'cursor-2')
    ]);
    const midPageResult = await new AcpSessionSync(midPageLimited.host).listAllSessions({ maxSessions: 1 });
    expect(midPageResult).toMatchObject({ pages: 1, truncated: true });
    expect(midPageResult.nextCursor).toBeUndefined();
    expect(midPageResult.sessions.map((session) => session.sessionId)).toEqual(['s-1']);

    const looped = makeStubHost({ list: true, load: false, resume: false, close: false }, [
      pageOf(['s-1'], 'same-cursor'),
      pageOf(['s-2'], 'same-cursor')
    ]);
    await expect(new AcpSessionSync(looped.host).listAllSessions()).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'protocol_error',
      details: { cursor: 'same-cursor' }
    });
  });

  it('openSession chooses load or resume by capability and rejects when neither exists', async () => {
    const both = makeStubHost({ list: true, load: true, resume: true, close: true });
    const bothSync = new AcpSessionSync(both.host);
    await expect(bothSync.openSession({ sessionId: 's-1', cwd: '/workspace', timeoutMs: 800 })).resolves.toEqual({
      sessionId: 's-1',
      method: 'load'
    });
    await expect(bothSync.openSession({ sessionId: 's-2', prefer: 'resume' })).resolves.toEqual({
      sessionId: 's-2',
      method: 'resume'
    });
    expect(both.calls.load).toEqual([
      { sessionId: 's-1', cwd: '/workspace', timeoutMs: 800 }
    ]);
    expect(both.calls.resume).toEqual([
      { sessionId: 's-2', timeoutMs: SESSION_SYNC_TIMEOUT_MS }
    ]);

    const resumeOnly = makeStubHost({ list: false, load: false, resume: true, close: false });
    await expect(new AcpSessionSync(resumeOnly.host).openSession({ sessionId: 's-1' })).resolves.toEqual({
      sessionId: 's-1',
      method: 'resume'
    });
    expect(resumeOnly.calls.resume).toEqual([
      { sessionId: 's-1', timeoutMs: SESSION_SYNC_TIMEOUT_MS }
    ]);

    const loadOnly = makeStubHost({ list: false, load: true, resume: false, close: false });
    await expect(
      new AcpSessionSync(loadOnly.host).openSession({ sessionId: 's-1', prefer: 'resume' })
    ).resolves.toEqual({ sessionId: 's-1', method: 'load' });

    const none = makeStubHost({ list: true, load: false, resume: false, close: false });
    await expect(new AcpSessionSync(none.host).openSession({ sessionId: 's-1' })).rejects.toMatchObject({
      name: 'AcpHostError',
      code: 'unsupported_capability',
      details: { operation: 'open', capability: ['loadSession', 'sessionCapabilities.resume'] }
    });
    expect(none.calls.load).toEqual([]);
    expect(none.calls.resume).toEqual([]);
  });

  it('wraps the real host list/load/resume/close lifecycle', async () => {
    const context = await startTestHost();
    contexts.push(context);
    const sync = new AcpSessionSync(context.host);

    expect(sync.getPlan()).toEqual({
      support: { list: true, load: true, resume: true, close: true },
      path: 'list-load',
      canOpenExisting: true,
      unsupported: []
    });

    const listed = await sync.listAllSessions();
    expect(listed.sessions.map((session) => session.sessionId)).toEqual([
      'listed-1',
      'listed-2',
      'listed-3'
    ]);
    expect(listed.pages).toBe(2);
    expect(listed.truncated).toBe(false);

    const updates: AcpNormalizedUpdate[] = collectUpdates(context.host);
    await sync.loadSession({ sessionId: 'loaded-session-1' });
    expect(updates.map((update) => update.kind)).toEqual([
      'user_message_chunk',
      'agent_message_chunk'
    ]);

    await expect(sync.openSession({ sessionId: 'resumed-session-1', prefer: 'resume' })).resolves.toEqual({
      sessionId: 'resumed-session-1',
      method: 'resume'
    });
    await expect(sync.closeSession(context.sessionId)).resolves.toBe(true);
  });
});
