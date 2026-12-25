import { clamp, headerValue, methodNotAllowed, parseIntParam, sendJson } from './http.js';

export const ZENTAO_VALID_TOKEN = 'zt-valid-token';
export const ZENTAO_RATE_LIMIT_TOKEN = 'rate-limit-token';
export const ZENTAO_SCHEMA_ERROR_TOKEN = 'schema-error-token';

/**
 * GET /zentao/api.php/v1/my-tasks?page&limit
 * Header: Token: <zt-valid-token | rate-limit-token | schema-error-token>
 */
export async function handleZentaoMyTasks(req, res, url, state) {
  if (req.method !== 'GET') {
    return methodNotAllowed(res, 'GET');
  }

  const token = headerValue(req, 'token');

  if (token === ZENTAO_RATE_LIMIT_TOKEN) {
    return sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '1' });
  }
  if (token === ZENTAO_SCHEMA_ERROR_TOKEN) {
    return sendJson(res, 200, { tasks: 'not-an-array', pager: null });
  }
  if (token !== ZENTAO_VALID_TOKEN) {
    return sendJson(res, 401, { error: 'unauthorized' });
  }

  const page = Math.max(1, parseIntParam(url.searchParams.get('page'), 1));
  const limit = clamp(parseIntParam(url.searchParams.get('limit'), 20), 1, 100);
  const total = state.zentao.length;
  const pageCount = Math.max(1, Math.ceil(total / limit));
  const start = (page - 1) * limit;
  const tasks = state.zentao.slice(start, start + limit).map((task) => structuredClone(task));

  return sendJson(res, 200, {
    tasks,
    pager: { total, page, limit, pageCount }
  });
}
