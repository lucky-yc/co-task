export const APP_ERROR_CODES = [
  'VALIDATION_FAILED',
  'UNTRUSTED_SENDER',
  'NOT_FOUND',
  'CONFLICT',
  'DB_READ_ONLY',
  'DB_UNAVAILABLE',
  'UNSUPPORTED',
  'INTERNAL'
] as const;

export type AppErrorCode = (typeof APP_ERROR_CODES)[number];

export interface AppErrorOptions {
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: AppErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    if (options.details !== undefined) {
      this.details = options.details;
    }
  }
}

export interface IpcErrorPayload {
  code: AppErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export const INTERNAL_ERROR_MESSAGE = '发生内部错误，请稍后重试';

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  return new AppError('INTERNAL', INTERNAL_ERROR_MESSAGE, { cause: error });
}

export function serializeAppError(error: unknown): IpcErrorPayload {
  const appError = toAppError(error);
  return {
    code: appError.code,
    message: appError.message,
    ...(appError.details !== undefined ? { details: appError.details } : {})
  };
}
