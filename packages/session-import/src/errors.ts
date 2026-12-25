export type ImportErrorCode =
  | 'invalid_input'
  | 'invalid_event'
  | 'lock_failed'
  | 'source_failed'
  | 'storage_failed'
  | 'commit_failed'
  | 'closed';

export interface ImportErrorOptions {
  cause?: unknown;
}

/** Typed failure raised by `@cotast/session-import`. */
export class ImportError extends Error {
  readonly code: ImportErrorCode;

  constructor(code: ImportErrorCode, message: string, options?: ImportErrorOptions) {
    super(message, options);
    this.name = 'ImportError';
    this.code = code;
  }
}

/**
 * Raised when another import already holds the single-flight lock for the same
 * session (either in-process or in the database). `code` is always `'lock_failed'`.
 */
export class ImportInProgressError extends ImportError {
  readonly sessionId: string;
  readonly expiresAt: number | null;

  constructor(sessionId: string, message?: string, options?: { expiresAt?: number }) {
    super(
      'lock_failed',
      message ?? `Import already in progress for session ${sessionId}`
    );
    this.name = 'ImportInProgressError';
    this.sessionId = sessionId;
    this.expiresAt = options?.expiresAt ?? null;
  }
}

export function toImportError(err: unknown, code: ImportErrorCode, message: string): ImportError {
  if (err instanceof ImportError) {
    return err;
  }
  const detail = err instanceof Error ? err.message : String(err);
  return new ImportError(code, `${message}: ${detail}`, { cause: err });
}

export function errorText(err: unknown): string {
  if (err instanceof ImportError) {
    return `${err.code}: ${err.message}`;
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}
