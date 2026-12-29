import { describe, expect, it } from 'vitest';
import type { NotificationRecord } from '../../src/main/db/repos/notifications';
import {
  createAppShortcutService,
  type GlobalShortcutTarget
} from '../../src/main/services/app-shortcuts';
import {
  createNotificationService,
  sanitizeNotificationRoute,
  sanitizeNotificationText,
  sessionNoticeToNotification,
  type NotificationInput,
  type SystemNotificationPayload
} from '../../src/main/services/notifications/notification-service';
import { createQuitGuard } from '../../src/main/services/quit-guard';
import { buildTrayMenuModel, type TrayMenuState } from '../../src/main/services/tray-menu';
import {
  readWindowCloseBehavior,
  rememberWindowCloseBehavior,
  resolveWindowCloseIntent,
  WINDOW_CLOSE_BEHAVIOR_SETTINGS_KEY,
  type WindowCloseStore
} from '../../src/main/services/window-close';

function record(overrides: Partial<NotificationRecord> = {}): NotificationRecord {
  return {
    id: 'notif-1',
    type: 'system',
    title: 'CoTask 通知',
    body: null,
    read: false,
    targetRoute: null,
    createdAt: '2026-12-25T00:00:00.000Z',
    readAt: null,
    ...overrides
  };
}

describe('tray menu model', () => {
  it('reflects widget visibility, folding and click-through state', () => {
    const base: TrayMenuState = { widgetVisible: true, folded: false, clickThrough: false, runningAgents: false };
    const visible = buildTrayMenuModel(base);
    expect(visible.map((item) => item.id)).toEqual([
      'show-main',
      'toggle-widget',
      'toggle-fold',
      'click-through',
      'separator-1',
      'quick-capture',
      'new-task',
      'separator-2',
      'quit'
    ]);
    expect(visible.find((item) => item.id === 'toggle-widget')).toMatchObject({
      label: '隐藏待办窗',
      action: 'toggle-widget'
    });
    expect(visible.find((item) => item.id === 'toggle-fold')).toMatchObject({
      label: '折叠为胶囊',
      action: 'toggle-fold',
      enabled: true
    });
    expect(visible.find((item) => item.id === 'click-through')).toMatchObject({
      label: '开启点击穿透',
      action: 'toggle-click-through'
    });

    const hidden = buildTrayMenuModel({ ...base, widgetVisible: false, folded: true, clickThrough: true });
    expect(hidden.find((item) => item.id === 'toggle-widget')?.label).toBe('显示待办窗');
    expect(hidden.find((item) => item.id === 'toggle-fold')).toMatchObject({
      label: '展开待办窗',
      enabled: false
    });
    expect(hidden.find((item) => item.id === 'click-through')).toMatchObject({
      label: '恢复鼠标交互',
      action: 'restore-click-through'
    });
    expect(hidden.filter((item) => item.type === 'separator')).toHaveLength(2);
  });
});

describe('window close behavior', () => {
  it('stores and reads a remembered non-cancel close action', () => {
    const values = new Map<string, unknown>();
    const store: WindowCloseStore = {
      get: (key) => values.get(key),
      set: (key, value) => {
        values.set(key, value);
      }
    };
    expect(readWindowCloseBehavior(store)).toBeNull();
    rememberWindowCloseBehavior(store, 'minimize-to-tray', new Date('2026-12-29T00:00:00.000Z'));
    expect(values.get(WINDOW_CLOSE_BEHAVIOR_SETTINGS_KEY)).toBe('minimize-to-tray');
    expect(readWindowCloseBehavior(store)).toBe('minimize-to-tray');
  });

  it('ignores missing, unknown or tampered settings values', () => {
    expect(readWindowCloseBehavior({ get: () => undefined, set: () => undefined })).toBeNull();
    expect(readWindowCloseBehavior({ get: () => 'prompt', set: () => undefined })).toBeNull();
    expect(readWindowCloseBehavior({ get: () => 'cancel', set: () => undefined })).toBeNull();
    expect(
      readWindowCloseBehavior({ get: () => ({ action: 'quit' }), set: () => undefined })
    ).toBeNull();
  });

  it('resolves remembered intent and prompts again when the tray is unavailable', () => {
    expect(resolveWindowCloseIntent(null, true)).toBe('prompt');
    expect(resolveWindowCloseIntent(null, false)).toBe('prompt');
    expect(resolveWindowCloseIntent('quit', true)).toBe('quit');
    expect(resolveWindowCloseIntent('quit', false)).toBe('quit');
    expect(resolveWindowCloseIntent('minimize-to-tray', true)).toBe('minimize-to-tray');
    expect(resolveWindowCloseIntent('minimize-to-tray', false)).toBe('prompt');
  });
});

