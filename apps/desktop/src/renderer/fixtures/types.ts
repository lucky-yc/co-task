import type { ExternalAgentEffort, SessionAttachmentKind } from '@cotask/core';
import type { AvatarTone } from '@cotask/ui';

/**
 * Prototype fixture types. M1 replaces these with @cotask/core IPC contracts;
 * keep field names close to the data model in docs/项目方案书.md §5.
 */

export type Priority = 'high' | 'medium' | 'low';
export type TaskStatus = 'todo' | 'in_progress' | 'waiting_user' | 'waiting_acceptance' | 'done' | 'canceled';
export type TaskSourceType = 'manual' | 'nl' | 'inbox' | 'agent' | 'proactive';
export type BlockReason = 'permission' | 'question' | null;

export type Tone = AvatarTone;

export interface Project {
  id: string;
  name: string;
  tone: Tone;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  /** Blocking substate of in_progress: waiting on the user. */
  blockReason: BlockReason;
  priority: Priority;
  projectId: string;
  agentId?: string;
  workspaceCwd?: string;
  model?: string;
  sessionId?: string;
  dueLabel?: string;
  dueSoon?: boolean;
  sourceType: TaskSourceType;
  sourceLabel: string;
  createdByLabel: string;
  acceptanceCriteria: string[];
  acceptanceMethod?: string;
  updatedLabel: string;
  waitingFor?: string;
  sortOrder: number;
}

/* ------------------------------- Agents ------------------------------- */

export type PermissionMode = 'read_only' | 'ask' | 'auto_edit' | 'full_access';

export type CapabilityKey = 'sessionList' | 'loadSession' | 'resume' | 'usageUpdate' | 'tokenUsageDraft';

export type HealthStatus = 'connected' | 'auth_required' | 'stopped' | 'starting' | 'error' | 'unknown';

export type UsageReporting = 'usage_update' | 'metadata_only' | 'none';

export interface Agent {
  id: string;
  name: string;
  glyph: string;
  tone: Tone;
  kind: 'builtin' | 'configured';
  enabled?: boolean;
  description: string;
  command: string;
  health: HealthStatus;
  capabilities: CapabilityKey[];
  usageReporting: UsageReporting;
  permissionMode: PermissionMode;
  /** Proactive task creation (task_create / todo_add). Default OFF, per-device. */
  canCreateTasks: boolean;
  proactiveDailyLimit: number;
  model?: string;
  version: string;
}

/* ------------------------------ Sessions ------------------------------ */

export type SessionOrigin = 'local' | 'acp_imported';
export type SessionStatus = 'starting' | 'running' | 'waiting_user' | 'idle' | 'completed' | 'error';
export type ResumeMode = 'load' | 'resume';

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  thought: number;
  total: number;
}

export interface CostEntry {
  amount: number;
  currency: string;
  source: 'agent_reported' | 'estimated';
}

export interface SessionUsage {
  contextUsed?: number;
  contextSize?: number;
  costs?: CostEntry[];
  tokens?: TokenCounts;
  tokensModel?: string;
  tokensReportedAtLabel?: string;
  snapshotAtLabel?: string;
}

export interface PendingQuestion {
  text: string;
  quickReplies: string[];
}

export interface SessionImportState {
  truncated: boolean;
  truncatedLabel: string | null;
  readOnly: boolean;
  outsideWorkspaceRoot: boolean;
  requiresResumeAuthorization: boolean;
  historyNotReplayed: boolean;
  warnings: string[];
  error: { code: string; message: string; hint: string | null } | null;
}

export interface Session {
  id: string;
  title: string;
  agentId: string;
  taskId?: string;
  origin: SessionOrigin;
  resumeMode?: ResumeMode;
  status: SessionStatus;
  permissionMode: PermissionMode;
  cwd: string;
  archived?: boolean;
  acpSessionId?: string;
  model?: string;
  effort?: ExternalAgentEffort;
  summary: string;
  updatedLabel: string;
  /** Epoch milliseconds of the latest conversation activity; drives recent-first sorting. */
  updatedAt?: number;
  importedAtLabel?: string;
  lastReplayAtLabel?: string;
  sourceUpdatedAtLabel?: string;
  truncated?: boolean;
  importState?: SessionImportState;
  usage: SessionUsage;
  pendingQuestion?: PendingQuestion;
}

export type ToolName =
  | 'read_file'
  | 'write_file'
  | 'terminal'
  | 'search'
  | 'mcp_task_update'
  | 'mcp_task_create'
  | 'mcp_inbox_list'
  | 'fs_read'
  | 'fs_write'
  | 'terminal_exec'
  | 'other';

export type ToolStatus = 'running' | 'completed' | 'failed' | 'pending';

export type PermissionStatus =
  | 'pending'
  | 'allowed_once'
  | 'allowed_session'
  | 'rejected'
  | 'auto_allowed'
  | 'auto_denied'
  | 'cancelled';

export type PermissionRisk = 'read' | 'write' | 'terminal' | 'outside';

export type ProactiveTaskStatus =
  | 'pending_confirmation'
  | 'auto_created'
  | 'updated'
  | 'confirmed'
  | 'rejected'
  | 'undone'
  | 'denied'
  | 'error';

export interface TimelineAttachment {
  kind: SessionAttachmentKind;
  name: string;
  mimeType: string;
  size: number;
  preview?: string;
  textPreview?: string;
}

