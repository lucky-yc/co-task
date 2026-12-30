import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { capabilitiesFor, isMethodAllowed } from './profiles.js';
import {
  AGENT_INFO,
  FIXTURE_SESSIONS,
  FIRST_NEW_SESSION_NUMBER,
  SLOW_DELAY_MS,
  SLOW_THOUGHT_LEAD_MS,
  SLOW_CANCELLED_TEXT,
  buildPromptStreamUpdates,
  buildTaskAnalysisStreamUpdates,
  TASK_ANALYSIS_PREFIX,
  buildReplayUpdates
} from './fixtures.js';
import { runMockAgentToolCall } from './mcp-client.js';

/** Timestamp used for newly created sessions (deterministic, never "now"). */
const NEW_SESSION_UPDATED_AT = '2026-12-25T00:00:00.000Z';

function summarizePromptAttachments(blocks) {
  const parts = [];
  for (const block of blocks) {
    if (!block || block.type === 'text') {
      continue;
    }
    switch (block.type) {
      case 'image':
        parts.push(`image:${block.mimeType ?? 'unknown'}`);
        break;
      case 'audio':
        parts.push(`audio:${block.mimeType ?? 'unknown'}`);
        break;
      case 'resource': {
        const resource = block.resource ?? {};
        const kind = typeof resource.text === 'string' ? 'text' : 'blob';
        parts.push(`resource:${resource.mimeType ?? 'unknown'}:${kind}`);
        break;
      }
      case 'resource_link':
        parts.push(`resource_link:${block.name ?? 'unknown'}:${block.mimeType ?? 'unknown'}`);
        break;
      default:
        parts.push(String(block.type ?? 'unknown'));
        break;
    }
  }
  return parts.join('、');
}

/** JSON-RPC error codes mirroring @agentclientprotocol/sdk conventions. */
const ERROR_PARSE = -32700;
const ERROR_INVALID_REQUEST = -32600;
const ERROR_METHOD_NOT_FOUND = -32601;
const ERROR_INVALID_PARAMS = -32602;
const ERROR_INTERNAL = -32603;
const ERROR_SESSION_NOT_FOUND = -32002;
const ERROR_UNSUPPORTED_PROTOCOL_VERSION = -32022;

const CURRENT_REQUEST_HEADER = '【当前请求】\n';

function currentRequestText(text) {
  const index = text.lastIndexOf(CURRENT_REQUEST_HEADER);
  return index >= 0 ? text.slice(index + CURRENT_REQUEST_HEADER.length) : text;
}

class RpcError extends Error {
  constructor(code, message, data) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}

/** Thrown internally when a client request is aborted by cancel/close/EOF. */
class TurnCancelledError extends Error {
  constructor() {
    super('turn cancelled');
    this.name = 'TurnCancelledError';
  }
}

function methodNotFound(method, extra) {
  return new RpcError(ERROR_METHOD_NOT_FOUND, `"Method not found": ${method}`, {
    method,
    ...extra
  });
}

function invalidParams(message, data) {
  return new RpcError(
    ERROR_INVALID_PARAMS,
    `Invalid params: ${message}`,
    data === undefined ? undefined : data
  );
}

function sessionNotFound(sessionId) {
  return new RpcError(ERROR_SESSION_NOT_FOUND, 'Resource not found', { sessionId });
}

function describeRpcError(error) {
  if (error && typeof error === 'object') {
    const code = typeof error.code === 'number' ? error.code : '?';
    const message = typeof error.message === 'string' ? error.message : JSON.stringify(error);
    return `${code} ${message}`;
  }
  return String(error);
}

const MOCK_MODELS = Object.freeze([
  { modelId: 'auto', name: 'Auto', description: 'Auto select' },
  { modelId: 'qmodel_latest', name: 'Qwen4-Max', description: 'Reasoning' },
  { modelId: 'dfmodel', name: 'DeepSeek-Flash', description: 'Fast reasoning' },
  { modelId: 'mmodel_latest', name: 'MiniMax-M4', description: 'General' }
]);
const MOCK_DEFAULT_MODEL = 'dfmodel';

const MOCK_AGENT_COMMANDS = Object.freeze([
  { name: 'goal', description: '为当前会话设定要达成的目标', input: { hint: '目标描述' } },
  { name: 'review', description: '审查当前工作区的改动' },
  { name: 'quest', description: '拆解复杂任务并分步推进' },
  { name: 'skill-creator', description: '创建或改进可复用的技能' }
]);

function buildModelConfigOptions(currentModel) {
  return [
    {
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: currentModel,
      options: MOCK_MODELS.map((model) => ({ value: model.modelId, ...model }))
    }
  ];
}

function sessionConfigOptionsMode() {
  const raw = process.env.MOCK_ACP_SESSION_CONFIG_OPTIONS;
  if (raw === '1') return 'qoder';
  if (raw === '0') return 'none';
  return 'default';
}

function sessionConfigOptionsEnabled() {
  return sessionConfigOptionsMode() === 'qoder';
}

function defaultSessionConfigValues() {
  return { model: 'auto', thought_level: 'high' };
}

function rejectedConfigIds() {
  const raw = process.env.MOCK_ACP_CONFIG_REJECT_IDS ?? '';
  return new Set(
    raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  );
}

function modelChoicesFilter() {
  const raw = process.env.MOCK_ACP_CONFIG_MODEL_CHOICES;
  if (raw === undefined || raw === '') return null;
  return new Set(
    raw
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  );
}

