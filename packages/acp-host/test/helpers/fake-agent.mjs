// Independent fake ACP v1 Agent used only by @cotast/acp-host tests.
// Plain Node.js, NDJSON JSON-RPC over stdio, no dependency on the ACP SDK.
import path from 'node:path';
import readline from 'node:readline';

const workspaceRoot = process.cwd();

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const sessionCounter = { value: 0 };
let nextClientRequestId = 0;
const pendingClientRequests = new Map();
const cancelWaiters = new Map();
const cancelledSessions = new Set();

function sendNotification(method, params) {
  send({ jsonrpc: '2.0', method, params });
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  send({ jsonrpc: '2.0', id, error });
}

function sendSessionUpdate(sessionId, update) {
  sendNotification('session/update', { sessionId, update });
}

function clientRequest(method, params) {
  const id = `agent-req-${++nextClientRequestId}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingClientRequests.delete(id);
      reject(new Error(`fake agent: client request ${method} timed out`));
    }, 10000);
    timer.unref();
    pendingClientRequests.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      }
    });
    send({ jsonrpc: '2.0', id, method, params });
  });
}

function makeRpcError(errorResponse) {
  const error = new Error(errorResponse.message || 'client error');
  error.rpc = errorResponse;
  return error;
}

function waitForCancel(sessionId) {
  if (cancelledSessions.has(sessionId)) {
    cancelledSessions.delete(sessionId);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const list = cancelWaiters.get(sessionId) || [];
    list.push(resolve);
    cancelWaiters.set(sessionId, list);
  });
}

function handleCancel(sessionId) {
  const list = cancelWaiters.get(sessionId);
  if (list && list.length > 0) {
    cancelWaiters.delete(sessionId);
    for (const resolve of list) resolve();
  } else {
    cancelledSessions.add(sessionId);
  }
}

function textPromptBlocks(prompt) {
  if (!Array.isArray(prompt)) return [];
  return prompt.filter((block) => block && block.type === 'text' && typeof block.text === 'string');
}

const permissionOptions = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'reject_once', name: 'Reject once', kind: 'reject_once' }
];

function permissionOutcomeFor(response) {
  if (!response || typeof response !== 'object') return { kind: 'missing' };
  const outcome = response.outcome;
  if (!outcome || typeof outcome !== 'object') return { kind: 'missing' };
  if (outcome.outcome === 'cancelled') return { kind: 'cancelled' };
  if (outcome.outcome === 'selected') return { kind: 'selected', optionId: outcome.optionId };
  return { kind: 'unknown', outcome };
}

async function requestPermissionFor(sessionId, toolCall) {
  const response = await clientRequest('session/request_permission', {
    sessionId,
    toolCall,
    options: permissionOptions
  });
  return permissionOutcomeFor(response);
}

async function handlePermissionAllow(sessionId) {
  const permission = await requestPermissionFor(sessionId, {
    toolCallId: 'tc-1',
    title: 'Apply approved changes',
    kind: 'edit',
    status: 'pending'
  });
  if (permission.kind !== 'selected' || permission.optionId !== 'allow_once') {
    return { stopReason: permission.kind === 'selected' ? 'refusal' : 'cancelled' };
  }

  const writeResponse = await clientRequest('fs/write_text_file', {
    sessionId,
    path: 'nested/out.txt',
    content: 'line-one\nline-two\nline-three'
  });
  const readResponse = await clientRequest('fs/read_text_file', {
    sessionId,
    path: 'nested/out.txt',
    line: 2,
    limit: 1
  });

  const terminal = await clientRequest('terminal/create', {
    sessionId,
    command: process.execPath,
    args: ['-e', 'console.log("term-ok")'],
    outputByteLimit: 4096
  });
  const terminalId = terminal.terminalId;
  const exit = await clientRequest('terminal/wait_for_exit', { sessionId, terminalId });
  const output = await clientRequest('terminal/output', { sessionId, terminalId });
  const release = await clientRequest('terminal/release', { sessionId, terminalId });

  const summary = {
    permission: permission.optionId,
    writeOk: writeResponse !== null && typeof writeResponse === 'object',
    readContent: readResponse.content,
    terminalExitCode: exit.exitCode,
    terminalOutput: output.output.trim(),
    terminalExitStatus: output.exitStatus ? output.exitStatus.exitCode : null,
    released: release !== null && typeof release === 'object'
  };
  sendSessionUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: JSON.stringify(summary) }
  });
  return { stopReason: 'end_turn' };
}

async function handlePermissionDecision(sessionId) {
  const permission = await requestPermissionFor(sessionId, {
    toolCallId: 'tc-decision',
    title: 'Decision test',
    kind: 'edit',
    status: 'pending'
  });
  let stopReason = 'cancelled';
  if (permission.kind === 'selected') {
    stopReason = permission.optionId === 'allow_once' ? 'end_turn' : 'refusal';
  }
  sendSessionUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: {
      type: 'text',
      text: JSON.stringify({ outcomeKind: permission.kind, optionId: permission.optionId ?? null })
    }
  });
  return { stopReason };
}

async function handleFsEscape(sessionId) {
  let readErrorCode = null;
  let readErrorDataCode = null;
  let readUnexpectedSuccess = false;
  try {
    const response = await clientRequest('fs/read_text_file', {
      sessionId,
      path: '../outside.txt'
    });
    if (response && typeof response === 'object' && typeof response.content === 'string') {
      readUnexpectedSuccess = true;
    }
  } catch (error) {
    readErrorCode = error.rpc ? error.rpc.code : null;
    readErrorDataCode = error.rpc && error.rpc.data ? error.rpc.data.code ?? null : null;
  }

  let writeErrorCode = null;
  let writeErrorDataCode = null;
  let writeUnexpectedSuccess = false;
  try {
    const response = await clientRequest('fs/write_text_file', {
      sessionId,
      path: '../evil.txt',
      content: 'escaped'
    });
    if (response !== null && typeof response === 'object') writeUnexpectedSuccess = true;
  } catch (error) {
    writeErrorCode = error.rpc ? error.rpc.code : null;
    writeErrorDataCode = error.rpc && error.rpc.data ? error.rpc.data.code ?? null : null;
  }

  // Also verify the host rejects an absolute path outside the workspace.
  const absoluteOutside = path.join(path.dirname(workspaceRoot), 'abs-outside.txt');
  let absoluteErrorDataCode = null;
  try {
    await clientRequest('fs/read_text_file', { sessionId, path: absoluteOutside });
  } catch (error) {
    absoluteErrorDataCode =
      error.rpc && error.rpc.data ? error.rpc.data.code ?? null : null;
  }

  const summary = {
    readErrorCode,
    readErrorDataCode,
    readUnexpectedSuccess,
    writeErrorCode,
    writeErrorDataCode,
    writeUnexpectedSuccess,
    absoluteErrorDataCode
  };
  sendSessionUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: JSON.stringify(summary) }
  });
  return { stopReason: 'end_turn' };
}

async function handleTerminalScenario(sessionId, payload) {
  const pidFile = payload || path.join(workspaceRoot, 'terminal-child.pid');
  const script =
    'const fs = require("node:fs");' +
    'fs.writeFileSync(process.argv[1], String(process.pid));' +
    'console.log("started");' +
    'setInterval(() => {}, 1000);';

  const created = await clientRequest('terminal/create', {
    sessionId,
    command: process.execPath,
    args: ['-e', script, pidFile],
    outputByteLimit: 8192
  });
  const terminalId = created.terminalId;

  let output = { output: '', truncated: false };
  for (let attempt = 0; attempt < 100; attempt += 1) {
    output = await clientRequest('terminal/output', { sessionId, terminalId });
    if (typeof output.output === 'string' && output.output.includes('started')) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  const killResponse = await clientRequest('terminal/kill', { sessionId, terminalId });
  const exit = await clientRequest('terminal/wait_for_exit', { sessionId, terminalId });
  const afterKillOutput = await clientRequest('terminal/output', { sessionId, terminalId });
  const releaseResponse = await clientRequest('terminal/release', { sessionId, terminalId });

  let cwdEscapeErrorDataCode = null;
  try {
    await clientRequest('terminal/create', {
      sessionId,
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: '..'
    });
  } catch (error) {
    cwdEscapeErrorDataCode =
      error.rpc && error.rpc.data ? error.rpc.data.code ?? null : null;
  }

  const summary = {
    started: typeof output.output === 'string' && output.output.includes('started'),
    killOk: killResponse !== null && typeof killResponse === 'object',
    exitCode: exit.exitCode ?? null,
    exitSignal: exit.signal ?? null,
    hasExitStatusAfterKill: Boolean(afterKillOutput.exitStatus),
    releaseOk: releaseResponse !== null && typeof releaseResponse === 'object',
    cwdEscapeErrorDataCode
  };
  sendSessionUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: JSON.stringify(summary) }
  });
  return { stopReason: 'end_turn' };
}

async function handlePrompt(sessionId, prompt) {
  const textBlocks = textPromptBlocks(prompt);
  const text = textBlocks.length > 0 ? textBlocks[0].text : '';
  const separator = text.indexOf(':');
  const scenario = separator === -1 ? text : text.slice(0, separator);
  const payload = separator === -1 ? '' : text.slice(separator + 1);

  switch (scenario) {
    case 'stream': {
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: 'hello from user' }
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'chunk-1' },
        messageId: 'm1'
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'thinking' }
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-1',
        title: 'Read file',
        kind: 'read',
        status: 'pending',
        content: [{ type: 'content', content: { type: 'text', text: 'tool content' } }],
        rawInput: { path: 'a.txt' }
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-1',
        status: 'completed',
        rawOutput: { ok: true }
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'plan',
        entries: [
          { content: 'Step 1', priority: 'high', status: 'completed' },
          { content: 'Step 2', priority: 'medium', status: 'in_progress' }
        ]
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: '/help', description: 'Show help' }]
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'current_mode_update',
        currentModeId: 'code'
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'usage_update',
        used: 100,
        size: 1000,
        cost: { amount: 0.01, currency: 'USD' }
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'token_usage',
        usage: { totalTokens: 120, inputTokens: 80, outputTokens: 40 },
        model: 'fake-model'
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'brand_new_update',
        payload: { value: 42 }
      });
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'usage_update',
        used: 250,
        size: 1000
      });
      return { stopReason: 'end_turn' };
    }

    case 'permission-allow':
      return await handlePermissionAllow(sessionId);

    case 'permission-decision':
      return await handlePermissionDecision(sessionId);

    case 'fs-escape':
      return await handleFsEscape(sessionId);

    case 'terminal':
      return await handleTerminalScenario(sessionId, payload);

    case 'cancel': {
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'working' }
      });
      await waitForCancel(sessionId);
      return { stopReason: 'cancelled' };
    }

    case 'crash': {
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'about-to-crash' }
      });
      setTimeout(() => process.exit(7), 20);
      return await new Promise(() => {
        // Never resolves; process.exit(7) ends the agent mid-request.
      });
    }

    default: {
      sendSessionUpdate(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `echo:${text}` }
      });
      return { stopReason: 'end_turn' };
    }
  }
}

async function handleClientResponse(message) {
  const pending = pendingClientRequests.get(message.id);
  if (!pending) return;
  pendingClientRequests.delete(message.id);
  if (message.error) {
    pending.reject(makeRpcError(message.error));
  } else {
    pending.resolve(message.result);
  }
}

async function handleRequest(message) {
  const { id, method, params } = message;
  try {
    switch (method) {
      case 'initialize': {
        sendResult(id, {
          protocolVersion: 1,
          agentInfo: { name: 'fake-acp-agent', title: 'Fake ACP Agent', version: '0.1.0' },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: false, audio: false, embeddedContext: true },
            mcpCapabilities: { http: true, sse: false },
            sessionCapabilities: { list: {}, resume: {}, close: {} }
          },
          authMethods: [
            { id: 'agent-login', name: 'Agent login' },
            { id: 'terminal-login', name: 'Terminal login', type: 'terminal', args: ['--login'] }
          ],
          _meta: {
            received: {
              protocolVersion: params ? params.protocolVersion : null,
              clientInfo: params ? params.clientInfo : null,
              clientCapabilities: params ? params.clientCapabilities : null
            }
          }
        });
        return;
      }

      case 'session/new': {
        sessionCounter.value += 1;
        const sessionId = `fake-session-${sessionCounter.value}`;
        sendResult(id, { sessionId });
        return;
      }

      case 'session/list': {
        const cwd = params && typeof params.cwd === 'string' ? params.cwd : workspaceRoot;
        const cursor = params ? params.cursor : undefined;
        if (cursor === 'cursor-2') {
          sendResult(id, {
            sessions: [
              {
                sessionId: 'listed-3',
                cwd,
                title: 'Third session',
                updatedAt: '2026-01-03T00:00:00.000Z'
              }
            ]
          });
          return;
        }
        sendResult(id, {
          sessions: [
            {
              sessionId: 'listed-1',
              cwd,
              title: 'First session',
              updatedAt: '2026-01-01T00:00:00.000Z'
            },
            {
              sessionId: 'listed-2',
              cwd,
              title: null,
              updatedAt: null,
              additionalDirectories: [path.join(cwd, 'extra')]
            }
          ],
          nextCursor: 'cursor-2'
        });
        return;
      }

      case 'session/load': {
        const sessionId = params.sessionId;
        sendSessionUpdate(sessionId, {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: 'old user message' }
        });
        sendSessionUpdate(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'old agent message' },
          messageId: 'replay-1'
        });
        sendResult(id, {});
        return;
      }

      case 'session/resume': {
        sendResult(id, {});
        return;
      }

      case 'session/close': {
        const sessionId = params ? params.sessionId : '';
        if (typeof sessionId === 'string' && sessionId.startsWith('missing')) {
          sendError(id, -32002, `Session not found: ${sessionId}`);
          return;
        }
        sendResult(id, {});
        return;
      }

      case 'session/prompt': {
        const sessionId = params.sessionId;
        const prompt = params.prompt;
        handlePrompt(sessionId, prompt).then(
          (result) => sendResult(id, result),
          (error) => {
            process.stderr.write(`fake agent prompt error: ${error && error.stack ? error.stack : error}\n`);
            sendError(id, -32603, `fake agent prompt error: ${error && error.message ? error.message : String(error)}`);
          }
        );
        return;
      }

      default:
        sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (error) {
    process.stderr.write(`fake agent request error: ${error && error.stack ? error.stack : error}\n`);
    sendError(id, -32603, `fake agent error: ${error && error.message ? error.message : String(error)}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (message.id !== undefined && message.method === undefined) {
    void handleClientResponse(message);
    return;
  }
  if (message.method === 'session/cancel') {
    const sessionId = message.params ? message.params.sessionId : '';
    handleCancel(sessionId);
    return;
  }
  if (message.method) {
    void handleRequest(message);
  }
});
rl.on('close', () => {
  // Host closed stdin: exit cleanly.
  process.exit(0);
});
