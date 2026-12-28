import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Absolute path to the mock agent CLI entry point. */
export const CLI_PATH = path.resolve(here, '../src/index.js');

/** Deterministic workspace path handed to the mock as cwd (never touched on disk). */
export const TEST_CWD = path.join(os.tmpdir(), 'cotask-mock-acp-workspace');

/**
 * Default handler for reverse client requests issued by the mock agent.
 * Override individual methods with `createDefaultClientHandlers({ 'fs/read_text_file': ... })`.
 */
export function createDefaultClientHandlers(overrides = {}) {
  return async (method, params) => {
    if (Object.prototype.hasOwnProperty.call(overrides, method)) {
      return overrides[method](params);
    }
    switch (method) {
      case 'session/request_permission':
        return { outcome: { outcome: 'selected', optionId: 'allow-once' } };
      case 'elicitation/create':
        return { action: 'decline' };
      case 'fs/read_text_file':
        return { content: 'mock agent readme content' };
      case 'fs/write_text_file':
        return {};
      case 'terminal/create':
        return { terminalId: 'term-mock-1' };
      case 'terminal/wait_for_exit':
        return { exitCode: 0, signal: null };
      case 'terminal/output':
        return {
          output: 'mock-terminal-ok\n',
          truncated: false,
          exitStatus: { exitCode: 0, signal: null }
        };
      case 'terminal/release':
        return {};
      default: {
        const error = new Error(`mock test client has no handler for ${method}`);
        error.code = -32601;
        throw error;
      }
    }
  };
}

/**
 * Spawns the mock agent CLI and speaks raw newline-delimited JSON-RPC over its
 * stdin/stdout. Every stdout line must parse as JSON; anything else is
 * recorded in `stdoutNoise` so tests can assert stdout purity.
 */
export class AgentProcess extends EventEmitter {
  constructor({ profile, args = [], env = {}, clientHandler } = {}) {
    super();

    const spawnArgs = [CLI_PATH];
    if (profile !== undefined) {
      spawnArgs.push('--profile', profile);
    }
    spawnArgs.push(...args);

    const childEnv = { ...process.env };
    delete childEnv.MOCK_ACP_PROFILE;
    delete childEnv.MOCK_ACP_DRAFT_TOKEN_USAGE;
    delete childEnv.MOCK_ACP_DEFAULT_CWD;
    delete childEnv.MOCK_ACP_REPLAY_EXTRA_MESSAGES;
    delete childEnv.MOCK_ACP_SESSION_CONFIG_OPTIONS;
    delete childEnv.MOCK_ACP_CONFIG_LOG;
    delete childEnv.MOCK_ACP_CONFIG_REJECT_IDS;
    delete childEnv.MOCK_ACP_CONFIG_NULL_CATEGORY;
    delete childEnv.MOCK_ACP_CONFIG_MODEL_CHOICES;
    delete childEnv.MOCK_ACP_LOAD_DELAY_MS;
    delete childEnv.MOCK_ACP_AUTH;
    delete childEnv.MOCK_ACP_AUTH_INITIAL;
    delete childEnv.MOCK_ACP_AUTH_STATE_FILE;
    delete childEnv.MOCK_ACP_AUTH_MODE;
    delete childEnv.MOCK_ACP_AUTH_URL;
    childEnv.MOCK_ACP_DEFAULT_CWD = TEST_CWD;
    Object.assign(childEnv, env);

    /** @type {Array<object>} */
    this.messages = [];
    /** @type {Array<string>} */
    this.stdoutNoise = [];
    /** @type {Array<{id: number|string, method: string, params: any}>} */
    this.clientRequests = [];
    this.stderrChunks = [];
    this.exitInfo = null;
    this.buffer = '';
    this.nextId = 0;
    this.pending = new Map();
    this.clientHandler = clientHandler ?? createDefaultClientHandlers();
    this.stopped = false;

    this.child = spawn(process.execPath, spawnArgs, {
      cwd: os.tmpdir(),
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => this.handleStdout(chunk));
    this.child.stderr.setEncoding('utf8');
    this.child.stderr.on('data', (chunk) => this.stderrChunks.push(chunk));
    this.child.on('error', (error) => {
      this.recordNoise(`spawn error: ${error.message}`);
      this.failPending(new Error(`agent spawn error: ${error.message}`));
    });
    this.child.on('exit', (code, signal) => {
      this.exitInfo = { code, signal };
      if (this.buffer.trim().length > 0) {
        this.stdoutNoise.push(`unterminated stdout: ${this.buffer}`);
        this.buffer = '';
      }
      this.failPending(new Error(`agent exited before responding (code=${code}, signal=${signal})`));
      this.emit('exit', this.exitInfo);
    });
  }

  recordNoise(line) {
    this.stdoutNoise.push(line);
  }

  handleStdout(chunk) {
    this.buffer += chunk;
    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      this.handleStdoutLine(line);
      newlineIndex = this.buffer.indexOf('\n');
    }
  }

