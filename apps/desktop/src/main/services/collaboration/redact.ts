export const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_PATTERN =
  /(token|secret|password|passwd|authorization|cookie|api[-_]?key|credential|private[-_]?key)/i;
const MAX_STRING_LENGTH = 2000;
const MAX_DEPTH = 6;
const MAX_ITEMS = 50;

const TEXT_PATTERNS: Array<[RegExp, string]> = [
  [/([a-z0-9_-]*(?:token|secret|password|api[_-]?key)[a-z0-9_-]*\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, `$1${REDACTED}`],
  [/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${REDACTED}`],
  [/(x-cotask-session-token\s*:\s*)[^\s]+/gi, `$1${REDACTED}`]
];

export function redactText(text: string): string {
  let result = text;
  for (const [pattern, replacement] of TEXT_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result.length > MAX_STRING_LENGTH ? `${result.slice(0, MAX_STRING_LENGTH)}…` : result;
}

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function redactSensitive(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ITEMS).map((item) => redactSensitive(item, depth + 1));
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, MAX_ITEMS)) {
      result[key] = isSensitiveKey(key) ? REDACTED : redactSensitive(item, depth + 1);
    }
    return result;
  }
  return String(value);
}

export function redactRecord(record: Record<string, unknown>): Record<string, unknown> {
  return redactSensitive(record) as Record<string, unknown>;
}

export function summarizeParams(tool: string, params: Record<string, unknown>): string {
  const redacted = redactRecord(params);
  const parts: string[] = [];
  for (const key of ['title', 'taskId', 'status', 'text', 'limit', 'source']) {
    if (redacted[key] !== undefined && redacted[key] !== null) {
      const raw = typeof redacted[key] === 'string' ? redacted[key] : JSON.stringify(redacted[key]);
      parts.push(`${key}=${raw.slice(0, 80)}`);
    }
  }
  const summary = parts.length > 0 ? `${tool} ${parts.join(' ')}` : tool;
  return summary.length > 240 ? `${summary.slice(0, 239)}…` : summary;
}
