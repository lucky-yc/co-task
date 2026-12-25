import { useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  CircleCheck,
  CirclePlay,
  ClipboardCheck,
  Clock,
  Hand,
  Inbox,
  ListTodo,
  MessageSquare,
  ShieldAlert,
  Sparkles,
  StickyNote
} from 'lucide-react';
import { Avatar, Badge, Button, EmptyState, Segmented } from '@cotast/ui';
import type { NeedItem, NeedType, Priority } from '../fixtures/types';
import { PROJECTS, TODAY_GREETING, TODAY_LABEL, TODAY_WEEKDAY } from '../fixtures/data';
import { selectNeeds, selectTaskMetrics, usePrototypeStore } from '../store';
import { PRIORITY_LABEL, type BadgeToneName } from '../lib/format';
import { requestWidgetPreview } from '../lib/widgetPreview';
import { AgentInline, PageHeader } from '../components/common';
import { StatsView } from './StatsView';

/* ----------------------------- Quick capture ---------------------------- */

interface CaptureDraft {
  title: string;
  priority: Priority;
  projectId: string;
  agentId: string;
  dueLabel: string;
}

interface CaptureOption {
  id: string;
  name: string;
}

function pickProjectId(raw: string, projects: CaptureOption[]): string {
  const groups: Array<[RegExp, string, string[]]> = [
    [/客户|反馈|续约|工单|禅道/, 'proj_feedback', ['客户', '反馈', '续约', '工单']],
    [/设计|评审|原型|界面/, 'proj_design', ['设计', '评审', '原型']],
    [/脚本|工具|自动化|修复|导出/, 'proj_tools', ['工具', '自动化', '脚本']]
  ];
  for (const [pattern, fixtureId, keywords] of groups) {
    if (!pattern.test(raw)) {
      continue;
    }
    const byId = projects.find((project) => project.id === fixtureId);
    if (byId) {
      return byId.id;
    }
    const byName = projects.find((project) => keywords.some((keyword) => project.name.includes(keyword)));
    if (byName) {
      return byName.id;
    }
  }
  return projects[0]?.id ?? '';
}

function pickAgentId(raw: string, agents: CaptureOption[]): string {
  const groups: Array<[RegExp, string, string[]]> = [
    [/周报|汇总|汇报/, 'agent_weekly', ['周报', '汇总', '汇报']],
    [/调研|研究|核对|竞品|资料/, 'agent_research', ['调研', '研究', '竞品', '资料']],
    [/脚本|代码|修复|导出|csv/i, 'agent_code', ['代码', '脚本', '开发', '工程']]
  ];
  for (const [pattern, fixtureId, keywords] of groups) {
    if (!pattern.test(raw)) {
      continue;
    }
    const byId = agents.find((agent) => agent.id === fixtureId);
    if (byId) {
      return byId.id;
    }
    const byName = agents.find((agent) => keywords.some((keyword) => agent.name.includes(keyword)));
    if (byName) {
      return byName.id;
    }
  }
  return '';
}

/** Deterministic local parsing: no network / model call in the prototype. */
function buildCaptureDraft(raw: string, projects: CaptureOption[], agents: CaptureOption[]): CaptureDraft {
  const cleaned = raw.replace(/[!！]高/g, '').replace(/\s+/g, ' ').trim();
  let priority: Priority = 'medium';
  if (/[!！]高|加急|尽快/.test(raw)) {
    priority = 'high';
  } else if (/不急|低优先/.test(raw)) {
    priority = 'low';
  }

  let dueLabel = '';
  if (/今天|下午|今晚/.test(raw)) {
    dueLabel = '今天 18:00';
  } else if (/明天/.test(raw)) {
    dueLabel = '明天 18:00';
  } else if (/本周/.test(raw)) {
    dueLabel = '本周五 18:00';
  }

  return {
    title: cleaned,
    priority,
    projectId: pickProjectId(raw, projects),
    agentId: pickAgentId(raw, agents),
    dueLabel
  };
}

