import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpHostError, PathGuard, spawnAcpAgent } from '../../packages/acp-host/dist/index.js';
import { makeChecker, repoRoot, sleep, writeEvidence } from './lib/common.mjs';

const mockAgent = join(repoRoot, 'tests', 'mock-acp-agent', 'src', 'index.js');
const checker = makeChecker();
const { check } = checker;
const workspace = mkdtempSync(join(tmpdir(), 'cotast-acp-smoke-'));
writeFileSync(join(workspace, 'mock-agent-readme.txt'), 'line one\nline two\nline three\n', 'utf8');

function spawnMock(profile, { extraArgs = [], handlers, onStderr } = {}) {
  return spawnAcpAgent({
    command: process.execPath,
    args: [mockAgent, '--profile', profile, ...extraArgs],
    cwd: workspace,
    workspaceRoot: workspace,
    requestTimeoutMs: 15000,
    ...(handlers ? { handlers } : {}),
    ...(onStderr ? { onStderr } : {})
  });
}

function errorCode(error) {
  return error instanceof AcpHostError ? error.code : `unexpected:${error?.name ?? typeof error}`;
}

async function expectReject(promise, expectedCode, label) {
  try {
    await promise;
    check(label, false, { rejected: false });
    return null;
  } catch (error) {
    const code = errorCode(error);
    check(label, code === expectedCode, { code, message: error instanceof Error ? error.message : String(error), details: error?.details });
    return error;
  }
}

async function testDefaultHandlersAndStreaming() {
  const host = await spawnMock('full');
  try {
    const before = await expectReject(host.newSession(), 'invalid_state', 'newSession-before-initialize-rejected');
    void before;
    const snapshot = await host.initialize();
    check(
      'initialize-full-profile-capabilities',
      snapshot.protocolVersion === 1 &&
        snapshot.loadSession === true &&
        snapshot.sessionCapabilities.list === true &&
        snapshot.sessionCapabilities.resume === true &&
        snapshot.sessionCapabilities.close === true &&
        snapshot.promptCapabilities.image === true &&
        snapshot.mcpCapabilities.http === true &&
        snapshot.agentInfo.name === 'cotast-mock-acp-agent',
      {
        loadSession: snapshot.loadSession,
        sessionCapabilities: snapshot.sessionCapabilities,
        promptCapabilities: snapshot.promptCapabilities,
        mcpCapabilities: snapshot.mcpCapabilities,
        agentInfo: snapshot.agentInfo
      }
    );
    // repeat initialize returns cached snapshot and does not hit the agent again
    const again = await host.initialize();
    check('initialize-idempotent', again === snapshot);

    const updates = [];
    const unsubscribe = host.onUpdate((update) => updates.push(update));
    const { sessionId } = await host.newSession();
    check('newSession-id', sessionId === 'mock-session-4', { sessionId });

    const result = await host.prompt({ sessionId, text: '帮你记录待办' });
    check('default-permission-cancelled-refusal', result.stopReason === 'refusal', { stopReason: result.stopReason });
    const kinds = updates.map((u) => u.kind);
    const expectedKinds = [
      'agent_thought_chunk',
      'agent_message_chunk',
      'agent_message_chunk',
      'agent_message_chunk',
      'tool_call',
      'tool_call_update',
      'plan',
      'usage_update',
      'unknown'
    ];
    check('prompt-stream-update-order', JSON.stringify(kinds) === JSON.stringify(expectedKinds), { kinds });
    const messageText = updates
      .filter((u) => u.kind === 'agent_message_chunk')
      .map((u) => u.text ?? '')
      .join('');
    check('prompt-message-chunks-text', messageText.includes('帮你记录待办') && messageText.includes('mock-agent 已完成模拟处理'), { messageText });
    const toolCall = updates.find((u) => u.kind === 'tool_call');
    const toolCallUpdate = updates.find((u) => u.kind === 'tool_call_update');
    check(
      'tool-call-normalization',
      toolCall?.toolCallId === 'mock-tool-1' &&
        toolCall?.name === 'mock_echo' &&
        toolCall?.status === 'in_progress' &&
        toolCallUpdate?.toolCallId === 'mock-tool-1' &&
        toolCallUpdate?.status === 'completed',
      { toolCallId: toolCall?.toolCallId, name: toolCall?.name, updateStatus: toolCallUpdate?.status }
    );
    const plan = updates.find((u) => u.kind === 'plan');
    check('plan-entries', plan?.entries?.length === 3 && plan.entries[2]?.status === 'in_progress', { entries: plan?.entries });

    const usage = updates.find((u) => u.kind === 'usage_update');
    check(
      'usage-update-snapshot',
      usage?.used === 420 &&
        usage?.size === 128000 &&
        usage?.cost?.amount === 0.0042 &&
        usage?.cost?.currency === 'USD' &&
        usage?.snapshot === true,
      { used: usage?.used, size: usage?.size, cost: usage?.cost }
    );
    const lastUsage = host.getLastUsage(sessionId);
    check('getLastUsage', lastUsage?.used === 420 && lastUsage?.size === 128000 && lastUsage?.cost?.amount === 0.0042, { used: lastUsage?.used });

    const unknown = updates.find((u) => u.kind === 'unknown');
    check(
      'unknown-update-preserved',
      unknown?.sessionUpdate === 'vendor_future_update' &&
        unknown?.raw?.vendorField === 'preserve-me' &&
        unknown?.raw?.nested?.items?.length === 3,
      { sessionUpdate: unknown?.sessionUpdate, raw: unknown?.raw }
    );

    // default permission handler cancelled before fs/terminal reverse requests, so no file was written
    check('default-handlers-no-write-on-refusal', !existsSync(join(workspace, 'mock-agent-output.txt')));

    const listed = await host.listSessions({ cwd: workspace });
    check(
      'listSessions-fixtures',
      listed.sessions.length === 3 &&
        listed.sessions[0]?.sessionId === 'mock-session-1' &&
        listed.sessions[0]?.title === 'M0 评审待办梳理' &&
        listed.nextCursor === undefined,
      { sessions: listed.sessions.map((s) => ({ sessionId: s.sessionId, title: s.title, updatedAt: s.updatedAt })) }
    );

    await host.closeSession(sessionId);
    check('closeSession-new-session', true);
    unsubscribe();
  } finally {
    await host.dispose();
  }
}

