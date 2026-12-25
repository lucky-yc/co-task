import { performance } from 'node:perf_hooks';
import {
  AppError,
  buildFallbackDraft,
  captureCreatedBy,
  captureSourceRef,
  mergeLlmDraft,
  uuidv7,
  type DraftAgentOption,
  type DraftContext,
  type DraftCreateTaskInput,
  type DraftCreateTaskOutput,
  type DraftLlmStatus,
  type DraftParseInput,
  type DraftParseOutput,
  type DraftProjectOption,
  type LlmStatus,
  type TaskCaptureMethod,
  type TaskDto,
  type TaskDraft
} from '@cotast/core';
import {
  llmStatusFromConfig,
  requestDraftCompletion,
  type DraftLlmCallResult,
  type FetchLike,
  type LlmConfig
} from './llm-client';

export interface DraftUsageRecord {
  status: DraftLlmStatus;
  provider: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  durationMs: number;
  stopReason: string | null;
  raw: Record<string, unknown>;
}

export interface DraftTaskCreatePayload {
  draft: TaskDraft;
  description: string | null;
  projectId: string | null;
  assigneeAgentId: string | null;
  sourceType: 'manual' | 'nl';
  createdBy: Record<string, unknown>;
  sourceRef: Record<string, unknown>;
}

export interface DraftServiceDeps {
  workspaceId: string;
  llmConfig: LlmConfig | null;
  getProjects(): DraftProjectOption[];
  getAgents(): DraftAgentOption[];
  getTask(taskId: string): TaskDto | null;
  createTask(payload: DraftTaskCreatePayload): TaskDto;
  getSetting(key: string): unknown;
  setSetting(key: string, value: unknown): void;
  recordUsage(record: DraftUsageRecord): string | null;
  fetchImpl?: FetchLike;
  now?: () => Date;
}

const MAX_LLM_MESSAGE_LENGTH = 300;
const IDEMPOTENCY_KEY_PREFIX = 'draft.create';

function truncateMessage(message: string): string {
  return message.length > MAX_LLM_MESSAGE_LENGTH ? `${message.slice(0, MAX_LLM_MESSAGE_LENGTH - 1)}…` : message;
}

function buildDescription(draft: TaskDraft): string | null {
  const parts: string[] = [];
  if (draft.description && draft.description.trim().length > 0) {
    parts.push(draft.description.trim());
  }
  if (draft.subtasks.length > 0) {
    parts.push(`子任务：\n${draft.subtasks.map((item) => `- ${item}`).join('\n')}`);
  }
  return parts.length > 0 ? parts.join('\n\n') : null;
}

export class DraftService {
  private readonly deps: DraftServiceDeps;
  private readonly now: () => Date;

  constructor(deps: DraftServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? ((): Date => new Date());
  }

  getStatus(): LlmStatus {
    return llmStatusFromConfig(this.deps.llmConfig);
  }

  private buildContext(): DraftContext {
    return {
      projects: this.deps.getProjects(),
      agents: this.deps.getAgents(),
      now: this.now()
    };
  }

  private safeRecordUsage(record: DraftUsageRecord): string | null {
    try {
      return this.deps.recordUsage(record);
    } catch {
      return null;
    }
  }

  private recordSkipped(reason: string): string | null {
    return this.safeRecordUsage({
      status: 'skipped',
      provider: this.deps.llmConfig?.provider ?? null,
      model: this.deps.llmConfig?.model ?? null,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      durationMs: 0,
      stopReason: null,
      raw: { purpose: 'task_draft', llmStatus: 'skipped', reason }
    });
  }

  private recordFailed(result: Extract<DraftLlmCallResult, { ok: false }>, reason: string): string | null {
    return this.safeRecordUsage({
      status: 'failed',
      provider: this.deps.llmConfig?.provider ?? null,
      model: result.meta.model,
      inputTokens: result.meta.inputTokens,
      outputTokens: result.meta.outputTokens,
      totalTokens: result.meta.totalTokens,
      durationMs: result.durationMs,
      stopReason: result.meta.stopReason,
      raw: { purpose: 'task_draft', llmStatus: 'failed', reason }
    });
  }