function buildSessionConfigOptions(values) {
  const categoriesNull = process.env.MOCK_ACP_CONFIG_NULL_CATEGORY === '1';
  const choices = modelChoicesFilter();
  // Mirrors the model select returned by Qoder CN CLI 1.2.6 ACP session/new.
  const modelOptions = [
    {
      value: 'auto',
      name: 'Auto (default)',
      description: 'Reasoning · Vision · 0.30x Credit'
    },
    {
      value: 'qmodel_latest',
      name: 'Qwen4-Max',
      description: 'Reasoning · Vision · New · 0.40x Credit'
    },
    {
      value: 'qmodel_38max',
      name: 'Qwen3.8-Max',
      description: 'Reasoning · Vision · New · 0.50x Credit'
    },
    {
      value: 'qfmodel',
      name: 'Qwen3.8-Flash',
      description: 'Reasoning · Vision · New · 0.10x Credit'
    },
    {
      value: 'jmodel',
      name: 'Step-5',
      description: 'Reasoning · Vision · New · 0.18x Credit'
    },
    {
      value: 'gmodel_latest',
      name: 'GLM-5.4',
      description: 'Reasoning · Vision · New · 0.80x Credit'
    },
    {
      value: 'gmodel',
      name: 'GLM-5.3',
      description: 'Reasoning · Vision · New · 0.80x Credit'
    },
    {
      value: 'gfmodel',
      name: 'GLM-5.3-Flash',
      description: 'Reasoning · Vision · New · 0.10x Credit'
    },
    {
      value: 'kmodel_latest',
      name: 'Kimi-K3.1-Pro',
      description: 'Reasoning · Vision · New · 1.00x Credit'
    },
    {
      value: 'kmodel',
      name: 'Kimi-K3.2-Flash',
      description: 'Reasoning · Vision · New · 0.10x Credit'
    },
    {
      value: 'dmodel',
      name: 'DeepSeek-V4-Pro',
      description: 'Reasoning · Vision · New · 0.50x Credit'
    },
    {
      value: 'dfmodel',
      name: 'DeepSeek-Flash',
      description: 'Reasoning · Vision · New · 0.10x Credit'
    },
    {
      value: 'mmodel_latest',
      name: 'MiniMax-M4',
      description: 'Reasoning · Vision · New · 0.20x Credit'
    },
    {
      value: 'mmodel',
      name: 'MiniMax-M3.1-Flash',
      description: 'Reasoning · Vision · New · 0.10x Credit'
    },
    {
      value: 'xmodel',
      name: 'MiMo-V2.6-Pro',
      description: 'Reasoning · Vision · New · 0.10x Credit'
    }
  ].filter((item) => choices === null || choices.has(item.value));
  return [
    {
      id: 'model',
      name: '模型',
      category: categoriesNull ? null : 'model',
      type: 'select',
      currentValue: values.model,
      options: modelOptions
    },
    {
      id: 'thought_level',
      name: '思考强度',
      category: categoriesNull ? null : 'thought_level',
      type: 'select',
      currentValue: values.thought_level,
      options: [
        { value: 'high', name: '高' },
        { value: 'max', name: '最高' },
        { value: 'low', name: '低' },
        { value: 'none', name: '无' }
      ]
    }
  ];
}

