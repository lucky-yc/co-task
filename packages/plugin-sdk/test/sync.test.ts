import { describe, expect, it } from 'vitest';
import {
  PluginError,
  SyncFailureTracker,
  dedupeKey,
  fingerprintOf,
  nextBackoffMs,
  runPluginSync,
  type DataSourceManifest,
  type DataSourcePlugin,
  type InboxItem,
  type PluginContext,
  type PullOptions,
  type PullResult
} from '../src/index.js';

function makeManifest(egress: string[] = []): DataSourceManifest {
  return {
    id: 'fake-source',
    name: 'Fake Source',
    version: '1.0.0',
    apiVersion: 1,
    entry: 'dist/index.js',
    readOnly: true,
    poll: { minIntervalSec: 60, defaultIntervalSec: 300 },
    permissions: { network: egress, secrets: [] },
    capabilities: { incremental: true, pagination: 'cursor', auth: 'token' },
    configSchema: { type: 'object', required: [], properties: {} }
  };
}

function makeItem(externalId: string, overrides: Partial<InboxItem> = {}): InboxItem {
  const fingerprint = overrides.fingerprint ?? fingerprintOf([externalId, 'v1']);
  return {
    sourceId: 'fake-source',
    externalId,
    fingerprint,
    title: `Item ${externalId}`,
    status: 'open',
    updatedAt: '2026-12-25T00:00:00.000Z',
    ...overrides
  };
}

function makePlugin(
  handler: (options: PullOptions, call: number) => PullResult | Promise<PullResult>
): { plugin: DataSourcePlugin; calls: PullOptions[] } {
  const calls: PullOptions[] = [];
  const plugin: DataSourcePlugin = {
    manifest: makeManifest(),
    async testConnection() {
      return { ok: true };
    },
    async pull(_ctx: PluginContext, options: PullOptions): Promise<PullResult> {
      calls.push(options);
      return handler(options, calls.length);
    }
  };
  return { plugin, calls };
}

