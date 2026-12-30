import { randomUUID } from 'node:crypto';
import type { AcpNormalizedUpdate } from '@cotask/acp-host';
import {
  AGENT_COMMAND_DESCRIPTION_MAX_LENGTH,
  AGENT_COMMAND_HINT_MAX_LENGTH,
  AGENT_COMMAND_NAME_MAX_LENGTH,
  AGENT_COMMANDS_MAX_COUNT,
  type AgentCommand,
  type SessionAttachmentMeta,
  type SessionEventInput
} from '@cotask/core';
import { redactSensitive } from './redact';

function uniqueFallbackId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function defined(record: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Normalizes ACP `availableCommands` payloads into agent commands.
 * ACP names may carry a leading slash; CoTask stores them without one.
 */
export function normalizeAvailableCommands(rawList: unknown): AgentCommand[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const commands: AgentCommand[] = [];
  for (const entry of rawList) {
    if (commands.length >= AGENT_COMMANDS_MAX_COUNT) break;
    const record = recordOf(entry);
    if (!record) continue;
    const rawName =
      typeof record['name'] === 'string'
        ? record['name']
        : typeof record['command'] === 'string'
          ? record['command']
          : typeof record['id'] === 'string'
            ? record['id']
            : '';
    const name = trimmedString(rawName).replace(/^\/+/, '').trim().slice(0, AGENT_COMMAND_NAME_MAX_LENGTH);
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const description = trimmedString(record['description']).slice(0, AGENT_COMMAND_DESCRIPTION_MAX_LENGTH);
    const input = recordOf(record['input']);
    const hint = (trimmedString(record['inputHint']) || (input ? trimmedString(input['hint']) : '')).slice(
      0,
      AGENT_COMMAND_HINT_MAX_LENGTH
    );
    commands.push({
      name,
      description: description.length > 0 ? description : null,
      inputHint: hint.length > 0 ? hint : null
    });
  }
  return commands;
}

/**
 * Maps normalized ACP session updates into persisted CoTask session events.
 * Raw tool payloads are redacted before hitting the event log.
 */
export class AcpEventMapper {
  private readonly messageIds = new Set<string>();
  private readonly thoughtIds = new Set<string>();
  private readonly activeToolCallIds = new Set<string>();
  private fallbackMessageId = uniqueFallbackId('agent-message');
  private fallbackThoughtId = uniqueFallbackId('agent-thought');
  private fallbackUserId = uniqueFallbackId('user-message');
  private lastFallbackChannel: 'message' | 'thought' | null = null;
  private turnHadAssistantContent = false;
  private readonly origin;
  private readonly attribution: { agentId: string; agentName: string } | null;

  constructor(
    origin: 'acp_live' | 'acp_replay' = 'acp_live',
    attribution: { agentId: string; agentName: string } | null = null
  ) {
    this.origin = origin;
    this.attribution = attribution;
  }

  private attributed<T extends Record<string, unknown>>(payload: T): T {
    if (!this.attribution) return payload;
    return { ...payload, agentId: this.attribution.agentId, agentName: this.attribution.agentName };
  }

  private rotateFallbackIds(): void {
    this.fallbackMessageId = uniqueFallbackId('agent-message');
    this.fallbackThoughtId = uniqueFallbackId('agent-thought');
    this.fallbackUserId = uniqueFallbackId('user-message');
  }

  mapUpdate(update: AcpNormalizedUpdate): SessionEventInput[] {
    switch (update.kind) {
      case 'agent_message_chunk': {
        if (!update.text) return [];
        if (this.lastFallbackChannel === 'thought') {
          this.fallbackThoughtId = uniqueFallbackId('agent-thought');
        }
        this.lastFallbackChannel = 'message';
        this.turnHadAssistantContent = true;
        const messageId = update.messageId ?? this.fallbackMessageId;
        this.messageIds.add(messageId);
        return [
          {
            origin: this.origin,
            type: 'message.delta',
            payload: this.attributed({ role: 'agent', messageId, delta: update.text })
          }
        ];
      }
      case 'user_message_chunk': {
        if (!update.text) return [];
        if (this.turnHadAssistantContent) {
          this.rotateFallbackIds();
          this.turnHadAssistantContent = false;
          this.lastFallbackChannel = null;
        }
        const messageId = update.messageId ?? this.fallbackUserId;
        this.messageIds.add(messageId);
        return [
          {
            origin: this.origin,
            type: 'message.delta',
            payload: { role: 'user', messageId, delta: update.text }
          }
        ];
      }
      case 'agent_thought_chunk': {
        if (!update.text) return [];
        if (this.lastFallbackChannel === 'message') {
          this.fallbackMessageId = uniqueFallbackId('agent-message');
        }
        this.lastFallbackChannel = 'thought';
        this.turnHadAssistantContent = true;
        const messageId = update.messageId ?? this.fallbackThoughtId;
        this.thoughtIds.add(messageId);
        return [
          {
            origin: this.origin,
            type: 'thought.delta',
            payload: this.attributed({ messageId, delta: update.text })
          }
        ];
      }
      case 'tool_call':
      case 'tool_call_update': {
        if (!update.toolCallId) return [];
        this.rotateFallbackIds();
        this.lastFallbackChannel = null;
        this.turnHadAssistantContent = true;
        const status = typeof update.status === 'string' ? update.status.toLowerCase() : '';
        if (status === 'completed' || status === 'failed' || status === 'cancelled') {
          this.activeToolCallIds.delete(update.toolCallId);
        } else {
          this.activeToolCallIds.add(update.toolCallId);
        }
        return [
          {
            origin: this.origin,
            type: 'tool_call.upsert',
            payload: this.attributed(defined({
              toolCallId: update.toolCallId,
              title: update.title ?? undefined,
              name: update.name ?? undefined,
              kind: update.toolKind ?? undefined,
              status: update.status ?? undefined,
              rawInput: update.rawInput === undefined ? undefined : redactSensitive(update.rawInput),
              rawOutput: update.rawOutput === undefined ? undefined : redactSensitive(update.rawOutput),
              content: update.content ?? undefined,
              locations: update.locations ?? undefined
            }))
          }
        ];
      }
      case 'plan': {
        return [
          {
            origin: this.origin,
            type: 'plan.updated',
            payload: this.attributed({
              entries: update.entries.map((entry) =>
                defined({ content: entry.content, status: entry.status ?? undefined, priority: entry.priority ?? undefined })
              )
            })
          }
        ];
      }
      case 'available_commands_update': {
        return [
          {
            origin: this.origin,
            type: 'session.commands_updated',
            payload: this.attributed({ commands: normalizeAvailableCommands(update.availableCommands) })
          }
        ];
      }
      case 'usage_update': {
        const cost =
          update.cost && update.cost.currency.length > 0
            ? { amount: update.cost.amount, currency: update.cost.currency }
            : undefined;
        return [
          {
            origin: this.origin,
            type: 'usage.updated',
            payload: this.attributed(defined({ used: update.used, size: update.size, cost }))
          }
        ];
      }
      default: {
        if (update.kind === 'unknown' && update.sessionUpdate === 'session_info_update') {
          const raw =
            typeof update.raw === 'object' && update.raw !== null && !Array.isArray(update.raw)
              ? (update.raw as Record<string, unknown>)
              : {};
          const payload: { title?: string | null; updatedAt?: string | null } = {};
          if (typeof raw['title'] === 'string' || raw['title'] === null) {
            payload.title = raw['title'] as string | null;
          }
          if (typeof raw['updatedAt'] === 'string' || raw['updatedAt'] === null) {
            payload.updatedAt = raw['updatedAt'] as string | null;
          }
          if (payload.title === undefined && payload.updatedAt === undefined) return [];
          return [{ origin: this.origin, type: 'session.info_updated', payload }];
        }
        if (update.kind === 'unknown') {
          return [
            {
              origin: this.origin,
              type: 'session.unknown_update',
              payload: { sessionUpdate: update.sessionUpdate, raw: update.raw ?? null }
            }
          ];
        }
        return [];
      }
    }
  }

  completeTurn(
    stopReason: string | null,
    durationMs: number | null,
    options: {
      turnId?: string | null;
      tokenSummary?:
        | {
            input: number;
            output: number;
            cacheRead: number;
            cacheWrite: number;
            thought: number;
            total: number;
            model: string | null;
          }
        | null;
    } = {}
  ): SessionEventInput[] {
    const events: SessionEventInput[] = [];
    for (const messageId of this.messageIds) {
      events.push({
        origin: this.origin,
        type: 'message.completed',
        payload: this.attributed(defined({ role: 'agent', messageId, stopReason: stopReason ?? undefined }))
      });
    }
    for (const messageId of this.thoughtIds) {
      events.push({
        origin: this.origin,
        type: 'thought.completed',
        payload: this.attributed({ messageId })
      });
    }
    for (const toolCallId of this.activeToolCallIds) {
      events.push({
        origin: this.origin,
        type: 'tool_call.upsert',
        payload: this.attributed({
          toolCallId,
          status: 'failed',
          rawOutput: '工具调用未返回结果（回合已结束）'
        })
      });
    }
    events.push({
      origin: this.origin,
      type: 'turn.completed',
      payload: this.attributed(
        defined({
          turnId: options.turnId ?? undefined,
          stopReason: stopReason ?? undefined,
          durationMs: durationMs === null ? undefined : Math.max(0, durationMs),
          tokenSummary: options.tokenSummary ?? undefined
        })
      )
    });
    this.messageIds.clear();
    this.thoughtIds.clear();
    this.activeToolCallIds.clear();
    this.rotateFallbackIds();
    this.lastFallbackChannel = null;
    this.turnHadAssistantContent = false;
    return events;
  }

  userMessage(text: string, attachments: readonly SessionAttachmentMeta[] = []): SessionEventInput {
    return {
      origin: this.origin,
      type: 'message.completed',
      payload: defined({
        role: 'user',
        messageId: `user-${randomUUID()}`,
        text,
        ...(attachments.length > 0
          ? {
              attachments: attachments.map((attachment) =>
                defined({
                  kind: attachment.kind,
                  name: attachment.name,
                  mimeType: attachment.mimeType,
                  size: attachment.size,
                  preview: attachment.preview,
                  textPreview: attachment.textPreview
                })
              )
            }
          : {})
      })
    };
  }
}
