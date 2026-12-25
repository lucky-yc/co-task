#!/usr/bin/env node
// Config-driven ACP v1 agent used by session-sync tests. It is intentionally
// independent of the mock-acp-agent fixtures so each test can control replay
// payloads, delays, errors and capability advertisements.
import { appendFileSync, readFileSync } from 'node:fs';
import readline from 'node:readline';

const configPath = process.argv[2];
if (!configPath) {
  process.stderr.write('scripted-acp-agent: missing config path\n');
  process.exit(2);
}

function readConfig() {
  try {
    return JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    process.stderr.write(`scripted-acp-agent: invalid config: ${error.message}\n`);
    process.exit(2);
  }
}

let config = readConfig();

function log(entry) {
  if (typeof config.logFile !== 'string' || config.logFile.length === 0) return;
  try {
    appendFileSync(
      config.logFile,
      `${JSON.stringify({ ...entry, pid: process.pid, ts: Date.now() })}\n`,
      'utf8'
    );
  } catch {
    // Logging is best effort.
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  send({ jsonrpc: '2.0', id, error });
}

function sendUpdate(sessionId, update) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
}

function defaultCapabilities() {
  return {
    loadSession: true,
    sessionCapabilities: { list: {}, resume: {}, close: {} }
  };
}

function resolveError(key, sessionId) {
  const keyed = config[`${key}s`];
  if (keyed && typeof keyed === 'object' && !Array.isArray(keyed)) {
    const scoped = keyed[sessionId];
    if (scoped) return scoped;
  }
  return config[key] ?? null;
}

function resolveDelay(sessionId) {
  const keyed = config.loadDelays;
  if (keyed && typeof keyed === 'object' && typeof keyed[sessionId] === 'number') {
    return keyed[sessionId];
  }
  return typeof config.loadDelayMs === 'number' ? config.loadDelayMs : 0;
}

function resolveUpdates(sessionId) {
  const keyed = config.loadUpdatesBySession;
  if (keyed && typeof keyed === 'object' && Array.isArray(keyed[sessionId])) {
    return keyed[sessionId];
  }
  return Array.isArray(config.loadUpdates) ? config.loadUpdates : [];
}

async function handleRequest(requestId, method, params) {
  switch (method) {
    case 'initialize': {
      const error = config.initializeError;
      if (error) {
        sendError(error.id, error.code ?? -32603, error.message ?? 'initialize failed', error.data);
        return;
      }
      sendResult(requestId, {
        protocolVersion: 1,
        agentCapabilities: config.capabilities ?? defaultCapabilities(),
        agentInfo: { name: 'scripted-acp-agent', title: 'Scripted ACP Agent', version: '0.0.0' }
      });
      return;
    }
    case 'session/list': {
      if (config.listError) {
        sendError(requestId, config.listError.code ?? -32603, config.listError.message ?? 'list failed');
        return;
      }
      if (typeof config.listDelayMs === 'number' && config.listDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, config.listDelayMs));
      }
      sendResult(requestId, { sessions: Array.isArray(config.sessions) ? config.sessions : [] });
      return;
    }
    case 'session/load': {
      const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : '';
      const error = resolveError('loadError', sessionId);
      if (error) {
        sendError(requestId, error.code ?? -32603, error.message ?? 'load failed', error.data);
        return;
      }
      const updates = resolveUpdates(sessionId);
      for (const update of updates) {
        sendUpdate(sessionId, update);
      }
      log({ type: 'updates-sent', sessionId, count: updates.length });
      const delayMs = resolveDelay(sessionId);
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      sendResult(requestId, {});
      return;
    }
    case 'session/resume': {
      sendResult(requestId, {});
      return;
    }
    case 'session/close': {
      if (config.closeError) {
        sendError(requestId, config.closeError.code ?? -32603, config.closeError.message ?? 'close failed');
        return;
      }
      sendResult(requestId, {});
      return;
    }
    default: {
      sendError(requestId, -32601, `Method not found: ${method}`);
    }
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
  if (!message || typeof message !== 'object') return;
  const { id, method, params } = message;
  if (typeof method !== 'string') return;
  log({ type: 'request', method, params, id: id ?? null });
  if (id === undefined || id === null) return;
  handleRequest(id, method, params ?? {}).catch((error) => {
    sendError(id, -32603, error instanceof Error ? error.message : String(error));
  });
});
rl.on('close', () => {
  process.exit(0);
});
log({ type: 'started', argv: process.argv.slice(2) });
