import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, Ellipsis, EyeOff, Maximize2, Minus, MousePointerClick, Plus, X } from 'lucide-react';
import { cn } from '@cotast/ui';
import type { TodoItem } from '../fixtures/types';
import { sortTodoItems } from './widget-live';
import './widget-ui.css';

/** Proposal §4.5: show at most 8 rows, then "还有 N 项". */
const WIDGET_MAX_VISIBLE = 8;

export interface TodoWidgetProps {
  items: TodoItem[];
  folded?: boolean;
  privacy?: boolean;
  clickThrough?: boolean;
  /** Background-only opacity, 0.2 – 1.0, default 0.88. */
  opacity?: number;
  /** Whole-window opacity, 0.2 – 1.0, default 1.0. */
  windowOpacity?: number;
  alwaysOnTop?: boolean;
  showCompleted?: boolean;
  embedded?: boolean;
  agentLabel?: (agentId: string) => string | undefined;
  onToggle?: (id: string) => void;
  onAdd?: (title: string) => void;
  onOpen?: (id: string) => void;
  onFoldChange?: (folded: boolean) => void;
  onPrivacyChange?: (privacy: boolean) => void;
  onClickThroughChange?: (enabled: boolean) => void;
  onOpacityChange?: (opacity: number) => void;
  onWindowOpacityChange?: (opacity: number) => void;
  onAlwaysOnTopChange?: (enabled: boolean) => void;
  onShowCompletedChange?: (show: boolean) => void;
  onClose?: () => void;
  undo?: { message: string; onUndo: () => void } | null;
  notice?: string | null;
}

function WidgetSwitch({
  checked,
  label,
  onChange
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={cn('widget-switch', checked && 'is-on')}
      onClick={() => onChange(!checked)}
    >
      <span className="widget-switch__thumb" aria-hidden="true" />
    </button>
  );
}

function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0.2, value));
}

