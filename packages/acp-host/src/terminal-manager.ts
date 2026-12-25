import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type {
  CreateTerminalRequest,
  CreateTerminalResponse,
  KillTerminalRequest,
  KillTerminalResponse,
  ReleaseTerminalRequest,
  ReleaseTerminalResponse,
  TerminalExitStatus,
  TerminalOutputRequest,
  TerminalOutputResponse,
  WaitForTerminalExitRequest,
  WaitForTerminalExitResponse
} from '@agentclientprotocol/sdk';
import { DEFAULT_TERMINAL_OUTPUT_LIMIT_BYTES } from './constants.js';
import { AcpHostError, errorMessage } from './errors.js';
import type { PathGuard } from './path-guard.js';
import { buildSanitizedEnv, taskkillTree, waitForChildExit } from './process-utils.js';

export interface AcpTerminalManagerOptions {
  pathGuard: PathGuard;
  /** Global cap in bytes for each terminal's output tail buffer. */
  maxOutputBytes?: number;
}

interface TerminalRecord {
  id: string;
  sessionId: string;
  command: string;
  child: ChildProcess;
  buffer: Buffer;
  truncated: boolean;
  outputLimit: number;
  exitStatus: TerminalExitStatus | null;
  failure: AcpHostError | null;
  exitSettled: boolean;
  exitPromise: Promise<TerminalExitStatus>;
  resolveExit: (status: TerminalExitStatus) => void;
  killing: Promise<void> | null;
}

function resolveOutputLimit(requested: number | null | undefined, maxBytes: number): number {
  if (typeof requested === 'number' && Number.isFinite(requested) && requested > 0) {
    return Math.max(1, Math.min(Math.floor(requested), maxBytes));
  }
  return maxBytes;
}

/** Decodes a tail buffer, skipping leading UTF-8 continuation bytes left by a mid-character cut. */
function decodeUtf8Tail(buffer: Buffer): string {
  let start = 0;
  while (start < buffer.length) {
    const byte = buffer[start];
    if (byte === undefined || (byte & 0xc0) !== 0x80) break;
    start += 1;
  }
  return buffer.subarray(start).toString('utf8');
}

/**
 * Default in-process terminal manager backing `terminal/*` Agent requests.
 * It keeps a bounded tail of combined stdout/stderr and kills entire process
 * trees on kill/release/dispose.
 */
export class AcpTerminalManager {
  private readonly terminals = new Map<string, TerminalRecord>();
  private readonly pathGuard: PathGuard;
  private readonly maxOutputBytes: number;

  constructor(options: AcpTerminalManagerOptions) {
    this.pathGuard = options.pathGuard;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_TERMINAL_OUTPUT_LIMIT_BYTES;
  }

  private require(sessionId: string, terminalId: string): TerminalRecord {
    const record = this.terminals.get(terminalId);
    if (!record || record.sessionId !== sessionId) {
      throw new AcpHostError('terminal_failed', `Unknown terminal: ${terminalId}`);
    }
    return record;
  }

  private appendOutput(record: TerminalRecord, chunk: Buffer): void {
    if (chunk.length === 0) return;
    record.buffer =
      record.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([record.buffer, chunk]);
    if (record.buffer.length > record.outputLimit) {
      record.buffer = Buffer.from(record.buffer.subarray(record.buffer.length - record.outputLimit));
      record.truncated = true;
    }
  }

  async create(request: CreateTerminalRequest): Promise<CreateTerminalResponse> {
    if (typeof request.command !== 'string' || request.command.trim().length === 0) {
      throw new AcpHostError('terminal_failed', 'Terminal command must be a non-empty string');
    }
    if (request.sessionId.trim().length === 0) {
      throw new AcpHostError('terminal_failed', 'Terminal request is missing a sessionId');
    }

    let cwd: string;
    try {
      cwd = await this.pathGuard.resolveDirectory(request.cwd ?? null);
    } catch (error) {
      if (error instanceof AcpHostError) {
        throw new AcpHostError('terminal_failed', `Terminal cwd rejected: ${error.message}`, {
          details: error.details,
          cause: error
        });
      }
      throw new AcpHostError('terminal_failed', `Terminal cwd rejected: ${errorMessage(error)}`, {
        cause: error
      });
    }

    const args = Array.isArray(request.args)
      ? request.args.filter((arg): arg is string => typeof arg === 'string')
      : [];
    const env = buildSanitizedEnv(request.env ?? null);
    const outputLimit = resolveOutputLimit(request.outputByteLimit, this.maxOutputBytes);
    const id = `term-${randomUUID()}`;

    let child: ChildProcess;
    try {
      child = spawn(request.command, args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32'
      });
    } catch (error) {
      throw new AcpHostError(
        'terminal_failed',
        `Failed to start terminal command '${request.command}': ${errorMessage(error)}`,
        { cause: error }
      );
    }