export type TimelineItem =
  | { kind: 'user_message'; id: string; text: string; attachments?: TimelineAttachment[]; createdAt?: string }
  | {
      kind: 'agent_message';
      id: string;
      text: string;
      streaming?: boolean;
      untrusted?: boolean;
      agentId?: string;
      agentName?: string;
      createdAt?: string;
    }
  | { kind: 'thought'; id: string; title: string; text: string; streaming?: boolean; agentId?: string; agentName?: string }
  | {
      kind: 'tool_call';
      id: string;
      tool: ToolName;
      title: string;
      status: ToolStatus;
      summary: string;
      params?: string;
      output?: string;
      diff?: string[];
      replay?: boolean;
      artifactPaths?: string[];
      agentId?: string;
      agentName?: string;
    }
  | { kind: 'plan'; id: string; title: string; steps: Array<{ text: string; done: boolean }>; agentId?: string; agentName?: string }
  | {
      kind: 'permission_request';
      id: string;
      sessionId: string;
      tool: string;
      risk: PermissionRisk;
      title: string;
      description: string;
      target: string;
      scopeNote: string;
      status: PermissionStatus;
    }
  | { kind: 'turn_footer'; id: string; stopReason: string; durationLabel: string; tokensLabel: string; costLabel?: string; timeLabel?: string }
  | { kind: 'system_note'; id: string; text: string; tone: 'info' | 'warning' | 'success' }
  | {
      kind: 'delegation';
      id: string;
      delegationId: string;
      fromAgentId?: string;
      fromAgentName?: string;
      toAgentId?: string;
      toAgentName?: string;
      task?: string;
      status: 'running' | 'completed' | 'failed' | 'cancelled';
      summary?: string;
    }
  | {
      kind: 'proactive_task';
      id: string;
      auditId: string;
      tool: 'task_create' | 'task_update' | 'todo_add';
      status: ProactiveTaskStatus;
      title: string;
      description: string;
      priority: Priority;
      taskId?: string;
      autoAllowed?: boolean;
      errorCode?: string;
    };

export interface DiscoveredSession {
  id: string;
  agentId: string;
  title: string;
  cwd: string;
  updatedLabel: string;
  imported: boolean;
  supportsLoad: boolean;
  supportsResume: boolean;
  messageCount: number;
}

/* ------------------------------- Inbox -------------------------------- */

export type InboxSourceId = 'zentao' | 'github';
export type InboxSourceStatus = 'idle' | 'synced' | 'error' | 'paused';
export type InboxItemType = 'bug' | 'story' | 'issue' | 'pr' | 'task';
export type InboxItemStatus = 'unread' | 'converted' | 'ignored';

export interface InboxSource {
  id: InboxSourceId;
  name: string;
  pluginId: string;
  status: InboxSourceStatus;
  lastSyncLabel: string;
  errorMessage?: string;
  pausedFromError?: boolean;
  config?: Record<string, unknown>;
  secretKeys?: string[];
  secretConfigured?: string[];
  allowLoopback?: boolean;
  allowPrivateNetwork?: boolean;
  fieldMapping?: Record<string, string>;
  pollIntervalSec?: number;
  lastErrorCode?: string;
}

export interface InboxItem {
  id: string;
  sourceId: InboxSourceId;
  externalId: string;
  type: InboxItemType;
  title: string;
  body: string;
  urlLabel: string;
  externalStatus: string;
  priority: Priority;
  assignees: string[];
  labels: string[];
  receivedLabel: string;
  status: InboxItemStatus;
  convertedTaskId?: string;
}

export interface InboxConvertDraft {
  title: string;
  priority: Priority;
  projectId: string;
  agentId: string;
  workspaceCwd?: string;
  model?: string;
}

/* ------------------------------- Usage -------------------------------- */

export type UsageSource = 'app_llm' | 'acp_usage_update' | 'acp_token_usage_draft' | 'turn_meta';

export interface UsageRecord {
  id: string;
  /** 0 = today, 1 = yesterday, ... deterministic fixture data (no live clocks). */
  dayOffset: number;
  agentId?: string;
  model?: string;
  projectId?: string;
  sessionIds: string[];
  source: UsageSource;
  purpose?: 'task_draft' | 'summary';
  turns: number;
  ok: number;
  cancelled: number;
  failed: number;
  avgDurationMs: number;
  p95DurationMs: number;
  ttftMs?: number;
  /** Present only for turns where the Agent/LLM reported token details. */
  tokens?: TokenCounts;
  costs: CostEntry[];
  contextSnapshots: number;
  tokenDetailTurns: number;
}

export interface ModelPrice {
  id: string;
  provider: string;
  model: string;
  currency: string;
  inputPerMtok: number;
  outputPerMtok: number;
  cacheReadPerMtok: number;
  cacheWritePerMtok: number;
  effectiveFromLabel: string;
}

export interface AuditRecord {
  id: string;
  agentId: string;
  sessionId?: string;
  tool: 'task_create' | 'todo_add' | 'task_update' | 'task_list' | 'inbox_list' | 'inbox_link_task';
  paramsSummary: string;
  result: 'auto_allowed' | 'draft_pending' | 'confirmed' | 'rejected' | 'undone' | 'denied' | 'error';
  atLabel: string;
}

export interface ProactiveDraft {
  id: string;
  agentId: string;
  sessionId?: string;
  tool: 'task_create' | 'todo_add' | 'task_update';
  title: string;
  description: string;
  priority: Priority;
  projectId: string;
  createdAtLabel: string;
}

/* ------------------------------- Todos -------------------------------- */

export interface TodoItem {
  id: string;
  title: string;
  done: boolean;
  priority: Priority;
  dueLabel?: string;
  agentId?: string;
  waitingUser?: boolean;
  dueSoon?: boolean;
}

/* -------------------------- Derived UI models ------------------------- */

export type NeedType = 'permission' | 'question' | 'acceptance' | 'draft';

export interface NeedItem {
  id: string;
  type: NeedType;
  title: string;
  meta: string;
  agentId?: string;
  taskId?: string;
  sessionId?: string;
  draftId?: string;
  actionLabel: string;
}
