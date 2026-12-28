import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AGENT_PERMISSION_MODE_LABELS,
  AGENT_PERMISSION_MODES,
  DEFAULT_AGENT_PERMISSION_MODE,
  type AgentPermissionMode,
  type ExternalAgentDefaultModel,
  type ExternalAgentDto,
  type ExternalAgentEffort,
  type ExternalAgentLoginState,
  type ExternalAgentModelOption,
  type ExternalAgentRuntimeSettings
} from '@cotask/core';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Bot,
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Copy,
  Download,
  ExternalLink,
  Info,
  LogIn,
  LogOut,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  TriangleAlert,
  X
} from 'lucide-react';
import { Badge, Button, EmptyState, Segmented, Switch, cn } from '@cotask/ui';
import { AgentLogo } from './AgentLogo';
import { ModalContent } from './ModalContent';

const STATUS_META: Record<
  ExternalAgentDto['status'],
  {
    label: string;
    dot: 'green' | 'amber' | 'red' | 'neutral' | 'blue';
  }
> = {
  not_installed: {
    label: '未安装',
    dot: 'neutral'
  },
  installed: {
    label: '登录状态未知',
    dot: 'amber'
  },
  needs_login: {
    label: '需要登录',
    dot: 'amber'
  },
  ready: {
    label: '已就绪',
    dot: 'green'
  },
  unsupported: {
    label: '启动器不受支持',
    dot: 'red'
  }
};

const PERMISSION_MODE_DESCRIPTIONS: Record<AgentPermissionMode, string> = {
  read_only: '文件读允许；写入、终端命令与工作区外路径一律拒绝。',
  ask: '读取允许；工作区内写入与终端命令每次确认，可「本会话始终允许」。',
  auto_edit: '工作区内写入自动放行；终端命令与工作区外路径仍需确认。',
  full_access: '写入与终端命令自动放行；工作区外路径仍需确认。仅用于受信任项目。'
};

const CHANNEL_LABEL: Record<ExternalAgentDto['installChannel'], string> = {
  native: '原生安装',
  npm: 'npm 全局',
  manual: '手动指定',
  unknown: '未知'
};

const EFFORT_OPTIONS: ReadonlyArray<{ value: ExternalAgentEffort; label: string }> = [
  { value: 'high', label: '高' },
  { value: 'max', label: '最高' },
  { value: 'low', label: '低' },
  { value: 'none', label: '无' }
];

const EFFORT_LABEL: Record<ExternalAgentEffort, string> = {
  high: '高',
  max: '最高',
  low: '低',
  none: '无'
};

interface ModelChoice {
  value: ExternalAgentDefaultModel | null;
  label: string;
  description: string | null;
}

const DEFAULT_MODEL_CHOICE: ModelChoice = {
  value: null,
  label: '默认',
  description: '不指定默认模型，沿用该智能体当前配置'
};

interface CatalogEntry {
  id: string;
  name: string;
  glyph: string;
  description: string;
  command: string | null;
  installHint?: string;
}

const CATALOG_ENTRIES: ReadonlyArray<CatalogEntry> = [
  {
    id: 'codex',
    name: 'Codex',
    glyph: 'Cx',
    description: '接入后聊天界面将以 codex app-server 运行它；没装也可以使用其他 Agent。',
    command: 'npm install -g @openai/codex'
  },
  {
    id: 'cursor',
    name: 'Cursor',
    glyph: 'Cu',
    description: '接入后聊天界面将以 Cursor CLI 的 ACP 模式运行它；仅安装 Cursor 编辑器还不能执行任务。',
    command: null,
    installHint: '按照 cursor.com/docs/cli/installation 安装最新 Cursor CLI'
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    glyph: 'OC',
    description: '接入后聊天界面将以 opencode acp 运行它；没装也可以使用其他 Agent。',
    command: 'npm install -g @opencode/cli'
  },
  {
    id: 'pi',
    name: 'Pi',
    glyph: 'Pi',
    description: '接入后聊天界面将以 pi --mode rpc 运行它；没装也可以使用其他 Agent。',
    command: 'npm install -g @earendil-works/pi-coding-agent'
  },
  {
    id: 'deepseek-harness',
    name: 'DeepSeek Harness',
    glyph: 'DS',
    description: '通过专用 profile 运行；检测与启动接入将在后续版本提供。',
    command: null
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    glyph: 'A',
    description: '通过 Antigravity ACP 服务运行 Antigravity；检测与安装接入将在后续版本提供。',
    command: null
  },
];

function logoutDialogCopy(agent: ExternalAgentDto | null): {
  description: string;
  hint: string;
} {
  if (!agent || agent.logoutMode === 'delete_credentials') {
    return {
      description:
        '将删除本机登录凭据文件并重新检测登录状态；CoTask 只删除文件，不读取凭据内容。',
      hint: '如果 CLI 通过环境变量提供凭据，退出后可能仍显示已登录；已在运行的会话可能需要重启后生效。'
    };
  }
  const description =
    agent.providerId === 'workbuddy'
      ? '将通过 WorkBuddy CLI 退出登录（必要时清除本机精确命名的登录凭据文件）并重新检测登录状态；CoTask 不读取凭据内容或账号信息。'
      : `将通过 ${agent.logoutCommand ?? `${agent.providerId} logout`} 退出登录并重新检测登录状态；CoTask 不读取凭据内容或账号信息。`;
  return {
    description,
    hint: '如果 CLI 通过环境变量提供凭据，退出后可能仍显示已登录；已在运行的会话可能需要重启后生效。'
  };
}

