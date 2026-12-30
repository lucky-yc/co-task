import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CircleCheck, Clock, Plus, Rows3, SquareKanban, X } from 'lucide-react';
import { Badge, Button, EmptyState, Segmented, cn } from '@cotask/ui';
import type { Agent, Session, Task, TaskSourceType, TaskStatus } from '../fixtures/types';
import { PROJECTS } from '../fixtures/data';
import { TASK_STATUS_META, formatPercent, taskStatusLabel, taskStatusTone } from '../lib/format';
import { usePrototypeStore } from '../store';
import { AgentInline, PageHeader, PriorityMark } from '../components/common';
import { CreateTaskDialog, TaskDetailDialog } from '../components/TaskDialogs';

function matchesStatus(taskStatus: TaskStatus, filter: TaskStatus): boolean {
  if (filter === 'in_progress') {
    return taskStatus === 'in_progress' || taskStatus === 'waiting_user';
  }
  return taskStatus === filter;
}

const SOURCE_TYPES: ReadonlyArray<{ value: TaskSourceType; label: string }> = [
  { value: 'manual', label: '手动创建' },
  { value: 'nl', label: '一句话创建' },
  { value: 'inbox', label: '收件箱转换' },
  { value: 'agent', label: '智能体主动创建' },
  { value: 'proactive', label: '主动建任务' }
];

function TaskCard({
  task,
  projectName,
  agent,
  session,
  onOpen
}: {
  task: Task;
  projectName?: string;
  agent?: Agent;
  session?: Session;
  onOpen: (taskId: string) => void;
}) {
  const blocked = task.blockReason !== null || task.status === 'waiting_user';
  const blockLabel = task.blockReason === 'permission' ? '等待授权' : '等你回复';
  const contextPercent =
    session?.usage.contextUsed !== undefined && session.usage.contextSize
      ? formatPercent(session.usage.contextUsed / session.usage.contextSize)
      : null;

  return (
    <button
      type="button"
      className={cn('task-card', blocked && 'task-card--blocked', task.status === 'canceled' && 'task-card--canceled')}
      data-testid={`task-card-${task.id}`}
      data-status={task.status}
      onClick={() => onOpen(task.id)}
      aria-label={`打开任务：${task.title}`}
    >
      <span className="task-card__top">
        <PriorityMark priority={task.priority} />
        <span className="task-card__project">{projectName ?? '未归属项目'}</span>
        {task.dueLabel ? (
          <span className={cn('task-card__due', task.dueSoon && 'is-soon')}>
            <Clock size={12} aria-hidden="true" />
            {task.dueLabel}
          </span>
        ) : null}
      </span>
      <span className="task-card__title">{task.title}</span>
      {blocked ? (
        <span className="task-card__block">
          <span className="pulse-dot" aria-hidden="true" />
          {blockLabel} · {task.waitingFor ?? '等待你处理'}
        </span>
      ) : null}
      {task.status === 'waiting_acceptance' ? (
        <span className="task-card__accept">已提交结果 · 等待你验收</span>
      ) : null}
      {task.status === 'done' && task.acceptanceMethod ? (
        <span className="task-card__done">
          <CircleCheck size={12} aria-hidden="true" />
          {task.acceptanceMethod} · {task.updatedLabel}
        </span>
      ) : null}
      {task.status === 'canceled' ? <span className="task-card__canceled">已取消 · 不再执行</span> : null}
      <span className="task-card__foot">
        {agent ? <AgentInline agent={agent} /> : <span className="agent-inline agent-inline--none">未指派</span>}
        <span className="task-card__source" title={`来源：${task.sourceLabel}`}>
          {task.sourceLabel}
        </span>
      </span>
      {contextPercent !== null ? (
        <span className="task-card__ctx">上下文 {contextPercent}</span>
      ) : null}
    </button>
  );
}

