import { spawn } from 'node:child_process';

export const MCP_PROTOCOL_VERSION = '2025-11-25';

export function startMcpBridge({ cliPath, cwd, env = {}, onMalformedLine = () => undefined }) {
  const child = spawn(process.execPath, [cliPath], {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  let stderr = '';
  let buffer = '';
  const pending = new Map();
  const notifications = [];
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        onMalformedLine(line);
        continue;
      }
      if (message.id !== undefined && pending.has(message.id)) {
        const entry = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(entry.timer);
        entry.resolve(message);
      } else {
        notifications.push(message);
      }
    }
  });
  let exitInfo = null;
  const exitPromise = new Promise((resolve) => {
    child.on('exit', (code, signal) => {
      exitInfo = { code, signal };
      resolve(exitInfo);
    });
  });
  let nextId = 1;
  function send(method, params, timeoutMs = 15000) {
    const id = nextId++;
    const frame = { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP request ${method} timed out; stderr=${stderr.slice(-500)}`));
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      child.stdin.write(`${JSON.stringify(frame)}\n`);
    });
  }
  function notify(method, params) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })}\n`);
  }
  return {
    child,
    send,
    notify,
    notifications,
    get stderr() {
      return stderr;
    },
    get exitInfo() {
      return exitInfo;
    },
    exitPromise,
    async close() {
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      await Promise.race([exitPromise, new Promise((resolve) => setTimeout(resolve, 3000))]);
      if (!exitInfo) child.kill();
    }
  };
}

export async function initializeMcpBridge(client, clientInfo = { name: 'cotast-mock-acp-agent', version: '0.0.0' }) {
  const response = await client.send('initialize', {
    protocolVersion: MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo
  });
  client.notify('notifications/initialized');
  return response;
}

export function parseToolResult(response) {
  const result = response?.result;
  if (!result || !Array.isArray(result.content)) {
    return { parsed: null, isError: result?.isError === true, raw: result };
  }
  let parsed;
  try {
    parsed = JSON.parse(result.content[0]?.text ?? 'null');
  } catch {
    parsed = null;
  }
  return { parsed, isError: result.isError === true, raw: result };
}

export async function runMockAgentToolCall({ cliPath, cwd, env, tool, args, clientInfo }) {
  const client = startMcpBridge({ cliPath, cwd, env });
  try {
    const initialize = await initializeMcpBridge(client, clientInfo);
    const response = await client.send('tools/call', { name: tool, arguments: args });
    return { initialize, response, ...parseToolResult(response), stderr: client.stderr };
  } finally {
    await client.close();
  }
}
