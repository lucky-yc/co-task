import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Bot,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Copy,
  Folder,
  FolderPlus,
  Inbox,
  LayoutDashboard,
  ListFilter,
  MessagesSquare,
  MoreHorizontal,
  Search,
  Settings,
  SquareKanban,
  SquarePen,
  Trash2,
  X
} from 'lucide-react';
import { Button, cn } from '@cotask/ui';
import type { Agent, Session } from '../fixtures/types';
import { selectSidebarCounts, usePrototypeStore } from '../store';
import { groupSessionsByWorkspace, hasWorkspaceDirectory, sortSessions } from '../lib/sessionWorkspace';
import { ModalContent } from './ModalContent';
import { AgentLogo } from './AgentLogo';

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
        ? parsed.collapsedDirs.filter((item): item is string => typeof item === 'string')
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
    const sorted =
      sortMode === 'name' ? [...list].sort((a, b) => a.title.localeCompare(b.title, 'zh-CN')) : list;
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
  }
  return groups;
}

function SessionRow({
  session,
  agent,
  active,
  onOpen
}: {
  session: Session;
  agent?: Agent;
  active: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className={cn('sb-session', active && 'is-active')}
      aria-current={active ? 'true' : undefined}
      aria-label={`打开会话：${session.title}`}
      onClick={onOpen}
    >
      <AgentLogo
        agent={agent}
        size="sm"
        fallback={<span className="sb-session__dot" data-status={session.status} aria-hidden="true" />}
      />
      <span className="sb-session__title">{session.title}</span>
    </button>
  );
}

export function SidebarNav({ collapsed }: { collapsed: boolean }) {
  const store = usePrototypeStore();
  const counts = selectSidebarCounts(store);
  const navigate = useNavigate();
  const location = useLocation();
  const [prefs, setPrefs] = useState<SidebarPrefs>(loadPrefs);
  const [query, setQuery] = useState('');
  const [openSortMenu, setOpenSortMenu] = useState<'workspace' | 'recent' | null>(null);
  const [moreKey, setMoreKey] = useState<string | null>(null);
  const [newWorkspaceOpen, setNewWorkspaceOpen] = useState(false);
  const [workspaceName, setWorkspaceName] = useState('');
  const [workspacePath, setWorkspacePath] = useState('');
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    savePrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    if (!openSortMenu && !moreKey) return;
    const onDocumentClick = () => {
      setOpenSortMenu(null);
      setMoreKey(null);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenSortMenu(null);
        setMoreKey(null);
      }
    };
    document.addEventListener('click', onDocumentClick);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('click', onDocumentClick);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openSortMenu, moreKey]);

  const normalizedPath = location.pathname.replace(/\/+$/, '') || '/';
  const onSessionsPage = normalizedPath === '/sessions';
  const sessionParams = new URLSearchParams(location.search);
  const activeSessionId = !onSessionsPage
    ? null
    : sessionParams.get('session') && store.sessions.some((session) => session.id === sessionParams.get('session'))
      ? sessionParams.get('session')
      : sessionParams.get('new') === '1'
        ? null
        : (store.sessions[0]?.id ?? null);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return store.sessions;
    return store.sessions.filter((session) =>
      `${session.title} ${session.summary}`.toLowerCase().includes(keyword)
    );
  }, [store.sessions, query]);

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

  const openSession = (sessionId: string) => {
    navigate(`/sessions?session=${encodeURIComponent(sessionId)}`);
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
    setNewWorkspaceOpen(false);
    store.pushToast(`已新建工作区「${name}」`, 'success');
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
            onClick={() => openNewSession(group.cwd || null)}
          >
            <SquarePen size={14} aria-hidden="true" />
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
              <SquarePen size={13} aria-hidden="true" /> 新建会话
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
                  onOpen={() => openSession(session.id)}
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
  const recentHeadingId = 'sidebar-recent-heading';
  const recentToggleLabel = prefs.recentOpen ? '折叠最近任务' : '展开最近任务';

  if (collapsed) {
    return (
      <nav className="sidebar__nav" aria-label="主导航">
        <div className="sidebar__nav-list">
          {NAV_COUNTS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                aria-label={item.label}
                title={item.label}
                className={({ isActive }) => cn('nav-item', isActive && 'is-active')}
              >
                <Icon size={18} aria-hidden="true" className="nav-item__icon" />
                <span className="nav-item__label">{item.label}</span>
              </NavLink>
            );
          })}
          <div className="sidebar__section-label">工作区</div>
          <NavLink
            to="/sessions"
            aria-label="会话"
            title="会话"
            className={({ isActive }) => cn('nav-item', isActive && 'is-active')}
          >
            <MessagesSquare size={18} aria-hidden="true" className="nav-item__icon" />
            <span className="nav-item__label">会话</span>
          </NavLink>
        </div>
        <div className="sidebar__sessions" hidden />
        <div className="sidebar__foot">
          <NavLink
            to="/settings"
            aria-label="设置"
            title="设置"
            className={({ isActive }) => cn('nav-item', isActive && 'is-active')}
            data-testid="sidebar-settings-link"
          >
            <Settings size={18} aria-hidden="true" className="nav-item__icon" />
            <span className="nav-item__label">设置</span>
          </NavLink>
        </div>
      </nav>
    );
  }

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
                setNewWorkspaceOpen(true);
              }}
            >
              <FolderPlus size={14} aria-hidden="true" />
            </button>
          </div>
          {openSortMenu === 'workspace' ? renderSortMenu('workspace') : null}
        </div>

        <NavLink
          to="/sessions"
          aria-label="会话"
          className={({ isActive }) => cn('nav-item', isActive && 'is-active')}
        >
          <MessagesSquare size={18} aria-hidden="true" className="nav-item__icon" />
          <span className="nav-item__label">会话</span>
        </NavLink>
      </div>

      <div className="sidebar__sessions">
        <button
          type="button"
          className="sb-new-task"
          data-testid="sidebar-new-task"
          onClick={() => openNewSession()}
        >
          <span className="sb-new-task__plus" aria-hidden="true">
            +
          </span>
          新的任务
        </button>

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
                  setOpenSortMenu((current) => (current === 'recent' ? null : 'recent'));
                }}
              >
                <ListFilter size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="sb-icon-btn"
                aria-label="展开和折叠"
                title={recentKeys.length > 0 && recentKeys.every((key) => collapsedSet.has(key)) ? '全部展开' : '全部折叠'}
                onClick={() =>
                  toggleAllDirs(recentKeys, () =>
                    setPrefs((prev) => ({ ...prev, recentOpen: !prev.recentOpen }))
                  )
                }
              >
                <ChevronsUpDown size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="sb-icon-btn"
                aria-label="新建会话"
                title="新建会话"
                onClick={() => openNewSession()}
              >
                <FolderPlus size={14} aria-hidden="true" />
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
                    {!collapsedSet.has(group.key)
                      ? group.sessions.map((session) => (
                          <SessionRow
                            key={session.id}
                            session={session}
                            agent={store.agents.find((item) => item.id === session.agentId)}
                            active={session.id === activeSessionId}
                            onOpen={() => openSession(session.id)}
                          />
                        ))
                      : null}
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
          if (next) {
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
                <label className="field">
                  <span className="field__label">目录路径</span>
                  <input
                    className="ui-input ui-mono"
                    value={workspacePath}
                    onChange={(event) => setWorkspacePath(event.target.value)}
                    placeholder="例如：D:\Code\my-project"
                    aria-label="工作区目录路径"
                    required
                  />
                </label>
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
    </nav>
  );
}