export function TasksPage() {
  const store = usePrototypeStore();
  const projects = store.projects.length > 0 ? store.projects : PROJECTS;
  const [searchParams, setSearchParams] = useSearchParams();

  const taskIdParam = searchParams.get('task');
  const newTaskParam = searchParams.get('new') === '1';
  const statusFilter = TASK_STATUS_META.find((item) => item.status === searchParams.get('status'))?.status ?? null;
  const dueFilter = searchParams.get('due') === 'soon';

  const [view, setView] = useState<'board' | 'list'>('board');
  const [query, setQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [agentFilter, setAgentFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

  const updateParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) {
        next.delete(key);
      } else {
        next.set(key, value);
      }
    }
    setSearchParams(next, { replace: true });
  };

  useEffect(() => {
    if (!newTaskParam) {
      return;
    }
    setCreateOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete('new');
    setSearchParams(next, { replace: true });
  }, [newTaskParam, searchParams, setSearchParams]);

  const openTask = (taskId: string) => updateParams({ task: taskId });
  const closeTask = () => updateParams({ task: null });

  const visibleTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return store.tasks
      .filter((task) => {
        if (statusFilter && !matchesStatus(task.status, statusFilter)) {
          return false;
        }
        if (dueFilter && !(task.dueSoon && task.status !== 'done' && task.status !== 'canceled')) {
          return false;
        }
        if (projectFilter && task.projectId !== projectFilter) {
          return false;
        }
        if (agentFilter && task.agentId !== agentFilter) {
          return false;
        }
        if (sourceFilter && task.sourceType !== sourceFilter) {
          return false;
        }
        if (q && !`${task.title} ${task.description} ${task.sourceLabel}`.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      })
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [store.tasks, statusFilter, dueFilter, projectFilter, agentFilter, sourceFilter, query]);

  const boardColumns = statusFilter
    ? TASK_STATUS_META.filter((item) => item.status === statusFilter)
    : TASK_STATUS_META;
  const columns = boardColumns.filter((item) => item.status !== 'canceled');
  const hasActiveFilters =
    Boolean(query.trim()) ||
    Boolean(projectFilter) ||
    Boolean(agentFilter) ||
    Boolean(sourceFilter) ||
    Boolean(statusFilter) ||
    dueFilter;
  const agentFor = (agentId?: string) => (agentId ? store.agents.find((agent) => agent.id === agentId) : undefined);
  const sessionFor = (sessionId?: string) => (sessionId ? store.sessions.find((session) => session.id === sessionId) : undefined);
  const projectNameFor = (projectId: string) => projects.find((project) => project.id === projectId)?.name;

  const clearFilters = () => {
    setQuery('');
    setProjectFilter('');
    setAgentFilter('');
    setSourceFilter('');
    updateParams({ status: null, due: null });
  };

  return (
    <div className={cn('page', view === 'board' && 'page--board')}>
      <PageHeader
        eyebrow="待办中心"
        title="任务"
        description="看板与状态机一致：未执行 → 执行中（含「等你回复」阻塞子状态）→ 待验收 → 已完成；已取消任务可在列表视图中查看。"
        actions={
          <>
            <Segmented
              ariaLabel="任务视图"
              value={view}
              onChange={setView}
              options={[
                { value: 'board', label: '看板', icon: <SquareKanban size={14} aria-hidden="true" /> },
                { value: 'list', label: '列表', icon: <Rows3 size={14} aria-hidden="true" /> }
              ]}
            />
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus size={16} aria-hidden="true" />
              新建任务
            </Button>
          </>
        }
      />

      <section className="toolbar" aria-label="任务筛选">
        <div className="toolbar__filters">
          <input
            className="ui-input ui-input--search toolbar__search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索任务标题、描述或来源"
            aria-label="搜索任务"
          />
          <select
            className="ui-select ui-select--sm"
            value={projectFilter}
            onChange={(event) => setProjectFilter(event.target.value)}
            aria-label="按项目筛选"
          >
            <option value="">全部项目</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          <select
            className="ui-select ui-select--sm"
            value={agentFilter}
            onChange={(event) => setAgentFilter(event.target.value)}
            aria-label="按智能体筛选"
          >
            <option value="">全部智能体</option>
            {store.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
          <select
            className="ui-select ui-select--sm"
            value={sourceFilter}
            onChange={(event) => setSourceFilter(event.target.value)}
            aria-label="按来源筛选"
          >
            <option value="">全部来源</option>
            {SOURCE_TYPES.map((source) => (
              <option key={source.value} value={source.value}>
                {source.label}
              </option>
            ))}
          </select>
        </div>
        <div className="toolbar__chips">
          {statusFilter ? (
            <span className="filter-chip">
              状态：{TASK_STATUS_META.find((item) => item.status === statusFilter)?.label}
              <button type="button" aria-label="清除状态筛选" onClick={() => updateParams({ status: null })}>
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ) : null}
          {dueFilter ? (
            <span className="filter-chip filter-chip--warn">
              即将到期
              <button type="button" aria-label="清除到期筛选" onClick={() => updateParams({ due: null })}>
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          ) : null}
          {hasActiveFilters ? (
            <button type="button" className="link-btn" onClick={clearFilters}>
              清除全部筛选
            </button>
          ) : null}
          <span className="toolbar__count">
            共 {visibleTasks.length} 项{hasActiveFilters ? '（已筛选）' : ''}
          </span>
        </div>
      </section>

      {visibleTasks.length === 0 && hasActiveFilters ? (
        <section className="panel" aria-label={view === 'list' ? '任务列表' : '任务看板'}>
          <EmptyState
            icon={<CircleCheck size={20} aria-hidden="true" />}
            title="没有符合条件的任务"
            description="可以调整搜索词或清除筛选后再查看，也可以直接新建任务。"
            action={
              <Button variant="secondary" onClick={clearFilters}>
                清除全部筛选
              </Button>
            }
          />
        </section>
      ) : view === 'board' ? (
        columns.length === 0 ? null : (
          <div
            className="board"
            style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}
            data-testid="task-board"
          >
            {columns.map((column) => {
              const columnTasks = visibleTasks.filter((task) => matchesStatus(task.status, column.status));
              return (
                <section
                  key={column.status}
                  className={`board-col board-col--${column.status}`}
                  data-status={column.status}
                  aria-label={`${column.label}列`}
                >
                  <header className="board-col__head">
                    <div className="board-col__title">
                      <span className={`board-col__dot board-col__dot--${column.status}`} aria-hidden="true" />
                      <h2>{column.label}</h2>
                      <span className="board-col__count">{columnTasks.length}</span>
                    </div>
                    <p className="board-col__hint">{column.hint}</p>
                  </header>
                  <div className="board-col__body">
                    {columnTasks.length === 0 ? (
                      <div className="board-empty">暂无任务</div>
                    ) : (
                      columnTasks.map((task) => (
                        <TaskCard
                          key={task.id}
                          task={task}
                          projectName={projectNameFor(task.projectId)}
                          agent={agentFor(task.agentId)}
                          session={sessionFor(task.sessionId)}
                          onOpen={openTask}
                        />
                      ))
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )
      ) : (
        <section className="panel" aria-label="任务列表">
          <div className="table-wrap">
            <table className="data-table task-table">
              <thead>
                <tr>
                  <th scope="col">状态</th>
                  <th scope="col">任务</th>
                  <th scope="col">项目</th>
                  <th scope="col">智能体</th>
                  <th scope="col">截止</th>
                  <th scope="col">来源</th>
                  <th scope="col">更新时间</th>
                </tr>
              </thead>
              <tbody>
                {visibleTasks.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="table-empty">
                      没有符合条件的任务
                    </td>
                  </tr>
                ) : (
                  visibleTasks.map((task) => {
                    const agent = agentFor(task.agentId);
                    const blocked = task.blockReason !== null || task.status === 'waiting_user';
                    return (
                      <tr key={task.id}>
                        <td>
                          <Badge tone={taskStatusTone(task.status)} dot>
                            {taskStatusLabel(task.status)}
                          </Badge>
                          {blocked ? (
                            <span className="table-block">
                              {' '}
                              · {task.blockReason === 'permission' ? '等待授权' : '等你回复'}
                            </span>
                          ) : null}
                        </td>
                        <td>
                          <div className="task-table__title">
                            <button type="button" className="link-btn" onClick={() => openTask(task.id)}>
                              {task.title}
                            </button>
                            <PriorityMark priority={task.priority} />
                          </div>
                        </td>
                        <td>{projectNameFor(task.projectId) ?? '未归属项目'}</td>
                        <td>{agent ? <AgentInline agent={agent} /> : <span className="muted-cell">未指派</span>}</td>
                        <td>
                          {task.dueLabel ? (
                            <span className={task.dueSoon ? 'due is-soon' : 'due'}>{task.dueLabel}</span>
                          ) : (
                            <span className="muted-cell">—</span>
                          )}
                        </td>
                        <td>
                          <span className="cell-source">{task.sourceLabel}</span>
                        </td>
                        <td>{task.updatedLabel}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <CreateTaskDialog open={createOpen} onOpenChange={setCreateOpen} />
      <TaskDetailDialog taskId={taskIdParam} onClose={closeTask} />
    </div>
  );
}
