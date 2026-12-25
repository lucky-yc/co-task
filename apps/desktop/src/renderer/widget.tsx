import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from '@cotast/ui';
import { AGENTS, TODOS } from './fixtures/data';
import type { TodoItem } from './fixtures/types';
import { TodoWidget } from './widget/TodoWidget';
import { createAppearancePersistence } from './appearance-persistence';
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

function Widget() {
  const [items, setItems] = useState<TodoItem[]>(() => TODOS.map((todo) => ({ ...todo })));
  const [flags, setFlags] = useState<WidgetHashFlags>(() => readFlags());
  const [opacity, setOpacity] = useState(0.88);
  const [alwaysOnTop, setAlwaysOnTop] = useState(true);
  const [showCompleted, setShowCompleted] = useState(false);
  const widgetBridge = typeof window !== 'undefined' ? window.api?.widget : undefined;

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

  const agentLabel = useMemo(() => {
    const names = new Map(AGENTS.map((agent) => [agent.id, agent.name]));
    return (agentId: string) => names.get(agentId);
  }, []);

  const handleToggle = (id: string) => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, done: !item.done } : item)));
  };

  const handleAdd = (raw: string) => {
    const { title, priority } = parseQuickTodo(raw);
    const next: TodoItem = {
      id: `todo_local_${Date.now()}`,
      title,
      done: false,
      priority,
      dueLabel: '今天',
      waitingUser: false
    };
    setItems((prev) => [next, ...prev]);
  };

  return (
    <TodoWidget
      items={items}
      folded={flags.folded}
      privacy={flags.privacy}
      clickThrough={flags.clickThrough}
      opacity={opacity}
      alwaysOnTop={alwaysOnTop}
      showCompleted={showCompleted}
      agentLabel={agentLabel}
      onToggle={handleToggle}
      onAdd={handleAdd}
      onFoldChange={(folded) => {
        if (widgetBridge) widgetBridge.setFolded(folded);
        else setFlags((prev) => ({ ...prev, folded }));
      }}
      onPrivacyChange={(privacy) => {
        if (widgetBridge) widgetBridge.setPrivacy(privacy);
        else setFlags((prev) => ({ ...prev, privacy }));
      }}
      onClickThroughChange={(clickThrough) => {
        if (widgetBridge) widgetBridge.setClickThrough(clickThrough);
        else setFlags((prev) => ({ ...prev, clickThrough }));
      }}
      onOpacityChange={setOpacity}
      onAlwaysOnTopChange={setAlwaysOnTop}
      onShowCompletedChange={setShowCompleted}
      onClose={() => {
        if (widgetBridge) widgetBridge.setFolded(true);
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
