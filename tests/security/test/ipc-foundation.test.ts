import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AppError,
  DEFAULT_APPEARANCE,
  INTERNAL_ERROR_MESSAGE,
  IPC_CHANNELS,
  type AppearanceState
} from '../../../packages/core/src/index.js';
import {
  devOriginFromRendererUrl,
  isChannelAllowedForFrame,
  isMainWindowOnlyChannel,
  isMainWindowSenderFrame,
  isMainWindowSenderUrl,
  isTrustedSenderFrame,
  isTrustedSenderUrl,
  isWidgetAllowedChannel,
  isWidgetSenderFrame,
  isWidgetSenderUrl
} from '../../../apps/desktop/src/main/ipc/trust.js';
import { createIpcRouter, type IpcHandlers } from '../../../apps/desktop/src/main/ipc/router.js';
import {
  APPEARANCE_SETTINGS_KEY,
  DEFAULT_APPEARANCE as SERVICE_DEFAULT_APPEARANCE,
  createAppearanceService
} from '../../../apps/desktop/src/main/services/appearance.js';
import { resolveDataDir } from '../../../apps/desktop/src/main/paths.js';
import { SECURE_WEB_PREFERENCES } from '../../../apps/desktop/src/main/security-core.js';

const DEV_URL = 'http://localhost:5173/app';

