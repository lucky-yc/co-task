/** Small HTTP helpers shared by all mock service handlers. */

export function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...headers
  });
  res.end(payload);
}

export function sendEmpty(res, status, headers = {}) {
  res.writeHead(status, headers);
  res.end();
}

export function methodNotAllowed(res, allow) {
  sendJson(
    res,
    405,
    { error: 'method_not_allowed', allow },
    { Allow: Array.isArray(allow) ? allow.join(', ') : allow }
  );
}

export function bodyErrorResponse(res, error) {
  if (error?.code === 'BODY_TOO_LARGE') {
    return sendJson(res, 413, { error: 'payload_too_large' });
  }
  return sendJson(res, 400, { error: 'invalid_json' });
}

export async function readBody(req, maxBytes = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      const error = new Error('request body too large');
      error.code = 'BODY_TOO_LARGE';
      throw error;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export function parseJsonText(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * Reads and parses a JSON request body.
 * - `allowEmpty: true` returns `{}` for an empty body.
 * - invalid JSON throws an error with `code: 'INVALID_JSON'`.
 */
export async function readJsonBody(req, { allowEmpty = false, maxBytes } = {}) {
  const buffer = await readBody(req, maxBytes);
  const text = buffer.toString('utf8').trim();
  if (text.length === 0) {
    if (allowEmpty) {
      return {};
    }
    const error = new Error('empty request body');
    error.code = 'INVALID_JSON';
    throw error;
  }
  const parsed = parseJsonText(text);
  if (!parsed.ok) {
    const error = new Error('invalid JSON body');
    error.code = 'INVALID_JSON';
    throw error;
  }
  return parsed.value;
}

export function parseIntParam(value, fallback) {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function bearerToken(req) {
  const header = req.headers['authorization'];
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string') {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match ? match[1].trim() : null;
}

export function headerValue(req, name) {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
