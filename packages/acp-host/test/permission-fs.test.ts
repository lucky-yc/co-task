import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AcpHostError, type RequestPermissionRequest } from '../src/index.js';
import {
  collectUpdates,
  lastAgentChunkJson,
  startTestHost,
  type TestHostContext,
  type TestHostOptions
} from './helpers/harness.js';

const contexts: TestHostContext[] = [];

async function start(options: TestHostOptions = {}): Promise<TestHostContext> {
  const context = await startTestHost(options);
  contexts.push(context);
  return context;
}

afterEach(async () => {
  while (contexts.length > 0) {
    const context = contexts.pop();
    if (context) await context.cleanup();
  }
});

interface PermissionAllowSummary {
  permission: string;
  writeOk: boolean;
  readContent: string;
  terminalExitCode: number | null;
  terminalOutput: string;
  terminalExitStatus: number | null;
  released: boolean;
}

interface PermissionDecisionSummary {
  outcomeKind: string;
  optionId: string | null;
}

interface FsEscapeSummary {
  readErrorCode: number | null;
  readErrorDataCode: string | null;
  readUnexpectedSuccess: boolean;
  writeErrorCode: number | null;
  writeErrorDataCode: string | null;
  writeUnexpectedSuccess: boolean;
  absoluteErrorDataCode: string | null;
}

describe('permission requests', () => {
  it('runs fs and terminal callbacks after an allow decision and finishes with end_turn', async () => {
    const seenPermissions: RequestPermissionRequest[] = [];
    const { host, sessionId, workspaceRoot } = await start({
      handlers: {
        requestPermission: (request: RequestPermissionRequest) => {
          seenPermissions.push(request);
          return { outcome: { outcome: 'selected', optionId: 'allow_once' } };
        }
      }
    });

    const updates = collectUpdates(host);
    const result = await host.prompt({ sessionId, text: 'permission-allow' });

    expect(result.stopReason).toBe('end_turn');
    const summary = lastAgentChunkJson<PermissionAllowSummary>(updates);
    expect(summary).toEqual({
      permission: 'allow_once',
      writeOk: true,
      readContent: 'line-two',
      terminalExitCode: 0,
      terminalOutput: 'term-ok',
      terminalExitStatus: 0,
      released: true
    });

    expect(seenPermissions).toHaveLength(1);
    expect(seenPermissions[0]?.sessionId).toBe(sessionId);
    expect(seenPermissions[0]?.toolCall.toolCallId).toBe('tc-1');
    expect(seenPermissions[0]?.options.map((option) => option.optionId)).toEqual([
      'allow_once',
      'reject_once'
    ]);

    const written = await readFile(path.join(workspaceRoot, 'nested', 'out.txt'), 'utf8');
    expect(written).toBe('line-one\nline-two\nline-three');
  });

  it('denies by default when no permission handler is provided', async () => {
    const { host, sessionId } = await start();
    const updates = collectUpdates(host);

    const result = await host.prompt({ sessionId, text: 'permission-decision' });

    expect(result.stopReason).toBe('cancelled');
    const summary = lastAgentChunkJson<PermissionDecisionSummary>(updates);
    expect(summary).toEqual({ outcomeKind: 'cancelled', optionId: null });
  });

  it('forwards a custom reject decision and finishes with refusal', async () => {
    const { host, sessionId } = await start({
      handlers: {
        requestPermission: () => ({
          outcome: { outcome: 'selected', optionId: 'reject_once' }
        })
      }
    });
    const updates = collectUpdates(host);

    const result = await host.prompt({ sessionId, text: 'permission-decision' });

    expect(result.stopReason).toBe('refusal');
    const summary = lastAgentChunkJson<PermissionDecisionSummary>(updates);
    expect(summary).toEqual({ outcomeKind: 'selected', optionId: 'reject_once' });
  });

  it('accepts a bare outcome from a custom permission handler', async () => {
    const { host, sessionId } = await start({
      handlers: {
        requestPermission: () => ({ outcome: 'cancelled' })
      }
    });
    const updates = collectUpdates(host);

    const result = await host.prompt({ sessionId, text: 'permission-decision' });

    expect(result.stopReason).toBe('cancelled');
    expect(lastAgentChunkJson<PermissionDecisionSummary>(updates)).toEqual({
      outcomeKind: 'cancelled',
      optionId: null
    });
  });
});

describe('fs path guard', () => {
  it('returns fs_denied to the agent for outside paths', async () => {
    const { host, sessionId, workspaceRoot } = await start();
    const updates = collectUpdates(host);

    const result = await host.prompt({ sessionId, text: 'fs-escape' });

    expect(result.stopReason).toBe('end_turn');
    const summary = lastAgentChunkJson<FsEscapeSummary>(updates);
    expect(summary).toEqual({
      readErrorCode: -32010,
      readErrorDataCode: 'fs_denied',
      readUnexpectedSuccess: false,
      writeErrorCode: -32010,
      writeErrorDataCode: 'fs_denied',
      writeUnexpectedSuccess: false,
      absoluteErrorDataCode: 'fs_denied'
    });
    await expect(access(path.join(workspaceRoot, '..', 'evil.txt'))).rejects.toThrow();
  });

  it('converts AcpHostError thrown by a handler override into a JSON-RPC error with data.code', async () => {
    const { host, sessionId } = await start({
      handlers: {
        readTextFile: () => {
          throw new AcpHostError('fs_denied', 'custom read denial');
        }
      }
    });
    const updates = collectUpdates(host);

    const result = await host.prompt({ sessionId, text: 'fs-escape' });

    expect(result.stopReason).toBe('end_turn');
    const summary = lastAgentChunkJson<FsEscapeSummary>(updates);
    expect(summary).toEqual({
      readErrorCode: -32010,
      readErrorDataCode: 'fs_denied',
      readUnexpectedSuccess: false,
      writeErrorCode: -32010,
      writeErrorDataCode: 'fs_denied',
      writeUnexpectedSuccess: false,
      absoluteErrorDataCode: 'fs_denied'
    });
  });
});
