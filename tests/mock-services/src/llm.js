import {
  bearerToken,
  bodyErrorResponse,
  methodNotAllowed,
  readJsonBody,
  sendJson
} from './http.js';

export const LLM_VALID_KEY = 'llm-valid-key';
export const LLM_DEFAULT_MODEL = 'mock-model';
export const LLM_CREATED = 1798761600; // 2027-01-01T00:00:00Z (fixed)
export const LLM_CONTENT = JSON.stringify({
  title: '整理本周评审待办',
  description: '由 mock LLM 生成的草稿',
  priority: 'medium'
});

/**
 * POST /llm/v1/chat/completions
 * Header: Authorization: Bearer llm-valid-key
 * Body: { model?, messages: [...] } — messages are not interpreted.
 */
export async function handleLlmChatCompletions(req, res) {
  if (req.method !== 'POST') {
    return methodNotAllowed(res, 'POST');
  }

  let body = null;
  let bodyError = null;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    bodyError = error;
  }

  const token = bearerToken(req);
  if (token !== LLM_VALID_KEY) {
    return sendJson(res, 401, {
      error: { message: 'invalid api key', type: 'invalid_request_error' }
    });
  }
  if (bodyError) {
    return bodyErrorResponse(res, bodyError);
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return sendJson(res, 400, {
      error: { message: 'request body must be a JSON object', type: 'invalid_request_error' }
    });
  }

  const model =
    typeof body.model === 'string' && body.model.length > 0 ? body.model : LLM_DEFAULT_MODEL;

  return sendJson(res, 200, {
    id: 'chatcmpl-mock-1',
    object: 'chat.completion',
    created: LLM_CREATED,
    model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: LLM_CONTENT },
        finish_reason: 'stop'
      }
    ],
    usage: { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 }
  });
}
