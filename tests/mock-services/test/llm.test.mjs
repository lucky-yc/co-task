import { afterAll, describe, expect, it } from 'vitest';
import { request, startServices, stopAllServices } from './helpers.mjs';

afterAll(stopAllServices);

const LLM_URL = (base) => `${base}/llm/v1/chat/completions`;
const authHeaders = (key = 'llm-valid-key') => ({ Authorization: `Bearer ${key}` });

const EXPECTED_CONTENT = JSON.stringify({
  title: '整理本周评审待办',
  description: '由 mock LLM 生成的草稿',
  priority: 'medium'
});

describe('LLM /llm/v1/chat/completions', () => {
  it('returns a deterministic chat completion echoing the requested model', async () => {
    const { url } = await startServices();
    const { status, body } = await request(LLM_URL(url), {
      method: 'POST',
      headers: authHeaders(),
      body: {
        model: 'qwen-max',
        messages: [{ role: 'user', content: '把本周评审整理成待办' }]
      }
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      id: 'chatcmpl-mock-1',
      object: 'chat.completion',
      created: 1798761600,
      model: 'qwen-max',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: EXPECTED_CONTENT },
          finish_reason: 'stop'
        }
      ],
      usage: { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 }
    });
    expect(JSON.parse(body.choices[0].message.content)).toEqual({
      title: '整理本周评审待办',
      description: '由 mock LLM 生成的草稿',
      priority: 'medium'
    });

    // Same request -> byte-identical response.
    const again = await request(LLM_URL(url), {
      method: 'POST',
      headers: authHeaders(),
      body: {
        model: 'qwen-max',
        messages: [{ role: 'user', content: '把本周评审整理成待办' }]
      }
    });
    expect(again.text).toBe(JSON.stringify(body));
  });

  it('defaults model to mock-model when omitted', async () => {
    const { url } = await startServices();
    const { status, body } = await request(LLM_URL(url), {
      method: 'POST',
      headers: authHeaders(),
      body: { messages: [{ role: 'user', content: 'hi' }] }
    });
    expect(status).toBe(200);
    expect(body.model).toBe('mock-model');
    expect(body.choices[0].message.content).toBe(EXPECTED_CONTENT);
  });

  it('returns 401 for invalid or missing API keys', async () => {
    const { url } = await startServices();
    const cases = [
      {},
      { Authorization: 'Bearer wrong-key' },
      { Authorization: 'Bearer llm-valid-key-2' },
      { Authorization: 'llm-valid-key' }
    ];
    for (const headers of cases.slice(0, 3)) {
      const { status, body } = await request(LLM_URL(url), {
        method: 'POST',
        headers,
        body: { messages: [] }
      });
      expect(status, JSON.stringify(headers)).toBe(401);
      expect(body, JSON.stringify(headers)).toEqual({
        error: { message: 'invalid api key', type: 'invalid_request_error' }
      });
    }
    // Scheme-less Authorization header is rejected too.
    const schemeLess = await request(LLM_URL(url), {
      method: 'POST',
      headers: cases[3],
      body: { messages: [] }
    });
    expect(schemeLess.status).toBe(401);
  });

  it('returns 400 for malformed JSON bodies when the key is valid', async () => {
    const { url } = await startServices();
    const badJson = await request(LLM_URL(url), {
      method: 'POST',
      headers: authHeaders(),
      body: '{not-json'
    });
    expect(badJson.status).toBe(400);
    expect(badJson.body).toEqual({ error: 'invalid_json' });

    const empty = await request(LLM_URL(url), { method: 'POST', headers: authHeaders() });
    expect(empty.status).toBe(400);

    const arrayBody = await request(LLM_URL(url), {
      method: 'POST',
      headers: authHeaders(),
      body: []
    });
    expect(arrayBody.status).toBe(400);
    expect(arrayBody.body.error.type).toBe('invalid_request_error');
  });

  it('rejects non-POST methods with JSON 405', async () => {
    const { url } = await startServices();
    const { status, body } = await request(LLM_URL(url));
    expect(status).toBe(405);
    expect(body).toEqual({ error: 'method_not_allowed', allow: 'POST' });
  });
});