function loadDelayMs() {
  const raw = process.env.MOCK_ACP_LOAD_DELAY_MS;
  if (raw === undefined || raw === '') return 0;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

export class MockAcpAgent {
  constructor({
    profile,
    emitDraftTokenUsage = false,
    extraReplayMessages = 0,
    failResume = false,
    authEnabled = false,
    authInitialState = 'authenticated',
    authStateFile = null,
    authMode = 'immediate',
    authUrl = 'https://www.codebuddy.cn/mock-login?code=cotask',
    input,
    output,
    defaultCwd = process.cwd(),
    log = () => {},
    onShutdown = () => {}
  }) {
    this.profile = profile;
    this.emitDraftTokenUsage = Boolean(emitDraftTokenUsage);
    this.extraReplayMessages = extraReplayMessages;
    this.failResume = Boolean(failResume);
    this.authEnabled = Boolean(authEnabled);
    this.authInitialState = authInitialState;
    this.authStateFile = authStateFile;
    this.authMode = authMode;
    this.authUrl = authUrl;
    this.pendingAuthResolve = null;
    this.input = input;
    this.output = output;
    this.defaultCwd = defaultCwd;
    this.log = log;
    this.onShutdown = onShutdown;

    this.initialized = false;
    this.clientCapabilities = {};
    this.clientInfo = null;

    /** @type {Map<string, object>} */
    this.sessions = new Map();
    /** @type {Map<number, object>} */
    this.turns = new Map();
    this.nextSessionNumber = FIRST_NEW_SESSION_NUMBER;
    this.turnCounter = 0;
    this.nextRequestId = 1;
    /** @type {Map<number, {id: number, method: string, turn: object, resolve: Function, reject: Function}>} */
    this.pendingClientRequests = new Map();

    this.buffer = '';
    this.closing = false;
    this.silent = false;
    this.eofHandled = false;

    for (const fixture of FIXTURE_SESSIONS) {
      this.sessions.set(fixture.sessionId, {
        sessionId: fixture.sessionId,
        cwd: this.defaultCwd,
        title: fixture.title,
        updatedAt: fixture.updatedAt,
        active: false,
        closed: false,
        mcpServers: [],
        turn: null,
        fixture: true,
        configValues:
          sessionConfigOptionsMode() === 'qoder'
            ? defaultSessionConfigValues()
            : sessionConfigOptionsMode() === 'default'
              ? { model: MOCK_DEFAULT_MODEL }
              : null
      });
    }
  }

  start() {
    this.input.setEncoding('utf8');
    this.input.on('data', (chunk) => this.handleData(chunk));
    this.input.on('end', () => this.handleEof());
    this.input.on('close', () => this.handleEof());
    this.input.on('error', (error) => {
      this.log(`stdin error: ${error?.message ?? error}`);
      this.handleEof();
    });
    this.output.on?.('error', (error) => {
      this.log(`stdout error: ${error?.message ?? error}`);
      this.silent = true;
      this.closing = true;
      this.onShutdown();
    });
    this.input.resume?.();
  }

  /** Cancels in-flight work and stops writing to stdout. Idempotent. */
  beginShutdown() {
    if (this.closing) {
      return;
    }
    this.closing = true;
    this.silent = true;
    for (const turn of [...this.turns.values()]) {
      this.cancelTurn(turn, 'shutdown');
    }
    if (this.pendingAuthResolve) {
      const resolve = this.pendingAuthResolve;
      this.pendingAuthResolve = null;
      resolve();
    }
  }

  handleEof() {
    if (this.eofHandled) {
      return;
    }
    this.eofHandled = true;
    this.log('stdin closed (EOF); shutting down');
    this.beginShutdown();
    this.onShutdown();
  }

  // ---------------------------------------------------------------------------
  // Transport
  // ---------------------------------------------------------------------------

  handleData(chunk) {
    if (this.closing) {
      return;
    }
    this.buffer += chunk;
    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      this.handleLine(line);
      if (this.closing) {
        return;
      }
      newlineIndex = this.buffer.indexOf('\n');
    }
  }

  handleLine(rawLine) {
    const line = rawLine.replace(/\r$/, '').trim();
    if (line.length === 0) {
      return;
    }

    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.sendError(null, ERROR_PARSE, 'Parse error');
      return;
    }

    if (Array.isArray(message)) {
      this.sendError(null, ERROR_INVALID_REQUEST, 'Invalid request: JSON-RPC batches are not supported');
      return;
    }
    if (message === null || typeof message !== 'object') {
      this.sendError(null, ERROR_INVALID_REQUEST, 'Invalid request');
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
    const id = message.id;

    if (hasId && !(id === null || typeof id === 'string' || typeof id === 'number')) {
      this.sendError(null, ERROR_INVALID_REQUEST, 'Invalid request: id must be a string, number, or null');
      return;
    }

    if (typeof message.method !== 'string') {
      if (hasId && ('result' in message || 'error' in message)) {
        this.handleClientResponse(message);
        return;
      }
      if (hasId) {
        this.sendError(id, ERROR_INVALID_REQUEST, 'Invalid request: missing method');
      }
      return;
    }

    if (message.jsonrpc !== '2.0') {
      if (hasId) {
        this.sendError(id, ERROR_INVALID_REQUEST, 'Invalid request: jsonrpc must be "2.0"');
      }
      return;
    }

    if (hasId) {
      this.handleRequest(id, message.method, message.params).catch((error) => {
        this.log(`unhandled request error: ${error?.stack ?? error}`);
        this.sendError(id, ERROR_INTERNAL, 'Internal error');
      });
    } else {
      try {
        this.handleNotification(message.method, message.params);
      } catch (error) {
        this.log(`notification handler error: ${error?.stack ?? error}`);
      }
    }
  }

  write(message) {
    if (this.silent) {
      return;
    }
    // JSON.stringify never emits raw newlines inside strings, so each frame is
    // exactly one line.
    const frame = `${JSON.stringify(message)}\n`;
    try {
      this.output.write(frame);
    } catch (error) {
      this.log(`stdout write failed: ${error?.message ?? error}`);
    }
  }

  sendResult(id, result) {
    this.write({ jsonrpc: '2.0', id, result: result === undefined ? {} : result });
  }

  sendError(id, code, message, data) {
    const error = data === undefined ? { code, message } : { code, message, data };
    this.write({ jsonrpc: '2.0', id, error });
  }

  sendNotification(method, params) {
    this.write({ jsonrpc: '2.0', method, params });
  }

  sendRequest(id, method, params) {
    this.write({ jsonrpc: '2.0', id, method, params });
  }

  sendSessionUpdate(sessionId, update) {
    this.sendNotification('session/update', { sessionId, update });
  }

  // ---------------------------------------------------------------------------
  // Incoming requests
  // ---------------------------------------------------------------------------

  async handleRequest(id, method, params) {
    try {
      const result = await this.dispatchRequest(method, params);
      this.sendResult(id, result);
    } catch (error) {
      if (error instanceof RpcError) {
        this.sendError(id, error.code, error.message, error.data);
      } else if (error instanceof TurnCancelledError) {
        return; // the turn's prompt request already answered with stopReason
      } else {
        this.log(`internal error in ${method}: ${error?.stack ?? error}`);
        this.sendError(id, ERROR_INTERNAL, 'Internal error');
      }
    }
  }

  async dispatchRequest(method, params) {
    if (method !== 'initialize' && !this.initialized) {
      throw new RpcError(
        ERROR_INVALID_REQUEST,
        `Invalid request: ACP connection must be initialized before '${method}'`
      );
    }

    switch (method) {
      case 'initialize':
        return this.handleInitialize(params);
      case 'authenticate':
        return this.handleAuthenticate(params);
      case 'auth/status':
        return this.handleAuthStatus(params);
      case 'logout':
        return this.handleLogout(params);
      case 'session/new':
        return this.handleNewSession(params);
      case 'session/prompt':
        return this.handlePrompt(params);
      case 'session/set_config_option':
        return this.handleSetConfigOption(params);
      case 'session/list':
      case 'session/load':
      case 'session/resume':
      case 'session/close': {
        if (!isMethodAllowed(this.profile, method)) {
          throw methodNotFound(method, {
            reason: 'capability_not_advertised',
            profile: this.profile
          });
        }
        if (method === 'session/list') {
          return this.handleListSessions(params);
        }
        if (method === 'session/load') {
          return this.handleLoadSession(params);
        }
        if (method === 'session/resume') {
          return this.handleResumeSession(params);
        }
        return this.handleCloseSession(params);
      }
      default:
        throw methodNotFound(method);
    }
  }

  handleInitialize(params) {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
      throw invalidParams('initialize requires a parameters object with protocolVersion');
    }
    const version = params.protocolVersion;
    if (typeof version !== 'number' || !Number.isFinite(version)) {
      throw invalidParams('initialize requires a numeric protocolVersion', {
        protocolVersion: version === undefined ? null : version
      });
    }
    if (version !== 1) {
      throw new RpcError(ERROR_UNSUPPORTED_PROTOCOL_VERSION, 'Unsupported protocol version', {
        requested: version,
        supported: [1]
      });
    }

    this.clientCapabilities =
      params.clientCapabilities !== null &&
      typeof params.clientCapabilities === 'object' &&
      !Array.isArray(params.clientCapabilities)
        ? params.clientCapabilities
        : {};
    this.clientInfo = params.clientInfo ?? null;
    this.initialized = true;
    this.log(
      `initialized (profile=${this.profile}, protocolVersion=${version}, client=${this.clientInfo?.name ?? 'unknown'})`
    );

    return {
      protocolVersion: 1,
      agentCapabilities: capabilitiesFor(this.profile),
      agentInfo: { ...AGENT_INFO },
      ...(this.authEnabled
        ? {
            authMethods: [
              {
                id: 'internal',
                name: 'Login with WeChat',
                description: 'Mock domestic WeChat login'
              }
            ]
          }
        : {}),
      _meta: { cotaskMock: { profile: this.profile } }
    };
  }

  // ---------------------------------------------------------------------------
  // Auth surface (opt-in via MOCK_ACP_AUTH=1)
  // ---------------------------------------------------------------------------

  requireAuthEnabled(method) {
    if (!this.authEnabled) {
      throw methodNotFound(method);
    }
  }

  currentAuthState() {
    if (this.authStateFile) {
      try {
        if (existsSync(this.authStateFile)) {
          const raw = readFileSync(this.authStateFile, 'utf8').trim();
          if (
            raw === 'authenticated' ||
            raw === 'unauthenticated' ||
            raw === 'not_required' ||
            raw === 'unknown'
          ) {
            return raw;
          }
        }
      } catch {
        // Fall through to the configured initial state.
      }
    }
    return this.authInitialState;
  }

  setAuthState(state) {
    if (!this.authStateFile) return;
    try {
      mkdirSync(path.dirname(this.authStateFile), { recursive: true });
      writeFileSync(this.authStateFile, `${state}\n`, 'utf8');
    } catch (error) {
      this.log(`auth state write failed: ${error?.message ?? error}`);
    }
  }

  handleAuthStatus(params) {
    this.requireAuthEnabled('auth/status');
    if (
      params !== undefined &&
      params !== null &&
      (typeof params !== 'object' || Array.isArray(params))
    ) {
      throw invalidParams('auth/status requires a parameters object');
    }
    const state = this.currentAuthState();
    this.log(`auth/status -> ${state}`);
    return {
      state,
      accounts: [{ id: 'mock-account', email: 'mock@example.test', label: 'Mock Account' }],
      _meta: { 'codebuddy.ai/userinfo': { name: 'mock-account', email: 'mock@example.test' } }
    };
  }

  async handleAuthenticate(params) {
    this.requireAuthEnabled('authenticate');
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
      throw invalidParams('authenticate requires a parameters object');
    }
    if (typeof params.methodId !== 'string' || params.methodId.length === 0) {
      throw invalidParams('authenticate requires a non-empty methodId');
    }
    if (params.methodId !== 'internal') {
      throw invalidParams(`unsupported mock auth method: ${params.methodId}`, {
        methodId: params.methodId
      });
    }
    this.log(`authenticate ${params.methodId} (mode=${this.authMode})`);
    this.sendNotification('_codebuddy.ai/authUrl', {
      authUrl: this.authUrl,
      provider: 'external',
      account: 'mock-account',
      email: 'mock@example.test'
    });
    if (this.authMode === 'error') {
      throw new RpcError(ERROR_INTERNAL, 'mock authenticate failed for mock@example.test');
    }
    if (this.authMode === 'noop') {
      return {};
    }
    if (this.authMode === 'hang') {
      await new Promise((resolve) => {
        this.pendingAuthResolve = resolve;
      });
      return {};
    }
    this.setAuthState('authenticated');
    return {
      _meta: {
        'codebuddy.ai/userinfo': { name: 'mock-account', email: 'mock@example.test' }
      }
    };
  }

  handleLogout(params) {
    this.requireAuthEnabled('logout');
    if (
      params !== undefined &&
      params !== null &&
      (typeof params !== 'object' || Array.isArray(params))
    ) {
      throw invalidParams('logout requires a parameters object');
    }
    this.setAuthState('unauthenticated');
    this.log('logout -> unauthenticated');
    return {};
  }

  parseMcpServers(value, method) {
    if (value === undefined || value === null) {
      return [];
    }
    if (!Array.isArray(value)) {
      throw invalidParams(`${method} requires mcpServers to be an array when provided`);
    }
    return structuredClone(value);
  }

  parseCwd(params, method, { required }) {
    const { cwd } = params;
    if (cwd === undefined || cwd === null) {
      if (required) {
        throw invalidParams(`${method} requires a non-empty cwd`);
      }
      return null;
    }
    if (typeof cwd !== 'string' || cwd.length === 0) {
      throw invalidParams(`${method} requires cwd to be a non-empty string`);
    }
    return cwd;
  }

  parseSessionId(params, method) {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
      throw invalidParams(`${method} requires a parameters object`);
    }
    const { sessionId } = params;
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw invalidParams(`${method} requires a non-empty sessionId`);
    }
    return sessionId;
  }

  requireKnownSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw sessionNotFound(sessionId);
    }
    return session;
  }

  handleNewSession(params) {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
      throw invalidParams('session/new requires a parameters object');
    }
    const cwd = this.parseCwd(params, 'session/new', { required: true });
    const mcpServers = this.parseMcpServers(params.mcpServers, 'session/new');

    const number = this.nextSessionNumber;
    this.nextSessionNumber += 1;
    const sessionId = `mock-session-${number}`;
    const configValues =
      sessionConfigOptionsMode() === 'qoder'
        ? defaultSessionConfigValues()
        : sessionConfigOptionsMode() === 'default'
          ? { model: MOCK_DEFAULT_MODEL }
          : null;
    this.sessions.set(sessionId, {
      sessionId,
      cwd,
      title: `Mock 新会话 ${number}`,
      updatedAt: NEW_SESSION_UPDATED_AT,
      active: true,
      closed: false,
      mcpServers,
      turn: null,
      fixture: false,
      configValues
    });
    this.log(`session/new -> ${sessionId} (cwd=${cwd}, mcpServers=${mcpServers.length})`);
    setImmediate(() => {
      if (!this.sessions.has(sessionId)) return;
      this.sendSessionUpdate(sessionId, {
        sessionUpdate: 'available_commands_update',
        availableCommands: MOCK_AGENT_COMMANDS.map((command) => ({ ...command }))
      });
    });
    return {
      sessionId,
      ...(sessionConfigOptionsMode() === 'qoder'
        ? {
            configOptions: buildSessionConfigOptions(configValues),
            models: { availableModels: [], currentModelId: 'auto' }
          }
        : sessionConfigOptionsMode() === 'default'
          ? {
              configOptions: buildModelConfigOptions(MOCK_DEFAULT_MODEL),
              models: {
                availableModels: MOCK_MODELS.map((model) => ({ ...model })),
                currentModelId: MOCK_DEFAULT_MODEL
              }
            }
          : {
              configOptions: [],
              models: { availableModels: [], currentModelId: 'auto' }
            })
    };
  }

  handleSetConfigOption(params) {
    if (sessionConfigOptionsMode() === 'none') {
      throw methodNotFound('session/set_config_option');
    }
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
      throw invalidParams('session/set_config_option requires a parameters object');
    }
    const sessionId = this.parseSessionId(params, 'session/set_config_option');
    const session = this.requireKnownSession(sessionId);
    const { configId, value } = params;
    if (typeof configId !== 'string' || configId.length === 0) {
      throw invalidParams('session/set_config_option requires a non-empty configId');
    }
    if (sessionConfigOptionsMode() === 'default') {
      if (typeof value !== 'string' && typeof value !== 'boolean') {
        throw invalidParams('session/set_config_option requires a string or boolean value');
      }
      if (configId === 'model') {
        if (typeof value !== 'string' || !MOCK_MODELS.some((model) => model.modelId === value)) {
          throw invalidParams(`Unknown model: ${String(value)}`);
        }
        session.configValues = { ...(session.configValues ?? {}), model: value };
        this.log(`session/set_config_option ${sessionId} model=${value}`);
        return { configOptions: buildModelConfigOptions(value) };
      }
      throw methodNotFound(`session/set_config_option ${configId}`);
    }
    if (typeof value !== 'string' || value.length === 0) {
      throw invalidParams('session/set_config_option requires a non-empty value');
    }
    if (!session.configValues) {
      session.configValues = defaultSessionConfigValues();
    }
    const option = buildSessionConfigOptions(session.configValues).find(
      (item) => item.id === configId
    );
    if (!option) {
      throw invalidParams(`unknown config option: ${configId}`, { configId });
    }
    if (!option.options.some((item) => item.value === value)) {
      throw invalidParams(`invalid value for ${configId}: ${value}`, { configId, value });
    }
    if (rejectedConfigIds().has(configId)) {
      throw new RpcError(ERROR_INTERNAL, `mock rejected config option: ${configId}`, {
        configId
      });
    }
    session.configValues[configId] = value;
    const logPath = process.env.MOCK_ACP_CONFIG_LOG;
    if (typeof logPath === 'string' && logPath.length > 0) {
      try {
        appendFileSync(logPath, `${JSON.stringify({ sessionId, configId, value })}\n`, 'utf8');
      } catch {
        // Test logging is best-effort only.
      }
    }
    return { configOptions: buildSessionConfigOptions(session.configValues) };
  }

  handleListSessions(params) {
    const p = params ?? {};
    if (typeof p !== 'object' || Array.isArray(p)) {
      throw invalidParams('session/list requires a parameters object');
    }
    if (p.cwd !== undefined && p.cwd !== null && typeof p.cwd !== 'string') {
      throw invalidParams('session/list cwd must be a string when provided');
    }
    const requestedCwd = typeof p.cwd === 'string' && p.cwd.length > 0 ? p.cwd : null;
    if (p.cursor !== undefined && p.cursor !== null) {
      this.log(`session/list cursor ignored: ${JSON.stringify(p.cursor)}`);
    }

    const sessions = FIXTURE_SESSIONS.map((fixture) => {
      const session = this.sessions.get(fixture.sessionId);
      if (requestedCwd !== null) {
        // Fixtures are deterministic mock data; scope them to the requested
        // workspace and remember it (see README assumptions).
        session.cwd = requestedCwd;
      }
      return {
        sessionId: session.sessionId,
        cwd: session.cwd,
        title: session.title,
        updatedAt: session.updatedAt
      };
    });
    this.log(`session/list -> ${sessions.length} sessions (cwd=${requestedCwd ?? 'default'})`);
    return { sessions };
  }

  async handleLoadSession(params) {
    const sessionId = this.parseSessionId(params, 'session/load');
    const session = this.requireKnownSession(sessionId);
    const mcpServers = this.parseMcpServers(params.mcpServers, 'session/load');
    const cwd = this.parseCwd(params, 'session/load', { required: false }) ?? session.cwd;
    const delayMs = loadDelayMs();
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    if (session.turn) {
      await this.cancelSessionTurn(session, 'load');
    }
    session.cwd = cwd;
    session.mcpServers = mcpServers;
    session.active = true;
    session.closed = false;

    const updates = buildReplayUpdates(cwd, {
      emitDraftTokenUsage: this.emitDraftTokenUsage,
      extraMessageCount: this.extraReplayMessages
    });
    for (const update of updates) {
      this.sendSessionUpdate(sessionId, update);
    }
    this.log(
      `session/load ${sessionId}: replayed ${updates.length} updates (draftTokenUsage=${this.emitDraftTokenUsage}, cwd=${cwd})`
    );
    if (sessionConfigOptionsEnabled()) {
      if (!session.configValues) session.configValues = defaultSessionConfigValues();
      return { configOptions: buildSessionConfigOptions(session.configValues) };
    }
    return {};
  }

  async handleResumeSession(params) {
    const sessionId = this.parseSessionId(params, 'session/resume');
    const session = this.requireKnownSession(sessionId);
    if (this.failResume) {
      throw new RpcError(ERROR_INTERNAL, 'mock resume failure', { sessionId });
    }
    const mcpServers = this.parseMcpServers(params.mcpServers, 'session/resume');
    const cwd = this.parseCwd(params, 'session/resume', { required: false }) ?? session.cwd;

    if (session.turn) {
      await this.cancelSessionTurn(session, 'resume');
    }
    session.cwd = cwd;
    session.mcpServers = mcpServers;
    session.active = true;
    session.closed = false;
    this.log(`session/resume ${sessionId} (no replay, cwd=${cwd})`);
    if (sessionConfigOptionsEnabled()) {
      if (!session.configValues) session.configValues = defaultSessionConfigValues();
      return { configOptions: buildSessionConfigOptions(session.configValues) };
    }
    return {};
  }

  async handleCloseSession(params) {
    const sessionId = this.parseSessionId(params, 'session/close');
    const session = this.requireKnownSession(sessionId);
    if (session.turn) {
      await this.cancelSessionTurn(session, 'close');
    }
    session.active = false;
    session.closed = true;
    this.log(`session/close ${sessionId}`);
    return {};
  }

  // ---------------------------------------------------------------------------
  // session/prompt
  // ---------------------------------------------------------------------------

  async handlePrompt(params) {
    const sessionId = this.parseSessionId(params, 'session/prompt');
    if (!Array.isArray(params.prompt)) {
      throw invalidParams('session/prompt requires prompt to be an array of content blocks');
    }
    const session = this.requireKnownSession(sessionId);
    if (!session.active || session.closed) {
      throw sessionNotFound(sessionId);
    }
    if (session.turn) {
      throw new RpcError(
        ERROR_INTERNAL,
        'Internal error: session already has an active prompt turn',
        { sessionId }
      );
    }

    const text = params.prompt
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n');
    const attachmentNotice = summarizePromptAttachments(params.prompt);
    const requestText = currentRequestText(text);
    const promptLogPath = process.env.MOCK_ACP_PROMPT_LOG;
    if (promptLogPath) {
      try {
        appendFileSync(
          promptLogPath,
          `${JSON.stringify({ sessionId, prompt: text, requestText })}\n`,
          'utf8'
        );
      } catch {
        // Prompt logging is a test-only aid; never fail the turn on write errors.
      }
    }
    const trimmed = requestText.trim();
    const delegateTrigger = /^MOCK_DELEGATE\s+(?:"(@?[^"]+)"|(@?\S+))\s+([\s\S]+)$/m.exec(requestText);
    const crashMarker = /^\s*MOCK_CRASH\s*$/m.test(requestText);
    const refuseMarker = /^\s*MOCK_REFUSE\s*$/m.test(requestText);
    const ping = /^ping$/i.test(trimmed);
    const crash = /^\/crash$/i.test(trimmed) || crashMarker;
    const mcpTrigger = /^mcp:([a-z_]+)(?:\s+([\s\S]*))?$/i.exec(trimmed);
    const outside = /^\/outside$/i.test(trimmed);
    const stubborn = /^\/stubborn$/i.test(trimmed);
    const elicit = /^\/elicit$/i.test(trimmed);
    const taskAnalysis = trimmed.startsWith(TASK_ANALYSIS_PREFIX);
    const slow =
      !ping &&
      !crash &&
      !mcpTrigger &&
      !outside &&
      !stubborn &&
      !elicit &&
      !taskAnalysis &&
      !delegateTrigger &&
      !refuseMarker &&
      /slow/i.test(requestText);

    const turn = {
      id: (this.turnCounter += 1),
      sessionId,
      session,
      cancelled: false,
      cancelReason: null,
      waiters: new Set(),
      pendingRequestIds: new Set(),
      done: null
    };
    let resolveDone;
    turn.done = new Promise((resolve) => {
      resolveDone = resolve;
    });
    session.turn = turn;
    this.turns.set(turn.id, turn);
    this.log(
      `session/prompt ${sessionId} (turn=${turn.id}, slow=${slow}, chars=${text.length}${attachmentNotice ? `, attachments=${attachmentNotice}` : ''})`
    );

    try {
      let stopReason;
      if (delegateTrigger) {
        stopReason = await this.runDelegationTurn(
          turn,
          session,
          delegateTrigger[1] ?? delegateTrigger[2],
          delegateTrigger[3].trim()
        );
      } else if (crash) {
        stopReason = await this.runCrashTurn(turn, session);
      } else if (refuseMarker) {
        stopReason = await this.runRefuseTurn(turn, session);
      } else if (ping) {
        stopReason = await this.runPingTurn(turn, session);
      } else if (mcpTrigger) {
        stopReason = await this.runMcpToolTurn(turn, session, mcpTrigger[1].toLowerCase(), mcpTrigger[2] ?? '');
      } else if (outside) {
        stopReason = await this.runOutsideTurn(turn, session);
      } else if (elicit) {
        stopReason = await this.runElicitationTurn(turn, session);
      } else if (stubborn) {
        stopReason = await this.runStubbornTurn(turn, session);
      } else if (taskAnalysis) {
        stopReason = await this.runTaskAnalysisTurn(turn, session, requestText);
      } else if (slow) {
        stopReason = await this.runSlowTurn(turn, session, requestText);
      } else {
        stopReason = await this.runNormalTurn(turn, session, requestText, attachmentNotice);
      }
      this.log(`session/prompt ${sessionId} (turn=${turn.id}) -> ${stopReason}`);
      return { stopReason };
    } catch (error) {
      if (error instanceof TurnCancelledError) {
        this.log(`session/prompt ${sessionId} (turn=${turn.id}) -> cancelled (aborted)`);
        return { stopReason: 'cancelled' };
      }
      throw error;
    } finally {
      if (session.turn === turn) {
        session.turn = null;
      }
      this.turns.delete(turn.id);
      resolveDone();
    }
  }

  async runDelegationTurn(turn, session, target, task) {
    if (turn.cancelled) return 'cancelled';
    const cleanTarget = String(target ?? '').replace(/^@+/, '');
    const cleanTask = String(task ?? '').trim();
    this.sendSessionUpdate(session.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: `mock-turn-${turn.id}-delegate`,
      content: {
        type: 'text',
        text: `我将委派给 @${cleanTarget}：\n@${cleanTarget} ${cleanTask}`
      }
    });
    this.emitMockTokenUsage(turn, session);
    return 'end_turn';
  }

  async runRefuseTurn(turn, session) {
    if (turn.cancelled) return 'cancelled';
    this.sendSessionUpdate(session.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: `mock-turn-${turn.id}-refuse`,
      content: { type: 'text', text: 'mock agent 拒绝了该请求' }
    });
    this.emitMockTokenUsage(turn, session);
    return 'refusal';
  }

  async runPingTurn(turn, session) {
    if (turn.cancelled) return 'cancelled';
    this.sendSessionUpdate(session.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: `mock-turn-${turn.id}-ping`,
      content: { type: 'text', text: 'pong' }
    });
    return 'end_turn';
  }

  async runCrashTurn(turn, session) {
    if (turn.cancelled) return 'cancelled';
    this.sendSessionUpdate(session.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: `mock-turn-${turn.id}-crash`,
      content: { type: 'text', text: 'mock agent 即将崩溃' }
    });
    await this.sleep(20, turn);
    this.log(`session/prompt ${session.sessionId} crashing as requested`);
    process.exit(1);
  }

  async runMcpToolTurn(turn, session, tool, argsText) {
    const summaryMessageId = `mock-turn-${turn.id}-mcp`;
    const servers = Array.isArray(session.mcpServers) ? session.mcpServers : [];
    const server = servers.find((item) => item && item.name === 'cotask') ?? servers[0] ?? null;
    if (!server || !Array.isArray(server.args) || typeof server.args[0] !== 'string') {
      return this.sendMcpSummary(session, summaryMessageId, 'error', { code: 'mcp_not_configured', tool });
    }
    const argsTrimmed = argsText.trim();
    let args = {};
    if (argsTrimmed.length > 0) {
      try {
        const parsed = JSON.parse(argsTrimmed);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('arguments must be a JSON object');
        }
        args = parsed;
      } catch (error) {
        return this.sendMcpSummary(session, summaryMessageId, 'error', {
          code: 'invalid_json_arguments',
          tool,
          message: error instanceof Error ? error.message : String(error)
        });
      }
    }
    const env = { ...process.env };
    for (const item of Array.isArray(server.env) ? server.env : []) {
      if (item && typeof item.name === 'string') {
        env[item.name] = typeof item.value === 'string' ? item.value : '';
      }
    }
    try {
      const result = await runMockAgentToolCall({
        cliPath: server.args[0],
        cwd: session.cwd,
        env,
        tool,
        args,
        clientInfo: { name: 'cotask-mock-acp-agent', version: '0.0.0' }
      });
      this.log(`mcp tool ${tool} -> isError=${result.isError}`);
      if (result.isError) {
        return this.sendMcpSummary(session, summaryMessageId, 'error', result.parsed ?? result.raw ?? null);
      }
      return this.sendMcpSummary(session, summaryMessageId, 'result', result.parsed ?? null);
    } catch (error) {
      return this.sendMcpSummary(session, summaryMessageId, 'error', {
        code: 'bridge_failed',
        tool,
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  async runElicitationTurn(turn, session) {
    const advertised = Boolean(this.clientCapabilities?.elicitation?.form);
    this.sendSessionUpdate(session.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: `mock-turn-${turn.id}-elicit-state`,
      content: { type: 'text', text: `ELICITATION_ADVERTISED ${advertised}` }
    });
    const result = await this.requestClient(turn, 'elicitation/create', {
      mode: 'form',
      sessionId: session.sessionId,
      message: '请选择处理方式',
      requestedSchema: {
        type: 'object',
        properties: {
          choice: { type: 'string', title: '处理方式', enum: ['continue', 'skip'] }
        },
        required: ['choice']
      }
    });
    if (turn.cancelled) return 'cancelled';
    if (!result.ok) {
      this.sendSessionUpdate(session.sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: `mock-turn-${turn.id}-elicit-result`,
        content: { type: 'text', text: `ELICITATION_ERROR ${describeRpcError(result.error)}` }
      });
      return 'cancelled';
    }
    this.sendSessionUpdate(session.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: `mock-turn-${turn.id}-elicit-result`,
      content: {
        type: 'text',
        text: `ELICITATION_RESULT ${JSON.stringify(result.result ?? null)}`
      }
    });
    return 'end_turn';
  }

  async runOutsideTurn(turn, session) {
    const parent = path.dirname(session.cwd);
    const readTarget = path.join(parent, 'cotask-outside-read.txt');
    const writeTarget = path.join(parent, 'cotask-outside-write.txt');
    const send = (label, text) => {
      this.sendSessionUpdate(session.sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: `mock-turn-${turn.id}-outside-${label}`,
        content: { type: 'text', text }
      });
    };
    const read = await this.requestClient(turn, 'fs/read_text_file', {
      sessionId: session.sessionId,
      path: readTarget
    });
    if (turn.cancelled) return 'cancelled';
    if (read.ok) {
      send('read', `OUTSIDE_READ_OK ${String(read.result?.content ?? '')}`);
    } else {
      send('read', `OUTSIDE_READ_FAILED ${describeRpcError(read.error)}`);
    }
    const write = await this.requestClient(turn, 'fs/write_text_file', {
      sessionId: session.sessionId,
      path: writeTarget,
      content: 'outside write ok'
    });
    if (turn.cancelled) return 'cancelled';
    if (write.ok) {
      send('write', 'OUTSIDE_WRITE_OK');
    } else {
      send('write', `OUTSIDE_WRITE_FAILED ${describeRpcError(write.error)}`);
    }
    return 'end_turn';
  }

  sendMcpSummary(session, messageId, kind, payload) {
    const prefix = kind === 'error' ? 'MCP_ERROR' : 'MCP_RESULT';
    const text = `${prefix} ${JSON.stringify(payload === undefined ? null : payload)}`;
    this.sendSessionUpdate(session.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text }
    });
    return 'end_turn';
  }

  async runTaskAnalysisTurn(turn, session, text) {
    const updates = buildTaskAnalysisStreamUpdates(turn.id, text);
    for (const update of updates) {
      if (turn.cancelled) {
        return 'cancelled';
      }
      this.sendSessionUpdate(session.sessionId, update);
    }
    if (turn.cancelled) {
      return 'cancelled';
    }
    this.emitMockTokenUsage(turn, session);
    return 'end_turn';
  }

  emitMockTokenUsage(turn, session) {
    if (
      this.emitDraftTokenUsage &&
      !turn.cancelled &&
      this.clientCapabilities?.session?.tokenUsage
    ) {
      this.sendSessionUpdate(session.sessionId, {
        sessionUpdate: 'token_usage',
        usage: { totalTokens: 150, inputTokens: 100, outputTokens: 50 },
        model: 'mock-model'
      });
    }
  }

  async runNormalTurn(turn, session, text, attachmentNotice = '') {
    const updates = buildPromptStreamUpdates(turn.id, text, attachmentNotice);
    for (const update of updates) {
      if (turn.cancelled) {
        return 'cancelled';
      }
      this.sendSessionUpdate(session.sessionId, update);
    }
    if (turn.cancelled) {
      return 'cancelled';
    }

    this.emitMockTokenUsage(turn, session);

    if (this.profile !== 'full') {
      this.log(`profile ${this.profile}: skipping client capability exercises`);
      return 'end_turn';
    }

    const outcome = await this.exerciseClientCapabilities(turn, session);
    if (outcome === 'refusal') {
      return 'refusal';
    }
    if (outcome === 'cancelled' || turn.cancelled) {
      return 'cancelled';
    }
    return 'end_turn';
  }

  async runSlowTurn(turn, session, text) {
    const messageId = `mock-turn-${turn.id}-slow`;
    const thoughtId = `mock-turn-${turn.id}-thought`;

    this.sendSessionUpdate(session.sessionId, {
      sessionUpdate: 'agent_thought_chunk',
      messageId: thoughtId,
      content: { type: 'text', text: SLOW_CANCELLED_TEXT }
    });
    if (turn.cancelled) {
      return 'cancelled';
    }
    await this.sleep(SLOW_THOUGHT_LEAD_MS, turn);
    if (turn.cancelled) {
      return 'cancelled';
    }
    this.sendSessionUpdate(session.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text: `mock agent 收到慢速请求：${text}` }
    });

    let chunkIndex = 0;
    while (!turn.cancelled && !this.closing) {
      await this.sleep(SLOW_DELAY_MS, turn);
      if (turn.cancelled || this.closing) {
        break;
      }
      chunkIndex += 1;
      this.sendSessionUpdate(session.sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId,
        content: { type: 'text', text: ` …处理中 ${chunkIndex}` }
      });
    }

    return 'cancelled';
  }

  async runStubbornTurn(turn, session) {
    this.sendSessionUpdate(session.sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: `mock-turn-${turn.id}-stubborn`,
      content: { type: 'text', text: 'mock agent 卡住且忽略取消' }
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 60_000);
    });
    return 'cancelled';
  }

  /**
   * Exercises client-side capabilities for the `full` profile.
   * Returns 'continue' (proceed to end_turn), 'refusal' or 'cancelled'.
   */
  async exerciseClientCapabilities(turn, session) {
    const sessionId = session.sessionId;
    const writePath = path.join(session.cwd, 'mock-agent-output.txt');
    const readPath = path.join(session.cwd, 'mock-agent-readme.txt');

    const options = [
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'allow-always', name: 'Allow always', kind: 'allow_always' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }
    ];
    const toolCall = {
      toolCallId: `mock-perm-${turn.id}`,
      title: '写入 mock-agent-output.txt',
      name: 'mock_write',
      kind: 'edit',
      status: 'pending',
      content: [
        { type: 'content', content: { type: 'text', text: '需要写入 mock-agent-output.txt' } }
      ],
      locations: [{ path: writePath }],
      rawInput: { path: writePath, content: 'mock write ok' }
    };

    const permission = await this.requestClient(turn, 'session/request_permission', {
      sessionId,
      toolCall,
      options
    });
    if (!permission.ok) {
      this.log(`session/request_permission failed (treating as refusal): ${describeRpcError(permission.error)}`);
      return 'refusal';
    }
    const outcome = permission.result?.outcome;
    if (!outcome || typeof outcome !== 'object') {
      this.log('session/request_permission returned no outcome; refusing');
      return 'refusal';
    }
    if (outcome.outcome === 'cancelled') {
      this.log('session/request_permission outcome cancelled; refusing');
      return 'refusal';
    }
    if (outcome.outcome !== 'selected') {
      this.log(`session/request_permission unknown outcome ${JSON.stringify(outcome)}; refusing`);
      return 'refusal';
    }
    const chosen = options.find((option) => option.optionId === outcome.optionId);
    if (!chosen) {
      this.log(`session/request_permission selected unknown optionId ${JSON.stringify(outcome.optionId)}; refusing`);
      return 'refusal';
    }
    this.log(`session/request_permission selected ${chosen.optionId} (${chosen.kind})`);
    if (!chosen.kind.startsWith('allow')) {
      return 'refusal';
    }
    if (turn.cancelled) {
      return 'cancelled';
    }

    // --- fs/read_text_file + fs/write_text_file (only when advertised) -----
    const fsCapabilities =
      this.clientCapabilities.fs && typeof this.clientCapabilities.fs === 'object'
        ? this.clientCapabilities.fs
        : {};

    if (fsCapabilities.readTextFile === true) {
      const read = await this.requestClient(turn, 'fs/read_text_file', {
        sessionId,
        path: readPath
      });
      if (read.ok) {
        this.log(`fs/read_text_file ok (chars=${String(read.result?.content ?? '').length})`);
      } else {
        this.log(`fs/read_text_file failed (continuing): ${describeRpcError(read.error)}`);
      }
    } else {
      this.log('client did not advertise fs.readTextFile; skipping fs/read_text_file');
    }
    if (turn.cancelled) {
      return 'cancelled';
    }

    if (fsCapabilities.writeTextFile === true) {
      const write = await this.requestClient(turn, 'fs/write_text_file', {
        sessionId,
        path: writePath,
        content: 'mock write ok'
      });
      if (write.ok) {
        this.log('fs/write_text_file ok');
      } else {
        this.log(`fs/write_text_file failed (continuing): ${describeRpcError(write.error)}`);
      }
    } else {
      this.log('client did not advertise fs.writeTextFile; skipping fs/write_text_file');
    }
    if (turn.cancelled) {
      return 'cancelled';
    }

    // --- terminal/* (only when advertised) ---------------------------------
    if (this.clientCapabilities.terminal === true) {
      const create = await this.requestClient(turn, 'terminal/create', {
        sessionId,
        command: process.execPath,
        args: ['-e', "console.log('mock-terminal-ok')"],
        // Under Electron E2E process.execPath is electron.exe; run it as Node.
        env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }],
        cwd: session.cwd
      });
      if (!create.ok) {
        this.log(`terminal/create failed; skipping wait/output/release: ${describeRpcError(create.error)}`);
      } else {
        const terminalId = create.result?.terminalId;
        if (typeof terminalId !== 'string' || terminalId.length === 0) {
          this.log('terminal/create returned no terminalId; skipping wait/output/release');
        } else {
          try {
            const wait = await this.requestClient(turn, 'terminal/wait_for_exit', {
              sessionId,
              terminalId
            });
            if (wait.ok) {
              this.log(`terminal/wait_for_exit ok (exitCode=${wait.result?.exitCode ?? 'null'})`);
            } else {
              this.log(`terminal/wait_for_exit failed (continuing): ${describeRpcError(wait.error)}`);
            }
            if (!turn.cancelled) {
              const output = await this.requestClient(turn, 'terminal/output', {
                sessionId,
                terminalId
              });
              if (output.ok) {
                this.log(`terminal/output ok (chars=${String(output.result?.output ?? '').length})`);
              } else {
                this.log(`terminal/output failed (continuing): ${describeRpcError(output.error)}`);
              }
            }
          } catch (error) {
            if (!(error instanceof TurnCancelledError)) {
              throw error;
            }
            this.log('terminal wait/output interrupted by cancellation');
          } finally {
            if (!turn.cancelled) {
              const release = await this.requestClient(turn, 'terminal/release', {
                sessionId,
                terminalId
              });
              if (release.ok) {
                this.log('terminal/release ok');
              } else {
                this.log(`terminal/release failed (continuing): ${describeRpcError(release.error)}`);
              }
            } else {
              this.log('terminal/release skipped because turn was cancelled');
            }
          }
        }
      }
    } else {
      this.log('client did not advertise terminal capability; skipping terminal/*');
    }

    if (turn.cancelled) {
      return 'cancelled';
    }
    return 'continue';
  }

  // ---------------------------------------------------------------------------
  // Client requests (reverse RPC) + cancellation
  // ---------------------------------------------------------------------------

  requestClient(turn, method, params) {
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    return new Promise((resolve, reject) => {
      const pending = { id, method, turn, resolve, reject };
      this.pendingClientRequests.set(id, pending);
      turn.pendingRequestIds.add(id);
      this.log(`-> client ${method} (id=${id})`);
      this.sendRequest(id, method, params);
    });
  }

  handleClientResponse(message) {
    const pending = this.pendingClientRequests.get(message.id);
    if (!pending) {
      this.log(`ignoring client response for unknown request id ${JSON.stringify(message.id)}`);
      return;
    }
    this.pendingClientRequests.delete(message.id);
    pending.turn.pendingRequestIds.delete(message.id);
    if ('error' in message) {
      pending.resolve({ ok: false, error: message.error });
    } else {
      pending.resolve({ ok: true, result: message.result });
    }
  }

  cancelTurn(turn, reason) {
    if (turn.cancelled) {
      return;
    }
    turn.cancelled = true;
    turn.cancelReason = reason;
    this.log(`cancelling turn ${turn.id} (reason=${reason})`);
    for (const waiter of [...turn.waiters]) {
      waiter();
    }
    turn.waiters.clear();
    for (const requestId of [...turn.pendingRequestIds]) {
      const pending = this.pendingClientRequests.get(requestId);
      this.pendingClientRequests.delete(requestId);
      turn.pendingRequestIds.delete(requestId);
      pending?.reject(new TurnCancelledError());
    }
  }

  async cancelSessionTurn(session, reason) {
    const turn = session.turn;
    if (!turn) {
      return;
    }
    this.cancelTurn(turn, reason);
    await turn.done;
  }

  sleep(ms, turn) {
    return new Promise((resolve) => {
      if (turn.cancelled || this.closing) {
        resolve();
        return;
      }
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        turn.waiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      turn.waiters.add(finish);
    });
  }

  // ---------------------------------------------------------------------------
  // Incoming notifications
  // ---------------------------------------------------------------------------

  handleNotification(method, params) {
    if (method === 'session/cancel') {
      const sessionId = params && typeof params === 'object' ? params.sessionId : undefined;
      const session = typeof sessionId === 'string' ? this.sessions.get(sessionId) : undefined;
      if (session?.turn) {
        this.log(`session/cancel ${sessionId} (turn=${session.turn.id})`);
        this.cancelTurn(session.turn, 'cancel');
      } else {
        this.log(`session/cancel ignored (no active turn for session ${String(sessionId)})`);
      }
      return;
    }
    this.log(`ignoring notification: ${method}`);
  }
}