function formatExternalTime(value: string | null): string {
  if (!value) return '尚未检查';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function resolveModelValue(
  value: ExternalAgentDefaultModel | null,
  models: ReadonlyArray<ExternalAgentModelOption>
): ExternalAgentDefaultModel | null {
  if (value === null) return null;
  if (models.some((model) => model.value === value)) return value;
  const normalized = value.trim().toLowerCase();
  const byName = models.find((model) => model.name.trim().toLowerCase() === normalized);
  return byName ? byName.value : value;
}

function buildModelChoices(
  models: ReadonlyArray<ExternalAgentModelOption>,
  currentValue: ExternalAgentDefaultModel | null
): ModelChoice[] {
  const choices: ModelChoice[] = [
    DEFAULT_MODEL_CHOICE,
    ...models.map((model) => ({
      value: model.value,
      label: model.name,
      description: model.description
    }))
  ];
  if (currentValue !== null && !models.some((model) => model.value === currentValue)) {
    choices.push({
      value: currentValue,
      label: currentValue,
      description: '当前保存值；智能体返回的模型列表未包含该项'
    });
  }
  return choices;
}

function modelOptionId(value: ExternalAgentDefaultModel | null): string {
  if (value === null) return 'external-model-option-default';
  const encoded = encodeURIComponent(value).replace(
    /[^A-Za-z0-9_-]/g,
    (char) => `_${char.charCodeAt(0).toString(16)}_`
  );
  return `external-model-option-${encoded}`;
}

function SettingsDialog({
  agent,
  initialSettings,
  onClose,
  onSaved
}: {
  agent: ExternalAgentDto;
  initialSettings: ExternalAgentRuntimeSettings;
  onClose: () => void;
  onSaved: (settings: ExternalAgentRuntimeSettings) => void;
}) {
  const [defaultModel, setDefaultModel] = useState<ExternalAgentDefaultModel | null>(
    initialSettings.defaultModel
  );
  const [effort, setEffort] = useState<ExternalAgentEffort>(initialSettings.effort);
  const [timeoutDraft, setTimeoutDraft] = useState(
    initialSettings.startupTimeoutSeconds === null
      ? ''
      : String(initialSettings.startupTimeoutSeconds)
  );
  const [timeoutError, setTimeoutError] = useState<string | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [models, setModels] = useState<ExternalAgentModelOption[]>([]);
  const [modelsStatus, setModelsStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelsReloadToken, setModelsReloadToken] = useState(0);
  const [permissionMode, setPermissionMode] = useState<AgentPermissionMode>(
    DEFAULT_AGENT_PERMISSION_MODE
  );
  const [canCreateTasks, setCanCreateTasks] = useState(false);
  const [permissionLoad, setPermissionLoad] = useState<
    'loading' | 'ready' | 'missing' | 'error'
  >('loading');
  const agentRecordIdRef = useRef<string | null>(null);
  const modelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const agentsApi = window.api?.agents;
    const targetId = `external:${agent.providerId}`;
    if (!agentsApi) {
      agentRecordIdRef.current = null;
      setPermissionLoad('missing');
      return undefined;
    }
    let active = true;
    setPermissionLoad('loading');
    void agentsApi
      .list()
      .then((result) => {
        if (!active) return;
        const record = result.agents.find((item) => item.id === targetId);
        if (!record) {
          agentRecordIdRef.current = null;
          setPermissionLoad('missing');
          return;
        }
        agentRecordIdRef.current = record.id;
        setPermissionMode(record.permission.mode);
        setCanCreateTasks(record.permission.canCreateTasks);
        setPermissionLoad('ready');
      })
      .catch(() => {
        if (!active) return;
        agentRecordIdRef.current = null;
        setPermissionLoad('error');
      });
    return () => {
      active = false;
    };
  }, [agent.providerId]);

  useEffect(() => {
    const api = window.api?.externalAgents;
    if (!api) {
      setModels([]);
      setModelsStatus('error');
      setModelsError('外部智能体模型列表仅在桌面应用中可用');
      return;
    }
    let active = true;
    setModelsStatus('loading');
    setModelsError(null);
    void (async () => {
      try {
        const result = await api.listModels({ providerId: agent.providerId });
        if (!active) return;
        setModels(result.models);
        setModelsStatus('ready');
        setDefaultModel((current) => resolveModelValue(current, result.models));
      } catch (error) {
        if (!active) return;
        setModels([]);
        setModelsStatus('error');
        setModelsError(error instanceof Error ? error.message : '读取模型列表失败');
      }
    })();
    return () => {
      active = false;
    };
  }, [agent.providerId, modelsReloadToken]);

  useEffect(() => {
    if (!dropdownOpen) return;
    searchRef.current?.focus();
  }, [dropdownOpen]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const handleClick = (event: MouseEvent) => {
      if (
        modelRef.current &&
        event.target instanceof Node &&
        !modelRef.current.contains(event.target)
      ) {
        setDropdownOpen(false);
        setModelQuery('');
        setActiveIndex(-1);
      }
    };
    document.addEventListener('click', handleClick);
    return () => document.removeEventListener('click', handleClick);
  }, [dropdownOpen]);

  const modelChoices = useMemo(
    () => buildModelChoices(models, defaultModel),
    [models, defaultModel]
  );

  const filteredChoices = useMemo(() => {
    const query = modelQuery.trim().toLowerCase();
    if (!query) return modelChoices;
    return modelChoices.filter(
      (choice) =>
        choice.label.toLowerCase().includes(query) ||
        (choice.value ?? '').toLowerCase().includes(query) ||
        (choice.description ?? '').toLowerCase().includes(query)
    );
  }, [modelChoices, modelQuery]);

  const selectedChoice = modelChoices.find((choice) => choice.value === defaultModel);

  useEffect(() => {
    if (!dropdownOpen) return;
    if (filteredChoices.length === 0) {
      setActiveIndex(-1);
      return;
    }
    setActiveIndex((current) =>
      current < 0 || current >= filteredChoices.length ? 0 : current
    );
  }, [dropdownOpen, filteredChoices]);

  useEffect(() => {
    if (!dropdownOpen || activeIndex < 0) return;
    const option = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    option?.scrollIntoView?.({ block: 'nearest' });
  }, [dropdownOpen, activeIndex]);

  const closeDropdown = (restoreFocus: boolean) => {
    setDropdownOpen(false);
    setModelQuery('');
    setActiveIndex(-1);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const openDropdown = () => {
    setDropdownOpen(true);
    setModelQuery('');
    const selectedIndex = modelChoices.findIndex((choice) => choice.value === defaultModel);
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
  };

  const selectModel = (value: ExternalAgentDefaultModel | null) => {
    setDefaultModel(value);
    setDropdownOpen(false);
    setModelQuery('');
    setActiveIndex(-1);
    triggerRef.current?.focus();
  };

  const handleSave = async () => {
    const api = window.api?.externalAgents;
    if (!api || saving) return;
    const trimmed = timeoutDraft.trim();
    let startupTimeoutSeconds: number | null = null;
    if (trimmed !== '') {
      if (!/^\d+$/.test(trimmed)) {
        setTimeoutError('请输入 1–600 的整数秒，或留空使用默认值');
        return;
      }
      const parsed = Number(trimmed);
      if (parsed < 1 || parsed > 600) {
        setTimeoutError('请输入 1–600 的整数秒，或留空使用默认值');
        return;
      }
      startupTimeoutSeconds = parsed;
    }
    setTimeoutError(null);
    setSaveError(null);
    setSaving(true);
    try {
      const result = await api.setRuntimeSettings({
        providerId: agent.providerId,
        defaultModel,
        effort,
        startupTimeoutSeconds
      });
      if (!mountedRef.current) return;
      const recordId = agentRecordIdRef.current;
      const agentsApi = window.api?.agents;
      if (recordId && agentsApi) {
        try {
          await agentsApi.update({
            agentId: recordId,
            permissionMode,
            canCreateTasks
          });
        } catch (error) {
          if (!mountedRef.current) return;
          setSaveError(
            error instanceof Error
              ? `模型与启动超时已保存，但权限设置保存失败：${error.message}`
              : '模型与启动超时已保存，但权限设置保存失败'
          );
          setSaving(false);
          return;
        }
      }
      if (!mountedRef.current) return;
      setSaving(false);
      onSaved(result.settings);
    } catch (error) {
      if (!mountedRef.current) return;
      setSaveError(error instanceof Error ? error.message : '保存运行设置失败');
      setSaving(false);
    }
  };

  const permissionDisabled = permissionLoad !== 'ready';
  const permissionPendingHint =
    permissionLoad === 'loading'
      ? '正在读取该智能体的权限设置…'
      : permissionLoad === 'missing'
        ? '未找到该外部智能体的运行记录（可能未启用或未检测到 CLI）；权限设置暂不可修改，保存时仅更新模型与启动超时。'
        : permissionLoad === 'error'
          ? '读取权限设置失败；权限设置暂不可修改，保存时仅更新模型与启动超时。'
          : null;

  const activeDescendant =
    dropdownOpen && activeIndex >= 0 && filteredChoices[activeIndex]
      ? modelOptionId(filteredChoices[activeIndex].value)
      : undefined;

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="ui-overlay" />
        <ModalContent
          className="ui-modal settings-external-modal"
          data-testid="external-runtime-settings-dialog"
          onEscapeKeyDown={(event) => {
            if (dropdownOpen) event.preventDefault();
          }}
        >
          <div className="ui-modal__header">
            <div className="ui-modal__heading">
              <Dialog.Title className="ui-modal__title">{agent.name} 运行设置</Dialog.Title>
              <Dialog.Description className="ui-modal__desc">
                选择默认模型与思考强度，设置启动超时、权限模式与主动创建任务；仅在 CoTask 内生效。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                className="ui-modal__close"
                aria-label="关闭弹窗"
                disabled={saving}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          <div className="ui-modal__body settings-external-modal__body">
            <div className="ui-field">
              <span className="ui-field__label" id="external-model-field-label">
                默认模型
              </span>
              <div
                className="settings-external-model"
                ref={modelRef}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && dropdownOpen) {
                    event.preventDefault();
                    event.stopPropagation();
                    closeDropdown(true);
                  }
                }}
              >
                <button
                  ref={triggerRef}
                  type="button"
                  className="settings-external-model__trigger"
                  aria-haspopup="listbox"
                  aria-expanded={dropdownOpen}
                  aria-controls={dropdownOpen ? 'external-model-listbox' : undefined}
                  aria-labelledby="external-model-field-label external-model-value"
                  data-testid="external-model-trigger"
                  onClick={() => {
                    if (dropdownOpen) closeDropdown(true);
                    else openDropdown();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault();
                      if (!dropdownOpen) openDropdown();
                      else searchRef.current?.focus();
                    }
                  }}
                >
                  <span className="settings-external-model__value" id="external-model-value">
                    {selectedChoice?.label ?? defaultModel ?? '默认'} · {EFFORT_LABEL[effort]}
                  </span>
                  <ChevronDown
                    size={15}
                    aria-hidden="true"
                    className={cn(
                      'settings-external-model__chevron',
                      dropdownOpen && 'is-open'
                    )}
                  />
                </button>

                {dropdownOpen ? (
                  <div className="settings-external-model__panel" data-testid="external-model-panel">
                    <div className="settings-external-model__search">
                      <Search size={14} aria-hidden="true" />
                      <input
                        ref={searchRef}
                        type="search"
                        className="ui-input ui-input--search"
                        placeholder="搜索模型..."
                        aria-label="搜索模型"
                        role="combobox"
                        aria-expanded="true"
                        aria-controls="external-model-listbox"
                        aria-activedescendant={activeDescendant}
                        aria-autocomplete="list"
                        autoComplete="off"
                        spellCheck={false}
                        value={modelQuery}
                        onChange={(event) => {
                          setModelQuery(event.target.value);
                          setActiveIndex(0);
                        }}
                        onKeyDown={(event) => {
                          const count = filteredChoices.length;
                          if (event.key === 'ArrowDown') {
                            event.preventDefault();
                            if (count > 0) {
                              setActiveIndex((current) =>
                                current < 0 || current >= count - 1 ? 0 : current + 1
                              );
                            }
                            return;
                          }
                          if (event.key === 'ArrowUp') {
                            event.preventDefault();
                            if (count > 0) {
                              setActiveIndex((current) =>
                                current <= 0 || current >= count ? count - 1 : current - 1
                              );
                            }
                            return;
                          }
                          if (event.key === 'Home') {
                            event.preventDefault();
                            if (count > 0) setActiveIndex(0);
                            return;
                          }
                          if (event.key === 'End') {
                            event.preventDefault();
                            if (count > 0) setActiveIndex(count - 1);
                            return;
                          }
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            const choice = filteredChoices[activeIndex];
                            if (choice) selectModel(choice.value);
                          }
                        }}
                      />
                    </div>
                    {modelsStatus === 'loading' ? (
                      <div
                        className="settings-external-model__status"
                        role="status"
                        data-testid="external-model-loading"
                      >
                        <RefreshCw size={14} aria-hidden="true" className="is-spinning" />
                        正在读取模型列表…
                      </div>
                    ) : null}
                    {modelsStatus === 'error' ? (
                      <div
                        className="settings-external-model__status settings-external-model__status--error"
                        role="alert"
                        data-testid="external-model-error"
                      >
                        <span className="settings-external-model__status-text">
                          <CircleAlert size={14} aria-hidden="true" />
                          {modelsError ?? '读取模型列表失败'}
                        </span>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setModelsReloadToken((token) => token + 1)}
                          data-testid="external-model-retry"
                        >
                          重试
                        </Button>
                      </div>
                    ) : null}
                    {modelsStatus === 'ready' && models.length === 0 ? (
                      <div
                        className="settings-external-model__status"
                        role="status"
                        data-testid="external-model-empty"
                      >
                        智能体未声明可选模型，仅可使用默认设置
                      </div>
                    ) : null}
                    <ul
                      ref={listRef}
                      id="external-model-listbox"
                      className="settings-external-model__list"
                      role="listbox"
                      aria-label="默认模型"
                      aria-busy={modelsStatus === 'loading'}
                    >
                      {filteredChoices.map((choice, index) => {
                        const selected = choice.value === defaultModel;
                        return (
                          <li
                            key={choice.value ?? 'default'}
                            id={modelOptionId(choice.value)}
                            role="option"
                            aria-selected={selected}
                            data-index={index}
                            className={cn(
                              'settings-external-model__option',
                              activeIndex === index && 'is-active',
                              selected && 'is-selected'
                            )}
                            data-testid={modelOptionId(choice.value)}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseEnter={() => setActiveIndex(index)}
                            onClick={() => selectModel(choice.value)}
                          >
                            <span className="settings-external-model__option-text">
                              <span className="settings-external-model__option-label">
                                {choice.label}
                              </span>
                              {choice.description ? (
                                <span className="settings-external-model__option-desc">
                                  {choice.description}
                                </span>
                              ) : null}
                            </span>
                            {selected ? (
                              <Check size={14} aria-hidden="true" className="settings-external-model__check" />
                            ) : null}
                          </li>
                        );
                      })}
                      {filteredChoices.length === 0 ? (
                        <li className="settings-external-model__empty">没有匹配的模型</li>
                      ) : null}
                    </ul>
                    <div className="settings-external-model__effort">
                      <span className="settings-external-model__effort-label">思考强度</span>
                      <Segmented
                        ariaLabel="思考强度"
                        value={effort}
                        onChange={setEffort}
                        options={EFFORT_OPTIONS}
                        size="sm"
                      />
                    </div>
                  </div>
                ) : null}
              </div>
              <span className="ui-field__hint">
                仅在 CoTask 内对新对话、委派和任务生效，不修改该工具的本地配置；需智能体通过 ACP 声明对应选项。
              </span>
            </div>

            <div className="ui-field">
              <label className="ui-field__label" htmlFor="external-startup-timeout">
                启动超时
              </label>
              <div className="settings-external-timeout">
                <input
                  id="external-startup-timeout"
                  className="ui-input"
                  type="text"
                  inputMode="numeric"
                  placeholder="默认"
                  value={timeoutDraft}
                  aria-invalid={timeoutError !== null}
                  aria-describedby={
                    timeoutError
                      ? 'external-startup-timeout-hint external-startup-timeout-error'
                      : 'external-startup-timeout-hint'
                  }
                  onChange={(event) => {
                    setTimeoutDraft(event.target.value);
                    setTimeoutError(null);
                  }}
                />
                <span className="settings-external-timeout__unit">秒</span>
              </div>
              {timeoutError ? (
                <span
                  className="field__error"
                  id="external-startup-timeout-error"
                  role="alert"
                >
                  {timeoutError}
                </span>
              ) : null}
              <span className="ui-field__hint" id="external-startup-timeout-hint">
                留空用默认值，本机启动慢时调大。
              </span>
            </div>

            <div className="ui-field">
              <label className="ui-field__label" htmlFor="external-permission-mode">
                权限模式
              </label>
              <select
                id="external-permission-mode"
                className="ui-select"
                value={permissionMode}
                disabled={permissionDisabled || saving}
                aria-describedby={permissionLoad === 'ready' ? 'external-permission-hint' : undefined}
                data-testid="external-permission-mode"
                onChange={(event) =>
                  setPermissionMode(event.target.value as AgentPermissionMode)
                }
              >
                {AGENT_PERMISSION_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {AGENT_PERMISSION_MODE_LABELS[mode]}
                  </option>
                ))}
              </select>
              {permissionLoad === 'ready' ? (
                <span className="ui-field__hint" id="external-permission-hint">
                  {PERMISSION_MODE_DESCRIPTIONS[permissionMode]}{' '}
                  ACP 权限只约束经客户端代理的操作；Agent 子进程不是 OS 沙箱。
                </span>
              ) : null}
              {permissionMode === 'full_access' && permissionLoad === 'ready' ? (
                <span className="warn-inline">
                  <TriangleAlert size={13} aria-hidden="true" />
                  全部放行会跳过写入与终端确认，仅用于受信任项目。
                </span>
              ) : null}
            </div>

            <div className="ui-field">
              <div className="settings-external-switch-row">
                <div className="settings-external-switch-row__text">
                  <span className="ui-field__label">允许主动创建任务</span>
                  <Badge tone={canCreateTasks ? 'amber' : 'neutral'}>
                    {canCreateTasks ? '已开启 · 仅本设备' : '默认关闭'}
                  </Badge>
                </div>
                <Switch
                  checked={canCreateTasks}
                  disabled={permissionDisabled || saving}
                  label={`允许主动创建任务：${agent.name}`}
                  tone={canCreateTasks ? 'warning' : 'default'}
                  onChange={setCanCreateTasks}
                />
              </div>
              <span className="ui-field__hint">
                开启后仅自动放行 task_create / todo_add；每次调用写入审计记录，单
                Agent 每日上限 50 条。未开启时请求会转为待确认草稿。
              </span>
              {canCreateTasks && permissionLoad === 'ready' ? (
                <div className="warn-inline warn-inline--block">
                  <ShieldAlert size={13} aria-hidden="true" />
                  已开启：主动创建的任务带「智能体主动创建」来源标记，可撤销，并受每日上限约束。
                </div>
              ) : null}
            </div>

            {permissionPendingHint ? (
              <div
                className="settings-note settings-external-permission-note"
                role="status"
                data-testid="external-permission-note"
              >
                <Info size={15} aria-hidden="true" />
                <div>{permissionPendingHint}</div>
              </div>
            ) : null}

            {saveError ? (
              <div className="banner banner--error" role="alert">
                <CircleAlert size={17} aria-hidden="true" className="banner__icon" />
                <div className="banner__body">
                  <div className="banner__title">保存运行设置失败</div>
                  <div className="banner__text">{saveError}</div>
                </div>
              </div>
            ) : null}
          </div>

          <div className="ui-modal__footer">
            <Button variant="secondary" onClick={onClose} disabled={saving}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => void handleSave()}
              disabled={saving}
              data-testid="external-runtime-save"
            >
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </ModalContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ExternalAgentsSettings() {
  const [agents, setAgents] = useState<ExternalAgentDto[]>([]);
  const [pathDrafts, setPathDrafts] = useState<Record<string, string>>({});
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [detailsOpenMap, setDetailsOpenMap] = useState<Record<string, boolean>>({});
  const [installOpenMap, setInstallOpenMap] = useState<Record<string, boolean>>({});
  const [catalogOpen, setCatalogOpen] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [settingsTarget, setSettingsTarget] = useState<{
    agent: ExternalAgentDto;
    settings: ExternalAgentRuntimeSettings;
  } | null>(null);
  const [loginStates, setLoginStates] = useState<Record<string, ExternalAgentLoginState>>({});
  const [logoutTarget, setLogoutTarget] = useState<ExternalAgentDto | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const api = window.api?.externalAgents;
  const mountedRef = useRef(true);
  const openingSettingsRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!api) {
      setError('外部智能体检测仅在桌面应用中可用');
      return;
    }
    void (async () => {
      try {
        setBusy('load');
        const loaded = await api.list();
        if (!active) return;
        setAgents(loaded.agents);
        setPathDrafts(
          Object.fromEntries(
            loaded.agents.map((agent) => [agent.providerId, agent.configuredPath ?? ''])
          )
        );
        if (loaded.agents.length > 0) {
          setBusy('detect:all');
          const results = await Promise.all(
            loaded.agents.map((agent) => api.detect({ providerId: agent.providerId }))
          );
          if (!active) return;
          const detectedAgents = results.map((result) => result.agent);
          setAgents(detectedAgents);
          const loginResults = await Promise.all(
            detectedAgents.map((agent) =>
              api
                .getLoginState({ providerId: agent.providerId })
                .then((result) => result.login)
                .catch(() => null)
            )
          );
          if (!active) return;
          setLoginStates(
            Object.fromEntries(
              loginResults
                .filter((login): login is ExternalAgentLoginState => login !== null)
                .map((login) => [login.providerId, login])
            )
          );
        }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : '检测外部智能体失败');
      } finally {
        if (active) setBusy(null);
      }
    })();
    return () => {
      active = false;
    };
  }, [api]);

  useEffect(() => {
    if (!api) return;
    return api.onLoginEvent((event) => {
      setLoginStates((prev) => ({ ...prev, [event.providerId]: event }));
      if (event.state === 'succeeded' || event.state === 'failed' || event.state === 'cancelled') {
        void api
          .list()
          .then((result) => {
            if (mountedRef.current) setAgents(result.agents);
          })
          .catch(() => undefined);
      }
    });
  }, [api]);

  const replaceAgent = (agent: ExternalAgentDto) => {
    setAgents((prev) =>
      prev.map((item) => (item.providerId === agent.providerId ? agent : item))
    );
  };

  const runAction = async (
    providerId: string,
    label: string,
    action: () => Promise<{ agent: ExternalAgentDto }>
  ) => {
    if (busy) return;
    const key = `${providerId}:${label}`;
    setBusy(key);
    setError(null);
    try {
      const result = await action();
      replaceAgent(result.agent);
      if (label === 'path' || label === 'reset') {
        setPathDrafts((prev) => ({
          ...prev,
          [providerId]: result.agent.configuredPath ?? ''
        }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(null);
    }
  };

  const redetectAll = async () => {
    if (!api || busy) return;
    if (agents.length === 0) return;
    setBusy('detect:all');
    setError(null);
    try {
      const results = await Promise.all(
        agents.map((agent) => api.detect({ providerId: agent.providerId }))
      );
      setAgents(results.map((result) => result.agent));
    } catch (err) {
      setError(err instanceof Error ? err.message : '重新检测外部智能体失败');
    } finally {
      setBusy(null);
    }
  };

  const openRuntimeSettings = async (agent: ExternalAgentDto) => {
    if (!api || openingSettingsRef.current !== null) return;
    openingSettingsRef.current = agent.providerId;
    setError(null);
    try {
      const result = await api.getRuntimeSettings({ providerId: agent.providerId });
      if (!mountedRef.current) return;
      setSettingsTarget({ agent, settings: result.settings });
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : '读取运行设置失败');
      }
    } finally {
      openingSettingsRef.current = null;
    }
  };

  const startLogin = async (providerId: ExternalAgentDto['providerId']) => {
    if (!api || busy) return;
    setBusy(`${providerId}:login`);
    setError(null);
    try {
      const result = await api.startLogin({ providerId });
      if (!mountedRef.current) return;
      setLoginStates((prev) => ({ ...prev, [providerId]: result.login }));
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : '登录失败');
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const cancelLogin = async (providerId: ExternalAgentDto['providerId']) => {
    if (!api) return;
    setError(null);
    try {
      const result = await api.cancelLogin({ providerId });
      if (!mountedRef.current) return;
      setLoginStates((prev) => ({ ...prev, [providerId]: result.login }));
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : '取消登录失败');
      }
    }
  };

  const openLoginUrl = async (providerId: ExternalAgentDto['providerId']) => {
    if (!api) return;
    setError(null);
    try {
      await api.openLoginUrl({ providerId });
    } catch (err) {
      setError(err instanceof Error ? err.message : '打开登录页面失败');
    }
  };

  const confirmLogout = async () => {
    if (!api || !logoutTarget || loggingOut) return;
    const providerId = logoutTarget.providerId;
    setLoggingOut(true);
    setError(null);
    try {
      const result = await api.logout({ providerId });
      if (!mountedRef.current) return;
      replaceAgent(result.agent);
      setLoginStates((prev) => ({
        ...prev,
        [providerId]: { providerId, state: 'idle', loginUrl: null, message: null }
      }));
      setLogoutTarget(null);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : '退出登录失败');
      }
    } finally {
      if (mountedRef.current) setLoggingOut(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((current) => (current === key ? null : current)), 1500);
    } catch {
      setError('复制失败，请手动选择命令文本');
    }
  };

  if (!api) {
    return (
      <div className="settings-view" data-testid="settings-panel-external">
        <header className="settings-view__head">
          <div className="settings-view__titles">
            <h2 className="settings-view__title">外部智能体</h2>
          </div>
        </header>
        <section className="settings-card">
          <EmptyState
            icon={<Bot size={20} aria-hidden="true" />}
            title="仅在桌面应用中可用"
            description="外部智能体检测需要访问本机 CLI 与系统进程。"
          />
        </section>
      </div>
    );
  }

  const installedCount = agents.filter((agent) => agent.status !== 'not_installed').length;
  const detecting = busy === 'detect:all';

  return (
    <div className="settings-view" data-testid="settings-panel-external">
      <header className="settings-view__head">
        <div className="settings-view__titles">
          <h2 className="settings-view__title">外部智能体</h2>
        </div>
      </header>

      {error ? (
        <div className="banner banner--error" role="alert" data-testid="external-agents-error">
          <CircleAlert size={18} aria-hidden="true" className="banner__icon" />
          <div className="banner__body">
            <div className="banner__title">外部智能体操作失败</div>
            <div className="banner__text">{error}</div>
          </div>
        </div>
      ) : null}

      <section
        className="settings-card settings-external-installed-card"
        aria-labelledby="settings-external-installed-heading"
        data-testid="external-agents-panel"
      >
        <div className="settings-external-card__head">
          <div className="settings-external-card__title-group">
            <h3 id="settings-external-installed-heading">这台电脑上的外部智能体</h3>
            <p className="settings-external-hint">
              <Info size={13} aria-hidden="true" />
              仅检测与提示更新，不会自动安装或升级 CLI；检测与退出登录均不读取凭据内容，退出登录按提供方清除本机凭据或调用 CLI 退出后重新检测。
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="settings-external-redetect"
            disabled={busy !== null || agents.length === 0}
            onClick={() => void redetectAll()}
            data-testid="external-agents-redetect"
          >
            <RefreshCw size={14} aria-hidden="true" className={cn(detecting && 'is-spinning')} />
            {detecting ? '检测中…' : '重新检测'}
          </Button>
        </div>

        <div className="settings-external-installed">
          <div className="settings-external-subhead">
            <span className="settings-external-subhead__label">已安装</span>
            <span className="settings-external-count" data-testid="external-installed-count">
              {installedCount}
            </span>
          </div>

          {busy === 'load' && agents.length === 0 ? (
            <div className="settings-external-loading" role="status" aria-busy="true">
              正在检测本机外部智能体…
            </div>
          ) : agents.length === 0 ? (
            <div className="settings-external-loading">未发现可检测的外部智能体</div>
          ) : (
            <div className="settings-external-list">
              {agents.map((agent) => {
                const meta = STATUS_META[agent.status];
                const notInstalled =
                  agent.status === 'not_installed' || agent.status === 'unsupported';
                const expanded = expandedOverrides[agent.providerId] ?? agent.status !== 'ready';
                const bodyId = `external-agent-body-${agent.providerId}`;
                const detailsOpen = detailsOpenMap[agent.providerId] ?? notInstalled;
                const installOpen = installOpenMap[agent.providerId] ?? notInstalled;
                const loginState = loginStates[agent.providerId];
                const loginActive =
                  loginState?.state === 'starting' || loginState?.state === 'waiting';
                const updateLabel =
                  agent.updateStatus === 'update_available'
                    ? `发现新版本 ${agent.latestVersion ?? ''}`
                    : agent.updateStatus === 'up_to_date'
                      ? '已是最新版本'
                      : agent.updateStatus === 'check_failed'
                        ? agent.updateMessage ?? '检查更新失败'
                        : '尚未检查更新';
                const verifyLabel =
                  agent.acpReady === true
                    ? `ACP 握手成功 · ${formatExternalTime(agent.lastVerifiedAt)}`
                    : agent.acpReady === false
                      ? `ACP 握手失败 · ${formatExternalTime(agent.lastVerifiedAt)}`
                      : '尚未验证 ACP';
                const instructions = [
                  {
                    key: 'windows',
                    label: 'Windows（PowerShell）',
                    command: agent.installInstructions.windowsCommand
                  },
                  {
                    key: 'unix',
                    label: 'macOS / Linux',
                    command: agent.installInstructions.macosLinuxCommand
                  },
                  {
                    key: 'npm',
                    label: 'npm 通用方式',
                    command: agent.installInstructions.npmCommand
                  }
                ];

                return (
                  <article
                    key={agent.providerId}
                    className={cn(
                      'settings-external-row',
                      expanded && 'is-expanded'
                    )}
                    aria-label={`外部智能体 ${agent.name}`}
                    data-testid={`external-agent-card-${agent.providerId}`}
                  >
                    <div className="settings-external-row__head">
                      <div className="settings-external-row__identity">
                        <AgentLogo
                          providerId={agent.providerId}
                          name={agent.name}
                          size="md"
                          testId={`external-agent-logo-${agent.providerId}`}
                          fallback={
                            <span className="settings-external-logo" aria-hidden="true">
                              <Bot size={18} />
                            </span>
                          }
                        />
                        <div className="settings-external-row__titles">
                          <div className="settings-external-row__name-line">
                            <span className="settings-external-row__name">{agent.name}</span>
                            {agent.version ? (
                              <span className="settings-external-row__version">
                                {agent.version}
                              </span>
                            ) : null}
                          </div>
                          <span
                            className="settings-external-status"
                            data-testid={`external-status-${agent.providerId}`}
                          >
                            <span
                              className={`dot dot--${meta.dot}`}
                              aria-hidden="true"
                            />
                            {meta.label}
                          </span>
                        </div>
                      </div>
                      <div className="settings-external-row__controls">
                        <button
                          type="button"
                          className="icon-btn settings-external-icon-btn"
                          aria-label={`${agent.name} 运行设置`}
                          title="运行设置"
                          data-testid={`external-agent-settings-${agent.providerId}`}
                          onClick={() => void openRuntimeSettings(agent)}
                        >
                          <Settings size={16} aria-hidden="true" />
                        </button>
                        <Switch
                          checked={agent.enabled}
                          disabled={busy !== null}
                          label={`启用 ${agent.name}`}
                          onChange={(checked) => {
                            if (busy !== null) return;
                            void runAction(agent.providerId, 'enabled', () =>
                              api.setEnabled({
                                providerId: agent.providerId,
                                enabled: checked
                              })
                            );
                          }}
                        />
                        <button
                          type="button"
                          className="icon-btn settings-external-icon-btn"
                          aria-label={
                            expanded ? `收起 ${agent.name}` : `展开 ${agent.name}`
                          }
                          aria-expanded={expanded}
                          aria-controls={bodyId}
                          data-testid={`external-agent-toggle-${agent.providerId}`}
                          onClick={() =>
                            setExpandedOverrides((prev) => ({
                              ...prev,
                              [agent.providerId]: !expanded
                            }))
                          }
                        >
                          <ChevronDown
                            size={16}
                            aria-hidden="true"
                            className={cn(
                              'settings-external-chevron',
                              expanded && 'is-open'
                            )}
                          />
                        </button>
                      </div>
                    </div>

                    {expanded ? (
                      <div className="settings-external-row__body" id={bodyId}>
                        {!notInstalled ? (
                          <div
                            className="settings-external-auth"
                            data-testid={`external-agent-auth-${agent.providerId}`}
                          >
                            <div className="settings-external-auth__status">
                              <span
                                className={cn(
                                  'dot',
                                  agent.loggedIn === true
                                    ? 'dot--green'
                                    : agent.loggedIn === false
                                      ? 'dot--amber'
                                      : 'dot--neutral'
                                )}
                                aria-hidden="true"
                              />
                              <span>
                                {agent.loggedIn === true
                                  ? '登录状态：已登录（不展示账号信息）'
                                  : agent.loggedIn === false
                                    ? '登录状态：未登录'
                                    : '登录状态：未知'}
                              </span>
                            </div>
                            <div className="settings-external-auth__actions">
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={busy !== null}
                                onClick={() =>
                                  void runAction(agent.providerId, 'check-login', () =>
                                    api.checkLogin({ providerId: agent.providerId })
                                  )
                                }
                                data-testid={`external-agent-check-login-${agent.providerId}`}
                              >
                                <RefreshCw
                                  size={14}
                                  aria-hidden="true"
                                  className={cn(
                                    busy === `${agent.providerId}:check-login` && 'is-spinning'
                                  )}
                                />
                                {busy === `${agent.providerId}:check-login`
                                  ? '检测中…'
                                  : '检测登录状态'}
                              </Button>
                              {agent.loggedIn === true ? (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  disabled={busy !== null}
                                  onClick={() => setLogoutTarget(agent)}
                                  data-testid={`external-agent-logout-${agent.providerId}`}
                                >
                                  <LogOut size={14} aria-hidden="true" />
                                  退出登录
                                </Button>
                              ) : agent.loginMode === 'terminal' ? (
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  disabled
                                  title={`请在终端运行 ${agent.loginCommand ?? ''}`.trim()}
                                  data-testid={`external-agent-login-${agent.providerId}`}
                                >
                                  <LogIn size={14} aria-hidden="true" />
                                  终端登录
                                </Button>
                              ) : (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  disabled={busy !== null || loginActive}
                                  onClick={() => void startLogin(agent.providerId)}
                                  data-testid={`external-agent-login-${agent.providerId}`}
                                >
                                  <LogIn size={14} aria-hidden="true" />
                                  {loginActive ? '等待登录…' : '登录'}
                                </Button>
                              )}
                            </div>
                          </div>
                        ) : null}

                        {!notInstalled &&
                        agent.loggedIn !== true &&
                        agent.loginMode === 'terminal' ? (
                          <p
                            className="hint"
                            data-testid={`external-agent-terminal-login-${agent.providerId}`}
                          >
                            请在终端运行{' '}
                            <code className="ui-mono">
                              {agent.loginCommand ?? `${agent.providerId} login`}
                            </code>{' '}
                            完成登录，完成后点击「检测登录状态」。
                          </p>
                        ) : null}

                        {loginState && loginState.state !== 'idle' ? (
                          <div
                            className={cn(
                              'settings-external-login',
                              loginState.state === 'failed' && 'settings-external-login--error',
                              loginState.state === 'succeeded' &&
                                'settings-external-login--success'
                            )}
                            role="status"
                            data-testid={`external-agent-login-panel-${agent.providerId}`}
                          >
                            <div className="settings-external-login__head">
                              {loginState.state === 'succeeded' ? (
                                <CircleCheck size={15} aria-hidden="true" />
                              ) : loginState.state === 'failed' ? (
                                <CircleAlert size={15} aria-hidden="true" />
                              ) : (
                                <LogIn size={15} aria-hidden="true" />
                              )}
                              <span>{loginState.message ?? '登录状态已更新'}</span>
                            </div>
                            {loginState.loginUrl ? (
                              <>
                                <div className="settings-external-login__url">
                                  <code
                                    className="ui-mono"
                                    data-testid={`external-agent-login-url-${agent.providerId}`}
                                  >
                                    {loginState.loginUrl}
                                  </code>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() =>
                                      void copyText(
                                        `${agent.providerId}-login-url`,
                                        loginState.loginUrl ?? ''
                                      )
                                    }
                                  >
                                    {copied === `${agent.providerId}-login-url` ? (
                                      <CircleCheck size={14} aria-hidden="true" />
                                    ) : (
                                      <Copy size={14} aria-hidden="true" />
                                    )}
                                    {copied === `${agent.providerId}-login-url`
                                      ? '已复制'
                                      : '复制链接'}
                                  </Button>
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    onClick={() => void openLoginUrl(agent.providerId)}
                                    data-testid={`external-agent-open-login-${agent.providerId}`}
                                  >
                                    <ExternalLink size={14} aria-hidden="true" />
                                    打开登录页面
                                  </Button>
                                </div>
                                <p className="hint">
                                  请在浏览器中完成登录；CoTask
                                  仅显示登录链接，不会读取或展示账号信息。
                                </p>
                              </>
                            ) : null}
                            {loginActive ? (
                              <div className="settings-external-login__actions">
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => void cancelLogin(agent.providerId)}
                                  data-testid={`external-agent-cancel-login-${agent.providerId}`}
                                >
                                  取消登录
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        ) : null}

                        {agent.lastError ? (
                          <div
                            className="warn-inline warn-inline--block settings-external-error"
                            role="status"
                            data-testid={`external-agent-error-${agent.providerId}`}
                          >
                            <CircleAlert size={14} aria-hidden="true" />
                            <span>{agent.lastError}</span>
                          </div>
                        ) : null}

                        <details
                          className="settings-external-details"
                          open={detailsOpen}
                          data-testid={`external-agent-details-${agent.providerId}`}
                        >
                          <summary
                            onClick={(event) => {
                              event.preventDefault();
                              setDetailsOpenMap((prev) => ({
                                ...prev,
                                [agent.providerId]: !detailsOpen
                              }));
                            }}
                          >
                            <span className="settings-external-details__chevron" aria-hidden="true">
                              ▸
                            </span>
                            详情
                          </summary>
                          <div className="settings-external-details__body">
                            <div className="settings-external-actions">
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={busy !== null || notInstalled}
                                onClick={() =>
                                  void runAction(agent.providerId, 'update', () =>
                                    api.checkUpdates({ providerId: agent.providerId })
                                  )
                                }
                              >
                                <Download size={14} aria-hidden="true" />
                                {busy === `${agent.providerId}:update`
                                  ? '检查中…'
                                  : '检查更新'}
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                disabled={busy !== null || notInstalled}
                                onClick={() =>
                                  void runAction(agent.providerId, 'verify', () =>
                                    api.verify({ providerId: agent.providerId })
                                  )
                                }
                              >
                                <ShieldAlert size={14} aria-hidden="true" />
                                {busy === `${agent.providerId}:verify`
                                  ? '握手验证中…'
                                  : '验证 ACP'}
                              </Button>
                              <Badge tone="outline">
                                {CHANNEL_LABEL[agent.installChannel]}
                              </Badge>
                            </div>

                            <div className="settings-external-kv">
                              <span className="settings-external-kv__item">
                                <span
                                  className={`dot dot--${meta.dot}`}
                                  aria-hidden="true"
                                />
                                {agent.loggedIn === true
                                  ? '登录状态：已登录（不展示账号信息）'
                                  : agent.loggedIn === false
                                    ? agent.loginCommand
                                      ? `登录状态：未登录，请在终端运行 ${agent.loginCommand}`
                                      : '登录状态：未登录，请点击上方「登录」'
                                    : '登录状态：未知'}
                              </span>
                              {agent.loggedIn === false ? (
                                <span className="settings-external-kv__item">
                                  <LogIn size={13} aria-hidden="true" />
                                  {agent.loginCommand
                                    ? `在终端执行 ${agent.loginCommand}`
                                    : '点击「登录」启动浏览器登录'}
                                </span>
                              ) : null}
                              <span className="settings-external-kv__item">
                                更新状态：{updateLabel}
                              </span>
                              <span className="settings-external-kv__item">
                                上次检查：{formatExternalTime(agent.updateCheckedAt)}
                              </span>
                              <span className="settings-external-kv__item">{verifyLabel}</span>
                            </div>

                            <div className="field">
                              <span className="field__label">检测结果</span>
                              <div className="ui-mono hint">
                                {agent.executablePath
                                  ? `CLI 路径：${agent.executablePath}`
                                  : 'CLI 路径：未检测到 CLI'}
                              </div>
                              <div className="ui-mono hint">
                                {agent.launchCommand
                                  ? `启动命令：${[
                                      agent.launchCommand,
                                      ...agent.launchArgs,
                                      '--acp'
                                    ]
                                      .filter((part) => part.trim().length > 0)
                                      .join(' ')}（成员会话启动时固定追加 --acp）`
                                  : '启动命令：—'}
                              </div>
                            </div>

                            <div className="field">
                              <span className="field__label">
                                手动指定 CLI 路径（优先于自动检测）
                              </span>
                              <div className="settings-external-path">
                                <input
                                  className="ui-input ui-mono"
                                  value={pathDrafts[agent.providerId] ?? ''}
                                  placeholder="留空使用自动检测（原生程序、受校验的 npm 脚本或包内 JS 入口）"
                                  onChange={(event) =>
                                    setPathDrafts((prev) => ({
                                      ...prev,
                                      [agent.providerId]: event.target.value
                                    }))
                                  }
                                  aria-label={`${agent.name} 手动 CLI 路径`}
                                />
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  disabled={
                                    busy !== null ||
                                    (pathDrafts[agent.providerId] ?? '').trim() === ''
                                  }
                                  onClick={() =>
                                    void runAction(agent.providerId, 'path', () =>
                                      api.setExecutablePath({
                                        providerId: agent.providerId,
                                        executablePath: (
                                          pathDrafts[agent.providerId] ?? ''
                                        ).trim()
                                      })
                                    )
                                  }
                                >
                                  保存路径
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy !== null || !agent.configuredPath}
                                  onClick={() =>
                                    void runAction(agent.providerId, 'reset', () =>
                                      api.resetExecutablePath({
                                        providerId: agent.providerId
                                      })
                                    )
                                  }
                                >
                                  恢复自动检测
                                </Button>
                              </div>
                              <span className="hint">
                                {'不通过 shell 执行；npm 启动脚本会校验真实路径与 package.json 包名；检测与退出登录均不读取或展示凭据与账号内容。'}
                              </span>
                            </div>

                            {agent.updateMessage &&
                            agent.updateStatus === 'update_available' ? (
                              <div className="banner banner--info" role="status">
                                <Download
                                  size={17}
                                  aria-hidden="true"
                                  className="banner__icon"
                                />
                                <div className="banner__body">
                                  <div className="banner__title">{agent.updateMessage}</div>
                                  <div className="banner__text">
                                    手动升级命令：
                                    <span className="ui-mono">{agent.updateCommand}</span>
                                    （CoTask 不会自动执行）
                                  </div>
                                </div>
                              </div>
                            ) : null}

                            <details
                              className="settings-external-install"
                              open={installOpen}
                              data-testid={`external-agent-install-${agent.providerId}`}
                            >
                              <summary
                                onClick={(event) => {
                                  event.preventDefault();
                                  setInstallOpenMap((prev) => ({
                                    ...prev,
                                    [agent.providerId]: !installOpen
                                  }));
                                }}
                              >
                                安装说明与文档
                              </summary>
                              <div className="settings-external-install__body">
                                {notInstalled ? (
                                  <p className="hint">
                                    未检测到 {agent.name} CLI。可手动安装后点击「重新检测」，CoTask
                                    不会自动安装或升级。
                                  </p>
                                ) : null}
                                {instructions.map((item) => (
                                  <div key={item.key} className="field">
                                    <span className="field__label">{item.label}</span>
                                    <div className="settings-external-command">
                                      <code className="ui-mono">{item.command}</code>
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        aria-label={`复制 ${item.label} 安装命令`}
                                        onClick={() =>
                                          void copyText(
                                            `${agent.providerId}-${item.key}`,
                                            item.command
                                          )
                                        }
                                      >
                                        {copied === `${agent.providerId}-${item.key}` ? (
                                          <CircleCheck size={14} aria-hidden="true" />
                                        ) : (
                                          <Copy size={14} aria-hidden="true" />
                                        )}
                                        {copied === `${agent.providerId}-${item.key}`
                                          ? '已复制'
                                          : '复制'}
                                      </Button>
                                    </div>
                                  </div>
                                ))}
                                <div className="settings-external-links">
                                  <a
                                    href={agent.installInstructions.docsUrl}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                    className="link-btn"
                                  >
                                    安装文档 <ExternalLink size={13} aria-hidden="true" />
                                  </a>
                                  <a
                                    href={agent.installInstructions.acpDocsUrl}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                    className="link-btn"
                                  >
                                    ACP 文档 <ExternalLink size={13} aria-hidden="true" />
                                  </a>
                                  <span className="hint">
                                    手动升级：
                                    <span className="ui-mono">{agent.updateCommand}</span>
                                  </span>
                                </div>
                              </div>
                            </details>
                          </div>
                        </details>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <details
        className="settings-external-catalog"
        open={catalogOpen}
        data-testid="external-catalog"
      >
        <summary
          className="settings-external-catalog__summary"
          onClick={(event) => {
            event.preventDefault();
            setCatalogOpen((open) => !open);
          }}
        >
          <ChevronDown
            size={15}
            aria-hidden="true"
            className="settings-external-catalog__chevron"
          />
          <span>可安装</span>
          <span className="settings-external-count" data-testid="external-catalog-count">
            {CATALOG_ENTRIES.length}
          </span>
        </summary>
        <p className="settings-external-catalog__note">
          目录为静态展示，检测与安装接入将在后续版本提供；当前 {agents.map((a) => a.name).join('、') || 'Qoder CN'}{' '}
          支持检测与运行。
        </p>
        <span className="settings-external-sr-only" role="status" aria-live="polite">
          {copied?.startsWith('catalog-') ? '已复制安装命令' : ''}
        </span>
        <div className="settings-external-catalog__grid">
          {CATALOG_ENTRIES.map((entry) => (
            <article
              key={entry.id}
              className="settings-external-catalog__card"
              aria-label={entry.name}
              data-testid={`external-catalog-card-${entry.id}`}
            >
              <div className="settings-external-catalog__head">
                <span className="settings-external-catalog__logo" aria-hidden="true">
                  {entry.glyph}
                </span>
                <span className="settings-external-catalog__name">{entry.name}</span>
                <Badge tone="outline">待接入</Badge>
              </div>
              <p className="settings-external-catalog__desc">{entry.description}</p>
              {entry.command ? (
                <div className="settings-external-catalog__command">
                  <span className="settings-external-catalog__install-label">
                    安装：
                  </span>
                  <code className="ui-mono">{entry.command}</code>
                  <button
                    type="button"
                    className="icon-btn settings-external-copy-btn"
                    aria-label={`复制 ${entry.name} 安装命令`}
                    title={copied === `catalog-${entry.id}` ? '已复制' : '复制'}
                    onClick={() => void copyText(`catalog-${entry.id}`, entry.command ?? '')}
                  >
                    {copied === `catalog-${entry.id}` ? (
                      <CircleCheck size={14} aria-hidden="true" />
                    ) : (
                      <Copy size={14} aria-hidden="true" />
                    )}
                  </button>
                </div>
              ) : entry.installHint ? (
                <div className="settings-external-catalog__pending">
                  <span className="settings-external-catalog__install-label">安装：</span>
                  {entry.installHint}
                </div>
              ) : (
                <div className="settings-external-catalog__pending">
                  接入状态：待后续版本支持检测与启动
                </div>
              )}
            </article>
          ))}
        </div>
      </details>

      <Dialog.Root
        open={logoutTarget !== null}
        onOpenChange={(open) => {
          if (!open && !loggingOut) setLogoutTarget(null);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="ui-overlay" />
          <ModalContent className="ui-modal" data-testid="external-logout-dialog">
            <div className="ui-modal__header">
              <div className="ui-modal__heading">
                <Dialog.Title className="ui-modal__title">
                  退出 {logoutTarget?.name ?? '外部智能体'} 登录
                </Dialog.Title>
                <Dialog.Description className="ui-modal__desc">
                  {logoutDialogCopy(logoutTarget).description}
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="ui-modal__close"
                  aria-label="关闭弹窗"
                  disabled={loggingOut}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </Dialog.Close>
            </div>
            <div className="ui-modal__body">
              <p className="hint">{logoutDialogCopy(logoutTarget).hint}</p>
            </div>
            <div className="ui-modal__footer">
              <Dialog.Close asChild>
                <Button
                  variant="secondary"
                  disabled={loggingOut}
                  data-testid="external-logout-cancel"
                >
                  取消
                </Button>
              </Dialog.Close>
              <Button
                variant="danger"
                disabled={loggingOut}
                onClick={() => void confirmLogout()}
                data-testid="external-logout-confirm"
              >
                {loggingOut ? '退出中…' : '确认退出'}
              </Button>
            </div>
          </ModalContent>
        </Dialog.Portal>
      </Dialog.Root>

      {settingsTarget ? (
        <SettingsDialog
          key={settingsTarget.agent.providerId}
          agent={settingsTarget.agent}
          initialSettings={settingsTarget.settings}
          onClose={() => setSettingsTarget(null)}
          onSaved={() => setSettingsTarget(null)}
        />
      ) : null}
    </div>
  );
}

export default ExternalAgentsSettings;
