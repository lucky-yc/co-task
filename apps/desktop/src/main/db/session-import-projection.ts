import { createHash } from 'node:crypto';
import {
  reduceSessionEvents,
  type SessionEventEnvelope,
  type SessionEventType,
  type SessionProjectionState,
  type TranscriptItemKind,
  type TranscriptItemProjection
} from '@cotask/core';

export const VENDOR_SOURCE_LABEL = '厂商记录';
export const LOCAL_SOURCE_LABEL = '本工具记录';
export const LOCAL_CONFLICT_PREFIX = 'local-conflict:';

type Provenance = 'vendor' | 'local';
type GroupKind = 'message' | 'thought' | 'tool' | 'plan';

interface LogicalGroup {
  key: string;
  kind: GroupKind;
  role?: 'user' | 'agent';
  refId: string;
  text: string;
  fields: Record<string, unknown>;
  hasData: boolean;
}

interface GroupScan {
  groups: Map<string, LogicalGroup>;
  eventKeys: Map<string, string>;
  fingerprints: Map<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalStringify(item))).join(',')}]`;
  }
  if (isRecord(value)) {
    const parts: string[] = [];
    for (const key of Object.keys(value).sort()) {
      const child = value[key];
      if (child === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalStringify(child)}`);
    }
    return `{${parts.join(',')}}`;
  }
  return 'null';
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function buildReplayEventPrefix(input: {
  workspaceId: string;
  agentId: string;
  acpSessionId: string;
  snapshotDigest: string;
}): string {
  const scope = sha256(
    `cotask:import:v1\n${input.workspaceId}\n${input.agentId}\n${input.acpSessionId}\n${input.snapshotDigest}`
  ).slice(0, 32);
  return `replay:${scope}:`;
}

export function readReplayEventPrefix(importState: unknown): string | null {
  if (!isRecord(importState)) return null;
  const prefix = importState['replayEventPrefix'];
  return typeof prefix === 'string' && prefix.startsWith('replay:') && prefix.length > 8 ? prefix : null;
}

function transcriptKindForGroup(group: LogicalGroup): TranscriptItemKind {
  if (group.kind === 'message') return group.role === 'user' ? 'user_message' : 'agent_message';
  if (group.kind === 'thought') return 'thought';
  if (group.kind === 'tool') return 'tool_call';
  return 'plan';
}

function scanGroups(events: readonly SessionEventEnvelope[]): GroupScan {
  const groups = new Map<string, LogicalGroup>();
  const eventKeys = new Map<string, string>();
  const fingerprints = new Map<string, string>();

  const ensure = (
    key: string,
    init: { kind: GroupKind; role?: 'user' | 'agent'; refId: string }
  ): LogicalGroup => {
    let group = groups.get(key);
    if (!group) {
      group = { key, kind: init.kind, refId: init.refId, text: '', fields: {}, hasData: false };
      if (init.role !== undefined) group.role = init.role;
      groups.set(key, group);
    }
    return group;
  };

  const ordered = events.slice().sort((left, right) => left.seq - right.seq);
  for (const event of ordered) {
    if (!isRecord(event.payload)) continue;
    const payload = event.payload;
    switch (event.type as SessionEventType) {
      case 'message.delta': {
        const role = payload['role'] === 'user' ? 'user' : 'agent';
        const messageId = typeof payload['messageId'] === 'string' ? payload['messageId'] : '';
        if (!messageId) break;
        const key = `message:${role}:${messageId}`;
        const group = ensure(key, { kind: 'message', role, refId: messageId });
        group.text += typeof payload['delta'] === 'string' ? payload['delta'] : '';
        group.hasData = true;
        eventKeys.set(event.eventId, key);
        break;
      }
      case 'message.completed': {
        const role = payload['role'] === 'user' ? 'user' : 'agent';
        const messageId = typeof payload['messageId'] === 'string' ? payload['messageId'] : '';
        if (!messageId) break;
        const key = `message:${role}:${messageId}`;
        const group = ensure(key, { kind: 'message', role, refId: messageId });
        if (typeof payload['text'] === 'string') group.text = payload['text'];
        group.hasData = true;
        eventKeys.set(event.eventId, key);
        break;
      }
      case 'thought.delta':
      case 'thought.completed': {
        const messageId = typeof payload['messageId'] === 'string' ? payload['messageId'] : '';
        if (!messageId) break;
        const key = `thought:${messageId}`;
        const group = ensure(key, { kind: 'thought', refId: messageId });
        if (event.type === 'thought.delta') {
          group.text += typeof payload['delta'] === 'string' ? payload['delta'] : '';
        } else if (typeof payload['text'] === 'string') {
          group.text = payload['text'];
        }
        group.hasData = true;
        eventKeys.set(event.eventId, key);
        break;
      }
      case 'tool_call.upsert': {
        const toolCallId = typeof payload['toolCallId'] === 'string' ? payload['toolCallId'] : '';
        if (!toolCallId) break;
        const key = `tool:${toolCallId}`;
        const group = ensure(key, { kind: 'tool', refId: toolCallId });
        for (const [field, value] of Object.entries(payload)) {
          if (field === 'toolCallId' || value === undefined) continue;
          group.fields[field] = value;
        }
        group.hasData = true;
        eventKeys.set(event.eventId, key);
        break;
      }
      case 'plan.updated': {
        const key = 'plan:plan';
        const group = ensure(key, { kind: 'plan', refId: 'plan' });
        group.fields['entries'] = payload['entries'];
        group.hasData = true;
        eventKeys.set(event.eventId, key);
        break;
      }
      default:
        break;
    }
  }

  for (const group of groups.values()) {
    let content: unknown;
    if (group.kind === 'tool') content = group.fields;
    else if (group.kind === 'plan') content = group.fields['entries'];
    else content = group.text;
    fingerprints.set(group.key, sha256(canonicalStringify(content)));
  }

  return { groups, eventKeys, fingerprints };
}