function QuickCapture() {
  const addTask = usePrototypeStore((state) => state.addTask);
  const pushToast = usePrototypeStore((state) => state.pushToast);
  const agents = usePrototypeStore((state) => state.agents);
  const storeProjects = usePrototypeStore((state) => state.projects);
  const projects = storeProjects.length > 0 ? storeProjects : PROJECTS;
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<CaptureDraft | null>(null);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleParse = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) {
      setError('先用一句话描述要做的事');
      return;
    }
    setDraft(buildCaptureDraft(trimmed, projects, agents));
    setError('');
  };

  const patchDraft = (patch: Partial<CaptureDraft>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const handleCreate = async () => {
    if (!draft || submitting) {
      return;
    }
    const title = draft.title.trim();
    if (!title) {
      setError('草稿标题不能为空');
      return;
    }
    setSubmitting(true);
    const taskId = await addTask({
      title,
      priority: draft.priority,
      projectId: draft.projectId,
      agentId: draft.agentId || undefined,
      dueLabel: draft.dueLabel.trim() || undefined,
      dueSoon: /今天|明天/.test(draft.dueLabel),
      sourceType: 'nl',
      sourceLabel: '一句话创建'
    });
    setSubmitting(false);
    if (!taskId) {
      return;
    }
    pushToast(`已创建任务「${title}」，放入「未执行」`, 'success');
    setDraft(null);
    setText('');
  };

  return (
    <section className="quick-capture" aria-label="一句话创建任务">
      <div className="quick-capture__head">
        <span className="quick-capture__icon" aria-hidden="true">
          <Sparkles size={16} />
        </span>
        <div className="quick-capture__titles">
          <div className="quick-capture__title">一句话创建</div>
          <div className="quick-capture__sub">自然语言 → 本地规则解析草稿 → 确认后才创建任务；不发起网络请求。</div>
        </div>
      </div>

      <form className="quick-capture__form" onSubmit={handleParse}>
        <input
          className="ui-input quick-capture__input"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setError('');
          }}
          placeholder="例如：明天跟进客户续约反馈 !高"
          aria-label="一句话描述任务"
          autoComplete="off"
        />
        <Button type="submit" variant="soft">
          解析为草稿
        </Button>
      </form>
      {error ? <div className="field__error quick-capture__error">{error}</div> : null}

      {draft ? (
        <div className="capture-draft" aria-label="草稿预览">
          <div className="capture-draft__head">
            <span className="capture-draft__label">本地草稿预览</span>
            <span className="hint">尚未创建；可修改后确认</span>
          </div>
          <div className="capture-draft__grid">
            <label className="field capture-draft__title">
              <span className="field__label">标题</span>
              <input
                className="ui-input"
                value={draft.title}
                onChange={(event) => patchDraft({ title: event.target.value })}
                aria-label="草稿标题"
              />
            </label>
            <label className="field">
              <span className="field__label">优先级</span>
              <select
                className="ui-select"
                value={draft.priority}
                onChange={(event) => patchDraft({ priority: event.target.value as Priority })}
                aria-label="草稿优先级"
              >
                {(['high', 'medium', 'low'] as const).map((value) => (
                  <option key={value} value={value}>
                    {PRIORITY_LABEL[value]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field__label">项目</span>
              <select
                className="ui-select"
                value={draft.projectId}
                onChange={(event) => patchDraft({ projectId: event.target.value })}
                aria-label="草稿项目"
              >
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field__label">智能体</span>
              <select
                className="ui-select"
                value={draft.agentId}
                onChange={(event) => patchDraft({ agentId: event.target.value })}
                aria-label="草稿智能体"
              >
                <option value="">暂不指派</option>
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field__label">截止</span>
              <input
                className="ui-input"
                value={draft.dueLabel}
                onChange={(event) => patchDraft({ dueLabel: event.target.value })}
                placeholder="如：明天 18:00"
                aria-label="草稿截止时间"
              />
            </label>
          </div>
          <div className="capture-draft__actions">
            <span className="hint">标题「已创建」前不会写入任务列表。</span>
            <div className="modal-actions">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setDraft(null);
                }}
              >
                取消
              </Button>
              <Button variant="primary" size="sm" disabled={submitting} onClick={() => void handleCreate()}>
                创建任务
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/* -------------------------------- Needs --------------------------------- */

const NEED_ICON: Record<NeedType, typeof ShieldAlert> = {
  permission: ShieldAlert,
  question: MessageSquare,
  acceptance: ClipboardCheck,
  draft: Sparkles
};

const NEED_LABEL: Record<NeedType, string> = {
  permission: '权限请求',
  question: '等你回复',
  acceptance: '待验收',
  draft: '草稿确认'
};

const NEED_TONE: Record<NeedType, BadgeToneName> = {
  permission: 'amber',
  question: 'amber',
  acceptance: 'blue',
  draft: 'accent'
};

function OverviewNow() {
  const store = usePrototypeStore();
  const navigate = useNavigate();
  const needs = useMemo(() => selectNeeds(store), [store]);
  const metrics = useMemo(() => selectTaskMetrics(store), [store]);
  const inProgress = useMemo(
    () =>
      store.tasks
        .filter((task) => task.status === 'in_progress' || task.status === 'waiting_user')
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder),
    [store.tasks]
  );
  const openTodos = store.todos.filter((todo) => !todo.done);
  const agentFor = (agentId?: string) => (agentId ? store.agents.find((agent) => agent.id === agentId) : undefined);

  const scrollToNeeds = () => {
    document.getElementById('overview-needs')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  const handleNeedAction = (need: NeedItem) => {
    if (need.type === 'draft' && need.draftId) {
      void store.confirmDraft(need.draftId);
      return;
    }
    if (need.type === 'acceptance' && need.taskId) {
      navigate(`/tasks?task=${need.taskId}`);
      return;
    }
    if (need.sessionId) {
      navigate(`/sessions?session=${need.sessionId}`);
    } else if (need.taskId) {
      navigate(`/tasks?task=${need.taskId}`);
    }
  };

  return (
    <>
      <QuickCapture />

      <section className="metric-row" aria-label="快速指标">
        <button
          type="button"
          className="metric-card metric-card--needs"
          data-testid="metric-needs"
          onClick={scrollToNeeds}
        >
          <span className="metric-card__icon" aria-hidden="true">
            <Hand size={16} />
          </span>
          <span className="metric-card__label">需要我</span>
          <span className="metric-card__value">{metrics.needs}</span>
          <span className="metric-card__hint">权限 · 回复 · 验收 · 草稿</span>
        </button>
        <button
          type="button"
          className="metric-card"
          data-testid="metric-todo"
          onClick={() => navigate('/tasks?status=todo')}
        >
          <span className="metric-card__icon" aria-hidden="true">
            <ListTodo size={16} />
          </span>
          <span className="metric-card__label">待办</span>
          <span className="metric-card__value">{metrics.todo}</span>
          <span className="metric-card__hint">未执行任务</span>
        </button>
        <button
          type="button"
          className="metric-card"
          data-testid="metric-in-progress"
          onClick={() => navigate('/tasks?status=in_progress')}
        >
          <span className="metric-card__icon" aria-hidden="true">
            <CirclePlay size={16} />
          </span>
          <span className="metric-card__label">执行中</span>
          <span className="metric-card__value">{metrics.inProgress}</span>
          <span className="metric-card__hint">含「等你回复」</span>
        </button>
        <button
          type="button"
          className="metric-card"
          data-testid="metric-due-soon"
          onClick={() => navigate('/tasks?due=soon')}
        >
          <span className="metric-card__icon" aria-hidden="true">
            <Clock size={16} />
          </span>
          <span className="metric-card__label">即将到期</span>
          <span className="metric-card__value">{metrics.dueSoon}</span>
          <span className="metric-card__hint">今天与明天到期</span>
        </button>
        <button
          type="button"
          className="metric-card"
          data-testid="metric-unread"
          onClick={() => navigate('/inbox?unread=1')}
        >
          <span className="metric-card__icon" aria-hidden="true">
            <Inbox size={16} />
          </span>
          <span className="metric-card__label">未读</span>
          <span className="metric-card__value">{metrics.unreadInbox}</span>
          <span className="metric-card__hint">收件箱未处理</span>
        </button>
      </section>

      <div className="overview-grid">
        <section className="panel" id="overview-needs" aria-label="需要我处理的事项">
          <div className="panel__head">
            <div className="panel__titles">
              <h2 className="panel__title">
                需要我
                <Badge tone={needs.length > 0 ? 'amber' : 'neutral'} dot>
                  {needs.length} 项
                </Badge>
              </h2>
              <p className="panel__sub">按 权限请求 → 等你回复 → 待验收 → 待确认草稿 排序；处理完自动移出。</p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => navigate('/tasks?status=in_progress')}>
              查看看板
              <ArrowRight size={14} aria-hidden="true" />
            </Button>
          </div>

          {needs.length === 0 ? (
            <EmptyState
              icon={<CircleCheck size={20} aria-hidden="true" />}
              title="现在没有需要你处理的事项"
              description="权限请求、等你回复、待验收与待确认草稿会出现在这里。"
            />
          ) : (
            <ul className="need-list">
              {needs.map((need) => {
                const Icon = NEED_ICON[need.type];
                const agent = agentFor(need.agentId);
                return (
                  <li key={need.id} className="need-row" data-testid={`need-${need.id}`} data-need-type={need.type}>
                    <span className={`need-row__icon need-row__icon--${need.type}`} aria-hidden="true">
                      <Icon size={16} />
                    </span>
                    <div className="need-row__main">
                      <div className="need-row__top">
                        <Badge tone={NEED_TONE[need.type]}>{NEED_LABEL[need.type]}</Badge>
                        {agent ? (
                          <span className="need-row__agent">
                            <Avatar glyph={agent.glyph} tone={agent.tone} size="sm" />
                            {agent.name}
                          </span>
                        ) : null}
                      </div>
                      <div className="need-row__title">{need.title}</div>
                      <div className="need-row__meta">{need.meta}</div>
                    </div>
                    <div className="need-row__actions">
                      {need.type === 'draft' && need.draftId ? (
                        <>
                          <Button variant="primary" size="sm" onClick={() => handleNeedAction(need)}>
                            {need.actionLabel}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              void store.rejectDraft(need.draftId ?? '');
                            }}
                          >
                            忽略
                          </Button>
                        </>
                      ) : (
                        <Button variant="primary" size="sm" onClick={() => handleNeedAction(need)}>
                          {need.actionLabel}
                          <ArrowRight size={14} aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <div className="overview-side">
          <section className="panel" aria-label="进行中的任务">
            <div className="panel__head">
              <div className="panel__titles">
                <h2 className="panel__title">
                  进行中
                  <Badge tone="blue" dot>
                    {inProgress.length} 项
                  </Badge>
                </h2>
              </div>
              <Button variant="ghost" size="sm" onClick={() => navigate('/tasks')}>
                打开看板
                <ArrowRight size={14} aria-hidden="true" />
              </Button>
            </div>
            {inProgress.length === 0 ? (
              <p className="hint panel__pad">暂无执行中的任务。</p>
            ) : (
              <div className="mini-task-list">
                {inProgress.map((task) => {
                  const agent = agentFor(task.agentId);
                  return (
                    <button
                      key={task.id}
                      type="button"
                      className="mini-task"
                      onClick={() => navigate(`/tasks?task=${task.id}`)}
                    >
                      <AgentInline agent={agent} showName={false} />
                      <span className="mini-task__text">
                        <span className="mini-task__title">{task.title}</span>
                        <span className="mini-task__meta">
                          {agent?.name ?? '未指派'} · {task.dueLabel ?? '无截止时间'}
                        </span>
                      </span>
                      {task.blockReason !== null || task.status === 'waiting_user' ? (
                        <Badge tone="amber" dot>
                          {task.blockReason === 'permission' ? '等待授权' : '等你回复'}
                        </Badge>
                      ) : (
                        <Badge tone="blue" dot>
                          执行中
                        </Badge>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel" aria-label="桌面待办">
            <div className="panel__head">
              <div className="panel__titles">
                <h2 className="panel__title">
                  桌面待办
                  <Badge tone="neutral">{openTodos.length} 项未完成</Badge>
                </h2>
                <p className="panel__sub">与桌面待办窗同源；最多显示 8 条，今日/已逾期优先。</p>
              </div>
            </div>
            {openTodos.length === 0 ? (
              <p className="hint panel__pad">所有待办都已完成。</p>
            ) : (
              <ul className="mini-todos">
                {openTodos.slice(0, 4).map((todo) => (
                  <li key={todo.id} className="mini-todo">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={todo.done}
                      aria-label={`完成：${todo.title}`}
                      className="mini-todo__check"
                      onClick={() => store.toggleTodo(todo.id)}
                    >
                      <Check size={12} aria-hidden="true" />
                    </button>
                    <span className="mini-todo__title">{todo.title}</span>
                    {todo.waitingUser ? (
                      <Badge tone="amber" dot>
                        等你回复
                      </Badge>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <div className="panel__foot">
              <span className="hint">
                {openTodos.length > 4 ? `还有 ${openTodos.length - 4} 项` : '今日无更多待办'}
              </span>
              <Button variant="secondary" size="sm" onClick={requestWidgetPreview}>
                <StickyNote size={14} aria-hidden="true" />
                预览待办窗
              </Button>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

/* ------------------------------ Overview page ---------------------------- */

export function OverviewPage() {
  const store = usePrototypeStore();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get('view') === 'stats' ? 'stats' : 'now';
  const needsCount = useMemo(() => selectNeeds(store).length, [store]);
  const greetingLine = needsCount > 0 ? `有 ${needsCount} 件事在等你处理。` : '目前没有需要你处理的事项。';

  const switchView = (next: 'now' | 'stats') => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'stats') {
      nextParams.set('view', 'stats');
    } else {
      nextParams.delete('view');
      nextParams.delete('agent');
    }
    setSearchParams(nextParams, { replace: true });
  };

  return (
    <div className="page">
      <PageHeader
        eyebrow={`${TODAY_LABEL} · ${TODAY_WEEKDAY}`}
        title="总览"
        description={`${TODAY_GREETING}。${greetingLine}`}
        actions={
          <Segmented
            ariaLabel="总览视图"
            value={view}
            onChange={switchView}
            options={[
              { value: 'now', label: '现在' },
              { value: 'stats', label: '统计' }
            ]}
          />
        }
      />
      {view === 'stats' ? <StatsView /> : <OverviewNow />}
    </div>
  );
}