describe('security: IPC sender trust', () => {
  it('accepts only cotask://app frame documents in production', () => {
    expect(isTrustedSenderUrl('cotask://app/index.html')).toBe(true);
    expect(isTrustedSenderUrl('cotask://app/widget.html')).toBe(true);
    expect(isTrustedSenderUrl('cotask://app/index.html#/settings')).toBe(true);
    expect(isTrustedSenderUrl('cotask://app/widget.html?transparent=1#folded')).toBe(true);

    expect(isTrustedSenderUrl('cotask://app/')).toBe(false);
    expect(isTrustedSenderUrl('cotask://app/index.html/../secret')).toBe(false);
    expect(isTrustedSenderUrl('cotask://app/secret.html')).toBe(false);
    expect(isTrustedSenderUrl('cotask://evil/index.html')).toBe(false);
    expect(isTrustedSenderUrl('cotask://app.evil.com/index.html')).toBe(false);
    expect(isTrustedSenderUrl('file:///C:/app/index.html')).toBe(false);
    expect(isTrustedSenderUrl('https://app/index.html')).toBe(false);
    expect(isTrustedSenderUrl('https://localhost:5173/index.html')).toBe(false);
    expect(isTrustedSenderUrl('javascript:alert(1)')).toBe(false);
    expect(isTrustedSenderUrl('data:text/html,<h1>x</h1>')).toBe(false);
    expect(isTrustedSenderUrl('')).toBe(false);
    expect(isTrustedSenderUrl('not a url')).toBe(false);
  });

  it('accepts the configured dev renderer origin only when provided', () => {
    expect(devOriginFromRendererUrl(DEV_URL)).toBe('http://localhost:5173');
    expect(devOriginFromRendererUrl('https://dev.cotask.test:8443/app')).toBe('https://dev.cotask.test:8443');
    expect(devOriginFromRendererUrl('file:///C:/app/index.html')).toBeNull();
    expect(devOriginFromRendererUrl('javascript:alert(1)')).toBeNull();
    expect(devOriginFromRendererUrl(undefined)).toBeNull();

    expect(isTrustedSenderUrl(DEV_URL, { devRendererUrl: DEV_URL })).toBe(true);
    expect(isTrustedSenderUrl('http://localhost:5173/index.html', { devRendererUrl: DEV_URL })).toBe(true);
    expect(isTrustedSenderUrl('http://localhost:5174/index.html', { devRendererUrl: DEV_URL })).toBe(false);
    expect(isTrustedSenderUrl('https://localhost:5173/index.html', { devRendererUrl: DEV_URL })).toBe(false);
    expect(isTrustedSenderUrl('http://localhost:5173/index.html')).toBe(false);
  });

  it('restricts usage and session-center writes to the main window frame', () => {
    for (const channel of [
      IPC_CHANNELS.onboardingGet,
      IPC_CHANNELS.onboardingComplete,
      IPC_CHANNELS.systemGetUpdatePreferences,
      IPC_CHANNELS.systemSetUpdatePreferences,
      IPC_CHANNELS.systemCheckUpdate,
      IPC_CHANNELS.systemDownloadUpdate,
      IPC_CHANNELS.systemInstallUpdate,
      IPC_CHANNELS.windowCloseRespond,
      IPC_CHANNELS.agentsCreate,
      IPC_CHANNELS.sessionsDiscover,
      IPC_CHANNELS.sessionsImport,
      IPC_CHANNELS.sessionsRemoveImported,
      IPC_CHANNELS.sessionsContinue,
      IPC_CHANNELS.sessionsManualImport,
      IPC_CHANNELS.sessionsGenerateContextPack,
      IPC_CHANNELS.sessionsStartWithContextPack,
      IPC_CHANNELS.usageGetSummary,
      IPC_CHANNELS.usageExportCsv,
      IPC_CHANNELS.usagePricesUpsert,
      IPC_CHANNELS.usagePricesImport,
      IPC_CHANNELS.usageClear,
      IPC_CHANNELS.usageUpdateSettings,
      IPC_CHANNELS.externalAgentsListModels,
      IPC_CHANNELS.externalAgentsGetQuotas,
      IPC_CHANNELS.externalAgentsGetRuntimeSettings,
      IPC_CHANNELS.externalAgentsSetRuntimeSettings,
      IPC_CHANNELS.externalAgentsCheckLogin,
      IPC_CHANNELS.externalAgentsStartLogin,
      IPC_CHANNELS.externalAgentsCancelLogin,
      IPC_CHANNELS.externalAgentsGetLoginState,
      IPC_CHANNELS.externalAgentsLogout,
      IPC_CHANNELS.externalAgentsOpenLoginUrl
    ]) {
      expect(isMainWindowOnlyChannel(channel), channel).toBe(true);
    }
    expect(isMainWindowOnlyChannel(IPC_CHANNELS.appearanceGet)).toBe(false);
    expect(isMainWindowOnlyChannel(IPC_CHANNELS.tasksList)).toBe(false);
    expect(isMainWindowOnlyChannel(IPC_CHANNELS.sessionsList)).toBe(false);

    const mainFrame = { url: 'cotask://app/index.html', parent: null };
    const widgetFrame = { url: 'cotask://app/widget.html?transparent=1', parent: null };
    const childFrame = { url: 'cotask://app/index.html', parent: {} };
    expect(isChannelAllowedForFrame(IPC_CHANNELS.usageGetSummary, mainFrame)).toBe(true);
    expect(isChannelAllowedForFrame(IPC_CHANNELS.usageGetSummary, widgetFrame)).toBe(false);
    expect(isChannelAllowedForFrame(IPC_CHANNELS.sessionsImport, widgetFrame)).toBe(false);
    expect(isChannelAllowedForFrame(IPC_CHANNELS.usageClear, childFrame)).toBe(false);
    expect(isChannelAllowedForFrame(IPC_CHANNELS.externalAgentsListModels, mainFrame)).toBe(true);
    expect(isChannelAllowedForFrame(IPC_CHANNELS.externalAgentsListModels, widgetFrame)).toBe(
      false
    );
    expect(isChannelAllowedForFrame(IPC_CHANNELS.externalAgentsGetQuotas, mainFrame)).toBe(true);
    expect(isChannelAllowedForFrame(IPC_CHANNELS.externalAgentsGetQuotas, widgetFrame)).toBe(
      false
    );
    expect(
      isChannelAllowedForFrame(IPC_CHANNELS.externalAgentsGetRuntimeSettings, mainFrame)
    ).toBe(true);
    expect(
      isChannelAllowedForFrame(IPC_CHANNELS.externalAgentsGetRuntimeSettings, widgetFrame)
    ).toBe(false);
    expect(
      isChannelAllowedForFrame(IPC_CHANNELS.externalAgentsSetRuntimeSettings, widgetFrame)
    ).toBe(false);
    for (const channel of [
      IPC_CHANNELS.externalAgentsCheckLogin,
      IPC_CHANNELS.externalAgentsStartLogin,
      IPC_CHANNELS.externalAgentsCancelLogin,
      IPC_CHANNELS.externalAgentsGetLoginState,
      IPC_CHANNELS.externalAgentsLogout,
      IPC_CHANNELS.externalAgentsOpenLoginUrl
    ]) {
      expect(isChannelAllowedForFrame(channel, mainFrame), channel).toBe(true);
      expect(isChannelAllowedForFrame(channel, widgetFrame), channel).toBe(false);
    }
    expect(isChannelAllowedForFrame(IPC_CHANNELS.appearanceGet, widgetFrame)).toBe(true);
    expect(isChannelAllowedForFrame(IPC_CHANNELS.appearanceGet, childFrame)).toBe(false);
    expect(isChannelAllowedForFrame(IPC_CHANNELS.usageGetSummary, null)).toBe(false);
    expect(isMainWindowSenderFrame(mainFrame)).toBe(true);
    expect(isMainWindowSenderFrame(widgetFrame)).toBe(false);
    expect(isMainWindowSenderFrame(childFrame)).toBe(false);

    expect(isWidgetSenderUrl('cotask://app/widget.html?transparent=1')).toBe(true);
    expect(isWidgetSenderUrl('cotask://app/index.html')).toBe(false);
    expect(isWidgetSenderUrl('cotask://app/widget.html/../index.html')).toBe(false);
    expect(isWidgetSenderFrame(widgetFrame)).toBe(true);
    expect(isWidgetSenderFrame(mainFrame)).toBe(false);
    expect(isWidgetSenderFrame(childFrame)).toBe(false);
    expect(
      isWidgetSenderUrl('http://localhost:5173/app/widget.html#folded', { devRendererUrl: DEV_URL })
    ).toBe(true);
    expect(isWidgetSenderUrl('http://localhost:5173/app/index.html', { devRendererUrl: DEV_URL })).toBe(false);

    expect(isMainWindowSenderUrl('cotask://app/index.html#/settings')).toBe(true);
    expect(isMainWindowSenderUrl('cotask://app/widget.html')).toBe(false);
    expect(isMainWindowSenderUrl('cotask://app/secret.html')).toBe(false);
    expect(isMainWindowSenderUrl('http://localhost:5173/app', { devRendererUrl: DEV_URL })).toBe(true);
    expect(
      isMainWindowSenderUrl('http://localhost:5173/app/widget.html?x=1', { devRendererUrl: DEV_URL })
    ).toBe(false);
    expect(
      isMainWindowSenderUrl('http://localhost:5173/index.html', { devRendererUrl: DEV_URL })
    ).toBe(false);
    const devRoot = 'http://localhost:5173/';
    expect(isMainWindowSenderUrl(devRoot, { devRendererUrl: devRoot })).toBe(true);
    expect(
      isMainWindowSenderUrl('http://localhost:5173/widget.html', { devRendererUrl: devRoot })
    ).toBe(false);
    expect(
      isWidgetSenderUrl('http://localhost:5173/widget.html', { devRendererUrl: devRoot })
    ).toBe(true);
    expect(
      isWidgetSenderUrl('http://localhost:5173/widget.html#folded', { devRendererUrl: devRoot })
    ).toBe(true);
    expect(
      isWidgetSenderUrl('http://localhost:5173/index.html', { devRendererUrl: devRoot })
    ).toBe(false);
    expect(isWidgetSenderUrl(devRoot, { devRendererUrl: devRoot })).toBe(false);
    const bareDevRoot = 'http://localhost:5173';
    expect(
      isMainWindowSenderUrl('http://localhost:5173/', { devRendererUrl: bareDevRoot })
    ).toBe(true);
    expect(
      isWidgetSenderUrl('http://localhost:5173/widget.html', { devRendererUrl: bareDevRoot })
    ).toBe(true);
    const rootWidgetFrame = { url: 'http://localhost:5173/widget.html', parent: null };
    expect(
      isChannelAllowedForFrame(IPC_CHANNELS.tasksList, rootWidgetFrame, {
        devRendererUrl: bareDevRoot
      })
    ).toBe(true);
    expect(
      isChannelAllowedForFrame(IPC_CHANNELS.sessionsList, rootWidgetFrame, {
        devRendererUrl: bareDevRoot
      })
    ).toBe(false);
  });

  it('requires the top-level frame', () => {
    expect(isTrustedSenderFrame({ url: 'cotask://app/index.html', parent: null })).toBe(true);
    expect(isTrustedSenderFrame({ url: 'cotask://app/index.html', parent: {} })).toBe(false);
    expect(isTrustedSenderFrame({ url: 'cotask://app/widget.html', parent: null })).toBe(true);
    expect(isTrustedSenderFrame({ url: 'cotask://app/secret.html', parent: null })).toBe(false);
    expect(isTrustedSenderFrame({ url: 'https://evil.test/index.html', parent: null })).toBe(false);
    expect(isTrustedSenderFrame(null)).toBe(false);
    expect(isTrustedSenderFrame(undefined)).toBe(false);
  });

  it('allows the widget frame only the explicit widget channel allowlist', () => {
    const mainFrame = { url: 'cotask://app/index.html', parent: null };
    const widgetFrame = { url: 'cotask://app/widget.html?transparent=1', parent: null };
    const widgetAllowed = [
      IPC_CHANNELS.appearanceGet,
      IPC_CHANNELS.appearanceSet,
      IPC_CHANNELS.tasksList,
      IPC_CHANNELS.tasksTransition,
      IPC_CHANNELS.agentsList,
      IPC_CHANNELS.draftParse,
      IPC_CHANNELS.draftCreateTask
    ];
    for (const channel of widgetAllowed) {
      expect(isWidgetAllowedChannel(channel), channel).toBe(true);
      expect(isChannelAllowedForFrame(channel, widgetFrame), channel).toBe(true);
      expect(isChannelAllowedForFrame(channel, mainFrame), channel).toBe(true);
    }
    const widgetDenied = [
      IPC_CHANNELS.tasksGet,
      IPC_CHANNELS.tasksCreate,
      IPC_CHANNELS.agentsCreate,
      IPC_CHANNELS.agentsUpdate,
      IPC_CHANNELS.onboardingGet,
      IPC_CHANNELS.onboardingComplete,
      IPC_CHANNELS.sessionsList,
      IPC_CHANNELS.sessionsStart,
      IPC_CHANNELS.sessionsImport,
      IPC_CHANNELS.proactiveList,
      IPC_CHANNELS.llmGetStatus,
      IPC_CHANNELS.sourcesList,
      IPC_CHANNELS.sourcesUpsert,
      IPC_CHANNELS.inboxList,
      IPC_CHANNELS.inboxConvert,
      IPC_CHANNELS.usageGetSummary,
      IPC_CHANNELS.systemGetStatus,
      IPC_CHANNELS.systemCheckUpdate,
      IPC_CHANNELS.systemDownloadUpdate,
      IPC_CHANNELS.systemInstallUpdate,
      IPC_CHANNELS.windowCloseRespond
    ];
    for (const channel of widgetDenied) {
      expect(isWidgetAllowedChannel(channel), channel).toBe(false);
      expect(isChannelAllowedForFrame(channel, widgetFrame), channel).toBe(false);
      expect(isChannelAllowedForFrame(channel, mainFrame), channel).toBe(true);
    }
  });
});

