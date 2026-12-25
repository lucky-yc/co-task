export const INBOX_ERROR_CODES = [
  'auth_expired',
  'rate_limited',
  'network',
  'schema_mismatch',
  'unknown'
] as const;

export type InboxErrorCode = (typeof INBOX_ERROR_CODES)[number];