  private recordOk(result: Extract<DraftLlmCallResult, { ok: true }>): string | null {
    return this.safeRecordUsage({
      status: 'ok',
      provider: this.deps.llmConfig?.provider ?? null,
      model: result.meta.model,
      inputTokens: result.meta.inputTokens,
      outputTokens: result.meta.outputTokens,
      totalTokens: result.meta.totalTokens,
      durationMs: result.durationMs,
      stopReason: result.meta.stopReason,
      raw: { purpose: 'task_draft', llmStatus: 'ok' }
    });
  }

  async parse(input: DraftParseInput): Promise<DraftParseOutput> {
    const raw = input.text.trim();
    const context = this.buildContext();
    const mode = input.mode ?? 'auto';

    if (mode === 'local') {
      const usageId = this.recordSkipped('local_mode');
      const draft = buildFallbackDraft(raw, context, { status: 'skipped', message: '已使用本地规则草稿' });
      return { draft, usageId };
    }

    const config = this.deps.llmConfig;
    if (!config) {
      const usageId = this.recordSkipped('not_configured');
      const draft = buildFallbackDraft(raw, context, {
        status: 'skipped',
        message: '未配置模型，已使用本地规则草稿'
      });
      return { draft, usageId };
    }

    const startedAt = performance.now();
    let result: DraftLlmCallResult;
    try {
      result = await requestDraftCompletion(config, raw, context, {
        ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
        now: this.now()
      });
    } catch {
      result = {
        ok: false,
        reason: '模型调用异常',
        meta: { inputTokens: null, outputTokens: null, totalTokens: null, stopReason: null, model: config.model },
        durationMs: Math.round(performance.now() - startedAt)
      };
    }

    if (result.ok) {
      const usageId = this.recordOk(result);
      return { draft: mergeLlmDraft(raw, context, result.output), usageId };
    }

    const usageId = this.recordFailed(result, result.reason);
    const message = truncateMessage(`模型调用失败（${result.reason}），已使用本地规则草稿`);
    const draft = buildFallbackDraft(raw, context, { status: 'failed', message });
    return { draft, usageId };
  }

  private idempotencySettingKey(idempotencyKey: string): string {
    return `${IDEMPOTENCY_KEY_PREFIX}.${this.deps.workspaceId}.${idempotencyKey}`;
  }

  private findIdempotentTask(idempotencyKey: string): TaskDto | null {
    const stored = this.deps.getSetting(this.idempotencySettingKey(idempotencyKey));
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return null;
    const taskId = (stored as Record<string, unknown>)['taskId'];
    if (typeof taskId !== 'string' || taskId.length === 0) return null;
    const task = this.deps.getTask(taskId);
    return task && task.workspaceId === this.deps.workspaceId ? task : null;
  }

  createTask(input: DraftCreateTaskInput): DraftCreateTaskOutput {
    const existing = this.findIdempotentTask(input.idempotencyKey);
    if (existing) {
      return { task: existing, created: false };
    }

    const { draft } = input;
    const captureMethod: TaskCaptureMethod = input.captureMethod ?? 'nl';
    const projectIds = new Set(this.deps.getProjects().map((project) => project.id));
    const agentIds = new Set(this.deps.getAgents().map((agent) => agent.id));
    const projectId = draft.projectId && projectIds.has(draft.projectId) ? draft.projectId : null;
    const assigneeAgentId =
      draft.suggestedAgentId && agentIds.has(draft.suggestedAgentId) ? draft.suggestedAgentId : null;
    const draftId = uuidv7(this.now().getTime());
    const sourceRef = captureSourceRef(captureMethod, {
      draftId,
      llmSource: draft.source,
      ...(draft.subtasks.length > 0 ? { subtasks: draft.subtasks } : {})
    });
    const payload: DraftTaskCreatePayload = {
      draft,
      description: buildDescription(draft),
      projectId,
      assigneeAgentId,
      sourceType: captureMethod === 'manual' ? 'manual' : 'nl',
      createdBy: captureCreatedBy(captureMethod),
      sourceRef
    };
    const task = this.deps.createTask(payload);
    if (task.workspaceId !== this.deps.workspaceId) {
      throw new AppError('INTERNAL', '任务创建工作区不一致');
    }
    try {
      this.deps.setSetting(this.idempotencySettingKey(input.idempotencyKey), { taskId: task.id });
    } catch {
      // The task is already created; a failed mapping write must not turn success into an error.
    }
    return { task, created: true };
  }
}