describe('security: IPC router', () => {
  const readyStatus = { status: 'ready', readonly: false, message: null } as const;

  function makeHandlers(overrides: Partial<IpcHandlers> = {}): IpcHandlers {
    return {
      'appearance:get': () => ({ mode: 'system', accent: 'jade' }),
      'appearance:set': (patch) => ({ mode: patch.mode ?? 'system', accent: patch.accent ?? 'jade' }),
      'system:get-status': () => readyStatus,
      ...overrides
    };
  }

  it('routes valid requests and validates outputs', async () => {
    const router = createIpcRouter(makeHandlers());
    await expect(router.invoke('appearance:get', undefined)).resolves.toEqual({
      ok: true,
      data: { mode: 'system', accent: 'jade' }
    });
    await expect(router.invoke('appearance:set', { accent: 'amber' })).resolves.toEqual({
      ok: true,
      data: { mode: 'system', accent: 'amber' }
    });
    await expect(router.invoke('system:get-status', undefined)).resolves.toEqual({
      ok: true,
      data: readyStatus
    });
  });

  it('rejects unknown channels without invoking handlers', async () => {
    const router = createIpcRouter(makeHandlers());
    const result = await router.invoke('appearance:changed', undefined);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('UNSUPPORTED');
    expect(result.error.details).toEqual({ channel: 'appearance:changed' });

    const proto = await router.invoke('toString', undefined);
    expect(proto.ok).toBe(false);
    if (!proto.ok) expect(proto.error.code).toBe('UNSUPPORTED');
  });

  it('rejects malformed input with path/code issues and never calls the handler', async () => {
    let calls = 0;
    const router = createIpcRouter(
      makeHandlers({
        'appearance:set': () => {
          calls += 1;
          return { mode: 'dark', accent: 'jade' };
        }
      })
    );
    for (const bad of [{}, null, 'dark', [], { mode: 'neon' }, { accent: 'blue' }, { mode: 'dark', extra: 1 }]) {
      const result = await router.invoke('appearance:set', bad);
      expect(result.ok, JSON.stringify(bad)).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('VALIDATION_FAILED');
        const details = result.error.details as { channel: string; issues: Array<Record<string, unknown>> };
        expect(details.channel).toBe('appearance:set');
        expect(details.issues.length).toBeGreaterThan(0);
        for (const issue of details.issues) {
          expect(Object.keys(issue).sort()).toEqual(['code', 'path']);
          expect(typeof issue.code).toBe('string');
          expect(typeof issue.path).toBe('string');
        }
      }
    }
    const extra = await router.invoke('appearance:get', {});
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.error.code).toBe('VALIDATION_FAILED');
    expect(calls).toBe(0);
  });

  it('reports UNSUPPORTED when a channel has no handler', async () => {
    const router = createIpcRouter({});
    const result = await router.invoke('appearance:get', undefined);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('UNSUPPORTED');
      expect(result.error.details).toEqual({ channel: 'appearance:get' });
    }
  });

  it('serializes AppError without leaking internal details', async () => {
    const router = createIpcRouter(
      makeHandlers({
        'appearance:set': () => {
          throw new AppError('DB_READ_ONLY', '数据库处于只读模式，无法保存修改');
        }
      })
    );
    const result = await router.invoke('appearance:set', { mode: 'dark' });
    expect(result).toEqual({
      ok: false,
      error: { code: 'DB_READ_ONLY', message: '数据库处于只读模式，无法保存修改' }
    });
  });

  it('redacts unexpected handler failures and reports them internally', async () => {
    const reported: Array<{ channel: string; error: unknown }> = [];
    const secret = new Error('secret-token=/home/user/.ssh/id_rsa');
    const router = createIpcRouter(
      makeHandlers({
        'appearance:set': () => {
          throw secret;
        }
      }),
      { onInternalError: (info) => reported.push(info) }
    );
    const result = await router.invoke('appearance:set', { mode: 'dark' });
    expect(result).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: INTERNAL_ERROR_MESSAGE }
    });
    expect(JSON.stringify(result)).not.toContain('secret-token');
    expect(reported).toHaveLength(1);
    expect(reported[0]?.channel).toBe('appearance:set');
    expect(reported[0]?.error).toBe(secret);
  });

  it('treats invalid handler output as an internal error', async () => {
    const reported: Array<{ channel: string; error: unknown }> = [];
    const router = createIpcRouter(
      makeHandlers({
        'appearance:get': () => ({ mode: 'dark' }) as unknown as AppearanceState,
        'system:get-status': () => ({ status: 'ready', readonly: false, message: null, secret: 'x' }) as never
      }),
      { onInternalError: (info) => reported.push(info) }
    );
    const missing = await router.invoke('appearance:get', undefined);
    expect(missing).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: INTERNAL_ERROR_MESSAGE }
    });
    const extra = await router.invoke('system:get-status', undefined);
    expect(extra).toEqual({
      ok: false,
      error: { code: 'INTERNAL', message: INTERNAL_ERROR_MESSAGE }
    });
    expect(reported.map((entry) => entry.channel)).toEqual(['appearance:get', 'system:get-status']);
  });
});