function remapConflictPayload(event: SessionEventEnvelope): Record<string, unknown> {
  const payload = isRecord(event.payload) ? { ...event.payload } : {};
  if (event.type === 'message.delta' || event.type === 'message.completed') {
    if (typeof payload['messageId'] === 'string') {
      payload['messageId'] = `${LOCAL_CONFLICT_PREFIX}${payload['messageId']}`;
    }
  } else if (event.type === 'thought.delta' || event.type === 'thought.completed') {
    if (typeof payload['messageId'] === 'string') {
      payload['messageId'] = `${LOCAL_CONFLICT_PREFIX}${payload['messageId']}`;
    }
  } else if (event.type === 'tool_call.upsert') {
    if (typeof payload['toolCallId'] === 'string') {
      payload['toolCallId'] = `${LOCAL_CONFLICT_PREFIX}${payload['toolCallId']}`;
    }
  }
  return payload;
}

function collectTranscriptRefs(
  scan: GroupScan,
  events: readonly SessionEventEnvelope[],
  conflicts: ReadonlySet<string>,
  side: Provenance
): Set<string> {
  const refs = new Set<string>();
  for (const group of scan.groups.values()) {
    const kind = transcriptKindForGroup(group);
    const remap = side === 'local' && conflicts.has(group.key) && group.kind !== 'plan';
    refs.add(`${kind}:${remap ? `${LOCAL_CONFLICT_PREFIX}${group.refId}` : group.refId}`);
  }
  for (const event of events) {
    if (event.type === 'fs.read' || event.type === 'terminal.created') {
      // Tool fallback items keep local provenance unless a replay ref exists.
      refs.add(`local:${event.eventId}`);
    }
  }
  return refs;
}

/**
 * Builds the session projection for an imported session:
 * - only replay events from the latest `replayEventPrefix` snapshot are used
 *   (older snapshots stay append-only in SQLite but never leak into the view),
 * - local / acp_live increments not present in the vendor snapshot are kept
 *   and appended after the snapshot,
 * - identical local copies of vendor items are absorbed,
 * - same logical id with different content keeps both, labelled
 *   `厂商记录` / `本工具记录`.
 */
