import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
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
import {
  buildFallbackDraft,
  describeDraftDate,
  type DraftContext,
  type LlmStatus,
  type TaskDraft
} from '@cotast/core';
import { PROJECTS, TODAY_GREETING, TODAY_LABEL, TODAY_WEEKDAY } from '../fixtures/data';
import { selectNeeds, selectTaskMetrics, usePrototypeStore } from '../store';
import { PRIORITY_LABEL, type BadgeToneName } from '../lib/format';
import { requestWidgetPreview } from '../lib/widgetPreview';
import { sortTodoItems } from '../widget/widget-live';
import { AgentInline, PageHeader } from '../components/common';
import { StatsView } from './StatsView';

/* ----------------------------- Quick capture ---------------------------- */

const CONFIDENCE_LABEL: Record<TaskDraft['confidence'], string> = {
  high: '高置信度',
  medium: '中置信度',
  low: '低置信度'
};

function newDraftKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `draft-${crypto.randomUUID()}`;
  }
  return `draft-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function toLocalDateTimeInput(iso: string | null): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fromLocalDateTimeInput(value: string): string | null {
  if (!value) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function splitLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function QuickCapture() {
  const createTaskFromDraft = usePrototypeStore((state) => state.createTaskFromDraft);
  const pushToast = usePrototypeStore((state) => state.pushToast);
  const agents = usePrototypeStore((state) => state.agents);
  const storeProjects = usePrototypeStore((state) => state.projects);
  const projects = storeProjects.length > 0 ? storeProjects : PROJECTS;
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const [draftKey, setDraftKey] = useState('');
  const [llmStatus, setLlmStatus] = useState<LlmStatus | null>(null);
  const [llmLoadState, setLlmLoadState] = useState<'idle' | 'loading' | 'ready' | 'error'>(() =>
    typeof window !== 'undefined' && window.api?.llm ? 'loading' : 'idle'
  );
  const [llmAttempt, setLlmAttempt] = useState(0);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const parseSeq = useRef(0);
  const captureInputRef = useRef<HTMLInputElement | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    if (searchParams.get('capture') !== '1') {
      return;
    }
    captureInputRef.current?.focus();
    const next = new URLSearchParams(searchParams);
    next.delete('capture');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const context = useMemo<DraftContext>(
    () => ({
      projects: projects.map((project) => ({ id: project.id, name: project.name })),
      agents: agents.map((agent) => ({
        id: agent.id,
        name: agent.name,
        description: agent.description ?? null
      })),
      now: new Date()
    }),
    [agents, projects]
  );

  useEffect(() => {
    const llm = typeof window === 'undefined' ? undefined : window.api?.llm;
    if (!llm) {
      setLlmLoadState('idle');
      return undefined;
    }
    let active = true;
    setLlmLoadState('loading');
    void llm
      .getStatus()
      .then((status) => {
        if (active) {
          setLlmStatus(status);
          setLlmLoadState('ready');
        }
      })
      .catch(() => {
        if (active) {
          setLlmStatus(null);
          setLlmLoadState('error');
        }
      });
    return () => {
      active = false;
    };
  }, [llmAttempt]);

  const handleParse = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) {
      setError('先用一句话描述要做的事');
      return;
    }
    setError('');
    setSubmitting(false);
    const api = typeof window === 'undefined' ? undefined : window.api;
    const seq = parseSeq.current + 1;
    parseSeq.current = seq;
    const key = newDraftKey();
    setDraftKey(key);
    const localDraft = buildFallbackDraft(trimmed, context, {
      status: 'skipped',
      message: api ? '正在调用模型，可继续其他操作…' : '已使用本地规则草稿'
    });
    setDraft(localDraft);
    if (!api) {
      setParsing(false);
      return;
    }
    setParsing(true);
    try {
      const result = await api.drafts.parse({ text: trimmed, captureMethod: 'nl' });
      if (parseSeq.current !== seq) {
        return;
      }
      setDraft(result.draft);
    } catch (parseError) {
      if (parseSeq.current !== seq) {
        return;
      }
      const reason = parseError instanceof Error ? parseError.message : '未知错误';
      setDraft(
        buildFallbackDraft(trimmed, context, {
          status: 'failed',
          message: `模型调用失败（${reason}），已使用本地规则草稿`
        })
      );
    } finally {
      if (parseSeq.current === seq) {
        setParsing(false);
      }
    }
  };

  const patchDraft = (patch: Partial<TaskDraft>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const cancelDraft = () => {
    parseSeq.current += 1;
    setParsing(false);
    setDraft(null);
    setError('');
  };

  const handleCreate = async () => {
    if (!draft || submitting || parsing) {
      return;
    }
    const title = draft.title.trim();
    if (!title) {
      setError('草稿标题不能为空');
      return;
    }
    setError('');
    setSubmitting(true);
    const result = await createTaskFromDraft({ ...draft, title }, draftKey || newDraftKey());
    setSubmitting(false);
    if (!result) {
      return;
    }
    pushToast(
      result.created ? `已创建任务「${title}」，放入「未执行」` : '该草稿已创建过任务，未重复创建',
      result.created ? 'success' : 'info'
    );
    setDraft(null);
    setText('');
  };

  const llmStatusText = (() => {
    if (!llmStatus) {
      return '未配置模型：使用本地规则草稿，无需网络；配置 COTAST_LLM_* 后自动启用模型解析。';
    }
    if (llmStatus.configured) {
      const host = llmStatus.endpointHost ?? llmStatus.provider ?? '已配置端点';
      return `模型已配置：${llmStatus.model}（${host}）· 仅发送原文、时间/时区、项目与智能体最小上下文；${llmStatus.timeoutMs}ms 超时自动本地降级。`;
    }
    return '未配置模型：使用本地规则草稿，功能始终可用；配置 COTAST_LLM_* 后自动启用模型解析。';
  })();

  const draftMessage = draft && draft.llm.message && !draft.hints.includes(draft.llm.message) ? draft.llm.message : '';

  return (
    <section className="quick-capture" aria-label="一句话创建任务">
      <div className="quick-capture__head">
        <span className="quick-capture__icon" aria-hidden="true">
          <Sparkles size={16} />
        </span>
        <div className="quick-capture__titles">
          <div className="quick-capture__title">一句话创建</div>
          <div className="quick-capture__sub" data-testid="llm-status" role="status" aria-live="polite">
            {llmLoadState === 'loading' ? (
              '正在读取模型配置…'
            ) : llmLoadState === 'error' ? (
              <>
                模型状态读取失败：暂时无法读取模型配置；本地规则草稿仍可使用。
                <button
                  type="button"
                  className="quick-capture__retry"
                  onClick={() => setLlmAttempt((count) => count + 1)}
                >
                  重试
                </button>
              </>
            ) : (
              llmStatusText
            )}
          </div>
        </div>
      </div>

      <form className="quick-capture__form" onSubmit={(event) => void handleParse(event)}>
        <input
          ref={captureInputRef}
          className="ui-input quick-capture__input"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setError('');
          }}
          placeholder="例如：明天跟进客户续约反馈 !高 @项目"
          aria-label="一句话描述任务"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'quick-capture-error' : undefined}
          autoComplete="off"
        />
        <Button type="submit" variant="soft" disabled={parsing}>
          {parsing ? '解析中…' : '解析为草稿'}
        </Button>
      </form>
      {error ? (
        <div className="field__error quick-capture__error" id="quick-capture-error" role="alert">
          {error}
        </div>
      ) : null}

      {draft ? (
        <section className="capture-draft" aria-label="草稿预览">
          <div className="capture-draft__head">
            <span className="capture-draft__label" data-testid="draft-source">
              {draft.source === 'llm' ? '模型草稿' : '本地降级草稿'} · {CONFIDENCE_LABEL[draft.confidence]}
            </span>
            <span className="hint">
              {parsing ? '正在调用模型；当前先显示本地规则草稿' : '尚未创建；所有字段可修改后确认'}
            </span>
          </div>
          {draft.hints.length > 0 || draftMessage ? (
            <ul className="capture-draft__hints" aria-label="草稿提示" data-testid="draft-hints">
              {draft.hints.map((hint, index) => (
                <li key={`${index}-${hint}`}>{hint}</li>
              ))}
              {draftMessage ? <li>{draftMessage}</li> : null}
            </ul>
          ) : null}
          <div className="capture-draft__grid">
            <label className="field capture-draft__title">
              <span className="field__label">标题</span>
              <input
                className="ui-input"
                value={draft.title}
                onChange={(event) => patchDraft({ title: event.target.value })}
                aria-label="草稿标题"
                disabled={parsing}
              />
            </label>
            <label className="field">
              <span className="field__label">优先级</span>
              <select
                className="ui-select"
                value={draft.priority}
                onChange={(event) => patchDraft({ priority: event.target.value as Priority })}
                aria-label="草稿优先级"
                disabled={parsing}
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
                value={draft.projectId ?? ''}
                onChange={(event) => patchDraft({ projectId: event.target.value || null })}
                aria-label="草稿项目"
                disabled={parsing}
              >
                <option value="">不指定项目</option>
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
                value={draft.suggestedAgentId ?? ''}
                onChange={(event) => patchDraft({ suggestedAgentId: event.target.value || null })}
                aria-label="草稿智能体"
                disabled={parsing}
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
                type="datetime-local"
                value={toLocalDateTimeInput(draft.dueAt)}
                onChange={(event) => patchDraft({ dueAt: fromLocalDateTimeInput(event.target.value) })}
                aria-label="草稿截止时间"
                disabled={parsing}
              />
              {draft.dueAt ? (
                <span className="hint" data-testid="draft-due-label">
                  {describeDraftDate(draft.dueAt)}
                </span>
              ) : null}
            </label>
            <label className="field capture-draft__full">
              <span className="field__label">描述（可选）</span>
              <textarea
                className="ui-input capture-draft__textarea"
                rows={2}
                value={draft.description ?? ''}
                onChange={(event) => patchDraft({ description: event.target.value || null })}
                aria-label="草稿描述"
                disabled={parsing}
              />
            </label>
            <label className="field capture-draft__full">
              <span className="field__label">验收标准（每行一条）</span>
              <textarea
                className="ui-input capture-draft__textarea"
                rows={2}
                value={draft.acceptanceCriteria.join('\n')}
                onChange={(event) => patchDraft({ acceptanceCriteria: splitLines(event.target.value) })}
                aria-label="草稿验收标准"
                disabled={parsing}
              />
            </label>
            <label className="field capture-draft__full">
              <span className="field__label">子任务（每行一条）</span>
              <textarea
                className="ui-input capture-draft__textarea"
                rows={2}
                value={draft.subtasks.join('\n')}
                onChange={(event) => patchDraft({ subtasks: splitLines(event.target.value) })}
                aria-label="草稿子任务"
                disabled={parsing}
              />
            </label>
          </div>
          <div className="capture-draft__actions">
            <span className="hint">点击「创建任务」前不会写入任务列表。</span>
            <div className="modal-actions">
              <Button variant="ghost" size="sm" onClick={cancelDraft}>
                取消
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={submitting || parsing}
                onClick={() => void handleCreate()}
              >
                {submitting ? '创建中…' : '创建任务'}
              </Button>
            </div>
          </div>
        </section>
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
  const openTodos = sortTodoItems(store.todos.filter((todo) => !todo.done));
  const agentFor = (agentId?: string) => (agentId ? store.agents.find((agent) => agent.id === agentId) : undefined);

  const scrollToNeeds = () => {
    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById('overview-needs')?.scrollIntoView({
      block: 'start',
      behavior: reduceMotion ? 'auto' : 'smooth'
    });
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
