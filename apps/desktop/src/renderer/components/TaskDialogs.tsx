import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import '../task-extra.css';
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
import { Avatar, Badge, Button } from '@cotask/ui';
import type { Agent, Priority, Session, Task } from '../fixtures/types';
import { PROJECTS } from '../fixtures/data';
import { PRIORITY_LABEL, formatPercent, taskStatusLabel, taskStatusTone } from '../lib/format';
import { usePrototypeStore, type AgentModelsState, type TaskPatchInput } from '../store';
import { AgentInline, PriorityMark } from './common';

export const CUSTOM_WORKSPACE_VALUE = '__custom__';

export function collectWorkspaceCwds(sessions: Session[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const session of sessions) {
    const cwd = typeof session.cwd === 'string' ? session.cwd.trim() : '';
    if (cwd !== '' && !seen.has(cwd)) {
      seen.add(cwd);
      result.push(cwd);
    }
  }
  return result;
}

export function isAbsoluteWorkspacePath(value: string): boolean {
  const trimmed = value.trim();
  return /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\\\');
}

function workspaceChoiceFor(workspaceCwd: string | undefined, cwds: string[]): string {
  if (!workspaceCwd) {
    return '';
  }
  return cwds.includes(workspaceCwd) ? workspaceCwd : CUSTOM_WORKSPACE_VALUE;
}

export function modelOptionsFor(
  modelsState: AgentModelsState | undefined,
  selectedModel: string
): Array<{ value: string; label: string }> {
  const options = (modelsState?.models ?? []).map((model) => ({
    value: model.modelId,
    label: model.name || model.modelId
  }));
  if (selectedModel && !options.some((option) => option.value === selectedModel)) {
    options.unshift({ value: selectedModel, label: selectedModel });
  }
  return options;
}

export function modelHintFor(modelsState: AgentModelsState | undefined, hasAgent: boolean): string {
  if (!hasAgent) {
    return '选择智能体后可指定模型；不选则使用默认配置模型';
  }
  if (!modelsState || modelsState.status === 'idle' || modelsState.status === 'loading') {
    return '正在加载模型列表…';
  }
  if (modelsState.status === 'error') {
    return `模型列表加载失败${modelsState.error ? `（${modelsState.error}）` : ''}，将使用默认配置模型`;
  }
  if (modelsState.models.length === 0) {
    return '该智能体未提供可选模型，将使用默认配置模型';
  }
  return '不选则使用默认配置模型';
}