describe('quit guard', () => {
  it('quits immediately when no agents are running', async () => {
    let quitCalls = 0;
    const guard = createQuitGuard({
      hasRunningAgents: () => false,
      confirm: () => false,
      onQuit: () => {
        quitCalls += 1;
      }
    });
    expect(guard.hasRunningAgents()).toBe(false);
    await expect(guard.requestQuit()).resolves.toBe(true);
    expect(guard.isQuitAllowed()).toBe(true);
    expect(quitCalls).toBe(1);
    await guard.requestQuit();
    expect(quitCalls).toBe(2);
  });

  it('requires confirmation while agents run and honors cancel', async () => {
    let running = true;
    let confirmCalls = 0;
    let quitCalls = 0;
    let answer = false;
    const guard = createQuitGuard({
      hasRunningAgents: () => running,
      confirm: () => {
        confirmCalls += 1;
        return answer;
      },
      onQuit: () => {
        quitCalls += 1;
      }
    });
    await expect(guard.requestQuit()).resolves.toBe(false);
    expect(confirmCalls).toBe(1);
    expect(quitCalls).toBe(0);
    expect(guard.isQuitAllowed()).toBe(false);

    answer = true;
    await expect(guard.requestQuit()).resolves.toBe(true);
    expect(confirmCalls).toBe(2);
    expect(quitCalls).toBe(1);
    expect(guard.isQuitAllowed()).toBe(true);

    running = false;
    expect(guard.hasRunningAgents()).toBe(false);
  });

  it('ignores concurrent quit requests while the dialog is open', async () => {
    let resolveConfirm: ((value: boolean) => void) | undefined;
    let confirmCalls = 0;
    const guard = createQuitGuard({
      hasRunningAgents: () => true,
      confirm: () =>
        new Promise<boolean>((resolve) => {
          confirmCalls += 1;
          resolveConfirm = resolve;
        }),
      onQuit: () => undefined
    });
    const first = guard.requestQuit();
    const second = guard.requestQuit();
    await expect(second).resolves.toBe(false);
    expect(confirmCalls).toBe(1);
    resolveConfirm?.(true);
    await expect(first).resolves.toBe(true);
    expect(guard.isQuitAllowed()).toBe(true);
  });

  it('lets the guard try again after confirmation rejects', async () => {
    let attempts = 0;
    const guard = createQuitGuard({
      hasRunningAgents: () => true,
      confirm: () => {
        attempts += 1;
        if (attempts === 1) throw new Error('dialog unavailable');
        return true;
      },
      onQuit: () => undefined
    });
    await expect(guard.requestQuit()).rejects.toThrow('dialog unavailable');
    await expect(guard.requestQuit()).resolves.toBe(true);
    expect(attempts).toBe(2);
  });
});