describe('runPluginSync', () => {
  it('paginates through hasMore/nextCursor and dedupes by (sourceId, externalId, fingerprint)', async () => {
    const a1 = makeItem('a:1');
    const a2 = makeItem('a:2');
    const a2Again = makeItem('a:2'); // identical dedupe key -> duplicate
    const a2Updated = makeItem('a:2', { fingerprint: fingerprintOf(['a:2', 'v2']) }); // new fingerprint -> kept
    const a3 = makeItem('a:3');
    const pages: Record<string, PullResult> = {
      start: { items: [a1, a2], nextCursor: 'p2', hasMore: true },
      p2: { items: [a2Again, a2Updated], nextCursor: 'p3', hasMore: true },
      p3: { items: [a3, a2], hasMore: false }
    };
    const { plugin, calls } = makePlugin((options) => {
      const key = options.cursor ?? 'start';
      const page = pages[key];
      if (!page) throw new Error(`unexpected cursor ${key}`);
      return page;
    });

    const result = await runPluginSync(plugin, {
      config: {},
      mode: 'incremental',
      since: '2026-12-01T00:00:00.000Z',
      pageSize: 2
    });

    expect(result.pages).toBe(3);
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => c.cursor)).toEqual([undefined, 'p2', 'p3']);
    expect(calls.every((c) => c.mode === 'incremental')).toBe(true);
    expect(calls.every((c) => c.since === '2026-12-01T00:00:00.000Z')).toBe(true);
    expect(calls.every((c) => c.pageSize === 2)).toBe(true);

    expect(result.items.map((item) => item.externalId)).toEqual(['a:1', 'a:2', 'a:2', 'a:3']);
    expect(result.dedupedCount).toBe(4);
    expect(result.duplicates).toBe(2); // a2 on page 2 again + a2 on page 3
    expect(result.hasMore).toBe(false);
    expect(result.nextCursor).toBeUndefined();
  });

  it('keeps the first occurrence of a duplicate item', async () => {
    const first = makeItem('dup:1', { title: 'first-title' });
    const second = makeItem('dup:1', { title: 'second-title' });
    const { plugin } = makePlugin((options) => {
      if (options.cursor === undefined) return { items: [first], nextCursor: 'next', hasMore: true };
      return { items: [second], hasMore: false };
    });
    const result = await runPluginSync(plugin, { config: {}, mode: 'full' });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.title).toBe('first-title');
    expect(result.duplicates).toBe(1);
    expect(dedupeKey(first)).toBe(dedupeKey(second));
  });

  it('resumes from a caller-provided cursor', async () => {
    const { plugin, calls } = makePlugin(() => ({ items: [makeItem('resumed:1')], hasMore: false }));
    const result = await runPluginSync(plugin, { config: {}, mode: 'full', cursor: 'github-next-url' });
    expect(calls[0]?.cursor).toBe('github-next-url');
    expect(result.pages).toBe(1);
    expect(result.items).toHaveLength(1);
  });

  it('bounds pagination at 50 pages and reports hasMore/nextCursor for resume', async () => {
    const { plugin, calls } = makePlugin((options) => {
      const current = options.cursor === undefined ? 1 : Number(options.cursor);
      return {
        items: [makeItem(`page:${current}`)],
        nextCursor: String(current + 1),
        hasMore: true
      };
    });
    const result = await runPluginSync(plugin, { config: {}, mode: 'full' });
    expect(calls).toHaveLength(50);
    expect(result.pages).toBe(50);
    expect(result.items).toHaveLength(50);
    expect(result.hasMore).toBe(true);
    expect(result.nextCursor).toBe('51');
  });

  it('normalizes thrown errors to PluginError', async () => {
    const { plugin: boom } = makePlugin(() => {
      throw new Error('boom');
    });
    await expect(runPluginSync(boom, { config: {}, mode: 'full' })).rejects.toMatchObject({
      name: 'PluginError',
      code: 'unknown',
      message: 'boom'
    });

    const { plugin: auth } = makePlugin(() => {
      throw new PluginError('auth_expired', 'token rejected');
    });
    await expect(runPluginSync(auth, { config: {}, mode: 'full' })).rejects.toMatchObject({
      code: 'auth_expired'
    });
  });

  it('rejects invalid InboxItem shapes returned by a plugin', async () => {
    const { plugin } = makePlugin(() => ({
      items: [{ sourceId: 'fake-source', externalId: 'x', fingerprint: 'f', title: 't', status: 'open', updatedAt: 'nope' } as unknown as InboxItem],
      hasMore: false
    }));
    await expect(runPluginSync(plugin, { config: {}, mode: 'full' })).rejects.toMatchObject({
      code: 'schema_mismatch'
    });
  });

  it('rejects plugins that report hasMore with an unchanged cursor', async () => {
    const { plugin } = makePlugin((options) => ({
      items: [],
      nextCursor: options.cursor ?? 'stuck',
      hasMore: true
    }));
    await expect(runPluginSync(plugin, { config: {}, mode: 'full' })).rejects.toMatchObject({
      code: 'schema_mismatch'
    });
  });

  it('stops pagination when hasMore is true without a nextCursor', async () => {
    const { plugin, calls } = makePlugin(() => ({ items: [makeItem('only:1')], hasMore: true }));
    const result = await runPluginSync(plugin, { config: {}, mode: 'full' });
    expect(calls).toHaveLength(1);
    expect(result.pages).toBe(1);
    expect(result.hasMore).toBe(true);
    expect(result.nextCursor).toBeUndefined();
  });

  it('passes a fresh AbortSignal to each pull call and aborts it on timeout', async () => {
    const signals: AbortSignal[] = [];
    let abortedResolve: (() => void) | undefined;
    const aborted = new Promise<void>((resolve) => {
      abortedResolve = resolve;
    });
    const plugin: DataSourcePlugin = {
      manifest: makeManifest(),
      async testConnection() {
        return { ok: true };
      },
      pull(ctx) {
        signals.push(ctx.signal);
        ctx.signal.addEventListener('abort', () => abortedResolve?.(), { once: true });
        return new Promise<PullResult>(() => undefined);
      }
    };
    await expect(
      runPluginSync(plugin, { config: {}, mode: 'full', hostOptions: { timeoutMs: 40 } })
    ).rejects.toMatchObject({
      name: 'PluginError',
      code: 'network',
      message: /timed out after 40ms/
    });
    await aborted;
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('forwards rateLimit hints and rejects malformed ones', async () => {
    const { plugin } = makePlugin((options) => {
      if (options.cursor === undefined) {
        return {
          items: [makeItem('rl:1')],
          nextCursor: 'next',
          hasMore: true,
          rateLimit: { remaining: 5, resetAt: '2026-12-25T01:00:00.000Z' }
        };
      }
      return { items: [makeItem('rl:2')], hasMore: false, rateLimit: { remaining: 4 } };
    });
    const result = await runPluginSync(plugin, { config: {}, mode: 'full' });
    expect(result.rateLimit).toEqual({ remaining: 4 });

    const { plugin: negativeRemaining } = makePlugin(() => ({
      items: [],
      hasMore: false,
      rateLimit: { remaining: -1 }
    }));
    await expect(runPluginSync(negativeRemaining, { config: {}, mode: 'full' })).rejects.toMatchObject({
      code: 'schema_mismatch',
      message: /invalid rateLimit/
    });

    const { plugin: badResetAt } = makePlugin(() => ({
      items: [],
      hasMore: false,
      rateLimit: { remaining: 0, resetAt: 'not-a-date' }
    }));
    await expect(runPluginSync(badResetAt, { config: {}, mode: 'full' })).rejects.toMatchObject({
      code: 'schema_mismatch',
      message: /invalid rateLimit/
    });
  });

  it('rejects plugins or pull results outside the frozen v1 contract', async () => {
    const legacy = {
      manifest: makeManifest(),
      async fetchItems() {
        return { items: [], hasMore: false };
      }
    } as unknown as DataSourcePlugin;
    await expect(runPluginSync(legacy, { config: {}, mode: 'full' })).rejects.toMatchObject({
      code: 'schema_mismatch',
      message: /testConnection/
    });

    const wrongApiVersion = {
      manifest: { ...makeManifest(), apiVersion: 2 },
      async testConnection() {
        return { ok: true };
      },
      async pull() {
        return { items: [], hasMore: false };
      }
    } as unknown as DataSourcePlugin;
    await expect(runPluginSync(wrongApiVersion, { config: {}, mode: 'full' })).rejects.toMatchObject({
      code: 'schema_mismatch'
    });

    const { plugin: invalidResult } = makePlugin(() => ({ items: [] }) as unknown as PullResult);
    await expect(runPluginSync(invalidResult, { config: {}, mode: 'full' })).rejects.toMatchObject({
      code: 'schema_mismatch',
      message: /invalid PullResult/
    });
  });
});

