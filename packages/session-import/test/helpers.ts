import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ImportError, type ImportErrorCode, type ReplayEvent } from '../src/index.js';

export interface TempStore {
  dir: string;
  dbPath: string;
  cleanup: () => void;
}

export function createTempStore(): TempStore {
  const dir = mkdtempSync(join(tmpdir(), 'cotask-import-'));
  const dbPath = join(dir, 'import.sqlite');
  return {
    dir,
    dbPath,
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      } catch {
        // Windows may keep a WAL sidecar locked briefly; temp dirs live under os.tmpdir.
      }
    }
  };
}

export function openRaw(dbPath: string): DatabaseSync {
  return new DatabaseSync(dbPath, { timeout: 5000 });
}

export function countRows(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
  const value = row?.['n'];
  return typeof value === 'number' ? value : Number(value ?? 0);
}

export function makeEvent(
  id: string,
  text = `message-${id}`,
  sessionUpdate = 'agent_message_chunk'
): ReplayEvent {
  return {
    id,
    update: {
      sessionUpdate,
      content: { type: 'text', text }
    }
  };
}

export function makeEvents(count: number, prefix = 'evt'): ReplayEvent[] {
  return Array.from({ length: count }, (_, index) => makeEvent(`${prefix}-${index + 1}`));
}

export function makeUserEvent(id: string, text: string): ReplayEvent {
  return {
    id,
    update: {
      sessionUpdate: 'user_message_chunk',
      content: { type: 'text', text }
    }
  };
}

export function makeToolEvent(
  id: string,
  toolCallId: string,
  sessionUpdate: 'tool_call' | 'tool_call_update',
  status?: string
): ReplayEvent {
  return {
    id,
    update: {
      sessionUpdate,
      toolCallId,
      ...(status === undefined ? {} : { status })
    }
  };
}

export interface Gate {
  events: AsyncGenerator<ReplayEvent>;
  started: Promise<void>;
  release: () => void;
}

/**
 * Async generator that yields `first`, signals `started` when the consumer asks
 * for the next event, then waits until `release()` is called before yielding
 * `rest`. Lets tests pause an import between events deterministically.
 */
export function createGatedEvents(first: ReplayEvent, rest: ReplayEvent[]): Gate {
  let releaseGate: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let signalStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  async function* generator(): AsyncGenerator<ReplayEvent> {
    yield first;
    signalStarted();
    await gate;
    for (const event of rest) {
      yield event;
    }
  }
  return { events: generator(), started, release: releaseGate };
}

export async function expectImportError(
  promise: Promise<unknown>,
  code: ImportErrorCode
): Promise<ImportError> {
  try {
    await promise;
  } catch (err) {
    expectInstanceOfImportError(err);
    const importError = err as ImportError;
    if (importError.code !== code) {
      throw new Error(
        `Expected ImportError code "${code}" but got "${importError.code}": ${importError.message}`,
        { cause: err }
      );
    }
    return importError;
  }
  throw new Error(`Expected ImportError("${code}") but the operation succeeded`);
}

export function captureImportError(fn: () => unknown): ImportError {
  try {
    fn();
  } catch (err) {
    expectInstanceOfImportError(err);
    return err as ImportError;
  }
  throw new Error('Expected ImportError to be thrown');
}

function expectInstanceOfImportError(value: unknown): void {
  if (!(value instanceof ImportError)) {
    throw new Error(`Expected ImportError instance but got: ${String(value)}`);
  }
}
