import { randomUUID } from 'node:crypto';
import type { PermissionDecision, PermissionOption, SessionEventInput } from '@cotast/core';

export type PermissionRisk = 'read' | 'write' | 'terminal' | 'outside';

export interface PermissionPromptRequest {
  sessionId: string;
  tool: string;
  title: string;
  description: string;
  risk: PermissionRisk;
  target: string | null;
  scopeKey: string;
  scopeNote: string | null;
  toolCallId?: string | null;
  options?: PermissionOption[];
}

export type PermissionPromptResult =
  | { decision: 'allow_once' | 'allow_session' | 'reject' | 'cancelled'; autoAllowed: false };

interface PendingPrompt {
  sessionId: string;
  requestId: string;
  scopeKey: string;
  resolve: (result: PermissionPromptResult) => void;
  timer: ReturnType<typeof setTimeout> | null;
  settled: boolean;
}

const DEFAULT_OPTIONS: PermissionOption[] = [
  { optionId: 'allow-once', name: '允许一次', kind: 'allow_once' },
  { optionId: 'allow-session', name: '本会话始终允许', kind: 'allow_session' },
  { optionId: 'reject', name: '拒绝', kind: 'reject' }
];

export interface PermissionBrokerOptions {
  emit: (input: SessionEventInput, sessionId: string) => void;
  timeoutMs?: number;
  now?: () => Date;
}

/**
 * In-memory permission prompts and session-scoped grants. Grants are never
 * persisted: a new session or app restart starts from the agent policy again.
 */
export class PermissionBroker {
  private readonly pending = new Map<string, PendingPrompt>();
  private readonly grants = new Map<string, Set<string>>();
  private readonly emit: (input: SessionEventInput, sessionId: string) => void;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(options: PermissionBrokerOptions) {
    this.emit = options.emit;
    this.timeoutMs = options.timeoutMs ?? 5 * 60_000;
    this.now = options.now ?? ((): Date => new Date());
  }

  hasGrant(sessionId: string, scopeKey: string): boolean {
    return this.grants.get(sessionId)?.has(scopeKey) ?? false;
  }

  addGrant(sessionId: string, scopeKey: string): void {
    const existing = this.grants.get(sessionId) ?? new Set<string>();
    existing.add(scopeKey);
    this.grants.set(sessionId, existing);
  }

  clearSession(sessionId: string): void {
    this.grants.delete(sessionId);
    this.cancelSession(sessionId);
  }

  pendingCount(sessionId?: string): number {
    let count = 0;
    for (const item of this.pending.values()) {
      if (sessionId === undefined || item.sessionId === sessionId) count += 1;
    }
    return count;
  }

  request(input: PermissionPromptRequest): Promise<PermissionPromptResult> {
    const requestId = `perm_${randomUUID()}`;
    const options = input.options ?? DEFAULT_OPTIONS;
    this.emit(
      {
        origin: 'acp_live',
        type: 'permission.requested',
        payload: {
          requestId,
          title: input.title,
          toolCallId: input.toolCallId ?? null,
          options,
          tool: input.tool,
          risk: input.risk,
          description: input.description,
          target: input.target,
          scopeNote: input.scopeNote
        }
      },
      input.sessionId
    );
    return new Promise<PermissionPromptResult>((resolve) => {
      const entry: PendingPrompt = {
        sessionId: input.sessionId,
        requestId,
        scopeKey: input.scopeKey,
        resolve,
        timer: null,
        settled: false
      };
      if (this.timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.settle(entry, 'cancelled');
        }, this.timeoutMs);
      }
      this.pending.set(requestId, entry);
    });
  }

  respond(sessionId: string, requestId: string, decision: PermissionDecision): boolean {
    const entry = this.pending.get(requestId);
    if (!entry || entry.sessionId !== sessionId) {
      return false;
    }
    if (decision === 'allow_session') {
      this.addGrant(sessionId, entry.scopeKey);
    }
    this.settle(entry, decision);
    return true;
  }

  cancelSession(sessionId: string): void {
    for (const entry of [...this.pending.values()]) {
      if (entry.sessionId === sessionId) {
        this.settle(entry, 'cancelled');
      }
    }
  }

  cancelAll(): void {
    for (const entry of [...this.pending.values()]) {
      this.settle(entry, 'cancelled');
    }
  }

  private settle(entry: PendingPrompt, decision: PermissionPromptResult['decision']): void {
    if (entry.settled) return;
    entry.settled = true;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    this.pending.delete(entry.requestId);
    this.emit(
      {
        origin: 'acp_live',
        type: 'permission.resolved',
        payload: { requestId: entry.requestId, decision, resolvedAt: this.now().toISOString() }
      },
      entry.sessionId
    );
    entry.resolve({ decision, autoAllowed: false });
  }
}