describe('app shortcuts service', () => {
  function fakeTarget(behavior: {
    register?: (accelerator: string) => boolean;
    isRegistered?: (accelerator: string) => boolean;
  }): { target: GlobalShortcutTarget; registered: Map<string, () => void>; unregistered: string[] } {
    const registered = new Map<string, () => void>();
    const unregistered: string[] = [];
    const target: GlobalShortcutTarget = {
      register: (accelerator, callback) => {
        const accepted = behavior.register ? behavior.register(accelerator) : true;
        if (accepted) registered.set(accelerator, callback);
        return accepted;
      },
      unregister: (accelerator) => {
        unregistered.push(accelerator);
        registered.delete(accelerator);
      },
      isRegistered: (accelerator) =>
        behavior.isRegistered ? behavior.isRegistered(accelerator) : registered.has(accelerator)
    };
    return { target, registered, unregistered };
  }

  it('registers the primary accelerator, invokes the handler and disposes cleanly', () => {
    const { target, registered, unregistered } = fakeTarget({});
    let triggered = 0;
    const service = createAppShortcutService({
      target,
      handlers: { 'quick-capture': () => (triggered += 1) }
    });
    expect(service.getActiveAccelerator('quick-capture')).toBe('CommandOrControl+Shift+Space');
    expect(service.getRegistered()).toEqual([
      { id: 'quick-capture', accelerator: 'CommandOrControl+Shift+Space' }
    ]);
    registered.get('CommandOrControl+Shift+Space')?.();
    expect(triggered).toBe(1);
    service.dispose();
    expect(service.getRegistered()).toEqual([]);
    expect(unregistered).toEqual(['CommandOrControl+Shift+Space']);
  });

  it('falls back to the next candidate when the OS rejects registration', () => {
    const { target } = fakeTarget({
      register: (accelerator) => accelerator === 'Alt+Shift+Space'
    });
    const service = createAppShortcutService({
      target,
      handlers: { 'quick-capture': () => undefined }
    });
    expect(service.getActiveAccelerator('quick-capture')).toBe('Alt+Shift+Space');
    service.dispose();
  });

  it('discards a registration that is not actually active and logs when all candidates fail', () => {
    const logs: string[] = [];
    let attempts = 0;
    const { target, unregistered } = fakeTarget({
      register: () => true,
      isRegistered: () => false
    });
    const service = createAppShortcutService({
      target,
      specs: [{ id: 'quick-capture', candidates: ['A', 'B'] }],
      handlers: { 'quick-capture': () => undefined },
      log: (message) => logs.push(message)
    });
    attempts += unregistered.length;
    expect(attempts).toBe(2);
    expect(service.getActiveAccelerator('quick-capture')).toBeNull();
    expect(service.getRegistered()).toEqual([]);
    expect(unregistered).toEqual(['A', 'B']);
    expect(logs.some((line) => line.includes('could not be registered'))).toBe(true);
    expect(() => service.dispose()).not.toThrow();
  });

  it('catches handler failures and keeps the service usable', () => {
    const { target, registered } = fakeTarget({});
    const logs: string[] = [];
    let calls = 0;
    createAppShortcutService({
      target,
      specs: [{ id: 'quick-capture', candidates: ['A'] }],
      handlers: {
        'quick-capture': () => {
          calls += 1;
          if (calls === 1) throw new Error('boom');
        }
      },
      log: (message) => logs.push(message)
    });
    const callback = registered.get('A');
    expect(() => callback?.()).not.toThrow();
    expect(() => callback?.()).not.toThrow();
    expect(calls).toBe(2);
  });
});