    let resolveExit!: (status: TerminalExitStatus) => void;
    const exitPromise = new Promise<TerminalExitStatus>((resolve) => {
      resolveExit = resolve;
    });

    const record: TerminalRecord = {
      id,
      sessionId: request.sessionId,
      command: request.command,
      child,
      buffer: Buffer.alloc(0),
      truncated: false,
      outputLimit,
      exitStatus: null,
      failure: null,
      exitSettled: false,
      exitPromise,
      resolveExit,
      killing: null
    };

    const onData = (chunk: Buffer | string): void => {
      this.appendOutput(record, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);

    const settle = (status: TerminalExitStatus | null): void => {
      if (record.exitSettled) return;
      record.exitSettled = true;
      const finalStatus: TerminalExitStatus = status ?? { exitCode: null, signal: null };
      record.exitStatus = finalStatus;
      record.resolveExit(finalStatus);
    };

    child.once('error', (error) => {
      if (record.exitSettled) return;
      record.failure = new AcpHostError(
        'terminal_failed',
        `Failed to start terminal command '${record.command}': ${error.message}`,
        { cause: error }
      );
      settle(null);
    });
    child.once('close', (code, signal) => {
      settle({ exitCode: code ?? null, signal: signal ?? null });
    });

    this.terminals.set(id, record);
    return { terminalId: id };
  }

  async output(request: TerminalOutputRequest): Promise<TerminalOutputResponse> {
    const record = this.require(request.sessionId, request.terminalId);
    return {
      output: decodeUtf8Tail(record.buffer),
      truncated: record.truncated,
      exitStatus: record.exitStatus
    };
  }

  async waitForExit(request: WaitForTerminalExitRequest): Promise<WaitForTerminalExitResponse> {
    const record = this.require(request.sessionId, request.terminalId);
    const status = await record.exitPromise;
    if (record.failure) throw record.failure;
    return {
      exitCode: status.exitCode ?? null,
      signal: status.signal ?? null
    };
  }

  async kill(request: KillTerminalRequest): Promise<KillTerminalResponse> {
    const record = this.require(request.sessionId, request.terminalId);
    await this.terminate(record);
    return {};
  }

  async release(request: ReleaseTerminalRequest): Promise<ReleaseTerminalResponse> {
    const record = this.require(request.sessionId, request.terminalId);
    try {
      await this.terminate(record);
    } finally {
      this.terminals.delete(record.id);
      record.child.stdout?.destroy();
      record.child.stderr?.destroy();
    }
    return {};
  }

  /** Kills and removes all terminals owned by `sessionId` (best effort). */
  async releaseSession(sessionId: string): Promise<void> {
    const records = [...this.terminals.values()].filter((r) => r.sessionId === sessionId);
    await Promise.all(records.map(async (record) => this.disposeRecord(record)));
  }

  /** Kills and removes all terminals (best effort). */
  async releaseAll(): Promise<void> {
    const records = [...this.terminals.values()];
    this.terminals.clear();
    await Promise.all(records.map(async (record) => this.disposeRecord(record)));
  }

  private async disposeRecord(record: TerminalRecord): Promise<void> {
    try {
      await this.terminate(record);
    } catch {
      // Best effort during teardown.
    } finally {
      this.terminals.delete(record.id);
      record.child.stdout?.destroy();
      record.child.stderr?.destroy();
    }
  }

  private async terminate(record: TerminalRecord): Promise<void> {
    if (record.exitSettled) return;
    if (!record.killing) {
      record.killing = this.killRecord(record).finally(() => {
        record.killing = null;
      });
    }
    await record.killing;
  }

  private async killRecord(record: TerminalRecord): Promise<void> {
    const child = record.child;
    if (process.platform === 'win32') {
      const pid = child.pid;
      if (pid !== undefined) await taskkillTree(pid);
      if (!(await waitForChildExit(child, 1000))) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already gone.
        }
        await waitForChildExit(child, 1000);
      }
      return;
    }

    const pid = child.pid;
    const signalGroup = (signal: NodeJS.Signals): void => {
      try {
        if (pid !== undefined) process.kill(-pid, signal);
        else child.kill(signal);
      } catch {
        try {
          child.kill(signal);
        } catch {
          // Already gone.
        }
      }
    };

    signalGroup('SIGTERM');
    if (!(await waitForChildExit(child, 1000))) {
      signalGroup('SIGKILL');
      await waitForChildExit(child, 1000);
    }
  }
}
