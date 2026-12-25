/**
 * Capability-driven session sync routing (proposal §4.3.2).
 *
 * ACP `sessionCapabilities.list`, `loadSession` and `sessionCapabilities.resume`
 * are all optional. Never assume a capability: callers resolve a capability
 * state and degrade to metadata-only / resume-only / context-pack paths.
 */

export const SESSION_SYNC_CAPABILITY_STATES = [
  'import_resume',
  'resume_only',
  'metadata_only',
  'unsupported'
] as const;

export type SessionSyncCapabilityState = (typeof SESSION_SYNC_CAPABILITY_STATES)[number];

export const SESSION_SYNC_CAPABILITY_LABELS: Record<SessionSyncCapabilityState, string> = {
  import_resume: '可导入并续聊（load）',
  resume_only: '可继续（resume，无历史回放）',
  metadata_only: '仅元数据（无 load/resume，不可导入）',
  unsupported: '不支持发现'
};

export const SESSION_SYNC_CAPABILITY_HINTS: Record<SessionSyncCapabilityState, string> = {
  import_resume: '可发现候选会话，并通过 session/load 回放导入后继续对话',
  resume_only: '无法回放历史；可手动提供 sessionId 后直接续聊，或使用上下文包新建会话',
  metadata_only: '仅能查看候选元数据，不能导入历史；请使用上下文包新建会话',
  unsupported: '该智能体不支持会话发现/导入；请使用上下文包新建会话'
};

/** Discovery limits matching the ACP caller defaults (proposal §4.3.2). */
export const SESSION_DISCOVERY_LIMITS = {
  timeoutMs: 15_000,
  maxPages: 20,
  maxSessions: 500
} as const;

/** Default `session/load` replay timeout (~120 s). */
export const REPLAY_TIMEOUT_MS = 120_000;

/** Maximum parallel per-session imports when the user selects multiple sessions. */
export const IMPORT_CONCURRENCY = 2;

export interface SessionSyncCapabilityInput {
  list?: boolean | null;
  load?: boolean | null;
  resume?: boolean | null;
  close?: boolean | null;
}

export interface SessionSyncCapabilitySummary {
  state: SessionSyncCapabilityState;
  label: string;
  hint: string;
  support: {
    list: boolean;
    load: boolean;
    resume: boolean;
    close: boolean;
  };
  /** `session/list` discovery is available (candidate list). */
  canDiscover: boolean;
  /** `session/load` replay import is available (via list or manual sessionId). */
  canImport: boolean;
  /** Chat can be continued without history replay. */
  canResume: boolean;
  /** `session/load` can open and continue an existing session. */
  canOpenExisting: boolean;
  /** Path B in the proposal: user may paste sessionId/cwd manually. */
  manualSessionId: boolean;
  /** Path C in the proposal: context pack new session always remains available. */
  contextPackAvailable: true;
  /** Capabilities required for the preferred path that the agent is missing. */
  missing: Array<'list' | 'load' | 'resume'>;
}

/**
 * Maps negotiated ACP capabilities to one of the four proposal states:
 *
 * - `load` → `import_resume` (with or without `list`; without `list` this is
 *   the manual sessionId path B),
 * - `resume` (no `load`) → `resume_only`,
 * - `list` only → `metadata_only`,
 * - none → `unsupported`.
 */
export function resolveSessionSyncCapability(
  input: SessionSyncCapabilityInput | null | undefined
): SessionSyncCapabilitySummary {
  const support = {
    list: input?.list === true,
    load: input?.load === true,
    resume: input?.resume === true,
    close: input?.close === true
  };
  const state: SessionSyncCapabilityState = support.load
    ? 'import_resume'
    : support.resume
      ? 'resume_only'
      : support.list
        ? 'metadata_only'
        : 'unsupported';
  const missing: Array<'list' | 'load' | 'resume'> = [];
  if (state === 'import_resume') {
    if (!support.list) missing.push('list');
  } else if (state === 'resume_only') {
    missing.push('load');
    if (!support.list) missing.push('list');
  } else if (state === 'metadata_only') {
    missing.push('load', 'resume');
  } else {
    missing.push('list', 'load', 'resume');
  }
  return {
    state,
    label: SESSION_SYNC_CAPABILITY_LABELS[state],
    hint: SESSION_SYNC_CAPABILITY_HINTS[state],
    support,
    canDiscover: support.list,
    canImport: support.load,
    canResume: support.resume,
    canOpenExisting: support.load || support.resume,
    manualSessionId: !support.list && (support.load || support.resume),
    contextPackAvailable: true,
    missing
  };
}
