import { AcpHostError } from './errors.js';
import type {
  AcpAgentCapabilitySnapshot,
  AcpListSessionsParams,
  AcpListSessionsResult,
  AcpLoadSessionParams,
  AcpLoadSessionResult,
  AcpRequestOptions,
  AcpResumeSessionParams,
  AcpResumeSessionResult,
  AcpSessionInfo
} from './types.js';

export const SESSION_SYNC_TIMEOUT_MS = 15_000;
export const SESSION_SYNC_MAX_LIST_PAGES = 20;
export const SESSION_SYNC_MAX_LIST_SESSIONS = 500;

export type AcpSessionSyncOperation = 'list' | 'load' | 'resume' | 'close';

export interface AcpSessionSyncSupport {
  list: boolean;
  load: boolean;
  resume: boolean;
  close: boolean;
}

export type AcpSessionSyncPath = 'list-load' | 'manual-load' | 'manual-resume' | 'context-pack';

export interface AcpSessionSyncPlan {
  support: AcpSessionSyncSupport;
  path: AcpSessionSyncPath;
  canOpenExisting: boolean;
  unsupported: AcpSessionSyncOperation[];
}

const OPERATIONS: readonly AcpSessionSyncOperation[] = ['list', 'load', 'resume', 'close'];

const CAPABILITY_NAMES: Record<AcpSessionSyncOperation, string> = {
  list: 'sessionCapabilities.list',
  load: 'loadSession',
  resume: 'sessionCapabilities.resume',
  close: 'sessionCapabilities.close'
};

const METHOD_NAMES: Record<AcpSessionSyncOperation, string> = {
  list: 'session/list',
  load: 'session/load',
  resume: 'session/resume',
  close: 'session/close'
};

export interface AcpSessionSyncHost {
  getCapabilities(): AcpAgentCapabilitySnapshot | null;
  listSessions(params?: AcpListSessionsParams): Promise<AcpListSessionsResult>;
  loadSession(params: AcpLoadSessionParams): Promise<AcpLoadSessionResult>;
  resumeSession(params: AcpResumeSessionParams): Promise<AcpResumeSessionResult>;
  closeSession(sessionId: string, options?: AcpRequestOptions): Promise<void>;
}

export interface AcpListAllSessionsParams extends AcpRequestOptions {
  cwd?: string;
  cursor?: string;
  maxPages?: number;
  maxSessions?: number;
}

export interface AcpListAllSessionsResult {
  sessions: AcpSessionInfo[];
  pages: number;
  truncated: boolean;
  nextCursor?: string;
}

export interface AcpOpenSessionParams extends AcpRequestOptions {
  sessionId: string;
  cwd?: string;
  mcpServers?: unknown[];
  prefer?: 'load' | 'resume';
}

export interface AcpOpenSessionResult {
  sessionId: string;
  method: 'load' | 'resume';
}

function positiveInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function getSessionSyncSupport(
  capabilities: AcpAgentCapabilitySnapshot | null | undefined
): AcpSessionSyncSupport {
  return {
    list: capabilities?.sessionCapabilities.list === true,
    load: capabilities?.loadSession === true,
    resume: capabilities?.sessionCapabilities.resume === true,
    close: capabilities?.sessionCapabilities.close === true
  };
}

export function resolveSessionSyncPlan(
  capabilities: AcpAgentCapabilitySnapshot | null | undefined
): AcpSessionSyncPlan {
  const support = getSessionSyncSupport(capabilities);
  const path: AcpSessionSyncPath =
    support.list && support.load
      ? 'list-load'
      : support.load
        ? 'manual-load'
        : support.resume
          ? 'manual-resume'
          : 'context-pack';
  return {
    support,
    path,
    canOpenExisting: support.load || support.resume,
    unsupported: OPERATIONS.filter((operation) => !support[operation])
  };
}

/**
 * Capability-gated wrapper around the raw `session/list`, `session/load`,
 * `session/resume` and `session/close` host methods. Raw host methods keep
 * sending the protocol request directly; this wrapper never assumes optional
 * ACP capabilities are present.
 */
export class AcpSessionSync {
  private readonly host: AcpSessionSyncHost;

  constructor(host: AcpSessionSyncHost) {
    this.host = host;
  }

  getSupport(): AcpSessionSyncSupport {
    return getSessionSyncSupport(this.host.getCapabilities());
  }

  getPlan(): AcpSessionSyncPlan {
    return resolveSessionSyncPlan(this.host.getCapabilities());
  }

  supports(operation: AcpSessionSyncOperation): boolean {
    return this.getSupport()[operation];
  }

