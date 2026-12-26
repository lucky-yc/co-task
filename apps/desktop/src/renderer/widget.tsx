import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '@cotast/ui';
import type { TaskDto } from '@cotast/core';
import { AGENTS, TODOS } from './fixtures/data';
import type { TodoItem } from './fixtures/types';
import { TodoWidget } from './widget/TodoWidget';
import { mapTasksToTodoItems } from './widget/widget-live';
import { createAppearancePersistence } from './appearance-persistence';
import '@cotast/ui/tokens.css';
import './widget-transparent.css';

/**
 * Standalone widget renderer (widget.html).
 * The window can be driven through the URL hash for quick visual states:
 *   #folded, #privacy, #clickthrough, or combinations like #folded-privacy / #folded&privacy.
 */
interface WidgetHashFlags {
  folded: boolean;
  privacy: boolean;
  clickThrough: boolean;
}

function parseWidgetHash(hash: string): WidgetHashFlags {
  const tokens = hash
    .replace(/^#/, '')
    .toLowerCase()
    .split(/[&,/]/)
    .flatMap((part) => part.split('+'))
    .flatMap((part) => (part.includes('-') ? part.split('-') : [part]))
    .map((part) => part.trim())
    .filter(Boolean);

  return {
    folded: tokens.includes('folded') || tokens.includes('capsule'),
    privacy: tokens.includes('privacy') || tokens.includes('mask'),
    clickThrough: tokens.includes('clickthrough') || tokens.includes('passthrough')
  };
}

function readFlags(): WidgetHashFlags {
  return parseWidgetHash(window.location.hash);
}

function parseQuickTodo(raw: string): { title: string; priority: TodoItem['priority'] } {
  const high = /[!！]\s*高/.test(raw);
  const low = /[!！]\s*低/.test(raw);
  const title = raw.replace(/[!！]\s*(高|低)/g, '').trim();
  return {
    title: title || raw.trim(),
    priority: high ? 'high' : low ? 'low' : 'medium'
  };
}

function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `widget:${crypto.randomUUID()}`;
  }
  return `widget:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '未知错误';
}

const UNDO_DISMISS_MS = 5000;

function Widget() {
  const api = typeof window !== 'undefined' ? window.api : undefined;
  const widgetBridge = api?.widget;
  const workspaceApisAvailable = Boolean(api?.tasks && api?.drafts && api?.agents);

  const [fixtureItems, setFixtureItems] = useState<TodoItem[]>(() => TODOS.map((todo) => ({ ...todo })));
  const [liveTasks, setLiveTasks] = useState<TaskDto[]>([]);
  const [liveAgents, setLiveAgents] = useState<Array<{ id: string; name: string }>>([]);
  const [liveEnabled, setLiveEnabled] = useState(workspaceApisAvailable);
  const [liveLoaded, setLiveLoaded] = useState(false);
  const liveLoadedRef = useRef(false);

  const [flags, setFlags] = useState<WidgetHashFlags>(() => readFlags());
  const [opacity, setOpacity] = useState(0.88);
  const [windowOpacity, setWindowOpacity] = useState(1);
  const [alwaysOnTop, setAlwaysOnTop] = useState(true);
  const [showCompleted, setShowCompleted] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ taskId: string; title: string } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearUndoTimer = useCallback(() => {
    if (undoTimer.current) {
      clearTimeout(undoTimer.current);
      undoTimer.current = null;
    }
  }, []);

  const showUndo = useCallback(
    (next: { taskId: string; title: string }) => {
      clearUndoTimer();
      setUndo(next);
      undoTimer.current = setTimeout(() => {
        undoTimer.current = null;
        setUndo(null);
      }, UNDO_DISMISS_MS);
    },
    [clearUndoTimer]
  );

  useEffect(() => () => clearUndoTimer(), [clearUndoTimer]);

  useEffect(() => {
    if (!flags.privacy) return;
    clearUndoTimer();
    setUndo(null);
  }, [flags.privacy, clearUndoTimer]);

  useEffect(() => {
    const onHashChange = () => setFlags(readFlags());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    if (!widgetBridge) return;
    let active = true;
    const apply = (state: WidgetBridgeState) => {
      if (!active) return;
      setFlags({ folded: state.folded, privacy: state.privacy, clickThrough: state.clickThrough });
      setOpacity(Math.min(1, Math.max(0.2, state.alpha / 100)));
      setWindowOpacity(Math.min(1, Math.max(0.2, state.windowOpacity / 100)));
      setAlwaysOnTop(state.alwaysOnTop);
    };
    void widgetBridge
      .getState()
      .then(apply)
      .catch(() => {
        // keep local hash-driven defaults when the main-process bridge is unavailable
      });
    const off = widgetBridge.onState(apply);
    return () => {
      active = false;
      off();
    };
  }, [widgetBridge]);

  const refreshLive = useCallback(async () => {
    const liveApi = typeof window !== 'undefined' ? window.api : undefined;
    if (!liveApi?.tasks || !liveApi?.agents) return;
    try {
      const [taskResult, agentResult] = await Promise.all([liveApi.tasks.list(), liveApi.agents.list()]);
      setLiveTasks(taskResult.tasks);
      setLiveAgents(agentResult.agents.map((agent) => ({ id: agent.id, name: agent.name })));
      liveLoadedRef.current = true;
      setLiveLoaded(true);
    } catch (error) {
      if (!liveLoadedRef.current && errorMessage(error).includes('No handler registered')) {
        setLiveEnabled(false);
        return;
      }
      setNotice(`同步待办失败：${errorMessage(error)}`);
    }
  }, []);

  useEffect(() => {
    if (!liveEnabled) return;
    let disposed = false;
    void refreshLive();
    const liveApi = typeof window !== 'undefined' ? window.api : undefined;
    const off = liveApi?.workspace?.onChanged((event) => {
      if (!event.scopes.some((scope) => scope === 'tasks' || scope === 'sessions' || scope === 'proactive')) {
        return;
      }
      if (disposed) return;
      void refreshLive();
    });
    return () => {
      disposed = true;
      off?.();
    };
  }, [liveEnabled, refreshLive]);

  const liveItems = useMemo(() => mapTasksToTodoItems(liveTasks), [liveTasks]);
  const items = liveEnabled && liveLoaded ? liveItems : fixtureItems;

  const agentLabel = useMemo(() => {
    const names = new Map<string, string>(
      liveEnabled && liveLoaded
        ? liveAgents.map((agent) => [agent.id, agent.name])
        : AGENTS.map((agent) => [agent.id, agent.name])
    );
    return (agentId: string) => names.get(agentId);
  }, [liveEnabled, liveLoaded, liveAgents]);

  const handleToggle = async (id: string) => {
    setNotice(null);
    if (!liveEnabled) {
      setFixtureItems((prev) => prev.map((item) => (item.id === id ? { ...item, done: !item.done } : item)));
      return;
    }
    const liveApi = window.api;
    const task = liveTasks.find((candidate) => candidate.id === id);
    if (!liveApi?.tasks || !task) return;
    try {
      if (task.status === 'todo') {
        await liveApi.tasks.transition({ taskId: id, action: 'complete_manually' });
        await refreshLive();
        showUndo({ taskId: id, title: task.title });
      } else if (task.status === 'done') {
        await liveApi.tasks.transition({ taskId: id, action: 'reopen' });
        await refreshLive();
        clearUndoTimer();
        setUndo(null);
      } else if (task.status === 'waiting_user') {
        liveApi.widget.openTask({ taskId: id });
        setNotice('该任务正在等待你回复，已打开任务详情');
      } else {
        setNotice('仅「未执行」任务可在此完成');
      }
    } catch (error) {
      setNotice(`更新任务失败：${errorMessage(error)}`);
    }
  };

  const handleAdd = async (raw: string) => {
    setNotice(null);
    if (!liveEnabled) {
      const { title, priority } = parseQuickTodo(raw);
      const next: TodoItem = {
        id: `todo_local_${Date.now()}`,
        title,
        done: false,
        priority,
        dueLabel: '今天',
        waitingUser: false
      };
      setFixtureItems((prev) => [next, ...prev]);
      return;
    }
    const liveApi = window.api;
    if (!liveApi?.drafts) return;
    try {
      const parsed = await liveApi.drafts.parse({ text: raw, mode: 'local', captureMethod: 'widget' });
      await liveApi.drafts.createTask({
        draft: parsed.draft,
        idempotencyKey: createIdempotencyKey(),
        captureMethod: 'widget'
      });
      await refreshLive();
    } catch (error) {
      setNotice(`添加待办失败：${errorMessage(error)}`);
    }
  };

  const handleUndo = async () => {
    if (!undo) return;
    const target = undo;
    clearUndoTimer();
    setUndo(null);
    setNotice(null);
    if (!liveEnabled) return;
    const liveApi = window.api;
    if (!liveApi?.tasks) return;
    try {
      await liveApi.tasks.transition({ taskId: target.taskId, action: 'reopen' });
      await refreshLive();
    } catch (error) {
      setNotice(`撤销失败：${errorMessage(error)}`);
    }
  };

  const handleOpen = (id: string) => {
    if (!liveEnabled) return;
    window.api?.widget.openTask({ taskId: id });
  };

  return (
    <TodoWidget
      items={items}
      folded={flags.folded}
      privacy={flags.privacy}
      clickThrough={flags.clickThrough}
      opacity={opacity}
      windowOpacity={windowOpacity}
      alwaysOnTop={alwaysOnTop}
      showCompleted={showCompleted}
      agentLabel={agentLabel}
      undo={undo ? { message: flags.privacy ? '已完成一项待办' : `已完成「${undo.title}」`, onUndo: () => void handleUndo() } : null}
      notice={notice}
      onToggle={(id) => void handleToggle(id)}
      onAdd={(raw) => void handleAdd(raw)}
      onOpen={liveEnabled ? handleOpen : undefined}
      onFoldChange={(folded) => {
        setFlags((prev) => ({ ...prev, folded }));
        widgetBridge?.setFolded(folded);
      }}
      onPrivacyChange={(privacy) => {
        setFlags((prev) => ({ ...prev, privacy }));
        widgetBridge?.setPrivacy(privacy);
      }}
      onClickThroughChange={(clickThrough) => {
        setFlags((prev) => ({ ...prev, clickThrough }));
        widgetBridge?.setClickThrough(clickThrough);
      }}
      onOpacityChange={(next) => {
        const clamped = Math.min(1, Math.max(0.2, next));
        setOpacity(clamped);
        widgetBridge?.setAlpha(Math.round(clamped * 100));
      }}
      onWindowOpacityChange={(next) => {
        const clamped = Math.min(1, Math.max(0.2, next));
        setWindowOpacity(clamped);
        widgetBridge?.setWindowOpacity(Math.round(clamped * 100));
      }}
      onAlwaysOnTopChange={(next) => {
        setAlwaysOnTop(next);
        widgetBridge?.setAlwaysOnTop(next);
      }}
      onShowCompletedChange={setShowCompleted}
      onClose={() => {
        if (widgetBridge) widgetBridge.hide();
        else setFlags((prev) => ({ ...prev, folded: true }));
      }}
    />
  );
}

const container = document.getElementById('root');

if (!container) {
  throw new Error('找不到渲染根节点 #root');
}

createRoot(container).render(
  <StrictMode>
    <ThemeProvider persistence={createAppearancePersistence()}>
      <Widget />
    </ThemeProvider>
  </StrictMode>
);