describe('backoff helpers', () => {
  it('nextBackoffMs follows 1,2,4,8,16,32,60,60 minutes', () => {
    const minute = 60_000;
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 20].map((n) => nextBackoffMs(n))).toEqual([
      1 * minute,
      2 * minute,
      4 * minute,
      8 * minute,
      16 * minute,
      32 * minute,
      60 * minute,
      60 * minute,
      60 * minute,
      60 * minute
    ]);
  });

  it('nextBackoffMs treats non-positive or invalid input as one failure', () => {
    expect(nextBackoffMs(0)).toBe(60_000);
    expect(nextBackoffMs(-3)).toBe(60_000);
    expect(nextBackoffMs(Number.NaN)).toBe(60_000);
  });

  it('SyncFailureTracker auto-pauses after 5 consecutive failures', () => {
    const tracker = new SyncFailureTracker();
    expect(tracker.snapshot()).toEqual({ consecutiveFailures: 0, autoPaused: false });
    expect(tracker.backoffMs()).toBe(0);

    for (let i = 1; i <= 4; i += 1) {
      const state = tracker.recordFailure();
      expect(state.consecutiveFailures).toBe(i);
      expect(state.autoPaused).toBe(false);
      expect(tracker.autoPaused).toBe(false);
    }
    expect(tracker.backoffMs()).toBe(8 * 60_000);

    const fifth = tracker.recordFailure();
    expect(fifth).toEqual({ consecutiveFailures: 5, autoPaused: true });
    expect(tracker.autoPaused).toBe(true);
    expect(tracker.backoffMs()).toBe(16 * 60_000);

    const sixth = tracker.recordFailure();
    expect(sixth).toEqual({ consecutiveFailures: 6, autoPaused: true });
    expect(tracker.backoffMs()).toBe(32 * 60_000);

    tracker.recordFailure();
    expect(tracker.backoffMs()).toBe(60 * 60_000);
  });

  it('SyncFailureTracker resets on success and on manual reset', () => {
    const tracker = new SyncFailureTracker();
    for (let i = 0; i < 5; i += 1) tracker.recordFailure();
    expect(tracker.autoPaused).toBe(true);
    const afterSuccess = tracker.recordSuccess();
    expect(afterSuccess).toEqual({ consecutiveFailures: 0, autoPaused: false });
    expect(tracker.backoffMs()).toBe(0);

    tracker.recordFailure();
    expect(tracker.reset()).toEqual({ consecutiveFailures: 0, autoPaused: false });
  });

  it('SyncFailureTracker supports a custom threshold', () => {
    const tracker = new SyncFailureTracker(2);
    tracker.recordFailure();
    expect(tracker.autoPaused).toBe(false);
    tracker.recordFailure();
    expect(tracker.autoPaused).toBe(true);
  });
});