describe('security: appearance service', () => {
  function createHarness(initial: unknown) {
    let stored = initial;
    const sets: Array<{ key: string; value: unknown; now?: Date }> = [];
    const themeCalls: string[] = [];
    const broadcasts: AppearanceState[] = [];
    const now = new Date('2026-12-25T00:00:00.000Z');
    const service = createAppearanceService({
      store: {
        get: () => stored,
        set: (key, value, at) => {
          sets.push({ key, value, now: at });
          stored = value;
        }
      },
      themeSource: {
        setThemeSource: (mode) => {
          themeCalls.push(mode);
        }
      },
      broadcast: (state) => broadcasts.push(state),
      now: () => now
    });
    return { service, sets, themeCalls, broadcasts, now };
  }

  it('loads persisted appearance or falls back to defaults', () => {
    const loaded = createHarness({ mode: 'dark', accent: 'violet' });
    expect(loaded.service.get()).toEqual({ mode: 'dark', accent: 'violet' });
    expect(loaded.themeCalls).toEqual(['dark']);
    expect(loaded.sets).toHaveLength(0);
    expect(loaded.broadcasts).toHaveLength(0);

    for (const invalid of [undefined, null, 'garbage', { mode: 'neon', accent: 'jade' }, { mode: 'dark' }]) {
      const fallback = createHarness(invalid);
      expect(fallback.service.get()).toEqual(DEFAULT_APPEARANCE);
      expect(fallback.themeCalls).toEqual(['system']);
    }
    expect(SERVICE_DEFAULT_APPEARANCE).toEqual(DEFAULT_APPEARANCE);
  });

  it('persists merged patches, updates the native theme and broadcasts copies', () => {
    const { service, sets, themeCalls, broadcasts, now } = createHarness({ mode: 'dark', accent: 'jade' });
    themeCalls.length = 0;

    const returned = service.set({ accent: 'amber' });
    expect(returned).toEqual({ mode: 'dark', accent: 'amber' });
    expect(sets).toEqual([
      { key: APPEARANCE_SETTINGS_KEY, value: { mode: 'dark', accent: 'amber' }, now }
    ]);
    expect(themeCalls).toEqual(['dark']);
    expect(broadcasts).toEqual([{ mode: 'dark', accent: 'amber' }]);

    service.set({ mode: 'light' });
    expect(service.get()).toEqual({ mode: 'light', accent: 'amber' });
    expect(themeCalls).toEqual(['dark', 'light']);
    expect(broadcasts[1]).toEqual({ mode: 'light', accent: 'amber' });

    returned.accent = 'crimson';
    broadcasts[0]!.mode = 'system';
    expect(service.get()).toEqual({ mode: 'light', accent: 'amber' });

    const copy = service.get();
    copy.mode = 'system';
    expect(service.get()).toEqual({ mode: 'light', accent: 'amber' });
  });

  it('rejects invalid patches before touching storage, theme or broadcast', () => {
    const { service, sets, themeCalls, broadcasts } = createHarness({ mode: 'dark', accent: 'jade' });
    themeCalls.length = 0;
    for (const bad of [{}, { mode: 'neon' }, { accent: 'blue' }, { mode: 'dark', extra: true }, null]) {
      expect(() => service.set(bad as never)).toThrowError(AppError);
      try {
        service.set(bad as never);
      } catch (error) {
        expect((error as AppError).code).toBe('VALIDATION_FAILED');
        const details = (error as AppError).details as { issues: Array<Record<string, unknown>> };
        expect(Array.isArray(details.issues)).toBe(true);
        for (const issue of details.issues) {
          expect(Object.keys(issue).sort()).toEqual(['code', 'path']);
        }
      }
    }
    expect(service.get()).toEqual({ mode: 'dark', accent: 'jade' });
    expect(sets).toHaveLength(0);
    expect(themeCalls).toHaveLength(0);
    expect(broadcasts).toHaveLength(0);
  });

  it('keeps state, native theme and broadcast unchanged when persistence fails', () => {
    const themeCalls: string[] = [];
    const broadcasts: AppearanceState[] = [];
    const service = createAppearanceService({
      store: {
        get: () => ({ mode: 'dark', accent: 'jade' }),
        set: () => {
          throw new AppError('DB_READ_ONLY', '数据库处于只读模式，无法保存修改');
        }
      },
      themeSource: {
        setThemeSource: (mode) => {
          themeCalls.push(mode);
        }
      },
      broadcast: (state) => broadcasts.push(state)
    });
    themeCalls.length = 0;

    expect(() => service.set({ mode: 'light', accent: 'ink' })).toThrowError(AppError);
    try {
      service.set({ mode: 'light', accent: 'ink' });
    } catch (error) {
      expect((error as AppError).code).toBe('DB_READ_ONLY');
    }
    expect(service.get()).toEqual({ mode: 'dark', accent: 'jade' });
    expect(themeCalls).toHaveLength(0);
    expect(broadcasts).toHaveLength(0);
  });
});

