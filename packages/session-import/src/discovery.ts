import { isRecord } from './canonical.js';
import {
  SESSION_DISCOVERY_LIMITS,
  resolveSessionSyncCapability,
  type SessionSyncCapabilityInput,
  type SessionSyncCapabilitySummary
} from './capabilities.js';
import { ImportError } from './errors.js';

/**
 * Candidate session returned by ACP `session/list`, structurally compatible
 * with `AcpSessionInfo` without depending on `@cotast/acp-host`.
 */
export interface DiscoveredSessionInput {
  sessionId: string;
  cwd?: string | null;
  title?: string | null;
  updatedAt?: string | null;
  additionalDirectories?: unknown;
}

export interface DiscoveredSessionCandidate {
  sessionId: string;
  title: string;
  cwd: string | null;
  updatedAt: string | null;
  additionalDirectories: string[];
  imported: boolean;
  importedAt: string | null;
}

export interface NormalizeDiscoveredSessionsOptions {
  capability: SessionSyncCapabilityInput | SessionSyncCapabilitySummary | null | undefined;
  /**
   * Already-imported ACP session ids for this workspace + agent scope. A map
   * may carry the last import time (`null` when unknown).
   */
  importedSessions?: ReadonlyMap<string, string | null> | readonly string[];
  /** Defensive client-side cwd filter; normally enforced by `session/list`. */
  cwdFilter?: string;
  /** Maximum candidates kept; defaults to {@link SESSION_DISCOVERY_LIMITS}.maxSessions. */
  maxSessions?: number;
  now?: () => number;
}

export interface DiscoveryBatch {
  candidates: DiscoveredSessionCandidate[];
  /** Unique valid candidates before maxSessions truncation. */
  total: number;
  /** Entries dropped or ignored (invalid, duplicate id, cwd mismatch, over limit). */
  skippedCount: number;
  truncated: boolean;
  capability: SessionSyncCapabilitySummary;
  discoveredAt: string;
}

function asCapabilitySummary(
  value: SessionSyncCapabilityInput | SessionSyncCapabilitySummary | null | undefined
): SessionSyncCapabilitySummary {
  if (isRecord(value) && typeof value['state'] === 'string' && isRecord(value['support'])) {
    return value as unknown as SessionSyncCapabilitySummary;
  }
  return resolveSessionSyncCapability(value as SessionSyncCapabilityInput | null | undefined);
}

function normalizeCwd(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function normalizeTitle(value: unknown): string {
  if (typeof value !== 'string') return '未命名会话';
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : '未命名会话';
}

function normalizeUpdatedAt(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

function normalizeDirectories(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim().length === 0) continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

function lookupImported(
  importedSessions: NormalizeDiscoveredSessionsOptions['importedSessions'],
  sessionId: string
): { imported: boolean; importedAt: string | null } {
  if (!importedSessions) return { imported: false, importedAt: null };
  if (importedSessions instanceof Map) {
    if (!importedSessions.has(sessionId)) return { imported: false, importedAt: null };
    const value = importedSessions.get(sessionId);
    return {
      imported: true,
      importedAt: typeof value === 'string' && value.length > 0 ? value : null
    };
  }
  const list = importedSessions as readonly string[];
  return { imported: list.includes(sessionId), importedAt: null };
}

/**
 * Normalizes `session/list` results into display-safe discovery candidates:
 * validates ids, dedupes repeated ids (first wins), canonicalizes timestamps,
 * marks already-imported sessions, and applies the capability + total limits.
 */
export function normalizeDiscoveredSessions(
  rawSessions: unknown,
  options: NormalizeDiscoveredSessionsOptions
): DiscoveryBatch {
  if (!Array.isArray(rawSessions)) {
    throw new ImportError('invalid_input', 'session/list result "sessions" must be an array');
  }
  const capability = asCapabilitySummary(options.capability);
  const maxSessions = options.maxSessions ?? SESSION_DISCOVERY_LIMITS.maxSessions;
  if (!Number.isInteger(maxSessions) || maxSessions < 0) {
    throw new ImportError('invalid_input', 'maxSessions must be a non-negative integer');
  }
  const now = options.now ?? Date.now;
  const seen = new Set<string>();
  const unique: DiscoveredSessionCandidate[] = [];
  let skippedCount = 0;

  for (const raw of rawSessions) {
    if (!isRecord(raw)) {
      skippedCount += 1;
      continue;
    }
    const rawId = raw['sessionId'];
    if (typeof rawId !== 'string' || rawId.trim().length === 0) {
      skippedCount += 1;
      continue;
    }
    if (seen.has(rawId)) {
      skippedCount += 1;
      continue;
    }
    seen.add(rawId);
    const cwd = normalizeCwd(raw['cwd']);
    if (options.cwdFilter !== undefined && cwd !== options.cwdFilter) {
      skippedCount += 1;
      continue;
    }
    const imported = lookupImported(options.importedSessions, rawId);
    unique.push({
      sessionId: rawId,
      title: normalizeTitle(raw['title']),
      cwd,
      updatedAt: normalizeUpdatedAt(raw['updatedAt']),
      additionalDirectories: normalizeDirectories(raw['additionalDirectories']),
      imported: imported.imported,
      importedAt: imported.importedAt
    });
  }

  unique.sort((a, b) => {
    const aTime = a.updatedAt !== null ? Date.parse(a.updatedAt) : Number.NEGATIVE_INFINITY;
    const bTime = b.updatedAt !== null ? Date.parse(b.updatedAt) : Number.NEGATIVE_INFINITY;
    if (aTime !== bTime) return bTime - aTime;
    return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
  });

  const total = unique.length;
  const truncated = unique.length > maxSessions;
  const candidates = truncated ? unique.slice(0, maxSessions) : unique;
  if (truncated) {
    skippedCount += unique.length - candidates.length;
  }

  return {
    candidates,
    total,
    skippedCount,
    truncated,
    capability,
    discoveredAt: new Date(now()).toISOString()
  };
}