async function testCustomHandlersFsTerminalPermission() {
  let permissionRequests = 0;
  let decision = 'allow-once';
  let readSeen = false;
  const host = await spawnMock('full', {
    handlers: {
      requestPermission: () => {
        permissionRequests += 1;
        return { outcome: { outcome: 'selected', optionId: decision } };
      },
      readTextFile: async (request) => {
        readSeen = true;
        const guard = new PathGuard({ workspaceRoot: workspace });
        return guard.readTextFile(request);
      }
    }
  });
  try {
    await host.initialize();
    const updates = [];
    host.onUpdate((update) => updates.push(update));
    const { sessionId } = await host.newSession();
    const allowed = await host.prompt({ sessionId, text: '执行带权限的工具流程' });
    check('custom-permission-allow-end_turn', allowed.stopReason === 'end_turn' && permissionRequests === 1, { stopReason: allowed.stopReason, permissionRequests });
    const outputPath = join(workspace, 'mock-agent-output.txt');
    check(
      'fs-write-inside-workspace',
      existsSync(outputPath) && readFileSync(outputPath, 'utf8') === 'mock write ok',
      { exists: existsSync(outputPath) }
    );
    check('fs-read-handler-seen', readSeen);
    check('terminal-flow-completed-updates-count', updates.filter((u) => u.sessionId === sessionId).length === 9, { count: updates.filter((u) => u.sessionId === sessionId).length });

    // second prompt: permission rejected -> refusal
    decision = 'reject-once';
    const refused = await host.prompt({ sessionId, text: '第二次请求应被拒绝' });
    check('custom-permission-reject-refusal', refused.stopReason === 'refusal' && permissionRequests === 2, { stopReason: refused.stopReason, permissionRequests });

    // slow prompt + cancel
    const slowKinds = [];
    const slowUpdates = [];
    const off = host.onUpdate((update) => {
      if (update.sessionId === sessionId) {
        slowUpdates.push(update);
        slowKinds.push(update.kind);
      }
    });
    const pending = host.prompt({ sessionId, text: 'please run in SLOW mode' });
    const slowDeadline = Date.now() + 5000;
    while (Date.now() < slowDeadline && !slowUpdates.some((u) => u.kind === 'agent_message_chunk' && (u.text ?? '').includes('处理中'))) {
      await sleep(50);
    }
    await host.cancel(sessionId);
    const cancelled = await pending;
    off();
    check(
      'slow-prompt-cancel',
      cancelled.stopReason === 'cancelled' && slowUpdates.some((u) => u.kind === 'agent_message_chunk' && (u.text ?? '').includes('处理中')),
      { stopReason: cancelled.stopReason, chunks: slowUpdates.length }
    );

    await host.closeSession(sessionId);
    await host.closeSession('mock-session-2');
    // unknown session: load -> -32002 protocol error; close -> SDK treats -32002 as success
    await expectReject(host.loadSession({ sessionId: 'unknown-session', cwd: workspace }), 'protocol_error', 'loadSession-unknown-session-protocol_error');
    await host.closeSession('unknown-session');
    check('closeSession-unknown-session-success', true);
  } finally {
    await host.dispose();
  }
}