  handleStdoutLine(rawLine) {
    const line = rawLine.replace(/\r$/, '');
    if (line.trim().length === 0) {
      this.recordNoise('empty stdout line');
      return;
    }
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.recordNoise(line);
      return;
    }
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      this.recordNoise(line);
      return;
    }
    this.messages.push(message);
    this.emit('message', message);

    if (typeof message.method === 'string' && Object.prototype.hasOwnProperty.call(message, 'id')) {
      this.handleClientRequest(message);
      return;
    }
    if (typeof message.method !== 'string' && Object.prototype.hasOwnProperty.call(message, 'id')) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);
      if ('error' in message) {
        const error = new Error(message.error?.message ?? 'JSON-RPC error');
        error.code = message.error?.code;
        error.data = message.error?.data;
        error.rpcError = message.error;
        pending.reject(error);
      } else {
        pending.resolve(message.result);
      }
    }
  }

  handleClientRequest(message) {
    const record = { id: message.id, method: message.method, params: message.params };
    this.clientRequests.push(record);
    this.emit('clientRequest', record);
    Promise.resolve()
      .then(() => this.clientHandler(message.method, message.params))
      .then(
        (result) => {
          this.sendRaw({ jsonrpc: '2.0', id: message.id, result: result ?? {} });
        },
        (error) => {
          const code = typeof error?.code === 'number' ? error.code : -32603;
          this.sendRaw({
            jsonrpc: '2.0',
            id: message.id,
            error: {
              code,
              message: error?.message ?? 'client handler error',
              ...(error?.data === undefined ? {} : { data: error.data })
            }
          });
        }
      );
  }

  failPending(error) {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
  }

  sendRawLine(line) {
    this.child.stdin.write(`${line}\n`);
  }

  sendRaw(message) {
    this.sendRawLine(JSON.stringify(message));
  }

  request(method, params, { timeoutMs = 5000 } = {}) {
    this.nextId += 1;
    const id = this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(
            new Error(
              `timeout waiting for response to ${method} (id=${id}); stderr:\n${this.stderrText()}`
            )
          );
        }
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      this.sendRaw({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method, params) {
    this.sendRaw({ jsonrpc: '2.0', method, params });
  }

  initialize({ clientCapabilities = {}, protocolVersion = 1, clientInfo } = {}) {
    return this.request('initialize', {
      protocolVersion,
      clientCapabilities,
      clientInfo: clientInfo ?? { name: 'cotask-mock-test-client', version: '0.0.0' }
    });
  }

  /** Waits until a message matching `predicate` exists at/after `fromIndex`. */
  waitForMessage(predicate, { fromIndex = 0, timeoutMs = 5000, label = 'message' } = {}) {
    const existing = this.messages.slice(fromIndex).find(predicate);
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off('message', onMessage);
        this.off('exit', onExit);
        reject(
          new Error(
            `timeout waiting for ${label}; messages so far: ${this.messages.length}; stderr:\n${this.stderrText()}`
          )
        );
      }, timeoutMs);
      timer.unref?.();
      const onMessage = (message) => {
        if (predicate(message)) {
          clearTimeout(timer);
          this.off('message', onMessage);
          this.off('exit', onExit);
          resolve(message);
        }
      };
      const onExit = (info) => {
        clearTimeout(timer);
        this.off('message', onMessage);
        reject(
          new Error(
            `agent exited while waiting for ${label} (code=${info.code}, signal=${info.signal}); stderr:\n${this.stderrText()}`
          )
        );
      };
      this.on('message', onMessage);
      this.once('exit', onExit);
    });
  }

  sessionUpdates(sessionId) {
    return this.messages
      .filter(
        (message) =>
          message.method === 'session/update' &&
          message.params &&
          (sessionId === undefined || message.params.sessionId === sessionId)
      )
      .map((message) => message.params.update);
  }

  notifications(method) {
    return this.messages.filter(
      (message) => typeof message.method === 'string' && !Object.prototype.hasOwnProperty.call(message, 'id') && (method === undefined || message.method === method)
    );
  }

  stderrText() {
    return this.stderrChunks.join('');
  }

  waitForExit({ timeoutMs = 4000 } = {}) {
    if (this.exitInfo) {
      return Promise.resolve(this.exitInfo);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.child.kill();
        reject(new Error(`timeout waiting for agent exit; stderr:\n${this.stderrText()}`));
      }, timeoutMs);
      timer.unref?.();
      this.once('exit', (info) => {
        clearTimeout(timer);
        resolve(info);
      });
    });
  }

  endInput() {
    if (!this.child.stdin.destroyed) {
      this.child.stdin.end();
    }
  }

  async close() {
    if (this.stopped) {
      return;
    }
    this.stopped = true;
    if (!this.exitInfo) {
      this.endInput();
      try {
        await this.waitForExit({ timeoutMs: 3000 });
      } catch {
        this.child.kill('SIGKILL');
      }
    }
  }
}

/** Convenience: spawn, initialize, return both. */
export async function startInitialized(options = {}) {
  const { clientCapabilities = {}, ...spawnOptions } = options;
  const agent = new AgentProcess(spawnOptions);
  const init = await agent.initialize({ clientCapabilities });
  return { agent, init };
}
