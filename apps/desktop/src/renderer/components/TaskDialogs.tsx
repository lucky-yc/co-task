import { useEffect, useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ModalContent } from './ModalContent';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  CircleCheck,
  CircleX,
  Clock,
  MessageSquare,
  ShieldAlert,
  X,
  CirclePlay
} from 'lucide-react';
import { Avatar, Badge, Button } from '@cotast/ui';
import type { Agent, Priority, Task } from '../fixtures/types';
import { PROJECTS } from '../fixtures/data';
import { PRIORITY_LABEL, formatPercent, taskStatusLabel, taskStatusTone } from '../lib/format';
import { usePrototypeStore } from '../store';
import { AgentInline, PriorityMark } from './common';

function TaskDetailContent({ task, onClose }: { task: Task; onClose: () => void }) {
  const navigate = useNavigate();
  const store = usePrototypeStore();
  const projects = store.projects.length > 0 ? store.projects : PROJECTS;
  const project = projects.find((item) => item.id === task.projectId);
  const agent: Agent | undefined = task.agentId ? store.agents.find((item) => item.id === task.agentId) : undefined;
  const session = task.sessionId ? store.sessions.find((item) => item.id === task.sessionId) : undefined;
  const showBlock = task.blockReason !== null || task.status === 'waiting_user';

  const openSession = () => {
    if (session) {
      onClose();
      navigate(`/sessions?session=${session.id}`);
    }
  };

  const createSession = async () => {
    if (!agent) {
      return;
    }
    let sessionId: string | undefined;
    if (typeof window !== 'undefined' && window.api) {
      await store.startTask(task.id);
      const latest = usePrototypeStore.getState();
      sessionId =
        latest.tasks.find((item) => item.id === task.id)?.sessionId ??
        latest.sessions.find((item) => item.taskId === task.id)?.id;
    } else {
      sessionId = await store.startSession(agent.id);
    }
    if (!sessionId) {
      return;
    }
    onClose();
    navigate(`/sessions?session=${sessionId}`);
  };

  const contextPercent =
    session?.usage.contextUsed !== undefined && session.usage.contextSize
      ? session.usage.contextUsed / session.usage.contextSize
      : null;

  return (
    <>
      <div className="ui-modal__header">
        <div>
          <div className="ui-modal__eyebrow">
            任务详情 · {project?.name ?? '未归属项目'}
          </div>
          <Dialog.Title className="ui-modal__title">{task.title}</Dialog.Title>
          <Dialog.Description className="ui-modal__desc">状态机：未执行 → 执行中（含等你回复）→ 待验收 → 已完成；可取消或重新打开。</Dialog.Description>
        </div>
        <Dialog.Close asChild>
          <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
            <X size={16} aria-hidden="true" />
          </button>
        </Dialog.Close>
      </div>

      <div className="ui-modal__body task-detail">
        <div className="task-detail__badges">
          <Badge tone={taskStatusTone(task.status)} dot>
            {taskStatusLabel(task.status)}
          </Badge>
          {showBlock && task.status !== 'waiting_user' ? (
            <Badge tone="amber" dot>
              {task.blockReason === 'permission' ? '等待授权' : '等你回复'}
            </Badge>
          ) : null}
          <PriorityMark priority={task.priority} />
          <Badge tone="neutral">来源 · {task.sourceLabel}</Badge>
          {task.dueLabel ? (
            <span className={`due due--inline ${task.dueSoon ? 'is-soon' : ''}`}>
              <Clock size={13} aria-hidden="true" />
              {task.dueLabel}
            </span>
          ) : null}
        </div>

        {showBlock ? (
          <div className="callout callout--amber" role="status">
            <ShieldAlert size={16} aria-hidden="true" className="callout__icon" />
            <div className="callout__body">
              <div className="callout__title">
                {task.blockReason === 'permission' ? '等待你授权后继续执行' : '智能体正在等你回复'}
              </div>
              <div className="callout__text">{task.waitingFor ?? '请到会话中处理阻塞事项。'}</div>
            </div>
            {session ? (
              <Button variant="warning" size="sm" onClick={openSession}>
                去处理
                <ArrowRight size={14} aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        ) : null}

        <p className="task-detail__desc">{task.description || '暂无描述'}</p>

        <dl className="meta-grid">
          <div className="meta-grid__item">
            <dt>负责智能体</dt>
            <dd>
              <AgentInline agent={agent} />
            </dd>
          </div>
          <div className="meta-grid__item">
            <dt>创建方式</dt>
            <dd>
              {task.sourceLabel} · {task.createdByLabel}
            </dd>
          </div>
          <div className="meta-grid__item">
            <dt>截止时间</dt>
            <dd>{task.dueLabel ?? '未设置'}</dd>
          </div>
          <div className="meta-grid__item">
            <dt>验收方式</dt>
            <dd>{task.acceptanceMethod ?? (task.status === 'waiting_acceptance' ? '待你验收' : '尚未验收')}</dd>
          </div>
          <div className="meta-grid__item">
            <dt>更新时间</dt>
            <dd>{task.updatedLabel}</dd>
          </div>
          <div className="meta-grid__item">
            <dt>任务编号</dt>
            <dd className="ui-mono">{task.id}</dd>
          </div>
        </dl>

        <section className="task-detail__section">
          <h3 className="section-title">验收标准</h3>
          {task.acceptanceCriteria.length > 0 ? (
            <ul className="check-list">
              {task.acceptanceCriteria.map((criterion) => (
                <li key={criterion} className="check-list__item">
                  <CircleCheck size={15} aria-hidden="true" className="check-list__icon" />
                  <span>{criterion}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">未设置验收标准；验收时由你人工确认结果。</p>
          )}
        </section>

        <section className="task-detail__section">
          <h3 className="section-title">关联会话</h3>
          {session ? (
            <div className="linked-session">
              <div className="linked-session__main">
                <Avatar glyph={agent?.glyph ?? '会'} tone={agent?.tone ?? 'slate'} size="sm" />
                <div className="linked-session__text">
                  <div className="linked-session__title">{session.title}</div>
                  <div className="linked-session__meta">
                    {agent?.name ?? '智能体'} · {session.status === 'waiting_user' ? '等你回复' : session.status === 'running' ? '执行中' : '空闲'}
                    {contextPercent !== null ? ` · 上下文 ${formatPercent(contextPercent)}` : ' · 上下文未上报'}
                    {session.origin === 'acp_imported' ? ' · 厂商导入副本' : ''}
                  </div>
                </div>
              </div>
              <Button variant="secondary" size="sm" onClick={openSession}>
                <MessageSquare size={14} aria-hidden="true" />
                打开会话
              </Button>
            </div>
          ) : agent ? (
            <div className="linked-session linked-session--empty">
              <div className="linked-session__main">
                <Avatar glyph={agent.glyph} tone={agent.tone} size="sm" />
                <div className="linked-session__text">
                  <div className="linked-session__title">尚未绑定会话</div>
                  <div className="linked-session__meta">已指派 {agent.name}，可新建会话开始执行。</div>
                </div>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void createSession()}>
                <CirclePlay size={14} aria-hidden="true" />
                新建会话
              </Button>
            </div>
          ) : (
            <p className="hint">尚未指派智能体。可在任务开始前手动创建关联会话，或保持人工处理。</p>
          )}
        </section>
      </div>

      <div className="ui-modal__footer task-detail__footer">
        <div className="task-detail__actions">
          {task.status === 'todo' ? (
            <Button variant="primary" onClick={() => void store.startTask(task.id)}>
              <CirclePlay size={15} aria-hidden="true" />
              开始执行
            </Button>
          ) : null}
          {task.status === 'waiting_acceptance' ? (
            <>
              <Button variant="secondary" onClick={() => void store.rejectAcceptance(task.id)}>
                <CircleX size={15} aria-hidden="true" />
                驳回修改
              </Button>
              <Button variant="primary" onClick={() => void store.acceptTask(task.id)}>
                <CircleCheck size={15} aria-hidden="true" />
                验收通过
              </Button>
            </>
          ) : null}
          {task.status === 'done' || task.status === 'canceled' ? (
            <Button variant="secondary" onClick={() => void store.reopenTask(task.id)}>
              <CirclePlay size={15} aria-hidden="true" />
              重新打开
            </Button>
          ) : null}
          {task.status === 'todo' || task.status === 'in_progress' || task.status === 'waiting_user' ? (
            <Button variant="outline-danger" onClick={() => void store.cancelTask(task.id)}>
              取消任务
            </Button>
          ) : null}
        </div>
        <Dialog.Close asChild>
          <Button variant="ghost">关闭</Button>
        </Dialog.Close>
      </div>
    </>
  );
}

export function TaskDetailDialog({
  taskId,
  onClose
}: {
  taskId: string | null;
  onClose: () => void;
}) {
  const task = usePrototypeStore((state) => (taskId ? state.tasks.find((item) => item.id === taskId) : undefined));

  if (!task) {
    return null;
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="ui-overlay" />
        <ModalContent className="ui-modal ui-modal--wide" data-testid="task-detail-dialog">
          <TaskDetailContent task={task} onClose={onClose} />
        </ModalContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function CreateTaskDialog({
  open,
  onOpenChange
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const store = usePrototypeStore();
  const projects = store.projects.length > 0 ? store.projects : PROJECTS;
  const defaultProjectId = projects[0]?.id ?? '';
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<Priority>('medium');
  const [projectId, setProjectId] = useState(defaultProjectId);
  const [agentId, setAgentId] = useState('');
  const [dueLabel, setDueLabel] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setProjectId((current) => (projects.some((project) => project.id === current) ? current : defaultProjectId));
    }
  }, [open, projects, defaultProjectId]);

  const reset = () => {
    setTitle('');
    setDescription('');
    setPriority('medium');
    setProjectId(defaultProjectId);
    setAgentId('');
    setDueLabel('');
    setError('');
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError('请填写任务标题');
      return;
    }
    if (submitting) {
      return;
    }
    setSubmitting(true);
    const taskId = await store.addTask({
      title: trimmed,
      description: description.trim(),
      priority,
      projectId,
      agentId: agentId || undefined,
      dueLabel: dueLabel.trim() || undefined,
      dueSoon: /今天|明天/.test(dueLabel),
      sourceType: 'manual',
      sourceLabel: '手动创建'
    });
    setSubmitting(false);
    if (!taskId) {
      return;
    }
    store.pushToast(`已创建任务「${trimmed}」，放入「未执行」`, 'success');
    reset();
    onOpenChange(false);
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          reset();
        }
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="ui-overlay" />
        <ModalContent className="ui-modal" data-testid="create-task-dialog">
          <form onSubmit={(event) => void handleSubmit(event)}>
            <div className="ui-modal__header">
              <div>
                <div className="ui-modal__eyebrow">新建任务</div>
                <Dialog.Title className="ui-modal__title">创建任务</Dialog.Title>
                <Dialog.Description className="ui-modal__desc">新任务进入「未执行」列，可稍后开始执行或指派智能体。</Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button type="button" className="ui-modal__close" aria-label="关闭弹窗">
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>

            <div className="ui-modal__body form-stack">
              <label className="field">
                <span className="field__label">
                  标题 <span className="field__required">必填</span>
                </span>
                <input
                  className="ui-input"
                  value={title}
                  onChange={(event) => {
                    setTitle(event.target.value);
                    setError('');
                  }}
                  placeholder="例如：整理 Q1 客户回访清单"
                  aria-label="任务标题"
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'create-task-error' : undefined}
                  autoFocus
                />
                {error ? (
                  <span className="field__error" id="create-task-error" role="alert">
                    {error}
                  </span>
                ) : null}
              </label>

              <label className="field">
                <span className="field__label">描述</span>
                <textarea
                  className="ui-textarea"
                  rows={3}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="补充背景、产出物或注意事项（可选）"
                  aria-label="任务描述"
                />
              </label>

              <div className="form-row">
                <label className="field">
                  <span className="field__label">优先级</span>
                  <select
                    className="ui-select"
                    value={priority}
                    onChange={(event) => setPriority(event.target.value as Priority)}
                    aria-label="优先级"
                  >
                    {(['high', 'medium', 'low'] as const).map((value) => (
                      <option key={value} value={value}>
                        {PRIORITY_LABEL[value]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">所属项目</span>
                  <select
                    className="ui-select"
                    value={projectId}
                    onChange={(event) => setProjectId(event.target.value)}
                    aria-label="所属项目"
                  >
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="form-row">
                <label className="field">
                  <span className="field__label">负责智能体</span>
                  <select
                    className="ui-select"
                    value={agentId}
                    onChange={(event) => setAgentId(event.target.value)}
                    aria-label="负责智能体"
                  >
                    <option value="">暂不指派</option>
                    {store.agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field__label">截止时间</span>
                  <input
                    className="ui-input"
                    value={dueLabel}
                    onChange={(event) => setDueLabel(event.target.value)}
                    placeholder="如：明天 18:00"
                    aria-label="截止时间"
                  />
                </label>
              </div>
            </div>

            <div className="ui-modal__footer">
              <span className="hint">来源将标记为「手动创建」。</span>
              <div className="modal-actions">
                <Dialog.Close asChild>
                  <Button variant="ghost">取消</Button>
                </Dialog.Close>
                <Button type="submit" variant="primary" disabled={submitting}>
                  创建任务
                </Button>
              </div>
            </div>
          </form>
        </ModalContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
