import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject
} from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Archive,
  Bot,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Copy,
  Folder,
  Inbox,
  LayoutDashboard,
  ListChecks,
  ListFilter,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Settings,
  SquareKanban,
  Trash2,
  X
} from 'lucide-react';
import { Button, cn } from '@cotask/ui';
import type { Agent, Session } from '../fixtures/types';
import { selectSidebarCounts, usePrototypeStore } from '../store';
import { countPresetAgents, usePresetAgents } from '../lib/presetAgents';
import {
  groupSessionsByWorkspace,
  hasWorkspaceDirectory,
  latestSessionActivity,
  sortSessions,
  workspaceNameFromCwd
} from '../lib/sessionWorkspace';
import { publishCustomWorkspaces, subscribeCustomWorkspaces } from '../lib/customWorkspaces';
import { pickFolder } from '../lib/folderPicker';
import { ModalContent } from './ModalContent';
import { AgentLogo } from './AgentLogo';
import '../sidebar-extra.css';

type SortMode = 'recent' | 'name';
type GroupMode = 'workspace' | 'agent';

interface CustomWorkspace {
  cwd: string;
  name: string;
}

interface SidebarPrefs {
  customWorkspaces: CustomWorkspace[];
  sortMode: SortMode;
  groupMode: GroupMode;
  workspaceOpen: boolean;
  recentOpen: boolean;
  collapsedDirs: string[];
}

interface SideGroup {
  key: string;
  cwd: string;
  name: string;
  sessions: Session[];
  custom?: boolean;
  agentId?: string;
}

const PREFS_KEY = 'cotask.sidebar.workspacePrefs.v1';

const SESSION_MENU_WIDTH = 160;
const SESSION_MENU_HEIGHT = 152;
const VIEWPORT_MARGIN = 8;

function clampSessionMenuPosition(left: number, top: number): { left: number; top: number } {
  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - SESSION_MENU_WIDTH - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - SESSION_MENU_HEIGHT - VIEWPORT_MARGIN);
  return {
    left: Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft),
    top: Math.min(Math.max(VIEWPORT_MARGIN, top), maxTop)
  };
}

function sessionMenuPositionFromTrigger(trigger: HTMLElement): { left: number; top: number } {
  const rect = trigger.getBoundingClientRect();
  const fitsBelow = rect.bottom + 2 + SESSION_MENU_HEIGHT <= window.innerHeight - VIEWPORT_MARGIN;
  return clampSessionMenuPosition(
    rect.right - SESSION_MENU_WIDTH,
    fitsBelow ? rect.bottom + 2 : rect.top - SESSION_MENU_HEIGHT - 2
  );
}

const DEFAULT_PREFS: SidebarPrefs = {
  customWorkspaces: [],
  sortMode: 'recent',
  groupMode: 'workspace',
  workspaceOpen: true,
  recentOpen: true,
  collapsedDirs: []
};

const NAV_COUNTS = [
  { to: '/overview', label: '总览', icon: LayoutDashboard, key: 'needs' as const },
  { to: '/tasks', label: '任务', icon: SquareKanban, key: 'tasks' as const },
  { to: '/inbox', label: '收件箱', icon: Inbox, key: 'inbox' as const },
  { to: '/agents', label: '智能体', icon: Bot, key: 'agents' as const }
];

const COUNT_LABEL: Record<string, string> = {
  needs: '项待处理',
  tasks: '项未完成任务',
  inbox: '条未读事项',
  agents: '个智能体'
};

function loadPrefs(): SidebarPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<SidebarPrefs>;
    return {
      customWorkspaces: Array.isArray(parsed.customWorkspaces)
        ? parsed.customWorkspaces.filter(
            (item): item is CustomWorkspace =>
              Boolean(item) && typeof item.cwd === 'string' && typeof item.name === 'string' && item.cwd.trim().length > 0
          )
        : [],
      sortMode: parsed.sortMode === 'name' ? 'name' : 'recent',
      groupMode: parsed.groupMode === 'agent' ? 'agent' : 'workspace',
      workspaceOpen: parsed.workspaceOpen !== false,
      recentOpen: parsed.recentOpen !== false,
      collapsedDirs: Array.isArray(parsed.collapsedDirs)
        ? parsed.collapsedDirs.filter(
            (item): item is string => typeof item === 'string' && item !== 'recent:all'
          )
        : []
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function savePrefs(prefs: SidebarPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // localStorage 不可用时仅保留当前会话内状态。
  }
}

function groupByAgent(sessions: Session[], agents: Agent[], sortMode: SortMode, prefix: string): SideGroup[] {
  const map = new Map<string, Session[]>();
  for (const session of sessions) {
    const list = map.get(session.agentId) ?? [];
    list.push(session);
    map.set(session.agentId, list);
  }
  const groups = [...map.entries()].map(([agentId, list]) => {
    const sorted = sortSessions(list, sortMode);
    return {
      key: `${prefix}:${agentId}`,
      cwd: prefix === 'ws-agent' ? (sorted[0]?.cwd ?? '') : '',
      agentId,
      name: agents.find((agent) => agent.id === agentId)?.name ?? '未知智能体',
      sessions: sorted
    };
  });
  if (sortMode === 'name') {
    groups.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  } else {
    groups.sort((a, b) => latestSessionActivity(b.sessions) - latestSessionActivity(a.sessions));
  }
  return groups;
}

