import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ModalContent } from './ModalContent';
import {
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  ListTodo,
  LoaderCircle,
  Monitor,
  Moon,
  Palette,
  Sparkles,
  Sun,
  X
} from 'lucide-react';
import {
  ACCENTS,
  ACCENT_META,
  Button,
  Switch,
  THEME_MODES,
  THEME_MODE_META,
  cn,
  useTheme,
  type ThemeMode
} from '@cotask/ui';
import type { AgentDto, LlmStatus } from '@cotask/core';

const MODE_ICON: Record<ThemeMode, typeof Sun> = {
  light: Sun,
  dark: Moon,
  system: Monitor
};

const STEPS = [
  { title: '选择外观', description: '主题模式与配色会立即应用，并同步到主窗口与待办窗。' },
  { title: '模型服务（可跳过）', description: '配置模型服务后可让一句话建任务生成更完整的草稿；纯任务管理无需配置。' },
  { title: 'ACP 智能体（可跳过）', description: '添加并测试一个 ACP 智能体；未配置也不影响任务管理。' },
  { title: '桌面待办', description: '选择是否在启动后显示桌面待办窗，之后也可以从托盘菜单打开。' },
  { title: '创建第一个任务', description: '用一句话创建第一个任务，或者稍后再创建。' }
] as const;

const STEP_COUNT = STEPS.length;

function handleRadiogroupKeyDown<T>(
  event: ReactKeyboardEvent<HTMLButtonElement>,
  values: readonly T[],
  onSelect: (value: T) => void
) {
  const key = event.key;
  if (key !== 'ArrowRight' && key !== 'ArrowDown' && key !== 'ArrowLeft' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') {
    return;
  }
  const group = event.currentTarget.parentElement;
  if (!group) return;
  const radios = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
  const currentIndex = radios.indexOf(event.currentTarget);
  if (currentIndex < 0 || radios.length === 0) return;
  event.preventDefault();
  let nextIndex: number;
  if (key === 'ArrowRight' || key === 'ArrowDown') nextIndex = (currentIndex + 1) % radios.length;
  else if (key === 'ArrowLeft' || key === 'ArrowUp') nextIndex = (currentIndex - 1 + radios.length) % radios.length;
  else if (key === 'Home') nextIndex = 0;
  else nextIndex = radios.length - 1;
  const nextValue = values[nextIndex];
  radios[nextIndex]?.focus();
  if (nextValue !== undefined) onSelect(nextValue);
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : '操作失败，请稍后重试';
}

