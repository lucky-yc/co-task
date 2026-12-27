import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Archive,
  ArrowLeft,
  Bot,
  Boxes,
  Check,
  Info,
  RotateCcw,
  ShieldAlert
} from 'lucide-react';
import { Avatar, Badge, Button, EmptyState, cn } from '@cotask/ui';
import type { Agent, CapabilityKey, PermissionMode } from '../fixtures/types';
import { PERMISSION_MODE_OPTIONS } from '../fixtures/data';
import { HealthBadge, PageHeader } from '../components/common';
import { AgentLogo } from '../components/AgentLogo';
import { PresetAgentCard } from '../components/PresetAgentCard';
import {
  createPresetAgent,
  glyphFromName,
  resolveDefaultModelLabel,
  resolvePresetModelLabel,
  setPresetAgentArchived,
  toneFromName,
  updatePresetAgent,
  usePresetAgents,
  type PresetAgent,
  type PresetAgentInput
} from '../lib/presetAgents';
import { usePrototypeStore } from '../store';

const CAPABILITY_LABEL: Record<CapabilityKey, string> = {
  sessionList: '会话列表',
  loadSession: '历史回放',
  resume: '无回放续聊',
  usageUpdate: '用量上报',
  tokenUsageDraft: 'Token 草稿'
};

type ErrorKey = 'name' | 'externalAgentId' | 'description' | 'instructions';
type FormErrors = Partial<Record<ErrorKey, string>>;

const ERROR_ORDER: readonly ErrorKey[] = ['name', 'externalAgentId', 'description', 'instructions'];

const INSTRUCTIONS_MAX = 4000;
const DESCRIPTION_MAX = 120;
const NAME_MAX = 40;

function configPath(editing: PresetAgent | undefined): string {
  return editing?.archived ? '/agents?tab=archived' : '/agents';
}

function PermissionCards({
  value,
  onChange
}: {
  value: PermissionMode;
  onChange: (value: PermissionMode) => void;
}) {
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    const key = event.key;
    if (
      key !== 'ArrowRight' &&
      key !== 'ArrowDown' &&
      key !== 'ArrowLeft' &&
      key !== 'ArrowUp' &&
      key !== 'Home' &&
      key !== 'End'
    ) {
      return;
    }
    const group = event.currentTarget.parentElement;
    if (!group) {
      return;
    }
    const radios = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    const currentIndex = radios.indexOf(event.currentTarget);
    if (currentIndex < 0 || radios.length === 0) {
      return;
    }
    event.preventDefault();
    let nextIndex = currentIndex;
    if (key === 'ArrowRight' || key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % radios.length;
    } else if (key === 'ArrowLeft' || key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + radios.length) % radios.length;
    } else if (key === 'Home') {
      nextIndex = 0;
    } else if (key === 'End') {
      nextIndex = radios.length - 1;
    }
    const nextButton = radios[nextIndex];
    if (!nextButton) {
      return;
    }
    const nextValue = nextButton.dataset['mode'] as PermissionMode | undefined;
    if (nextValue) {
      onChange(nextValue);
    }
    nextButton.focus();
  };

  return (
    <div
      className="preset-permission-grid"
      role="radiogroup"
      aria-labelledby="preset-permission-heading"
    >
      {PERMISSION_MODE_OPTIONS.map((option) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            data-mode={option.value}
            data-testid={`permission-option-${option.value}`}
            className={cn(
              'preset-permission',
              selected && 'is-selected',
              option.value === 'full_access' && 'preset-permission--caution'
            )}
            onClick={() => onChange(option.value)}
            onKeyDown={handleKeyDown}
          >
            <span className="preset-permission__top">
              <span className="preset-permission__label">{option.label}</span>
              <span className={cn('preset-radio-mark', selected && 'is-selected')} aria-hidden="true">
                {selected ? <Check size={12} strokeWidth={3} /> : null}
              </span>
            </span>
            <span className="preset-permission__short">{option.short}</span>
            <span className="preset-permission__desc">{option.description}</span>
          </button>
        );
      })}
    </div>
  );
}

function ExternalAgentIcon({ agent }: { agent: Agent }) {
  return (
    <span className="preset-card__icon" aria-hidden="true">
      <AgentLogo
        agent={agent}
        providerId={agent.id}
        name={agent.name}
        size="lg"
        fallback={
          <Avatar glyph={agent.glyph || glyphFromName(agent.name)} tone={agent.tone} size="lg" />
        }
      />
    </span>
  );
}