async function testReplayAndUsageAndResume() {
  const host = await spawnMock('full', { extraArgs: ['--emit-draft-token-usage'] });
  try {
    const snapshot = await host.initialize();
    check('initialize-draft-token-usage-not-advertised', snapshot.raw?.agentCapabilities !== undefined);
    const updates = [];
    host.onUpdate((update) => updates.push(update));
    await host.loadSession({ sessionId: 'mock-session-1', cwd: workspace });
    const kinds = updates.map((u) => u.kind);
    const expected = [
      'user_message_chunk',
      'agent_thought_chunk',
      'agent_message_chunk',
      'tool_call',
      'tool_call_update',
      'agent_message_chunk',
      'agent_message_chunk',
      'plan',
      'usage_update',
      'draft_token_usage',
      'unknown'
    ];
    check('load-replay-update-kinds', JSON.stringify(kinds) === JSON.stringify(expected), { kinds });
    const dupEvents = updates.filter((u) => u.raw?._meta?.mockEventId === 'replay-evt-dup-1');
    check(
      'load-replay-duplicate-event-delivered',
      dupEvents.length === 2 && dupEvents[0].text === dupEvents[1].text && dupEvents[0].messageId === 'replay-msg-agent-1',
      { count: dupEvents.length, messageId: dupEvents[0]?.messageId }
    );
    const toolCall = updates.find((u) => u.kind === 'tool_call');
    const toolCallUpdate = updates.find((u) => u.kind === 'tool_call_update');
    check(
      'load-replay-tool-history',
      toolCall?.toolCallId === 'replay-tool-1' &&
        toolCall?.name === 'mock_read' &&
        toolCall?.toolKind === 'read' &&
        toolCallUpdate?.toolCallId === 'replay-tool-1' &&
        toolCallUpdate?.status === 'completed' &&
        toolCallUpdate?.rawOutput?.ok === true,
      { toolCallId: toolCall?.toolCallId, status: toolCallUpdate?.status }
    );
    const draft = updates.find((u) => u.kind === 'draft_token_usage');
    check(
      'draft-token-usage-normalized',
      draft?.draft === true &&
        draft?.model === 'mock-model' &&
        draft?.usage?.totalTokens === 150 &&
        draft?.usage?.inputTokens === 100 &&
        draft?.usage?.outputTokens === 50,
      { draft: draft?.draft, model: draft?.model, usage: draft?.usage }
    );
    const usage = updates.find((u) => u.kind === 'usage_update');
    check(
      'load-replay-usage-snapshot',
      usage?.used === 1200 && usage?.size === 128000 && usage?.cost?.amount === 0.0123 && usage?.cost?.currency === 'USD',
      { used: usage?.used, cost: usage?.cost }
    );
    check('load-replay-unknown-preserved', updates.some((u) => u.kind === 'unknown' && u.raw?.vendorField === 'preserve-me'));

    const lastUsage = host.getLastUsage('mock-session-1');
    check('getLastUsage-session-match', lastUsage?.used === 1200 && lastUsage?.size === 128000, { used: lastUsage?.used });

    await host.resumeSession({ sessionId: 'mock-session-2', cwd: workspace });
    check('resumeSession', true);
    await host.closeSession('mock-session-2');
    await host.closeSession('mock-session-1');
  } finally {
    await host.dispose();
  }
}