export function TodoWidget({
  items,
  folded = false,
  privacy = false,
  clickThrough = false,
  opacity = 0.88,
  windowOpacity = 1,
  alwaysOnTop = true,
  showCompleted = false,
  embedded = false,
  agentLabel,
  onToggle,
  onAdd,
  onOpen,
  onFoldChange,
  onPrivacyChange,
  onClickThroughChange,
  onOpacityChange,
  onWindowOpacityChange,
  onAlwaysOnTopChange,
  onShowCompletedChange,
  onClose,
  undo = null,
  notice = null
}: TodoWidgetProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    const menu = menuRef.current;
    const firstControl = menu?.querySelector<HTMLElement>('button, input');
    firstControl?.focus();

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) {
        return;
      }
      if (menuRef.current?.contains(target) || menuButtonRef.current?.contains(target)) {
        return;
      }
      setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current;
    if (!menu) {
      return;
    }
    const controls = Array.from(menu.querySelectorAll<HTMLElement>('button, input'));
    if (controls.length === 0) {
      return;
    }
    const currentIndex = controls.indexOf(document.activeElement as HTMLElement);
    let nextIndex: number;
    if (event.key === 'ArrowDown') {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % controls.length;
    } else if (event.key === 'ArrowUp') {
      nextIndex = currentIndex < 0 ? controls.length - 1 : (currentIndex - 1 + controls.length) % controls.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = controls.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    controls[nextIndex]?.focus();
  };

  const clampedOpacity = clampOpacity(opacity);
  const opacityPercent = Math.round(clampedOpacity * 100);
  const clampedWindowOpacity = clampOpacity(windowOpacity);
  const windowOpacityPercent = Math.round(clampedWindowOpacity * 100);
  const lowOpacity = clampedOpacity < 0.5;
  const restoreShortcut =
    typeof window !== 'undefined' && window.api?.platform === 'darwin' ? 'Cmd+Alt+P' : 'Ctrl+Alt+P';
  const sortedItems = sortTodoItems(items);
  const openItems = sortedItems.filter((item) => !item.done);
  const doneItems = sortedItems.filter((item) => item.done);
  const waitingCount = openItems.filter((item) => item.waitingUser).length;
  const baseList = showCompleted ? sortedItems : openItems;
  const visible = baseList.slice(0, WIDGET_MAX_VISIBLE);
  const remaining = baseList.length - visible.length;

  const rootStyle = { '--widget-opacity': String(clampedOpacity) } as CSSProperties;

  const handleAdd = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) {
      return;
    }
    onAdd?.(text);
    setDraft('');
  };

  if (folded) {
    return (
      <div
        className={cn(
          'widget-root',
          'widget-root--folded',
          lowOpacity && 'is-low-opacity',
          embedded && 'is-embedded'
        )}
        data-testid="todo-widget"
        data-folded="true"
        style={rootStyle}
      >
        <div className="widget-card widget-capsule">
          <span className="widget-capsule__dot" aria-hidden="true" />
          <span className="widget-capsule__text">
            {privacy ? `•••（${openItems.length} 项待办）` : `${openItems.length} 项待办 · ${waitingCount} 项等你回复`}
          </span>
          <button
            type="button"
            className="widget-icon-btn"
            aria-label="展开待办窗"
            title="展开待办窗"
            onClick={() => onFoldChange?.(false)}
          >
            <Maximize2 size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn('widget-root', lowOpacity && 'is-low-opacity', embedded && 'is-embedded')}
      data-testid="todo-widget"
      data-folded="false"
      style={rootStyle}
    >
      <div className="widget-card">
        <header className="widget-head">
          <span className="widget-grip" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
            <i />
          </span>
          <span className="widget-head__title">{privacy ? `•••（${openItems.length} 项待办）` : '我的待办'}</span>
          {!privacy ? <span className="widget-count">{openItems.length}</span> : null}
          {privacy ? <EyeOff size={13} aria-hidden="true" className="widget-privacy-ico" /> : null}
          <span className="widget-head__spacer" />
          <button
            ref={menuButtonRef}
            type="button"
            className="widget-icon-btn"
            aria-label="更多选项"
            aria-haspopup="true"
            aria-expanded={menuOpen}
            aria-controls="widget-options-menu"
            title="更多选项"
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            <Ellipsis size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="widget-icon-btn"
            aria-label="折叠为胶囊"
            title="折叠为胶囊（约 180×48）"
            onClick={() => {
              setMenuOpen(false);
              onFoldChange?.(true);
            }}
          >
            <Minus size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="widget-icon-btn"
            aria-label="关闭待办窗"
            title="隐藏到托盘"
            onClick={() => onClose?.()}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        {menuOpen ? (
          <div
            ref={menuRef}
            id="widget-options-menu"
            className="widget-menu"
            role="menu"
            aria-label="待办窗选项"
            onKeyDown={handleMenuKeyDown}
          >
            <div className="widget-menu__row">
              <span className="widget-menu__label">隐私模式</span>
              <WidgetSwitch
                checked={privacy}
                label="隐私模式"
                onChange={(next) => onPrivacyChange?.(next)}
              />
            </div>
            <div className="widget-menu__row">
              <span className="widget-menu__label">点击穿透</span>
              <WidgetSwitch
                checked={clickThrough}
                label="点击穿透"
                onChange={(next) => onClickThroughChange?.(next)}
              />
            </div>
            <div className="widget-menu__row">
              <span className="widget-menu__label">窗口置顶</span>
              <WidgetSwitch
                checked={alwaysOnTop}
                label="窗口置顶"
                onChange={(next) => onAlwaysOnTopChange?.(next)}
              />
            </div>
            <div className="widget-menu__row">
              <span className="widget-menu__label">显示已完成</span>
              <WidgetSwitch
                checked={showCompleted}
                label="显示已完成"
                onChange={(next) => onShowCompletedChange?.(next)}
              />
            </div>
            <label className="widget-menu__slider">
              <span className="widget-menu__label">背景不透明度</span>
              <input
                type="range"
                min={20}
                max={100}
                step={1}
                value={opacityPercent}
                aria-label="背景不透明度"
                onChange={(event) => onOpacityChange?.(Number(event.target.value) / 100)}
              />
              <span className="widget-menu__value">{opacityPercent}%</span>
            </label>
            <label className="widget-menu__slider">
              <span className="widget-menu__label">整窗不透明度</span>
              <input
                type="range"
                min={20}
                max={100}
                step={1}
                value={windowOpacityPercent}
                aria-label="整窗不透明度"
                onChange={(event) => onWindowOpacityChange?.(Number(event.target.value) / 100)}
              />
              <span className="widget-menu__value">{windowOpacityPercent}%</span>
            </label>
          </div>
        ) : null}

        {clickThrough ? (
          <div className="widget-hint" role="status">
            <MousePointerClick size={13} aria-hidden="true" />
            <span>点击穿透已开启 · {restoreShortcut} 恢复鼠标交互</span>
          </div>
        ) : null}

        {privacy ? (
          <div className="widget-privacy-note">
            <EyeOff size={12} aria-hidden="true" />
            <span>隐私模式：标题与详情已隐藏，仅显示数量</span>
          </div>
        ) : null}

        <form className="widget-add" onSubmit={handleAdd}>
          <Plus size={14} aria-hidden="true" className="widget-add__ico" />
          <input
            className="widget-add__input"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="添加待办…（!高 标记为高优先级）"
            aria-label="添加待办"
            autoComplete="off"
          />
          {draft.trim() ? (
            <button type="submit" className="widget-add__submit">
              添加
            </button>
          ) : null}
        </form>

        {visible.length === 0 ? (
          <div className="widget-empty">
            <span className="widget-empty__mark" aria-hidden="true">
              <Check size={16} />
            </span>
            <span>{openItems.length === 0 && doneItems.length > 0 && !showCompleted ? '所有待办都已完成' : '没有待办，享受安静的一刻'}</span>
          </div>
        ) : (
          <ul className="widget-list">
            {visible.map((item) => (
              <li
                key={item.id}
                className={cn('widget-item', item.done && 'is-done', item.waitingUser && !item.done && 'is-waiting')}
              >
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={item.done}
                  aria-label={privacy ? '完成待办（标题已隐藏）' : `完成：${item.title}`}
                  className={cn('widget-check', item.done && 'is-checked')}
                  onClick={() => onToggle?.(item.id)}
                >
                  {item.done ? <Check size={12} strokeWidth={3} aria-hidden="true" /> : null}
                </button>
                <div className="widget-item__body">
                  {onOpen ? (
                    <button
                      type="button"
                      className="widget-item__title widget-item__title--btn"
                      aria-label={privacy ? '打开任务（标题已隐藏）' : `打开任务：${item.title}`}
                      title={privacy ? '打开任务详情' : '打开任务详情'}
                      onClick={() => onOpen(item.id)}
                    >
                      {privacy ? '••••••••••••' : item.title}
                    </button>
                  ) : (
                    <div className="widget-item__title">{privacy ? '••••••••••••' : item.title}</div>
                  )}
                  {!privacy ? (
                    <div className="widget-item__meta">
                      <span className={`widget-prio widget-prio--${item.priority}`} aria-hidden="true" />
                      {item.dueLabel ? <span>{item.dueLabel}</span> : null}
                      {item.agentId && agentLabel?.(item.agentId) ? (
                        <span>· {agentLabel(item.agentId)}</span>
                      ) : null}
                      {item.waitingUser && !item.done ? <span className="widget-wait">等你回复</span> : null}
                    </div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}

        {undo ? (
          <div className="widget-undo" role="status">
            <span className="widget-undo__message">{privacy ? '已完成一项待办' : undo.message}</span>
            <button type="button" className="widget-undo__btn" onClick={undo.onUndo}>
              撤销
            </button>
          </div>
        ) : null}

        {notice ? (
          <div className="widget-notice" role="alert">
            {notice}
          </div>
        ) : null}

        <footer className="widget-foot">
          <span className="widget-more">{remaining > 0 ? `还有 ${remaining} 项` : openItems.length > 0 ? `共 ${openItems.length} 项待办` : ''}</span>
          <span className="widget-foot__hint">拖动标题栏移动窗口</span>
        </footer>
      </div>
    </div>
  );
}