function PresetNotFound() {
  const navigate = useNavigate();
  return (
    <div className="page preset-page">
      <PageHeader eyebrow="预置提示词" title="找不到这个智能体" />
      <section className="panel preset-empty" aria-label="智能体不存在">
        <EmptyState
          icon={<Bot size={20} aria-hidden="true" />}
          title="这个智能体不在当前列表中"
          description="链接可能已过期。返回智能体列表，查看使用中与已归档的智能体。"
          action={
            <Button variant="primary" onClick={() => navigate('/agents')}>
              返回智能体
            </Button>
          }
        />
      </section>
    </div>
  );
}

function AgentConfigForm({ editing }: { editing?: PresetAgent }) {
  const navigate = useNavigate();
  const agents = usePrototypeStore((state) => state.agents);
  const agentModels = usePrototypeStore((state) => state.agentModels);
  const loadAgentModels = usePrototypeStore((state) => state.loadAgentModels);
  const pushToast = usePrototypeStore((state) => state.pushToast);

  const isEdit = Boolean(editing);
  const [name, setName] = useState(editing?.name ?? '');
  const [externalAgentId, setExternalAgentId] = useState(editing?.externalAgentId ?? '');
  const [modelId, setModelId] = useState<string | null>(editing?.modelId ?? null);
  const [modelLabel, setModelLabel] = useState<string | null>(editing?.modelLabel ?? null);
  const [description, setDescription] = useState(editing?.description ?? '');
  const [instructions, setInstructions] = useState(editing?.instructions ?? '');
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    editing?.permissionMode ?? 'ask'
  );
  const [errors, setErrors] = useState<FormErrors>({});

  const nameRef = useRef<HTMLInputElement>(null);
  const externalAgentRef = useRef<HTMLSelectElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const instructionsRef = useRef<HTMLTextAreaElement>(null);

  const selectedAgent = useMemo(
    () => agents.find((agent) => agent.id === externalAgentId),
    [agents, externalAgentId]
  );
  const savedAgentMissing = Boolean(externalAgentId) && !selectedAgent;
  const modelState = externalAgentId ? agentModels[externalAgentId] : undefined;
  const modelOptions = modelState?.status === 'ready' ? modelState.models : [];
  const modelsLoading = Boolean(selectedAgent) && (!modelState || modelState.status === 'loading');
  const defaultModelLabel = resolveDefaultModelLabel(modelState);
  const savedModelMissing =
    Boolean(modelId) &&
    modelState?.status === 'ready' &&
    !modelOptions.some((option) => option.modelId === modelId);

  useEffect(() => {
    if (selectedAgent) {
      void loadAgentModels(selectedAgent.id);
    }
  }, [loadAgentModels, selectedAgent]);

  const clearError = (key: ErrorKey): void => {
    setErrors((current) => {
      if (!current[key]) {
        return current;
      }
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const handleExternalAgentChange = (nextId: string): void => {
    setExternalAgentId(nextId);
    setModelId(null);
    setModelLabel(null);
    clearError('externalAgentId');
  };

  const handleModelChange = (raw: string): void => {
    if (!raw) {
      setModelId(null);
      setModelLabel(null);
      return;
    }
    const match = modelOptions.find((option) => option.modelId === raw);
    if (match) {
      setModelId(match.modelId);
      setModelLabel(match.name);
      return;
    }
    if (raw === modelId) {
      setModelLabel(modelLabel ?? raw);
    }
  };

  const validate = (): FormErrors => {
    const next: FormErrors = {};
    if (!name.trim()) {
      next.name = '请填写智能体名称';
    }
    if (!externalAgentId) {
      next.externalAgentId =
        agents.length === 0
          ? '还没有可用的外部智能体，请先到「设置 → 外部智能体」启用或接入'
          : '请选择外部智能体';
    } else if (!selectedAgent) {
      next.externalAgentId = '所选外部智能体当前不可用，请重新选择';
    }
    if (!description.trim()) {
      next.description = '请填写调用说明';
    }
    if (!instructions.trim()) {
      next.instructions = '请填写工作指令';
    }
    return next;
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const nextErrors = validate();
    setErrors(nextErrors);
    const firstError = ERROR_ORDER.find((key) => nextErrors[key]);
    if (firstError) {
      const focusTargets: Record<ErrorKey, HTMLElement | null> = {
        name: nameRef.current,
        externalAgentId: externalAgentRef.current,
        description: descriptionRef.current,
        instructions: instructionsRef.current
      };
      focusTargets[firstError]?.focus();
      return;
    }
    if (!selectedAgent) {
      return;
    }
    const input: PresetAgentInput = {
      name,
      description,
      instructions,
      externalAgentId,
      externalAgentName: selectedAgent.name,
      modelId,
      modelLabel,
      permissionMode
    };
    if (editing) {
      const saved = updatePresetAgent(editing.id, input);
      if (!saved) {
        pushToast('没有找到要保存的智能体，请返回列表重试', 'error');
        return;
      }
      pushToast(`已保存智能体「${saved.name}」`, 'success');
      navigate(saved.archived ? '/agents?tab=archived' : '/agents');
      return;
    }
    const created = createPresetAgent(input);
    pushToast(`已创建智能体「${created.name}」`, 'success');
    navigate('/agents');
  };

  const handleArchiveToggle = (): void => {
    if (!editing) {
      return;
    }
    const nextArchived = !editing.archived;
    const updated = setPresetAgentArchived(editing.id, nextArchived);
    if (!updated) {
      pushToast('没有找到这个智能体，请返回列表重试', 'error');
      return;
    }
    pushToast(
      nextArchived ? `已归档智能体「${updated.name}」` : `已恢复智能体「${updated.name}」`,
      'success'
    );
    navigate(nextArchived ? '/agents?tab=archived' : '/agents');
  };

  const backTarget = configPath(editing);
  const previewPreset = {
    name,
    description,
    externalAgentId,
    externalAgentName: selectedAgent?.name ?? editing?.externalAgentName ?? externalAgentId,
    glyph: glyphFromName(name || '智'),
    tone: editing?.tone ?? toneFromName(name || '智'),
    archived: editing?.archived
  };
  const previewModelLabel = resolvePresetModelLabel({ modelId, modelLabel }, modelState);
  const nameMetaId = 'preset-name-meta';
  const descriptionMetaId = 'preset-description-meta';
  const externalAgentMetaId = 'preset-external-agent-meta';
  const instructionsMetaId = 'preset-instructions-meta';

  return (
    <div className="page preset-config-page">
      <button
        type="button"
        className="preset-back"
        onClick={() => navigate(backTarget)}
        data-testid="preset-config-back"
      >
        <ArrowLeft size={14} aria-hidden="true" />
        返回智能体
      </button>

      <PageHeader
        eyebrow={isEdit ? '编辑预置提示词' : '新建预置提示词'}
        title={isEdit ? '编辑智能体' : '新建智能体'}
        description="配置名称、外部智能体与模型、调用说明、工作指令和执行权限；技能与工具沿用外部智能体。"
        actions={
          editing ? (
            <Badge tone={editing.archived ? 'neutral' : 'green'} dot>
              {editing.archived ? '已归档' : '使用中'}
            </Badge>
          ) : undefined
        }
      />

      <form className="preset-config-layout" onSubmit={handleSubmit} noValidate>
        <div className="preset-config-main">
          <section className="preset-form-card" aria-labelledby="preset-basic-heading">
            <header className="preset-form-card__head">
              <h2 id="preset-basic-heading" className="preset-form-card__title">
                基本信息
              </h2>
              <p className="preset-form-card__desc">
                这些内容会显示在智能体卡片上，帮助你快速认出它的用途。
              </p>
            </header>
            <div className="form-stack">
              <div className="field">
                <label className="field__label" htmlFor="preset-name">
                  智能体名称
                  <span className="field__required" aria-hidden="true">
                    必填
                  </span>
                </label>
                <input
                  ref={nameRef}
                  id="preset-name"
                  className="ui-input"
                  value={name}
                  maxLength={NAME_MAX}
                  onChange={(event) => {
                    setName(event.target.value);
                    clearError('name');
                  }}
                  placeholder="例如：周报整理"
                  aria-required="true"
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={nameMetaId}
                  autoComplete="off"
                />
                <div className="preset-field-meta" id={nameMetaId}>
                  {errors.name ? (
                    <span className="field__error" role="alert">
                      {errors.name}
                    </span>
                  ) : (
                    <span className="hint">建议使用 2–8 个字，让人一眼看出它会做什么。</span>
                  )}
                  <span className="preset-char-count" aria-hidden="true">
                    {name.length}/{NAME_MAX}
                  </span>
                </div>
              </div>

              <div className="field">
                <label className="field__label" htmlFor="preset-description">
                  调用说明
                  <span className="field__required" aria-hidden="true">
                    必填
                  </span>
                </label>
                <textarea
                  ref={descriptionRef}
                  id="preset-description"
                  className="ui-textarea preset-textarea--short"
                  value={description}
                  maxLength={DESCRIPTION_MAX}
                  onChange={(event) => {
                    setDescription(event.target.value);
                    clearError('description');
                  }}
                  placeholder="例如：汇总本周任务进展、风险与待办，整理成可直接发送的周报草稿。"
                  aria-required="true"
                  aria-invalid={Boolean(errors.description)}
                  aria-describedby={descriptionMetaId}
                />
                <div className="preset-field-meta" id={descriptionMetaId}>
                  {errors.description ? (
                    <span className="field__error" role="alert">
                      {errors.description}
                    </span>
                  ) : (
                    <span className="hint">
                      展示在卡片上，说明什么时候该调用这个智能体；搜索也会匹配这里。
                    </span>
                  )}
                  <span className="preset-char-count" aria-hidden="true">
                    {description.length}/{DESCRIPTION_MAX}
                  </span>
                </div>
              </div>
            </div>
          </section>

          <section className="preset-form-card" aria-labelledby="preset-runtime-heading">
            <header className="preset-form-card__head">
              <h2 id="preset-runtime-heading" className="preset-form-card__title">
                运行方式
              </h2>
              <p className="preset-form-card__desc">
                选择由哪个外部智能体执行，以及默认使用哪个模型。
              </p>
            </header>
            <div className="form-stack">
              {agents.length === 0 ? (
                <div className="callout callout--amber" role="status">
                  <Info size={15} aria-hidden="true" className="callout__icon" />
                  <div className="callout__body">
                    <div className="callout__text">
                      当前没有可用的外部智能体。请先到「设置 → 外部智能体」启用或接入一个智能体，再回来新建预置智能体。
                    </div>
                  </div>
                </div>
              ) : null}
              <div className="form-row">
                <div className="field">
                  <label className="field__label" htmlFor="preset-external-agent">
                    外部智能体
                    <span className="field__required" aria-hidden="true">
                      必填
                    </span>
                  </label>
                  <select
                    ref={externalAgentRef}
                    id="preset-external-agent"
                    className="ui-select"
                    value={externalAgentId}
                    onChange={(event) => handleExternalAgentChange(event.target.value)}
                    disabled={agents.length === 0}
                    aria-required="true"
                    aria-invalid={Boolean(errors.externalAgentId) || savedAgentMissing}
                    aria-describedby={externalAgentMetaId}
                  >
                    <option value="" disabled>
                      请选择外部智能体
                    </option>
                    {savedAgentMissing ? (
                      <option value={externalAgentId}>
                        {editing?.externalAgentName ?? externalAgentId}（当前不可用）
                      </option>
                    ) : null}
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </select>
                  <div className="preset-field-meta" id={externalAgentMetaId}>
                    {errors.externalAgentId || savedAgentMissing ? (
                      <span className="field__error" role="alert">
                        {errors.externalAgentId ?? '所选外部智能体当前不可用，请重新选择'}
                      </span>
                    ) : (
                      <span className="hint">由它负责建立会话、声明技能与工具并执行工作指令。</span>
                    )}
                  </div>
                </div>

                <div className="field">
                  <label className="field__label" htmlFor="preset-model">
                    默认模型
                  </label>
                  <select
                    id="preset-model"
                    className="ui-select"
                    value={modelId ?? ''}
                    onChange={(event) => handleModelChange(event.target.value)}
                    disabled={!selectedAgent || modelsLoading}
                    aria-describedby="preset-model-hint"
                  >
                    <option value="">{defaultModelLabel}</option>
                    {modelId && (savedModelMissing || modelsLoading) ? (
                      <option value={modelId}>
                        {modelLabel ?? modelId}
                        {savedModelMissing ? '（当前保存值）' : ''}
                      </option>
                    ) : null}
                    {modelOptions.map((option) => (
                      <option key={option.modelId} value={option.modelId}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                  <div className="preset-field-meta" id="preset-model-hint">
                    {!selectedAgent ? (
                      <span className="hint">先选择外部智能体，再挑选它的模型。</span>
                    ) : modelState?.status === 'error' ? (
                      <span className="field__error preset-model-error">
                        <span>读取模型列表失败，保存后仍会跟随外部默认模型。</span>
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => void loadAgentModels(selectedAgent.id)}
                        >
                          <RotateCcw size={12} aria-hidden="true" />
                          重试
                        </button>
                      </span>
                    ) : modelsLoading ? (
                      <span className="hint">正在读取该外部智能体可用的模型…</span>
                    ) : modelOptions.length === 0 ? (
                      <span className="hint">该外部智能体没有返回可选模型，保存后会跟随它的默认模型。</span>
                    ) : (
                      <span className="hint">不选则使用外部智能体的当前默认模型。</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="preset-inherit-field">
                <div className="preset-inherit-field__top">
                  <span className="preset-inherit-field__title">
                    <Boxes size={15} aria-hidden="true" />
                    技能和工具
                  </span>
                  <Badge tone="outline">跟随外部智能体</Badge>
                </div>
                <p className="preset-inherit-field__desc">
                  不单独配置，调用时沿用所选外部智能体声明的技能与工具。
                </p>
              </div>
            </div>
          </section>

          <section className="preset-form-card" aria-labelledby="preset-instructions-heading">
            <header className="preset-form-card__head">
              <h2 id="preset-instructions-heading" className="preset-form-card__title">
                工作指令（提示词）
                <span className="preset-form-card__required" aria-hidden="true">
                  必填
                </span>
              </h2>
              <p className="preset-form-card__desc">
                这段指令会作为系统提示随每次调用发送。写清目标、步骤和输出格式，比堆叠形容词更有效。
              </p>
            </header>
            <div className="field">
              <textarea
                ref={instructionsRef}
                id="preset-instructions"
                className="ui-textarea preset-prompt-input"
                value={instructions}
                maxLength={INSTRUCTIONS_MAX}
                onChange={(event) => {
                  setInstructions(event.target.value);
                  clearError('instructions');
                }}
                placeholder={
                  '例如：你负责把本周的工作记录整理成周报。\n' +
                  '1. 先读取本周完成的任务、进行中的事项和未解决的风险，不编造未记录的内容。\n' +
                  '2. 按「本周完成」「进行中」「风险与需要的支持」「下周计划」四部分输出。\n' +
                  '3. 每条结论后标注来源任务，缺失的数据单独列出。'
                }
                aria-labelledby="preset-instructions-heading"
                aria-required="true"
                aria-invalid={Boolean(errors.instructions)}
                aria-describedby={instructionsMetaId}
              />
              <div className="preset-field-meta" id={instructionsMetaId}>
                {errors.instructions ? (
                  <span className="field__error" role="alert">
                    {errors.instructions}
                  </span>
                ) : (
                  <span className="hint">支持分点、角色设定与输出样例；具体场景写具体步骤。</span>
                )}
                <span className="preset-char-count" aria-hidden="true">
                  {instructions.length}/{INSTRUCTIONS_MAX}
                </span>
              </div>
            </div>
          </section>

          <section className="preset-form-card" aria-labelledby="preset-permission-heading">
            <header className="preset-form-card__head">
              <h2 id="preset-permission-heading" className="preset-form-card__title">
                执行权限
              </h2>
              <p className="preset-form-card__desc">
                限制智能体执行操作时可自动放行的范围；权限只约束经客户端代理的操作。
              </p>
            </header>
            <PermissionCards value={permissionMode} onChange={setPermissionMode} />
            {permissionMode === 'full_access' ? (
              <div className="callout callout--amber preset-permission-callout" role="status">
                <ShieldAlert size={15} aria-hidden="true" className="callout__icon" />
                <div className="callout__body">
                  <div className="callout__title">已选择「全部放行」</div>
                  <div className="callout__text">
                    写入与终端命令会自动执行，仅用于受信任项目。外部智能体子进程不是 OS 沙箱。
                  </div>
                </div>
              </div>
            ) : (
              <p className="hint preset-permission-note">
                ACP 权限仅约束经客户端代理的操作；外部智能体子进程不是 OS 沙箱。
              </p>
            )}
          </section>

          <div className="preset-config-actions">
            <Button type="button" variant="ghost" onClick={() => navigate(backTarget)}>
              取消
            </Button>
            <Button type="submit" variant="primary" data-testid="preset-save">
              {isEdit ? '保存更改' : '创建智能体'}
            </Button>
          </div>
        </div>

        <aside className="preset-config-aside" aria-label="实时预览与操作">
          <section className="preset-aside-card" aria-labelledby="preset-preview-heading">
            <div className="preset-aside-card__head">
              <h2 id="preset-preview-heading" className="preset-aside-card__title">
                实时预览
              </h2>
              <span className="preset-aside-card__eyebrow">卡片样式</span>
            </div>
            <PresetAgentCard
              preview
              preset={previewPreset}
              modelLabel={previewModelLabel}
              externalAgent={selectedAgent}
            />
            <p className="hint">保存后，卡片会按「使用中」或「已归档」出现在智能体列表里。</p>
          </section>

          <section className="preset-aside-card" aria-labelledby="preset-selected-heading">
            <div className="preset-aside-card__head">
              <h2 id="preset-selected-heading" className="preset-aside-card__title">
                所选外部智能体
              </h2>
            </div>
            {selectedAgent ? (
              <div className="preset-selected-agent">
                <div className="preset-selected-agent__head">
                  <ExternalAgentIcon agent={selectedAgent} />
                  <div className="preset-selected-agent__identity">
                    <strong className="preset-selected-agent__name">{selectedAgent.name}</strong>
                    <HealthBadge health={selectedAgent.health} />
                  </div>
                </div>
                <div className="preset-selected-agent__caps">
                  <span className="preset-selected-agent__caps-label">已声明技能与工具</span>
                  {selectedAgent.capabilities.length > 0 ? (
                    <div className="cap-row">
                      {selectedAgent.capabilities.map((key) => (
                        <span key={key} className="cap-badge">
                          {CAPABILITY_LABEL[key]}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="hint">尚未声明，首次连接握手后再确认。</span>
                  )}
                </div>
                <p className="hint">
                  预置智能体不单独配置技能与工具，调用时沿用这里的声明。
                </p>
              </div>
            ) : (
              <p className="hint">
                选择外部智能体后，这里会显示它的连接状态与已声明的技能、工具。
              </p>
            )}
          </section>

          {editing ? (
            <section
              className="preset-aside-card preset-aside-card--archive"
              aria-labelledby="preset-archive-heading"
            >
              <div className="preset-aside-card__head">
                <h2 id="preset-archive-heading" className="preset-aside-card__title">
                  {editing.archived ? '已归档' : '归档'}
                </h2>
                <Badge tone={editing.archived ? 'neutral' : 'outline'}>
                  {editing.archived ? '不在使用中列表显示' : '随时可以恢复'}
                </Badge>
              </div>
              <p className="hint">
                {editing.archived
                  ? '恢复后会重新出现在「使用中」，原有配置保持不变。'
                  : '归档后会收进「已归档」，不再出现在「使用中」；配置会完整保留。'}
                归档与恢复立即生效，当前页面未保存的修改不会被保留。
              </p>
              <Button
                variant={editing.archived ? 'secondary' : 'outline-danger'}
                size="sm"
                onClick={handleArchiveToggle}
                data-testid="preset-archive-toggle"
              >
                <Archive size={14} aria-hidden="true" />
                {editing.archived ? '恢复使用' : '归档智能体'}
              </Button>
            </section>
          ) : null}
        </aside>
      </form>
    </div>
  );
}

export function AgentConfigPage() {
  const { agentId } = useParams<{ agentId: string }>();
  const presets = usePresetAgents();
  const editing = agentId ? presets.find((preset) => preset.id === agentId) : undefined;

  if (agentId && !editing) {
    return <PresetNotFound />;
  }
  return <AgentConfigForm key={agentId ?? 'new'} editing={editing} />;
}
