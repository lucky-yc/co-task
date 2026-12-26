import { describe, expect, it } from 'vitest';
import {
  buildDraftLlmPayload,
  llmStatusFromConfig,
  readLlmConfigFromEnv,
  requestDraftCompletion,
  type FetchLike,
  type LlmConfig
} from '../../src/main/services/drafts/llm-client';
import type { DraftContext } from '@cotask/core';

const config: LlmConfig = {
  baseUrl: 'http://127.0.0.1:4310/llm/v1',
  apiKey: 'llm-valid-key',
  model: 'mock-model',
  timeoutMs: 4000,
  provider: 'openai-compatible'
};

const context: DraftContext = {
  projects: [{ id: 'proj_default', name: '默认项目' }],
  agents: [{ id: 'agent_mock', name: 'Mock 助手', description: '测试智能体' }],
  now: new Date('2026-12-25T02:00:00.000Z')
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

function completion(content: string, usage = { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 }): Response {
  return jsonResponse({
    id: 'chatcmpl-test',
    model: 'mock-model',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage
  });
}

describe('llm-client config and payload', () => {
  it('reads configuration only when base URL, key and model are present', () => {
    expect(readLlmConfigFromEnv({})).toBeNull();
    expect(readLlmConfigFromEnv({ COTASK_LLM_BASE_URL: 'not-a-url', COTASK_LLM_API_KEY: 'k', COTASK_LLM_MODEL: 'm' })).toBeNull();
    expect(readLlmConfigFromEnv({ COTASK_LLM_BASE_URL: 'file:///tmp/llm', COTASK_LLM_API_KEY: 'k', COTASK_LLM_MODEL: 'm' })).toBeNull();
    const parsed = readLlmConfigFromEnv({
      COTASK_LLM_BASE_URL: 'http://127.0.0.1:4310/llm/v1/',
      COTASK_LLM_API_KEY: ' secret-key ',
      COTASK_LLM_MODEL: 'mock-model',
      COTASK_LLM_TIMEOUT_MS: '250'
    });
    expect(parsed).toEqual({
      baseUrl: 'http://127.0.0.1:4310/llm/v1',
      apiKey: 'secret-key',
      model: 'mock-model',
      timeoutMs: 250,
      provider: 'openai-compatible'
    });
    expect(readLlmConfigFromEnv({
      COTASK_LLM_BASE_URL: 'http://127.0.0.1:4310/llm/v1',
      COTASK_LLM_API_KEY: 'k',
      COTASK_LLM_MODEL: 'm',
      COTASK_LLM_TIMEOUT_MS: '5'
    })?.timeoutMs).toBe(100);
  });

  it('exposes public status without credentials', () => {
    expect(llmStatusFromConfig(null)).toEqual({
      configured: false,
      provider: null,
      model: null,
      endpointHost: null,
      timeoutMs: 4000
    });
    const status = llmStatusFromConfig(config);
    expect(status).toEqual({
      configured: true,
      provider: 'openai-compatible',
      model: 'mock-model',
      endpointHost: '127.0.0.1:4310',
      timeoutMs: 4000
    });
    expect(JSON.stringify(status)).not.toContain('llm-valid-key');
  });

  it('builds a minimal payload without workspace secrets', () => {
    const payload = buildDraftLlmPayload('明天写周报', context);
    expect(Object.keys(payload).sort()).toEqual(['agents', 'currentTime', 'projects', 'text', 'timezone']);
    expect(payload.text).toBe('明天写周报');
    expect(payload.projects).toEqual([{ id: 'proj_default', name: '默认项目' }]);
    expect(payload.agents).toEqual([{ id: 'agent_mock', name: 'Mock 助手', description: '测试智能体' }]);
  });
});

describe('llm-client request handling', () => {
  it('sends only the minimal context and parses a completion', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fetchImpl: FetchLike = async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return completion(
        JSON.stringify({
          title: '整理本周评审待办',
          description: '由 mock LLM 生成的草稿',
          priority: 'medium',
          dueAt: '2026-12-26T02:00:00.000Z',
          projectId: 'proj_default',
          suggestedAgentId: 'agent_mock',
          acceptanceCriteria: ['有结论'],
          subtasks: ['列清单'],
          confidence: 'high',
          hints: []
        })
      );
    };
    const result = await requestDraftCompletion(config, '明天整理评审待办', context, { fetchImpl });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(capturedUrl).toBe('http://127.0.0.1:4310/llm/v1/chat/completions');
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer llm-valid-key');
    expect(capturedInit?.method).toBe('POST');
    const body = JSON.parse(String(capturedInit?.body)) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.model).toBe('mock-model');
    expect(body.messages).toHaveLength(2);
    const userPayload = JSON.parse(body.messages[1]!.content) as Record<string, unknown>;
    expect(Object.keys(userPayload).sort()).toEqual(['agents', 'currentTime', 'projects', 'text', 'timezone']);
    expect(result.output.title).toBe('整理本周评审待办');
    expect(result.meta).toEqual({
      inputTokens: 42,
      outputTokens: 18,
      totalTokens: 60,
      stopReason: 'stop',
      model: 'mock-model'
    });
  });

  it('maps HTTP failures and invalid content without leaking the API key', async () => {
    const unauthorized = await requestDraftCompletion(config, '任务', context, {
      fetchImpl: async () => jsonResponse({ error: { message: 'invalid api key' } }, 401)
    });
    expect(unauthorized.ok).toBe(false);
    if (!unauthorized.ok) {
      expect(unauthorized.reason).toBe('模型服务返回 HTTP 401');
      expect(unauthorized.reason).not.toContain('llm-valid-key');
    }

    const invalidJson = await requestDraftCompletion(config, '任务', context, {
      fetchImpl: async () => completion('不是 JSON')
    });
    expect(invalidJson.ok).toBe(false);
    if (!invalidJson.ok) expect(invalidJson.reason).toContain('合法 JSON');

    const invalidShape = await requestDraftCompletion(config, '任务', context, {
      fetchImpl: async () => completion(JSON.stringify({ priority: 'urgent' }))
    });
    expect(invalidShape.ok).toBe(false);
    if (!invalidShape.ok) expect(invalidShape.reason).toContain('不符合草稿格式');

    const network = await requestDraftCompletion(config, '任务', context, {
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED');
      }
    });
    expect(network.ok).toBe(false);
    if (!network.ok) expect(network.reason).toBe('模型服务不可达');
  });

  it('aborts a slow request after the configured timeout', async () => {
    const slowFetch: FetchLike = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    const startedAt = Date.now();
    const result = await requestDraftCompletion(
      { ...config, timeoutMs: 100 },
      '慢任务',
      context,
      { fetchImpl: slowFetch }
    );
    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('模型请求超时（100ms）');
  });
});
