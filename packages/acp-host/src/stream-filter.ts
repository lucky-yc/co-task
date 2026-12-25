import { AcpHostError } from './errors.js';

export const SESSION_UPDATE_METHOD = 'session/update';

export interface UpdateFilteringOptions {
  /** Called for every intercepted `session/update` notification with object params/update. */
  onSessionUpdate: (sessionId: string, update: Record<string, unknown>) => void;
  /** Maximum size in bytes of a single incoming NDJSON frame. */
  maxFrameBytes: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface ExtractedSessionUpdate {
  sessionId: string;
  update: Record<string, unknown>;
}

/**
 * Returns the payload when `message` is a `session/update` JSON-RPC
 * notification whose `params` and `params.update` are objects.
 */
function extractSessionUpdate(message: unknown): ExtractedSessionUpdate | null {
  if (!isRecord(message)) return null;
  if (message.jsonrpc !== '2.0') return null;
  if ('id' in message) return null;
  if (message.method !== SESSION_UPDATE_METHOD) return null;
  const params = message.params;
  if (!isRecord(params)) return null;
  const update = params.update;
  if (!isRecord(update)) return null;
  return {
    sessionId: typeof params.sessionId === 'string' ? params.sessionId : '',
    update
  };
}

/**
 * Sits between the Agent's raw stdout and the SDK's `ndJsonStream`. It parses
 * each NDJSON line and swallows `session/update` notifications (valid or not),
 * forwarding every other line untouched. This is required because the SDK's
 * stable v1 `session/update` schema is a closed union: unknown or Draft update
 * tags would otherwise be rejected before any handler runs. All updates are
 * normalized by the host instead, preserving raw payloads.
 */
export function createUpdateFilteringStream(
  source: ReadableStream<Uint8Array>,
  options: UpdateFilteringOptions
): ReadableStream<Uint8Array> {
  const newline = Buffer.from('\n');
  const decoder = new TextDecoder();
  let pending: Buffer = Buffer.alloc(0);

  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const incoming = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        pending = pending.length === 0 ? incoming : Buffer.concat([pending, incoming]);

        let failed = false;
        const processLine = (line: Buffer): void => {
          if (failed) return;
          if (line.length > options.maxFrameBytes) {
            failed = true;
            pending = Buffer.alloc(0);
            controller.error(
              new AcpHostError(
                'protocol_error',
                `Incoming ACP frame exceeds ${options.maxFrameBytes} bytes`
              )
            );
            return;
          }
          const text = decoder.decode(line).trim();
          if (text.length === 0) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            // Let the SDK's NDJSON parser report malformed JSON in its own way.
            controller.enqueue(Buffer.concat([line, newline]));
            return;
          }
          const extracted = extractSessionUpdate(parsed);
          if (extracted) {
            try {
              options.onSessionUpdate(extracted.sessionId, extracted.update);
            } catch {
              // A failing listener must never break the protocol stream.
            }
            return;
          }
          controller.enqueue(Buffer.concat([line, newline]));
        };

        let index = pending.indexOf(0x0a);
        while (index !== -1 && !failed) {
          const line = pending.subarray(0, index);
          pending = pending.subarray(index + 1);
          processLine(line);
          index = pending.indexOf(0x0a);
        }
        if (!failed && pending.length > options.maxFrameBytes) {
          pending = Buffer.alloc(0);
          controller.error(
            new AcpHostError(
              'protocol_error',
              `Incoming ACP frame exceeds ${options.maxFrameBytes} bytes`
            )
          );
        }
      },
      flush(controller) {
        if (pending.length > 0) {
          const line = pending;
          pending = Buffer.alloc(0);
          if (line.length > options.maxFrameBytes) {
            controller.error(
              new AcpHostError(
                'protocol_error',
                `Incoming ACP frame exceeds ${options.maxFrameBytes} bytes`
              )
            );
            return;
          }
          const text = decoder.decode(line).trim();
          if (text.length === 0) return;
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            controller.enqueue(Buffer.concat([line, newline]));
            return;
          }
          const extracted = extractSessionUpdate(parsed);
          if (extracted) {
            try {
              options.onSessionUpdate(extracted.sessionId, extracted.update);
            } catch {
              // Ignore listener failures.
            }
            return;
          }
          controller.enqueue(Buffer.concat([line, newline]));
        }
      }
    })
  );
}
