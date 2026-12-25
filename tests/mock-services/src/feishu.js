import {
  bearerToken,
  bodyErrorResponse,
  clamp,
  headerValue,
  methodNotAllowed,
  parseIntParam,
  readJsonBody,
  sendJson
} from './http.js';

export const FEISHU_VALID_SECRET = 'valid-secret';
export const FEISHU_RATE_LIMIT_SECRET = 'rate-limit-secret';
export const FEISHU_TENANT_TOKEN = 't-mock-valid';

const FEISHU_RECORD_TOKENS = new Set(['t-mock-valid', 't-rate-limit', 't-schema-error']);
const FEISHU_MAX_PAGE_SIZE = 2;

/**
 * POST /feishu/auth/v3/tenant_access_token/internal
 * Body: { app_id, app_secret }
 */
export async function handleFeishuTenantToken(req, res) {
  if (req.method !== 'POST') {
    return methodNotAllowed(res, 'POST');
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    return bodyErrorResponse(res, error);
  }

  const secret = body && typeof body === 'object' && !Array.isArray(body) ? body.app_secret : undefined;

  if (secret === FEISHU_RATE_LIMIT_SECRET) {
    return sendJson(res, 429, { code: 99991400, msg: 'rate limited' }, { 'Retry-After': '1' });
  }
  if (secret === FEISHU_VALID_SECRET) {
    return sendJson(res, 200, {
      code: 0,
      msg: 'ok',
      tenant_access_token: FEISHU_TENANT_TOKEN,
      expire: 7200
    });
  }
  return sendJson(res, 401, { code: 99991663, msg: 'invalid app_secret' });
}

/**
 * POST /feishu/bitable/v1/apps/{appToken}/tables/{tableId}/records/search?page_size&page_token
 * Header: Authorization: Bearer <tenant_access_token>
 * Optional: X-Mock-Mode: rate-limit
 */
export async function handleFeishuRecordSearch(req, res, url, state, { tableId }) {
  if (req.method !== 'POST') {
    return methodNotAllowed(res, 'POST');
  }

  // Drain the body first so keep-alive connections stay usable. The body is
  // currently ignored (no filter semantics), but invalid JSON is still a 400
  // once authentication has passed.
  let bodyError = null;
  try {
    await readJsonBody(req, { allowEmpty: true });
  } catch (error) {
    bodyError = error;
  }

  const token = bearerToken(req);
  const mockMode = headerValue(req, 'x-mock-mode');

  if (!token || !FEISHU_RECORD_TOKENS.has(token)) {
    return sendJson(res, 401, { code: 99991663, msg: 'token expired' });
  }
  if (mockMode === 'rate-limit' || token === 't-rate-limit') {
    return sendJson(res, 429, { code: 1254290, msg: 'too many requests' }, { 'Retry-After': '1' });
  }
  if (tableId === 'bad-table') {
    return sendJson(res, 404, { code: 1254040, msg: 'table not found' });
  }
  if (token === 't-schema-error') {
    return sendJson(res, 200, { code: 0, data: { items: 'oops' } });
  }
  if (bodyError) {
    return bodyErrorResponse(res, bodyError);
  }

  const pageSize = clamp(
    parseIntParam(url.searchParams.get('page_size'), FEISHU_MAX_PAGE_SIZE),
    1,
    FEISHU_MAX_PAGE_SIZE
  );
  const rawPageToken = url.searchParams.get('page_token');
  let page = 1;
  if (rawPageToken !== null && rawPageToken !== '') {
    const match = /^pt-(\d+)$/.exec(rawPageToken);
    if (!match || Number(match[1]) < 2) {
      return sendJson(res, 400, { code: 1254000, msg: 'invalid page_token' });
    }
    page = Number(match[1]);
  }

  const total = state.feishu.length;
  const start = (page - 1) * pageSize;
  const items = state.feishu.slice(start, start + pageSize).map((record) => structuredClone(record));
  const hasMore = start + items.length < total;
  const data = {
    items,
    has_more: hasMore,
    total
  };
  if (hasMore) {
    data.page_token = `pt-${page + 1}`;
  }

  return sendJson(res, 200, { code: 0, msg: 'ok', data });
}