function SessionRow({
  session,
  agent,
  active,
  selectMode,
  selected,
  onOpen,
  menuOpen,
  menuRef,
  menuPosition,
  onToggleMenu,
  onOpenMenu,
  onMenuKeyDown,
  onToggleSelect,
  onRequestRename,
  onRequestDelete,
  onRequestBatch,
  onArchive
}: {
  session: Session;
  agent?: Agent;
  active: boolean;
  selectMode: boolean;
  selected: boolean;
  onOpen: () => void;
  menuOpen: boolean;
  menuRef: RefObject<HTMLDivElement | null>;
  menuPosition: { left: number; top: number } | null;
  onToggleMenu: (session: Session, trigger: HTMLButtonElement) => void;
  onOpenMenu: (
    session: Session,
    trigger: HTMLButtonElement | null,
    point?: { x: number; y: number }
  ) => void;
  onMenuKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onToggleSelect: (session: Session) => void;
  onRequestRename: (session: Session) => void;
  onRequestDelete: (session: Session) => void;
  onRequestBatch: (session: Session) => void;
  onArchive: (session: Session) => void;
}) {
  return (
    <div
      className={cn(
        'sb-session-row',
        active && !selectMode && 'is-active',
        selected && 'is-selected',
        menuOpen && 'is-menu-open',
        selectMode && 'is-select-mode'
      )}
      onContextMenu={(event) => {
        event.preventDefault();
        if (selectMode) return;
        event.stopPropagation();
        const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.sb-session__more');
        onOpenMenu(session, trigger, { x: event.clientX, y: event.clientY });
      }}
    >
      {selectMode ? (
        <input
          type="checkbox"
          className="sb-session__check"
          checked={selected}
          onChange={() => onToggleSelect(session)}
          aria-label={`选择会话：${session.title}`}
        />
      ) : null}
      <button
        type="button"
        className={cn('sb-session', active && !selectMode && 'is-active')}
        aria-current={!selectMode && active ? 'true' : undefined}
        aria-pressed={selectMode ? selected : undefined}
        aria-label={
          selectMode
            ? `${selected ? '取消选择' : '选择'}会话：${session.title}`
            : `打开会话：${session.title}`
        }
        onClick={selectMode ? () => onToggleSelect(session) : onOpen}
      >
        <AgentLogo
          agent={agent}
          size="sm"
          fallback={<span className="sb-session__dot" data-status={session.status} aria-hidden="true" />}
        />
        <span className="sb-session__title">{session.title}</span>
      </button>
      {!selectMode ? (
        <>
          <button
            type="button"
            className="sb-icon-btn sb-session__more"
            aria-label={`${session.title} 更多操作`}
            title="更多"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => {
              event.stopPropagation();
              onToggleMenu(session, event.currentTarget);
            }}
          >
            <MoreHorizontal size={15} aria-hidden="true" />
          </button>
          {menuOpen ? (
            <div
              ref={menuRef}
              className="sb-menu sb-session__menu"
              style={menuPosition ?? undefined}
              role="menu"
              aria-label={`${session.title} 更多操作`}
              onClick={(event) => event.stopPropagation()}
              onContextMenu={(event) => event.stopPropagation()}
              onKeyDown={onMenuKeyDown}
              data-sb-menu-root="true"
            >
              <button
                type="button"
                role="menuitem"
                className="sb-menu__item"
                onClick={() => onRequestRename(session)}
              >
                <Pencil size={13} aria-hidden="true" /> 修改名称
              </button>
              <button
                type="button"
                role="menuitem"
                className="sb-menu__item"
                onClick={() => onArchive(session)}
              >
                <Archive size={13} aria-hidden="true" /> 归档
              </button>
              <button
                type="button"
                role="menuitem"
                className="sb-menu__item"
                onClick={() => onRequestBatch(session)}
              >
                <ListChecks size={13} aria-hidden="true" /> 批量操作
              </button>
              <div className="sb-menu__sep" aria-hidden="true" />
              <button
                type="button"
                role="menuitem"
                className="sb-menu__item sb-menu__item--danger"
                onClick={() => onRequestDelete(session)}
              >
                <Trash2 size={13} aria-hidden="true" /> 删除
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function SidebarNav() {
  const store = usePrototypeStore();
  const presetAgents = usePresetAgents();
  const counts = {
    ...selectSidebarCounts(store),
    agents: countPresetAgents(presetAgents).active
  };
  const navigate = useNavigate();
  const location = useLocation();
  const [prefs, setPrefs] = useState<SidebarPrefs>(loadPrefs);
  const [query, setQuery] = useState('');
  const [openSortMenu, setOpenSortMenu] = useState<'workspace' | 'recent' | null>(null);
  const [moreKey, setMoreKey] = useState<string | null>(null);
  const [sessionMenuId, setSessionMenuId] = useState<string | null>(null);
  const [sessionMenuPosition, setSessionMenuPosition] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(() => new Set());
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [newWorkspaceOpen, setNewWorkspaceOpen] = useState(false);
  const [workspaceName, setWorkspaceName] = useState('');
  const [workspacePath, setWorkspacePath] = useState('');
  const [workspacePicking, setWorkspacePicking] = useState(false);
  const [workspacePickError, setWorkspacePickError] = useState('');
  const [renameTarget, setRenameTarget] = useState<Session | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameTouched, setRenameTouched] = useState(false);
  const [renameBusy, setRenameBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const sessionMenuRef = useRef<HTMLDivElement>(null);
  const sessionMenuTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    savePrefs(prefs);
  }, [prefs]);

  useEffect(
    () =>
      subscribeCustomWorkspaces((list) => {
        setPrefs((prev) => {
          if (
            prev.customWorkspaces.length === list.length &&
            prev.customWorkspaces.every(
              (item, index) => item.cwd === list[index]?.cwd && item.name === list[index]?.name
            )
          ) {
            return prev;
          }
          return { ...prev, customWorkspaces: list };
        });
      }),
    []
  );

  useEffect(() => {
    publishCustomWorkspaces(prefs.customWorkspaces);
  }, [prefs.customWorkspaces]);

  useEffect(() => {
    setBatchMode(false);
    setSelectedSessionIds(new Set());
    setBatchDeleteOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!openSortMenu && !moreKey && !sessionMenuId) return;
    const onDocumentClick = () => {
      setOpenSortMenu(null);
      setMoreKey(null);
      setSessionMenuId(null);
      setSessionMenuPosition(null);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenSortMenu(null);
        setMoreKey(null);
        if (sessionMenuId) {
          setSessionMenuId(null);
          setSessionMenuPosition(null);
          const trigger = sessionMenuTriggerRef.current;
          window.requestAnimationFrame(() => {
            if (trigger?.isConnected) trigger.focus();
          });
        }
      }
    };
    document.addEventListener('click', onDocumentClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onDocumentClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openSortMenu, moreKey, sessionMenuId]);

  useEffect(() => {
    if (!sessionMenuId) return;
    const firstItem = sessionMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    firstItem?.focus();
  }, [sessionMenuId]);

  const visibleSessions = useMemo(
    () => store.sessions.filter((session) => session.archived !== true),
    [store.sessions]
  );

  const closeSessionMenu = (restoreFocus = false) => {
    setSessionMenuId(null);
    setSessionMenuPosition(null);
    if (restoreFocus) {
      const trigger = sessionMenuTriggerRef.current;
      window.requestAnimationFrame(() => {
        if (trigger?.isConnected) trigger.focus();
      });
    }
  };

  const handleToggleSessionMenu = (session: Session, trigger: HTMLButtonElement) => {
    sessionMenuTriggerRef.current = trigger;
    setOpenSortMenu(null);
    setMoreKey(null);
    if (sessionMenuId === session.id) {
      setSessionMenuId(null);
      setSessionMenuPosition(null);
      return;
    }
    setSessionMenuId(session.id);
    setSessionMenuPosition(sessionMenuPositionFromTrigger(trigger));
  };

  const handleOpenSessionMenu = (
    session: Session,
    trigger: HTMLButtonElement | null,
    point?: { x: number; y: number }
  ) => {
    sessionMenuTriggerRef.current = trigger;
    setOpenSortMenu(null);
    setMoreKey(null);
    setSessionMenuId(session.id);
    setSessionMenuPosition(
      point
        ? clampSessionMenuPosition(point.x, point.y)
        : trigger
          ? sessionMenuPositionFromTrigger(trigger)
          : null
    );
  };

  const handleSessionMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')
    );
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    } else if (event.key === 'ArrowUp') {
      nextIndex = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = items.length - 1;
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSessionMenu(true);
      return;
    } else if (event.key === 'Tab') {
      closeSessionMenu();
      return;
    }
    if (nextIndex !== null) {
      event.preventDefault();
      items[nextIndex]?.focus();
    }
  };

  const handleRequestRename = (session: Session) => {
    closeSessionMenu();
    setRenameTarget(session);
    setRenameValue(session.title);
    setRenameTouched(false);
  };

  const handleRequestDelete = (session: Session) => {
    closeSessionMenu();
    setDeleteTarget(session);
  };

  const handleRequestBatch = (session: Session) => {
    closeSessionMenu();
    setOpenSortMenu(null);
    setMoreKey(null);
    setBatchMode(true);
    setSelectedSessionIds(new Set([session.id]));
  };

  const handleArchiveSession = async (session: Session) => {
    closeSessionMenu();
    await store.archiveSession(session.id);
    const archived =
      usePrototypeStore.getState().sessions.find((item) => item.id === session.id)?.archived === true;
    if (archived && activeSessionId === session.id) {
      navigate('/sessions', { replace: true });
    }
  };

  const normalizedPath = location.pathname.replace(/\/+$/, '') || '/';
  const onSessionsPage = normalizedPath === '/sessions';
  const sessionParams = new URLSearchParams(location.search);
  const sessionParam = sessionParams.get('session');
  const taskParam = sessionParams.get('task');
  const findVisibleSession = (value: string | null) =>
    value
      ? visibleSessions.find((session) => session.id === value || session.taskId === value)
      : undefined;
  const parameterSession = findVisibleSession(sessionParam) ?? findVisibleSession(taskParam);
  const activeSessionId = !onSessionsPage
    ? null
    : parameterSession
      ? parameterSession.id
      : sessionParams.get('new') === '1'
        ? null
        : (visibleSessions[0]?.id ?? null);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return visibleSessions;
    return visibleSessions.filter((session) =>
      `${session.title} ${session.summary}`.toLowerCase().includes(keyword)
    );
  }, [visibleSessions, query]);

  const selectedVisibleIds = useMemo(
    () => filtered.filter((session) => selectedSessionIds.has(session.id)).map((session) => session.id),
    [filtered, selectedSessionIds]
  );
  const selectedCount = selectedVisibleIds.length;
  const allFilteredSelected =
    filtered.length > 0 && filtered.every((session) => selectedSessionIds.has(session.id));

  const exitBatchMode = () => {
    setBatchMode(false);
    setSelectedSessionIds(new Set());
    setBatchDeleteOpen(false);
  };

  const toggleSessionSelection = (session: Session) => {
    setSelectedSessionIds((current) => {
      const next = new Set(current);
      if (next.has(session.id)) next.delete(session.id);
      else next.add(session.id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    setSelectedSessionIds((current) => {
      const next = new Set(current);
      if (allFilteredSelected) {
        for (const session of filtered) next.delete(session.id);
      } else {
        for (const session of filtered) next.add(session.id);
      }
      return next;
    });
  };

  const handleBatchArchive = async () => {
    if (selectedVisibleIds.length === 0 || batchBusy) return;
    const ids = selectedVisibleIds;
    setBatchBusy(true);
    try {
      await store.archiveSessions(ids);
      const state = usePrototypeStore.getState();
      const remaining = ids.filter((id) => {
        const session = state.sessions.find((item) => item.id === id);
        return Boolean(session && session.archived !== true);
      });
      const activeArchived =
        activeSessionId !== null &&
        state.sessions.some((item) => item.id === activeSessionId && item.archived === true);
      if (activeArchived) {
        navigate('/sessions', { replace: true });
      }
      if (remaining.length === 0) {
        exitBatchMode();
      } else {
        setSelectedSessionIds(new Set(remaining));
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDeleteConfirm = async () => {
    if (selectedVisibleIds.length === 0 || batchBusy) return;
    const ids = selectedVisibleIds;
    setBatchBusy(true);
    try {
      await store.deleteSessions(ids);
      const state = usePrototypeStore.getState();
      const remaining = ids.filter((id) => state.sessions.some((item) => item.id === id));
      if (activeSessionId !== null && !state.sessions.some((item) => item.id === activeSessionId)) {
        navigate('/sessions', { replace: true });
      }
      setBatchDeleteOpen(false);
      if (remaining.length === 0) {
        exitBatchMode();
      } else {
        setSelectedSessionIds(new Set(remaining));
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const workspaceSessions = useMemo(
    () => filtered.filter((session) => hasWorkspaceDirectory(session)),
    [filtered]
  );
  const recentSessions = useMemo(
    () => filtered.filter((session) => !hasWorkspaceDirectory(session)),
    [filtered]
  );

  const workspaceGroups = useMemo<SideGroup[]>(() => {
    if (prefs.groupMode === 'agent') {
      return groupByAgent(workspaceSessions, store.agents, prefs.sortMode, 'ws-agent');
    }
    const derived: SideGroup[] = groupSessionsByWorkspace(workspaceSessions, prefs.sortMode).map((group) => ({
      key: `dir:${group.cwd}`,
      cwd: group.cwd,
      name: group.name,
      sessions: group.sessions
    }));
    const known = new Set(derived.map((group) => group.cwd.toLowerCase()));
    for (const custom of prefs.customWorkspaces) {
      if (known.has(custom.cwd.toLowerCase())) continue;
      derived.push({
        key: `dir:${custom.cwd}`,
        cwd: custom.cwd,
        name: custom.name,
        sessions: [],
        custom: true
      });
    }
    if (prefs.sortMode === 'name') {
      derived.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    } else {
      derived.sort((a, b) => latestSessionActivity(b.sessions) - latestSessionActivity(a.sessions));
    }
    return derived;
  }, [prefs.customWorkspaces, prefs.groupMode, prefs.sortMode, store.agents, workspaceSessions]);

  const recentGroups = useMemo<SideGroup[]>(() => {
    if (prefs.groupMode === 'agent') {
      return groupByAgent(recentSessions, store.agents, prefs.sortMode, 'recent-agent');
    }
    return recentSessions.length > 0
      ? [
          {
            key: 'recent:all',
            cwd: '',
            name: '',
            sessions: sortSessions(recentSessions, prefs.sortMode)
          }
        ]
      : [];
  }, [prefs.groupMode, prefs.sortMode, recentSessions, store.agents]);

  const collapsedSet = useMemo(() => new Set(prefs.collapsedDirs), [prefs.collapsedDirs]);

  const toggleDir = (key: string) => {
    setPrefs((prev) => {
      const next = new Set(prev.collapsedDirs);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return { ...prev, collapsedDirs: [...next] };
    });
  };

  const toggleAllDirs = (keys: string[], fallback: () => void) => {
    if (keys.length === 0) {
      fallback();
      return;
    }
    setPrefs((prev) => {
      const next = new Set(prev.collapsedDirs);
      const allCollapsed = keys.every((key) => next.has(key));
      for (const key of keys) {
        if (allCollapsed) next.delete(key);
        else next.add(key);
      }
      return { ...prev, collapsedDirs: [...next] };
    });
  };

  const openSession = (session: { id: string; taskId?: string }) => {
    if (session.taskId) {
      navigate(`/sessions?task=${encodeURIComponent(session.taskId)}`);
    } else {
      navigate(`/sessions?session=${encodeURIComponent(session.id)}`);
    }
  };

  const openNewSession = (cwd?: string | null) => {
    const params = new URLSearchParams({ new: '1' });
    if (cwd) params.set('workspace', cwd);
    navigate(`/sessions?${params.toString()}`);
  };

  const removeCustomWorkspace = (cwd: string) => {
    setPrefs((prev) => ({
      ...prev,
      customWorkspaces: prev.customWorkspaces.filter((item) => item.cwd !== cwd)
    }));
    store.pushToast('已移除工作区记录（不会删除磁盘目录）', 'info');
  };

  const copyWorkspacePath = async (cwd: string) => {
    try {
      await navigator.clipboard.writeText(cwd);
      store.pushToast('已复制工作区路径', 'success');
    } catch {
      store.pushToast('复制失败，请稍后重试', 'warning');
    }
  };

  const handlePickWorkspaceFolder = async () => {
    if (workspacePicking) return;
    setWorkspacePicking(true);
    setWorkspacePickError('');
    try {
      const picked = await pickFolder('选择工作区文件夹');
      if (picked) {
        setWorkspacePath(picked);
        setWorkspaceName((prev) => prev.trim() || workspaceNameFromCwd(picked));
      }
    } catch {
      setWorkspacePickError('无法打开文件夹选择器，请稍后重试。');
    } finally {
      setWorkspacePicking(false);
    }
  };

  const handleCreateWorkspace = (event: FormEvent) => {
    event.preventDefault();
    const name = workspaceName.trim();
    const cwd = workspacePath.trim();
    if (!name) return;
    if (!/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(cwd)) {
      store.pushToast('请输入绝对目录路径', 'warning');
      return;
    }
    const exists =
      workspaceGroups.some((group) => group.cwd.toLowerCase() === cwd.toLowerCase()) ||
      prefs.customWorkspaces.some((item) => item.cwd.toLowerCase() === cwd.toLowerCase());
    if (exists) {
      store.pushToast('该工作区目录已存在', 'warning');
      return;
    }
    setPrefs((prev) => ({
      ...prev,
      groupMode: 'workspace',
      workspaceOpen: true,
      customWorkspaces: [...prev.customWorkspaces, { cwd, name }]
    }));
    setWorkspaceName('');
    setWorkspacePath('');
    setWorkspacePickError('');
    setNewWorkspaceOpen(false);
    store.pushToast(`已新建工作区「${name}」`, 'success');
  };

  const handleRenameSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!renameTarget || renameBusy) return;
    const title = renameValue.trim();
    if (!title) {
      setRenameTouched(true);
      return;
    }
    const target = renameTarget;
    setRenameBusy(true);
    try {
      await store.renameSession(target.id, title);
      const updated = usePrototypeStore.getState().sessions.find((item) => item.id === target.id);
      if (updated && updated.title.trim() === title) {
        setRenameTarget(null);
        setRenameTouched(false);
      }
    } finally {
      setRenameBusy(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget || deleteBusy) return;
    const target = deleteTarget;
    setDeleteBusy(true);
    try {
      await store.deleteSession(target.id);
      const stillExists = usePrototypeStore.getState().sessions.some((item) => item.id === target.id);
      if (stillExists) return;
      if (activeSessionId === target.id) {
        navigate('/sessions', { replace: true });
      }
      setDeleteTarget(null);
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleSessionDialogCloseAutoFocus = (event: Event) => {
    event.preventDefault();
    const trigger = sessionMenuTriggerRef.current;
    if (trigger?.isConnected) {
      trigger.focus();
      return;
    }
    const main = document.getElementById('main-content');
    if (main instanceof HTMLElement) {
      main.focus();
    }
  };

  const renderSortMenu = (section: 'workspace' | 'recent') => (
    <div
      className="sb-menu sb-sort-menu"
      role="menu"
      aria-label="分组和排序"
      onClick={(event) => event.stopPropagation()}
      data-sb-menu-root="true"
    >
      <div className="sb-menu__label">分组</div>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={prefs.groupMode === 'workspace'}
        className={cn('sb-menu__item', prefs.groupMode === 'workspace' && 'is-checked')}
        onClick={() => {
          setPrefs((prev) => ({ ...prev, groupMode: 'workspace' }));
          setOpenSortMenu(null);
        }}
      >
        <Check size={13} aria-hidden="true" /> {section === 'workspace' ? '按工作区目录' : '平铺最近任务'}
      </button>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={prefs.groupMode === 'agent'}
        className={cn('sb-menu__item', prefs.groupMode === 'agent' && 'is-checked')}
        onClick={() => {
          setPrefs((prev) => ({ ...prev, groupMode: 'agent' }));
          setOpenSortMenu(null);
        }}
      >
        <Check size={13} aria-hidden="true" /> 按智能体分组
      </button>
      <div className="sb-menu__sep" aria-hidden="true" />
      <div className="sb-menu__label">排序</div>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={prefs.sortMode === 'recent'}
        className={cn('sb-menu__item', prefs.sortMode === 'recent' && 'is-checked')}
        onClick={() => {
          setPrefs((prev) => ({ ...prev, sortMode: 'recent' }));
          setOpenSortMenu(null);
        }}
      >
        <Check size={13} aria-hidden="true" /> 最近更新优先
      </button>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={prefs.sortMode === 'name'}
        className={cn('sb-menu__item', prefs.sortMode === 'name' && 'is-checked')}
        onClick={() => {
          setPrefs((prev) => ({ ...prev, sortMode: 'name' }));
          setOpenSortMenu(null);
        }}
      >
        <Check size={13} aria-hidden="true" /> 按名称排序
      </button>
    </div>
  );

  const renderGroup = (group: SideGroup, index: number, scope: 'workspace' | 'recent') => {
    const expanded = !collapsedSet.has(group.key);
    const listId = `sidebar-${scope}-group-${index}`;
    const agent = group.agentId ? store.agents.find((item) => item.id === group.agentId) : undefined;
    const custom = group.custom || prefs.customWorkspaces.some((item) => item.cwd === group.cwd);
    return (
      <div
        key={group.key}
        className={cn('sb-dir', !expanded && 'is-collapsed', moreKey === group.key && 'is-menu-open')}
      >
        <button
          type="button"
          className="sb-dir__toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-label={`${expanded ? '折叠' : '展开'}：${group.name}`}
          onClick={() => toggleDir(group.key)}
        >
          <ChevronRight size={13} aria-hidden="true" className="sb-dir__chev" />
          {group.agentId ? (
            <AgentLogo
              agent={agent}
              size="sm"
              fallback={<Bot size={15} aria-hidden="true" className="sb-dir__folder" />}
            />
          ) : (
            <Folder size={15} aria-hidden="true" className="sb-dir__folder" data-tone={index % 4} />
          )}
          <span className="sb-dir__name">{group.name}</span>
          {group.sessions.length > 0 ? <span className="sb-dir__count">{group.sessions.length}</span> : null}
        </button>
        <div className="sb-dir__actions" onClick={(event) => event.stopPropagation()}>
          <button
            type="button"
            className="sb-icon-btn"
            aria-label={`${group.name} 更多操作`}
            title="更多"
            aria-haspopup="menu"
            aria-expanded={moreKey === group.key}
            onClick={() => {
              setOpenSortMenu(null);
              setSessionMenuId(null);
              setMoreKey((current) => (current === group.key ? null : group.key));
            }}
          >
            <MoreHorizontal size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="sb-icon-btn"
            aria-label={`在 ${group.name} 新建会话`}
            title="新建会话"
            onClick={() => {
              setSessionMenuId(null);
              openNewSession(group.cwd || null);
            }}
          >
            <Plus size={15} aria-hidden="true" />
          </button>
        </div>
        {moreKey === group.key ? (
          <div
            className="sb-menu sb-dir__menu"
            role="menu"
            aria-label={`${group.name} 更多操作`}
            onClick={(event) => event.stopPropagation()}
            data-sb-menu-root="true"
          >
            <button
              type="button"
              role="menuitem"
              className="sb-menu__item"
              onClick={() => {
                setMoreKey(null);
                openNewSession(group.cwd || null);
              }}
            >
              <Plus size={13} aria-hidden="true" /> 新建会话
            </button>
            {group.cwd ? (
              <button
                type="button"
                role="menuitem"
                className="sb-menu__item"
                onClick={() => {
                  setMoreKey(null);
                  void copyWorkspacePath(group.cwd);
                }}
              >
                <Copy size={13} aria-hidden="true" /> 复制路径
              </button>
            ) : null}
            <button
              type="button"
              role="menuitem"
              className="sb-menu__item"
              onClick={() => {
                setMoreKey(null);
                toggleDir(group.key);
              }}
            >
              <ChevronsUpDown size={13} aria-hidden="true" /> {expanded ? '折叠目录' : '展开目录'}
            </button>
            {custom ? (
              <button
                type="button"
                role="menuitem"
                className="sb-menu__item sb-menu__item--danger"
                onClick={() => {
                  setMoreKey(null);
                  removeCustomWorkspace(group.cwd);
                }}
              >
                <Trash2 size={13} aria-hidden="true" /> 移除工作区
              </button>
            ) : null}
          </div>
        ) : null}
        {expanded ? (
          <div className="sb-dir__sessions" id={listId}>
            {group.sessions.length === 0 ? (
              <div className="sb-empty-tasks">暂无任务 :)</div>
            ) : (
              group.sessions.map((session) => (
                <SessionRow
                  key={session.id}
                  session={session}
                  agent={store.agents.find((item) => item.id === session.agentId)}
                  active={session.id === activeSessionId}
                  selectMode={batchMode}
                  selected={selectedSessionIds.has(session.id)}
                  onOpen={() => openSession(session)}
                  menuOpen={sessionMenuId === session.id}
                  menuRef={sessionMenuRef}
                  menuPosition={sessionMenuId === session.id ? sessionMenuPosition : null}
                  onToggleMenu={handleToggleSessionMenu}
                  onOpenMenu={handleOpenSessionMenu}
                  onMenuKeyDown={handleSessionMenuKeyDown}
                  onToggleSelect={toggleSessionSelection}
                  onRequestRename={handleRequestRename}
                  onRequestDelete={handleRequestDelete}
                  onRequestBatch={handleRequestBatch}
                  onArchive={(item) => void handleArchiveSession(item)}
                />
              ))
            )}
          </div>
        ) : null}
      </div>
    );
  };

  const workspaceKeys = workspaceGroups.map((group) => group.key);
  const recentKeys = recentGroups.map((group) => group.key);
  const recentFlat = prefs.groupMode !== 'agent';
  const recentHeadingId = 'sidebar-recent-heading';
  const recentToggleLabel = prefs.recentOpen ? '折叠最近任务' : '展开最近任务';
  const recentCollapseAllLabel = recentFlat
    ? prefs.recentOpen
      ? '全部折叠'
      : '全部展开'
    : recentKeys.length > 0 && recentKeys.every((key) => collapsedSet.has(key))
      ? '全部展开'
      : '全部折叠';

  return (
    <nav className="sidebar__nav" aria-label="主导航">
      <div className="sidebar__nav-list">
        {NAV_COUNTS.map((item) => {
          const Icon = item.icon;
          const count = item.key === 'tasks' ? counts.activeTasks : counts[item.key];
          const countId = `sidebar-count-${item.to.slice(1)}`;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              aria-label={item.label}
              aria-describedby={count > 0 ? countId : undefined}
              className={({ isActive }) => cn('nav-item', isActive && 'is-active')}
            >
              <Icon size={18} aria-hidden="true" className="nav-item__icon" />
              <span className="nav-item__label">{item.label}</span>
              {count > 0 ? (
                <>
                  <span id={countId} className="ui-sr-only">
                    {count} {COUNT_LABEL[item.key]}
                  </span>
                  <span className="nav-item__count" aria-hidden="true">
                    {count}
                  </span>
                </>
              ) : null}
            </NavLink>
          );
        })}

        <div
          className="sidebar__section-label sidebar-workspace-head"
          data-testid="sidebar-workspace-section"
        >
          <button
            type="button"
            className="sb-section__toggle"
            aria-expanded={prefs.workspaceOpen}
            aria-controls="sidebar-workspace-tree"
            aria-label={prefs.workspaceOpen ? '折叠工作区' : '展开工作区'}
            onClick={() => setPrefs((prev) => ({ ...prev, workspaceOpen: !prev.workspaceOpen }))}
          >
            <span>工作区</span>
            <ChevronRight
              size={13}
              aria-hidden="true"
              className={cn('sb-section__chev', prefs.workspaceOpen && 'is-open')}
            />
          </button>
          <div className="sb-section__actions" onClick={(event) => event.stopPropagation()}>
            <button
              type="button"
              className="sb-icon-btn"
              aria-label="分组和排序"
              title="分组和排序"
              aria-haspopup="menu"
              aria-expanded={openSortMenu === 'workspace'}
              onClick={() => {
                setMoreKey(null);
                setSessionMenuId(null);
                setOpenSortMenu((current) => (current === 'workspace' ? null : 'workspace'));
              }}
            >
              <ListFilter size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sb-icon-btn"
              aria-label="展开和折叠"
              title={workspaceKeys.every((key) => collapsedSet.has(key)) ? '全部展开' : '全部折叠'}
              onClick={() =>
                toggleAllDirs(workspaceKeys, () =>
                  setPrefs((prev) => ({ ...prev, workspaceOpen: !prev.workspaceOpen }))
                )
              }
            >
              <ChevronsUpDown size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sb-icon-btn"
              aria-label="新建工作区"
              title="新建工作区"
              onClick={() => {
                setWorkspaceName('');
                setWorkspacePath('');
                setSessionMenuId(null);
                setNewWorkspaceOpen(true);
              }}
            >
              <Plus size={15} aria-hidden="true" />
            </button>
          </div>
          {openSortMenu === 'workspace' ? renderSortMenu('workspace') : null}
        </div>

      </div>

      <div className="sidebar__sessions">
        <div className="sb-search">
          <Search size={14} aria-hidden="true" className="sb-search__icon" />
          <input
            className="ui-input sb-search__input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索会话"
            aria-label="搜索会话"
          />
          {query ? (
            <button
              type="button"
              className="sb-search__clear"
              aria-label="清除会话搜索"
              onClick={() => setQuery('')}
            >
              <X size={12} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {batchMode ? (
          <div className="sb-batch-bar" role="region" aria-label="批量操作">
            <div className="sb-batch-bar__head">
              <span className="sb-batch-bar__count" role="status">
                已选 {selectedCount} 项
              </span>
              <button
                type="button"
                className="link-btn sb-batch-bar__link"
                onClick={toggleSelectAll}
              >
                {allFilteredSelected ? '取消全选' : '全选'}
              </button>
              <button
                type="button"
                className="link-btn sb-batch-bar__link sb-batch-bar__link--muted"
                onClick={exitBatchMode}
              >
                退出
              </button>
            </div>
            <div className="sb-batch-bar__actions">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={selectedCount === 0 || batchBusy}
                onClick={() => void handleBatchArchive()}
              >
                <Archive size={13} aria-hidden="true" />
                批量归档
              </Button>
              <Button
                type="button"
                variant="outline-danger"
                size="sm"
                disabled={selectedCount === 0 || batchBusy}
                onClick={() => setBatchDeleteOpen(true)}
              >
                <Trash2 size={13} aria-hidden="true" />
                批量删除
              </Button>
            </div>
          </div>
        ) : null}

        <div id="sidebar-workspace-tree" className="sb-tree" hidden={!prefs.workspaceOpen}>
          {workspaceGroups.length === 0 ? (
            <div className="sb-empty-tasks sb-empty-tasks--section">
              {query.trim() ? '没有匹配的工作区会话' : '暂无工作区，点击右上角新建'}
            </div>
          ) : (
            workspaceGroups.map((group, index) => renderGroup(group, index, 'workspace'))
          )}
        </div>

        <section className="sb-recent" aria-labelledby={recentHeadingId}>
          <div className="sidebar__section-label sidebar-workspace-head sb-recent__head">
            <button
              type="button"
              id={recentHeadingId}
              className="sb-section__toggle"
              aria-expanded={prefs.recentOpen}
              aria-controls="sidebar-recent-tree"
              aria-label={recentToggleLabel}
              onClick={() => setPrefs((prev) => ({ ...prev, recentOpen: !prev.recentOpen }))}
            >
              <span>最近任务</span>
              <ChevronRight
                size={13}
                aria-hidden="true"
                className={cn('sb-section__chev', prefs.recentOpen && 'is-open')}
              />
            </button>
            <div className="sb-section__actions" onClick={(event) => event.stopPropagation()}>
              <button
                type="button"
                className="sb-icon-btn"
                aria-label="分组和排序"
                title="分组和排序"
                aria-haspopup="menu"
                aria-expanded={openSortMenu === 'recent'}
                onClick={() => {
                  setMoreKey(null);
                  setSessionMenuId(null);
                  setOpenSortMenu((current) => (current === 'recent' ? null : 'recent'));
                }}
              >
                <ListFilter size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="sb-icon-btn"
                aria-label="展开和折叠"
                title={recentCollapseAllLabel}
                onClick={() => {
                  if (recentFlat) {
                    setPrefs((prev) => ({ ...prev, recentOpen: !prev.recentOpen }));
                    return;
                  }
                  toggleAllDirs(recentKeys, () =>
                    setPrefs((prev) => ({ ...prev, recentOpen: !prev.recentOpen }))
                  );
                }}
              >
                <ChevronsUpDown size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="sb-icon-btn"
                aria-label="新建会话"
                title="新建会话"
                onClick={() => {
                  setSessionMenuId(null);
                  openNewSession();
                }}
              >
                <Plus size={15} aria-hidden="true" />
              </button>
            </div>
            {openSortMenu === 'recent' ? renderSortMenu('recent') : null}
          </div>
          <div id="sidebar-recent-tree" className="sb-tree" hidden={!prefs.recentOpen}>
            {recentGroups.length === 0 ? (
              <div className="sb-empty-tasks sb-empty-tasks--section">
                {query.trim() ? '没有匹配的最近任务' : '暂无最近任务'}
              </div>
            ) : (
              recentGroups.map((group, index) =>
                prefs.groupMode === 'agent' ? (
                  renderGroup(group, index, 'recent')
                ) : (
                  <div key={group.key} className="sb-group">
                    {group.sessions.map((session) => (
                      <SessionRow
                        key={session.id}
                        session={session}
                        agent={store.agents.find((item) => item.id === session.agentId)}
                        active={session.id === activeSessionId}
                        selectMode={batchMode}
                        selected={selectedSessionIds.has(session.id)}
                        onOpen={() => openSession(session)}
                        menuOpen={sessionMenuId === session.id}
                        menuRef={sessionMenuRef}
                        menuPosition={sessionMenuId === session.id ? sessionMenuPosition : null}
                        onToggleMenu={handleToggleSessionMenu}
                        onOpenMenu={handleOpenSessionMenu}
                        onMenuKeyDown={handleSessionMenuKeyDown}
                        onToggleSelect={toggleSessionSelection}
                        onRequestRename={handleRequestRename}
                        onRequestDelete={handleRequestDelete}
                        onRequestBatch={handleRequestBatch}
                        onArchive={(item) => void handleArchiveSession(item)}
                      />
                    ))}
                  </div>
                )
              )
            )}
          </div>
        </section>
      </div>

      <div className="sidebar__foot">
        <NavLink
          to="/settings"
          aria-label="设置"
          className={({ isActive }) => cn('nav-item', isActive && 'is-active')}
          data-testid="sidebar-settings-link"
        >
          <Settings size={18} aria-hidden="true" className="nav-item__icon" />
          <span className="nav-item__label">设置</span>
        </NavLink>
      </div>

      <Dialog.Root
        open={newWorkspaceOpen}
        onOpenChange={(next) => {
          setNewWorkspaceOpen(next);
          if (!next) {
            setWorkspacePickError('');
          } else {
            window.setTimeout(() => nameInputRef.current?.focus(), 0);
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="ui-overlay" />
          <ModalContent className="ui-modal sb-ws-modal" data-testid="new-workspace-dialog">
            <div className="ui-modal__header">
              <div className="ui-modal__heading">
                <div className="ui-modal__eyebrow">工作区管理</div>
                <Dialog.Title className="ui-modal__title">新建工作区</Dialog.Title>
                <Dialog.Description className="ui-modal__desc">
                  添加本机已有的工作区目录，用于在左侧按目录组织会话。这里仅新增本地目录记录，不会创建或修改磁盘文件。
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="ui-modal__close" aria-label="关闭">
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <form className="sb-ws-form" onSubmit={handleCreateWorkspace}>
              <div className="ui-modal__body sb-ws-form__body">
                <label className="field">
                  <span className="field__label">工作区名称</span>
                  <input
                    ref={nameInputRef}
                    className="ui-input"
                    value={workspaceName}
                    onChange={(event) => setWorkspaceName(event.target.value)}
                    placeholder="例如：co-task"
                    aria-label="工作区名称"
                    required
                  />
                </label>
                <div className="field">
                  <span className="field__label">工作区文件夹</span>
                  <div className="sb-ws-picker">
                    <input
                      className="ui-input ui-mono sb-ws-picker__path"
                      value={workspacePath}
                      readOnly
                      placeholder="点击右侧按钮选择本机文件夹"
                      aria-label="工作区目录路径"
                      title={workspacePath || undefined}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      className="sb-ws-picker__button"
                      disabled={workspacePicking}
                      onClick={() => void handlePickWorkspaceFolder()}
                    >
                      <Folder size={14} aria-hidden="true" />
                      选择文件夹
                    </Button>
                  </div>
                  {workspacePickError ? (
                    <p className="field__hint sb-ws-picker__error" role="alert">
                      {workspacePickError}
                    </p>
                  ) : (
                    <p className="field__hint">仅记录本机目录，不会移动或改写文件夹内容。</p>
                  )}
                </div>
              </div>
              <div className="ui-modal__footer sb-ws-form__actions">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setNewWorkspaceOpen(false)}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={workspaceName.trim().length === 0 || workspacePath.trim().length === 0}
                >
                  创建工作区
                </Button>
              </div>
            </form>
          </ModalContent>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={renameTarget !== null}
        onOpenChange={(next) => {
          if (!next && renameBusy) return;
          setRenameTarget(next ? renameTarget : null);
          if (!next) setRenameTouched(false);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="ui-overlay" />
          <ModalContent
            className="ui-modal ui-modal--sm"
            data-testid="rename-session-dialog"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              renameInputRef.current?.focus();
              renameInputRef.current?.select();
            }}
            onCloseAutoFocus={handleSessionDialogCloseAutoFocus}
          >
            <div className="ui-modal__header">
              <div className="ui-modal__heading">
                <div className="ui-modal__eyebrow">会话管理</div>
                <Dialog.Title className="ui-modal__title">修改会话名称</Dialog.Title>
                <Dialog.Description className="ui-modal__desc">
                  修改会话的显示名称，不会影响会话内容与消息记录。
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="ui-modal__close" aria-label="关闭">
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <form className="sb-ws-form" onSubmit={handleRenameSubmit}>
              <div className="ui-modal__body sb-ws-form__body">
                <label className="field">
                  <span className="field__label">会话名称</span>
                  <input
                    ref={renameInputRef}
                    className="ui-input"
                    value={renameValue}
                    onChange={(event) => {
                      setRenameValue(event.target.value);
                      setRenameTouched(true);
                    }}
                    placeholder="输入会话名称"
                    aria-label="会话名称"
                    aria-invalid={
                      renameTouched && renameValue.trim().length === 0 ? true : undefined
                    }
                    aria-describedby={
                      renameTouched && renameValue.trim().length === 0
                        ? 'rename-session-error'
                        : undefined
                    }
                    maxLength={120}
                    autoComplete="off"
                  />
                  {renameTouched && renameValue.trim().length === 0 ? (
                    <span id="rename-session-error" className="field__error" role="alert">
                      会话名称不能为空
                    </span>
                  ) : null}
                </label>
              </div>
              <div className="ui-modal__footer sb-ws-form__actions">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={renameBusy}
                  onClick={() => {
                    setRenameTarget(null);
                    setRenameTouched(false);
                  }}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={renameBusy || renameValue.trim().length === 0}
                >
                  {renameBusy ? '保存中…' : '保存'}
                </Button>
              </div>
            </form>
          </ModalContent>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={deleteTarget !== null}
        onOpenChange={(next) => {
          if (!next && deleteBusy) return;
          if (!next) setDeleteTarget(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="ui-overlay" />
          <ModalContent
            className="ui-modal ui-modal--sm"
            data-testid="delete-session-dialog"
            onCloseAutoFocus={handleSessionDialogCloseAutoFocus}
          >
            <div className="ui-modal__header">
              <div className="ui-modal__heading">
                <div className="ui-modal__eyebrow">危险操作</div>
                <Dialog.Title className="ui-modal__title">删除会话</Dialog.Title>
                <Dialog.Description className="ui-modal__desc">
                  将移除会话「{deleteTarget?.title ?? ''}」及其全部消息记录，关联任务会解除与该会话的关联，任务本身保留。此操作不可撤销。
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="ui-modal__close" aria-label="关闭">
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <div className="ui-modal__body">
              <p className="hint">确认删除后，该会话无法恢复。</p>
            </div>
            <div className="ui-modal__footer sb-ws-form__actions">
              <Button
                type="button"
                variant="ghost"
                disabled={deleteBusy}
                autoFocus
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="danger"
                disabled={deleteBusy}
                onClick={() => void handleDeleteConfirm()}
              >
                {deleteBusy ? '删除中…' : '确认删除'}
              </Button>
            </div>
          </ModalContent>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root
        open={batchDeleteOpen}
        onOpenChange={(next) => {
          if (!next && batchBusy) return;
          setBatchDeleteOpen(next);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="ui-overlay" />
          <ModalContent
            className="ui-modal ui-modal--sm"
            data-testid="batch-delete-session-dialog"
            onCloseAutoFocus={handleSessionDialogCloseAutoFocus}
          >
            <div className="ui-modal__header">
              <div className="ui-modal__heading">
                <div className="ui-modal__eyebrow">危险操作</div>
                <Dialog.Title className="ui-modal__title">批量删除会话</Dialog.Title>
                <Dialog.Description className="ui-modal__desc">
                  将移除选中的 {selectedCount} 个会话及其全部消息记录，关联任务会解除与该会话的关联，任务本身保留。此操作不可撤销。
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="ui-modal__close" aria-label="关闭">
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <div className="ui-modal__body">
              <p className="hint">确认删除后，这些会话无法恢复。</p>
            </div>
            <div className="ui-modal__footer sb-ws-form__actions">
              <Button
                type="button"
                variant="ghost"
                disabled={batchBusy}
                autoFocus
                onClick={() => setBatchDeleteOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                variant="danger"
                disabled={batchBusy || selectedCount === 0}
                onClick={() => void handleBatchDeleteConfirm()}
              >
                {batchBusy ? '删除中…' : `确认删除（${selectedCount}）`}
              </Button>
            </div>
          </ModalContent>
        </Dialog.Portal>
      </Dialog.Root>
    </nav>
  );
}
