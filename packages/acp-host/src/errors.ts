import { RequestError } from '@agentclientprotocol/sdk';

export type AcpHostErrorCode =
  | 'agent_crashed'
  | 'protocol_error'
  | 'fs_denied'
  | 'terminal_failed'
  | 'timeout'
  | 'invalid_state'
  | 'spawn_failed'
  | 'disposed'
  | 'unsupported_capability';

export interface AcpHostErrorOptions {
  details?: unknown;
  cause?: unknown;
}

/**
 * Typed error raised by the ACP host for local failures, transport failures,
 * crashes, guard rejections and timeouts.
 */
export class AcpHostError extends Error {
  readonly code: AcpHostErrorCode;
  readonly details: unknown;

  constructor(code: AcpHostErrorCode, message: string, options: AcpHostErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AcpHostError';
    this.code = code;
    this.details = options.details;
  }
}

/**
 * Implementation-defined JSON-RPC server error codes (-32000..-32099) used
 * when a client-side handler rejects an Agent request.
 */
const RPC_ERROR_CODES: Partial<Record<AcpHostErrorCode, number>> = {
  fs_denied: -32010,
  terminal_failed: -32011,
  invalid_state: -32012,
  timeout: -32013
};

/**
 * Converts an `AcpHostError` thrown by a client-side handler into an SDK
 * `RequestError` so the Agent receives a JSON-RPC error response. The host
 * error code is preserved in `error.data.code`.
 */
export function toSdkRequestError(error: unknown): unknown {
  if (!(error instanceof AcpHostError)) {
    return error;
  }
  const code = RPC_ERROR_CODES[error.code] ?? -32603;
  const data: Record<string, unknown> = { code: error.code };
  if (error.details !== undefined) {
    data.details = error.details;
  }
  return new RequestError(code, error.message, data);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
