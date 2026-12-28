import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Archive, Bot, Plus, Search, X } from 'lucide-react';
import { Button, EmptyState } from '@cotask/ui';
import { PageHeader } from '../components/common';
import { PresetAgentCard } from '../components/PresetAgentCard';
import {
  countPresetAgents,
  filterPresetAgents,
  resolvePresetModelLabel,
  usePresetAgents,
  type PresetAgent,
  type PresetTab
} from '../lib/presetAgents';
import { usePrototypeStore } from '../store';

const TAB_LABEL: Record<PresetTab, string> = {
  active: '使用中',
  archived: '已归档'
};

export function AgentsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const presets = usePresetAgents();
  const agents = usePrototypeStore((state) => state.agents);
  const agentModels = usePrototypeStore((state) => state.agentModels);
  const loadAgentModels = usePrototypeStore((state) => state.loadAgentModels);
  const startSession = usePrototypeStore((state) => state.startSession);
  const pushToast = usePrototypeStore((state) => state.pushToast);
  const [query, setQuery] = useState('');
  const [startingPresetId, setStartingPresetId] = useState<string | null>(null);
  const startingRef = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Record<PresetTab, HTMLButtonElement | null>>({
    active: null,
    archived: null
  });

  const tab: PresetTab = searchParams.get('tab') === 'archived' ? 'archived' : 'active';
  const counts = useMemo(() => countPresetAgents(presets), [presets]);
  const visiblePresets = useMemo(() => filterPresetAgents(presets, tab, query), [presets, tab, query]);
  const agentById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);

  const externalAgentIds = useMemo(
    () => [...new Set(presets.map((preset) => preset.externalAgentId))].sort().join('|'),
    [presets]
  );

  useEffect(() => {
    for (const agentId of externalAgentIds.split('|')) {
      if (agentId && agents.some((agent) => agent.id === agentId)) {
        void loadAgentModels(agentId);
      }
    }
  }, [agents, externalAgentIds, loadAgentModels]);

  const setTab = (next: PresetTab): void => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'archived') {
      nextParams.set('tab', 'archived');
    } else {
      nextParams.delete('tab');
    }
    setSearchParams(nextParams, { replace: true });
  };

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    const currentTab = event.currentTarget.id === 'preset-tab-archived' ? 'archived' : 'active';
    let next: PresetTab | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      next = currentTab === 'active' ? 'archived' : 'active';
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      next = currentTab === 'active' ? 'archived' : 'active';
    } else if (event.key === 'Home') {
      next = 'active';
    } else if (event.key === 'End') {
      next = 'archived';
    }
    if (!next) {
      return;
    }
    event.preventDefault();
    setTab(next);
    tabRefs.current[next]?.focus();
  };

  const clearSearch = (): void => {
    setQuery('');
    searchRef.current?.focus();
  };

  const resolvePresetAgentId = (preset: PresetAgent): string => {
    const preferred = preset.externalAgentId.trim();
    if (
      preferred &&
      (agents.length === 0 ||
        agents.some((agent) => agent.id === preferred && agent.enabled !== false))
    ) {
      return preferred;
    }
    const builtin = agents.find((agent) => agent.kind === 'builtin' && agent.enabled !== false);
    const firstAvailable = agents.find((agent) => agent.enabled !== false) ?? agents[0];
    return builtin?.id ?? firstAvailable?.id ?? '';
  };

  const handleStartPresetSession = async (preset: PresetAgent): Promise<void> => {
    if (preset.archived || startingRef.current) {
      return;
    }
    const agentId = resolvePresetAgentId(preset);
    if (!agentId) {
      pushToast('暂无可用的智能体，无法新建会话', 'warning');
      return;
    }
    startingRef.current = true;
    setStartingPresetId(preset.id);
    try {
      const sessionId = await startSession(agentId);
      if (sessionId) {
        navigate(`/sessions?session=${encodeURIComponent(sessionId)}`);
      }
    } catch {
      pushToast('新建会话失败，请稍后重试', 'error');
    } finally {
      startingRef.current = false;
      setStartingPresetId(null);
    }
  };

  const normalizedQuery = query.trim();
  const tabLabel = TAB_LABEL[tab];
  const statusText = normalizedQuery
    ? `${tabLabel}智能体中，${visiblePresets.length} 个匹配「${normalizedQuery}」`
    : `${tabLabel}智能体 ${visiblePresets.length} 个`;

  const emptyState = normalizedQuery ? (
    <EmptyState
      icon={<Search size={20} aria-hidden="true" />}
      title="没有找到匹配的智能体"
      description={`「${normalizedQuery}」没有匹配${tabLabel}智能体的名称或调用说明。换个关键词，或清空搜索查看全部。`}
      action={
        <Button variant="secondary" onClick={clearSearch}>
          清空搜索
        </Button>
      }
    />
  ) : tab === 'archived' ? (
    <EmptyState
      icon={<Archive size={20} aria-hidden="true" />}
      title="没有已归档的智能体"
      description="在智能体配置页选择归档后，会收在这里，随时可以恢复使用。"
      action={
        <Button variant="secondary" onClick={() => setTab('active')}>
          查看使用中的智能体
        </Button>
      }
    />
  ) : (
    <EmptyState
      icon={<Bot size={20} aria-hidden="true" />}
      title="还没有使用中的智能体"
      description="新建一个智能体，把常用工作指令、外部智能体与模型保存成预设。"
      action={
        <Button variant="primary" onClick={() => navigate('/agents/new')}>
          <Plus size={15} aria-hidden="true" />
          新建智能体
        </Button>
      }
    />
  );

  return (
    <div className="page preset-page">
      <PageHeader
        eyebrow="预置提示词"
        title="智能体"
        description="把常用工作指令绑定到外部智能体与模型；每次调用都沿用同一套工作方式。"
        actions={
          <Button
            variant="primary"
            onClick={() => navigate('/agents/new')}
            data-testid="new-preset-agent"
          >
            <Plus size={15} aria-hidden="true" />
            新建智能体
          </Button>
        }
      />

      <div className="preset-toolbar">
        <div className="preset-tabs" role="tablist" aria-label="智能体状态">
          {(['active', 'archived'] as const).map((tabKey) => (
            <button
              key={tabKey}
              ref={(node) => {
                tabRefs.current[tabKey] = node;
              }}
              type="button"
              role="tab"
              id={`preset-tab-${tabKey}`}
              className="preset-tab"
              aria-selected={tab === tabKey}
              aria-controls="preset-agent-panel"
              tabIndex={tab === tabKey ? 0 : -1}
              onClick={() => setTab(tabKey)}
              onKeyDown={handleTabKeyDown}
              data-testid={`preset-tab-${tabKey}`}
            >
              {TAB_LABEL[tabKey]}
              <span className="preset-tab__count" aria-hidden="true">
                {counts[tabKey]}
              </span>
            </button>
          ))}
        </div>

        <div className="preset-search">
          <input
            ref={searchRef}
            type="search"
            className="ui-input ui-input--search preset-search__input"
            placeholder="按名称或调用说明搜索"
            aria-label="搜索智能体"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                clearSearch();
              }
            }}
            autoComplete="off"
            spellCheck={false}
          />
          {query ? (
            <button
              type="button"
              className="preset-search__clear"
              aria-label="清空搜索"
              data-testid="preset-search-clear"
              onClick={clearSearch}
            >
              <X size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      <p className="ui-sr-only" role="status" aria-live="polite">
        {statusText}
      </p>

      <div
        id="preset-agent-panel"
        role="tabpanel"
        aria-labelledby={`preset-tab-${tab}`}
        className="preset-panel"
      >
        {visiblePresets.length > 0 ? (
          <div className="preset-grid" data-testid="preset-grid">
            {visiblePresets.map((preset) => (
              <PresetAgentCard
                key={preset.id}
                preset={preset}
                modelLabel={resolvePresetModelLabel(preset, agentModels[preset.externalAgentId])}
                externalAgent={agentById.get(preset.externalAgentId)}
                onConfigure={() => navigate(`/agents/${preset.id}/edit`)}
                onStartSession={() => void handleStartPresetSession(preset)}
                starting={startingPresetId === preset.id}
                testId={`preset-agent-card-${preset.id}`}
              />
            ))}
          </div>
        ) : (
          <section className="panel preset-empty" aria-label={`${tabLabel}智能体为空`}>
            {emptyState}
          </section>
        )}
      </div>
    </div>
  );
}
