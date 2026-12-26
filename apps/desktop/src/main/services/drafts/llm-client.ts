import {
  LLM_DEFAULT_TIMEOUT_MS,
  extractJsonObject,
  llmDraftOutputSchema,
  type DraftContext,
  type DraftProjectOption,
  type LlmDraftOutput,
  type LlmStatus
} from '@cotask/core';

export const LLM_PROVIDER_NAME = 'openai-compatible';

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  provider: string;
}

export interface DraftLlmCallMeta {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  stopReason: string | null;
  model: string;
}

export type DraftLlmCallResult =
  | { ok: true; output: LlmDraftOutput; meta: DraftLlmCallMeta; durationMs: number }
  | { ok: false; reason: string; meta: DraftLlmCallMeta; durationMs: number };

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function parseTimeout(raw: string | undefined): number {
  if (!raw) return LLM_DEFAULT_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isFinite(value)) return LLM_DEFAULT_TIMEOUT_MS;
  return Math.min(30_000, Math.max(100, Math.round(value)));
}

function parseBaseUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

export function readLlmConfigFromEnv(env: Record<string, string | undefined> = process.env): LlmConfig | null {
  const baseUrl = parseBaseUrl(env['COTASK_LLM_BASE_URL']);
  const apiKey = env['COTASK_LLM_API_KEY']?.trim() ?? '';
  const model = env['COTASK_LLM_MODEL']?.trim() ?? '';
  if (!baseUrl || apiKey.length === 0 || model.length === 0) return null;
  return {
    baseUrl,
    apiKey,
    model,
    timeoutMs: parseTimeout(env['COTASK_LLM_TIMEOUT_MS']),
    provider: LLM_PROVIDER_NAME
  };
}

export function llmStatusFromConfig(config: LlmConfig | null): LlmStatus {
  if (!config) {
    return {
      configured: false,
      provider: null,
      model: null,
      endpointHost: null,
      timeoutMs: LLM_DEFAULT_TIMEOUT_MS
    };
  }
  let endpointHost: string | null;
  try {
    endpointHost = new URL(config.baseUrl).host;
  } catch {
    endpointHost = null;
  }
  return {
    configured: true,
    provider: config.provider,
    model: config.model,
    endpointHost,
    timeoutMs: config.timeoutMs
  };
}

const SYSTEM_PROMPT = [
  '你是 CoTask 的任务草稿解析器。请把用户的一句话解析为单个任务草稿，只输出一个 JSON 对象，不要输出解释或 Markdown。',
  'JSON 字段：title（字符串，必填）、description（字符串或 null）、priority（low/medium/high）、dueAt（ISO 8601 字符串或 null）、',
  'projectId（必须来自输入 projects 的 id，否则 null）、suggestedAgentId（必须来自输入 agents 的 id，否则 null）、',
  'acceptanceCriteria（字符串数组）、subtasks（字符串数组）、confidence（high/medium/low）、hints（字符串数组）。',
  '只使用输入提供的项目与智能体，不要编造 id。时间基于输入的 currentTime 与 timezone 推断。'
].join('');

export interface DraftLlmPayload {
  text: string;
  currentTime: string;
  timezone: string;
  projects: DraftProjectOption[];
  agents: Array<{ id: string; name: string; description: string | null }>;
}

export function buildDraftLlmPayload(
  raw: string,
  context: DraftContext,
  now: Date = context.now ?? new Date()
): DraftLlmPayload {
  let timezone: string;
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    timezone = 'UTC';
  }
  return {
    text: raw,
    currentTime: now.toISOString(),
    timezone,
    projects: context.projects.map((project) => ({ id: project.id, name: project.name })),
    agents: context.agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      description: agent.description ?? null
    }))
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readToken(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

function emptyMeta(config: LlmConfig): DraftLlmCallMeta {
  return { inputTokens: null, outputTokens: null, totalTokens: null, stopReason: null, model: config.model };
}

/**
 * Calls the user-configured OpenAI-compatible chat completions endpoint and
 * parses a TaskDraft JSON object. Never includes credentials in returned errors.
 */
export async function requestDraftCompletion(
  config: LlmConfig,
  raw: string,
  context: DraftContext,
  options: { fetchImpl?: FetchLike; now?: Date } = {}
): Promise<DraftLlmCallResult> {
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const startedAt = Date.now();
  const payload = buildDraftLlmPayload(raw, context, options.now);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, config.timeoutMs);

  const fail = (reason: string, meta: DraftLlmCallMeta = emptyMeta(config)): DraftLlmCallResult => ({
    ok: false,
    reason,
    meta,
    durationMs: Math.max(0, Date.now() - startedAt)
  });

  try {
    const response = await fetchImpl(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: JSON.stringify(payload) }
        ]
      }),
      signal: controller.signal
    });

    let bodyText = '';
    try {
      bodyText = await response.text();
    } catch {
      if (timedOut) return fail(`模型请求超时（${config.timeoutMs}ms）`);
      return fail('模型响应读取失败');
    }

    if (!response.ok) {
      return fail(`模型服务返回 HTTP ${response.status}`);
    }

    let responseJson: unknown;
    try {
      responseJson = JSON.parse(bodyText);
    } catch {
      return fail('模型响应不是合法 JSON');
    }
    const meta = emptyMeta(config);
    if (!isRecord(responseJson)) {
      return fail('模型响应格式无效', meta);
    }
    if (typeof responseJson['model'] === 'string' && responseJson['model'].length > 0) {
      meta.model = responseJson['model'];
    }
    const usage = responseJson['usage'];
    if (isRecord(usage)) {
      meta.inputTokens = readToken(usage['prompt_tokens'] ?? usage['input_tokens']);
      meta.outputTokens = readToken(usage['completion_tokens'] ?? usage['output_tokens']);
      meta.totalTokens =
        readToken(usage['total_tokens']) ??
        (meta.inputTokens !== null || meta.outputTokens !== null
          ? (meta.inputTokens ?? 0) + (meta.outputTokens ?? 0)
          : null);
    }
    const choices = responseJson['choices'];
    if (!Array.isArray(choices) || choices.length === 0 || !isRecord(choices[0])) {
      return fail('模型响应缺少 choices', meta);
    }
    const finishReason = choices[0]['finish_reason'];
    if (typeof finishReason === 'string') meta.stopReason = finishReason;
    const message = choices[0]['message'];
    const content = isRecord(message) ? message['content'] : undefined;
    if (typeof content !== 'string' || content.trim().length === 0) {
      return fail('模型返回内容为空', meta);
    }

    let parsedJson: unknown;
    try {
      parsedJson = extractJsonObject(content);
    } catch (error) {
      return fail(error instanceof Error ? error.message : '模型返回内容不是合法 JSON', meta);
    }
    const parsed = llmDraftOutputSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return fail('模型返回内容不符合草稿格式', meta);
    }
    return {
      ok: true,
      output: parsed.data,
      meta,
      durationMs: Math.max(0, Date.now() - startedAt)
    };
  } catch (error) {
    if (timedOut) {
      return fail(`模型请求超时（${config.timeoutMs}ms）`);
    }
    const name = error instanceof Error ? error.name : '';
    if (name === 'AbortError') {
      return fail('模型请求已取消');
    }
    return fail('模型服务不可达');
  } finally {
    clearTimeout(timer);
  }
}
