/** The only ACP protocol version this package speaks. */
export const ACP_PROTOCOL_VERSION = 1 as const;

/** Default client implementation info sent in `initialize`. */
export const DEFAULT_CLIENT_INFO = { name: 'CoTask', version: '0.0.0' } as const;

/** Default client name used for SDK diagnostics. */
export const DEFAULT_CLIENT_APP_NAME = 'cotask-acp-host';

/** M0 minimal PathGuard write limit per file (5 MB). */
export const DEFAULT_MAX_WRITE_BYTES = 5 * 1024 * 1024;

/** M0 minimal PathGuard read limit per file (5 MB). */
export const DEFAULT_MAX_READ_BYTES = 5 * 1024 * 1024;

/** Default tail-buffer limit for terminal output (~256 KB). */
export const DEFAULT_TERMINAL_OUTPUT_LIMIT_BYTES = 256 * 1024;

/** Default maximum size of a single incoming ACP frame. Matches the SDK default. */
export const DEFAULT_MAX_FRAME_BYTES = 32 * 1024 * 1024;

/** Maximum stderr tail kept for crash diagnostics. */
export const STDERR_TAIL_LIMIT_BYTES = 4096;