describe('notification service', () => {
  it('sanitizes control characters and truncates with an ellipsis', () => {
    expect(sanitizeNotificationText('  第一行\n\t第二行\u0007  ', 40)).toBe('第一行 第二行');
    expect(sanitizeNotificationText('   ', 10)).toBeNull();
    expect(sanitizeNotificationText(undefined, 10)).toBeNull();
    const long = 'abcdefghij';
    expect(sanitizeNotificationText(long, 5)).toBe('abcd…');
    expect(sanitizeNotificationText(long, 10)).toBe(long);
    expect(sanitizeNotificationText(long, 1)).toBe('a');
    expect(sanitizeNotificationText(long, 0)).toBe('');
  });

  it('only accepts single-leading-slash relative routes', () => {
    expect(sanitizeNotificationRoute(' /tasks?task=abc ')).toBe('/tasks?task=abc');
    expect(sanitizeNotificationRoute('/sessions?session=a%20b')).toBe('/sessions?session=a%20b');
    expect(sanitizeNotificationRoute('tasks')).toBeNull();
    expect(sanitizeNotificationRoute('//evil.example')).toBeNull();
    expect(sanitizeNotificationRoute('javascript:alert(1)')).toBeNull();
    expect(sanitizeNotificationRoute('/tasks?x=1\\y')).toBeNull();
    expect(sanitizeNotificationRoute('/tasks?x=a b')).toBeNull();
    expect(sanitizeNotificationRoute('/tasks?x=a\nb')).toBeNull();
    expect(sanitizeNotificationRoute(`/${'a'.repeat(512)}`)).toBeNull();
    expect(sanitizeNotificationRoute(null)).toBeNull();
  });

  it('maps every session notice kind to a notification', () => {
    const sessionId = 'sess/with space';
    expect(
      sessionNoticeToNotification({ kind: 'permission', sessionId, title: '整理会议纪要' })
    ).toEqual({
      type: 'permission',
      title: '需要你的授权',
      body: '会话「整理会议纪要」正在等待你确认权限',
      targetRoute: '/sessions?session=sess%2Fwith%20space'
    });
    expect(
      sessionNoticeToNotification({ kind: 'waiting_user', sessionId: 's2', title: '草稿' })
    ).toMatchObject({
      type: 'waiting_user',
      title: '智能体需要你的回复',
      body: '会话「草稿」等待你补充说明',
      targetRoute: '/sessions?session=s2'
    });
    expect(
      sessionNoticeToNotification({ kind: 'acceptance', sessionId: 's3', title: '周报' })
    ).toMatchObject({
      type: 'acceptance',
      title: '任务等待验收',
      body: '会话「周报」已完成本轮执行，等待你验收'
    });
    expect(
      sessionNoticeToNotification({
        kind: 'error',
        sessionId: 's4',
        title: '崩溃',
        detail: '智能体进程\n意外退出'
      })
    ).toMatchObject({
      type: 'session_error',
      title: '会话异常',
      body: '会话「崩溃」已中断：智能体进程 意外退出'
    });
    expect(
      sessionNoticeToNotification({ kind: 'error', sessionId: 's5', title: '' })
    ).toMatchObject({
      title: '会话异常',
      body: '会话「智能体会话」已中断'
    });
  });

  it('persists sanitized notifications and shows the system payload', () => {
    const inserted: Array<{ input: NotificationInput; now?: Date }> = [];
    const shown: SystemNotificationPayload[] = [];
    const now = new Date('2026-12-25T01:02:03.000Z');
    const service = createNotificationService({
      store: {
        insert: (input, at) => {
          inserted.push(at ? { input, now: at } : { input });
          return record({
            type: input.type,
            title: input.title,
            body: input.body ?? null,
            targetRoute: input.targetRoute ?? null,
            createdAt: at?.toISOString() ?? now.toISOString()
          });
        }
      },
      showSystem: (payload) => shown.push(payload),
      now: () => now
    });
    const result = service.notify({
      type: 'permission',
      title: '  需要\n授权  ',
      body: `x`.repeat(300),
      targetRoute: '/sessions?session=abc'
    });
    expect(result).toMatchObject({
      type: 'permission',
      title: '需要 授权',
      targetRoute: '/sessions?session=abc'
    });
    expect(result?.body?.endsWith('…')).toBe(true);
    expect(result?.body?.length).toBe(280);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.now).toEqual(now);
    expect(shown).toEqual([
      {
        type: 'permission',
        title: '需要 授权',
        body: `x`.repeat(279) + '…',
        targetRoute: '/sessions?session=abc'
      }
    ]);
  });

  it('normalizes unknown types and rejects unsafe routes before persisting', () => {
    const shown: SystemNotificationPayload[] = [];
    const service = createNotificationService({
      store: { insert: (input) => record({ type: input.type, title: input.title, targetRoute: input.targetRoute ?? null }) },
      showSystem: (payload) => shown.push(payload)
    });
    const result = service.notify({
      type: 'unknown' as never,
      title: '   ',
      targetRoute: 'https://evil.example'
    });
    expect(result).toMatchObject({ type: 'system', title: 'CoTask 通知', targetRoute: null });
    expect(shown).toEqual([
      { type: 'system', title: 'CoTask 通知', body: '', targetRoute: null }
    ]);
  });

  it('isolates persistence and system notification failures', () => {
    const logs: string[] = [];
    const shown: SystemNotificationPayload[] = [];
    const failingStore = createNotificationService({
      store: {
        insert: () => {
          throw new Error('disk full');
        }
      },
      showSystem: (payload) => shown.push(payload),
      log: (message) => logs.push(message)
    });
    expect(failingStore.notify({ type: 'system', title: '提示' })).toBeNull();
    expect(shown).toHaveLength(1);
    expect(logs.some((line) => line.includes('disk full'))).toBe(true);

    const failingSystem = createNotificationService({
      store: { insert: (input) => record({ type: input.type, title: input.title }) },
      showSystem: () => {
        throw new Error('no notification daemon');
      },
      log: (message) => logs.push(message)
    });
    expect(failingSystem.notify({ type: 'system', title: '提示' })).toMatchObject({ title: '提示' });
    expect(logs.some((line) => line.includes('no notification daemon'))).toBe(true);
  });
});