export function OnboardingWizard({
  initialWidgetEnabled,
  onCompleted
}: {
  initialWidgetEnabled: boolean;
  onCompleted: () => void;
}) {
  const { mode, accent, resolvedTheme, setMode, setAccent } = useTheme();
  const [step, setStep] = useState(0);
  const [llmStatus, setLlmStatus] = useState<LlmStatus | null>(null);
  const [llmError, setLlmError] = useState('');
  const [agents, setAgents] = useState<AgentDto[]>([]);
  const [agentsError, setAgentsError] = useState('');
  const [agentTests, setAgentTests] = useState<Record<string, { state: 'testing' | 'ok' | 'error'; message: string }>>({});
  const [agentName, setAgentName] = useState('');
  const [agentCommand, setAgentCommand] = useState('');
  const [agentSaving, setAgentSaving] = useState(false);
  const [agentFormError, setAgentFormError] = useState('');
  const [widgetEnabled, setWidgetEnabled] = useState(initialWidgetEnabled);
  const [firstTask, setFirstTask] = useState('');
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const taskAttemptRef = useRef<{ text: string; key: string } | null>(null);

  useEffect(() => {
    const api = window.api;
    if (!api) return undefined;
    let active = true;
    void api.llm
      .getStatus()
      .then((status) => {
        if (active) setLlmStatus(status);
      })
      .catch((error: unknown) => {
        if (active) setLlmError(errorMessage(error));
      });
    void api.agents
      .list()
      .then(({ agents: list }) => {
        if (active) setAgents(list);
      })
      .catch((error: unknown) => {
        if (active) setAgentsError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, []);

  const goToStep = (next: number) => {
    const bounded = Math.max(0, Math.min(STEP_COUNT - 1, next));
    setStep(bounded);
    setFinishError('');
    setStatusMessage(`步骤 ${bounded + 1} / ${STEP_COUNT}：${STEPS[bounded]!.title}`);
  };

  const refreshAgents = async (): Promise<void> => {
    const api = window.api;
    if (!api) return;
    const { agents: list } = await api.agents.list();
    setAgents(list);
  };

  const testAgent = async (agentId: string): Promise<void> => {
    const api = window.api;
    if (!api) return;
    setAgentTests((prev) => ({ ...prev, [agentId]: { state: 'testing', message: '正在握手…' } }));
    try {
      const { agent } = await api.agents.probe({ agentId });
      setAgents((prev) => prev.map((item) => (item.id === agentId ? agent : item)));
      setAgentTests((prev) => ({
        ...prev,
        [agentId]: {
          state: agent.health === 'connected' ? 'ok' : 'error',
          message: agent.health === 'connected' ? '连接正常（ACP v1 握手完成）' : '握手未完成，请检查启动命令'
        }
      }));
    } catch (error) {
      setAgentTests((prev) => ({ ...prev, [agentId]: { state: 'error', message: errorMessage(error) } }));
    }
  };

  const addAgent = async (): Promise<void> => {
    const api = window.api;
    if (!api) return;
    if (!agentCommand.trim()) {
      setAgentFormError('请填写 ACP 启动命令');
      return;
    }
    setAgentSaving(true);
    setAgentFormError('');
    try {
      const { agent } = await api.agents.create({
        name: agentName.trim() || '自定义智能体',
        command: agentCommand.trim()
      });
      await refreshAgents();
      setAgentName('');
      setAgentCommand('');
      setStatusMessage(`已添加智能体「${agent.name}」，可以点击测试连接`);
    } catch (error) {
      setAgentFormError(errorMessage(error));
    } finally {
      setAgentSaving(false);
    }
  };

  const completeOnboarding = async (createTask: boolean): Promise<void> => {
    const api = window.api;
    if (!api || finishing) return;
    setFinishing(true);
    setFinishError('');
    try {
      const text = firstTask.trim();
      if (createTask && text.length > 0) {
        const parsed = await api.drafts.parse({ text, captureMethod: 'nl' });
        let idempotencyKey = taskAttemptRef.current?.key;
        if (!idempotencyKey || taskAttemptRef.current?.text !== text) {
          idempotencyKey = `onboarding-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
          taskAttemptRef.current = { text, key: idempotencyKey };
        }
        await api.drafts.createTask({
          draft: parsed.draft,
          idempotencyKey,
          captureMethod: 'nl'
        });
      }
      await api.onboarding.complete({ widgetEnabled });
      setStatusMessage('首次引导已完成');
      onCompleted();
    } catch (error) {
      setFinishError(errorMessage(error));
    } finally {
      setFinishing(false);
    }
  };

  const current = STEPS[step]!;
  const isLast = step === STEP_COUNT - 1;

  return (
    <Dialog.Root open onOpenChange={() => undefined}>
      <Dialog.Portal>
        <Dialog.Overlay className="ui-overlay" />
        <ModalContent
          className="ui-modal onboarding-modal"
          data-testid="onboarding-wizard"
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <div className="ui-modal__header">
            <div>
              <div className="ui-modal__eyebrow">欢迎使用 CoTask · 首次引导</div>
              <Dialog.Title className="ui-modal__title">{current.title}</Dialog.Title>
              <Dialog.Description className="ui-modal__desc">{current.description}</Dialog.Description>
            </div>
            <button
              type="button"
              className="ui-modal__close"
              aria-label="关闭引导"
              disabled={finishing}
              onClick={() => void completeOnboarding(false)}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="onboarding-progress" aria-hidden="true">
            {STEPS.map((item, index) => (
              <span
                key={item.title}
                className={cn('onboarding-progress__dot', index === step && 'is-current', index < step && 'is-done')}
              />
            ))}
          </div>
          <p className="ui-sr-only" aria-live="polite">
            {statusMessage || `步骤 ${step + 1} / ${STEP_COUNT}：${current.title}`}
          </p>

          <div className="ui-modal__body onboarding-body">
            {step === 0 ? (
              <div className="onboarding-section" data-testid="onboarding-step-0">
                <div className="onboarding-label">主题模式</div>
                <div className="theme-options" role="radiogroup" aria-label="主题模式">
                  {THEME_MODES.map((value) => {
                    const meta = THEME_MODE_META[value];
                    const Icon = MODE_ICON[value];
                    const selected = mode === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        tabIndex={selected ? 0 : -1}
                        className={cn('theme-option', selected && 'is-selected')}
                        data-testid={`onboarding-theme-mode-${value}`}
                        onClick={() => setMode(value)}
                        onKeyDown={(event) => handleRadiogroupKeyDown(event, THEME_MODES, setMode)}
                      >
                        <span className="theme-option__text">
                          <span className="theme-option__name">
                            <Icon size={14} aria-hidden="true" />
                            {meta.name}
                          </span>
                          <span className="theme-option__desc">{meta.description}</span>
                        </span>
                        {selected ? (
                          <span className="option-check" aria-hidden="true">
                            <Check size={13} strokeWidth={3} />
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                <div className="onboarding-label">配色</div>
                <div className="accent-options" role="radiogroup" aria-label="配色">
                  {ACCENTS.map((id) => {
                    const meta = ACCENT_META[id];
                    const selected = accent === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        tabIndex={selected ? 0 : -1}
                        className={cn('accent-option', selected && 'is-selected')}
                        data-testid={`onboarding-accent-${id}`}
                        onClick={() => setAccent(id)}
                        onKeyDown={(event) => handleRadiogroupKeyDown(event, ACCENTS, setAccent)}
                      >
                        <span className="accent-option__text">
                          <span className="accent-option__name">{meta.name}</span>
                          <span className="accent-option__desc">{meta.description}</span>
                        </span>
                        {selected ? (
                          <span className="option-check" aria-hidden="true">
                            <Check size={13} strokeWidth={3} />
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                <p className="hint">
                  当前应用：{mode === 'system' ? '跟随系统' : mode === 'dark' ? '深色' : '浅色'} ·{' '}
                  {resolvedTheme === 'dark' ? '深色界面' : '浅色界面'} · {ACCENT_META[accent].name}。选择立即生效，重启后保留。
                </p>
              </div>
            ) : null}

            {step === 1 ? (
              <div className="onboarding-section" data-testid="onboarding-step-1">
                <div className="onboarding-note" data-testid="onboarding-llm-status">
                  <Sparkles size={16} aria-hidden="true" />
                  <div>
                    {llmError ? (
                      <>
                        <div className="onboarding-note__title">无法读取模型服务状态</div>
                        <p>{llmError}；不影响跳过本步骤。</p>
                      </>
                    ) : llmStatus === null ? (
                      <>
                        <div className="onboarding-note__title">正在读取模型服务状态…</div>
                        <p>配置只从本机环境变量读取，不会由引导写入磁盘。</p>
                      </>
                    ) : llmStatus.configured ? (
                      <>
                        <div className="onboarding-note__title">已检测到模型服务</div>
                        <p>
                          服务商：{llmStatus.provider ?? '未知'} · 模型：{llmStatus.model ?? '未知'} · 端点：
                          {llmStatus.endpointHost ?? '未知'}
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="onboarding-note__title">尚未配置模型服务（可选）</div>
                        <p>
                          可以通过环境变量 COTASK_LLM_BASE_URL、COTASK_LLM_API_KEY、COTASK_LLM_MODEL 配置后重启。
                          未配置时，一句话建任务使用本地规则草稿，任务管理功能不受影响。
                        </p>
                      </>
                    )}
                  </div>
                </div>
                <p className="hint">V1 不在此处保存 API Key；模型密钥只从环境变量读取，不会写入本机数据库。</p>
              </div>
            ) : null}

            {step === 2 ? (
              <div className="onboarding-section" data-testid="onboarding-step-2">
                {agentsError ? (
                  <div className="onboarding-note onboarding-note--error" role="alert">
                    <Bot size={16} aria-hidden="true" />
                    <div>
                      <div className="onboarding-note__title">无法读取智能体列表</div>
                      <p>{agentsError}</p>
                    </div>
                  </div>
                ) : null}
                <div className="onboarding-agent-list" data-testid="onboarding-agent-list">
                  {agents.length === 0 ? (
                    <p className="hint">还没有配置智能体。你可以在下面添加一个，或者直接跳过。</p>
                  ) : (
                    agents.map((agent) => {
                      const test = agentTests[agent.id];
                      return (
                        <div key={agent.id} className="onboarding-agent">
                          <div className="onboarding-agent__info">
                            <div className="onboarding-agent__name">{agent.name}</div>
                            <div className="onboarding-agent__meta ui-mono">
                              {agent.command} {agent.args.join(' ')}
                            </div>
                          </div>
                          <div className="onboarding-agent__actions">
                            <Button
                              variant="secondary"
                              size="sm"
                              disabled={test?.state === 'testing'}
                              data-testid={`onboarding-agent-test-${agent.id}`}
                              onClick={() => void testAgent(agent.id)}
                            >
                              {test?.state === 'testing' ? (
                                <LoaderCircle size={14} className="spin" aria-hidden="true" />
                              ) : null}
                              测试连接
                            </Button>
                          </div>
                          {test ? (
                            <p
                              className={cn('onboarding-agent__result', test.state === 'ok' && 'is-ok', test.state === 'error' && 'is-error')}
                              role={test.state === 'error' ? 'alert' : 'status'}
                            >
                              {test.message}
                            </p>
                          ) : null}
                        </div>
                      );
                    })
                  )}
                </div>
                <div className="onboarding-add-agent">
                  <div className="onboarding-label">添加自定义 ACP 智能体</div>
                  <div className="onboarding-add-agent__row">
                    <label className="field">
                      <span className="field__label">名称</span>
                      <input
                        className="ui-input"
                        value={agentName}
                        onChange={(event) => setAgentName(event.target.value)}
                        placeholder="例如：本地智能体"
                        aria-label="智能体名称"
                        data-testid="onboarding-add-agent-name"
                      />
                    </label>
                    <label className="field">
                      <span className="field__label">启动命令</span>
                      <input
                        className="ui-input ui-mono"
                        value={agentCommand}
                        onChange={(event) => {
                          setAgentCommand(event.target.value);
                          setAgentFormError('');
                        }}
                        placeholder="例如：my-agent --acp --stdio"
                        aria-label="启动命令"
                        aria-invalid={Boolean(agentFormError)}
                        data-testid="onboarding-add-agent-command"
                      />
                    </label>
                  </div>
                  {agentFormError ? (
                    <p className="field__error" role="alert">
                      {agentFormError}
                    </p>
                  ) : null}
                  <div className="onboarding-add-agent__footer">
                    <span className="hint">命令不会经过 shell 解析；默认权限为「询问」，主动建任务默认关闭。</span>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={agentSaving}
                      data-testid="onboarding-add-agent-submit"
                      onClick={() => void addAgent()}
                    >
                      {agentSaving ? '正在添加…' : '添加智能体'}
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            {step === 3 ? (
              <div className="onboarding-section" data-testid="onboarding-step-3">
                <div className="onboarding-toggle-row">
                  <div>
                    <div className="onboarding-note__title">启动后显示桌面待办窗</div>
                    <p className="hint">
                      透明置顶待办窗可快速添加与勾选任务；关闭后仍可从托盘菜单打开，不会影响主窗口使用。
                    </p>
                  </div>
                  <Switch
                    checked={widgetEnabled}
                    onChange={setWidgetEnabled}
                    label="启动后显示桌面待办窗"
                  />
                </div>
                <div className="onboarding-note">
                  <ListTodo size={16} aria-hidden="true" />
                  <div>
                    <div className="onboarding-note__title">纯任务管理也能立即使用</div>
                    <p>智能体、模型服务与桌面待办都是可选项；不配置任何外部依赖也可以创建与管理任务。</p>
                  </div>
                </div>
              </div>
            ) : null}

            {step === 4 ? (
              <div className="onboarding-section" data-testid="onboarding-step-4">
                <label className="field">
                  <span className="field__label">用一句话描述第一件事</span>
                  <div className="onboarding-task-input">
                    <Palette size={16} aria-hidden="true" className="onboarding-task-input__icon" />
                    <input
                      className="ui-input"
                      value={firstTask}
                      onChange={(event) => {
                        setFirstTask(event.target.value);
                        setFinishError('');
                      }}
                      placeholder="例如：明天下午三点前整理本周客户反馈"
                      aria-label="第一个任务"
                      data-testid="onboarding-first-task"
                      autoFocus
                    />
                  </div>
                </label>
                <p className="hint">
                  创建后会出现在「总览」「任务」和「待办窗」中；未配置模型服务时会使用本地规则解析标题与时间。
                </p>
              </div>
            ) : null}

            {finishError ? (
              <p className="field__error" role="alert" data-testid="onboarding-error">
                {finishError}
              </p>
            ) : null}
          </div>

          <div className="ui-modal__footer onboarding-footer">
            <span className="hint">
              {step === 0
                ? '第 1 步 · 共 5 步'
                : step === 4
                  ? '完成后即可开始使用 CoTask'
                  : `第 ${step + 1} 步 · 共 5 步（可直接跳过）`}
            </span>
            <div className="modal-actions">
              {step > 0 ? (
                <Button
                  variant="ghost"
                  disabled={finishing}
                  data-testid="onboarding-back"
                  onClick={() => goToStep(step - 1)}
                >
                  <ChevronLeft size={15} aria-hidden="true" />
                  上一步
                </Button>
              ) : null}
              {isLast ? (
                <>
                  <Button
                    variant="ghost"
                    disabled={finishing}
                    data-testid="onboarding-finish-skip"
                    onClick={() => void completeOnboarding(false)}
                  >
                    稍后创建并进入
                  </Button>
                  <Button
                    variant="primary"
                    disabled={finishing || firstTask.trim().length === 0}
                    data-testid="onboarding-finish-create"
                    onClick={() => void completeOnboarding(true)}
                  >
                    {finishing ? (
                      <LoaderCircle size={15} className="spin" aria-hidden="true" />
                    ) : null}
                    创建任务并进入
                  </Button>
                </>
              ) : (
                <Button variant="primary" data-testid="onboarding-next" onClick={() => goToStep(step + 1)}>
                  下一步
                  <ChevronRight size={15} aria-hidden="true" />
                </Button>
              )}
            </div>
          </div>
        </ModalContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