export function buildImportedSessionProjection(
  sessionId: string,
  events: readonly SessionEventEnvelope[],
  replayEventPrefix: string | null
): SessionProjectionState {
  if (!replayEventPrefix) {
    return reduceSessionEvents(sessionId, events);
  }

  const scoped = events.filter((event) => event.sessionId === sessionId);
  const replayEvents = scoped
    .filter((event) => event.origin === 'acp_replay' && event.eventId.startsWith(replayEventPrefix))
    .slice()
    .sort((left, right) => left.seq - right.seq || left.eventId.localeCompare(right.eventId));
  const incrementEvents = scoped
    .filter((event) => event.origin !== 'acp_replay')
    .slice()
    .sort((left, right) => left.seq - right.seq || left.eventId.localeCompare(right.eventId));

  const replayScan = scanGroups(replayEvents);
  const incrementScan = scanGroups(incrementEvents);
  const conflicts = new Set<string>();
  const absorbedEventIds = new Set<string>();

  for (const [key] of incrementScan.groups) {
    const vendor = replayScan.groups.get(key);
    if (!vendor) continue;
    if (replayScan.fingerprints.get(key) === incrementScan.fingerprints.get(key)) {
      for (const [eventId, eventKey] of incrementScan.eventKeys) {
        if (eventKey === key) absorbedEventIds.add(eventId);
      }
    } else {
      conflicts.add(key);
    }
  }

  const replayTransformed: SessionEventEnvelope[] = replayEvents.map((event, index) => ({
    ...event,
    seq: index + 1
  }));

  const keptIncrements = incrementEvents.filter((event) => !absorbedEventIds.has(event.eventId));
  const incrementTransformed: SessionEventEnvelope[] = keptIncrements.map((event, index) => {
    const key = incrementScan.eventKeys.get(event.eventId);
    const payload = key !== undefined && conflicts.has(key) ? remapConflictPayload(event) : event.payload;
    return { ...event, seq: replayTransformed.length + index + 1, payload };
  });

  const state = reduceSessionEvents(sessionId, [...replayTransformed, ...incrementTransformed]);

  const vendorRefs = collectTranscriptRefs(replayScan, replayEvents, conflicts, 'vendor');
  const localRefs = collectTranscriptRefs(incrementScan, keptIncrements, conflicts, 'local');
  const conflictVendorRefs = new Set<string>();
  const conflictLocalRefs = new Set<string>();
  for (const key of conflicts) {
    const vendorGroup = replayScan.groups.get(key);
    if (!vendorGroup || vendorGroup.kind === 'plan') continue;
    const kind = transcriptKindForGroup(vendorGroup);
    conflictVendorRefs.add(`${kind}:${vendorGroup.refId}`);
    conflictLocalRefs.add(`${kind}:${LOCAL_CONFLICT_PREFIX}${vendorGroup.refId}`);
  }

  const vendorUnknownRefs = new Set<string>();
  for (const event of replayEvents) {
    if (event.type === 'session.unknown_update') {
      vendorUnknownRefs.add(`unsupported_update:unknown:${event.eventId}`);
    }
  }

  let lastPlanOrigin: SessionEventEnvelope['origin'] | null = null;
  for (const event of [...replayTransformed, ...incrementTransformed]) {
    if (event.type === 'plan.updated') lastPlanOrigin = event.origin;
  }

  const transcriptItems = state.transcriptItems.map((item): TranscriptItemProjection => {
    const refKey = `${item.kind}:${item.refId}`;
    let provenance: Provenance = 'local';
    let conflict = false;
    if (conflictLocalRefs.has(refKey)) {
      provenance = 'local';
      conflict = true;
    } else if (conflictVendorRefs.has(refKey)) {
      provenance = 'vendor';
      conflict = true;
    } else if (item.kind === 'plan') {
      provenance = lastPlanOrigin === 'acp_replay' ? 'vendor' : 'local';
    } else if (item.kind === 'unsupported_update') {
      provenance = vendorUnknownRefs.has(refKey) ? 'vendor' : 'local';
    } else if (vendorRefs.has(refKey)) {
      provenance = 'vendor';
    } else if (localRefs.has(refKey)) {
      provenance = 'local';
    }

    const data: Record<string, unknown> = {
      ...item.data,
      provenance,
      sourceLabel: provenance === 'vendor' ? VENDOR_SOURCE_LABEL : LOCAL_SOURCE_LABEL
    };
    if (provenance === 'vendor') data['untrusted'] = true;
    if (conflict) data['conflict'] = true;
    return { ...item, data };
  });

  return { ...state, transcriptItems };
}