describe('security: desktop paths and web preferences', () => {
  it('ignores COTASK_DATA_DIR for packaged builds', () => {
    expect(
      resolveDataDir({ isPackaged: true, userDataDir: 'C:/Users/me/AppData/Roaming/CoTask', envDataDir: 'C:/evil' })
    ).toBe('C:/Users/me/AppData/Roaming/CoTask');
  });

  it('honors non-empty COTASK_DATA_DIR only in unpackaged builds', () => {
    expect(resolveDataDir({ isPackaged: false, userDataDir: 'C:/user-data', envDataDir: 'C:/custom-data' })).toBe(
      path.resolve('C:/custom-data')
    );
    expect(resolveDataDir({ isPackaged: false, userDataDir: 'C:/user-data', envDataDir: '  C:/trimmed  ' })).toBe(
      path.resolve('C:/trimmed')
    );
    expect(resolveDataDir({ isPackaged: false, userDataDir: 'C:/user-data', envDataDir: 'relative/data' })).toBe(
      path.resolve('relative/data')
    );
    expect(resolveDataDir({ isPackaged: false, userDataDir: 'C:/user-data', envDataDir: '   ' })).toBe(
      'C:/user-data'
    );
    expect(resolveDataDir({ isPackaged: false, userDataDir: 'C:/user-data' })).toBe('C:/user-data');
    expect(resolveDataDir({ isPackaged: false, userDataDir: 'C:/user-data', envDataDir: '' })).toBe(
      'C:/user-data'
    );
  });

  it('enforces hardened renderer web preferences', () => {
    expect(SECURE_WEB_PREFERENCES).toEqual({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false
    });
  });

  it('preload wires every core IPC channel literal', () => {
    const preloadPath = fileURLToPath(new URL('../../../apps/desktop/src/preload/index.ts', import.meta.url));
    const source = readFileSync(preloadPath, 'utf8');
    for (const channel of Object.values(IPC_CHANNELS)) {
      expect(source).toContain(`'${channel}'`);
    }
  });
});