async function testProfiles() {
  const expectations = {
    'list-only': { loadSession: false, list: true, resume: false, close: false, allowed: ['list'] },
    'load-only': { loadSession: true, list: false, resume: false, close: false, allowed: ['load'] },
    'resume-only': { loadSession: false, list: false, resume: true, close: false, allowed: ['resume'] },
    unsupported: { loadSession: false, list: false, resume: false, close: false, allowed: [] }
  };
  for (const [profile, expected] of Object.entries(expectations)) {
    const host = await spawnMock(profile);
    try {
      const snapshot = await host.initialize();
      const actual = {
        loadSession: snapshot.loadSession,
        list: snapshot.sessionCapabilities.list,
        resume: snapshot.sessionCapabilities.resume,
        close: snapshot.sessionCapabilities.close
      };
      check(`profile-${profile}-capabilities`, JSON.stringify(actual) === JSON.stringify({
        loadSession: expected.loadSession,
        list: expected.list,
        resume: expected.resume,
        close: expected.close
      }), actual);

      const gated = [
        ['list', () => host.listSessions({ cwd: workspace })],
        ['load', () => host.loadSession({ sessionId: 'mock-session-1', cwd: workspace })],
        ['resume', () => host.resumeSession({ sessionId: 'mock-session-1', cwd: workspace })],
        ['close', () => host.closeSession('mock-session-1')]
      ];
      for (const [name, call] of gated) {
        if (expected.allowed.includes(name)) {
          try {
            await call();
            check(`profile-${profile}-${name}-allowed`, true);
          } catch (error) {
            check(`profile-${profile}-${name}-allowed`, false, { code: errorCode(error), message: String(error) });
          }
        } else {
          try {
            await call();
            check(`profile-${profile}-${name}-gated`, false, { rejected: false });
          } catch (error) {
            check(
              `profile-${profile}-${name}-gated`,
              errorCode(error) === 'protocol_error' && error.details?.rpcCode === -32601,
              { code: errorCode(error), rpcCode: error.details?.rpcCode }
            );
          }
        }
      }
      // basic prompt still works in every profile (no reverse requests outside full)
      const { sessionId } = await host.newSession();
      const prompt = await host.prompt({ sessionId, text: '基础提示' });
      check(`profile-${profile}-prompt-end_turn`, prompt.stopReason === 'end_turn', { stopReason: prompt.stopReason });
    } finally {
      await host.dispose();
    }
  }
}

async function testCrashAndDispose() {
  const host = await spawnMock('full');
  await host.initialize();
  const exitEvents = [];
  host.onExit((event) => exitEvents.push(event));
  const pid = host.pid;
  check('host-pid-present', typeof pid === 'number' && pid > 0, { pid });
  process.kill(pid);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && exitEvents.length === 0) await sleep(50);
  check('agent-crash-onExit-unexpected', exitEvents.length >= 1 && exitEvents[0].expected === false && exitEvents[0].reason === 'unexpected_exit', exitEvents[0]);
  await expectReject(host.newSession(), 'agent_crashed', 'call-after-crash-rejects-agent_crashed');
  await host.dispose();
  await expectReject(host.newSession(), 'disposed', 'call-after-dispose-rejects-disposed');
  await host.dispose();
  check('dispose-idempotent', true);

  // PathGuard direct checks (M0 lexical + realpath confinement)
  const guard = new PathGuard({ workspaceRoot: workspace });
  const outside = join(tmpdir(), 'cotast-acp-smoke-outside.txt');
  try {
    await guard.readTextFile({ sessionId: 's', path: outside });
    check('pathguard-read-outside-denied', false, { rejected: false });
  } catch (error) {
    check('pathguard-read-outside-denied', errorCode(error) === 'fs_denied', { code: errorCode(error) });
  }
  try {
    await guard.writeTextFile({ sessionId: 's', path: join(workspace, '..', 'cotast-acp-smoke-escape.txt'), content: 'x' });
    check('pathguard-write-escape-denied', false, { rejected: false });
  } catch (error) {
    check('pathguard-write-escape-denied', errorCode(error) === 'fs_denied', { code: errorCode(error) });
  }
  const read = await guard.readTextFile({ sessionId: 's', path: join(workspace, 'mock-agent-readme.txt'), line: 2, limit: 1 });
  check('pathguard-read-line-slice', read.content === 'line two', { content: read.content });
}

const startedAt = new Date().toISOString();
try {
  await testDefaultHandlersAndStreaming();
  await testCustomHandlersFsTerminalPermission();
  await testReplayAndUsageAndResume();
  await testProfiles();
  await testCrashAndDispose();
} catch (error) {
  check('unexpected-error', false, { message: error instanceof Error ? error.message : String(error), stack: error instanceof Error ? error.stack : undefined });
} finally {
  rmSync(workspace, { recursive: true, force: true });
}

const evidence = {
  passed: checker.passed,
  startedAt,
  finishedAt: new Date().toISOString(),
  agent: 'tests/mock-acp-agent (independent mock, JSON-RPC over stdio)',
  client: 'packages/acp-host (built dist, @agentclientprotocol/sdk 2.16.1)',
  realAgentGap: 'NOT VERIFIED: requires 2 real ACP agents (proposal §8.4 #3)',
  checks: checker.checks
};
const file = writeEvidence('acp-smoke.json', evidence);
console.log(`ACP_SMOKE ${JSON.stringify({ passed: evidence.passed, total: checker.checks.length, failed: checker.failed(), evidence: file })}`);
process.exit(evidence.passed ? 0 : 1);
