import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCK_TTL_MS,
  ImportInProgressError,
  ImportLockTable,
  sessionImportLockKey
} from '../src/index.js';

describe('session import lock helpers', () => {
  it('builds scoped lock keys and rejects incomplete scopes', () => {
    expect(
      sessionImportLockKey({ workspaceId: 'ws 1', agentId: 'agent/a', sessionId: 'sess:1' })
    ).toBe('import:ws%201:agent%2Fa:sess%3A1');
    expect(() => sessionImportLockKey({ workspaceId: '', agentId: 'a', sessionId: 's' })).toThrowError(
      expect.objectContaining({ code: 'invalid_input' })
    );
    expect(() => sessionImportLockKey({ workspaceId: 'w', agentId: '', sessionId: 's' })).toThrowError(
      expect.objectContaining({ code: 'invalid_input' })
    );
    expect(() => sessionImportLockKey({ workspaceId: 'w', agentId: 'a', sessionId: '' })).toThrowError(
      expect.objectContaining({ code: 'invalid_input' })
    );
  });

  it('acquires a lease, blocks concurrent acquire with expiresAt, and releases only by owner', () => {
    const nowMs = 1_700_000_000_000;
    const table = new ImportLockTable({ now: () => nowMs, ownerFactory: () => 'owner-1' });
    const key = 'import:w:a:s1';
    const lease = table.acquire(key, 's1');
    expect(lease).toEqual({
      key,
      owner: 'owner-1',
      acquiredAt: nowMs,
      expiresAt: nowMs + DEFAULT_LOCK_TTL_MS
    });
    expect(table.isLocked(key)).toBe(true);
    expect(table.getLease(key)).toEqual(lease);

    let caught: unknown;
    try {
      table.acquire(key, 's1');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ImportInProgressError);
    expect(caught).toMatchObject({ code: 'lock_failed', sessionId: 's1', expiresAt: lease.expiresAt });

    expect(table.release(key, 'wrong-owner')).toBe(false);
    expect(table.isLocked(key)).toBe(true);
    expect(table.release(key, 'owner-1')).toBe(true);
    expect(table.isLocked(key)).toBe(false);
    expect(table.release(key, 'owner-1')).toBe(false);

    const nextOwner = new ImportLockTable({ now: () => nowMs, ownerFactory: () => 'owner-2' });
    const second = nextOwner.acquire(key);
    expect(second.owner).toBe('owner-2');
  });

  it('reclaims expired leases and refreshes active ones', () => {
    let nowMs = 1_000;
    let ownerCounter = 0;
    const table = new ImportLockTable({
      ttlMs: 100,
      now: () => nowMs,
      ownerFactory: () => `owner-${++ownerCounter}`
    });
    const key = 'k';
    const first = table.acquire(key, 's1');
    expect(first.owner).toBe('owner-1');

    nowMs = 1_050;
    expect(table.isLocked(key)).toBe(true);
    const refreshed = table.refresh(key, 'owner-1');
    expect(refreshed?.expiresAt).toBe(1_150);
    expect(table.refresh(key, 'other')).toBeNull();

    nowMs = 1_150;
    expect(table.isLocked(key)).toBe(false);
    expect(table.getLease(key)).toBeNull();
    expect(table.refresh(key, 'owner-1')).toBeNull();
    const reclaimed = table.acquire(key, 's1');
    expect(reclaimed.owner).toBe('owner-2');
    expect(reclaimed.acquiredAt).toBe(1_150);
    expect(reclaimed.expiresAt).toBe(1_250);

    nowMs = 1_250;
    const third = table.acquire(key);
    expect(third.owner).toBe('owner-3');
    table.clear();
    expect(table.isLocked(key)).toBe(false);
  });

  it('validates options and keys', () => {
    expect(() => new ImportLockTable({ ttlMs: 0 })).toThrowError(expect.objectContaining({ code: 'invalid_input' }));
    expect(() => new ImportLockTable({ ttlMs: Number.NaN })).toThrowError(
      expect.objectContaining({ code: 'invalid_input' })
    );
    expect(() => new ImportLockTable().acquire('')).toThrowError(expect.objectContaining({ code: 'invalid_input' }));
  });
});
