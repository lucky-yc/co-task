import { bodyErrorResponse, clamp, headerValue, methodNotAllowed, parseIntParam, readJsonBody, sendJson } from './http.js';

export const ZENTAO_VALID_TOKEN = 'zt-valid-token';
export const ZENTAO_RATE_LIMIT_TOKEN = 'rate-limit-token';
export const ZENTAO_SCHEMA_ERROR_TOKEN = 'schema-error-token';
export const ZENTAO_MOCK_ACCOUNT = 'mock-user';
export const ZENTAO_MOCK_PASSWORD = 'mock-pass';

const ZENTAO_TASK_STATUSES = new Set(['wait', 'doing', 'done', 'pause', 'cancel', 'closed']);

function parseStatusFilter(raw) {
  if (raw === null) return { ok: true, statuses: null };
  const statuses = raw.split(',').map((part) => part.trim().toLowerCase());
  if (statuses.length === 0 || statuses.some((status) => !ZENTAO_TASK_STATUSES.has(status))) {
    return { ok: false, statuses: null };
  }
  return { ok: true, statuses: new Set(statuses) };
}

/**
 * POST /zentao/api.php/v1/tokens
 * Body: { account, password } -> { token }
 */
export async function handleZentaoTokens(req, res) {
  if (req.method !== 'POST') {
    return methodNotAllowed(res, 'POST');
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return bodyErrorResponse(res, error);
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return sendJson(res, 400, { error: 'invalid_body' });
  }
  const { account, password } = body;
  if (
    typeof account !== 'string' ||
    typeof password !== 'string' ||
    account !== ZENTAO_MOCK_ACCOUNT ||
    password !== ZENTAO_MOCK_PASSWORD
  ) {
    return sendJson(res, 401, { error: 'invalid_credentials' });
  }
  return sendJson(res, 200, { token: ZENTAO_VALID_TOKEN });
}

/**
 * GET /zentao/api.php/v1/user
 * Header: Token: <zt-valid-token | rate-limit-token | schema-error-token>
 */
export function handleZentaoUser(req, res) {
  if (req.method !== 'GET') {
    return methodNotAllowed(res, 'GET');
  }
  const token = headerValue(req, 'token');

  if (token === ZENTAO_RATE_LIMIT_TOKEN) {
    return sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '1' });
  }
  if (token === ZENTAO_SCHEMA_ERROR_TOKEN) {
    return sendJson(res, 200, { profile: {} });
  }
  if (token !== ZENTAO_VALID_TOKEN) {
    return sendJson(res, 401, { error: 'unauthorized' });
  }

  return sendJson(res, 200, {
    profile: { id: 1, account: ZENTAO_MOCK_ACCOUNT, realname: '模拟用户' }
  });
}

/**
 * GET /zentao/api.php/v1/tasks?search=1&assignedTo=<account>&status=<list>&page&limit (my tasks)
 * GET /zentao/api.php/v1/executions/{executionId}/tasks?status=<list>&page&limit
 * Header: Token: <zt-valid-token | rate-limit-token | schema-error-token>
 */
export function handleZentaoTasks(req, res, url, state, executionId) {
  if (req.method !== 'GET') {
    return methodNotAllowed(res, 'GET');
  }
  if (executionId !== undefined && !/^\d+$/.test(executionId)) {
    return sendJson(res, 404, { error: 'not_found' });
  }
  const assignedTo = url.searchParams.get('assignedTo');
  if (executionId === undefined) {
    if (
      url.searchParams.get('search') !== '1' ||
      assignedTo === null ||
      assignedTo.trim() === ''
    ) {
      return sendJson(res, 400, { error: 'invalid_query' });
    }
  }
  const statusFilter = parseStatusFilter(url.searchParams.get('status'));
  if (!statusFilter.ok) {
    return sendJson(res, 400, { error: 'invalid_status' });
  }

  const token = headerValue(req, 'token');

  if (token === ZENTAO_RATE_LIMIT_TOKEN) {
    return sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '1' });
  }
  if (token === ZENTAO_SCHEMA_ERROR_TOKEN) {
    return sendJson(res, 200, { tasks: 'not-an-array' });
  }
  if (token !== ZENTAO_VALID_TOKEN) {
    return sendJson(res, 401, { error: 'unauthorized' });
  }

  const page = Math.max(1, parseIntParam(url.searchParams.get('page'), 1));
  const limit = clamp(parseIntParam(url.searchParams.get('limit'), 20), 1, 100);
  const scoped = (
    executionId === undefined
      ? state.zentao.filter((task) => task.assignedTo?.account === assignedTo)
      : state.zentao
  ).filter(
    (task) => statusFilter.statuses === null || statusFilter.statuses.has(String(task.status).toLowerCase())
  );
  const total = scoped.length;
  const start = (page - 1) * limit;
  const tasks = scoped.slice(start, start + limit).map((task) => structuredClone(task));

  return sendJson(res, 200, { page, total, limit, tasks });
}
