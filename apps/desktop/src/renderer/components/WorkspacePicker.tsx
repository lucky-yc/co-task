import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { Check, ChevronDown, Folder, FolderOpen, Plus, X } from 'lucide-react';
import { Button, cn } from '@cotask/ui';
import { addCustomWorkspace } from '../lib/customWorkspaces';
import { pickFolder } from '../lib/folderPicker';
import { isAgentScratchWorkspaceCwd, workspaceNameFromCwd } from '../lib/sessionWorkspace';
import type { WorkspaceOption } from '../lib/workspaceOptions';
import '../workspace-picker.css';

interface WorkspacePickerProps {
  value: string;
  options: WorkspaceOption[];
  onChange: (cwd: string) => void;
  onCreated?: (option: WorkspaceOption) => void;
  ariaLabel?: string;
  id?: string;
  disabled?: boolean;
}

function isAbsolutePath(value: string): boolean {
  const trimmed = value.trim();
  return /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\\\');
}

export function WorkspacePicker({
  value,
  options,
  onChange,
  onCreated,
  ariaLabel = '工作区',
  id,
  disabled = false
}: WorkspacePickerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const nameRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'list' | 'create'>('list');
  const [activeIndex, setActiveIndex] = useState(0);
  const [placement, setPlacement] = useState<'down' | 'up'>('down');
  const [panelMaxHeight, setPanelMaxHeight] = useState<number | undefined>(undefined);

  const [draftName, setDraftName] = useState('');
  const [draftPath, setDraftPath] = useState('');
  const [draftError, setDraftError] = useState('');
  const [picking, setPicking] = useState(false);

  const selected = options.find((option) => option.cwd.toLowerCase() === value.trim().toLowerCase());
  const selectedLabel = selected?.name ?? (value.trim() ? workspaceNameFromCwd(value) || value : '不指定工作区');

  const close = useCallback((restoreFocus = true) => {
    setOpen(false);
    setMode('list');
    setDraftName('');
    setDraftPath('');
    setDraftError('');
    if (restoreFocus) {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  const openList = () => {
    if (disabled) return;
    const index = value ? options.findIndex((option) => option.cwd.toLowerCase() === value.trim().toLowerCase()) : -1;
    setActiveIndex(index >= 0 ? index + 1 : 0);
    setMode('list');
    setDraftError('');
    setOpen(true);
  };

  const updatePlacement = useCallback(() => {
    const root = rootRef.current;
    const trigger = triggerRef.current;
    if (!root || !trigger) return;
    const rect = trigger.getBoundingClientRect();
    const body = root.closest('.ui-modal__body');
    const containerRect = body ? body.getBoundingClientRect() : null;
    const bottomLimit = containerRect ? Math.min(containerRect.bottom, window.innerHeight) : window.innerHeight;
    const topLimit = containerRect ? Math.max(containerRect.top, 0) : 0;
    const spaceBelow = bottomLimit - rect.bottom - 8;
    const spaceAbove = rect.top - topLimit - 8;
    const preferred = mode === 'create' ? 330 : 280;
    const nextPlacement = spaceBelow >= preferred || spaceBelow >= spaceAbove ? 'down' : 'up';
    const available = nextPlacement === 'down' ? spaceBelow : spaceAbove;
    setPlacement(nextPlacement);
    setPanelMaxHeight(Math.max(180, Math.min(380, available)));
  }, [mode]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePlacement();
    const frame = window.requestAnimationFrame(updatePlacement);
    window.addEventListener('resize', updatePlacement);
    const body = rootRef.current?.closest('.ui-modal__body');
    body?.addEventListener('scroll', updatePlacement, { passive: true });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', updatePlacement);
      body?.removeEventListener('scroll', updatePlacement);
    };
  }, [open, mode, updatePlacement]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        close(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, close]);

  useEffect(() => {
    if (!open || mode !== 'list') return;
    const frame = window.requestAnimationFrame(() => {
      optionRefs.current[activeIndex]?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, mode, activeIndex]);

  useEffect(() => {
    if (!open || mode !== 'create') return;
    const frame = window.requestAnimationFrame(() => nameRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open, mode]);

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openList();
    }
  };

  const handleOptionKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index + 1) % options.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index - 1 + options.length) % options.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(options.length - 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Tab') {
      close(false);
    }
  };

  const selectOption = (cwd: string) => {
    onChange(cwd);
    close();
  };

  const handlePickFolder = async () => {
    if (picking) return;
    setPicking(true);
    setDraftError('');
    try {
      const picked = await pickFolder('选择工作区文件夹');
      if (picked) {
        setDraftPath(picked);
        setDraftName((prev) => prev.trim() || workspaceNameFromCwd(picked));
      }
    } catch {
      setDraftError('无法打开文件夹选择器，请稍后重试。');
    } finally {
      setPicking(false);
    }
  };

  const handleCreate = () => {
    const name = draftName.trim();
    const cwd = draftPath.trim();
    if (!name) {
      setDraftError('请填写工作区名称。');
      return;
    }
    if (!cwd) {
      setDraftError('请选择工作区文件夹。');
      return;
    }
    if (!isAbsolutePath(cwd) || isAgentScratchWorkspaceCwd(cwd)) {
      setDraftError('请选择本机的工作区文件夹。');
      return;
    }
    const existing = options.find((option) => option.cwd.toLowerCase() === cwd.toLowerCase());
    let nextOptions: WorkspaceOption[] = options;
    if (!existing) {
      addCustomWorkspace({ cwd, name });
      nextOptions = [...options, { cwd, name, custom: true, sessionCount: 0 }];
    }
    const option = nextOptions.find((item) => item.cwd.toLowerCase() === cwd.toLowerCase()) ?? {
      cwd,
      name,
      custom: true,
      sessionCount: 0
    };
    onCreated?.(option);
    onChange(option.cwd);
    close();
  };

  const panelStyle = {
    maxHeight: panelMaxHeight ? `${panelMaxHeight}px` : undefined
  } satisfies CSSProperties;

  return (
    <div className="ws-picker" ref={rootRef}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={cn('ws-picker__trigger', open && 'is-open')}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={value || '不指定工作区（使用智能体默认工作区）'}
        disabled={disabled}
        onClick={() => (open ? close() : openList())}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="ws-picker__trigger-icon" aria-hidden="true">
          {value ? <FolderOpen size={15} /> : <Folder size={15} />}
        </span>
        <span className={cn('ws-picker__trigger-label', !value && 'is-placeholder')}>{selectedLabel}</span>
        <ChevronDown size={15} aria-hidden="true" className="ws-picker__chevron" />
      </button>

      {open ? (
        <div
          ref={panelRef}
          className={cn('ws-picker__panel', `ws-picker__panel--${placement}`)}
          style={panelStyle}
        >
          {mode === 'list' ? (
            <>
              <div className="ws-picker__list" role="listbox" aria-label={`${ariaLabel}选项`}>
                <button
                  ref={(node) => {
                    optionRefs.current[0] = node;
                  }}
                  type="button"
                  role="option"
                  aria-selected={value.trim() === ''}
                  className={cn('ws-picker__option', value.trim() === '' && 'is-selected')}
                  tabIndex={activeIndex === 0 ? 0 : -1}
                  onClick={() => selectOption('')}
                  onKeyDown={(event) => handleOptionKeyDown(event, 0)}
                >
                  <span className="ws-picker__option-icon" aria-hidden="true">
                    <Folder size={15} />
                  </span>
                  <span className="ws-picker__option-name">不指定工作区</span>
                  <span className="ws-picker__option-hint">智能体默认</span>
                  {value.trim() === '' ? <Check size={14} aria-hidden="true" className="ws-picker__check" /> : null}
                </button>
                {options.map((option, index) => {
                  const optionIndex = index + 1;
                  const isSelected = value.trim().toLowerCase() === option.cwd.toLowerCase();
                  return (
                    <button
                      key={option.cwd}
                      ref={(node) => {
                        optionRefs.current[optionIndex] = node;
                      }}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={cn('ws-picker__option', isSelected && 'is-selected')}
                      title={option.cwd}
                      tabIndex={activeIndex === optionIndex ? 0 : -1}
                      onClick={() => selectOption(option.cwd)}
                      onKeyDown={(event) => handleOptionKeyDown(event, optionIndex)}
                    >
                      <span className="ws-picker__option-icon" aria-hidden="true">
                        <FolderOpen size={15} />
                      </span>
                      <span className="ws-picker__option-name">{option.name}</span>
                      {isSelected ? <Check size={14} aria-hidden="true" className="ws-picker__check" /> : null}
                    </button>
                  );
                })}
              </div>
              <div className="ws-picker__footer">
                <button
                  type="button"
                  className="ws-picker__create"
                  onClick={() => {
                    setMode('create');
                    setDraftError('');
                  }}
                >
                  <Plus size={15} aria-hidden="true" />
                  新建工作区
                </button>
              </div>
            </>
          ) : (
            <div className="ws-picker__create-form">
              <div className="ws-picker__create-head">
                <span className="ws-picker__create-title">新建工作区</span>
                <button
                  type="button"
                  className="ws-picker__icon-btn"
                  aria-label="关闭新建工作区"
                  onClick={() => {
                    setMode('list');
                    setDraftError('');
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
              <label className="ws-picker__field">
                <span className="ws-picker__field-label">工作区名称</span>
                <input
                  ref={nameRef}
                  className="ui-input ws-picker__input"
                  value={draftName}
                  onChange={(event) => {
                    setDraftName(event.target.value);
                    setDraftError('');
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      setMode('list');
                    }
                  }}
                  placeholder="例如：co-task"
                  aria-label="工作区名称"
                />
              </label>
              <div className="ws-picker__field">
                <span className="ws-picker__field-label">工作区文件夹</span>
                <div className="ws-picker__path-row">
                  <input
                    className="ui-input ui-mono ws-picker__input ws-picker__path"
                    value={draftPath}
                    readOnly
                    placeholder="点击右侧按钮选择"
                    aria-label="工作区目录路径"
                    title={draftPath || undefined}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={picking}
                    onClick={() => void handlePickFolder()}
                  >
                    <FolderOpen size={14} aria-hidden="true" />
                    选择文件夹
                  </Button>
                </div>
              </div>
              {draftError ? (
                <span className="field__error ws-picker__error" role="alert">
                  {draftError}
                </span>
              ) : null}
              <div className="ws-picker__actions">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setMode('list');
                    setDraftError('');
                  }}
                >
                  返回
                </Button>
                <Button type="button" variant="primary" size="sm" onClick={handleCreate}>
                  创建工作区
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
