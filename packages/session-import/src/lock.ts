import { randomUUID } from 'node:crypto';
import { ImportError, ImportInProgressError } from './errors.js';
import { DEFAULT_LOCK_TTL_MS } from './types.js';

export interface SessionImportLockScope {
  workspaceId: string;
  agentId: string;
  sessionId: string;
}

/**
 * Scoped single-flight lock key: imported session copies are isolated per
 * `workspace + agent + session` (proposal §4.3.1), so locks must be too.
 */
export function sessionImportLockKey(scope: SessionImportLockScope): string {
  for (const field of ['workspaceId', 'agentId', 'sessionId'] as const) {
    const value = scope[field];
    if (typeof value !== 'string' || value.length === 0) {
      throw new ImportError('invalid_input', `sessionImportLockKey requires a non-empty ${field}`);
    }
  }
  return `import:${encodeURIComponent(scope.workspaceId)}:${encodeURIComponent(scope.agentId)}:${encodeURIComponent(scope.sessionId)}`;
}

export interface ImportLockLease {
  key: string;
  owner: string;
  acquiredAt: number;
  expiresAt: number;
}

export interface ImportLockTableOptions {
  ttlMs?: number;
  now?: () => number;
  ownerFactory?: () => string;
}

/**
 * Lightweight in-process single-flight lock with TTL for session imports.
 *
 * The M0 SQLite importer keeps its own DB-backed lock for cross-connection
 * safety; this table covers app-level orchestration (discovery → selected
 * imports → session projection rebuild) where all work runs in the single
 * Electron main process and the app DB must not gain extra tables.
 */
export class ImportLockTable {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly ownerFactory: () => string;
  private readonly leases = new Map<string, ImportLockLease>();

  constructor(options: ImportLockTableOptions = {}) {
    const ttlMs = options.ttlMs ?? DEFAULT_LOCK_TTL_MS;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new ImportError('invalid_input', 'ttlMs must be a positive number');
    }
    this.ttlMs = ttlMs;
    this.now = options.now ?? Date.now;
    this.ownerFactory = options.ownerFactory ?? randomUUID;
  }

  acquire(key: string, sessionId?: string): ImportLockLease {
    if (typeof key !== 'string' || key.length === 0) {
      throw new ImportError('invalid_input', 'Import lock key must be a non-empty string');
    }
    const nowMs = this.now();
    const existing = this.leases.get(key);
    if (existing && existing.expiresAt > nowMs) {
      throw new ImportInProgressError(
        sessionId ?? key,
        `Import already in progress for ${sessionId ?? key}; lock expires at ${new Date(existing.expiresAt).toISOString()}`,
        { expiresAt: existing.expiresAt }
      );
    }
    const lease: ImportLockLease = {
      key,
      owner: this.ownerFactory(),
      acquiredAt: nowMs,
      expiresAt: nowMs + this.ttlMs
    };
    this.leases.set(key, lease);
    return { ...lease };
  }

  /** Releases only when `owner` still holds the lease. */
  release(key: string, owner: string): boolean {
    const existing = this.leases.get(key);
    if (!existing || existing.owner !== owner) return false;
    this.leases.delete(key);
    return true;
  }

  /** Extends an active lease owned by `owner`; returns null when lost/expired. */
  refresh(key: string, owner: string): ImportLockLease | null {
    const existing = this.leases.get(key);
    if (!existing || existing.owner !== owner) return null;
    const nowMs = this.now();
    if (existing.expiresAt <= nowMs) {
      this.leases.delete(key);
      return null;
    }
    existing.expiresAt = nowMs + this.ttlMs;
    return { ...existing };
  }

  isLocked(key: string): boolean {
    return this.getLease(key) !== null;
  }

  getLease(key: string): ImportLockLease | null {
    const existing = this.leases.get(key);
    if (!existing) return null;
    if (existing.expiresAt <= this.now()) {
      this.leases.delete(key);
      return null;
    }
    return { ...existing };
  }

  clear(): void {
    this.leases.clear();
  }
}