function TaskDetailContent({ task, onClose }: { task: Task; onClose: () => void }) {
  const navigate = useNavigate();
  const store = usePrototypeStore();
  const loadAgentModels = store.loadAgentModels;
  const projects = store.projects.length > 0 ? store.projects : PROJECTS;
  const project = projects.find((item) => item.id === task.projectId);
  const agent: Agent | undefined = task.agentId ? store.agents.find((item) => item.id === task.agentId) : undefined;
  const session = task.sessionId ? store.sessions.find((item) => item.id === task.sessionId) : undefined;
  const showBlock = task.blockReason !== null || task.status === 'waiting_user';

  const workspaceCwds = useMemo(() => collectWorkspaceCwds(store.sessions), [store.sessions]);
  const [agentIdDraft, setAgentIdDraft] = useState(task.agentId ?? '');
  const [modelDraft, setModelDraft] = useState(task.model ?? '');
  const [workspaceChoice, setWorkspaceChoice] = useState(() =>
    workspaceChoiceFor(task.workspaceCwd, workspaceCwds)
  );
  const [customCwd, setCustomCwd] = useState(() =>
    task.workspaceCwd && !workspaceCwds.includes(task.workspaceCwd) ? task.workspaceCwd : ''
  );
  const [workspaceError, setWorkspaceError] = useState('');
  const [starting, setStarting] = useState(false);
  const [savingCount, setSavingCount] = useState(0);
  const pendingSaveRef = useRef<Promise<void>>(Promise.resolve());

  const draftAgent: Agent | undefined = agentIdDraft
    ? store.agents.find((item) => item.id === agentIdDraft)
    : undefined;
  const modelsState = agentIdDraft ? store.agentModels[agentIdDraft] : undefined;

  useEffect(() => {
    if (!agentIdDraft) {
      return;
    }
    void loadAgentModels(agentIdDraft);
  }, [agentIdDraft, loadAgentModels]);

  const persist = (patch: TaskPatchInput): Promise<void> => {
    setSavingCount((count) => count + 1);
    const next = pendingSaveRef.current
      .catch(() => undefined)
      .then(() => store.updateTask(task.id, patch))
      .catch(() => undefined);
    pendingSaveRef.current = next;
    return next.finally(() => {
      setSavingCount((count) => Math.max(0, count - 1));
    });
  };

  const handleAgentChange = (next: string) => {
    if (next === agentIdDraft) {
      return;
    }
    setAgentIdDraft(next);
    setModelDraft('');
    void persist({ agentId: next || null, model: null });
  };

  const handleModelChange = (next: string) => {
    setModelDraft(next);
    void persist({ model: next || null });
  };

  const handleWorkspaceSelect = (next: string) => {
    setWorkspaceChoice(next);
    setWorkspaceError('');
    if (next === CUSTOM_WORKSPACE_VALUE) {
      return;
    }
    const nextValue = next === '' ? null : next;
    if ((task.workspaceCwd ?? null) !== nextValue) {
      void persist({ workspaceCwd: nextValue });
    }
  };

  const saveCustomWorkspace = async (): Promise<boolean> => {
    const trimmed = customCwd.trim();
    const current = task.workspaceCwd ?? '';
    if (trimmed === '') {
      setWorkspaceError('');
      if (current !== '') {
        await persist({ workspaceCwd: null });
      }
      setWorkspaceChoice('');
      return true;
    }
    if (!isAbsoluteWorkspacePath(trimmed)) {
      setWorkspaceError('请输入绝对路径，例如 D:\\workspaces\\demo 或 /home/user/project');
      return false;
    }
    setWorkspaceError('');
    if (trimmed !== current) {
      await persist({ workspaceCwd: trimmed });
    }
    return true;
  };

  const runStartTask = async () => {
    if (starting) {
      return;
    }
    if (!agentIdDraft) {
      store.pushToast('请先在任务详情中指派智能体', 'warning');
      return;
    }
    setStarting(true);
    try {
      if (workspaceChoice === CUSTOM_WORKSPACE_VALUE) {
        const saved = await saveCustomWorkspace();
        if (!saved) {
          return;
        }
      }
      await pendingSaveRef.current.catch(() => undefined);
      const sessionId = await store.startTask(task.id);
      if (!sessionId) {
        return;
      }
      onClose();
      navigate(`/sessions?session=${encodeURIComponent(sessionId)}`);
    } finally {
      setStarting(false);
    }
  };

  const openSession = () => {
    if (session) {
      onClose();
      navigate(`/sessions?session=${encodeURIComponent(session.id)}`);
    }
  };

  const contextPercent =
    session?.usage.contextUsed !== undefined && session.usage.contextSize
      ? session.usage.contextUsed / session.usage.contextSize
      : null;
  const saving = savingCount > 0;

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

        {!agentIdDraft ? (
          <div className="callout callout--amber" role="status">
            <ShieldAlert size={16} aria-hidden="true" className="callout__icon" />
            <div className="callout__body">
              <div className="callout__title">请先指派智能体后再开始执行</div>
              <div className="callout__text">在下方「执行设置」中选择负责智能体，保存后即可开始执行只读研判。</div>
            </div>
          </div>
        ) : null}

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
              <AgentInline agent={draftAgent} />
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

        <section className="task-detail__section task-detail__settings" aria-label="执行设置">
          <h3 className="section-title">执行设置</h3>
          <div className="task-detail__settings-grid">
            <div className="field">
              <label className="field__label" htmlFor="task-detail-agent">
                智能体
              </label>
              <select
                id="task-detail-agent"
                className="ui-select"
                value={agentIdDraft}
                onChange={(event) => handleAgentChange(event.target.value)}
                aria-label="智能体"
              >
                <option value="">暂不指派</option>
                {agentIdDraft && !store.agents.some((item) => item.id === agentIdDraft) ? (
                  <option value={agentIdDraft}>{agentIdDraft}</option>
                ) : null}
                {store.agents.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="task-detail-model">
                模型
              </label>
              <select
                id="task-detail-model"
                className="ui-select"
                value={modelDraft}
                onChange={(event) => handleModelChange(event.target.value)}
                aria-label="模型"
                disabled={!agentIdDraft}
              >
                <option value="">使用默认配置模型</option>
                {modelOptionsFor(modelsState, modelDraft).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              {agentIdDraft ? (
                <div className="task-extra-hint-row">
                  <span className="hint">{modelHintFor(modelsState, true)}</span>
                  {modelsState?.status === 'error' ? (
                    <button
                      type="button"
                      className="link-btn task-extra-retry"
                      onClick={() => void loadAgentModels(agentIdDraft)}
                    >
                      重试加载模型
                    </button>
                  ) : null}
                </div>
              ) : (
                <span className="hint">{modelHintFor(modelsState, false)}</span>
              )}
            </div>
            <div className="field">
              <label className="field__label" htmlFor="task-detail-workspace">
                工作区
              </label>
              <select
                id="task-detail-workspace"
                className="ui-select"
                value={workspaceChoice}
                onChange={(event) => handleWorkspaceSelect(event.target.value)}
                aria-label="工作区"
                title={
                  workspaceChoice !== CUSTOM_WORKSPACE_VALUE && workspaceChoice !== ''
                    ? workspaceChoice
                    : undefined
                }
              >
                <option value="">不指定工作区（使用智能体默认工作区）</option>
                {workspaceChoice !== '' &&
                workspaceChoice !== CUSTOM_WORKSPACE_VALUE &&
                !workspaceCwds.includes(workspaceChoice) ? (
                  <option value={workspaceChoice}>{workspaceChoice}</option>
                ) : null}
                {workspaceCwds.map((cwd) => (
                  <option key={cwd} value={cwd}>
                    {cwd}
                  </option>
                ))}
                <option value={CUSTOM_WORKSPACE_VALUE}>自定义路径…</option>
              </select>
              <span className="hint">不选则使用智能体默认工作区。</span>
            </div>
            {workspaceChoice === CUSTOM_WORKSPACE_VALUE ? (
              <div className="field task-detail__settings-wide">
                <label className="field__label" htmlFor="task-detail-workspace-custom">
                  工作区路径
                </label>
                <div className="task-detail__cwd-row">
                  <input
                    id="task-detail-workspace-custom"
                    className="ui-input"
                    value={customCwd}
                    onChange={(event) => {
                      setCustomCwd(event.target.value);
                      setWorkspaceError('');
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void saveCustomWorkspace();
                      }
                    }}
                    placeholder={'绝对路径，例如 D:\\workspaces\\demo'}
                    aria-label="工作区路径"
                    aria-invalid={Boolean(workspaceError)}
                    aria-describedby={workspaceError ? 'task-detail-workspace-error' : undefined}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void saveCustomWorkspace()}
                    disabled={saving}
                  >
                    保存工作区
                  </Button>
                </div>
                {workspaceError ? (
                  <span className="field__error" id="task-detail-workspace-error" role="alert">
                    {workspaceError}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>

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
          ) : draftAgent ? (
            <div className="linked-session linked-session--empty">
              <div className="linked-session__main">
                <Avatar glyph={draftAgent.glyph} tone={draftAgent.tone} size="sm" />
                <div className="linked-session__text">
                  <div className="linked-session__title">尚未绑定会话</div>
                  <div className="linked-session__meta">已指派 {draftAgent.name}，可新建会话开始执行。</div>
                </div>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void runStartTask()}
                disabled={starting || saving}
              >
                <CirclePlay size={14} aria-hidden="true" />
                新建会话
              </Button>
            </div>
          ) : (
            <p className="hint">尚未指派智能体。可在上方「执行设置」中选择智能体，或保持人工处理。</p>
          )}
        </section>
      </div>

      <div className="ui-modal__footer task-detail__footer">
        <div className="task-detail__actions">
          {task.status === 'todo' ? (
            <Button
              variant="primary"
              onClick={() => void runStartTask()}
              disabled={starting || saving || !agentIdDraft}
              aria-busy={starting || undefined}
              title={!agentIdDraft ? '请先指派智能体后再开始执行' : undefined}
            >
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
          <TaskDetailContent key={task.id} task={task} onClose={onClose} />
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
  const loadAgentModels = store.loadAgentModels;
  const workspaceCwds = useMemo(() => collectWorkspaceCwds(store.sessions), [store.sessions]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<Priority>('medium');
  const [agentId, setAgentId] = useState('');
  const [model, setModel] = useState('');
  const [workspaceChoice, setWorkspaceChoice] = useState('');
  const [customCwd, setCustomCwd] = useState('');
  const [workspaceError, setWorkspaceError] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const modelsState = agentId ? store.agentModels[agentId] : undefined;

  useEffect(() => {
    if (!open || !agentId) {
      return;
    }
    void loadAgentModels(agentId);
  }, [open, agentId, loadAgentModels]);

  const reset = () => {
    setTitle('');
    setDescription('');
    setPriority('medium');
    setAgentId('');
    setModel('');
    setWorkspaceChoice('');
    setCustomCwd('');
    setWorkspaceError('');
    setError('');
  };

  const handleAgentChange = (next: string) => {
    setAgentId(next);
    setModel('');
  };

  const handleWorkspaceChange = (next: string) => {
    setWorkspaceChoice(next);
    setWorkspaceError('');
    if (next !== CUSTOM_WORKSPACE_VALUE) {
      setCustomCwd('');
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError('请填写任务标题');
      return;
    }
    let workspaceCwd: string | undefined;
    if (workspaceChoice === CUSTOM_WORKSPACE_VALUE) {
      const trimmedCwd = customCwd.trim();
      if (trimmedCwd !== '' && !isAbsoluteWorkspacePath(trimmedCwd)) {
        setWorkspaceError('请输入绝对路径，例如 D:\\workspaces\\demo 或 /home/user/project');
        return;
      }
      workspaceCwd = trimmedCwd || undefined;
    } else if (workspaceChoice !== '') {
      workspaceCwd = workspaceChoice;
    }
    if (submitting) {
      return;
    }
    setSubmitting(true);
    const taskId = await store.addTask({
      title: trimmed,
      description: description.trim(),
      priority,
      projectId: '',
      agentId: agentId || undefined,
      workspaceCwd,
      model: model || undefined,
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
                  <span className="field__label">负责智能体</span>
                  <select
                    className="ui-select"
                    value={agentId}
                    onChange={(event) => handleAgentChange(event.target.value)}
                    aria-label="负责智能体"
                  >
                    <option value="">暂不指派</option>
                    {store.agents.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="form-row">
                <div className="field">
                  <label className="field__label" htmlFor="create-task-model">
                    模型
                  </label>
                  <select
                    id="create-task-model"
                    className="ui-select"
                    value={model}
                    onChange={(event) => setModel(event.target.value)}
                    aria-label="模型"
                    disabled={!agentId}
                  >
                    <option value="">使用默认配置模型</option>
                    {modelOptionsFor(modelsState, model).map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  {agentId ? (
                    <div className="task-extra-hint-row">
                      <span className="hint">{modelHintFor(modelsState, true)}</span>
                      {modelsState?.status === 'error' ? (
                        <button
                          type="button"
                          className="link-btn task-extra-retry"
                          onClick={() => void loadAgentModels(agentId)}
                        >
                          重试加载模型
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <span className="hint">{modelHintFor(modelsState, false)}</span>
                  )}
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="create-task-workspace">
                    工作区
                  </label>
                  <select
                    id="create-task-workspace"
                    className="ui-select"
                    value={workspaceChoice}
                    onChange={(event) => handleWorkspaceChange(event.target.value)}
                    aria-label="工作区"
                    title={workspaceChoice !== CUSTOM_WORKSPACE_VALUE && workspaceChoice !== '' ? workspaceChoice : undefined}
                  >
                    <option value="">不指定工作区（使用智能体默认工作区）</option>
                    {workspaceCwds.map((cwd) => (
                      <option key={cwd} value={cwd}>
                        {cwd}
                      </option>
                    ))}
                    <option value={CUSTOM_WORKSPACE_VALUE}>自定义路径…</option>
                  </select>
                </div>
              </div>

              {workspaceChoice === CUSTOM_WORKSPACE_VALUE ? (
                <label className="field">
                  <span className="field__label">工作区路径</span>
                  <input
                    className="ui-input"
                    value={customCwd}
                    onChange={(event) => {
                      setCustomCwd(event.target.value);
                      setWorkspaceError('');
                    }}
                    placeholder={'绝对路径，例如 D:\\workspaces\\demo'}
                    aria-label="工作区路径"
                    aria-invalid={Boolean(workspaceError)}
                    aria-describedby={workspaceError ? 'create-task-workspace-error' : undefined}
                  />
                  {workspaceError ? (
                    <span className="field__error" id="create-task-workspace-error" role="alert">
                      {workspaceError}
                    </span>
                  ) : null}
                </label>
              ) : null}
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