  private requireCapability(operation: AcpSessionSyncOperation): void {
    if (this.supports(operation)) return;
    throw new AcpHostError(
      'unsupported_capability',
      `Agent does not support ${METHOD_NAMES[operation]} (missing ${CAPABILITY_NAMES[operation]})`,
      {
        details: {
          operation,
          capability: CAPABILITY_NAMES[operation]
        }
      }
    );
  }

  async listSessions(params: AcpListSessionsParams = {}): Promise<AcpListSessionsResult> {
    this.requireCapability('list');
    return this.host.listSessions({
      ...params,
      timeoutMs: params.timeoutMs ?? SESSION_SYNC_TIMEOUT_MS
    });
  }

  async listAllSessions(params: AcpListAllSessionsParams = {}): Promise<AcpListAllSessionsResult> {
    this.requireCapability('list');
    const maxPages = positiveInt(params.maxPages, SESSION_SYNC_MAX_LIST_PAGES);
    const maxSessions = positiveInt(params.maxSessions, SESSION_SYNC_MAX_LIST_SESSIONS);
    const timeoutMs = params.timeoutMs ?? SESSION_SYNC_TIMEOUT_MS;
    const sessions: AcpSessionInfo[] = [];
    const requestedCursors = new Set<string>();
    let cursor = params.cursor;
    let pages = 0;
    let truncated = false;
    let nextCursor: string | undefined;

    while (true) {
      if (cursor !== undefined) {
        if (requestedCursors.has(cursor)) {
          throw new AcpHostError('protocol_error', 'Agent returned a repeated session list cursor', {
            details: { cursor }
          });
        }
        requestedCursors.add(cursor);
      }
      const pageParams: AcpListSessionsParams = { timeoutMs };
      if (params.cwd !== undefined) pageParams.cwd = params.cwd;
      if (cursor !== undefined) pageParams.cursor = cursor;
      const page = await this.host.listSessions(pageParams);
      pages += 1;

      for (const session of page.sessions) {
        if (sessions.length >= maxSessions) {
          truncated = true;
          break;
        }
        sessions.push(session);
      }
      if (truncated) break;
      if (page.nextCursor === undefined) break;
      if (requestedCursors.has(page.nextCursor)) {
        throw new AcpHostError('protocol_error', 'Agent returned a repeated session list cursor', {
          details: { cursor: page.nextCursor }
        });
      }
      if (pages >= maxPages || sessions.length >= maxSessions) {
        truncated = true;
        nextCursor = page.nextCursor;
        break;
      }
      cursor = page.nextCursor;
    }

    const result: AcpListAllSessionsResult = { sessions, pages, truncated };
    if (nextCursor !== undefined) result.nextCursor = nextCursor;
    return result;
  }

  async loadSession(params: AcpLoadSessionParams): Promise<AcpLoadSessionResult> {
    this.requireCapability('load');
    return this.host.loadSession({
      ...params,
      timeoutMs: params.timeoutMs ?? SESSION_SYNC_TIMEOUT_MS
    });
  }

  async resumeSession(params: AcpResumeSessionParams): Promise<AcpResumeSessionResult> {
    this.requireCapability('resume');
    return this.host.resumeSession({
      ...params,
      timeoutMs: params.timeoutMs ?? SESSION_SYNC_TIMEOUT_MS
    });
  }

  async openSession(params: AcpOpenSessionParams): Promise<AcpOpenSessionResult> {
    const support = this.getSupport();
    const order: Array<'load' | 'resume'> =
      params.prefer === 'resume' ? ['resume', 'load'] : ['load', 'resume'];
    for (const method of order) {
      if (!support[method]) continue;
      const request = {
        sessionId: params.sessionId,
        ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
        ...(params.mcpServers !== undefined ? { mcpServers: params.mcpServers } : {}),
        timeoutMs: params.timeoutMs ?? SESSION_SYNC_TIMEOUT_MS
      };
      if (method === 'load') {
        await this.host.loadSession(request);
      } else {
        await this.host.resumeSession(request);
      }
      return { sessionId: params.sessionId, method };
    }
    throw new AcpHostError(
      'unsupported_capability',
      'Agent supports neither session/load nor session/resume; use a context pack to start a new session',
      {
        details: {
          operation: 'open',
          capability: ['loadSession', 'sessionCapabilities.resume']
        }
      }
    );
  }

  async closeSession(sessionId: string, options: AcpRequestOptions = {}): Promise<boolean> {
    if (!this.supports('close')) return false;
    await this.host.closeSession(sessionId, {
      timeoutMs: options.timeoutMs ?? SESSION_SYNC_TIMEOUT_MS
    });
    return true;
  }
}

export function createSessionSync(host: AcpSessionSyncHost): AcpSessionSync {
  return new AcpSessionSync(host);
}
